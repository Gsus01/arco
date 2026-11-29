use cpal::traits::DeviceTrait;
use cpal::{FromSample, I24, Sample, SampleFormat};
use std::sync::Arc;
use std::sync::atomic::Ordering;

use super::transport::{TransportMode, transition_mode};
use super::{EngineShared, LoadedTrack};
use crate::audio::fx::chain::{MasterFxParams, MixChain};
use crate::error::{AppError, AppResult};
use crate::metronome::{MetronomeParams, sample_at};
use crate::project::PROJECT_SAMPLE_RATE;

#[allow(clippy::too_many_arguments)]
fn render_stereo_frame(
    shared: &EngineShared,
    tracks: &[LoadedTrack],
    dsp: &mut MixChain,
    selected_idx: Option<usize>,
    mode: &mut TransportMode,
    playhead: &mut i64,
    preview_playhead: &mut i64,
    pre_delay_rem: &mut i64,
    metro_enabled: bool,
    metro_params: &MetronomeParams,
    any_solo: bool,
    master_fx: &MasterFxParams,
    out_track_gr: &mut f32,
    out_master_gr: &mut f32,
) -> (f32, f32) {
    match *mode {
        TransportMode::Stopped => (0.0, 0.0),
        TransportMode::MetronomePreview => {
            let click = sample_at(*preview_playhead, metro_params);
            *preview_playhead += 1;
            (click, click)
        }
        TransportMode::PreDelay => {
            if *pre_delay_rem > 0 {
                *pre_delay_rem -= 1;
                (0.0, 0.0)
            } else {
                if *playhead < 0 {
                    transition_mode(
                        shared,
                        mode,
                        TransportMode::PreDelay,
                        TransportMode::CountingIn,
                    );
                } else {
                    transition_mode(
                        shared,
                        mode,
                        TransportMode::PreDelay,
                        TransportMode::Recording,
                    );
                }
                (0.0, 0.0)
            }
        }
        TransportMode::CountingIn => {
            let click = sample_at(*playhead, metro_params);
            *playhead += 1;
            if *playhead >= 0 {
                transition_mode(
                    shared,
                    mode,
                    TransportMode::CountingIn,
                    TransportMode::Recording,
                );
            }
            (click, click)
        }
        TransportMode::Playing | TransportMode::Recording => {
            let pos = *playhead;
            let (mut out_l, mut out_r) = dsp.process_frame(
                pos,
                tracks,
                any_solo,
                master_fx,
                selected_idx,
                out_track_gr,
                out_master_gr,
            );

            if metro_enabled {
                let click = sample_at(pos, metro_params);
                out_l += click;
                out_r += click;
            }

            *playhead += 1;
            (out_l.clamp(-1.0, 1.0), out_r.clamp(-1.0, 1.0))
        }
    }
}

/// State owned by the real-time output callback. Shared by every output sample format
/// so the render logic exists exactly once.
pub(crate) struct OutputRenderer {
    shared: Arc<EngineShared>,
    out_ch: usize,
    step_ratio: f64,
    cached_version: u64,
    cached_sel_version: u64,
    cached_tracks: Arc<Vec<LoadedTrack>>,
    cached_selected_id: Option<String>,
    cached_selected_idx: Option<usize>,
    dsp: MixChain,
    was_rendering_audio: bool,
    frac_accum: f64,
    last_l: f32,
    last_r: f32,
}

impl OutputRenderer {
    pub(crate) fn new(shared: Arc<EngineShared>, out_ch: usize, out_sr: u32) -> Self {
        Self {
            shared,
            out_ch: out_ch.max(1),
            step_ratio: PROJECT_SAMPLE_RATE as f64 / out_sr.max(1) as f64,
            cached_version: u64::MAX,
            cached_sel_version: u64::MAX,
            cached_tracks: Arc::new(Vec::new()),
            cached_selected_id: None,
            cached_selected_idx: None,
            dsp: MixChain::new(PROJECT_SAMPLE_RATE),
            was_rendering_audio: false,
            frac_accum: 0.0,
            last_l: 0.0,
            last_r: 0.0,
        }
    }

