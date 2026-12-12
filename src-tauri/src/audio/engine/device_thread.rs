use cpal::traits::StreamTrait;
use ringbuf::HeapRb;
#[cfg(windows)]
use ringbuf::traits::Producer;
use ringbuf::traits::Split;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread;
use std::time::Duration;

use super::EngineShared;
#[cfg(not(windows))]
use super::capture::build_input_stream;
use super::capture::spawn_capture_drain_thread;
use super::renderer::build_output_stream;
#[cfg(windows)]
use crate::audio::InputChannelMode;
#[cfg(not(windows))]
use crate::audio::find_input_device;
#[cfg(windows)]
use crate::audio::win_capture::{WinCaptureStream, start_wasapi_capture};
use crate::audio::{AudioConfig, find_output_device};
use crate::error::AppResult;
use crate::project::PROJECT_SAMPLE_RATE;

/// How often the controller checks whether a stream reported its device as lost.
const RECONNECT_POLL: Duration = Duration::from_millis(500);

pub(crate) enum DeviceThreadCmd {
    Configure(AudioConfig, Sender<AppResult<()>>),
    PauseStreams(Sender<()>),
    ResumeStreams(AudioConfig, Sender<AppResult<()>>),
}

#[allow(dead_code)] // RAII handles kept alive while streams run
enum InputStreamHandle {
    #[cfg(not(windows))]
    Cpal(cpal::Stream),
    #[cfg(windows)]
    WasapiRaw(WinCaptureStream),
}

fn open_streams(
    shared: &Arc<EngineShared>,
    cfg: &AudioConfig,
    in_slot: &mut Option<InputStreamHandle>,
    out_slot: &mut Option<cpal::Stream>,
    stop_slot: &mut Option<Arc<AtomicBool>>,
) -> AppResult<()> {
    if let Some(flag) = stop_slot.take() {
        flag.store(true, Ordering::Release);
    }
    *in_slot = None;
    *out_slot = None;
    shared.input_active.store(false, Ordering::Release);
    shared.streams_lost.store(false, Ordering::Release);
    shared.raw_active.store(false, Ordering::Release);
    shared.input_peak_bits.store(0, Ordering::Relaxed);
    shared.input_rms_bits.store(0, Ordering::Relaxed);

    shared
        .input_channel_mode
        .store(cfg.input_channel_mode.to_u8(), Ordering::Release);

    let rb = HeapRb::<f32>::new(PROJECT_SAMPLE_RATE as usize * 4);
    let (prod, cons) = rb.split();

    let stop_flag = Arc::new(AtomicBool::new(false));
    spawn_capture_drain_thread(Arc::clone(shared), cons, Arc::clone(&stop_flag))?;
    *stop_slot = Some(stop_flag);

    #[cfg(windows)]
    {
        let mut prod = prod;
        let shared_mode = Arc::clone(shared);
        let shared_cb = Arc::clone(shared);
        let shared_lost = Arc::clone(shared);
        match start_wasapi_capture(
            cfg.input_device_id.clone(),
            cfg.raw_input_mode,
            move || {
                InputChannelMode::from_u8(shared_mode.input_channel_mode.load(Ordering::Relaxed))
            },
            move |peak, rms, clip_hits, samples_48k| {
                shared_cb
                    .input_peak_bits
                    .fetch_max(peak.to_bits(), Ordering::Relaxed);
                shared_cb
                    .input_rms_bits
                    .store(rms.to_bits(), Ordering::Relaxed);
                if clip_hits > 0 {
                    shared_cb.input_clip.store(true, Ordering::Relaxed);
                    shared_cb
                        .input_clip_count
                        .fetch_add(u64::from(clip_hits), Ordering::Relaxed);
                }
                if shared_cb.capture_enabled.load(Ordering::Acquire)
                    || shared_cb.noise_capture_enabled.load(Ordering::Acquire)
                {
                    let _ = prod.push_slice(samples_48k);
                }
            },
            move || {
                shared_lost.input_active.store(false, Ordering::Release);
                shared_lost.streams_lost.store(true, Ordering::Release);
            },
        ) {
            Ok(stream) => {
                shared
                    .raw_active
                    .store(stream.raw_active, Ordering::Release);
                *in_slot = Some(InputStreamHandle::WasapiRaw(stream));
                shared.input_active.store(true, Ordering::Release);
            }
            Err(e) => {
                eprintln!("[Arco] WASAPI capture unavailable ({e})");
            }
        }
    }

    #[cfg(not(windows))]
    if let Some(in_dev) = find_input_device(cfg.input_device_id.as_deref()) {
        match build_input_stream(&in_dev, Arc::clone(shared), prod) {
            // On Android this fails until RECORD_AUDIO is granted; the UI asks for it and
            // reopens the streams, so a missing input is not fatal.
            Ok(stream) => match stream.play() {
                Ok(()) => {
                    *in_slot = Some(InputStreamHandle::Cpal(stream));
                    shared.input_active.store(true, Ordering::Release);
                }
                Err(e) => eprintln!("[Arco] Input stream could not start: {e}"),
            },
            Err(e) => eprintln!("[Arco] Input stream error: {e}"),
        }
    }

    if let Some(out_dev) = find_output_device(cfg.output_device_id.as_deref()) {
        let stream = build_output_stream(&out_dev, Arc::clone(shared))?;
        let _ = stream.play();
        *out_slot = Some(stream);
    }

    Ok(())
}

