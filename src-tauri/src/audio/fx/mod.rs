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
    /// When true, this track plays 100% raw/dry (ignores global reverb, global denoise, and track FX).
    #[serde(default)]
    pub bypass: bool,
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
            bypass: false,
            reverb_send: 1.0,
            eq: EqSettings::default(),
            compressor: CompressorSettings::default(),
            denoise_override: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn track_fx_config_deserializes_legacy_json_without_bypass() {
        let legacy = r#"{"reverbSend": 0.75}"#;
        let parsed: TrackFxConfig = serde_json::from_str(legacy).expect("legacy track fx json");
        assert!(!parsed.bypass);
        assert!((parsed.reverb_send - 0.75).abs() < 1e-6);
        assert!(!parsed.eq.enabled);
        assert!(!parsed.compressor.enabled);
        assert!(parsed.denoise_override.is_none());

        let with_bypass = r#"{"bypass": true}"#;
        let parsed2: TrackFxConfig = serde_json::from_str(with_bypass).expect("bypass json");
        assert!(parsed2.bypass);
        assert!((parsed2.reverb_send - 1.0).abs() < 1e-6);
    }
}
