use serde::{Deserialize, Serialize};
use std::f32::consts::TAU;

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
    /// Zero follows the room size.
    #[serde(default)]
    pub pre_delay_ms: f32,
}

impl Default for ReverbSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            mix: 0.22,
            room_size: 0.58,
            damping: 0.55,
            pre_delay_ms: 0.0,
        }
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

/// 1st-order high-pass filter to keep reverb low-end clean without muddying violin body.
struct OnePoleHp {
    r: f32,
    prev_x: f32,
    prev_y: f32,
}

impl OnePoleHp {
    fn new(sample_rate: u32, cutoff_hz: f32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        let r = (-TAU * cutoff_hz / sr).exp();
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

/// 1st-order low-pass filter for air absorption and damping.
struct OnePoleLp {
    a: f32,
    z: f32,
}

impl OnePoleLp {
    fn new(sample_rate: u32, cutoff_hz: f32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        Self {
            a: (-TAU * cutoff_hz / sr).exp(),
            z: 0.0,
        }
    }

    #[inline]
    fn process_with(&mut self, x: f32, a: f32) -> f32 {
        let y = (1.0 - a) * x + a * self.z;
        self.z = if y.abs() < 1e-20 { 0.0 } else { y };
        self.z
    }

    #[inline]
    fn process(&mut self, x: f32) -> f32 {
        self.process_with(x, self.a)
    }

    fn clear(&mut self) {
        self.z = 0.0;
    }
}

/// Variable-tap circular buffer (supports dynamic room-scaled pre-delay and early reflections).
struct DelayLine {
    buf: Vec<f32>,
    write_idx: usize,
}

impl DelayLine {
    fn new(capacity: usize) -> Self {
        Self {
            buf: vec![0.0; capacity.max(8)],
            write_idx: 0,
        }
    }

    #[inline]
    fn push(&mut self, input: f32) {
        self.buf[self.write_idx] = if input.abs() < 1e-20 { 0.0 } else { input };
        self.write_idx += 1;
        if self.write_idx >= self.buf.len() {
            self.write_idx = 0;
        }
    }

    #[inline]
    fn read_int(&self, delay_samples: usize) -> f32 {
        let len = self.buf.len();
        let d = delay_samples.clamp(1, len - 1);
        let idx = (self.write_idx + len - d) % len;
        self.buf[idx]
    }

    /// Reads at a fractional delay `delay_samples` using linear interpolation.
    #[inline]
    fn read_frac(&self, delay_samples: f32) -> f32 {
        let len = self.buf.len();
        let max_d = (len - 2) as f32;
        let d = delay_samples.clamp(1.0, max_d);
        let d_floor = d.floor() as usize;
        let frac = d - d_floor as f32;
        let idx0 = (self.write_idx + len - d_floor) % len;
        let idx1 = if idx0 == 0 { len - 1 } else { idx0 - 1 };
        let s0 = self.buf[idx0];
        let s1 = self.buf[idx1];
        s0 + (s1 - s0) * frac
    }

    fn clear(&mut self) {
        self.buf.fill(0.0);
        self.write_idx = 0;
    }
}

const FDN_BASE_DELAYS_48K: [usize; 8] = [1153, 1381, 1627, 1901, 2179, 2477, 2803, 3167];
const LFO_RATES_HZ: [f32; 8] = [0.17, 0.21, 0.23, 0.26, 0.29, 0.31, 0.34, 0.37];
const ER_TAPS_MS_L: [f32; 4] = [7.3, 14.9, 23.1, 31.7];
const ER_TAPS_MS_R: [f32; 4] = [9.7, 18.3, 27.4, 35.9];
const ER_GAINS: [f32; 4] = [0.36, 0.26, 0.19, 0.14];
/// 1 / sqrt(8) normalization factor keeping the 8x8 Walsh-Hadamard matrix strictly orthogonal.
const HADAMARD_NORM: f32 = std::f32::consts::FRAC_1_SQRT_2 * 0.5;

/// In-place 8x8 orthonormal Walsh-Hadamard butterfly mixing (zero multipliers beyond norm).
#[inline]
fn hadamard8(x: &mut [f32; 8]) {
    for i in (0..8).step_by(2) {
        let a = x[i];
        let b = x[i + 1];
        x[i] = a + b;
        x[i + 1] = a - b;
    }
    for i in (0..8).step_by(4) {
        for j in 0..2 {
            let a = x[i + j];
            let b = x[i + j + 2];
            x[i + j] = a + b;
            x[i + j + 2] = a - b;
        }
    }
    for j in 0..4 {
        let a = x[j];
        let b = x[j + 4];
        x[j] = (a + b) * HADAMARD_NORM;
        x[j + 4] = (a - b) * HADAMARD_NORM;
    }
}

/// Real-time safe Stereo Concert-Hall Reverb:
/// - Room-scaled pre-delay (6..28 ms)
/// - 8-tap stereo Early Reflections stage with 7.5 kHz air-absorption LPF
/// - 2-stage unity-gain Schroeder input diffusion
/// - Modulated 8-channel Walsh-Hadamard FDN with calibrated RT60, HF air damping, and LF roll-off.
///
/// Pre-allocates all delay lines on construction; zero heap allocations during processing.
pub struct StereoReverb {
    sample_rate: f32,
    pre_delay_l: DelayLine,
    pre_delay_r: DelayLine,
    er_line_l: DelayLine,
    er_line_r: DelayLine,
    er_lp_l: OnePoleLp,
    er_lp_r: OnePoleLp,
    er_taps_l: [usize; 4],
    er_taps_r: [usize; 4],
    diffusers_l: [AllpassFilter; 2],
    diffusers_r: [AllpassFilter; 2],
    fdn_lines: [DelayLine; 8],
    fdn_base_delays: [f32; 8],
    fdn_damping_lp: [OnePoleLp; 8],
    fdn_damping_hp: [OnePoleHp; 8],
    lfo_phases: [f32; 8],
    lfo_incs: [f32; 8],
    lfo_excursion: f32,
    wet_hp_l: OnePoleHp,
    wet_hp_r: OnePoleHp,
    last_room: f32,
    last_damp: f32,
    cached_fb_gains: [f32; 8],
    cached_damp_a: f32,
    pre_delay: usize,
    next_delay: usize,
    blend: f32,
    mix: f32,
}

impl StereoReverb {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        let scale = sample_rate as f64 / 48_000.0;
        let sc = |base: usize| ((base as f64 * scale).round() as usize).max(1);

        let pre_cap = ((sr * 0.062).ceil() as usize).max(16);
        let er_cap = ((sr * 0.042).ceil() as usize).max(32);

        let er_taps_l = ER_TAPS_MS_L.map(|ms| ((ms * 0.001 * sr).round() as usize).max(1));
        let er_taps_r = ER_TAPS_MS_R.map(|ms| ((ms * 0.001 * sr).round() as usize).max(1));

        let diff_l = [113, 179];
        let diff_r = [131, 197];

        let mut fdn_base_delays = [0.0_f32; 8];
        let fdn_lines = std::array::from_fn(|i| {
            let base = sc(FDN_BASE_DELAYS_48K[i]);
            fdn_base_delays[i] = base as f32;
            DelayLine::new(base + 12)
        });
        let lfo_phases = std::array::from_fn(|i| i as f32 / 8.0);
        let lfo_incs = LFO_RATES_HZ.map(|hz| hz / sr);
        // Scale fractional excursion cleanly with sample rate (~±1.8 samples at 48 kHz)
        let lfo_excursion = (1.8 * sr / 48_000.0).clamp(0.6, 3.0);

        Self {
            sample_rate: sr,
            pre_delay_l: DelayLine::new(pre_cap),
            pre_delay_r: DelayLine::new(pre_cap),
            er_line_l: DelayLine::new(er_cap),
            er_line_r: DelayLine::new(er_cap),
            er_lp_l: OnePoleLp::new(sample_rate, 7500.0),
            er_lp_r: OnePoleLp::new(sample_rate, 7500.0),
            er_taps_l,
            er_taps_r,
            diffusers_l: diff_l.map(|t| AllpassFilter::new(sc(t), 0.52)),
            diffusers_r: diff_r.map(|t| AllpassFilter::new(sc(t), 0.52)),
            fdn_lines,
            fdn_base_delays,
            fdn_damping_lp: std::array::from_fn(|_| OnePoleLp::new(sample_rate, 6000.0)),
            fdn_damping_hp: std::array::from_fn(|_| OnePoleHp::new(sample_rate, 150.0)),
            lfo_phases,
            lfo_incs,
            lfo_excursion,
            wet_hp_l: OnePoleHp::new(sample_rate, 120.0),
            wet_hp_r: OnePoleHp::new(sample_rate, 120.0),
            last_room: -1.0,
            last_damp: -1.0,
            cached_fb_gains: [0.0; 8],
            cached_damp_a: 0.0,
            pre_delay: 1,
            next_delay: 1,
            blend: 1.0,
            mix: 0.0,
        }
    }

    pub fn clear(&mut self) {
        if self.last_room < 0.0 {
            return;
        }
        self.pre_delay_l.clear();
        self.pre_delay_r.clear();
        self.er_line_l.clear();
        self.er_line_r.clear();
        self.er_lp_l.clear();
        self.er_lp_r.clear();
        for d in &mut self.diffusers_l {
            d.clear();
        }
        for d in &mut self.diffusers_r {
            d.clear();
        }
        for line in &mut self.fdn_lines {
            line.clear();
        }
        for lp in &mut self.fdn_damping_lp {
            lp.clear();
        }
        for hp in &mut self.fdn_damping_hp {
            hp.clear();
        }
        for (i, p) in self.lfo_phases.iter_mut().enumerate() {
            *p = i as f32 / 8.0;
        }
        self.wet_hp_l.clear();
        self.wet_hp_r.clear();
        self.last_room = -1.0;
        self.last_damp = -1.0;
    }

    #[inline]
    pub fn process_stereo(&mut self, in_l: f32, in_r: f32, settings: ReverbSettings) -> (f32, f32) {
        if !settings.enabled || settings.mix <= 0.0001 {
            self.clear();
            return (in_l, in_r);
        }
        let target = settings.mix.clamp(0.0, 0.75);
        if self.last_room < 0.0 {
            self.mix = target;
        } else {
            self.mix += (target - self.mix) * (125.0 / self.sample_rate);
        }
        let (wet_l, wet_r) = self.process_wet_only(in_l, in_r, settings);
        let dry = 1.0 - self.mix * 0.30;
        (
            in_l * dry + wet_l * self.mix * 1.65,
            in_r * dry + wet_r * self.mix * 1.65,
        )
    }

    #[inline]
    fn process_wet_only(&mut self, in_l: f32, in_r: f32, settings: ReverbSettings) -> (f32, f32) {
        let room = settings.room_size.clamp(0.1, 0.94);
        let damp = settings.damping.clamp(0.0, 0.92);

        let delay_ms = if settings.pre_delay_ms > 0.0 {
            settings.pre_delay_ms.clamp(1.0, 60.0)
        } else {
            6.0 + room * 22.0
        };
        let delay = (delay_ms * 0.001 * self.sample_rate).round() as usize;
        if self.last_room < 0.0 {
            self.pre_delay = delay;
            self.next_delay = delay;
            self.blend = 1.0;
        } else if self.blend >= 1.0 && delay != self.pre_delay {
            self.next_delay = delay;
            self.blend = 0.0;
        }

        if (room - self.last_room).abs() > 1e-4 || (damp - self.last_damp).abs() > 1e-4 {
            self.last_room = room;
            self.last_damp = damp;
            let rt60 = 0.40 + room.powf(1.5) * 3.2;
            let damp_fc = 14_000.0 * (1.0 - damp).powf(1.6) + 1400.0;
            self.cached_damp_a = (-TAU * damp_fc / self.sample_rate).exp();
            for (i, fb) in self.cached_fb_gains.iter_mut().enumerate() {
                *fb = 10.0_f32
                    .powf(-3.0 * (self.fdn_base_delays[i] / self.sample_rate) / rt60)
                    .min(0.992);
            }
        }

        // Crossfade fixed taps instead of pitch-shifting sustained notes during edits.
        self.pre_delay_l.push(in_l);
        self.pre_delay_r.push(in_r);
        let mut pre_l = self.pre_delay_l.read_int(self.pre_delay);
        let mut pre_r = self.pre_delay_r.read_int(self.pre_delay);
        if self.blend < 1.0 {
            pre_l += self.blend * (self.pre_delay_l.read_int(self.next_delay) - pre_l);
            pre_r += self.blend * (self.pre_delay_r.read_int(self.next_delay) - pre_r);
            self.blend += 1.0 / (0.015 * self.sample_rate);
            if self.blend >= 1.0 {
                self.pre_delay = self.next_delay;
            }
        }

        // Early reflections (7..36 ms) with 7.5 kHz air-absorption LPF for natural acoustic bloom.
        let er_in_l = self.er_lp_l.process(pre_l * 0.8 + pre_r * 0.2);
        let er_in_r = self.er_lp_r.process(pre_r * 0.8 + pre_l * 0.2);
        self.er_line_l.push(er_in_l);
        self.er_line_r.push(er_in_r);

        let mut er_l = 0.0_f32;
        let mut er_r = 0.0_f32;
        for (i, &gain) in ER_GAINS.iter().enumerate() {
            let tap_l = self.er_line_l.read_int(self.er_taps_l[i]) * gain;
            let tap_r = self.er_line_r.read_int(self.er_taps_r[i]) * gain;
            if i % 2 == 0 {
                er_l += tap_l * 0.8 + tap_r * 0.2;
                er_r += tap_r * 0.8 + tap_l * 0.2;
            } else {
                er_l += tap_r * 0.75 + tap_l * 0.25;
                er_r += tap_l * 0.75 + tap_r * 0.25;
            }
        }

        // 2-stage input diffusion before feeding the 8-channel tank
        let mut diff_l = pre_l * 0.45 + er_l * 0.55;
        let mut diff_r = pre_r * 0.45 + er_r * 0.55;
        for d in &mut self.diffusers_l {
            diff_l = d.process(diff_l);
        }
        for d in &mut self.diffusers_r {
            diff_r = d.process(diff_r);
        }

        // Per-line calibrated RT60 decay & sample-rate-calibrated HF air damping
        let damp_a = self.cached_damp_a;

        let mut tank_out = [0.0_f32; 8];
        for (i, slot) in tank_out.iter_mut().enumerate() {
            let mut ph = self.lfo_phases[i] + self.lfo_incs[i];
            if ph >= 1.0 {
                ph -= 1.0;
            }
            self.lfo_phases[i] = ph;
            let mod_offset = (TAU * ph).sin() * self.lfo_excursion;
            let raw_del = self.fdn_lines[i].read_frac(self.fdn_base_delays[i] + mod_offset);
            let damped_hf = self.fdn_damping_lp[i].process_with(raw_del, damp_a);
            let damped = self.fdn_damping_hp[i].process(damped_hf);
            *slot = damped * self.cached_fb_gains[i];
        }

        let mut mixed = tank_out;
        hadamard8(&mut mixed);

        // Inject diffused stereo input across the 8 orthogonal FDN channels
        let mid = (diff_l + diff_r) * 0.35;
        let side = (diff_l - diff_r) * 0.25;
        for (i, line) in self.fdn_lines.iter_mut().enumerate() {
            let inject = if i % 2 == 0 { mid + side } else { mid - side };
            line.push(mixed[i] + inject * 0.22);
        }

        // Decorrelated stereo tap pattern across all 8 tank outputs
        let tail_l = (tank_out[0] + tank_out[2] + tank_out[4] + tank_out[6]
            - 0.35 * (tank_out[1] - tank_out[3] + tank_out[5] - tank_out[7]))
            * 0.16;
        let tail_r = (tank_out[1]
            + tank_out[3]
            + tank_out[5]
            + tank_out[7]
            + 0.35 * (tank_out[0] - tank_out[2] + tank_out[4] - tank_out[6]))
            * 0.16;

        let wet_l = self.wet_hp_l.process(tail_l + er_l * 0.34);
        let wet_r = self.wet_hp_r.process(tail_r + er_r * 0.34);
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
    fn manual_pre_delay_shifts_reflections_and_bypass_drops_old_tail() {
        let first = |ms| {
            let mut rev = StereoReverb::new(48000);
            let settings = ReverbSettings {
                enabled: true,
                pre_delay_ms: ms,
                ..Default::default()
            };
            let onset = (0..4096)
                .find(|&i| {
                    let x = if i == 0 { 1.0 } else { 0.0 };
                    rev.process_wet_only(x, x, settings).0.abs() > 1e-6
                })
                .unwrap();
            rev.process_stereo(0.0, 0.0, ReverbSettings::default());
            for _ in 0..6000 {
                assert_eq!(rev.process_stereo(0.0, 0.0, settings), (0.0, 0.0));
            }
            onset
        };
        assert_eq!(first(50.0) - first(10.0), 1920);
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
            ..Default::default()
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

    #[test]
    fn fdn_reverb_stays_stable_and_stereo_decorrelated_at_max_room() {
        let mut rev = StereoReverb::new(48_000);
        let hall = ReverbSettings {
            enabled: true,
            mix: 0.45,
            room_size: 0.94,
            damping: 0.15,
            ..Default::default()
        };
        let mut diff_energy = 0.0_f64;
        let mut total_energy = 0.0_f64;
        for i in 0..96_000 {
            let s = if i < 1200 {
                0.6 * (TAU * 440.0 * i as f32 / 48_000.0).sin()
            } else {
                0.0
            };
            let (wl, wr) = rev.process_wet_only(s, s, hall);
            assert!(wl.is_finite() && wr.is_finite());
            assert!(wl.abs() < 2.0 && wr.abs() < 2.0, "tail blew up: {wl}/{wr}");
            if i > 2000 {
                let d = (wl - wr) as f64;
                diff_energy += d * d;
                total_energy += (wl * wl + wr * wr) as f64;
            }
        }
        assert!(
            diff_energy > total_energy * 0.10,
            "expected natural stereo width in reverb tail: diff={diff_energy}, total={total_energy}"
        );
    }
}
