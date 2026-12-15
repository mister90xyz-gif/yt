import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  InspectedPlaylistSummary,
  InspectedUrlResult,
  VideoFormat,
  VideoRecord,
} from '../shared/types.ts';
import { COOKIES_FILE_PATH, getSettings, logEvent, upsertVideo } from './db.ts';
import { validateYouTubeUrl } from './security.ts';
import { saveThumbnailFile, writeVideoSidecars } from './storage.ts';

const execFileAsync = promisify(execFile);

export function resolveYtDlpBinary(): string {
  const localBin = path.resolve(process.cwd(), 'bin', 'yt-dlp');
  if (fs.existsSync(localBin)) {
    return localBin;
  }
  return 'yt-dlp';
}

export function resolveFfmpegBinary(): string {
  if (fs.existsSync('/usr/bin/ffmpeg')) return '/usr/bin/ffmpeg';
  return 'ffmpeg';
}

function buildStandardFallbackFormats(): VideoFormat[] {
  return [
    {
      formatId: 'bestvideo[height<=2160]+bestaudio/best',
      ext: 'mp4',
      resolution: '2160p (4K)',
      height: 2160,
      fps: 60,
      vcodec: 'vp9/avc1',
      acodec: 'mp4a',
      filesize: null,
      tbr: null,
      hasVideo: true,
      hasAudio: true,
      label: '2160p 4K · MP4 (Adaptive)',
    },
    {
      formatId: 'bestvideo[height<=1080]+bestaudio/best',
      ext: 'mp4',
      resolution: '1080p',
      height: 1080,
      fps: 60,
      vcodec: 'avc1',
      acodec: 'mp4a',
      filesize: null,
      tbr: null,
      hasVideo: true,
      hasAudio: true,
      label: '1080p Full HD · MP4',
    },
    {
      formatId: 'bestvideo[height<=720]+bestaudio/best',
      ext: 'mp4',
      resolution: '720p',
      height: 720,
      fps: 30,
      vcodec: 'avc1',
      acodec: 'mp4a',
      filesize: null,
      tbr: null,
      hasVideo: true,
      hasAudio: true,
      label: '720p HD · MP4',
    },
    {
      formatId: 'bestvideo[height<=480]+bestaudio/best',
      ext: 'mp4',
      resolution: '480p',
      height: 480,
      fps: 30,
      vcodec: 'avc1',
      acodec: 'mp4a',
      filesize: null,
      tbr: null,
      hasVideo: true,
      hasAudio: true,
      label: '480p SD · MP4',
    },
    {
      formatId: 'bestaudio/best',
      ext: 'mp3',
      resolution: 'Audio Only',
      height: null,
      fps: null,
      vcodec: null,
      acodec: 'mp3',
      filesize: null,
      tbr: 192,
      hasVideo: false,
      hasAudio: true,
      label: 'Audio Only · MP3 / M4A',
    },
  ];
}

