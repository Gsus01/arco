use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, State};

use crate::commands::ProjectSettingsPatch;
use crate::error::{AppError, AppResult, lock_mutex};
use crate::project::{
    Project, clamp_compressor, clamp_eq, clamp_reverb, default_project, ensure_project_dir,
    load_project, save_project,
};
use crate::state::{AppState, WorkspaceState, project_for_ui};

#[tauri::command]
pub fn get_workspace_state(state: State<'_, AppState>) -> WorkspaceState {
    state.0.workspace_snapshot()
}

#[tauri::command]
pub async fn create_project(
    directory: String,
    name: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<WorkspaceState> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        inner.engine.stop_playback();
        let dir = PathBuf::from(directory);
        ensure_project_dir(&dir)?;
        let clean_name = if name.trim().is_empty() {
            "Nuevo proyecto".to_string()
        } else {
            name.trim().to_string()
        };
        let project = default_project(&clean_name);
        save_project(&dir, &project)?;

        *lock_mutex(&inner.project_dir, "project_dir")? = dir;
        *lock_mutex(&inner.project, "project")? = project;
        inner.clear_audio_caches();
        inner.engine.seek_samples(0);
        inner.sync_engine(None, Some(&app));

        Ok(inner.workspace_snapshot())
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

#[tauri::command]
pub async fn open_project(
    directory: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<WorkspaceState> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        inner.engine.stop_playback();
        let dir = PathBuf::from(directory);
        let project = load_project(&dir)?;

        *lock_mutex(&inner.project_dir, "project_dir")? = dir;
        *lock_mutex(&inner.project, "project")? = project;
        inner.clear_audio_caches();
        inner.engine.seek_samples(0);
        inner.sync_engine(None, Some(&app));

        Ok(inner.workspace_snapshot())
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

#[tauri::command]
pub async fn update_project_settings(
    patch: ProjectSettingsPatch,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Project> {
    let inner = Arc::clone(&state.0);
    let needs_buffer_sync = patch.denoise.is_some() || patch.fx_bypass.is_some();

    let updated = {
        let mut p = lock_mutex(&inner.project, "project")?;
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
            p.reverb = clamp_reverb(rev);
        }
        if let Some(eq) = patch.master_eq {
            p.master_eq = clamp_eq(eq);
        }
        if let Some(comp) = patch.master_compressor {
            p.master_compressor = clamp_compressor(comp);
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

    // Persist project.json + run any heavy FFT denoise off the UI thread.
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
pub fn reveal_in_explorer(path: String) -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{path}"))
            .spawn()?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn()?;
    }
    #[cfg(target_os = "linux")]
    {
        let parent = PathBuf::from(&path)
            .parent()
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(&path));
        std::process::Command::new("xdg-open").arg(parent).spawn()?;
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = path;
        return Err(AppError::Project(
            "Abrir en el explorador no está disponible en esta plataforma.".to_string(),
        ));
    }
    Ok(())
}
