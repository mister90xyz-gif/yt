import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Download,
  FileJson,
  FileText,
  Film,
  ListPlus,
  Music,
  Play,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { PlaylistRecord, VideoRecord } from '../../shared/types';
import { api, type VideoWithPlaylists } from '../services/api';
import { formatBytes, formatDuration, formatViews, getVideoThumbnailSrc } from '../utils/format';

interface VideoLibraryViewProps {
  videos: VideoWithPlaylists[];
  playlists: PlaylistRecord[];
  searchQuery: string;
  onRefresh: () => Promise<void>;
  onPlayVideo: (video: VideoRecord) => void;
  onNotify: (type: 'info' | 'success' | 'warning' | 'error', title: string, message?: string) => void;
}

export function VideoLibraryView({
  videos,
  playlists,
  searchQuery,
  onRefresh,
  onPlayVideo,
  onNotify,
}: VideoLibraryViewProps) {
  const [filterMode, setFilterMode] = useState<'all' | 'downloaded' | 'video' | 'audio'>('all');
  const [sortBy, setSortBy] = useState<'recent' | 'title' | 'duration' | 'size'>('recent');
  const [assignModalVideo, setAssignModalVideo] = useState<VideoWithPlaylists | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);

  // Import Local Media state
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importTitle, setImportTitle] = useState('');
  const [importChannel, setImportChannel] = useState('Local Studio');
  const [importMediaType, setImportMediaType] = useState<'video' | 'audio'>('video');
  const [importPlaylistId, setImportPlaylistId] = useState('');
  const [importing, setImporting] = useState(false);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = videos.filter((v) => {
      if (filterMode === 'downloaded' && !v.isDownloaded) return false;
      if (filterMode === 'video' && v.mediaType !== 'video') return false;
      if (filterMode === 'audio' && v.mediaType !== 'audio') return false;
      if (q) {
        return (
          v.title.toLowerCase().includes(q) ||
          v.channelName.toLowerCase().includes(q) ||
          v.tags.some((t) => t.toLowerCase().includes(q))
        );
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      if (sortBy === 'duration') return b.durationSeconds - a.durationSeconds;
      if (sortBy === 'size') return b.fileSizeBytes - a.fileSizeBytes;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    return list;
  }, [videos, filterMode, sortBy, searchQuery]);

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importFile) return;
    setImporting(true);
    try {
      await api.importLocalFile(importFile, {
        title: importTitle.trim() || importFile.name,
        channelName: importChannel.trim() || 'Local Library',
        mediaType: importMediaType,
        playlistId: importPlaylistId || null,
      });
      setShowImportModal(false);
      setImportFile(null);
      setImportTitle('');
      await onRefresh();
      onNotify('success', 'Media Imported', 'Saved into YouTube_Downloads and added to library.');
    } catch (err) {
      onNotify('error', 'Import Failed', err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-neutral-100 dark:bg-neutral-900">
          {[
            { id: 'all', label: 'All Media' },
            { id: 'downloaded', label: 'Downloaded' },
            { id: 'video', label: 'Video' },
            { id: 'audio', label: 'Audio' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterMode(tab.id as typeof filterMode)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                filterMode === tab.id
                  ? 'bg-white dark:bg-[#1f1f1f] text-neutral-950 dark:text-white shadow-sm'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2.5">
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] text-xs font-medium text-neutral-800 dark:text-neutral-200"
          >
            <option value="recent">Sort: Most Recent</option>
            <option value="title">Sort: Title (A–Z)</option>
            <option value="duration">Sort: Longest Duration</option>
            <option value="size">Sort: Largest File</option>
          </select>

          <button
            type="button"
            onClick={() => setShowImportModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] hover:bg-neutral-100 dark:hover:bg-neutral-800 text-xs font-medium text-neutral-800 dark:text-neutral-200 whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Import Local File
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="p-12 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818] text-center space-y-3">
          <Film className="w-8 h-8 text-neutral-400 mx-auto" />
          <h2 className="text-base font-semibold text-neutral-950 dark:text-neutral-100">
            No matching media in library
          </h2>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">
            Download YouTube videos or import local MP4/MP3 files to build and organize your offline library.
          </p>
        </div>
      ) : (
        <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 dark:border-neutral-800 text-[11px] font-semibold text-neutral-500 dark:text-neutral-400 bg-neutral-50 dark:bg-[#181818]">
                  <th className="py-2.5 px-4">Media</th>
                  <th className="py-2.5 px-3">Format</th>
                  <th className="py-2.5 px-3 text-right">Duration</th>
                  <th className="py-2.5 px-3 text-right">Size</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800 text-xs">
                {filtered.map((video) => (
                  <tr
                    key={video.id}
                    className="hover:bg-neutral-50 dark:hover:bg-[#1a1a1a] transition-colors"
                  >
                    <td className="py-3 px-4 max-w-md">
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => onPlayVideo(video)}
                          className="relative w-24 aspect-video rounded-md overflow-hidden bg-neutral-200 dark:bg-neutral-800 shrink-0"
                        >
                          <img
                            src={getVideoThumbnailSrc(video)}
                            alt={video.title}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        </button>
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onPlayVideo(video)}
                            className="font-medium text-sm text-neutral-950 dark:text-neutral-100 hover:underline text-left line-clamp-1"
                          >
                            {video.title}
                          </button>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate mt-0.5">
                            {video.channelName || 'Unknown'}
                            {video.viewCount > 0 ? ` · ${formatViews(video.viewCount)}` : ''}
                            {video.playlistIds.length > 0
                              ? ` · ${video.playlistIds.length} playlist(s)`
                              : ''}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-neutral-600 dark:text-neutral-300 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5">
                        {video.mediaType === 'audio' ? (
                          <Music className="w-3.5 h-3.5 text-neutral-400" />
                        ) : (
                          <Film className="w-3.5 h-3.5 text-neutral-400" />
                        )}
                        {video.formatLabel || (video.mediaType === 'audio' ? 'Audio' : 'Video')}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-neutral-600 dark:text-neutral-300 whitespace-nowrap">
                      {video.durationSeconds > 0 ? formatDuration(video.durationSeconds) : '—'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-neutral-600 dark:text-neutral-300 whitespace-nowrap">
                      {video.fileSizeBytes > 0 ? formatBytes(video.fileSizeBytes) : '—'}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      {video.isDownloaded ? (
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Saved
                        </span>
                      ) : (
                        <span className="text-neutral-400">Metadata only</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onPlayVideo(video)}
                          className="p-1.5 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800"
                          title="Play / Inspect"
                        >
                          <Play className="w-3.5 h-3.5" />
                        </button>
                        {!video.isDownloaded && !video.youtubeId.startsWith('local_') && (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.enqueueDownloads([{ videoId: video.id }]);
                              onNotify('success', 'Queued Download', video.title);
                              await onRefresh();
                            }}
                            className="p-1.5 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800"
                            title="Queue Download"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setAssignModalVideo(video)}
                          className="p-1.5 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800"
                          title="Assign to playlists"
                        >
                          <ListPlus className="w-3.5 h-3.5" />
                        </button>
                        {video.localDescriptionPath && (
                          <a
                            href={`/api/videos/${encodeURIComponent(video.id)}/sidecar/description`}
                            className="p-1.5 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800"
                            title="Download .TXT description"
                          >
                            <FileText className="w-3.5 h-3.5" />
                          </a>
                        )}
                        {video.localMetadataPath && (
                          <a
                            href={`/api/videos/${encodeURIComponent(video.id)}/sidecar/metadata`}
                            className="p-1.5 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800"
                            title="Download .JSON metadata"
                          >
                            <FileJson className="w-3.5 h-3.5" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteVideo(video.id, true);
                            await onRefresh();
                            onNotify('info', 'Removed from Library', video.title);
                          }}
                          className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                          title="Delete from library"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Multi-Playlist Assignment Modal */}
      {assignModalVideo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#161616] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-950 dark:text-neutral-100">
                Assign to Playlists
              </h2>
              <button type="button" onClick={() => setAssignModalVideo(null)} className="text-neutral-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
              {assignModalVideo.title}
            </p>
            <div className="space-y-1.5 max-h-64 overflow-y-auto">
              {playlists.length === 0 ? (
                <p className="text-xs text-neutral-500 py-3">Create a playlist first in Playlist Library.</p>
              ) : (
                playlists.map((pl) => {
                  const isMember = assignModalVideo.playlistIds.includes(pl.id);
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={async () => {
                        if (isMember) {
                          await api.removeVideoFromPlaylist(pl.id, assignModalVideo.id);
                          setAssignModalVideo({
                            ...assignModalVideo,
                            playlistIds: assignModalVideo.playlistIds.filter((id) => id !== pl.id),
                          });
                        } else {
                          await api.addVideosToPlaylist(pl.id, [assignModalVideo.id]);
                          setAssignModalVideo({
                            ...assignModalVideo,
                            playlistIds: [...assignModalVideo.playlistIds, pl.id],
                          });
                        }
                        await onRefresh();
                      }}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:bg-neutral-50 dark:hover:bg-neutral-900 flex items-center justify-between text-left"
                    >
                      <span className="text-xs font-medium text-neutral-900 dark:text-neutral-100 truncate">
                        {pl.name}
                      </span>
                      <span
                        className={`w-4 h-4 rounded border flex items-center justify-center ${
                          isMember
                            ? 'bg-red-600 border-red-600 text-white'
                            : 'border-neutral-300 dark:border-neutral-700'
                        }`}
                      >
                        {isMember && <Check className="w-3 h-3" />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Import Local Media Modal */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleImportSubmit}
            className="w-full max-w-md rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#161616] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-neutral-950 dark:text-neutral-100">
                Import Local Media File
              </h2>
              <button type="button" onClick={() => setShowImportModal(false)} className="text-neutral-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Media File (.mp4, .webm, .mkv, .mp3, .m4a, .wav)
                </label>
                <input
                  type="file"
                  required
                  accept="video/*,audio/*,.mkv,.opus"
                  onChange={(e) => {
                    const f = e.target.files?.[0] || null;
                    setImportFile(f);
                    if (f) {
                      setImportTitle(f.name.replace(/\.[^.]+$/, ''));
                      setImportMediaType(f.type.startsWith('audio/') ? 'audio' : 'video');
                    }
                  }}
                  className="w-full text-xs text-neutral-700 dark:text-neutral-300"
                />
              </div>
              <div>
                <label className="block font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Title
                </label>
                <input
                  type="text"
                  required
                  value={importTitle}
                  onChange={(e) => setImportTitle(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-sm text-neutral-950 dark:text-neutral-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    Channel / Author
                  </label>
                  <input
                    type="text"
                    value={importChannel}
                    onChange={(e) => setImportChannel(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-xs text-neutral-950 dark:text-neutral-100"
                  />
                </div>
                <div>
                  <label className="block font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    Type
                  </label>
                  <select
                    value={importMediaType}
                    onChange={(e) => setImportMediaType(e.target.value as 'video' | 'audio')}
                    className="w-full px-3 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-xs text-neutral-950 dark:text-neutral-100"
                  >
                    <option value="video">Video</option>
                    <option value="audio">Audio</option>
                  </select>
                </div>
              </div>
              {playlists.length > 0 && (
                <div>
                  <label className="block font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    Add to Playlist (Optional)
                  </label>
                  <select
                    value={importPlaylistId}
                    onChange={(e) => setImportPlaylistId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-xs text-neutral-950 dark:text-neutral-100"
                  >
                    <option value="">None (Singles)</option>
                    {playlists.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                className="px-4 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={importing || !importFile}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-medium"
              >
                {importing ? 'Importing...' : 'Import Media'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
