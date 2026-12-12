/// Detection result for ADC / preamp clipping in a mono audio take.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClipAnalysis {
    pub clipped_samples: u32,
    pub peak_db: f32,
}

fn find_clipped_mask(samples: &[f32], ceiling: f32, slope_thresh: f32) -> Vec<bool> {
    let n = samples.len();
    let mut mask = vec![false; n];
    if n < 3 {
        return mask;
    }

    let max_abs = samples.iter().fold(0.0_f32, |m, &s| m.max(s.abs()));
    if max_abs < 0.85 {
        return mask;
    }

    // 1. Amplitude plateau runs (>= 2 consecutive samples hitting adaptive ceiling)
    let mut i = 0;
    while i < n {
        if samples[i].abs() >= ceiling {
            let start = i;
            while i < n && samples[i].abs() >= ceiling {
                i += 1;
            }
            if i - start >= 2 {
                mask[start..i].fill(true);
            }
        } else {
            i += 1;
        }
    }

    // 2. Flat-top slope runs (>= 3 consecutive high-level samples with near-zero derivative),
    // catching DC-drooped or analog-soft-clipped plateaus slightly below 0 dBFS.
    if max_abs >= 0.92 {
        let low_gate = max_abs * 0.92;
        let mut i = 0;
        while i < n {
            if samples[i].abs() >= low_gate {
                let start = i;
                i += 1;
                while i < n
                    && samples[i].abs() >= low_gate
                    && (samples[i] - samples[i - 1]).abs() <= slope_thresh
                {
                    i += 1;
                }
                if i - start >= 3 {
                    mask[start..i].fill(true);
                }
            } else {
                i += 1;
            }
        }
    }

    mask
}

/// Counts clipped samples and reports peak level in dBFS for a take.
pub fn analyze_clipping(samples: &[f32]) -> ClipAnalysis {
    if samples.is_empty() {
        return ClipAnalysis {
            clipped_samples: 0,
            peak_db: -120.0,
        };
    }
    let max_abs = samples.iter().fold(0.0_f32, |m, &s| m.max(s.abs()));
    let peak_db = if max_abs > 1e-6 {
        20.0 * max_abs.log10()
    } else {
        -120.0
    };

    let mask = find_clipped_mask(samples, 0.985, 0.002);
    let clipped_samples = mask.iter().filter(|&&c| c).count() as u32;
    ClipAnalysis {
        clipped_samples,
        peak_db: (peak_db * 10.0).round() / 10.0,
    }
}

/// 4-point cubic Hermite bridge across `x[start..end]` from reliable surrounding context.
fn hermite_bridge(buf: &mut [f32], start: usize, end: usize) {
    let n = buf.len();
    let y1 = if start > 0 { buf[start - 1] } else { 0.0 };
    let y0 = if start > 1 { buf[start - 2] } else { y1 };
    let y2 = if end < n { buf[end] } else { 0.0 };
    let y3 = if end + 1 < n { buf[end + 1] } else { y2 };

    let len = end - start;
    if len == 0 {
        return;
    }

    // Hermite interpolation with boundary tangents matched to clean slopes
    let m0 = (y1 - y0) * (len as f32 + 1.0);
    let m1 = (y3 - y2) * (len as f32 + 1.0);
    for k in 0..len {
        let t = (k + 1) as f32 / (len + 1) as f32;
        let t2 = t * t;
        let t3 = t2 * t;
        let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
        let h10 = t3 - 2.0 * t2 + t;
        let h01 = -2.0 * t3 + 3.0 * t2;
        let h11 = t3 - t2;
        let v = h00 * y1 + h10 * m0 + h01 * y2 + h11 * m1;
        buf[start + k] = v.clamp(-3.0, 3.0);
    }
}

