use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

use crate::models::{
    AppSettings, DownloadJobRecord, PlaylistItemRecord, PlaylistRecord, PlaylistWithItems,
    VideoFormat, VideoRecord,
};

pub fn now_iso() -> String {
    Utc::now().to_rfc3339()
}

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
    pub data_dir: PathBuf,
    pub default_downloads_dir: PathBuf,
}

impl Database {
    pub fn open(data_dir: PathBuf, default_downloads_dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
        let db_path = data_dir.join("studiotube_rust.db");
        let conn = Connection::open(&db_path).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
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
            CREATE INDEX IF NOT EXISTS idx_playlist_items_order ON playlist_items(playlist_id, position);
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
            CREATE INDEX IF NOT EXISTS idx_download_queue_status ON download_queue(status, created_at);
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
            ",
        )
        .map_err(|e| e.to_string())?;

        // Recover interrupted downloads on restart
        conn.execute(
            "UPDATE download_queue SET status = 'queued', speed_bytes_per_sec = 0, eta_seconds = NULL, updated_at = ?1 WHERE status = 'downloading'",
            params![now_iso()],
        )
        .map_err(|e| e.to_string())?;

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            data_dir,
            default_downloads_dir,
        })
    }

    pub fn cookies_path(&self) -> PathBuf {
        self.data_dir.join("cookies.txt")
    }

    pub fn log_event(&self, level: &str, scope: &str, message: &str) {
        if let Ok(conn) = self.conn.lock() {
            let trimmed: String = message.chars().take(1000).collect();
            let _ = conn.execute(
                "INSERT INTO app_logs (level, scope, message, created_at) VALUES (?1, ?2, ?3, ?4)",
                params![level, scope, trimmed, now_iso()],
            );
        }
    }

    pub fn get_settings(&self) -> AppSettings {
        let mut map = HashMap::<String, String>::new();
        if let Ok(conn) = self.conn.lock() {
            if let Ok(mut stmt) = conn.prepare("SELECT key, value FROM settings") {
                if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
                    for row in rows.flatten() {
                        map.insert(row.0, row.1);
                    }
                }
            }
        }
        let cp = self.cookies_path();
        let has_cookies = cp.is_file();
        AppSettings {
            max_concurrent_downloads: map
                .get("maxConcurrentDownloads")
                .and_then(|v| v.parse::<i64>().ok())
                .unwrap_or(2)
                .clamp(1, 5),
            default_quality: map
                .get("defaultQuality")
                .cloned()
                .unwrap_or_else(|| "1080p".to_string()),
            default_video_format: map
                .get("defaultVideoFormat")
                .cloned()
                .unwrap_or_else(|| "mp4".to_string()),
            default_audio_format: map
                .get("defaultAudioFormat")
                .cloned()
                .unwrap_or_else(|| "mp3".to_string()),
            audio_only_default: map.get("audioOnlyDefault").map(|v| v == "true").unwrap_or(false),
            output_directory: map
                .get("outputDirectory")
                .cloned()
                .unwrap_or_else(|| self.default_downloads_dir.to_string_lossy().to_string()),
            filename_template: map
                .get("filenameTemplate")
                .cloned()
                .unwrap_or_else(|| "{title}".to_string()),
            rate_limit_kbps: map
                .get("rateLimitKbps")
                .and_then(|v| v.parse::<i64>().ok())
                .unwrap_or(0)
                .max(0),
            request_delay_seconds: map
                .get("requestDelaySeconds")
                .and_then(|v| v.parse::<i64>().ok())
                .unwrap_or(1)
                .clamp(0, 30),
            max_retries: map
                .get("maxRetries")
                .and_then(|v| v.parse::<i64>().ok())
                .unwrap_or(3)
                .clamp(0, 10),
            theme: if map.get("theme").map(|v| v == "light").unwrap_or(false) {
                "light".to_string()
            } else {
                "dark".to_string()
            },
            has_cookies_file: has_cookies,
            cookies_updated_at: if has_cookies {
                Some(now_iso())
            } else {
                None
            },
        }
    }

    pub fn update_settings(&self, patch: &serde_json::Value) -> Result<AppSettings, String> {
        let mut pairs: Vec<(String, String)> = Vec::new();
        if let Some(v) = patch.get("maxConcurrentDownloads").and_then(|x| x.as_i64()) {
            pairs.push(("maxConcurrentDownloads".into(), v.clamp(1, 5).to_string()));
        }
        if let Some(v) = patch.get("defaultQuality").and_then(|x| x.as_str()) {
            pairs.push(("defaultQuality".into(), v.to_string()));
        }
        if let Some(v) = patch.get("defaultVideoFormat").and_then(|x| x.as_str()) {
            pairs.push(("defaultVideoFormat".into(), v.to_string()));
        }
        if let Some(v) = patch.get("defaultAudioFormat").and_then(|x| x.as_str()) {
            pairs.push(("defaultAudioFormat".into(), v.to_string()));
        }
        if let Some(v) = patch.get("audioOnlyDefault").and_then(|x| x.as_bool()) {
            pairs.push(("audioOnlyDefault".into(), v.to_string()));
        }
        if let Some(v) = patch.get("outputDirectory").and_then(|x| x.as_str()) {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                let p = Path::new(trimmed);
                let has_parent = p
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir));
                if has_parent {
                    return Err("Output directory path cannot contain parent traversal.".to_string());
                }
                let forbidden_prefixes = ["/etc", "/usr", "/bin", "/sbin", "/boot", "/sys", "/proc", "/dev"];
                let lossy = p.to_string_lossy();
                if forbidden_prefixes
                    .iter()
                    .any(|pre| lossy == *pre || lossy.starts_with(&format!("{}/", pre)))
                {
                    return Err("Cannot use a protected system directory as the download folder.".to_string());
                }
                std::fs::create_dir_all(p)
                    .map_err(|e| format!("Invalid output directory: {}", e))?;
                let canonical = p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
                pairs.push(("outputDirectory".into(), canonical.to_string_lossy().to_string()));
            }
        }
        if let Some(v) = patch.get("filenameTemplate").and_then(|x| x.as_str()) {
            let val = if v.trim().is_empty() { "{title}" } else { v.trim() };
            pairs.push(("filenameTemplate".into(), val.to_string()));
        }
        if let Some(v) = patch.get("rateLimitKbps").and_then(|x| x.as_i64()) {
            pairs.push(("rateLimitKbps".into(), v.max(0).to_string()));
        }
        if let Some(v) = patch.get("requestDelaySeconds").and_then(|x| x.as_i64()) {
            pairs.push(("requestDelaySeconds".into(), v.clamp(0, 30).to_string()));
        }
        if let Some(v) = patch.get("maxRetries").and_then(|x| x.as_i64()) {
            pairs.push(("maxRetries".into(), v.clamp(0, 10).to_string()));
        }
        if let Some(v) = patch.get("theme").and_then(|x| x.as_str()) {
            pairs.push(("theme".into(), if v == "light" { "light" } else { "dark" }.into()));
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        for (k, v) in pairs {
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![k, v],
            )
            .map_err(|e| e.to_string())?;
        }
        drop(conn);
        Ok(self.get_settings())
    }

    fn map_video_row(r: &Row<'_>) -> rusqlite::Result<VideoRecord> {
        let tags_raw: String = r.get("tags_json")?;
        let cats_raw: String = r.get("categories_json")?;
        let fmts_raw: String = r.get("formats_json")?;
        let is_dl: i64 = r.get("is_downloaded")?;

        Ok(VideoRecord {
            id: r.get("id")?,
            youtube_id: r.get("youtube_id")?,
            url: r.get("url")?,
            title: r.get("title")?,
            description: r.get("description")?,
            channel_name: r.get("channel_name")?,
            channel_url: r.get("channel_url")?,
            channel_avatar: r.get("channel_avatar")?,
            duration_seconds: r.get("duration_seconds")?,
            upload_date: r.get("upload_date")?,
            view_count: r.get("view_count")?,
            tags: serde_json::from_str(&tags_raw).unwrap_or_default(),
            categories: serde_json::from_str(&cats_raw).unwrap_or_default(),
            thumbnail_url: r.get("thumbnail_url")?,
            local_thumbnail_path: r.get("local_thumbnail_path")?,
            local_media_path: r.get("local_media_path")?,
            local_description_path: r.get("local_description_path")?,
            local_metadata_path: r.get("local_metadata_path")?,
            media_type: r.get("media_type")?,
            format_label: r.get("format_label")?,
            file_size_bytes: r.get("file_size_bytes")?,
            is_downloaded: is_dl != 0,
            formats: serde_json::from_str::<Vec<VideoFormat>>(&fmts_raw).unwrap_or_default(),
            created_at: r.get("created_at")?,
            updated_at: r.get("updated_at")?,
        })
    }

    pub fn upsert_video(&self, v: &VideoRecord) -> Result<VideoRecord, String> {
        let now = now_iso();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing_id: Option<String> = conn
            .query_row(
                "SELECT id FROM videos WHERE youtube_id = ?1",
                params![v.youtube_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let tags_json = serde_json::to_string(&v.tags).unwrap_or_else(|_| "[]".to_string());
        let cats_json = serde_json::to_string(&v.categories).unwrap_or_else(|_| "[]".to_string());
        let fmts_json = serde_json::to_string(&v.formats).unwrap_or_else(|_| "[]".to_string());

        let target_id = if let Some(eid) = existing_id {
            conn.execute(
                "
                UPDATE videos SET
                    url = ?1, title = ?2, description = ?3, channel_name = ?4, channel_url = ?5,
                    channel_avatar = ?6, duration_seconds = ?7, upload_date = ?8, view_count = ?9,
                    tags_json = ?10, categories_json = ?11, thumbnail_url = ?12,
                    local_thumbnail_path = COALESCE(?13, local_thumbnail_path),
                    local_media_path = COALESCE(?14, local_media_path),
                    local_description_path = COALESCE(?15, local_description_path),
                    local_metadata_path = COALESCE(?16, local_metadata_path),
                    media_type = COALESCE(?17, media_type),
                    format_label = COALESCE(?18, format_label),
                    file_size_bytes = CASE WHEN ?19 > 0 THEN ?19 ELSE file_size_bytes END,
                    is_downloaded = CASE WHEN ?20 = 1 THEN 1 ELSE is_downloaded END,
                    formats_json = CASE WHEN ?21 != '[]' THEN ?21 ELSE formats_json END,
                    updated_at = ?22
                WHERE id = ?23
                ",
                params![
                    v.url,
                    v.title,
                    v.description,
                    v.channel_name,
                    v.channel_url,
                    v.channel_avatar,
                    v.duration_seconds,
                    v.upload_date,
                    v.view_count,
                    tags_json,
                    cats_json,
                    v.thumbnail_url,
                    v.local_thumbnail_path,
                    v.local_media_path,
                    v.local_description_path,
                    v.local_metadata_path,
                    v.media_type,
                    v.format_label,
                    v.file_size_bytes,
                    if v.is_downloaded { 1 } else { 0 },
                    fmts_json,
                    now,
                    eid
                ],
            )
            .map_err(|e| e.to_string())?;
            eid
        } else {
            let new_id = if v.id.is_empty() {
                Uuid::new_v4().to_string()
            } else {
                v.id.clone()
            };
            conn.execute(
                "
                INSERT INTO videos (
                    id, youtube_id, url, title, description, channel_name, channel_url, channel_avatar,
                    duration_seconds, upload_date, view_count, tags_json, categories_json, thumbnail_url,
                    local_thumbnail_path, local_media_path, local_description_path, local_metadata_path,
                    media_type, format_label, file_size_bytes, is_downloaded, formats_json, created_at, updated_at
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                    ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25
                )
                ",
                params![
                    new_id,
                    v.youtube_id,
                    v.url,
                    v.title,
                    v.description,
                    v.channel_name,
                    v.channel_url,
                    v.channel_avatar,
                    v.duration_seconds,
                    v.upload_date,
                    v.view_count,
                    tags_json,
                    cats_json,
                    v.thumbnail_url,
                    v.local_thumbnail_path,
                    v.local_media_path,
                    v.local_description_path,
                    v.local_metadata_path,
                    v.media_type,
                    v.format_label,
                    v.file_size_bytes,
                    if v.is_downloaded { 1 } else { 0 },
                    fmts_json,
                    now,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
            new_id
        };
        drop(conn);
        self.get_video_by_id(&target_id)?
            .ok_or_else(|| "Failed to retrieve saved video".to_string())
    }

    pub fn get_video_by_id(&self, id: &str) -> Result<Option<VideoRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row("SELECT * FROM videos WHERE id = ?1", params![id], Self::map_video_row)
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn list_videos(&self, downloaded_only: bool) -> Result<Vec<VideoRecord>, String> {
        let sql = if downloaded_only {
            "SELECT * FROM videos WHERE is_downloaded = 1 ORDER BY updated_at DESC"
        } else {
            "SELECT * FROM videos ORDER BY updated_at DESC"
        };
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::map_video_row)
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn get_playlists_for_video(&self, video_id: &str) -> Vec<String> {
        let Ok(conn) = self.conn.lock() else {
            return vec![];
        };
        let Ok(mut stmt) = conn.prepare("SELECT playlist_id FROM playlist_items WHERE video_id = ?1") else {
            return vec![];
        };
        let Ok(rows) = stmt.query_map(params![video_id], |r| r.get::<_, String>(0)) else {
            return vec![];
        };
        rows.flatten().collect()
    }

    pub fn delete_video(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM videos WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn mark_video_deleted_media(&self, id: &str) -> Result<Option<VideoRecord>, String> {
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE videos SET local_media_path = NULL, file_size_bytes = 0, is_downloaded = 0, updated_at = ?1 WHERE id = ?2",
                params![now_iso(), id],
            )
            .map_err(|e| e.to_string())?;
        }
        self.get_video_by_id(id)
    }

    pub fn get_playlist_name(&self, playlist_id: &str) -> Option<String> {
        let conn = self.conn.lock().ok()?;
        conn.query_row(
            "SELECT name FROM playlists WHERE id = ?1",
            params![playlist_id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn create_playlist(
        &self,
        name: &str,
        description: &str,
        creator: &str,
        source_url: Option<&str>,
        youtube_playlist_id: Option<&str>,
        cover_thumbnail: Option<&str>,
        total_views: Option<i64>,
    ) -> Result<PlaylistWithItems, String> {
        let id = Uuid::new_v4().to_string();
        let now = now_iso();
        let clean_name = if name.trim().is_empty() { "Untitled Playlist" } else { name.trim() };
        let clean_creator = if creator.trim().is_empty() { "StudioTube User" } else { creator.trim() };
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.execute(
                "
                INSERT INTO playlists (
                    id, name, description, creator, source_url, youtube_playlist_id,
                    cover_thumbnail, total_views, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                ",
                params![
                    id,
                    clean_name,
                    description,
                    clean_creator,
                    source_url,
                    youtube_playlist_id,
                    cover_thumbnail,
                    total_views,
                    now,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        self.get_playlist_with_items(&id)?
            .ok_or_else(|| "Failed to load created playlist".to_string())
    }

    fn map_playlist_row(r: &Row<'_>) -> rusqlite::Result<PlaylistRecord> {
        Ok(PlaylistRecord {
            id: r.get("id")?,
            name: r.get("name")?,
            description: r.get("description")?,
            creator: r.get("creator")?,
            source_url: r.get("source_url")?,
            youtube_playlist_id: r.get("youtube_playlist_id")?,
            cover_thumbnail: r.get("resolved_cover")?,
            total_views: r.get("total_views")?,
            video_count: r.get("video_count")?,
            downloaded_count: r.get("downloaded_count")?,
            total_duration_seconds: r.get("total_duration_seconds")?,
            created_at: r.get("created_at")?,
            updated_at: r.get("updated_at")?,
        })
    }

    pub fn list_playlists(&self) -> Result<Vec<PlaylistRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "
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
                ",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::map_playlist_row)
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn get_playlist_with_items(&self, playlist_id: &str) -> Result<Option<PlaylistWithItems>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let pl_opt = conn
            .query_row(
                "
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
                WHERE p.id = ?1
                GROUP BY p.id
                ",
                params![playlist_id],
                Self::map_playlist_row,
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some(playlist) = pl_opt else {
            return Ok(None);
        };

        let mut stmt = conn
            .prepare(
                "
                SELECT pi.id AS item_id, pi.playlist_id, pi.video_id, pi.position, pi.added_at, v.*
                FROM playlist_items pi
                JOIN videos v ON v.id = pi.video_id
                WHERE pi.playlist_id = ?1
                ORDER BY pi.position ASC
                ",
            )
            .map_err(|e| e.to_string())?;
        let items_iter = stmt
            .query_map(params![playlist_id], |r| {
                Ok(PlaylistItemRecord {
                    item_id: r.get("item_id")?,
                    playlist_id: r.get("playlist_id")?,
                    video_id: r.get("video_id")?,
                    position: r.get("position")?,
                    added_at: r.get("added_at")?,
                    video: Self::map_video_row(r)?,
                })
            })
            .map_err(|e| e.to_string())?;

        Ok(Some(PlaylistWithItems {
            playlist,
            items: items_iter.flatten().collect(),
        }))
    }

    pub fn update_playlist(
        &self,
        playlist_id: &str,
        name: Option<&str>,
        description: Option<&str>,
        creator: Option<&str>,
    ) -> Result<Option<PlaylistWithItems>, String> {
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let existing: Option<(String, String, String)> = conn
                .query_row(
                    "SELECT name, description, creator FROM playlists WHERE id = ?1",
                    params![playlist_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((cur_name, cur_desc, cur_creator)) = existing else {
                return Ok(None);
            };
            let new_name = name
                .map(|s| if s.trim().is_empty() { cur_name.clone() } else { s.trim().to_string() })
                .unwrap_or(cur_name);
            let new_desc = description.map(|s| s.to_string()).unwrap_or(cur_desc);
            let new_creator = creator
                .map(|s| if s.trim().is_empty() { cur_creator.clone() } else { s.trim().to_string() })
                .unwrap_or(cur_creator);
            conn.execute(
                "UPDATE playlists SET name = ?1, description = ?2, creator = ?3, updated_at = ?4 WHERE id = ?5",
                params![new_name, new_desc, new_creator, now_iso(), playlist_id],
            )
            .map_err(|e| e.to_string())?;
        }
        self.get_playlist_with_items(playlist_id)
    }

    pub fn delete_playlist(&self, playlist_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM playlists WHERE id = ?1", params![playlist_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn add_video_to_playlist(&self, playlist_id: &str, video_id: &str) -> Result<(bool, bool), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let exists: Option<String> = conn
            .query_row(
                "SELECT id FROM playlist_items WHERE playlist_id = ?1 AND video_id = ?2",
                params![playlist_id, video_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if exists.is_some() {
            return Ok((false, true));
        }
        let max_pos: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(position), -1) FROM playlist_items WHERE playlist_id = ?1",
                params![playlist_id],
                |r| r.get(0),
            )
            .unwrap_or(-1);
        let now = now_iso();
        conn.execute(
            "INSERT INTO playlist_items (id, playlist_id, video_id, position, added_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![Uuid::new_v4().to_string(), playlist_id, video_id, max_pos + 1, now],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
            params![now, playlist_id],
        )
        .map_err(|e| e.to_string())?;
        Ok((true, false))
    }

    pub fn remove_video_from_playlist(&self, playlist_id: &str, video_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM playlist_items WHERE playlist_id = ?1 AND video_id = ?2",
            params![playlist_id, video_id],
        )
        .map_err(|e| e.to_string())?;

        let mut stmt = conn
            .prepare("SELECT id FROM playlist_items WHERE playlist_id = ?1 ORDER BY position ASC")
            .map_err(|e| e.to_string())?;
        let ids: Vec<String> = stmt
            .query_map(params![playlist_id], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();
        for (idx, item_id) in ids.iter().enumerate() {
            conn.execute(
                "UPDATE playlist_items SET position = ?1 WHERE id = ?2",
                params![idx as i64, item_id],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
            params![now_iso(), playlist_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reorder_playlist_items(&self, playlist_id: &str, ordered_video_ids: &[String]) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        for (idx, vid) in ordered_video_ids.iter().enumerate() {
            conn.execute(
                "UPDATE playlist_items SET position = ?1 WHERE playlist_id = ?2 AND video_id = ?3",
                params![idx as i64, playlist_id, vid],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
            params![now_iso(), playlist_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn move_video_between_playlists(
        &self,
        from_playlist_id: &str,
        to_playlist_id: &str,
        video_id: &str,
    ) -> Result<(bool, bool), String> {
        let res = self.add_video_to_playlist(to_playlist_id, video_id)?;
        if from_playlist_id != to_playlist_id {
            self.remove_video_from_playlist(from_playlist_id, video_id)?;
        }
        Ok(res)
    }

    // Download Queue
    fn map_job_row(r: &Row<'_>) -> rusqlite::Result<DownloadJobRecord> {
        let ao: i64 = r.get("audio_only")?;
        Ok(DownloadJobRecord {
            id: r.get("id")?,
            video_id: r.get("video_id")?,
            playlist_id: r.get("playlist_id")?,
            playlist_name: r.get("playlist_name")?,
            url: r.get("url")?,
            title: r.get("title")?,
            channel_name: r.get("channel_name")?,
            thumbnail_url: r.get("thumbnail_url")?,
            duration_seconds: r.get("duration_seconds")?,
            quality: r.get("quality")?,
            format: r.get("format")?,
            audio_only: ao != 0,
            status: r.get("status")?,
            progress: r.get("progress")?,
            speed_bytes_per_sec: r.get("speed_bytes_per_sec")?,
            eta_seconds: r.get("eta_seconds")?,
            downloaded_bytes: r.get("downloaded_bytes")?,
            total_bytes: r.get("total_bytes")?,
            retry_count: r.get("retry_count")?,
            error_message: r.get("error_message")?,
            output_path: r.get("output_path")?,
            created_at: r.get("created_at")?,
            updated_at: r.get("updated_at")?,
            completed_at: r.get("completed_at")?,
        })
    }

    pub fn create_download_job(
        &self,
        video: &VideoRecord,
        playlist_id: Option<&str>,
        quality: &str,
        format: &str,
        audio_only: bool,
    ) -> Result<DownloadJobRecord, String> {
        let id = Uuid::new_v4().to_string();
        let now = now_iso();
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.execute(
                "
                INSERT INTO download_queue (
                    id, video_id, playlist_id, url, title, channel_name, thumbnail_url,
                    duration_seconds, quality, format, audio_only, status, progress, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'queued', 0, ?12, ?13)
                ",
                params![
                    id,
                    video.id,
                    playlist_id,
                    video.url,
                    video.title,
                    video.channel_name,
                    video.thumbnail_url,
                    video.duration_seconds,
                    quality,
                    format,
                    if audio_only { 1 } else { 0 },
                    now,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        self.get_download_job(&id)?
            .ok_or_else(|| "Failed to load created job".to_string())
    }

    pub fn get_download_job(&self, job_id: &str) -> Result<Option<DownloadJobRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "
            SELECT dq.*, p.name AS playlist_name
            FROM download_queue dq
            LEFT JOIN playlists p ON p.id = dq.playlist_id
            WHERE dq.id = ?1
            ",
            params![job_id],
            Self::map_job_row,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_download_jobs(&self) -> Result<Vec<DownloadJobRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "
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
                ",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::map_job_row)
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn update_download_job_state(&self, job: &DownloadJobRecord) -> Result<Option<DownloadJobRecord>, String> {
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.execute(
                "
                UPDATE download_queue SET
                    status = ?1, progress = ?2, speed_bytes_per_sec = ?3, eta_seconds = ?4,
                    downloaded_bytes = ?5, total_bytes = ?6, retry_count = ?7,
                    error_message = ?8, output_path = ?9, completed_at = ?10, updated_at = ?11
                WHERE id = ?12
                ",
                params![
                    job.status,
                    job.progress,
                    job.speed_bytes_per_sec,
                    job.eta_seconds,
                    job.downloaded_bytes,
                    job.total_bytes,
                    job.retry_count,
                    job.error_message,
                    job.output_path,
                    job.completed_at,
                    now_iso(),
                    job.id
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        self.get_download_job(&job.id)
    }

    pub fn delete_download_job(&self, job_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM download_queue WHERE id = ?1", params![job_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_finished_history(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM download_queue WHERE status IN ('completed', 'failed', 'canceled')", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playlist_dedup_and_reorder() {
        let tmp = std::env::temp_dir().join(format!("st_test_{}", Uuid::new_v4()));
        let db = Database::open(tmp.clone(), tmp.join("dl")).unwrap();
        let v1 = db
            .upsert_video(&VideoRecord {
                id: String::new(),
                youtube_id: "dQw4w9WgXcQ".into(),
                url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".into(),
                title: "Video One".into(),
                description: String::new(),
                channel_name: "Chan".into(),
                channel_url: String::new(),
                channel_avatar: String::new(),
                duration_seconds: 120,
                upload_date: String::new(),
                view_count: 100,
                tags: vec![],
                categories: vec![],
                thumbnail_url: String::new(),
                local_thumbnail_path: None,
                local_media_path: None,
                local_description_path: None,
                local_metadata_path: None,
                media_type: "video".into(),
                format_label: None,
                file_size_bytes: 0,
                is_downloaded: false,
                formats: vec![],
                created_at: String::new(),
                updated_at: String::new(),
            })
            .unwrap();
        let v2 = db
            .upsert_video(&VideoRecord {
                id: String::new(),
                youtube_id: "jNQXAC9IVRw".into(),
                url: "https://www.youtube.com/watch?v=jNQXAC9IVRw".into(),
                title: "Video Two".into(),
                ..v1.clone()
            })
            .unwrap();

        let pl = db.create_playlist("Test", "", "Tester", None, None, None, None).unwrap();
        assert_eq!(db.add_video_to_playlist(&pl.playlist.id, &v1.id).unwrap(), (true, false));
        assert_eq!(db.add_video_to_playlist(&pl.playlist.id, &v1.id).unwrap(), (false, true));
        assert_eq!(db.add_video_to_playlist(&pl.playlist.id, &v2.id).unwrap(), (true, false));

        db.reorder_playlist_items(&pl.playlist.id, &[v2.id.clone(), v1.id.clone()]).unwrap();
        let loaded = db.get_playlist_with_items(&pl.playlist.id).unwrap().unwrap();
        assert_eq!(loaded.items[0].video.id, v2.id);
        assert_eq!(loaded.items[1].video.id, v1.id);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
