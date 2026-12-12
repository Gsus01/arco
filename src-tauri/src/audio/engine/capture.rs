#[cfg(not(windows))]
use cpal::traits::DeviceTrait;
#[cfg(not(windows))]
use cpal::{FromSample, I24, Sample, SampleFormat};
use ringbuf::HeapCons;
#[cfg(not(windows))]
use ringbuf::HeapProd;
#[cfg(not(windows))]
use ringbuf::traits::Producer;
use ringbuf::traits::{Consumer, Observer};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use super::EngineShared;
#[cfg(not(windows))]
use crate::audio::{DcBlocker, InputChannelMode, StreamingResampler, extract_channel};
use crate::error::{AppError, AppResult, lock_mutex};
use crate::project::PROJECT_SAMPLE_RATE;

const LIVE_PEAK_BLOCK: usize = 1440; // 30 ms @ 48 kHz
const MAX_LIVE_PEAKS: usize = 360;

pub(crate) struct ActiveCapture {
    pub(crate) track_id: String,
    pub(crate) project_dir: PathBuf,
    pub(crate) latency_comp_samples: usize,
    pub(crate) take_number: usize,
    pub(crate) samples: Vec<f32>,
    live_peaks: Vec<f32>,
    peak_accum: f32,
    peak_count: usize,
}

impl ActiveCapture {
    pub(crate) fn new(
        track_id: String,
        project_dir: PathBuf,
        latency_comp_samples: usize,
        take_number: usize,
    ) -> Self {
        Self {
            track_id,
            project_dir,
            latency_comp_samples,
            take_number,
            samples: Vec::with_capacity(PROJECT_SAMPLE_RATE as usize * 30),
            live_peaks: Vec::with_capacity(1024),
            peak_accum: 0.0,
            peak_count: 0,
        }
    }

    pub(crate) fn push_samples(&mut self, slice: &[f32]) {
        self.samples.extend_from_slice(slice);
        for &s in slice {
            let a = s.abs();
            if a > self.peak_accum {
                self.peak_accum = a;
            }
            self.peak_count += 1;
            if self.peak_count >= LIVE_PEAK_BLOCK {
                self.live_peaks.push(self.peak_accum.min(1.0));
                self.peak_accum = 0.0;
                self.peak_count = 0;
            }
        }
    }

    pub(crate) fn downsampled_live_peaks(&self) -> Vec<f32> {
        let total = self.live_peaks.len() + usize::from(self.peak_count > 0);
        if total == 0 {
            return Vec::new();
        }
        if total <= MAX_LIVE_PEAKS {
            let mut out = self.live_peaks.clone();
            if self.peak_count > 0 {
                out.push(self.peak_accum.min(1.0));
            }
            return out;
        }
        let mut out = Vec::with_capacity(MAX_LIVE_PEAKS);
        for i in 0..MAX_LIVE_PEAKS {
            let start = (i * total) / MAX_LIVE_PEAKS;
            let end = (((i + 1) * total) / MAX_LIVE_PEAKS)
                .max(start + 1)
                .min(total);
            let mut p = 0.0_f32;
            for idx in start..end {
                let v = if idx < self.live_peaks.len() {
                    self.live_peaks[idx]
                } else {
                    self.peak_accum.min(1.0)
                };
                if v > p {
                    p = v;
                }
            }
            out.push(p);
        }
        out
    }
}

/// Spawns the non-RT consumer thread that drains the SPSC ring buffer into either
/// the active take capture or the 2-second room noise buffer.
pub(crate) fn spawn_capture_drain_thread(
    shared: Arc<EngineShared>,
    mut cons: HeapCons<f32>,
    stop_flag: Arc<AtomicBool>,
) -> AppResult<()> {
    thread::Builder::new()
        .name("arco-capture-drain".to_string())
        .spawn(move || {
            let mut chunk = [0.0_f32; 2048];
            while !stop_flag.load(Ordering::Acquire) {
                let avail = cons.occupied_len();
                if avail > 0 {
                    let n = cons.pop_slice(&mut chunk);
                    if n > 0 {
                        if shared.noise_capture_enabled.load(Ordering::Acquire) {
                            if let Ok(mut nbuf) = shared.noise_capture_buf.lock() {
                                nbuf.extend_from_slice(&chunk[..n]);
                            }
                        } else if let Ok(mut guard) = shared.active_capture.lock()
                            && let Some(cap) = guard.as_mut()
                        {
                            cap.push_samples(&chunk[..n]);
                            shared
                                .recording_samples
                                .store(cap.samples.len() as u64, Ordering::Relaxed);
                        }
                    }
                } else {
                    thread::sleep(Duration::from_millis(4));
                }
            }
        })
        .map(|_| ())
        .map_err(|e| AppError::Audio(format!("No se pudo iniciar hilo de captura: {e}")))
}

pub(crate) fn cancel_noise_capture(shared: &EngineShared) {
    shared.noise_capture_cancel.store(true, Ordering::Release);
    shared.noise_capture_enabled.store(false, Ordering::Release);
}