    pub(crate) fn render<T: Copy>(&mut self, data: &mut [T], to_sample: impl Fn(f32) -> T) {
        let Self {
            shared,
            out_ch,
            step_ratio,
            cached_version,
            cached_sel_version,
            cached_tracks,
            cached_selected_id,
            cached_selected_idx,
            dsp,
            was_rendering_audio,
            frac_accum,
            last_l,
            last_r,
        } = self;
        let shared: &EngineShared = shared;
        let out_ch = *out_ch;
        let step_ratio = *step_ratio;

        let reset = shared.reverb_reset.swap(false, Ordering::AcqRel);
        if reset {
            dsp.reset();
        }

        let mut sel_dirty = false;
        let mut mode = TransportMode::from_u8(shared.mode.load(Ordering::Acquire));
        let rendering_audio = matches!(mode, TransportMode::Playing | TransportMode::Recording);
        let v = shared.tracks_version.load(Ordering::Acquire);
        if v != *cached_version
            && let Ok(guard) = shared.tracks.try_lock()
        {
            let tracks = Arc::clone(&guard);
            drop(guard);
            dsp.sync_tracks(&tracks);
            if *was_rendering_audio && rendering_audio && !reset {
                dsp.fade_in_denoised(
                    cached_tracks,
                    &tracks,
                    shared.playhead.load(Ordering::Acquire),
                );
            }
            *cached_tracks = tracks;
            *cached_version = v;
            sel_dirty = true;
        }
        *was_rendering_audio = rendering_audio;
        let sv = shared.selected_track_version.load(Ordering::Acquire);
        if sv != *cached_sel_version
            && let Ok(guard) = shared.selected_track_id.try_lock()
        {
            *cached_selected_id = guard.clone();
            *cached_sel_version = sv;
            sel_dirty = true;
        }
        if sel_dirty {
            *cached_selected_idx = cached_selected_id
                .as_deref()
                .and_then(|id| cached_tracks.iter().position(|t| t.id == id));
        }

        if mode == TransportMode::Stopped {
            data.fill(to_sample(0.0));
            shared.output_peak_l_bits.store(0, Ordering::Relaxed);
            shared.output_peak_r_bits.store(0, Ordering::Relaxed);
            shared.track_gr_bits.store(0, Ordering::Relaxed);
            shared.master_gr_bits.store(0, Ordering::Relaxed);
            return;
        }

        let playhead_start = shared.playhead.load(Ordering::Acquire);
        let preview_start = shared.preview_playhead.load(Ordering::Acquire);
        let pre_delay_start = shared.pre_delay_remaining_samples.load(Ordering::Acquire);
        let mut playhead = playhead_start;
        let mut preview_playhead = preview_start;
        let mut pre_delay_rem = pre_delay_start;
        let metro_enabled = shared.metronome_enabled.load(Ordering::Relaxed);
        let metro_params = shared.metronome_params();
        let master_fx = shared.master_fx_params();
        let tracks: &[LoadedTrack] = cached_tracks;
        let selected_idx = *cached_selected_idx;
        let any_solo = tracks.iter().any(|t| t.solo);
        let identity_rate = (step_ratio - 1.0).abs() < 1e-6;

        let mut peak_l = 0.0_f32;
        let mut peak_r = 0.0_f32;
        let mut track_gr = 0.0_f32;
        let mut master_gr = 0.0_f32;

        for frame in data.chunks_exact_mut(out_ch) {
            let (l, r) = if identity_rate {
                render_stereo_frame(
                    shared,
                    tracks,
                    dsp,
                    selected_idx,
                    &mut mode,
                    &mut playhead,
                    &mut preview_playhead,
                    &mut pre_delay_rem,
                    metro_enabled,
                    &metro_params,
                    any_solo,
                    &master_fx,
                    &mut track_gr,
                    &mut master_gr,
                )
            } else {
                *frac_accum += step_ratio;
                while *frac_accum >= 1.0 {
                    let (nl, nr) = render_stereo_frame(
                        shared,
                        tracks,
                        dsp,
                        selected_idx,
                        &mut mode,
                        &mut playhead,
                        &mut preview_playhead,
                        &mut pre_delay_rem,
                        metro_enabled,
                        &metro_params,
                        any_solo,
                        &master_fx,
                        &mut track_gr,
                        &mut master_gr,
                    );
                    *last_l = nl;
                    *last_r = nr;
                    *frac_accum -= 1.0;
                }
                (*last_l, *last_r)
            };

            peak_l = peak_l.max(l.abs());
            peak_r = peak_r.max(r.abs());

            if out_ch == 1 {
                frame[0] = to_sample((l + r) * 0.5);
            } else {
                frame[0] = to_sample(l);
                frame[1] = to_sample(r);
                for extra in frame.iter_mut().skip(2) {
                    *extra = to_sample(0.0);
                }
            }
        }

        // Publish the advanced positions only if no control thread (seek, stop, start of a
        // recording) wrote a new value while this buffer was rendering.
        let _ = shared.playhead.compare_exchange(
            playhead_start,
            playhead,
            Ordering::AcqRel,
            Ordering::Relaxed,
        );
        let _ = shared.preview_playhead.compare_exchange(
            preview_start,
            preview_playhead,
            Ordering::AcqRel,
            Ordering::Relaxed,
        );
        let _ = shared.pre_delay_remaining_samples.compare_exchange(
            pre_delay_start,
            pre_delay_rem,
            Ordering::AcqRel,
            Ordering::Relaxed,
        );
        shared
            .output_peak_l_bits
            .store(peak_l.to_bits(), Ordering::Relaxed);
        shared
            .output_peak_r_bits
            .store(peak_r.to_bits(), Ordering::Relaxed);
        shared
            .track_gr_bits
            .store(track_gr.to_bits(), Ordering::Relaxed);
        shared
            .master_gr_bits
            .store(master_gr.to_bits(), Ordering::Relaxed);
    }
}

