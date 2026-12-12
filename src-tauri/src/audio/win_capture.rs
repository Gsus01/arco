#![cfg(windows)]

use anyhow::{Result, anyhow};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, JoinHandle};
use wasapi::{
    AudioClientProperties, DeviceEnumerator, Direction, SampleType, StreamCategory, StreamMode,
    StreamOption, WaveFormat, initialize_mta,
};

use crate::audio::{DcBlocker, InputChannelMode, StreamingResampler, extract_channel};
use crate::project::PROJECT_SAMPLE_RATE;

/// Handle to a dedicated Windows WASAPI capture thread that requests
/// `AUDCLNT_STREAMOPTIONS_RAW` + `AudioCategory_Media` to bypass Windows
/// speech-oriented noise suppression (e.g. Qualcomm Aqstic / Windows Studio Effects)
/// that otherwise filters out sustained violin notes as "background noise".
pub struct WinCaptureStream {
    pub(crate) raw_active: bool,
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

/// Sample encodings a shared-mode WASAPI mix format can use. Pro interfaces in RAW mode
/// often expose 24-bit integers (3- or 4-byte containers) instead of f32.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SampleKind {
    F32,
    I16,
    /// 24-bit integer packed in 3 bytes.
    I24,
    /// 32-bit container (32-bit integers, or 24 valid bits left-justified).
    I32,
}

impl SampleKind {
    fn from_format(fmt: &WaveFormat) -> Option<Self> {
        let bits = fmt.get_bitspersample();
        match (fmt.get_subformat().ok()?, bits) {
            (SampleType::Float, 32) => Some(SampleKind::F32),
            (SampleType::Int, 16) => Some(SampleKind::I16),
            (SampleType::Int, 24) => Some(SampleKind::I24),
            (SampleType::Int, 32) => Some(SampleKind::I32),
            _ => None,
        }
    }

    #[inline]
    fn container_bytes(self) -> usize {
        match self {
            SampleKind::F32 | SampleKind::I32 => 4,
            SampleKind::I16 => 2,
            SampleKind::I24 => 3,
        }
    }

    /// Decodes one little-endian sample from the start of `b` into [-1.0, 1.0].
    #[inline]
    fn decode(self, b: &[u8]) -> f32 {
        match self {
            SampleKind::F32 => f32::from_le_bytes([b[0], b[1], b[2], b[3]]),
            SampleKind::I16 => i16::from_le_bytes([b[0], b[1]]) as f32 / i16::MAX as f32,
            SampleKind::I24 => {
                (i32::from_le_bytes([0, b[0], b[1], b[2]]) >> 8) as f32 / 8_388_607.0
            }
            SampleKind::I32 => {
                (i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f64 / i32::MAX as f64) as f32
            }
        }
    }
}

fn find_wasapi_input_device(device_name: Option<&str>) -> Result<wasapi::Device> {
    let enumerator = DeviceEnumerator::new().map_err(|e| anyhow!("WASAPI enumerator: {e}"))?;
    if let Some(target) = device_name
        && let Ok(collection) = enumerator.get_device_collection(Direction::Capture)
    {
        for dev in (&collection).into_iter().flatten() {
            if dev.get_friendlyname().ok().as_deref() == Some(target) {
                return Ok(dev);
            }
        }
    }
    enumerator
        .get_default_device(Direction::Capture)
        .map_err(|e| anyhow!("No se encontró dispositivo de entrada WASAPI: {e}"))
}

