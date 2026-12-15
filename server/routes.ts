import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { DashboardSummary, InspectedUrlResult } from '../shared/types.ts';
import {
  COOKIES_FILE_PATH,
  addVideoToPlaylist,
  clearFinishedDownloadHistory,
  createPlaylist,
  deletePlaylist,
  deleteVideoRecord,
  getDownloadJobById,
  getPlaylistWithItems,
  getPlaylistsForVideo,
  getSettings,
  getVideoById,
  listDownloadJobs,
  listPlaylists,
  listVideos,
  markVideoDeletedMedia,
  moveVideoBetweenPlaylists,
  removeVideoFromPlaylist,
  reorderPlaylistItems,
  updatePlaylist,
  updateSettings,
} from './db.ts';
import {
  addSseClient,
  cancelDownloadJob,
  enqueueDownloadJobs,
  importLocalMediaRecord,
  pauseDownloadJob,
  removeDownloadJob,
  resumeDownloadJob,
  retryDownloadJob,
  scheduleQueue,
} from './queueManager.ts';
import { resolveSafePath } from './security.ts';
import { ensureStorageTree, getStorageUsageSummary, writePlaylistJsonExport } from './storage.ts';
import { inspectYouTubeUrl, resolveFfmpegBinary, resolveYtDlpBinary } from './youtube.ts';

export const apiRouter = express.Router();

apiRouter.get('/health', (_req: Request, res: Response) => {
  const settings = getSettings();
  ensureStorageTree(settings.outputDirectory);
  res.json({
    ok: true,
    ytDlp: resolveYtDlpBinary(),
    ffmpeg: resolveFfmpegBinary(),
    outputDirectory: settings.outputDirectory,
  });
});

apiRouter.get('/dashboard', (_req: Request, res: Response) => {
  const settings = getSettings();
  const videos = listVideos();
  const playlists = listPlaylists();
  const jobs = listDownloadJobs();
  const storage = getStorageUsageSummary(settings.outputDirectory);

  const summary: DashboardSummary = {
    totalVideos: videos.length,
    downloadedVideos: videos.filter((v) => v.isDownloaded).length,
    totalPlaylists: playlists.length,
    activeDownloads: jobs.filter((j) => j.status === 'downloading').length,
    queuedDownloads: jobs.filter((j) => j.status === 'queued').length,
    pausedDownloads: jobs.filter((j) => j.status === 'paused').length,
    failedDownloads: jobs.filter((j) => j.status === 'failed').length,
    completedDownloads: jobs.filter((j) => j.status === 'completed').length,
    storage,
  };
  res.json(summary);
});

apiRouter.post('/metadata/inspect', async (req: Request, res: Response) => {
  try {
    const body = req.body as { url?: string; urls?: string[] };
    const inputUrls = Array.isArray(body.urls)
      ? body.urls
      : typeof body.url === 'string'
        ? [body.url]
        : [];

    const cleaned = inputUrls
      .map((u) => (typeof u === 'string' ? u.trim() : ''))
      .filter(Boolean)
      .slice(0, 20);

    if (cleaned.length === 0) {
      res.status(400).json({ error: 'Provide at least one YouTube video or playlist URL.' });
      return;
    }

    const results: InspectedUrlResult[] = [];
    const errors: Array<{ url: string; error: string }> = [];

    for (const u of cleaned) {
      try {
        const result = await inspectYouTubeUrl(u);
        results.push(result);
      } catch (err) {
        errors.push({
          url: u,
          error: err instanceof Error ? err.message : 'Failed to inspect URL.',
        });
      }
    }

    if (results.length === 0 && errors.length > 0) {
      res.status(400).json({ error: errors[0].error, errors });
      return;
    }

    res.json({ results, errors });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unexpected inspection error.',
    });
  }
});

apiRouter.get('/videos', (req: Request, res: Response) => {
  const downloadedOnly = req.query.downloaded === 'true';
  const videos = listVideos({ downloadedOnly }).map((v) => ({
    ...v,
    playlistIds: getPlaylistsForVideo(v.id),
  }));
  res.json(videos);
});

