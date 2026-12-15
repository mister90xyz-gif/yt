use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::Value;

use crate::db::{now_iso, Database};
use crate::models::{DownloadJobRecord, VideoRecord};
use crate::security::{render_filename_template, resolve_safe_path, sanitize_filename};
use crate::storage::{
    get_media_target_dir, save_thumbnail_file, write_playlist_json_export, write_video_sidecars,
};
use crate::youtube::{resolve_ffmpeg_binary, resolve_yt_dlp_binary};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueItemInput {
    pub video_id: String,
    pub playlist_id: Option<String>,
    pub quality: Option<String>,
    pub format: Option<String>,
    pub audio_only: Option<bool>,
}

struct QueueInner {
    active_pids: HashMap<String, u32>,
    paused_by_user: HashSet<String>,
    canceled_by_user: HashSet<String>,
    sse_clients: Vec<SyncSender<String>>,
    last_launch_ms: u128,
}

#[derive(Clone)]
pub struct QueueManager {
    pub db: Database,
    inner: Arc<Mutex<QueueInner>>,
}

fn current_epoch_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn build_quality_format_args(quality: &str, format: &str, audio_only: bool) -> Vec<String> {
    if audio_only {
        let lower = format.to_lowercase();
        let safe_audio = match lower.as_str() {
            "mp3" | "m4a" | "opus" | "wav" | "flac" => lower,
            _ => "mp3".to_string(),
        };
        return vec![
            "-f".into(),
            "bestaudio/best".into(),
            "-x".into(),
            "--audio-format".into(),
            safe_audio,
            "--audio-quality".into(),
            "0".into(),
        ];
    }

    let digits: String = quality.chars().filter(|c| c.is_ascii_digit()).collect();
    let max_height = digits.parse::<i64>().unwrap_or(1080);
    let lower = format.to_lowercase();
    let safe_container = match lower.as_str() {
        "mp4" | "mkv" | "webm" => lower,
        _ => "mp4".to_string(),
    };

    let selector = if quality.eq_ignore_ascii_case("best") {
        "bestvideo+bestaudio/best".to_string()
    } else {
        format!(
            "bestvideo[height<={}]+bestaudio/best[height<={}]/best",
            max_height, max_height
        )
    };

    vec![
        "-f".into(),
        selector,
        "--merge-output-format".into(),
        safe_container,
    ]
}

fn extract_friendly_error(stderr: &str) -> String {
    let last_err = stderr
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with("ERROR:"))
        .last()
        .unwrap_or_else(|| stderr.trim());

    if last_err.contains("Sign in to confirm") {
        return "YouTube requested sign-in verification. Upload your authorized cookies.txt in Settings to download.".into();
    }
    if last_err.contains("Private video") {
        return "This video is private. Authorize with an account cookies.txt that has access.".into();
    }
    if last_err.contains("Video unavailable") {
        return "This video is unavailable or removed by the creator.".into();
    }

    let cleaned = last_err
        .trim_start_matches("ERROR:")
        .trim()
        .chars()
        .take(280)
        .collect::<String>();
    if cleaned.is_empty() {
        "Download failed.".into()
    } else {
        cleaned
    }
}

fn terminate_pid(pid: u32) {
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(unix))]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

impl QueueManager {
    pub fn new(db: Database) -> Self {
        Self {
            db,
            inner: Arc::new(Mutex::new(QueueInner {
                active_pids: HashMap::new(),
                paused_by_user: HashSet::new(),
                canceled_by_user: HashSet::new(),
                sse_clients: Vec::new(),
                last_launch_ms: 0,
            })),
        }
    }

    pub fn subscribe_sse(&self) -> Receiver<String> {
        let (tx, rx) = mpsc::sync_channel::<String>(128);
        let jobs = self.db.list_download_jobs().unwrap_or_default();
        if let Ok(json_str) = serde_json::to_string(&jobs) {
            let _ = tx.try_send(format!("event: queue_snapshot\ndata: {}\n\n", json_str));
        }
        if let Ok(mut guard) = self.inner.lock() {
            guard.sse_clients.push(tx);
        }
        rx
    }

    pub fn broadcast_event(&self, event: &str, payload: &Value) {
        let frame = format!("event: {}\ndata: {}\n\n", event, payload);
        if let Ok(mut guard) = self.inner.lock() {
            guard.sse_clients.retain(|tx| match tx.try_send(frame.clone()) {
                Err(TrySendError::Disconnected(_)) => false,
                _ => true,
            });
        }
    }

