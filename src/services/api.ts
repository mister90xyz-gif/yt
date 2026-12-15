import type {
  AppSettings,
  DashboardSummary,
  DownloadJobRecord,
  InspectedUrlResult,
  PlaylistRecord,
  PlaylistWithItems,
  VideoRecord,
} from '../../shared/types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export interface VideoWithPlaylists extends VideoRecord {
  playlistIds: string[];
}

export const api = {
  getDashboard: () => requestJson<DashboardSummary>('/api/dashboard'),

  inspectUrls: (urls: string[]) =>
    requestJson<{ results: InspectedUrlResult[]; errors: Array<{ url: string; error: string }> }>(
      '/api/metadata/inspect',
      {
        method: 'POST',
        body: JSON.stringify({ urls }),
      }
    ),

  listVideos: (downloadedOnly = false) =>
    requestJson<VideoWithPlaylists[]>(`/api/videos${downloadedOnly ? '?downloaded=true' : ''}`),

  importLocalFile: async (
    file: File,
    meta: { title: string; channelName: string; mediaType: 'video' | 'audio'; playlistId?: string | null }
  ): Promise<VideoRecord> => {
    const res = await fetch('/api/videos/import-local', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
        'X-Title': encodeURIComponent(meta.title || file.name),
        'X-Channel': encodeURIComponent(meta.channelName || 'Local Library'),
        'X-Media-Type': meta.mediaType,
        ...(meta.playlistId ? { 'X-Playlist-Id': meta.playlistId } : {}),
      },
      body: file,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : 'Upload failed');
    }
    return data as unknown as VideoRecord;
  },

  deleteVideo: (id: string, deleteRecord = false) =>
    requestJson<{ deleted: boolean }>(`/api/videos/${encodeURIComponent(id)}?deleteRecord=${deleteRecord}`, {
      method: 'DELETE',
    }),

  listPlaylists: () => requestJson<PlaylistRecord[]>('/api/playlists'),

  getPlaylist: (id: string) => requestJson<PlaylistWithItems>(`/api/playlists/${encodeURIComponent(id)}`),

  createPlaylist: (payload: {
    name: string;
    description?: string;
    creator?: string;
    sourceUrl?: string | null;
    youtubePlaylistId?: string | null;
    coverThumbnail?: string | null;
    totalViews?: number | null;
    videoIds?: string[];
  }) =>
    requestJson<PlaylistWithItems>('/api/playlists', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updatePlaylist: (
    id: string,
    payload: { name?: string; description?: string; creator?: string; coverThumbnail?: string | null }
  ) =>
    requestJson<PlaylistWithItems>(`/api/playlists/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deletePlaylist: (id: string) =>
    requestJson<{ deleted: boolean }>(`/api/playlists/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  addVideosToPlaylist: (playlistId: string, videoIds: string[]) =>
    requestJson<{ addedCount: number; duplicateCount: number; playlist: PlaylistWithItems }>(
      `/api/playlists/${encodeURIComponent(playlistId)}/items`,
      {
        method: 'POST',
        body: JSON.stringify({ videoIds }),
      }
    ),

  removeVideoFromPlaylist: (playlistId: string, videoId: string) =>
    requestJson<{ playlist: PlaylistWithItems }>(
      `/api/playlists/${encodeURIComponent(playlistId)}/items/${encodeURIComponent(videoId)}`,
      {
        method: 'DELETE',
      }
    ),

  moveVideoBetweenPlaylists: (fromPlaylistId: string, toPlaylistId: string, videoId: string) =>
    requestJson<{ moved: boolean; duplicateInTarget: boolean }>(
      `/api/playlists/${encodeURIComponent(fromPlaylistId)}/move-item`,
      {
        method: 'POST',
        body: JSON.stringify({ toPlaylistId, videoId }),
      }
    ),

  reorderPlaylist: (playlistId: string, orderedVideoIds: string[]) =>
    requestJson<PlaylistWithItems>(`/api/playlists/${encodeURIComponent(playlistId)}/reorder`, {
      method: 'PUT',
      body: JSON.stringify({ orderedVideoIds }),
    }),

  downloadPlaylistAll: (
    playlistId: string,
    options?: { includeDownloaded?: boolean; quality?: string; format?: string; audioOnly?: boolean }
  ) =>
    requestJson<{ jobs: DownloadJobRecord[]; message?: string }>(
      `/api/playlists/${encodeURIComponent(playlistId)}/download-all`,
      {
        method: 'POST',
        body: JSON.stringify(options || {}),
      }
    ),

  listQueue: () => requestJson<DownloadJobRecord[]>('/api/queue'),

  enqueueDownloads: (
    items: Array<{
      videoId: string;
      playlistId?: string | null;
      quality?: string;
      format?: string;
      audioOnly?: boolean;
    }>
  ) =>
    requestJson<{ jobs: DownloadJobRecord[] }>('/api/queue', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),

  pauseJob: (id: string) =>
    requestJson<DownloadJobRecord>(`/api/queue/${encodeURIComponent(id)}/pause`, { method: 'POST' }),

  resumeJob: (id: string) =>
    requestJson<DownloadJobRecord>(`/api/queue/${encodeURIComponent(id)}/resume`, { method: 'POST' }),

  retryJob: (id: string) =>
    requestJson<DownloadJobRecord>(`/api/queue/${encodeURIComponent(id)}/retry`, { method: 'POST' }),

  cancelJob: (id: string) =>
    requestJson<DownloadJobRecord>(`/api/queue/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),

  deleteJob: (id: string) =>
    requestJson<{ deleted: boolean }>(`/api/queue/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  clearHistory: () => requestJson<{ cleared: boolean }>('/api/history', { method: 'DELETE' }),

  getSettings: () => requestJson<AppSettings>('/api/settings'),

  updateSettings: (payload: Partial<AppSettings>) =>
    requestJson<AppSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  uploadCookies: (content: string) =>
    requestJson<AppSettings>('/api/settings/cookies', {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  clearCookies: () => requestJson<AppSettings>('/api/settings/cookies', { method: 'DELETE' }),
};
