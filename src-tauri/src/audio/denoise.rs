use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};
use serde::{Deserialize, Serialize};
use std::f32::consts::PI;

const FFT_SIZE: usize = 2048;
const HOP_SIZE: usize = 512; // 75% overlap with Hann window => constant overlap-add
const NUM_BINS: usize = FFT_SIZE / 2 + 1;
pub const DISPLAY_SPECTRUM_BANDS: usize = 48;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoiseProfileMeta {
    /// Overall measured room noise floor in dBFS (e.g. -52.4).
    pub noise_floor_db: f32,
    /// 48 logarithmically spaced frequency bands (60 Hz .. 16 kHz) normalized to [0.0, 1.0] for UI visualization.
    pub spectrum_bands: Vec<f32>,
    /// Unix timestamp in seconds when this profile was captured.
    pub captured_at: u64,
}

fn default_declip_strength() -> f32 {
    0.65
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DenoiseSettings {
    pub enabled: bool,
    /// Reduction strength in [0.0, 1.0] (default 0.55)
    pub strength: f32,
    /// Gentle 2nd-order 150 Hz high-pass filter (violin lowest note is G3 = 196 Hz!)
    pub high_pass_enabled: bool,
    /// Optional learned room/mic noise spectrum (1025 power bins). When None, auto-estimates from quiet frames.
    #[serde(default)]
    pub noise_profile: Option<Vec<f32>>,
    /// Compact visual summary of the captured noise profile so the UI can display real spectrum feedback.
    #[serde(default)]
    pub profile_meta: Option<NoiseProfileMeta>,
    /// Optional autoregressive de-clipper (Janssen/Burg) applied before spectral denoising.
    #[serde(default)]
    pub declip_enabled: bool,
    #[serde(default = "default_declip_strength")]
    pub declip_strength: f32,
}

impl Default for DenoiseSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            strength: 0.55,
            high_pass_enabled: false,
            noise_profile: None,
            profile_meta: None,
            declip_enabled: false,
            declip_strength: default_declip_strength(),
        }
    }
}

/// Builds a 48-band logarithmic visual spectrum (60 Hz .. 16 kHz) and RMS dBFS readout
/// from a captured silence buffer and its 1025-bin power profile.
pub fn summarize_noise_profile(
    samples: &[f32],
    profile_bins: &[f32],
    sample_rate: u32,
    captured_at: u64,
) -> NoiseProfileMeta {
    let rms = if samples.is_empty() {
        0.0
    } else {
        (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
    };
    let noise_floor_db = if rms > 1e-6 {
        (20.0 * rms.log10()).clamp(-96.0, 0.0)
    } else {
        -96.0
    };

    let f_min = 60.0_f32;
    let f_max = 16_000.0_f32.min(sample_rate as f32 * 0.48);
    let log_ratio = (f_max / f_min).ln();
    let bin_hz = sample_rate as f32 / FFT_SIZE as f32;
    // Hann window coherent power normalization for 2048-pt FFT
    let pow_norm = (FFT_SIZE as f32 * 0.5).powi(2);

    let mut spectrum_bands = Vec::with_capacity(DISPLAY_SPECTRUM_BANDS);
    for b in 0..DISPLAY_SPECTRUM_BANDS {
        let f0 = f_min * (log_ratio * (b as f32 / DISPLAY_SPECTRUM_BANDS as f32)).exp();
        let f1 = f_min * (log_ratio * ((b + 1) as f32 / DISPLAY_SPECTRUM_BANDS as f32)).exp();
        let k0 = ((f0 / bin_hz).floor() as usize).clamp(1, profile_bins.len().saturating_sub(1));
        let k1 = ((f1 / bin_hz).ceil() as usize)
            .max(k0 + 1)
            .min(profile_bins.len());

        let mut sum = 0.0_f32;
        for &p in &profile_bins[k0..k1] {
            sum += p;
        }
        let avg_pow = sum / (k1 - k0).max(1) as f32;
        let db = if avg_pow > 1e-16 {
            10.0 * (avg_pow / pow_norm).log10()
        } else {
            -110.0
        };
        // Map [-100 dB .. -25 dB] -> [0.0 .. 1.0] for readable visual height
        let norm = ((db + 100.0) / 75.0).clamp(0.0, 1.0);
        spectrum_bands.push((norm * 1000.0).round() / 1000.0);
    }

    NoiseProfileMeta {
        noise_floor_db: (noise_floor_db * 10.0).round() / 10.0,
        spectrum_bands,
        captured_at,
    }
}

fn hann_window(n: usize) -> Vec<f32> {
    (0..n)
        .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / n as f32).cos()))
        .collect()
}

