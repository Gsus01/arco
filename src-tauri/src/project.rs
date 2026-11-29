use anyhow::{Context, Result};
use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

use crate::audio::denoise::{denoise_audio, DenoiseSettings};
use crate::audio::fx::compressor::{CompressorSettings, SoftCompressor};
use crate::audio::fx::eq::{EqSettings, ThreeBandEq};
use crate::audio::fx::TrackFxConfig;
use crate::audio::resample_linear;
use crate::audio::reverb::{ReverbSettings, StereoReverb};

pub const PROJECT_SAMPLE_RATE: u32 = 48_000;
pub const WAVEFORM_BUCKETS: usize = 600;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Take {
    pub id: String,
    pub name: String,
    pub file_name: String,
    pub duration_secs: f64,
    pub peaks: Vec<f32>,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub name: String,
    pub gain: f32,
    /// Stereo pan from -1.0 (left) to +1.0 (right).
    pub pan: f32,
    pub muted: bool,
    pub solo: bool,
    /// Non-destructive per-track fine timing nudge in milliseconds.
    pub offset_ms: f32,
    #[serde(default)]
    pub fx: TrackFxConfig,
    pub takes: Vec<Take>,
    pub active_take_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub version: u32,
    pub name: String,
    pub bpm: f32,
    pub beats_per_bar: u8,
    pub beat_unit: u8,
    pub sample_rate: u32,
    pub latency_compensation_ms: f32,
    pub count_in_bars: u8,
    pub pre_delay_secs: u8,
    pub metronome_enabled: bool,
    pub metronome_volume: f32,
    #[serde(default)]
    pub fx_bypass: bool,
    #[serde(default)]
    pub reverb: ReverbSettings,
    #[serde(default)]
    pub denoise: DenoiseSettings,
    #[serde(default)]
    pub master_eq: EqSettings,
    #[serde(default)]
    pub master_compressor: CompressorSettings,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSummary {
    pub output_path: String,
    pub duration_secs: f64,
    pub peak_db: f32,
    pub tracks_included: usize,
}

pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn default_projects_root() -> PathBuf {
    dirs::document_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("ArcoProjects")
}

pub fn default_project(name: &str) -> Project {
    let default_pans = [-0.25_f32, 0.25, -0.45, 0.45];
    let tracks = (1..=4)
        .map(|i| Track {
            id: Uuid::new_v4().to_string(),
            name: format!("Violín {i}"),
            gain: 0.85,
            pan: default_pans[i - 1],
            muted: false,
            solo: false,
            offset_ms: 0.0,
            fx: TrackFxConfig::default(),
            takes: Vec::new(),
            active_take_id: None,
        })
        .collect();

    Project {
        version: 1,
        name: name.to_string(),
        bpm: 100.0,
        beats_per_bar: 4,
        beat_unit: 4,
        sample_rate: PROJECT_SAMPLE_RATE,
        latency_compensation_ms: 25.0,
        count_in_bars: 1,
        pre_delay_secs: 2,
        metronome_enabled: true,
        metronome_volume: 0.7,
        fx_bypass: false,
        reverb: ReverbSettings::default(),
        denoise: DenoiseSettings::default(),
        master_eq: EqSettings::default(),
        master_compressor: CompressorSettings::default(),
        tracks,
    }
}

pub fn project_json_path(dir: &Path) -> PathBuf {
    dir.join("project.json")
}

pub fn takes_dir(dir: &Path) -> PathBuf {
    dir.join("takes")
}

pub fn ensure_project_dir(dir: &Path) -> Result<()> {
    fs::create_dir_all(takes_dir(dir)).with_context(|| {
        format!(
            "No se pudo crear la carpeta del proyecto: {}",
            dir.display()
        )
    })?;
    Ok(())
}

pub fn save_project(dir: &Path, project: &Project) -> Result<()> {
    ensure_project_dir(dir)?;
    let path = project_json_path(dir);
    let tmp = dir.join("project.json.tmp");
    let json = serde_json::to_string_pretty(project)?;
    fs::write(&tmp, json)?;
    fs::rename(&tmp, &path).or_else(|_| {
        // On Windows, rename fails if target exists in some cases; fall back to direct overwrite.
        let _ = fs::remove_file(&path);
        fs::rename(&tmp, &path)
    })?;
    Ok(())
}

pub fn load_project(dir: &Path) -> Result<Project> {
    let path = project_json_path(dir);
    let raw = fs::read_to_string(&path)
        .with_context(|| format!("No se encontró project.json en {}", dir.display()))?;
    let mut project: Project = serde_json::from_str(&raw)?;
    if project.sample_rate == 0 {
        project.sample_rate = PROJECT_SAMPLE_RATE;
    }

    // Backfill peaks if missing on any take whose WAV exists on disk.
    for track in &mut project.tracks {
        for take in &mut track.takes {
            if take.peaks.is_empty() {
                let wav_path = takes_dir(dir).join(&take.file_name);
                if wav_path.exists() {
                    if let Ok(samples) = read_wav_mono(&wav_path, project.sample_rate) {
                        take.duration_secs = samples.len() as f64 / project.sample_rate as f64;
                        take.peaks = compute_peaks(&samples, WAVEFORM_BUCKETS);
                    }
                }
            }
        }
    }
    Ok(project)
}

pub fn compute_peaks(samples: &[f32], buckets: usize) -> Vec<f32> {
    if samples.is_empty() || buckets == 0 {
        return Vec::new();
    }
    let count = buckets.min(samples.len());
    let mut peaks = Vec::with_capacity(count);
    for i in 0..count {
        let start = (i * samples.len()) / count;
        let end = (((i + 1) * samples.len()) / count)
            .max(start + 1)
            .min(samples.len());
        let mut peak = 0.0_f32;
        for &s in &samples[start..end] {
            let a = s.abs();
            if a > peak {
                peak = a;
            }
        }
        peaks.push(peak.min(1.0));
    }
    peaks
}

pub fn write_wav_f32_mono(path: &Path, samples: &[f32], sample_rate: u32) -> Result<()> {
    let spec = WavSpec {
        channels: 1,
        sample_rate,
        bits_per_sample: 32,
        sample_format: SampleFormat::Float,
    };
    let mut writer = WavWriter::create(path, spec)?;
    for &s in samples {
        writer.write_sample(s)?;
    }
    writer.finalize()?;
    Ok(())
}

pub fn write_wav_i24_stereo(
    path: &Path,
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
) -> Result<()> {
    let len = left.len().min(right.len());
    let spec = WavSpec {
        channels: 2,
        sample_rate,
        bits_per_sample: 24,
        sample_format: SampleFormat::Int,
    };
    let mut writer = WavWriter::create(path, spec)?;
    let scale = 8_388_607.0_f32; // 2^23 - 1
    for i in 0..len {
        let l = (left[i].clamp(-1.0, 1.0) * scale).round() as i32;
        let r = (right[i].clamp(-1.0, 1.0) * scale).round() as i32;
        writer.write_sample(l)?;
        writer.write_sample(r)?;
    }
    writer.finalize()?;
    Ok(())
}

pub fn read_wav_mono(path: &Path, target_sr: u32) -> Result<Vec<f32>> {
    let mut reader = WavReader::open(path)
        .with_context(|| format!("No se pudo abrir el WAV: {}", path.display()))?;
    let spec = reader.spec();
    let ch = (spec.channels.max(1)) as usize;

    let interleaved: Vec<f32> = match spec.sample_format {
        SampleFormat::Float => reader
            .samples::<f32>()
            .collect::<std::result::Result<Vec<_>, _>>()?,
        SampleFormat::Int => {
            let max_val = ((1_i64 << (spec.bits_per_sample.saturating_sub(1).min(31))) - 1) as f32;
            reader
                .samples::<i32>()
                .map(|res| res.map(|v| (v as f32 / max_val).clamp(-1.0, 1.0)))
                .collect::<std::result::Result<Vec<_>, _>>()?
        }
    };

    let frames = interleaved.len() / ch;
    let mut mono = Vec::with_capacity(frames);
    if ch == 1 {
        mono = interleaved;
    } else {
        let inv = 1.0 / ch as f32;
        for f in 0..frames {
            let mut sum = 0.0_f32;
            for c in 0..ch {
                sum += interleaved[f * ch + c];
            }
            mono.push(sum * inv);
        }
    }

    if spec.sample_rate != target_sr && spec.sample_rate > 0 {
        Ok(resample_linear(&mono, spec.sample_rate, target_sr))
    } else {
        Ok(mono)
    }
}

/// Constant-power stereo pan law: pan in [-1.0, 1.0].
#[inline]
pub fn pan_gains(pan: f32) -> (f32, f32) {
    let clamped = pan.clamp(-1.0, 1.0);
    let angle = (clamped + 1.0) * 0.25 * std::f32::consts::PI;
    (angle.cos(), angle.sin())
}

pub fn export_mixdown(
    project_dir: &Path,
    project: &Project,
    output_path: &Path,
    normalize: bool,
) -> Result<ExportSummary> {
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
) -> Result<ExportSummary>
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
        anyhow::bail!("No hay pistas activas con audio para exportar.");
    }

    let mut active_buffers: Vec<(&Track, Vec<f32>, i64)> = Vec::with_capacity(audible_tracks.len());
    let mut max_end: usize = 0;
    let total_tracks = audible_tracks.len();

    for (idx, (track, wav_path)) in audible_tracks.into_iter().enumerate() {
        let base_p = 0.08 + (idx as f32 / total_tracks as f32) * 0.42;
        let apply_dn = if track.fx.bypass {
            false
        } else if track.fx.use_custom {
            track.fx.denoise.enabled
        } else {
            !project.fx_bypass && project.denoise.enabled
        };
        let effective_denoise = if track.fx.use_custom {
            &track.fx.denoise
        } else {
            &project.denoise
        };

        if apply_dn {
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
        let mut samples = if let Some(buf) = ready {
            // Same bytes the WAV decode (+ denoise) below would produce, without redoing it.
            buf.as_ref().clone()
        } else {
            let raw_samples = read_wav_mono(&wav_path, sr)?;
            if apply_dn {
                denoise_audio(&raw_samples, sr, effective_denoise)
            } else {
                raw_samples
            }
        };

        // Per-track independent chain (EQ -> Compressor) when using custom FX
        if !track.fx.bypass && track.fx.use_custom {
            if track.fx.eq.enabled {
                let mut eq = ThreeBandEq::new(sr);
                for s in &mut samples {
                    *s = eq.process(*s, track.fx.eq);
                }
            }
            if track.fx.compressor.enabled {
                let mut comp = SoftCompressor::new(sr);
                for s in &mut samples {
                    *s = comp.process(*s, track.fx.compressor);
                }
            }
        }

        let offset_samples = ((track.offset_ms as f64 / 1000.0) * sr as f64).round() as i64;
        let end = (samples.len() as i64 + offset_samples).max(0) as usize;
        if end > max_end {
            max_end = end;
        }
        active_buffers.push((track, samples, offset_samples));
    }

    if active_buffers.is_empty() || max_end == 0 {
        anyhow::bail!("No hay pistas activas con audio para exportar.");
    }

    on_progress(0.55, "Mezclando pistas...");

    let has_global_tracks = active_buffers
        .iter()
        .any(|(t, _, _)| !t.fx.bypass && !t.fx.use_custom);
    let use_global_reverb = has_global_tracks
        && !project.fx_bypass
        && project.reverb.enabled
        && project.reverb.mix > 0.001;
    let any_custom_reverb = active_buffers.iter().any(|(t, _, _)| {
        !t.fx.bypass && t.fx.use_custom && t.fx.reverb.enabled && t.fx.reverb.mix > 0.001
    });
    let tail_samples = if use_global_reverb || any_custom_reverb {
        (sr as f32 * 2.5) as usize
    } else {
        0
    };
    let total_len = max_end + tail_samples;

    let mut global_l = vec![0.0_f32; total_len];
    let mut global_r = vec![0.0_f32; total_len];
    let mut direct_l = vec![0.0_f32; total_len];
    let mut direct_r = vec![0.0_f32; total_len];

    for (track, samples, offset_samples) in &active_buffers {
        let (gl, gr) = pan_gains(track.pan);
        let gain_l = track.gain * gl;
        let gain_r = track.gain * gr;

        if track.fx.bypass {
            for (i, &s) in samples.iter().enumerate() {
                let dst = i as i64 + *offset_samples;
                if dst >= 0 && (dst as usize) < total_len {
                    let idx = dst as usize;
                    direct_l[idx] += s * gain_l;
                    direct_r[idx] += s * gain_r;
                }
            }
        } else if track.fx.use_custom {
            if track.fx.reverb.enabled && track.fx.reverb.mix > 0.001 {
                let mut tr_rev = StereoReverb::new(sr);
                let wet = track.fx.reverb.mix.clamp(0.0, 0.75);
                let dry_scale = 1.0 - wet * 0.30;
                let wet_scale = wet * 1.65;
                for idx in 0..total_len {
                    let src_i = idx as i64 - *offset_samples;
                    let s = if src_i >= 0 && (src_i as usize) < samples.len() {
                        samples[src_i as usize]
                    } else {
                        0.0
                    };
                    let tl = s * gain_l;
                    let tr = s * gain_r;
                    let (wl, wr) = tr_rev.process_wet_only(tl, tr, track.fx.reverb);
                    direct_l[idx] += tl * dry_scale + wl * wet_scale;
                    direct_r[idx] += tr * dry_scale + wr * wet_scale;
                }
            } else {
                for (i, &s) in samples.iter().enumerate() {
                    let dst = i as i64 + *offset_samples;
                    if dst >= 0 && (dst as usize) < total_len {
                        let idx = dst as usize;
                        direct_l[idx] += s * gain_l;
                        direct_r[idx] += s * gain_r;
                    }
                }
            }
        } else {
            for (i, &s) in samples.iter().enumerate() {
                let dst = i as i64 + *offset_samples;
                if dst >= 0 && (dst as usize) < total_len {
                    let idx = dst as usize;
                    global_l[idx] += s * gain_l;
                    global_r[idx] += s * gain_r;
                }
            }
        }
    }

    if use_global_reverb {
        on_progress(0.62, "Aplicando reverb de sala...");
        let mut reverb = StereoReverb::new(sr);
        let wet = project.reverb.mix.clamp(0.0, 0.75);
        let dry_scale = 1.0 - wet * 0.30;
        let wet_scale = wet * 1.65;
        let step_notify = (total_len / 8).max(1);
        for i in 0..total_len {
            let (wl, wr) = reverb.process_wet_only(global_l[i], global_r[i], project.reverb);
            global_l[i] = global_l[i] * dry_scale + wl * wet_scale;
            global_r[i] = global_r[i] * dry_scale + wr * wet_scale;
            if i > 0 && i % step_notify == 0 {
                let frac = i as f32 / total_len as f32;
                on_progress(0.62 + frac * 0.22, "Aplicando reverb de sala...");
            }
        }
    }

    // Global EQ + Global Compressor (applied only to the Global bus)
    if has_global_tracks && !project.fx_bypass {
        if project.master_eq.enabled {
            let mut eq_l = ThreeBandEq::new(sr);
            let mut eq_r = ThreeBandEq::new(sr);
            for i in 0..total_len {
                global_l[i] = eq_l.process(global_l[i], project.master_eq);
                global_r[i] = eq_r.process(global_r[i], project.master_eq);
            }
        }
        if project.master_compressor.enabled {
            let mut comp_l = SoftCompressor::new(sr);
            let mut comp_r = SoftCompressor::new(sr);
            for i in 0..total_len {
                global_l[i] = comp_l.process(global_l[i], project.master_compressor);
                global_r[i] = comp_r.process(global_r[i], project.master_compressor);
            }
        }
    }

    // Final stereo sum
    let mut left = global_l;
    let mut right = global_r;
    for i in 0..total_len {
        left[i] += direct_l[i];
        right[i] += direct_r[i];
    }

    on_progress(0.88, "Ajustando nivel final...");
    let mut peak = 0.0_f32;
    for i in 0..total_len {
        peak = peak.max(left[i].abs()).max(right[i].abs());
    }

    if normalize && peak > 1e-6 {
        // Normalize peak to -1.0 dBFS (~0.891)
        let target = 0.89125_f32;
        let scale = target / peak;
        for i in 0..total_len {
            left[i] *= scale;
            right[i] *= scale;
        }
        peak = target;
    } else if peak > 1.0 {
        for i in 0..total_len {
            left[i] = left[i].tanh();
            right[i] = right[i].tanh();
        }
        peak = 1.0;
    }

    on_progress(0.94, "Guardando WAV de 24 bits...");
    write_wav_i24_stereo(output_path, &left, &right, sr)?;
    let peak_db = if peak > 1e-6 {
        20.0 * peak.log10()
    } else {
        -120.0
    };

    on_progress(1.0, "Exportación completada");

    Ok(ExportSummary {
        output_path: output_path.to_string_lossy().to_string(),
        duration_secs: total_len as f64 / sr as f64,
        peak_db,
        tracks_included: active_buffers.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_roundtrip_and_peaks_work() {
        let dir = std::env::temp_dir().join(format!("arco_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let wav_path = dir.join("test.wav");

        let src: Vec<f32> = (0..4800).map(|i| (i as f32 * 0.05).sin() * 0.5).collect();
        write_wav_f32_mono(&wav_path, &src, PROJECT_SAMPLE_RATE).unwrap();
        let read_back = read_wav_mono(&wav_path, PROJECT_SAMPLE_RATE).unwrap();

        assert_eq!(read_back.len(), src.len());
        for (a, b) in src.iter().zip(read_back.iter()) {
            assert!((a - b).abs() < 1e-5);
        }

        let peaks = compute_peaks(&read_back, 100);
        assert_eq!(peaks.len(), 100);
        assert!(peaks.iter().all(|&p| p > 0.45 && p <= 0.55));

        let _ = fs::remove_dir_all(&dir);
    }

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
            Arc::new(denoise_audio(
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
}
