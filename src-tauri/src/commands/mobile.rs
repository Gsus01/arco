//! Mobile-only platform services (microphone & camera permissions, share sheet, Downloads,
//! and native hardware MP4 video rendering).
//! On Android they are served by the Kotlin `ArcoPlugin` that lives in
//! `src-tauri/gen/android/app/src/main/java/dev/arco/recorder/ArcoPlugin.kt`.

use std::sync::Arc;
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, State, Wry};

use crate::error::{AppError, AppResult};
use crate::state::AppState;

#[cfg(target_os = "android")]
use crate::video::AndroidRenderSpec;

#[cfg(target_os = "android")]
struct AndroidBridge(tauri::plugin::PluginHandle<Wry>);

/// Registers the Kotlin bridge on Android; a no-op plugin elsewhere.
pub fn init() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("arco-mobile")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                use tauri::Manager;
                let handle = _api.register_android_plugin("dev.arco.recorder", "ArcoPlugin")?;
                _app.manage(AndroidBridge(handle));
            }
            Ok(())
        })
        .build()
}

#[cfg(target_os = "android")]
fn run_android<T: serde::de::DeserializeOwned>(
    app: &AppHandle,
    command: &str,
    payload: serde_json::Value,
) -> AppResult<T> {
    use tauri::Manager;
    let bridge = app
        .try_state::<AndroidBridge>()
        .ok_or_else(|| AppError::Project("Puente Android no inicializado.".to_string()))?;
    bridge
        .0
        .run_mobile_plugin(command, payload)
        .map_err(|e| AppError::Project(e.to_string()))
}

#[cfg(not(target_os = "android"))]
fn unsupported<T>() -> AppResult<T> {
    Err(AppError::Project(
        "Esta acción solo está disponible en Android.".to_string(),
    ))
}

/// Asks for RECORD_AUDIO (no dialog when already granted) and reopens the streams once
/// granted, because AAudio refuses to open the capture stream without it.
#[tauri::command]
pub async fn request_microphone_permission(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<bool> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "android")]
        {
            #[derive(serde::Deserialize)]
            struct PermissionStatus {
                microphone: String,
            }
            let status: PermissionStatus = run_android(
                &app,
                "requestPermissions",
                serde_json::json!({ "permissions": ["microphone"] }),
            )?;
            let granted = status.microphone == "granted";
            if granted && !inner.engine.input_active() {
                inner.engine.reopen_streams()?;
            }
            Ok(granted)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (app, inner);
            Ok(true)
        }
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

/// Asks for CAMERA permission at runtime on Android (never touches audio permissions or AAudio).
#[tauri::command]
pub async fn request_camera_permission(app: AppHandle) -> AppResult<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "android")]
        {
            #[derive(serde::Deserialize)]
            struct PermissionStatus {
                camera: String,
            }
            let status: PermissionStatus = run_android(
                &app,
                "requestPermissions",
                serde_json::json!({ "permissions": ["camera"] }),
            )?;
            Ok(status.camera == "granted")
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = app;
            Ok(true)
        }
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

fn existing_export_mime(path: &str) -> AppResult<&'static str> {
    let p = std::path::Path::new(path);
    if !p.is_file() {
        return Err(AppError::Export(format!(
            "No existe el archivo exportado: {path}"
        )));
    }
    match p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("wav") => Ok("audio/wav"),
        Some("mp4") => Ok("video/mp4"),
        _ => Err(AppError::Export(format!(
            "Formato de archivo exportado no soportado: {path}"
        ))),
    }
}

fn sanitize_sub_dir(sub_dir: Option<String>) -> Option<String> {
    sub_dir.and_then(|raw| {
        let cleaned: String = raw
            .trim()
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-' || *c == ' ')
            .take(48)
            .collect();
        let trimmed = cleaned.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

/// Opens the Android share sheet (ACTION_SEND) for an exported WAV or MP4 file.
#[tauri::command]
pub async fn share_file(path: String, app: AppHandle) -> AppResult<()> {
    let mime_type = existing_export_mime(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "android")]
        {
            run_android::<serde_json::Value>(
                &app,
                "shareFile",
                serde_json::json!({ "path": path, "mimeType": mime_type }),
            )
            .map(|_| ())
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (path, mime_type, app);
            unsupported()
        }
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

/// Copies an exported WAV or MP4 into the public Downloads/Arco (or Downloads/Arco/<subDir>) folder.
#[tauri::command]
pub async fn save_to_downloads(
    path: String,
    sub_dir: Option<String>,
    app: AppHandle,
) -> AppResult<String> {
    let mime_type = existing_export_mime(&path)?;
    let safe_sub = sanitize_sub_dir(sub_dir);
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "android")]
        {
            #[derive(serde::Deserialize)]
            struct Saved {
                location: String,
            }
            run_android::<Saved>(
                &app,
                "saveToDownloads",
                serde_json::json!({
                    "path": path,
                    "mimeType": mime_type,
                    "subDir": safe_sub,
                }),
            )
            .map(|s| s.location)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (path, mime_type, safe_sub, app);
            unsupported()
        }
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

/// Delegates MP4 video composition / synchronized export to Android's hardware MediaCodec + EGL engine.
#[cfg(target_os = "android")]
pub(crate) fn render_video_android(app: &AppHandle, spec: &AndroidRenderSpec) -> AppResult<()> {
    let payload = serde_json::to_value(spec)?;
    run_android::<serde_json::Value>(app, "renderVideo", payload).map(|_| ())
}
