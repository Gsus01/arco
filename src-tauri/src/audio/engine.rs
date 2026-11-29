use anyhow::{anyhow, Result};
use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::SampleFormat;
use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::HeapRb;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use uuid::Uuid;

use crate::audio::fx::compressor::{CompressorSettings, SoftCompressor};
use crate::audio::fx::eq::{EqSettings, ThreeBandEq};
use crate::audio::reverb::{ReverbSettings, StereoReverb};
#[cfg(windows)]
use crate::audio::win_capture::{start_wasapi_capture, WinCaptureStream};
#[cfg(not(windows))]
use crate::audio::{extract_channel, find_input_device, StreamingResampler};
use crate::audio::{find_output_device, AudioConfig, InputChannelMode};
use crate::metronome::{musical_position, sample_at, samples_per_beat, MetronomeParams};
use crate::project::{
    compute_peaks, now_unix_secs, takes_dir, write_wav_f32_mono, Take, PROJECT_SAMPLE_RATE,
    WAVEFORM_BUCKETS,
};

const LIVE_PEAK_BLOCK: usize = 1440; // 30 ms @ 48 kHz
const MAX_LIVE_PEAKS: usize = 360;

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
    pub input_peak: f32,
    pub input_rms: f32,
    pub input_clip: bool,
    pub output_peak_l: f32,
    pub output_peak_r: f32,
    pub track_gr_db: f32,
    pub master_gr_db: f32,
    pub recording_track_id: Option<String>,
    pub recording_duration_secs: f64,
    pub recording_peaks: Vec<f32>,
    pub total_duration_secs: f64,
}

#[derive(Debug, Clone)]
pub struct LoadedTrack {
    pub id: String,
    pub gain: f32,
    pub pan: f32,
    /// Constant-power pan gains precomputed from `pan` (avoids sin/cos per sample).
    pub pan_l: f32,
    pub pan_r: f32,
    pub muted: bool,
    pub solo: bool,
    pub offset_samples: i64,
    pub fx_bypass: bool,
    pub use_custom: bool,
    pub reverb: ReverbSettings,
    pub eq: EqSettings,
    pub compressor: CompressorSettings,
    pub samples: Arc<Vec<f32>>,
}

struct ActiveCapture {
    track_id: String,
    project_dir: PathBuf,
    latency_comp_samples: usize,
    take_number: usize,
    samples: Vec<f32>,
    live_peaks: Vec<f32>,
    peak_accum: f32,
    peak_count: usize,
}

