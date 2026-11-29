use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, TryLockError};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::audio::calibration::{run_loopback_calibration, CalibrationResult};
use crate::audio::denoise::{
    compute_noise_profile, denoise_audio, summarize_noise_profile, DenoiseSettings,
};
use crate::audio::engine::{AudioEngine, LoadedTrack, TelemetrySnapshot};
use crate::audio::fx::compressor::CompressorSettings;
use crate::audio::fx::eq::EqSettings;
use crate::audio::fx::TrackFxConfig;
use crate::audio::reverb::ReverbSettings;
use crate::audio::{list_audio_devices, AudioConfig, AudioDeviceList};
use crate::project::{
    default_project, default_projects_root, ensure_project_dir, export_mixdown_with_progress,
    load_project, now_unix_secs, pan_gains, project_json_path, read_wav_mono, save_project,
    takes_dir, ExportSummary, Project, Track, PROJECT_SAMPLE_RATE,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressEvent {
    pub progress: f32,
    pub stage: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FxProcessingEvent {
    pub busy: bool,
}

/// Strips heavy 1025-bin raw FFT noise_profile vectors before sending Project over IPC
/// (React only needs the compact 48-band `profile_meta`). Raw profiles stay intact in memory & project.json.
fn project_for_ui(p: &Project) -> Project {
    let mut ui = p.clone();
    ui.denoise.noise_profile = None;
    for tr in &mut ui.tracks {
        tr.fx.denoise.noise_profile = None;
    }
    ui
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

/// Denoised buffers kept in RAM beyond the ones the current project is actually using
/// (~256 MB of f32). Entries the project uses are never evicted.
const DENOISE_CACHE_BUDGET_SAMPLES: usize = 64 * 1024 * 1024;
const DENOISE_CACHE_MAX_ENTRIES: usize = 36;

type DenoiseKey = (String, String);

pub struct AppStateInner {
    pub project_dir: Mutex<PathBuf>,
    pub project: Mutex<Project>,
    /// Held by the thread currently flushing background saves; lets rapid slider edits
    /// collapse into a single disk write instead of one write per event.
    pub save_mutex: Mutex<()>,
    /// A background save was requested and has not been written yet.
    pub save_dirty: AtomicBool,
    /// Monotonic id of project snapshots, taken while holding the `project` lock, so a
    /// snapshot with a higher id is never older than one with a lower id.
    pub snapshot_seq: AtomicU64,
    /// Serializes every write of project.json (dir + snapshot id of the last write) so
    /// concurrent saves never race on the temp file nor overwrite newer data with older.
    pub disk_writer: Mutex<Option<(PathBuf, u64)>>,
    /// Untouched raw take audio buffers (48 kHz mono f32).
    pub take_buffers: Mutex<HashMap<String, Arc<Vec<f32>>>>,
    /// Non-destructive denoised cache keyed by `(take_id, denoise_cache_key)`.
    pub denoised_cache: Mutex<HashMap<DenoiseKey, Arc<Vec<f32>>>>,
    /// Denoise passes currently being computed, so overlapping syncs (e.g. a fader drag while
    /// a take is being denoised) never start the same heavy FFT job twice.
    pub denoise_inflight: Mutex<HashSet<DenoiseKey>>,
    /// Signalled whenever passes leave `denoise_inflight`.
    pub denoise_done: Condvar,
    /// Monotonic counter so an older sync never overrides the engine state of a newer one.
    pub sync_generation: AtomicU64,
    pub engine: AudioEngine,
}

#[derive(Clone)]
pub struct AppState(pub Arc<AppStateInner>);

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl AppState {
    pub fn new() -> Self {
        let default_dir = default_projects_root().join("MiArregloViolin");
        let _ = ensure_project_dir(&default_dir);

        let project = if project_json_path(&default_dir).exists() {
            load_project(&default_dir).unwrap_or_else(|_| default_project("Nuevo proyecto"))
        } else {
            let p = default_project("Nuevo proyecto");
            let _ = save_project(&default_dir, &p);
            p
        };

        let engine = AudioEngine::new();
        let inner = Arc::new(AppStateInner {
            project_dir: Mutex::new(default_dir),
            project: Mutex::new(project),
            save_mutex: Mutex::new(()),
            save_dirty: AtomicBool::new(false),
            snapshot_seq: AtomicU64::new(0),
            disk_writer: Mutex::new(None),
            take_buffers: Mutex::new(HashMap::new()),
            denoised_cache: Mutex::new(HashMap::new()),
            denoise_inflight: Mutex::new(HashSet::new()),
            denoise_done: Condvar::new(),
            sync_generation: AtomicU64::new(0),
            engine,
        });
        // Loading the takes into the engine (WAV decoding + any denoise pass) happens in the
        // background once the window is up (see `lib.rs`) so startup never waits on disk/FFT.
        Self(inner)
    }
}

impl AppStateInner {
    /// Writes a project snapshot taken while holding the `project` lock (`p` is the guarded
    /// value). Use this instead of `save_project` for the live project.
    pub fn save_locked_project(&self, dir: &Path, p: &Project) -> anyhow::Result<()> {
        let seq = self.snapshot_seq.fetch_add(1, Ordering::AcqRel) + 1;
        self.write_snapshot(dir, p, seq)
    }

    fn write_snapshot(&self, dir: &Path, p: &Project, seq: u64) -> anyhow::Result<()> {
        let mut last = self
            .disk_writer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((last_dir, last_seq)) = last.as_ref() {
            if last_dir.as_path() == dir && seq <= *last_seq {
                // A newer snapshot of this project is already on disk.
                return Ok(());
            }
        }
        save_project(dir, p)?;
        *last = Some((dir.to_path_buf(), seq));
        Ok(())
    }

    /// Saves the latest in-memory project to disk. Concurrent requests coalesce: if another
    /// thread is already flushing, it will also write the state this caller just produced.
    pub fn save_current_project(&self) {
        self.save_dirty.store(true, Ordering::Release);
        loop {
            let guard = match self.save_mutex.try_lock() {
                Ok(g) => g,
                Err(TryLockError::Poisoned(p)) => p.into_inner(),
                Err(TryLockError::WouldBlock) => return,
            };
            while self.save_dirty.swap(false, Ordering::AcqRel) {
                let dir = self.project_dir.lock().unwrap().clone();
                let (latest, seq) = {
                    let p = self.project.lock().unwrap();
                    (
                        p.clone(),
                        self.snapshot_seq.fetch_add(1, Ordering::AcqRel) + 1,
                    )
                };
                let _ = self.write_snapshot(&dir, &latest, seq);
            }
            drop(guard);
            // A request may have arrived between our last check and releasing the lock.
            if !self.save_dirty.load(Ordering::Acquire) {
                return;
            }
        }
    }

    /// Buffers already in RAM that the export can use as-is (per active take id): the
    /// denoised version when the take's effective denoise is on and cached for the current
    /// settings, otherwise the raw take. Saves re-reading every WAV and re-running denoise.
    pub fn export_ready_buffers(&self, project: &Project) -> HashMap<String, Arc<Vec<f32>>> {
        let mut ready = HashMap::new();
        if project.sample_rate != PROJECT_SAMPLE_RATE {
            return ready; // cached buffers are at 48 kHz; let the export decode from disk
        }
        let raw = self.take_buffers.lock().unwrap();
        let dn = self.denoised_cache.lock().unwrap();
        for track in &project.tracks {
            let Some(take_id) = track.active_take_id.as_ref() else {
                continue;
            };
            // Same rule as the export / engine: which denoise settings apply to this track.
            let apply_dn = if track.fx.bypass {
                false
            } else if track.fx.use_custom {
                track.fx.denoise.enabled
            } else {
                !project.fx_bypass && project.denoise.enabled
            };
            let buf = if apply_dn {
                let eff = if track.fx.use_custom {
                    &track.fx.denoise
                } else {
                    &project.denoise
                };
                dn.get(&(take_id.clone(), denoise_cache_key(eff)))
            } else {
                raw.get(take_id)
            };
            if let Some(buf) = buf {
                if !buf.is_empty() {
                    ready.insert(take_id.clone(), Arc::clone(buf));
                }
            }
        }
        ready
    }

    fn emit_fx_busy(&self, app: Option<&AppHandle>, busy: bool) {
        if let Some(h) = app {
            let _ = h.emit("arco:fx-processing", FxProcessingEvent { busy });
        }
    }

    /// Synchronizes transport settings, master FX, per-track FX, and track buffers with the RT engine.
    /// Multi-track FFT denoising runs in parallel across CPU cores OUTSIDE all mutexes and emits
    /// `arco:fx-processing` so the UI shows a smooth spinner without ever stalling.
    pub fn sync_engine(&self, recording_track_id: Option<&str>, app: Option<&AppHandle>) {
        let my_gen = self.sync_generation.fetch_add(1, Ordering::AcqRel) + 1;

        let dir = self.project_dir.lock().unwrap().clone();
        let project = self.project.lock().unwrap().clone();

        // While a take is being recorded its track must stay muted even when this sync was
        // triggered by an unrelated edit, or the previous take would play into the mic.
        let engine_rec_id = if recording_track_id.is_none() {
            self.engine.recording_track_id()
        } else {
            None
        };
        let effective_rec_id = recording_track_id.or(engine_rec_id.as_deref());

        self.engine.update_transport_settings(
            project.bpm,
            project.beats_per_bar,
            project.count_in_bars,
            project.metronome_enabled,
            project.metronome_volume,
        );
        self.engine.update_master_fx(
            project.fx_bypass,
            project.reverb,
            project.master_eq,
            project.master_compressor,
        );

        let mut raw_per_track: Vec<Option<(String, Arc<Vec<f32>>)>> =
            Vec::with_capacity(project.tracks.len());

        for track in &project.tracks {
            let Some(ref take_id) = track.active_take_id else {
                raw_per_track.push(None);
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
                        // Don't repopulate the cache with a project that was closed meanwhile.
                        if *self.project_dir.lock().unwrap() == dir {
                            self.take_buffers
                                .lock()
                                .unwrap()
                                .insert(take_id.clone(), Arc::clone(&arc));
                        }
                        arc
                    }
                    Err(_) => Arc::new(Vec::new()),
                }
            } else {
                Arc::new(Vec::new())
            };
            raw_per_track.push(Some((take_id.clone(), raw_arc)));
        }

        let mut resolved: Vec<Arc<Vec<f32>>> = Vec::with_capacity(project.tracks.len());
        let mut jobs: Vec<(usize, DenoiseKey, Arc<Vec<f32>>, DenoiseSettings)> = Vec::new();
        let mut waits: Vec<(usize, DenoiseKey)> = Vec::new();
        // Denoised buffers the current project needs (never evicted from the cache).
        let mut wanted: HashSet<DenoiseKey> = HashSet::new();

        {
            let dn_guard = self.denoised_cache.lock().unwrap();
            let mut inflight = self.denoise_inflight.lock().unwrap();
            for (idx, (track, raw_opt)) in
                project.tracks.iter().zip(raw_per_track.iter()).enumerate()
            {
                let Some((take_id, raw_arc)) = raw_opt else {
                    resolved.push(Arc::new(Vec::new()));
                    continue;
                };
                if raw_arc.is_empty() || track.fx.bypass {
                    resolved.push(Arc::clone(raw_arc));
                    continue;
                }
                if !track.fx.use_custom && project.fx_bypass {
                    resolved.push(Arc::clone(raw_arc));
                    continue;
                }
                let eff_dn = if track.fx.use_custom {
                    &track.fx.denoise
                } else {
                    &project.denoise
                };
                if !eff_dn.enabled {
                    resolved.push(Arc::clone(raw_arc));
                    continue;
                }
                let cache_key: DenoiseKey = (take_id.clone(), denoise_cache_key(eff_dn));
                if let Some(hit) = dn_guard.get(&cache_key) {
                    resolved.push(Arc::clone(hit));
                } else {
                    resolved.push(Arc::clone(raw_arc));
                    if inflight.insert(cache_key.clone()) {
                        jobs.push((idx, cache_key.clone(), Arc::clone(raw_arc), eff_dn.clone()));
                    } else {
                        // Another sync is already computing this exact pass: wait for it
                        // below instead of computing it a second time.
                        waits.push((idx, cache_key.clone()));
                    }
                }
                wanted.insert(cache_key);
            }
        }

        if !jobs.is_empty() || !waits.is_empty() {
            self.emit_fx_busy(app, true);
        }

        // Compute cache misses in parallel across CPU cores outside all locks
        if !jobs.is_empty() {
            let job_keys: Vec<DenoiseKey> = jobs.iter().map(|j| j.1.clone()).collect();
            let results: Vec<(usize, DenoiseKey, Arc<Vec<f32>>)> = std::thread::scope(|s| {
                let handles: Vec<_> = jobs
                    .into_iter()
                    .map(|(idx, cache_key, raw_arc, eff_dn)| {
                        s.spawn(move || {
                            let clean =
                                Arc::new(denoise_audio(&raw_arc, PROJECT_SAMPLE_RATE, &eff_dn));
                            (idx, cache_key, clean)
                        })
                    })
                    .collect();
                handles.into_iter().filter_map(|h| h.join().ok()).collect()
            });

            let still_current = self.sync_generation.load(Ordering::Acquire) == my_gen;
            let same_project = *self.project_dir.lock().unwrap() == dir;
            {
                // Results are valid for their (take, settings) key whatever the generation,
                // so keep them: newer syncs with the same settings wait for / reuse them.
                let mut dn_guard = self.denoised_cache.lock().unwrap();
                for (idx, cache_key, clean) in results {
                    resolved[idx] = Arc::clone(&clean);
                    if same_project {
                        dn_guard.insert(cache_key, clean);
                    }
                }
                if still_current {
                    let total_samples: usize = dn_guard.values().map(|v| v.len()).sum();
                    if dn_guard.len() > DENOISE_CACHE_MAX_ENTRIES
                        || total_samples > DENOISE_CACHE_BUDGET_SAMPLES
                    {
                        dn_guard.retain(|k, _| wanted.contains(k));
                    }
                }
                let mut inflight = self.denoise_inflight.lock().unwrap();
                for k in &job_keys {
                    inflight.remove(k);
                }
            }
            self.denoise_done.notify_all();
        }

        if !waits.is_empty() {
            {
                let mut inflight = self.denoise_inflight.lock().unwrap();
                while waits.iter().any(|(_, k)| inflight.contains(k)) {
                    inflight = self.denoise_done.wait(inflight).unwrap();
                }
            }
            let dn_guard = self.denoised_cache.lock().unwrap();
            for (idx, k) in &waits {
                if let Some(hit) = dn_guard.get(k) {
                    resolved[*idx] = Arc::clone(hit);
                }
            }
        }

        if self.sync_generation.load(Ordering::Acquire) != my_gen {
            // A newer sync owns the engine state (and the busy indicator) now.
            return;
        }

        let busy = !self.denoise_inflight.lock().unwrap().is_empty();
        self.emit_fx_busy(app, busy);

        let mut loaded = Vec::with_capacity(project.tracks.len());
        for (track, samples) in project.tracks.iter().zip(resolved) {
            let is_rec_target = effective_rec_id == Some(track.id.as_str());
            let offset_samples =
                ((track.offset_ms as f64 / 1000.0) * PROJECT_SAMPLE_RATE as f64).round() as i64;
            let (pan_l, pan_r) = pan_gains(track.pan);
            loaded.push(LoadedTrack {
                id: track.id.clone(),
                gain: track.gain,
                pan: track.pan,
                pan_l,
                pan_r,
                muted: track.muted || is_rec_target,
                solo: if is_rec_target { false } else { track.solo },
                offset_samples,
                fx_bypass: track.fx.bypass,
                use_custom: track.fx.use_custom,
                reverb: track.fx.reverb,
                eq: track.fx.eq,
                compressor: track.fx.compressor,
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
    pub fx_bypass: Option<bool>,
    pub reverb: Option<ReverbSettings>,
    pub denoise: Option<DenoisePatch>,
    pub master_eq: Option<EqSettings>,
    pub master_compressor: Option<CompressorSettings>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackFxPatch {
    pub bypass: Option<bool>,
    pub reverb: Option<ReverbSettings>,
    pub eq: Option<EqSettings>,
    pub compressor: Option<CompressorSettings>,
    pub denoise: Option<DenoisePatch>,
    pub reset_all: Option<bool>,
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
    pub fx: Option<TrackFxPatch>,
}

fn build_workspace(inner: &AppStateInner) -> WorkspaceState {
    let p = inner.project.lock().unwrap().clone();
    WorkspaceState {
        project_dir: inner
            .project_dir
            .lock()
            .unwrap()
            .to_string_lossy()
            .to_string(),
        project: project_for_ui(&p),
        audio_config: inner.engine.get_config(),
    }
}

#[tauri::command]
pub fn get_workspace_state(state: State<'_, AppState>) -> WorkspaceState {
    build_workspace(&state.0)
}

#[tauri::command]
pub fn set_selected_track(track_id: Option<String>, state: State<'_, AppState>) {
    state.0.engine.set_selected_track(track_id);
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
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<WorkspaceState, String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        inner.engine.stop_playback();
        let dir = PathBuf::from(directory);
        ensure_project_dir(&dir).map_err(|e| e.to_string())?;
        let clean_name = if name.trim().is_empty() {
            "Nuevo proyecto".to_string()
        } else {
            name.trim().to_string()
        };
        let project = default_project(&clean_name);
        save_project(&dir, &project).map_err(|e| e.to_string())?;

        *inner.project_dir.lock().unwrap() = dir;
        *inner.project.lock().unwrap() = project;
        inner.take_buffers.lock().unwrap().clear();
        inner.denoised_cache.lock().unwrap().clear();
        inner.engine.seek_samples(0);
        inner.sync_engine(None, Some(&app));

        Ok(build_workspace(&inner))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_project(
    directory: String,
    app: AppHandle,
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
        inner.denoised_cache.lock().unwrap().clear();
        inner.engine.seek_samples(0);
        inner.sync_engine(None, Some(&app));

        Ok(build_workspace(&inner))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn update_project_settings(
    patch: ProjectSettingsPatch,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    let needs_buffer_sync = patch.denoise.is_some() || patch.fx_bypass.is_some();

    let updated = {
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
        if let Some(bypass) = patch.fx_bypass {
            p.fx_bypass = bypass;
        }
        if let Some(rev) = patch.reverb {
            p.reverb = ReverbSettings {
                enabled: rev.enabled,
                mix: rev.mix.clamp(0.0, 0.70),
                room_size: rev.room_size.clamp(0.15, 0.92),
                damping: rev.damping.clamp(0.0, 0.90),
            };
        }
        if let Some(eq) = patch.master_eq {
            p.master_eq = EqSettings {
                enabled: eq.enabled,
                low_db: eq.low_db.clamp(-6.0, 6.0),
                mid_db: eq.mid_db.clamp(-6.0, 6.0),
                high_db: eq.high_db.clamp(-6.0, 6.0),
            };
        }
        if let Some(comp) = patch.master_compressor {
            p.master_compressor = CompressorSettings {
                enabled: comp.enabled,
                amount: comp.amount.clamp(0.0, 1.0),
                makeup_db: comp.makeup_db.clamp(-3.0, 6.0),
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
        p.clone()
    };

    // Update RT atomics instantaneously (0 ms)
    inner.engine.update_transport_settings(
        updated.bpm,
        updated.beats_per_bar,
        updated.count_in_bars,
        updated.metronome_enabled,
        updated.metronome_volume,
    );
    inner.engine.update_master_fx(
        updated.fx_bypass,
        updated.reverb,
        updated.master_eq,
        updated.master_compressor,
    );

    let ui_proj = project_for_ui(&updated);

    // Save project.json + run any heavy FFT denoise cleanly in background so UI NEVER blocks!
    let inner_bg = Arc::clone(&inner);
    let app_bg = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        inner_bg.save_current_project();
        if needs_buffer_sync {
            inner_bg.sync_engine(None, Some(&app_bg));
        }
    });

    Ok(ui_proj)
}

#[tauri::command]
pub fn cancel_noise_capture(state: State<'_, AppState>) {
    state.0.engine.cancel_noise_capture();
}

#[tauri::command]
pub async fn capture_noise_profile(
    track_id: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    let updated = tauri::async_runtime::spawn_blocking(move || {
        let samples = inner
            .engine
            .capture_noise_samples(2.0)
            .map_err(|e| e.to_string())?;
        let profile = compute_noise_profile(&samples, PROJECT_SAMPLE_RATE);
        let meta =
            summarize_noise_profile(&samples, &profile, PROJECT_SAMPLE_RATE, now_unix_secs());

        let dir = inner.project_dir.lock().unwrap().clone();
        let updated = {
            let mut p = inner.project.lock().unwrap();
            if let Some(ref tid) = track_id {
                let g_rev = p.reverb;
                let g_eq = p.master_eq;
                let g_comp = p.master_compressor;
                let g_dn = p.denoise.clone();
                if let Some(track) = p.tracks.iter_mut().find(|t| &t.id == tid) {
                    if !track.fx.use_custom {
                        track.fx.reverb = g_rev;
                        track.fx.eq = g_eq;
                        track.fx.compressor = g_comp;
                        track.fx.denoise = g_dn;
                        track.fx.use_custom = true;
                    }
                    track.fx.denoise.noise_profile = Some(profile);
                    track.fx.denoise.profile_meta = Some(meta);
                    track.fx.denoise.enabled = true;
                    track.fx.bypass = false;
                }
            } else {
                p.denoise.noise_profile = Some(profile);
                p.denoise.profile_meta = Some(meta);
                p.denoise.enabled = true;
            }
            inner
                .save_locked_project(&dir, &p)
                .map_err(|e| e.to_string())?;
            p.clone()
        };
        Ok::<Project, String>(updated)
    })
    .await
    .map_err(|e| e.to_string())??;

    // Return the new spectrum & dBFS floor IMMEDIATELY while parallel FFT denoise runs in background!
    let inner_bg = Arc::clone(&state.0);
    let app_bg = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        inner_bg.sync_engine(None, Some(&app_bg));
    });

    Ok(project_for_ui(&updated))
}

#[tauri::command]
pub async fn clear_noise_profile(
    track_id: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    let updated = {
        let mut p = inner.project.lock().unwrap();
        if let Some(ref tid) = track_id {
            let g_rev = p.reverb;
            let g_eq = p.master_eq;
            let g_comp = p.master_compressor;
            let g_dn = p.denoise.clone();
            if let Some(track) = p.tracks.iter_mut().find(|t| &t.id == tid) {
                if !track.fx.use_custom {
                    track.fx.reverb = g_rev;
                    track.fx.eq = g_eq;
                    track.fx.compressor = g_comp;
                    track.fx.denoise = g_dn;
                    track.fx.use_custom = true;
                }
                track.fx.denoise.noise_profile = None;
                track.fx.denoise.profile_meta = None;
            }
        } else {
            p.denoise.noise_profile = None;
            p.denoise.profile_meta = None;
        }
        p.clone()
    };

    let ui_proj = project_for_ui(&updated);
    let inner_bg = Arc::clone(&inner);
    let app_bg = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        inner_bg.save_current_project();
        inner_bg.sync_engine(None, Some(&app_bg));
    });

    Ok(ui_proj)
}

#[tauri::command]
pub async fn add_track(
    name: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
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
            fx: TrackFxConfig::default(),
            takes: Vec::new(),
            active_take_id: None,
        };
        p.tracks.push(track);
        p.clone()
    };

    let ui_proj = project_for_ui(&updated);
    let inner_bg = Arc::clone(&inner);
    let app_bg = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        inner_bg.save_current_project();
        inner_bg.sync_engine(None, Some(&app_bg));
    });

    Ok(ui_proj)
}

