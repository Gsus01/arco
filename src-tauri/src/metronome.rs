use std::f32::consts::TAU;

#[derive(Debug, Clone, Copy)]
pub struct MetronomeParams {
    pub bpm: f32,
    pub beats_per_bar: u8,
    pub sample_rate: u32,
    pub volume: f32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MusicalPosition {
    /// 1-based bar number for sample_pos >= 0; negative (-count_in..-1) during count-in.
    pub bar: i32,
    /// 1-based beat within the bar (1..=beats_per_bar).
    pub beat: u8,
    /// Fractional progress within the current beat [0.0, 1.0).
    pub beat_fraction: f32,
}

#[inline]
pub fn samples_per_beat(bpm: f32, sample_rate: u32) -> i64 {
    let clamped_bpm = bpm.clamp(20.0, 300.0) as f64;
    ((sample_rate as f64 * 60.0) / clamped_bpm).round().max(1.0) as i64
}

#[inline]
pub fn musical_position(
    sample_pos: i64,
    bpm: f32,
    beats_per_bar: u8,
    sample_rate: u32,
) -> MusicalPosition {
    let spb = samples_per_beat(bpm, sample_rate);
    let bpb = (beats_per_bar.max(1)) as i64;
    let total_beat = sample_pos.div_euclid(spb);
    let sample_in_beat = sample_pos.rem_euclid(spb);
    let beat_in_bar = total_beat.rem_euclid(bpb) as u8 + 1;
    let bar_zero_based = total_beat.div_euclid(bpb) as i32;
    let bar = if bar_zero_based >= 0 {
        bar_zero_based + 1
    } else {
        bar_zero_based
    };
    MusicalPosition {
        bar,
        beat: beat_in_bar,
        beat_fraction: sample_in_beat as f32 / spb as f32,
    }
}

/// Sample-accurate percussive metronome synthesizer.
/// Works seamlessly for both negative count-in positions and positive playback positions.
#[inline]
pub fn sample_at(sample_pos: i64, params: &MetronomeParams) -> f32 {
    if params.volume <= 0.0001 {
        return 0.0;
    }
    let spb = samples_per_beat(params.bpm, params.sample_rate);
    let sample_in_beat = sample_pos.rem_euclid(spb);
    let click_len = ((params.sample_rate as f32) * 0.028) as i64;
    if sample_in_beat >= click_len {
        return 0.0;
    }

    let bpb = (params.beats_per_bar.max(1)) as i64;
    let total_beat = sample_pos.div_euclid(spb);
    let beat_in_bar = total_beat.rem_euclid(bpb);
    let is_accent = beat_in_bar == 0;
    let is_count_in = sample_pos < 0;

    let t = sample_in_beat as f32 / params.sample_rate as f32;
    let attack = (t / 0.0008).min(1.0);

    let (base_freq, harmonic_freq, harmonic_mix, decay_rate, amp) = if is_accent {
        if is_count_in {
            (1560.0_f32, 3120.0_f32, 0.30_f32, 135.0_f32, 0.92_f32)
        } else {
            (1320.0_f32, 2640.0_f32, 0.35_f32, 140.0_f32, 0.90_f32)
        }
    } else if is_count_in {
        (1040.0_f32, 2080.0_f32, 0.20_f32, 160.0_f32, 0.65_f32)
    } else {
        (880.0_f32, 1760.0_f32, 0.22_f32, 165.0_f32, 0.62_f32)
    };

    let env = attack * (-t * decay_rate).exp();
    let tone = (TAU * base_freq * t).sin() + harmonic_mix * (TAU * harmonic_freq * t).sin();
    let norm = 1.0 / (1.0 + harmonic_mix);
    (tone * norm * env * amp * params.volume).clamp(-1.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn samples_per_beat_exact_at_120_bpm() {
        assert_eq!(samples_per_beat(120.0, 48_000), 24_000);
        assert_eq!(samples_per_beat(60.0, 48_000), 48_000);
    }

    #[test]
    fn musical_position_handles_negative_count_in_and_zero() {
        // 120 BPM, 4/4 at 48kHz => 24_000 samples/beat, 96_000 samples/bar
        let pos_neg = musical_position(-96_000, 120.0, 4, 48_000);
        assert_eq!(pos_neg.bar, -1);
        assert_eq!(pos_neg.beat, 1);

        let pos_neg_beat4 = musical_position(-24_000, 120.0, 4, 48_000);
        assert_eq!(pos_neg_beat4.bar, -1);
        assert_eq!(pos_neg_beat4.beat, 4);

        let pos_zero = musical_position(0, 120.0, 4, 48_000);
        assert_eq!(pos_zero.bar, 1);
        assert_eq!(pos_zero.beat, 1);

        let pos_bar2 = musical_position(96_000, 120.0, 4, 48_000);
        assert_eq!(pos_bar2.bar, 2);
        assert_eq!(pos_bar2.beat, 1);
    }

    #[test]
    fn metronome_emits_bounded_click_and_silence_between_beats() {
        let params = MetronomeParams {
            bpm: 120.0,
            beats_per_bar: 4,
            sample_rate: 48_000,
            volume: 0.8,
        };
        let mut max_click = 0.0_f32;
        for i in 0..2000 {
            let s = sample_at(i, &params).abs();
            assert!(s <= 1.0);
            max_click = max_click.max(s);
        }
        assert!(max_click > 0.3, "expected audible click on beat 1");
        assert_eq!(sample_at(10_000, &params), 0.0);

        // Negative count-in beat should also click cleanly
        let mut max_count_in = 0.0_f32;
        for i in -24_000..-22_000 {
            max_count_in = max_count_in.max(sample_at(i, &params).abs());
        }
        assert!(max_count_in > 0.2, "expected audible count-in click");
    }
}
