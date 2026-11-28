pub mod audio;
pub mod commands;
pub mod metronome;
pub mod project;

use commands::AppState;
use std::thread;
use std::time::Duration;
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::new())
        .setup(|app| {
            let handle = app.handle().clone();
            thread::Builder::new()
                .name("arco-telemetry".to_string())
                .spawn(move || loop {
                    if let Some(state) = handle.try_state::<AppState>() {
                        let snap = state.0.engine.telemetry();
                        let _ = handle.emit("arco:telemetry", &snap);
                    }
                    thread::sleep(Duration::from_millis(33));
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
