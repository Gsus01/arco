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
    /// Dynamic bow-scrape de-harsh amount in [0.0, 1.0] targeting ~3.6 kHz stridency
    #[serde(default)]
    pub deharsh: f32,
}

impl Default for EqSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            low_db: 0.0,
            mid_db: 0.0,
            high_db: 0.0,
            deharsh: 0.0,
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

    fn set_bandpass(&mut self, sr: f32, freq: f32, q: f32) {
        let w0 = 2.0 * PI * freq / sr;
        let cos_w = w0.cos();
        let alpha = w0.sin() / (2.0 * q);
        let a0 = 1.0 + alpha;
        self.b0 = alpha / a0;
        self.b1 = 0.0;
        self.b2 = -alpha / a0;
        self.a1 = (-2.0 * cos_w) / a0;
        self.a2 = (1.0 - alpha) / a0;
    }
}

/// Real-time 3-band acoustic EQ (220 Hz shelf, 2.5 kHz bell, 7 kHz shelf) +
/// optional dynamic bow-scrape de-harsh bell (3.6 kHz, Q=1.6) with smooth parameter tracking.
/// Zero allocations in `process`.
#[derive(Debug, Clone)]
pub struct ThreeBandEq {
    sample_rate: f32,
    smooth_alpha: f32,
    low: Biquad,
    mid: Biquad,
    high: Biquad,
    deharsh_sc: Biquad,
    deharsh_bell: Biquad,
    sc_att: f32,
    sc_rel: f32,
    broad_att: f32,
    broad_rel: f32,
    env_sb: f32,
    env_broad: f32,
    last_low_db: f32,
    last_mid_db: f32,
    last_high_db: f32,
    last_deharsh_db: f32,
    deharsh_tick: u8,
    was_enabled: bool,
    primed: bool,
}

