use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CompressorSettings {
    pub enabled: bool,
    /// Musical compression amount in [0.0, 1.0] (maps to gentle threshold/ratio/soft-knee).
    pub amount: f32,
    pub input_db: f32,
    pub attack_ms: f32,
    pub release_ms: f32,
    /// Output makeup gain in dB [-3.0, +6.0] (on top of automatic makeup compensation).
    pub makeup_db: f32,
}

impl Default for CompressorSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            amount: 0.35,
            input_db: 0.0,
            attack_ms: 18.0,
            release_ms: 140.0,
            makeup_db: 0.0,
        }
    }
}

/// 1st-order high-pass filter (~120 Hz) for the compressor sidechain so low thumps
/// never pump the violin's upper register.
#[derive(Debug, Clone)]
struct SidechainHp {
    r: f32,
    prev_x: f32,
    prev_y: f32,
}

impl SidechainHp {
    fn new(sample_rate: u32, cutoff_hz: f32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        let r = (-std::f32::consts::TAU * cutoff_hz / sr).exp();
        Self {
            r,
            prev_x: 0.0,
            prev_y: 0.0,
        }
    }

    #[inline]
    fn process(&mut self, x: f32) -> f32 {
        let y = 0.5 * (1.0 + self.r) * (x - self.prev_x) + self.r * self.prev_y;
        self.prev_x = x;
        self.prev_y = if y.abs() < 1e-20 { 0.0 } else { y };
        self.prev_y
    }

    fn reset(&mut self) {
        self.prev_x = 0.0;
        self.prev_y = 0.0;
    }
}

/// Smooth soft-knee musical compressor tuned for acoustic strings & piano.
/// Uses a 120 Hz sidechain HPF + hybrid RMS/peak envelope follower (18 ms attack,
/// 140 ms release) to eliminate zero-crossing IMD and low-frequency pumping.
#[derive(Debug, Clone)]
pub struct SoftCompressor {
    sr: f32,
    attack_ms: f32,
    release_ms: f32,
    input_db: f32,
    input_gain: f32,
    target_gain: f32,
    smooth: f32,
    attack_coeff: f32,
    release_coeff: f32,
    rms_coeff: f32,
    sc_hp_l: SidechainHp,
    sc_hp_r: SidechainHp,
    env_sq: f32,
    env_lin: f32,
    last_gr_db: f32,
    was_enabled: bool,
}

