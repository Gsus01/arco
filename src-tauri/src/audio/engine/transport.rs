use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use uuid::Uuid;

use super::EngineShared;
use super::capture::ActiveCapture;
use crate::audio::fx::compressor::CompressorSettings;
use crate::audio::fx::eq::EqSettings;
use crate::audio::reverb::ReverbSettings;
use crate::error::{AppResult, lock_mutex};
use crate::metronome::samples_per_beat;
use crate::project::{
    PROJECT_SAMPLE_RATE, Take, WAVEFORM_BUCKETS, compute_peaks, ensure_project_dir, now_unix_secs,
    takes_dir, write_wav_f32_mono,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TransportMode {
    Stopped = 0,
    Playing = 1,
    PreDelay = 2,
    CountingIn = 3,
    Recording = 4,
    MetronomePreview = 5,
}

impl TransportMode {
    pub fn from_u8(v: u8) -> Self {
        match v {
            1 => TransportMode::Playing,
            2 => TransportMode::PreDelay,
            3 => TransportMode::CountingIn,
            4 => TransportMode::Recording,
            5 => TransportMode::MetronomePreview,
            _ => TransportMode::Stopped,
        }
    }
}

/// Moves the transport from `from` to `to` from inside the audio callback, but only if
/// nobody else (e.g. the user pressing Stop/Discard) changed the mode meanwhile.
/// A plain `store` here could resurrect a session that was just stopped.
#[inline]
pub(crate) fn transition_mode(
    shared: &EngineShared,
    mode: &mut TransportMode,
    from: TransportMode,
    to: TransportMode,
) {
    let enables_capture = to == TransportMode::Recording;
    if enables_capture {
        shared.capture_enabled.store(true, Ordering::Release);
    }
    match shared
        .mode
        .compare_exchange(from as u8, to as u8, Ordering::AcqRel, Ordering::Acquire)
    {
        Ok(_) => *mode = to,
        Err(actual) => {
            if enables_capture && actual != TransportMode::Recording as u8 {
                shared.capture_enabled.store(false, Ordering::Release);
            }
            *mode = TransportMode::from_u8(actual);
        }
    }
}

pub(crate) fn update_transport_settings(
    shared: &EngineShared,
    bpm: f32,
    beats_per_bar: u8,
    count_in_bars: u8,
    metronome_enabled: bool,
    metronome_volume: f32,
) {
    shared.bpm_x100.store(
        (bpm.clamp(20.0, 300.0) * 100.0).round() as u32,
        Ordering::Relaxed,
    );
    shared
        .beats_per_bar
        .store(beats_per_bar.clamp(1, 12), Ordering::Relaxed);
    shared
        .count_in_bars
        .store(count_in_bars.min(4), Ordering::Relaxed);
    shared
        .metronome_enabled
        .store(metronome_enabled, Ordering::Relaxed);
    shared.metronome_volume_x1000.store(
        (metronome_volume.clamp(0.0, 1.5) * 1000.0).round() as u32,
        Ordering::Relaxed,
    );
}

pub(crate) fn update_master_fx(
    shared: &EngineShared,
    fx_bypass: bool,
    rev: ReverbSettings,
    master_eq: EqSettings,
    master_comp: CompressorSettings,
) {
    shared.fx_bypass.store(fx_bypass, Ordering::Relaxed);

    shared.reverb_enabled.store(rev.enabled, Ordering::Relaxed);
    shared
        .reverb_mix_bits
        .store(rev.mix.clamp(0.0, 0.75).to_bits(), Ordering::Relaxed);
    shared
        .reverb_room_bits
        .store(rev.room_size.clamp(0.1, 0.94).to_bits(), Ordering::Relaxed);
    shared
        .reverb_damp_bits
        .store(rev.damping.clamp(0.0, 0.92).to_bits(), Ordering::Relaxed);

    shared
        .master_eq_enabled
        .store(master_eq.enabled, Ordering::Relaxed);
    shared.master_eq_low_bits.store(
        master_eq.low_db.clamp(-6.0, 6.0).to_bits(),
        Ordering::Relaxed,
    );
    shared.master_eq_mid_bits.store(
        master_eq.mid_db.clamp(-6.0, 6.0).to_bits(),
        Ordering::Relaxed,
    );
    shared.master_eq_high_bits.store(
        master_eq.high_db.clamp(-6.0, 6.0).to_bits(),
        Ordering::Relaxed,
    );
    shared.master_eq_deharsh_bits.store(
        master_eq.deharsh.clamp(0.0, 1.0).to_bits(),
        Ordering::Relaxed,
    );

    shared
        .master_comp_enabled
        .store(master_comp.enabled, Ordering::Relaxed);
    shared.master_comp_amount_bits.store(
        master_comp.amount.clamp(0.0, 1.0).to_bits(),
        Ordering::Relaxed,
    );
    shared.master_comp_makeup_bits.store(
        master_comp.makeup_db.clamp(-3.0, 6.0).to_bits(),
        Ordering::Relaxed,
    );
}

pub(crate) fn seek_samples(shared: &EngineShared, sample_pos: i64) {
    shared.playhead.store(sample_pos.max(0), Ordering::Release);
    shared.reverb_reset.store(true, Ordering::Release);
}

pub(crate) fn play(shared: &EngineShared) {
    let mode = TransportMode::from_u8(shared.mode.load(Ordering::Acquire));
    if mode == TransportMode::Recording
        || mode == TransportMode::CountingIn
        || mode == TransportMode::PreDelay
    {
        return;
    }
    if shared.playhead.load(Ordering::Acquire) < 0 {
        shared.playhead.store(0, Ordering::Release);
    }
    shared
        .mode
        .store(TransportMode::Playing as u8, Ordering::Release);
}

pub(crate) fn stop_playback(shared: &EngineShared) {
    shared.capture_enabled.store(false, Ordering::Release);
    shared
        .mode
        .store(TransportMode::Stopped as u8, Ordering::Release);
    shared
        .pre_delay_remaining_samples
        .store(0, Ordering::Relaxed);
    shared.reverb_reset.store(true, Ordering::Release);
    shared.output_peak_l_bits.store(0, Ordering::Relaxed);
    shared.output_peak_r_bits.store(0, Ordering::Relaxed);
    shared.track_gr_bits.store(0, Ordering::Relaxed);
    shared.master_gr_bits.store(0, Ordering::Relaxed);
    if shared.playhead.load(Ordering::Acquire) < 0 {
        shared.playhead.store(0, Ordering::Release);
    }
}

pub(crate) fn start_metronome_preview(shared: &EngineShared) {
    let mode = TransportMode::from_u8(shared.mode.load(Ordering::Acquire));
    if mode == TransportMode::Recording
        || mode == TransportMode::CountingIn
        || mode == TransportMode::PreDelay
    {
        return;
    }
    shared.preview_playhead.store(0, Ordering::Release);
    shared
        .mode
        .store(TransportMode::MetronomePreview as u8, Ordering::Release);
}

pub(crate) fn stop_metronome_preview(shared: &EngineShared) {
    let mode = TransportMode::from_u8(shared.mode.load(Ordering::Acquire));
    if mode == TransportMode::MetronomePreview {
        shared
            .mode
            .store(TransportMode::Stopped as u8, Ordering::Release);
    }
}

pub(crate) fn start_recording(
    shared: &EngineShared,
    track_id: String,
    project_dir: PathBuf,
    take_number: usize,
    latency_comp_ms: f32,
    pre_delay_secs: u8,
    count_in_bars: u8,
) -> AppResult<()> {
    stop_playback(shared);

    let latency_comp_samples =
        ((latency_comp_ms.max(0.0) as f64 / 1000.0) * PROJECT_SAMPLE_RATE as f64).round() as usize;

    {
        let mut cap = lock_mutex(&shared.active_capture, "active_capture")?;
        *cap = Some(ActiveCapture::new(
            track_id.clone(),
            project_dir,
            latency_comp_samples,
            take_number,
        ));
    }
    *lock_mutex(&shared.recording_track_id, "recording_track_id")? = Some(track_id);
    shared.recording_samples.store(0, Ordering::Relaxed);
    shared.input_clip.store(false, Ordering::Relaxed);
    shared.input_clip_count.store(0, Ordering::Relaxed);

    let spb = samples_per_beat(shared.bpm(), PROJECT_SAMPLE_RATE);
    let bpb = shared.beats_per_bar.load(Ordering::Relaxed).max(1) as i64;
    let count_in_samples = count_in_bars as i64 * bpb * spb;

    shared.count_in_bars.store(count_in_bars, Ordering::Release);
    shared.playhead.store(-count_in_samples, Ordering::Release);

    if pre_delay_secs > 0 {
        shared.pre_delay_remaining_samples.store(
            pre_delay_secs as i64 * PROJECT_SAMPLE_RATE as i64,
            Ordering::Release,
        );
        shared
            .mode
            .store(TransportMode::PreDelay as u8, Ordering::Release);
    } else if count_in_samples > 0 {
        shared
            .mode
            .store(TransportMode::CountingIn as u8, Ordering::Release);
    } else {
        shared.capture_enabled.store(true, Ordering::Release);
        shared
            .mode
            .store(TransportMode::Recording as u8, Ordering::Release);
    }

    Ok(())
}

pub(crate) fn stop_recording(
    shared: &EngineShared,
    save: bool,
) -> AppResult<Option<(String, Take, Vec<f32>)>> {
    shared.capture_enabled.store(false, Ordering::Release);
    shared
        .mode
        .store(TransportMode::Stopped as u8, Ordering::Release);
    shared
        .pre_delay_remaining_samples
        .store(0, Ordering::Relaxed);
    shared.playhead.store(0, Ordering::Release);
    shared.reverb_reset.store(true, Ordering::Release);
    *lock_mutex(&shared.recording_track_id, "recording_track_id")? = None;

    thread::sleep(Duration::from_millis(25));

    let capture = lock_mutex(&shared.active_capture, "active_capture")?.take();
    shared.recording_samples.store(0, Ordering::Relaxed);

    let Some(cap) = capture else {
        return Ok(None);
    };
    if !save || cap.samples.len() <= cap.latency_comp_samples + 480 {
        return Ok(None);
    }

    // Drop the latency-compensation head in place (no second full-length copy of the take).
    let latency_comp_samples = cap.latency_comp_samples;
    let mut aligned = cap.samples;
    aligned.drain(..latency_comp_samples);
    aligned.shrink_to_fit();

    // Analyze raw pre-fade samples so clip detection sees unaltered take peaks.
    let clip_analysis = crate::audio::declip::analyze_clipping(&aligned);

    // Short 2 ms cosine edge micro-fades prevent clicks from trimming or stopping mid-bow.
    let fade = (PROJECT_SAMPLE_RATE as usize / 500).min(aligned.len() / 2);
    if fade > 0 {
        let len = aligned.len();
        for i in 0..fade {
            let g = 0.5 * (1.0 - (std::f32::consts::PI * (i as f32 + 0.5) / fade as f32).cos());
            aligned[i] *= g;
            aligned[len - 1 - i] *= g;
        }
    }
    let take_id = Uuid::new_v4().to_string();
    let short_id = &take_id[..8];
    let file_name = format!("take_{}_{}.wav", cap.take_number, short_id);
    ensure_project_dir(&cap.project_dir)?;
    let out_path = takes_dir(&cap.project_dir).join(&file_name);
    write_wav_f32_mono(&out_path, &aligned, PROJECT_SAMPLE_RATE)?;

    let duration_secs = aligned.len() as f64 / PROJECT_SAMPLE_RATE as f64;
    let peaks = compute_peaks(&aligned, WAVEFORM_BUCKETS);

    let take = Take {
        id: take_id,
        name: format!("Toma {}", cap.take_number),
        file_name,
        duration_secs,
        peaks,
        created_at: now_unix_secs(),
        video_file_name: None,
        video_start_offset_ms: 0.0,
        video_sync_offset_ms: 0.0,
        video_width: None,
        video_height: None,
        video_mirrored: false,
        peak_db: Some(clip_analysis.peak_db),
        clipped_samples: clip_analysis.clipped_samples,
    };

    Ok(Some((cap.track_id, take, aligned)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn callback_transition_never_resurrects_a_stopped_session() {
        let shared = EngineShared::new();
        // User pressed Stop while the callback was about to leave the count-in.
        shared
            .mode
            .store(TransportMode::Stopped as u8, Ordering::Release);
        let mut local = TransportMode::CountingIn;
        transition_mode(
            &shared,
            &mut local,
            TransportMode::CountingIn,
            TransportMode::Recording,
        );
        assert_eq!(local, TransportMode::Stopped);
        assert_eq!(
            shared.mode.load(Ordering::Acquire),
            TransportMode::Stopped as u8
        );
        assert!(!shared.capture_enabled.load(Ordering::Acquire));

        // Normal path still works.
        shared
            .mode
            .store(TransportMode::CountingIn as u8, Ordering::Release);
        let mut local = TransportMode::CountingIn;
        transition_mode(
            &shared,
            &mut local,
            TransportMode::CountingIn,
            TransportMode::Recording,
        );
        assert_eq!(local, TransportMode::Recording);
        assert!(shared.capture_enabled.load(Ordering::Acquire));
    }
}
