pub mod persistence;
pub mod sync;

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Condvar, Mutex};
use tauri::{AppHandle, Emitter};

/// In-flight streaming video clip written incrementally to `takes/` while recording.
pub struct PendingVideoCapture {
    pub id: String,
    pub path: PathBuf,
    pub extension: String,
    pub file: File,
}

use crate::audio::AudioConfig;
use crate::audio::engine::AudioEngine;
use crate::error::lock_mutex_or_recover;
use crate::project::{
    Project, default_project, default_projects_root, load_project, new_project_dir,
    storage::create_project_file,
};

pub(crate) type DenoiseKey = (String, String);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressEvent {
    pub progress: f32,
    pub stage: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FxProcessingEvent {
    pub busy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceState {
    pub project_dir: String,
    pub project: Project,
    pub audio_config: AudioConfig,
}

/// Strips heavy 1025-bin raw FFT noise_profile vectors before sending Project over IPC
/// (React only needs the compact 48-band `profile_meta`). Raw profiles stay intact in memory & project.json.
pub fn project_for_ui(p: &Project) -> Project {
    let mut ui = p.clone();
    ui.denoise.noise_profile = None;
    for tr in &mut ui.tracks {
        tr.fx.denoise.noise_profile = None;
    }
    ui
}

/// Forks current project-level Global FX settings into `track` if it is still inheriting global FX,
/// so editing a per-track module causes zero sudden jump in sound.
pub fn ensure_custom_track_fx(project: &mut Project, track_id: &str) -> bool {
    let g_rev = project.reverb;
    let g_eq = project.master_eq;
    let g_comp = project.master_compressor;
    let g_dn = project.denoise.clone();
    let Some(track) = project.tracks.iter_mut().find(|t| t.id == track_id) else {
        return false;
    };
    if !track.fx.use_custom {
        track.fx.reverb = g_rev;
        track.fx.eq = g_eq;
        track.fx.compressor = g_comp;
        track.fx.denoise = g_dn;
        track.fx.use_custom = true;
    }
    true
}

pub struct AppStateInner {
    pub project_dir: Mutex<PathBuf>,
    pub project: Mutex<Project>,
    /// Held by the thread currently flushing background saves; lets rapid slider edits
    /// collapse into a single disk write instead of one write per event.
    pub(crate) save_mutex: Mutex<()>,
    /// A background save was requested and has not been written yet.
    pub(crate) save_dirty: AtomicBool,
    /// Monotonic id of project snapshots, taken while holding the `project` lock, so a
    /// snapshot with a higher id is never older than one with a lower id.
    pub(crate) snapshot_seq: AtomicU64,
    /// Serializes every write of project.json (dir + snapshot id of the last write) so
    /// concurrent saves never race on the temp file nor overwrite newer data with older.
    pub(crate) disk_writer: Mutex<Option<(PathBuf, u64)>>,
    /// Untouched raw take audio buffers (48 kHz mono f32).
    pub take_buffers: Mutex<HashMap<String, Arc<Vec<f32>>>>,
    /// Non-destructive denoised cache keyed by `(take_id, denoise_cache_key)`.
    pub(crate) denoised_cache: Mutex<HashMap<DenoiseKey, Arc<Vec<f32>>>>,
    /// Denoise passes currently being computed, so overlapping syncs never duplicate FFT work.
    pub(crate) denoise_inflight: Mutex<HashSet<DenoiseKey>>,
    /// Signalled whenever passes leave `denoise_inflight`.
    pub(crate) denoise_done: Condvar,
    /// Monotonic id assigned before reading the project and its audio.
    pub(crate) sync_generation: AtomicU64,
    /// Serializes engine snapshots and their processing events in generation order.
    pub(crate) published_sync_generation: Mutex<u64>,
    pub engine: AudioEngine,
    /// Folder holding the in-app project library (one sub-folder per project).
    pub projects_root: PathBuf,
    /// Active streaming video capture file (written chunk-by-chunk off the UI thread).
    pub pending_video: Mutex<Option<PendingVideoCapture>>,
}

#[derive(Clone)]
pub struct AppState(pub Arc<AppStateInner>);

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

fn initial_project(root: &std::path::Path) -> (PathBuf, Project) {
    let dir = root.join("MiArregloViolin");
    if let Ok(project) = load_project(&dir) {
        return (dir, project);
    }
    let project = default_project("Nuevo proyecto");
    if create_project_file(&dir, &project).is_ok() {
        return (dir, project);
    }
    // Never let autosave overwrite an unreadable or newer-format project.
    let fresh = new_project_dir(root, "Nuevo proyecto");
    let _ = create_project_file(&fresh, &project);
    (fresh, project)
}

impl AppState {
    pub fn new() -> Self {
        Self::with_projects_root(default_projects_root())
    }

    /// Initializes application state rooted at `projects_root` (clean seam for mobile/Android
    /// app-scoped storage and isolated tests).
    pub fn with_projects_root(projects_root: PathBuf) -> Self {
        let (default_dir, project) = initial_project(&projects_root);
        let engine = AudioEngine::new();
        let inner = Arc::new(AppStateInner {
            project_dir: Mutex::new(default_dir),
            project: Mutex::new(project),
            save_mutex: Mutex::new(()),
            save_dirty: AtomicBool::new(false),
            snapshot_seq: AtomicU64::new(0),
            disk_writer: Mutex::new(None),
            take_buffers: Mutex::new(HashMap::new()),
            denoised_cache: Mutex::new(HashMap::new()),
            denoise_inflight: Mutex::new(HashSet::new()),
            denoise_done: Condvar::new(),
            sync_generation: AtomicU64::new(0),
            published_sync_generation: Mutex::new(0),
            engine,
            projects_root,
            pending_video: Mutex::new(None),
        });
        Self(inner)
    }
}

impl AppStateInner {
    pub fn workspace_snapshot(&self) -> WorkspaceState {
        let (project_dir, project) = {
            let dir = lock_mutex_or_recover(&self.project_dir);
            let p = lock_mutex_or_recover(&self.project);
            (dir.to_string_lossy().to_string(), project_for_ui(&p))
        };
        WorkspaceState {
            project_dir,
            project,
            audio_config: self.engine.get_config(),
        }
    }

    pub(crate) fn emit_fx_busy(&self, app: Option<&AppHandle>, busy: bool) {
        if let Some(h) = app {
            let _ = h.emit("arco:fx-processing", FxProcessingEvent { busy });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unreadable_default_is_not_an_autosave_target() {
        let root = std::env::temp_dir().join(format!("arco_test_{}", uuid::Uuid::new_v4()));
        let (dir, _) = initial_project(&root);
        let file = dir.join("project.json");
        std::fs::write(&file, "{").unwrap();
        let (fresh, _) = initial_project(&root);
        assert_ne!(dir, fresh);
        assert_eq!(std::fs::read_to_string(file).unwrap(), "{");
        std::fs::remove_dir_all(root).unwrap();
    }
}
