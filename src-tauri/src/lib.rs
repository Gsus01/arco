pub mod audio;
pub mod commands;
pub mod metronome;
pub mod project;

use commands::AppState;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

/// Telemetry cadence (~30 fps) and the longest gap between two events when nothing changes.
const TELEMETRY_INTERVAL: Duration = Duration::from_millis(33);
const TELEMETRY_HEARTBEAT: Duration = Duration::from_millis(500);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::new())
        .setup(|app| {
            // Decode the project's takes (and run any denoise pass) off the startup path so
            // the window shows up immediately; commands that need the buffers sync on demand.
            let inner = Arc::clone(&app.state::<AppState>().0);
            let sync_handle = app.handle().clone();
            thread::Builder::new()
                .name("arco-initial-sync".to_string())
                .spawn(move || inner.sync_engine(None, Some(&sync_handle)))?;

            let handle = app.handle().clone();
            thread::Builder::new()
                .name("arco-telemetry".to_string())
                .spawn(move || {
                    let mut last_sent = None;
                    let mut last_sent_at = Instant::now();
                    loop {
                        if let Some(state) = handle.try_state::<AppState>() {
                            let snap = state.0.engine.telemetry();
                            // Skip identical snapshots (idle transport, silent input) so the
                            // UI isn't re-rendered 30 times a second for nothing.
                            let changed = last_sent.as_ref() != Some(&snap);
                            if changed || last_sent_at.elapsed() >= TELEMETRY_HEARTBEAT {
                                let _ = handle.emit("arco:telemetry", &snap);
                                last_sent = Some(snap);
                                last_sent_at = Instant::now();
                            }
                        }
                        thread::sleep(TELEMETRY_INTERVAL);
                    }
                })?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_workspace_state,
            commands::set_selected_track,
            commands::list_devices,
            commands::set_audio_config,
            commands::create_project,
            commands::open_project,
            commands::update_project_settings,
            commands::capture_noise_profile,
            commands::cancel_noise_capture,
            commands::clear_noise_profile,
            commands::add_track,
            commands::delete_track,
            commands::update_track,
            commands::delete_take,
            commands::transport_play,
            commands::transport_stop,
            commands::transport_seek,
            commands::transport_start_record,
            commands::transport_stop_record,
            commands::metronome_preview_start,
            commands::metronome_preview_stop,
            commands::reset_input_clip,
            commands::get_telemetry,
            commands::run_latency_calibration,
            commands::export_project_wav,
            commands::reveal_in_explorer,
        ])
        .run(tauri::generate_context!())
        .expect("Error ejecutando Arco");
}
