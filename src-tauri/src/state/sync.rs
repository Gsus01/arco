use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use tauri::AppHandle;

use super::{AppStateInner, DenoiseKey};
use crate::audio::denoise::{DenoiseSettings, restore_audio};
use crate::error::lock_mutex_or_recover;
use crate::project::{
    PROJECT_SAMPLE_RATE, Project, effective_denoise, read_wav_mono, takes_dir, track_to_mix_track,
};

/// Denoised buffers kept in RAM beyond the ones the current project is actually using.
/// Entries the project uses are never evicted. Lower budget on Android prevents OOM.
#[cfg(target_os = "android")]
const DENOISE_CACHE_BUDGET_SAMPLES: usize = 16 * 1024 * 1024;
#[cfg(not(target_os = "android"))]
const DENOISE_CACHE_BUDGET_SAMPLES: usize = 64 * 1024 * 1024;
const DENOISE_CACHE_MAX_ENTRIES: usize = 36;

fn denoise_cache_key(d: &DenoiseSettings) -> String {
    let prof_sig: u64 = if let Some(p) = &d.noise_profile {
        // 64-bit FNV-1a across all bins so high-frequency profile edits always invalidate cache.
        let mut h: u64 = 0xcbf29ce484222325;
        for &bin in p {
            h ^= bin.to_bits() as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        h ^ (p.len() as u64)
    } else {
        0
    };
    format!(
        "{}:{:.3}:{}:{}:{:.3}:{:016x}",
        d.enabled, d.strength, d.high_pass_enabled, d.declip_enabled, d.declip_strength, prof_sig
    )
}

impl AppStateInner {
    pub fn clear_audio_caches(&self) {
        lock_mutex_or_recover(&self.take_buffers).clear();
        lock_mutex_or_recover(&self.denoised_cache).clear();
    }

    pub fn evict_take_cache(&self, take_id: &str) {
        lock_mutex_or_recover(&self.take_buffers).remove(take_id);
        lock_mutex_or_recover(&self.denoised_cache).retain(|(tid, _), _| tid != take_id);
    }

    /// Buffers already in RAM that the export can use as-is (per active take id): the
    /// denoised version when the take's effective denoise is on and cached for the current
    /// settings, otherwise the raw take. Saves re-reading every WAV and re-running denoise.
    pub fn export_ready_buffers(&self, project: &Project) -> HashMap<String, Arc<Vec<f32>>> {
        let mut ready = HashMap::new();
        if project.sample_rate != PROJECT_SAMPLE_RATE {
            return ready; // cached buffers are at 48 kHz; let the export decode from disk
        }
        let raw = lock_mutex_or_recover(&self.take_buffers);
        let dn = lock_mutex_or_recover(&self.denoised_cache);
        for track in &project.tracks {
            let Some(take_id) = track.active_take_id.as_ref() else {
                continue;
            };
            let buf = if let Some(eff) = effective_denoise(track, project) {
                dn.get(&(take_id.clone(), denoise_cache_key(eff)))
            } else {
                raw.get(take_id)
            };
            if let Some(buf) = buf
                && !buf.is_empty()
            {
                ready.insert(take_id.clone(), Arc::clone(buf));
            }
        }
        ready
    }

    /// Synchronizes transport settings, master FX, per-track FX, and track buffers with the RT engine.
    /// Multi-track FFT denoising runs in parallel across CPU cores OUTSIDE all mutexes and emits
    /// `arco:fx-processing` so the UI shows a smooth spinner without ever stalling.
    pub fn sync_engine(&self, recording_track_id: Option<&str>, app: Option<&AppHandle>) {
        if let Some(finish) = self.prepare_engine_sync(recording_track_id, app, false) {
            finish(self, app);
        }
    }

    /// Returns pending spectral work, optionally publishing raw audio first for playback.
    pub fn prepare_engine_sync(
        &self,
        recording_track_id: Option<&str>,
        app: Option<&AppHandle>,
        publish_pending: bool,
    ) -> Option<impl FnOnce(&Self, Option<&AppHandle>) + Send + 'static> {
        let my_gen = self.sync_generation.fetch_add(1, Ordering::AcqRel) + 1;

        let (dir, project) = {
            let dir = lock_mutex_or_recover(&self.project_dir);
            (dir.clone(), lock_mutex_or_recover(&self.project).clone())
        };

        // While a take is being recorded its track must stay muted even when this sync was
        // triggered by an unrelated edit, or the previous take would play into the mic.
        let engine_rec_id = if recording_track_id.is_none() {
            self.engine.recording_track_id()
        } else {
            None
        };
        let effective_rec_id = recording_track_id.or(engine_rec_id.as_deref());

        let mut raw_per_track: Vec<Option<(String, Arc<Vec<f32>>)>> =
            Vec::with_capacity(project.tracks.len());

        for track in &project.tracks {
            let Some(ref take_id) = track.active_take_id else {
                raw_per_track.push(None);
                continue;
            };
            let cached_raw = lock_mutex_or_recover(&self.take_buffers)
                .get(take_id)
                .cloned();
            let raw_arc = if let Some(buf) = cached_raw {
                buf
            } else if let Some(take) = track.takes.iter().find(|t| &t.id == take_id) {
                let path = takes_dir(&dir).join(&take.file_name);
                match read_wav_mono(&path, PROJECT_SAMPLE_RATE) {
                    Ok(data) => {
                        let arc = Arc::new(data);
                        // Don't repopulate the cache with a project that was closed meanwhile.
                        if *lock_mutex_or_recover(&self.project_dir) == dir {
                            lock_mutex_or_recover(&self.take_buffers)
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

        let mut published = lock_mutex_or_recover(&self.published_sync_generation);
        {
            let dn_guard = lock_mutex_or_recover(&self.denoised_cache);
            let mut inflight = lock_mutex_or_recover(&self.denoise_inflight);
            for (idx, (track, raw_opt)) in
                project.tracks.iter().zip(raw_per_track.iter()).enumerate()
            {
                let Some((take_id, raw_arc)) = raw_opt else {
                    resolved.push(Arc::new(Vec::new()));
                    continue;
                };
                if raw_arc.is_empty() {
                    resolved.push(Arc::clone(raw_arc));
                    continue;
                }
                let Some(eff_dn) = effective_denoise(track, &project) else {
                    resolved.push(Arc::clone(raw_arc));
                    continue;
                };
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

        let mut tracks: Vec<_> = project
            .tracks
            .iter()
            .zip(&resolved)
            .zip(&raw_per_track)
            .map(|((track, samples), raw)| {
                let is_rec_target = effective_rec_id == Some(track.id.as_str());
                let mut loaded = track_to_mix_track(
                    track,
                    PROJECT_SAMPLE_RATE,
                    Arc::clone(samples),
                    is_rec_target,
                );
                if let Some((_, raw)) = raw
                    && !Arc::ptr_eq(raw, samples)
                {
                    loaded.denoise_source = Some(Arc::clone(raw));
                }
                loaded
            })
            .collect();
        let busy = !jobs.is_empty() || !waits.is_empty();
        if *published < my_gen {
            *published = my_gen;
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
            if publish_pending || !busy {
                self.engine.set_tracks(if busy {
                    tracks.clone()
                } else {
                    std::mem::take(&mut tracks)
                });
            }
            self.emit_fx_busy(app, busy);
        }
        drop(published);

        busy.then_some(move |state: &Self, app: Option<&AppHandle>| {
            // Compute cache misses in parallel across CPU cores outside all locks
            if !jobs.is_empty() {
                let job_keys: Vec<DenoiseKey> = jobs.iter().map(|j| j.1.clone()).collect();
                let results: Vec<(usize, DenoiseKey, Arc<Vec<f32>>)> = std::thread::scope(|s| {
                    let handles: Vec<_> = jobs
                        .into_iter()
                        .map(|(idx, cache_key, raw_arc, eff_dn)| {
                            s.spawn(move || {
                                let clean =
                                    Arc::new(restore_audio(&raw_arc, PROJECT_SAMPLE_RATE, &eff_dn));
                                (idx, cache_key, clean)
                            })
                        })
                        .collect();
                    handles.into_iter().filter_map(|h| h.join().ok()).collect()
                });

                let still_current = state.sync_generation.load(Ordering::Acquire) == my_gen;
                let current_dir = lock_mutex_or_recover(&state.project_dir);
                {
                    // Results are valid for their (take, settings) key whatever the generation,
                    // so keep them: newer syncs with the same settings wait for / reuse them.
                    let mut dn_guard = lock_mutex_or_recover(&state.denoised_cache);
                    for (idx, cache_key, clean) in results {
                        resolved[idx] = Arc::clone(&clean);
                        if *current_dir == dir {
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
                    let mut inflight = lock_mutex_or_recover(&state.denoise_inflight);
                    for k in &job_keys {
                        inflight.remove(k);
                    }
                }
                state.denoise_done.notify_all();
            }

            if !waits.is_empty() {
                {
                    let mut inflight = lock_mutex_or_recover(&state.denoise_inflight);
                    while waits.iter().any(|(_, k)| inflight.contains(k)) {
                        inflight = state
                            .denoise_done
                            .wait(inflight)
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                    }
                }
                let dn_guard = lock_mutex_or_recover(&state.denoised_cache);
                for (idx, k) in &waits {
                    if let Some(hit) = dn_guard.get(k) {
                        resolved[*idx] = Arc::clone(hit);
                    }
                }
            }

            let published = lock_mutex_or_recover(&state.published_sync_generation);
            if *published == my_gen {
                for (track, samples) in tracks.iter_mut().zip(resolved) {
                    if !Arc::ptr_eq(&track.samples, &samples) {
                        track.denoise_source = Some(std::mem::replace(&mut track.samples, samples));
                    }
                }
                state.engine.set_tracks(tracks);
                state.emit_fx_busy(app, false);
            }
        })
    }
}