apiRouter.post(
  '/videos/import-local',
  express.raw({ type: 'application/octet-stream', limit: '250mb' }),
  (req: Request, res: Response) => {
    try {
      const buffer = req.body;
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        res.status(400).json({ error: 'Empty file upload.' });
        return;
      }

      const originalFilename = decodeURIComponent(String(req.header('x-file-name') || 'media.mp4'));
      const title = decodeURIComponent(String(req.header('x-title') || originalFilename));
      const channelName = decodeURIComponent(String(req.header('x-channel') || 'Local Library'));
      const mediaType = req.header('x-media-type') === 'audio' ? 'audio' : 'video';
      const playlistId = req.header('x-playlist-id') || null;

      const video = importLocalMediaRecord({
        title,
        channelName,
        mediaType,
        originalFilename,
        buffer,
        playlistId,
      });

      if (playlistId) {
        addVideoToPlaylist(playlistId, video.id);
        const pl = getPlaylistWithItems(playlistId);
        if (pl) {
          writePlaylistJsonExport(pl, getSettings().outputDirectory);
        }
      }

      res.status(201).json(video);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to import media file.',
      });
    }
  }
);

apiRouter.delete('/videos/:id', (req: Request, res: Response) => {
  const videoId = String(req.params.id);
  const deleteRecord = req.query.deleteRecord === 'true';
  const video = getVideoById(videoId);
  if (!video) {
    res.status(404).json({ error: 'Video not found.' });
    return;
  }

  const settings = getSettings();
  if (video.localMediaPath && fs.existsSync(video.localMediaPath)) {
    try {
      const safe = resolveSafePath(settings.outputDirectory, path.relative(settings.outputDirectory, video.localMediaPath));
      fs.unlinkSync(safe);
    } catch {
      // Ignore if outside managed directory
    }
  }

  if (deleteRecord) {
    deleteVideoRecord(videoId);
    res.json({ deleted: true, recordRemoved: true });
    return;
  }

  const updated = markVideoDeletedMedia(videoId);
  res.json({ deleted: true, video: updated });
});

apiRouter.get('/media/:videoId', (req: Request, res: Response) => {
  const video = getVideoById(String(req.params.videoId));
  if (!video || !video.localMediaPath || !fs.existsSync(video.localMediaPath)) {
    res.status(404).json({ error: 'Downloaded media file not found on disk.' });
    return;
  }

  const settings = getSettings();
  let safeFile: string;
  try {
    safeFile = resolveSafePath(
      settings.outputDirectory,
      path.relative(settings.outputDirectory, video.localMediaPath)
    );
  } catch {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }

  const stat = fs.statSync(safeFile);
  const ext = path.extname(safeFile).toLowerCase();
  const mimeMap: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.mov': 'video/quicktime',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.opus': 'audio/opus',
    '.wav': 'audio/wav',
  };
  const contentType = mimeMap[ext] || 'application/octet-stream';

  const range = req.headers.range;
  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
    if (Number.isNaN(start) || start >= stat.size || end >= stat.size) {
      res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
      return;
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
    });
    fs.createReadStream(safeFile, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Length': stat.size,
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
  });
  fs.createReadStream(safeFile).pipe(res);
});

apiRouter.get('/thumbnails/:youtubeId', (req: Request, res: Response) => {
  const ytId = String(req.params.youtubeId).replace(/[^A-Za-z0-9_-]/g, '');
  const settings = getSettings();
  const thumbDir = resolveSafePath(settings.outputDirectory, 'Thumbnails');

  for (const ext of ['jpg', 'webp', 'png']) {
    const candidate = resolveSafePath(thumbDir, `${ytId}.${ext}`);
    if (fs.existsSync(candidate)) {
      res.sendFile(candidate);
      return;
    }
  }
  res.status(404).end();
});

apiRouter.get('/videos/:id/sidecar/:type', (req: Request, res: Response) => {
  const video = getVideoById(String(req.params.id));
  if (!video) {
    res.status(404).json({ error: 'Video not found.' });
    return;
  }

  const sidecarType = req.params.type;
  const settings = getSettings();
  const targetPath = sidecarType === 'description' ? video.localDescriptionPath : video.localMetadataPath;
  if (!targetPath || !fs.existsSync(targetPath)) {
    res.status(404).json({ error: 'Sidecar file not found.' });
    return;
  }

  try {
    const safe = resolveSafePath(
      settings.outputDirectory,
      path.relative(settings.outputDirectory, targetPath)
    );
    res.download(safe);
  } catch {
    res.status(403).json({ error: 'Access denied.' });
  }
});

// Playlists
apiRouter.get('/playlists', (_req: Request, res: Response) => {
  res.json(listPlaylists());
});

apiRouter.get('/playlists/:id', (req: Request, res: Response) => {
  const pl = getPlaylistWithItems(String(req.params.id));
  if (!pl) {
    res.status(404).json({ error: 'Playlist not found.' });
    return;
  }
  res.json(pl);
});

