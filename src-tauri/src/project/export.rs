use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::audio::denoise::restore_audio;
use crate::audio::fx::chain::{MasterFxParams, MixChain, MixTrack};
use crate::audio::{PeakGuard, cubic_hermite};
use crate::error::{AppError, AppResult};
use crate::project::model::{
    ExportSummary, Project, Track, effective_denoise, project_master_fx, track_to_mix_track,
};
use crate::project::storage::{read_wav_mono, takes_dir, write_wav_i24_stereo};

/// Renders the full stereo mixdown through the unified `MixChain` (identical DSP path to the
/// real-time audio engine). Returns unclamped `(left, right)` buffers.
pub fn render_mixdown_buffers<F>(
    tracks: &[MixTrack],
    master_fx: &MasterFxParams,
    sample_rate: u32,
    on_progress: F,
) -> AppResult<(Vec<f32>, Vec<f32>)>
where
    F: Fn(f32, &str),
{
    let any_solo = tracks.iter().any(|t| t.solo);
    let max_end: usize = tracks
        .iter()
        .filter(|t| t.is_audible(any_solo))
        .map(|t| (t.samples.len() as i64 + t.offset_samples).max(0) as usize)
        .max()
        .unwrap_or(0);

    if max_end == 0 {
        return Err(AppError::Export(
            "No hay pistas activas con audio para exportar.".to_string(),
        ));
    }

    let has_tail = MixChain::needs_reverb_tail(tracks, any_solo, master_fx);
    let max_tail_samples = if has_tail {
        (sample_rate as f32 * 6.0) as usize
    } else {
        0
    };
    let min_tail_samples = if has_tail {
        (sample_rate as f32 * 1.0).min(max_tail_samples as f32) as usize
    } else {
        0
    };
    let max_total = max_end + max_tail_samples;

    let mut chain = MixChain::new(sample_rate);
    chain.sync_tracks(tracks);

    let mut left = Vec::with_capacity(max_end + min_tail_samples);
    let mut right = Vec::with_capacity(max_end + min_tail_samples);
    let mut track_gr = 0.0_f32;
    let mut master_gr = 0.0_f32;
    let est_total = max_end + (sample_rate as usize * 2).min(max_tail_samples);
    let step_notify = (est_total / 12).max(1);
    let mut quiet_run = 0usize;
    const QUIET_STOP_SAMPLES: usize = 4096;
    const QUIET_THRESH: f32 = 1.5e-5; // ~-96.5 dBFS (silent even in 16/24-bit WAV)

    for pos in 0..max_total {
        let (l, r) = chain.process_frame(
            pos as i64,
            tracks,
            any_solo,
            master_fx,
            None,
            &mut track_gr,
            &mut master_gr,
        );
        left.push(l);
        right.push(r);

        if pos >= max_end {
            if l.abs().max(r.abs()) < QUIET_THRESH {
                quiet_run += 1;
            } else {
                quiet_run = 0;
            }
            if pos >= max_end + min_tail_samples && quiet_run >= QUIET_STOP_SAMPLES {
                break;
            }
        }

        if pos > 0 && pos % step_notify == 0 {
            let frac = (pos as f32 / est_total.max(1) as f32).min(1.0);
            on_progress(0.55 + frac * 0.30, "Mezclando y aplicando efectos...");
        }
    }

    Ok((left, right))
}

/// Estimates 4x oversampled true peak using cubic Hermite interpolation to catch inter-sample
/// DAC / AAC encoder overshoots.
fn channel_true_peak(samples: &[f32]) -> f32 {
    let mut peak = 0.0_f32;
    let n = samples.len();
    for i in 0..n {
        let y1 = samples[i];
        peak = peak.max(y1.abs());
        if i + 1 < n {
            let y0 = if i > 0 { samples[i - 1] } else { y1 };
            let y2 = samples[i + 1];
            let y3 = if i + 2 < n { samples[i + 2] } else { y2 };
            for t in [0.25_f32, 0.50, 0.75] {
                peak = peak.max(cubic_hermite(y0, y1, y2, y3, t).abs());
            }
        }
    }
    peak
}