function normalizeYtDlpFormats(rawFormats: unknown): VideoFormat[] {
  if (!Array.isArray(rawFormats)) return buildStandardFallbackFormats();

  const seenHeights = new Map<number, VideoFormat>();
  let bestAudio: VideoFormat | null = null;

  for (const f of rawFormats) {
    if (!f || typeof f !== 'object') continue;
    const item = f as Record<string, unknown>;
    const vcodec = typeof item.vcodec === 'string' && item.vcodec !== 'none' ? item.vcodec : null;
    const acodec = typeof item.acodec === 'string' && item.acodec !== 'none' ? item.acodec : null;
    const height = typeof item.height === 'number' ? item.height : null;
    const fps = typeof item.fps === 'number' ? Math.round(item.fps) : null;
    const ext = typeof item.ext === 'string' ? item.ext : 'mp4';
    const filesize =
      typeof item.filesize === 'number'
        ? item.filesize
        : typeof item.filesize_approx === 'number'
          ? item.filesize_approx
          : null;
    const tbr = typeof item.tbr === 'number' ? Math.round(item.tbr) : null;
    const formatId = String(item.format_id ?? '');

    if (!vcodec && acodec) {
      if (!bestAudio || (tbr ?? 0) > (bestAudio.tbr ?? 0)) {
        bestAudio = {
          formatId: formatId || 'bestaudio',
          ext,
          resolution: 'Audio Only',
          height: null,
          fps: null,
          vcodec: null,
          acodec,
          filesize,
          tbr,
          hasVideo: false,
          hasAudio: true,
          label: `Audio Only · ${ext.toUpperCase()}${tbr ? ` (${tbr} kbps)` : ''}`,
        };
      }
      continue;
    }

    if (vcodec && height && height >= 240) {
      const existing = seenHeights.get(height);
      const preferThis =
        !existing ||
        (ext === 'mp4' && existing.ext !== 'mp4') ||
        ((filesize ?? 0) > (existing.filesize ?? 0));

      if (preferThis) {
        seenHeights.set(height, {
          formatId: `bestvideo[height<=${height}]+bestaudio/best[height<=${height}]`,
          ext: 'mp4',
          resolution: `${height}p`,
          height,
          fps,
          vcodec,
          acodec: acodec || 'mp4a',
          filesize,
          tbr,
          hasVideo: true,
          hasAudio: true,
          label: `${height}p${fps && fps >= 50 ? ` ${fps}fps` : ''} · MP4`,
        });
      }
    }
  }

  const sorted = Array.from(seenHeights.values()).sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
  if (bestAudio) sorted.push(bestAudio);
  return sorted.length > 0 ? sorted : buildStandardFallbackFormats();
}

