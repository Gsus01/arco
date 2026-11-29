use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::error::{AppError, AppResult, lock_mutex};
use crate::project::{ExportSummary, export_mixdown_with_progress, file_slug};
use crate::state::{AppState, ExportProgressEvent};

/// Exports the mixdown to `output_path`, or — when the platform has no save dialog
/// (Android) — to `<app cache>/exports/<project>.wav`, ready for the share sheet.
#[tauri::command]
pub async fn export_project_wav(
    output_path: Option<String>,
    normalize: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<ExportSummary> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = lock_mutex(&inner.project_dir, "project_dir")?.clone();
        let project = lock_mutex(&inner.project, "project")?.clone();
        let output = match output_path {
            Some(path) => PathBuf::from(path),
            None => {
                let exports = app
                    .path()
                    .app_cache_dir()
                    .map_err(|e| AppError::Export(e.to_string()))?
                    .join("exports");
                std::fs::create_dir_all(&exports)?;
                exports.join(format!("{}.wav", file_slug(&project.name)))
            }
        };
        let ready = inner.export_ready_buffers(&project);
        export_mixdown_with_progress(
            &dir,
            &project,
            &output,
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
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}
