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
}

impl Default for DenoiseSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            strength: 0.55,
            high_pass_enabled: true,
            noise_profile: None,
            profile_meta: None,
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

/// 2nd-order Butterworth high-pass filter at `cutoff_hz` (150 Hz removes mic rumble/AC hum
/// while leaving violin's lowest string G3 = 196 Hz completely untouched).
pub fn apply_high_pass(samples: &[f32], sample_rate: u32, cutoff_hz: f32) -> Vec<f32> {
    if samples.is_empty() || sample_rate == 0 {
        return samples.to_vec();
    }
    let w0 = 2.0 * PI * cutoff_hz / sample_rate as f32;
    let cos_w0 = w0.cos();
    let alpha = w0.sin() / std::f32::consts::SQRT_2; // Q = 0.7071 (Butterworth)
    let a0 = 1.0 + alpha;
    let b0 = ((1.0 + cos_w0) * 0.5) / a0;
    let b1 = -(1.0 + cos_w0) / a0;
    let b2 = ((1.0 + cos_w0) * 0.5) / a0;
    let a1 = (-2.0 * cos_w0) / a0;
    let a2 = (1.0 - alpha) / a0;

    let mut out = Vec::with_capacity(samples.len());
    let (mut x1, mut x2, mut y1, mut y2) = (0.0_f32, 0.0_f32, 0.0_f32, 0.0_f32);
    for &x0 in samples {
        let y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        out.push(y0);
        x2 = x1;
        x1 = x0;
        y2 = y1;
        y1 = y0;
    }
    out
}

/// Computes a stationary power-spectrum noise profile (1025 bins) from a silent room recording.
pub fn compute_noise_profile(samples: &[f32], sample_rate: u32) -> Vec<f32> {
    let filtered = apply_high_pass(samples, sample_rate, 120.0);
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
/// (uses bottom 15% frames by RMS energy, ignoring pure digital zeros).
///
/// Streams over the take instead of keeping every frame's spectrum in memory: one pass to
/// rank frames by energy, then the selected quiet frames are transformed again.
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
    for f in 0..num_frames {
        forward_frame(fft, padded, window, f * HOP_SIZE, buf, scratch);
        let energy = buf[..NUM_BINS].iter().map(|c| c.norm_sqr()).sum::<f32>();
        if energy > 1e-10 {
            indexed_energy.push((f, energy));
        }
    }

    if indexed_energy.is_empty() {
        return vec![0.0; NUM_BINS];
    }

    indexed_energy.sort_by(|a, b| a.1.total_cmp(&b.1));
    let take_n = (indexed_energy.len() as f32 * 0.15).ceil().max(3.0) as usize;
    let take_n = take_n.min(indexed_energy.len());

    let mut profile = vec![0.0_f32; NUM_BINS];
    for &(idx, _) in &indexed_energy[..take_n] {
        forward_frame(fft, padded, window, idx * HOP_SIZE, buf, scratch);
        for k in 0..NUM_BINS {
            profile[k] += buf[k].norm_sqr();
        }
    }
    let inv = 1.0 / take_n as f32;
    for p in &mut profile {
        *p *= inv;
    }
    profile
}

