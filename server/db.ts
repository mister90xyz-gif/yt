import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  AppSettings,
  DownloadJobRecord,
  DownloadStatus,
  PlaylistItemRecord,
  PlaylistRecord,
  PlaylistWithItems,
  VideoFormat,
  VideoRecord,
} from '../shared/types.ts';
import { resolveSafePath } from './security.ts';

const WORKSPACE_ROOT = process.cwd();
const DATA_DIR = path.resolve(WORKSPACE_ROOT, 'data');
const DB_PATH = path.resolve(DATA_DIR, 'studiotube.db');
export const DEFAULT_DOWNLOADS_ROOT = path.resolve(WORKSPACE_ROOT, 'YouTube_Downloads');
export const COOKIES_FILE_PATH = path.resolve(DATA_DIR, 'cookies.txt');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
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
`);

// Crash recovery: any downloads left in 'downloading' state on abrupt restart become 'queued'
db.prepare(`
  UPDATE download_queue
  SET status = 'queued',
      speed_bytes_per_sec = 0,
      eta_seconds = NULL,
      updated_at = ?
  WHERE status = 'downloading'
`).run(new Date().toISOString());

const DEFAULT_SETTINGS: AppSettings = {
  maxConcurrentDownloads: 2,
  defaultQuality: '1080p',
  defaultVideoFormat: 'mp4',
  defaultAudioFormat: 'mp3',
  audioOnlyDefault: false,
  outputDirectory: DEFAULT_DOWNLOADS_ROOT,
  filenameTemplate: '{title}',
  rateLimitKbps: 0,
  requestDelaySeconds: 1,
  maxRetries: 3,
  theme: 'dark',
  hasCookiesFile: fs.existsSync(COOKIES_FILE_PATH),
  cookiesUpdatedAt: null,
};

function nowIso(): string {
  return new Date().toISOString();
}

export function logEvent(level: 'info' | 'warn' | 'error', scope: string, message: string): void {
  try {
    db.prepare(`INSERT INTO app_logs (level, scope, message, created_at) VALUES (?, ?, ?, ?)`).run(
      level,
      scope,
      message.slice(0, 1000),
      nowIso()
    );
  } catch {
    // Non-fatal logging fallback
  }
}

export function getSettings(): AppSettings {
  const rows = db.prepare(`SELECT key, value FROM settings`).all() as Array<{ key: string; value: string }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const cookiesExists = fs.existsSync(COOKIES_FILE_PATH);
  let cookiesUpdatedAt: string | null = null;
  if (cookiesExists) {
    try {
      cookiesUpdatedAt = fs.statSync(COOKIES_FILE_PATH).mtime.toISOString();
    } catch {
      cookiesUpdatedAt = null;
    }
  }

  let outputDirectory = map.get('outputDirectory') || DEFAULT_DOWNLOADS_ROOT;
  try {
    // Confine custom output directory cleanly under workspace or allow valid path if resolved
    outputDirectory = path.resolve(outputDirectory);
  } catch {
    outputDirectory = DEFAULT_DOWNLOADS_ROOT;
  }

  return {
    maxConcurrentDownloads: Math.min(5, Math.max(1, Number(map.get('maxConcurrentDownloads') ?? DEFAULT_SETTINGS.maxConcurrentDownloads) || 2)),
    defaultQuality: map.get('defaultQuality') || DEFAULT_SETTINGS.defaultQuality,
    defaultVideoFormat: map.get('defaultVideoFormat') || DEFAULT_SETTINGS.defaultVideoFormat,
    defaultAudioFormat: map.get('defaultAudioFormat') || DEFAULT_SETTINGS.defaultAudioFormat,
    audioOnlyDefault: map.get('audioOnlyDefault') === 'true',
    outputDirectory,
    filenameTemplate: map.get('filenameTemplate') || DEFAULT_SETTINGS.filenameTemplate,
    rateLimitKbps: Math.max(0, Number(map.get('rateLimitKbps') ?? DEFAULT_SETTINGS.rateLimitKbps) || 0),
    requestDelaySeconds: Math.min(30, Math.max(0, Number(map.get('requestDelaySeconds') ?? DEFAULT_SETTINGS.requestDelaySeconds) || 0)),
    maxRetries: Math.min(10, Math.max(0, Number(map.get('maxRetries') ?? DEFAULT_SETTINGS.maxRetries) || 3)),
    theme: map.get('theme') === 'light' ? 'light' : 'dark',
    hasCookiesFile: cookiesExists,
    cookiesUpdatedAt,
  };
}

export function updateSettings(partial: Partial<AppSettings>): AppSettings {
  const current = getSettings();
  const upsert = db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  const merged: Record<string, string> = {};
  if (partial.maxConcurrentDownloads !== undefined) {
    merged.maxConcurrentDownloads = String(Math.min(5, Math.max(1, Math.round(partial.maxConcurrentDownloads))));
  }
  if (partial.defaultQuality !== undefined) {
    merged.defaultQuality = String(partial.defaultQuality);
  }
  if (partial.defaultVideoFormat !== undefined) {
    merged.defaultVideoFormat = String(partial.defaultVideoFormat);
  }
  if (partial.defaultAudioFormat !== undefined) {
    merged.defaultAudioFormat = String(partial.defaultAudioFormat);
  }
  if (partial.audioOnlyDefault !== undefined) {
    merged.audioOnlyDefault = String(Boolean(partial.audioOnlyDefault));
  }
  if (partial.outputDirectory !== undefined) {
    const requested = partial.outputDirectory.trim();
    if (requested) {
      if (path.isAbsolute(requested) && !requested.startsWith(WORKSPACE_ROOT)) {
        throw new Error('Output directory must stay within the workspace or YouTube_Downloads folder.');
      }
      const resolved = path.isAbsolute(requested)
        ? resolveSafePath(WORKSPACE_ROOT, path.relative(WORKSPACE_ROOT, requested))
        : resolveSafePath(WORKSPACE_ROOT, requested);
      merged.outputDirectory = resolved;
    } else {
      merged.outputDirectory = current.outputDirectory;
    }
  }
  if (partial.filenameTemplate !== undefined) {
    merged.filenameTemplate = partial.filenameTemplate.trim() || '{title}';
  }
  if (partial.rateLimitKbps !== undefined) {
    merged.rateLimitKbps = String(Math.max(0, Math.round(partial.rateLimitKbps)));
  }
  if (partial.requestDelaySeconds !== undefined) {
    merged.requestDelaySeconds = String(Math.min(30, Math.max(0, Math.round(partial.requestDelaySeconds))));
  }
  if (partial.maxRetries !== undefined) {
    merged.maxRetries = String(Math.min(10, Math.max(0, Math.round(partial.maxRetries))));
  }
  if (partial.theme !== undefined) {
    merged.theme = partial.theme === 'light' ? 'light' : 'dark';
  }

  for (const [k, v] of Object.entries(merged)) {
    upsert.run(k, v);
  }

  return getSettings();
}

function mapVideoRow(row: Record<string, unknown>): VideoRecord {
  const safeParse = <T>(raw: unknown, fallback: T): T => {
    if (typeof raw !== 'string' || !raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  };

  return {
    id: String(row.id),
    youtubeId: String(row.youtube_id),
    url: String(row.url),
    title: String(row.title),
    description: String(row.description ?? ''),
    channelName: String(row.channel_name ?? ''),
    channelUrl: String(row.channel_url ?? ''),
    channelAvatar: String(row.channel_avatar ?? ''),
    durationSeconds: Number(row.duration_seconds ?? 0),
    uploadDate: String(row.upload_date ?? ''),
    viewCount: Number(row.view_count ?? 0),
    tags: safeParse<string[]>(row.tags_json, []),
    categories: safeParse<string[]>(row.categories_json, []),
    thumbnailUrl: String(row.thumbnail_url ?? ''),
    localThumbnailPath: row.local_thumbnail_path ? String(row.local_thumbnail_path) : null,
    localMediaPath: row.local_media_path ? String(row.local_media_path) : null,
    localDescriptionPath: row.local_description_path ? String(row.local_description_path) : null,
    localMetadataPath: row.local_metadata_path ? String(row.local_metadata_path) : null,
    mediaType: row.media_type === 'audio' ? 'audio' : 'video',
    formatLabel: row.format_label ? String(row.format_label) : null,
    fileSizeBytes: Number(row.file_size_bytes ?? 0),
    isDownloaded: Boolean(row.is_downloaded),
    formats: safeParse<VideoFormat[]>(row.formats_json, []),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function upsertVideo(video: Partial<VideoRecord> & { youtubeId: string; url: string; title: string }): VideoRecord {
  const existing = db
    .prepare(`SELECT * FROM videos WHERE youtube_id = ?`)
    .get(video.youtubeId) as Record<string, unknown> | undefined;

  const now = nowIso();
  if (existing) {
    const id = String(existing.id);
    db.prepare(`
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
        formats_json = CASE WHEN ? != '[]' THEN ? ELSE formats_json END,
        updated_at = ?
      WHERE id = ?
    `).run(
      video.url,
      video.title,
      video.description ?? String(existing.description ?? ''),
      video.channelName ?? String(existing.channel_name ?? ''),
      video.channelUrl ?? String(existing.channel_url ?? ''),
      video.channelAvatar ?? String(existing.channel_avatar ?? ''),
      video.durationSeconds ?? Number(existing.duration_seconds ?? 0),
      video.uploadDate ?? String(existing.upload_date ?? ''),
      video.viewCount ?? Number(existing.view_count ?? 0),
      JSON.stringify(video.tags ?? JSON.parse(String(existing.tags_json || '[]'))),
      JSON.stringify(video.categories ?? JSON.parse(String(existing.categories_json || '[]'))),
      video.thumbnailUrl ?? String(existing.thumbnail_url ?? ''),
      video.localThumbnailPath ?? null,
      video.localMediaPath ?? null,
      video.localDescriptionPath ?? null,
      video.localMetadataPath ?? null,
      video.mediaType ?? null,
      video.formatLabel ?? null,
      video.fileSizeBytes ?? 0,
      video.fileSizeBytes ?? 0,
      video.isDownloaded ? 1 : 0,
      JSON.stringify(video.formats ?? []),
      JSON.stringify(video.formats ?? []),
      now,
      id
    );
    return getVideoById(id)!;
  }

  const id = video.id || crypto.randomUUID();
  db.prepare(`
    INSERT INTO videos (
      id, youtube_id, url, title, description, channel_name, channel_url, channel_avatar,
      duration_seconds, upload_date, view_count, tags_json, categories_json,
      thumbnail_url, local_thumbnail_path, local_media_path, local_description_path,
      local_metadata_path, media_type, format_label, file_size_bytes, is_downloaded,
      formats_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    video.youtubeId,
    video.url,
    video.title,
    video.description ?? '',
    video.channelName ?? '',
    video.channelUrl ?? '',
    video.channelAvatar ?? '',
    video.durationSeconds ?? 0,
    video.uploadDate ?? '',
    video.viewCount ?? 0,
    JSON.stringify(video.tags ?? []),
    JSON.stringify(video.categories ?? []),
    video.thumbnailUrl ?? '',
    video.localThumbnailPath ?? null,
    video.localMediaPath ?? null,
    video.localDescriptionPath ?? null,
    video.localMetadataPath ?? null,
    video.mediaType ?? 'video',
    video.formatLabel ?? null,
    video.fileSizeBytes ?? 0,
    video.isDownloaded ? 1 : 0,
    JSON.stringify(video.formats ?? []),
    now,
    now
  );
  return getVideoById(id)!;
}

