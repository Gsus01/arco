pub mod capture;
pub mod device_thread;
pub mod renderer;
pub mod telemetry;
pub mod transport;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU8, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};

pub use crate::audio::fx::chain::MixTrack as LoadedTrack;
pub use telemetry::TelemetrySnapshot;
pub use transport::TransportMode;

use crate::audio::fx::chain::MasterFxParams;
use crate::audio::fx::compressor::CompressorSettings;
use crate::audio::fx::eq::EqSettings;
use crate::audio::reverb::ReverbSettings;
use crate::audio::{AudioConfig, InputChannelMode};
use crate::error::{AppError, AppResult, lock_mutex, lock_mutex_or_recover};
use crate::metronome::MetronomeParams;
use crate::project::{PROJECT_SAMPLE_RATE, Take};

use self::capture::ActiveCapture;
use self::device_thread::{DeviceThreadCmd, spawn_device_thread};

pub(crate) struct EngineShared {
    pub(crate) mode: AtomicU8,
    pub(crate) playhead: AtomicI64,
    pub(crate) preview_playhead: AtomicI64,
    pub(crate) pre_delay_remaining_samples: AtomicI64,
    pub(crate) capture_enabled: AtomicBool,
    pub(crate) noise_capture_enabled: AtomicBool,
    pub(crate) noise_capture_cancel: AtomicBool,

    pub(crate) bpm_x100: AtomicU32,
    pub(crate) beats_per_bar: AtomicU8,
    pub(crate) count_in_bars: AtomicU8,
    pub(crate) metronome_enabled: AtomicBool,
    pub(crate) metronome_volume_x1000: AtomicU32,

    pub(crate) fx_bypass: AtomicBool,
    pub(crate) reverb_enabled: AtomicBool,
    pub(crate) reverb_mix_x1000: AtomicU32,
    pub(crate) reverb_room_x1000: AtomicU32,
    pub(crate) reverb_damp_x1000: AtomicU32,
    pub(crate) reverb_reset: AtomicBool,

    pub(crate) master_eq_enabled: AtomicBool,
    pub(crate) master_eq_low_bits: AtomicU32,
    pub(crate) master_eq_mid_bits: AtomicU32,
    pub(crate) master_eq_high_bits: AtomicU32,

    pub(crate) master_comp_enabled: AtomicBool,
    pub(crate) master_comp_amount_bits: AtomicU32,
    pub(crate) master_comp_makeup_bits: AtomicU32,

    pub(crate) input_channel_mode: AtomicU8,
    pub(crate) input_peak_bits: AtomicU32,
    pub(crate) input_rms_bits: AtomicU32,
    pub(crate) input_clip: AtomicBool,
    pub(crate) output_peak_l_bits: AtomicU32,
    pub(crate) output_peak_r_bits: AtomicU32,
    pub(crate) track_gr_bits: AtomicU32,
    pub(crate) master_gr_bits: AtomicU32,

    pub(crate) recording_samples: AtomicU64,
    pub(crate) total_duration_samples: AtomicU64,

    pub(crate) tracks_version: AtomicU64,
    pub(crate) tracks: Mutex<Arc<Vec<LoadedTrack>>>,
    pub(crate) selected_track_id: Mutex<Option<String>>,
    pub(crate) selected_track_version: AtomicU64,
    pub(crate) recording_track_id: Mutex<Option<String>>,
    pub(crate) active_capture: Mutex<Option<ActiveCapture>>,
    pub(crate) noise_capture_buf: Mutex<Vec<f32>>,
}

impl EngineShared {
    pub(crate) fn new() -> Self {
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

    pub(crate) fn bpm(&self) -> f32 {
        self.bpm_x100.load(Ordering::Relaxed) as f32 / 100.0
    }

    pub(crate) fn metronome_params(&self) -> MetronomeParams {
        MetronomeParams {
            bpm: self.bpm(),
            beats_per_bar: self.beats_per_bar.load(Ordering::Relaxed).max(1),
            sample_rate: PROJECT_SAMPLE_RATE,
            volume: self.metronome_volume_x1000.load(Ordering::Relaxed) as f32 / 1000.0,
        }
    }

    pub(crate) fn master_fx_params(&self) -> MasterFxParams {
        MasterFxParams {
            bypass: self.fx_bypass.load(Ordering::Relaxed),
            reverb: ReverbSettings {
                enabled: self.reverb_enabled.load(Ordering::Relaxed),
                mix: self.reverb_mix_x1000.load(Ordering::Relaxed) as f32 / 1000.0,
                room_size: self.reverb_room_x1000.load(Ordering::Relaxed) as f32 / 1000.0,
                damping: self.reverb_damp_x1000.load(Ordering::Relaxed) as f32 / 1000.0,
            },
            eq: EqSettings {
                enabled: self.master_eq_enabled.load(Ordering::Relaxed),
                low_db: f32::from_bits(self.master_eq_low_bits.load(Ordering::Relaxed)),
                mid_db: f32::from_bits(self.master_eq_mid_bits.load(Ordering::Relaxed)),
                high_db: f32::from_bits(self.master_eq_high_bits.load(Ordering::Relaxed)),
            },
            compressor: CompressorSettings {
                enabled: self.master_comp_enabled.load(Ordering::Relaxed),
                amount: f32::from_bits(self.master_comp_amount_bits.load(Ordering::Relaxed)),
                makeup_db: f32::from_bits(self.master_comp_makeup_bits.load(Ordering::Relaxed)),
            },
        }
    }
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
        let device_tx = spawn_device_thread(Arc::clone(&shared));
        Self {
            shared,
            device_tx,
            config: Mutex::new(AudioConfig::default()),
        }
    }

