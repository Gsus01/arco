use serde::{Deserialize, Serialize};
use std::f32::consts::PI;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EqSettings {
    pub enabled: bool,
    /// Low shelf at 220 Hz in dB [-6.0, +6.0] (body / wood warmth)
    pub low_db: f32,
    /// Peaking bell at 2.5 kHz in dB [-6.0, +6.0] (presence / bow bite)
    pub mid_db: f32,
    /// High shelf at 7.0 kHz in dB [-6.0, +6.0] (air / sheen)
    pub high_db: f32,
}

impl Default for EqSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            low_db: 0.0,
            mid_db: 0.0,
            high_db: 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl Biquad {
    fn identity() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    /// Transposed Direct Form II biquad (numerically clean in f32).
    #[inline]
    fn process(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.z1;
        let next_z1 = self.b1 * x - self.a1 * y + self.z2;
        let next_z2 = self.b2 * x - self.a2 * y;
        self.z1 = if next_z1.abs() < 1e-20 { 0.0 } else { next_z1 };
        self.z2 = if next_z2.abs() < 1e-20 { 0.0 } else { next_z2 };
        y
    }

    fn set_low_shelf(&mut self, sr: f32, freq: f32, db_gain: f32) {
        if db_gain.abs() < 0.02 {
            self.b0 = 1.0;
            self.b1 = 0.0;
            self.b2 = 0.0;
            self.a1 = 0.0;
            self.a2 = 0.0;
            return;
        }
        let a = 10.0_f32.powf(db_gain / 40.0);
        let w0 = 2.0 * PI * freq / sr;
        let cos_w = w0.cos();
        let sin_w = w0.sin();
        let alpha = sin_w / 2.0 * ((a + 1.0 / a) * (1.0 / 0.85 - 1.0) + 2.0).max(0.01).sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;

        let b0 = a * ((a + 1.0) - (a - 1.0) * cos_w + two_sqrt_a_alpha);
        let b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w);
        let b2 = a * ((a + 1.0) - (a - 1.0) * cos_w - two_sqrt_a_alpha);
        let a0 = (a + 1.0) + (a - 1.0) * cos_w + two_sqrt_a_alpha;
        let a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cos_w);
        let a2 = (a + 1.0) + (a - 1.0) * cos_w - two_sqrt_a_alpha;

        self.b0 = b0 / a0;
        self.b1 = b1 / a0;
        self.b2 = b2 / a0;
        self.a1 = a1 / a0;
        self.a2 = a2 / a0;
    }

    fn set_peaking(&mut self, sr: f32, freq: f32, q: f32, db_gain: f32) {
        if db_gain.abs() < 0.02 {
            self.b0 = 1.0;
            self.b1 = 0.0;
            self.b2 = 0.0;
            self.a1 = 0.0;
            self.a2 = 0.0;
            return;
        }
        let a = 10.0_f32.powf(db_gain / 40.0);
        let w0 = 2.0 * PI * freq / sr;
        let cos_w = w0.cos();
        let alpha = w0.sin() / (2.0 * q);

        let b0 = 1.0 + alpha * a;
        let b1 = -2.0 * cos_w;
        let b2 = 1.0 - alpha * a;
        let a0 = 1.0 + alpha / a;
        let a1 = -2.0 * cos_w;
        let a2 = 1.0 - alpha / a;

        self.b0 = b0 / a0;
        self.b1 = b1 / a0;
        self.b2 = b2 / a0;
        self.a1 = a1 / a0;
        self.a2 = a2 / a0;
    }

    fn set_high_shelf(&mut self, sr: f32, freq: f32, db_gain: f32) {
        if db_gain.abs() < 0.02 {
            self.b0 = 1.0;
            self.b1 = 0.0;
            self.b2 = 0.0;
            self.a1 = 0.0;
            self.a2 = 0.0;
            return;
        }
        let a = 10.0_f32.powf(db_gain / 40.0);
        let w0 = 2.0 * PI * freq / sr;
        let cos_w = w0.cos();
        let sin_w = w0.sin();
        let alpha = sin_w / 2.0 * ((a + 1.0 / a) * (1.0 / 0.85 - 1.0) + 2.0).max(0.01).sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;

        let b0 = a * ((a + 1.0) + (a - 1.0) * cos_w + two_sqrt_a_alpha);
        let b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w);
        let b2 = a * ((a + 1.0) + (a - 1.0) * cos_w - two_sqrt_a_alpha);
        let a0 = (a + 1.0) - (a - 1.0) * cos_w + two_sqrt_a_alpha;
        let a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cos_w);
        let a2 = (a + 1.0) - (a - 1.0) * cos_w - two_sqrt_a_alpha;

        self.b0 = b0 / a0;
        self.b1 = b1 / a0;
        self.b2 = b2 / a0;
        self.a1 = a1 / a0;
        self.a2 = a2 / a0;
    }
}

