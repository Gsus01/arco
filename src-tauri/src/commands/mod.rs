pub mod audio;
pub mod export;
pub mod fx;
pub mod mobile;
pub mod project;
pub mod tracks;
pub mod transport;
pub mod video;

use serde::Deserialize;

use crate::audio::fx::compressor::CompressorSettings;
use crate::audio::fx::eq::EqSettings;
use crate::audio::reverb::ReverbSettings;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DenoisePatch {
    pub enabled: Option<bool>,
    pub strength: Option<f32>,
    pub high_pass_enabled: Option<bool>,
    pub declip_enabled: Option<bool>,
    pub declip_strength: Option<f32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettingsPatch {
    pub name: Option<String>,
    pub bpm: Option<f32>,
    pub beats_per_bar: Option<u8>,
    pub beat_unit: Option<u8>,
    pub latency_compensation_ms: Option<f32>,
    pub count_in_bars: Option<u8>,
    pub pre_delay_secs: Option<u8>,
    pub metronome_enabled: Option<bool>,
    pub metronome_volume: Option<f32>,
    pub fx_bypass: Option<bool>,
    pub reverb: Option<ReverbSettings>,
    pub denoise: Option<DenoisePatch>,
    pub master_eq: Option<EqSettings>,
    pub master_compressor: Option<CompressorSettings>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackFxPatch {
    pub bypass: Option<bool>,
    pub reverb: Option<ReverbSettings>,
    pub eq: Option<EqSettings>,
    pub compressor: Option<CompressorSettings>,
    pub denoise: Option<DenoisePatch>,
    pub reset_all: Option<bool>,
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackPatch {
    pub name: Option<String>,
    pub gain: Option<f32>,
    pub pan: Option<f32>,
    pub muted: Option<bool>,
    pub solo: Option<bool>,
    pub offset_ms: Option<f32>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub active_take_id: Option<Option<String>>,
    pub fx: Option<TrackFxPatch>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::AudioConfig;
    use crate::project::default_project;
    use crate::state::WorkspaceState;

    #[test]
    fn ipc_camel_case_contract_matches_frontend_types() {
        let ws = WorkspaceState {
            project_dir: "/tmp/demo".to_string(),
            project: default_project("Contrato"),
            audio_config: AudioConfig::default(),
        };
        let value = serde_json::to_value(&ws).expect("serialize WorkspaceState");
        assert!(value.get("projectDir").is_some());
        assert!(value.get("audioConfig").is_some());
        assert!(value["project"].get("beatsPerBar").is_some());
        assert!(value["project"].get("latencyCompensationMs").is_some());
        assert!(value["project"].get("masterEq").is_some());
        assert!(value["project"].get("masterCompressor").is_some());
        assert!(value["project"]["tracks"][0].get("activeTakeId").is_some());

        // Frontend camelCase patch payloads deserialize cleanly
        let settings_patch: ProjectSettingsPatch = serde_json::from_str(
            r#"{"bpm": 112, "beatsPerBar": 3, "fxBypass": true, "denoise": {"highPassEnabled": false, "declipEnabled": true}, "masterEq": {"enabled": true, "lowDb": 1.0, "midDb": -1.0, "highDb": 0.5, "deharsh": 0.4}}"#,
        )
        .expect("deserialize ProjectSettingsPatch");
        assert_eq!(settings_patch.bpm, Some(112.0));
        assert_eq!(settings_patch.beats_per_bar, Some(3));
        assert_eq!(settings_patch.fx_bypass, Some(true));
        assert_eq!(
            settings_patch
                .denoise
                .as_ref()
                .and_then(|d| d.high_pass_enabled),
            Some(false)
        );
        assert_eq!(
            settings_patch
                .denoise
                .as_ref()
                .and_then(|d| d.declip_enabled),
            Some(true)
        );
        assert_eq!(
            settings_patch.master_eq.as_ref().map(|e| e.deharsh),
            Some(0.4)
        );

        let track_patch: TrackPatch = serde_json::from_str(
            r#"{"offsetMs": -4.5, "activeTakeId": null, "fx": {"resetAll": true}}"#,
        )
        .expect("deserialize TrackPatch");
        assert_eq!(track_patch.offset_ms, Some(-4.5));
        assert_eq!(track_patch.active_take_id, Some(None));
        assert_eq!(
            track_patch.fx.as_ref().and_then(|f| f.reset_all),
            Some(true)
        );

        let omitted: TrackPatch = serde_json::from_str(r#"{"muted": true}"#).expect("omitted");
        assert_eq!(omitted.active_take_id, None);
        let selected: TrackPatch =
            serde_json::from_str(r#"{"activeTakeId": "take-2"}"#).expect("selected");
        assert_eq!(selected.active_take_id, Some(Some("take-2".to_string())));
    }
}
