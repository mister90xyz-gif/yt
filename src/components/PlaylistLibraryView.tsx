import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  FolderPlus,
  GripVertical,
  ListPlus,
  MoreVertical,
  Play,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DownloadJobRecord,
  PlaylistItemRecord,
  PlaylistRecord,
  PlaylistWithItems,
  VideoRecord,
} from '../../shared/types';
import { api } from '../services/api';
import { DEFAULT_PLAYLIST_COVER, formatDuration, formatViews, getVideoThumbnailSrc } from '../utils/format';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';

interface PlaylistLibraryViewProps {
  playlists: PlaylistRecord[];
  selectedPlaylistId: string | null;
  allVideos: VideoRecord[];
  jobs: DownloadJobRecord[];
  onSelectPlaylist: (id: string) => void;
  onRefresh: () => Promise<void>;
  onPlayPlaylist: (videos: VideoRecord[], startVideo: VideoRecord) => void;
  onNotify: (type: 'info' | 'success' | 'warning' | 'error', title: string, message?: string) => void;
}

export function PlaylistLibraryView({
  playlists,
  selectedPlaylistId,
  allVideos,
  jobs,
  onSelectPlaylist,
  onRefresh,
  onPlayPlaylist,
  onNotify,
}: PlaylistLibraryViewProps) {
  const [activePlaylist, setActivePlaylist] = useState<PlaylistWithItems | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const [draggedVideoId, setDraggedVideoId] = useState<string | null>(null);
  const [dragOverVideoId, setDragOverVideoId] = useState<string | null>(null);

  // Create / Rename modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCreator, setNewCreator] = useState('StudioTube User');
  const [newDesc, setNewDesc] = useState('');
  const [editingHeader, setEditingHeader] = useState(false);
  const [editName, setEditName] = useState('');
  const [editCreator, setEditCreator] = useState('');
  const [editDesc, setEditDesc] = useState('');

  // Add existing library videos modal
  const [showAddVideosModal, setShowAddVideosModal] = useState(false);
  const [addVideoSearch, setAddVideoSearch] = useState('');
  const [selectedAddIds, setSelectedAddIds] = useState<Set<string>>(new Set());

  // Multi-playlist assign/move modal
  const [playlistTransferModal, setPlaylistTransferModal] = useState<{
    mode: 'copy' | 'move';
    video: VideoRecord;
  } | null>(null);

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: PlaylistItemRecord;
    index: number;
  } | null>(null);

  const effectiveId = selectedPlaylistId || playlists[0]?.id || null;

  const loadDetail = async (id: string) => {
    setLoadingDetail(true);
    try {
      const detail = await api.getPlaylist(id);
      setActivePlaylist(detail);
      setEditName(detail.name);
      setEditCreator(detail.creator);
      setEditDesc(detail.description);
    } catch {
      setActivePlaylist(null);
    } finally {
      setLoadingDetail(false);
    }
  };

  useEffect(() => {
    if (effectiveId) {
      loadDetail(effectiveId);
    } else {
      setActivePlaylist(null);
    }
  }, [effectiveId, playlists.length]);

  const filteredItems = useMemo(() => {
    if (!activePlaylist) return [];
    const q = filterQuery.trim().toLowerCase();
    if (!q) return activePlaylist.items;
    return activePlaylist.items.filter(
      (it) =>
        it.video.title.toLowerCase().includes(q) ||
        it.video.channelName.toLowerCase().includes(q)
    );
  }, [activePlaylist, filterQuery]);

  const jobByVideoId = useMemo(() => {
    const map = new Map<string, DownloadJobRecord>();
    for (const j of jobs) {
      if (!map.has(j.videoId)) map.set(j.videoId, j);
    }
    return map;
  }, [jobs]);

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      const created = await api.createPlaylist({
        name: newName.trim(),
        creator: newCreator.trim() || 'StudioTube User',
        description: newDesc.trim(),
      });
      setNewName('');
      setNewDesc('');
      setShowCreateModal(false);
      await onRefresh();
      onSelectPlaylist(created.id);
      onNotify('success', 'Playlist Created', created.name);
    } catch (err) {
      onNotify('error', 'Create Failed', err instanceof Error ? err.message : 'Error');
    }
  };

  const handleSaveRename = async () => {
    if (!activePlaylist || !editName.trim()) return;
    try {
      const updated = await api.updatePlaylist(activePlaylist.id, {
        name: editName.trim(),
        creator: editCreator.trim(),
        description: editDesc,
      });
      setActivePlaylist(updated);
      setEditingHeader(false);
      await onRefresh();
      onNotify('success', 'Playlist Updated', updated.name);
    } catch (err) {
      onNotify('error', 'Update Failed', err instanceof Error ? err.message : 'Error');
    }
  };

  const handleDeletePlaylist = async () => {
    if (!activePlaylist) return;
    try {
      const deletedName = activePlaylist.name;
      await api.deletePlaylist(activePlaylist.id);
      setActivePlaylist(null);
      await onRefresh();
      onNotify('info', 'Playlist Deleted', `${deletedName} removed (local media files preserved).`);
    } catch (err) {
      onNotify('error', 'Delete Failed', err instanceof Error ? err.message : 'Error');
    }
  };

  const persistOrder = async (nextItems: PlaylistItemRecord[]) => {
    if (!activePlaylist) return;
    setActivePlaylist({ ...activePlaylist, items: nextItems });
    try {
      const updated = await api.reorderPlaylist(
        activePlaylist.id,
        nextItems.map((i) => i.videoId)
      );
      setActivePlaylist(updated);
    } catch (err) {
      onNotify('error', 'Reorder Failed', err instanceof Error ? err.message : 'Could not save order');
      loadDetail(activePlaylist.id);
    }
  };

  const handleMoveIndex = async (fromIdx: number, toIdx: number) => {
    if (!activePlaylist || toIdx < 0 || toIdx >= activePlaylist.items.length) return;
    const next = [...activePlaylist.items];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    await persistOrder(next);
  };

  const handleDropOnRow = async (targetVideoId: string) => {
    if (!activePlaylist || !draggedVideoId || draggedVideoId === targetVideoId) {
      setDraggedVideoId(null);
      setDragOverVideoId(null);
      return;
    }
    const items = [...activePlaylist.items];
    const fromIdx = items.findIndex((i) => i.videoId === draggedVideoId);
    const toIdx = items.findIndex((i) => i.videoId === targetVideoId);
    setDraggedVideoId(null);
    setDragOverVideoId(null);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = items.splice(fromIdx, 1);
    items.splice(toIdx, 0, moved);
    await persistOrder(items);
  };

  const handleDownloadAll = async () => {
    if (!activePlaylist) return;
    try {
      const res = await api.downloadPlaylistAll(activePlaylist.id);
      if (res.jobs.length === 0) {
        onNotify('info', 'Already Downloaded', res.message || 'All items in this playlist are saved locally.');
      } else {
        onNotify('success', 'Playlist Queued', `${res.jobs.length} download(s) added to queue.`);
      }
      await onRefresh();
    } catch (err) {
      onNotify('error', 'Queue Error', err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleDownloadSingle = async (video: VideoRecord, audioOnly = false) => {
    if (!activePlaylist) return;
    try {
      await api.enqueueDownloads([
        {
          videoId: video.id,
          playlistId: activePlaylist.id,
          audioOnly,
        },
      ]);
      onNotify('success', 'Queued Download', video.title);
      await onRefresh();
    } catch (err) {
      onNotify('error', 'Queue Error', err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleRemoveFromPlaylist = async (videoId: string) => {
    if (!activePlaylist) return;
    try {
      const res = await api.removeVideoFromPlaylist(activePlaylist.id, videoId);
      setActivePlaylist(res.playlist);
      await onRefresh();
      onNotify('info', 'Removed from Playlist', 'Original media file was preserved in your library.');
    } catch (err) {
      onNotify('error', 'Remove Failed', err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleAddSelectedVideos = async () => {
    if (!activePlaylist || selectedAddIds.size === 0) return;
    try {
      const res = await api.addVideosToPlaylist(activePlaylist.id, Array.from(selectedAddIds));
      setActivePlaylist(res.playlist);
      setSelectedAddIds(new Set());
      setShowAddVideosModal(false);
      await onRefresh();
      onNotify(
        'success',
        'Playlist Updated',
        `Added ${res.addedCount} video(s)${res.duplicateCount > 0 ? ` (${res.duplicateCount} duplicate skipped)` : ''}.`
      );
    } catch (err) {
      onNotify('error', 'Add Failed', err instanceof Error ? err.message : 'Error');
    }
  };

  const buildRowContextMenu = (item: PlaylistItemRecord, idx: number): ContextMenuItem[] => [
    {
      label: item.video.isDownloaded ? 'Play Media' : 'Preview Details',
      icon: <Play className="w-3.5 h-3.5" />,
      onClick: () =>
        onPlayPlaylist(
          activePlaylist ? activePlaylist.items.map((i) => i.video) : [item.video],
          item.video
        ),
    },
    {
      label: 'Download Video',
      icon: <Download className="w-3.5 h-3.5" />,
      onClick: () => handleDownloadSingle(item.video, false),
    },
    {
      label: 'Download Audio Only',
      icon: <Download className="w-3.5 h-3.5" />,
      onClick: () => handleDownloadSingle(item.video, true),
    },
    {
      label: 'Add to Another Playlist',
      icon: <ListPlus className="w-3.5 h-3.5" />,
      disabled: playlists.length < 2,
      onClick: () => setPlaylistTransferModal({ mode: 'copy', video: item.video }),
    },
    {
      label: 'Move to Playlist',
      icon: <ArrowRightLeft className="w-3.5 h-3.5" />,
      disabled: playlists.length < 2,
      onClick: () => setPlaylistTransferModal({ mode: 'move', video: item.video }),
    },
    {
      label: 'Move Up',
      icon: <ArrowUp className="w-3.5 h-3.5" />,
      disabled: idx === 0 || Boolean(filterQuery.trim()),
      onClick: () => handleMoveIndex(idx, idx - 1),
    },
    {
      label: 'Move Down',
      icon: <ArrowDown className="w-3.5 h-3.5" />,
      disabled: !activePlaylist || idx >= activePlaylist.items.length - 1 || Boolean(filterQuery.trim()),
      onClick: () => handleMoveIndex(idx, idx + 1),
    },
    {
      label: 'Remove from Playlist',
      icon: <Trash2 className="w-3.5 h-3.5" />,
      danger: true,
      onClick: () => handleRemoveFromPlaylist(item.videoId),
    },
  ];

  return (
    <div className="space-y-5">
      {/* Top Playlist Switcher Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 overflow-x-auto pb-1 max-w-full">
          {playlists.map((pl) => {
            const active = pl.id === effectiveId;
            return (
              <button
                key={pl.id}
                type="button"
                onClick={() => onSelectPlaylist(pl.id)}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 border ${
                  active
                    ? 'bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 border-neutral-950 dark:border-white'
                    : 'bg-white dark:bg-[#181818] text-neutral-700 dark:text-neutral-300 border-neutral-200 dark:border-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                }`}
              >
                {pl.name} <span className="font-mono tabular-nums opacity-70 ml-1">{pl.videoCount}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setShowCreateModal(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          New Playlist
        </button>
      </div>

      {/* Empty Playlists State */}
      {playlists.length === 0 ? (
        <div className="p-12 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818] text-center space-y-3">
          <FolderPlus className="w-8 h-8 text-neutral-400 mx-auto" />
          <h2 className="text-base font-semibold text-neutral-950 dark:text-neutral-100">
            No playlists in your library yet
          </h2>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">
            Create a custom playlist to organize downloaded videos, or paste a YouTube playlist link in the URL Downloader.
          </p>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium"
          >
            <Plus className="w-4 h-4" />
            Create First Playlist
          </button>
        </div>
      ) : activePlaylist ? (
        /* YouTube-Inspired Split-View: Pinned Cover Card Left + Vertical Track List Right */
        <div className="flex flex-col lg:flex-row items-start gap-6">
          {/* Left Pinned Cover Card */}
          <aside className="w-full lg:w-[340px] shrink-0 lg:sticky lg:top-6 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818] overflow-hidden">
            <div className="p-5 space-y-4">
              <div className="relative aspect-video rounded-xl overflow-hidden bg-neutral-200 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800">
                <img
                  src={
                    activePlaylist.coverThumbnail ||
                    (activePlaylist.items[0] ? getVideoThumbnailSrc(activePlaylist.items[0].video) : DEFAULT_PLAYLIST_COVER)
                  }
                  alt={activePlaylist.name}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>

              {editingHeader ? (
                <div className="space-y-2.5">
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Playlist name"
                    className="w-full px-3 py-2 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#101010] text-sm font-semibold text-neutral-950 dark:text-neutral-100"
                  />
                  <input
                    type="text"
                    value={editCreator}
                    onChange={(e) => setEditCreator(e.target.value)}
                    placeholder="Creator / Channel"
                    className="w-full px-3 py-1.5 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#101010] text-xs text-neutral-900 dark:text-neutral-100"
                  />
                  <textarea
                    rows={2}
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    placeholder="Description"
                    className="w-full px-3 py-1.5 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#101010] text-xs text-neutral-900 dark:text-neutral-100"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSaveRename}
                      className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-medium"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingHeader(false)}
                      className="px-3 py-1.5 rounded-lg border border-neutral-300 dark:border-neutral-700 text-xs text-neutral-600 dark:text-neutral-300"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h1 className="text-xl font-bold text-neutral-950 dark:text-neutral-100 leading-snug text-balance">
                      {activePlaylist.name}
                    </h1>
                    <button
                      type="button"
                      onClick={() => setEditingHeader(true)}
                      className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-200/70 dark:hover:bg-neutral-800 shrink-0"
                      title="Rename or edit playlist"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                  </div>

                  <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                    {activePlaylist.creator}
                  </p>

                  <p className="text-xs text-neutral-500 dark:text-neutral-400 font-mono tabular-nums">
                    {activePlaylist.videoCount} videos · {activePlaylist.downloadedCount} downloaded ·{' '}
                    {formatDuration(activePlaylist.totalDurationSeconds)}
                    {activePlaylist.totalViews ? ` · ${formatViews(activePlaylist.totalViews)}` : ''}
                  </p>

                  {activePlaylist.description && (
                    <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed line-clamp-4">
                      {activePlaylist.description}
                    </p>
                  )}
                </div>
              )}

              {/* Primary Play All / Download All Actions */}
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={activePlaylist.items.length === 0}
                  onClick={() =>
                    activePlaylist.items[0] &&
                    onPlayPlaylist(
                      activePlaylist.items.map((i) => i.video),
                      activePlaylist.items[0].video
                    )
                  }
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-neutral-950 dark:bg-white text-white dark:text-neutral-950 text-xs font-semibold hover:opacity-90 disabled:opacity-40 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Play All
                </button>
                <button
                  type="button"
                  disabled={activePlaylist.items.length === 0}
                  onClick={handleDownloadAll}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-40 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download All
                </button>
              </div>

              {/* Management Footer Actions */}
              <div className="pt-3 border-t border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddVideosModal(true)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white"
                >
                  <ListPlus className="w-3.5 h-3.5" />
                  Add from Library
                </button>
                <button
                  type="button"
                  onClick={handleDeletePlaylist}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 dark:text-red-400 hover:underline"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Playlist
                </button>
              </div>
            </div>
          </aside>

          {/* Right Vertical Track List */}
          <div className="flex-1 w-full min-w-0 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] overflow-hidden">
            <div className="px-4 py-3 border-b border-neutral-200 dark:border-neutral-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Filter playlist videos..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818] text-xs text-neutral-950 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-red-600"
                />
              </div>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Drag rows or use Alt+Up/Down to reorder permanently
              </p>
            </div>

            {loadingDetail ? (
              <div className="p-6 space-y-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-16 rounded-lg bg-neutral-100 dark:bg-neutral-900 animate-pulse" />
                ))}
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <p className="text-sm text-neutral-600 dark:text-neutral-400">
                  {activePlaylist.items.length === 0
                    ? 'This playlist has no videos yet.'
                    : 'No videos match your filter.'}
                </p>
                {activePlaylist.items.length === 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAddVideosModal(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Existing Videos
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
                {filteredItems.map((item, idx) => {
                  const job = jobByVideoId.get(item.videoId);
                  const isDragging = draggedVideoId === item.videoId;
                  const isDragOver = dragOverVideoId === item.videoId && draggedVideoId !== item.videoId;

                  return (
                    <div
                      key={item.itemId}
                      draggable={!filterQuery.trim()}
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (filterQuery.trim()) return;
                        if (e.altKey && e.key === 'ArrowUp') {
                          e.preventDefault();
                          handleMoveIndex(idx, idx - 1);
                        } else if (e.altKey && e.key === 'ArrowDown') {
                          e.preventDefault();
                          handleMoveIndex(idx, idx + 1);
                        }
                      }}
                      onDragStart={() => setDraggedVideoId(item.videoId)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (dragOverVideoId !== item.videoId) {
                          setDragOverVideoId(item.videoId);
                        }
                      }}
                      onDrop={() => handleDropOnRow(item.videoId)}
                      onDragEnd={() => {
                        setDraggedVideoId(null);
                        setDragOverVideoId(null);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setContextMenu({ x: e.clientX, y: e.clientY, item, index: idx });
                      }}
                      className={`px-4 py-3 flex items-center gap-3 transition-colors group focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600 ${
                        isDragging ? 'opacity-40' : ''
                      } ${isDragOver ? 'bg-red-50/60 dark:bg-red-950/20' : 'hover:bg-neutral-50 dark:hover:bg-[#1a1a1a]'}`}
                    >
                      {/* Drag Handle + Index */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        <GripVertical
                          className={`w-4 h-4 text-neutral-400 ${
                            filterQuery.trim() ? 'opacity-25 cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'
                          }`}
                        />
                        <span className="w-5 text-xs font-mono tabular-nums text-neutral-500 text-right">
                          {idx + 1}
                        </span>
                      </div>

                      {/* Thumbnail */}
                      <button
                        type="button"
                        onClick={() =>
                          onPlayPlaylist(
                            activePlaylist.items.map((i) => i.video),
                            item.video
                          )
                        }
                        className="relative w-28 sm:w-32 aspect-video rounded-lg overflow-hidden bg-neutral-200 dark:bg-neutral-800 shrink-0 text-left"
                      >
                        <img
                          src={getVideoThumbnailSrc(item.video)}
                          alt={item.video.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                        {item.video.durationSeconds > 0 && (
                          <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/85 text-[10px] font-mono tabular-nums text-white">
                            {formatDuration(item.video.durationSeconds)}
                          </span>
                        )}
                      </button>

                      {/* Title & Metadata */}
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() =>
                            onPlayPlaylist(
                              activePlaylist.items.map((i) => i.video),
                              item.video
                            )
                          }
                          className="text-sm font-medium text-neutral-950 dark:text-neutral-100 hover:underline text-left line-clamp-1"
                        >
                          {item.video.title}
                        </button>
                        <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 truncate">
                          {item.video.channelName || 'Unknown'}
                          {item.video.viewCount > 0 ? ` · ${formatViews(item.video.viewCount)}` : ''}
                        </p>

                        {/* Download Status */}
                        <div className="mt-1 flex items-center gap-2 text-xs">
                          {item.video.isDownloaded ? (
                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Downloaded
                            </span>
                          ) : job && (job.status === 'downloading' || job.status === 'queued') ? (
                            <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-mono tabular-nums">
                              <Clock className="w-3.5 h-3.5" />
                              {job.status === 'downloading' ? `Downloading ${job.progress.toFixed(0)}%` : 'Queued'}
                            </span>
                          ) : (
                            <span className="text-neutral-400 dark:text-neutral-500">Not downloaded</span>
                          )}
                        </div>
                      </div>

                      {/* Row Action Controls */}
                      <div className="flex items-center gap-1 shrink-0">
                        {!filterQuery.trim() && (
                          <div className="hidden sm:flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => handleMoveIndex(idx, idx - 1)}
                              className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-200/70 dark:hover:bg-neutral-800 disabled:opacity-25"
                              title="Move Up"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx >= activePlaylist.items.length - 1}
                              onClick={() => handleMoveIndex(idx, idx + 1)}
                              className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-200/70 dark:hover:bg-neutral-800 disabled:opacity-25"
                              title="Move Down"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}

                        {!item.video.isDownloaded && (
                          <button
                            type="button"
                            onClick={() => handleDownloadSingle(item.video, false)}
                            className="p-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                            title="Download video"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            setContextMenu({
                              x: rect.right - 210,
                              y: rect.bottom + 6,
                              item,
                              index: idx,
                            });
                          }}
                          className="p-2 rounded-lg text-neutral-500 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800"
                          title="More options"
                        >
                          <MoreVertical className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* Context Menu */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={buildRowContextMenu(contextMenu.item, contextMenu.index)}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* Create Playlist Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleCreatePlaylist}
            className="w-full max-w-md rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#161616] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-neutral-950 dark:text-neutral-100">
                Create Custom Playlist
              </h2>
              <button type="button" onClick={() => setShowCreateModal(false)} className="text-neutral-400 hover:text-neutral-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Playlist Name
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g., Blender Reference Tutorials"
                  className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-sm text-neutral-950 dark:text-neutral-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Creator / Curator
                </label>
                <input
                  type="text"
                  value={newCreator}
                  onChange={(e) => setNewCreator(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-sm text-neutral-950 dark:text-neutral-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Optional notes about this playlist"
                  className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-sm text-neutral-950 dark:text-neutral-100"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
              >
                Create Playlist
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Existing Videos Modal */}
      {showAddVideosModal && activePlaylist && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#161616] overflow-hidden shadow-2xl">
            <div className="px-5 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-950 dark:text-neutral-100">
                Add Videos to “{activePlaylist.name}”
              </h2>
              <button type="button" onClick={() => setShowAddVideosModal(false)} className="text-neutral-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 border-b border-neutral-200 dark:border-neutral-800">
              <input
                type="text"
                value={addVideoSearch}
                onChange={(e) => setAddVideoSearch(e.target.value)}
                placeholder="Search library videos..."
                className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-xs text-neutral-950 dark:text-neutral-100"
              />
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-neutral-200 dark:divide-neutral-800">
              {allVideos
                .filter((v) => v.title.toLowerCase().includes(addVideoSearch.toLowerCase()))
                .map((v) => {
                  const alreadyIn = activePlaylist.items.some((i) => i.videoId === v.id);
                  const checked = selectedAddIds.has(v.id);
                  return (
                    <button
                      key={v.id}
                      type="button"
                      disabled={alreadyIn}
                      onClick={() => {
                        setSelectedAddIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(v.id)) next.delete(v.id);
                          else next.add(v.id);
                          return next;
                        });
                      }}
                      className="w-full px-5 py-2.5 flex items-center gap-3 text-left hover:bg-neutral-50 dark:hover:bg-neutral-900 disabled:opacity-45"
                    >
                      <span className="w-4 h-4 rounded border border-neutral-300 dark:border-neutral-700 flex items-center justify-center shrink-0">
                        {(checked || alreadyIn) && <Check className="w-3 h-3 text-red-600" />}
                      </span>
                      <img
                        src={getVideoThumbnailSrc(v)}
                        alt={v.title}
                        referrerPolicy="no-referrer"
                        className="w-16 aspect-video rounded object-cover shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium text-neutral-900 dark:text-neutral-100 truncate">
                          {v.title}
                        </p>
                        <p className="text-[11px] text-neutral-500 truncate">
                          {alreadyIn ? 'Already in playlist' : v.channelName}
                        </p>
                      </div>
                    </button>
                  );
                })}
              {allVideos.length === 0 && (
                <p className="p-6 text-center text-xs text-neutral-500">
                  No videos in your library yet. Inspect a YouTube URL or import a local file first.
                </p>
              )}
            </div>
            <div className="px-5 py-3.5 border-t border-neutral-200 dark:border-neutral-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddVideosModal(false)}
                className="px-4 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={selectedAddIds.size === 0}
                onClick={handleAddSelectedVideos}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-xs font-medium"
              >
                Add {selectedAddIds.size} Video(s)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Copy / Move to Another Playlist Modal */}
      {playlistTransferModal && activePlaylist && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#161616] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-950 dark:text-neutral-100">
                {playlistTransferModal.mode === 'move' ? 'Move to Playlist' : 'Add to Another Playlist'}
              </h2>
              <button type="button" onClick={() => setPlaylistTransferModal(null)} className="text-neutral-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
              {playlistTransferModal.video.title}
            </p>
            <div className="space-y-1.5 max-h-64 overflow-y-auto">
              {playlists
                .filter((p) => p.id !== activePlaylist.id)
                .map((target) => (
                  <button
                    key={target.id}
                    type="button"
                    onClick={async () => {
                      try {
                        if (playlistTransferModal.mode === 'move') {
                          await api.moveVideoBetweenPlaylists(
                            activePlaylist.id,
                            target.id,
                            playlistTransferModal.video.id
                          );
                          onNotify('success', 'Moved to Playlist', target.name);
                        } else {
                          const res = await api.addVideosToPlaylist(target.id, [
                            playlistTransferModal.video.id,
                          ]);
                          if (res.duplicateCount > 0) {
                            onNotify('info', 'Already in Playlist', `${target.name} already contains this video.`);
                          } else {
                            onNotify('success', 'Added to Playlist', target.name);
                          }
                        }
                        setPlaylistTransferModal(null);
                        await loadDetail(activePlaylist.id);
                        await onRefresh();
                      } catch (err) {
                        onNotify('error', 'Action Failed', err instanceof Error ? err.message : 'Error');
                      }
                    }}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 hover:bg-neutral-50 dark:hover:bg-neutral-900 flex items-center justify-between text-left"
                  >
                    <span className="text-xs font-medium text-neutral-900 dark:text-neutral-100 truncate">
                      {target.name}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-neutral-500">
                      {target.videoCount} videos
                    </span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
