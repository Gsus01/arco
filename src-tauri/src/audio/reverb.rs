use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReverbSettings {
    pub enabled: bool,
    /// Wet mix amount in [0.0, 0.7]
    pub mix: f32,
    /// Room size / decay in [0.2, 0.92]
    pub room_size: f32,
    /// High-frequency damping in [0.0, 0.9] (higher = warmer, less bow scratch in tail)
    pub damping: f32,
}

impl Default for ReverbSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            mix: 0.22,
            room_size: 0.58,
            damping: 0.55,
        }
    }
}

struct CombFilter {
    buf: Vec<f32>,
    idx: usize,
    filter_store: f32,
}

impl CombFilter {
    fn new(len: usize) -> Self {
        Self {
            buf: vec![0.0; len.max(1)],
            idx: 0,
            filter_store: 0.0,
        }
    }

    #[inline]
    fn process(&mut self, input: f32, feedback: f32, damp1: f32, damp2: f32) -> f32 {
        let output = self.buf[self.idx];
        self.filter_store = output * damp2 + self.filter_store * damp1;
        // Flush denormals to zero
        if self.filter_store.abs() < 1e-20 {
            self.filter_store = 0.0;
        }
        self.buf[self.idx] = input + self.filter_store * feedback;
        self.idx += 1;
        if self.idx >= self.buf.len() {
            self.idx = 0;
        }
        output
    }

    fn clear(&mut self) {
        self.buf.fill(0.0);
        self.filter_store = 0.0;
        self.idx = 0;
    }
}

struct AllpassFilter {
    buf: Vec<f32>,
    idx: usize,
}

impl AllpassFilter {
    fn new(len: usize) -> Self {
        Self {
            buf: vec![0.0; len.max(1)],
            idx: 0,
        }
    }

    #[inline]
    fn process(&mut self, input: f32) -> f32 {
        let bufout = self.buf[self.idx];
        let output = -input + bufout;
        let next = input + bufout * 0.5;
        self.buf[self.idx] = if next.abs() < 1e-20 { 0.0 } else { next };
        self.idx += 1;
        if self.idx >= self.buf.len() {
            self.idx = 0;
        }
        output
    }

    fn clear(&mut self) {
        self.buf.fill(0.0);
        self.idx = 0;
    }
}

struct PreDelay {
    buf: Vec<f32>,
    idx: usize,
}

impl PreDelay {
    fn new(len: usize) -> Self {
        Self {
            buf: vec![0.0; len.max(1)],
            idx: 0,
        }
    }

    #[inline]
    fn process(&mut self, input: f32) -> f32 {
        let out = self.buf[self.idx];
        self.buf[self.idx] = input;
        self.idx += 1;
        if self.idx >= self.buf.len() {
            self.idx = 0;
        }
        out
    }

    fn clear(&mut self) {
        self.buf.fill(0.0);
        self.idx = 0;
    }
}

/// Real-time safe Stereo Room/Hall Reverb (Freeverb topology + 20 ms pre-delay).
/// Pre-allocates all delay lines on construction; zero allocations during `process_stereo`.
pub struct StereoReverb {
    pre_delay_l: PreDelay,
    pre_delay_r: PreDelay,
    combs_l: [CombFilter; 8],
    combs_r: [CombFilter; 8],
    allpasses_l: [AllpassFilter; 4],
    allpasses_r: [AllpassFilter; 4],
}

impl StereoReverb {
    pub fn new(sample_rate: u32) -> Self {
        let scale = sample_rate as f64 / 44_100.0;
        let sc = |base: usize| ((base as f64 * scale).round() as usize).max(1);
        let spread = sc(23);

        let comb_tunings = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
        let ap_tunings = [556, 441, 341, 225];

        let combs_l = comb_tunings.map(|t| CombFilter::new(sc(t)));
        let combs_r = comb_tunings.map(|t| CombFilter::new(sc(t) + spread));
        let allpasses_l = ap_tunings.map(|t| AllpassFilter::new(sc(t)));
        let allpasses_r = ap_tunings.map(|t| AllpassFilter::new(sc(t) + spread));

        // 20 ms pre-delay preserves crisp violin bow articulation before room bloom
        let pre_len = ((sample_rate as f64) * 0.020).round() as usize;

        Self {
            pre_delay_l: PreDelay::new(pre_len),
            pre_delay_r: PreDelay::new(pre_len),
            combs_l,
            combs_r,
            allpasses_l,
            allpasses_r,
        }
    }

