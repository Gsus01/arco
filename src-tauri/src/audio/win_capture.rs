#![cfg(windows)]

use anyhow::{anyhow, Result};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use wasapi::{
    initialize_mta, AudioClientProperties, DeviceEnumerator, Direction, SampleType, StreamCategory,
    StreamMode, StreamOption, WaveFormat,
};

use crate::audio::{extract_channel, InputChannelMode, StreamingResampler};
use crate::project::PROJECT_SAMPLE_RATE;

/// Handle to a dedicated Windows WASAPI capture thread that requests
/// `AUDCLNT_STREAMOPTIONS_RAW` + `AudioCategory_Media` to bypass Windows
/// speech-oriented noise suppression (e.g. Qualcomm Aqstic / Windows Studio Effects)
/// that otherwise filters out sustained violin notes as "background noise".
pub struct WinCaptureStream {
    stop_flag: Arc<AtomicBool>,
    join_handle: Option<JoinHandle<()>>,
}

impl Drop for WinCaptureStream {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Release);
        if let Some(h) = self.join_handle.take() {
            let _ = h.join();
        }
    }
}

fn find_wasapi_input_device(device_name: Option<&str>) -> Result<wasapi::Device> {
    let enumerator = DeviceEnumerator::new().map_err(|e| anyhow!("WASAPI enumerator: {e}"))?;
    if let Some(target) = device_name {
        if let Ok(collection) = enumerator.get_device_collection(Direction::Capture) {
            for dev in (&collection).into_iter().flatten() {
                if dev.get_friendlyname().ok().as_deref() == Some(target) {
                    return Ok(dev);
                }
            }
        }
    }
    enumerator
        .get_default_device(Direction::Capture)
        .map_err(|e| anyhow!("No se encontró dispositivo de entrada WASAPI: {e}"))
}

