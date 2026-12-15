import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import type { DownloadJobRecord, VideoRecord } from '../shared/types.ts';
import {
  COOKIES_FILE_PATH,
  createDownloadJob,
  deleteDownloadJob,
  getDownloadJobById,
  getPlaylistWithItems,
  getSettings,
  getVideoById,
  listDownloadJobs,
  logEvent,
  updateDownloadJob,
  upsertVideo,
} from './db.ts';
import { renderFilenameTemplate, resolveSafePath, sanitizeFilename } from './security.ts';
import {
  getMediaTargetDir,
  saveThumbnailFile,
  writePlaylistJsonExport,
  writeVideoSidecars,
} from './storage.ts';
import { resolveFfmpegBinary, resolveYtDlpBinary } from './youtube.ts';

const activeProcesses = new Map<string, ChildProcess>();
const pausedByUser = new Set<string>();
const canceledByUser = new Set<string>();
const retryTimers = new Map<string, NodeJS.Timeout>();
const sseClients = new Set<Response>();
let lastLaunchTime = 0;

export function addSseClient(res: Response): void {
  sseClients.add(res);
  res.on('close', () => {
    sseClients.delete(res);
  });
}

export function broadcastQueueEvent(event: string, payload: unknown): void {
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
}

function broadcastSnapshot(): void {
  broadcastQueueEvent('queue_snapshot', listDownloadJobs());
}

function buildQualityFormatArg(quality: string, format: string, audioOnly: boolean): string[] {
  if (audioOnly) {
    const safeAudio = ['mp3', 'm4a', 'opus', 'wav', 'flac'].includes(format.toLowerCase())
      ? format.toLowerCase()
      : 'mp3';
    return [
      '-f',
      'bestaudio/best',
      '-x',
      '--audio-format',
      safeAudio,
      '--audio-quality',
      '0',
    ];
  }

  const heightMatch = quality.match(/(\d{3,4})p/);
  const maxHeight = heightMatch ? Number(heightMatch[1]) : 1080;
  const safeContainer = ['mp4', 'mkv', 'webm'].includes(format.toLowerCase())
    ? format.toLowerCase()
    : 'mp4';

  const selector =
    quality.toLowerCase() === 'best'
      ? 'bestvideo+bestaudio/best'
      : `bestvideo[height<=${maxHeight}]+bestaudio/best[height<=${maxHeight}]/best`;

  return ['-f', selector, '--merge-output-format', safeContainer];
}

export function enqueueDownloadJobs(
  items: Array<{
    videoId: string;
    playlistId?: string | null;
    quality?: string;
    format?: string;
    audioOnly?: boolean;
  }>
): DownloadJobRecord[] {
  const settings = getSettings();
  const created: DownloadJobRecord[] = [];

  for (const item of items) {
    const video = getVideoById(item.videoId);
    if (!video) continue;

    const audioOnly = item.audioOnly ?? settings.audioOnlyDefault;
    const quality = item.quality || (audioOnly ? 'Audio Only' : settings.defaultQuality);
    const format = item.format || (audioOnly ? settings.defaultAudioFormat : settings.defaultVideoFormat);

    const job = createDownloadJob({
      videoId: video.id,
      playlistId: item.playlistId ?? null,
      url: video.url,
      title: video.title,
      channelName: video.channelName,
      thumbnailUrl: video.thumbnailUrl,
      durationSeconds: video.durationSeconds,
      quality,
      format,
      audioOnly,
    });
    created.push(job);
  }

  broadcastSnapshot();
  scheduleQueue();
  return created;
}

export function pauseDownloadJob(jobId: string): DownloadJobRecord | null {
  const job = getDownloadJobById(jobId);
  if (!job) return null;

  const timer = retryTimers.get(jobId);
  if (timer) {
    clearTimeout(timer);
    retryTimers.delete(jobId);
  }

  const proc = activeProcesses.get(jobId);
  if (proc) {
    pausedByUser.add(jobId);
    proc.kill('SIGTERM');
  }

  const updated = updateDownloadJob(jobId, {
    status: 'paused',
    speedBytesPerSec: 0,
    etaSeconds: null,
  });
  broadcastSnapshot();
  return updated;
}

export function resumeDownloadJob(jobId: string): DownloadJobRecord | null {
  const job = getDownloadJobById(jobId);
  if (!job) return null;
  pausedByUser.delete(jobId);
  canceledByUser.delete(jobId);

  const updated = updateDownloadJob(jobId, {
    status: 'queued',
    errorMessage: null,
  });
  broadcastSnapshot();
  scheduleQueue();
  return updated;
}

