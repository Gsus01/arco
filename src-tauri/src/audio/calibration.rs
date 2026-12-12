use anyhow::{Result, anyhow};
use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{FromSample, I24, Sample, SampleFormat};
use serde::{Deserialize, Serialize};
use std::f32::consts::TAU;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

#[cfg(windows)]
use crate::audio::win_capture::start_wasapi_capture;
use crate::audio::{InputChannelMode, find_output_device, resample_linear};
#[cfg(not(windows))]
use crate::audio::{extract_channel, find_input_device};
use crate::project::PROJECT_SAMPLE_RATE;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalibrationResult {
    pub latency_ms: f32,
    pub latency_samples: usize,
    pub confidence: f32,
    pub measured_pulses: usize,
    pub message: String,
}

/// Generates a quadrature pair `(sin_chirp, cos_chirp)` of an 18 ms Hann-windowed chirp
/// sweeping 700 Hz -> 2600 Hz (right in the sensitivity sweet spot of laptop mics & headphones).
/// Correlating with both sin & cos gives a 100% phase-invariant envelope peak even when speakers
/// or rooms invert polarity or shift phase.
pub fn generate_reference_chirp_pair(sample_rate: u32) -> (Vec<f32>, Vec<f32>) {
    let len = ((sample_rate as f32) * 0.018).round() as usize;
    let f0 = 700.0_f32;
    let f1 = 2600.0_f32;
    let dur = len as f32 / sample_rate as f32;
    let mut sin_c = Vec::with_capacity(len);
    let mut cos_c = Vec::with_capacity(len);
    let denom = len.saturating_sub(1).max(1) as f32;

    for i in 0..len {
        let t = i as f32 / sample_rate as f32;
        let phase = TAU * (f0 * t + 0.5 * (f1 - f0) * t * t / dur);
        let window = 0.5 * (1.0 - (TAU * i as f32 / denom).cos());
        sin_c.push(phase.sin() * window * 0.85);
        cos_c.push(phase.cos() * window * 0.85);
    }
    (sin_c, cos_c)
}

pub fn estimate_latency_from_recording(
    recorded: &[f32],
    pulse_starts: &[usize],
    sin_chirp: &[f32],
    cos_chirp: &[f32],
    sample_rate: u32,
) -> Result<CalibrationResult> {
    let min_lag = ((sample_rate as f32) * 0.002) as usize;
    let max_lag = ((sample_rate as f32) * 0.350) as usize;
    let chirp_len = sin_chirp.len();
    let chirp_energy: f32 = sin_chirp.iter().map(|s| s * s).sum::<f32>().sqrt();
    if chirp_energy < 1e-6 || chirp_len == 0 {
        return Err(anyhow!("Chirp de referencia vacío"));
    }

    let overall_peak = recorded.iter().fold(0.0_f32, |a, &b| a.max(b.abs()));
    if overall_peak < 0.0008 {
        return Err(anyhow!(
            "El micrófono apenas recibió señal (pico {:.2}%). Comprueba que el micro elegido está activo, sube el volumen y acerca los auriculares.",
            overall_peak * 100.0
        ));
    }

    // Remove DC offset so low-frequency mic bias doesn't pollute correlations
    let mean = recorded.iter().sum::<f32>() / recorded.len().max(1) as f32;
    let rec: Vec<f32> = recorded.iter().map(|&s| s - mean).collect();

    let mut measured_lags: Vec<usize> = Vec::new();
    let mut confidences: Vec<f32> = Vec::new();
    let mut best_overall_snr = 0.0_f32;
    let mut best_overall_corr = 0.0_f32;

    for &start in pulse_starts {
        let mut best_lag = 0usize;
        let mut best_mag = 0.0_f32;
        let mut best_corr = 0.0_f32;
        let mut sum_mag = 0.0_f32;
        let mut count = 0usize;

        for lag in min_lag..=max_lag {
            let idx = start + lag;
            if idx + chirp_len > rec.len() {
                break;
            }
            let slice = &rec[idx..idx + chirp_len];
            let mut dot_s = 0.0_f32;
            let mut dot_c = 0.0_f32;
            let mut seg_energy = 0.0_f32;

            for i in 0..chirp_len {
                let x = slice[i];
                dot_s += x * sin_chirp[i];
                dot_c += x * cos_chirp[i];
                seg_energy += x * x;
            }

            // Phase-invariant matched filter magnitude (peaks sharply at true arrival)
            let raw_mag = (dot_s * dot_s + dot_c * dot_c).sqrt();
            let norm_corr = raw_mag / (seg_energy.sqrt() * chirp_energy).max(1e-6);

            sum_mag += raw_mag;
            count += 1;

            if raw_mag > best_mag {
                best_mag = raw_mag;
                best_lag = lag;
                best_corr = norm_corr;
            }
        }

        if count > 0 {
            let avg_mag = (sum_mag / count as f32).max(1e-7);
            let snr = best_mag / avg_mag;
            best_overall_snr = best_overall_snr.max(snr);
            best_overall_corr = best_overall_corr.max(best_corr);

            // Real acoustic loops easily exceed snr > 2.4 & corr > 0.18 with quadrature chirp
            if snr > 2.4 && best_corr > 0.18 {
                measured_lags.push(best_lag);
                confidences.push(best_corr.min(1.0));
            }
        }
    }

    if measured_lags.is_empty() {
        return Err(anyhow!(
            "No se detectaron con claridad los pulsos (pico micro {:.1}%, relación señal/ruido {:.1}x). Sube un poco más el volumen, acerca los cascos al micrófono o comprueba el dispositivo de entrada/salida.",
            overall_peak * 100.0,
            best_overall_snr
        ));
    }

    // If multiple pulses succeeded, prefer a cluster consistent within 12 ms
    measured_lags.sort_unstable();
    let median_lag = measured_lags[measured_lags.len() / 2];
    let tolerance = ((sample_rate as f32) * 0.015) as usize;
    let consistent: Vec<usize> = measured_lags
        .iter()
        .copied()
        .filter(|&l| l.abs_diff(median_lag) <= tolerance)
        .collect();
    let final_lag = if !consistent.is_empty() {
        consistent[consistent.len() / 2]
    } else {
        median_lag
    };

    let avg_conf = confidences.iter().sum::<f32>() / confidences.len() as f32;
    let latency_ms = (final_lag as f32 * 1000.0) / sample_rate as f32;

    Ok(CalibrationResult {
        latency_ms: (latency_ms * 10.0).round() / 10.0,
        latency_samples: final_lag,
        confidence: (avg_conf * 100.0).round() / 100.0,
        measured_pulses: consistent.len().max(1),
        message: format!(
            "Latencia medida: {:.1} ms ({} samples, {} de {} pulsos válidos).",
            latency_ms,
            final_lag,
            consistent.len().max(1),
            pulse_starts.len()
        ),
    })
}