#[tauri::command]
pub async fn delete_track(
    track_id: String,
    app: AppHandle,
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
                    dn.retain(|(tid, _), _| tid != &take.id);
                    let _ = fs::remove_file(takes_dir(&dir).join(&take.file_name));
                }
            }
            inner
                .save_locked_project(&dir, &p)
                .map_err(|e| e.to_string())?;
            p.clone()
        };

        inner.sync_engine(None, Some(&app));
        Ok(project_for_ui(&updated))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn update_track(
    track_id: String,
    patch: TrackPatch,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let inner = Arc::clone(&state.0);
    // Renaming a track does not change what the engine plays: skip the engine re-sync.
    let needs_engine_sync = patch.gain.is_some()
        || patch.pan.is_some()
        || patch.muted.is_some()
        || patch.solo.is_some()
        || patch.offset_ms.is_some()
        || patch.active_take_id.is_some()
        || patch.fx.is_some();
    let updated = {
        let mut p = inner.project.lock().unwrap();
        let g_rev = p.reverb;
        let g_eq = p.master_eq;
        let g_comp = p.master_compressor;
        let g_dn = p.denoise.clone();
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
        if let Some(fx_patch) = patch.fx {
            if fx_patch.reset_all == Some(true) {
                track.fx = TrackFxConfig::default();
            } else {
                let editing_modules = fx_patch.reverb.is_some()
                    || fx_patch.eq.is_some()
                    || fx_patch.compressor.is_some()
                    || fx_patch.denoise.is_some();

                if editing_modules && !track.fx.use_custom {
                    // Fork current global FX cleanly into this track so there's zero sudden jump
                    track.fx.reverb = g_rev;
                    track.fx.eq = g_eq;
                    track.fx.compressor = g_comp;
                    track.fx.denoise = g_dn;
                    track.fx.use_custom = true;
                }

                if let Some(bypass) = fx_patch.bypass {
                    track.fx.bypass = bypass;
                }
                if let Some(rev) = fx_patch.reverb {
                    track.fx.reverb = ReverbSettings {
                        enabled: rev.enabled,
                        mix: rev.mix.clamp(0.0, 0.70),
                        room_size: rev.room_size.clamp(0.15, 0.92),
                        damping: rev.damping.clamp(0.0, 0.90),
                    };
                }
                if let Some(eq) = fx_patch.eq {
                    track.fx.eq = EqSettings {
                        enabled: eq.enabled,
                        low_db: eq.low_db.clamp(-6.0, 6.0),
                        mid_db: eq.mid_db.clamp(-6.0, 6.0),
                        high_db: eq.high_db.clamp(-6.0, 6.0),
                    };
                }
                if let Some(comp) = fx_patch.compressor {
                    track.fx.compressor = CompressorSettings {
                        enabled: comp.enabled,
                        amount: comp.amount.clamp(0.0, 1.0),
                        makeup_db: comp.makeup_db.clamp(-3.0, 6.0),
                    };
                }
                if let Some(dn_patch) = fx_patch.denoise {
                    if let Some(en) = dn_patch.enabled {
                        track.fx.denoise.enabled = en;
                    }
                    if let Some(st) = dn_patch.strength {
                        track.fx.denoise.strength = st.clamp(0.0, 1.0);
                    }
                    if let Some(hp) = dn_patch.high_pass_enabled {
                        track.fx.denoise.high_pass_enabled = hp;
                    }
                }
            }
        }
        p.clone()
    };

    let ui_proj = project_for_ui(&updated);
    let inner_bg = Arc::clone(&inner);
    let app_bg = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        inner_bg.save_current_project();
        if needs_engine_sync {
            inner_bg.sync_engine(None, Some(&app_bg));
        }
    });

    Ok(ui_proj)
}

