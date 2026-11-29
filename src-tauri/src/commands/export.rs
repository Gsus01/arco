use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

use crate::error::{AppError, AppResult, lock_mutex};
use crate::project::{ExportSummary, export_mixdown_with_progress};
use crate::state::{AppState, ExportProgressEvent};

#[tauri::command]
pub async fn export_project_wav(
    output_path: String,
    normalize: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<ExportSummary> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = lock_mutex(&inner.project_dir, "project_dir")?.clone();
        let project = lock_mutex(&inner.project, "project")?.clone();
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
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}
