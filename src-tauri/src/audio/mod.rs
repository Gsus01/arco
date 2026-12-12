pub mod calibration;
pub mod declip;
pub mod denoise;
pub mod engine;
pub mod fx;
pub mod reverb;
#[cfg(windows)]
pub mod win_capture;

use anyhow::Result;
use cpal::traits::{DeviceTrait, HostTrait};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
    pub channels: u16,
    pub sample_rate: u32,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceList {
    pub inputs: Vec<AudioDeviceInfo>,
    pub outputs: Vec<AudioDeviceInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InputChannelMode {
    MonoCh1,
    MonoCh2,
    StereoMix,
}

impl InputChannelMode {
    pub fn to_u8(self) -> u8 {
        match self {
            InputChannelMode::MonoCh1 => 0,
            InputChannelMode::MonoCh2 => 1,
            InputChannelMode::StereoMix => 2,
        }
    }

    pub fn from_u8(v: u8) -> Self {
        match v {
            1 => InputChannelMode::MonoCh2,
            2 => InputChannelMode::StereoMix,
            _ => InputChannelMode::MonoCh1,
        }
    }
}

fn default_raw_input() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioConfig {
    pub input_device_id: Option<String>,
    pub output_device_id: Option<String>,
    pub input_channel_mode: InputChannelMode,
    #[serde(default = "default_raw_input")]
    pub raw_input_mode: bool,
}

impl Default for AudioConfig {
    fn default() -> Self {
        Self {
            input_device_id: None,
            output_device_id: None,
            input_channel_mode: InputChannelMode::MonoCh1,
            raw_input_mode: true,
        }
    }
}

#[inline]
pub fn extract_channel(frame: &[f32], mode: InputChannelMode) -> f32 {
    match frame.len() {
        0 => 0.0,
        1 => frame[0],
        _ => match mode {
            InputChannelMode::MonoCh1 => frame[0],
            InputChannelMode::MonoCh2 => frame[1],
            // Average the stereo pair L+R only so 4+/8+ ch interfaces aren't attenuated by unused inputs.
            InputChannelMode::StereoMix => (frame[0] + frame[1]) * 0.5,
        },
    }
}

fn device_name(dev: &cpal::Device) -> Option<String> {
    dev.description().ok().map(|d| d.name().to_string())
}

pub fn list_audio_devices() -> Result<AudioDeviceList> {
    let host = cpal::default_host();

    let default_in_name = host.default_input_device().and_then(|d| device_name(&d));
    let default_out_name = host.default_output_device().and_then(|d| device_name(&d));

    let mut inputs = Vec::new();
    if let Ok(devs) = host.input_devices() {
        for dev in devs {
            if let Some(name) = device_name(&dev)
                && let Ok(cfg) = dev.default_input_config()
            {
                let is_default = default_in_name.as_deref() == Some(name.as_str());
                inputs.push(AudioDeviceInfo {
                    id: name.clone(),
                    name,
                    channels: cfg.channels(),
                    sample_rate: cfg.sample_rate(),
                    is_default,
                });
            }
        }
    }

    let mut outputs = Vec::new();
    if let Ok(devs) = host.output_devices() {
        for dev in devs {
            if let Some(name) = device_name(&dev)
                && let Ok(cfg) = dev.default_output_config()
            {
                let is_default = default_out_name.as_deref() == Some(name.as_str());
                outputs.push(AudioDeviceInfo {
                    id: name.clone(),
                    name,
                    channels: cfg.channels(),
                    sample_rate: cfg.sample_rate(),
                    is_default,
                });
            }
        }
    }

    Ok(AudioDeviceList { inputs, outputs })
}

pub fn find_input_device(name: Option<&str>) -> Option<cpal::Device> {
    let host = cpal::default_host();
    if let Some(target) = name
        && let Ok(devs) = host.input_devices()
    {
        for dev in devs {
            if device_name(&dev).as_deref() == Some(target) {
                return Some(dev);
            }
        }
    }
    host.default_input_device()
}

pub fn find_output_device(name: Option<&str>) -> Option<cpal::Device> {
    let host = cpal::default_host();
    if let Some(target) = name
        && let Ok(devs) = host.output_devices()
    {
        for dev in devs {
            if device_name(&dev).as_deref() == Some(target) {
                return Some(dev);
            }
        }
    }
    host.default_output_device()
}

/// 2nd-order Butterworth low-pass biquad used for anti-aliasing/anti-imaging during resampling.
#[derive(Debug, Clone, Copy)]
pub(crate) struct LowPassBiquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl LowPassBiquad {
    pub(crate) fn new(sample_rate: u32, cutoff_hz: f32) -> Self {
        let sr = sample_rate.max(1) as f32;
        let fc = cutoff_hz.clamp(20.0, sr * 0.49);
        let w0 = std::f32::consts::TAU * fc / sr;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / std::f32::consts::SQRT_2; // Q = 0.7071 (Butterworth)
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 - cos_w0) * 0.5) / a0,
            b1: (1.0 - cos_w0) / a0,
            b2: ((1.0 - cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    pub(crate) fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    #[inline]
    pub(crate) fn process(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.z1;
        let next_z1 = self.b1 * x - self.a1 * y + self.z2;
        let next_z2 = self.b2 * x - self.a2 * y;
        self.z1 = if next_z1.abs() < 1e-20 { 0.0 } else { next_z1 };
        self.z2 = if next_z2.abs() < 1e-20 { 0.0 } else { next_z2 };
        y
    }
}

/// 1st-order DC blocker (~10 Hz cutoff at 48 kHz) to remove ADC mic offset without affecting audio.
#[derive(Debug, Clone, Copy)]
pub struct DcBlocker {
    r: f32,
    prev_x: f32,
    prev_y: f32,
}

impl DcBlocker {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        let r = 1.0 - (std::f32::consts::TAU * 10.0 / sr).min(0.1);
        Self {
            r,
            prev_x: 0.0,
            prev_y: 0.0,
        }
    }

    pub fn reset(&mut self) {
        self.prev_x = 0.0;
        self.prev_y = 0.0;
    }

    #[inline]
    pub fn process(&mut self, x: f32) -> f32 {
        let y = x - self.prev_x + self.r * self.prev_y;
        self.prev_x = x;
        self.prev_y = if y.abs() < 1e-20 { 0.0 } else { y };
        self.prev_y
    }
}

/// Zero-latency linked peak guard for playback and non-normalized exports.
/// A short hold keeps the gain steady across successive crests of low notes.
pub(crate) struct PeakGuard {
    gain: f32,
    hold: u32,
    hold_frames: u32,
    release: f32,
}

impl PeakGuard {
    pub(crate) const CEILING: f32 = 0.95;

    pub(crate) fn new(rate: u32) -> Self {
        Self {
            gain: 1.0,
            hold: 0,
            hold_frames: rate / 100,
            release: 1.0 - (-1.0 / (0.12 * rate.max(1) as f32)).exp(),
        }
    }

    pub(crate) fn reset(&mut self) {
        self.gain = 1.0;
        self.hold = 0;
    }

    pub(crate) fn reduction_db(&self) -> f32 {
        -20.0 * self.gain.max(1e-6).log10()
    }

    #[inline]
    pub(crate) fn process(&mut self, l: f32, r: f32) -> (f32, f32) {
        let peak = l.abs().max(r.abs());
        if self.hold > 0 {
            self.hold -= 1;
        } else if self.gain < 1.0 {
            self.gain += (1.0 - self.gain) * self.release;
            if self.gain > 0.9998 {
                self.gain = 1.0;
            }
        }
        if peak * self.gain > Self::CEILING {
            self.gain = Self::CEILING / peak;
            self.hold = self.hold_frames;
        }
        (l * self.gain, r * self.gain)
    }
}

/// 4-point cubic Hermite (Catmull-Rom) interpolation between `y1` (t=0) and `y2` (t=1).
#[inline]
pub(crate) fn cubic_hermite(y0: f32, y1: f32, y2: f32, y3: f32, t: f32) -> f32 {
    let c0 = y1;
    let c1 = 0.5 * (y2 - y0);
    let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    ((c3 * t + c2) * t + c1) * t + c0
}

/// Offline anti-aliased cubic Hermite resampler for WAV loading and calibration buffers.
pub fn resample_linear(input: &[f32], src_rate: u32, dst_rate: u32) -> Vec<f32> {
    if input.is_empty() || src_rate == 0 || dst_rate == 0 {
        return Vec::new();
    }
    if src_rate == dst_rate {
        return input.to_vec();
    }
    let ratio = src_rate as f64 / dst_rate as f64;
    let out_len = ((input.len() as f64) / ratio).round().max(1.0) as usize;
    let mut resampler = StreamingResampler::new(src_rate, dst_rate);
    let mut out = Vec::with_capacity(out_len + 4);
    for &s in input {
        resampler.push_sample(s, |y| out.push(y));
    }
    // Flush the 1-sample cubic lookahead tail so length matches target duration closely.
    let last = *input.last().unwrap_or(&0.0);
    while out.len() < out_len {
        resampler.push_sample(last, |y| {
            if out.len() < out_len {
                out.push(y);
            }
        });
    }
    out.truncate(out_len);
    out
}

/// Streaming zero-allocation cubic Hermite resampler with Butterworth anti-aliasing /
/// anti-imaging filtering for real-time audio callbacks.
pub struct StreamingResampler {
    ratio: f64,
    phase: f64,
    ring: [f32; 4],
    primed: u8,
    pre_lpf: Option<(LowPassBiquad, LowPassBiquad)>,
    post_lpf: Option<(LowPassBiquad, LowPassBiquad)>,
}

impl StreamingResampler {
    pub fn new(src_rate: u32, dst_rate: u32) -> Self {
        let ratio = if src_rate == 0 || dst_rate == 0 {
            1.0
        } else {
            src_rate as f64 / dst_rate as f64
        };
        // 4th-order (two cascaded 2nd-order) Butterworth filter removes aliasing/imaging mirrors
        // that otherwise show up as metallic phantom harmonics on bowed strings.
        let pre_lpf = if src_rate > dst_rate && dst_rate > 0 {
            let fc = dst_rate as f32 * 0.44;
            Some((
                LowPassBiquad::new(src_rate, fc),
                LowPassBiquad::new(src_rate, fc),
            ))
        } else {
            None
        };
        let post_lpf = if dst_rate > src_rate && src_rate > 0 {
            let fc = src_rate as f32 * 0.45;
            Some((
                LowPassBiquad::new(dst_rate, fc),
                LowPassBiquad::new(dst_rate, fc),
            ))
        } else {
            None
        };
        Self {
            ratio,
            phase: 0.0,
            ring: [0.0; 4],
            primed: 0,
            pre_lpf,
            post_lpf,
        }
    }

    pub fn reset(&mut self) {
        self.phase = 0.0;
        self.ring = [0.0; 4];
        self.primed = 0;
        if let Some((a, b)) = &mut self.pre_lpf {
            a.reset();
            b.reset();
        }
        if let Some((a, b)) = &mut self.post_lpf {
            a.reset();
            b.reset();
        }
    }

    #[inline]
    pub fn is_identity(&self) -> bool {
        (self.ratio - 1.0).abs() < 1e-6
    }

    /// Feeds one input sample and invokes `emit` for every produced output sample.
    #[inline]
    pub fn push_sample<F: FnMut(f32)>(&mut self, mut sample: f32, mut emit: F) {
        if self.is_identity() {
            emit(sample);
            return;
        }
        if let Some((a, b)) = &mut self.pre_lpf {
            sample = b.process(a.process(sample));
        }
        if self.primed == 0 {
            self.ring = [sample, sample, sample, sample];
            self.primed = 1;
            self.phase = 0.0;
            return;
        }
        // Shift 4-sample window: [y0, y1, y2, y3]; interpolate across [y1 .. y2].
        self.ring[0] = self.ring[1];
        self.ring[1] = self.ring[2];
        self.ring[2] = self.ring[3];
        self.ring[3] = sample;

        if self.primed < 2 {
            self.primed += 1;
            return;
        }

        while self.phase < 1.0 {
            let mut y = cubic_hermite(
                self.ring[0],
                self.ring[1],
                self.ring[2],
                self.ring[3],
                self.phase as f32,
            );
            if let Some((a, b)) = &mut self.post_lpf {
                y = b.process(a.process(y));
            }
            emit(y);
            self.phase += self.ratio;
        }
        self.phase -= 1.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resampler_suppresses_aliasing_and_imaging_harmonics() {
        // Upsampling 44.1 kHz -> 48 kHz of a 3 kHz tone (typical violin harmonic):
        // check RMS error against the ideal 3 kHz sine at 48 kHz (allowing filter group delay).
        let src_sr = 44_100_u32;
        let dst_sr = 48_000_u32;
        let freq = 3_000.0_f64;
        let src: Vec<f32> = (0..4410)
            .map(|i| (std::f64::consts::TAU * freq * i as f64 / src_sr as f64).sin() as f32)
            .collect();
        let out = resample_linear(&src, src_sr, dst_sr);
        assert!((out.len() as i64 - 4800).abs() <= 2);

        // Measure pure-tone purity via DFT at 3 kHz over an exact integer number of cycles
        // (3000 Hz @ 48000 Hz => 16 samples/cycle; 3200 samples = 200 exact cycles, 0 leakage).
        let slice = &out[800..4000];
        let n = slice.len() as f64;
        let mut re = 0.0_f64;
        let mut im = 0.0_f64;
        let mut total_pow = 0.0_f64;
        for (i, &s) in slice.iter().enumerate() {
            let x = s as f64;
            let ang = std::f64::consts::TAU * freq * i as f64 / dst_sr as f64;
            re += x * ang.cos();
            im -= x * ang.sin();
            total_pow += x * x;
        }
        // Fundamental tone power (Parseval for real sinusoid: 2 * |X(f)|^2 / N)
        let tone_pow = 2.0 * (re * re + im * im) / n;
        let snr_db = 10.0 * (tone_pow / (total_pow - tone_pow).max(1e-12)).log10();
        assert!(
            snr_db > 50.0,
            "expected >50 dB spectral purity after 44.1->48k resample, got {snr_db:.1} dB"
        );
    }

    #[test]
    fn dc_blocker_removes_constant_offset_without_attenuating_violin_g3() {
        let mut dc = DcBlocker::new(48_000);
        let mut last = 0.0_f32;
        for _ in 0..48_000 {
            last = dc.process(0.25);
        }
        assert!(last.abs() < 1e-4, "expected DC rejected, got {last}");

        dc.reset();
        let mut peak = 0.0_f32;
        for i in 0..9600 {
            let s = (std::f32::consts::TAU * 196.0 * i as f32 / 48_000.0).sin();
            let y = dc.process(s);
            if i > 4800 {
                peak = peak.max(y.abs());
            }
        }
        assert!(peak > 0.99, "G3 (196 Hz) must stay untouched, peak={peak}");
    }
}