    pub fn broadcast_snapshot(&self) {
        let jobs = self.db.list_download_jobs().unwrap_or_default();
        if let Ok(val) = serde_json::to_value(jobs) {
            self.broadcast_event("queue_snapshot", &val);
        }
    }

    pub fn enqueue(&self, items: &[EnqueueItemInput]) -> Vec<DownloadJobRecord> {
        let settings = self.db.get_settings();
        let mut created = Vec::new();
        for item in items {
            let Ok(Some(video)) = self.db.get_video_by_id(&item.video_id) else {
                continue;
            };
            let audio_only = item.audio_only.unwrap_or(settings.audio_only_default);
            let quality = item
                .quality
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(if audio_only {
                    "Audio Only"
                } else {
                    &settings.default_quality
                });
            let format = item
                .format
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(if audio_only {
                    &settings.default_audio_format
                } else {
                    &settings.default_video_format
                });
            if let Ok(job) = self.db.create_download_job(
                &video,
                item.playlist_id.as_deref(),
                quality,
                format,
                audio_only,
            ) {
                created.push(job);
            }
        }
        self.broadcast_snapshot();
        self.schedule();
        created
    }

    pub fn pause(&self, job_id: &str) -> Option<DownloadJobRecord> {
        let mut job = self.db.get_download_job(job_id).ok().flatten()?;
        let pid_opt = {
            let mut guard = self.inner.lock().ok()?;
            if let Some(&pid) = guard.active_pids.get(job_id) {
                guard.paused_by_user.insert(job_id.to_string());
                Some(pid)
            } else {
                None
            }
        };
        if let Some(pid) = pid_opt {
            terminate_pid(pid);
        }
        job.status = "paused".into();
        job.speed_bytes_per_sec = 0.0;
        job.eta_seconds = None;
        let updated = self.db.update_download_job_state(&job).ok().flatten();
        self.broadcast_snapshot();
        updated
    }

    pub fn resume(&self, job_id: &str) -> Option<DownloadJobRecord> {
        let mut job = self.db.get_download_job(job_id).ok().flatten()?;
        if let Ok(mut guard) = self.inner.lock() {
            guard.paused_by_user.remove(job_id);
            guard.canceled_by_user.remove(job_id);
        }
        job.status = "queued".into();
        job.error_message = None;
        let updated = self.db.update_download_job_state(&job).ok().flatten();
        self.broadcast_snapshot();
        self.schedule();
        updated
    }

    pub fn retry(&self, job_id: &str) -> Option<DownloadJobRecord> {
        let mut job = self.db.get_download_job(job_id).ok().flatten()?;
        if let Ok(mut guard) = self.inner.lock() {
            guard.paused_by_user.remove(job_id);
            guard.canceled_by_user.remove(job_id);
        }
        job.status = "queued".into();
        job.error_message = None;
        job.speed_bytes_per_sec = 0.0;
        job.eta_seconds = None;
        let updated = self.db.update_download_job_state(&job).ok().flatten();
        self.broadcast_snapshot();
        self.schedule();
        updated
    }

    pub fn cancel(&self, job_id: &str) -> Option<DownloadJobRecord> {
        let mut job = self.db.get_download_job(job_id).ok().flatten()?;
        let pid_opt = {
            let mut guard = self.inner.lock().ok()?;
            if let Some(&pid) = guard.active_pids.get(job_id) {
                guard.canceled_by_user.insert(job_id.to_string());
                Some(pid)
            } else {
                None
            }
        };
        if let Some(pid) = pid_opt {
            terminate_pid(pid);
        }
        job.status = "canceled".into();
        job.speed_bytes_per_sec = 0.0;
        job.eta_seconds = None;
        let updated = self.db.update_download_job_state(&job).ok().flatten();
        self.broadcast_snapshot();
        updated
    }

    pub fn remove_job(&self, job_id: &str) {
        let _ = self.cancel(job_id);
        let _ = self.db.delete_download_job(job_id);
        self.broadcast_snapshot();
    }

