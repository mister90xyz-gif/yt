import path from 'node:path';

const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);

export interface ParsedYouTubeTarget {
  normalizedUrl: string;
  kind: 'video' | 'playlist';
  videoId: string | null;
  playlistId: string | null;
}

/**
 * Validates and normalizes a YouTube URL to prevent SSRF, arbitrary scheme injection,
 * or non-YouTube host access.
 */
export function validateYouTubeUrl(rawInput: string): ParsedYouTubeTarget {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Please enter a YouTube video or playlist URL.');
  }
  if (trimmed.length > 2048) {
    throw new Error('URL exceeds maximum allowed length.');
  }

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Invalid URL format. Paste a valid youtube.com or youtu.be link.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS YouTube URLs are supported.');
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
    throw new Error('Only official YouTube URLs (youtube.com, youtu.be, music.youtube.com) are allowed.');
  }

  let videoId: string | null = null;
  let playlistId: string | null = parsed.searchParams.get('list');

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0];
    if (seg && /^[A-Za-z0-9_-]{11}$/.test(seg)) {
      videoId = seg;
    }
  } else {
    const vParam = parsed.searchParams.get('v');
    if (vParam && /^[A-Za-z0-9_-]{11}$/.test(vParam)) {
      videoId = vParam;
    } else if (parsed.pathname.startsWith('/shorts/')) {
      const seg = parsed.pathname.split('/')[2];
      if (seg && /^[A-Za-z0-9_-]{11}$/.test(seg)) {
        videoId = seg;
      }
    } else if (parsed.pathname.startsWith('/live/')) {
      const seg = parsed.pathname.split('/')[2];
      if (seg && /^[A-Za-z0-9_-]{11}$/.test(seg)) {
        videoId = seg;
      }
    } else if (parsed.pathname.startsWith('/embed/')) {
      const seg = parsed.pathname.split('/')[2];
      if (seg && /^[A-Za-z0-9_-]{11}$/.test(seg)) {
        videoId = seg;
      }
    }
  }

  if (playlistId && !/^[A-Za-z0-9_-]{2,128}$/.test(playlistId)) {
    playlistId = null;
  }

  const isExplicitPlaylistPage = parsed.pathname === '/playlist' && Boolean(playlistId);

  if (!videoId && !playlistId) {
    throw new Error('Could not detect a YouTube video ID or playlist ID in that URL.');
  }

  if (isExplicitPlaylistPage || (!videoId && playlistId)) {
    return {
      normalizedUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId!)}`,
      kind: 'playlist',
      videoId: null,
      playlistId: playlistId!,
    };
  }

  const normalizedUrl = playlistId
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId!)}&list=${encodeURIComponent(playlistId)}`
    : `https://www.youtube.com/watch?v=${encodeURIComponent(videoId!)}`;

  return {
    normalizedUrl,
    kind: 'video',
    videoId: videoId!,
    playlistId,
  };
}

/**
 * Sanitizes filenames and folder names so they cannot escape target directories
 * or fail on Windows/macOS/Linux filesystems.
 */
export function sanitizeFilename(raw: string, fallback = 'untitled'): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\.\.+/g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');

  const truncated = cleaned.slice(0, 120).trim();
  if (!truncated || truncated === '.' || truncated === '..') {
    return fallback;
  }
  return truncated;
}

export function slugifyName(raw: string, fallback = 'playlist'): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return slug || fallback;
}

/**
 * Resolves paths safely inside a base directory using strict boundary checks.
 */
export function resolveSafePath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Access denied: resolved path escapes managed downloads directory.');
  }
  return resolvedTarget;
}

export function renderFilenameTemplate(
  template: string,
  vars: {
    title: string;
    id: string;
    channel: string;
    index?: number;
    date?: string;
  }
): string {
  const safeTemplate = (template || '{title}').trim();
  const rendered = safeTemplate
    .replace(/\{title\}/gi, sanitizeFilename(vars.title, vars.id))
    .replace(/\{id\}/gi, sanitizeFilename(vars.id, 'video'))
    .replace(/\{channel\}/gi, sanitizeFilename(vars.channel, 'channel'))
    .replace(/\{index\}/gi, vars.index !== undefined ? String(vars.index).padStart(2, '0') : '01')
    .replace(/\{date\}/gi, sanitizeFilename(vars.date || new Date().toISOString().slice(0, 10), 'date'));

  return sanitizeFilename(rendered, `${sanitizeFilename(vars.title)}_${vars.id}`);
}
