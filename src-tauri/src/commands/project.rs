use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, State};

use crate::commands::ProjectSettingsPatch;
use crate::error::{AppError, AppResult, lock_mutex};
use crate::project::{
    Project, ProjectEntry, clamp_compressor, clamp_eq, clamp_reverb, default_project,
    library_project_dir, list_projects, load_project, new_project_dir, save_project,
    storage::create_project_file,
};
use crate::state::{AppState, AppStateInner, WorkspaceState, project_for_ui};

#[tauri::command]
pub fn get_workspace_state(state: State<'_, AppState>) -> WorkspaceState {
    state.0.workspace_snapshot()
}

#[tauri::command]
pub async fn retry_project_save(state: State<'_, AppState>) -> AppResult<()> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let _writer = lock_mutex(&inner.save_mutex, "save_mutex")?;
        let dir = lock_mutex(&inner.project_dir, "project_dir")?;
        let project = lock_mutex(&inner.project, "project")?;
        inner.flush_pending(&dir, &project)
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

fn clean_project_name(name: &str) -> String {
    if name.trim().is_empty() {
        "Nuevo proyecto".to_string()
    } else {
        name.trim().to_string()
    }
}

/// Makes `dir` + `project` the active workspace and reloads the engine from it.
fn activate_project(
    inner: &AppStateInner,
    dir: PathBuf,
    project: Project,
    create: bool,
    app: &AppHandle,
) -> AppResult<WorkspaceState> {
    {
        let _writer = lock_mutex(&inner.save_mutex, "save_mutex")?;
        let mut current_dir = lock_mutex(&inner.project_dir, "project_dir")?;
        let mut current = lock_mutex(&inner.project, "project")?;
        inner.flush_pending(&current_dir, &current)?;
        if create {
            create_project_file(&dir, &project)?;
        }
        *current_dir = dir;
        *current = project;
    }
    inner.engine.stop_playback();
    inner.clear_audio_caches();
    inner.engine.seek_samples(0);
    inner.sync_engine(None, Some(app));
    Ok(inner.workspace_snapshot())
}

fn create_project_at(
    inner: &AppStateInner,
    dir: PathBuf,
    name: &str,
    app: &AppHandle,
) -> AppResult<WorkspaceState> {
    let project = default_project(&clean_project_name(name));
    activate_project(inner, dir, project, true, app)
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
        create_project_at(&inner, PathBuf::from(directory), &name, &app)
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
        let dir = PathBuf::from(directory);
        if let Ok(canonical) = dir.canonicalize()
            && is_current_project(&inner, &canonical)?
        {
            return Ok(inner.workspace_snapshot());
        }
        let project = load_project(&dir)?;
        activate_project(&inner, dir, project, false, &app)
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

#[tauri::command]
pub fn list_library_projects(state: State<'_, AppState>) -> Vec<ProjectEntry> {
    list_projects(&state.0.projects_root)
}

/// Creates a project inside the in-app library (no folder picker needed, e.g. on Android).
#[tauri::command]
pub async fn create_library_project(
    name: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<WorkspaceState> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = new_project_dir(&inner.projects_root, &clean_project_name(&name));
        create_project_at(&inner, dir, &name, &app)
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

/// True when `dir` (already canonical) is the project currently open.
fn is_current_project(inner: &AppStateInner, dir: &std::path::Path) -> AppResult<bool> {
    let current = lock_mutex(&inner.project_dir, "project_dir")?.clone();
    Ok(current.canonicalize().is_ok_and(|c| c == dir))
}

#[tauri::command]
pub fn rename_library_project(
    directory: String,
    name: String,
    state: State<'_, AppState>,
) -> AppResult<Vec<ProjectEntry>> {
    let inner = &state.0;
    let dir = library_project_dir(&inner.projects_root, &directory)?;
    let name = clean_project_name(&name);
    if is_current_project(inner, &dir)? {
        let current_dir = lock_mutex(&inner.project_dir, "project_dir")?;
        let mut project = lock_mutex(&inner.project, "project")?;
        if current_dir.canonicalize()? != dir {
            return Err(AppError::Project("Ha cambiado el proyecto activo.".into()));
        }
        let mut next = project.clone();
        next.name = name;
        inner.save_locked_project(&current_dir, &next)?;
        *project = next;
    } else {
        let mut project = load_project(&dir)?;
        project.name = name;
        save_project(&dir, &project)?;
    }
    Ok(list_projects(&inner.projects_root))
}

#[tauri::command]
pub fn delete_library_project(
    directory: String,
    state: State<'_, AppState>,
) -> AppResult<Vec<ProjectEntry>> {
    let inner = &state.0;
    let dir = library_project_dir(&inner.projects_root, &directory)?;
    if is_current_project(inner, &dir)? {
        return Err(AppError::Project(
            "No se puede borrar el proyecto abierto. Abre otro proyecto primero.".to_string(),
        ));
    }
    std::fs::remove_dir_all(&dir)?;
    Ok(list_projects(&inner.projects_root))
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
            if let Some(declip_en) = dn.declip_enabled {
                p.denoise.declip_enabled = declip_en;
            }
            if let Some(declip_str) = dn.declip_strength {
                p.denoise.declip_strength = declip_str.clamp(0.0, 1.0);
            }
        }
        inner.mark_dirty();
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
        inner_bg.autosave(&app_bg);
        if needs_buffer_sync {
            inner_bg.sync_engine(None, Some(&app_bg));
        }
    });

    Ok(ui_proj)
}

/// Desktop only: Android has no file explorer to reveal into (the UI offers Share instead).
#[tauri::command]
pub fn reveal_in_explorer(path: String) -> AppResult<()> {
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer")
        .arg(format!("/select,{path}"))
        .spawn()?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg("-R")
        .arg(&path)
        .spawn()?;
    #[cfg(target_os = "linux")]
    {
        let parent = PathBuf::from(&path)
            .parent()
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(&path));
        std::process::Command::new("xdg-open").arg(parent).spawn()?;
    }
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    {
        Ok(())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = path;
        Err(AppError::Project(
            "Abrir en el explorador no está disponible en esta plataforma.".to_string(),
        ))
    }
}
