pub mod ffmpeg;
pub mod layout;
pub(crate) mod preview;

use serde::{Deserialize, Serialize};

pub use layout::{
    CanvasSize, CellRect, VideoAlignment, VideoAspectRatio, VideoLayoutPreset, compute_layout,
    compute_video_alignment, resolve_preset, sanitize_hex_color,
};

fn default_border_color() -> String {
    "#111215".to_string()
}

fn default_fps() -> u32 {
    30
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoCollageSettings {
    pub aspect_ratio: VideoAspectRatio,
    #[serde(default)]
    pub layout: VideoLayoutPreset,
    #[serde(default)]
    pub track_order: Vec<String>,
    #[serde(default)]
    pub border_width: u32,
    #[serde(default = "default_border_color")]
    pub border_color: String,
    #[serde(default)]
    pub show_labels: bool,
    #[serde(default = "default_true")]
    pub normalize_audio: bool,
    #[serde(default = "default_fps")]
    pub fps: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IndividualAudioMode {
    #[default]
    TrackAudio,
    Silent,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndividualVideoExportSettings {
    #[serde(default)]
    pub audio_mode: IndividualAudioMode,
    #[serde(default)]
    pub include_master_wav: bool,
    #[serde(default = "default_true")]
    pub normalize_audio: bool,
    #[serde(default = "default_fps")]
    pub fps: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoExportSummary {
    pub output_path: String,
    pub output_files: Vec<String>,
    pub duration_secs: f64,
    pub tracks_included: usize,
    pub width: u32,
    pub height: u32,
}

/// Serialized render specification passed to Kotlin `ArcoPlugin.renderVideo` on Android.
#[cfg(target_os = "android")]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidRenderCellSpec {
    pub video_path: String,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub trim_start_ms: f64,
    pub pad_start_ms: f64,
    pub mirrored: bool,
    pub label: Option<String>,
}

#[cfg(target_os = "android")]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidRenderSpec {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub duration_secs: f64,
    pub border_color: String,
    pub audio_wav_path: Option<String>,
    pub cells: Vec<AndroidRenderCellSpec>,
}

/// Ensures a take file name stays strictly inside `takes/` (no path traversal or separators).
pub fn is_safe_take_file_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.starts_with('.')
}
