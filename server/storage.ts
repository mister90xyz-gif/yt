import fs from 'node:fs';
import path from 'node:path';
import type { FolderUsageSummary, PlaylistWithItems, VideoRecord } from '../shared/types.ts';
import { resolveSafePath, sanitizeFilename, slugifyName } from './security.ts';

const ALLOWED_THUMB_HOSTS = new Set([
  'i.ytimg.com',
  'i9.ytimg.com',
  's.ytimg.com',
  'yt3.ggpht.com',
  'yt3.googleusercontent.com',
]);

export interface StorageFolders {
  root: string;
  videos: string;
  audio: string;
  thumbnails: string;
  descriptions: string;
  metadata: string;
  playlists: string;
}

export function ensureStorageTree(baseDir: string): StorageFolders {
  const root = path.resolve(baseDir);
  const folders: StorageFolders = {
    root,
    videos: resolveSafePath(root, 'Videos'),
    audio: resolveSafePath(root, 'Audio'),
    thumbnails: resolveSafePath(root, 'Thumbnails'),
    descriptions: resolveSafePath(root, 'Descriptions'),
    metadata: resolveSafePath(root, 'Metadata'),
    playlists: resolveSafePath(root, 'Playlists'),
  };

  for (const dir of Object.values(folders)) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  return folders;
}

export function getMediaTargetDir(
  baseDir: string,
  audioOnly: boolean,
  playlistName?: string | null
): string {
  const folders = ensureStorageTree(baseDir);
  const parent = audioOnly ? folders.audio : folders.videos;
  const subFolder = playlistName ? sanitizeFilename(playlistName, 'Playlist') : 'Singles';
  const targetDir = resolveSafePath(parent, subFolder);
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }
  return targetDir;
}

export async function saveThumbnailFile(
  thumbnailUrl: string,
  youtubeId: string,
  baseDir: string
): Promise<string | null> {
  if (!thumbnailUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(thumbnailUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_THUMB_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null;
  }

  const folders = ensureStorageTree(baseDir);
  const safeId = sanitizeFilename(youtubeId, 'thumb');

  try {
    const res = await fetch(parsed.toString(), {
      headers: { 'User-Agent': 'StudioTube/1.0' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;

    const contentType = res.headers.get('content-type') || '';
    let ext = 'jpg';
    if (contentType.includes('webp')) ext = 'webp';
    else if (contentType.includes('png')) ext = 'png';

    const targetPath = resolveSafePath(folders.thumbnails, `${safeId}.${ext}`);
    const buffer = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(targetPath, buffer);
    return targetPath;
  } catch {
    return null;
  }
}

export function writeVideoSidecars(
  video: VideoRecord,
  baseDir: string
): { descriptionPath: string; metadataPath: string } {
  const folders = ensureStorageTree(baseDir);
  const baseName = `${sanitizeFilename(video.title, video.youtubeId)}_${sanitizeFilename(video.youtubeId, 'id')}`;

  const descriptionPath = resolveSafePath(folders.descriptions, `${baseName}.txt`);
  const descriptionContent = [
    `Title: ${video.title}`,
    `Channel: ${video.channelName || 'Unknown'}`,
    `URL: ${video.url}`,
    `Video ID: ${video.youtubeId}`,
    `Upload Date: ${video.uploadDate || 'Unknown'}`,
    `Duration (sec): ${video.durationSeconds}`,
    `View Count: ${video.viewCount.toLocaleString('en-US')}`,
    `Categories: ${video.categories.join(', ') || 'None'}`,
    `Tags: ${video.tags.join(', ') || 'None'}`,
    '',
    '--- Description ---',
    '',
    video.description || '(No description available)',
    '',
  ].join('\n');
  fs.writeFileSync(descriptionPath, descriptionContent, 'utf8');

  const metadataPath = resolveSafePath(folders.metadata, `${baseName}.json`);
  const metadataPayload = {
    id: video.id,
    youtubeId: video.youtubeId,
    url: video.url,
    title: video.title,
    description: video.description,
    channelName: video.channelName,
    channelUrl: video.channelUrl,
    channelAvatar: video.channelAvatar,
    durationSeconds: video.durationSeconds,
    uploadDate: video.uploadDate,
    viewCount: video.viewCount,
    tags: video.tags,
    categories: video.categories,
    thumbnailUrl: video.thumbnailUrl,
    localThumbnailPath: video.localThumbnailPath,
    localMediaPath: video.localMediaPath,
    mediaType: video.mediaType,
    formatLabel: video.formatLabel,
    fileSizeBytes: video.fileSizeBytes,
    savedAt: new Date().toISOString(),
  };
  fs.writeFileSync(metadataPath, JSON.stringify(metadataPayload, null, 2), 'utf8');

  return { descriptionPath, metadataPath };
}

export function writePlaylistJsonExport(playlist: PlaylistWithItems, baseDir: string): string {
  const folders = ensureStorageTree(baseDir);
  const fileName = `${slugifyName(playlist.name, 'playlist')}_${playlist.id.slice(0, 8)}.json`;
  const targetPath = resolveSafePath(folders.playlists, fileName);

  const payload = {
    id: playlist.id,
    name: playlist.name,
    description: playlist.description,
    creator: playlist.creator,
    sourceUrl: playlist.sourceUrl,
    youtubePlaylistId: playlist.youtubePlaylistId,
    videoCount: playlist.videoCount,
    downloadedCount: playlist.downloadedCount,
    totalDurationSeconds: playlist.totalDurationSeconds,
    totalViews: playlist.totalViews,
    updatedAt: playlist.updatedAt,
    items: playlist.items.map((item) => ({
      position: item.position,
      addedAt: item.addedAt,
      videoId: item.video.id,
      youtubeId: item.video.youtubeId,
      title: item.video.title,
      channelName: item.video.channelName,
      durationSeconds: item.video.durationSeconds,
      url: item.video.url,
      isDownloaded: item.video.isDownloaded,
      localMediaPath: item.video.localMediaPath,
      localMetadataPath: item.video.localMetadataPath,
    })),
  };

  fs.writeFileSync(targetPath, JSON.stringify(payload, null, 2), 'utf8');
  return targetPath;
}

function walkStats(dir: string): { count: number; bytes: number } {
  if (!fs.existsSync(dir)) return { count: 0, bytes: 0 };
  let count = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = walkStats(full);
      count += sub.count;
      bytes += sub.bytes;
    } else if (entry.isFile() && !entry.name.endsWith('.part') && !entry.name.endsWith('.ytdl')) {
      count += 1;
      try {
        bytes += fs.statSync(full).size;
      } catch {
        // Ignore stat error
      }
    }
  }
  return { count, bytes };
}

export function getStorageUsageSummary(baseDir: string): FolderUsageSummary {
  const folders = ensureStorageTree(baseDir);
  const v = walkStats(folders.videos);
  const a = walkStats(folders.audio);
  const t = walkStats(folders.thumbnails);
  const d = walkStats(folders.descriptions);
  const m = walkStats(folders.metadata);
  const p = walkStats(folders.playlists);

  return {
    rootPath: folders.root,
    videosCount: v.count,
    audioCount: a.count,
    thumbnailsCount: t.count,
    descriptionsCount: d.count,
    metadataCount: m.count,
    playlistsCount: p.count,
    totalBytes: v.bytes + a.bytes + t.bytes + d.bytes + m.bytes + p.bytes,
  };
}
