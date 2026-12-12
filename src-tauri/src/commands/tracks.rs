use std::fs;
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, State};
use uuid::Uuid;

use crate::audio::fx::TrackFxConfig;
use crate::commands::TrackPatch;
use crate::error::{AppError, AppResult, lock_mutex};
use crate::project::{Project, Take, Track, clamp_compressor, clamp_eq, clamp_reverb, takes_dir};
use crate::state::{AppState, AppStateInner, ensure_custom_track_fx, project_for_ui};
use crate::video::is_safe_take_file_name;

#[tauri::command]
pub fn set_selected_track(track_id: Option<String>, state: State<'_, AppState>) {
    state.0.engine.set_selected_track(track_id);
}

#[tauri::command]
pub async fn add_track(
    name: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Project> {
    let inner = Arc::clone(&state.0);
    let updated = {
        let mut p = lock_mutex(&inner.project, "project")?;
        let next_num = p.tracks.len() + 1;
        let track = Track {
            id: Uuid::new_v4().to_string(),
            name: name.unwrap_or_else(|| format!("Violín {next_num}")),
            gain: 0.85,
            pan: 0.0,
            muted: false,
            solo: false,
            offset_ms: 0.0,
            fx: TrackFxConfig::default(),
            takes: Vec::new(),
            active_take_id: None,
        };
        p.tracks.push(track);
        inner.mark_dirty();
        p.clone()
    };

    let ui_proj = project_for_ui(&updated);
    let inner_bg = Arc::clone(&inner);
    let app_bg = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        inner_bg.autosave(&app_bg);
        inner_bg.sync_engine(None, Some(&app_bg));
    });

    Ok(ui_proj)
}

#[tauri::command]
pub async fn delete_track(
    track_id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Project> {
    delete_media(Arc::clone(&state.0), app, track_id, None).await
}

#[tauri::command]
pub async fn update_track(
    track_id: String,
    patch: TrackPatch,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Project> {
    let inner = Arc::clone(&state.0);
    // Renaming a track does not change what the engine plays: skip the engine re-sync.
    let needs_engine_sync = patch.gain.is_some()
        || patch.pan.is_some()
        || patch.muted.is_some()
        || patch.solo.is_some()
        || patch.offset_ms.is_some()
        || patch.active_take_id.is_some()
        || patch.fx.is_some();

    let updated = {
        let mut p = lock_mutex(&inner.project, "project")?;
        if !p.tracks.iter().any(|t| t.id == track_id) {
            return Err(AppError::TrackNotFound(track_id));
        }

        if let Some(ref fx_patch) = patch.fx
            && fx_patch.reset_all != Some(true)
        {
            let editing_modules = fx_patch.reverb.is_some()
                || fx_patch.eq.is_some()
                || fx_patch.compressor.is_some()
                || fx_patch.denoise.is_some();
            if editing_modules {
                ensure_custom_track_fx(&mut p, &track_id);
            }
        }

        let track = p
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or_else(|| AppError::TrackNotFound(track_id.clone()))?;

        if let Some(name) = patch.name {
            track.name = name;
        }
        if let Some(gain) = patch.gain {
            track.gain = gain.clamp(0.0, 2.0);
        }
        if let Some(pan) = patch.pan {
            track.pan = pan.clamp(-1.0, 1.0);
        }
        if let Some(muted) = patch.muted {
            track.muted = muted;
        }
        if let Some(solo) = patch.solo {
            track.solo = solo;
        }
        if let Some(offset_ms) = patch.offset_ms {
            track.offset_ms = offset_ms.clamp(-200.0, 200.0);
        }
        if let Some(active_take_id) = patch.active_take_id {
            track.active_take_id = active_take_id;
        }
        if let Some(fx_patch) = patch.fx {
            if fx_patch.reset_all == Some(true) {
                track.fx = TrackFxConfig::default();
            } else {
                if let Some(bypass) = fx_patch.bypass {
                    track.fx.bypass = bypass;
                }
                if let Some(rev) = fx_patch.reverb {
                    track.fx.reverb = clamp_reverb(rev);
                }
                if let Some(eq) = fx_patch.eq {
                    track.fx.eq = clamp_eq(eq);
                }
                if let Some(comp) = fx_patch.compressor {
                    track.fx.compressor = clamp_compressor(comp);
                }
                if let Some(dn_patch) = fx_patch.denoise {
                    if let Some(en) = dn_patch.enabled {
                        track.fx.denoise.enabled = en;
                    }
                    if let Some(st) = dn_patch.strength {
                        track.fx.denoise.strength = st.clamp(0.0, 1.0);
                    }
                    if let Some(hp) = dn_patch.high_pass_enabled {
                        track.fx.denoise.high_pass_enabled = hp;
                    }
                    if let Some(declip_en) = dn_patch.declip_enabled {
                        track.fx.denoise.declip_enabled = declip_en;
                    }
                    if let Some(declip_str) = dn_patch.declip_strength {
                        track.fx.denoise.declip_strength = declip_str.clamp(0.0, 1.0);
                    }
                }
            }
        }
        inner.mark_dirty();
        p.clone()
    };

    let ui_proj = project_for_ui(&updated);
    let inner_bg = Arc::clone(&inner);
    let app_bg = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        inner_bg.autosave(&app_bg);
        if needs_engine_sync {
            inner_bg.sync_engine(None, Some(&app_bg));
        }
    });

    Ok(ui_proj)
}

