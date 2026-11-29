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
/// Uses an 18 ms attack (preserving natural bow articulation) and 140 ms release.
#[derive(Debug, Clone)]
pub struct SoftCompressor {
    attack_coeff: f32,
    release_coeff: f32,
    env_db: f32,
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
            env_db: -96.0,
            last_gr_db: 0.0,
        }
    }

    pub fn reset(&mut self) {
        self.env_db = -96.0;
        self.last_gr_db = 0.0;
    }

    /// Last instantaneous gain reduction in positive dB (0.0 = no reduction).
    #[inline]
    pub fn last_gain_reduction_db(&self) -> f32 {
        self.last_gr_db
    }

    #[inline]
    pub fn process(&mut self, sample: f32, settings: CompressorSettings) -> f32 {
        if !settings.enabled {
            self.last_gr_db = 0.0;
            return sample;
        }

        let amt = settings.amount.clamp(0.0, 1.0);
        if amt < 0.01 && settings.makeup_db.abs() < 0.05 {
            self.last_gr_db = 0.0;
            return sample;
        }

        // Musical mapping: threshold -10 dB down to -28 dB, ratio 1.6:1 up to 4.2:1, knee 6 dB
        let threshold_db = -10.0 - amt * 18.0;
        let ratio = 1.5 + amt * 2.7;
        let knee_db = 6.0_f32;
        let half_knee = knee_db * 0.5;

        let level_db = if sample.abs() > 1e-5 {
            20.0 * sample.abs().log10()
        } else {
            -100.0
        };

        // Smooth envelope detector in dB domain
        let coeff = if level_db > self.env_db {
            self.attack_coeff
        } else {
            self.release_coeff
        };
        self.env_db = coeff * self.env_db + (1.0 - coeff) * level_db;

        // Soft-knee gain reduction computation
        let over = self.env_db - threshold_db;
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
        let lin_gain = 10.0_f32.powf(total_gain_db / 20.0);
        (sample * lin_gain).clamp(-1.5, 1.5)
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
}