export function retryDownloadJob(jobId: string): DownloadJobRecord | null {
  const job = getDownloadJobById(jobId);
  if (!job) return null;
  pausedByUser.delete(jobId);
  canceledByUser.delete(jobId);

  const updated = updateDownloadJob(jobId, {
    status: 'queued',
    errorMessage: null,
    speedBytesPerSec: 0,
    etaSeconds: null,
  });
  broadcastSnapshot();
  scheduleQueue();
  return updated;
}

export function cancelDownloadJob(jobId: string): DownloadJobRecord | null {
  const job = getDownloadJobById(jobId);
  if (!job) return null;

  const timer = retryTimers.get(jobId);
  if (timer) {
    clearTimeout(timer);
    retryTimers.delete(jobId);
  }

  const proc = activeProcesses.get(jobId);
  if (proc) {
    canceledByUser.add(jobId);
    proc.kill('SIGTERM');
  }

  const updated = updateDownloadJob(jobId, {
    status: 'canceled',
    speedBytesPerSec: 0,
    etaSeconds: null,
  });
  broadcastSnapshot();
  return updated;
}

export function removeDownloadJob(jobId: string): void {
  cancelDownloadJob(jobId);
  deleteDownloadJob(jobId);
  broadcastSnapshot();
}

export function scheduleQueue(): void {
  const settings = getSettings();
  const jobs = listDownloadJobs();
  const runningCount = activeProcesses.size;

  if (runningCount >= settings.maxConcurrentDownloads) {
    return;
  }

  const queuedJobs = jobs.filter((j) => j.status === 'queued' && !activeProcesses.has(j.id));
  if (queuedJobs.length === 0) return;

  const slotsAvailable = settings.maxConcurrentDownloads - runningCount;
  const toStart = queuedJobs.slice(0, slotsAvailable);

  toStart.forEach((job, idx) => {
    const minGapMs = settings.requestDelaySeconds * 1000;
    const elapsed = Date.now() - lastLaunchTime;
    const staggerMs = idx * Math.max(350, minGapMs);
    const delay = Math.max(0, minGapMs - elapsed) + staggerMs;

    if (delay > 0) {
      setTimeout(() => startJob(job.id), delay);
    } else {
      startJob(job.id);
    }
  });
}