/// Burg's method AR(p) estimation: guarantees a minimum-phase, unconditionally stable AR model
/// `a[0..=p]` with `a[0] = 1.0` minimizing forward+backward prediction error.
fn fit_burg_ar(signal: &[f32], order: usize) -> Vec<f64> {
    let n = signal.len();
    let p = order.min(n.saturating_sub(2)).max(1);
    let mut a = vec![0.0_f64; p + 1];
    a[0] = 1.0;

    let mut f_err: Vec<f64> = signal.iter().map(|&x| x as f64).collect();
    let mut b_err: Vec<f64> = f_err.clone();
    let mut a_prev = vec![0.0_f64; p + 1];

    for m in 1..=p {
        let mut num = 0.0_f64;
        let mut den = 0.0_f64;
        for k in m..n {
            let fk = f_err[k];
            let bk = b_err[k - 1];
            num += fk * bk;
            den += fk * fk + bk * bk;
        }
        if den < 1e-18 {
            break;
        }
        let rc = (-2.0 * num / den).clamp(-0.995, 0.995);

        a_prev[..=m].copy_from_slice(&a[..=m]);
        a[m] = rc;
        for j in 1..m {
            a[j] = a_prev[j] + rc * a_prev[m - j];
        }

        // Update prediction residuals in descending index order so `b_err[k - 1]` stays valid
        for k in (m..n).rev() {
            let fk = f_err[k];
            let bk = b_err[k - 1];
            f_err[k] = fk + rc * bk;
            b_err[k] = bk + rc * fk;
        }
    }

    a
}

/// Solves symmetric positive-definite `h * x = rhs` in-place via Cholesky `L L^T`.
fn solve_cholesky(h: &mut [f64], rhs: &mut [f64], m: usize) -> bool {
    for i in 0..m {
        for j in 0..=i {
            let mut sum = h[i * m + j];
            for k in 0..j {
                sum -= h[i * m + k] * h[j * m + k];
            }
            if i == j {
                if sum <= 1e-14 {
                    return false;
                }
                h[i * m + j] = sum.sqrt();
            } else {
                h[i * m + j] = sum / h[j * m + j];
            }
        }
    }

    // Forward substitution: L * y = rhs
    for i in 0..m {
        let mut sum = rhs[i];
        for k in 0..i {
            sum -= h[i * m + k] * rhs[k];
        }
        rhs[i] = sum / h[i * m + i];
    }

    // Backward substitution: L^T * x = y
    for i in (0..m).rev() {
        let mut sum = rhs[i];
        for k in (i + 1)..m {
            sum -= h[k * m + i] * rhs[k];
        }
        rhs[i] = sum / h[i * m + i];
    }

    true
}

/// Solves the Janssen / LSAR quadratic reconstruction of `window[rel_start..rel_end]`
/// given AR coefficients `a[0..=p]`. Returns `None` if ill-conditioned.
fn solve_lsar_gap(window: &[f32], rel_start: usize, rel_end: usize, a: &[f64]) -> Option<Vec<f64>> {
    let m = rel_end - rel_start;
    let p = a.len().saturating_sub(1);
    if m == 0 || window.len() <= p {
        return None;
    }

    let mut h = vec![0.0_f64; m * m];
    let mut rhs = vec![0.0_f64; m];

    let eq_start = p.max(rel_start);
    let eq_end = (rel_end + p).min(window.len());

    for n in eq_start..eq_end {
        // Each AR equation sum_{k=0..p} a[k] * x[n - k] = 0 splits into:
        // known term `c` + sum_{i=0..m} w[i] * u[i]
        let mut known_sum = 0.0_f64;
        // Stack buffer for the nonzero coefficients in this row (at most min(p+1, m))
        let mut nz_cols = [0usize; 64];
        let mut nz_vals = [0.0_f64; 64];
        let mut nz_len = 0usize;

        for (k, &ak) in a.iter().enumerate() {
            let sample_idx = n - k;
            if sample_idx >= rel_start && sample_idx < rel_end {
                let col = sample_idx - rel_start;
                if nz_len < nz_cols.len() {
                    nz_cols[nz_len] = col;
                    nz_vals[nz_len] = ak;
                    nz_len += 1;
                }
            } else {
                known_sum += ak * window[sample_idx] as f64;
            }
        }

        for i in 0..nz_len {
            let ci = nz_cols[i];
            let vi = nz_vals[i];
            rhs[ci] -= vi * known_sum;
            for j in 0..nz_len {
                let cj = nz_cols[j];
                h[ci * m + cj] += vi * nz_vals[j];
            }
        }
    }

    for i in 0..m {
        let diag = h[i * m + i];
        h[i * m + i] = diag + 1e-6 * diag.max(1e-8);
    }

    if !solve_cholesky(&mut h, &mut rhs, m) {
        return None;
    }

    Some(rhs)
}

