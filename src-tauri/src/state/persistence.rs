use std::path::Path;
use std::sync::TryLockError;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter};

use super::AppStateInner;
use crate::error::{AppError, AppResult, lock_mutex_or_recover};
use crate::project::{Project, save_project};

impl AppStateInner {
    /// Writes a project snapshot taken while holding the `project` lock (`p` is the guarded
    /// value). Use this instead of `save_project` for the live project.
    pub fn save_locked_project(&self, dir: &Path, p: &Project) -> AppResult<()> {
        let seq = self.snapshot_seq.fetch_add(1, Ordering::AcqRel) + 1;
        self.write_snapshot(dir, p, seq)
    }

    fn write_snapshot(&self, dir: &Path, p: &Project, seq: u64) -> AppResult<()> {
        let mut last = lock_mutex_or_recover(&self.disk_writer);
        if let Some((last_dir, last_seq)) = last.as_ref()
            && last_dir.as_path() == dir
            && seq <= *last_seq
        {
            // A newer snapshot of this project is already on disk.
            return Ok(());
        }
        save_project(dir, p)?;
        *last = Some((dir.to_path_buf(), seq));
        Ok(())
    }

    /// Mark edits before releasing the project lock, even if the worker has yet to start.
    pub fn mark_dirty(&self) {
        self.save_dirty.store(true, Ordering::Release);
    }

    pub fn report_save_failure(&self, app: &AppHandle, dir: &Path, error: &AppError) {
        self.mark_dirty();
        let _ = app.emit(
            "arco:save-error",
            serde_json::json!({
                "projectDir": dir.to_string_lossy(),
                "message": error.to_string(),
            }),
        );
    }

    /// Concurrent requests coalesce while one worker is flushing.
    pub fn autosave(&self, app: &AppHandle) {
        loop {
            let guard = match self.save_mutex.try_lock() {
                Ok(g) => g,
                Err(TryLockError::Poisoned(p)) => p.into_inner(),
                Err(TryLockError::WouldBlock) => return,
            };
            while self.save_dirty.swap(false, Ordering::AcqRel) {
                let (dir, latest, seq) = {
                    let dir = lock_mutex_or_recover(&self.project_dir);
                    let p = lock_mutex_or_recover(&self.project);
                    (
                        dir.clone(),
                        p.clone(),
                        self.snapshot_seq.fetch_add(1, Ordering::AcqRel) + 1,
                    )
                };
                if let Err(error) = self.write_snapshot(&dir, &latest, seq) {
                    self.report_save_failure(app, &dir, &error);
                    return;
                }
            }
            drop(guard);
            // A request may have arrived between our last check and releasing the lock.
            if !self.save_dirty.load(Ordering::Acquire) {
                return;
            }
        }
    }

    /// The caller holds save_mutex, project_dir and project (in that order).
    pub fn flush_pending(&self, dir: &Path, project: &Project) -> AppResult<()> {
        if self.save_dirty.load(Ordering::Acquire) {
            self.save_locked_project(dir, project)?;
            self.save_dirty.store(false, Ordering::Release);
        }
        Ok(())
    }
}