    pub fn clear(&mut self) {
        self.pre_delay_l.clear();
        self.pre_delay_r.clear();
        for c in &mut self.combs_l {
            c.clear();
        }
        for c in &mut self.combs_r {
            c.clear();
        }
        for a in &mut self.allpasses_l {
            a.clear();
        }
        for a in &mut self.allpasses_r {
            a.clear();
        }
    }

    #[inline]
    pub fn process_stereo(&mut self, in_l: f32, in_r: f32, settings: ReverbSettings) -> (f32, f32) {
        if !settings.enabled || settings.mix <= 0.0001 {
            return (in_l, in_r);
        }
        let (wet_l, wet_r) = self.process_wet_only(in_l, in_r, settings);
        let wet = settings.mix.clamp(0.0, 0.75);
        let dry = 1.0 - wet * 0.35;
        (
            (in_l * dry + wet_l * wet * 1.65).clamp(-1.5, 1.5),
            (in_r * dry + wet_r * wet * 1.65).clamp(-1.5, 1.5),
        )
    }

    /// Computes ONLY the stereo reverb wet reflection for an auxiliary send bus.
    /// Enables per-track `reverb_send` amounts feeding one cohesive shared hall!
    #[inline]
    pub fn process_wet_only(
        &mut self,
        in_l: f32,
        in_r: f32,
        settings: ReverbSettings,
    ) -> (f32, f32) {
        if !settings.enabled || settings.mix <= 0.0001 {
            return (0.0, 0.0);
        }

        let room = settings.room_size.clamp(0.1, 0.94);
        let damp = settings.damping.clamp(0.0, 0.92);

        let feedback = 0.64 + room * 0.30; // [0.67 .. 0.922]
        let damp1 = damp * 0.55;
        let damp2 = 1.0 - damp1;

        let mono = (in_l + in_r) * 0.5 * 0.018;
        let exc_l = self.pre_delay_l.process(mono + (in_l - in_r) * 0.004);
        let exc_r = self.pre_delay_r.process(mono - (in_l - in_r) * 0.004);

        let mut out_l = 0.0_f32;
        let mut out_r = 0.0_f32;
        for c in &mut self.combs_l {
            out_l += c.process(exc_l, feedback, damp1, damp2);
        }
        for c in &mut self.combs_r {
            out_r += c.process(exc_r, feedback, damp1, damp2);
        }

        for a in &mut self.allpasses_l {
            out_l = a.process(out_l);
        }
        for a in &mut self.allpasses_r {
            out_r = a.process(out_r);
        }

        let wet_l = out_l * 0.85 + out_r * 0.15;
        let wet_r = out_r * 0.85 + out_l * 0.15;
        (wet_l, wet_r)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reverb_produces_decaying_stereo_tail_and_respects_bypass() {
        let mut rev = StereoReverb::new(48_000);
        let bypassed = ReverbSettings {
            enabled: false,
            ..Default::default()
        };
        assert_eq!(rev.process_stereo(0.5, -0.5, bypassed), (0.5, -0.5));

        let active = ReverbSettings {
            enabled: true,
            mix: 0.35,
            room_size: 0.65,
            damping: 0.5,
        };
        // Feed a short impulse burst
        for i in 0..480 {
            let s = if i < 64 {
                (i as f32 * 0.2).sin() * 0.8
            } else {
                0.0
            };
            let _ = rev.process_stereo(s, s, active);
        }
        // Measure tail energy between 80 ms and 200 ms
        let mut tail_peak = 0.0_f32;
        for _ in 0..10_000 {
            let (l, r) = rev.process_stereo(0.0, 0.0, active);
            tail_peak = tail_peak.max(l.abs()).max(r.abs());
        }
        assert!(tail_peak > 0.01 && tail_peak < 1.0, "tail_peak={tail_peak}");
    }
}