impl SoftCompressor {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        let attack_coeff = (-1.0 / (0.018 * sr)).exp();
        let release_coeff = (-1.0 / (0.140 * sr)).exp();
        let rms_coeff = (-1.0 / (0.010 * sr)).exp();
        Self {
            sr,
            attack_ms: 18.0,
            release_ms: 140.0,
            input_db: 0.0,
            input_gain: 1.0,
            target_gain: 1.0,
            smooth: 1.0 - (-1.0 / (0.008 * sr)).exp(),
            attack_coeff,
            release_coeff,
            rms_coeff,
            sc_hp_l: SidechainHp::new(sample_rate, 120.0),
            sc_hp_r: SidechainHp::new(sample_rate, 120.0),
            env_sq: 0.0,
            env_lin: 0.0,
            last_gr_db: 0.0,
            was_enabled: false,
        }
    }

    pub fn reset(&mut self) {
        self.sc_hp_l.reset();
        self.sc_hp_r.reset();
        self.env_sq = 0.0;
        self.env_lin = 0.0;
        self.last_gr_db = 0.0;
        self.was_enabled = false;
    }

    /// Last instantaneous gain reduction in positive dB (0.0 = no reduction).
    #[inline]
    pub fn last_gain_reduction_db(&self) -> f32 {
        self.last_gr_db
    }

    #[inline]
    fn prepare(&mut self, settings: CompressorSettings) -> f32 {
        if settings.input_db != self.input_db {
            self.input_db = settings.input_db;
            self.target_gain = 10.0_f32.powf(self.input_db.clamp(-12.0, 24.0) / 20.0);
        }
        if settings.attack_ms != self.attack_ms {
            self.attack_ms = settings.attack_ms;
            self.attack_coeff = (-1000.0 / (self.sr * self.attack_ms.clamp(3.0, 80.0))).exp();
        }
        if settings.release_ms != self.release_ms {
            self.release_ms = settings.release_ms;
            self.release_coeff = (-1000.0 / (self.sr * self.release_ms.clamp(45.0, 500.0))).exp();
        }
        if !self.was_enabled {
            self.input_gain = self.target_gain;
            self.was_enabled = true;
        } else {
            self.input_gain += self.smooth * (self.target_gain - self.input_gain);
        }
        self.input_gain
    }

    #[inline]
    fn compute_linear_gain(&mut self, detector_level: f32, settings: CompressorSettings) -> f32 {
        let amt = settings.amount.clamp(0.0, 1.0);
        if amt < 0.01 {
            self.last_gr_db = 0.0;
            return 10.0_f32.powf(settings.makeup_db.clamp(-3.0, 6.0) / 20.0);
        }

        // Musical mapping: threshold -10 dB down to -28 dB, ratio 1.5:1 up to 4.2:1, knee 6 dB
        let threshold_db = -10.0 - amt * 18.0;
        let ratio = 1.5 + amt * 2.7;
        let knee_db = 6.0_f32;
        let half_knee = knee_db * 0.5;

        // Smooth hybrid RMS + peak detector suppresses 2f ripple on low G-string notes
        // while catching sharp bow transients cleanly.
        let next_sq = self.rms_coeff * self.env_sq
            + (1.0 - self.rms_coeff) * (detector_level * detector_level);
        self.env_sq = if next_sq < 1e-20 { 0.0 } else { next_sq };
        let rms = self.env_sq.sqrt();
        let hybrid = 0.72 * rms + 0.28 * detector_level;

        let coeff = if hybrid > self.env_lin {
            self.attack_coeff
        } else {
            self.release_coeff
        };
        let next_env = coeff * self.env_lin + (1.0 - coeff) * hybrid;
        self.env_lin = if next_env < 1e-20 { 0.0 } else { next_env };

        let env_db = if self.env_lin > 1e-5 {
            20.0 * self.env_lin.log10()
        } else {
            -100.0
        };

        // Soft-knee gain reduction computation
        let over = env_db - threshold_db;
        let gr_db = if over <= -half_knee {
            0.0
        } else if over < half_knee {
            let x = over + half_knee;
            (1.0 - 1.0 / ratio) * (x * x) / (2.0 * knee_db)
        } else {
            over * (1.0 - 1.0 / ratio)
        };

        self.last_gr_db = gr_db.max(0.0);

        // Level-aware auto makeup: ramps smoothly above -48 dBFS so silent hiss isn't boosted.
        let gate = ((env_db + 48.0) / 14.0).clamp(0.0, 1.0);
        let auto_makeup_db = amt * 2.4 * gate;
        let total_gain_db = -self.last_gr_db + auto_makeup_db + settings.makeup_db.clamp(-3.0, 6.0);
        10.0_f32.powf(total_gain_db / 20.0)
    }

    #[inline]
    pub fn process(&mut self, sample: f32, settings: CompressorSettings) -> f32 {
        if !settings.enabled {
            if self.was_enabled {
                self.reset();
            }
            return sample;
        }
        let sample = sample * self.prepare(settings);
        let sc = self.sc_hp_l.process(sample).abs();
        let lin_gain = self.compute_linear_gain(sc, settings);
        sample * lin_gain
    }

    /// Stereo-linked compression: uses `max(|l_hp|, |r_hp|)` for a single shared detector so
    /// panned instruments never shift or wobble the stereo image.
    #[inline]
    pub fn process_stereo(
        &mut self,
        left: f32,
        right: f32,
        settings: CompressorSettings,
    ) -> (f32, f32) {
        if !settings.enabled {
            if self.was_enabled {
                self.reset();
            }
            return (left, right);
        }
        let gain = self.prepare(settings);
        let (left, right) = (left * gain, right * gain);
        let sc_l = self.sc_hp_l.process(left).abs();
        let sc_r = self.sc_hp_r.process(right).abs();
        let lin_gain = self.compute_linear_gain(sc_l.max(sc_r), settings);
        (left * lin_gain, right * lin_gain)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_defaults_and_trim_without_compression() {
        let mut cfg: CompressorSettings =
            serde_json::from_str(r#"{"enabled":true,"amount":0,"makeupDb":0}"#).unwrap();
        assert_eq!(
            (cfg.attack_ms, cfg.release_ms, cfg.input_db),
            (18.0, 140.0, 0.0)
        );
        cfg.input_db = 6.0;
        let mut comp = SoftCompressor::new(48000);
        assert!((comp.process(0.1, cfg) - 0.1995).abs() < 0.001);
        for _ in 0..4800 {
            comp.process(0.9, cfg);
        }
        assert_eq!(comp.last_gain_reduction_db(), 0.0);
    }

    #[test]
    fn compressor_tames_loud_peaks_and_reports_gain_reduction() {
        let mut comp = SoftCompressor::new(48_000);
        let cfg = CompressorSettings {
            enabled: true,
            amount: 0.7,
            makeup_db: 0.0,
            ..Default::default()
        };
        // Feed a loud sustained tone (-2 dBFS ~ 0.79)
        for i in 0..6000 {
            let s = 0.79 * (i as f32 * 0.06).sin();
            let _ = comp.process(s, cfg);
        }
        let gr = comp.last_gain_reduction_db();
        assert!(
            gr > 3.0 && gr < 20.0,
            "expected noticeable GR in dB, got {gr}"
        );
    }

    #[test]
    fn stereo_linked_compressor_preserves_pan_ratio() {
        let mut comp = SoftCompressor::new(48_000);
        let cfg = CompressorSettings {
            enabled: true,
            amount: 0.65,
            makeup_db: 0.0,
            ..Default::default()
        };
        for i in 0..4800 {
            let s = 0.7 * (std::f32::consts::TAU * 440.0 * i as f32 / 48_000.0).sin();
            let (ol, or) = comp.process_stereo(s, s * 0.25, cfg);
            if ol.abs() > 0.01 {
                assert!(
                    (or / ol - 0.25).abs() < 1e-5,
                    "stereo balance drifted: ol={ol}, or={or}"
                );
            }
        }
    }
}