export function getVideoById(id: string): VideoRecord | null {
  const row = db.prepare(`SELECT * FROM videos WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  return row ? mapVideoRow(row) : null;
}

export function getVideoByYoutubeId(youtubeId: string): VideoRecord | null {
  const row = db.prepare(`SELECT * FROM videos WHERE youtube_id = ?`).get(youtubeId) as Record<string, unknown> | undefined;
  return row ? mapVideoRow(row) : null;
}

export function listVideos(options?: { downloadedOnly?: boolean }): VideoRecord[] {
  const sql = options?.downloadedOnly
    ? `SELECT * FROM videos WHERE is_downloaded = 1 ORDER BY updated_at DESC`
    : `SELECT * FROM videos ORDER BY updated_at DESC`;
  const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;
  return rows.map(mapVideoRow);
}

export function markVideoDeletedMedia(videoId: string): VideoRecord | null {
  const video = getVideoById(videoId);
  if (!video) return null;
  db.prepare(`
    UPDATE videos
    SET local_media_path = NULL,
        is_downloaded = 0,
        file_size_bytes = 0,
        updated_at = ?
    WHERE id = ?
  `).run(nowIso(), videoId);
  return getVideoById(videoId);
}

export function deleteVideoRecord(videoId: string): void {
  db.prepare(`DELETE FROM videos WHERE id = ?`).run(videoId);
}

function mapPlaylistRow(row: Record<string, unknown>): PlaylistRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ''),
    creator: String(row.creator ?? 'StudioTube User'),
    sourceUrl: row.source_url ? String(row.source_url) : null,
    youtubePlaylistId: row.youtube_playlist_id ? String(row.youtube_playlist_id) : null,
    coverThumbnail: row.cover_thumbnail ? String(row.cover_thumbnail) : null,
    totalViews: row.total_views !== null && row.total_views !== undefined ? Number(row.total_views) : null,
    videoCount: Number(row.video_count ?? 0),
    downloadedCount: Number(row.downloaded_count ?? 0),
    totalDurationSeconds: Number(row.total_duration_seconds ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function listPlaylists(): PlaylistRecord[] {
  const rows = db.prepare(`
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
      ) AS cover_thumbnail
    FROM playlists p
    LEFT JOIN playlist_items pi ON pi.playlist_id = p.id
    LEFT JOIN videos v ON v.id = pi.video_id
    GROUP BY p.id
    ORDER BY p.updated_at DESC
  `).all() as Array<Record<string, unknown>>;

  return rows.map(mapPlaylistRow);
}

export function getPlaylistWithItems(playlistId: string): PlaylistWithItems | null {
  const pRow = db.prepare(`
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
      ) AS cover_thumbnail
    FROM playlists p
    LEFT JOIN playlist_items pi ON pi.playlist_id = p.id
    LEFT JOIN videos v ON v.id = pi.video_id
    WHERE p.id = ?
    GROUP BY p.id
  `).get(playlistId) as Record<string, unknown> | undefined;

  if (!pRow) return null;

  const itemRows = db.prepare(`
    SELECT
      pi.id AS item_id,
      pi.playlist_id,
      pi.video_id,
      pi.position,
      pi.added_at,
      v.*
    FROM playlist_items pi
    JOIN videos v ON v.id = pi.video_id
    WHERE pi.playlist_id = ?
    ORDER BY pi.position ASC
  `).all(playlistId) as Array<Record<string, unknown>>;

  const items: PlaylistItemRecord[] = itemRows.map((row) => ({
    itemId: String(row.item_id),
    playlistId: String(row.playlist_id),
    videoId: String(row.video_id),
    position: Number(row.position),
    addedAt: String(row.added_at),
    video: mapVideoRow(row),
  }));

  return {
    ...mapPlaylistRow(pRow),
    items,
  };
}

export function createPlaylist(input: {
  name: string;
  description?: string;
  creator?: string;
  sourceUrl?: string | null;
  youtubePlaylistId?: string | null;
  coverThumbnail?: string | null;
  totalViews?: number | null;
}): PlaylistRecord {
  const id = crypto.randomUUID();
  const now = nowIso();
  db.prepare(`
    INSERT INTO playlists (
      id, name, description, creator, source_url, youtube_playlist_id,
      cover_thumbnail, total_views, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.name.trim() || 'Untitled Playlist',
    input.description ?? '',
    input.creator?.trim() || 'StudioTube User',
    input.sourceUrl ?? null,
    input.youtubePlaylistId ?? null,
    input.coverThumbnail ?? null,
    input.totalViews ?? null,
    now,
    now
  );
  return listPlaylists().find((p) => p.id === id)!;
}

