use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::audio::calibration::{run_loopback_calibration, CalibrationResult};
use crate::audio::denoise::{compute_noise_profile, denoise_audio, DenoiseSettings};
use crate::audio::engine::{AudioEngine, LoadedTrack, TelemetrySnapshot};
use crate::audio::reverb::ReverbSettings;
use crate::audio::{list_audio_devices, AudioConfig, AudioDeviceList};
use crate::project::{
    default_project, default_projects_root, ensure_project_dir, export_mixdown_with_progress,
    load_project, project_json_path, read_wav_mono, save_project, takes_dir, ExportSummary,
    Project, Track, PROJECT_SAMPLE_RATE,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressEvent {
    pub progress: f32,
    pub stage: String,
}

fn denoise_cache_key(d: &DenoiseSettings) -> String {
    let prof_sig: f32 = d
        .noise_profile
        .as_ref()
        .map(|p| p.iter().take(64).sum::<f32>() + p.len() as f32)
        .unwrap_or(-1.0);
    format!(
        "{}:{:.3}:{}:{:.6}",
        d.enabled, d.strength, d.high_pass_enabled, prof_sig
    )
}

pub struct AppStateInner {
    pub project_dir: Mutex<PathBuf>,
    pub project: Mutex<Project>,
    /// Untouched raw take audio buffers (48 kHz mono f32).
    pub take_buffers: Mutex<HashMap<String, Arc<Vec<f32>>>>,
    /// Non-destructive denoised cache keyed by `denoise_cache_key`.
    pub denoised_cache: Mutex<(String, HashMap<String, Arc<Vec<f32>>>)>,
    /// Monotonic counter so rapid slider drags cancel stale background denoise passes.
    pub sync_generation: AtomicU64,
    pub engine: AudioEngine,
}

#[derive(Clone)]
pub struct AppState(pub Arc<AppStateInner>);

impl AppState {
    pub fn new() -> Self {
        let default_dir = default_projects_root().join("MiArregloViolin");
        let _ = ensure_project_dir(&default_dir);

        let project = if project_json_path(&default_dir).exists() {
            load_project(&default_dir).unwrap_or_else(|_| default_project("Mi Arreglo de Violín"))
        } else {
            let p = default_project("Mi Arreglo de Violín");
            let _ = save_project(&default_dir, &p);
            p
        };

        let engine = AudioEngine::new();
        let inner = Arc::new(AppStateInner {
            project_dir: Mutex::new(default_dir),
            project: Mutex::new(project),
            take_buffers: Mutex::new(HashMap::new()),
            denoised_cache: Mutex::new((String::new(), HashMap::new())),
            sync_generation: AtomicU64::new(0),
            engine,
        });
        let state = Self(inner);
        state.0.sync_engine(None);
        state
    }
}

impl AppStateInner {
    /// Synchronizes transport settings, reverb, and track buffers with the RT audio engine.
    /// Heavy FFT denoising runs WITHOUT holding any mutexes so UI and audio remain lock-free,
    /// and aborts early if a newer sync generation supersedes it.
    pub fn sync_engine(&self, recording_track_id: Option<&str>) {
        let my_gen = self.sync_generation.fetch_add(1, Ordering::AcqRel) + 1;

        let dir = self.project_dir.lock().unwrap().clone();
        let project = self.project.lock().unwrap().clone();

        self.engine.update_transport_settings(
            project.bpm,
            project.beats_per_bar,
            project.count_in_bars,
            project.metronome_enabled,
            project.metronome_volume,
        );
        self.engine.update_reverb_settings(project.reverb);

        let dn_key = denoise_cache_key(&project.denoise);

        // Step 1: Collect raw take buffers (disk reads happen outside any long-held lock)
        let mut raw_per_track: Vec<(usize, Option<(String, Arc<Vec<f32>>)>)> =
            Vec::with_capacity(project.tracks.len());

        for (idx, track) in project.tracks.iter().enumerate() {
            let Some(ref take_id) = track.active_take_id else {
                raw_per_track.push((idx, None));
                continue;
            };
            let cached_raw = self.take_buffers.lock().unwrap().get(take_id).cloned();
            let raw_arc = if let Some(buf) = cached_raw {
                buf
            } else if let Some(take) = track.takes.iter().find(|t| &t.id == take_id) {
                let path = takes_dir(&dir).join(&take.file_name);
                match read_wav_mono(&path, PROJECT_SAMPLE_RATE) {
                    Ok(data) => {
                        let arc = Arc::new(data);
                        self.take_buffers
                            .lock()
                            .unwrap()
                            .insert(take_id.clone(), Arc::clone(&arc));
                        arc
                    }
                    Err(_) => Arc::new(Vec::new()),
                }
            } else {
                Arc::new(Vec::new())
            };
            raw_per_track.push((idx, Some((take_id.clone(), raw_arc))));
        }

        // Step 2: Check denoised cache and compute any missing denoised takes OUTSIDE locks!
        let mut resolved: Vec<Arc<Vec<f32>>> = Vec::with_capacity(project.tracks.len());
        if project.denoise.enabled {
            let mut to_compute: Vec<(String, Arc<Vec<f32>>)> = Vec::new();
            let mut cached_map: HashMap<String, Arc<Vec<f32>>> = HashMap::new();
            {
                let mut dn_guard = self.denoised_cache.lock().unwrap();
                if dn_guard.0 != dn_key {
                    dn_guard.0 = dn_key.clone();
                    dn_guard.1.clear();
                }
                for (_, item) in &raw_per_track {
                    if let Some((take_id, raw_arc)) = item {
                        if raw_arc.is_empty() {
                            continue;
                        }
                        if let Some(hit) = dn_guard.1.get(take_id) {
                            cached_map.insert(take_id.clone(), Arc::clone(hit));
                        } else if !to_compute.iter().any(|(id, _)| id == take_id) {
                            to_compute.push((take_id.clone(), Arc::clone(raw_arc)));
                        }
                    }
                }
            }

            // Compute FFT denoising outside all locks; bail early if a newer slider drag arrived
            let mut freshly_computed: Vec<(String, Arc<Vec<f32>>)> = Vec::new();
            for (take_id, raw_arc) in to_compute {
                if self.sync_generation.load(Ordering::Acquire) != my_gen {
                    return;
                }
                let clean = Arc::new(denoise_audio(&raw_arc, PROJECT_SAMPLE_RATE, &project.denoise));
                cached_map.insert(take_id.clone(), Arc::clone(&clean));
                freshly_computed.push((take_id, clean));
            }

            if self.sync_generation.load(Ordering::Acquire) != my_gen {
                return;
            }

            if !freshly_computed.is_empty() {
                let mut dn_guard = self.denoised_cache.lock().unwrap();
                if dn_guard.0 == dn_key {
                    for (id, clean) in freshly_computed {
                        dn_guard.1.insert(id, clean);
                    }
                }
            }

            for (_, item) in raw_per_track {
                if let Some((take_id, raw_arc)) = item {
                    let buf = cached_map.get(&take_id).cloned().unwrap_or(raw_arc);
                    resolved.push(buf);
                } else {
                    resolved.push(Arc::new(Vec::new()));
                }
            }
        } else {
            for (_, item) in raw_per_track {
                resolved.push(item.map(|(_, b)| b).unwrap_or_else(|| Arc::new(Vec::new())));
            }
        }

        if self.sync_generation.load(Ordering::Acquire) != my_gen {
            return;
        }

        let mut loaded = Vec::with_capacity(project.tracks.len());
        for (track, samples) in project.tracks.iter().zip(resolved.into_iter()) {
            let is_rec_target = recording_track_id == Some(track.id.as_str());
            let offset_samples =
                ((track.offset_ms as f64 / 1000.0) * PROJECT_SAMPLE_RATE as f64).round() as i64;
            loaded.push(LoadedTrack {
                id: track.id.clone(),
                gain: track.gain,
                pan: track.pan,
                muted: track.muted || is_rec_target,
                solo: if is_rec_target { false } else { track.solo },
                offset_samples,
                samples,
            });
        }

        self.engine.set_tracks(loaded);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceState {
    pub project_dir: String,
    pub project: Project,
    pub audio_config: AudioConfig,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DenoisePatch {
    pub enabled: Option<bool>,
    pub strength: Option<f32>,
    pub high_pass_enabled: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettingsPatch {
    pub name: Option<String>,
    pub bpm: Option<f32>,
    pub beats_per_bar: Option<u8>,
    pub beat_unit: Option<u8>,
    pub latency_compensation_ms: Option<f32>,
    pub count_in_bars: Option<u8>,
    pub pre_delay_secs: Option<u8>,
    pub metronome_enabled: Option<bool>,
    pub metronome_volume: Option<f32>,
    pub reverb: Option<ReverbSettings>,
    pub denoise: Option<DenoisePatch>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackPatch {
    pub name: Option<String>,
    pub gain: Option<f32>,
    pub pan: Option<f32>,
    pub muted: Option<bool>,
    pub solo: Option<bool>,
    pub offset_ms: Option<f32>,
    pub active_take_id: Option<Option<String>>,
}

fn build_workspace(inner: &AppStateInner) -> WorkspaceState {
    WorkspaceState {
        project_dir: inner
            .project_dir
            .lock()
            .unwrap()
            .to_string_lossy()
            .to_string(),
        project: inner.project.lock().unwrap().clone(),
        audio_config: inner.engine.get_config(),
    }
}

#[tauri::command]
pub fn get_workspace_state(state: State<'_, AppState>) -> WorkspaceState {
    build_workspace(&state.0)
}

#[tauri::command]
pub async fn list_devices() -> Result<AudioDeviceList, String> {
    tauri::async_runtime::spawn_blocking(list_audio_devices)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_audio_config(
    config: AudioConfig,
    state: State<'_, AppState>,
) -> Result<AudioConfig, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        inner.engine.set_config(config).map_err(|e| e.to_string())?;
        Ok(inner.engine.get_config())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn create_project(
    directory: String,
    name: String,
    state: State<'_, AppState>,
) -> Result<WorkspaceState, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        inner.engine.stop_playback();
        let dir = PathBuf::from(directory);
        ensure_project_dir(&dir).map_err(|e| e.to_string())?;
        let clean_name = if name.trim().is_empty() {
            "Nuevo Arreglo".to_string()
        } else {
            name.trim().to_string()
        };
        let project = default_project(&clean_name);
        save_project(&dir, &project).map_err(|e| e.to_string())?;

        *inner.project_dir.lock().unwrap() = dir;
        *inner.project.lock().unwrap() = project;
        inner.take_buffers.lock().unwrap().clear();
        inner.denoised_cache.lock().unwrap().1.clear();
        inner.engine.seek_samples(0);
        inner.sync_engine(None);

        Ok(build_workspace(&inner))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_project(
    directory: String,
    state: State<'_, AppState>,
) -> Result<WorkspaceState, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        inner.engine.stop_playback();
        let dir = PathBuf::from(directory);
        let project = load_project(&dir).map_err(|e| e.to_string())?;

        *inner.project_dir.lock().unwrap() = dir;
        *inner.project.lock().unwrap() = project;
        inner.take_buffers.lock().unwrap().clear();
        inner.denoised_cache.lock().unwrap().1.clear();
        inner.engine.seek_samples(0);
        inner.sync_engine(None);

        Ok(build_workspace(&inner))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn update_project_settings(
    patch: ProjectSettingsPatch,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    let denoise_touched = patch.denoise.is_some();

    let updated = {
        let dir = inner.project_dir.lock().unwrap().clone();
        let mut p = inner.project.lock().unwrap();
        if let Some(name) = patch.name {
            p.name = name;
        }
        if let Some(bpm) = patch.bpm {
            p.bpm = bpm.clamp(20.0, 300.0);
        }
        if let Some(bpb) = patch.beats_per_bar {
            p.beats_per_bar = bpb.clamp(1, 12);
        }
        if let Some(bu) = patch.beat_unit {
            p.beat_unit = bu;
        }
        if let Some(lat) = patch.latency_compensation_ms {
            p.latency_compensation_ms = lat.clamp(0.0, 300.0);
        }
        if let Some(ci) = patch.count_in_bars {
            p.count_in_bars = ci.min(4);
        }
        if let Some(pd) = patch.pre_delay_secs {
            p.pre_delay_secs = pd.min(10);
        }
        if let Some(me) = patch.metronome_enabled {
            p.metronome_enabled = me;
        }
        if let Some(mv) = patch.metronome_volume {
            p.metronome_volume = mv.clamp(0.0, 1.5);
        }
        if let Some(rev) = patch.reverb {
            p.reverb = ReverbSettings {
                enabled: rev.enabled,
                mix: rev.mix.clamp(0.0, 0.70),
                room_size: rev.room_size.clamp(0.15, 0.92),
                damping: rev.damping.clamp(0.0, 0.90),
            };
        }
        if let Some(dn) = patch.denoise {
            if let Some(enabled) = dn.enabled {
                p.denoise.enabled = enabled;
            }
            if let Some(strength) = dn.strength {
                p.denoise.strength = strength.clamp(0.0, 1.0);
            }
            if let Some(hp) = dn.high_pass_enabled {
                p.denoise.high_pass_enabled = hp;
            }
        }
        save_project(&dir, &p).map_err(|e| e.to_string())?;
        p.clone()
    };

    // Fast path: non-denoise updates only touch atomics (instant!)
    if !denoise_touched {
        inner.engine.update_transport_settings(
            updated.bpm,
            updated.beats_per_bar,
            updated.count_in_bars,
            updated.metronome_enabled,
            updated.metronome_volume,
        );
        inner.engine.update_reverb_settings(updated.reverb);
        return Ok(updated);
    }

    // Heavy FFT denoise runs on a blocking worker thread so the UI never freezes!
    let inner_bg = Arc::clone(&inner);
    tauri::async_runtime::spawn_blocking(move || {
        inner_bg.sync_engine(None);
    })
    .await
    .map_err(|e| e.to_string())?;

    Ok(updated)
}

#[tauri::command]
pub async fn capture_noise_profile(state: State<'_, AppState>) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let samples = inner
            .engine
            .capture_noise_samples(2.0)
            .map_err(|e| e.to_string())?;
        let profile = compute_noise_profile(&samples, PROJECT_SAMPLE_RATE);

        let dir = inner.project_dir.lock().unwrap().clone();
        let updated = {
            let mut p = inner.project.lock().unwrap();
            p.denoise.noise_profile = Some(profile);
            p.denoise.enabled = true;
            save_project(&dir, &p).map_err(|e| e.to_string())?;
            p.clone()
        };

        inner.sync_engine(None);
        Ok(updated)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn clear_noise_profile(state: State<'_, AppState>) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = inner.project_dir.lock().unwrap().clone();
        let updated = {
            let mut p = inner.project.lock().unwrap();
            p.denoise.noise_profile = None;
            save_project(&dir, &p).map_err(|e| e.to_string())?;
            p.clone()
        };

        inner.sync_engine(None);
        Ok(updated)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn add_track(
    name: Option<String>,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = inner.project_dir.lock().unwrap().clone();
        let updated = {
            let mut p = inner.project.lock().unwrap();
            let next_num = p.tracks.len() + 1;
            let track = Track {
                id: Uuid::new_v4().to_string(),
                name: name.unwrap_or_else(|| format!("Violín {next_num}")),
                gain: 0.85,
                pan: 0.0,
                muted: false,
                solo: false,
                offset_ms: 0.0,
                takes: Vec::new(),
                active_take_id: None,
            };
            p.tracks.push(track);
            save_project(&dir, &p).map_err(|e| e.to_string())?;
            p.clone()
        };

        inner.sync_engine(None);
        Ok(updated)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_track(
    track_id: String,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = inner.project_dir.lock().unwrap().clone();
        let updated = {
            let mut p = inner.project.lock().unwrap();
            if let Some(pos) = p.tracks.iter().position(|t| t.id == track_id) {
                let removed = p.tracks.remove(pos);
                let mut cache = inner.take_buffers.lock().unwrap();
                let mut dn = inner.denoised_cache.lock().unwrap();
                for take in removed.takes {
                    cache.remove(&take.id);
                    dn.1.remove(&take.id);
                    let _ = fs::remove_file(takes_dir(&dir).join(&take.file_name));
                }
            }
            save_project(&dir, &p).map_err(|e| e.to_string())?;
            p.clone()
        };

        inner.sync_engine(None);
        Ok(updated)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn update_track(
    track_id: String,
    patch: TrackPatch,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = inner.project_dir.lock().unwrap().clone();
        let updated = {
            let mut p = inner.project.lock().unwrap();
            let track = p
                .tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| "Pista no encontrada".to_string())?;

            if let Some(name) = patch.name {
                track.name = name;
            }
            if let Some(gain) = patch.gain {
                track.gain = gain.clamp(0.0, 2.0);
            }
            if let Some(pan) = patch.pan {
                track.pan = pan.clamp(-1.0, 1.0);
            }
            if let Some(muted) = patch.muted {
                track.muted = muted;
            }
            if let Some(solo) = patch.solo {
                track.solo = solo;
            }
            if let Some(offset_ms) = patch.offset_ms {
                track.offset_ms = offset_ms.clamp(-200.0, 200.0);
            }
            if let Some(active_take_id) = patch.active_take_id {
                track.active_take_id = active_take_id;
            }
            save_project(&dir, &p).map_err(|e| e.to_string())?;
            p.clone()
        };

        inner.sync_engine(None);
        Ok(updated)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_take(
    track_id: String,
    take_id: String,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = inner.project_dir.lock().unwrap().clone();
        let updated = {
            let mut p = inner.project.lock().unwrap();
            let track = p
                .tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| "Pista no encontrada".to_string())?;

            if let Some(pos) = track.takes.iter().position(|t| t.id == take_id) {
                let removed = track.takes.remove(pos);
                inner.take_buffers.lock().unwrap().remove(&removed.id);
                inner.denoised_cache.lock().unwrap().1.remove(&removed.id);
                let _ = fs::remove_file(takes_dir(&dir).join(&removed.file_name));
                if track.active_take_id.as_deref() == Some(take_id.as_str()) {
                    track.active_take_id = track.takes.last().map(|t| t.id.clone());
                }
            }
            save_project(&dir, &p).map_err(|e| e.to_string())?;
            p.clone()
        };

        inner.sync_engine(None);
        Ok(updated)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn transport_play(state: State<'_, AppState>) -> Result<(), String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        inner.sync_engine(None);
        inner.engine.play();
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn transport_stop(state: State<'_, AppState>) -> Result<(), String> {
    let inner = Arc::clone(&state.0);
    inner.engine.stop_playback();
    tauri::async_runtime::spawn_blocking(move || {
        inner.sync_engine(None);
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn transport_seek(seconds: f64, state: State<'_, AppState>) {
    let samples = (seconds.max(0.0) * PROJECT_SAMPLE_RATE as f64).round() as i64;
    state.0.engine.seek_samples(samples);
}

#[tauri::command]
pub async fn transport_start_record(
    track_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = inner.project_dir.lock().unwrap().clone();
        let (take_number, latency_ms, pre_delay, count_in) = {
            let p = inner.project.lock().unwrap();
            let track = p
                .tracks
                .iter()
                .find(|t| t.id == track_id)
                .ok_or_else(|| "Pista no encontrada".to_string())?;
            (
                track.takes.len() + 1,
                p.latency_compensation_ms,
                p.pre_delay_secs,
                p.count_in_bars,
            )
        };

        inner.sync_engine(Some(&track_id));
        inner
            .engine
            .start_recording(track_id, dir, take_number, latency_ms, pre_delay, count_in)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn metronome_preview_start(state: State<'_, AppState>) {
    state.0.engine.start_metronome_preview();
}

#[tauri::command]
pub fn metronome_preview_stop(state: State<'_, AppState>) {
    state.0.engine.stop_metronome_preview();
}

#[tauri::command]
pub async fn transport_stop_record(
    save: bool,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    let updated = tauri::async_runtime::spawn_blocking(move || {
        let result = inner
            .engine
            .stop_recording(save)
            .map_err(|e| e.to_string())?;

        let dir = inner.project_dir.lock().unwrap().clone();
        let updated = {
            let mut p = inner.project.lock().unwrap();
            if let Some((track_id, take, aligned_samples)) = result {
                let take_id = take.id.clone();
                inner
                    .take_buffers
                    .lock()
                    .unwrap()
                    .insert(take_id.clone(), Arc::new(aligned_samples));

                if let Some(track) = p.tracks.iter_mut().find(|t| t.id == track_id) {
                    track.takes.push(take);
                    track.active_take_id = Some(take_id);
                }
                save_project(&dir, &p).map_err(|e| e.to_string())?;
            }
            p.clone()
        };
        Ok::<Project, String>(updated)
    })
    .await
    .map_err(|e| e.to_string())??;

    // Return updated Project immediately so the new waveform renders in <35ms,
    // while engine buffer sync (including any FFT denoise) runs cleanly in the background.
    let inner_bg = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        inner_bg.sync_engine(None);
    });

    Ok(updated)
}

#[tauri::command]
pub fn reset_input_clip(state: State<'_, AppState>) {
    state.0.engine.reset_input_clip();
}

#[tauri::command]
pub fn get_telemetry(state: State<'_, AppState>) -> TelemetrySnapshot {
    state.0.engine.telemetry()
}

#[tauri::command]
pub async fn run_latency_calibration(
    state: State<'_, AppState>,
) -> Result<CalibrationResult, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = inner.engine.get_config();
        inner.engine.pause_streams_for_calibration();

        let cal_result = run_loopback_calibration(
            cfg.input_device_id.as_deref(),
            cfg.output_device_id.as_deref(),
            cfg.input_channel_mode,
            cfg.raw_input_mode,
        );

        let _ = inner.engine.resume_streams_after_calibration();
        inner.sync_engine(None);

        cal_result.map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn export_project_wav(
    output_path: String,
    normalize: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ExportSummary, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = inner.project_dir.lock().unwrap().clone();
        let project = inner.project.lock().unwrap().clone();
        export_mixdown_with_progress(
            &dir,
            &project,
            &PathBuf::from(output_path),
            normalize,
            |progress, stage| {
                let _ = app.emit(
                    "arco:export-progress",
                    ExportProgressEvent {
                        progress,
                        stage: stage.to_string(),
                    },
                );
            },
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", path))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        let parent = PathBuf::from(&path)
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| PathBuf::from(&path));
        std::process::Command::new("xdg-open")
            .arg(parent)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