/// Real-time 3-band acoustic EQ (220 Hz shelf, 2.5 kHz bell, 7 kHz shelf).
/// Zero allocations in `process`.
#[derive(Debug, Clone)]
pub struct ThreeBandEq {
    sample_rate: f32,
    low: Biquad,
    mid: Biquad,
    high: Biquad,
    last_low_db: f32,
    last_mid_db: f32,
    last_high_db: f32,
}

impl ThreeBandEq {
    pub fn new(sample_rate: u32) -> Self {
        Self {
            sample_rate: sample_rate.max(8000) as f32,
            low: Biquad::identity(),
            mid: Biquad::identity(),
            high: Biquad::identity(),
            last_low_db: 0.0,
            last_mid_db: 0.0,
            last_high_db: 0.0,
        }
    }

    pub fn reset(&mut self) {
        self.low.reset();
        self.mid.reset();
        self.high.reset();
    }

    pub fn update(&mut self, settings: EqSettings) {
        let l = settings.low_db.clamp(-6.0, 6.0);
        let m = settings.mid_db.clamp(-6.0, 6.0);
        let h = settings.high_db.clamp(-6.0, 6.0);
        if (l - self.last_low_db).abs() > 0.01 {
            self.low.set_low_shelf(self.sample_rate, 220.0, l);
            self.last_low_db = l;
        }
        if (m - self.last_mid_db).abs() > 0.01 {
            self.mid.set_peaking(self.sample_rate, 2500.0, 1.1, m);
            self.last_mid_db = m;
        }
        if (h - self.last_high_db).abs() > 0.01 {
            self.high.set_high_shelf(self.sample_rate, 7000.0, h);
            self.last_high_db = h;
        }
    }

    #[inline]
    pub fn process(&mut self, sample: f32, settings: EqSettings) -> f32 {
        if !settings.enabled {
            return sample;
        }
        self.update(settings);
        let s = self.low.process(sample);
        let s = self.mid.process(s);
        self.high.process(s)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eq_boosts_target_band_and_bypasses_cleanly() {
        let sr = 48_000_u32;
        let mut eq = ThreeBandEq::new(sr);
        let off = EqSettings::default();
        assert_eq!(eq.process(0.42, off), 0.42);

        // +6 dB peak at 2.5 kHz should roughly double amplitude of a 2.5 kHz sine
        let boosted = EqSettings {
            enabled: true,
            low_db: 0.0,
            mid_db: 6.0,
            high_db: 0.0,
        };
        let mut max_out = 0.0_f32;
        for i in 0..4800 {
            let t = i as f32 / sr as f32;
            let x = 0.25 * (2.0 * PI * 2500.0 * t).sin();
            let y = eq.process(x, boosted);
            if i > 1000 {
                max_out = max_out.max(y.abs());
            }
        }
        // 0.25 * 10^(6/20) ~= 0.499
        assert!(
            max_out > 0.45 && max_out < 0.56,
            "expected ~0.50 at +6 dB, got {max_out}"
        );
    }
}
