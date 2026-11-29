use std::path::{Path, PathBuf};

use super::layout::{CanvasSize, CellRect, VideoAlignment, sanitize_hex_color};

#[cfg(desktop)]
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone)]
pub struct CollageTrackInput {
    pub path: PathBuf,
    pub track_name: String,
    pub alignment: VideoAlignment,
    pub mirrored: bool,
    pub rect: CellRect,
}

/// Escapes track labels for FFmpeg's `drawtext` filter expression.
pub fn escape_drawtext(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            ':' => out.push_str("\\:"),
            '\'' => out.push_str("\\'"),
            '%' => out.push_str("\\%"),
            '\n' | '\r' => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// Escapes a font file path for FFmpeg's `drawtext=fontfile=...` option (notably Windows `C\:`).
pub fn escape_filter_path(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let mut out = String::with_capacity(raw.len() + 4);
    for ch in raw.chars() {
        match ch {
            ':' => out.push_str("\\:"),
            '\'' => out.push_str("\\'"),
            c => out.push(c),
        }
    }
    out
}

/// Looks up a standard system sans-serif font so `drawtext` works without fontconfig on Windows/macOS/Linux.
pub fn find_system_font() -> Option<PathBuf> {
    let candidates: &[&str] = if cfg!(windows) {
        &[
            "C:\\Windows\\Fonts\\segoeui.ttf",
            "C:\\Windows\\Fonts\\arial.ttf",
            "C:\\Windows\\Fonts\\calibri.ttf",
        ]
    } else if cfg!(target_os = "macos") {
        &[
            "/System/Library/Fonts/Supplemental/Arial.ttf",
            "/System/Library/Fonts/Helvetica.ttc",
            "/Library/Fonts/Arial.ttf",
        ]
    } else {
        &[
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/TTF/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        ]
    };

    candidates
        .iter()
        .map(PathBuf::from)
        .find(|path| path.is_file())
}

fn push_alignment_filters(filters: &mut Vec<String>, alignment: VideoAlignment) {
    if alignment.trim_start_ms > 0.5 {
        filters.push(format!(
            "trim=start={:.6}",
            alignment.trim_start_ms / 1000.0
        ));
        filters.push("setpts=PTS-STARTPTS".to_string());
    } else if alignment.pad_start_ms > 0.5 {
        filters.push("setpts=PTS-STARTPTS".to_string());
        filters.push(format!(
            "tpad=start_duration={:.6}:start_mode=add:color=black",
            alignment.pad_start_ms / 1000.0
        ));
    } else {
        filters.push("setpts=PTS-STARTPTS".to_string());
    }
}

/// Builds deterministic FFmpeg arguments for a multitrack MP4 collage (H.264 `yuv420p` + AAC 48 kHz + `faststart`).
#[allow(clippy::too_many_arguments)]
pub fn build_collage_ffmpeg_args(
    tracks: &[CollageTrackInput],
    audio_wav: &Path,
    output_mp4: &Path,
    canvas: CanvasSize,
    border_color: &str,
    show_labels: bool,
    fps: u32,
    duration_secs: f64,
    font_path: Option<&Path>,
) -> Vec<String> {
    let fps = fps.clamp(24, 60);
    let dur = duration_secs.max(0.1);
    let safe_color = sanitize_hex_color(border_color);
    let ffmpeg_color = format!("0x{}", &safe_color[1..]);

    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
    ];

    for track in tracks {
        args.push("-i".to_string());
        args.push(track.path.to_string_lossy().to_string());
    }
    args.push("-i".to_string());
    args.push(audio_wav.to_string_lossy().to_string());

    let mut graph_parts: Vec<String> = Vec::with_capacity(tracks.len() * 2 + 1);
    graph_parts.push(format!(
        "color=c={ffmpeg_color}:s={}x{}:r={fps}:d={dur:.6}[base0]",
        canvas.width, canvas.height
    ));

    for (i, track) in tracks.iter().enumerate() {
        let mut chain = Vec::new();
        push_alignment_filters(&mut chain, track.alignment);
        chain.push(format!("fps={fps}"));
        if track.mirrored {
            chain.push("hflip".to_string());
        }
        // Center-crop cover fill: no black bars, guaranteed even cell dimensions.
        chain.push(format!(
            "scale={}:{}:force_original_aspect_ratio=increase",
            track.rect.width, track.rect.height
        ));
        chain.push(format!("crop={}:{}", track.rect.width, track.rect.height));
        chain.push("setsar=1".to_string());

        if show_labels && !track.track_name.trim().is_empty() {
            let font_size = (track.rect.width.min(track.rect.height) / 18).clamp(16, 36);
            let escaped = escape_drawtext(track.track_name.trim());
            let font_opt = font_path
                .map(|p| format!("fontfile='{}':", escape_filter_path(p)))
                .unwrap_or_default();
            chain.push(format!(
                "drawtext={font_opt}text='{escaped}':fontsize={font_size}:fontcolor=white:x=16:y=h-th-16:box=1:boxcolor=black@0.55:boxborderw=8"
            ));
        }

        graph_parts.push(format!("[{i}:v]{}[v{i}]", chain.join(",")));
    }

    for (i, track) in tracks.iter().enumerate() {
        let out_label = if i + 1 == tracks.len() {
            "vout".to_string()
        } else {
            format!("base{}", i + 1)
        };
        graph_parts.push(format!(
            "[base{i}][v{i}]overlay=x={}:y={}:eof_action=pass:shortest=0[{out_label}]",
            track.rect.x, track.rect.y
        ));
    }

    let audio_input_idx = tracks.len();
    args.extend([
        "-filter_complex".to_string(),
        graph_parts.join(";"),
        "-map".to_string(),
        "[vout]".to_string(),
        "-map".to_string(),
        format!("{audio_input_idx}:a"),
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "medium".to_string(),
        "-crf".to_string(),
        "20".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-c:a".to_string(),
        "aac".to_string(),
        "-b:a".to_string(),
        "192k".to_string(),
        "-ar".to_string(),
        "48000".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-t".to_string(),
        format!("{dur:.6}"),
        "-progress".to_string(),
        "pipe:1".to_string(),
        "-nostats".to_string(),
        "-y".to_string(),
        output_mp4.to_string_lossy().to_string(),
    ]);

    args
}