    pub fn get_config(&self) -> AudioConfig {
        lock_mutex_or_recover(&self.config).clone()
    }

    pub fn set_config(&self, cfg: AudioConfig) -> AppResult<()> {
        *lock_mutex(&self.config, "audio_config")? = cfg.clone();
        let (tx, rx) = mpsc::channel();
        self.device_tx
            .send(DeviceThreadCmd::Configure(cfg, tx))
            .map_err(|_| AppError::Audio("Audio controller thread stopped".to_string()))?;
        rx.recv()
            .map_err(|_| AppError::Audio("Audio controller did not respond".to_string()))?
    }

    pub fn pause_streams_for_calibration(&self) {
        self.stop_playback();
        let (tx, rx) = mpsc::channel();
        let _ = self.device_tx.send(DeviceThreadCmd::PauseStreams(tx));
        let _ = rx.recv();
    }

    pub fn resume_streams_after_calibration(&self) -> AppResult<()> {
        let cfg = self.get_config();
        let (tx, rx) = mpsc::channel();
        self.device_tx
            .send(DeviceThreadCmd::ResumeStreams(cfg, tx))
            .map_err(|_| AppError::Audio("Audio controller thread stopped".to_string()))?;
        rx.recv()
            .map_err(|_| AppError::Audio("Audio controller did not respond".to_string()))?
    }

    pub fn set_selected_track(&self, track_id: Option<String>) {
        let mut guard = lock_mutex_or_recover(&self.shared.selected_track_id);
        *guard = track_id;
        self.shared
            .selected_track_version
            .fetch_add(1, Ordering::Release);
    }

    pub fn update_transport_settings(
        &self,
        bpm: f32,
        beats_per_bar: u8,
        count_in_bars: u8,
        metronome_enabled: bool,
        metronome_volume: f32,
    ) {
        transport::update_transport_settings(
            &self.shared,
            bpm,
            beats_per_bar,
            count_in_bars,
            metronome_enabled,
            metronome_volume,
        );
    }

    pub fn update_master_fx(
        &self,
        fx_bypass: bool,
        rev: ReverbSettings,
        master_eq: EqSettings,
        master_comp: CompressorSettings,
    ) {
        transport::update_master_fx(&self.shared, fx_bypass, rev, master_eq, master_comp);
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
        let mut guard = lock_mutex_or_recover(&self.shared.tracks);
        *guard = Arc::new(tracks);
        self.shared.tracks_version.fetch_add(1, Ordering::Release);
    }

    pub fn seek_samples(&self, sample_pos: i64) {
        transport::seek_samples(&self.shared, sample_pos);
    }

    pub fn play(&self) {
        transport::play(&self.shared);
    }

    pub fn stop_playback(&self) {
        transport::stop_playback(&self.shared);
    }

    pub fn start_metronome_preview(&self) {
        transport::start_metronome_preview(&self.shared);
    }

    pub fn stop_metronome_preview(&self) {
        transport::stop_metronome_preview(&self.shared);
    }

    pub fn cancel_noise_capture(&self) {
        capture::cancel_noise_capture(&self.shared);
    }

    pub fn capture_noise_samples(&self, duration_secs: f32) -> AppResult<Vec<f32>> {
        self.stop_playback();
        capture::capture_noise_samples(&self.shared, duration_secs)
    }

    pub fn start_recording(
        &self,
        track_id: String,
        project_dir: PathBuf,
        take_number: usize,
        latency_comp_ms: f32,
        pre_delay_secs: u8,
        count_in_bars: u8,
    ) -> AppResult<()> {
        transport::start_recording(
            &self.shared,
            track_id,
            project_dir,
            take_number,
            latency_comp_ms,
            pre_delay_secs,
            count_in_bars,
        )
    }

    pub fn stop_recording(&self, save: bool) -> AppResult<Option<(String, Take, Vec<f32>)>> {
        transport::stop_recording(&self.shared, save)
    }

    /// Track currently being recorded (set from `start_recording` until `stop_recording`).
    pub fn recording_track_id(&self) -> Option<String> {
        lock_mutex_or_recover(&self.shared.recording_track_id).clone()
    }

    pub fn reset_input_clip(&self) {
        self.shared.input_clip.store(false, Ordering::Relaxed);
    }

    pub fn telemetry(&self) -> TelemetrySnapshot {
        telemetry::build_telemetry(&self.shared)
    }
}