    pub fn schedule(&self) {
        let settings = self.db.get_settings();
        let jobs = self.db.list_download_jobs().unwrap_or_default();

        let to_start: Vec<(String, u64)> = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            let running = guard.active_pids.len() as i64;
            if running >= settings.max_concurrent_downloads {
                return;
            }
            let slots = (settings.max_concurrent_downloads - running) as usize;
            let queued: Vec<DownloadJobRecord> = jobs
                .into_iter()
                .filter(|j| j.status == "queued" && !guard.active_pids.contains_key(&j.id))
                .take(slots)
                .collect();

            if queued.is_empty() {
                return;
            }

            let min_gap_ms = (settings.request_delay_seconds.max(0) as u128) * 1000;
            let now_ms = current_epoch_ms();
            let elapsed = now_ms.saturating_sub(guard.last_launch_ms);
            let mut out = Vec::new();
            for (idx, j) in queued.into_iter().enumerate() {
                // Reserve slot immediately using placeholder pid 0 until spawn replaces it
                guard.active_pids.insert(j.id.clone(), 0);
                let stagger = (idx as u128) * min_gap_ms.max(350);
                let delay = min_gap_ms.saturating_sub(elapsed) + stagger;
                out.push((j.id, delay as u64));
            }
            guard.last_launch_ms = now_ms;
            out
        };

