use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;

use super::EngineShared;
use super::transport::TransportMode;
use crate::error::lock_mutex_or_recover;
use crate::metronome::musical_position;
use crate::project::PROJECT_SAMPLE_RATE;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySnapshot {
    pub mode: TransportMode,
    pub playhead_samples: i64,
    pub playhead_secs: f64,
    pub bar: i32,
    pub beat: u8,
    pub beat_fraction: f32,
    pub pre_delay_remaining_ms: u32,
    pub input_active: bool,
    pub raw_active: bool,
    pub input_peak: f32,
    pub input_rms: f32,
    pub input_clip: bool,
    pub input_clip_count: u64,
    pub output_peak_l: f32,
    pub output_peak_r: f32,
    pub track_gr_db: f32,
    pub guard_gr_db: f32,
    pub master_gr_db: f32,
    pub recording_track_id: Option<String>,
    pub recording_duration_secs: f64,
    pub recording_peaks: Vec<f32>,
    pub total_duration_secs: f64,
}

pub(crate) fn build_telemetry(shared: &EngineShared) -> TelemetrySnapshot {
    let mode = TransportMode::from_u8(shared.mode.load(Ordering::Acquire));
    let playhead_samples = shared.playhead.load(Ordering::Relaxed);
    let preview_samples = shared.preview_playhead.load(Ordering::Relaxed);
    let bpm = shared.bpm();
    let bpb = shared.beats_per_bar.load(Ordering::Relaxed).max(1);
    let pos_source = if mode == TransportMode::MetronomePreview {
        preview_samples
    } else {
        playhead_samples
    };
    let mpos = musical_position(pos_source, bpm, bpb, PROJECT_SAMPLE_RATE);

    let pre_rem_samples = shared
        .pre_delay_remaining_samples
        .load(Ordering::Relaxed)
        .max(0);
    let pre_delay_remaining_ms =
        ((pre_rem_samples as f64 / PROJECT_SAMPLE_RATE as f64) * 1000.0).ceil() as u32;

    let input_peak = f32::from_bits(shared.input_peak_bits.swap(0, Ordering::Relaxed));
    let input_rms = f32::from_bits(shared.input_rms_bits.load(Ordering::Relaxed));
    let input_clip = shared.input_clip.load(Ordering::Relaxed);
    let input_clip_count = shared.input_clip_count.load(Ordering::Relaxed);
    let output_peak_l = f32::from_bits(shared.output_peak_l_bits.load(Ordering::Relaxed));
    let output_peak_r = f32::from_bits(shared.output_peak_r_bits.load(Ordering::Relaxed));
    let track_gr_db = f32::from_bits(shared.track_gr_bits.load(Ordering::Relaxed));
    let master_gr_db = f32::from_bits(shared.master_gr_bits.load(Ordering::Relaxed));

    let recording_track_id = lock_mutex_or_recover(&shared.recording_track_id).clone();
    let rec_samples = shared.recording_samples.load(Ordering::Relaxed);
    let total_samples = shared.total_duration_samples.load(Ordering::Relaxed);

    let recording_peaks = if mode == TransportMode::Recording {
        lock_mutex_or_recover(&shared.active_capture)
            .as_ref()
            .map(|c| c.downsampled_live_peaks())
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    TelemetrySnapshot {
        mode,
        playhead_samples,
        playhead_secs: playhead_samples as f64 / PROJECT_SAMPLE_RATE as f64,
        bar: mpos.bar,
        beat: mpos.beat,
        beat_fraction: mpos.beat_fraction,
        pre_delay_remaining_ms,
        input_active: shared.input_active.load(Ordering::Acquire),
        raw_active: shared.raw_active.load(Ordering::Acquire),
        input_peak,
        input_rms,
        input_clip,
        input_clip_count,
        output_peak_l,
        output_peak_r,
        track_gr_db,
        guard_gr_db: f32::from_bits(shared.guard_gr_bits.load(Ordering::Relaxed)),
        master_gr_db,
        recording_track_id,
        recording_duration_secs: rec_samples as f64 / PROJECT_SAMPLE_RATE as f64,
        recording_peaks,
        total_duration_secs: total_samples as f64 / PROJECT_SAMPLE_RATE as f64,
    }
}
