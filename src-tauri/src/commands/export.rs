use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

use crate::error::{AppError, AppResult, lock_mutex};
use crate::project::{
    ExportSummary, Project, Take, Track, export_mixdown_with_progress, export_single_track_wav,
    file_slug, takes_dir,
};
use crate::state::{AppState, ExportProgressEvent};
use crate::video::{
    IndividualAudioMode, IndividualVideoExportSettings, VideoCollageSettings, VideoExportSummary,
    compute_layout, compute_video_alignment, is_safe_take_file_name, sanitize_hex_color,
};

#[cfg(desktop)]
use crate::video::ffmpeg::{
    CollageTrackInput, build_collage_ffmpeg_args, build_individual_ffmpeg_args, find_system_font,
    resolve_ffmpeg_path, run_ffmpeg_with_progress,
};

#[cfg(target_os = "android")]
use crate::commands::mobile::render_video_android;
#[cfg(target_os = "android")]
use crate::video::{AndroidRenderCellSpec, AndroidRenderSpec};

fn emit_progress(app: &AppHandle, progress: f32, stage: impl Into<String>) {
    let _ = app.emit(
        "arco:export-progress",
        ExportProgressEvent {
            progress: progress.clamp(0.0, 1.0),
            stage: stage.into(),
        },
    );
}

struct ActiveVideoTrack<'a> {
    track: &'a Track,
    take: &'a Take,
    video_path: PathBuf,
}

fn collect_active_video_tracks<'a>(
    project_dir: &Path,
    project: &'a Project,
    track_order: &[String],
) -> Vec<ActiveVideoTrack<'a>> {
    let any_solo = project.tracks.iter().any(|t| t.solo);
    let mut found: Vec<ActiveVideoTrack<'a>> = project
        .tracks
        .iter()
        .filter_map(|track| {
            let audible = if any_solo { track.solo } else { !track.muted };
            if !audible {
                return None;
            }
            let take_id = track.active_take_id.as_ref()?;
            let take = track.takes.iter().find(|t| &t.id == take_id)?;
            let vname = take.video_file_name.as_deref()?;
            if !is_safe_take_file_name(vname) {
                return None;
            }
            let video_path = takes_dir(project_dir).join(vname);
            if video_path.is_file() {
                Some(ActiveVideoTrack {
                    track,
                    take,
                    video_path,
                })
            } else {
                None
            }
        })
        .collect();

    if !track_order.is_empty() {
        found.sort_by_key(|item| {
            track_order
                .iter()
                .position(|id| id == &item.track.id)
                .unwrap_or(usize::MAX)
        });
    }
    found
}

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
                fs::create_dir_all(&exports)?;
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
            |progress, stage| emit_progress(&app, progress, stage),
        )
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