function startJob(jobId: string): void {
  const job = getDownloadJobById(jobId);
  if (!job || job.status !== 'queued' || activeProcesses.has(jobId)) {
    return;
  }

  const video = getVideoById(job.videoId);
  if (!video) {
    updateDownloadJob(jobId, { status: 'failed', errorMessage: 'Video record missing from database.' });
    broadcastSnapshot();
    return;
  }

  lastLaunchTime = Date.now();
  const settings = getSettings();
  const targetDir = getMediaTargetDir(settings.outputDirectory, job.audioOnly, job.playlistName);
  const renderedBase = renderFilenameTemplate(settings.filenameTemplate, {
    title: video.title,
    id: video.youtubeId,
    channel: video.channelName,
    date: video.uploadDate || new Date().toISOString().slice(0, 10),
  });

  const outputTemplate = resolveSafePath(targetDir, `${renderedBase}.%(ext)s`);
  const ytDlp = resolveYtDlpBinary();
  const ffmpegPath = resolveFfmpegBinary();

  const args: string[] = [
    '--newline',
    '--continue',
    '--no-warnings',
    '--no-playlist',
    '--ffmpeg-location',
    ffmpegPath,
    '--progress-template',
    'download:PROGRESS|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress._percent_str)s',
    ...buildQualityFormatArg(job.quality, job.format, job.audioOnly),
    '-o',
    outputTemplate,
  ];

  if (settings.rateLimitKbps > 0) {
    args.push('--limit-rate', `${settings.rateLimitKbps}K`);
  }

  if (fs.existsSync(COOKIES_FILE_PATH)) {
    args.push('--cookies', COOKIES_FILE_PATH);
  }

  args.push('--print', 'after_move:FINALPATH|%(filepath)s');
  args.push(job.url);

  updateDownloadJob(jobId, {
    status: 'downloading',
    errorMessage: null,
  });
  broadcastSnapshot();

  const child = spawn(ytDlp, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  });

  activeProcesses.set(jobId, child);
  let detectedFinalPath: string | null = null;
  let stderrBuffer = '';
  let lastEmit = 0;

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    if (trimmed.startsWith('PROGRESS|')) {
      const parts = trimmed.split('|');
      const downloaded = Number(parts[1]) || 0;
      const total = Number(parts[2]) || Number(parts[3]) || 0;
      const speed = Number(parts[4]) || 0;
      const eta = parts[5] && parts[5] !== 'NA' ? Math.round(Number(parts[5])) : null;
      const pctRaw = (parts[6] || '').replace('%', '').trim();
      const pct = Number(pctRaw);
      const computedPct = Number.isFinite(pct)
        ? Math.min(100, Math.max(0, pct))
        : total > 0
          ? Math.min(100, (downloaded / total) * 100)
          : 0;

      const updated = updateDownloadJob(jobId, {
        progress: Number(computedPct.toFixed(1)),
        downloadedBytes: downloaded,
        totalBytes: total,
        speedBytesPerSec: speed,
        etaSeconds: Number.isFinite(eta as number) ? eta : null,
      });

      const now = Date.now();
      if (updated && now - lastEmit >= 250) {
        lastEmit = now;
        broadcastQueueEvent('job_progress', updated);
      }
      return;
    }

    if (trimmed.startsWith('FINALPATH|')) {
      detectedFinalPath = trimmed.slice('FINALPATH|'.length).trim();
    }
  };

  let stdoutCarry = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdoutCarry += chunk.toString('utf8');
    const lines = stdoutCarry.split(/\r?\n/);
    stdoutCarry = lines.pop() ?? '';
    for (const l of lines) handleLine(l);
  });

  child.stderr.on('data', (chunk: Buffer) => {
    stderrBuffer += chunk.toString('utf8');
    if (stderrBuffer.length > 4000) {
      stderrBuffer = stderrBuffer.slice(-4000);
    }
  });

  child.on('close', async (code) => {
    activeProcesses.delete(jobId);

    if (pausedByUser.has(jobId)) {
      pausedByUser.delete(jobId);
      updateDownloadJob(jobId, {
        status: 'paused',
        speedBytesPerSec: 0,
        etaSeconds: null,
      });
      broadcastSnapshot();
      scheduleQueue();
      return;
    }

    if (canceledByUser.has(jobId)) {
      canceledByUser.delete(jobId);
      // Clean up partial files for canceled jobs
      try {
        for (const f of fs.readdirSync(targetDir)) {
          if (f.startsWith(renderedBase) && (f.endsWith('.part') || f.endsWith('.ytdl'))) {
            fs.unlinkSync(path.join(targetDir, f));
          }
        }
      } catch {
        // Ignore cleanup errors
      }
      updateDownloadJob(jobId, {
        status: 'canceled',
        speedBytesPerSec: 0,
        etaSeconds: null,
      });
      broadcastSnapshot();
      scheduleQueue();
      return;
    }

    if (code === 0) {
      let finalFile = detectedFinalPath;
      if (!finalFile || !fs.existsSync(finalFile)) {
        // Locate downloaded file in targetDir matching base prefix
        const expectedExt = job.audioOnly ? job.format : job.format;
        const candidate = resolveSafePath(targetDir, `${renderedBase}.${expectedExt}`);
        if (fs.existsSync(candidate)) {
          finalFile = candidate;
        } else {
          const match = fs.readdirSync(targetDir).find((f) => f.startsWith(renderedBase) && !f.endsWith('.part'));
          if (match) finalFile = path.join(targetDir, match);
        }
      }

      let fileSize = 0;
      if (finalFile && fs.existsSync(finalFile)) {
        fileSize = fs.statSync(finalFile).size;
      }

      const localThumb = await saveThumbnailFile(video.thumbnailUrl, video.youtubeId, settings.outputDirectory);
      const updatedVideoBase = upsertVideo({
        ...video,
        localThumbnailPath: localThumb ?? video.localThumbnailPath,
        localMediaPath: finalFile ?? null,
        mediaType: job.audioOnly ? 'audio' : 'video',
        formatLabel: `${job.quality} · ${job.format.toUpperCase()}`,
        fileSizeBytes: fileSize,
        isDownloaded: Boolean(finalFile),
      });
      const sidecars = writeVideoSidecars(updatedVideoBase, settings.outputDirectory);
      upsertVideo({
        ...updatedVideoBase,
        localDescriptionPath: sidecars.descriptionPath,
        localMetadataPath: sidecars.metadataPath,
      });

      if (job.playlistId) {
        const pl = getPlaylistWithItems(job.playlistId);
        if (pl) {
          writePlaylistJsonExport(pl, settings.outputDirectory);
        }
      }

      const completedJob = updateDownloadJob(jobId, {
        status: 'completed',
        progress: 100,
        speedBytesPerSec: 0,
        etaSeconds: 0,
        downloadedBytes: fileSize || job.totalBytes,
        totalBytes: fileSize || job.totalBytes,
        outputPath: finalFile ?? null,
        errorMessage: null,
        completedAt: new Date().toISOString(),
      });

      logEvent('info', 'queue.complete', `Downloaded ${video.title} -> ${finalFile ?? 'unknown'}`);
      broadcastQueueEvent('job_complete', completedJob);
      broadcastSnapshot();
      scheduleQueue();
      return;
    }

    const latestJob = getDownloadJobById(jobId);
    if (!latestJob) {
      scheduleQueue();
      return;
    }

    const cleanErr = extractFriendlyError(stderrBuffer);
    const isAuthRequired =
      stderrBuffer.includes('Sign in to confirm') ||
      stderrBuffer.includes('cookies') ||
      stderrBuffer.includes('Private video') ||
      stderrBuffer.includes('unavailable');

    if (!isAuthRequired && latestJob.retryCount < settings.maxRetries) {
      const nextRetry = latestJob.retryCount + 1;
      const backoffMs = Math.min(60000, 2000 * 2 ** (nextRetry - 1));
      updateDownloadJob(jobId, {
        status: 'queued',
        retryCount: nextRetry,
        speedBytesPerSec: 0,
        etaSeconds: null,
        errorMessage: `Retry ${nextRetry}/${settings.maxRetries} scheduled after error: ${cleanErr}`,
      });
      broadcastSnapshot();

      const timer = setTimeout(() => {
        retryTimers.delete(jobId);
        scheduleQueue();
      }, backoffMs);
      retryTimers.set(jobId, timer);
    } else {
      const failedJob = updateDownloadJob(jobId, {
        status: 'failed',
        speedBytesPerSec: 0,
        etaSeconds: null,
        errorMessage: cleanErr,
      });
      logEvent('error', 'queue.failed', `${video.title}: ${cleanErr}`);
      broadcastQueueEvent('job_error', failedJob);
      broadcastSnapshot();
      scheduleQueue();
    }
  });
}