function formatUploadDate(raw?: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (/^\d{8}$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  return s || '';
}

function extractBalancedJsonObject(source: string, marker: string): Record<string, unknown> | null {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const start = source.indexOf('{', idx + marker.length);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

async function fetchPublicVideoMetadata(videoId: string): Promise<{
  video: VideoRecord;
  authNotice: string | null;
}> {
  const url = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  const [htmlRes, oembedRes] = await Promise.allSettled([
    fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(12000),
    }),
    fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`, {
      signal: AbortSignal.timeout(8000),
    }),
  ]);

  let title = `YouTube Video (${videoId})`;
  let description = '';
  let channelName = 'YouTube Creator';
  let channelUrl = '';
  let channelAvatar = '';
  let durationSeconds = 0;
  let uploadDate = '';
  let viewCount = 0;
  let tags: string[] = [];
  let categories: string[] = [];
  let thumbnailUrl = `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
  let authNotice: string | null = null;

  if (oembedRes.status === 'fulfilled' && oembedRes.value.ok) {
    try {
      const oe = (await oembedRes.value.json()) as Record<string, unknown>;
      if (typeof oe.title === 'string' && oe.title) title = oe.title;
      if (typeof oe.author_name === 'string' && oe.author_name) channelName = oe.author_name;
      if (typeof oe.author_url === 'string' && oe.author_url) channelUrl = oe.author_url;
      if (typeof oe.thumbnail_url === 'string' && oe.thumbnail_url) thumbnailUrl = oe.thumbnail_url;
    } catch {
      // Ignore oembed parse error
    }
  }

  if (htmlRes.status === 'fulfilled' && htmlRes.value.ok) {
    const html = await htmlRes.value.text();
    const playerResp = extractBalancedJsonObject(html, 'var ytInitialPlayerResponse =');
    const initialData = extractBalancedJsonObject(html, 'var ytInitialData =');

    if (playerResp) {
      const playability = playerResp.playabilityStatus as Record<string, unknown> | undefined;
      if (playability && playability.status && playability.status !== 'OK') {
        const reason = typeof playability.reason === 'string' ? playability.reason : 'Authentication required';
        authNotice = `Metadata preview retrieved via public video page. Stream download from this server requires an authorized cookies.txt file in Settings (${reason}).`;
      }

      const details = playerResp.videoDetails as Record<string, unknown> | undefined;
      if (details) {
        if (typeof details.title === 'string' && details.title) title = details.title;
        if (typeof details.shortDescription === 'string') description = details.shortDescription;
        if (typeof details.author === 'string' && details.author) channelName = details.author;
        if (typeof details.channelId === 'string' && !channelUrl) {
          channelUrl = `https://www.youtube.com/channel/${details.channelId}`;
        }
        if (details.lengthSeconds) durationSeconds = Number(details.lengthSeconds) || 0;
        if (details.viewCount) viewCount = Number(details.viewCount) || 0;
        if (Array.isArray(details.keywords)) {
          tags = details.keywords.filter((k): k is string => typeof k === 'string');
        }
        const thumbs = (details.thumbnail as { thumbnails?: Array<{ url?: string; width?: number }> } | undefined)?.thumbnails;
        if (Array.isArray(thumbs) && thumbs.length > 0) {
          const sortedThumbs = [...thumbs].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
          if (sortedThumbs[0]?.url) thumbnailUrl = sortedThumbs[0].url;
        }
      }

      const micro = (
        playerResp.microformat as { playerMicroformatRenderer?: Record<string, unknown> } | undefined
      )?.playerMicroformatRenderer;
      if (micro) {
        if (typeof micro.uploadDate === 'string' && micro.uploadDate) uploadDate = micro.uploadDate.slice(0, 10);
        else if (typeof micro.publishDate === 'string' && micro.publishDate) uploadDate = micro.publishDate.slice(0, 10);
        if (typeof micro.category === 'string' && micro.category) categories = [micro.category];
      }
    }

    if (initialData) {
      try {
        const jsonStr = JSON.stringify(initialData);
        const avatarMatch = jsonStr.match(/https:\/\/yt3\.ggpht\.com\/[^"\\]+/);
        if (avatarMatch) {
          channelAvatar = avatarMatch[0];
        }
        if (!description) {
          const descMatch = jsonStr.match(/"attributedDescriptionBodyText":\{"content":"([^"\\]*(?:\\.[^"\\]*)*)"/);
          if (descMatch?.[1]) {
            description = JSON.parse(`"${descMatch[1]}"`) as string;
          }
        }
        if (!viewCount) {
          const vMatch = jsonStr.match(/"viewCount":\{"videoViewCountRenderer":\{"viewCount":\{"simpleText":"([0-9,]+)/);
          if (vMatch?.[1]) {
            viewCount = Number(vMatch[1].replace(/,/g, '')) || 0;
          }
        }
      } catch {
        // Ignore initialData scan
      }
    }

    if (!description) {
      const metaDesc = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
      if (metaDesc?.[1]) description = decodeXmlEntities(metaDesc[1]);
    }
    if (!uploadDate) {
      const metaDate = html.match(/<meta\s+itemprop="(?:uploadDate|datePublished)"\s+content="([^"]+)"/i);
      if (metaDate?.[1]) uploadDate = metaDate[1].slice(0, 10);
    }
    if (!durationSeconds) {
      const metaDur = html.match(/<meta\s+itemprop="duration"\s+content="PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"/i);
      if (metaDur) {
        durationSeconds =
          (Number(metaDur[1] || 0) * 3600) +
          (Number(metaDur[2] || 0) * 60) +
          Number(metaDur[3] || 0);
      }
    }
  }

  const settings = getSettings();
  const localThumb = await saveThumbnailFile(thumbnailUrl, videoId, settings.outputDirectory);

  const saved = upsertVideo({
    youtubeId: videoId,
    url,
    title,
    description,
    channelName,
    channelUrl,
    channelAvatar,
    durationSeconds,
    uploadDate,
    viewCount,
    tags,
    categories,
    thumbnailUrl,
    localThumbnailPath: localThumb,
    formats: buildStandardFallbackFormats(),
  });

  const sidecars = writeVideoSidecars(saved, settings.outputDirectory);
  const finalVideo = upsertVideo({
    ...saved,
    localDescriptionPath: sidecars.descriptionPath,
    localMetadataPath: sidecars.metadataPath,
  });

  return { video: finalVideo, authNotice };
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

async function fetchPublicPlaylistMetadata(playlistId: string): Promise<{
  playlist: InspectedPlaylistSummary;
  authNotice: string | null;
}> {
  const playlistUrl = `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`;
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`;

  const [htmlRes, feedRes] = await Promise.allSettled([
    fetch(playlistUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(12000),
    }),
    fetch(feedUrl, { signal: AbortSignal.timeout(10000) }),
  ]);

  let title = `YouTube Playlist (${playlistId})`;
  let channelName = 'YouTube Channel';
  let channelUrl = '';
  let description = '';
  let thumbnailUrl = '';
  let totalViews: number | null = null;
  const entries: VideoRecord[] = [];
  const seenIds = new Set<string>();
  const settings = getSettings();

  if (htmlRes.status === 'fulfilled' && htmlRes.value.ok) {
    const html = await htmlRes.value.text();
    const initialData = extractBalancedJsonObject(html, 'var ytInitialData =');

    if (initialData) {
      const header = (
        initialData.header as { playlistHeaderRenderer?: Record<string, unknown> } | undefined
      )?.playlistHeaderRenderer;

      if (header) {
        const titleRun = (header.title as { simpleText?: string } | undefined)?.simpleText;
        if (titleRun) title = titleRun;
        const ownerRuns = (header.ownerText as { runs?: Array<{ text?: string }> } | undefined)?.runs;
        if (ownerRuns?.[0]?.text) channelName = ownerRuns[0].text;
        const descText = (header.descriptionText as { simpleText?: string } | undefined)?.simpleText;
        if (descText) description = descText;
        const viewText = (header.viewCountText as { simpleText?: string } | undefined)?.simpleText;
        if (viewText) {
          const digits = Number(viewText.replace(/[^0-9]/g, ''));
          if (digits > 0) totalViews = digits;
        }
      }

      // Extract playlistVideoRenderer items cleanly
      const serialized = JSON.stringify(initialData);
      const regex = /"playlistVideoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"/g;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(serialized)) !== null && entries.length < 100) {
        const vid = match[1];
        if (seenIds.has(vid)) continue;
        seenIds.add(vid);

        const slice = serialized.slice(match.index, match.index + 3000);
        const titleMatch = slice.match(/"title":\{"runs":\[\{"text":"([^"\\]*(?:\\.[^"\\]*)*)"/);
        const lengthMatch = slice.match(/"lengthSeconds":"(\d+)"/);
        const ownerMatch = slice.match(/"shortBylineText":\{"runs":\[\{"text":"([^"\\]*(?:\\.[^"\\]*)*)"/);
        const thumbUrl = `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;

        let parsedTitle = `Video ${vid}`;
        try {
          if (titleMatch?.[1]) parsedTitle = JSON.parse(`"${titleMatch[1]}"`) as string;
        } catch {
          parsedTitle = titleMatch?.[1] || parsedTitle;
        }

        let parsedOwner = channelName;
        try {
          if (ownerMatch?.[1]) parsedOwner = JSON.parse(`"${ownerMatch[1]}"`) as string;
        } catch {
          parsedOwner = ownerMatch?.[1] || parsedOwner;
        }

        const record = upsertVideo({
          youtubeId: vid,
          url: `https://www.youtube.com/watch?v=${vid}`,
          title: parsedTitle,
          channelName: parsedOwner,
          durationSeconds: lengthMatch?.[1] ? Number(lengthMatch[1]) : 0,
          thumbnailUrl: thumbUrl,
          formats: buildStandardFallbackFormats(),
        });
        entries.push(record);
      }
    }
  }

  // Supplement with official Atom feed if HTML didn't yield entries
  if (entries.length === 0 && feedRes.status === 'fulfilled' && feedRes.value.ok) {
    const xml = await feedRes.value.text();
    const feedTitleMatch = xml.match(/<feed[^>]*>[\s\S]*?<title>([^<]+)<\/title>/);
    if (feedTitleMatch?.[1]) title = decodeXmlEntities(feedTitleMatch[1]);
    const authorMatch = xml.match(/<author>\s*<name>([^<]+)<\/name>\s*<uri>([^<]+)<\/uri>/);
    if (authorMatch?.[1]) channelName = decodeXmlEntities(authorMatch[1]);
    if (authorMatch?.[2]) channelUrl = decodeXmlEntities(authorMatch[2]);

    const entryBlocks = xml.split('<entry>').slice(1);
    for (const block of entryBlocks) {
      const vidMatch = block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/);
      const tMatch = block.match(/<title>([^<]+)<\/title>/);
      const pubMatch = block.match(/<published>([^<]+)<\/published>/);
      const descMatch = block.match(/<media:description>([\s\S]*?)<\/media:description>/);
      const viewsMatch = block.match(/<media:statistics views="(\d+)"/);
      if (!vidMatch?.[1]) continue;
      const vid = vidMatch[1].trim();
      if (seenIds.has(vid)) continue;
      seenIds.add(vid);

      const thumb = `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
      const record = upsertVideo({
        youtubeId: vid,
        url: `https://www.youtube.com/watch?v=${vid}`,
        title: tMatch?.[1] ? decodeXmlEntities(tMatch[1]) : `Video ${vid}`,
        description: descMatch?.[1] ? decodeXmlEntities(descMatch[1]) : '',
        channelName,
        channelUrl,
        uploadDate: pubMatch?.[1] ? pubMatch[1].slice(0, 10) : '',
        viewCount: viewsMatch?.[1] ? Number(viewsMatch[1]) : 0,
        thumbnailUrl: thumb,
        formats: buildStandardFallbackFormats(),
      });
      entries.push(record);
    }
  }

  if (!thumbnailUrl && entries[0]) {
    thumbnailUrl = entries[0].thumbnailUrl;
    await saveThumbnailFile(thumbnailUrl, `pl_${playlistId}`, settings.outputDirectory);
  }

  return {
    playlist: {
      youtubePlaylistId: playlistId,
      url: playlistUrl,
      title,
      channelName,
      channelUrl,
      description,
      thumbnailUrl,
      videoCount: entries.length,
      viewCount: totalViews,
      entries,
    },
    authNotice:
      entries.length > 0
        ? 'Playlist preview loaded from public feed. Upload an authorized cookies.txt in Settings if YouTube requests sign-in verification during download.'
        : null,
  };
}

export async function inspectYouTubeUrl(rawUrl: string): Promise<InspectedUrlResult> {
  const target = validateYouTubeUrl(rawUrl);
  const ytDlp = resolveYtDlpBinary();
  const settings = getSettings();
  const args = [
    '--dump-single-json',
    '--no-warnings',
    '--skip-download',
    '--flat-playlist',
    '--playlist-end',
    '100',
  ];

  if (fs.existsSync(COOKIES_FILE_PATH)) {
    args.push('--cookies', COOKIES_FILE_PATH);
  }
  args.push(target.normalizedUrl);

  try {
    const { stdout } = await execFileAsync(ytDlp, args, {
      timeout: 30000,
      maxBuffer: 20 * 1024 * 1024,
    });

    const data = JSON.parse(stdout) as Record<string, unknown>;

    if (data._type === 'playlist' || Array.isArray(data.entries)) {
      const rawEntries = Array.isArray(data.entries) ? data.entries : [];
      const entries: VideoRecord[] = [];

      for (const rawEntry of rawEntries) {
        if (!rawEntry || typeof rawEntry !== 'object') continue;
        const e = rawEntry as Record<string, unknown>;
        const vid = String(e.id || '');
        if (!vid || !/^[A-Za-z0-9_-]{11}$/.test(vid)) continue;

        const thumb =
          typeof e.thumbnail === 'string' && e.thumbnail
            ? e.thumbnail
            : Array.isArray(e.thumbnails) && e.thumbnails.length > 0
              ? String((e.thumbnails[e.thumbnails.length - 1] as { url?: string }).url || '')
              : `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;

        const saved = upsertVideo({
          youtubeId: vid,
          url: `https://www.youtube.com/watch?v=${vid}`,
          title: String(e.title || `Video ${vid}`),
          description: String(e.description || ''),
          channelName: String(e.uploader || e.channel || data.uploader || data.channel || 'YouTube'),
          channelUrl: String(e.uploader_url || e.channel_url || data.uploader_url || ''),
          durationSeconds: Number(e.duration || 0),
          uploadDate: formatUploadDate(e.upload_date),
          viewCount: Number(e.view_count || 0),
          thumbnailUrl: thumb,
          formats: buildStandardFallbackFormats(),
        });
        entries.push(saved);
      }

      const playlistThumb =
        (Array.isArray(data.thumbnails) && data.thumbnails.length > 0
          ? String((data.thumbnails[data.thumbnails.length - 1] as { url?: string }).url || '')
          : '') || entries[0]?.thumbnailUrl || '';

      return {
        kind: 'playlist',
        sourceEngine: 'yt-dlp',
        authNotice: null,
        playlist: {
          youtubePlaylistId: String(data.id || target.playlistId || ''),
          url: target.normalizedUrl,
          title: String(data.title || 'YouTube Playlist'),
          channelName: String(data.uploader || data.channel || 'YouTube Creator'),
          channelUrl: String(data.uploader_url || data.channel_url || ''),
          description: String(data.description || ''),
          thumbnailUrl: playlistThumb,
          videoCount: entries.length,
          viewCount: typeof data.view_count === 'number' ? data.view_count : null,
          entries,
        },
      };
    }

    // Single video
    const youtubeId = String(data.id || target.videoId || '');
    const thumb =
      typeof data.thumbnail === 'string' && data.thumbnail
        ? data.thumbnail
        : `https://i.ytimg.com/vi/${youtubeId}/maxresdefault.jpg`;

    const localThumb = await saveThumbnailFile(thumb, youtubeId, settings.outputDirectory);
    const saved = upsertVideo({
      youtubeId,
      url: `https://www.youtube.com/watch?v=${youtubeId}`,
      title: String(data.title || `Video ${youtubeId}`),
      description: String(data.description || ''),
      channelName: String(data.uploader || data.channel || 'YouTube Creator'),
      channelUrl: String(data.uploader_url || data.channel_url || ''),
      channelAvatar: String(data.uploader_avatar_url || ''),
      durationSeconds: Number(data.duration || 0),
      uploadDate: formatUploadDate(data.upload_date),
      viewCount: Number(data.view_count || 0),
      tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
      categories: Array.isArray(data.categories) ? data.categories.map(String) : [],
      thumbnailUrl: thumb,
      localThumbnailPath: localThumb,
      formats: normalizeYtDlpFormats(data.formats),
    });

    const sidecars = writeVideoSidecars(saved, settings.outputDirectory);
    const updated = upsertVideo({
      ...saved,
      localDescriptionPath: sidecars.descriptionPath,
      localMetadataPath: sidecars.metadataPath,
    });

    return {
      kind: 'video',
      sourceEngine: 'yt-dlp',
      authNotice: null,
      video: updated,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logEvent('warn', 'youtube.inspect', `yt-dlp fallback triggered for ${target.normalizedUrl}: ${errMsg}`);

    if (target.kind === 'playlist' && target.playlistId) {
      const fallback = await fetchPublicPlaylistMetadata(target.playlistId);
      if (fallback.playlist.entries.length === 0) {
        throw new Error(
          'Could not extract entries from this playlist. Verify it is public/unlisted or upload cookies.txt in Settings.'
        );
      }
      return {
        kind: 'playlist',
        sourceEngine: 'public-fallback',
        playlist: fallback.playlist,
        authNotice: fallback.authNotice,
      };
    }

    if (target.videoId) {
      const fallback = await fetchPublicVideoMetadata(target.videoId);
      return {
        kind: 'video',
        sourceEngine: 'public-fallback',
        video: fallback.video,
        authNotice:
          fallback.authNotice ||
          (errMsg.includes('Sign in') || errMsg.includes('bot')
            ? 'YouTube requested sign-in verification from this server IP. Metadata preview succeeded; upload your authorized cookies.txt in Settings to download media streams.'
            : null),
      };
    }

    throw new Error(`Failed to inspect YouTube URL: ${errMsg}`);
  }
}