impl ActiveCapture {
    fn push_samples(&mut self, slice: &[f32]) {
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

    fn downsampled_live_peaks(&self) -> Vec<f32> {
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

struct EngineShared {
    mode: AtomicU8,
    playhead: AtomicI64,
    preview_playhead: AtomicI64,
    pre_delay_remaining_samples: AtomicI64,
    capture_enabled: AtomicBool,
    noise_capture_enabled: AtomicBool,
    noise_capture_cancel: AtomicBool,

    bpm_x100: AtomicU32,
    beats_per_bar: AtomicU8,
    count_in_bars: AtomicU8,
    metronome_enabled: AtomicBool,
    metronome_volume_x1000: AtomicU32,

    fx_bypass: AtomicBool,
    reverb_enabled: AtomicBool,
    reverb_mix_x1000: AtomicU32,
    reverb_room_x1000: AtomicU32,
    reverb_damp_x1000: AtomicU32,
    reverb_reset: AtomicBool,

    master_eq_enabled: AtomicBool,
    master_eq_low_bits: AtomicU32,
    master_eq_mid_bits: AtomicU32,
    master_eq_high_bits: AtomicU32,

    master_comp_enabled: AtomicBool,
    master_comp_amount_bits: AtomicU32,
    master_comp_makeup_bits: AtomicU32,

    input_channel_mode: AtomicU8,
    input_peak_bits: AtomicU32,
    input_rms_bits: AtomicU32,
    input_clip: AtomicBool,
    output_peak_l_bits: AtomicU32,
    output_peak_r_bits: AtomicU32,
    track_gr_bits: AtomicU32,
    master_gr_bits: AtomicU32,

    recording_samples: AtomicU64,
    total_duration_samples: AtomicU64,

    tracks_version: AtomicU64,
    tracks: Mutex<Arc<Vec<LoadedTrack>>>,
    selected_track_id: Mutex<Option<String>>,
    selected_track_version: AtomicU64,
    recording_track_id: Mutex<Option<String>>,
    active_capture: Mutex<Option<ActiveCapture>>,
    noise_capture_buf: Mutex<Vec<f32>>,
}

impl EngineShared {
    fn new() -> Self {
        let def_rev = ReverbSettings::default();
        let def_eq = EqSettings::default();
        let def_comp = CompressorSettings::default();
        Self {
            mode: AtomicU8::new(TransportMode::Stopped as u8),
            playhead: AtomicI64::new(0),
            preview_playhead: AtomicI64::new(0),
            pre_delay_remaining_samples: AtomicI64::new(0),
            capture_enabled: AtomicBool::new(false),
            noise_capture_enabled: AtomicBool::new(false),
            noise_capture_cancel: AtomicBool::new(false),
            bpm_x100: AtomicU32::new(10000),
            beats_per_bar: AtomicU8::new(4),
            count_in_bars: AtomicU8::new(1),
            metronome_enabled: AtomicBool::new(true),
            metronome_volume_x1000: AtomicU32::new(700),
            fx_bypass: AtomicBool::new(false),
            reverb_enabled: AtomicBool::new(def_rev.enabled),
            reverb_mix_x1000: AtomicU32::new((def_rev.mix * 1000.0) as u32),
            reverb_room_x1000: AtomicU32::new((def_rev.room_size * 1000.0) as u32),
            reverb_damp_x1000: AtomicU32::new((def_rev.damping * 1000.0) as u32),
            reverb_reset: AtomicBool::new(false),
            master_eq_enabled: AtomicBool::new(def_eq.enabled),
            master_eq_low_bits: AtomicU32::new(def_eq.low_db.to_bits()),
            master_eq_mid_bits: AtomicU32::new(def_eq.mid_db.to_bits()),
            master_eq_high_bits: AtomicU32::new(def_eq.high_db.to_bits()),
            master_comp_enabled: AtomicBool::new(def_comp.enabled),
            master_comp_amount_bits: AtomicU32::new(def_comp.amount.to_bits()),
            master_comp_makeup_bits: AtomicU32::new(def_comp.makeup_db.to_bits()),
            input_channel_mode: AtomicU8::new(InputChannelMode::MonoCh1.to_u8()),
            input_peak_bits: AtomicU32::new(0),
            input_rms_bits: AtomicU32::new(0),
            input_clip: AtomicBool::new(false),
            output_peak_l_bits: AtomicU32::new(0),
            output_peak_r_bits: AtomicU32::new(0),
            track_gr_bits: AtomicU32::new(0),
            master_gr_bits: AtomicU32::new(0),
            recording_samples: AtomicU64::new(0),
            total_duration_samples: AtomicU64::new(0),
            tracks_version: AtomicU64::new(0),
            tracks: Mutex::new(Arc::new(Vec::new())),
            selected_track_id: Mutex::new(None),
            selected_track_version: AtomicU64::new(0),
            recording_track_id: Mutex::new(None),
            active_capture: Mutex::new(None),
            noise_capture_buf: Mutex::new(Vec::new()),
        }
    }

    fn bpm(&self) -> f32 {
        self.bpm_x100.load(Ordering::Relaxed) as f32 / 100.0
    }

    fn metronome_params(&self) -> MetronomeParams {
        MetronomeParams {
            bpm: self.bpm(),
            beats_per_bar: self.beats_per_bar.load(Ordering::Relaxed).max(1),
            sample_rate: PROJECT_SAMPLE_RATE,
            volume: self.metronome_volume_x1000.load(Ordering::Relaxed) as f32 / 1000.0,
        }
    }

    fn reverb_settings(&self) -> ReverbSettings {
        ReverbSettings {
            enabled: self.reverb_enabled.load(Ordering::Relaxed),
            mix: self.reverb_mix_x1000.load(Ordering::Relaxed) as f32 / 1000.0,
            room_size: self.reverb_room_x1000.load(Ordering::Relaxed) as f32 / 1000.0,
            damping: self.reverb_damp_x1000.load(Ordering::Relaxed) as f32 / 1000.0,
        }
    }

    fn master_eq_settings(&self) -> EqSettings {
        EqSettings {
            enabled: self.master_eq_enabled.load(Ordering::Relaxed),
            low_db: f32::from_bits(self.master_eq_low_bits.load(Ordering::Relaxed)),
            mid_db: f32::from_bits(self.master_eq_mid_bits.load(Ordering::Relaxed)),
            high_db: f32::from_bits(self.master_eq_high_bits.load(Ordering::Relaxed)),
        }
    }

    fn master_comp_settings(&self) -> CompressorSettings {
        CompressorSettings {
            enabled: self.master_comp_enabled.load(Ordering::Relaxed),
            amount: f32::from_bits(self.master_comp_amount_bits.load(Ordering::Relaxed)),
            makeup_db: f32::from_bits(self.master_comp_makeup_bits.load(Ordering::Relaxed)),
        }
    }
}

enum DeviceThreadCmd {
    Configure(AudioConfig, Sender<Result<()>>),
    PauseStreams(Sender<()>),
    ResumeStreams(AudioConfig, Sender<Result<()>>),
}

pub struct AudioEngine {
    shared: Arc<EngineShared>,
    device_tx: Sender<DeviceThreadCmd>,
    config: Mutex<AudioConfig>,
}

impl Default for AudioEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl AudioEngine {
    pub fn new() -> Self {
        let shared = Arc::new(EngineShared::new());
        let (device_tx, device_rx) = mpsc::channel::<DeviceThreadCmd>();

        let shared_dev = Arc::clone(&shared);
        thread::Builder::new()
            .name("arco-audio-controller".to_string())
            .spawn(move || {
                #[allow(dead_code)]
                enum InputStreamHandle {
                    Cpal(cpal::Stream),
                    #[cfg(windows)]
                    WasapiRaw(WinCaptureStream),
                }

                let mut _in_stream: Option<InputStreamHandle> = None;
                let mut _out_stream: Option<cpal::Stream> = None;
                let mut drain_stop: Option<Arc<AtomicBool>> = None;

                let open_streams = |cfg: &AudioConfig,
                                    in_slot: &mut Option<InputStreamHandle>,
                                    out_slot: &mut Option<cpal::Stream>,
                                    stop_slot: &mut Option<Arc<AtomicBool>>|
                 -> Result<()> {
                    if let Some(flag) = stop_slot.take() {
                        flag.store(true, Ordering::Release);
                    }
                    *in_slot = None;
                    *out_slot = None;

                    shared_dev
                        .input_channel_mode
                        .store(cfg.input_channel_mode.to_u8(), Ordering::Release);

                    let rb = HeapRb::<f32>::new(PROJECT_SAMPLE_RATE as usize * 4);
                    let (prod, mut cons) = rb.split();

                    let stop_flag = Arc::new(AtomicBool::new(false));
                    let stop_clone = Arc::clone(&stop_flag);
                    let shared_drain = Arc::clone(&shared_dev);
                    thread::Builder::new()
                        .name("arco-capture-drain".to_string())
                        .spawn(move || {
                            let mut chunk = [0.0_f32; 2048];
                            while !stop_clone.load(Ordering::Acquire) {
                                let avail = cons.occupied_len();
                                if avail > 0 {
                                    let n = cons.pop_slice(&mut chunk);
                                    if n > 0 {
                                        if shared_drain
                                            .noise_capture_enabled
                                            .load(Ordering::Acquire)
                                        {
                                            if let Ok(mut nbuf) =
                                                shared_drain.noise_capture_buf.lock()
                                            {
                                                nbuf.extend_from_slice(&chunk[..n]);
                                            }
                                        } else if let Ok(mut guard) =
                                            shared_drain.active_capture.lock()
                                        {
                                            if let Some(cap) = guard.as_mut() {
                                                cap.push_samples(&chunk[..n]);
                                                shared_drain.recording_samples.store(
                                                    cap.samples.len() as u64,
                                                    Ordering::Relaxed,
                                                );
                                            }
                                        }
                                    }
                                } else {
                                    thread::sleep(Duration::from_millis(4));
                                }
                            }
                        })?;
                    *stop_slot = Some(stop_flag);

                    #[cfg(windows)]
                    {
                        let mut prod = prod;
                        let shared_mode = Arc::clone(&shared_dev);
                        let shared_cb = Arc::clone(&shared_dev);
                        match start_wasapi_capture(
                            cfg.input_device_id.clone(),
                            cfg.raw_input_mode,
                            move || {
                                InputChannelMode::from_u8(
                                    shared_mode.input_channel_mode.load(Ordering::Relaxed),
                                )
                            },
                            move |peak, rms, clipped, samples_48k| {
                                shared_cb
                                    .input_peak_bits
                                    .store(peak.to_bits(), Ordering::Relaxed);
                                shared_cb
                                    .input_rms_bits
                                    .store(rms.to_bits(), Ordering::Relaxed);
                                if clipped {
                                    shared_cb.input_clip.store(true, Ordering::Relaxed);
                                }
                                if shared_cb.capture_enabled.load(Ordering::Acquire)
                                    || shared_cb.noise_capture_enabled.load(Ordering::Acquire)
                                {
                                    let _ = prod.push_slice(samples_48k);
                                }
                            },
                        ) {
                            Ok(stream) => {
                                *in_slot = Some(InputStreamHandle::WasapiRaw(stream));
                            }
                            Err(e) => {
                                eprintln!(
                                    "[Arco] WASAPI RAW capture unavailable ({e}); trying fallback"
                                );
                            }
                        }
                    }

                    #[cfg(not(windows))]
                    if let Some(in_dev) = find_input_device(cfg.input_device_id.as_deref()) {
                        match build_input_stream(&in_dev, Arc::clone(&shared_dev), prod) {
                            Ok(stream) => {
                                let _ = stream.play();
                                *in_slot = Some(InputStreamHandle::Cpal(stream));
                            }
                            Err(e) => eprintln!("[Arco] Input stream error: {e}"),
                        }
                    }

                    if let Some(out_dev) = find_output_device(cfg.output_device_id.as_deref()) {
                        match build_output_stream(&out_dev, Arc::clone(&shared_dev)) {
                            Ok(stream) => {
                                let _ = stream.play();
                                *out_slot = Some(stream);
                            }
                            Err(e) => return Err(e),
                        }
                    }
                    Ok(())
                };

                let _ = open_streams(
                    &AudioConfig::default(),
                    &mut _in_stream,
                    &mut _out_stream,
                    &mut drain_stop,
                );

                while let Ok(cmd) = device_rx.recv() {
                    match cmd {
                        DeviceThreadCmd::Configure(cfg, reply) => {
                            let res = open_streams(
                                &cfg,
                                &mut _in_stream,
                                &mut _out_stream,
                                &mut drain_stop,
                            );
                            let _ = reply.send(res);
                        }
                        DeviceThreadCmd::PauseStreams(reply) => {
                            if let Some(flag) = drain_stop.take() {
                                flag.store(true, Ordering::Release);
                            }
                            _in_stream = None;
                            _out_stream = None;
                            let _ = reply.send(());
                        }
                        DeviceThreadCmd::ResumeStreams(cfg, reply) => {
                            let res = open_streams(
                                &cfg,
                                &mut _in_stream,
                                &mut _out_stream,
                                &mut drain_stop,
                            );
                            let _ = reply.send(res);
                        }
                    }
                }
            })
            .expect("Failed to spawn audio controller thread");

        Self {
            shared,
            device_tx,
            config: Mutex::new(AudioConfig::default()),
        }
    }

    pub fn get_config(&self) -> AudioConfig {
        self.config.lock().unwrap().clone()
    }

    pub fn set_config(&self, cfg: AudioConfig) -> Result<()> {
        *self.config.lock().unwrap() = cfg.clone();
        let (tx, rx) = mpsc::channel();
        self.device_tx
            .send(DeviceThreadCmd::Configure(cfg, tx))
            .map_err(|_| anyhow!("Audio controller thread stopped"))?;
        rx.recv()
            .map_err(|_| anyhow!("Audio controller did not respond"))?
    }

    pub fn pause_streams_for_calibration(&self) {
        self.stop_playback();
        let (tx, rx) = mpsc::channel();
        let _ = self.device_tx.send(DeviceThreadCmd::PauseStreams(tx));
        let _ = rx.recv();
    }

    pub fn resume_streams_after_calibration(&self) -> Result<()> {
        let cfg = self.get_config();
        let (tx, rx) = mpsc::channel();
        self.device_tx
            .send(DeviceThreadCmd::ResumeStreams(cfg, tx))
            .map_err(|_| anyhow!("Audio controller thread stopped"))?;
        rx.recv()
            .map_err(|_| anyhow!("Audio controller did not respond"))?
    }

    pub fn set_selected_track(&self, track_id: Option<String>) {
        if let Ok(mut guard) = self.shared.selected_track_id.lock() {
            *guard = track_id;
            self.shared
                .selected_track_version
                .fetch_add(1, Ordering::Release);
        }
    }

    pub fn update_transport_settings(
        &self,
        bpm: f32,
        beats_per_bar: u8,
        count_in_bars: u8,
        metronome_enabled: bool,
        metronome_volume: f32,
    ) {
        self.shared.bpm_x100.store(
            (bpm.clamp(20.0, 300.0) * 100.0).round() as u32,
            Ordering::Relaxed,
        );
        self.shared
            .beats_per_bar
            .store(beats_per_bar.clamp(1, 12), Ordering::Relaxed);
        self.shared
            .count_in_bars
            .store(count_in_bars.min(4), Ordering::Relaxed);
        self.shared
            .metronome_enabled
            .store(metronome_enabled, Ordering::Relaxed);
        self.shared.metronome_volume_x1000.store(
            (metronome_volume.clamp(0.0, 1.5) * 1000.0).round() as u32,
            Ordering::Relaxed,
        );
    }

    pub fn update_master_fx(
        &self,
        fx_bypass: bool,
        rev: ReverbSettings,
        master_eq: EqSettings,
        master_comp: CompressorSettings,
    ) {
        self.shared.fx_bypass.store(fx_bypass, Ordering::Relaxed);

        self.shared
            .reverb_enabled
            .store(rev.enabled, Ordering::Relaxed);
        self.shared.reverb_mix_x1000.store(
            (rev.mix.clamp(0.0, 0.75) * 1000.0).round() as u32,
            Ordering::Relaxed,
        );
        self.shared.reverb_room_x1000.store(
            (rev.room_size.clamp(0.1, 0.94) * 1000.0).round() as u32,
            Ordering::Relaxed,
        );
        self.shared.reverb_damp_x1000.store(
            (rev.damping.clamp(0.0, 0.92) * 1000.0).round() as u32,
            Ordering::Relaxed,
        );

        self.shared
            .master_eq_enabled
            .store(master_eq.enabled, Ordering::Relaxed);
        self.shared.master_eq_low_bits.store(
            master_eq.low_db.clamp(-6.0, 6.0).to_bits(),
            Ordering::Relaxed,
        );
        self.shared.master_eq_mid_bits.store(
            master_eq.mid_db.clamp(-6.0, 6.0).to_bits(),
            Ordering::Relaxed,
        );
        self.shared.master_eq_high_bits.store(
            master_eq.high_db.clamp(-6.0, 6.0).to_bits(),
            Ordering::Relaxed,
        );

        self.shared
            .master_comp_enabled
            .store(master_comp.enabled, Ordering::Relaxed);
        self.shared.master_comp_amount_bits.store(
            master_comp.amount.clamp(0.0, 1.0).to_bits(),
            Ordering::Relaxed,
        );
        self.shared.master_comp_makeup_bits.store(
            master_comp.makeup_db.clamp(-3.0, 6.0).to_bits(),
            Ordering::Relaxed,
        );
    }

    pub fn set_tracks(&self, tracks: Vec<LoadedTrack>) {
        let max_len = tracks
            .iter()
            .map(|t| (t.samples.len() as i64 + t.offset_samples).max(0) as u64)
            .max()
            .unwrap_or(0);
        self.shared
            .total_duration_samples
            .store(max_len, Ordering::Relaxed);
        if let Ok(mut guard) = self.shared.tracks.lock() {
            *guard = Arc::new(tracks);
            self.shared.tracks_version.fetch_add(1, Ordering::Release);
        }
    }

    pub fn seek_samples(&self, sample_pos: i64) {
        self.shared
            .playhead
            .store(sample_pos.max(0), Ordering::Release);
        self.shared.reverb_reset.store(true, Ordering::Release);
    }

    pub fn play(&self) {
        let mode = TransportMode::from_u8(self.shared.mode.load(Ordering::Acquire));
        if mode == TransportMode::Recording
            || mode == TransportMode::CountingIn
            || mode == TransportMode::PreDelay
        {
            return;
        }
        if self.shared.playhead.load(Ordering::Acquire) < 0 {
            self.shared.playhead.store(0, Ordering::Release);
        }
        self.shared
            .mode
            .store(TransportMode::Playing as u8, Ordering::Release);
    }

    pub fn stop_playback(&self) {
        self.shared.capture_enabled.store(false, Ordering::Release);
        self.shared
            .mode
            .store(TransportMode::Stopped as u8, Ordering::Release);
        self.shared
            .pre_delay_remaining_samples
            .store(0, Ordering::Relaxed);
        self.shared.reverb_reset.store(true, Ordering::Release);
        self.shared.output_peak_l_bits.store(0, Ordering::Relaxed);
        self.shared.output_peak_r_bits.store(0, Ordering::Relaxed);
        self.shared.track_gr_bits.store(0, Ordering::Relaxed);
        self.shared.master_gr_bits.store(0, Ordering::Relaxed);
        if self.shared.playhead.load(Ordering::Acquire) < 0 {
            self.shared.playhead.store(0, Ordering::Release);
        }
    }

    pub fn start_metronome_preview(&self) {
        let mode = TransportMode::from_u8(self.shared.mode.load(Ordering::Acquire));
        if mode == TransportMode::Recording
            || mode == TransportMode::CountingIn
            || mode == TransportMode::PreDelay
        {
            return;
        }
        self.shared.preview_playhead.store(0, Ordering::Release);
        self.shared
            .mode
            .store(TransportMode::MetronomePreview as u8, Ordering::Release);
    }

    pub fn stop_metronome_preview(&self) {
        let mode = TransportMode::from_u8(self.shared.mode.load(Ordering::Acquire));
        if mode == TransportMode::MetronomePreview {
            self.shared
                .mode
                .store(TransportMode::Stopped as u8, Ordering::Release);
        }
    }

    pub fn cancel_noise_capture(&self) {
        self.shared
            .noise_capture_cancel
            .store(true, Ordering::Release);
        self.shared
            .noise_capture_enabled
            .store(false, Ordering::Release);
    }

    pub fn capture_noise_samples(&self, duration_secs: f32) -> Result<Vec<f32>> {
        self.stop_playback();
        self.shared
            .noise_capture_cancel
            .store(false, Ordering::Release);
        {
            let mut buf = self.shared.noise_capture_buf.lock().unwrap();
            buf.clear();
            buf.reserve((PROJECT_SAMPLE_RATE as f32 * (duration_secs + 0.3)) as usize);
        }
        self.shared
            .noise_capture_enabled
            .store(true, Ordering::Release);

        let total_ms = (duration_secs * 1000.0) as u64;
        let start = std::time::Instant::now();
        while start.elapsed() < Duration::from_millis(total_ms) {
            if self.shared.noise_capture_cancel.load(Ordering::Acquire) {
                self.shared
                    .noise_capture_enabled
                    .store(false, Ordering::Release);
                if let Ok(mut buf) = self.shared.noise_capture_buf.lock() {
                    buf.clear();
                }
                return Err(anyhow!("Captura cancelada."));
            }
            thread::sleep(Duration::from_millis(35));
        }

        self.shared
            .noise_capture_enabled
            .store(false, Ordering::Release);
        thread::sleep(Duration::from_millis(30));

        if self.shared.noise_capture_cancel.load(Ordering::Acquire) {
            return Err(anyhow!("Captura cancelada."));
        }

        let samples = {
            let mut buf = self.shared.noise_capture_buf.lock().unwrap();
            std::mem::take(&mut *buf)
        };
        if samples.len() < 4096 {
            return Err(anyhow!(
                "No se recibió señal de entrada durante la captura de ruido."
            ));
        }
        Ok(samples)
    }

    pub fn start_recording(
        &self,
        track_id: String,
        project_dir: PathBuf,
        take_number: usize,
        latency_comp_ms: f32,
        pre_delay_secs: u8,
        count_in_bars: u8,
    ) -> Result<()> {
        self.stop_playback();

        let latency_comp_samples = ((latency_comp_ms.max(0.0) as f64 / 1000.0)
            * PROJECT_SAMPLE_RATE as f64)
            .round() as usize;

        {
            let mut cap = self.shared.active_capture.lock().unwrap();
            *cap = Some(ActiveCapture {
                track_id: track_id.clone(),
                project_dir,
                latency_comp_samples,
                take_number,
                samples: Vec::with_capacity(PROJECT_SAMPLE_RATE as usize * 30),
                live_peaks: Vec::with_capacity(1024),
                peak_accum: 0.0,
                peak_count: 0,
            });
        }
        *self.shared.recording_track_id.lock().unwrap() = Some(track_id);
        self.shared.recording_samples.store(0, Ordering::Relaxed);

        let spb = samples_per_beat(self.shared.bpm(), PROJECT_SAMPLE_RATE);
        let bpb = self.shared.beats_per_bar.load(Ordering::Relaxed).max(1) as i64;
        let count_in_samples = count_in_bars as i64 * bpb * spb;

        self.shared
            .count_in_bars
            .store(count_in_bars, Ordering::Release);
        self.shared
            .playhead
            .store(-count_in_samples, Ordering::Release);

        if pre_delay_secs > 0 {
            self.shared.pre_delay_remaining_samples.store(
                pre_delay_secs as i64 * PROJECT_SAMPLE_RATE as i64,
                Ordering::Release,
            );
            self.shared
                .mode
                .store(TransportMode::PreDelay as u8, Ordering::Release);
        } else if count_in_samples > 0 {
            self.shared
                .mode
                .store(TransportMode::CountingIn as u8, Ordering::Release);
        } else {
            self.shared.capture_enabled.store(true, Ordering::Release);
            self.shared
                .mode
                .store(TransportMode::Recording as u8, Ordering::Release);
        }

        Ok(())
    }

    pub fn stop_recording(&self, save: bool) -> Result<Option<(String, Take, Vec<f32>)>> {
        self.shared.capture_enabled.store(false, Ordering::Release);
        self.shared
            .mode
            .store(TransportMode::Stopped as u8, Ordering::Release);
        self.shared
            .pre_delay_remaining_samples
            .store(0, Ordering::Relaxed);
        self.shared.playhead.store(0, Ordering::Release);
        self.shared.reverb_reset.store(true, Ordering::Release);
        *self.shared.recording_track_id.lock().unwrap() = None;

        thread::sleep(Duration::from_millis(25));

        let capture = self.shared.active_capture.lock().unwrap().take();
        self.shared.recording_samples.store(0, Ordering::Relaxed);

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
        let take_id = Uuid::new_v4().to_string();
        let short_id = &take_id[..8];
        let file_name = format!("take_{}_{}.wav", cap.take_number, short_id);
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
        };

        Ok(Some((cap.track_id, take, aligned)))
    }

    /// Track currently being recorded (set from `start_recording` until `stop_recording`).
    pub fn recording_track_id(&self) -> Option<String> {
        self.shared
            .recording_track_id
            .lock()
            .ok()
            .and_then(|g| g.clone())
    }

    pub fn reset_input_clip(&self) {
        self.shared.input_clip.store(false, Ordering::Relaxed);
    }

    pub fn telemetry(&self) -> TelemetrySnapshot {
        let mode = TransportMode::from_u8(self.shared.mode.load(Ordering::Acquire));
        let playhead_samples = self.shared.playhead.load(Ordering::Relaxed);
        let preview_samples = self.shared.preview_playhead.load(Ordering::Relaxed);
        let bpm = self.shared.bpm();
        let bpb = self.shared.beats_per_bar.load(Ordering::Relaxed).max(1);
        let pos_source = if mode == TransportMode::MetronomePreview {
            preview_samples
        } else {
            playhead_samples
        };
        let mpos = musical_position(pos_source, bpm, bpb, PROJECT_SAMPLE_RATE);

        let pre_rem_samples = self
            .shared
            .pre_delay_remaining_samples
            .load(Ordering::Relaxed)
            .max(0);
        let pre_delay_remaining_ms =
            ((pre_rem_samples as f64 / PROJECT_SAMPLE_RATE as f64) * 1000.0).ceil() as u32;

        let input_peak = f32::from_bits(self.shared.input_peak_bits.load(Ordering::Relaxed));
        let input_rms = f32::from_bits(self.shared.input_rms_bits.load(Ordering::Relaxed));
        let input_clip = self.shared.input_clip.load(Ordering::Relaxed);
        let output_peak_l = f32::from_bits(self.shared.output_peak_l_bits.load(Ordering::Relaxed));
        let output_peak_r = f32::from_bits(self.shared.output_peak_r_bits.load(Ordering::Relaxed));
        let track_gr_db = f32::from_bits(self.shared.track_gr_bits.load(Ordering::Relaxed));
        let master_gr_db = f32::from_bits(self.shared.master_gr_bits.load(Ordering::Relaxed));

        let recording_track_id = self.shared.recording_track_id.lock().unwrap().clone();
        let rec_samples = self.shared.recording_samples.load(Ordering::Relaxed);
        let total_samples = self.shared.total_duration_samples.load(Ordering::Relaxed);

        let recording_peaks = if mode == TransportMode::Recording {
            self.shared
                .active_capture
                .lock()
                .ok()
                .and_then(|g| g.as_ref().map(|c| c.downsampled_live_peaks()))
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
            input_peak,
            input_rms,
            input_clip,
            output_peak_l,
            output_peak_r,
            track_gr_db,
            master_gr_db,
            recording_track_id,
            recording_duration_secs: rec_samples as f64 / PROJECT_SAMPLE_RATE as f64,
            recording_peaks,
            total_duration_secs: total_samples as f64 / PROJECT_SAMPLE_RATE as f64,
        }
    }
}

#[cfg(not(windows))]
fn build_input_stream(
    device: &cpal::Device,
    shared: Arc<EngineShared>,
    mut prod: ringbuf::HeapProd<f32>,
) -> Result<cpal::Stream> {
    let cfg = device.default_input_config()?;
    let in_sr = cfg.sample_rate().0;
    let in_ch = cfg.channels() as usize;
    let stream_cfg: cpal::StreamConfig = cfg.clone().into();
    let mut resampler = StreamingResampler::new(in_sr, PROJECT_SAMPLE_RATE);
    let stream = match cfg.sample_format() {
        SampleFormat::F32 => device.build_input_stream(
            &stream_cfg,
            move |data: &[f32], _| {
                let mode =
                    InputChannelMode::from_u8(shared.input_channel_mode.load(Ordering::Relaxed));
                let capturing = shared.capture_enabled.load(Ordering::Acquire)
                    || shared.noise_capture_enabled.load(Ordering::Acquire);
                let mut peak = 0.0_f32;
                let mut sq_sum = 0.0_f32;
                let mut count = 0_u32;

                for frame in data.chunks_exact(in_ch) {
                    let mono = extract_channel(frame, mode);
                    let abs = mono.abs();
                    if abs > peak {
                        peak = abs;
                    }
                    sq_sum += mono * mono;
                    count += 1;
                    if capturing {
                        resampler.push_sample(mono, |s| {
                            let _ = prod.try_push(s);
                        });
                    }
                }
                let rms = if count > 0 {
                    (sq_sum / count as f32).sqrt()
                } else {
                    0.0
                };
                shared
                    .input_peak_bits
                    .store(peak.to_bits(), Ordering::Relaxed);
                shared
                    .input_rms_bits
                    .store(rms.to_bits(), Ordering::Relaxed);
                if peak >= 0.98 {
                    shared.input_clip.store(true, Ordering::Relaxed);
                }
            },
            |err| eprintln!("[Arco] Input callback error: {err}"),
            None,
        )?,
        SampleFormat::I16 => device.build_input_stream(
            &stream_cfg,
            move |data: &[i16], _| {
                let mode =
                    InputChannelMode::from_u8(shared.input_channel_mode.load(Ordering::Relaxed));
                let capturing = shared.capture_enabled.load(Ordering::Acquire)
                    || shared.noise_capture_enabled.load(Ordering::Acquire);
                let mut peak = 0.0_f32;
                let mut sq_sum = 0.0_f32;
                let mut count = 0_u32;
                let mut tmp = [0.0_f32; 8];
                let ch = in_ch.min(8);

                for frame in data.chunks_exact(in_ch) {
                    for c in 0..ch {
                        tmp[c] = frame[c] as f32 / i16::MAX as f32;
                    }
                    let mono = extract_channel(&tmp[..ch], mode);
                    let abs = mono.abs();
                    if abs > peak {
                        peak = abs;
                    }
                    sq_sum += mono * mono;
                    count += 1;
                    if capturing {
                        resampler.push_sample(mono, |s| {
                            let _ = prod.try_push(s);
                        });
                    }
                }
                let rms = if count > 0 {
                    (sq_sum / count as f32).sqrt()
                } else {
                    0.0
                };
                shared
                    .input_peak_bits
                    .store(peak.to_bits(), Ordering::Relaxed);
                shared
                    .input_rms_bits
                    .store(rms.to_bits(), Ordering::Relaxed);
                if peak >= 0.98 {
                    shared.input_clip.store(true, Ordering::Relaxed);
                }
            },
            |err| eprintln!("[Arco] Input callback error: {err}"),
            None,
        )?,
        SampleFormat::U16 => device.build_input_stream(
            &stream_cfg,
            move |data: &[u16], _| {
                let mode =
                    InputChannelMode::from_u8(shared.input_channel_mode.load(Ordering::Relaxed));
                let capturing = shared.capture_enabled.load(Ordering::Acquire)
                    || shared.noise_capture_enabled.load(Ordering::Acquire);
                let mut peak = 0.0_f32;
                let mut sq_sum = 0.0_f32;
                let mut count = 0_u32;
                let mut tmp = [0.0_f32; 8];
                let ch = in_ch.min(8);

                for frame in data.chunks_exact(in_ch) {
                    for c in 0..ch {
                        tmp[c] = (frame[c] as f32 / u16::MAX as f32) * 2.0 - 1.0;
                    }
                    let mono = extract_channel(&tmp[..ch], mode);
                    let abs = mono.abs();
                    if abs > peak {
                        peak = abs;
                    }
                    sq_sum += mono * mono;
                    count += 1;
                    if capturing {
                        resampler.push_sample(mono, |s| {
                            let _ = prod.try_push(s);
                        });
                    }
                }
                let rms = if count > 0 {
                    (sq_sum / count as f32).sqrt()
                } else {
                    0.0
                };
                shared
                    .input_peak_bits
                    .store(peak.to_bits(), Ordering::Relaxed);
                shared
                    .input_rms_bits
                    .store(rms.to_bits(), Ordering::Relaxed);
                if peak >= 0.98 {
                    shared.input_clip.store(true, Ordering::Relaxed);
                }
            },
            |err| eprintln!("[Arco] Input callback error: {err}"),
            None,
        )?,
        fmt => return Err(anyhow!("Formato de entrada no soportado: {fmt:?}")),
    };

    Ok(stream)
}

struct TrackDspState {
    track_id: String,
    reverb: StereoReverb,
    eq: ThreeBandEq,
    comp: SoftCompressor,
}

struct MasterDspState {
    reverb: StereoReverb,
    track_dsps: Vec<TrackDspState>,
    master_eq_l: ThreeBandEq,
    master_eq_r: ThreeBandEq,
    master_comp_l: SoftCompressor,
    master_comp_r: SoftCompressor,
}

impl MasterDspState {
    fn new(sr: u32) -> Self {
        Self {
            reverb: StereoReverb::new(sr),
            track_dsps: Vec::new(),
            master_eq_l: ThreeBandEq::new(sr),
            master_eq_r: ThreeBandEq::new(sr),
            master_comp_l: SoftCompressor::new(sr),
            master_comp_r: SoftCompressor::new(sr),
        }
    }

    fn reset(&mut self) {
        self.reverb.clear();
        for d in &mut self.track_dsps {
            d.reverb.clear();
            d.eq.reset();
            d.comp.reset();
        }
        self.master_eq_l.reset();
        self.master_eq_r.reset();
        self.master_comp_l.reset();
        self.master_comp_r.reset();
    }

    /// Ensures `track_dsps` aligns 1:1 with `tracks` (reusing existing filter states per track id
    /// so tweaking a knob never resets biquad memory or pops!).
    fn sync_tracks(&mut self, tracks: &[LoadedTrack], sr: u32) {
        // Fast path (the common case: a fader/knob tweak): same tracks in the same order.
        // Avoids any allocation inside the real-time callback.
        if self.track_dsps.len() == tracks.len()
            && self
                .track_dsps
                .iter()
                .zip(tracks)
                .all(|(d, t)| d.track_id == t.id)
        {
            return;
        }
        let mut next = Vec::with_capacity(tracks.len());
        for tr in tracks {
            if let Some(pos) = self.track_dsps.iter().position(|d| d.track_id == tr.id) {
                next.push(self.track_dsps.swap_remove(pos));
            } else {
                next.push(TrackDspState {
                    track_id: tr.id.clone(),
                    reverb: StereoReverb::new(sr),
                    eq: ThreeBandEq::new(sr),
                    comp: SoftCompressor::new(sr),
                });
            }
        }
        self.track_dsps = next;
    }
}

/// Moves the transport from `from` to `to` from inside the audio callback, but only if
/// nobody else (e.g. the user pressing Stop/Discard) changed the mode meanwhile.
/// A plain `store` here could resurrect a session that was just stopped.
#[inline]
fn transition_mode(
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

#[allow(clippy::too_many_arguments)]
fn render_stereo_frame(
    shared: &EngineShared,
    tracks: &[LoadedTrack],
    dsp: &mut MasterDspState,
    selected_idx: Option<usize>,
    mode: &mut TransportMode,
    playhead: &mut i64,
    preview_playhead: &mut i64,
    pre_delay_rem: &mut i64,
    metro_enabled: bool,
    metro_params: &MetronomeParams,
    any_solo: bool,
    fx_bypass: bool,
    reverb_settings: ReverbSettings,
    master_eq: EqSettings,
    master_comp: CompressorSettings,
    out_track_gr: &mut f32,
    out_master_gr: &mut f32,
) -> (f32, f32) {
    match *mode {
        TransportMode::Stopped => (0.0, 0.0),
        TransportMode::MetronomePreview => {
            let click = sample_at(*preview_playhead, metro_params);
            *preview_playhead += 1;
            (click, click)
        }
        TransportMode::PreDelay => {
            if *pre_delay_rem > 0 {
                *pre_delay_rem -= 1;
                (0.0, 0.0)
            } else {
                if *playhead < 0 {
                    transition_mode(
                        shared,
                        mode,
                        TransportMode::PreDelay,
                        TransportMode::CountingIn,
                    );
                } else {
                    transition_mode(
                        shared,
                        mode,
                        TransportMode::PreDelay,
                        TransportMode::Recording,
                    );
                }
                (0.0, 0.0)
            }
        }
        TransportMode::CountingIn => {
            let click = sample_at(*playhead, metro_params);
            *playhead += 1;
            if *playhead >= 0 {
                transition_mode(
                    shared,
                    mode,
                    TransportMode::CountingIn,
                    TransportMode::Recording,
                );
            }
            (click, click)
        }
        TransportMode::Playing | TransportMode::Recording => {
            let mut global_l = 0.0_f32;
            let mut global_r = 0.0_f32;
            let mut direct_l = 0.0_f32;
            let mut direct_r = 0.0_f32;
            let pos = *playhead;

            if pos >= 0 {
                for (i, tr) in tracks.iter().enumerate() {
                    let audible = if any_solo { tr.solo } else { !tr.muted };
                    if !audible {
                        continue;
                    }
                    let idx = pos - tr.offset_samples;
                    let mut s = if idx >= 0 && (idx as usize) < tr.samples.len() {
                        tr.samples[idx as usize]
                    } else {
                        0.0
                    };

                    let (gl, gr) = (tr.pan_l, tr.pan_r);

                    if tr.fx_bypass {
                        // Track FX explicitly OFF -> 100% raw dry audio, bypasses global & custom FX
                        if s != 0.0 {
                            let g = s * tr.gain;
                            direct_l += g * gl;
                            direct_r += g * gr;
                        }
                    } else if tr.use_custom {
                        // Track has its own independent 4-module FX chain (denoise already applied to buffer)
                        if let Some(tr_dsp) = dsp.track_dsps.get_mut(i) {
                            if tr.eq.enabled {
                                s = tr_dsp.eq.process(s, tr.eq);
                            }
                            if tr.compressor.enabled {
                                s = tr_dsp.comp.process(s, tr.compressor);
                                if selected_idx == Some(i) {
                                    *out_track_gr =
                                        out_track_gr.max(tr_dsp.comp.last_gain_reduction_db());
                                }
                            }
                            let g = s * tr.gain;
                            let tl = g * gl;
                            let tr_val = g * gr;
                            if tr.reverb.enabled && tr.reverb.mix > 0.0001 {
                                let (wl, wr) =
                                    tr_dsp.reverb.process_wet_only(tl, tr_val, tr.reverb);
                                let wet = tr.reverb.mix.clamp(0.0, 0.75);
                                let dry_scale = 1.0 - wet * 0.30;
                                direct_l += tl * dry_scale + wl * wet * 1.65;
                                direct_r += tr_val * dry_scale + wr * wet * 1.65;
                            } else {
                                direct_l += tl;
                                direct_r += tr_val;
                            }
                        }
                    } else {
                        // Track follows Global FX bus
                        if s != 0.0 {
                            let g = s * tr.gain;
                            global_l += g * gl;
                            global_r += g * gr;
                        }
                    }
                }
            }

            let (proc_global_l, proc_global_r) = if !fx_bypass {
                let (mut l, mut r) = if reverb_settings.enabled && reverb_settings.mix > 0.0001 {
                    let (wl, wr) = dsp
                        .reverb
                        .process_wet_only(global_l, global_r, reverb_settings);
                    let wet = reverb_settings.mix.clamp(0.0, 0.75);
                    let dry_scale = 1.0 - wet * 0.30;
                    (
                        global_l * dry_scale + wl * wet * 1.65,
                        global_r * dry_scale + wr * wet * 1.65,
                    )
                } else {
                    (global_l, global_r)
                };

                if master_eq.enabled {
                    l = dsp.master_eq_l.process(l, master_eq);
                    r = dsp.master_eq_r.process(r, master_eq);
                }
                if master_comp.enabled {
                    l = dsp.master_comp_l.process(l, master_comp);
                    r = dsp.master_comp_r.process(r, master_comp);
                    let gr = dsp
                        .master_comp_l
                        .last_gain_reduction_db()
                        .max(dsp.master_comp_r.last_gain_reduction_db());
                    *out_master_gr = out_master_gr.max(gr);
                }
                (l, r)
            } else {
                (global_l, global_r)
            };

            let mut out_l = proc_global_l + direct_l;
            let mut out_r = proc_global_r + direct_r;

            if metro_enabled {
                let click = sample_at(pos, metro_params);
                out_l += click;
                out_r += click;
            }

            *playhead += 1;
            (out_l.clamp(-1.0, 1.0), out_r.clamp(-1.0, 1.0))
        }
    }
}

/// State owned by the real-time output callback. Shared by every output sample format
/// so the render logic exists exactly once.
struct OutputRenderer {
    shared: Arc<EngineShared>,
    out_ch: usize,
    step_ratio: f64,
    cached_version: u64,
    cached_sel_version: u64,
    cached_tracks: Arc<Vec<LoadedTrack>>,
    cached_selected_id: Option<String>,
    cached_selected_idx: Option<usize>,
    dsp: MasterDspState,
    frac_accum: f64,
    last_l: f32,
    last_r: f32,
}

impl OutputRenderer {
    fn new(shared: Arc<EngineShared>, out_ch: usize, out_sr: u32) -> Self {
        Self {
            shared,
            out_ch: out_ch.max(1),
            step_ratio: PROJECT_SAMPLE_RATE as f64 / out_sr.max(1) as f64,
            cached_version: u64::MAX,
            cached_sel_version: u64::MAX,
            cached_tracks: Arc::new(Vec::new()),
            cached_selected_id: None,
            cached_selected_idx: None,
            dsp: MasterDspState::new(PROJECT_SAMPLE_RATE),
            frac_accum: 0.0,
            last_l: 0.0,
            last_r: 0.0,
        }
    }

    fn render<T: Copy>(&mut self, data: &mut [T], to_sample: impl Fn(f32) -> T) {
        let Self {
            shared,
            out_ch,
            step_ratio,
            cached_version,
            cached_sel_version,
            cached_tracks,
            cached_selected_id,
            cached_selected_idx,
            dsp,
            frac_accum,
            last_l,
            last_r,
        } = self;
        let shared: &EngineShared = shared;
        let out_ch = *out_ch;
        let step_ratio = *step_ratio;

        if shared.reverb_reset.swap(false, Ordering::AcqRel) {
            dsp.reset();
        }

        let mut sel_dirty = false;
        let v = shared.tracks_version.load(Ordering::Acquire);
        if v != *cached_version {
            if let Ok(guard) = shared.tracks.try_lock() {
                *cached_tracks = Arc::clone(&guard);
                *cached_version = v;
                dsp.sync_tracks(cached_tracks, PROJECT_SAMPLE_RATE);
                sel_dirty = true;
            }
        }
        let sv = shared.selected_track_version.load(Ordering::Acquire);
        if sv != *cached_sel_version {
            if let Ok(guard) = shared.selected_track_id.try_lock() {
                *cached_selected_id = guard.clone();
                *cached_sel_version = sv;
                sel_dirty = true;
            }
        }
        if sel_dirty {
            *cached_selected_idx = cached_selected_id
                .as_deref()
                .and_then(|id| cached_tracks.iter().position(|t| t.id == id));
        }

        let mut mode = TransportMode::from_u8(shared.mode.load(Ordering::Acquire));
        if mode == TransportMode::Stopped {
            data.fill(to_sample(0.0));
            shared.output_peak_l_bits.store(0, Ordering::Relaxed);
            shared.output_peak_r_bits.store(0, Ordering::Relaxed);
            shared.track_gr_bits.store(0, Ordering::Relaxed);
            shared.master_gr_bits.store(0, Ordering::Relaxed);
            return;
        }

        let playhead_start = shared.playhead.load(Ordering::Acquire);
        let preview_start = shared.preview_playhead.load(Ordering::Acquire);
        let pre_delay_start = shared.pre_delay_remaining_samples.load(Ordering::Acquire);
        let mut playhead = playhead_start;
        let mut preview_playhead = preview_start;
        let mut pre_delay_rem = pre_delay_start;
        let metro_enabled = shared.metronome_enabled.load(Ordering::Relaxed);
        let metro_params = shared.metronome_params();
        let fx_bypass = shared.fx_bypass.load(Ordering::Relaxed);
        let reverb_settings = shared.reverb_settings();
        let master_eq = shared.master_eq_settings();
        let master_comp = shared.master_comp_settings();
        let tracks: &[LoadedTrack] = cached_tracks;
        let selected_idx = *cached_selected_idx;
        let any_solo = tracks.iter().any(|t| t.solo);
        let identity_rate = (step_ratio - 1.0).abs() < 1e-6;

        let mut peak_l = 0.0_f32;
        let mut peak_r = 0.0_f32;
        let mut track_gr = 0.0_f32;
        let mut master_gr = 0.0_f32;

        for frame in data.chunks_exact_mut(out_ch) {
            let (l, r) = if identity_rate {
                render_stereo_frame(
                    shared,
                    tracks,
                    dsp,
                    selected_idx,
                    &mut mode,
                    &mut playhead,
                    &mut preview_playhead,
                    &mut pre_delay_rem,
                    metro_enabled,
                    &metro_params,
                    any_solo,
                    fx_bypass,
                    reverb_settings,
                    master_eq,
                    master_comp,
                    &mut track_gr,
                    &mut master_gr,
                )
            } else {
                *frac_accum += step_ratio;
                while *frac_accum >= 1.0 {
                    let (nl, nr) = render_stereo_frame(
                        shared,
                        tracks,
                        dsp,
                        selected_idx,
                        &mut mode,
                        &mut playhead,
                        &mut preview_playhead,
                        &mut pre_delay_rem,
                        metro_enabled,
                        &metro_params,
                        any_solo,
                        fx_bypass,
                        reverb_settings,
                        master_eq,
                        master_comp,
                        &mut track_gr,
                        &mut master_gr,
                    );
                    *last_l = nl;
                    *last_r = nr;
                    *frac_accum -= 1.0;
                }
                (*last_l, *last_r)
            };

            peak_l = peak_l.max(l.abs());
            peak_r = peak_r.max(r.abs());

            if out_ch == 1 {
                frame[0] = to_sample((l + r) * 0.5);
            } else {
                frame[0] = to_sample(l);
                frame[1] = to_sample(r);
                for extra in frame.iter_mut().skip(2) {
                    *extra = to_sample(0.0);
                }
            }
        }

        // Publish the advanced positions only if no control thread (seek, stop, start of a
        // recording) wrote a new value while this buffer was rendering. A plain store here
        // would silently overwrite a user seek or the start of a count-in.
        let _ = shared.playhead.compare_exchange(
            playhead_start,
            playhead,
            Ordering::AcqRel,
            Ordering::Relaxed,
        );
        let _ = shared.preview_playhead.compare_exchange(
            preview_start,
            preview_playhead,
            Ordering::AcqRel,
            Ordering::Relaxed,
        );
        let _ = shared.pre_delay_remaining_samples.compare_exchange(
            pre_delay_start,
            pre_delay_rem,
            Ordering::AcqRel,
            Ordering::Relaxed,
        );
        shared
            .output_peak_l_bits
            .store(peak_l.to_bits(), Ordering::Relaxed);
        shared
            .output_peak_r_bits
            .store(peak_r.to_bits(), Ordering::Relaxed);
        shared
            .track_gr_bits
            .store(track_gr.to_bits(), Ordering::Relaxed);
        shared
            .master_gr_bits
            .store(master_gr.to_bits(), Ordering::Relaxed);
    }
}

fn build_output_stream(device: &cpal::Device, shared: Arc<EngineShared>) -> Result<cpal::Stream> {
    let cfg = device.default_output_config()?;
    let out_sr = cfg.sample_rate().0;
    let out_ch = cfg.channels() as usize;
    let stream_cfg: cpal::StreamConfig = cfg.clone().into();
    let mut renderer = OutputRenderer::new(shared, out_ch, out_sr);

    let stream = match cfg.sample_format() {
        SampleFormat::F32 => device.build_output_stream(
            &stream_cfg,
            move |data: &mut [f32], _| renderer.render(data, |s| s),
            |err| eprintln!("[Arco] Output callback error: {err}"),
            None,
        )?,
        SampleFormat::I16 => device.build_output_stream(
            &stream_cfg,
            move |data: &mut [i16], _| {
                renderer.render(data, |s| (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)
            },
            |err| eprintln!("[Arco] Output callback error: {err}"),
            None,
        )?,
        fmt => return Err(anyhow!("Formato de salida no soportado: {fmt:?}")),
    };

    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone_track(id: &str, len: usize) -> LoadedTrack {
        let (pan_l, pan_r) = crate::project::pan_gains(0.0);
        LoadedTrack {
            id: id.to_string(),
            gain: 1.0,
            pan: 0.0,
            pan_l,
            pan_r,
            muted: false,
            solo: false,
            offset_samples: 0,
            fx_bypass: true,
            use_custom: false,
            reverb: ReverbSettings::default(),
            eq: EqSettings::default(),
            compressor: CompressorSettings::default(),
            samples: Arc::new(vec![0.5; len]),
        }
    }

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

    #[test]
    fn renderer_plays_tracks_for_f32_and_i16_and_advances_playhead() {
        let shared = Arc::new(EngineShared::new());
        *shared.tracks.lock().unwrap() = Arc::new(vec![tone_track("a", 48_000)]);
        shared.tracks_version.fetch_add(1, Ordering::Release);
        shared.metronome_enabled.store(false, Ordering::Relaxed);
        shared
            .mode
            .store(TransportMode::Playing as u8, Ordering::Release);

        let mut r = OutputRenderer::new(Arc::clone(&shared), 2, PROJECT_SAMPLE_RATE);
        let mut buf = vec![0.0_f32; 512];
        r.render(&mut buf, |s| s);
        assert_eq!(shared.playhead.load(Ordering::Acquire), 256);
        let expected = 0.5 * crate::project::pan_gains(0.0).0;
        assert!(buf.iter().all(|&s| (s - expected).abs() < 1e-6));

        let mut buf16 = vec![0_i16; 512];
        r.render(&mut buf16, |s| {
            (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16
        });
        assert_eq!(shared.playhead.load(Ordering::Acquire), 512);
        assert!(buf16
            .iter()
            .all(|&s| s == (expected * i16::MAX as f32) as i16));

        // Stopped => silence and the playhead stays put.
        shared
            .mode
            .store(TransportMode::Stopped as u8, Ordering::Release);
        r.render(&mut buf, |s| s);
        assert!(buf.iter().all(|&s| s == 0.0));
        assert_eq!(shared.playhead.load(Ordering::Acquire), 512);
    }
}
