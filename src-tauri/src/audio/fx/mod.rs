pub mod compressor;
pub mod eq;

use serde::{Deserialize, Serialize};

use crate::audio::denoise::DenoiseSettings;
use crate::audio::fx::compressor::CompressorSettings;
use crate::audio::fx::eq::EqSettings;

fn default_reverb_send() -> f32 {
    1.0
}

/// Modular per-track FX chain.
/// By default every track is neutral and inherits the global room & noise reduction settings,
/// while allowing surgical per-track EQ, dynamics, custom denoise, or individual reverb send.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackFxConfig {
    /// Per-track send amount to the shared master reverb bus: 0.0 (dry) .. 1.0 (default) .. 1.5 (distant)
    #[serde(default = "default_reverb_send")]
    pub reverb_send: f32,
    #[serde(default)]
    pub eq: EqSettings,
    #[serde(default)]
    pub compressor: CompressorSettings,
    /// When `None`, the track inherits the global project noise reduction settings.
    /// When `Some(...)`, the track uses its own independent noise reduction settings.
    #[serde(default)]
    pub denoise_override: Option<DenoiseSettings>,
}

impl Default for TrackFxConfig {
    fn default() -> Self {
        Self {
            reverb_send: 1.0,
            eq: EqSettings::default(),
            compressor: CompressorSettings::default(),
            denoise_override: None,
        }
    }
}
