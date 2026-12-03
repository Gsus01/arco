use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use std::fs;
use std::path::{Path, PathBuf};

use crate::audio::resample_linear;
use crate::error::{AppError, AppResult};
use crate::project::model::{PROJECT_SAMPLE_RATE, Project, WAVEFORM_BUCKETS};

pub fn default_projects_root() -> PathBuf {
    dirs::document_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("ArcoProjects")
}

pub fn project_json_path(dir: &Path) -> PathBuf {
    dir.join("project.json")
}

pub fn takes_dir(dir: &Path) -> PathBuf {
    dir.join("takes")
}

pub fn ensure_project_dir(dir: &Path) -> AppResult<()> {
    fs::create_dir_all(takes_dir(dir)).map_err(|e| {
        AppError::Project(format!(
            "No se pudo crear la carpeta del proyecto {}: {e}",
            dir.display()
        ))
    })
}

pub fn save_project(dir: &Path, project: &Project) -> AppResult<()> {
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

pub fn load_project(dir: &Path) -> AppResult<Project> {
    let path = project_json_path(dir);
    let raw = fs::read_to_string(&path).map_err(|e| {
        AppError::Project(format!(
            "No se encontró project.json en {}: {e}",
            dir.display()
        ))
    })?;
    let mut project: Project = serde_json::from_str(&raw)?;
    if project.sample_rate == 0 {
        project.sample_rate = PROJECT_SAMPLE_RATE;
    }

    // Backfill peaks if missing on any take whose WAV exists on disk.
    for track in &mut project.tracks {
        for take in &mut track.takes {
            if take.peaks.is_empty() {
                let wav_path = takes_dir(dir).join(&take.file_name);
                if wav_path.exists()
                    && let Ok(samples) = read_wav_mono(&wav_path, project.sample_rate)
                {
                    take.duration_secs = samples.len() as f64 / project.sample_rate as f64;
                    take.peaks = compute_peaks(&samples, WAVEFORM_BUCKETS);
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

pub fn write_wav_f32_mono(path: &Path, samples: &[f32], sample_rate: u32) -> AppResult<()> {
    let spec = WavSpec {
        channels: 1,
        sample_rate,
        bits_per_sample: 32,
        sample_format: SampleFormat::Float,
    };
    let mut writer = WavWriter::create(path, spec).map_err(|e| {
        AppError::Project(format!("No se pudo crear el WAV {}: {e}", path.display()))
    })?;
    for &s in samples {
        writer
            .write_sample(s)
            .map_err(|e| AppError::Project(format!("Error escribiendo muestras WAV: {e}")))?;
    }
    writer
        .finalize()
        .map_err(|e| AppError::Project(format!("Error finalizando WAV: {e}")))?;
    Ok(())
}

pub fn write_wav_i24_stereo(
    path: &Path,
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
) -> AppResult<()> {
    let spec = WavSpec {
        channels: 2,
        sample_rate,
        bits_per_sample: 24,
        sample_format: SampleFormat::Int,
    };
    let mut writer = WavWriter::create(path, spec).map_err(|e| {
        AppError::Export(format!("No se pudo crear el WAV {}: {e}", path.display()))
    })?;
    let scale = 8_388_607.0_f32; // 2^23 - 1
    // Deterministic per-export 1-LSB TPDF dither prevents quantization correlation while keeping
    // byte-identical export tests deterministic.
    let mut prng_l: u32 = 0x9e37_79b9;
    let mut prng_r: u32 = 0x85eb_ca6b;
    let next_tpdf = |state: &mut u32| -> f32 {
        *state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let u1 = ((*state >> 8) as f32) * (1.0 / 16_777_216.0);
        *state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let u2 = ((*state >> 8) as f32) * (1.0 / 16_777_216.0);
        u1 - u2
    };
    for (&ls, &rs) in left.iter().zip(right.iter()) {
        let dl = (ls * scale + next_tpdf(&mut prng_l))
            .round()
            .clamp(-scale, scale) as i32;
        let dr = (rs * scale + next_tpdf(&mut prng_r))
            .round()
            .clamp(-scale, scale) as i32;
        writer
            .write_sample(dl)
            .map_err(|e| AppError::Export(format!("Error escribiendo canal L: {e}")))?;
        writer
            .write_sample(dr)
            .map_err(|e| AppError::Export(format!("Error escribiendo canal R: {e}")))?;
    }
    writer
        .finalize()
        .map_err(|e| AppError::Export(format!("Error finalizando WAV estéreo: {e}")))?;
    Ok(())
}

pub fn read_wav_mono(path: &Path, target_sr: u32) -> AppResult<Vec<f32>> {
    let mut reader = WavReader::open(path).map_err(|e| {
        AppError::Project(format!("No se pudo abrir el WAV {}: {e}", path.display()))
    })?;
    let spec = reader.spec();
    let ch = (spec.channels.max(1)) as usize;

    let interleaved: Vec<f32> = match spec.sample_format {
        SampleFormat::Float => reader
            .samples::<f32>()
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Project(format!("Error leyendo WAV float: {e}")))?,
        SampleFormat::Int => {
            let max_val = ((1_i64 << (spec.bits_per_sample.saturating_sub(1).min(31))) - 1) as f32;
            reader
                .samples::<i32>()
                .map(|res| res.map(|v| (v as f32 / max_val).clamp(-1.0, 1.0)))
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| AppError::Project(format!("Error leyendo WAV PCM: {e}")))?
        }
    };

    let mono = if ch == 1 {
        interleaved
    } else {
        let inv = 1.0 / ch as f32;
        interleaved
            .chunks_exact(ch)
            .map(|frame| frame.iter().copied().sum::<f32>() * inv)
            .collect()
    };

    if spec.sample_rate != target_sr && spec.sample_rate > 0 {
        Ok(resample_linear(&mono, spec.sample_rate, target_sr))
    } else {
        Ok(mono)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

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
}