/// Non-destructive Janssen / Burg autoregressive audio de-clipper for acoustic instruments.
/// Leaves unclipped recordings bit-identically untouched; restores missing harmonic crests
/// on clipped peaks without introducing dull low-pass smearing.
pub fn declip_audio(samples: &[f32], strength: f32) -> Vec<f32> {
    let strength = strength.clamp(0.0, 1.0);
    if samples.len() < 128 || strength < 0.01 {
        return samples.to_vec();
    }

    let max_abs = samples.iter().fold(0.0_f32, |m, &s| m.max(s.abs()));
    if max_abs < 0.85 {
        return samples.to_vec();
    }

    let ceil = (max_abs * (0.992 - 0.025 * strength)).clamp(0.85, 0.985);
    let raw_mask = find_clipped_mask(samples, ceil, 0.0025);
    if !raw_mask.iter().any(|&c| c) {
        return samples.to_vec();
    }

    // Dilate each run by 1 sample on both sides to remove sharp clip corners,
    // then merge tiny <= 2-sample clean bridges inside sustained clips.
    let n = samples.len();
    let mut clipped = raw_mask.clone();
    for (i, &is_clip) in raw_mask.iter().enumerate() {
        if is_clip {
            if i > 0 {
                clipped[i - 1] = true;
            }
            if i + 1 < n {
                clipped[i + 1] = true;
            }
        }
    }
    let mut i = 0;
    while i < n {
        if clipped[i] {
            i += 1;
            continue;
        }
        let gap_start = i;
        while i < n && !clipped[i] {
            i += 1;
        }
        if gap_start > 0 && i < n && (i - gap_start) <= 2 {
            clipped[gap_start..i].fill(true);
        }
    }

    let mut out = samples.to_vec();
    let mut runs: Vec<(usize, usize)> = Vec::new();
    let mut idx = 0;
    while idx < n {
        if clipped[idx] {
            let start = idx;
            while idx < n && clipped[idx] {
                idx += 1;
            }
            runs.push((start, idx));
        } else {
            idx += 1;
        }
    }

    let mut window = Vec::with_capacity(320);
    for (start, end) in runs {
        let m = end - start;
        if m == 0 {
            continue;
        }
        if m > 64 {
            hermite_bridge(&mut out, start, end);
            for k in start..end {
                out[k] = samples[k] + strength * (out[k] - samples[k]);
            }
            continue;
        }

        let ctx_start = start.saturating_sub(128);
        let ctx_end = (end + 128).min(n);
        let rel_start = start - ctx_start;
        let rel_end = end - ctx_start;
        let reliable_len = (ctx_end - ctx_start).saturating_sub(m);

        window.clear();
        window.extend_from_slice(&out[ctx_start..ctx_end]);
        // Seed clipped region with Hermite bridge so pass-1 Burg estimation isn't pulled flat.
        hermite_bridge(&mut window, rel_start, rel_end);

        let order = (reliable_len / 4).clamp(4, 24);

        for _iter in 0..2 {
            let ar = fit_burg_ar(&window, order);
            if let Some(u) = solve_lsar_gap(&window, rel_start, rel_end, &ar) {
                for (k, &val) in u.iter().enumerate() {
                    window[rel_start + k] = (val as f32).clamp(-3.0, 3.0);
                }
            } else {
                break;
            }
        }

        for k in 0..m {
            let restored = window[rel_start + k];
            let orig = samples[start + k];
            out[start + k] = orig + strength * (restored - orig);
        }
    }

    // Protect downstream DAC & peak guard from re-clipping when crests were reconstructed above 0.95.
    let new_peak = out.iter().fold(0.0_f32, |m, &s| m.max(s.abs()));
    if new_peak > 0.95 && new_peak > max_abs {
        let scale = 0.95 / new_peak;
        for s in &mut out {
            *s *= scale;
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    #[test]
    fn unclipped_audio_passes_through_bit_identical() {
        let sr = 48_000_f32;
        let clean: Vec<f32> = (0..4800)
            .map(|i| {
                let t = i as f32 / sr;
                0.55 * (TAU * 440.0 * t).sin() + 0.15 * (TAU * 880.0 * t).sin()
            })
            .collect();

        let analysis = analyze_clipping(&clean);
        assert_eq!(analysis.clipped_samples, 0);
        assert!(analysis.peak_db < -2.0 && analysis.peak_db > -5.0);

        let out = declip_audio(&clean, 0.85);
        assert!(
            clean
                .iter()
                .zip(out.iter())
                .all(|(a, b)| a.to_bits() == b.to_bits()),
            "unclipped signal must remain bit-exact"
        );
    }

    #[test]
    fn analyze_clipping_counts_clipped_runs_and_ignores_clean_audio() {
        let sr = 48_000_f32;
        let mut sig: Vec<f32> = (0..4800)
            .map(|i| 1.25 * (TAU * 330.0 * i as f32 / sr).sin())
            .collect();
        for s in &mut sig {
            *s = s.clamp(-0.988, 0.988);
        }

        let analysis = analyze_clipping(&sig);
        assert!(
            analysis.clipped_samples > 100,
            "expected >100 clipped samples, got {}",
            analysis.clipped_samples
        );
        assert!(analysis.peak_db > -0.2);
    }

    #[test]
    fn declip_reconstructs_clipped_violin_harmonics_with_high_sdr() {
        let sr = 48_000_f32;
        // Rich multi-harmonic violin chord (A4 + 2nd + 3rd + 4th partials) peaking at ~1.40
        let clean: Vec<f32> = (0..4800)
            .map(|i| {
                let t = i as f32 / sr;
                0.82 * (TAU * 440.0 * t).sin()
                    + 0.34 * (TAU * 880.0 * t).sin()
                    + 0.18 * (TAU * 1320.0 * t).sin()
                    + 0.08 * (TAU * 1760.0 * t).sin()
            })
            .collect();

        let clipped: Vec<f32> = clean.iter().map(|&s| s.clamp(-0.98, 0.98)).collect();
        let restored = declip_audio(&clipped, 1.0);

        let restored_peak = restored.iter().fold(0.0_f32, |m, &s| m.max(s.abs()));
        let clean_peak = clean.iter().fold(0.0_f32, |m, &s| m.max(s.abs()));
        assert!(restored_peak <= 0.951);

        // Compare shape-matched SDR (normalized to clean reference peak so the protective
        // output headroom scaling isn't counted as waveform distortion).
        let scale = clean_peak / restored_peak;
        let mid = 400..4400;

        let sdr_db = |cand: &[f32], gain: f32| -> f64 {
            let mut sig_p = 0.0_f64;
            let mut err_p = 0.0_f64;
            for i in mid.clone() {
                let c = clean[i] as f64;
                let e = (cand[i] as f64 * gain as f64) - c;
                sig_p += c * c;
                err_p += e * e;
            }
            10.0 * (sig_p / err_p.max(1e-12)).log10()
        };

        // Match gain on unclipped samples of `clipped` too for fair comparison
        let clipped_sdr = sdr_db(&clipped, 1.0);
        let restored_sdr = sdr_db(&restored, scale);
        assert!(
            restored_sdr > clipped_sdr + 8.0,
            "expected >8 dB SDR improvement from declipper: clipped={clipped_sdr:.2} dB, restored={restored_sdr:.2} dB"
        );
    }
}
