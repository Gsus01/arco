use std::sync::Arc;

use crate::audio::fx::compressor::{CompressorSettings, SoftCompressor};
use crate::audio::fx::eq::{EqSettings, ThreeBandEq};
use crate::audio::reverb::{ReverbSettings, StereoReverb};

/// Minimum wet mix level above which the reverb DSP runs.
pub const REVERB_ACTIVE_THRESHOLD: f32 = 0.0001;

/// Shared wet/dry reverb blend used identically by both the RT audio engine and offline export.
#[inline]
pub fn mix_wet_reverb(dry_l: f32, dry_r: f32, wet_l: f32, wet_r: f32, mix: f32) -> (f32, f32) {
    let wet = mix.clamp(0.0, 0.75);
    let dry_scale = 1.0 - wet * 0.30;
    let wet_scale = wet * 1.65;
    (
        dry_l * dry_scale + wet_l * wet_scale,
        dry_r * dry_scale + wet_r * wet_scale,
    )
}

/// Snapshot of the project's Global / Master FX parameters for a render pass.
#[derive(Debug, Clone, Copy, Default)]
pub struct MasterFxParams {
    pub bypass: bool,
    pub reverb: ReverbSettings,
    pub eq: EqSettings,
    pub compressor: CompressorSettings,
}

/// Render-ready track input shared by the real-time engine and the offline WAV mixdown.
#[derive(Debug, Clone)]
pub struct MixTrack {
    pub id: String,
    pub gain: f32,
    pub pan: f32,
    /// Constant-power pan gains precomputed from `pan` (avoids sin/cos per sample).
    pub pan_l: f32,
    pub pan_r: f32,
    pub muted: bool,
    pub solo: bool,
    pub offset_samples: i64,
    pub fx_bypass: bool,
    pub use_custom: bool,
    pub reverb: ReverbSettings,
    pub eq: EqSettings,
    pub compressor: CompressorSettings,
    pub samples: Arc<Vec<f32>>,
    /// Aligned raw samples for an RT transition into the denoised buffer.
    pub denoise_source: Option<Arc<Vec<f32>>>,
}

impl MixTrack {
    #[inline]
    pub fn is_audible(&self, any_solo: bool) -> bool {
        if any_solo { self.solo } else { !self.muted }
    }
}

struct TrackDspState {
    track_id: String,
    reverb: StereoReverb,
    eq: ThreeBandEq,
    comp: SoftCompressor,
    denoise_fade_start: Option<i64>,
    smooth_gain: f32,
    smooth_pan_l: f32,
    smooth_pan_r: f32,
    params_primed: bool,
}

/// Unified multi-track + master DSP chain.
///
/// Consumed by both the real-time output callback (`audio::engine::renderer`) and the
/// offline WAV exporter (`project::export`), guaranteeing bit-exact sonic parity.
/// Pre-allocates filter states in `sync_tracks`; `process_frame` performs zero heap allocations.
pub struct MixChain {
    sample_rate: u32,
    param_smooth_alpha: f32,
    reverb: StereoReverb,
    track_dsps: Vec<TrackDspState>,
    master_eq_l: ThreeBandEq,
    master_eq_r: ThreeBandEq,
    master_comp: SoftCompressor,
}

