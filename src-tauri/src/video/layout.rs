use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VideoAspectRatio {
    #[serde(rename = "9:16")]
    Portrait9x16,
    #[serde(rename = "16:9")]
    Landscape16x9,
    #[serde(rename = "1:1")]
    Square1x1,
    #[serde(rename = "4:5")]
    Portrait4x5,
}

impl VideoAspectRatio {
    pub const fn canvas_size(self) -> CanvasSize {
        match self {
            Self::Portrait9x16 => CanvasSize {
                width: 1080,
                height: 1920,
            },
            Self::Landscape16x9 => CanvasSize {
                width: 1920,
                height: 1080,
            },
            Self::Square1x1 => CanvasSize {
                width: 1080,
                height: 1080,
            },
            Self::Portrait4x5 => CanvasSize {
                width: 1080,
                height: 1350,
            },
        }
    }

    pub const fn is_landscape(self) -> bool {
        matches!(self, Self::Landscape16x9)
    }

    pub const fn is_portrait(self) -> bool {
        matches!(self, Self::Portrait9x16 | Self::Portrait4x5)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VideoLayoutPreset {
    #[default]
    Auto,
    Single,
    VerticalStack,
    HorizontalSplit,
    FeaturedTop,
    Grid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasSize {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VideoAlignment {
    /// Milliseconds to trim from the start of the raw video clip (>= 0).
    pub trim_start_ms: f64,
    /// Milliseconds of leading black padding before the clip starts (>= 0).
    pub pad_start_ms: f64,
}

/// Computes exact start trim / leading pad in milliseconds so the video aligns with `t = 0`
/// of the project timeline, combining recorded video lead-in, audio latency compensation,
/// track `offset_ms` (`+` delays track on timeline, `-` advances it), and per-take
/// `video_sync_offset_ms` (`+` delays video relative to audio, `-` advances it).
pub fn compute_video_alignment(
    video_start_offset_ms: f64,
    latency_compensation_ms: f32,
    track_offset_ms: f32,
    video_sync_offset_ms: f64,
) -> VideoAlignment {
    let base = if video_start_offset_ms.is_finite() {
        video_start_offset_ms
    } else {
        0.0
    };
    let latency = if latency_compensation_ms.is_finite() {
        f64::from(latency_compensation_ms.max(0.0))
    } else {
        0.0
    };
    let offset = if track_offset_ms.is_finite() {
        f64::from(track_offset_ms)
    } else {
        0.0
    };
    let video_sync = if video_sync_offset_ms.is_finite() {
        video_sync_offset_ms
    } else {
        0.0
    };
    let net_ms = base + latency - offset - video_sync;
    if net_ms >= 0.0 {
        VideoAlignment {
            trim_start_ms: net_ms,
            pad_start_ms: 0.0,
        }
    } else {
        VideoAlignment {
            trim_start_ms: 0.0,
            pad_start_ms: -net_ms,
        }
    }
}

/// Validates `#RRGGBB` hex colors so untrusted input never injects FFmpeg filter syntax.
pub fn sanitize_hex_color(raw: &str) -> String {
    let trimmed = raw.trim();
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        format!("#{}", hex.to_ascii_lowercase())
    } else {
        "#111215".to_string()
    }
}

#[inline]
const fn even_floor(v: u32) -> u32 {
    let floored = v & !1;
    if floored < 2 { 2 } else { floored }
}

/// Splits `total` into `count` even spans separated by `gap` pixels (with outer margin `gap`).
fn split_axis(total: u32, count: usize, gap: u32) -> Vec<(u32, u32)> {
    if count == 0 {
        return Vec::new();
    }
    let gaps_total = gap.saturating_mul((count + 1) as u32);
    let avail = total.saturating_sub(gaps_total);
    let base = even_floor(avail / count as u32);
    let used = base.saturating_mul(count as u32) + gaps_total;
    // Distribute any remaining even slack across the first few cells so the grid stays tight.
    let mut extra_pairs = total.saturating_sub(used) / 2;

    let mut out = Vec::with_capacity(count);
    let mut cursor = gap;
    for _ in 0..count {
        let mut span = base;
        if extra_pairs > 0 {
            span += 2;
            extra_pairs -= 1;
        }
        out.push((cursor, span));
        cursor = cursor.saturating_add(span).saturating_add(gap);
    }
    out
}

/// Resolves `VideoLayoutPreset::Auto` (or incompatible presets) to a concrete layout for `count`.
pub fn resolve_preset(
    count: usize,
    ratio: VideoAspectRatio,
    preset: VideoLayoutPreset,
) -> VideoLayoutPreset {
    match count {
        0 | 1 => VideoLayoutPreset::Single,
        2 => match preset {
            VideoLayoutPreset::VerticalStack | VideoLayoutPreset::HorizontalSplit => preset,
            _ => {
                if ratio.is_landscape() {
                    VideoLayoutPreset::HorizontalSplit
                } else {
                    VideoLayoutPreset::VerticalStack
                }
            }
        },
        3 => match preset {
            VideoLayoutPreset::FeaturedTop
            | VideoLayoutPreset::VerticalStack
            | VideoLayoutPreset::HorizontalSplit => preset,
            _ => VideoLayoutPreset::FeaturedTop,
        },
        4 => match preset {
            VideoLayoutPreset::Grid
            | VideoLayoutPreset::VerticalStack
            | VideoLayoutPreset::HorizontalSplit => preset,
            _ => VideoLayoutPreset::Grid,
        },
        _ => VideoLayoutPreset::Grid,
    }
}

/// Computes deterministic, H.264-safe (even width & height) cell rectangles for `count` video tracks.
pub fn compute_layout(
    count: usize,
    ratio: VideoAspectRatio,
    preset: VideoLayoutPreset,
    border_width: u32,
) -> (CanvasSize, Vec<CellRect>) {
    let canvas = ratio.canvas_size();
    if count == 0 {
        return (canvas, Vec::new());
    }
    // Clamp border thickness and keep it even so every cell stays even-aligned.
    let gap = (border_width.min(24)) & !1;
    let resolved = resolve_preset(count, ratio, preset);

    let cells = match (count, resolved) {
        (1, _) => {
            let xs = split_axis(canvas.width, 1, gap);
            let ys = split_axis(canvas.height, 1, gap);
            vec![CellRect {
                x: xs[0].0,
                y: ys[0].0,
                width: xs[0].1,
                height: ys[0].1,
            }]
        }
        (n, VideoLayoutPreset::VerticalStack) => {
            let xs = split_axis(canvas.width, 1, gap);
            let ys = split_axis(canvas.height, n, gap);
            ys.into_iter()
                .map(|(y, height)| CellRect {
                    x: xs[0].0,
                    y,
                    width: xs[0].1,
                    height,
                })
                .collect()
        }
        (n, VideoLayoutPreset::HorizontalSplit) => {
            let xs = split_axis(canvas.width, n, gap);
            let ys = split_axis(canvas.height, 1, gap);
            xs.into_iter()
                .map(|(x, width)| CellRect {
                    x,
                    y: ys[0].0,
                    width,
                    height: ys[0].1,
                })
                .collect()
        }
        (3, VideoLayoutPreset::FeaturedTop) => {
            if ratio.is_landscape() {
                // 16:9: 1 large featured cell on the left + 2 stacked on the right.
                let cols = split_axis(canvas.width, 2, gap);
                let full_y = split_axis(canvas.height, 1, gap);
                let right_ys = split_axis(canvas.height, 2, gap);
                vec![
                    CellRect {
                        x: cols[0].0,
                        y: full_y[0].0,
                        width: cols[0].1,
                        height: full_y[0].1,
                    },
                    CellRect {
                        x: cols[1].0,
                        y: right_ys[0].0,
                        width: cols[1].1,
                        height: right_ys[0].1,
                    },
                    CellRect {
                        x: cols[1].0,
                        y: right_ys[1].0,
                        width: cols[1].1,
                        height: right_ys[1].1,
                    },
                ]
            } else {
                // 9:16, 4:5, 1:1: 1 wide featured cell on top + 2 side-by-side below.
                let rows = split_axis(canvas.height, 2, gap);
                let full_x = split_axis(canvas.width, 1, gap);
                let bottom_xs = split_axis(canvas.width, 2, gap);
                vec![
                    CellRect {
                        x: full_x[0].0,
                        y: rows[0].0,
                        width: full_x[0].1,
                        height: rows[0].1,
                    },
                    CellRect {
                        x: bottom_xs[0].0,
                        y: rows[1].0,
                        width: bottom_xs[0].1,
                        height: rows[1].1,
                    },
                    CellRect {
                        x: bottom_xs[1].0,
                        y: rows[1].0,
                        width: bottom_xs[1].1,
                        height: rows[1].1,
                    },
                ]
            }
        }
        (n, _) => {
            // Balanced grid for 4+ tracks; incomplete last row fills full width evenly.
            let cols = if n == 4 {
                2
            } else if ratio.is_portrait() {
                if n <= 6 { 2 } else { 3 }
            } else if ratio.is_landscape() {
                n.div_ceil(2).min(4)
            } else {
                (n as f64).sqrt().ceil() as usize
            };
            let rows = n.div_ceil(cols);
            let ys = split_axis(canvas.height, rows, gap);

            let mut out = Vec::with_capacity(n);
            let mut remaining = n;
            for (y, height) in ys {
                let row_cols = remaining.min(cols);
                let xs = split_axis(canvas.width, row_cols, gap);
                for (x, width) in xs {
                    out.push(CellRect {
                        x,
                        y,
                        width,
                        height,
                    });
                }
                remaining -= row_cols;
            }
            out
        }
    };

    (canvas, cells)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL_RATIOS: [VideoAspectRatio; 4] = [
        VideoAspectRatio::Portrait9x16,
        VideoAspectRatio::Landscape16x9,
        VideoAspectRatio::Square1x1,
        VideoAspectRatio::Portrait4x5,
    ];

    const ALL_PRESETS: [VideoLayoutPreset; 6] = [
        VideoLayoutPreset::Auto,
        VideoLayoutPreset::Single,
        VideoLayoutPreset::VerticalStack,
        VideoLayoutPreset::HorizontalSplit,
        VideoLayoutPreset::FeaturedTop,
        VideoLayoutPreset::Grid,
    ];

    fn rects_overlap(a: CellRect, b: CellRect) -> bool {
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
    }

    #[test]
    fn layouts_for_1_to_6_tracks_across_all_ratios_are_even_bounded_and_non_overlapping() {
        for count in 1..=6 {
            for ratio in ALL_RATIOS {
                for preset in ALL_PRESETS {
                    for border in [0_u32, 4, 8, 15, 24] {
                        let (canvas, cells) = compute_layout(count, ratio, preset, border);
                        assert_eq!(canvas.width % 2, 0);
                        assert_eq!(canvas.height % 2, 0);
                        assert_eq!(
                            cells.len(),
                            count,
                            "count={count} ratio={ratio:?} preset={preset:?}"
                        );
                        for (i, cell) in cells.iter().enumerate() {
                            assert!(cell.width >= 2 && cell.height >= 2);
                            assert_eq!(
                                cell.width % 2,
                                0,
                                "odd width for cell {i} count={count} ratio={ratio:?} preset={preset:?}"
                            );
                            assert_eq!(
                                cell.height % 2,
                                0,
                                "odd height for cell {i} count={count} ratio={ratio:?} preset={preset:?}"
                            );
                            assert!(cell.x + cell.width <= canvas.width);
                            assert!(cell.y + cell.height <= canvas.height);
                            for other in &cells[i + 1..] {
                                assert!(
                                    !rects_overlap(*cell, *other),
                                    "overlap in count={count} ratio={ratio:?} preset={preset:?}: {cell:?} vs {other:?}"
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn alignment_combines_video_lead_latency_and_track_offset_accurately() {
        // Pre-delay + count-in = 3200 ms, latency = 24 ms, track offset = 0 ms -> trim 3224 ms
        let a = compute_video_alignment(3200.0, 24.0, 0.0, 0.0);
        assert!((a.trim_start_ms - 3224.0).abs() < 1e-6);
        assert_eq!(a.pad_start_ms, 0.0);

        // Positive track offset (+50 ms delays track) reduces trim by 50 ms
        let b = compute_video_alignment(3200.0, 24.0, 50.0, 0.0);
        assert!((b.trim_start_ms - 3174.0).abs() < 1e-6);
        assert_eq!(b.pad_start_ms, 0.0);

        // Negative track offset (-30 ms advances track) increases trim by 30 ms
        let c = compute_video_alignment(3200.0, 24.0, -30.0, 0.0);
        assert!((c.trim_start_ms - 3254.0).abs() < 1e-6);
        assert_eq!(c.pad_start_ms, 0.0);

        // If video started late or offset delays past clip start -> leading pad instead of negative trim
        let d = compute_video_alignment(10.0, 5.0, 120.0, 0.0);
        assert_eq!(d.trim_start_ms, 0.0);
        assert!((d.pad_start_ms - 105.0).abs() < 1e-6);

        // Video sync offset: + delays video (reduces trim), - advances video (increases trim)
        let e = compute_video_alignment(3200.0, 24.0, 0.0, 120.0);
        assert!((e.trim_start_ms - 3104.0).abs() < 1e-6);
        let f = compute_video_alignment(3200.0, 24.0, 0.0, -80.0);
        assert!((f.trim_start_ms - 3304.0).abs() < 1e-6);
    }

    #[test]
    fn sanitize_hex_color_rejects_injection_and_normalizes_valid_hex() {
        assert_eq!(sanitize_hex_color("#AABBCC"), "#aabbcc");
        assert_eq!(sanitize_hex_color("000000"), "#000000");
        assert_eq!(sanitize_hex_color("#fff"), "#111215");
        assert_eq!(sanitize_hex_color("#000000;evil=1"), "#111215");
    }
}
