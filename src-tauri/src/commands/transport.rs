use std::sync::Arc;
use tauri::{AppHandle, State};

use crate::audio::engine::TelemetrySnapshot;
use crate::error::{AppError, AppResult, lock_mutex};
use crate::project::{PROJECT_SAMPLE_RATE, Project};
use crate::state::{AppState, project_for_ui};

#[tauri::command]
pub async fn transport_play(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let finish = inner.prepare_engine_sync(None, Some(&app), true);
        inner.engine.play();
        if let Some(finish) = finish {
            tauri::async_runtime::spawn_blocking(move || finish(&inner, Some(&app)));
        }
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))
}

#[tauri::command]
pub async fn transport_stop(state: State<'_, AppState>) -> AppResult<()> {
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
) -> AppResult<()> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = lock_mutex(&inner.project_dir, "project_dir")?.clone();
        let (take_number, latency_ms, pre_delay, count_in) = {
            let p = lock_mutex(&inner.project, "project")?;
            let track = p
                .tracks
                .iter()
                .find(|t| t.id == track_id)
                .ok_or_else(|| AppError::TrackNotFound(track_id.clone()))?;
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
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

#[tauri::command]
pub async fn transport_stop_record(
    save: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Project> {
    let inner = Arc::clone(&state.0);
    let updated = tauri::async_runtime::spawn_blocking(move || {
        let result = inner.engine.stop_recording(save)?;

        let updated = {
            let dir = lock_mutex(&inner.project_dir, "project_dir")?;
            let mut p = lock_mutex(&inner.project, "project")?;
            if let Some((track_id, take, aligned_samples)) = result {
                let take_id = take.id.clone();
                lock_mutex(&inner.take_buffers, "take_buffers")?
                    .insert(take_id.clone(), Arc::new(aligned_samples));

                if let Some(track) = p.tracks.iter_mut().find(|t| t.id == track_id) {
                    track.takes.push(take);
                    track.active_take_id = Some(take_id);
                }
                if let Err(error) = inner.save_locked_project(&dir, &p) {
                    // The WAV is already on disk. Keep the new take available for a retry.
                    inner.report_save_failure(&app, &dir, &error);
                    return Err(error);
                }
            }
            p.clone()
        };
        if let Some(finish) = inner.prepare_engine_sync(None, Some(&app), true) {
            tauri::async_runtime::spawn_blocking(move || finish(&inner, Some(&app)));
        }
        Ok::<Project, AppError>(updated)
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))??;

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