pub(crate) fn spawn_device_thread(shared: Arc<EngineShared>) -> Sender<DeviceThreadCmd> {
    let (device_tx, device_rx) = mpsc::channel::<DeviceThreadCmd>();

    let spawn_result = thread::Builder::new()
        .name("arco-audio-controller".to_string())
        .spawn(move || {
            let mut in_stream: Option<InputStreamHandle> = None;
            let mut out_stream: Option<cpal::Stream> = None;
            let mut drain_stop: Option<Arc<AtomicBool>> = None;
            // Config of the open streams; `None` while paused (calibration / background).
            let mut active_cfg = Some(AudioConfig::default());

            let _ = open_streams(
                &shared,
                &AudioConfig::default(),
                &mut in_stream,
                &mut out_stream,
                &mut drain_stop,
            );

            loop {
                let cmd = match device_rx.recv_timeout(RECONNECT_POLL) {
                    Ok(cmd) => cmd,
                    Err(RecvTimeoutError::Timeout) => {
                        if let Some(cfg) = &active_cfg
                            && shared.streams_lost.load(Ordering::Acquire)
                            && let Err(e) = open_streams(
                                &shared,
                                cfg,
                                &mut in_stream,
                                &mut out_stream,
                                &mut drain_stop,
                            )
                        {
                            eprintln!("[Arco] Reconnecting audio streams failed: {e}");
                            // Keep retrying on the next poll until the OS finishes device handover.
                            shared.streams_lost.store(true, Ordering::Release);
                        }
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => break,
                };
                match cmd {
                    DeviceThreadCmd::Configure(cfg, reply)
                    | DeviceThreadCmd::ResumeStreams(cfg, reply) => {
                        let res = open_streams(
                            &shared,
                            &cfg,
                            &mut in_stream,
                            &mut out_stream,
                            &mut drain_stop,
                        );
                        active_cfg = Some(cfg);
                        let _ = reply.send(res);
                    }
                    DeviceThreadCmd::PauseStreams(reply) => {
                        if let Some(flag) = drain_stop.take() {
                            flag.store(true, Ordering::Release);
                        }
                        in_stream = None;
                        out_stream = None;
                        active_cfg = None;
                        shared.input_active.store(false, Ordering::Release);
                        let _ = reply.send(());
                    }
                }
            }
        });

    if let Err(e) = spawn_result {
        eprintln!("[Arco] Failed to spawn audio controller thread: {e}");
    }

    device_tx
}
