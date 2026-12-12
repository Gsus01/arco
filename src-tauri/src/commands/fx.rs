use std::sync::Arc;
use tauri::{AppHandle, State};

use crate::audio::denoise::{compute_noise_profile, summarize_noise_profile};
use crate::error::{AppError, AppResult, lock_mutex};
use crate::project::{PROJECT_SAMPLE_RATE, Project, now_unix_secs};
use crate::state::{AppState, ensure_custom_track_fx, project_for_ui};

#[tauri::command]
pub fn cancel_noise_capture(state: State<'_, AppState>) {
    state.0.engine.cancel_noise_capture();
}

#[tauri::command]
pub async fn capture_noise_profile(
    track_id: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Project> {
    let inner = Arc::clone(&state.0);
    let updated = tauri::async_runtime::spawn_blocking(move || {
        let original_dir = lock_mutex(&inner.project_dir, "project_dir")?.clone();
        let samples = inner.engine.capture_noise_samples(2.0)?;
        let profile = compute_noise_profile(&samples, PROJECT_SAMPLE_RATE);
        let meta =
            summarize_noise_profile(&samples, &profile, PROJECT_SAMPLE_RATE, now_unix_secs());

        let dir = lock_mutex(&inner.project_dir, "project_dir")?;
        if *dir != original_dir {
            return Err(AppError::Cancelled(
                "Captura cancelada al cambiar de proyecto.".into(),
            ));
        }
        let updated = {
            let mut p = lock_mutex(&inner.project, "project")?;
            if let Some(ref tid) = track_id {
                if !ensure_custom_track_fx(&mut p, tid) {
                    return Err(AppError::TrackNotFound(tid.clone()));
                }
                if let Some(track) = p.tracks.iter_mut().find(|t| &t.id == tid) {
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
            inner.save_locked_project(&dir, &p)?;
            p.clone()
        };
        Ok::<Project, AppError>(updated)
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))??;

    // Return the new spectrum & dBFS floor immediately while parallel FFT denoise runs in background.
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
) -> AppResult<Project> {
    let inner = Arc::clone(&state.0);
    let updated = {
        let mut p = lock_mutex(&inner.project, "project")?;
        if let Some(ref tid) = track_id {
            if ensure_custom_track_fx(&mut p, tid)
                && let Some(track) = p.tracks.iter_mut().find(|t| &t.id == tid)
            {
                track.fx.denoise.noise_profile = None;
                track.fx.denoise.profile_meta = None;
            }
        } else {
            p.denoise.noise_profile = None;
            p.denoise.profile_meta = None;
        }
        inner.mark_dirty();
        p.clone()
    };

    let ui_proj = project_for_ui(&updated);
    let inner_bg = Arc::clone(&inner);
    let app_bg = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        inner_bg.autosave(&app_bg);
        inner_bg.sync_engine(None, Some(&app_bg));
    });

    Ok(ui_proj)
}
