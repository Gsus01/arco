//! In-app project library: projects live as sub-folders of a single root (Documents on
//! desktop, the app-scoped data dir on Android) so mobile never needs a folder picker.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::error::{AppError, AppResult};
use crate::project::model::Project;
use crate::project::storage::project_json_path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEntry {
    pub name: String,
    pub directory: String,
    pub modified_at: u64,
    pub track_count: usize,
    pub take_count: usize,
}

/// Lists every sub-folder of `root` holding a readable project.json, newest first.
pub fn list_projects(root: &Path) -> Vec<ProjectEntry> {
    let Ok(read_dir) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut entries: Vec<ProjectEntry> = read_dir
        .flatten()
        .filter_map(|entry| {
            let dir = entry.path();
            let json_path = project_json_path(&dir);
            let raw = fs::read_to_string(&json_path).ok()?;
            let project: Project = serde_json::from_str(&raw).ok()?;
            let modified_at = fs::metadata(&json_path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_secs());
            Some(ProjectEntry {
                name: project.name,
                directory: dir.to_string_lossy().to_string(),
                modified_at,
                track_count: project.tracks.len(),
                take_count: project.tracks.iter().map(|t| t.takes.len()).sum(),
            })
        })
        .collect();
    entries.sort_by_key(|e| std::cmp::Reverse(e.modified_at));
    entries
}

/// Turns a display name into a portable file/folder name.
pub fn file_slug(name: &str) -> String {
    let slug: String = name
        .trim()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    if slug.trim_matches('_').is_empty() {
        "Proyecto".to_string()
    } else {
        slug
    }
}

/// Picks a free folder for a new project called `name` inside `root`.
pub fn new_project_dir(root: &Path, name: &str) -> PathBuf {
    let base = file_slug(name);
    let mut candidate = root.join(&base);
    let mut n = 2;
    while candidate.exists() {
        candidate = root.join(format!("{base}_{n}"));
        n += 1;
    }
    candidate
}

/// Validates that `directory` is a project folder directly inside `root`. Guards the
/// destructive library commands against arbitrary paths coming over IPC.
pub fn library_project_dir(root: &Path, directory: &str) -> AppResult<PathBuf> {
    let not_in_library =
        || AppError::Project("El proyecto no pertenece a la biblioteca de Arco.".to_string());
    let root = root.canonicalize().map_err(|_| not_in_library())?;
    let dir = Path::new(directory)
        .canonicalize()
        .map_err(|_| not_in_library())?;
    if dir.parent() != Some(root.as_path()) || !project_json_path(&dir).is_file() {
        return Err(not_in_library());
    }
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{default_project, save_project};
    use uuid::Uuid;

    fn temp_root() -> PathBuf {
        let root = std::env::temp_dir().join(format!("arco_library_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create temp root");
        root
    }

    #[test]
    fn library_lists_projects_and_rejects_paths_outside_root() {
        let root = temp_root();
        let dir = new_project_dir(&root, "Dúo / Re menor");
        assert_eq!(dir, root.join("Dúo___Re_menor"));
        save_project(&dir, &default_project("Dúo en Re menor")).expect("save project");
        fs::create_dir_all(root.join("no-project")).expect("create stray dir");

        let listed = list_projects(&root);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "Dúo en Re menor");

        assert!(library_project_dir(&root, &listed[0].directory).is_ok());
        assert!(library_project_dir(&root, &root.to_string_lossy()).is_err());
        assert!(library_project_dir(&root, &root.join("no-project").to_string_lossy()).is_err());
        assert!(library_project_dir(&root, &dir.join("..").join("..").to_string_lossy()).is_err());
        assert_ne!(new_project_dir(&root, "Dúo / Re menor"), dir);

        let _ = fs::remove_dir_all(&root);
    }
}