/// Builds FFmpeg arguments for a single synchronized track MP4 starting at `t = 0`.
pub fn build_individual_ffmpeg_args(
    video_path: &Path,
    audio_wav: Option<&Path>,
    output_mp4: &Path,
    alignment: VideoAlignment,
    mirrored: bool,
    fps: u32,
    duration_secs: f64,
) -> Vec<String> {
    let fps = fps.clamp(24, 60);
    let dur = duration_secs.max(0.1);

    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-i".to_string(),
        video_path.to_string_lossy().to_string(),
    ];
    if let Some(wav) = audio_wav {
        args.push("-i".to_string());
        args.push(wav.to_string_lossy().to_string());
    }

    let mut chain = Vec::new();
    push_alignment_filters(&mut chain, alignment);
    chain.push(format!("fps={fps}"));
    if mirrored {
        chain.push("hflip".to_string());
    }
    // Guarantee even dimensions for H.264 / yuv420p compatibility.
    chain.push("scale=trunc(iw/2)*2:trunc(ih/2)*2".to_string());
    chain.push("setsar=1".to_string());

    args.extend([
        "-filter_complex".to_string(),
        format!("[0:v]{}[vout]", chain.join(",")),
        "-map".to_string(),
        "[vout]".to_string(),
    ]);

    if audio_wav.is_some() {
        args.extend([
            "-map".to_string(),
            "1:a".to_string(),
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            "192k".to_string(),
            "-ar".to_string(),
            "48000".to_string(),
        ]);
    } else {
        args.push("-an".to_string());
    }

    args.extend([
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "medium".to_string(),
        "-crf".to_string(),
        "20".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-t".to_string(),
        format!("{dur:.6}"),
        "-progress".to_string(),
        "pipe:1".to_string(),
        "-nostats".to_string(),
        "-y".to_string(),
        output_mp4.to_string_lossy().to_string(),
    ]);

    args
}

