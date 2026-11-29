use std::sync::{Mutex, MutexGuard};

/// Structured domain error serialized as a human-readable string across the Tauri IPC boundary.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Pista no encontrada: {0}")]
    TrackNotFound(String),
    #[error("{0}")]
    Project(String),
    #[error("{0}")]
    Audio(String),
    #[error("{0}")]
    Export(String),
    #[error("{0}")]
    Calibration(String),
    #[error("{0}")]
    Cancelled(String),
    #[error("Error de E/S: {0}")]
    Io(#[from] std::io::Error),
    #[error("Error de serialización: {0}")]
    Serialization(#[from] serde_json::Error),
    #[error("Error interno de estado ({0})")]
    StateLock(&'static str),
    #[error("Error en tarea en segundo plano: {0}")]
    BackgroundTask(String),
}

impl serde::Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::ser::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

/// Acquires a `Mutex` without panicking on poison, returning a typed `AppError::StateLock`.
pub fn lock_mutex<'a, T>(mutex: &'a Mutex<T>, label: &'static str) -> AppResult<MutexGuard<'a, T>> {
    mutex.lock().map_err(|_| AppError::StateLock(label))
}

/// Acquires a `Mutex` in infallible paths (telemetry, coalesced flush) by recovering poisoned state.
pub fn lock_mutex_or_recover<'a, T>(mutex: &'a Mutex<T>) -> MutexGuard<'a, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_error_serializes_to_readable_string_for_ipc() {
        let err = AppError::TrackNotFound("track-9".to_string());
        let json = serde_json::to_string(&err).expect("serialize AppError");
        assert_eq!(json, "\"Pista no encontrada: track-9\"");

        let cancelled = AppError::Cancelled("Captura cancelada.".to_string());
        assert_eq!(
            serde_json::to_string(&cancelled).expect("serialize Cancelled"),
            "\"Captura cancelada.\""
        );
    }
}
