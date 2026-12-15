use std::collections::HashMap;
use std::fs::File;
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};
use url::Url;

use crate::db::Database;
use crate::models::{DashboardSummary, VideoWithPlaylists};
use crate::queue::{EnqueueItemInput, QueueManager};
use crate::security::resolve_safe_path;
use crate::storage::{
    ensure_storage_tree, get_storage_usage_summary, write_playlist_json_export,
};
use crate::youtube::{inspect_youtube_url, resolve_ffmpeg_binary, resolve_yt_dlp_binary};

struct SseStreamReader {
    rx: Receiver<String>,
    pending: Vec<u8>,
    offset: usize,
}

impl Read for SseStreamReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.offset < self.pending.len() {
            let avail = self.pending.len() - self.offset;
            let n = avail.min(buf.len());
            buf[..n].copy_from_slice(&self.pending[self.offset..self.offset + n]);
            self.offset += n;
            if self.offset >= self.pending.len() {
                self.pending.clear();
                self.offset = 0;
            }
            return Ok(n);
        }
        match self.rx.recv_timeout(Duration::from_secs(20)) {
            Ok(msg) => {
                self.pending = msg.into_bytes();
                self.offset = 0;
                self.read(buf)
            }
            Err(RecvTimeoutError::Timeout) => {
                self.pending = b": ping\n\n".to_vec();
                self.offset = 0;
                self.read(buf)
            }
            Err(RecvTimeoutError::Disconnected) => Ok(0),
        }
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn make_header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("valid header")
}

fn respond_json(req: Request, status: u16, value: &Value) {
    let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
    let resp = Response::from_data(body)
        .with_status_code(StatusCode(status))
        .with_header(make_header("Content-Type", "application/json; charset=utf-8"));
    let _ = req.respond(resp);
}

fn respond_error(req: Request, status: u16, msg: &str) {
    respond_json(req, status, &json!({ "error": msg }));
}

fn read_body_bytes(req: &mut Request, max_bytes: u64) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    req.as_reader()
        .take(max_bytes + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read request body: {}", e))?;
    if buf.len() as u64 > max_bytes {
        return Err("Request payload exceeds limit.".into());
    }
    Ok(buf)
}

fn read_json_body(req: &mut Request) -> Result<Value, String> {
    let bytes = read_body_bytes(req, 10 * 1024 * 1024)?;
    if bytes.is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_slice(&bytes).map_err(|e| format!("Invalid JSON body: {}", e))
}

fn header_value(req: &Request, name: &str) -> Option<String> {
    req.headers()
        .iter()
        .find(|h| h.field.as_str().to_string().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str().to_string())
}

fn mime_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "opus" => "audio/opus",
        "wav" => "audio/wav",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn serve_file(req: Request, file_path: &Path) {
    let Ok(file) = File::open(file_path) else {
        respond_error(req, 404, "File not found.");
        return;
    };
    let len = file.metadata().map(|m| m.len() as usize).ok();
    let mime = mime_for_path(file_path);
    let resp = Response::new(
        StatusCode(200),
        vec![make_header("Content-Type", mime)],
        file,
        len,
        None,
    );
    let _ = req.respond(resp);
}

fn serve_static(req: Request, path_str: &str, dist_dir: &Path) {
    let rel = path_str.trim_start_matches('/');
    let rel = if rel.is_empty() { "index.html" } else { rel };
    let decoded = percent_decode(rel);
    let segs: Vec<&str> = decoded.split('/').filter(|s| !s.is_empty()).collect();

    if !segs.is_empty() {
        if let Ok(candidate) = resolve_safe_path(dist_dir, &segs) {
            if candidate.is_file() {
                serve_file(req, &candidate);
                return;
            }
        }
    }

    // SPA fallback to index.html
    let index = dist_dir.join("index.html");
    if index.is_file() {
        serve_file(req, &index);
    } else {
        let html = "<!doctype html><html><body><h2>StudioTube UI dist/ missing</h2><p>Run <code>npm run build</code> before launching.</p></body></html>";
        let resp = Response::from_string(html)
            .with_status_code(StatusCode(200))
            .with_header(make_header("Content-Type", "text/html; charset=utf-8"));
        let _ = req.respond(resp);
    }
}