pub fn run_loopback_calibration(
    input_device_id: Option<&str>,
    output_device_id: Option<&str>,
    channel_mode: InputChannelMode,
    raw_input_mode: bool,
) -> Result<CalibrationResult> {
    let out_dev = find_output_device(output_device_id)
        .ok_or_else(|| anyhow!("No se encontró ningún dispositivo de salida"))?;
    let out_cfg = out_dev.default_output_config()?;
    let out_sr = out_cfg.sample_rate();
    let out_ch = out_cfg.channels() as usize;

    // 4 crisp chirps spaced 550 ms apart over 2.5 seconds
    let total_samples = (PROJECT_SAMPLE_RATE as f32 * 2.55) as usize;
    let (sin_chirp, cos_chirp) = generate_reference_chirp_pair(PROJECT_SAMPLE_RATE);
    let pulse_starts = vec![
        (PROJECT_SAMPLE_RATE as f32 * 0.30) as usize,
        (PROJECT_SAMPLE_RATE as f32 * 0.85) as usize,
        (PROJECT_SAMPLE_RATE as f32 * 1.40) as usize,
        (PROJECT_SAMPLE_RATE as f32 * 1.95) as usize,
    ];
    let mut play_buf_48k = vec![0.0_f32; total_samples];
    for &start in &pulse_starts {
        for (i, &s) in sin_chirp.iter().enumerate() {
            if start + i < play_buf_48k.len() {
                play_buf_48k[start + i] = s;
            }
        }
    }
    let play_buf_out = resample_linear(&play_buf_48k, PROJECT_SAMPLE_RATE, out_sr);

    let recorded_48k = Arc::new(Mutex::new(Vec::<f32>::with_capacity(
        (PROJECT_SAMPLE_RATE as f32 * 3.0) as usize,
    )));
    let arm_playback = Arc::new(AtomicBool::new(false));
    // Set by the output callback on the exact callback where playback frame 0 is emitted!
    let out_started = Arc::new(AtomicBool::new(false));
    let done = Arc::new(AtomicBool::new(false));

    // Start input capture using the EXACT SAME pipeline as real recording:
    // on Windows, WASAPI RAW mode so Windows AI voice suppression does NOT erase the beeps!
    #[cfg(windows)]
    let _in_guard = {
        let rec_clone = Arc::clone(&recorded_48k);
        let started_in = Arc::clone(&out_started);
        let done_in = Arc::clone(&done);
        start_wasapi_capture(
            input_device_id.map(|s| s.to_string()),
            raw_input_mode,
            move || channel_mode,
            move |_peak, _rms, _clip_hits, samples_48k| {
                if !started_in.load(Ordering::Acquire) || done_in.load(Ordering::Acquire) {
                    return;
                }
                if let Ok(mut buf) = rec_clone.try_lock() {
                    buf.extend_from_slice(samples_48k);
                }
            },
            || {},
        )?
    };

    #[cfg(not(windows))]
    let (_in_guard, in_sr_nonwin) = {
        let _ = raw_input_mode;
        let in_dev = find_input_device(input_device_id)
            .ok_or_else(|| anyhow!("No se encontró ningún micrófono de entrada"))?;
        let in_cfg = in_dev.default_input_config()?;
        let in_sr = in_cfg.sample_rate();
        let in_ch = in_cfg.channels() as usize;
        let in_stream_cfg: cpal::StreamConfig = in_cfg.into();

        fn build_cal_in<T>(
            in_dev: &cpal::Device,
            in_stream_cfg: cpal::StreamConfig,
            in_ch: usize,
            channel_mode: InputChannelMode,
            rec_clone: Arc<Mutex<Vec<f32>>>,
            started_in: Arc<AtomicBool>,
            done_in: Arc<AtomicBool>,
        ) -> Result<cpal::Stream>
        where
            T: cpal::SizedSample,
            f32: FromSample<T>,
        {
            let stream = in_dev.build_input_stream(
                in_stream_cfg,
                move |data: &[T], _| {
                    if !started_in.load(Ordering::Acquire) || done_in.load(Ordering::Acquire) {
                        return;
                    }
                    if let Ok(mut buf) = rec_clone.try_lock() {
                        let mut tmp = [0.0_f32; 8];
                        let ch = in_ch.min(tmp.len());
                        for frame in data.chunks_exact(in_ch) {
                            for (dst, &src) in tmp[..ch].iter_mut().zip(&frame[..ch]) {
                                *dst = f32::from_sample(src);
                            }
                            buf.push(extract_channel(&tmp[..ch], channel_mode));
                        }
                    }
                },
                |_| {},
                None,
            )?;
            Ok(stream)
        }

        let rec_clone = Arc::clone(&recorded_48k);
        let started_in = Arc::clone(&out_started);
        let done_in = Arc::clone(&done);
        let stream = match in_cfg.sample_format() {
            SampleFormat::F32 => build_cal_in::<f32>(
                &in_dev,
                in_stream_cfg,
                in_ch,
                channel_mode,
                rec_clone,
                started_in,
                done_in,
            )?,
            SampleFormat::I32 => build_cal_in::<i32>(
                &in_dev,
                in_stream_cfg,
                in_ch,
                channel_mode,
                rec_clone,
                started_in,
                done_in,
            )?,
            SampleFormat::I24 => build_cal_in::<I24>(
                &in_dev,
                in_stream_cfg,
                in_ch,
                channel_mode,
                rec_clone,
                started_in,
                done_in,
            )?,
            SampleFormat::I16 => build_cal_in::<i16>(
                &in_dev,
                in_stream_cfg,
                in_ch,
                channel_mode,
                rec_clone,
                started_in,
                done_in,
            )?,
            SampleFormat::U16 => build_cal_in::<u16>(
                &in_dev,
                in_stream_cfg,
                in_ch,
                channel_mode,
                rec_clone,
                started_in,
                done_in,
            )?,
            fmt => return Err(anyhow!("Formato de entrada no soportado: {fmt:?}")),
        };
        stream.play()?;
        (stream, in_sr)
    };

    // Build output stream
    fn build_cal_out<T>(
        out_dev: &cpal::Device,
        out_stream_cfg: cpal::StreamConfig,
        out_ch: usize,
        play_buf_out: Vec<f32>,
        arm_out: Arc<AtomicBool>,
        started_out: Arc<AtomicBool>,
        done_out: Arc<AtomicBool>,
    ) -> Result<cpal::Stream>
    where
        T: cpal::SizedSample + FromSample<f32>,
    {
        let mut play_idx = 0usize;
        let stream = out_dev.build_output_stream(
            out_stream_cfg,
            move |data: &mut [T], _| {
                if !arm_out.load(Ordering::Acquire) {
                    data.fill(<T as Sample>::from_sample(0.0));
                    return;
                }
                if play_idx == 0 {
                    started_out.store(true, Ordering::Release);
                }
                for frame in data.chunks_exact_mut(out_ch) {
                    let s = if play_idx < play_buf_out.len() {
                        let v = play_buf_out[play_idx];
                        play_idx += 1;
                        <T as Sample>::from_sample(v.clamp(-1.0, 1.0))
                    } else {
                        done_out.store(true, Ordering::Release);
                        <T as Sample>::from_sample(0.0)
                    };
                    for ch_out in frame.iter_mut() {
                        *ch_out = s;
                    }
                }
            },
            |_| {},
            None,
        )?;
        Ok(stream)
    }

    let arm_out = Arc::clone(&arm_playback);
    let started_out = Arc::clone(&out_started);
    let done_out = Arc::clone(&done);
    let out_stream_cfg: cpal::StreamConfig = out_cfg.into();
    let out_stream = match out_cfg.sample_format() {
        SampleFormat::F32 => build_cal_out::<f32>(
            &out_dev,
            out_stream_cfg,
            out_ch,
            play_buf_out,
            arm_out,
            started_out,
            done_out,
        )?,
        SampleFormat::I32 => build_cal_out::<i32>(
            &out_dev,
            out_stream_cfg,
            out_ch,
            play_buf_out,
            arm_out,
            started_out,
            done_out,
        )?,
        SampleFormat::I24 => build_cal_out::<I24>(
            &out_dev,
            out_stream_cfg,
            out_ch,
            play_buf_out,
            arm_out,
            started_out,
            done_out,
        )?,
        SampleFormat::I16 => build_cal_out::<i16>(
            &out_dev,
            out_stream_cfg,
            out_ch,
            play_buf_out,
            arm_out,
            started_out,
            done_out,
        )?,
        fmt => return Err(anyhow!("Formato de salida no soportado: {fmt:?}")),
    };

    out_stream.play()?;
    // Let both audio streams warm up so initial WASAPI wake jitter settles
    thread::sleep(Duration::from_millis(120));
    arm_playback.store(true, Ordering::Release);

    let deadline = std::time::Instant::now() + Duration::from_millis(3300);
    while !done.load(Ordering::Acquire) && std::time::Instant::now() < deadline {
        thread::sleep(Duration::from_millis(25));
    }
    // Allow final acoustic echo + input buffer to finish arriving
    thread::sleep(Duration::from_millis(320));
    arm_playback.store(false, Ordering::Release);
    done.store(true, Ordering::Release);
    drop(out_stream);
    drop(_in_guard);

    let raw = recorded_48k
        .lock()
        .map_err(|_| anyhow!("Lock error"))?
        .clone();

    #[cfg(not(windows))]
    let rec_48k = resample_linear(&raw, in_sr_nonwin, PROJECT_SAMPLE_RATE);
    #[cfg(windows)]
    let rec_48k = raw;

    estimate_latency_from_recording(
        &rec_48k,
        &pulse_starts,
        &sin_chirp,
        &cos_chirp,
        PROJECT_SAMPLE_RATE,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovers_exact_latency_even_with_phase_shift_and_noise() {
        let sr = PROJECT_SAMPLE_RATE;
        let (sin_c, cos_c) = generate_reference_chirp_pair(sr);
        let pulse_starts = vec![14_400, 40_800, 67_200, 93_600];
        let true_delay = 1632usize; // 34.0 ms at 48 kHz
        let mut recorded = vec![0.0_f32; 130_000];

        // Deterministic room noise + 90-degree phase-shifted attenuated chirps (cos instead of sin!)
        let mut seed = 1234567_u32;
        for s in &mut recorded {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let n = ((seed >> 16) as f32 / 65535.0) * 2.0 - 1.0;
            *s = n * 0.004;
        }
        for &start in &pulse_starts {
            for (i, &c) in cos_c.iter().enumerate() {
                recorded[start + true_delay + i] += -c * 0.12;
            }
        }

        let res =
            estimate_latency_from_recording(&recorded, &pulse_starts, &sin_c, &cos_c, sr).unwrap();
        assert_eq!(res.measured_pulses, 4);
        assert!((res.latency_samples as i64 - true_delay as i64).abs() <= 2);
        assert!((res.latency_ms - 34.0).abs() <= 0.2);
    }
}