/// Retain the pre-STFT filter for projects saved with it enabled.
pub fn apply_high_pass(samples: &[f32], sample_rate: u32, cutoff_hz: f32) -> Vec<f32> {
    if sample_rate == 0 {
        return samples.to_vec();
    }
    let mut hp = crate::audio::fx::eq::Biquad::identity();
    hp.set_high_pass(sample_rate as f32, cutoff_hz);
    samples.iter().map(|&s| hp.process(s)).collect()
}

/// Computes a stationary power-spectrum noise profile (1025 bins) from a silent room recording.
pub fn compute_noise_profile(samples: &[f32], sample_rate: u32) -> Vec<f32> {
    // Only strip sub-30 Hz DC/sub-rumble so 50/60-150 Hz hum is captured accurately
    // regardless of whether the 150 Hz high-pass filter is toggled on or off.
    let filtered = apply_high_pass(samples, sample_rate, 30.0);
    if filtered.len() < FFT_SIZE {
        return vec![0.0; NUM_BINS];
    }

    let window = hann_window(FFT_SIZE);
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(FFT_SIZE);

    // Collect per-frame power spectra and take the 75th percentile per bin to stay robust
    // against a single stray rustle during the 2-second noise capture.
    let mut frame_powers: Vec<Vec<f32>> = Vec::new();
    let mut buf = vec![Complex::new(0.0_f32, 0.0_f32); FFT_SIZE];

    let mut pos = 0;
    while pos + FFT_SIZE <= filtered.len() {
        for i in 0..FFT_SIZE {
            buf[i] = Complex::new(filtered[pos + i] * window[i], 0.0);
        }
        fft.process(&mut buf);
        let mut pow = Vec::with_capacity(NUM_BINS);
        for bin in buf.iter().take(NUM_BINS) {
            pow.push(bin.norm_sqr());
        }
        frame_powers.push(pow);
        pos += HOP_SIZE;
    }

    if frame_powers.is_empty() {
        return vec![0.0; NUM_BINS];
    }

    let mut profile = vec![0.0_f32; NUM_BINS];
    let mut col = Vec::with_capacity(frame_powers.len());
    let pct_idx = ((frame_powers.len() as f32 * 0.70) as usize).min(frame_powers.len() - 1);
    for k in 0..NUM_BINS {
        col.clear();
        for fp in &frame_powers {
            col.push(fp[k]);
        }
        col.sort_by(|a, b| a.total_cmp(b));
        profile[k] = col[pct_idx];
    }
    profile
}

/// Windowed forward FFT of the `FFT_SIZE` samples starting at `start` into `buf`.
#[inline]
fn forward_frame(
    fft: &dyn Fft<f32>,
    padded: &[f32],
    window: &[f32],
    start: usize,
    buf: &mut [Complex<f32>],
    scratch: &mut [Complex<f32>],
) {
    for i in 0..FFT_SIZE {
        buf[i] = Complex::new(padded[start + i] * window[i], 0.0);
    }
    fft.process_with_scratch(buf, scratch);
}