apiRouter.post('/playlists', (req: Request, res: Response) => {
  const body = req.body as {
    name?: string;
    description?: string;
    creator?: string;
    sourceUrl?: string;
    youtubePlaylistId?: string;
    coverThumbnail?: string;
    totalViews?: number | null;
    videoIds?: string[];
  };

  if (!body.name || !body.name.trim()) {
    res.status(400).json({ error: 'Playlist name is required.' });
    return;
  }

  const playlist = createPlaylist({
    name: body.name,
    description: body.description,
    creator: body.creator,
    sourceUrl: body.sourceUrl ?? null,
    youtubePlaylistId: body.youtubePlaylistId ?? null,
    coverThumbnail: body.coverThumbnail ?? null,
    totalViews: body.totalViews ?? null,
  });

  if (Array.isArray(body.videoIds)) {
    for (const vid of body.videoIds) {
      addVideoToPlaylist(playlist.id, vid);
    }
  }

  const full = getPlaylistWithItems(playlist.id)!;
  writePlaylistJsonExport(full, getSettings().outputDirectory);
  res.status(201).json(full);
});

apiRouter.patch('/playlists/:id', (req: Request, res: Response) => {
  const playlistId = String(req.params.id);
  const body = req.body as {
    name?: string;
    description?: string;
    creator?: string;
    coverThumbnail?: string | null;
  };

  const updated = updatePlaylist(playlistId, body);
  if (!updated) {
    res.status(404).json({ error: 'Playlist not found.' });
    return;
  }

  const full = getPlaylistWithItems(playlistId)!;
  writePlaylistJsonExport(full, getSettings().outputDirectory);
  res.json(full);
});

apiRouter.delete('/playlists/:id', (req: Request, res: Response) => {
  const playlistId = String(req.params.id);
  const pl = getPlaylistWithItems(playlistId);
  if (!pl) {
    res.status(404).json({ error: 'Playlist not found.' });
    return;
  }
  deletePlaylist(playlistId);
  res.json({ deleted: true });
});

apiRouter.post('/playlists/:id/items', (req: Request, res: Response) => {
  const playlistId = String(req.params.id);
  const pl = getPlaylistWithItems(playlistId);
  if (!pl) {
    res.status(404).json({ error: 'Playlist not found.' });
    return;
  }

  const body = req.body as { videoId?: string; videoIds?: string[] };
  const ids = Array.isArray(body.videoIds)
    ? body.videoIds
    : body.videoId
      ? [body.videoId]
      : [];

  let addedCount = 0;
  let duplicateCount = 0;
  for (const vid of ids) {
    const result = addVideoToPlaylist(playlistId, vid);
    if (result.added) addedCount += 1;
    if (result.duplicate) duplicateCount += 1;
  }

  const updated = getPlaylistWithItems(playlistId)!;
  writePlaylistJsonExport(updated, getSettings().outputDirectory);
  res.json({
    addedCount,
    duplicateCount,
    playlist: updated,
  });
});

apiRouter.delete('/playlists/:id/items/:videoId', (req: Request, res: Response) => {
  const playlistId = String(req.params.id);
  const videoId = String(req.params.videoId);
  removeVideoFromPlaylist(playlistId, videoId);
  const updated = getPlaylistWithItems(playlistId);
  if (updated) {
    writePlaylistJsonExport(updated, getSettings().outputDirectory);
  }
  res.json({ playlist: updated });
});

apiRouter.post('/playlists/:id/move-item', (req: Request, res: Response) => {
  const fromPlaylistId = String(req.params.id);
  const { toPlaylistId, videoId } = req.body as { toPlaylistId?: string; videoId?: string };
  if (!toPlaylistId || !videoId) {
    res.status(400).json({ error: 'toPlaylistId and videoId are required.' });
    return;
  }

  const result = moveVideoBetweenPlaylists(fromPlaylistId, toPlaylistId, videoId);
  const settings = getSettings();
  const fromUpdated = getPlaylistWithItems(fromPlaylistId);
  const toUpdated = getPlaylistWithItems(toPlaylistId);
  if (fromUpdated) writePlaylistJsonExport(fromUpdated, settings.outputDirectory);
  if (toUpdated) writePlaylistJsonExport(toUpdated, settings.outputDirectory);

  res.json({
    ...result,
    fromPlaylist: fromUpdated,
    toPlaylist: toUpdated,
  });
});

apiRouter.put('/playlists/:id/reorder', (req: Request, res: Response) => {
  const playlistId = String(req.params.id);
  const { orderedVideoIds } = req.body as { orderedVideoIds?: string[] };
  if (!Array.isArray(orderedVideoIds)) {
    res.status(400).json({ error: 'orderedVideoIds array is required.' });
    return;
  }

  reorderPlaylistItems(playlistId, orderedVideoIds);
  const updated = getPlaylistWithItems(playlistId);
  if (!updated) {
    res.status(404).json({ error: 'Playlist not found.' });
    return;
  }

  writePlaylistJsonExport(updated, getSettings().outputDirectory);
  res.json(updated);
});