#[tauri::command]
pub async fn delete_take(
    track_id: String,
    take_id: String,
    app: AppHandle,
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
                inner
                    .denoised_cache
                    .lock()
                    .unwrap()
                    .retain(|(tid, _), _| tid != &removed.id);
                let _ = fs::remove_file(takes_dir(&dir).join(&removed.file_name));
                if track.active_take_id.as_deref() == Some(take_id.as_str()) {
                    track.active_take_id = track.takes.last().map(|t| t.id.clone());
                }
            }
            inner
                .save_locked_project(&dir, &p)
                .map_err(|e| e.to_string())?;
            p.clone()
        };

        inner.sync_engine(None, Some(&app));
        Ok(project_for_ui(&updated))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn transport_play(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        inner.sync_engine(None, Some(&app));
        inner.engine.play();
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn transport_stop(state: State<'_, AppState>) -> Result<(), String> {
    state.0.engine.stop_playback();
    Ok(())
}

#[tauri::command]
pub fn transport_seek(seconds: f64, state: State<'_, AppState>) {
    let samples = (seconds.max(0.0) * PROJECT_SAMPLE_RATE as f64).round() as i64;
    state.0.engine.seek_samples(samples);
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
pub async fn transport_start_record(
    track_id: String,
    app: AppHandle,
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

        inner.sync_engine(Some(&track_id), Some(&app));
        inner
            .engine
            .start_recording(track_id, dir, take_number, latency_ms, pre_delay, count_in)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn transport_stop_record(
    save: bool,
    app: AppHandle,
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
                inner
                    .save_locked_project(&dir, &p)
                    .map_err(|e| e.to_string())?;
            }
            p.clone()
        };
        Ok::<Project, String>(updated)
    })
    .await
    .map_err(|e| e.to_string())??;

    let inner_bg = Arc::clone(&state.0);
    let app_bg = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        inner_bg.sync_engine(None, Some(&app_bg));
    });

    Ok(project_for_ui(&updated))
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
    app: AppHandle,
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
        inner.sync_engine(None, Some(&app));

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
        let ready = inner.export_ready_buffers(&project);
        export_mixdown_with_progress(
            &dir,
            &project,
            &PathBuf::from(output_path),
            normalize,
            &ready,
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