fn finalize_and_write_stereo_wav(
    output_path: &Path,
    left: &mut [f32],
    right: &mut [f32],
    sample_rate: u32,
    normalize: bool,
    has_tail: bool,
    tracks_included: usize,
) -> AppResult<ExportSummary> {
    let total_len = left.len();
    // Apply a smooth 15 ms cosine fade-out on exported WAVs so long reverb tails never end abruptly.
    let tail_fade = ((sample_rate as f32 * 0.015) as usize).min(total_len);
    if has_tail && tail_fade > 0 {
        let start = total_len - tail_fade;
        for i in 0..tail_fade {
            let g =
                0.5 * (1.0 + (std::f32::consts::PI * (i as f32 + 0.5) / tail_fade as f32).cos());
            left[start + i] *= g;
            right[start + i] *= g;
        }
    }
    let mut sample_peak = 0.0_f32;
    for (&l, &r) in left.iter().zip(right.iter()) {
        sample_peak = sample_peak.max(l.abs()).max(r.abs());
    }

    let mut final_peak = sample_peak;
    if normalize && sample_peak > 1e-6 {
        let true_peak = channel_true_peak(left).max(channel_true_peak(right));
        // Normalize to -1.0 dBTP (~0.89125) to preserve full DAC/AAC inter-sample headroom
        let target = 0.89125_f32;
        let scale = target / true_peak.max(sample_peak);
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            *l *= scale;
            *r *= scale;
        }
        final_peak = target;
    } else if sample_peak > PeakGuard::CEILING {
        let mut guard = PeakGuard::new(sample_rate);
        let mut new_peak = 0.0_f32;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            (*l, *r) = guard.process(*l, *r);
            new_peak = new_peak.max(l.abs()).max(r.abs());
        }
        final_peak = new_peak;
    }

    write_wav_i24_stereo(output_path, left, right, sample_rate)?;
    let peak_db = if final_peak > 1e-6 {
        20.0 * final_peak.log10()
    } else {
        -120.0
    };

    Ok(ExportSummary {
        output_path: output_path.to_string_lossy().to_string(),
        duration_secs: total_len as f64 / sample_rate as f64,
        peak_db,
        tracks_included,
    })
}

pub fn export_mixdown(
    project_dir: &Path,
    project: &Project,
    output_path: &Path,
    normalize: bool,
) -> AppResult<ExportSummary> {
    export_mixdown_with_progress(
        project_dir,
        project,
        output_path,
        normalize,
        &HashMap::new(),
        |_, _| {},
    )
}