pub fn start_wasapi_capture<F>(
    device_name: Option<String>,
    raw_mode: bool,
    get_channel_mode: impl Fn() -> InputChannelMode + Send + 'static,
    mut on_samples: F,
) -> Result<WinCaptureStream>
where
    F: FnMut(f32, f32, bool, &[f32]) + Send + 'static,
{
    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_clone = Arc::clone(&stop_flag);
    let (init_tx, init_rx) = std::sync::mpsc::channel::<Result<()>>();

    let join_handle = thread::Builder::new()
        .name("arco-wasapi-capture".to_string())
        .spawn(move || {
            let _ = initialize_mta();

            let setup = (|| -> Result<(
                wasapi::AudioClient,
                wasapi::Handle,
                wasapi::AudioCaptureClient,
                u32,
                usize,
                bool,
            )> {
                let device = find_wasapi_input_device(device_name.as_deref())?;

                // Try RAW mode first (bypasses Windows AI voice noise suppression that eats violin).
                // Fall back to standard shared mode if the driver rejects RAW mode.
                let mut client = device
                    .get_iaudioclient()
                    .map_err(|e| anyhow!("get_iaudioclient: {e}"))?;

                let mut opened = false;
                let mut sample_rate = PROJECT_SAMPLE_RATE;
                let mut channels = 2usize;
                let mut is_float = true;

                if raw_mode {
                    let props = AudioClientProperties::new()
                        .set_category(StreamCategory::Media)
                        .set_option(StreamOption::Raw);
                    if client.set_properties(props).is_ok() {
                        if let Ok(mix_fmt) = client.get_mixformat() {
                            let sr = mix_fmt.get_samplespersec();
                            let ch = mix_fmt.get_nchannels().max(1);
                            let (_, min_period) = client.get_device_period().unwrap_or((100_000, 100_000));
                            let buf_hns = min_period.max(100_000); // >= 10 ms

                            // First try native mix format with autoconvert: false (strictest RAW)
                            let float_fmt = WaveFormat::new(32, 32, SampleType::Float, sr as usize, ch as usize, None);
                            let mode_raw = StreamMode::EventsShared {
                                autoconvert: false,
                                buffer_duration_hns: buf_hns,
                            };
                            if client
                                .initialize_client(&mix_fmt, Direction::Capture, mode_raw, None)
                                .is_ok()
                            {
                                sample_rate = sr;
                                channels = ch as usize;
                                is_float = matches!(mix_fmt.get_subformat(), Ok(SampleType::Float));
                                opened = true;
                            } else {
                                // Re-acquire client and try RAW + autoconvert to f32
                                client = device
                                    .get_iaudioclient()
                                    .map_err(|e| anyhow!("get_iaudioclient retry: {e}"))?;
                                let _ = client.set_properties(props);
                                let mode_auto = StreamMode::EventsShared {
                                    autoconvert: true,
                                    buffer_duration_hns: buf_hns,
                                };
                                if client
                                    .initialize_client(&float_fmt, Direction::Capture, mode_auto, None)
                                    .is_ok()
                                {
                                    sample_rate = sr;
                                    channels = ch as usize;
                                    is_float = true;
                                    opened = true;
                                }
                            }
                        }
                    }
                }

                if !opened {
                    client = device
                        .get_iaudioclient()
                        .map_err(|e| anyhow!("get_iaudioclient fallback: {e}"))?;
                    let props = AudioClientProperties::new().set_category(StreamCategory::Media);
                    let _ = client.set_properties(props);

                    let mix_fmt = client
                        .get_mixformat()
                        .map_err(|e| anyhow!("get_mixformat: {e}"))?;
                    let sr = mix_fmt.get_samplespersec();
                    let ch = mix_fmt.get_nchannels().max(1);
                    let (_, min_period) = client.get_device_period().unwrap_or((100_000, 100_000));
                    let float_fmt = WaveFormat::new(32, 32, SampleType::Float, sr as usize, ch as usize, None);
                    let mode_auto = StreamMode::EventsShared {
                        autoconvert: true,
                        buffer_duration_hns: min_period.max(100_000),
                    };
                    client
                        .initialize_client(&float_fmt, Direction::Capture, mode_auto, None)
                        .map_err(|e| anyhow!("WASAPI initialize_client: {e}"))?;
                    sample_rate = sr;
                    channels = ch as usize;
                    is_float = true;
                }

                let h_event = client
                    .set_get_eventhandle()
                    .map_err(|e| anyhow!("set_get_eventhandle: {e}"))?;
                let capture_client = client
                    .get_audiocaptureclient()
                    .map_err(|e| anyhow!("get_audiocaptureclient: {e}"))?;
                client
                    .start_stream()
                    .map_err(|e| anyhow!("start_stream: {e}"))?;

                Ok((client, h_event, capture_client, sample_rate, channels, is_float))
            })();

            let (client, h_event, capture_client, in_sr, in_ch, is_float) = match setup {
                Ok(v) => {
                    let _ = init_tx.send(Ok(()));
                    v
                }
                Err(e) => {
                    let _ = init_tx.send(Err(e));
                    return;
                }
            };

            let bytes_per_sample = if is_float { 4usize } else { 2usize };
            let bytes_per_frame = in_ch * bytes_per_sample;
            let mut raw_buf = vec![0u8; bytes_per_frame * 8192];
            let mut resampler = StreamingResampler::new(in_sr, PROJECT_SAMPLE_RATE);
            let mut out_48k: Vec<f32> = Vec::with_capacity(4096);
            let mut frame_f32 = [0.0_f32; 16];

            while !stop_clone.load(Ordering::Acquire) {
                let _ = h_event.wait_for_event(50);
                if stop_clone.load(Ordering::Acquire) {
                    break;
                }

                loop {
                    let next_frames = match capture_client.get_next_packet_size() {
                        Ok(Some(n)) if n > 0 => n as usize,
                        _ => break,
                    };
                    let needed = next_frames * bytes_per_frame;
                    if raw_buf.len() < needed {
                        raw_buf.resize(needed, 0);
                    }
                    let Ok((frames_read, _info)) =
                        capture_client.read_from_device(&mut raw_buf[..needed])
                    else {
                        break;
                    };
                    if frames_read == 0 {
                        break;
                    }

                    let mode = get_channel_mode();
                    let ch_clamped = in_ch.min(frame_f32.len());
                    let mut peak = 0.0_f32;
                    let mut sq_sum = 0.0_f32;
                    out_48k.clear();

                    for f in 0..frames_read as usize {
                        let base = f * bytes_per_frame;
                        if is_float {
                            for c in 0..ch_clamped {
                                let off = base + c * 4;
                                frame_f32[c] = f32::from_le_bytes([
                                    raw_buf[off],
                                    raw_buf[off + 1],
                                    raw_buf[off + 2],
                                    raw_buf[off + 3],
                                ]);
                            }
                        } else {
                            for c in 0..ch_clamped {
                                let off = base + c * 2;
                                let s = i16::from_le_bytes([raw_buf[off], raw_buf[off + 1]]);
                                frame_f32[c] = s as f32 / i16::MAX as f32;
                            }
                        }

                        let mono = extract_channel(&frame_f32[..ch_clamped], mode);
                        let abs = mono.abs();
                        if abs > peak {
                            peak = abs;
                        }
                        sq_sum += mono * mono;
                        resampler.push_sample(mono, |s| out_48k.push(s));
                    }

                    let rms = (sq_sum / frames_read as f32).sqrt();
                    let clipped = peak >= 0.98;
                    on_samples(peak, rms, clipped, &out_48k);
                }
            }

            let _ = client.stop_stream();
        })?;

    init_rx
        .recv()
        .map_err(|_| anyhow!("El hilo WASAPI terminó inesperadamente"))??;

    Ok(WinCaptureStream {
        stop_flag,
        join_handle: Some(join_handle),
    })
}
