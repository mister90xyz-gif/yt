import React, { useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Download,
  FileJson,
  FileText,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  ListVideo,
  Music,
  Play,
  Plus,
  Video,
} from 'lucide-react';
import type {
  DashboardSummary,
  DownloadJobRecord,
  NavSection,
  PlaylistRecord,
  VideoRecord,
} from '../../shared/types';
import {
  DEFAULT_PLAYLIST_COVER,
  STUDIO_WORKSPACE_BANNER,
  formatBytes,
  formatDuration,
  formatSpeed,
  getVideoThumbnailSrc,
} from '../utils/format';

interface DashboardViewProps {
  summary: DashboardSummary | null;
  playlists: PlaylistRecord[];
  jobs: DownloadJobRecord[];
  recentVideos: VideoRecord[];
  onQuickInspect: (url: string) => void;
  onNavigate: (section: NavSection) => void;
  onOpenPlaylist: (playlistId: string) => void;
  onPlayVideo: (video: VideoRecord) => void;
}

export function DashboardView({
  summary,
  playlists,
  jobs,
  recentVideos,
  onQuickInspect,
  onNavigate,
  onOpenPlaylist,
  onPlayVideo,
}: DashboardViewProps) {
  const [quickUrl, setQuickUrl] = useState('');
  const activeJobs = jobs.filter((j) => j.status === 'downloading' || j.status === 'queued' || j.status === 'paused').slice(0, 4);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickUrl.trim()) return;
    onQuickInspect(quickUrl.trim());
    setQuickUrl('');
  };

  return (
    <div className="space-y-8">
      {/* Studio Quick Intake Banner */}
      <div className="relative rounded-2xl overflow-hidden border border-neutral-200 dark:border-neutral-800 bg-neutral-900">
        <img
          src={STUDIO_WORKSPACE_BANNER}
          alt="StudioTube editing desk"
          className="w-full h-56 md:h-64 object-cover opacity-55"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/60 to-black/30" />
        <div className="relative md:absolute md:inset-0 p-6 md:p-8 flex flex-col justify-end gap-4">
          <div className="max-w-2xl">
            <h1 className="text-2xl md:text-3xl font-bold text-white tracking-tight text-balance">
              Capture, inspect, and organize YouTube media locally
            </h1>
            <p className="text-sm text-neutral-300 mt-1.5">
              Paste any YouTube video or playlist link to preview metadata, select quality, and archive files into structured collections.
            </p>
          </div>
          <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2.5 max-w-2xl">
            <input
              type="url"
              value={quickUrl}
              onChange={(e) => setQuickUrl(e.target.value)}
              placeholder="https://www.youtube.com/watch?v=... or playlist?list=..."
              className="flex-1 px-4 py-2.5 rounded-xl bg-white/95 dark:bg-neutral-950/90 text-neutral-950 dark:text-neutral-100 placeholder:text-neutral-500 text-sm border border-white/20 focus:outline-none focus:ring-2 focus:ring-red-500"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              Inspect URL
            </button>
          </form>
        </div>
      </div>

      {/* 4-Column Studio Metrics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818]">
          <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Downloaded Media</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-950 dark:text-neutral-100">
            {summary?.downloadedVideos ?? 0}
            <span className="text-sm font-normal text-neutral-500 dark:text-neutral-400 ml-1.5">
              / {summary?.totalVideos ?? 0} tracked
            </span>
          </p>
        </div>
        <div className="p-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818]">
          <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Custom Playlists</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-950 dark:text-neutral-100">
            {summary?.totalPlaylists ?? playlists.length}
          </p>
        </div>
        <div className="p-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818]">
          <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Queue Activity</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-950 dark:text-neutral-100">
            {(summary?.activeDownloads ?? 0) + (summary?.queuedDownloads ?? 0)}
            <span className="text-sm font-normal text-neutral-500 dark:text-neutral-400 ml-1.5">
              active · {summary?.pausedDownloads ?? 0} paused
            </span>
          </p>
        </div>
        <div className="p-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818]">
          <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Archive Storage</p>
          <p className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-neutral-950 dark:text-neutral-100">
            {formatBytes(summary?.storage.totalBytes ?? 0)}
          </p>
        </div>
      </div>

      {/* Active Queue + Folder Structure */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800">
            <h2 className="text-sm font-semibold text-neutral-950 dark:text-neutral-100">
              Active Download Queue
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('queue')}
              className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 hover:underline whitespace-nowrap"
            >
              Open Queue
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {activeJobs.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                No downloads are currently running or queued.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('downloader')}
                className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800"
              >
                <Plus className="w-3.5 h-3.5" />
                Add URLs to Queue
              </button>
            </div>
          ) : (
            <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
              {activeJobs.map((job) => (
                <div key={job.id} className="px-5 py-3.5 flex items-center gap-4">
                  <img
                    src={job.thumbnailUrl || DEFAULT_PLAYLIST_COVER}
                    alt={job.title}
                    referrerPolicy="no-referrer"
                    className="w-20 aspect-video rounded-md object-cover bg-neutral-200 dark:bg-neutral-800 shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-neutral-950 dark:text-neutral-100 truncate">
                      {job.title}
                    </p>
                    <div className="mt-1.5 w-full h-1.5 rounded-full bg-neutral-200 dark:bg-neutral-800 overflow-hidden">
                      <div
                        className={`h-full transition-all duration-200 ${
                          job.status === 'paused' ? 'bg-amber-500' : 'bg-red-600'
                        }`}
                        style={{ width: `${Math.min(100, Math.max(0, job.progress))}%` }}
                      />
                    </div>
                    <p className="mt-1 text-xs font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                      {job.status} · {job.progress.toFixed(1)}% · {formatSpeed(job.speedBytesPerSec)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Organized YouTube_Downloads Structure */}
        <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800">
            <h2 className="text-sm font-semibold text-neutral-950 dark:text-neutral-100">
              Archive Folders
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="text-xs font-medium text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-200"
            >
              Configure
            </button>
          </div>
          <div className="p-4 space-y-2.5 text-xs">
            <div className="flex items-center gap-2 text-neutral-500 dark:text-neutral-400 pb-2 border-b border-neutral-100 dark:border-neutral-800/80">
              <HardDrive className="w-3.5 h-3.5 shrink-0" />
              <span className="font-mono truncate" title={summary?.storage.rootPath}>
                {summary?.storage.rootPath || 'YouTube_Downloads/'}
              </span>
            </div>
            {[
              { label: 'Videos/', count: summary?.storage.videosCount ?? 0, icon: Video },
              { label: 'Audio/', count: summary?.storage.audioCount ?? 0, icon: Music },
              { label: 'Thumbnails/', count: summary?.storage.thumbnailsCount ?? 0, icon: ImageIcon },
              { label: 'Descriptions/', count: summary?.storage.descriptionsCount ?? 0, icon: FileText },
              { label: 'Metadata/', count: summary?.storage.metadataCount ?? 0, icon: FileJson },
              { label: 'Playlists/', count: summary?.storage.playlistsCount ?? 0, icon: FolderOpen },
            ].map((row) => {
              const Icon = row.icon;
              return (
                <div key={row.label} className="flex items-center justify-between py-1">
                  <span className="inline-flex items-center gap-2 text-neutral-700 dark:text-neutral-300 font-mono">
                    <Icon className="w-3.5 h-3.5 text-neutral-400" />
                    {row.label}
                  </span>
                  <span className="font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                    {row.count} files
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Playlists & Recent Media */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-neutral-950 dark:text-neutral-100">
              Your Playlists
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('playlists')}
              className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 hover:underline"
            >
              View Library
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {playlists.length === 0 ? (
            <div className="p-6 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818] text-center">
              <ListVideo className="w-6 h-6 text-neutral-400 mx-auto" />
              <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
                Create your first custom playlist or import a YouTube playlist URL.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('playlists')}
                className="mt-3 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
              >
                Open Playlist Library
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {playlists.slice(0, 4).map((pl) => (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => onOpenPlaylist(pl.id)}
                  className="w-full flex items-center gap-3.5 p-3 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] hover:bg-neutral-50 dark:hover:bg-[#1c1c1c] text-left transition-colors"
                >
                  <img
                    src={pl.coverThumbnail || DEFAULT_PLAYLIST_COVER}
                    alt={pl.name}
                    referrerPolicy="no-referrer"
                    className="w-24 aspect-video rounded-lg object-cover bg-neutral-200 dark:bg-neutral-800 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-neutral-950 dark:text-neutral-100 truncate">
                      {pl.name}
                    </p>
                    <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 truncate">
                      {pl.creator} · <span className="font-mono tabular-nums">{pl.videoCount}</span> videos ·{' '}
                      <span className="font-mono tabular-nums">{pl.downloadedCount}</span> downloaded
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-neutral-950 dark:text-neutral-100">
              Recent Media
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('library')}
              className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 hover:underline"
            >
              All Media
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {recentVideos.length === 0 ? (
            <div className="p-6 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818] text-center">
              <Video className="w-6 h-6 text-neutral-400 mx-auto" />
              <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
                Inspected and downloaded videos will appear here for one-click playback.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {recentVideos.slice(0, 4).map((v) => (
                <div
                  key={v.id}
                  className="flex items-center gap-3.5 p-3 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414]"
                >
                  <div className="relative w-24 aspect-video rounded-lg overflow-hidden bg-neutral-200 dark:bg-neutral-800 shrink-0">
                    <img
                      src={getVideoThumbnailSrc(v)}
                      alt={v.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    {v.durationSeconds > 0 && (
                      <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/80 text-[10px] font-mono tabular-nums text-white">
                        {formatDuration(v.durationSeconds)}
                      </span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-neutral-950 dark:text-neutral-100 truncate">
                      {v.title}
                    </p>
                    <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 truncate flex items-center gap-1.5">
                      <span>{v.channelName}</span>
                      {v.isDownloaded && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 className="w-3 h-3" />
                            Saved
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onPlayVideo(v)}
                    className="p-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 shrink-0"
                    title="Inspect & Play"
                  >
                    <Play className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