        for (job_id, delay_ms) in to_start {
            let mgr = self.clone();
            thread::spawn(move || {
                if delay_ms > 0 {
                    thread::sleep(Duration::from_millis(delay_ms));
                }
                mgr.run_job(&job_id);
            });
        }
    }

    fn run_job(&self, job_id: &str) {
        let Some(mut job) = self.db.get_download_job(job_id).ok().flatten() else {
            if let Ok(mut g) = self.inner.lock() {
                g.active_pids.remove(job_id);
            }
            return;
        };

        if job.status != "queued" {
            if let Ok(mut g) = self.inner.lock() {
                g.active_pids.remove(job_id);
            }
            return;
        }

        let Some(video) = self.db.get_video_by_id(&job.video_id).ok().flatten() else {
            if let Ok(mut g) = self.inner.lock() {
                g.active_pids.remove(job_id);
            }
            job.status = "failed".into();
            job.error_message = Some("Video record missing from database.".into());
            let _ = self.db.update_download_job_state(&job);
            self.broadcast_snapshot();
            return;
        };

        let settings = self.db.get_settings();
        let out_dir = PathBuf::from(&settings.output_directory);
        let Ok(target_dir) =
            get_media_target_dir(&out_dir, job.audio_only, job.playlist_name.as_deref())
        else {
            if let Ok(mut g) = self.inner.lock() {
                g.active_pids.remove(job_id);
            }
            return;
        };

        let date_str = if video.upload_date.is_empty() {
            now_iso().chars().take(10).collect::<String>()
        } else {
            video.upload_date.clone()
        };
        let rendered_base = render_filename_template(
            &settings.filename_template,
            &video.title,
            &video.youtube_id,
            &video.channel_name,
            1,
            &date_str,
        );
        let Ok(output_template_path) =
            resolve_safe_path(&target_dir, &[&format!("{}.%(ext)s", rendered_base)])
        else {
            if let Ok(mut g) = self.inner.lock() {
                g.active_pids.remove(job_id);
            }
            return;
        };

        let yt_dlp = resolve_yt_dlp_binary();
        let ffmpeg = resolve_ffmpeg_binary();

        let mut args: Vec<String> = vec![
            "--newline".into(),
            "--continue".into(),
            "--no-warnings".into(),
            "--no-playlist".into(),
            "--ffmpeg-location".into(),
            ffmpeg,
            "--progress-template".into(),
            "download:PROGRESS|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress._percent_str)s".into(),
        ];
        args.extend(build_quality_format_args(&job.quality, &job.format, job.audio_only));
        args.push("-o".into());
        args.push(output_template_path.to_string_lossy().to_string());

        if settings.rate_limit_kbps > 0 {
            args.push("--limit-rate".into());
            args.push(format!("{}K", settings.rate_limit_kbps));
        }

        let cookies = self.db.cookies_path();
        if cookies.is_file() {
            args.push("--cookies".into());
            args.push(cookies.to_string_lossy().to_string());
        }

        args.push("--print".into());
        args.push("after_move:FINALPATH|%(filepath)s".into());
        args.push(job.url.clone());

        job.status = "downloading".into();
        job.error_message = None;
        let _ = self.db.update_download_job_state(&job);
        self.broadcast_snapshot();

        let mut child = match Command::new(&yt_dlp)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
        {
            Ok(c) => c,
            Err(e) => {
                if let Ok(mut g) = self.inner.lock() {
                    g.active_pids.remove(job_id);
                }
                job.status = "failed".into();
                job.error_message = Some(format!("Failed to launch yt-dlp: {}", e));
                let _ = self.db.update_download_job_state(&job);
                self.broadcast_snapshot();
                self.schedule();
                return;
            }
        };

        if let Ok(mut g) = self.inner.lock() {
            g.active_pids.insert(job_id.to_string(), child.id());
        }

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let mgr_out = self.clone();
        let job_id_out = job_id.to_string();
        let stdout_handle = thread::spawn(move || {
            let mut detected_path: Option<String> = None;
            let mut last_emit = Instant::now() - Duration::from_secs(1);
            if let Some(out) = stdout {
                let reader = BufReader::new(out);
                for line in reader.lines().flatten() {
                    let trimmed = line.trim();
                    if let Some(rest) = trimmed.strip_prefix("PROGRESS|") {
                        let parts: Vec<&str> = rest.split('|').collect();
                        let downloaded = parts.first().and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
                        let total = parts
                            .get(1)
                            .and_then(|s| s.parse::<i64>().ok())
                            .filter(|&v| v > 0)
                            .or_else(|| parts.get(2).and_then(|s| s.parse::<i64>().ok()))
                            .unwrap_or(0);
                        let speed = parts.get(3).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
                        let eta = parts
                            .get(4)
                            .filter(|s| **s != "NA")
                            .and_then(|s| s.parse::<f64>().ok())
                            .map(|f| f.round() as i64);
                        let pct_raw = parts.get(5).unwrap_or(&"").replace('%', "");
                        let pct = pct_raw
                            .trim()
                            .parse::<f64>()
                            .ok()
                            .filter(|f| f.is_finite())
                            .unwrap_or_else(|| {
                                if total > 0 {
                                    (downloaded as f64 / total as f64) * 100.0
                                } else {
                                    0.0
                                }
                            })
                            .clamp(0.0, 100.0);

                        if let Ok(Some(mut cur)) = mgr_out.db.get_download_job(&job_id_out) {
                            cur.progress = (pct * 10.0).round() / 10.0;
                            cur.downloaded_bytes = downloaded;
                            cur.total_bytes = total;
                            cur.speed_bytes_per_sec = speed;
                            cur.eta_seconds = eta;
                            if let Ok(Some(saved)) = mgr_out.db.update_download_job_state(&cur) {
                                if last_emit.elapsed() >= Duration::from_millis(250) {
                                    last_emit = Instant::now();
                                    if let Ok(val) = serde_json::to_value(&saved) {
                                        mgr_out.broadcast_event("job_progress", &val);
                                    }
                                }
                            }
                        }
                    } else if let Some(fp) = trimmed.strip_prefix("FINALPATH|") {
                        detected_path = Some(fp.trim().to_string());
                    }
                }
            }
            detected_path
        });

        let stderr_handle = thread::spawn(move || {
            let mut buf = String::new();
            if let Some(err) = stderr {
                let reader = BufReader::new(err);
                for line in reader.lines().flatten() {
                    buf.push_str(&line);
                    buf.push('\n');
                    if buf.len() > 4000 {
                        let mut start = buf.len() - 4000;
                        while !buf.is_char_boundary(start) {
                            start += 1;
                        }
                        buf = buf.split_off(start);
                    }
                }
            }
            buf
        });

        let exit_status = child.wait();
        let detected_final_path = stdout_handle.join().ok().flatten();
        let stderr_buf = stderr_handle.join().unwrap_or_default();

        let (was_paused, was_canceled) = {
            let mut g = self.inner.lock().expect("queue lock");
            g.active_pids.remove(job_id);
            (
                g.paused_by_user.remove(job_id),
                g.canceled_by_user.remove(job_id),
            )
        };

        if was_paused {
            if let Ok(Some(mut cur)) = self.db.get_download_job(job_id) {
                cur.status = "paused".into();
                cur.speed_bytes_per_sec = 0.0;
                cur.eta_seconds = None;
                let _ = self.db.update_download_job_state(&cur);
            }
            self.broadcast_snapshot();
            self.schedule();
            return;
        }

        if was_canceled {
            if let Ok(entries) = std::fs::read_dir(&target_dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    if name.starts_with(&rendered_base)
                        && (name.ends_with(".part") || name.ends_with(".ytdl"))
                    {
                        let _ = std::fs::remove_file(p);
                    }
                }
            }
            if let Ok(Some(mut cur)) = self.db.get_download_job(job_id) {
                cur.status = "canceled".into();
                cur.speed_bytes_per_sec = 0.0;
                cur.eta_seconds = None;
                let _ = self.db.update_download_job_state(&cur);
            }
            self.broadcast_snapshot();
            self.schedule();
            return;
        }

        let success = exit_status.map(|s| s.success()).unwrap_or(false);
        if success {
            let mut final_file = detected_final_path.filter(|p| PathBuf::from(p).is_file());
            if final_file.is_none() {
                if let Ok(candidate) = resolve_safe_path(&target_dir, &[&format!("{}.{}", rendered_base, job.format)]) {
                    if candidate.is_file() {
                        final_file = Some(candidate.to_string_lossy().to_string());
                    }
                }
            }
            if final_file.is_none() {
                if let Ok(entries) = std::fs::read_dir(&target_dir) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                        if name.starts_with(&rendered_base) && !name.ends_with(".part") {
                            final_file = Some(p.to_string_lossy().to_string());
                            break;
                        }
                    }
                }
            }

            let file_size = final_file
                .as_ref()
                .and_then(|p| std::fs::metadata(p).ok())
                .map(|m| m.len() as i64)
                .unwrap_or(0);

            let local_thumb = save_thumbnail_file(&video.thumbnail_url, &video.youtube_id, &out_dir);
            let mut v_update = video.clone();
            if let Some(lt) = local_thumb {
                v_update.local_thumbnail_path = Some(lt);
            }
            v_update.local_media_path = final_file.clone();
            v_update.media_type = if job.audio_only {
                "audio".into()
            } else {
                "video".into()
            };
            v_update.format_label = Some(format!("{} · {}", job.quality, job.format.to_uppercase()));
            v_update.file_size_bytes = file_size;
            v_update.is_downloaded = final_file.is_some();

            if let Ok(saved_vid) = self.db.upsert_video(&v_update) {
                if let Ok((dp, mp)) = write_video_sidecars(&saved_vid, &out_dir) {
                    let mut v2 = saved_vid;
                    v2.local_description_path = Some(dp);
                    v2.local_metadata_path = Some(mp);
                    let _ = self.db.upsert_video(&v2);
                }
            }

            if let Some(ref pid) = job.playlist_id {
                if let Ok(Some(pl)) = self.db.get_playlist_with_items(pid) {
                    let _ = write_playlist_json_export(&pl, &out_dir);
                }
            }

            if let Ok(Some(mut cur)) = self.db.get_download_job(job_id) {
                cur.status = "completed".into();
                cur.progress = 100.0;
                cur.speed_bytes_per_sec = 0.0;
                cur.eta_seconds = Some(0);
                if file_size > 0 {
                    cur.downloaded_bytes = file_size;
                    cur.total_bytes = file_size;
                }
                cur.output_path = final_file.clone();
                cur.error_message = None;
                cur.completed_at = Some(now_iso());
                if let Ok(Some(completed)) = self.db.update_download_job_state(&cur) {
                    self.db.log_event(
                        "info",
                        "queue.complete",
                        &format!("Downloaded {} -> {}", video.title, final_file.as_deref().unwrap_or("done")),
                    );
                    if let Ok(val) = serde_json::to_value(&completed) {
                        self.broadcast_event("job_complete", &val);
                    }
                }
            }
            self.broadcast_snapshot();
            self.schedule();
            return;
        }

        // Failure & backoff retry handling
        let Some(mut latest) = self.db.get_download_job(job_id).ok().flatten() else {
            self.schedule();
            return;
        };
        let clean_err = extract_friendly_error(&stderr_buf);
        let is_auth_err = stderr_buf.contains("Sign in to confirm")
            || stderr_buf.contains("cookies")
            || stderr_buf.contains("Private video")
            || stderr_buf.contains("unavailable");

        if !is_auth_err && latest.retry_count < settings.max_retries {
            let next_retry = latest.retry_count + 1;
            let backoff_secs = (2u64.saturating_pow((next_retry - 1) as u32) * 2).min(60);
            latest.status = "queued".into();
            latest.retry_count = next_retry;
            latest.speed_bytes_per_sec = 0.0;
            latest.eta_seconds = None;
            latest.error_message = Some(format!(
                "Retry {}/{} scheduled after error: {}",
                next_retry, settings.max_retries, clean_err
            ));
            let _ = self.db.update_download_job_state(&latest);
            self.broadcast_snapshot();

            let mgr = self.clone();
            thread::spawn(move || {
                thread::sleep(Duration::from_secs(backoff_secs));
                mgr.schedule();
            });
        } else {
            latest.status = "failed".into();
            latest.speed_bytes_per_sec = 0.0;
            latest.eta_seconds = None;
            latest.error_message = Some(clean_err.clone());
            if let Ok(Some(failed)) = self.db.update_download_job_state(&latest) {
                self.db
                    .log_event("error", "queue.failed", &format!("{}: {}", video.title, clean_err));
                if let Ok(val) = serde_json::to_value(&failed) {
                    self.broadcast_event("job_error", &val);
                }
            }
            self.broadcast_snapshot();
            self.schedule();
        }
    }

    pub fn import_local_media(
        &self,
        title: &str,
        channel_name: &str,
        media_type: &str,
        original_filename: &str,
        bytes: &[u8],
        playlist_id: Option<&str>,
    ) -> Result<VideoRecord, String> {
        let settings = self.db.get_settings();
        let out_dir = PathBuf::from(&settings.output_directory);
        let ext_raw = PathBuf::from(original_filename)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{}", e.to_lowercase()))
            .unwrap_or_else(|| if media_type == "audio" { ".mp3".into() } else { ".mp4".into() });
        let allowed = [".mp4", ".webm", ".mkv", ".mov", ".mp3", ".m4a", ".opus", ".wav"];
        let final_ext = if allowed.contains(&ext_raw.as_str()) {
            ext_raw
        } else {
            ".mp4".into()
        };

        let unique_id = format!("local_{}", current_epoch_ms() / 1000);
        let safe_base = sanitize_filename(
            if title.trim().is_empty() {
                original_filename
            } else {
                title
            },
            &unique_id,
        );
        let pl_name = playlist_id.and_then(|id| self.db.get_playlist_name(id));
        let target_dir = get_media_target_dir(&out_dir, media_type == "audio", pl_name.as_deref())?;
        let final_path = resolve_safe_path(&target_dir, &[&format!("{}{}", safe_base, final_ext)])?;
        std::fs::write(&final_path, bytes).map_err(|e| e.to_string())?;

        let rec = VideoRecord {
            id: String::new(),
            youtube_id: unique_id.clone(),
            url: format!("https://www.youtube.com/watch?v={}", unique_id),
            title: if title.trim().is_empty() {
                safe_base.clone()
            } else {
                title.trim().to_string()
            },
            description: "Imported local media file.".into(),
            channel_name: if channel_name.trim().is_empty() {
                "Local Library".into()
            } else {
                channel_name.trim().to_string()
            },
            channel_url: String::new(),
            channel_avatar: String::new(),
            duration_seconds: 0,
            upload_date: now_iso().chars().take(10).collect(),
            view_count: 0,
            tags: vec!["local-import".into()],
            categories: vec!["Local Media".into()],
            thumbnail_url: String::new(),
            local_thumbnail_path: None,
            local_media_path: Some(final_path.to_string_lossy().to_string()),
            local_description_path: None,
            local_metadata_path: None,
            media_type: if media_type == "audio" {
                "audio".into()
            } else {
                "video".into()
            },
            format_label: Some(format!("Local · {}", final_ext[1..].to_uppercase())),
            file_size_bytes: bytes.len() as i64,
            is_downloaded: true,
            formats: vec![],
            created_at: String::new(),
            updated_at: String::new(),
        };

        let saved = self.db.upsert_video(&rec)?;
        let (dp, mp) = write_video_sidecars(&saved, &out_dir)?;
        let mut v2 = saved;
        v2.local_description_path = Some(dp);
        v2.local_metadata_path = Some(mp);
        let final_vid = self.db.upsert_video(&v2)?;

        if let Some(pid) = playlist_id {
            let _ = self.db.add_video_to_playlist(pid, &final_vid.id);
            if let Ok(Some(pl)) = self.db.get_playlist_with_items(pid) {
                let _ = write_playlist_json_export(&pl, &out_dir);
            }
        }
        Ok(final_vid)
    }
}
