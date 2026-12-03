use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressorSettings {
    pub enabled: bool,
    /// Musical compression amount in [0.0, 1.0] (maps to gentle threshold/ratio/soft-knee).
    pub amount: f32,
    /// Output makeup gain in dB [-3.0, +6.0] (on top of automatic makeup compensation).
    pub makeup_db: f32,
}

impl Default for CompressorSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            amount: 0.35,
            makeup_db: 0.0,
        }
    }
}

/// Smooth soft-knee musical compressor tuned for acoustic strings & piano.
/// Uses a linear-domain envelope follower (18 ms attack, 140 ms release) to avoid
/// zero-crossing harmonic distortion on sustained acoustic notes.
#[derive(Debug, Clone)]
pub struct SoftCompressor {
    attack_coeff: f32,
    release_coeff: f32,
    env_lin: f32,
    last_gr_db: f32,
}

impl SoftCompressor {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        let attack_coeff = (-1.0 / (0.018 * sr)).exp();
        let release_coeff = (-1.0 / (0.140 * sr)).exp();
        Self {
            attack_coeff,
            release_coeff,
            env_lin: 0.0,
            last_gr_db: 0.0,
        }
    }

    pub fn reset(&mut self) {
        self.env_lin = 0.0;
        self.last_gr_db = 0.0;
    }

    /// Last instantaneous gain reduction in positive dB (0.0 = no reduction).
    #[inline]
    pub fn last_gain_reduction_db(&self) -> f32 {
        self.last_gr_db
    }

    #[inline]
    fn compute_linear_gain(&mut self, detector_level: f32, settings: CompressorSettings) -> f32 {
        let amt = settings.amount.clamp(0.0, 1.0);
        if amt < 0.01 && settings.makeup_db.abs() < 0.05 {
            self.last_gr_db = 0.0;
            return 1.0;
        }

        // Musical mapping: threshold -10 dB down to -28 dB, ratio 1.5:1 up to 4.2:1, knee 6 dB
        let threshold_db = -10.0 - amt * 18.0;
        let ratio = 1.5 + amt * 2.7;
        let knee_db = 6.0_f32;
        let half_knee = knee_db * 0.5;

        // Smooth envelope in linear amplitude domain so zero-crossings never pull the
        // detector down to -100 dB and inject intermodulation harmonics.
        let coeff = if detector_level > self.env_lin {
            self.attack_coeff
        } else {
            self.release_coeff
        };
        let next_env = coeff * self.env_lin + (1.0 - coeff) * detector_level;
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

        // Gentle automatic makeup so toggling compressor doesn't drop perceived loudness
        let auto_makeup_db = amt * 2.8;
        let total_gain_db = -self.last_gr_db + auto_makeup_db + settings.makeup_db.clamp(-3.0, 6.0);
        10.0_f32.powf(total_gain_db / 20.0)
    }

    #[inline]
    pub fn process(&mut self, sample: f32, settings: CompressorSettings) -> f32 {
        if !settings.enabled {
            self.last_gr_db = 0.0;
            return sample;
        }
        let lin_gain = self.compute_linear_gain(sample.abs(), settings);
        (sample * lin_gain).clamp(-1.5, 1.5)
    }

    /// Stereo-linked compression: uses `max(|l|, |r|)` for a single shared detector so
    /// panned instruments never shift or wobble the stereo image.
    #[inline]
    pub fn process_stereo(
        &mut self,
        left: f32,
        right: f32,
        settings: CompressorSettings,
    ) -> (f32, f32) {
        if !settings.enabled {
            self.last_gr_db = 0.0;
            return (left, right);
        }
        let lin_gain = self.compute_linear_gain(left.abs().max(right.abs()), settings);
        (
            (left * lin_gain).clamp(-1.5, 1.5),
            (right * lin_gain).clamp(-1.5, 1.5),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compressor_tames_loud_peaks_and_reports_gain_reduction() {
        let mut comp = SoftCompressor::new(48_000);
        let cfg = CompressorSettings {
            enabled: true,
            amount: 0.7,
            makeup_db: 0.0,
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
