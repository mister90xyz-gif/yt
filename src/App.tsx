import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Film,
  History,
  Home,
  Info,
  Link2,
  ListVideo,
  Menu,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  DashboardSummary,
  DownloadJobRecord,
  NavSection,
  PlaylistRecord,
  ToastNotification,
  VideoRecord,
} from '../shared/types';
import { DashboardView } from './components/DashboardView';
import { DownloaderView } from './components/DownloaderView';
import { MediaPlayerModal } from './components/MediaPlayerModal';
import { PlaylistLibraryView } from './components/PlaylistLibraryView';
import { QueueAndHistoryView } from './components/QueueAndHistoryView';
import { SettingsView } from './components/SettingsView';
import { VideoLibraryView } from './components/VideoLibraryView';
import { api, type VideoWithPlaylists } from './services/api';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Home Dashboard', icon: Home },
  { id: 'downloader', label: 'URL Downloader', icon: Link2 },
  { id: 'playlists', label: 'Playlist Library', icon: ListVideo },
  { id: 'queue', label: 'Download Queue', icon: Download },
  { id: 'history', label: 'Download History', icon: History },
  { id: 'library', label: 'Video Library', icon: Film },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  const [section, setSection] = useState<NavSection>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [quickInspectUrl, setQuickInspectUrl] = useState<string | null>(null);

  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [playlists, setPlaylists] = useState<PlaylistRecord[]>([]);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [videos, setVideos] = useState<VideoWithPlaylists[]>([]);
  const [jobs, setJobs] = useState<DownloadJobRecord[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [toasts, setToasts] = useState<ToastNotification[]>([]);

  const [playerState, setPlayerState] = useState<{
    video: VideoRecord;
    queue?: VideoRecord[];
  } | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);

  const notify = useCallback(
    (type: ToastNotification['type'], title: string, message?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, type, title, message }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  const refreshAll = useCallback(async () => {
    try {
      const [dashData, plData, vidData, queueData, cfgData] = await Promise.all([
        api.getDashboard(),
        api.listPlaylists(),
        api.listVideos(),
        api.listQueue(),
        api.getSettings(),
      ]);
      setSummary(dashData);
      setPlaylists(plData);
      setVideos(vidData);
      setJobs(queueData);
      setSettings(cfgData);
    } catch (err) {
      console.error('Failed to load StudioTube state:', err);
    }
  }, []);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  // Sync Tailwind dark mode class with persisted settings
  useEffect(() => {
    const theme = settings?.theme ?? 'dark';
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [settings?.theme]);

  // Live SSE Queue Stream
  useEffect(() => {
    const es = new EventSource('/api/queue/stream');

    es.addEventListener('queue_snapshot', (ev) => {
      try {
        const list = JSON.parse((ev as MessageEvent).data) as DownloadJobRecord[];
        setJobs(list);
      } catch {
        // Ignore parse error
      }
    });

    es.addEventListener('job_progress', (ev) => {
      try {
        const updated = JSON.parse((ev as MessageEvent).data) as DownloadJobRecord;
        setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
      } catch {
        // Ignore
      }
    });

    es.addEventListener('job_complete', (ev) => {
      try {
        const completed = JSON.parse((ev as MessageEvent).data) as DownloadJobRecord;
        notify('success', 'Download Completed', completed.title);
        refreshAll();
      } catch {
        // Ignore
      }
    });

    es.addEventListener('job_error', (ev) => {
      try {
        const failed = JSON.parse((ev as MessageEvent).data) as DownloadJobRecord;
        notify('error', 'Download Failed', failed.errorMessage || failed.title);
        refreshAll();
      } catch {
        // Ignore
      }
    });

    return () => es.close();
  }, [notify, refreshAll]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if ((e.ctrlKey || e.metaKey) && /^[1-7]$/.test(e.key)) {
        e.preventDefault();
        const idx = Number(e.key) - 1;
        if (NAV_ITEMS[idx]) setSection(NAV_ITEMS[idx].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const toggleTheme = async () => {
    if (!settings) return;
    const nextTheme = settings.theme === 'dark' ? 'light' : 'dark';
    setSettings({ ...settings, theme: nextTheme });
    try {
      const updated = await api.updateSettings({ theme: nextTheme });
      setSettings(updated);
    } catch {
      // Keep local theme fallback
    }
  };

  const activeQueueCount = jobs.filter(
    (j) => j.status === 'downloading' || j.status === 'queued' || j.status === 'paused'
  ).length;

  const activeNavTitle = NAV_ITEMS.find((n) => n.id === section)?.label || 'StudioTube';

  return (
    <div className="min-h-screen flex bg-white dark:bg-[#0f0f0f] text-neutral-950 dark:text-neutral-100">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex flex-col w-60 shrink-0 border-r border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#141414]">
        <div className="h-14 px-5 flex items-center gap-2.5 border-b border-neutral-200 dark:border-neutral-800">
          <span className="w-2.5 h-2.5 rounded-sm bg-red-600 shrink-0" />
          <span className="font-display font-bold text-base tracking-tight whitespace-nowrap">
            StudioTube
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item, idx) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                title={`${item.label} (Ctrl+${idx + 1})`}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-[13px] font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-neutral-950 dark:bg-white text-white dark:text-neutral-950'
                    : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/60 dark:hover:bg-neutral-800/70 hover:text-neutral-950 dark:hover:text-neutral-100'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'queue' && activeQueueCount > 0 && (
                  <span className="font-mono tabular-nums text-[11px] opacity-85">
                    {activeQueueCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-neutral-200 dark:border-neutral-800 text-xs text-neutral-500 dark:text-neutral-400 space-y-1">
          <p className="font-medium text-neutral-700 dark:text-neutral-300">Keyboard Shortcuts</p>
          <p className="font-mono text-[11px]">Ctrl+K Search · Alt+↑/↓ Reorder</p>
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/60" onClick={() => setMobileNavOpen(false)} />
          <aside className="relative w-64 max-w-[80vw] bg-white dark:bg-[#141414] border-r border-neutral-200 dark:border-neutral-800 flex flex-col p-3 z-10">
            <div className="flex items-center justify-between px-2 py-2 mb-2">
              <span className="font-display font-bold text-base">StudioTube</span>
              <button type="button" onClick={() => setMobileNavOpen(false)} className="p-1.5">
                <X className="w-4 h-4" />
              </button>
            </div>
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSection(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium ${
                    active
                      ? 'bg-neutral-950 dark:bg-white text-white dark:text-neutral-950'
                      : 'text-neutral-600 dark:text-neutral-400'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4" />
                    {item.label}
                  </span>
                  {item.id === 'queue' && activeQueueCount > 0 && (
                    <span className="font-mono tabular-nums text-xs">{activeQueueCount}</span>
                  )}
                </button>
              );
            })}
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* 3-Zone Top Bar */}
        <header className="h-14 px-4 md:px-6 border-b border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#0f0f0f] flex items-center justify-between gap-4 md:gap-8 sticky top-0 z-30">
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="text-sm font-semibold tracking-tight whitespace-nowrap">
              {activeNavTitle}
            </span>
          </div>

          <div className="flex-1 max-w-md relative">
            <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search videos, playlists, or queue (Ctrl+K)"
              className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818] text-xs text-neutral-950 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-red-600"
            />
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              title={settings?.theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label="Toggle color theme"
            >
              {settings?.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => setSection('downloader')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              New Download
            </button>
          </div>
        </header>

        {/* Active Viewport */}
        <main className="flex-1 p-4 md:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {section === 'dashboard' && (
            <DashboardView
              summary={summary}
              playlists={playlists}
              jobs={jobs}
              recentVideos={videos}
              onQuickInspect={(url) => {
                setQuickInspectUrl(url);
                setSection('downloader');
              }}
              onNavigate={(sec) => setSection(sec)}
              onOpenPlaylist={(id) => {
                setSelectedPlaylistId(id);
                setSection('playlists');
              }}
              onPlayVideo={(v) => setPlayerState({ video: v })}
            />
          )}

          {section === 'downloader' && settings && (
            <DownloaderView
              settings={settings}
              playlists={playlists}
              initialUrl={quickInspectUrl}
              onClearInitialUrl={() => setQuickInspectUrl(null)}
              onEnqueued={() => {
                refreshAll();
                setSection('queue');
              }}
              onPlaylistImported={(plId) => {
                refreshAll();
                setSelectedPlaylistId(plId);
                setSection('playlists');
              }}
              onNotify={notify}
            />
          )}

          {section === 'playlists' && (
            <PlaylistLibraryView
              playlists={playlists}
              selectedPlaylistId={selectedPlaylistId}
              allVideos={videos}
              jobs={jobs}
              onSelectPlaylist={(id) => setSelectedPlaylistId(id)}
              onRefresh={refreshAll}
              onPlayPlaylist={(queue, startVideo) => setPlayerState({ video: startVideo, queue })}
              onNotify={notify}
            />
          )}

          {section === 'queue' && (
            <QueueAndHistoryView
              mode="queue"
              jobs={jobs}
              searchQuery={searchQuery}
              onRefresh={refreshAll}
              onNavigateDownloader={() => setSection('downloader')}
              onNotify={notify}
            />
          )}

          {section === 'history' && (
            <QueueAndHistoryView
              mode="history"
              jobs={jobs}
              searchQuery={searchQuery}
              onRefresh={refreshAll}
              onNavigateDownloader={() => setSection('downloader')}
              onNotify={notify}
            />
          )}

          {section === 'library' && (
            <VideoLibraryView
              videos={videos}
              playlists={playlists}
              searchQuery={searchQuery}
              onRefresh={refreshAll}
              onPlayVideo={(v) => setPlayerState({ video: v })}
              onNotify={notify}
            />
          )}

          {section === 'settings' && settings && (
            <SettingsView
              settings={settings}
              onSettingsUpdated={(next) => {
                setSettings(next);
                refreshAll();
              }}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* Media Player Modal */}
      {playerState && (
        <MediaPlayerModal
          video={playerState.video}
          playlistQueue={playerState.queue}
          onSelectVideo={(nextVideo) => setPlayerState((prev) => (prev ? { ...prev, video: nextVideo } : null))}
          onClose={() => setPlayerState(null)}
          onDownload={async (v) => {
            await api.enqueueDownloads([{ videoId: v.id }]);
            notify('success', 'Queued Download', v.title);
            setPlayerState(null);
            setSection('queue');
          }}
        />
      )}

      {/* Toast Notifications */}
      <div className="fixed bottom-4 right-4 z-50 space-y-2 max-w-sm w-full pointer-events-none px-4 sm:px-0">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto flex items-start gap-3 p-3.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#1a1a1a] shadow-lg"
          >
            {t.type === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />}
            {t.type === 'error' && <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />}
            {t.type === 'warning' && <AlertCircle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />}
            {t.type === 'info' && <Info className="w-4 h-4 text-neutral-500 shrink-0 mt-0.5" />}
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-neutral-950 dark:text-neutral-100">{t.title}</p>
              {t.message && (
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 line-clamp-2">
                  {t.message}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
              className="text-neutral-400 hover:text-neutral-700"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