fn handle_request(
    mut req: Request,
    db: &Database,
    queue: &QueueManager,
    dist_dir: &Path,
) {
    let raw_url = req.url().to_string();
    let parsed_url = Url::parse(&format!("http://localhost{}", raw_url))
        .unwrap_or_else(|_| Url::parse("http://localhost/").expect("valid fallback url"));
    let path_str = parsed_url.path().to_string();
    let query: HashMap<String, String> = parsed_url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    let method = req.method().clone();

    if !path_str.starts_with("/api") {
        serve_static(req, &path_str, dist_dir);
        return;
    }

    // --- API ROUTES ---
    if method == Method::Get && path_str == "/api/health" {
        let settings = db.get_settings();
        let _ = ensure_storage_tree(Path::new(&settings.output_directory));
        respond_json(
            req,
            200,
            &json!({
                "ok": true,
                "ytDlp": resolve_yt_dlp_binary(),
                "ffmpeg": resolve_ffmpeg_binary(),
                "outputDirectory": settings.output_directory,
                "runtime": "rust-tauri"
            }),
        );
        return;
    }

    if method == Method::Get && path_str == "/api/dashboard" {
        let settings = db.get_settings();
        let videos = db.list_videos(false).unwrap_or_default();
        let playlists = db.list_playlists().unwrap_or_default();
        let jobs = db.list_download_jobs().unwrap_or_default();
        let storage = get_storage_usage_summary(Path::new(&settings.output_directory));
        let summary = DashboardSummary {
            downloaded_videos: videos.iter().filter(|v| v.is_downloaded).count(),
            total_videos: videos.len(),
            total_playlists: playlists.len(),
            active_downloads: jobs.iter().filter(|j| j.status == "downloading").count(),
            queued_downloads: jobs.iter().filter(|j| j.status == "queued").count(),
            paused_downloads: jobs.iter().filter(|j| j.status == "paused").count(),
            failed_downloads: jobs.iter().filter(|j| j.status == "failed").count(),
            completed_downloads: jobs.iter().filter(|j| j.status == "completed").count(),
            storage,
        };
        respond_json(req, 200, &serde_json::to_value(summary).unwrap_or(json!({})));
        return;
    }

    if method == Method::Post && path_str == "/api/metadata/inspect" {
        let body = match read_json_body(&mut req) {
            Ok(v) => v,
            Err(e) => return respond_error(req, 400, &e),
        };
        let mut urls: Vec<String> = Vec::new();
        if let Some(arr) = body.get("urls").and_then(|x| x.as_array()) {
            for item in arr {
                if let Some(s) = item.as_str() {
                    let t = s.trim();
                    if !t.is_empty() {
                        urls.push(t.to_string());
                    }
                }
            }
        } else if let Some(single) = body.get("url").and_then(|x| x.as_str()) {
            let t = single.trim();
            if !t.is_empty() {
                urls.push(t.to_string());
            }
        }
        urls.truncate(20);
        if urls.is_empty() {
            return respond_error(req, 400, "Provide at least one YouTube video or playlist URL.");
        }

        let mut results = Vec::new();
        let mut errors = Vec::new();
        for u in urls {
            match inspect_youtube_url(db, &u) {
                Ok(res) => results.push(res),
                Err(err) => errors.push(json!({ "url": u, "error": err })),
            }
        }
        if results.is_empty() && !errors.is_empty() {
            let first_err = errors[0]
                .get("error")
                .and_then(|e| e.as_str())
                .unwrap_or("Failed to inspect URL.");
            return respond_json(req, 400, &json!({ "error": first_err, "errors": errors }));
        }
        return respond_json(req, 200, &json!({ "results": results, "errors": errors }));
    }

    if method == Method::Get && path_str == "/api/videos" {
        let downloaded_only = query.get("downloaded").map(|s| s == "true").unwrap_or(false);
        let videos: Vec<VideoWithPlaylists> = db
            .list_videos(downloaded_only)
            .unwrap_or_default()
            .into_iter()
            .map(|v| {
                let playlist_ids = db.get_playlists_for_video(&v.id);
                VideoWithPlaylists {
                    video: v,
                    playlist_ids,
                }
            })
            .collect();
        return respond_json(req, 200, &serde_json::to_value(videos).unwrap_or(json!([])));
    }

    if method == Method::Post && path_str == "/api/videos/import-local" {
        let original_filename = header_value(&req, "x-file-name")
            .map(|s| percent_decode(&s))
            .unwrap_or_else(|| "media.mp4".into());
        let title = header_value(&req, "x-title")
            .map(|s| percent_decode(&s))
            .unwrap_or_else(|| original_filename.clone());
        let channel = header_value(&req, "x-channel")
            .map(|s| percent_decode(&s))
            .unwrap_or_else(|| "Local Library".into());
        let media_type = match header_value(&req, "x-media-type").as_deref() {
            Some("audio") => "audio",
            _ => "video",
        };
        let playlist_id = header_value(&req, "x-playlist-id").filter(|s| !s.trim().is_empty());

        let bytes = match read_body_bytes(&mut req, 250 * 1024 * 1024) {
            Ok(b) if !b.is_empty() => b,
            Ok(_) => return respond_error(req, 400, "Empty file upload."),
            Err(e) => return respond_error(req, 400, &e),
        };

        match queue.import_local_media(
            &title,
            &channel,
            media_type,
            &original_filename,
            &bytes,
            playlist_id.as_deref(),
        ) {
            Ok(video) => return respond_json(req, 201, &serde_json::to_value(video).unwrap_or(json!({}))),
            Err(e) => return respond_error(req, 400, &e),
        }
    }

    if let Some(vid) = path_str.strip_prefix("/api/media/") {
        let vid = percent_decode(vid);
        let Some(video) = db.get_video_by_id(&vid).ok().flatten() else {
            return respond_error(req, 404, "Video not found.");
        };
        let Some(media_path_str) = video.local_media_path else {
            return respond_error(req, 404, "Downloaded media file not found on disk.");
        };
        let media_path = PathBuf::from(&media_path_str);
        if !media_path.is_file() {
            return respond_error(req, 404, "Downloaded media file not found on disk.");
        }
        let settings = db.get_settings();
        let out_root_raw = PathBuf::from(&settings.output_directory);
        let out_root = out_root_raw.canonicalize().unwrap_or(out_root_raw);
        let media_canon = media_path.canonicalize().unwrap_or(media_path);
        let rel = media_canon
            .strip_prefix(&out_root)
            .ok()
            .map(|p| p.to_string_lossy().to_string());
        let Some(rel_str) = rel else {
            return respond_error(req, 403, "Access denied.");
        };
        let Ok(safe_file) = resolve_safe_path(&out_root, &[&rel_str]) else {
            return respond_error(req, 403, "Access denied.");
        };
        let Ok(mut file) = File::open(&safe_file) else {
            return respond_error(req, 404, "Media file unreadable.");
        };
        let total_size = file.metadata().map(|m| m.len()).unwrap_or(0);
        let mime = mime_for_path(&safe_file);

        if let Some(range_hdr) = header_value(&req, "range") {
            let spec = range_hdr.trim().trim_start_matches("bytes=");
            let parts: Vec<&str> = spec.split('-').collect();
            let start = parts.first().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
            let end = parts
                .get(1)
                .and_then(|s| if s.is_empty() { None } else { s.parse::<u64>().ok() })
                .unwrap_or_else(|| total_size.saturating_sub(1));

            if total_size == 0 || start >= total_size || end >= total_size || start > end {
                let resp = Response::new(
                    StatusCode(416),
                    vec![make_header("Content-Range", &format!("bytes */{}", total_size))],
                    Cursor::new(Vec::<u8>::new()),
                    Some(0),
                    None,
                );
                let _ = req.respond(resp);
                return;
            }
            let chunk_len = (end - start + 1) as usize;
            if file.seek(SeekFrom::Start(start)).is_err() {
                return respond_error(req, 500, "Seek error.");
            }
            let resp = Response::new(
                StatusCode(206),
                vec![
                    make_header("Content-Range", &format!("bytes {}-{}/{}", start, end, total_size)),
                    make_header("Accept-Ranges", "bytes"),
                    make_header("Content-Type", mime),
                ],
                file.take(chunk_len as u64),
                Some(chunk_len),
                None,
            );
            let _ = req.respond(resp);
            return;
        }

        let resp = Response::new(
            StatusCode(200),
            vec![
                make_header("Content-Type", mime),
                make_header("Accept-Ranges", "bytes"),
            ],
            file,
            Some(total_size as usize),
            None,
        );
        let _ = req.respond(resp);
        return;
    }

    if let Some(yt_id_raw) = path_str.strip_prefix("/api/thumbnails/") {
        let yt_id: String = percent_decode(yt_id_raw)
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        let settings = db.get_settings();
        if let Ok(thumb_dir) = resolve_safe_path(Path::new(&settings.output_directory), &["Thumbnails"]) {
            for ext in ["jpg", "webp", "png"] {
                if let Ok(cand) = resolve_safe_path(&thumb_dir, &[&format!("{}.{}", yt_id, ext)]) {
                    if cand.is_file() {
                        serve_file(req, &cand);
                        return;
                    }
                }
            }
        }
        respond_error(req, 404, "Thumbnail not found.");
        return;
    }

    // /api/videos/:id or /api/videos/:id/sidecar/:type
    if let Some(rest) = path_str.strip_prefix("/api/videos/") {
        let segs: Vec<String> = rest.split('/').map(percent_decode).collect();
        if segs.len() == 3 && segs[1] == "sidecar" && method == Method::Get {
            let Some(video) = db.get_video_by_id(&segs[0]).ok().flatten() else {
                return respond_error(req, 404, "Video not found.");
            };
            let target = if segs[2] == "description" {
                video.local_description_path
            } else {
                video.local_metadata_path
            };
            let Some(tp) = target else {
                return respond_error(req, 404, "Sidecar file not found.");
            };
            let p = PathBuf::from(&tp);
            if !p.is_file() {
                return respond_error(req, 404, "Sidecar file not found.");
            }
            let fname = p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("sidecar.txt")
                .to_string();
            let Ok(file) = File::open(&p) else {
                return respond_error(req, 404, "Cannot open sidecar.");
            };
            let len = file.metadata().map(|m| m.len() as usize).ok();
            let resp = Response::new(
                StatusCode(200),
                vec![
                    make_header("Content-Type", mime_for_path(&p)),
                    make_header("Content-Disposition", &format!("attachment; filename=\"{}\"", fname)),
                ],
                file,
                len,
                None,
            );
            let _ = req.respond(resp);
            return;
        }

        if segs.len() == 1 && method == Method::Delete {
            let vid = &segs[0];
            let delete_record = query.get("deleteRecord").map(|s| s == "true").unwrap_or(false);
            let Some(video) = db.get_video_by_id(vid).ok().flatten() else {
                return respond_error(req, 404, "Video not found.");
            };
            if let Some(ref lp) = video.local_media_path {
                let p = PathBuf::from(lp);
                if p.is_file() {
                    let _ = std::fs::remove_file(p);
                }
            }
            if delete_record {
                let _ = db.delete_video(vid);
                return respond_json(req, 200, &json!({ "deleted": true, "recordRemoved": true }));
            }
            let updated = db.mark_video_deleted_media(vid).ok().flatten();
            return respond_json(req, 200, &json!({ "deleted": true, "video": updated }));
        }
    }

    // Playlists collection
    if path_str == "/api/playlists" {
        if method == Method::Get {
            let list = db.list_playlists().unwrap_or_default();
            return respond_json(req, 200, &serde_json::to_value(list).unwrap_or(json!([])));
        }
        if method == Method::Post {
            let body = match read_json_body(&mut req) {
                Ok(v) => v,
                Err(e) => return respond_error(req, 400, &e),
            };
            let name = body.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
            if name.is_empty() {
                return respond_error(req, 400, "Playlist name is required.");
            }
            let desc = body.get("description").and_then(|v| v.as_str()).unwrap_or("");
            let creator = body.get("creator").and_then(|v| v.as_str()).unwrap_or("StudioTube User");
            let source_url = body.get("sourceUrl").and_then(|v| v.as_str());
            let yt_pl_id = body.get("youtubePlaylistId").and_then(|v| v.as_str());
            let cover = body.get("coverThumbnail").and_then(|v| v.as_str());
            let total_views = body.get("totalViews").and_then(|v| v.as_i64());

            let created = match db.create_playlist(name, desc, creator, source_url, yt_pl_id, cover, total_views) {
                Ok(p) => p,
                Err(e) => return respond_error(req, 500, &e),
            };
            if let Some(arr) = body.get("videoIds").and_then(|v| v.as_array()) {
                for vid in arr.iter().filter_map(|x| x.as_str()) {
                    let _ = db.add_video_to_playlist(&created.playlist.id, vid);
                }
            }
            let full = db.get_playlist_with_items(&created.playlist.id).ok().flatten().unwrap_or(created);
            let settings = db.get_settings();
            let _ = write_playlist_json_export(&full, Path::new(&settings.output_directory));
            return respond_json(req, 201, &serde_json::to_value(full).unwrap_or(json!({})));
        }
    }

    if let Some(rest) = path_str.strip_prefix("/api/playlists/") {
        let segs: Vec<String> = rest.split('/').map(percent_decode).collect();
        let pid = &segs[0];

        if segs.len() == 1 {
            if method == Method::Get {
                let Some(pl) = db.get_playlist_with_items(pid).ok().flatten() else {
                    return respond_error(req, 404, "Playlist not found.");
                };
                return respond_json(req, 200, &serde_json::to_value(pl).unwrap_or(json!({})));
            }
            if method == Method::Patch {
                let body = match read_json_body(&mut req) {
                    Ok(v) => v,
                    Err(e) => return respond_error(req, 400, &e),
                };
                let updated = db
                    .update_playlist(
                        pid,
                        body.get("name").and_then(|v| v.as_str()),
                        body.get("description").and_then(|v| v.as_str()),
                        body.get("creator").and_then(|v| v.as_str()),
                    )
                    .ok()
                    .flatten();
                let Some(full) = updated else {
                    return respond_error(req, 404, "Playlist not found.");
                };
                let settings = db.get_settings();
                let _ = write_playlist_json_export(&full, Path::new(&settings.output_directory));
                return respond_json(req, 200, &serde_json::to_value(full).unwrap_or(json!({})));
            }
            if method == Method::Delete {
                let Some(_) = db.get_playlist_with_items(pid).ok().flatten() else {
                    return respond_error(req, 404, "Playlist not found.");
                };
                let _ = db.delete_playlist(pid);
                return respond_json(req, 200, &json!({ "deleted": true }));
            }
        }

        if segs.len() == 2 && segs[1] == "items" && method == Method::Post {
            let Some(_) = db.get_playlist_with_items(pid).ok().flatten() else {
                return respond_error(req, 404, "Playlist not found.");
            };
            let body = match read_json_body(&mut req) {
                Ok(v) => v,
                Err(e) => return respond_error(req, 400, &e),
            };
            let mut ids: Vec<String> = Vec::new();
            if let Some(arr) = body.get("videoIds").and_then(|x| x.as_array()) {
                for v in arr.iter().filter_map(|x| x.as_str()) {
                    ids.push(v.to_string());
                }
            } else if let Some(single) = body.get("videoId").and_then(|x| x.as_str()) {
                ids.push(single.to_string());
            }
            let mut added_count = 0usize;
            let mut dup_count = 0usize;
            for vid in ids {
                if let Ok((added, dup)) = db.add_video_to_playlist(pid, &vid) {
                    if added { added_count += 1; }
                    if dup { dup_count += 1; }
                }
            }
            let updated = db.get_playlist_with_items(pid).ok().flatten();
            if let Some(ref pl) = updated {
                let settings = db.get_settings();
                let _ = write_playlist_json_export(pl, Path::new(&settings.output_directory));
            }
            return respond_json(
                req,
                200,
                &json!({ "addedCount": added_count, "duplicateCount": dup_count, "playlist": updated }),
            );
        }

        if segs.len() == 3 && segs[1] == "items" && method == Method::Delete {
            let _ = db.remove_video_from_playlist(pid, &segs[2]);
            let updated = db.get_playlist_with_items(pid).ok().flatten();
            if let Some(ref pl) = updated {
                let settings = db.get_settings();
                let _ = write_playlist_json_export(pl, Path::new(&settings.output_directory));
            }
            return respond_json(req, 200, &json!({ "playlist": updated }));
        }

        if segs.len() == 2 && segs[1] == "move-item" && method == Method::Post {
            let body = match read_json_body(&mut req) {
                Ok(v) => v,
                Err(e) => return respond_error(req, 400, &e),
            };
            let Some(to_pid) = body.get("toPlaylistId").and_then(|v| v.as_str()) else {
                return respond_error(req, 400, "toPlaylistId and videoId are required.");
            };
            let Some(vid) = body.get("videoId").and_then(|v| v.as_str()) else {
                return respond_error(req, 400, "toPlaylistId and videoId are required.");
            };
            let (moved, dup_in_target) = db
                .move_video_between_playlists(pid, to_pid, vid)
                .unwrap_or((false, false));
            let settings = db.get_settings();
            let from_up = db.get_playlist_with_items(pid).ok().flatten();
            let to_up = db.get_playlist_with_items(to_pid).ok().flatten();
            if let Some(ref pl) = from_up {
                let _ = write_playlist_json_export(pl, Path::new(&settings.output_directory));
            }
            if let Some(ref pl) = to_up {
                let _ = write_playlist_json_export(pl, Path::new(&settings.output_directory));
            }
            return respond_json(
                req,
                200,
                &json!({
                    "moved": moved,
                    "duplicateInTarget": dup_in_target,
                    "fromPlaylist": from_up,
                    "toPlaylist": to_up
                }),
            );
        }

        if segs.len() == 2 && segs[1] == "reorder" && method == Method::Put {
            let body = match read_json_body(&mut req) {
                Ok(v) => v,
                Err(e) => return respond_error(req, 400, &e),
            };
            let Some(arr) = body.get("orderedVideoIds").and_then(|v| v.as_array()) else {
                return respond_error(req, 400, "orderedVideoIds array is required.");
            };
            let ordered: Vec<String> = arr
                .iter()
                .filter_map(|x| x.as_str().map(str::to_string))
                .collect();
            let _ = db.reorder_playlist_items(pid, &ordered);
            let Some(updated) = db.get_playlist_with_items(pid).ok().flatten() else {
                return respond_error(req, 404, "Playlist not found.");
            };
            let settings = db.get_settings();
            let _ = write_playlist_json_export(&updated, Path::new(&settings.output_directory));
            return respond_json(req, 200, &serde_json::to_value(updated).unwrap_or(json!({})));
        }

        if segs.len() == 2 && segs[1] == "download-all" && method == Method::Post {
            let Some(pl) = db.get_playlist_with_items(pid).ok().flatten() else {
                return respond_error(req, 404, "Playlist not found.");
            };
            let body = read_json_body(&mut req).unwrap_or_else(|_| json!({}));
            let include_dl = body
                .get("includeDownloaded")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let quality = body.get("quality").and_then(|v| v.as_str()).map(str::to_string);
            let format = body.get("format").and_then(|v| v.as_str()).map(str::to_string);
            let audio_only = body.get("audioOnly").and_then(|v| v.as_bool());

            let candidates: Vec<EnqueueItemInput> = pl
                .items
                .into_iter()
                .filter(|item| include_dl || !item.video.is_downloaded)
                .map(|item| EnqueueItemInput {
                    video_id: item.video.id,
                    playlist_id: Some(pid.to_string()),
                    quality: quality.clone(),
                    format: format.clone(),
                    audio_only,
                })
                .collect();
            if candidates.is_empty() {
                return respond_json(
                    req,
                    200,
                    &json!({ "jobs": [], "message": "All videos in this playlist are already downloaded." }),
                );
            }
            let jobs = queue.enqueue(&candidates);
            return respond_json(req, 201, &json!({ "jobs": jobs }));
        }
    }

    // Queue & History
    if path_str == "/api/queue" {
        if method == Method::Get {
            let jobs = db.list_download_jobs().unwrap_or_default();
            return respond_json(req, 200, &serde_json::to_value(jobs).unwrap_or(json!([])));
        }
        if method == Method::Post {
            let body = match read_json_body(&mut req) {
                Ok(v) => v,
                Err(e) => return respond_error(req, 400, &e),
            };
            let Some(arr) = body.get("items").and_then(|v| v.as_array()) else {
                return respond_error(req, 400, "Provide at least one item to enqueue.");
            };
            let items: Vec<EnqueueItemInput> = arr
                .iter()
                .filter_map(|x| serde_json::from_value::<EnqueueItemInput>(x.clone()).ok())
                .collect();
            if items.is_empty() {
                return respond_error(req, 400, "Provide at least one item to enqueue.");
            }
            let jobs = queue.enqueue(&items);
            return respond_json(req, 201, &json!({ "jobs": jobs }));
        }
    }

    if path_str == "/api/queue/stream" && method == Method::Get {
        let rx = queue.subscribe_sse();
        let reader = SseStreamReader {
            rx,
            pending: Vec::new(),
            offset: 0,
        };
        let resp = Response::new(
            StatusCode(200),
            vec![
                make_header("Content-Type", "text/event-stream; charset=utf-8"),
                make_header("Cache-Control", "no-cache"),
                make_header("Connection", "keep-alive"),
            ],
            reader,
            None,
            None,
        );
        let _ = req.respond(resp);
        return;
    }

    if let Some(rest) = path_str.strip_prefix("/api/queue/") {
        let segs: Vec<String> = rest.split('/').map(percent_decode).collect();
        let jid = &segs[0];

        if segs.len() == 2 && method == Method::Post {
            let res = match segs[1].as_str() {
                "pause" => queue.pause(jid),
                "resume" => queue.resume(jid),
                "retry" => queue.retry(jid),
                "cancel" => queue.cancel(jid),
                _ => None,
            };
            let Some(job) = res else {
                return respond_error(req, 404, "Job not found.");
            };
            return respond_json(req, 200, &serde_json::to_value(job).unwrap_or(json!({})));
        }

        if segs.len() == 1 && method == Method::Delete {
            if db.get_download_job(jid).ok().flatten().is_none() {
                return respond_error(req, 404, "Job not found.");
            }
            queue.remove_job(jid);
            return respond_json(req, 200, &json!({ "deleted": true }));
        }
    }

    if path_str == "/api/history" && method == Method::Delete {
        let _ = db.clear_finished_history();
        return respond_json(req, 200, &json!({ "cleared": true }));
    }

    if path_str == "/api/settings" {
        if method == Method::Get {
            return respond_json(
                req,
                200,
                &serde_json::to_value(db.get_settings()).unwrap_or(json!({})),
            );
        }
        if method == Method::Put {
            let body = match read_json_body(&mut req) {
                Ok(v) => v,
                Err(e) => return respond_error(req, 400, &e),
            };
            match db.update_settings(&body) {
                Ok(updated) => {
                    let _ = ensure_storage_tree(Path::new(&updated.output_directory));
                    queue.schedule();
                    return respond_json(
                        req,
                        200,
                        &serde_json::to_value(updated).unwrap_or(json!({})),
                    );
                }
                Err(e) => return respond_error(req, 400, &e),
            }
        }
    }

    if path_str == "/api/settings/cookies" {
        if method == Method::Post {
            let body = match read_json_body(&mut req) {
                Ok(v) => v,
                Err(e) => return respond_error(req, 400, &e),
            };
            let content = body.get("content").and_then(|v| v.as_str()).unwrap_or("");
            if content.trim().is_empty() {
                return respond_error(req, 400, "Provide Netscape cookies.txt content.");
            }
            let has_tab_rows = content
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.starts_with('#'))
                .any(|l| l.split('\t').count() >= 6);
            if !has_tab_rows && !content.contains("Netscape HTTP Cookie File") {
                return respond_error(
                    req,
                    400,
                    "Invalid cookies format. Export using a Netscape HTTP Cookie File extension.",
                );
            }
            if let Err(e) = std::fs::write(db.cookies_path(), content) {
                return respond_error(req, 500, &e.to_string());
            }
            return respond_json(
                req,
                200,
                &serde_json::to_value(db.get_settings()).unwrap_or(json!({})),
            );
        }
        if method == Method::Delete {
            let cp = db.cookies_path();
            if cp.is_file() {
                let _ = std::fs::remove_file(cp);
            }
            return respond_json(
                req,
                200,
                &serde_json::to_value(db.get_settings()).unwrap_or(json!({})),
            );
        }
    }

    respond_error(req, 404, "Endpoint not found.");
}

pub fn start_embedded_server(
    db: Database,
    queue: QueueManager,
    dist_dir: PathBuf,
) -> Result<u16, String> {
    let server = Server::http("127.0.0.1:0")
        .map_err(|e| format!("Failed to bind local StudioTube server: {}", e))?;
    let port = server
        .server_addr()
        .to_ip()
        .map(|addr| addr.port())
        .ok_or_else(|| "Failed to read bound port".to_string())?;

    let server_arc = Arc::new(server);
    thread::spawn(move || {
        for req in server_arc.incoming_requests() {
            let db_c = db.clone();
            let q_c = queue.clone();
            let dist_c = dist_dir.clone();
            thread::spawn(move || {
                handle_request(req, &db_c, &q_c, &dist_c);
            });
        }
    });

    Ok(port)
}