/// Renders a multitrack MP4 collage combining all active tracks that have video with the
/// stereo `MixChain` mixdown (FFmpeg sidecar on desktop, hardware MediaCodec/EGL on Android).
#[tauri::command]
pub async fn export_video_collage(
    output_path: Option<String>,
    settings: VideoCollageSettings,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<VideoExportSummary> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = lock_mutex(&inner.project_dir, "project_dir")?.clone();
        let project = lock_mutex(&inner.project, "project")?.clone();

        let active_videos = collect_active_video_tracks(&dir, &project, &settings.track_order);
        if active_videos.is_empty() {
            return Err(AppError::Export(
                "No hay pistas activas con vídeo para montar.".to_string(),
            ));
        }

        let output = match output_path {
            Some(path) => PathBuf::from(path),
            None => {
                let exports = app
                    .path()
                    .app_cache_dir()
                    .map_err(|e| AppError::Export(e.to_string()))?
                    .join("exports");
                fs::create_dir_all(&exports)?;
                exports.join(format!("{}_video.mp4", file_slug(&project.name)))
            }
        };

        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent)?;
        }

        emit_progress(&app, 0.04, "Mezclando audio maestro (MixChain)...");
        let temp_wav = std::env::temp_dir().join(format!("arco_mix_{}.wav", Uuid::new_v4()));
        let ready = inner.export_ready_buffers(&project);
        let audio_summary = export_mixdown_with_progress(
            &dir,
            &project,
            &temp_wav,
            settings.normalize_audio,
            &ready,
            |p, stage| emit_progress(&app, 0.04 + p * 0.36, stage),
        )?;

        let (canvas, rects) = compute_layout(
            active_videos.len(),
            settings.aspect_ratio,
            settings.layout,
            settings.border_width,
        );
        let fps = settings.fps.clamp(24, 60);
        let border_color = sanitize_hex_color(&settings.border_color);

        emit_progress(&app, 0.42, "Componiendo vídeo MP4...");

        #[cfg(desktop)]
        let render_result: AppResult<()> = {
            let ffmpeg = resolve_ffmpeg_path()?;
            let inputs: Vec<CollageTrackInput> = active_videos
                .iter()
                .zip(rects.iter().copied())
                .map(|(item, rect)| CollageTrackInput {
                    path: item.video_path.clone(),
                    track_name: item.track.name.clone(),
                    alignment: compute_video_alignment(
                        item.take.video_start_offset_ms,
                        project.latency_compensation_ms,
                        item.track.offset_ms,
                        item.take.video_sync_offset_ms,
                    ),
                    mirrored: item.take.video_mirrored,
                    rect,
                })
                .collect();
            let font = if settings.show_labels {
                find_system_font()
            } else {
                None
            };
            let args = build_collage_ffmpeg_args(
                &inputs,
                &temp_wav,
                &output,
                canvas,
                &border_color,
                settings.show_labels,
                fps,
                audio_summary.duration_secs,
                font.as_deref(),
            );
            run_ffmpeg_with_progress(&ffmpeg, &args, audio_summary.duration_secs, |frac| {
                emit_progress(&app, 0.42 + frac * 0.55, "Renderizando montaje MP4...");
            })
        };

        #[cfg(target_os = "android")]
        let render_result: AppResult<()> = {
            let cells: Vec<AndroidRenderCellSpec> = active_videos
                .iter()
                .zip(rects.iter().copied())
                .map(|(item, rect)| {
                    let alignment = compute_video_alignment(
                        item.take.video_start_offset_ms,
                        project.latency_compensation_ms,
                        item.track.offset_ms,
                        item.take.video_sync_offset_ms,
                    );
                    AndroidRenderCellSpec {
                        video_path: item.video_path.to_string_lossy().to_string(),
                        x: rect.x,
                        y: rect.y,
                        width: rect.width,
                        height: rect.height,
                        trim_start_ms: alignment.trim_start_ms,
                        pad_start_ms: alignment.pad_start_ms,
                        mirrored: item.take.video_mirrored,
                        label: if settings.show_labels {
                            Some(item.track.name.clone())
                        } else {
                            None
                        },
                    }
                })
                .collect();
            let spec = AndroidRenderSpec {
                output_path: output.to_string_lossy().to_string(),
                width: canvas.width,
                height: canvas.height,
                fps,
                duration_secs: audio_summary.duration_secs,
                border_color,
                audio_wav_path: Some(temp_wav.to_string_lossy().to_string()),
                cells,
            };
            render_video_android(&app, &spec)
        };

        let _ = fs::remove_file(&temp_wav);
        render_result?;

        emit_progress(&app, 1.0, "Montaje MP4 completado");
        let output_str = output.to_string_lossy().to_string();
        Ok(VideoExportSummary {
            output_path: output_str.clone(),
            output_files: vec![output_str],
            duration_secs: audio_summary.duration_secs,
            tracks_included: active_videos.len(),
            width: canvas.width,
            height: canvas.height,
        })
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