/// Estimates stationary noise floor automatically from the quietest frames of a musical take
/// (uses median per bin over the bottom 10% frames by energy, ignoring pure digital zeros,
/// so brief notes never pollute the estimated noise floor).
fn estimate_auto_noise_profile(
    fft: &dyn Fft<f32>,
    padded: &[f32],
    window: &[f32],
    num_frames: usize,
    buf: &mut [Complex<f32>],
    scratch: &mut [Complex<f32>],
) -> Vec<f32> {
    if num_frames == 0 {
        return vec![0.0; NUM_BINS];
    }

    let mut indexed_energy: Vec<(usize, f32)> = Vec::with_capacity(num_frames);
    // Exclude the zero-padded edges. Ranking by windowed energy needs no FFT.
    let margin = FFT_SIZE / HOP_SIZE;
    for f in margin..num_frames.saturating_sub(margin) {
        let frame = &padded[f * HOP_SIZE..][..FFT_SIZE];
        let energy = frame
            .iter()
            .zip(window)
            .map(|(x, w)| (x * w).powi(2))
            .sum::<f32>();
        if energy > 1e-10 {
            indexed_energy.push((f, energy));
        }
    }

    if indexed_energy.is_empty() {
        return vec![0.0; NUM_BINS];
    }

    indexed_energy.sort_by(|a, b| a.1.total_cmp(&b.1));
    let take_n = (indexed_energy.len() as f32 * 0.10).ceil().max(3.0) as usize;
    let take_n = take_n.min(indexed_energy.len());
    let stride = take_n.div_ceil(128);

    let mut frame_powers: Vec<Vec<f32>> = Vec::with_capacity(take_n.div_ceil(stride));
    for &(idx, _) in indexed_energy[..take_n].iter().step_by(stride) {
        forward_frame(fft, padded, window, idx * HOP_SIZE, buf, scratch);
        frame_powers.push(buf[..NUM_BINS].iter().map(|c| c.norm_sqr()).collect());
    }

    let mut profile = vec![0.0_f32; NUM_BINS];
    let take_n = frame_powers.len();
    let mut col = Vec::with_capacity(take_n);
    let mid = take_n / 2;
    for k in 0..NUM_BINS {
        col.clear();
        for fp in &frame_powers {
            col.push(fp[k]);
        }
        profile[k] = *col.select_nth_unstable_by(mid, f32::total_cmp).1;
    }
    // A held note can dominate even the quietest frames. Only trust broad noise
    // in auto mode. A measured room profile can still remove narrow hum.
    let mut local = [0.0; 17];
    (0..NUM_BINS)
        .map(|k| {
            let band = &profile[k.saturating_sub(8)..(k + 9).min(NUM_BINS)];
            let values = &mut local[..band.len()];
            values.copy_from_slice(band);
            let floor = *values
                .select_nth_unstable_by(band.len() / 4, f32::total_cmp)
                .1;
            profile[k].min(4.0 * floor)
        })
        .collect()
}

