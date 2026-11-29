use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use tauri::http::{Method, Request, Response, StatusCode, header::*};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};

use crate::error::lock_mutex;
use crate::project::takes_dir;
use crate::state::AppState;
use crate::video::is_safe_take_file_name;

const MAX_RESPONSE_BYTES: u64 = 1024 * 1024;

pub(crate) fn serve<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| {
            let state = app.try_state::<AppState>().ok_or(StatusCode::NOT_FOUND)?;
            let dir = lock_mutex(&state.0.project_dir, "project_dir")
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
                .clone();
            #[cfg(mobile)]
            let dir =
                crate::project::library_project_dir(&state.0.projects_root, &dir.to_string_lossy())
                    .map_err(|_| StatusCode::FORBIDDEN)?;
            video_response(&request, &dir)
        })();

        let response = result.unwrap_or_else(|status| {
            let mut response = Response::new(Vec::new());
            *response.status_mut() = status;
            response
        });
        responder.respond(response);
    });
}

fn resolve_video(
    project_dir: &Path,
    uri_path: &str,
) -> Result<(PathBuf, &'static str), StatusCode> {
    let encoded_name = uri_path.strip_prefix('/').ok_or(StatusCode::FORBIDDEN)?;
    let name = percent_encoding::percent_decode_str(encoded_name)
        .decode_utf8()
        .map_err(|_| StatusCode::FORBIDDEN)?;
    if !is_safe_take_file_name(&name) || name.contains([':', '\0']) {
        return Err(StatusCode::FORBIDDEN);
    }
    let mime = match name.rsplit_once('.') {
        Some((_, ext)) if ext.eq_ignore_ascii_case("mp4") => "video/mp4",
        Some((_, ext)) if ext.eq_ignore_ascii_case("webm") => "video/webm",
        Some((_, ext)) if ext.eq_ignore_ascii_case("wav") => "audio/wav",
        _ => return Err(StatusCode::FORBIDDEN),
    };

    let takes = takes_dir(
        &project_dir
            .canonicalize()
            .map_err(|_| StatusCode::NOT_FOUND)?,
    );
    let path = takes.join(name.as_ref());
    let canonical = path.canonicalize().map_err(|_| StatusCode::NOT_FOUND)?;
    if canonical.parent() != Some(takes.as_path())
        || !fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_file())
    {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok((canonical, mime))
}

fn parse_range(value: &HeaderValue, size: u64) -> Option<(u64, u64)> {
    let last = size.checked_sub(1)?;
    let (start, end) = value
        .to_str()
        .ok()?
        .strip_prefix("bytes=")?
        .split_once('-')?;
    if !start
        .bytes()
        .chain(end.bytes())
        .all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    if start.is_empty() {
        let suffix = end.parse::<u64>().ok()?;
        return (suffix > 0).then_some((size.saturating_sub(suffix), last));
    }
    let start = start.parse::<u64>().ok()?;
    let end = if end.is_empty() {
        last
    } else {
        end.parse::<u64>().ok()?.min(last)
    };
    (start <= end).then_some((start, end))
}

