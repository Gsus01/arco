pub mod compressor;
pub mod eq;

use serde::{Deserialize, Serialize};

use crate::audio::denoise::DenoiseSettings;
use crate::audio::fx::compressor::CompressorSettings;
use crate::audio::fx::eq::EqSettings;
use crate::audio::reverb::ReverbSettings;

/// Modular per-track FX chain — structurally identical to the Global FX chain.
/// When `use_custom == false`, the track follows the project's Global FX seamlessly.
/// When `use_custom == true`, the track runs its own independent 4-module FX rack
/// (reverb, denoise, EQ, compressor) without being double-processed by Global FX.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackFxConfig {
    /// When true, this track plays 100% original/dry (skips both global and custom FX).
    #[serde(default)]
    pub bypass: bool,
    /// False = inherits Global FX; True = uses this track's own 4 FX modules below.
    #[serde(default)]
    pub use_custom: bool,
    #[serde(default)]
    pub reverb: ReverbSettings,
    #[serde(default)]
    pub eq: EqSettings,
    #[serde(default)]
    pub compressor: CompressorSettings,
    #[serde(default)]
    pub denoise: DenoiseSettings,
}

impl Default for TrackFxConfig {
    fn default() -> Self {
        Self {
            bypass: false,
            use_custom: false,
            reverb: ReverbSettings::default(),
            eq: EqSettings::default(),
            compressor: CompressorSettings::default(),
            denoise: DenoiseSettings::default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn track_fx_config_deserializes_legacy_and_custom_json() {
        // Older project.json format with reverbSend / denoiseOverride still loads safely
        let legacy = r#"{"reverbSend": 0.75, "denoiseOverride": null}"#;
        let parsed: TrackFxConfig = serde_json::from_str(legacy).expect("legacy track fx json");
        assert!(!parsed.bypass);
        assert!(!parsed.use_custom);
        assert!(!parsed.eq.enabled);
        assert!(!parsed.compressor.enabled);
        assert!(!parsed.reverb.enabled);

        let custom = r#"{"bypass": true, "useCustom": true}"#;
        let parsed2: TrackFxConfig = serde_json::from_str(custom).expect("custom json");
        assert!(parsed2.bypass);
        assert!(parsed2.use_custom);
    }
}
