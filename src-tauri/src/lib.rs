pub mod audio;
pub mod commands;
pub mod error;
pub mod metronome;
pub mod project;
pub mod state;
pub mod video;

use state::AppState;
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// Telemetry cadence (~30 fps) and the longest gap between two events when nothing changes.
const TELEMETRY_INTERVAL: Duration = Duration::from_millis(33);
const TELEMETRY_HEARTBEAT: Duration = Duration::from_millis(500);

/// Desktop keeps projects in Documents; mobile uses the app-scoped data dir (Android
/// scoped storage forbids arbitrary paths).
fn projects_root(app: &AppHandle) -> PathBuf {
    #[cfg(mobile)]
    match app.path().app_data_dir() {
        Ok(dir) => return dir.join("ArcoProjects"),
        Err(e) => eprintln!("[Arco] app_data_dir unavailable ({e}); using default root"),
    }
    #[cfg(desktop)]
    let _ = app;
    project::default_projects_root()
}

/// Releases the audio devices while the app is in the background (Android onPause) and
/// reopens them on return; also covers the mic permission dialog round-trip.
fn handle_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    #[cfg(mobile)]
    if let Some(state) = window.try_state::<AppState>() {
        match event {
            tauri::WindowEvent::Suspended => state.0.engine.suspend_for_background(),
            tauri::WindowEvent::Resumed => state.0.engine.resume_from_background(),
            _ => {}
        }
    }
    #[cfg(desktop)]
    let _ = (window, event);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(commands::mobile::init())
        .register_asynchronous_uri_scheme_protocol("arco-media", video::preview::serve)
        .on_window_event(handle_window_event)
        .setup(|app| {
            app.manage(AppState::with_projects_root(projects_root(app.handle())));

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
            commands::project::retry_project_save,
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
            commands::export::export_video_collage,
            commands::export::export_video_individual,
            commands::video::begin_video_capture,
            commands::video::append_video_chunk,
            commands::video::finish_video_capture,
            commands::video::discard_video_capture,
            commands::video::set_take_video_sync_offset,
            commands::project::reveal_in_explorer,
            commands::project::list_library_projects,
            commands::project::create_library_project,
            commands::project::rename_library_project,
            commands::project::delete_library_project,
            commands::mobile::request_microphone_permission,
            commands::mobile::request_camera_permission,
            commands::mobile::share_file,
            commands::mobile::save_to_downloads,
        ])
        .run(tauri::generate_context!())
        .expect("Error ejecutando Arco");
}