fn build_output_stream_typed<T>(
    device: &cpal::Device,
    stream_cfg: cpal::StreamConfig,
    mut renderer: OutputRenderer,
    shared: Arc<EngineShared>,
) -> AppResult<cpal::Stream>
where
    T: cpal::SizedSample + FromSample<f32>,
{
    let stream = device
        .build_output_stream(
            stream_cfg,
            move |data: &mut [T], _| {
                renderer.render(data, |s| <T as Sample>::from_sample(s.clamp(-1.0, 1.0)))
            },
            move |err| super::report_stream_error(&shared, "Output", &err),
            None,
        )
        .map_err(|e| AppError::Audio(e.to_string()))?;
    Ok(stream)
}

pub(crate) fn build_output_stream(
    device: &cpal::Device,
    shared: Arc<EngineShared>,
) -> AppResult<cpal::Stream> {
    let cfg = device
        .default_output_config()
        .map_err(|e| AppError::Audio(e.to_string()))?;
    let out_sr = cfg.sample_rate();
    let out_ch = cfg.channels() as usize;
    let fmt = cfg.sample_format();
    let stream_cfg: cpal::StreamConfig = cfg.into();
    let renderer = OutputRenderer::new(Arc::clone(&shared), out_ch, out_sr);

    match fmt {
        SampleFormat::F32 => build_output_stream_typed::<f32>(device, stream_cfg, renderer, shared),
        SampleFormat::I32 => build_output_stream_typed::<i32>(device, stream_cfg, renderer, shared),
        SampleFormat::I24 => build_output_stream_typed::<I24>(device, stream_cfg, renderer, shared),
        SampleFormat::I16 => build_output_stream_typed::<i16>(device, stream_cfg, renderer, shared),
        unsupported => Err(AppError::Audio(format!(
            "Formato de salida no soportado: {unsupported:?}"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::fx::compressor::CompressorSettings;
    use crate::audio::fx::eq::EqSettings;
    use crate::audio::reverb::ReverbSettings;

    fn tone_track(id: &str, len: usize) -> LoadedTrack {
        let (pan_l, pan_r) = crate::project::pan_gains(0.0);
        LoadedTrack {
            id: id.to_string(),
            gain: 1.0,
            pan: 0.0,
            pan_l,
            pan_r,
            muted: false,
            solo: false,
            offset_samples: 0,
            fx_bypass: true,
            use_custom: false,
            reverb: ReverbSettings::default(),
            eq: EqSettings::default(),
            compressor: CompressorSettings::default(),
            samples: Arc::new(vec![0.5; len]),
            denoise_source: None,
        }
    }

    #[test]
    fn renderer_fades_from_raw_to_denoised_without_resetting_playhead() {
        let shared = Arc::new(EngineShared::new());
        let raw = tone_track("a", 48_000);
        *shared.tracks.lock().unwrap() = Arc::new(vec![raw.clone()]);
        shared.tracks_version.fetch_add(1, Ordering::Release);
        shared.metronome_enabled.store(false, Ordering::Relaxed);
        shared
            .mode
            .store(TransportMode::Playing as u8, Ordering::Release);

        let mut renderer = OutputRenderer::new(Arc::clone(&shared), 1, PROJECT_SAMPLE_RATE);
        let mut output = vec![0.0; PROJECT_SAMPLE_RATE as usize / 100 + 1];
        renderer.render(&mut output, |sample| sample);
        let raw_level = output[0];
        let frames = output.len() as i64;

        let clean = LoadedTrack {
            samples: Arc::new(vec![0.0; raw.samples.len()]),
            denoise_source: Some(Arc::clone(&raw.samples)),
            ..raw
        };
        *shared.tracks.lock().unwrap() = Arc::new(vec![clean]);
        shared.tracks_version.fetch_add(1, Ordering::Release);
        renderer.render(&mut output, |sample| sample);

        assert_eq!(output[0], raw_level);
        assert_eq!(output[output.len() / 2], raw_level * 0.5);
        assert_eq!(output[output.len() - 1], 0.0);
        assert_eq!(shared.playhead.load(Ordering::Acquire), frames * 2);
    }

    #[test]
    fn renderer_plays_tracks_for_f32_and_i16_and_advances_playhead() {
        let shared = Arc::new(EngineShared::new());
        *shared.tracks.lock().unwrap() = Arc::new(vec![tone_track("a", 48_000)]);
        shared.tracks_version.fetch_add(1, Ordering::Release);
        shared.metronome_enabled.store(false, Ordering::Relaxed);
        shared
            .mode
            .store(TransportMode::Playing as u8, Ordering::Release);

        let mut r = OutputRenderer::new(Arc::clone(&shared), 2, PROJECT_SAMPLE_RATE);
        let mut buf = vec![0.0_f32; 512];
        r.render(&mut buf, |s| s);
        assert_eq!(shared.playhead.load(Ordering::Acquire), 256);
        let expected = 0.5 * crate::project::pan_gains(0.0).0;
        assert!(buf.iter().all(|&s| (s - expected).abs() < 1e-6));

        let mut buf16 = vec![0_i16; 512];
        r.render(&mut buf16, |s| {
            (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16
        });
        assert_eq!(shared.playhead.load(Ordering::Acquire), 512);
        assert!(
            buf16
                .iter()
                .all(|&s| s == (expected * i16::MAX as f32) as i16)
        );

        // Stopped => silence and the playhead stays put.
        shared
            .mode
            .store(TransportMode::Stopped as u8, Ordering::Release);
        r.render(&mut buf, |s| s);
        assert!(buf.iter().all(|&s| s == 0.0));
        assert_eq!(shared.playhead.load(Ordering::Acquire), 512);
    }

    #[test]
    fn sample_format_conversions_roundtrip_for_cpal_formats() {
        for &x in &[-0.75_f32, 0.0, 0.5] {
            let s32 = i32::from_sample(x);
            let s24 = I24::from_sample(x);
            let s16 = i16::from_sample(x);
            let u16s = u16::from_sample(x);
            assert!((f32::from_sample(s32) - x).abs() < 1e-5);
            assert!((f32::from_sample(s24) - x).abs() < 1e-5);
            assert!((f32::from_sample(s16) - x).abs() < 1e-3);
            assert!((f32::from_sample(u16s) - x).abs() < 1e-3);
        }
    }
}
