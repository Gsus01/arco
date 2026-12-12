use std::fs::{self, File};
use std::io::Write;
use std::sync::Arc;
use tauri::State;
use uuid::Uuid;

use super::tracks::remove_unused_file;
use crate::error::{AppError, AppResult, lock_mutex};
use crate::project::{Project, ensure_project_dir, takes_dir};
use crate::state::{AppState, PendingVideoCapture, project_for_ui};

fn sanitize_video_extension(ext: &str) -> AppResult<&'static str> {
    match ext
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase()
        .as_str()
    {
        "mp4" | "m4v" => Ok("mp4"),
        "webm" => Ok("webm"),
        other => Err(AppError::Project(format!(
            "Extensión de vídeo no soportada: {other}"
        ))),
    }
}

/// Opens a temporary video file inside `takes/` so `MediaRecorder` chunks stream straight to disk.
#[tauri::command]
pub async fn begin_video_capture(
    extension: String,
    state: State<'_, AppState>,
) -> AppResult<String> {
    let ext = sanitize_video_extension(&extension)?;
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = lock_mutex(&inner.project_dir, "project_dir")?.clone();
        ensure_project_dir(&dir)?;

        let capture_id = Uuid::new_v4().to_string();
        let file_name = format!("pending_video_{capture_id}.{ext}");
        let path = takes_dir(&dir).join(&file_name);
        let file = File::create_new(&path)?;

        let mut slot = lock_mutex(&inner.pending_video, "pending_video")?;
        if let Some(stale) = slot.take() {
            drop(stale.file);
            let _ = fs::remove_file(&stale.path);
        }
        *slot = Some(PendingVideoCapture {
            id: capture_id.clone(),
            path,
            extension: ext.to_string(),
            file,
        });
        Ok(capture_id)
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

/// Appends raw binary bytes from `MediaRecorder.ondataavailable` to the active capture file.
#[tauri::command]
pub async fn append_video_chunk(
    request: tauri::ipc::Request<'_>,
    state: State<'_, AppState>,
) -> AppResult<()> {
    let capture_id = request
        .headers()
        .get("x-capture-id")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::Project("Falta la cabecera x-capture-id.".to_string()))?
        .to_string();

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err(AppError::Project(
                "Los fragmentos de vídeo deben enviarse en binario.".to_string(),
            ));
        }
    };

    if bytes.is_empty() {
        return Ok(());
    }

    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let mut slot = lock_mutex(&inner.pending_video, "pending_video")?;
        let pending = slot
            .as_mut()
            .ok_or_else(|| AppError::Project("No hay captura de vídeo activa.".to_string()))?;
        if pending.id != capture_id {
            return Err(AppError::Project(
                "Identificador de captura de vídeo no coincide.".to_string(),
            ));
        }
        pending.file.write_all(&bytes)?;
        Ok(())
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

/// Finalizes the video clip file, links it 1:1 to `take_id` with its sync metadata, and persists `project.json`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn finish_video_capture(
    capture_id: String,
    track_id: String,
    take_id: String,
    video_start_offset_ms: f64,
    width: Option<u32>,
    height: Option<u32>,
    mirrored: bool,
    state: State<'_, AppState>,
) -> AppResult<Project> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let pending = {
            let mut slot = lock_mutex(&inner.pending_video, "pending_video")?;
            match slot.as_ref() {
                Some(p) if p.id == capture_id => slot.take(),
                _ => None,
            }
        };

        let Some(mut pending) = pending else {
            let p = lock_mutex(&inner.project, "project")?.clone();
            return Ok(project_for_ui(&p));
        };

        pending.file.flush()?;
        drop(pending.file);

        let size = fs::metadata(&pending.path).map(|m| m.len()).unwrap_or(0);
        if size == 0 {
            let _ = fs::remove_file(&pending.path);
            let p = lock_mutex(&inner.project, "project")?.clone();
            return Ok(project_for_ui(&p));
        }

        let dir = lock_mutex(&inner.project_dir, "project_dir")?;
        if pending.path.parent() != Some(takes_dir(&dir).as_path()) {
            return Err(AppError::Project(
                "El proyecto cambió durante la captura.".into(),
            ));
        }
        let mut project = lock_mutex(&inner.project, "project")?;
        let mut next = project.clone();
        let take = next
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or(AppError::TrackNotFound(track_id))?
            .takes
            .iter_mut()
            .find(|t| t.id == take_id)
            .ok_or_else(|| AppError::Project(format!("Toma no encontrada: {take_id}")))?;
        // A new capture must never replace a clip still referenced on disk.
        let final_name = format!("take_video_{}.{}", pending.id, pending.extension);
        fs::rename(&pending.path, takes_dir(&dir).join(&final_name))?;
        let previous = take.video_file_name.replace(final_name);
        take.video_start_offset_ms = if video_start_offset_ms.is_finite() {
            video_start_offset_ms.clamp(-60_000.0, 600_000.0)
        } else {
            0.0
        };
        take.video_width = width;
        take.video_height = height;
        take.video_mirrored = mirrored;
        inner.save_locked_project(&dir, &next)?;
        *project = next;
        if let Some(name) = previous {
            remove_unused_file(&dir, &project, &name);
        }
        Ok(project_for_ui(&project))
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

/// Closes and removes an in-progress video clip (e.g. when the user discards a take).
#[tauri::command]
pub async fn discard_video_capture(
    capture_id: String,
    state: State<'_, AppState>,
) -> AppResult<()> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let pending = {
            let mut slot = lock_mutex(&inner.pending_video, "pending_video")?;
            match slot.as_ref() {
                Some(p) if p.id == capture_id => slot.take(),
                _ => None,
            }
        };
        if let Some(pending) = pending {
            drop(pending.file);
            let _ = fs::remove_file(&pending.path);
        }
        Ok(())
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

/// Adjusts the manual video-vs-audio sync offset (`+` delays video, `-` advances) on one take
/// or across every video take in the project, persisting `project.json`.
#[tauri::command]
pub async fn set_take_video_sync_offset(
    track_id: String,
    take_id: String,
    offset_ms: f64,
    apply_to_all: bool,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Project> {
    let safe_offset = if offset_ms.is_finite() {
        offset_ms.clamp(-2000.0, 2000.0)
    } else {
        0.0
    };
    let inner = Arc::clone(&state.0);
    let updated = {
        let mut p = lock_mutex(&inner.project, "project")?;
        if apply_to_all {
            for tr in &mut p.tracks {
                for tk in &mut tr.takes {
                    if tk.video_file_name.is_some() {
                        tk.video_sync_offset_ms = safe_offset;
                    }
                }
            }
        } else {
            let track = p
                .tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| AppError::TrackNotFound(track_id.clone()))?;
            let take = track
                .takes
                .iter_mut()
                .find(|t| t.id == take_id)
                .ok_or_else(|| AppError::Project(format!("Toma no encontrada: {take_id}")))?;
            take.video_sync_offset_ms = safe_offset;
        }
        inner.mark_dirty();
        p.clone()
    };

    tauri::async_runtime::spawn_blocking(move || inner.autosave(&app));

    Ok(project_for_ui(&updated))
}
