import type { VideoRecord } from '../../shared/types';

export const DEFAULT_PLAYLIST_COVER = '/src/assets/images/default_playlist_cover_1797354753711.jpg';
export const STUDIO_WORKSPACE_BANNER = '/src/assets/images/studio_workspace_banner_1797354743626.jpg';

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return '—';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || seconds === undefined || seconds < 0) return '—';
  if (seconds === 0) return '0s';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
  }
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatViews(count: number | null | undefined): string {
  if (!count || count <= 0) return '0 views';
  if (count >= 1_000_000_000) return `${(count / 1_000_000_000).toFixed(1)}B views`;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M views`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K views`;
  return `${count.toLocaleString('en-US')} views`;
}

export function getVideoThumbnailSrc(video: Pick<VideoRecord, 'youtubeId' | 'thumbnailUrl' | 'localThumbnailPath'>): string {
  if (video.localThumbnailPath && video.youtubeId) {
    return `/api/thumbnails/${encodeURIComponent(video.youtubeId)}`;
  }
  if (video.thumbnailUrl) {
    return video.thumbnailUrl;
  }
  return DEFAULT_PLAYLIST_COVER;
}
