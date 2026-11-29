use std::sync::Arc;
use tauri::{AppHandle, State};

use crate::audio::calibration::{CalibrationResult, run_loopback_calibration};
use crate::audio::{AudioConfig, AudioDeviceList, list_audio_devices};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

#[tauri::command]
pub async fn list_devices() -> AppResult<AudioDeviceList> {
    tauri::async_runtime::spawn_blocking(list_audio_devices)
        .await
        .map_err(|e| AppError::BackgroundTask(e.to_string()))?
        .map_err(|e| AppError::Audio(e.to_string()))
}

#[tauri::command]
pub async fn set_audio_config(
    config: AudioConfig,
    state: State<'_, AppState>,
) -> AppResult<AudioConfig> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        inner.engine.set_config(config)?;
        Ok(inner.engine.get_config())
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

#[tauri::command]
pub async fn run_latency_calibration(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<CalibrationResult> {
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

        cal_result.map_err(|e| AppError::Calibration(e.to_string()))
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}