fn video_response(
    request: &Request<Vec<u8>>,
    project_dir: &Path,
) -> Result<Response<Vec<u8>>, StatusCode> {
    let head = request.method() == Method::HEAD;
    if !head && request.method() != Method::GET {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    let (path, mime) = resolve_video(project_dir, request.uri().path())?;
    let mut file = File::open(path).map_err(|_| StatusCode::NOT_FOUND)?;
    let io_error = |_| StatusCode::INTERNAL_SERVER_ERROR;
    let size = file.metadata().map_err(io_error)?.len();
    let mut response = Response::builder()
        .header(ACCEPT_RANGES, "bytes")
        .header(CACHE_CONTROL, "no-store")
        .header(CONTENT_TYPE, mime)
        .header(X_CONTENT_TYPE_OPTIONS, "nosniff");
    let mut length = size;
    let mut start = 0;

    if !head {
        // shortcut: Tauri buffers each response, so large GETs start with one range until the protocol supports streaming bodies.
        let range = request.headers().get(RANGE);
        if range.is_some() || size > MAX_RESPONSE_BYTES {
            let bounds = match range {
                Some(value) => parse_range(value, size),
                None => Some((0, size - 1)),
            };
            let Some((first, last)) = bounds else {
                return response
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(CONTENT_RANGE, format!("bytes */{size}"))
                    .header(CONTENT_LENGTH, 0)
                    .body(Vec::new())
                    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR);
            };
            start = first;
            length = (last - first + 1).min(MAX_RESPONSE_BYTES);
            response = response.status(StatusCode::PARTIAL_CONTENT).header(
                CONTENT_RANGE,
                format!("bytes {start}-{}/{size}", start + length - 1),
            );
        }
    }

    let mut body = Vec::new();
    if !head {
        body.resize(length as usize, 0);
        file.seek(SeekFrom::Start(start)).map_err(io_error)?;
        file.read_exact(&mut body).map_err(io_error)?;
    }
    response
        .header(CONTENT_LENGTH, length)
        .body(body)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn with_takes(test: impl FnOnce(&Path)) {
        let project = std::env::temp_dir().join(format!("arco_preview_test_{}", Uuid::new_v4()));
        fs::create_dir_all(takes_dir(&project)).unwrap();
        test(&project);
        fs::remove_dir_all(project).unwrap();
    }

    #[test]
    fn resolves_only_video_basenames_in_takes() {
        with_takes(|project| {
            fs::write(takes_dir(project).join("take 1.webm"), b"clip").unwrap();
            fs::write(takes_dir(project).join("take.wav"), b"audio").unwrap();
            fs::write(takes_dir(project).join("notes.txt"), b"secret").unwrap();
            fs::write(project.join("other.mp4"), b"outside").unwrap();
            fs::create_dir(takes_dir(project).join("folder.mp4")).unwrap();
            let (path, mime) = resolve_video(project, "/take%201.webm").unwrap();
            assert_eq!(mime, "video/webm");
            assert_eq!(
                path,
                project.canonicalize().unwrap().join("takes/take 1.webm")
            );
            let (_, wav_mime) = resolve_video(project, "/take.wav").unwrap();
            assert_eq!(wav_mime, "audio/wav");
            for path in [
                "/../other.mp4",
                "/%2e%2e%2fother.mp4",
                "/%2e%2e%5cother.mp4",
                "/nested/clip.mp4",
                "/C%3aoutside.mp4",
                "/notes.txt",
                "/folder.mp4",
            ] {
                assert_eq!(
                    resolve_video(project, path),
                    Err(StatusCode::FORBIDDEN),
                    "{path}"
                );
            }
            assert_eq!(
                resolve_video(project, "/other.mp4"),
                Err(StatusCode::NOT_FOUND)
            );
        });
    }

    #[cfg(unix)]
    #[test]
    fn rejects_linked_files_and_linked_takes_directories() {
        use std::os::unix::fs::symlink;

        with_takes(|project| {
            let outside = project.join("outside");
            fs::create_dir(&outside).unwrap();
            let video = outside.join("clip.mp4");
            fs::write(&video, b"clip").unwrap();
            symlink(&video, takes_dir(project).join("clip.mp4")).unwrap();
            assert_eq!(
                resolve_video(project, "/clip.mp4"),
                Err(StatusCode::FORBIDDEN)
            );

            fs::rename(takes_dir(project), project.join("old_takes")).unwrap();
            symlink(outside, takes_dir(project)).unwrap();
            assert_eq!(
                resolve_video(project, "/clip.mp4"),
                Err(StatusCode::FORBIDDEN)
            );
        });
    }

    #[test]
    fn parses_single_ranges_and_rejects_invalid_bounds() {
        for (value, expected) in [
            ("bytes=2-5", Some((2, 5))),
            ("bytes=2-", Some((2, 9))),
            ("bytes=2-30", Some((2, 9))),
            ("bytes=-3", Some((7, 9))),
            ("bytes=-30", Some((0, 9))),
            ("bytes=-0", None),
            ("bytes=10-", None),
            ("bytes=5-4", None),
            ("bytes=1-2,3-4", None),
            ("bytes=+2-3", None),
            ("items=1-2", None),
        ] {
            assert_eq!(
                parse_range(&HeaderValue::from_static(value), 10),
                expected,
                "{value}"
            );
        }
        assert_eq!(parse_range(&HeaderValue::from_static("bytes=0-"), 0), None);
    }

    #[test]
    fn returns_media_headers_and_requested_slice() {
        with_takes(|project| {
            fs::write(takes_dir(project).join("clip.mp4"), b"0123456789").unwrap();
            let request = |method, range: Option<&str>| {
                let mut request = Request::builder().method(method).uri("/clip.mp4");
                if let Some(range) = range {
                    request = request.header(RANGE, range);
                }
                video_response(&request.body(Vec::new()).unwrap(), project).unwrap()
            };
            let response = request(Method::GET, Some("bytes=2-5"));
            assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(response.headers()[ACCEPT_RANGES], "bytes");
            assert_eq!(response.headers()[CONTENT_TYPE], "video/mp4");
            assert_eq!(response.headers()[CONTENT_RANGE], "bytes 2-5/10");
            assert_eq!(response.headers()[CONTENT_LENGTH], "4");
            assert_eq!(response.body(), b"2345");

            let response = request(Method::GET, Some("bytes=10-"));
            assert_eq!(response.status(), StatusCode::RANGE_NOT_SATISFIABLE);
            assert_eq!(response.headers()[CONTENT_RANGE], "bytes */10");
            assert!(response.body().is_empty());

            let response = request(Method::HEAD, None);
            assert_eq!(response.headers()[CONTENT_LENGTH], "10");
            assert!(response.body().is_empty());
            let response = request(Method::GET, None);
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.body(), b"0123456789");
        });
    }

    #[test]
    fn bounds_large_responses_and_can_read_the_next_chunk() {
        with_takes(|project| {
            let path = takes_dir(project).join("clip.mp4");
            let mut bytes = vec![0; MAX_RESPONSE_BYTES as usize];
            bytes.extend_from_slice(b"next");
            fs::write(path, bytes).unwrap();
            for range in [None, Some("bytes=0-")] {
                let mut request = Request::builder().uri("/clip.mp4");
                if let Some(range) = range {
                    request = request.header(RANGE, range);
                }
                let response = video_response(&request.body(Vec::new()).unwrap(), project).unwrap();
                assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
                assert_eq!(response.body().len() as u64, MAX_RESPONSE_BYTES);
            }
            let request = Request::builder()
                .uri("/clip.mp4")
                .header(RANGE, format!("bytes={MAX_RESPONSE_BYTES}-"))
                .body(Vec::new())
                .unwrap();
            assert_eq!(video_response(&request, project).unwrap().body(), b"next");
        });
    }
}
