import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  ListPlus,
  Loader2,
  Music,
  Search,
  Square,
  Video,
} from 'lucide-react';
import type {
  AppSettings,
  InspectedUrlResult,
  PlaylistRecord,
  VideoRecord,
} from '../../shared/types';
import { api } from '../services/api';
import { formatDuration, formatViews, getVideoThumbnailSrc } from '../utils/format';

interface DownloaderViewProps {
  settings: AppSettings;
  playlists: PlaylistRecord[];
  initialUrl?: string | null;
  onClearInitialUrl: () => void;
  onEnqueued: (count: number) => void;
  onPlaylistImported: (playlistId: string) => void;
  onNotify: (type: 'info' | 'success' | 'warning' | 'error', title: string, message?: string) => void;
}

export function DownloaderView({
  settings,
  playlists,
  initialUrl,
  onClearInitialUrl,
  onEnqueued,
  onPlaylistImported,
  onNotify,
}: DownloaderViewProps) {
  const [urlsInput, setUrlsInput] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [results, setResults] = useState<InspectedUrlResult[]>([]);
  const [expandedDesc, setExpandedDesc] = useState<Record<string, boolean>>({});
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string>('');
  const [qualityOverride, setQualityOverride] = useState<Record<string, string>>({});
  const [formatOverride, setFormatOverride] = useState<Record<string, string>>({});
  const [audioOnlyMap, setAudioOnlyMap] = useState<Record<string, boolean>>({});
  const [playlistCheckedIds, setPlaylistCheckedIds] = useState<Record<string, Set<string>>>({});
  const [submitting, setSubmitting] = useState(false);

  const runInspection = async (rawText: string) => {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      setErrorMsg('Paste one or more YouTube video or playlist URLs first.');
      return;
    }

    setInspecting(true);
    setErrorMsg(null);
    try {
      const resp = await api.inspectUrls(lines);
      setResults(resp.results);
      if (resp.errors.length > 0) {
        setErrorMsg(resp.errors.map((e) => `${e.url}: ${e.error}`).join('\n'));
      }

      const checkedInit: Record<string, Set<string>> = {};
      resp.results.forEach((r, idx) => {
        if (r.kind === 'playlist' && r.playlist) {
          checkedInit[String(idx)] = new Set(r.playlist.entries.map((v) => v.id));
        }
      });
      setPlaylistCheckedIds(checkedInit);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to inspect URLs.');
    } finally {
      setInspecting(false);
    }
  };

  useEffect(() => {
    if (initialUrl) {
      setUrlsInput(initialUrl);
      runInspection(initialUrl);
      onClearInitialUrl();
    }
  }, [initialUrl]);

  const handleQueueSingleVideo = async (video: VideoRecord) => {
    setSubmitting(true);
    try {
      const isAudio = audioOnlyMap[video.id] ?? settings.audioOnlyDefault;
      const quality = qualityOverride[video.id] || (isAudio ? 'Audio Only' : settings.defaultQuality);
      const format = formatOverride[video.id] || (isAudio ? settings.defaultAudioFormat : settings.defaultVideoFormat);

      if (selectedPlaylistId) {
        await api.addVideosToPlaylist(selectedPlaylistId, [video.id]);
      }

      const res = await api.enqueueDownloads([
        {
          videoId: video.id,
          playlistId: selectedPlaylistId || null,
          quality,
          format,
          audioOnly: isAudio,
        },
      ]);
      onNotify('success', 'Added to Download Queue', video.title);
      onEnqueued(res.jobs.length);
    } catch (err) {
      onNotify('error', 'Queue Error', err instanceof Error ? err.message : 'Could not queue download.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQueueAllVideos = async () => {
    const videoItems = results
      .filter((r) => r.kind === 'video' && r.video)
      .map((r) => r.video!);
    if (videoItems.length === 0) return;

    setSubmitting(true);
    try {
      if (selectedPlaylistId) {
        await api.addVideosToPlaylist(
          selectedPlaylistId,
          videoItems.map((v) => v.id)
        );
      }

      const items = videoItems.map((v) => {
        const isAudio = audioOnlyMap[v.id] ?? settings.audioOnlyDefault;
        return {
          videoId: v.id,
          playlistId: selectedPlaylistId || null,
          quality: qualityOverride[v.id] || (isAudio ? 'Audio Only' : settings.defaultQuality),
          format: formatOverride[v.id] || (isAudio ? settings.defaultAudioFormat : settings.defaultVideoFormat),
          audioOnly: isAudio,
        };
      });
      const res = await api.enqueueDownloads(items);
      onNotify('success', 'Batch Queued', `${res.jobs.length} video(s) added to download queue.`);
      onEnqueued(res.jobs.length);
    } catch (err) {
      onNotify('error', 'Batch Queue Failed', err instanceof Error ? err.message : 'Failed to enqueue');
    } finally {
      setSubmitting(false);
    }
  };

  const handleImportPlaylist = async (idxKey: string, result: InspectedUrlResult, startDownload: boolean) => {
    if (!result.playlist) return;
    const pl = result.playlist;
    const selectedSet = playlistCheckedIds[idxKey] || new Set(pl.entries.map((e) => e.id));
    const chosenVideos = pl.entries.filter((e) => selectedSet.has(e.id));
    if (chosenVideos.length === 0) {
      onNotify('warning', 'No Videos Selected', 'Select at least one video from the playlist.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await api.createPlaylist({
        name: pl.title,
        description: pl.description,
        creator: pl.channelName,
        sourceUrl: pl.url,
        youtubePlaylistId: pl.youtubePlaylistId,
        coverThumbnail: pl.thumbnailUrl,
        totalViews: pl.viewCount,
        videoIds: chosenVideos.map((v) => v.id),
      });

      if (startDownload) {
        const isAudio = audioOnlyMap[idxKey] ?? settings.audioOnlyDefault;
        const quality = qualityOverride[idxKey] || (isAudio ? 'Audio Only' : settings.defaultQuality);
        const format = formatOverride[idxKey] || (isAudio ? settings.defaultAudioFormat : settings.defaultVideoFormat);
        const res = await api.enqueueDownloads(
          chosenVideos.map((v) => ({
            videoId: v.id,
            playlistId: created.id,
            quality,
            format,
            audioOnly: isAudio,
          }))
        );
        onNotify(
          'success',
          'Playlist Imported & Queued',
          `${created.name} (${res.jobs.length} downloads started)`
        );
        onEnqueued(res.jobs.length);
      } else {
        onNotify('success', 'Playlist Saved to Library', `${created.name} (${chosenVideos.length} videos)`);
        onPlaylistImported(created.id);
      }
    } catch (err) {
      onNotify('error', 'Playlist Import Failed', err instanceof Error ? err.message : 'Error importing playlist');
    } finally {
      setSubmitting(false);
    }
  };

  const singleVideosCount = results.filter((r) => r.kind === 'video').length;

  return (
    <div className="space-y-6">
      {/* URL Input Card */}
      <div className="p-5 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-semibold text-neutral-950 dark:text-neutral-100">
              URL Inspector & Downloader
            </h1>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              Paste one YouTube URL or multiple links (one per line) to inspect metadata and formats before downloading.
            </p>
          </div>
          {playlists.length > 0 && (
            <div className="flex items-center gap-2 shrink-0">
              <label htmlFor="target-playlist" className="text-xs text-neutral-500 dark:text-neutral-400 whitespace-nowrap">
                Assign to Playlist:
              </label>
              <select
                id="target-playlist"
                value={selectedPlaylistId}
                onChange={(e) => setSelectedPlaylistId(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] text-xs text-neutral-900 dark:text-neutral-100"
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

        <textarea
          rows={3}
          value={urlsInput}
          onChange={(e) => setUrlsInput(e.target.value)}
          placeholder={`https://www.youtube.com/watch?v=aqz-KE-bpKQ\nhttps://www.youtube.com/playlist?list=PL6B3937A5D230E335`}
          className="w-full px-4 py-3 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#101010] text-sm font-mono text-neutral-950 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-red-600"
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={inspecting}
              onClick={() => runInspection(urlsInput)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-sm font-medium transition-colors whitespace-nowrap"
            >
              {inspecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
              {inspecting ? 'Inspecting Metadata...' : 'Inspect & Preview'}
            </button>
            {results.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setResults([]);
                  setUrlsInput('');
                  setErrorMsg(null);
                }}
                className="px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                Clear
              </button>
            )}
          </div>

          {singleVideosCount > 1 && (
            <button
              type="button"
              disabled={submitting}
              onClick={handleQueueAllVideos}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 text-xs font-medium hover:opacity-90 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Download All {singleVideosCount} Videos
            </button>
          )}
        </div>

        {errorMsg && (
          <div className="flex items-start gap-2.5 p-3.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300 whitespace-pre-wrap">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      {/* Inspection Skeleton */}
      {inspecting && results.length === 0 && (
        <div className="space-y-4">
          {[1, 2].map((n) => (
            <div
              key={n}
              className="h-44 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-100 dark:bg-neutral-900 animate-pulse"
            />
          ))}
        </div>
      )}

      {/* Pre-Download Preview Results */}
      {results.map((result, idx) => {
        const idxKey = String(idx);
        if (result.kind === 'video' && result.video) {
          const v = result.video;
          const isAudio = audioOnlyMap[v.id] ?? settings.audioOnlyDefault;
          const selectedQuality = qualityOverride[v.id] || (isAudio ? 'Audio Only' : settings.defaultQuality);
          const selectedFormat = formatOverride[v.id] || (isAudio ? settings.defaultAudioFormat : settings.defaultVideoFormat);
          const isExpanded = Boolean(expandedDesc[v.id]);

          return (
            <div
              key={`${v.id}-${idx}`}
              className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] overflow-hidden"
            >
              {result.authNotice && (
                <div className="px-5 py-2.5 border-b border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{result.authNotice}</span>
                </div>
              )}

              <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Left High-Res Thumbnail */}
                <div className="lg:col-span-5 space-y-2.5">
                  <div className="relative aspect-video rounded-xl overflow-hidden bg-neutral-200 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800">
                    <img
                      src={getVideoThumbnailSrc(v)}
                      alt={v.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    {v.durationSeconds > 0 && (
                      <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/85 text-xs font-mono tabular-nums text-white">
                        {formatDuration(v.durationSeconds)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                    <a
                      href={v.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 hover:text-neutral-900 dark:hover:text-neutral-200 truncate"
                    >
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate font-mono">{v.url}</span>
                    </a>
                  </div>
                </div>

                {/* Right Metadata & Download Controls */}
                <div className="lg:col-span-7 flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <h2 className="text-lg font-semibold text-neutral-950 dark:text-neutral-100 leading-snug">
                      {v.title}
                    </h2>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400">
                      {v.channelAvatar && (
                        <img
                          src={v.channelAvatar}
                          alt={v.channelName}
                          referrerPolicy="no-referrer"
                          className="w-5 h-5 rounded-full object-cover"
                        />
                      )}
                      <span className="font-medium text-neutral-900 dark:text-neutral-200">
                        {v.channelName || 'Unknown Channel'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatViews(v.viewCount)}</span>
                      {v.uploadDate && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{v.uploadDate}</span>
                        </>
                      )}
                      {v.categories.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{v.categories.join(', ')}</span>
                        </>
                      )}
                    </div>

                    {v.tags.length > 0 && (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                        Tags: {v.tags.slice(0, 8).join(' · ')}
                      </p>
                    )}

                    <div className="pt-1">
                      <p
                        className={`text-xs text-neutral-700 dark:text-neutral-300 whitespace-pre-wrap leading-relaxed ${
                          isExpanded ? '' : 'line-clamp-3'
                        }`}
                      >
                        {v.description || 'No description available.'}
                      </p>
                      {v.description && v.description.length > 160 && (
                        <button
                          type="button"
                          onClick={() => setExpandedDesc((prev) => ({ ...prev, [v.id]: !isExpanded }))}
                          className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white"
                        >
                          {isExpanded ? (
                            <>
                              Show less <ChevronUp className="w-3.5 h-3.5" />
                            </>
                          ) : (
                            <>
                              Show full description <ChevronDown className="w-3.5 h-3.5" />
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Format & Download Bar */}
                  <div className="pt-4 border-t border-neutral-200 dark:border-neutral-800 flex flex-wrap items-center gap-3">
                    <div className="flex items-center p-1 rounded-lg bg-neutral-100 dark:bg-neutral-900">
                      <button
                        type="button"
                        onClick={() => setAudioOnlyMap((m) => ({ ...m, [v.id]: false }))}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                          !isAudio
                            ? 'bg-white dark:bg-[#1f1f1f] text-neutral-950 dark:text-white shadow-sm'
                            : 'text-neutral-600 dark:text-neutral-400'
                        }`}
                      >
                        <Video className="w-3.5 h-3.5" />
                        Video
                      </button>
                      <button
                        type="button"
                        onClick={() => setAudioOnlyMap((m) => ({ ...m, [v.id]: true }))}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                          isAudio
                            ? 'bg-white dark:bg-[#1f1f1f] text-neutral-950 dark:text-white shadow-sm'
                            : 'text-neutral-600 dark:text-neutral-400'
                        }`}
                      >
                        <Music className="w-3.5 h-3.5" />
                        Audio Only
                      </button>
                    </div>

                    {!isAudio && (
                      <select
                        value={selectedQuality}
                        onChange={(e) => setQualityOverride((q) => ({ ...q, [v.id]: e.target.value }))}
                        className="px-3 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#101010] text-xs font-medium text-neutral-900 dark:text-neutral-100"
                      >
                        {v.formats.filter((f) => f.hasVideo).length > 0 ? (
                          v.formats
                            .filter((f) => f.hasVideo)
                            .map((f) => (
                              <option key={f.formatId} value={f.resolution}>
                                {f.label}
                              </option>
                            ))
                        ) : (
                          <>
                            <option value="2160p">2160p (4K)</option>
                            <option value="1080p">1080p Full HD</option>
                            <option value="720p">720p HD</option>
                            <option value="480p">480p SD</option>
                          </>
                        )}
                      </select>
                    )}

                    <select
                      value={selectedFormat}
                      onChange={(e) => setFormatOverride((f) => ({ ...f, [v.id]: e.target.value }))}
                      className="px-3 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#101010] text-xs font-medium text-neutral-900 dark:text-neutral-100 uppercase"
                    >
                      {isAudio ? (
                        <>
                          <option value="mp3">MP3</option>
                          <option value="m4a">M4A</option>
                          <option value="opus">OPUS</option>
                          <option value="wav">WAV</option>
                        </>
                      ) : (
                        <>
                          <option value="mp4">MP4</option>
                          <option value="mkv">MKV</option>
                          <option value="webm">WEBM</option>
                        </>
                      )}
                    </select>

                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleQueueSingleVideo(v)}
                      className="ml-auto inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-medium transition-colors whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Queue Download
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        }

        if (result.kind === 'playlist' && result.playlist) {
          const pl = result.playlist;
          const checkedSet = playlistCheckedIds[idxKey] || new Set(pl.entries.map((e) => e.id));
          const allChecked = checkedSet.size === pl.entries.length && pl.entries.length > 0;
          const isAudio = audioOnlyMap[idxKey] ?? settings.audioOnlyDefault;

          return (
            <div
              key={`${pl.youtubePlaylistId}-${idx}`}
              className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] overflow-hidden"
            >
              {result.authNotice && (
                <div className="px-5 py-2.5 border-b border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{result.authNotice}</span>
                </div>
              )}

              <div className="p-5 border-b border-neutral-200 dark:border-neutral-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-start gap-4 min-w-0">
                  <img
                    src={pl.thumbnailUrl || (pl.entries[0] ? getVideoThumbnailSrc(pl.entries[0]) : '')}
                    alt={pl.title}
                    referrerPolicy="no-referrer"
                    className="w-36 aspect-video rounded-xl object-cover bg-neutral-200 dark:bg-neutral-800 shrink-0"
                  />
                  <div className="min-w-0">
                    <h2 className="text-lg font-semibold text-neutral-950 dark:text-neutral-100 truncate">
                      {pl.title}
                    </h2>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
                      {pl.channelName} · <span className="font-mono tabular-nums">{pl.entries.length}</span> videos
                      {pl.viewCount ? ` · ${formatViews(pl.viewCount)}` : ''}
                    </p>
                    {pl.description && (
                      <p className="text-xs text-neutral-600 dark:text-neutral-300 mt-1.5 line-clamp-2">
                        {pl.description}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setAudioOnlyMap((m) => ({ ...m, [idxKey]: !isAudio }))}
                    className={`px-3 py-2 rounded-lg border text-xs font-medium whitespace-nowrap ${
                      isAudio
                        ? 'border-red-600 text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/20'
                        : 'border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300'
                    }`}
                  >
                    {isAudio ? 'Audio Only' : 'Video + Audio'}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleImportPlaylist(idxKey, result, false)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
                  >
                    <ListPlus className="w-3.5 h-3.5" />
                    Save Playlist
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleImportPlaylist(idxKey, result, true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Import & Download ({checkedSet.size})
                  </button>
                </div>
              </div>

              <div className="px-5 py-2.5 bg-neutral-50 dark:bg-[#181818] border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setPlaylistCheckedIds((prev) => ({
                      ...prev,
                      [idxKey]: allChecked ? new Set() : new Set(pl.entries.map((e) => e.id)),
                    }));
                  }}
                  className="inline-flex items-center gap-2 font-medium text-neutral-700 dark:text-neutral-300"
                >
                  {allChecked ? <CheckSquare className="w-4 h-4 text-red-600" /> : <Square className="w-4 h-4" />}
                  {allChecked ? 'Deselect all' : 'Select all'}
                </button>
                <span className="font-mono tabular-nums text-neutral-500">
                  {checkedSet.size} of {pl.entries.length} selected
                </span>
              </div>

              <div className="divide-y divide-neutral-200 dark:divide-neutral-800 max-h-[420px] overflow-y-auto">
                {pl.entries.map((entry, entryIdx) => {
                  const isChecked = checkedSet.has(entry.id);
                  return (
                    <div
                      key={entry.id}
                      onClick={() => {
                        setPlaylistCheckedIds((prev) => {
                          const next = new Set(prev[idxKey] || []);
                          if (next.has(entry.id)) next.delete(entry.id);
                          else next.add(entry.id);
                          return { ...prev, [idxKey]: next };
                        });
                      }}
                      className="px-5 py-2.5 flex items-center gap-3.5 hover:bg-neutral-50 dark:hover:bg-[#1b1b1b] cursor-pointer"
                    >
                      {isChecked ? (
                        <CheckSquare className="w-4 h-4 text-red-600 shrink-0" />
                      ) : (
                        <Square className="w-4 h-4 text-neutral-400 shrink-0" />
                      )}
                      <span className="w-6 text-xs font-mono tabular-nums text-neutral-400 text-right shrink-0">
                        {entryIdx + 1}
                      </span>
                      <img
                        src={getVideoThumbnailSrc(entry)}
                        alt={entry.title}
                        referrerPolicy="no-referrer"
                        className="w-20 aspect-video rounded object-cover bg-neutral-200 dark:bg-neutral-800 shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-neutral-950 dark:text-neutral-100 truncate">
                          {entry.title}
                        </p>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                          {entry.channelName}
                          {entry.durationSeconds > 0 ? ` · ${formatDuration(entry.durationSeconds)}` : ''}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        }

        return null;
      })}
    </div>
  );
}
