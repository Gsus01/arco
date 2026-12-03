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
    gain: f32,
}

impl AllpassFilter {
    fn new(len: usize, gain: f32) -> Self {
        Self {
            buf: vec![0.0; len.max(1)],
            idx: 0,
            gain,
        }
    }

    /// True unity-gain Schroeder allpass: H(z) = (-g + z^-D) / (1 - g * z^-D).
    /// Flat 0 dB magnitude across all frequencies (no comb-filter resonance peaks).
    #[inline]
    fn process(&mut self, input: f32) -> f32 {
        let bufout = self.buf[self.idx];
        let next = input + bufout * self.gain;
        let output = bufout - next * self.gain;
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

/// 1st-order high-pass filter (~140 Hz) to keep the wet reverb tail clean and non-muddy.
struct OnePoleHp {
    r: f32,
    prev_x: f32,
    prev_y: f32,
}

impl OnePoleHp {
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

    fn clear(&mut self) {
        self.prev_x = 0.0;
        self.prev_y = 0.0;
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

/// Real-time safe Stereo Room/Hall Reverb (diffused Schroeder/Freeverb topology with
/// mutually prime delay lengths, true unity-gain allpasses, and wet high-pass).
/// Pre-allocates all delay lines on construction; zero allocations during `process_stereo`.
pub struct StereoReverb {
    pre_delay_l: PreDelay,
    pre_delay_r: PreDelay,
    diffusers_l: [AllpassFilter; 2],
    diffusers_r: [AllpassFilter; 2],
    combs_l: [CombFilter; 8],
    combs_r: [CombFilter; 8],
    allpasses_l: [AllpassFilter; 4],
    allpasses_r: [AllpassFilter; 4],
    wet_hp_l: OnePoleHp,
    wet_hp_r: OnePoleHp,
}

impl StereoReverb {
    pub fn new(sample_rate: u32) -> Self {
        let scale = sample_rate as f64 / 48_000.0;
        let sc = |base: usize| ((base as f64 * scale).round() as usize).max(1);

        // Mutually prime lengths at 48 kHz eliminate metallic standing-wave resonances.
        let diff_l = [113, 157];
        let diff_r = [127, 173];
        let comb_l = [1193, 1277, 1361, 1447, 1531, 1613, 1699, 1783];
        let comb_r = [1217, 1301, 1381, 1471, 1553, 1637, 1721, 1811];
        let ap_l = [227, 347, 443, 557];
        let ap_r = [251, 367, 467, 577];

        // 12 ms pre-delay + 2 input diffusers preserve bow articulation without slapback echo.
        let pre_len = ((sample_rate as f64) * 0.012).round() as usize;

        Self {
            pre_delay_l: PreDelay::new(pre_len),
            pre_delay_r: PreDelay::new(pre_len),
            diffusers_l: diff_l.map(|t| AllpassFilter::new(sc(t), 0.55)),
            diffusers_r: diff_r.map(|t| AllpassFilter::new(sc(t), 0.55)),
            combs_l: comb_l.map(|t| CombFilter::new(sc(t))),
            combs_r: comb_r.map(|t| CombFilter::new(sc(t))),
            allpasses_l: ap_l.map(|t| AllpassFilter::new(sc(t), 0.5)),
            allpasses_r: ap_r.map(|t| AllpassFilter::new(sc(t), 0.5)),
            wet_hp_l: OnePoleHp::new(sample_rate, 140.0),
            wet_hp_r: OnePoleHp::new(sample_rate, 140.0),
        }
    }

    pub fn clear(&mut self) {
        self.pre_delay_l.clear();
        self.pre_delay_r.clear();
        for d in &mut self.diffusers_l {
            d.clear();
        }
        for d in &mut self.diffusers_r {
            d.clear();
        }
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
        self.wet_hp_l.clear();
        self.wet_hp_r.clear();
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

        let mono = (in_l + in_r) * 0.5 * 0.060;
        let mut exc_l = self.pre_delay_l.process(mono + (in_l - in_r) * 0.012);
        let mut exc_r = self.pre_delay_r.process(mono - (in_l - in_r) * 0.012);

        for d in &mut self.diffusers_l {
            exc_l = d.process(exc_l);
        }
        for d in &mut self.diffusers_r {
            exc_r = d.process(exc_r);
        }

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

        out_l = self.wet_hp_l.process(out_l);
        out_r = self.wet_hp_r.process(out_r);

        let wet_l = out_l * 0.85 + out_r * 0.15;
        let wet_r = out_r * 0.85 + out_l * 0.15;
        (wet_l, wet_r)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allpass_has_exact_unity_energy_with_no_comb_peaking() {
        let mut ap = AllpassFilter::new(227, 0.5);
        // Unit impulse energy = 1.0; true allpass preserves exact total energy (Parseval).
        let mut energy = 0.0_f64;
        for i in 0..8000 {
            let x = if i == 0 { 1.0 } else { 0.0 };
            let y = ap.process(x) as f64;
            energy += y * y;
        }
        assert!(
            (energy - 1.0).abs() < 1e-4,
            "true allpass must have unity energy (1.0), got {energy}"
        );
    }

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