pub(crate) fn capture_noise_samples(
    shared: &EngineShared,
    duration_secs: f32,
) -> AppResult<Vec<f32>> {
    // Only control threads take this lease. The audio callback never waits for it.
    let _session = shared
        .noise_session
        .try_lock()
        .map_err(|_| AppError::Audio("El micrófono está ocupado.".into()))?;
    if lock_mutex(&shared.active_capture, "active_capture")?.is_some() {
        return Err(AppError::Audio(
            "Termina la toma antes de medir el ruido.".into(),
        ));
    }
    super::transport::stop_playback(shared);
    shared.noise_capture_cancel.store(false, Ordering::Release);
    {
        let mut buf = lock_mutex(&shared.noise_capture_buf, "noise_capture_buf")?;
        buf.clear();
        buf.reserve((PROJECT_SAMPLE_RATE as f32 * (duration_secs + 0.3)) as usize);
    }
    shared.noise_capture_enabled.store(true, Ordering::Release);

    let total_ms = (duration_secs * 1000.0) as u64;
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(total_ms) {
        if shared.noise_capture_cancel.load(Ordering::Acquire) {
            shared.noise_capture_enabled.store(false, Ordering::Release);
            if let Ok(mut buf) = shared.noise_capture_buf.lock() {
                buf.clear();
            }
            return Err(AppError::Cancelled("Captura cancelada.".to_string()));
        }
        thread::sleep(Duration::from_millis(35));
    }

    shared.noise_capture_enabled.store(false, Ordering::Release);
    thread::sleep(Duration::from_millis(30));

    if shared.noise_capture_cancel.load(Ordering::Acquire) {
        return Err(AppError::Cancelled("Captura cancelada.".to_string()));
    }

    let samples = {
        let mut buf = lock_mutex(&shared.noise_capture_buf, "noise_capture_buf")?;
        std::mem::take(&mut *buf)
    };
    if samples.len() < 4096 {
        return Err(AppError::Audio(
            "No se recibió señal de entrada durante la captura de ruido.".to_string(),
        ));
    }
    Ok(samples)
}

#[cfg(not(windows))]
fn build_input_stream_typed<T>(
    device: &cpal::Device,
    stream_cfg: cpal::StreamConfig,
    in_ch: usize,
    in_sr: u32,
    shared: Arc<EngineShared>,
    mut prod: HeapProd<f32>,
) -> AppResult<cpal::Stream>
where
    T: cpal::SizedSample,
    f32: FromSample<T>,
{
    let mut dc_blocker = DcBlocker::new(in_sr);
    let mut resampler = StreamingResampler::new(in_sr, PROJECT_SAMPLE_RATE);
    let shared_err = Arc::clone(&shared);
    let stream = device
        .build_input_stream(
            stream_cfg,
            move |data: &[T], _| {
                let mode =
                    InputChannelMode::from_u8(shared.input_channel_mode.load(Ordering::Relaxed));
                let capturing = shared.capture_enabled.load(Ordering::Acquire)
                    || shared.noise_capture_enabled.load(Ordering::Acquire);
                let mut peak = 0.0_f32;
                let mut sq_sum = 0.0_f32;
                let mut count = 0_u32;
                let mut clip_hits = 0_u32;
                let mut tmp = [0.0_f32; 8];
                let ch = in_ch.min(tmp.len());

                for frame in data.chunks_exact(in_ch) {
                    for (dst, &src) in tmp[..ch].iter_mut().zip(&frame[..ch]) {
                        *dst = f32::from_sample(src);
                    }
                    let raw_mono = extract_channel(&tmp[..ch], mode);
                    let raw_abs = raw_mono.abs();
                    if raw_abs >= 0.985 {
                        clip_hits += 1;
                    }
                    if raw_abs > peak {
                        peak = raw_abs;
                    }
                    sq_sum += raw_mono * raw_mono;
                    count += 1;
                    let mono = dc_blocker.process(raw_mono);
                    // Always advance the resampler so its filter/cubic history stays warm across
                    // takes and never injects stale samples when capture turns on.
                    resampler.push_sample(mono, |s| {
                        if capturing {
                            let _ = prod.try_push(s);
                        }
                    });
                }
                let rms = if count > 0 {
                    (sq_sum / count as f32).sqrt()
                } else {
                    0.0
                };
                shared
                    .input_peak_bits
                    .fetch_max(peak.to_bits(), Ordering::Relaxed);
                shared
                    .input_rms_bits
                    .store(rms.to_bits(), Ordering::Relaxed);
                if clip_hits > 0 {
                    shared.input_clip.store(true, Ordering::Relaxed);
                    shared
                        .input_clip_count
                        .fetch_add(u64::from(clip_hits), Ordering::Relaxed);
                }
            },
            move |err| super::report_stream_error(&shared_err, "Input", &err),
            None,
        )
        .map_err(|e| AppError::Audio(e.to_string()))?;
    Ok(stream)
}

#[cfg(not(windows))]
pub(crate) fn build_input_stream(
    device: &cpal::Device,
    shared: Arc<EngineShared>,
    prod: HeapProd<f32>,
) -> AppResult<cpal::Stream> {
    let cfg = device
        .default_input_config()
        .map_err(|e| AppError::Audio(e.to_string()))?;
    let in_sr = cfg.sample_rate();
    let in_ch = cfg.channels() as usize;
    let fmt = cfg.sample_format();
    let stream_cfg: cpal::StreamConfig = cfg.into();
    match fmt {
        SampleFormat::F32 => {
            build_input_stream_typed::<f32>(device, stream_cfg, in_ch, in_sr, shared, prod)
        }
        SampleFormat::I32 => {
            build_input_stream_typed::<i32>(device, stream_cfg, in_ch, in_sr, shared, prod)
        }
        SampleFormat::I24 => {
            build_input_stream_typed::<I24>(device, stream_cfg, in_ch, in_sr, shared, prod)
        }
        SampleFormat::I16 => {
            build_input_stream_typed::<i16>(device, stream_cfg, in_ch, in_sr, shared, prod)
        }
        SampleFormat::U16 => {
            build_input_stream_typed::<u16>(device, stream_cfg, in_ch, in_sr, shared, prod)
        }
        unsupported => Err(AppError::Audio(format!(
            "Formato de entrada no soportado: {unsupported:?}"
        ))),
    }
}