function extractFriendlyError(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('ERROR:'));

  const last = lines[lines.length - 1] || stderr.trim();
  if (last.includes('Sign in to confirm')) {
    return 'YouTube requested sign-in verification from this server IP. Upload your authorized cookies.txt in Settings or run locally in Electron.';
  }
  if (last.includes('Private video')) {
    return 'This video is private. Authorize with an account cookies.txt that has access.';
  }
  if (last.includes('Video unavailable')) {
    return 'This video is unavailable or removed by the creator.';
  }
  return last.replace(/^ERROR:\s*(\[youtube\]\s*[A-Za-z0-9_-]+:\s*)?/i, '').slice(0, 280) || 'Download failed.';
}

/**
 * Allows importing a local media file directly into YouTube_Downloads and SQLite
 * so users can organize and play existing downloaded media seamlessly.
 */
export function importLocalMediaRecord(input: {
  title: string;
  channelName?: string;
  description?: string;
  mediaType: 'video' | 'audio';
  originalFilename: string;
  buffer: Buffer;
  playlistId?: string | null;
}): VideoRecord {
  const settings = getSettings();
  const safeExt = path.extname(input.originalFilename).toLowerCase() || (input.mediaType === 'audio' ? '.mp3' : '.mp4');
  const allowedExts = new Set(['.mp4', '.webm', '.mkv', '.mov', '.mp3', '.m4a', '.opus', '.wav']);
  const finalExt = allowedExts.has(safeExt) ? safeExt : '.mp4';
  const uniqueId = `local_${Date.now().toString(36)}`;
  const safeBase = sanitizeFilename(input.title || path.basename(input.originalFilename, safeExt), uniqueId);
  const playlistName = input.playlistId ? getPlaylistWithItems(input.playlistId)?.name : null;
  const targetDir = getMediaTargetDir(settings.outputDirectory, input.mediaType === 'audio', playlistName);
  const finalPath = resolveSafePath(targetDir, `${safeBase}${finalExt}`);

  fs.writeFileSync(finalPath, input.buffer);

  const saved = upsertVideo({
    youtubeId: uniqueId,
    url: `https://www.youtube.com/watch?v=${uniqueId}`,
    title: input.title.trim() || safeBase,
    description: input.description ?? 'Imported local media file.',
    channelName: input.channelName?.trim() || 'Local Library',
    durationSeconds: 0,
    uploadDate: new Date().toISOString().slice(0, 10),
    viewCount: 0,
    tags: ['local-import'],
    categories: ['Local Media'],
    thumbnailUrl: '',
    localMediaPath: finalPath,
    mediaType: input.mediaType,
    formatLabel: `Local · ${finalExt.slice(1).toUpperCase()}`,
    fileSizeBytes: input.buffer.length,
    isDownloaded: true,
    formats: [],
  });

  const sidecars = writeVideoSidecars(saved, settings.outputDirectory);
  return upsertVideo({
    ...saved,
    localDescriptionPath: sidecars.descriptionPath,
    localMetadataPath: sidecars.metadataPath,
  });
}