/// Non-destructive musical spectral denoiser designed for acoustic violin:
/// 1. Optional 150 Hz high-pass removes rumble/hum below violin's G3 (196 Hz).
/// 2. STFT (2048 Hann, 75% overlap) + smooth oversubtracted Wiener gain against the
///    stationary noise profile preserves sustained violin harmonics untouched while
///    attenuating steady mic hiss/fan noise cleanly without underwater artifacts.
///
/// Frames are processed one at a time (no per-frame spectra kept in memory), so peak
/// memory stays a few times the take size instead of an extra ~24 bytes per sample
/// (~350 MB for a 5-minute take).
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

    // Musical parameters tuned to avoid eating violin overtones or creating watery chimes:
    // - oversubtraction factor alpha: 1.0 .. 2.6
    // - spectral floor beta: 0.35 (gentle) down to 0.07 (strong, ~-23 dB max attenuation)
    let alpha = 0.8 + strength * 1.8;
    let floor = (0.38 - strength * 0.31).clamp(0.06, 0.40);

    let mut prev_gain = vec![1.0_f32; NUM_BINS];
    let mut cur_gain = vec![1.0_f32; NUM_BINS];
    let mut smooth_gain = vec![1.0_f32; NUM_BINS];

    let mut out_padded = vec![0.0_f32; padded.len()];
    let mut win_norm = vec![0.0_f32; padded.len()];
    let inv_fft_scale = 1.0 / FFT_SIZE as f32;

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

        // 1. Raw oversubtracted Wiener gain per bin
        for k in 0..NUM_BINS {
            let n_pow = noise_profile[k] * alpha;
            let p = buf[k].norm_sqr().max(1e-12);
            let snr_clean = (p - n_pow).max(0.0) / p;
            // Smooth square-root Wiener curve keeps harmonic tails natural
            let g = snr_clean.sqrt().clamp(floor, 1.0);
            cur_gain[k] = g;
        }

        // 2. Mild 3-bin frequency smoothing (eliminates isolated "musical noise" pings)
        for k in 0..NUM_BINS {
            let left = cur_gain[k.saturating_sub(1)];
            let mid = cur_gain[k];
            let right = cur_gain[(k + 1).min(NUM_BINS - 1)];
            let freq_sm = 0.2 * left + 0.6 * mid + 0.2 * right;

            // 3. Asymmetric temporal smoothing:
            // Fast attack (0.85) so violin bow transients pass immediately,
            // smooth release (0.45) so sustained notes & decays never pump.
            let coeff = if freq_sm > prev_gain[k] { 0.85 } else { 0.45 };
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
            win_norm[start + i] += w * w;
        }
    }

    let out_len = padded.len() - 2 * pad;
    let mut result = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let idx = pad + i;
        let denom = win_norm[idx].max(1e-6);
        result.push((out_padded[idx] / denom).clamp(-1.5, 1.5));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- Previous (fully in-memory) implementation, kept as a bit-exact reference ----
    /// Estimates stationary noise floor automatically from the quietest frames of a musical take
    /// (uses bottom 15% frames by RMS energy, ignoring pure digital zeros).
    fn estimate_auto_noise_profile_ref(frame_powers: &[Vec<f32>]) -> Vec<f32> {
        if frame_powers.is_empty() {
            return vec![0.0; NUM_BINS];
        }

        let mut indexed_energy: Vec<(usize, f32)> = frame_powers
            .iter()
            .enumerate()
            .map(|(i, p)| (i, p.iter().sum::<f32>()))
            .filter(|(_, e)| *e > 1e-10)
            .collect();

        if indexed_energy.is_empty() {
            return vec![0.0; NUM_BINS];
        }

        indexed_energy.sort_by(|a, b| a.1.total_cmp(&b.1));
        let take_n = (indexed_energy.len() as f32 * 0.15).ceil().max(3.0) as usize;
        let take_n = take_n.min(indexed_energy.len());

        let mut profile = vec![0.0_f32; NUM_BINS];
        for &(idx, _) in &indexed_energy[..take_n] {
            for k in 0..NUM_BINS {
                profile[k] += frame_powers[idx][k];
            }
        }
        let inv = 1.0 / take_n as f32;
        for p in &mut profile {
            *p *= inv;
        }
        profile
    }

    /// Non-destructive musical spectral denoiser designed for acoustic violin:
    /// 1. Optional 150 Hz high-pass removes rumble/hum below violin's G3 (196 Hz).
    /// 2. STFT (2048 Hann, 75% overlap) + smooth oversubtracted Wiener gain against the
    ///    stationary noise profile preserves sustained violin harmonics untouched while
    ///    attenuating steady mic hiss/fan noise cleanly without underwater artifacts.
    pub fn denoise_audio_reference(
        samples: &[f32],
        sample_rate: u32,
        settings: &DenoiseSettings,
    ) -> Vec<f32> {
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

        // Pad slightly at start/end so every sample is covered cleanly by 75% overlap-add
        let pad = FFT_SIZE;
        let mut padded = Vec::with_capacity(working.len() + 2 * pad);
        padded.resize(pad, 0.0);
        padded.extend_from_slice(&working);
        padded.resize(padded.len() + pad, 0.0);

        let num_frames = (padded.len() - FFT_SIZE) / HOP_SIZE + 1;
        let mut spectra: Vec<Vec<Complex<f32>>> = Vec::with_capacity(num_frames);
        let mut powers: Vec<Vec<f32>> = Vec::with_capacity(num_frames);
        let mut buf = vec![Complex::new(0.0_f32, 0.0_f32); FFT_SIZE];

        for f in 0..num_frames {
            let start = f * HOP_SIZE;
            for i in 0..FFT_SIZE {
                buf[i] = Complex::new(padded[start + i] * window[i], 0.0);
            }
            fft_fwd.process(&mut buf);
            let spec: Vec<Complex<f32>> = buf[..NUM_BINS].to_vec();
            let pow: Vec<f32> = spec.iter().map(|c| c.norm_sqr()).collect();
            spectra.push(spec);
            powers.push(pow);
        }

        let noise_profile: Vec<f32> = match &settings.noise_profile {
            Some(p) if p.len() == NUM_BINS && p.iter().any(|&v| v > 1e-12) => p.clone(),
            _ => estimate_auto_noise_profile_ref(&powers),
        };

        // Musical parameters tuned to avoid eating violin overtones or creating watery chimes:
        // - oversubtraction factor alpha: 1.0 .. 2.6
        // - spectral floor beta: 0.35 (gentle) down to 0.07 (strong, ~-23 dB max attenuation)
        let alpha = 0.8 + strength * 1.8;
        let floor = (0.38 - strength * 0.31).clamp(0.06, 0.40);

        let mut prev_gain = vec![1.0_f32; NUM_BINS];
        let mut cur_gain = vec![1.0_f32; NUM_BINS];
        let mut smooth_gain = vec![1.0_f32; NUM_BINS];

        let mut out_padded = vec![0.0_f32; padded.len()];
        let mut win_norm = vec![0.0_f32; padded.len()];
        let inv_fft_scale = 1.0 / FFT_SIZE as f32;

        for f in 0..num_frames {
            let pow = &powers[f];

            // 1. Raw oversubtracted Wiener gain per bin
            for k in 0..NUM_BINS {
                let n_pow = noise_profile[k] * alpha;
                let p = pow[k].max(1e-12);
                let snr_clean = (p - n_pow).max(0.0) / p;
                // Smooth square-root Wiener curve keeps harmonic tails natural
                let g = snr_clean.sqrt().clamp(floor, 1.0);
                cur_gain[k] = g;
            }

            // 2. Mild 3-bin frequency smoothing (eliminates isolated "musical noise" pings)
            for k in 0..NUM_BINS {
                let left = cur_gain[k.saturating_sub(1)];
                let mid = cur_gain[k];
                let right = cur_gain[(k + 1).min(NUM_BINS - 1)];
                let freq_sm = 0.2 * left + 0.6 * mid + 0.2 * right;

                // 3. Asymmetric temporal smoothing:
                // Fast attack (0.85) so violin bow transients pass immediately,
                // smooth release (0.45) so sustained notes & decays never pump.
                let coeff = if freq_sm > prev_gain[k] { 0.85 } else { 0.45 };
                let g = prev_gain[k] + coeff * (freq_sm - prev_gain[k]);
                smooth_gain[k] = g;
                prev_gain[k] = g;
            }

            // Apply symmetric conjugate gain & inverse FFT
            buf[0] = spectra[f][0] * smooth_gain[0];
            buf[FFT_SIZE / 2] = spectra[f][FFT_SIZE / 2] * smooth_gain[FFT_SIZE / 2];
            for k in 1..(FFT_SIZE / 2) {
                let val = spectra[f][k] * smooth_gain[k];
                buf[k] = val;
                buf[FFT_SIZE - k] = val.conj();
            }

            fft_inv.process(&mut buf);

            let start = f * HOP_SIZE;
            for i in 0..FFT_SIZE {
                let w = window[i];
                out_padded[start + i] += buf[i].re * inv_fft_scale * w;
                win_norm[start + i] += w * w;
            }
        }

        let mut result = Vec::with_capacity(working.len());
        for i in 0..working.len() {
            let idx = pad + i;
            let denom = win_norm[idx].max(1e-6);
            result.push((out_padded[idx] / denom).clamp(-1.5, 1.5));
        }
        result
    }

    #[test]
    fn streaming_denoiser_is_bit_identical_to_reference() {
        let sr = 48_000_usize;
        // ~3.2 s: quiet hiss, a loud tone burst and a decay, length not a multiple of HOP
        let mut signal = lcg_noise(sr * 3 + 1234, 0.015);
        for (i, sample) in signal.iter_mut().enumerate().take(sr * 2).skip(sr) {
            let t = (i - sr) as f32 / sr as f32;
            *sample += 0.3 * (2.0 * PI * 523.25 * t).sin() + 0.1 * (2.0 * PI * 1046.5 * t).sin();
        }
        let profile = compute_noise_profile(&lcg_noise(sr, 0.015), sr as u32);

        for (hp, prof, strength) in [
            (true, None, 0.55_f32),
            (false, None, 0.9),
            (true, Some(profile.clone()), 0.75),
            (false, Some(profile.clone()), 0.3),
        ] {
            let settings = DenoiseSettings {
                enabled: true,
                strength,
                high_pass_enabled: hp,
                noise_profile: prof,
                profile_meta: None,
            };
            let new = denoise_audio(&signal, sr as u32, &settings);
            let old = denoise_audio_reference(&signal, sr as u32, &settings);
            assert_eq!(new.len(), old.len());
            assert!(
                new.iter()
                    .zip(old.iter())
                    .all(|(a, b)| a.to_bits() == b.to_bits()),
                "streaming denoise diverged (hp={hp}, strength={strength})"
            );
        }
    }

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