impl MixChain {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        // ~5 ms 1-pole smoothing eliminates fader/pan zipper noise during live mixing.
        let param_smooth_alpha = 1.0 - (-1.0 / (0.005 * sr)).exp();
        Self {
            sample_rate,
            param_smooth_alpha,
            reverb: StereoReverb::new(sample_rate),
            track_dsps: Vec::new(),
            master_eq_l: ThreeBandEq::new(sample_rate),
            master_eq_r: ThreeBandEq::new(sample_rate),
            master_comp: SoftCompressor::new(sample_rate),
        }
    }

    pub fn reset(&mut self) {
        self.reverb.clear();
        for d in &mut self.track_dsps {
            d.reverb.clear();
            d.eq.reset();
            d.comp.reset();
            d.denoise_fade_start = None;
            d.params_primed = false;
        }
        self.master_eq_l.reset();
        self.master_eq_r.reset();
        self.master_comp.reset();
    }

    /// Aligns `track_dsps` 1:1 with `tracks` while preserving existing filter states per track id
    /// so tweaking knobs never resets biquad memory or causes clicks.
    /// Fast path performs zero allocations when the track list ids/order are unchanged.
    pub fn sync_tracks(&mut self, tracks: &[MixTrack]) {
        if self.track_dsps.len() == tracks.len()
            && self
                .track_dsps
                .iter()
                .zip(tracks)
                .all(|(d, t)| d.track_id == t.id)
        {
            return;
        }
        let sr = self.sample_rate;
        let mut next = Vec::with_capacity(tracks.len());
        for tr in tracks {
            if let Some(pos) = self.track_dsps.iter().position(|d| d.track_id == tr.id) {
                next.push(self.track_dsps.swap_remove(pos));
            } else {
                next.push(TrackDspState {
                    track_id: tr.id.clone(),
                    reverb: StereoReverb::new(sr),
                    eq: ThreeBandEq::new(sr),
                    comp: SoftCompressor::new(sr),
                    denoise_fade_start: None,
                    smooth_gain: tr.gain,
                    smooth_pan_l: tr.pan_l,
                    smooth_pan_r: tr.pan_r,
                    params_primed: true,
                });
            }
        }
        self.track_dsps = next;
    }

    pub(crate) fn fade_in_denoised(
        &mut self,
        previous: &[MixTrack],
        tracks: &[MixTrack],
        pos: i64,
    ) {
        for (dsp, track) in self.track_dsps.iter_mut().zip(tracks) {
            let previous = previous.iter().find(|p| p.id == track.id);
            if previous.is_some_and(|p| Arc::ptr_eq(&p.samples, &track.samples)) {
                continue;
            }
            dsp.denoise_fade_start = track
                .denoise_source
                .as_ref()
                .filter(|raw| previous.is_some_and(|p| Arc::ptr_eq(raw, &p.samples)))
                .map(|_| pos);
        }
    }

    /// Returns true when any audible track or the global bus has active reverb that needs a decay tail.
    pub fn needs_reverb_tail(
        tracks: &[MixTrack],
        any_solo: bool,
        master_fx: &MasterFxParams,
    ) -> bool {
        let mut has_global_tracks = false;
        for tr in tracks {
            if !tr.is_audible(any_solo) {
                continue;
            }
            if !tr.fx_bypass && tr.use_custom {
                if tr.reverb.enabled && tr.reverb.mix > REVERB_ACTIVE_THRESHOLD {
                    return true;
                }
            } else if !tr.fx_bypass {
                has_global_tracks = true;
            }
        }
        has_global_tracks
            && !master_fx.bypass
            && master_fx.reverb.enabled
            && master_fx.reverb.mix > REVERB_ACTIVE_THRESHOLD
    }

    /// Renders one stereo frame at `pos` samples through per-track custom chains and the global bus.
    /// Returns unclamped `(left, right)` so the RT callback can sum the metronome and clamp, while
    /// offline export preserves full headroom for optional normalization.
    #[inline]
    #[allow(clippy::too_many_arguments)]
    pub fn process_frame(
        &mut self,
        pos: i64,
        tracks: &[MixTrack],
        any_solo: bool,
        master_fx: &MasterFxParams,
        selected_idx: Option<usize>,
        out_track_gr: &mut f32,
        out_master_gr: &mut f32,
    ) -> (f32, f32) {
        let mut global_l = 0.0_f32;
        let mut global_r = 0.0_f32;
        let mut direct_l = 0.0_f32;
        let mut direct_r = 0.0_f32;

        if pos >= 0 {
            for (i, tr) in tracks.iter().enumerate() {
                if !tr.is_audible(any_solo) {
                    continue;
                }
                let idx = pos - tr.offset_samples;
                let mut s = if idx >= 0 && (idx as usize) < tr.samples.len() {
                    tr.samples[idx as usize]
                } else {
                    0.0
                };
                let mut track_dsp = self.track_dsps.get_mut(i);
                if let Some(dsp) = &mut track_dsp
                    && let Some(start) = dsp.denoise_fade_start
                {
                    // Blend the aligned source before either FX path to avoid a click at the swap.
                    let fade_samples = i64::from(self.sample_rate / 100);
                    let elapsed = pos - start;
                    if (0..fade_samples).contains(&elapsed) {
                        if let Some(raw) = tr
                            .denoise_source
                            .as_ref()
                            .and_then(|raw| raw.get(idx as usize))
                        {
                            let mix = elapsed as f32 / fade_samples as f32;
                            s = raw + (s - raw) * mix;
                        }
                    } else {
                        dsp.denoise_fade_start = None;
                    }
                }

                let (gain, gl, gr) = if let Some(dsp) = &mut track_dsp {
                    if !dsp.params_primed {
                        dsp.smooth_gain = tr.gain;
                        dsp.smooth_pan_l = tr.pan_l;
                        dsp.smooth_pan_r = tr.pan_r;
                        dsp.params_primed = true;
                    } else {
                        let a = self.param_smooth_alpha;
                        if (dsp.smooth_gain - tr.gain).abs() > 1e-6 {
                            dsp.smooth_gain += (tr.gain - dsp.smooth_gain) * a;
                        } else {
                            dsp.smooth_gain = tr.gain;
                        }
                        if (dsp.smooth_pan_l - tr.pan_l).abs() > 1e-6 {
                            dsp.smooth_pan_l += (tr.pan_l - dsp.smooth_pan_l) * a;
                        } else {
                            dsp.smooth_pan_l = tr.pan_l;
                        }
                        if (dsp.smooth_pan_r - tr.pan_r).abs() > 1e-6 {
                            dsp.smooth_pan_r += (tr.pan_r - dsp.smooth_pan_r) * a;
                        } else {
                            dsp.smooth_pan_r = tr.pan_r;
                        }
                    }
                    (dsp.smooth_gain, dsp.smooth_pan_l, dsp.smooth_pan_r)
                } else {
                    (tr.gain, tr.pan_l, tr.pan_r)
                };

                if tr.fx_bypass {
                    // Track FX explicitly OFF -> 100% raw dry audio, bypasses global & custom FX
                    if s != 0.0 {
                        let g = s * gain;
                        direct_l += g * gl;
                        direct_r += g * gr;
                    }
                } else if tr.use_custom {
                    // Independent 4-module FX chain (denoise already applied to track samples)
                    if let Some(tr_dsp) = track_dsp {
                        if tr.eq.enabled {
                            s = tr_dsp.eq.process(s, tr.eq);
                        }
                        if tr.compressor.enabled {
                            s = tr_dsp.comp.process(s, tr.compressor);
                            if selected_idx == Some(i) {
                                *out_track_gr =
                                    out_track_gr.max(tr_dsp.comp.last_gain_reduction_db());
                            }
                        }
                        let g = s * gain;
                        let tl = g * gl;
                        let tr_val = g * gr;
                        if tr.reverb.enabled && tr.reverb.mix > REVERB_ACTIVE_THRESHOLD {
                            let (wl, wr) = tr_dsp.reverb.process_wet_only(tl, tr_val, tr.reverb);
                            let (ml, mr) = mix_wet_reverb(tl, tr_val, wl, wr, tr.reverb.mix);
                            direct_l += ml;
                            direct_r += mr;
                        } else {
                            direct_l += tl;
                            direct_r += tr_val;
                        }
                    }
                } else {
                    // Track feeds Global FX bus
                    if s != 0.0 {
                        let g = s * gain;
                        global_l += g * gl;
                        global_r += g * gr;
                    }
                }
            }
        }

        let (proc_global_l, proc_global_r) = if !master_fx.bypass {
            let (mut l, mut r) = (global_l, global_r);
            // Match per-track custom chain order: EQ -> Compressor -> Reverb (avoids pumping reverb tails).
            if master_fx.eq.enabled {
                l = self.master_eq_l.process(l, master_fx.eq);
                r = self.master_eq_r.process(r, master_fx.eq);
            }
            if master_fx.compressor.enabled {
                (l, r) = self.master_comp.process_stereo(l, r, master_fx.compressor);
                *out_master_gr = out_master_gr.max(self.master_comp.last_gain_reduction_db());
            }
            if master_fx.reverb.enabled && master_fx.reverb.mix > REVERB_ACTIVE_THRESHOLD {
                let (wl, wr) = self.reverb.process_wet_only(l, r, master_fx.reverb);
                (l, r) = mix_wet_reverb(l, r, wl, wr, master_fx.reverb.mix);
            }
            (l, r)
        } else {
            (global_l, global_r)
        };

        (proc_global_l + direct_l, proc_global_r + direct_r)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sync_tracks_preserves_filter_state_when_track_ids_unchanged() {
        let mut chain = MixChain::new(48_000);
        let samples = Arc::new(vec![0.4_f32; 512]);
        let mut tracks = vec![MixTrack {
            id: "tr-1".to_string(),
            gain: 0.8,
            pan: 0.0,
            pan_l: std::f32::consts::FRAC_1_SQRT_2,
            pan_r: std::f32::consts::FRAC_1_SQRT_2,
            muted: false,
            solo: false,
            offset_samples: 0,
            fx_bypass: false,
            use_custom: true,
            reverb: ReverbSettings {
                enabled: true,
                mix: 0.3,
                room_size: 0.6,
                damping: 0.5,
            },
            eq: EqSettings {
                enabled: true,
                low_db: 2.0,
                mid_db: 0.0,
                high_db: 0.0,
                deharsh: 0.0,
            },
            compressor: CompressorSettings::default(),
            samples,
            denoise_source: None,
        }];
        chain.sync_tracks(&tracks);

        let master_fx = MasterFxParams::default();
        let mut tr_gr = 0.0;
        let mut m_gr = 0.0;
        for pos in 0..256 {
            let _ =
                chain.process_frame(pos, &tracks, false, &master_fx, None, &mut tr_gr, &mut m_gr);
        }

        // Updating gain without changing track IDs keeps reverb/EQ memory intact (non-zero tail on silence)
        tracks[0].gain = 0.5;
        tracks[0].samples = Arc::new(vec![0.0_f32; 512]);
        chain.sync_tracks(&tracks);

        let mut tail = 0.0_f32;
        for pos in 256..400 {
            let (l, r) =
                chain.process_frame(pos, &tracks, false, &master_fx, None, &mut tr_gr, &mut m_gr);
            tail = tail.max(l.abs()).max(r.abs());
        }
        assert!(
            tail > 0.0005,
            "expected preserved reverb tail after fast-path sync, got {tail}"
        );
    }
}