/// `ready_buffers`: per take id, the take's audio already loaded and (when the take's
/// effective denoise is on) already denoised with the current settings — e.g. the buffers
/// the engine is playing. Takes not in the map are read from disk and processed here.
pub fn export_mixdown_with_progress<F>(
    project_dir: &Path,
    project: &Project,
    output_path: &Path,
    normalize: bool,
    ready_buffers: &HashMap<String, Arc<Vec<f32>>>,
    on_progress: F,
) -> AppResult<ExportSummary>
where
    F: Fn(f32, &str),
{
    on_progress(0.04, "Preparando pistas...");
    let any_solo = project.tracks.iter().any(|t| t.solo);
    let sr = project.sample_rate;

    // Collect audible tracks first so progress counts accurately
    let audible_tracks: Vec<(&Track, PathBuf)> = project
        .tracks
        .iter()
        .filter_map(|track| {
            let audible = if any_solo { track.solo } else { !track.muted };
            if !audible {
                return None;
            }
            let take_id = track.active_take_id.as_ref()?;
            let take = track.takes.iter().find(|t| &t.id == take_id)?;
            let wav_path = takes_dir(project_dir).join(&take.file_name);
            if wav_path.exists() {
                Some((track, wav_path))
            } else {
                None
            }
        })
        .collect();

    if audible_tracks.is_empty() {
        return Err(AppError::Export(
            "No hay pistas activas con audio para exportar.".to_string(),
        ));
    }

    let total_tracks = audible_tracks.len();
    let mut mix_tracks: Vec<MixTrack> = Vec::with_capacity(total_tracks);

    for (idx, (track, wav_path)) in audible_tracks.into_iter().enumerate() {
        let base_p = 0.08 + (idx as f32 / total_tracks as f32) * 0.42;
        let eff_denoise = effective_denoise(track, project);

        if eff_denoise.is_some() {
            on_progress(
                base_p,
                &format!(
                    "Reduciendo ruido en {} ({}/{})...",
                    track.name,
                    idx + 1,
                    total_tracks
                ),
            );
        } else {
            on_progress(
                base_p,
                &format!(
                    "Procesando {} ({}/{})...",
                    track.name,
                    idx + 1,
                    total_tracks
                ),
            );
        }

        let ready = track
            .active_take_id
            .as_ref()
            .and_then(|take_id| ready_buffers.get(take_id));

        let samples_arc = if let Some(buf) = ready {
            Arc::clone(buf)
        } else {
            let raw_samples = read_wav_mono(&wav_path, sr)?;
            let processed = if let Some(dn_settings) = eff_denoise {
                restore_audio(&raw_samples, sr, dn_settings)
            } else {
                raw_samples
            };
            Arc::new(processed)
        };

        mix_tracks.push(track_to_mix_track(track, sr, samples_arc, false));
    }

    on_progress(0.55, "Mezclando pistas...");
    let master_fx = project_master_fx(project);
    let has_tail = MixChain::needs_reverb_tail(&mix_tracks, any_solo, &master_fx);
    let (mut left, mut right) = render_mixdown_buffers(&mix_tracks, &master_fx, sr, &on_progress)?;

    on_progress(0.88, "Ajustando nivel final...");
    on_progress(0.94, "Guardando WAV de 24 bits...");
    let summary = finalize_and_write_stereo_wav(
        output_path,
        &mut left,
        &mut right,
        sr,
        normalize,
        has_tail,
        mix_tracks.len(),
    )?;

    on_progress(1.0, "Exportación completada");
    Ok(summary)
}

