use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

use crate::audio::denoise::DenoiseSettings;
use crate::audio::fx::TrackFxConfig;
use crate::audio::fx::chain::{MasterFxParams, MixTrack};
use crate::audio::fx::compressor::CompressorSettings;
use crate::audio::fx::eq::EqSettings;
use crate::audio::reverb::ReverbSettings;

pub const PROJECT_SAMPLE_RATE: u32 = 48_000;
pub const WAVEFORM_BUCKETS: usize = 600;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Take {
    pub id: String,
    pub name: String,
    pub file_name: String,
    pub duration_secs: f64,
    pub peaks: Vec<f32>,
    pub created_at: u64,
    /// Optional video clip stored in `takes/` linked 1:1 to this take.
    #[serde(default)]
    pub video_file_name: Option<String>,
    /// Elapsed ms from the start of the video clip to audio capture `t = 0`
    /// (before latency compensation and per-track offset).
    #[serde(default)]
    pub video_start_offset_ms: f64,
    /// User fine-tuning offset in ms for video relative to audio (`+` delays video, `-` advances).
    #[serde(default)]
    pub video_sync_offset_ms: f64,
    #[serde(default)]
    pub video_width: Option<u32>,
    #[serde(default)]
    pub video_height: Option<u32>,
    #[serde(default)]
    pub video_mirrored: bool,
    /// Peak input level in dBFS measured on save.
    #[serde(default)]
    pub peak_db: Option<f32>,
    /// Number of clipped samples detected in the raw take on save.
    #[serde(default)]
    pub clipped_samples: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub name: String,
    pub gain: f32,
    /// Stereo pan from -1.0 (left) to +1.0 (right).
    pub pan: f32,
    pub muted: bool,
    pub solo: bool,
    /// Non-destructive per-track fine timing nudge in milliseconds.
    pub offset_ms: f32,
    #[serde(default)]
    pub fx: TrackFxConfig,
    pub takes: Vec<Take>,
    pub active_take_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub version: u32,
    pub name: String,
    pub bpm: f32,
    pub beats_per_bar: u8,
    pub beat_unit: u8,
    pub sample_rate: u32,
    pub latency_compensation_ms: f32,
    pub count_in_bars: u8,
    pub pre_delay_secs: u8,
    pub metronome_enabled: bool,
    pub metronome_volume: f32,
    #[serde(default)]
    pub fx_bypass: bool,
    #[serde(default)]
    pub reverb: ReverbSettings,
    #[serde(default)]
    pub denoise: DenoiseSettings,
    #[serde(default)]
    pub master_eq: EqSettings,
    #[serde(default)]
    pub master_compressor: CompressorSettings,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSummary {
    pub output_path: String,
    pub duration_secs: f64,
    pub peak_db: f32,
    pub tracks_included: usize,
}

pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn default_project(name: &str) -> Project {
    let default_pans = [-0.25_f32, 0.25, -0.45, 0.45];
    let tracks = (1..=4)
        .map(|i| Track {
            id: Uuid::new_v4().to_string(),
            name: format!("Violín {i}"),
            gain: 0.85,
            pan: default_pans[i - 1],
            muted: false,
            solo: false,
            offset_ms: 0.0,
            fx: TrackFxConfig::default(),
            takes: Vec::new(),
            active_take_id: None,
        })
        .collect();

    Project {
        version: 1,
        name: name.to_string(),
        bpm: 100.0,
        beats_per_bar: 4,
        beat_unit: 4,
        sample_rate: PROJECT_SAMPLE_RATE,
        latency_compensation_ms: 25.0,
        count_in_bars: 1,
        pre_delay_secs: 2,
        metronome_enabled: true,
        metronome_volume: 0.7,
        fx_bypass: false,
        reverb: ReverbSettings::default(),
        denoise: DenoiseSettings::default(),
        master_eq: EqSettings::default(),
        master_compressor: CompressorSettings::default(),
        tracks,
    }
}

/// Constant-power stereo pan law: pan in [-1.0, 1.0].
#[inline]
pub fn pan_gains(pan: f32) -> (f32, f32) {
    let clamped = pan.clamp(-1.0, 1.0);
    let angle = (clamped + 1.0) * 0.25 * std::f32::consts::PI;
    (angle.cos(), angle.sin())
}

/// Resolves the effective restoration (denoise and/or de-clip) settings for `track`
/// (returns `None` when bypassed or both are disabled).
pub fn effective_denoise<'a>(
    track: &'a Track,
    project: &'a Project,
) -> Option<&'a DenoiseSettings> {
    if track.fx.bypass {
        return None;
    }
    if track.fx.use_custom {
        (track.fx.denoise.enabled || track.fx.denoise.declip_enabled).then_some(&track.fx.denoise)
    } else if !project.fx_bypass && (project.denoise.enabled || project.denoise.declip_enabled) {
        Some(&project.denoise)
    } else {
        None
    }
}

/// Maps a domain `Track` + audio buffer into the unified `MixTrack` used by RT and export.
pub fn track_to_mix_track(
    track: &Track,
    sample_rate: u32,
    samples: Arc<Vec<f32>>,
    force_mute: bool,
) -> MixTrack {
    let offset_samples = ((track.offset_ms as f64 / 1000.0) * sample_rate as f64).round() as i64;
    let (pan_l, pan_r) = pan_gains(track.pan);
    MixTrack {
        id: track.id.clone(),
        gain: track.gain,
        pan: track.pan,
        pan_l,
        pan_r,
        muted: track.muted || force_mute,
        solo: if force_mute { false } else { track.solo },
        offset_samples,
        fx_bypass: track.fx.bypass,
        use_custom: track.fx.use_custom,
        reverb: track.fx.reverb,
        eq: track.fx.eq,
        compressor: track.fx.compressor,
        samples,
        denoise_source: None,
    }
}

