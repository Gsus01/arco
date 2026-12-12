use serde::{Deserialize, Serialize};
use std::f32::consts::PI;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct EqSettings {
    pub enabled: bool,
    /// Low shelf at 220 Hz in dB [-6.0, +6.0] (body / wood warmth)
    pub low_db: f32,
    /// Peaking bell at 2.5 kHz in dB [-6.0, +6.0] (presence / bow bite)
    pub mid_db: f32,
    /// High shelf at 7.0 kHz in dB [-6.0, +6.0] (air / sheen)
    pub high_db: f32,
    pub low_cut_hz: f32,
    pub bell_hz: f32,
    pub bell_q: f32,
    pub bell_db: f32,
    pub deharsh_hz: f32,
    pub deharsh: f32,
}

impl Default for EqSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            low_db: 0.0,
            mid_db: 0.0,
            high_db: 0.0,
            low_cut_hz: 0.0,
            bell_hz: 600.0,
            bell_q: 2.0,
            bell_db: 0.0,
            deharsh_hz: 3600.0,
            deharsh: 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl Biquad {
    pub(crate) fn identity() -> Self {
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
    pub(crate) fn process(&mut self, x: f32) -> f32 {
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
    pub(crate) fn set_high_pass(&mut self, sr: f32, freq: f32) {
        let w = 2.0 * PI * freq / sr;
        let alpha = w.sin() / std::f32::consts::SQRT_2;
        let norm = 1.0 / (1.0 + alpha);
        self.b0 = 0.5 * (1.0 + w.cos()) * norm;
        self.b1 = -2.0 * self.b0;
        self.b2 = self.b0;
        self.a1 = -2.0 * w.cos() * norm;
        self.a2 = (1.0 - alpha) * norm;
    }
}

const CONTROL_INTERVAL: u8 = 16;

#[derive(Debug, Clone)]
pub struct AcousticEq {
    sr: f32,
    hp: Biquad,
    low: Biquad,
    bell: Biquad,
    mid: Biquad,
    high: Biquad,
    edge: Biquad,
    env_band: f32,
    env_full: f32,
    attack: f32,
    release: f32,
    cut: f32,
    target_cut: f32,
    smooth: f32,
    current: EqSettings,
    tick: u8,
}

impl AcousticEq {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        Self {
            sr,
            hp: Biquad::identity(),
            low: Biquad::identity(),
            bell: Biquad::identity(),
            mid: Biquad::identity(),
            high: Biquad::identity(),
            edge: Biquad::identity(),
            env_band: 0.0,
            env_full: 0.0,
            attack: 1.0 - (-1.0 / (0.008 * sr)).exp(),
            release: 1.0 - (-1.0 / (0.105 * sr)).exp(),
            cut: 0.0,
            target_cut: 0.0,
            smooth: 1.0 - (-(CONTROL_INTERVAL as f32) / (0.008 * sr)).exp(),
            current: EqSettings::default(),
            tick: 0,
        }
    }

    pub fn reset(&mut self) {
        self.current.enabled = false;
        self.tick = 0;
        self.env_band = 0.0;
        self.env_full = 0.0;
        self.cut = 0.0;
        self.target_cut = 0.0;
        for filter in [
            &mut self.hp,
            &mut self.low,
            &mut self.mid,
            &mut self.high,
            &mut self.bell,
            &mut self.edge,
        ] {
            filter.reset();
        }
    }

    fn update(&mut self, target: EqSettings) {
        let c = &mut self.current;
        let first = !c.enabled;
        let step = |v: &mut f32, goal: f32| {
            if !first && *v == goal {
                return false;
            }
            let delta = goal - *v;
            *v = if first || delta.abs() < 0.01 {
                goal
            } else {
                *v + self.smooth * delta
            };
            true
        };
        c.enabled = true;
        if step(&mut c.low_cut_hz, target.low_cut_hz.clamp(0.0, 200.0)) {
            self.hp.set_high_pass(self.sr, c.low_cut_hz.max(20.0));
        }
        if step(&mut c.low_db, target.low_db.clamp(-6.0, 6.0)) {
            self.low.set_low_shelf(self.sr, 220.0, c.low_db);
        }
        if step(&mut c.mid_db, target.mid_db.clamp(-6.0, 6.0)) {
            self.mid.set_peaking(self.sr, 2500.0, 1.1, c.mid_db);
        }
        if step(&mut c.high_db, target.high_db.clamp(-6.0, 6.0)) {
            self.high
                .set_high_shelf(self.sr, 7000.0_f32.min(self.sr * 0.45), c.high_db);
        }
        let max_hz = 8000.0_f32.min(self.sr * 0.45);
        let moved = step(&mut c.bell_hz, target.bell_hz.clamp(120.0, max_hz));
        let resized = step(&mut c.bell_q, target.bell_q.clamp(0.5, 8.0));
        if step(&mut c.bell_db, target.bell_db.clamp(-12.0, 6.0)) || moved || resized {
            self.bell
                .set_peaking(self.sr, c.bell_hz, c.bell_q, c.bell_db);
        }
        if step(&mut c.deharsh_hz, target.deharsh_hz.clamp(1800.0, max_hz)) {
            self.edge.set_bandpass(self.sr, c.deharsh_hz, 1.6);
        }
        // Relative detector keeps working on quiet microphones. Fade out at the noise floor.
        let excess = (self.env_band / self.env_full.max(1e-6) - 0.20) * 2.5;
        let gate = ((self.env_band - 0.001) / 0.005).clamp(0.0, 1.0);
        self.target_cut = 0.47 * target.deharsh.clamp(0.0, 1.0) * excess.clamp(0.0, 1.0) * gate;
    }

    #[inline]
    pub fn process(&mut self, sample: f32, settings: EqSettings) -> f32 {
        if !settings.enabled {
            if self.current.enabled {
                self.reset();
            }
            return sample;
        }
        if self.tick == 0 {
            self.update(settings);
        }
        self.tick = (self.tick + 1) % CONTROL_INTERVAL;
        let mut s = sample;
        if self.current.low_cut_hz > 0.0 {
            let wet = (self.current.low_cut_hz / 20.0).min(1.0);
            s += wet * (self.hp.process(s) - s);
        }
        s = self.low.process(s);
        s = self.bell.process(s);
        s = self.mid.process(s);
        s = self.high.process(s);
        // Subtract only the detected band. No filter coefficient jumps at note boundaries.
        let band = self.edge.process(s);
        let follow = |env: &mut f32, level: f32| {
            let alpha = if level > *env {
                self.attack
            } else {
                self.release
            };
            *env += (level - *env) * alpha;
            if *env < 1e-20 {
                *env = 0.0;
            }
        };
        follow(&mut self.env_band, band.abs());
        follow(&mut self.env_full, s.abs());
        self.cut += self.attack * (self.target_cut - self.cut);
        if self.cut < 1e-20 {
            self.cut = 0.0;
        }
        s - self.cut * band
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    fn response(hz: f32, settings: EqSettings) -> f32 {
        let mut eq = AcousticEq::new(48000);
        let mut peak = 0.0_f32;
        for i in 0..12000 {
            let x = 0.02 * (2.0 * PI * hz * i as f32 / 48000.0).sin();
            let y = eq.process(x, settings);
            if i >= 8000 {
                peak = peak.max(y.abs());
            }
        }
        peak / 0.02
    }

    #[test]
    fn low_cut_keeps_open_g_and_bell_is_selective() {
        let eq = EqSettings {
            enabled: true,
            low_cut_hz: 90.0,
            bell_hz: 630.0,
            bell_db: -6.0,
            bell_q: 4.0,
            ..Default::default()
        };
        assert!(response(30.0, eq) < 0.12);
        assert!(response(196.0, eq) > 0.96);
        assert!((response(630.0, eq) - 0.50).abs() < 0.02);
        assert!(response(2500.0, eq) > 0.98);
    }

    #[test]
    fn adaptive_cut_works_with_quiet_inputs_and_moves_with_the_detector() {
        let eq = EqSettings {
            enabled: true,
            deharsh: 1.0,
            deharsh_hz: 4800.0,
            ..Default::default()
        };
        assert!(response(4800.0, eq) < 0.60);
        assert!(response(880.0, eq) > 0.99);
    }

    #[test]
    fn eq_boosts_target_band_and_bypasses_cleanly() {
        let sr = 48_000_u32;
        let mut eq = AcousticEq::new(sr);
        let off = EqSettings::default();
        assert_eq!(eq.process(0.42, off), 0.42);

        // +6 dB peak at 2.5 kHz should roughly double amplitude of a 2.5 kHz sine
        let boosted = EqSettings {
            enabled: true,
            low_db: 0.0,
            mid_db: 6.0,
            high_db: 0.0,
            deharsh: 0.0,
            ..Default::default()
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
        let mut eq = AcousticEq::new(sr);
        let cfg = EqSettings {
            enabled: true,
            low_db: 0.0,
            mid_db: 0.0,
            high_db: 0.0,
            deharsh: 1.0,
            ..Default::default()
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