/// Parses `out_time_us=<microseconds>` lines from FFmpeg `-progress pipe:1`.
pub fn parse_ffmpeg_out_time_secs(line: &str) -> Option<f64> {
    let trimmed = line.trim();
    if let Some(us_str) = trimmed.strip_prefix("out_time_us=") {
        let us: i64 = us_str.parse().ok()?;
        if us >= 0 {
            return Some(us as f64 / 1_000_000.0);
        }
    }
    if let Some(ms_str) = trimmed.strip_prefix("out_time_ms=") {
        // FFmpeg historically reports microseconds in `out_time_ms` too.
        let us: i64 = ms_str.parse().ok()?;
        if us >= 0 {
            return Some(us as f64 / 1_000_000.0);
        }
    }
    None
}

#[cfg(desktop)]
fn target_binary_name() -> String {
    let ext = if cfg!(windows) { ".exe" } else { "" };
    if let Some(triple) = option_env!("TAURI_ENV_TARGET_TRIPLE") {
        format!("ffmpeg-{triple}{ext}")
    } else {
        format!("ffmpeg{ext}")
    }
}

/// Locates the bundled FFmpeg sidecar (next to the executable), local dev `src-tauri/binaries/`,
/// `ARCO_FFMPEG_PATH`, or `ffmpeg` in `PATH`.
#[cfg(desktop)]
pub fn resolve_ffmpeg_path() -> AppResult<PathBuf> {
    if let Ok(explicit) = std::env::var("ARCO_FFMPEG_PATH") {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            return Ok(path);
        }
    }

    let plain_name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    let triple_name = target_binary_name();

    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        for name in [plain_name, triple_name.as_str()] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
        // Tauri dev / macOS bundle Resources or sibling binaries folder.
        let dev_bin = dir
            .join("..")
            .join("..")
            .join("binaries")
            .join(&triple_name);
        if dev_bin.is_file() {
            return Ok(dev_bin);
        }
    }

    if let Some(manifest_dir) = option_env!("CARGO_MANIFEST_DIR") {
        let bin_dir = PathBuf::from(manifest_dir).join("binaries");
        for name in [triple_name.as_str(), plain_name] {
            let candidate = bin_dir.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    // Fallback to system PATH if available.
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(plain_name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    Err(AppError::Export(
        "No se encontró el binario FFmpeg para exportar vídeo. En desarrollo ejecuta `npm run fetch:ffmpeg`.".to_string(),
    ))
}

#[cfg(desktop)]
pub fn run_ffmpeg_with_progress<F>(
    ffmpeg: &Path,
    args: &[String],
    duration_secs: f64,
    mut on_progress: F,
) -> AppResult<()>
where
    F: FnMut(f32),
{
    use std::io::{BufRead, BufReader, Read};
    use std::process::{Command, Stdio};

    let mut cmd = Command::new(ffmpeg);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|e| {
        AppError::Export(format!(
            "No se pudo iniciar FFmpeg ({}): {e}",
            ffmpeg.display()
        ))
    })?;

    let stderr_handle = child.stderr.take().map(|mut stderr| {
        std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = stderr.read_to_string(&mut buf);
            buf
        })
    });

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        let dur = duration_secs.max(0.1);
        for line in reader.lines().map_while(Result::ok) {
            if let Some(secs) = parse_ffmpeg_out_time_secs(&line) {
                on_progress((secs / dur).clamp(0.0, 1.0) as f32);
            }
        }
    }

    let status = child
        .wait()
        .map_err(|e| AppError::Export(format!("Error esperando a FFmpeg: {e}")))?;

    let stderr_text = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if !status.success() {
        let tail: String = stderr_text
            .lines()
            .rev()
            .take(8)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" | ");
        return Err(AppError::Export(format!(
            "FFmpeg falló (código {:?}): {}",
            status.code(),
            if tail.is_empty() {
                "error desconocido".to_string()
            } else {
                tail
            }
        )));
    }

    on_progress(1.0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::video::layout::{VideoAspectRatio, VideoLayoutPreset, compute_layout};

    #[test]
    fn collage_ffmpeg_args_include_universal_mp4_flags_and_cover_crop() {
        let (canvas, rects) = compute_layout(
            2,
            VideoAspectRatio::Portrait9x16,
            VideoLayoutPreset::VerticalStack,
            8,
        );
        let tracks = vec![
            CollageTrackInput {
                path: PathBuf::from("/proj/takes/v1.webm"),
                track_name: "Violín I".to_string(),
                alignment: VideoAlignment {
                    trim_start_ms: 1500.0,
                    pad_start_ms: 0.0,
                },
                mirrored: true,
                rect: rects[0],
            },
            CollageTrackInput {
                path: PathBuf::from("/proj/takes/v2.mp4"),
                track_name: "Violín II".to_string(),
                alignment: VideoAlignment {
                    trim_start_ms: 0.0,
                    pad_start_ms: 120.0,
                },
                mirrored: false,
                rect: rects[1],
            },
        ];

        let args = build_collage_ffmpeg_args(
            &tracks,
            Path::new("/tmp/mix.wav"),
            Path::new("/tmp/out.mp4"),
            canvas,
            "#111215",
            false,
            30,
            12.5,
            None,
        );

        let joined = args.join(" ");
        assert!(joined.contains("-c:v libx264"));
        assert!(joined.contains("-pix_fmt yuv420p"));
        assert!(joined.contains("-movflags +faststart"));
        assert!(joined.contains("-c:a aac"));
        assert!(joined.contains("-ar 48000"));
        assert!(joined.contains("-map [vout]"));
        assert!(joined.contains("-map 2:a"));
        assert!(joined.contains("trim=start=1.500000"));
        assert!(joined.contains("hflip"));
        assert!(joined.contains("tpad=start_duration=0.120000"));
        assert!(joined.contains("force_original_aspect_ratio=increase"));
        assert!(!joined.contains("drawtext="));
    }

    #[test]
    fn collage_ffmpeg_args_escape_labels_when_enabled() {
        let (canvas, rects) =
            compute_layout(1, VideoAspectRatio::Square1x1, VideoLayoutPreset::Single, 0);
        let tracks = vec![CollageTrackInput {
            path: PathBuf::from("/proj/takes/v1.mp4"),
            track_name: "Solo: Violín 100%".to_string(),
            alignment: VideoAlignment {
                trim_start_ms: 0.0,
                pad_start_ms: 0.0,
            },
            mirrored: false,
            rect: rects[0],
        }];
        let args = build_collage_ffmpeg_args(
            &tracks,
            Path::new("/tmp/mix.wav"),
            Path::new("/tmp/out.mp4"),
            canvas,
            "#000000",
            true,
            30,
            5.0,
            Some(Path::new("C:\\Windows\\Fonts\\arial.ttf")),
        );
        let fc_idx = args.iter().position(|a| a == "-filter_complex").unwrap();
        let fc = &args[fc_idx + 1];
        assert!(fc.contains("drawtext="));
        assert!(fc.contains("Solo\\: Violín 100\\%"));
        assert!(fc.contains("fontfile='C\\:/Windows/Fonts/arial.ttf'"));
    }

    #[test]
    fn individual_ffmpeg_args_support_track_audio_and_silent_modes() {
        let with_audio = build_individual_ffmpeg_args(
            Path::new("/proj/takes/v1.webm"),
            Some(Path::new("/tmp/stem.wav")),
            Path::new("/out/violin_1.mp4"),
            VideoAlignment {
                trim_start_ms: 820.0,
                pad_start_ms: 0.0,
            },
            true,
            30,
            10.0,
        );
        let joined_audio = with_audio.join(" ");
        assert!(joined_audio.contains("-map 1:a"));
        assert!(joined_audio.contains("-c:a aac"));
        assert!(joined_audio.contains("scale=trunc(iw/2)*2:trunc(ih/2)*2"));
        assert!(joined_audio.contains("trim=start=0.820000"));
        assert!(joined_audio.contains("hflip"));

        let silent = build_individual_ffmpeg_args(
            Path::new("/proj/takes/v1.webm"),
            None,
            Path::new("/out/violin_1.mp4"),
            VideoAlignment {
                trim_start_ms: 0.0,
                pad_start_ms: 0.0,
            },
            false,
            30,
            10.0,
        );
        assert!(silent.contains(&"-an".to_string()));
        assert!(!silent.contains(&"-c:a".to_string()));
    }

    #[test]
    fn parses_ffmpeg_progress_out_time() {
        assert_eq!(parse_ffmpeg_out_time_secs("out_time_us=2500000"), Some(2.5));
        assert_eq!(parse_ffmpeg_out_time_secs("out_time_us=N/A"), None);
        assert_eq!(parse_ffmpeg_out_time_secs("progress=continue"), None);
    }
}
