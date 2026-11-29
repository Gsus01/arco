use std::path::Path;
use std::sync::TryLockError;
use std::sync::atomic::Ordering;

use super::AppStateInner;
use crate::error::{AppResult, lock_mutex_or_recover};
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

    /// Saves the latest in-memory project to disk. Concurrent requests coalesce: if another
    /// thread is already flushing, it will also write the state this caller just produced.
    pub fn save_current_project(&self) {
        self.save_dirty.store(true, Ordering::Release);
        loop {
            let guard = match self.save_mutex.try_lock() {
                Ok(g) => g,
                Err(TryLockError::Poisoned(p)) => p.into_inner(),
                Err(TryLockError::WouldBlock) => return,
            };
            while self.save_dirty.swap(false, Ordering::AcqRel) {
                let dir = lock_mutex_or_recover(&self.project_dir).clone();
                let (latest, seq) = {
                    let p = lock_mutex_or_recover(&self.project);
                    (
                        p.clone(),
                        self.snapshot_seq.fetch_add(1, Ordering::AcqRel) + 1,
                    )
                };
                let _ = self.write_snapshot(&dir, &latest, seq);
            }
            drop(guard);
            // A request may have arrived between our last check and releasing the lock.
            if !self.save_dirty.load(Ordering::Acquire) {
                return;
            }
        }
    }
}
