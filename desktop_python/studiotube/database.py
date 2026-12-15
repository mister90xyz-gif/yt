from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class StudioDatabase:
    """Thread-safe SQLite persistence layer for videos, playlists, queue, and settings."""

    def __init__(self, db_path: Path, default_downloads_dir: Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.default_downloads_dir = Path(default_downloads_dir).resolve()
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode = WAL;")
        self._conn.execute("PRAGMA foreign_keys = ON;")
        self._init_schema()
        self._recover_interrupted_jobs()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _init_schema(self) -> None:
        with self._lock:
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS videos (
                    id TEXT PRIMARY KEY,
                    youtube_id TEXT UNIQUE NOT NULL,
                    url TEXT NOT NULL,
                    title TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    channel_name TEXT NOT NULL DEFAULT '',
                    channel_url TEXT NOT NULL DEFAULT '',
                    channel_avatar TEXT NOT NULL DEFAULT '',
                    duration_seconds INTEGER NOT NULL DEFAULT 0,
                    upload_date TEXT NOT NULL DEFAULT '',
                    view_count INTEGER NOT NULL DEFAULT 0,
                    tags_json TEXT NOT NULL DEFAULT '[]',
                    categories_json TEXT NOT NULL DEFAULT '[]',
                    thumbnail_url TEXT NOT NULL DEFAULT '',
                    local_thumbnail_path TEXT,
                    local_media_path TEXT,
                    local_description_path TEXT,
                    local_metadata_path TEXT,
                    media_type TEXT NOT NULL DEFAULT 'video',
                    format_label TEXT,
                    file_size_bytes INTEGER NOT NULL DEFAULT 0,
                    is_downloaded INTEGER NOT NULL DEFAULT 0,
                    formats_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS playlists (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    creator TEXT NOT NULL DEFAULT 'StudioTube User',
                    source_url TEXT,
                    youtube_playlist_id TEXT,
                    cover_thumbnail TEXT,
                    total_views INTEGER,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS playlist_items (
                    id TEXT PRIMARY KEY,
                    playlist_id TEXT NOT NULL,
                    video_id TEXT NOT NULL,
                    position INTEGER NOT NULL,
                    added_at TEXT NOT NULL,
                    UNIQUE(playlist_id, video_id),
                    FOREIGN KEY(playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
                    FOREIGN KEY(video_id) REFERENCES videos(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_playlist_items_order
                    ON playlist_items(playlist_id, position);

                CREATE TABLE IF NOT EXISTS download_queue (
                    id TEXT PRIMARY KEY,
                    video_id TEXT NOT NULL,
                    playlist_id TEXT,
                    url TEXT NOT NULL,
                    title TEXT NOT NULL,
                    channel_name TEXT NOT NULL DEFAULT '',
                    thumbnail_url TEXT NOT NULL DEFAULT '',
                    duration_seconds INTEGER NOT NULL DEFAULT 0,
                    quality TEXT NOT NULL DEFAULT '1080p',
                    format TEXT NOT NULL DEFAULT 'mp4',
                    audio_only INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'queued',
                    progress REAL NOT NULL DEFAULT 0,
                    speed_bytes_per_sec REAL NOT NULL DEFAULT 0,
                    eta_seconds INTEGER,
                    downloaded_bytes INTEGER NOT NULL DEFAULT 0,
                    total_bytes INTEGER NOT NULL DEFAULT 0,
                    retry_count INTEGER NOT NULL DEFAULT 0,
                    error_message TEXT,
                    output_path TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    completed_at TEXT,
                    FOREIGN KEY(video_id) REFERENCES videos(id) ON DELETE CASCADE,
                    FOREIGN KEY(playlist_id) REFERENCES playlists(id) ON DELETE SET NULL
                );

                CREATE INDEX IF NOT EXISTS idx_download_queue_status
                    ON download_queue(status, created_at);

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS app_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    level TEXT NOT NULL,
                    scope TEXT NOT NULL,
                    message TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )
            self._conn.commit()

    def _recover_interrupted_jobs(self) -> None:
        with self._lock:
            self._conn.execute(
                """
                UPDATE download_queue
                SET status = 'queued',
                    speed_bytes_per_sec = 0,
                    eta_seconds = NULL,
                    updated_at = ?
                WHERE status = 'downloading'
                """,
                (now_iso(),),
            )
            self._conn.commit()

    def log_event(self, level: str, scope: str, message: str) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO app_logs (level, scope, message, created_at) VALUES (?, ?, ?, ?)",
                (level, scope, message[:1000], now_iso()),
            )
            self._conn.commit()

    # Settings
    def get_settings(self) -> dict[str, Any]:
        with self._lock:
            rows = self._conn.execute("SELECT key, value FROM settings").fetchall()
        m = {r["key"]: r["value"] for r in rows}
        return {
            "max_concurrent_downloads": min(5, max(1, int(m.get("max_concurrent_downloads", "2") or 2))),
            "default_quality": m.get("default_quality", "1080p"),
            "default_video_format": m.get("default_video_format", "mp4"),
            "default_audio_format": m.get("default_audio_format", "mp3"),
            "audio_only_default": m.get("audio_only_default", "false") == "true",
            "output_directory": m.get("output_directory", str(self.default_downloads_dir)),
            "filename_template": m.get("filename_template", "{title}"),
            "rate_limit_kbps": max(0, int(m.get("rate_limit_kbps", "0") or 0)),
            "request_delay_seconds": min(30, max(0, int(m.get("request_delay_seconds", "1") or 1))),
            "max_retries": min(10, max(0, int(m.get("max_retries", "3") or 3))),
            "theme": "light" if m.get("theme") == "light" else "dark",
            "cookies_path": m.get("cookies_path", ""),
        }

    def update_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            for k, v in updates.items():
                if k == "audio_only_default":
                    val = "true" if v else "false"
                else:
                    val = str(v)
                self._conn.execute(
                    """
                    INSERT INTO settings (key, value) VALUES (?, ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value
                    """,
                    (k, val),
                )
            self._conn.commit()
        return self.get_settings()

    # Videos
    @staticmethod
    def _map_video(row: sqlite3.Row) -> dict[str, Any]:
        def safe_json(raw: str | None, fallback: Any) -> Any:
            if not raw:
                return fallback
            try:
                return json.loads(raw)
            except Exception:
                return fallback

        return {
            "id": row["id"],
            "youtube_id": row["youtube_id"],
            "url": row["url"],
            "title": row["title"],
            "description": row["description"],
            "channel_name": row["channel_name"],
            "channel_url": row["channel_url"],
            "channel_avatar": row["channel_avatar"],
            "duration_seconds": row["duration_seconds"],
            "upload_date": row["upload_date"],
            "view_count": row["view_count"],
            "tags": safe_json(row["tags_json"], []),
            "categories": safe_json(row["categories_json"], []),
            "thumbnail_url": row["thumbnail_url"],
            "local_thumbnail_path": row["local_thumbnail_path"],
            "local_media_path": row["local_media_path"],
            "local_description_path": row["local_description_path"],
            "local_metadata_path": row["local_metadata_path"],
            "media_type": row["media_type"],
            "format_label": row["format_label"],
            "file_size_bytes": row["file_size_bytes"],
            "is_downloaded": bool(row["is_downloaded"]),
            "formats": safe_json(row["formats_json"], []),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def upsert_video(self, video: dict[str, Any]) -> dict[str, Any]:
        now = now_iso()
        with self._lock:
            existing = self._conn.execute(
                "SELECT * FROM videos WHERE youtube_id = ?", (video["youtube_id"],)
            ).fetchone()

            if existing:
                vid_id = existing["id"]
                formats_json = json.dumps(video["formats"]) if video.get("formats") else existing["formats_json"]
                tags_json = json.dumps(video["tags"]) if video.get("tags") is not None else existing["tags_json"]
                cats_json = json.dumps(video["categories"]) if video.get("categories") is not None else existing["categories_json"]
                self._conn.execute(
                    """
                    UPDATE videos SET
                        url = ?,
                        title = ?,
                        description = ?,
                        channel_name = ?,
                        channel_url = ?,
                        channel_avatar = ?,
                        duration_seconds = ?,
                        upload_date = ?,
                        view_count = ?,
                        tags_json = ?,
                        categories_json = ?,
                        thumbnail_url = ?,
                        local_thumbnail_path = COALESCE(?, local_thumbnail_path),
                        local_media_path = COALESCE(?, local_media_path),
                        local_description_path = COALESCE(?, local_description_path),
                        local_metadata_path = COALESCE(?, local_metadata_path),
                        media_type = COALESCE(?, media_type),
                        format_label = COALESCE(?, format_label),
                        file_size_bytes = CASE WHEN ? > 0 THEN ? ELSE file_size_bytes END,
                        is_downloaded = CASE WHEN ? = 1 THEN 1 ELSE is_downloaded END,
                        formats_json = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        video.get("url", existing["url"]),
                        video.get("title", existing["title"]),
                        video.get("description", existing["description"]),
                        video.get("channel_name", existing["channel_name"]),
                        video.get("channel_url", existing["channel_url"]),
                        video.get("channel_avatar", existing["channel_avatar"]),
                        int(video.get("duration_seconds", existing["duration_seconds"]) or 0),
                        video.get("upload_date", existing["upload_date"]),
                        int(video.get("view_count", existing["view_count"]) or 0),
                        tags_json,
                        cats_json,
                        video.get("thumbnail_url", existing["thumbnail_url"]),
                        video.get("local_thumbnail_path"),
                        video.get("local_media_path"),
                        video.get("local_description_path"),
                        video.get("local_metadata_path"),
                        video.get("media_type"),
                        video.get("format_label"),
                        int(video.get("file_size_bytes", 0) or 0),
                        int(video.get("file_size_bytes", 0) or 0),
                        1 if video.get("is_downloaded") else 0,
                        formats_json,
                        now,
                        vid_id,
                    ),
                )
                self._conn.commit()
                return self.get_video_by_id(vid_id)  # type: ignore[return-value]

            vid_id = video.get("id") or str(uuid.uuid4())
            self._conn.execute(
                """
                INSERT INTO videos (
                    id, youtube_id, url, title, description, channel_name, channel_url, channel_avatar,
                    duration_seconds, upload_date, view_count, tags_json, categories_json,
                    thumbnail_url, local_thumbnail_path, local_media_path, local_description_path,
                    local_metadata_path, media_type, format_label, file_size_bytes, is_downloaded,
                    formats_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    vid_id,
                    video["youtube_id"],
                    video["url"],
                    video["title"],
                    video.get("description", ""),
                    video.get("channel_name", ""),
                    video.get("channel_url", ""),
                    video.get("channel_avatar", ""),
                    int(video.get("duration_seconds", 0) or 0),
                    video.get("upload_date", ""),
                    int(video.get("view_count", 0) or 0),
                    json.dumps(video.get("tags", [])),
                    json.dumps(video.get("categories", [])),
                    video.get("thumbnail_url", ""),
                    video.get("local_thumbnail_path"),
                    video.get("local_media_path"),
                    video.get("local_description_path"),
                    video.get("local_metadata_path"),
                    video.get("media_type", "video"),
                    video.get("format_label"),
                    int(video.get("file_size_bytes", 0) or 0),
                    1 if video.get("is_downloaded") else 0,
                    json.dumps(video.get("formats", [])),
                    now,
                    now,
                ),
            )
            self._conn.commit()
            return self.get_video_by_id(vid_id)  # type: ignore[return-value]

    def get_video_by_id(self, video_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM videos WHERE id = ?", (video_id,)).fetchone()
        return self._map_video(row) if row else None

    def list_videos(self, downloaded_only: bool = False) -> list[dict[str, Any]]:
        sql = (
            "SELECT * FROM videos WHERE is_downloaded = 1 ORDER BY updated_at DESC"
            if downloaded_only
            else "SELECT * FROM videos ORDER BY updated_at DESC"
        )
        with self._lock:
            rows = self._conn.execute(sql).fetchall()
        return [self._map_video(r) for r in rows]

    def delete_video(self, video_id: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM videos WHERE id = ?", (video_id,))
            self._conn.commit()

    # Playlists
    def create_playlist(
        self,
        name: str,
        description: str = "",
        creator: str = "StudioTube User",
        source_url: str | None = None,
        youtube_playlist_id: str | None = None,
        cover_thumbnail: str | None = None,
        total_views: int | None = None,
    ) -> dict[str, Any]:
        pl_id = str(uuid.uuid4())
        now = now_iso()
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO playlists (
                    id, name, description, creator, source_url, youtube_playlist_id,
                    cover_thumbnail, total_views, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pl_id,
                    name.strip() or "Untitled Playlist",
                    description,
                    creator.strip() or "StudioTube User",
                    source_url,
                    youtube_playlist_id,
                    cover_thumbnail,
                    total_views,
                    now,
                    now,
                ),
            )
            self._conn.commit()
        return self.get_playlist_with_items(pl_id)  # type: ignore[return-value]

    def list_playlists(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT
                    p.*,
                    COUNT(pi.id) AS video_count,
                    COALESCE(SUM(CASE WHEN v.is_downloaded = 1 THEN 1 ELSE 0 END), 0) AS downloaded_count,
                    COALESCE(SUM(v.duration_seconds), 0) AS total_duration_seconds,
                    COALESCE(
                        p.cover_thumbnail,
                        (
                            SELECT COALESCE(v2.local_thumbnail_path, v2.thumbnail_url)
                            FROM playlist_items pi2
                            JOIN videos v2 ON v2.id = pi2.video_id
                            WHERE pi2.playlist_id = p.id
                            ORDER BY pi2.position ASC
                            LIMIT 1
                        )
                    ) AS resolved_cover
                FROM playlists p
                LEFT JOIN playlist_items pi ON pi.playlist_id = p.id
                LEFT JOIN videos v ON v.id = pi.video_id
                GROUP BY p.id
                ORDER BY p.updated_at DESC
                """
            ).fetchall()
        return [
            {
                "id": r["id"],
                "name": r["name"],
                "description": r["description"],
                "creator": r["creator"],
                "source_url": r["source_url"],
                "youtube_playlist_id": r["youtube_playlist_id"],
                "cover_thumbnail": r["resolved_cover"],
                "total_views": r["total_views"],
                "video_count": r["video_count"],
                "downloaded_count": r["downloaded_count"],
                "total_duration_seconds": r["total_duration_seconds"],
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]

    def get_playlist_with_items(self, playlist_id: str) -> dict[str, Any] | None:
        with self._lock:
            p_row = self._conn.execute(
                """
                SELECT
                    p.*,
                    COUNT(pi.id) AS video_count,
                    COALESCE(SUM(CASE WHEN v.is_downloaded = 1 THEN 1 ELSE 0 END), 0) AS downloaded_count,
                    COALESCE(SUM(v.duration_seconds), 0) AS total_duration_seconds,
                    COALESCE(
                        p.cover_thumbnail,
                        (
                            SELECT COALESCE(v2.local_thumbnail_path, v2.thumbnail_url)
                            FROM playlist_items pi2
                            JOIN videos v2 ON v2.id = pi2.video_id
                            WHERE pi2.playlist_id = p.id
                            ORDER BY pi2.position ASC
                            LIMIT 1
                        )
                    ) AS resolved_cover
                FROM playlists p
                LEFT JOIN playlist_items pi ON pi.playlist_id = p.id
                LEFT JOIN videos v ON v.id = pi.video_id
                WHERE p.id = ?
                GROUP BY p.id
                """,
                (playlist_id,),
            ).fetchone()
            if not p_row:
                return None

            item_rows = self._conn.execute(
                """
                SELECT pi.id AS item_id, pi.playlist_id, pi.video_id, pi.position, pi.added_at, v.*
                FROM playlist_items pi
                JOIN videos v ON v.id = pi.video_id
                WHERE pi.playlist_id = ?
                ORDER BY pi.position ASC
                """,
                (playlist_id,),
            ).fetchall()

        return {
            "id": p_row["id"],
            "name": p_row["name"],
            "description": p_row["description"],
            "creator": p_row["creator"],
            "source_url": p_row["source_url"],
            "youtube_playlist_id": p_row["youtube_playlist_id"],
            "cover_thumbnail": p_row["resolved_cover"],
            "total_views": p_row["total_views"],
            "video_count": p_row["video_count"],
            "downloaded_count": p_row["downloaded_count"],
            "total_duration_seconds": p_row["total_duration_seconds"],
            "created_at": p_row["created_at"],
            "updated_at": p_row["updated_at"],
            "items": [
                {
                    "item_id": r["item_id"],
                    "playlist_id": r["playlist_id"],
                    "video_id": r["video_id"],
                    "position": r["position"],
                    "added_at": r["added_at"],
                    "video": self._map_video(r),
                }
                for r in item_rows
            ],
        }

    def update_playlist(self, playlist_id: str, name: str | None = None, description: str | None = None, creator: str | None = None) -> dict[str, Any] | None:
        with self._lock:
            existing = self._conn.execute("SELECT * FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
            if not existing:
                return None
            self._conn.execute(
                "UPDATE playlists SET name = ?, description = ?, creator = ?, updated_at = ? WHERE id = ?",
                (
                    (name.strip() or existing["name"]) if name is not None else existing["name"],
                    description if description is not None else existing["description"],
                    (creator.strip() or existing["creator"]) if creator is not None else existing["creator"],
                    now_iso(),
                    playlist_id,
                ),
            )
            self._conn.commit()
        return self.get_playlist_with_items(playlist_id)

    def delete_playlist(self, playlist_id: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM playlists WHERE id = ?", (playlist_id,))
            self._conn.commit()

    def add_video_to_playlist(self, playlist_id: str, video_id: str) -> tuple[bool, bool]:
        """Returns (added, duplicate)."""
        with self._lock:
            exists = self._conn.execute(
                "SELECT id FROM playlist_items WHERE playlist_id = ? AND video_id = ?",
                (playlist_id, video_id),
            ).fetchone()
            if exists:
                return (False, True)
            max_row = self._conn.execute(
                "SELECT COALESCE(MAX(position), -1) AS max_pos FROM playlist_items WHERE playlist_id = ?",
                (playlist_id,),
            ).fetchone()
            now = now_iso()
            self._conn.execute(
                "INSERT INTO playlist_items (id, playlist_id, video_id, position, added_at) VALUES (?, ?, ?, ?, ?)",
                (str(uuid.uuid4()), playlist_id, video_id, int(max_row["max_pos"]) + 1, now),
            )
            self._conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))
            self._conn.commit()
            return (True, False)

    def remove_video_from_playlist(self, playlist_id: str, video_id: str) -> None:
        with self._lock:
            self._conn.execute(
                "DELETE FROM playlist_items WHERE playlist_id = ? AND video_id = ?",
                (playlist_id, video_id),
            )
            self._normalize_positions(playlist_id)
            self._conn.commit()

    def move_video_between_playlists(self, from_playlist_id: str, to_playlist_id: str, video_id: str) -> bool:
        _, dup = self.add_video_to_playlist(to_playlist_id, video_id)
        self.remove_video_from_playlist(from_playlist_id, video_id)
        return dup

    def reorder_playlist_items(self, playlist_id: str, ordered_video_ids: list[str]) -> None:
        now = now_iso()
        with self._lock:
            for idx, vid in enumerate(ordered_video_ids):
                self._conn.execute(
                    "UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND video_id = ?",
                    (idx, playlist_id, vid),
                )
            self._conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))
            self._conn.commit()

    def _normalize_positions(self, playlist_id: str) -> None:
        rows = self._conn.execute(
            "SELECT id FROM playlist_items WHERE playlist_id = ? ORDER BY position ASC",
            (playlist_id,),
        ).fetchall()
        for idx, r in enumerate(rows):
            self._conn.execute("UPDATE playlist_items SET position = ? WHERE id = ?", (idx, r["id"]))
        self._conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now_iso(), playlist_id))

    def get_playlists_for_video(self, video_id: str) -> list[str]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT playlist_id FROM playlist_items WHERE video_id = ?", (video_id,)
            ).fetchall()
        return [r["playlist_id"] for r in rows]

    # Download Queue
    @staticmethod
    def _map_job(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "video_id": row["video_id"],
            "playlist_id": row["playlist_id"],
            "playlist_name": row["playlist_name"],
            "url": row["url"],
            "title": row["title"],
            "channel_name": row["channel_name"],
            "thumbnail_url": row["thumbnail_url"],
            "duration_seconds": row["duration_seconds"],
            "quality": row["quality"],
            "format": row["format"],
            "audio_only": bool(row["audio_only"]),
            "status": row["status"],
            "progress": float(row["progress"] or 0),
            "speed_bytes_per_sec": float(row["speed_bytes_per_sec"] or 0),
            "eta_seconds": row["eta_seconds"],
            "downloaded_bytes": int(row["downloaded_bytes"] or 0),
            "total_bytes": int(row["total_bytes"] or 0),
            "retry_count": int(row["retry_count"] or 0),
            "error_message": row["error_message"],
            "output_path": row["output_path"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "completed_at": row["completed_at"],
        }

    def create_download_job(
        self,
        video_id: str,
        url: str,
        title: str,
        channel_name: str,
        thumbnail_url: str,
        duration_seconds: int,
        quality: str,
        fmt: str,
        audio_only: bool,
        playlist_id: str | None = None,
    ) -> dict[str, Any]:
        job_id = str(uuid.uuid4())
        now = now_iso()
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO download_queue (
                    id, video_id, playlist_id, url, title, channel_name, thumbnail_url,
                    duration_seconds, quality, format, audio_only, status, progress,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?)
                """,
                (
                    job_id,
                    video_id,
                    playlist_id,
                    url,
                    title,
                    channel_name,
                    thumbnail_url,
                    int(duration_seconds or 0),
                    quality,
                    fmt,
                    1 if audio_only else 0,
                    now,
                    now,
                ),
            )
            self._conn.commit()
        return self.get_download_job(job_id)  # type: ignore[return-value]

    def get_download_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                """
                SELECT dq.*, p.name AS playlist_name
                FROM download_queue dq
                LEFT JOIN playlists p ON p.id = dq.playlist_id
                WHERE dq.id = ?
                """,
                (job_id,),
            ).fetchone()
        return self._map_job(row) if row else None

    def list_download_jobs(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT dq.*, p.name AS playlist_name
                FROM download_queue dq
                LEFT JOIN playlists p ON p.id = dq.playlist_id
                ORDER BY
                    CASE dq.status
                        WHEN 'downloading' THEN 0
                        WHEN 'queued' THEN 1
                        WHEN 'paused' THEN 2
                        WHEN 'failed' THEN 3
                        WHEN 'completed' THEN 4
                        ELSE 5
                    END,
                    dq.created_at DESC
                """
            ).fetchall()
        return [self._map_job(r) for r in rows]

    def update_download_job(self, job_id: str, **updates: Any) -> dict[str, Any] | None:
        if not updates:
            return self.get_download_job(job_id)
        allowed_cols = {
            "status",
            "progress",
            "speed_bytes_per_sec",
            "eta_seconds",
            "downloaded_bytes",
            "total_bytes",
            "retry_count",
            "error_message",
            "output_path",
            "completed_at",
        }
        filtered = {k: v for k, v in updates.items() if k in allowed_cols}
        if not filtered:
            return self.get_download_job(job_id)

        filtered["updated_at"] = now_iso()
        assignments = ", ".join(f"{col} = ?" for col in filtered.keys())
        values = list(filtered.values()) + [job_id]
        with self._lock:
            self._conn.execute(f"UPDATE download_queue SET {assignments} WHERE id = ?", values)
            self._conn.commit()
        return self.get_download_job(job_id)

    def delete_download_job(self, job_id: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM download_queue WHERE id = ?", (job_id,))
            self._conn.commit()

    def clear_finished_history(self) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM download_queue WHERE status IN ('completed', 'failed', 'canceled')")
            self._conn.commit()
