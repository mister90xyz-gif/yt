# StudioTube — YouTube Video Downloader & Playlist Manager

StudioTube is a full-stack desktop media workspace for inspecting YouTube videos and playlists, managing concurrent/resumable downloads, archiving structured metadata and thumbnails, and curating custom multi-playlist libraries with persistent drag-and-drop ordering.

## Key Capabilities

- **URL Inspector & Pre-Download Preview**: Inspect single video URLs, batch URL lists, or full YouTube playlists before queuing—displaying high-resolution thumbnails, title, channel & avatar, duration, upload date, view count, tags, categories, full description, and selectable video/audio formats.
- **Split-View Playlist Studio**: Pinned left cover card (cover thumbnail, creator, totals, Play All / Download All, rename/edit/delete) paired with a right-hand vertically organized track list supporting HTML5 drag-and-drop, manual Up/Down controls (`Alt+↑`/`Alt+↓`), duplicate prevention, multi-playlist assignment, and moving tracks between playlists.
- **Resilient Download Manager**: Real-time SSE progress percentage, download speed, ETA, and byte counts; Pause/Resume via partial file continuation (`--continue`); Cancel and Retry with exponential backoff; configurable concurrency (1–5), bandwidth limit, inter-job delays, and crash recovery on restart.
- **Organized File Archive (`YouTube_Downloads/`)**:
  - `Videos/<Playlist_or_Singles>/`
  - `Audio/<Playlist_or_Singles>/`
  - `Thumbnails/`
  - `Descriptions/` (`.txt`)
  - `Metadata/` (`.json`)
  - `Playlists/` (`.json`)
- **Integrated Media Player & Library**: Built-in HTML5 video/audio player with HTTP Range seeking, sequential playlist playback ("Play All"), local media file import, search, sorting, filtering, and Dark/Light themes.

## Prerequisites

- **Node.js 22+** (uses built-in `node:sqlite`)
- **FFmpeg / FFprobe** (`ffmpeg` available on `PATH` or `/usr/bin/ffmpeg`)
- **yt-dlp** (`./bin/yt-dlp` included or installed on `PATH`)

## Running in Development

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Running & Packaging as an Electron Desktop App

Install Electron dev tooling locally when packaging for desktop:

```bash
npm install -D electron electron-builder concurrently
```

Run in Electron development mode:

```bash
npm run electron:dev
```

Build standalone desktop installers (Windows NSIS, macOS DMG, Linux AppImage/deb):

```bash
npm run electron:pack
```

## Authorized Content & Cookies Support

StudioTube respects YouTube's terms and does not perform account rotation, proxy rotation, or CAPTCHA bypass. To download private/member-authorized videos or when running from cloud datacenter IPs that request sign-in verification, export a Netscape `cookies.txt` file from your signed-in browser and upload it under **Settings → Authorized YouTube Session**.