apiRouter.post('/playlists/:id/download-all', (req: Request, res: Response) => {
  const playlistId = String(req.params.id);
  const pl = getPlaylistWithItems(playlistId);
  if (!pl) {
    res.status(404).json({ error: 'Playlist not found.' });
    return;
  }

  const body = (req.body || {}) as {
    includeDownloaded?: boolean;
    quality?: string;
    format?: string;
    audioOnly?: boolean;
  };

  const candidates = pl.items
    .filter((item) => body.includeDownloaded || !item.video.isDownloaded)
    .map((item) => ({
      videoId: item.video.id,
      playlistId,
      quality: body.quality,
      format: body.format,
      audioOnly: body.audioOnly,
    }));

  if (candidates.length === 0) {
    res.json({ jobs: [], message: 'All videos in this playlist are already downloaded.' });
    return;
  }

  const jobs = enqueueDownloadJobs(candidates);
  res.status(201).json({ jobs });
});

// Download Queue & History
apiRouter.get('/queue', (_req: Request, res: Response) => {
  res.json(listDownloadJobs());
});

apiRouter.get('/queue/stream', (req: Request, res: Response) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(`event: queue_snapshot\ndata: ${JSON.stringify(listDownloadJobs())}\n\n`);
  addSseClient(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 20000);

  req.on('close', () => clearInterval(heartbeat));
});

apiRouter.post('/queue', (req: Request, res: Response) => {
  const body = req.body as {
    items?: Array<{
      videoId: string;
      playlistId?: string | null;
      quality?: string;
      format?: string;
      audioOnly?: boolean;
    }>;
  };

  if (!Array.isArray(body.items) || body.items.length === 0) {
    res.status(400).json({ error: 'Provide at least one item to enqueue.' });
    return;
  }

  const jobs = enqueueDownloadJobs(body.items);
  res.status(201).json({ jobs });
});

apiRouter.post('/queue/:id/pause', (req: Request, res: Response) => {
  const job = pauseDownloadJob(String(req.params.id));
  if (!job) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  res.json(job);
});

apiRouter.post('/queue/:id/resume', (req: Request, res: Response) => {
  const job = resumeDownloadJob(String(req.params.id));
  if (!job) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  res.json(job);
});

apiRouter.post('/queue/:id/retry', (req: Request, res: Response) => {
  const job = retryDownloadJob(String(req.params.id));
  if (!job) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  res.json(job);
});

apiRouter.post('/queue/:id/cancel', (req: Request, res: Response) => {
  const job = cancelDownloadJob(String(req.params.id));
  if (!job) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  res.json(job);
});

apiRouter.delete('/queue/:id', (req: Request, res: Response) => {
  const existing = getDownloadJobById(String(req.params.id));
  if (!existing) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  removeDownloadJob(existing.id);
  res.json({ deleted: true });
});

apiRouter.delete('/history', (_req: Request, res: Response) => {
  clearFinishedDownloadHistory();
  res.json({ cleared: true });
});

// Settings & Cookies
apiRouter.get('/settings', (_req: Request, res: Response) => {
  res.json(getSettings());
});

apiRouter.put('/settings', (req: Request, res: Response) => {
  try {
    const updated = updateSettings(req.body || {});
    ensureStorageTree(updated.outputDirectory);
    scheduleQueue();
    res.json(updated);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to update settings.',
    });
  }
});

apiRouter.post('/settings/cookies', (req: Request, res: Response) => {
  const { content } = req.body as { content?: string };
  if (typeof content !== 'string' || !content.trim()) {
    res.status(400).json({ error: 'Provide Netscape cookies.txt content.' });
    return;
  }

  // Basic validation that this looks like a Netscape cookie file
  const lines = content.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
  const hasTabRows = lines.some((l) => l.split('\t').length >= 6);
  if (!hasTabRows && !content.includes('Netscape HTTP Cookie File')) {
    res.status(400).json({
      error: 'Invalid cookies format. Export using a Netscape HTTP Cookie File extension.',
    });
    return;
  }

  fs.writeFileSync(COOKIES_FILE_PATH, content, { encoding: 'utf8', mode: 0o600 });
  res.json(getSettings());
});

apiRouter.delete('/settings/cookies', (_req: Request, res: Response) => {
  if (fs.existsSync(COOKIES_FILE_PATH)) {
    fs.unlinkSync(COOKIES_FILE_PATH);
  }
  res.json(getSettings());
});
