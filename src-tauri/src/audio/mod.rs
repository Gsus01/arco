pub mod calibration;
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
        n => match mode {
            InputChannelMode::MonoCh1 => frame[0],
            InputChannelMode::MonoCh2 => frame[1],
            InputChannelMode::StereoMix => {
                let sum: f32 = frame.iter().copied().sum();
                sum / n as f32
            }
        },
    }
}

fn device_name(dev: &cpal::Device) -> Option<String> {
    dev.description().ok().map(|d| d.name().to_string())
}

pub fn list_audio_devices() -> Result<AudioDeviceList> {
    let host = cpal::default_host();

    let default_in_name = host
        .default_input_device()
        .and_then(|d| device_name(&d));
    let default_out_name = host
        .default_output_device()
        .and_then(|d| device_name(&d));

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

/// Offline linear resampler for WAV loading and calibration buffers.
pub fn resample_linear(input: &[f32], src_rate: u32, dst_rate: u32) -> Vec<f32> {
    if input.is_empty() || src_rate == 0 || dst_rate == 0 {
        return Vec::new();
    }
    if src_rate == dst_rate {
        return input.to_vec();
    }
    let ratio = src_rate as f64 / dst_rate as f64;
    let out_len = ((input.len() as f64) / ratio).round().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let idx = pos.floor() as usize;
        let frac = (pos - idx as f64) as f32;
        let s0 = input.get(idx).copied().unwrap_or(0.0);
        let s1 = input.get(idx + 1).copied().unwrap_or(s0);
        out.push(s0 + (s1 - s0) * frac);
    }
    out
}

/// Streaming zero-allocation linear resampler for real-time audio callbacks.
pub struct StreamingResampler {
    ratio: f64,
    phase: f64,
    prev: f32,
    has_prev: bool,
}

impl StreamingResampler {
    pub fn new(src_rate: u32, dst_rate: u32) -> Self {
        let ratio = if src_rate == 0 || dst_rate == 0 {
            1.0
        } else {
            src_rate as f64 / dst_rate as f64
        };
        Self {
            ratio,
            phase: 0.0,
            prev: 0.0,
            has_prev: false,
        }
    }

    #[inline]
    pub fn is_identity(&self) -> bool {
        (self.ratio - 1.0).abs() < 1e-6
    }

    /// Feeds one input sample and invokes `emit` for every produced output sample.
    #[inline]
    pub fn push_sample<F: FnMut(f32)>(&mut self, sample: f32, mut emit: F) {
        if self.is_identity() {
            emit(sample);
            return;
        }
        if !self.has_prev {
            self.prev = sample;
            self.has_prev = true;
            emit(sample);
            self.phase = self.ratio;
            return;
        }
        // Current segment is between prev (at t=0) and sample (at t=1).
        while self.phase <= 1.0 {
            let frac = self.phase as f32;
            emit(self.prev + (sample - self.prev) * frac);
            self.phase += self.ratio;
        }
        self.phase -= 1.0;
        self.prev = sample;
    }
}
