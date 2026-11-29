pub mod audio;
pub mod commands;
pub mod error;
pub mod metronome;
pub mod project;
pub mod state;

use state::AppState;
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
            commands::project::get_workspace_state,
            commands::tracks::set_selected_track,
            commands::audio::list_devices,
            commands::audio::set_audio_config,
            commands::project::create_project,
            commands::project::open_project,
            commands::project::update_project_settings,
            commands::fx::capture_noise_profile,
            commands::fx::cancel_noise_capture,
            commands::fx::clear_noise_profile,
            commands::tracks::add_track,
            commands::tracks::delete_track,
            commands::tracks::update_track,
            commands::tracks::delete_take,
            commands::transport::transport_play,
            commands::transport::transport_stop,
            commands::transport::transport_seek,
            commands::transport::transport_start_record,
            commands::transport::transport_stop_record,
            commands::transport::metronome_preview_start,
            commands::transport::metronome_preview_stop,
            commands::transport::reset_input_clip,
            commands::transport::get_telemetry,
            commands::audio::run_latency_calibration,
            commands::export::export_project_wav,
            commands::project::reveal_in_explorer,
        ])
        .run(tauri::generate_context!())
        .expect("Error ejecutando Arco");
}
