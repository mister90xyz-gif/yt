import React, { useEffect } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileJson,
  FileText,
  Music,
  X,
} from 'lucide-react';
import type { VideoRecord } from '../../shared/types';
import { formatBytes, formatDuration, formatViews, getVideoThumbnailSrc } from '../utils/format';

interface MediaPlayerModalProps {
  video: VideoRecord;
  playlistQueue?: VideoRecord[];
  onSelectVideo?: (video: VideoRecord) => void;
  onClose: () => void;
  onDownload?: (video: VideoRecord) => void;
}

export function MediaPlayerModal({
  video,
  playlistQueue,
  onSelectVideo,
  onClose,
  onDownload,
}: MediaPlayerModalProps) {
  const currentIdx = playlistQueue ? playlistQueue.findIndex((v) => v.id === video.id) : -1;
  const hasPrev = currentIdx > 0;
  const hasNext = playlistQueue ? currentIdx >= 0 && currentIdx < playlistQueue.length - 1 : false;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const mediaUrl = video.isDownloaded ? `/api/media/${encodeURIComponent(video.id)}` : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 md:p-8">
      <div className="w-full max-w-5xl max-h-[92vh] flex flex-col rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-neutral-950 dark:text-neutral-100 truncate">
              {video.title}
            </h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate mt-0.5">
              {video.channelName || 'Unknown Channel'} · {formatDuration(video.durationSeconds)} ·{' '}
              {formatViews(video.viewCount)}
              {video.fileSizeBytes > 0 ? ` · ${formatBytes(video.fileSizeBytes)}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {playlistQueue && playlistQueue.length > 1 && onSelectVideo && (
              <div className="flex items-center gap-1 mr-2">
                <button
                  type="button"
                  disabled={!hasPrev}
                  onClick={() => hasPrev && onSelectVideo(playlistQueue[currentIdx - 1])}
                  className="p-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300 disabled:opacity-35 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  title="Previous video"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-xs font-mono tabular-nums text-neutral-500 px-1.5">
                  {currentIdx + 1}/{playlistQueue.length}
                </span>
                <button
                  type="button"
                  disabled={!hasNext}
                  onClick={() => hasNext && onSelectVideo(playlistQueue[currentIdx + 1])}
                  className="p-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300 disabled:opacity-35 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  title="Next video"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800"
              aria-label="Close player"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-3">
          <div className="lg:col-span-2 bg-black flex flex-col justify-center min-h-[300px]">
            {mediaUrl ? (
              video.mediaType === 'audio' ? (
                <div className="p-8 flex flex-col items-center justify-center gap-6 bg-neutral-950 h-full">
                  <div className="w-48 aspect-video rounded-xl overflow-hidden border border-neutral-800 relative">
                    <img
                      src={getVideoThumbnailSrc(video)}
                      alt={video.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-black/30 flex items-center justify-center">
                      <Music className="w-8 h-8 text-white" />
                    </div>
                  </div>
                  <audio
                    key={video.id}
                    src={mediaUrl}
                    controls
                    autoPlay
                    onEnded={() => {
                      if (hasNext && playlistQueue && onSelectVideo) {
                        onSelectVideo(playlistQueue[currentIdx + 1]);
                      }
                    }}
                    className="w-full max-w-md"
                  />
                </div>
              ) : (
                <video
                  key={video.id}
                  src={mediaUrl}
                  poster={getVideoThumbnailSrc(video)}
                  controls
                  autoPlay
                  onEnded={() => {
                    if (hasNext && playlistQueue && onSelectVideo) {
                      onSelectVideo(playlistQueue[currentIdx + 1]);
                    }
                  }}
                  className="w-full max-h-[540px] object-contain bg-black"
                />
              )
            ) : (
              <div className="relative w-full aspect-video bg-neutral-950 flex items-center justify-center">
                <img
                  src={getVideoThumbnailSrc(video)}
                  alt={video.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover opacity-40"
                />
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center bg-black/45">
                  <p className="text-sm font-medium text-white">
                    This item has not been downloaded to local storage yet.
                  </p>
                  {onDownload && (
                    <button
                      type="button"
                      onClick={() => onDownload(video)}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium whitespace-nowrap"
                    >
                      <Download className="w-4 h-4" />
                      Download Now
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="p-5 border-t lg:border-t-0 lg:border-l border-neutral-200 dark:border-neutral-800 space-y-4 overflow-y-auto max-h-[540px]">
            <div>
              <h3 className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                Metadata & Export Files
              </h3>
              <div className="mt-2 flex flex-wrap gap-2">
                {video.localDescriptionPath && (
                  <a
                    href={`/api/videos/${encodeURIComponent(video.id)}/sidecar/description`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Description .TXT
                  </a>
                )}
                {video.localMetadataPath && (
                  <a
                    href={`/api/videos/${encodeURIComponent(video.id)}/sidecar/metadata`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
                  >
                    <FileJson className="w-3.5 h-3.5" />
                    Metadata .JSON
                  </a>
                )}
                {video.url.startsWith('https://') && !video.youtubeId.startsWith('local_') && (
                  <a
                    href={video.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    YouTube Source
                  </a>
                )}
              </div>
            </div>

            {video.tags.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                  Tags
                </h3>
                <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-300 leading-relaxed">
                  {video.tags.slice(0, 12).join(' · ')}
                </p>
              </div>
            )}

            <div>
              <h3 className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                Description
              </h3>
              <p className="mt-1.5 text-xs text-neutral-700 dark:text-neutral-300 whitespace-pre-wrap leading-relaxed">
                {video.description || 'No description stored for this video.'}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