#[tauri::command]
pub async fn delete_take(
    track_id: String,
    take_id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Project> {
    delete_media(Arc::clone(&state.0), app, track_id, Some(take_id)).await
}

async fn delete_media(
    inner: Arc<AppStateInner>,
    app: AppHandle,
    track_id: String,
    take_id: Option<String>,
) -> AppResult<Project> {
    tauri::async_runtime::spawn_blocking(move || {
        let (dir, updated, removed) = {
            let dir = lock_mutex(&inner.project_dir, "project_dir")?;
            let mut project = lock_mutex(&inner.project, "project")?;
            let removed = commit_removal(&mut project, &track_id, take_id.as_deref(), |next| {
                inner.save_locked_project(&dir, next)
            })?;
            (dir.clone(), project_for_ui(&project), removed)
        };
        for take in removed {
            inner.evict_take_cache(&take.id);
            remove_unused_file(&dir, &updated, &take.file_name);
            if let Some(video) = take.video_file_name {
                remove_unused_file(&dir, &updated, &video);
            }
        }
        inner.sync_engine(None, Some(&app));
        Ok(updated)
    })
    .await
    .map_err(|e| AppError::BackgroundTask(e.to_string()))?
}

fn commit_removal(
    project: &mut Project,
    track_id: &str,
    take_id: Option<&str>,
    save: impl FnOnce(&Project) -> AppResult<()>,
) -> AppResult<Vec<Take>> {
    // Publish the edit and release media for deletion only after the new manifest is saved.
    let mut next = project.clone();
    let index = next
        .tracks
        .iter()
        .position(|t| t.id == track_id)
        .ok_or_else(|| AppError::TrackNotFound(track_id.into()))?;
    let removed = if let Some(id) = take_id {
        let track = &mut next.tracks[index];
        let pos = track
            .takes
            .iter()
            .position(|t| t.id == id)
            .ok_or_else(|| AppError::Project(format!("Toma no encontrada: {id}")))?;
        let take = track.takes.remove(pos);
        if track.active_take_id.as_deref() == Some(id) {
            track.active_take_id = track.takes.last().map(|t| t.id.clone());
        }
        vec![take]
    } else {
        next.tracks.remove(index).takes
    };
    save(&next)?;
    *project = next;
    Ok(removed)
}

pub(super) fn remove_unused_file(dir: &Path, project: &Project, name: &str) {
    if !is_safe_take_file_name(name)
        || project.tracks.iter().flat_map(|t| &t.takes).any(|take| {
            take.file_name.eq_ignore_ascii_case(name)
                || take
                    .video_file_name
                    .as_deref()
                    .is_some_and(|video| video.eq_ignore_ascii_case(name))
        })
    {
        return;
    }
    let _ = fs::remove_file(takes_dir(dir).join(name));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::default_project;

    #[test]
    fn failed_removals_keep_the_active_take_and_track() {
        let mut project = default_project("Prueba");
        let track = &mut project.tracks[0];
        let id = track.id.clone();
        track.takes.push(
            serde_json::from_value(serde_json::json!({
                "id": "a", "fileName": "a.wav", "name": "Toma", "durationSecs": 1,
                "createdAt": 0, "peaks": []
            }))
            .unwrap(),
        );
        track.active_take_id = Some("a".into());
        for target in [Some("a"), None] {
            let result = commit_removal(&mut project, &id, target, |_| {
                Err(AppError::Project("disco lleno".into()))
            });
            assert!(result.is_err());
            assert_eq!(project.tracks[0].active_take_id.as_deref(), Some("a"));
            assert_eq!(project.tracks[0].takes[0].id, "a");
        }
        let removed = commit_removal(&mut project, &id, Some("a"), |_| Ok(())).unwrap();
        assert_eq!(removed[0].file_name, "a.wav");
        assert!(project.tracks[0].active_take_id.is_none());
    }

    #[test]
    fn shared_media_is_only_removed_after_the_last_reference() {
        let dir = std::env::temp_dir().join(format!("arco_test_{}", Uuid::new_v4()));
        crate::project::ensure_project_dir(&dir).unwrap();
        let wav = takes_dir(&dir).join("a.wav");
        fs::write(&wav, b"recording").unwrap();
        let mut project = default_project("Prueba");
        project.tracks[0].takes.push(
            serde_json::from_value(serde_json::json!({
                "id": "other", "fileName": "a.wav", "name": "Toma", "durationSecs": 1,
                "createdAt": 0, "peaks": []
            }))
            .unwrap(),
        );
        remove_unused_file(&dir, &project, "a.wav");
        assert!(wav.exists());
        project.tracks[0].takes.clear();
        remove_unused_file(&dir, &project, "a.wav");
        assert!(!wav.exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