pub fn start_wasapi_capture<F, L>(
    device_name: Option<String>,
    raw_mode: bool,
    get_channel_mode: impl Fn() -> InputChannelMode + Send + 'static,
    mut on_samples: F,
    on_stream_lost: L,
) -> Result<WinCaptureStream>
where
    F: FnMut(f32, f32, u32, &[f32]) + Send + 'static,
    L: Fn() + Send + 'static,
{
    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_clone = Arc::clone(&stop_flag);
    let (init_tx, init_rx) = std::sync::mpsc::channel::<Result<bool>>();

    let join_handle = thread::Builder::new()
        .name("arco-wasapi-capture".to_string())
        .spawn(move || {
            let _ = initialize_mta();

            struct CaptureSetup {
                client: wasapi::AudioClient,
                h_event: wasapi::Handle,
                capture_client: wasapi::AudioCaptureClient,
                sample_rate: u32,
                channels: usize,
                kind: SampleKind,
                frame_bytes: usize,
                raw_active: bool,
            }
            let setup = (|| -> Result<CaptureSetup> {
                let device = find_wasapi_input_device(device_name.as_deref())?;

                // Try RAW mode first (bypasses Windows AI voice noise suppression that eats violin).
                // Fall back to standard shared mode if the driver rejects RAW mode.
                let mut client = device
                    .get_iaudioclient()
                    .map_err(|e| anyhow!("get_iaudioclient: {e}"))?;

                let mut opened = false;
                let mut sample_rate = PROJECT_SAMPLE_RATE;
                let mut channels = 2usize;
                let mut kind = SampleKind::F32;
                let mut frame_bytes = 0usize;

                if raw_mode {
                    let props = AudioClientProperties::new()
                        .set_category(StreamCategory::Media)
                        .set_option(StreamOption::Raw);
                    if client.set_properties(props).is_ok()
                        && let Ok(mix_fmt) = client.get_mixformat()
                    {
                        let sr = mix_fmt.get_samplespersec();
                        let ch = mix_fmt.get_nchannels().max(1);
                        let (def_period, _) =
                            client.get_device_period().unwrap_or((100_000, 100_000));
                        // 50 ms ring headroom avoids WASAPI packet drops under UI load while
                        // event-driven shared mode still wakes at every device period (~10 ms).
                        let buf_hns = def_period.max(500_000);

                        // First try native mix format with autoconvert: false (strictest RAW)
                        let float_fmt = WaveFormat::new(
                            32,
                            32,
                            SampleType::Float,
                            sr as usize,
                            ch as usize,
                            None,
                        );
                        let mode_raw = StreamMode::EventsShared {
                            autoconvert: false,
                            buffer_duration_hns: buf_hns,
                        };
                        // Only take the native format if we know how to decode it
                        // (otherwise go straight to the f32 autoconvert attempt below).
                        let native_kind = SampleKind::from_format(&mix_fmt);
                        if native_kind.is_some()
                            && client
                                .initialize_client(&mix_fmt, Direction::Capture, mode_raw, None)
                                .is_ok()
                        {
                            sample_rate = sr;
                            channels = ch as usize;
                            kind = native_kind.unwrap_or(SampleKind::F32);
                            frame_bytes = mix_fmt.get_blockalign() as usize;
                            opened = true;
                        } else {
                            // Re-acquire client and try RAW + autoconvert to f32
                            client = device
                                .get_iaudioclient()
                                .map_err(|e| anyhow!("get_iaudioclient retry: {e}"))?;
                            let raw_accepted = client.set_properties(props).is_ok();
                            let mode_auto = StreamMode::EventsShared {
                                autoconvert: true,
                                buffer_duration_hns: buf_hns,
                            };
                            if raw_accepted
                                && client
                                    .initialize_client(
                                        &float_fmt,
                                        Direction::Capture,
                                        mode_auto,
                                        None,
                                    )
                                    .is_ok()
                            {
                                sample_rate = sr;
                                channels = ch as usize;
                                kind = SampleKind::F32;
                                frame_bytes = ch as usize * 4;
                                opened = true;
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
                    let (def_period, _) = client.get_device_period().unwrap_or((100_000, 100_000));
                    let float_fmt =
                        WaveFormat::new(32, 32, SampleType::Float, sr as usize, ch as usize, None);
                    let mode_auto = StreamMode::EventsShared {
                        autoconvert: true,
                        buffer_duration_hns: def_period.max(500_000),
                    };
                    client
                        .initialize_client(&float_fmt, Direction::Capture, mode_auto, None)
                        .map_err(|e| anyhow!("WASAPI initialize_client: {e}"))?;
                    sample_rate = sr;
                    channels = ch as usize;
                    kind = SampleKind::F32;
                    frame_bytes = ch as usize * 4;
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

                Ok(CaptureSetup {
                    client,
                    h_event,
                    capture_client,
                    sample_rate,
                    channels,
                    kind,
                    frame_bytes,
                    raw_active: opened,
                })
            })();

            let CaptureSetup {
                client,
                h_event,
                capture_client,
                sample_rate: in_sr,
                channels: in_ch,
                kind,
                frame_bytes,
                raw_active,
            } = match setup {
                Ok(v) => v,
                Err(e) => {
                    let _ = init_tx.send(Err(e));
                    return;
                }
            };

            let sample_bytes = kind.container_bytes();
            let bytes_per_frame = frame_bytes.max(in_ch * sample_bytes);
            let frames = client.get_buffer_size().unwrap_or(8192).max(8192) as usize;
            let mut raw_buf = vec![0u8; bytes_per_frame * frames];
            let mut dc_blocker = DcBlocker::new(in_sr);
            let mut resampler = StreamingResampler::new(in_sr, PROJECT_SAMPLE_RATE);
            let out_capacity =
                (frames * PROJECT_SAMPLE_RATE as usize).div_ceil(in_sr.max(1) as usize) + 2;
            let mut out_48k: Vec<f32> = Vec::with_capacity(out_capacity);
            let _ = init_tx.send(Ok(raw_active));
            let mut frame_f32 = [0.0_f32; 16];
            let mut warned_discontinuity = false;

            'capture: while !stop_clone.load(Ordering::Acquire) {
                let _ = h_event.wait_for_event(50);
                if stop_clone.load(Ordering::Acquire) {
                    break;
                }

                loop {
                    let next_frames = match capture_client.get_next_packet_size() {
                        Ok(Some(n)) if n > 0 => n as usize,
                        Ok(_) => break,
                        Err(e) => {
                            eprintln!("[Arco] WASAPI capture stream lost ({e}); reopening");
                            on_stream_lost();
                            break 'capture;
                        }
                    };
                    let needed = next_frames * bytes_per_frame;
                    if raw_buf.len() < needed {
                        on_stream_lost();
                        break 'capture;
                    }
                    let (frames_read, info) =
                        match capture_client.read_from_device(&mut raw_buf[..needed]) {
                            Ok(res) => res,
                            Err(e) => {
                                eprintln!("[Arco] WASAPI read error ({e}); reopening");
                                on_stream_lost();
                                break 'capture;
                            }
                        };
                    if frames_read == 0 {
                        break;
                    }
                    if info.flags.data_discontinuity && !warned_discontinuity {
                        warned_discontinuity = true;
                        eprintln!("[Arco] WASAPI capture discontinuity detected");
                    }

                    let mode = get_channel_mode();
                    let ch_clamped = in_ch.min(frame_f32.len());
                    let mut peak = 0.0_f32;
                    let mut sq_sum = 0.0_f32;
                    let mut clip_hits = 0_u32;
                    out_48k.clear();

                    for f in 0..frames_read as usize {
                        let base = f * bytes_per_frame;
                        for c in 0..ch_clamped {
                            frame_f32[c] = kind.decode(&raw_buf[base + c * sample_bytes..]);
                        }

                        let raw_mono = extract_channel(&frame_f32[..ch_clamped], mode);
                        let raw_abs = raw_mono.abs();
                        if raw_abs >= 0.985 {
                            clip_hits += 1;
                        }
                        if raw_abs > peak {
                            peak = raw_abs;
                        }
                        sq_sum += raw_mono * raw_mono;
                        let mono = dc_blocker.process(raw_mono);
                        resampler.push_sample(mono, |s| out_48k.push(s));
                    }

                    let rms = (sq_sum / frames_read as f32).sqrt();
                    on_samples(peak, rms, clip_hits, &out_48k);
                }
            }

            let _ = client.stop_stream();
        })?;

    let raw_active = init_rx
        .recv()
        .map_err(|_| anyhow!("El hilo WASAPI terminó inesperadamente"))??;

    Ok(WinCaptureStream {
        raw_active,
        stop_flag,
        join_handle: Some(join_handle),
    })
}

#[cfg(test)]
mod tests {
    use super::SampleKind;

    #[test]
    fn decodes_integer_and_float_containers() {
        assert_eq!(SampleKind::F32.decode(&0.5_f32.to_le_bytes()), 0.5);
        assert!((SampleKind::I16.decode(&(i16::MAX / 2).to_le_bytes()) - 0.5).abs() < 1e-3);

        // 24-bit packed: +half scale and -full scale
        let half24 = (8_388_607_i32 / 2).to_le_bytes();
        assert!((SampleKind::I24.decode(&half24[..3]) - 0.5).abs() < 1e-5);
        let neg24 = (-8_388_608_i32).to_le_bytes();
        assert!((SampleKind::I24.decode(&neg24[..3]) + 1.0).abs() < 1e-5);

        // 24 valid bits left-justified in a 32-bit container
        let half32 = ((8_388_607_i32 / 2) << 8).to_le_bytes();
        assert!((SampleKind::I32.decode(&half32) - 0.5).abs() < 1e-5);
    }
}
