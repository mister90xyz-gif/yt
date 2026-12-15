from __future__ import annotations

import shutil
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from .database import StudioDatabase
from .security import render_filename_template, resolve_safe_path
from .storage import (
    get_media_target_dir,
    save_thumbnail_file,
    write_playlist_json_export,
    write_video_sidecars,
)
from .youtube_engine import _import_yt_dlp


class DownloadAborted(Exception):
    """Raised cooperatively inside yt-dlp progress hook on user pause or cancel."""


class DownloadManager:
    """Thread-safe persistent download queue with pause/resume, rate limiting, and backoff retries."""

    def __init__(
        self,
        db: StudioDatabase,
        on_update: Callable[[], None] | None = None,
        on_complete: Callable[[dict[str, Any]], None] | None = None,
        on_error: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        self.db = db
        self.on_update = on_update
        self.on_complete = on_complete
        self.on_error = on_error

        self._lock = threading.RLock()
        self._active_threads: dict[str, threading.Thread] = {}
        self._pause_flags: set[str] = set()
        self._cancel_flags: set[str] = set()
        self._last_launch = 0.0
        self._shutdown = False

    def shutdown(self) -> None:
        with self._lock:
            self._shutdown = True
            for job_id in list(self._active_threads.keys()):
                self._pause_flags.add(job_id)

    def _emit_update(self) -> None:
        if self.on_update:
            try:
                self.on_update()
            except Exception:
                pass

    def enqueue(
        self,
        items: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        settings = self.db.get_settings()
        created: list[dict[str, Any]] = []
        for item in items:
            video = self.db.get_video_by_id(item["video_id"])
            if not video:
                continue
            audio_only = bool(item.get("audio_only", settings["audio_only_default"]))
            quality = str(item.get("quality") or ("Audio Only" if audio_only else settings["default_quality"]))
            fmt = str(item.get("format") or (settings["default_audio_format"] if audio_only else settings["default_video_format"]))
            job = self.db.create_download_job(
                video_id=video["id"],
                playlist_id=item.get("playlist_id"),
                url=video["url"],
                title=video["title"],
                channel_name=video.get("channel_name", ""),
                thumbnail_url=video.get("thumbnail_url", ""),
                duration_seconds=int(video.get("duration_seconds", 0) or 0),
                quality=quality,
                fmt=fmt,
                audio_only=audio_only,
            )
            created.append(job)

        self._emit_update()
        self.schedule()
        return created

    def pause(self, job_id: str) -> None:
        with self._lock:
            self._pause_flags.add(job_id)
            self.db.update_download_job(job_id, status="paused", speed_bytes_per_sec=0, eta_seconds=None)
        self._emit_update()

    def resume(self, job_id: str) -> None:
        with self._lock:
            self._pause_flags.discard(job_id)
            self._cancel_flags.discard(job_id)
            self.db.update_download_job(job_id, status="queued", error_message=None)
        self._emit_update()
        self.schedule()

    def retry(self, job_id: str) -> None:
        self.resume(job_id)

    def cancel(self, job_id: str) -> None:
        with self._lock:
            self._cancel_flags.add(job_id)
            self.db.update_download_job(job_id, status="canceled", speed_bytes_per_sec=0, eta_seconds=None)
        self._emit_update()

    def schedule(self) -> None:
        if self._shutdown:
            return
        settings = self.db.get_settings()
        max_conc = settings["max_concurrent_downloads"]

        with self._lock:
            running = len(self._active_threads)
            if running >= max_conc:
                return
            jobs = self.db.list_download_jobs()
            queued = [j for j in jobs if j["status"] == "queued" and j["id"] not in self._active_threads]
            slots = max_conc - running
            for idx, job in enumerate(queued[:slots]):
                delay = max(0.0, settings["request_delay_seconds"] - (time.time() - self._last_launch)) + idx * 0.35
                t = threading.Thread(target=self._run_job_thread, args=(job["id"], delay), daemon=True)
                self._active_threads[job["id"]] = t
                t.start()

    def _run_job_thread(self, job_id: str, initial_delay: float) -> None:
        try:
            if initial_delay > 0:
                time.sleep(initial_delay)
            if self._shutdown:
                return

            job = self.db.get_download_job(job_id)
            if not job or job["status"] != "queued":
                return

            video = self.db.get_video_by_id(job["video_id"])
            if not video:
                self.db.update_download_job(job_id, status="failed", error_message="Video record missing.")
                return

            with self._lock:
                self._last_launch = time.time()

            settings = self.db.get_settings()
            target_dir = get_media_target_dir(settings["output_directory"], job["audio_only"], job["playlist_name"])
            rendered_base = render_filename_template(
                settings["filename_template"],
                title=video["title"],
                video_id=video["youtube_id"],
                channel=video.get("channel_name", ""),
                date=video.get("upload_date", ""),
            )
            out_tmpl = str(resolve_safe_path(target_dir, f"{rendered_base}.%(ext)s"))
            self.db.update_download_job(job_id, status="downloading", error_message=None)
            self._emit_update()

            yt_dlp = _import_yt_dlp()
            final_paths: list[str] = []

            def progress_hook(d: dict[str, Any]) -> None:
                if job_id in self._pause_flags or job_id in self._cancel_flags or self._shutdown:
                    raise DownloadAborted()
                status = d.get("status")
                if status == "downloading":
                    downloaded = int(d.get("downloaded_bytes") or 0)
                    total = int(d.get("total_bytes") or d.get("total_bytes_estimate") or 0)
                    speed = float(d.get("speed") or 0)
                    eta = d.get("eta")
                    pct = min(100.0, (downloaded / total) * 100.0) if total > 0 else 0.0
                    self.db.update_download_job(
                        job_id,
                        progress=round(pct, 1),
                        downloaded_bytes=downloaded,
                        total_bytes=total,
                        speed_bytes_per_sec=speed,
                        eta_seconds=int(eta) if isinstance(eta, (int, float)) else None,
                    )
                    self._emit_update()
                elif status == "finished":
                    fp = d.get("filename")
                    if fp:
                        final_paths.append(str(fp))

            def postprocessor_hook(d: dict[str, Any]) -> None:
                if d.get("status") == "finished":
                    fp = (d.get("info_dict") or {}).get("filepath")
                    if fp:
                        final_paths.append(str(fp))

            ydl_opts: dict[str, Any] = {
                "quiet": True,
                "no_warnings": True,
                "noplaylist": True,
                "continuedl": True,
                "outtmpl": out_tmpl,
                "progress_hooks": [progress_hook],
                "postprocessor_hooks": [postprocessor_hook],
            }

            ffmpeg_bin = shutil.which("ffmpeg")
            if ffmpeg_bin:
                ydl_opts["ffmpeg_location"] = ffmpeg_bin

            if job["audio_only"]:
                fmt = job["format"].lower() if job["format"].lower() in {"mp3", "m4a", "opus", "wav", "flac"} else "mp3"
                ydl_opts["format"] = "bestaudio/best"
                ydl_opts["postprocessors"] = [
                    {"key": "FFmpegExtractAudio", "preferredcodec": fmt, "preferredquality": "192"}
                ]
            else:
                m = job["quality"]
                digits = "".join(ch for ch in m if ch.isdigit())
                max_h = int(digits) if digits else 1080
                container = job["format"].lower() if job["format"].lower() in {"mp4", "mkv", "webm"} else "mp4"
                ydl_opts["format"] = (
                    "bestvideo+bestaudio/best"
                    if m.lower() == "best"
                    else f"bestvideo[height<={max_h}]+bestaudio/best[height<={max_h}]/best"
                )
                ydl_opts["merge_output_format"] = container

            if settings["rate_limit_kbps"] > 0:
                ydl_opts["ratelimit"] = settings["rate_limit_kbps"] * 1024

            cookies_path = settings.get("cookies_path") or ""
            if cookies_path and Path(cookies_path).is_file():
                ydl_opts["cookiefile"] = cookies_path

            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                ydl.download([job["url"]])

            resolved_file: Path | None = None
            for candidate in reversed(final_paths):
                p = Path(candidate)
                if p.exists() and not p.name.endswith(".part"):
                    resolved_file = p
                    break
            if not resolved_file:
                for p in target_dir.glob(f"{rendered_base}.*"):
                    if p.is_file() and not p.name.endswith((".part", ".ytdl")):
                        resolved_file = p
                        break

            size_bytes = resolved_file.stat().st_size if resolved_file and resolved_file.exists() else 0
            local_thumb = save_thumbnail_file(video["thumbnail_url"], video["youtube_id"], settings["output_directory"])
            updated_vid = self.db.upsert_video(
                {
                    **video,
                    "local_thumbnail_path": local_thumb or video.get("local_thumbnail_path"),
                    "local_media_path": str(resolved_file) if resolved_file else None,
                    "media_type": "audio" if job["audio_only"] else "video",
                    "format_label": f"{job['quality']} · {job['format'].upper()}",
                    "file_size_bytes": size_bytes,
                    "is_downloaded": bool(resolved_file),
                }
            )
            desc_p, meta_p = write_video_sidecars(updated_vid, settings["output_directory"])
            self.db.upsert_video({**updated_vid, "local_description_path": desc_p, "local_metadata_path": meta_p})

            if job.get("playlist_id"):
                pl = self.db.get_playlist_with_items(job["playlist_id"])
                if pl:
                    write_playlist_json_export(pl, settings["output_directory"])

            completed = self.db.update_download_job(
                job_id,
                status="completed",
                progress=100.0,
                speed_bytes_per_sec=0,
                eta_seconds=0,
                downloaded_bytes=size_bytes or job["total_bytes"],
                total_bytes=size_bytes or job["total_bytes"],
                output_path=str(resolved_file) if resolved_file else None,
                error_message=None,
                completed_at=datetime.now(timezone.utc).isoformat(),
            )
            self._emit_update()
            if completed and self.on_complete:
                self.on_complete(completed)

        except DownloadAborted:
            with self._lock:
                if job_id in self._cancel_flags:
                    self._cancel_flags.discard(job_id)
                    self.db.update_download_job(job_id, status="canceled", speed_bytes_per_sec=0, eta_seconds=None)
                else:
                    self._pause_flags.discard(job_id)
                    self.db.update_download_job(job_id, status="paused", speed_bytes_per_sec=0, eta_seconds=None)
            self._emit_update()

        except Exception as exc:
            err_text = str(exc)
            latest = self.db.get_download_job(job_id)
            settings = self.db.get_settings()
            is_auth = any(tok in err_text for tok in ("Sign in to confirm", "cookies", "Private video", "unavailable"))
            if latest and not is_auth and latest["retry_count"] < settings["max_retries"]:
                next_retry = latest["retry_count"] + 1
                backoff = min(60, 2 ** next_retry)
                self.db.update_download_job(
                    job_id,
                    status="queued",
                    retry_count=next_retry,
                    speed_bytes_per_sec=0,
                    eta_seconds=None,
                    error_message=f"Retry {next_retry}/{settings['max_retries']} in {backoff}s: {err_text[:180]}",
                )
                self._emit_update()
                threading.Timer(backoff, self.schedule).start()
            else:
                failed = self.db.update_download_job(
                    job_id,
                    status="failed",
                    speed_bytes_per_sec=0,
                    eta_seconds=None,
                    error_message=err_text[:280],
                )
                self.db.log_event("error", "download", err_text)
                self._emit_update()
                if failed and self.on_error:
                    self.on_error(failed)
        finally:
            with self._lock:
                self._active_threads.pop(job_id, None)
            self.schedule()
