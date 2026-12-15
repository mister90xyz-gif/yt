export type DownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'canceled';

export type MediaType = 'video' | 'audio';

export type NavSection =
  | 'dashboard'
  | 'downloader'
  | 'playlists'
  | 'queue'
  | 'history'
  | 'library'
  | 'settings';

export interface VideoFormat {
  formatId: string;
  ext: string;
  resolution: string;
  height: number | null;
  fps: number | null;
  vcodec: string | null;
  acodec: string | null;
  filesize: number | null;
  tbr: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  label: string;
}

export interface VideoRecord {
  id: string;
  youtubeId: string;
  url: string;
  title: string;
  description: string;
  channelName: string;
  channelUrl: string;
  channelAvatar: string;
  durationSeconds: number;
  uploadDate: string;
  viewCount: number;
  tags: string[];
  categories: string[];
  thumbnailUrl: string;
  localThumbnailPath: string | null;
  localMediaPath: string | null;
  localDescriptionPath: string | null;
  localMetadataPath: string | null;
  mediaType: MediaType;
  formatLabel: string | null;
  fileSizeBytes: number;
  isDownloaded: boolean;
  formats: VideoFormat[];
  createdAt: string;
  updatedAt: string;
}

export interface InspectedPlaylistSummary {
  youtubePlaylistId: string;
  url: string;
  title: string;
  channelName: string;
  channelUrl: string;
  description: string;
  thumbnailUrl: string;
  videoCount: number;
  viewCount: number | null;
  entries: VideoRecord[];
}

export interface InspectedUrlResult {
  kind: 'video' | 'playlist';
  video?: VideoRecord;
  playlist?: InspectedPlaylistSummary;
  authNotice?: string | null;
  sourceEngine: 'yt-dlp' | 'public-fallback';
}

export interface PlaylistRecord {
  id: string;
  name: string;
  description: string;
  creator: string;
  sourceUrl: string | null;
  youtubePlaylistId: string | null;
  coverThumbnail: string | null;
  totalViews: number | null;
  videoCount: number;
  downloadedCount: number;
  totalDurationSeconds: number;
  createdAt: string;
  updatedAt: string;
}

export interface PlaylistItemRecord {
  itemId: string;
  playlistId: string;
  videoId: string;
  position: number;
  addedAt: string;
  video: VideoRecord;
}

export interface PlaylistWithItems extends PlaylistRecord {
  items: PlaylistItemRecord[];
}

export interface DownloadJobRecord {
  id: string;
  videoId: string;
  playlistId: string | null;
  playlistName: string | null;
  url: string;
  title: string;
  channelName: string;
  thumbnailUrl: string;
  durationSeconds: number;
  quality: string;
  format: string;
  audioOnly: boolean;
  status: DownloadStatus;
  progress: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  downloadedBytes: number;
  totalBytes: number;
  retryCount: number;
  errorMessage: string | null;
  outputPath: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface AppSettings {
  maxConcurrentDownloads: number;
  defaultQuality: string;
  defaultVideoFormat: string;
  defaultAudioFormat: string;
  audioOnlyDefault: boolean;
  outputDirectory: string;
  filenameTemplate: string;
  rateLimitKbps: number;
  requestDelaySeconds: number;
  maxRetries: number;
  theme: 'light' | 'dark';
  hasCookiesFile: boolean;
  cookiesUpdatedAt: string | null;
}

export interface FolderUsageSummary {
  rootPath: string;
  videosCount: number;
  audioCount: number;
  thumbnailsCount: number;
  descriptionsCount: number;
  metadataCount: number;
  playlistsCount: number;
  totalBytes: number;
}

export interface DashboardSummary {
  totalVideos: number;
  downloadedVideos: number;
  totalPlaylists: number;
  activeDownloads: number;
  queuedDownloads: number;
  pausedDownloads: number;
  failedDownloads: number;
  completedDownloads: number;
  storage: FolderUsageSummary;
}

export interface ToastNotification {
  id: string;
  type: 'info' | 'success' | 'warning' | 'error';
  title: string;
  message?: string;
}