/// Non-destructive musical spectral denoiser designed for acoustic violin:
/// 1. Optional 150 Hz high-pass removes rumble/hum below violin's G3 (196 Hz).
/// 2. STFT (2048 Hann, 75% overlap) + Ephraim-Malah Decision-Directed a priori SNR Wiener
///    gain + 5-bin spectral smoothing eliminates "musical noise" phantom harmonics while
///    keeping sustained violin harmonics and bow transients natural.
pub fn denoise_audio(samples: &[f32], sample_rate: u32, settings: &DenoiseSettings) -> Vec<f32> {
    if !settings.enabled || samples.is_empty() {
        return samples.to_vec();
    }

    let working = if settings.high_pass_enabled {
        apply_high_pass(samples, sample_rate, 150.0)
    } else {
        samples.to_vec()
    };

    let strength = settings.strength.clamp(0.0, 1.0);
    if strength < 0.01 || working.len() < FFT_SIZE {
        return working;
    }

    let window = hann_window(FFT_SIZE);
    let mut planner = FftPlanner::<f32>::new();
    let fft_fwd = planner.plan_fft_forward(FFT_SIZE);
    let fft_inv = planner.plan_fft_inverse(FFT_SIZE);
    let scratch_len = fft_fwd
        .get_inplace_scratch_len()
        .max(fft_inv.get_inplace_scratch_len());
    let mut scratch = vec![Complex::new(0.0_f32, 0.0_f32); scratch_len];

    // Pad slightly at start/end so every sample is covered cleanly by 75% overlap-add
    let pad = FFT_SIZE;
    let mut padded = Vec::with_capacity(working.len() + 2 * pad);
    padded.resize(pad, 0.0);
    padded.extend_from_slice(&working);
    padded.resize(padded.len() + pad, 0.0);
    drop(working);

    let num_frames = (padded.len() - FFT_SIZE) / HOP_SIZE + 1;
    let mut buf = vec![Complex::new(0.0_f32, 0.0_f32); FFT_SIZE];

    let noise_profile: Vec<f32> = match &settings.noise_profile {
        Some(p) if p.len() == NUM_BINS && p.iter().any(|&v| v > 1e-12) => p.clone(),
        _ => estimate_auto_noise_profile(
            fft_fwd.as_ref(),
            &padded,
            &window,
            num_frames,
            &mut buf,
            &mut scratch,
        ),
    };

    // Let gentle settings approach unity continuously instead of immediately
    // removing ~10 dB from quiet passages.
    let alpha = 0.8 + strength * 1.6;
    let floor = 10.0_f32.powf(-24.0 * strength / 20.0);

    let mut prev_gain = vec![floor; NUM_BINS];
    let mut prev_gamma = vec![1.0_f32; NUM_BINS];
    let mut cur_gain = vec![1.0_f32; NUM_BINS];
    let mut smooth_gain = vec![1.0_f32; NUM_BINS];

    let mut out_padded = vec![0.0_f32; padded.len()];
    let inv_fft_scale = 1.0 / FFT_SIZE as f32;
    // 75%-overlap Hann^2 sum is analytically 1.5 across the entire unpadded interior,
    // avoiding a duplicate full-take `win_norm` allocation (~33% less peak RAM on mobile).
    let inv_ola_norm = 1.0 / 1.5_f32;
    let bin_350hz = ((350.0 * FFT_SIZE as f32 / sample_rate.max(8000) as f32).round() as usize)
        .clamp(4, NUM_BINS - 1);

    for f in 0..num_frames {
        let start = f * HOP_SIZE;
        forward_frame(
            fft_fwd.as_ref(),
            &padded,
            &window,
            start,
            &mut buf,
            &mut scratch,
        );

        // 1. Ephraim-Malah Decision-Directed a priori SNR + Wiener amplitude gain.
        for k in 0..NUM_BINS {
            let n_pow = (noise_profile[k] * alpha).max(1e-12);
            let p = buf[k].norm_sqr().max(1e-12);
            let gamma = (p / n_pow).min(1e6);
            let dd_beta = if gamma > 4.0 { 0.82 } else { 0.94 };
            let xi_prev = prev_gain[k] * prev_gain[k] * prev_gamma[k];
            let xi = dd_beta * xi_prev + (1.0 - dd_beta) * (gamma - 1.0).max(0.0);
            let g = (xi / (1.0 + xi)).clamp(floor, 1.0);
            cur_gain[k] = g;
            prev_gamma[k] = gamma;
        }

        // 2. ERB-aware frequency smoothing: narrow 3-bin below 350 Hz to protect G3/D4
        // violin fundamentals; 5-bin above 350 Hz to eliminate high-frequency musical noise.
        for k in 0..NUM_BINS {
            let g_m1 = cur_gain[k.saturating_sub(1)];
            let g_0 = cur_gain[k];
            let g_p1 = cur_gain[(k + 1).min(NUM_BINS - 1)];
            let freq_sm = if k < bin_350hz {
                0.20 * g_m1 + 0.60 * g_0 + 0.20 * g_p1
            } else {
                let g_m2 = cur_gain[k.saturating_sub(2)];
                let g_p2 = cur_gain[(k + 2).min(NUM_BINS - 1)];
                0.10 * g_m2 + 0.20 * g_m1 + 0.40 * g_0 + 0.20 * g_p1 + 0.10 * g_p2
            };

            // Asymmetric post-smoothing: fast attack for bow transients, smooth release on decay.
            let coeff = if freq_sm > prev_gain[k] { 0.85 } else { 0.40 };
            let g = prev_gain[k] + coeff * (freq_sm - prev_gain[k]);
            smooth_gain[k] = g;
            prev_gain[k] = g;
        }

        // Apply symmetric conjugate gain in place (bins 0..=N/2 are only read before the
        // mirrored upper half N/2+1..N is written) & inverse FFT
        buf[0] *= smooth_gain[0];
        buf[FFT_SIZE / 2] *= smooth_gain[FFT_SIZE / 2];
        for k in 1..(FFT_SIZE / 2) {
            let val = buf[k] * smooth_gain[k];
            buf[k] = val;
            buf[FFT_SIZE - k] = val.conj();
        }

        fft_inv.process_with_scratch(&mut buf, &mut scratch);

        for i in 0..FFT_SIZE {
            let w = window[i];
            out_padded[start + i] += buf[i].re * inv_fft_scale * w;
        }
    }

    let out_len = padded.len() - 2 * pad;
    out_padded.copy_within(pad..pad + out_len, 0);
    out_padded.truncate(out_len);
    for value in &mut out_padded {
        *value = (*value * inv_ola_norm).clamp(-4.0, 4.0);
    }
    out_padded
}