/// Maps project-level Global FX settings into `MasterFxParams` for the unified DSP chain.
pub fn project_master_fx(project: &Project) -> MasterFxParams {
    MasterFxParams {
        bypass: project.fx_bypass,
        reverb: project.reverb,
        eq: project.master_eq,
        compressor: project.master_compressor,
    }
}

pub fn clamp_reverb(rev: ReverbSettings) -> ReverbSettings {
    ReverbSettings {
        enabled: rev.enabled,
        mix: rev.mix.clamp(0.0, 0.70),
        room_size: rev.room_size.clamp(0.15, 0.92),
        pre_delay_ms: rev.pre_delay_ms.clamp(0.0, 60.0),
        damping: rev.damping.clamp(0.0, 0.90),
    }
}

pub fn clamp_eq(eq: EqSettings) -> EqSettings {
    EqSettings {
        enabled: eq.enabled,
        low_db: eq.low_db.clamp(-6.0, 6.0),
        mid_db: eq.mid_db.clamp(-6.0, 6.0),
        high_db: eq.high_db.clamp(-6.0, 6.0),
        low_cut_hz: eq.low_cut_hz.clamp(0.0, 200.0),
        bell_hz: eq.bell_hz.clamp(120.0, 8000.0),
        bell_q: eq.bell_q.clamp(0.5, 8.0),
        bell_db: eq.bell_db.clamp(-12.0, 6.0),
        deharsh_hz: eq.deharsh_hz.clamp(1800.0, 8000.0),
        deharsh: eq.deharsh.clamp(0.0, 1.0),
    }
}

pub fn clamp_compressor(comp: CompressorSettings) -> CompressorSettings {
    CompressorSettings {
        enabled: comp.enabled,
        amount: comp.amount.clamp(0.0, 1.0),
        input_db: comp.input_db.clamp(-12.0, 24.0),
        attack_ms: comp.attack_ms.clamp(3.0, 80.0),
        release_ms: comp.release_ms.clamp(45.0, 500.0),
        makeup_db: comp.makeup_db.clamp(-3.0, 6.0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_project_json_without_video_fields_deserializes_cleanly() {
        let legacy_json = r#"{
            "version": 1,
            "name": "Proyecto antiguo",
            "bpm": 96.0,
            "beatsPerBar": 4,
            "beatUnit": 4,
            "sampleRate": 48000,
            "latencyCompensationMs": 22.5,
            "countInBars": 1,
            "preDelaySecs": 2,
            "metronomeEnabled": true,
            "metronomeVolume": 0.7,
            "tracks": [{
                "id": "t1",
                "name": "Violín 1",
                "gain": 0.85,
                "pan": -0.25,
                "muted": false,
                "solo": false,
                "offsetMs": 0.0,
                "takes": [{
                    "id": "take-legacy",
                    "name": "Toma 1",
                    "fileName": "take_1_abcd.wav",
                    "durationSecs": 12.5,
                    "peaks": [0.1, 0.5, 0.8],
                    "createdAt": 1700000000
                }],
                "activeTakeId": "take-legacy"
            }]
        }"#;

        let project: Project =
            serde_json::from_str(legacy_json).expect("legacy project.json must deserialize");
        let take = &project.tracks[0].takes[0];
        assert_eq!(take.id, "take-legacy");
        assert_eq!(take.video_file_name, None);
        assert_eq!(take.video_start_offset_ms, 0.0);
        assert_eq!(take.video_sync_offset_ms, 0.0);
        assert_eq!(take.video_width, None);
        assert_eq!(take.video_height, None);
        assert!(!take.video_mirrored);
    }

    #[test]
    fn take_with_video_metadata_roundtrips_camel_case() {
        let take = Take {
            id: "take-v1".to_string(),
            name: "Toma 2".to_string(),
            file_name: "take_2_1234.wav".to_string(),
            duration_secs: 18.2,
            peaks: vec![0.2, 0.7],
            created_at: 1700000123,
            video_file_name: Some("take_video_1234.mp4".to_string()),
            video_start_offset_ms: 1450.5,
            video_sync_offset_ms: -85.0,
            video_width: Some(1280),
            video_height: Some(720),
            video_mirrored: true,
            peak_db: None,
            clipped_samples: 0,
        };
        let value = serde_json::to_value(&take).expect("serialize Take");
        assert_eq!(value["videoFileName"], "take_video_1234.mp4");
        assert_eq!(value["videoStartOffsetMs"], 1450.5);
        assert_eq!(value["videoSyncOffsetMs"], -85.0);
        assert_eq!(value["videoWidth"], 1280);
        assert_eq!(value["videoHeight"], 720);
        assert_eq!(value["videoMirrored"], true);

        let decoded: Take = serde_json::from_value(value).expect("deserialize Take");
        assert_eq!(
            decoded.video_file_name.as_deref(),
            Some("take_video_1234.mp4")
        );
        assert!((decoded.video_start_offset_ms - 1450.5).abs() < 1e-6);
        assert!((decoded.video_sync_offset_ms + 85.0).abs() < 1e-6);
        assert_eq!(decoded.video_width, Some(1280));
        assert_eq!(decoded.video_height, Some(720));
        assert!(decoded.video_mirrored);
    }
}
