//! Mobile-only platform services (microphone permission, share sheet, Downloads).
//! On Android they are served by the Kotlin `ArcoPlugin` that lives in
//! `src-tauri/gen/android/app/src/main/java/dev/arco/recorder/ArcoPlugin.kt`.

use std::sync::Arc;
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, State, Wry};

use crate::error::{AppError, AppResult};
use crate::state::AppState;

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

fn existing_wav(path: &str) -> AppResult<()> {
    let p = std::path::Path::new(path);
    let is_wav = p
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("wav"));
    if is_wav && p.is_file() {
        Ok(())
    } else {
        Err(AppError::Export(format!(
            "No existe el WAV exportado: {path}"
        )))
    }
}

/// Opens the Android share sheet (ACTION_SEND) for an exported WAV.
#[tauri::command]
pub async fn share_file(path: String, app: AppHandle) -> AppResult<()> {
    existing_wav(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "android")]
        {
            run_android::<serde_json::Value>(
                &app,
                "shareFile",
                serde_json::json!({ "path": path, "mimeType": "audio/wav" }),
            )
            .map(|_| ())
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (path, app);
            unsupported()
        }
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

/// Copies an exported WAV into the public Downloads folder; returns where it landed.
#[tauri::command]
pub async fn save_to_downloads(path: String, app: AppHandle) -> AppResult<String> {
    existing_wav(&path)?;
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
                serde_json::json!({ "path": path, "mimeType": "audio/wav" }),
            )
            .map(|s| s.location)
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (path, app);
            unsupported()
        }
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}