/// Exports one synchronized MP4 per active video track aligned from `t = 0` of the project,
/// with optional per-track processed audio (or silent) and optional stereo master WAV.
#[tauri::command]
pub async fn export_video_individual(
    output_dir: Option<String>,
    settings: IndividualVideoExportSettings,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<VideoExportSummary> {
    let inner = Arc::clone(&state.0);
    tauri::async_runtime::spawn_blocking(move || {
        let dir = lock_mutex(&inner.project_dir, "project_dir")?.clone();
        let project = lock_mutex(&inner.project, "project")?.clone();

        let active_videos = collect_active_video_tracks(&dir, &project, &[]);
        if active_videos.is_empty() {
            return Err(AppError::Export(
                "No hay pistas activas con vídeo para exportar.".to_string(),
            ));
        }

        let dest_dir = match output_dir {
            Some(path) => PathBuf::from(path),
            None => app
                .path()
                .app_cache_dir()
                .map_err(|e| AppError::Export(e.to_string()))?
                .join("exports")
                .join(file_slug(&project.name)),
        };
        fs::create_dir_all(&dest_dir)?;

        #[cfg(desktop)]
        let ffmpeg = resolve_ffmpeg_path()?;

        let ready = inner.export_ready_buffers(&project);
        let fps = settings.fps.clamp(24, 60);
        let total_steps = active_videos.len() + usize::from(settings.include_master_wav);
        let mut output_files = Vec::with_capacity(total_steps);
        let mut max_duration = 0.0_f64;
        let mut last_width = 1280_u32;
        let mut last_height = 720_u32;

        for (idx, item) in active_videos.iter().enumerate() {
            let step_start = idx as f32 / total_steps as f32;
            #[cfg(desktop)]
            let step_span = 1.0 / total_steps as f32;
            emit_progress(
                &app,
                step_start + 0.02,
                format!(
                    "Exportando pista {} ({}/{})...",
                    item.track.name,
                    idx + 1,
                    active_videos.len()
                ),
            );

            let out_mp4 = dest_dir.join(format!(
                "{:02}_{}.mp4",
                idx + 1,
                file_slug(&item.track.name)
            ));
            let alignment = compute_video_alignment(
                item.take.video_start_offset_ms,
                project.latency_compensation_ms,
                item.track.offset_ms,
                item.take.video_sync_offset_ms,
            );

            let (temp_stem, track_duration) = match settings.audio_mode {
                IndividualAudioMode::TrackAudio => {
                    let stem_path =
                        std::env::temp_dir().join(format!("arco_stem_{}.wav", Uuid::new_v4()));
                    let sum = export_single_track_wav(
                        &dir,
                        &project,
                        item.track,
                        &stem_path,
                        settings.normalize_audio,
                        &ready,
                    )?;
                    (Some(stem_path), sum.duration_secs)
                }
                IndividualAudioMode::Silent => {
                    let offset_secs = (item.track.offset_ms as f64 / 1000.0).max(0.0);
                    (None, (item.take.duration_secs + offset_secs).max(0.2))
                }
            };
            max_duration = max_duration.max(track_duration);

            let clip_w = item.take.video_width.unwrap_or(1280).max(2) & !1;
            let clip_h = item.take.video_height.unwrap_or(720).max(2) & !1;
            last_width = clip_w;
            last_height = clip_h;

            #[cfg(desktop)]
            let render_res: AppResult<()> = {
                let args = build_individual_ffmpeg_args(
                    &item.video_path,
                    temp_stem.as_deref(),
                    &out_mp4,
                    alignment,
                    item.take.video_mirrored,
                    fps,
                    track_duration,
                );
                run_ffmpeg_with_progress(&ffmpeg, &args, track_duration, |frac| {
                    emit_progress(
                        &app,
                        step_start + frac * step_span * 0.95,
                        format!(
                            "Codificando {} ({}/{})...",
                            item.track.name,
                            idx + 1,
                            active_videos.len()
                        ),
                    );
                })
            };

            #[cfg(target_os = "android")]
            let render_res: AppResult<()> = {
                let spec = AndroidRenderSpec {
                    output_path: out_mp4.to_string_lossy().to_string(),
                    width: clip_w,
                    height: clip_h,
                    fps,
                    duration_secs: track_duration,
                    border_color: "#000000".to_string(),
                    audio_wav_path: temp_stem.as_ref().map(|p| p.to_string_lossy().to_string()),
                    cells: vec![AndroidRenderCellSpec {
                        video_path: item.video_path.to_string_lossy().to_string(),
                        x: 0,
                        y: 0,
                        width: clip_w,
                        height: clip_h,
                        trim_start_ms: alignment.trim_start_ms,
                        pad_start_ms: alignment.pad_start_ms,
                        mirrored: item.take.video_mirrored,
                        label: None,
                    }],
                };
                render_video_android(&app, &spec)
            };

            if let Some(stem) = temp_stem {
                let _ = fs::remove_file(stem);
            }
            render_res?;
            output_files.push(out_mp4.to_string_lossy().to_string());
        }

        if settings.include_master_wav {
            let step_start = active_videos.len() as f32 / total_steps as f32;
            let step_span = 1.0 / total_steps as f32;
            let wav_path = dest_dir.join(format!("{}_master.wav", file_slug(&project.name)));
            let wav_summary = export_mixdown_with_progress(
                &dir,
                &project,
                &wav_path,
                settings.normalize_audio,
                &ready,
                |p, stage| emit_progress(&app, step_start + p * step_span, stage),
            )?;
            max_duration = max_duration.max(wav_summary.duration_secs);
            output_files.push(wav_path.to_string_lossy().to_string());
        }

        emit_progress(&app, 1.0, "Pistas sincronizadas exportadas");
        Ok(VideoExportSummary {
            output_path: dest_dir.to_string_lossy().to_string(),
            output_files,
            duration_secs: max_duration,
            tracks_included: active_videos.len(),
            width: last_width,
            height: last_height,
        })
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}
