import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { DownloadJobRecord } from '../../shared/types';
import { api } from '../services/api';
import {
  DEFAULT_PLAYLIST_COVER,
  formatBytes,
  formatDuration,
  formatEta,
  formatSpeed,
} from '../utils/format';

interface QueueAndHistoryViewProps {
  mode: 'queue' | 'history';
  jobs: DownloadJobRecord[];
  searchQuery: string;
  onRefresh: () => Promise<void>;
  onNavigateDownloader: () => void;
  onNotify: (type: 'info' | 'success' | 'warning' | 'error', title: string, message?: string) => void;
}

export function QueueAndHistoryView({
  mode,
  jobs,
  searchQuery,
  onRefresh,
  onNavigateDownloader,
  onNotify,
}: QueueAndHistoryViewProps) {
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const scopedJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return jobs.filter((job) => {
      const inScope =
        mode === 'queue'
          ? job.status === 'downloading' ||
            job.status === 'queued' ||
            job.status === 'paused' ||
            job.status === 'failed'
          : job.status === 'completed' || job.status === 'failed' || job.status === 'canceled';

      if (!inScope) return false;
      if (statusFilter !== 'all' && job.status !== statusFilter) return false;
      if (q) {
        return (
          job.title.toLowerCase().includes(q) ||
          job.channelName.toLowerCase().includes(q) ||
          (job.playlistName || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [jobs, mode, statusFilter, searchQuery]);

  const handleAction = async (
    action: () => Promise<unknown>,
    successTitle?: string
  ) => {
    try {
      await action();
      if (successTitle) onNotify('info', successTitle);
      await onRefresh();
    } catch (err) {
      onNotify('error', 'Action Failed', err instanceof Error ? err.message : 'Error');
    }
  };

  const activeOrQueued = scopedJobs.filter((j) => j.status === 'downloading' || j.status === 'queued');
  const pausedJobs = scopedJobs.filter((j) => j.status === 'paused');
  const failedJobs = scopedJobs.filter((j) => j.status === 'failed');

  const filters =
    mode === 'queue'
      ? [
          { id: 'all', label: 'All Active' },
          { id: 'downloading', label: 'Downloading' },
          { id: 'queued', label: 'Queued' },
          { id: 'paused', label: 'Paused' },
          { id: 'failed', label: 'Failed' },
        ]
      : [
          { id: 'all', label: 'All History' },
          { id: 'completed', label: 'Completed' },
          { id: 'failed', label: 'Failed' },
          { id: 'canceled', label: 'Canceled' },
        ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-neutral-100 dark:bg-neutral-900 overflow-x-auto">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setStatusFilter(f.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                statusFilter === f.id
                  ? 'bg-white dark:bg-[#1f1f1f] text-neutral-950 dark:text-white shadow-sm'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mode === 'queue' && activeOrQueued.length > 0 && (
            <button
              type="button"
              onClick={() =>
                handleAction(async () => {
                  await Promise.all(activeOrQueued.map((j) => api.pauseJob(j.id)));
                }, 'Paused active downloads')
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
            >
              <Pause className="w-3.5 h-3.5" />
              Pause All
            </button>
          )}
          {mode === 'queue' && pausedJobs.length > 0 && (
            <button
              type="button"
              onClick={() =>
                handleAction(async () => {
                  await Promise.all(pausedJobs.map((j) => api.resumeJob(j.id)));
                }, 'Resumed paused downloads')
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              Resume All
            </button>
          )}
          {failedJobs.length > 0 && (
            <button
              type="button"
              onClick={() =>
                handleAction(async () => {
                  await Promise.all(failedJobs.map((j) => api.retryJob(j.id)));
                }, 'Retrying failed downloads')
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Retry Failed
            </button>
          )}
          {mode === 'history' && scopedJobs.length > 0 && (
            <button
              type="button"
              onClick={() => handleAction(() => api.clearHistory(), 'History cleared')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear History
            </button>
          )}
        </div>
      </div>

      {scopedJobs.length === 0 ? (
        <div className="p-12 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818] text-center space-y-3">
          <Clock className="w-8 h-8 text-neutral-400 mx-auto" />
          <h2 className="text-base font-semibold text-neutral-950 dark:text-neutral-100">
            {mode === 'queue' ? 'Download queue is empty' : 'No download history yet'}
          </h2>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">
            {mode === 'queue'
              ? 'Inspect a YouTube video or playlist in URL Downloader to queue downloads.'
              : 'Completed, failed, and canceled download jobs are recorded here.'}
          </p>
          {mode === 'queue' && (
            <button
              type="button"
              onClick={onNavigateDownloader}
              className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
            >
              Open URL Downloader
            </button>
          )}
        </div>
      ) : (
        <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] divide-y divide-neutral-200 dark:divide-neutral-800 overflow-hidden">
          {scopedJobs.map((job) => (
            <div key={job.id} className="p-4 flex flex-col md:flex-row md:items-center gap-4">
              <div className="flex items-center gap-3.5 flex-1 min-w-0">
                <img
                  src={job.thumbnailUrl || DEFAULT_PLAYLIST_COVER}
                  alt={job.title}
                  referrerPolicy="no-referrer"
                  className="w-24 aspect-video rounded-lg object-cover bg-neutral-200 dark:bg-neutral-800 shrink-0"
                />

                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium text-neutral-950 dark:text-neutral-100 truncate">
                      {job.title}
                    </p>
                  </div>

                  <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                    {job.channelName || 'YouTube'} · {job.quality} · {job.format.toUpperCase()}
                    {job.playlistName ? ` · Playlist: ${job.playlistName}` : ''}
                    {job.durationSeconds > 0 ? ` · ${formatDuration(job.durationSeconds)}` : ''}
                  </p>

                  {/* Progress Bar */}
                  <div className="w-full h-1.5 rounded-full bg-neutral-200 dark:bg-neutral-800 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-200 ${
                        job.status === 'completed'
                          ? 'bg-emerald-600'
                          : job.status === 'failed' || job.status === 'canceled'
                            ? 'bg-red-600'
                            : job.status === 'paused'
                              ? 'bg-amber-500'
                              : 'bg-red-600'
                      }`}
                      style={{ width: `${Math.min(100, Math.max(0, job.progress))}%` }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums">
                    {job.status === 'completed' && (
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-sans font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Completed
                      </span>
                    )}
                    {job.status === 'downloading' && (
                      <span className="text-red-600 dark:text-red-400 font-sans font-medium">
                        Downloading
                      </span>
                    )}
                    {job.status === 'queued' && (
                      <span className="text-neutral-600 dark:text-neutral-300 font-sans font-medium">
                        Queued
                      </span>
                    )}
                    {job.status === 'paused' && (
                      <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-sans font-medium">
                        <Pause className="w-3.5 h-3.5" />
                        Paused
                      </span>
                    )}
                    {job.status === 'failed' && (
                      <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-sans font-medium">
                        <AlertCircle className="w-3.5 h-3.5" />
                        Failed
                      </span>
                    )}
                    {job.status === 'canceled' && (
                      <span className="inline-flex items-center gap-1 text-neutral-500 font-sans font-medium">
                        <XCircle className="w-3.5 h-3.5" />
                        Canceled
                      </span>
                    )}

                    <span className="text-neutral-500 dark:text-neutral-400">
                      {job.progress.toFixed(1)}%
                    </span>
                    <span className="text-neutral-500 dark:text-neutral-400">
                      {formatBytes(job.downloadedBytes)}
                      {job.totalBytes > 0 ? ` / ${formatBytes(job.totalBytes)}` : ''}
                    </span>
                    {job.status === 'downloading' && (
                      <>
                        <span className="text-neutral-500 dark:text-neutral-400">
                          {formatSpeed(job.speedBytesPerSec)}
                        </span>
                        <span className="text-neutral-500 dark:text-neutral-400">
                          ETA {formatEta(job.etaSeconds)}
                        </span>
                      </>
                    )}
                  </div>

                  {job.errorMessage && (
                    <p className="text-xs text-red-600 dark:text-red-400 leading-snug">
                      {job.errorMessage}
                    </p>
                  )}
                </div>
              </div>

              {/* Action Controls */}
              <div className="flex items-center gap-1.5 shrink-0">
                {(job.status === 'downloading' || job.status === 'queued') && (
                  <button
                    type="button"
                    onClick={() => handleAction(() => api.pauseJob(job.id))}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                    title="Pause download"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    Pause
                  </button>
                )}

                {job.status === 'paused' && (
                  <button
                    type="button"
                    onClick={() => handleAction(() => api.resumeJob(job.id))}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
                    title="Resume download"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Resume
                  </button>
                )}

                {(job.status === 'failed' || job.status === 'canceled') && (
                  <button
                    type="button"
                    onClick={() => handleAction(() => api.retryJob(job.id), 'Job re-queued')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                    title="Retry download"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Retry
                  </button>
                )}

                {(job.status === 'downloading' || job.status === 'queued' || job.status === 'paused') && (
                  <button
                    type="button"
                    onClick={() => handleAction(() => api.cancelJob(job.id), 'Download canceled')}
                    className="p-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-neutral-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                    title="Cancel download"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleAction(() => api.deleteJob(job.id))}
                  className="p-2 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  title="Remove from list"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
