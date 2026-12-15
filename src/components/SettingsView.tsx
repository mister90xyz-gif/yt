import React, { useState } from 'react';
import { CheckCircle2, FolderOpen, KeyRound, Laptop, Moon, Save, Sun, Trash2, Upload } from 'lucide-react';
import type { AppSettings } from '../../shared/types';
import { api } from '../services/api';

interface SettingsViewProps {
  settings: AppSettings;
  onSettingsUpdated: (next: AppSettings) => void;
  onNotify: (type: 'info' | 'success' | 'warning' | 'error', title: string, message?: string) => void;
}

export function SettingsView({ settings, onSettingsUpdated, onNotify }: SettingsViewProps) {
  const [form, setForm] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [cookiesText, setCookiesText] = useState('');

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await api.updateSettings(form);
      setForm(updated);
      onSettingsUpdated(updated);
      onNotify('success', 'Settings Saved', 'Download scheduler and storage preferences updated.');
    } catch (err) {
      onNotify('error', 'Save Failed', err instanceof Error ? err.message : 'Invalid settings');
    } finally {
      setSaving(false);
    }
  };

  const handleCookiesUpload = async () => {
    if (!cookiesText.trim()) return;
    try {
      const updated = await api.uploadCookies(cookiesText);
      setForm(updated);
      onSettingsUpdated(updated);
      setCookiesText('');
      onNotify('success', 'Authorized Cookies Saved', 'yt-dlp will use your cookies.txt for authenticated streams.');
    } catch (err) {
      onNotify('error', 'Invalid Cookies File', err instanceof Error ? err.message : 'Invalid format');
    }
  };

  const handleClearCookies = async () => {
    try {
      const updated = await api.clearCookies();
      setForm(updated);
      onSettingsUpdated(updated);
      onNotify('info', 'Cookies Removed');
    } catch (err) {
      onNotify('error', 'Error', err instanceof Error ? err.message : 'Failed to clear cookies');
    }
  };

  const previewFilename = form.filenameTemplate
    .replace(/\{title\}/gi, 'Big Buck Bunny 60fps 4K')
    .replace(/\{id\}/gi, 'aqz-KE-bpKQ')
    .replace(/\{channel\}/gi, 'Blender')
    .replace(/\{index\}/gi, '01')
    .replace(/\{date\}/gi, '2026-12-15');

  return (
    <div className="max-w-4xl space-y-6">
      <form
        onSubmit={handleSave}
        className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
          <div>
            <h1 className="text-base font-semibold text-neutral-950 dark:text-neutral-100">
              Download Engine & Workspace Settings
            </h1>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              Changes persist in SQLite and apply immediately to active queue workers.
            </p>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>

        <div className="p-6 space-y-6 text-sm">
          {/* Appearance */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-5 border-b border-neutral-200 dark:border-neutral-800">
            <div>
              <p className="font-medium text-neutral-950 dark:text-neutral-100">Color Theme</p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Switch between studio dark mode and crisp light mode.
              </p>
            </div>
            <div className="flex items-center p-1 rounded-lg bg-neutral-100 dark:bg-neutral-900 self-start">
              <button
                type="button"
                onClick={() => setForm({ ...form, theme: 'light' })}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium ${
                  form.theme === 'light'
                    ? 'bg-white text-neutral-950 shadow-sm'
                    : 'text-neutral-600 dark:text-neutral-400'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                Light
              </button>
              <button
                type="button"
                onClick={() => setForm({ ...form, theme: 'dark' })}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium ${
                  form.theme === 'dark'
                    ? 'bg-[#1f1f1f] text-white shadow-sm'
                    : 'text-neutral-600 dark:text-neutral-400'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                Dark
              </button>
            </div>
          </div>

          {/* Quality & Format Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Max Simultaneous Downloads (1–5)
              </label>
              <input
                type="number"
                min={1}
                max={5}
                value={form.maxConcurrentDownloads}
                onChange={(e) =>
                  setForm({ ...form, maxConcurrentDownloads: Math.min(5, Math.max(1, Number(e.target.value) || 1)) })
                }
                className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-sm font-mono tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Default Video Quality
              </label>
              <select
                value={form.defaultQuality}
                onChange={(e) => setForm({ ...form, defaultQuality: e.target.value })}
                className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-sm"
              >
                <option value="2160p">2160p (4K)</option>
                <option value="1440p">1440p (2K)</option>
                <option value="1080p">1080p (Full HD)</option>
                <option value="720p">720p (HD)</option>
                <option value="480p">480p (SD)</option>
                <option value="best">Best Available</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Default Video Container
              </label>
              <select
                value={form.defaultVideoFormat}
                onChange={(e) => setForm({ ...form, defaultVideoFormat: e.target.value })}
                className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-sm uppercase"
              >
                <option value="mp4">MP4</option>
                <option value="mkv">MKV</option>
                <option value="webm">WEBM</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Default Audio Format
              </label>
              <select
                value={form.defaultAudioFormat}
                onChange={(e) => setForm({ ...form, defaultAudioFormat: e.target.value })}
                className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-sm uppercase"
              >
                <option value="mp3">MP3</option>
                <option value="m4a">M4A</option>
                <option value="opus">OPUS</option>
                <option value="wav">WAV</option>
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-xs font-medium text-neutral-700 dark:text-neutral-300 cursor-pointer">
            <input
              type="checkbox"
              checked={form.audioOnlyDefault}
              onChange={(e) => setForm({ ...form, audioOnlyDefault: e.target.checked })}
              className="rounded border-neutral-300 text-red-600 focus:ring-red-600"
            />
            Default new downloads to Audio Only mode
          </label>

          {/* Storage & Filename Templates */}
          <div className="pt-4 border-t border-neutral-200 dark:border-neutral-800 space-y-4">
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Output Directory (Managed Archive Root)
              </label>
              <div className="flex items-center gap-2">
                <FolderOpen className="w-4 h-4 text-neutral-400 shrink-0" />
                <input
                  type="text"
                  value={form.outputDirectory}
                  onChange={(e) => setForm({ ...form, outputDirectory: e.target.value })}
                  className="flex-1 px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-xs font-mono"
                />
                {typeof window !== 'undefined' && window.electronStudio?.selectDirectory && (
                  <button
                    type="button"
                    onClick={async () => {
                      const chosen = await window.electronStudio?.selectDirectory();
                      if (chosen) setForm({ ...form, outputDirectory: chosen });
                    }}
                    className="px-3 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    Browse
                  </button>
                )}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Filename Template
              </label>
              <input
                type="text"
                value={form.filenameTemplate}
                onChange={(e) => setForm({ ...form, filenameTemplate: e.target.value })}
                placeholder="{title}"
                className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-xs font-mono"
              />
              <p className="mt-1.5 text-xs text-neutral-500 dark:text-neutral-400">
                Tokens: <code className="font-mono">{'{title}'}</code> ·{' '}
                <code className="font-mono">{'{id}'}</code> ·{' '}
                <code className="font-mono">{'{channel}'}</code> ·{' '}
                <code className="font-mono">{'{index}'}</code> ·{' '}
                <code className="font-mono">{'{date}'}</code>
              </p>
              <p className="mt-1 text-xs font-mono text-neutral-600 dark:text-neutral-300">
                Preview: {previewFilename}.{form.audioOnlyDefault ? form.defaultAudioFormat : form.defaultVideoFormat}
              </p>
            </div>
          </div>

          {/* Rate Limiting & Exponential Backoff */}
          <div className="pt-4 border-t border-neutral-200 dark:border-neutral-800 grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Bandwidth Limit (KB/s, 0 = Unlimited)
              </label>
              <input
                type="number"
                min={0}
                value={form.rateLimitKbps}
                onChange={(e) => setForm({ ...form, rateLimitKbps: Math.max(0, Number(e.target.value) || 0) })}
                className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-sm font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Delay Between Jobs (seconds)
              </label>
              <input
                type="number"
                min={0}
                max={30}
                value={form.requestDelaySeconds}
                onChange={(e) =>
                  setForm({ ...form, requestDelaySeconds: Math.min(30, Math.max(0, Number(e.target.value) || 0)) })
                }
                className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-sm font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Max Backoff Retries (0–10)
              </label>
              <input
                type="number"
                min={0}
                max={10}
                value={form.maxRetries}
                onChange={(e) =>
                  setForm({ ...form, maxRetries: Math.min(10, Math.max(0, Number(e.target.value) || 0)) })
                }
                className="w-full px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-sm font-mono tabular-nums"
              />
            </div>
          </div>
        </div>
      </form>

      {/* Authorized Session Cookies */}
      <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#141414] p-6 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-neutral-950 dark:text-neutral-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-neutral-400" />
              Authorized YouTube Session (cookies.txt)
            </h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
              For downloading your own videos, authorized content, or when cloud server IPs require sign-in verification, upload a Netscape-format <code className="font-mono">cookies.txt</code> file exported from your signed-in browser.
            </p>
            <ol className="mt-2 space-y-1 text-xs text-neutral-600 dark:text-neutral-400 list-decimal list-inside">
              <li>Sign in to YouTube in Chrome, Edge, or Firefox (prefer a clean/incognito profile and close the tab right after exporting so session tokens stay valid).</li>
              <li>Install an open-source Netscape exporter extension such as <span className="font-medium text-neutral-800 dark:text-neutral-200">Get cookies.txt LOCALLY</span> (Chrome/Edge) or <span className="font-medium text-neutral-800 dark:text-neutral-200">cookies.txt</span> (Firefox).</li>
              <li>While on <code className="font-mono">youtube.com</code>, click the extension → <span className="font-medium text-neutral-800 dark:text-neutral-200">Export</span>, then load the saved <code className="font-mono">cookies.txt</code> file below.</li>
            </ol>
          </div>
          {form.hasCookiesFile && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
              <CheckCircle2 className="w-4 h-4" />
              Cookies active
            </span>
          )}
        </div>

        <textarea
          rows={3}
          value={cookiesText}
          onChange={(e) => setCookiesText(e.target.value)}
          placeholder="# Netscape HTTP Cookie File..."
          className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#101010] text-xs font-mono"
        />

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            Load cookies.txt file
            <input
              type="file"
              accept=".txt"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const text = await f.text();
                setCookiesText(text);
              }}
            />
          </label>
          <button
            type="button"
            disabled={!cookiesText.trim()}
            onClick={handleCookiesUpload}
            className="px-4 py-2 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 text-xs font-medium disabled:opacity-40"
          >
            Save Authorized Cookies
          </button>
          {form.hasCookiesFile && (
            <button
              type="button"
              onClick={handleClearCookies}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-red-200 dark:border-red-900/60 text-xs font-medium text-red-600 dark:text-red-400"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Remove Cookies
            </button>
          )}
        </div>
      </div>

      {/* Desktop Electron Wrapper Info */}
      <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#181818] p-6 space-y-2">
        <h2 className="text-sm font-semibold text-neutral-950 dark:text-neutral-100 flex items-center gap-2">
          <Laptop className="w-4 h-4 text-neutral-400" />
          Electron Desktop Application Packaging
        </h2>
        <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
          StudioTube includes an Electron desktop shell (`electron/main.cjs` + `electron/preload.cjs`) and `electron-builder.yml` configuration. Run <code className="font-mono">npm run electron:dev</code> for local desktop development or <code className="font-mono">npm run electron:pack</code> to bundle standalone Windows, macOS, and Linux installers. See <code className="font-mono">README.md</code> for setup steps.
        </p>
      </div>
    </div>
  );
}