/// Unified non-destructive restoration entry point: runs autoregressive de-clipping first
/// (so clipped harmonic distortion is repaired before STFT estimation), then spectral denoising.
pub fn restore_audio(samples: &[f32], sample_rate: u32, settings: &DenoiseSettings) -> Vec<f32> {
    if !settings.declip_enabled && !settings.enabled {
        return samples.to_vec();
    }
    let after_declip;
    let stage_in = if settings.declip_enabled {
        after_declip = crate::audio::declip::declip_audio(samples, settings.declip_strength);
        &after_declip
    } else {
        samples
    };
    if settings.enabled {
        denoise_audio(stage_in, sample_rate, settings)
    } else {
        stage_in.to_vec()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lcg_noise(len: usize, amp: f32) -> Vec<f32> {
        let mut seed = 987654321_u32;
        (0..len)
            .map(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                (((seed >> 16) as f32 / 65535.0) * 2.0 - 1.0) * amp
            })
            .collect()
    }

    #[test]
    fn denoiser_suppresses_musical_noise_spikes_in_steady_hiss() {
        let sr = 48_000_usize;
        let hiss = lcg_noise(sr * 2, 0.02);
        let profile = compute_noise_profile(&hiss, sr as u32);
        let settings = DenoiseSettings {
            enabled: true,
            strength: 0.75,
            high_pass_enabled: true,
            noise_profile: Some(profile),
            profile_meta: None,
            ..Default::default()
        };
        let cleaned = denoise_audio(&hiss, sr as u32, &settings);

        // Measure narrowband spectral peak-to-average ratio on denoised hiss: musical noise
        // shows up as isolated tonal spikes far above the local floor.
        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_SIZE);
        let window = hann_window(FFT_SIZE);
        let mut buf = vec![Complex::new(0.0_f32, 0.0_f32); FFT_SIZE];
        let mut max_peak_to_avg = 0.0_f32;
        for f in 10..60 {
            let start = f * HOP_SIZE;
            for i in 0..FFT_SIZE {
                buf[i] = Complex::new(cleaned[start + i] * window[i], 0.0);
            }
            fft.process(&mut buf);
            let bins = &buf[20..NUM_BINS - 20];
            let avg = bins.iter().map(|c| c.norm_sqr()).sum::<f32>() / bins.len() as f32;
            let peak = bins.iter().map(|c| c.norm_sqr()).fold(0.0_f32, f32::max);
            if avg > 1e-12 {
                max_peak_to_avg = max_peak_to_avg.max(peak / avg);
            }
        }
        assert!(
            max_peak_to_avg < 25.0,
            "unexpected narrowband musical-noise spike (peak/avg={max_peak_to_avg:.1})"
        );
    }

    #[test]
    fn auto_profile_protects_notes_without_any_room_silence() {
        let sr = 48_000;
        let mut signal = lcg_noise(sr, 0.008);
        for (i, sample) in signal.iter_mut().enumerate() {
            let phase = 2.0 * PI * 196.0 * i as f32 / sr as f32;
            *sample += 0.12 * phase.sin() + 0.05 * (phase * 2.0).sin();
        }
        let cleaned = denoise_audio(
            &signal,
            sr as u32,
            &DenoiseSettings {
                enabled: true,
                strength: 0.65,
                high_pass_enabled: false,
                ..Default::default()
            },
        );
        let energy = |data: &[f32]| data[4000..44000].iter().map(|x| x * x).sum::<f32>();
        let ratio = (energy(&cleaned) / energy(&signal)).sqrt();
        assert!(ratio > 0.94 && ratio < 1.01, "retained RMS {ratio}");
    }

    #[test]
    fn auto_noise_profile_preserves_violin_when_no_profile_captured() {
        let sr = 48_000_usize;
        // 0.35 s quiet room + 1.65 s sustained violin note (mostly playing, short silence)
        let mut signal = lcg_noise(sr * 2, 0.015);
        for (i, sample) in signal
            .iter_mut()
            .enumerate()
            .skip((sr as f32 * 0.35) as usize)
        {
            let t = i as f32 / sr as f32;
            *sample += 0.25 * (2.0 * PI * 440.0 * t).sin() + 0.12 * (2.0 * PI * 880.0 * t).sin();
        }
        let settings = DenoiseSettings {
            enabled: true,
            strength: 0.65,
            high_pass_enabled: true,
            noise_profile: None,
            profile_meta: None,
            ..Default::default()
        };
        let cleaned = denoise_audio(&signal, sr as u32, &settings);
        let rms = |s: &[f32]| (s.iter().map(|x| x * x).sum::<f32>() / s.len() as f32).sqrt();
        let raw_tone = rms(&signal[sr..sr * 2 - 4000]);
        let clean_tone = rms(&cleaned[sr..sr * 2 - 4000]);
        assert!(
            clean_tone > raw_tone * 0.90,
            "auto denoise ate violin tone: raw={raw_tone}, clean={clean_tone}"
        );
    }

    #[test]
    fn denoiser_attenuates_background_hiss_while_preserving_violin_harmonics() {
        let sr = 48_000_usize;
        let noise_only = lcg_noise(sr, 0.02);
        let profile = compute_noise_profile(&noise_only, sr as u32);

        // 1 second of silence+hiss followed by 1 second of sustained A4 (440 Hz) + harmonics + hiss
        let mut signal = lcg_noise(sr * 2, 0.02);
        for (i, sample) in signal.iter_mut().enumerate().take(sr * 2).skip(sr) {
            let t = (i - sr) as f32 / sr as f32;
            let violin = 0.28 * (2.0 * PI * 440.0 * t).sin()
                + 0.16 * (2.0 * PI * 880.0 * t).sin()
                + 0.10 * (2.0 * PI * 1320.0 * t).sin();
            *sample += violin;
        }

        let settings = DenoiseSettings {
            enabled: true,
            strength: 0.75,
            high_pass_enabled: true,
            noise_profile: Some(profile),
            profile_meta: None,
            ..Default::default()
        };
        let cleaned = denoise_audio(&signal, sr as u32, &settings);

        let rms = |slice: &[f32]| -> f32 {
            (slice.iter().map(|s| s * s).sum::<f32>() / slice.len() as f32).sqrt()
        };

        let raw_noise_rms = rms(&signal[4000..sr - 4000]);
        let clean_noise_rms = rms(&cleaned[4000..sr - 4000]);
        let raw_violin_rms = rms(&signal[sr + 4000..sr * 2 - 4000]);
        let clean_violin_rms = rms(&cleaned[sr + 4000..sr * 2 - 4000]);

        // Background hiss must drop sharply (> 10 dB reduction => < 0.32x RMS)
        assert!(
            clean_noise_rms < raw_noise_rms * 0.32,
            "expected strong hiss drop: raw={raw_noise_rms}, clean={clean_noise_rms}"
        );
        // Sustained violin tone must stay virtually untouched (> 90% of original RMS!)
        assert!(
            clean_violin_rms > raw_violin_rms * 0.90,
            "violin signal must NOT be erased: raw={raw_violin_rms}, clean={clean_violin_rms}"
        );
    }
}