export function findPlaylistByYoutubeId(youtubePlaylistId: string): PlaylistRecord | null {
  const row = db
    .prepare(`SELECT id FROM playlists WHERE youtube_playlist_id = ?`)
    .get(youtubePlaylistId) as { id: string } | undefined;
  if (!row) return null;
  return listPlaylists().find((p) => p.id === row.id) ?? null;
}

export function updatePlaylist(
  playlistId: string,
  updates: { name?: string; description?: string; creator?: string; coverThumbnail?: string | null }
): PlaylistRecord | null {
  const existing = db.prepare(`SELECT * FROM playlists WHERE id = ?`).get(playlistId) as Record<string, unknown> | undefined;
  if (!existing) return null;

  db.prepare(`
    UPDATE playlists
    SET name = ?,
        description = ?,
        creator = ?,
        cover_thumbnail = ?,
        updated_at = ?
    WHERE id = ?
  `).run(
    updates.name !== undefined ? updates.name.trim() || String(existing.name) : String(existing.name),
    updates.description !== undefined ? updates.description : String(existing.description ?? ''),
    updates.creator !== undefined ? updates.creator.trim() || String(existing.creator) : String(existing.creator),
    updates.coverThumbnail !== undefined
      ? updates.coverThumbnail
      : existing.cover_thumbnail
        ? String(existing.cover_thumbnail)
        : null,
    nowIso(),
    playlistId
  );

  return listPlaylists().find((p) => p.id === playlistId) ?? null;
}