impl ThreeBandEq {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        let mut deharsh_sc = Biquad::identity();
        deharsh_sc.set_bandpass(sr, 3600.0, 1.6);
        Self {
            sample_rate: sr,
            // ~4 ms smoothing so live slider sweeps never click
            smooth_alpha: 1.0 - (-1.0 / (0.004 * sr)).exp(),
            low: Biquad::identity(),
            mid: Biquad::identity(),
            high: Biquad::identity(),
            deharsh_sc,
            deharsh_bell: Biquad::identity(),
            sc_att: (-1.0 / (0.005 * sr)).exp(),
            sc_rel: (-1.0 / (0.120 * sr)).exp(),
            broad_att: (-1.0 / (0.015 * sr)).exp(),
            broad_rel: (-1.0 / (0.150 * sr)).exp(),
            env_sb: 0.0,
            env_broad: 0.0,
            last_low_db: 0.0,
            last_mid_db: 0.0,
            last_high_db: 0.0,
            last_deharsh_db: 0.0,
            deharsh_tick: 0,
            was_enabled: false,
            primed: false,
        }
    }

    pub fn reset(&mut self) {
        self.low.reset();
        self.mid.reset();
        self.high.reset();
        self.deharsh_sc.reset();
        self.deharsh_bell.reset();
        self.env_sb = 0.0;
        self.env_broad = 0.0;
        self.last_deharsh_db = 0.0;
        self.deharsh_tick = 0;
        self.was_enabled = false;
        self.primed = false;
    }

    pub fn update(&mut self, settings: EqSettings) {
        let l = settings.low_db.clamp(-6.0, 6.0);
        let m = settings.mid_db.clamp(-6.0, 6.0);
        let h = settings.high_db.clamp(-6.0, 6.0);

        if !self.primed {
            self.primed = true;
            if l.abs() >= 0.02 {
                self.low.set_low_shelf(self.sample_rate, 220.0, l);
            } else {
                self.low.set_low_shelf(self.sample_rate, 220.0, 0.0);
            }
            self.last_low_db = l;
            self.mid.set_peaking(self.sample_rate, 2500.0, 1.1, m);
            self.last_mid_db = m;
            self.high.set_high_shelf(self.sample_rate, 7000.0, h);
            self.last_high_db = h;
            return;
        }

        let step = |cur: &mut f32, target: f32, alpha: f32| -> bool {
            let diff = target - *cur;
            if diff.abs() > 0.015 {
                *cur += diff * alpha;
                true
            } else if (*cur - target).abs() > 0.0 {
                *cur = target;
                true
            } else {
                false
            }
        };

        if step(&mut self.last_low_db, l, self.smooth_alpha) {
            self.low
                .set_low_shelf(self.sample_rate, 220.0, self.last_low_db);
        }
        if step(&mut self.last_mid_db, m, self.smooth_alpha) {
            self.mid
                .set_peaking(self.sample_rate, 2500.0, 1.1, self.last_mid_db);
        }
        if step(&mut self.last_high_db, h, self.smooth_alpha) {
            self.high
                .set_high_shelf(self.sample_rate, 7000.0, self.last_high_db);
        }
    }

    #[inline]
    pub fn process(&mut self, sample: f32, settings: EqSettings) -> f32 {
        if !settings.enabled {
            if self.was_enabled {
                self.reset();
            }
            return sample;
        }
        if !self.was_enabled {
            self.low.reset();
            self.mid.reset();
            self.high.reset();
            self.deharsh_sc.reset();
            self.deharsh_bell.reset();
            self.env_sb = 0.0;
            self.env_broad = 0.0;
            self.last_deharsh_db = 0.0;
            self.primed = false;
            self.was_enabled = true;
        }
        self.update(settings);
        let s = self.low.process(sample);
        let s = self.mid.process(s);
        let mut s = self.high.process(s);

        let deharsh = settings.deharsh.clamp(0.0, 1.0);
        if deharsh > 0.01 {
            let sb = self.deharsh_sc.process(s).abs();
            let sb_coeff = if sb > self.env_sb {
                self.sc_att
            } else {
                self.sc_rel
            };
            let next_sb = sb_coeff * self.env_sb + (1.0 - sb_coeff) * sb;
            self.env_sb = if next_sb < 1e-20 { 0.0 } else { next_sb };

            let br = s.abs();
            let br_coeff = if br > self.env_broad {
                self.broad_att
            } else {
                self.broad_rel
            };
            let next_br = br_coeff * self.env_broad + (1.0 - br_coeff) * br;
            self.env_broad = if next_br < 1e-20 { 0.0 } else { next_br };

            self.deharsh_tick = (self.deharsh_tick + 1) & 7;
            if self.deharsh_tick == 0 {
                // Trigger only when 3.6 kHz bow-scrape band rises above -34 dBFS (~0.02)
                // AND exceeds 14% of broadband energy.
                let ratio_excess = (self.env_sb / self.env_broad.max(0.02) - 0.14).max(0.0);
                let level_gate = ((self.env_sb - 0.02) / 0.10).clamp(0.0, 1.0);
                let drive = (ratio_excess * 2.5 * level_gate).clamp(0.0, 1.0);
                let cut_db = -5.5 * deharsh * drive;
                if (cut_db - self.last_deharsh_db).abs() > 0.08 {
                    self.deharsh_bell
                        .set_peaking(self.sample_rate, 3600.0, 1.6, cut_db);
                    self.last_deharsh_db = cut_db;
                }
            }
            s = self.deharsh_bell.process(s);
        } else if self.last_deharsh_db != 0.0 {
            self.deharsh_bell
                .set_peaking(self.sample_rate, 3600.0, 1.6, 0.0);
            self.last_deharsh_db = 0.0;
        }
        s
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
            deharsh: 0.0,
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

    #[test]
    fn deharsh_attenuates_loud_3600hz_stridency_while_leaving_440hz_untouched() {
        let sr = 48_000_u32;
        let mut eq = ThreeBandEq::new(sr);
        let cfg = EqSettings {
            enabled: true,
            low_db: 0.0,
            mid_db: 0.0,
            high_db: 0.0,
            deharsh: 1.0,
        };

        // Warm 440 Hz tone at strong level: 3.6 kHz sidechain energy is ~0 => 0 dB cut.
        let mut out_440 = 0.0_f32;
        for i in 0..6000 {
            let x = 0.4 * (2.0 * PI * 440.0 * i as f32 / sr as f32).sin();
            let y = eq.process(x, cfg);
            if i > 4000 {
                out_440 = out_440.max(y.abs());
            }
        }
        assert!(
            (out_440 - 0.4).abs() < 0.01,
            "440 Hz tone must stay untouched, got peak={out_440}"
        );

        // Loud 3600 Hz harsh bow-scrape signal => should be dynamically attenuated >= 3 dB.
        eq.reset();
        let mut out_3600 = 0.0_f32;
        for i in 0..6000 {
            let x = 0.4 * (2.0 * PI * 3600.0 * i as f32 / sr as f32).sin();
            let y = eq.process(x, cfg);
            if i > 4500 {
                out_3600 = out_3600.max(y.abs());
            }
        }
        assert!(
            out_3600 < 0.29,
            "expected >=3 dB dynamic attenuation at 3600 Hz, got peak={out_3600}"
        );
    }
}