/// Renders a single track's active take through the exact same `MixChain` + restoration pipeline
/// as the master mixdown, aligned from `t = 0` (applying `track.offset_ms`), for individual
/// video stem export.
pub fn export_single_track_wav(
    project_dir: &Path,
    project: &Project,
    track: &Track,
    output_path: &Path,
    normalize: bool,
    ready_buffers: &HashMap<String, Arc<Vec<f32>>>,
) -> AppResult<ExportSummary> {
    let sr = project.sample_rate;
    let take_id = track.active_take_id.as_ref().ok_or_else(|| {
        AppError::Export(format!("La pista {} no tiene toma activa.", track.name))
    })?;
    let take = track
        .takes
        .iter()
        .find(|t| &t.id == take_id)
        .ok_or_else(|| AppError::Export(format!("Toma activa no encontrada en {}.", track.name)))?;

    let samples_arc = if let Some(buf) = ready_buffers.get(take_id) {
        Arc::clone(buf)
    } else {
        let wav_path = takes_dir(project_dir).join(&take.file_name);
        let raw_samples = read_wav_mono(&wav_path, sr)?;
        let processed = if let Some(dn_settings) = effective_denoise(track, project) {
            restore_audio(&raw_samples, sr, dn_settings)
        } else {
            raw_samples
        };
        Arc::new(processed)
    };

    let mut mix_track = track_to_mix_track(track, sr, samples_arc, false);
    mix_track.muted = false;
    mix_track.solo = false;
    let tracks = [mix_track];
    let master_fx = project_master_fx(project);
    let has_tail = MixChain::needs_reverb_tail(&tracks, false, &master_fx);
    let (mut left, mut right) = render_mixdown_buffers(&tracks, &master_fx, sr, |_, _| {})?;

    finalize_and_write_stereo_wav(
        output_path,
        &mut left,
        &mut right,
        sr,
        normalize,
        has_tail,
        1,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::model::{PROJECT_SAMPLE_RATE, Take, WAVEFORM_BUCKETS, default_project};
    use crate::project::storage::{compute_peaks, ensure_project_dir, write_wav_f32_mono};
    use std::fs;
    use uuid::Uuid;

    #[test]
    fn export_with_ready_buffers_matches_export_from_disk() {
        let dir = std::env::temp_dir().join(format!("arco_export_test_{}", Uuid::new_v4()));
        ensure_project_dir(&dir).unwrap();

        // Two takes: one through custom denoise + EQ, one dry on the global bus with reverb
        let mut project = default_project("Export test");
        project.tracks.truncate(2);
        project.reverb.enabled = true;
        let mut seed = 12345_u32;
        for (i, track) in project.tracks.iter_mut().enumerate() {
            let samples: Vec<f32> = (0..48_000 + i * 777)
                .map(|n| {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    let hiss = ((seed >> 16) as f32 / 65535.0 - 0.5) * 0.02;
                    hiss + 0.3 * (n as f32 * 0.0577 * (i + 1) as f32).sin()
                })
                .collect();
            let file_name = format!("take_{i}.wav");
            write_wav_f32_mono(
                &takes_dir(&dir).join(&file_name),
                &samples,
                PROJECT_SAMPLE_RATE,
            )
            .unwrap();
            let take_id = format!("take-{i}");
            track.takes.push(Take {
                id: take_id.clone(),
                name: format!("Toma {i}"),
                file_name,
                duration_secs: samples.len() as f64 / PROJECT_SAMPLE_RATE as f64,
                peaks: compute_peaks(&samples, WAVEFORM_BUCKETS),
                created_at: 0,
                video_file_name: None,
                video_start_offset_ms: 0.0,
                video_sync_offset_ms: 0.0,
                video_width: None,
                video_height: None,
                video_mirrored: false,
                peak_db: None,
                clipped_samples: 0,
            });
            track.active_take_id = Some(take_id);
        }
        project.tracks[0].fx.use_custom = true;
        project.tracks[0].fx.denoise.enabled = true;
        project.tracks[0].fx.eq.enabled = true;
        project.tracks[0].fx.eq.high_db = 2.0;

        // What the engine would hold in RAM: denoised take 0, raw take 1
        let mut ready = HashMap::new();
        let raw0 = read_wav_mono(&takes_dir(&dir).join("take_0.wav"), PROJECT_SAMPLE_RATE).unwrap();
        ready.insert(
            "take-0".to_string(),
            Arc::new(restore_audio(
                &raw0,
                PROJECT_SAMPLE_RATE,
                &project.tracks[0].fx.denoise,
            )),
        );
        ready.insert(
            "take-1".to_string(),
            Arc::new(
                read_wav_mono(&takes_dir(&dir).join("take_1.wav"), PROJECT_SAMPLE_RATE).unwrap(),
            ),
        );

        let out_disk = dir.join("disk.wav");
        let out_ready = dir.join("ready.wav");
        export_mixdown(&dir, &project, &out_disk, true).unwrap();
        export_mixdown_with_progress(&dir, &project, &out_ready, true, &ready, |_, _| {}).unwrap();
        assert_eq!(fs::read(&out_disk).unwrap(), fs::read(&out_ready).unwrap());

        let _ = fs::remove_dir_all(&dir);
    }

    fn build_parity_fixture() -> (Project, HashMap<String, Arc<Vec<f32>>>, Vec<MixTrack>) {
        let mut project = default_project("Parity test");
        project.reverb.enabled = true;
        project.reverb.mix = 0.25;
        project.reverb.room_size = 0.60;
        project.reverb.damping = 0.45;
        project.reverb.pre_delay_ms = 25.0;
        project.master_eq.enabled = true;
        project.master_eq.low_db = 1.5;
        project.master_eq.low_cut_hz = 95.0;
        project.master_eq.bell_db = -2.0;
        project.master_eq.deharsh = 0.6;
        project.master_compressor.input_db = 2.0;
        project.master_compressor.attack_ms = 25.0;
        project.master_compressor.release_ms = 190.0;
        project.master_eq.mid_db = -1.0;
        project.master_eq.high_db = 2.0;
        project.master_compressor.enabled = true;
        project.master_compressor.amount = 0.45;
        project.master_compressor.makeup_db = 0.5;

        // Track 0: Global FX bus with positive offset
        project.tracks[0].gain = 0.55;
        project.tracks[0].pan = -0.35;
        project.tracks[0].offset_ms = 12.0;

        // Track 1: Custom independent FX chain (EQ + Comp + Reverb) with negative offset
        project.tracks[1].gain = 0.50;
        project.tracks[1].pan = 0.45;
        project.tracks[1].offset_ms = -5.0;
        project.tracks[1].fx.use_custom = true;
        project.tracks[1].fx.eq.enabled = true;
        project.tracks[1].fx.eq.low_db = -2.0;
        project.tracks[1].fx.eq.high_db = 2.5;
        project.tracks[1].fx.compressor.enabled = true;
        project.tracks[1].fx.compressor.amount = 0.50;
        project.tracks[1].fx.reverb.enabled = true;
        project.tracks[1].fx.reverb.mix = 0.20;
        project.tracks[1].fx.reverb.room_size = 0.45;

        // Track 2: Bypassed dry direct bus
        project.tracks[2].gain = 0.35;
        project.tracks[2].pan = 0.1;
        project.tracks[2].fx.bypass = true;

        // Track 3: Muted track (loud signal that must not leak into mix)
        project.tracks[3].gain = 1.0;
        project.tracks[3].muted = true;

        let len = 8_000_usize; // ~167 ms musical burst
        let freqs = [440.0_f32, 554.37, 659.25, 880.0];
        let mut ready = HashMap::new();
        let mut mix_tracks = Vec::new();

        for (i, track) in project.tracks.iter_mut().enumerate() {
            let f = freqs[i];
            let samples: Vec<f32> = (0..len)
                .map(|n| {
                    let t = n as f32 / PROJECT_SAMPLE_RATE as f32;
                    let env = (1.0 - n as f32 / len as f32).powf(0.4);
                    0.22 * env * (std::f32::consts::TAU * f * t).sin()
                })
                .collect();
            let take_id = format!("parity-take-{i}");
            let arc = Arc::new(samples);
            track.takes.push(Take {
                id: take_id.clone(),
                name: format!("Toma {i}"),
                file_name: format!("parity_{i}.wav"),
                duration_secs: len as f64 / PROJECT_SAMPLE_RATE as f64,
                peaks: Vec::new(),
                created_at: 0,
                video_file_name: None,
                video_start_offset_ms: 0.0,
                video_sync_offset_ms: 0.0,
                video_width: None,
                video_height: None,
                video_mirrored: false,
                peak_db: None,
                clipped_samples: 0,
            });
            track.active_take_id = Some(take_id.clone());
            ready.insert(take_id, Arc::clone(&arc));
            mix_tracks.push(track_to_mix_track(track, PROJECT_SAMPLE_RATE, arc, false));
        }

        (project, ready, mix_tracks)
    }

    fn render_via_realtime_engine(
        project: &Project,
        mix_tracks: &[MixTrack],
        total_frames: usize,
    ) -> (Vec<f32>, Vec<f32>) {
        use crate::audio::engine::EngineShared;
        use crate::audio::engine::renderer::OutputRenderer;
        use crate::audio::engine::transport::{
            TransportMode, update_master_fx, update_transport_settings,
        };
        use std::sync::atomic::Ordering;

        let shared = Arc::new(EngineShared::new());
        update_transport_settings(&shared, project.bpm, project.beats_per_bar, 0, false, 0.0);
        update_master_fx(
            &shared,
            project.fx_bypass,
            project.reverb,
            project.master_eq,
            project.master_compressor,
        );
        shared.publish_tracks(mix_tracks.to_vec());
        shared
            .mode
            .store(TransportMode::Playing as u8, Ordering::Release);

        let mut renderer = OutputRenderer::new(Arc::clone(&shared), 2, PROJECT_SAMPLE_RATE);
        let mut rt_l = Vec::with_capacity(total_frames);
        let mut rt_r = Vec::with_capacity(total_frames);
        let block_frames = 256;
        let mut interleaved = vec![0.0_f32; block_frames * 2];

        let mut remaining = total_frames;
        while remaining > 0 {
            let frames = remaining.min(block_frames);
            let slice = &mut interleaved[..frames * 2];
            renderer.render(slice, |s| s);
            for frame in slice.as_chunks::<2>().0 {
                rt_l.push(frame[0]);
                rt_r.push(frame[1]);
            }
            remaining -= frames;
        }
        (rt_l, rt_r)
    }

    #[test]
    fn realtime_renderer_and_offline_export_have_exact_sonic_parity() {
        let dir = std::env::temp_dir().join(format!("arco_parity_test_{}", Uuid::new_v4()));
        ensure_project_dir(&dir).unwrap();

        let (project, ready, mix_tracks) = build_parity_fixture();
        for track in &project.tracks {
            let take = &track.takes[0];
            let samples = ready.get(&take.id).unwrap();
            write_wav_f32_mono(
                &takes_dir(&dir).join(&take.file_name),
                samples,
                PROJECT_SAMPLE_RATE,
            )
            .unwrap();
        }

        let master_fx = project_master_fx(&project);
        let (exp_l, exp_r) =
            render_mixdown_buffers(&mix_tracks, &master_fx, PROJECT_SAMPLE_RATE, |_, _| {})
                .unwrap();

        // Confirm signal stays unclipped and reverb tail is genuinely active
        let peak = exp_l
            .iter()
            .chain(exp_r.iter())
            .fold(0.0_f32, |m, &s| m.max(s.abs()));
        assert!(peak > 0.05 && peak < 0.99, "unexpected peak={peak}");
        let tail_peak = exp_l[10_000..30_000]
            .iter()
            .fold(0.0_f32, |m, &s| m.max(s.abs()));
        assert!(tail_peak > 0.001, "expected audible reverb tail");

        let (rt_l, rt_r) = render_via_realtime_engine(&project, &mix_tracks, exp_l.len());

        // Exact sample-for-sample parity between RT engine callback and offline mixdown DSP
        for i in 0..exp_l.len() {
            assert!(
                (rt_l[i] - exp_l[i]).abs() < 1e-6,
                "L mismatch at frame {i}: rt={}, exp={}",
                rt_l[i],
                exp_l[i]
            );
            assert!(
                (rt_r[i] - exp_r[i]).abs() < 1e-6,
                "R mismatch at frame {i}: rt={}, exp={}",
                rt_r[i],
                exp_r[i]
            );
        }

        // Also verify full 24-bit WAV export (normalize=false) matches RT output within 24-bit quantization
        let out_wav = dir.join("parity.wav");
        export_mixdown_with_progress(&dir, &project, &out_wav, false, &ready, |_, _| {}).unwrap();
        let mut reader = hound::WavReader::open(&out_wav).unwrap();
        let wav_samples: Vec<f32> = reader
            .samples::<i32>()
            .map(|s| s.unwrap() as f32 / 8_388_607.0)
            .collect();
        assert_eq!(wav_samples.len(), rt_l.len() * 2);
        for (i, frame) in wav_samples.as_chunks::<2>().0.iter().enumerate() {
            assert!(
                (frame[0] - rt_l[i]).abs() < 2e-5,
                "WAV L diverged at {i}: wav={}, rt={}",
                frame[0],
                rt_l[i]
            );
            assert!(
                (frame[1] - rt_r[i]).abs() < 2e-5,
                "WAV R diverged at {i}: wav={}, rt={}",
                frame[1],
                rt_r[i]
            );
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn realtime_and_export_match_under_solo_and_master_bypass() {
        let (mut project, ready, _) = build_parity_fixture();
        project.tracks[1].solo = true;
        project.fx_bypass = true;

        let mix_tracks: Vec<MixTrack> = project
            .tracks
            .iter()
            .map(|t| {
                let take_id = t.active_take_id.as_ref().unwrap();
                track_to_mix_track(t, PROJECT_SAMPLE_RATE, Arc::clone(&ready[take_id]), false)
            })
            .collect();
        let master_fx = project_master_fx(&project);

        let (exp_l, exp_r) =
            render_mixdown_buffers(&mix_tracks, &master_fx, PROJECT_SAMPLE_RATE, |_, _| {})
                .unwrap();
        let (rt_l, rt_r) = render_via_realtime_engine(&project, &mix_tracks, exp_l.len());

        for i in 0..exp_l.len() {
            assert_eq!(rt_l[i].to_bits(), exp_l[i].to_bits());
            assert_eq!(rt_r[i].to_bits(), exp_r[i].to_bits());
        }
    }
}