export function deletePlaylist(playlistId: string): void {
  db.prepare(`DELETE FROM playlists WHERE id = ?`).run(playlistId);
}

export function addVideoToPlaylist(playlistId: string, videoId: string): { added: boolean; duplicate: boolean } {
  const exists = db
    .prepare(`SELECT id FROM playlist_items WHERE playlist_id = ? AND video_id = ?`)
    .get(playlistId, videoId) as { id: string } | undefined;

  if (exists) {
    return { added: false, duplicate: true };
  }

  const maxRow = db
    .prepare(`SELECT COALESCE(MAX(position), -1) AS max_pos FROM playlist_items WHERE playlist_id = ?`)
    .get(playlistId) as { max_pos: number };

  const now = nowIso();
  db.prepare(`
    INSERT INTO playlist_items (id, playlist_id, video_id, position, added_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(crypto.randomUUID(), playlistId, videoId, Number(maxRow.max_pos) + 1, now);

  db.prepare(`UPDATE playlists SET updated_at = ? WHERE id = ?`).run(now, playlistId);
  return { added: true, duplicate: false };
}

export function removeVideoFromPlaylist(playlistId: string, videoId: string): void {
  db.prepare(`DELETE FROM playlist_items WHERE playlist_id = ? AND video_id = ?`).run(playlistId, videoId);
  normalizePlaylistPositions(playlistId);
}

export function moveVideoBetweenPlaylists(
  fromPlaylistId: string,
  toPlaylistId: string,
  videoId: string
): { moved: boolean; duplicateInTarget: boolean } {
  const res = addVideoToPlaylist(toPlaylistId, videoId);
  removeVideoFromPlaylist(fromPlaylistId, videoId);
  return { moved: true, duplicateInTarget: res.duplicate };
}

export function reorderPlaylistItems(playlistId: string, orderedVideoIds: string[]): void {
  const now = nowIso();
  const updatePos = db.prepare(`UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND video_id = ?`);

  db.exec('BEGIN IMMEDIATE;');
  try {
    orderedVideoIds.forEach((vid, index) => {
      updatePos.run(index, playlistId, vid);
    });
    db.prepare(`UPDATE playlists SET updated_at = ? WHERE id = ?`).run(now, playlistId);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

function normalizePlaylistPositions(playlistId: string): void {
  const rows = db
    .prepare(`SELECT id FROM playlist_items WHERE playlist_id = ? ORDER BY position ASC`)
    .all(playlistId) as Array<{ id: string }>;
  const stmt = db.prepare(`UPDATE playlist_items SET position = ? WHERE id = ?`);
  rows.forEach((r, idx) => stmt.run(idx, r.id));
  db.prepare(`UPDATE playlists SET updated_at = ? WHERE id = ?`).run(nowIso(), playlistId);
}

export function getPlaylistsForVideo(videoId: string): string[] {
  const rows = db
    .prepare(`SELECT playlist_id FROM playlist_items WHERE video_id = ?`)
    .all(videoId) as Array<{ playlist_id: string }>;
  return rows.map((r) => r.playlist_id);
}

function mapQueueRow(row: Record<string, unknown>): DownloadJobRecord {
  return {
    id: String(row.id),
    videoId: String(row.video_id),
    playlistId: row.playlist_id ? String(row.playlist_id) : null,
    playlistName: row.playlist_name ? String(row.playlist_name) : null,
    url: String(row.url),
    title: String(row.title),
    channelName: String(row.channel_name ?? ''),
    thumbnailUrl: String(row.thumbnail_url ?? ''),
    durationSeconds: Number(row.duration_seconds ?? 0),
    quality: String(row.quality ?? '1080p'),
    format: String(row.format ?? 'mp4'),
    audioOnly: Boolean(row.audio_only),
    status: String(row.status) as DownloadStatus,
    progress: Number(row.progress ?? 0),
    speedBytesPerSec: Number(row.speed_bytes_per_sec ?? 0),
    etaSeconds: row.eta_seconds !== null && row.eta_seconds !== undefined ? Number(row.eta_seconds) : null,
    downloadedBytes: Number(row.downloaded_bytes ?? 0),
    totalBytes: Number(row.total_bytes ?? 0),
    retryCount: Number(row.retry_count ?? 0),
    errorMessage: row.error_message ? String(row.error_message) : null,
    outputPath: row.output_path ? String(row.output_path) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at ? String(row.completed_at) : null,
  };
}

export function listDownloadJobs(): DownloadJobRecord[] {
  const rows = db.prepare(`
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
  `).all() as Array<Record<string, unknown>>;

  return rows.map(mapQueueRow);
}

export function getDownloadJobById(id: string): DownloadJobRecord | null {
  const row = db.prepare(`
    SELECT dq.*, p.name AS playlist_name
    FROM download_queue dq
    LEFT JOIN playlists p ON p.id = dq.playlist_id
    WHERE dq.id = ?
  `).get(id) as Record<string, unknown> | undefined;
  return row ? mapQueueRow(row) : null;
}

export function createDownloadJob(input: {
  videoId: string;
  playlistId?: string | null;
  url: string;
  title: string;
  channelName: string;
  thumbnailUrl: string;
  durationSeconds: number;
  quality: string;
  format: string;
  audioOnly: boolean;
}): DownloadJobRecord {
  const id = crypto.randomUUID();
  const now = nowIso();
  db.prepare(`
    INSERT INTO download_queue (
      id, video_id, playlist_id, url, title, channel_name, thumbnail_url,
      duration_seconds, quality, format, audio_only, status, progress,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?)
  `).run(
    id,
    input.videoId,
    input.playlistId ?? null,
    input.url,
    input.title,
    input.channelName,
    input.thumbnailUrl,
    input.durationSeconds,
    input.quality,
    input.format,
    input.audioOnly ? 1 : 0,
    now,
    now
  );
  return getDownloadJobById(id)!;
}

export function updateDownloadJob(
  id: string,
  updates: Partial<{
    status: DownloadStatus;
    progress: number;
    speedBytesPerSec: number;
    etaSeconds: number | null;
    downloadedBytes: number;
    totalBytes: number;
    retryCount: number;
    errorMessage: string | null;
    outputPath: string | null;
    completedAt: string | null;
  }>
): DownloadJobRecord | null {
  const existing = getDownloadJobById(id);
  if (!existing) return null;

  db.prepare(`
    UPDATE download_queue SET
      status = ?,
      progress = ?,
      speed_bytes_per_sec = ?,
      eta_seconds = ?,
      downloaded_bytes = ?,
      total_bytes = ?,
      retry_count = ?,
      error_message = ?,
      output_path = ?,
      completed_at = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    updates.status ?? existing.status,
    updates.progress ?? existing.progress,
    updates.speedBytesPerSec ?? existing.speedBytesPerSec,
    updates.etaSeconds !== undefined ? updates.etaSeconds : existing.etaSeconds,
    updates.downloadedBytes ?? existing.downloadedBytes,
    updates.totalBytes ?? existing.totalBytes,
    updates.retryCount ?? existing.retryCount,
    updates.errorMessage !== undefined ? updates.errorMessage : existing.errorMessage,
    updates.outputPath !== undefined ? updates.outputPath : existing.outputPath,
    updates.completedAt !== undefined ? updates.completedAt : existing.completedAt,
    nowIso(),
    id
  );
  return getDownloadJobById(id);
}

export function deleteDownloadJob(id: string): void {
  db.prepare(`DELETE FROM download_queue WHERE id = ?`).run(id);
}

export function clearFinishedDownloadHistory(): void {
  db.prepare(`DELETE FROM download_queue WHERE status IN ('completed', 'failed', 'canceled')`).run();
}
