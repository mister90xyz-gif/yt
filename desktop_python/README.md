# StudioTube PC — Complete Python Desktop Application

A standalone Python 3 desktop application (`PySide6` + `yt-dlp` + `sqlite3` + `FFmpeg`) for downloading YouTube videos/playlists, inspecting full metadata before downloading, archiving organized files, and managing custom playlists with persistent drag-and-drop ordering.

## Prerequisites (On Your PC)

1. **Python 3.10+** (`python --version`)
2. **FFmpeg** installed and on `PATH` (for merging high-resolution video/audio and MP3/M4A extraction)

## Quick Start

```bash
cd desktop_python
python -m venv .venv

# Windows:
.venv\Scripts\activate
# macOS / Linux:
source .venv/bin/activate

pip install -r requirements.txt
python main.py
```

## Build Standalone `.exe` / Desktop Binary

```bash
python build_pc.py
```

The packaged binary will be created inside `desktop_python/dist/StudioTube/`.

## Exporting `cookies.txt` (For Authorized / Sign-In Videos)

1. Open Chrome, Edge, or Firefox (ideally in an Incognito/Private window) and sign in to `youtube.com`.
2. Install an open-source Netscape cookie exporter such as **Get cookies.txt LOCALLY** (Chrome/Edge) or **cookies.txt** (Firefox).
3. On `youtube.com`, click the extension → **Export** and save `cookies.txt`.
4. Open **Settings** in StudioTube PC, choose your `cookies.txt` file, and click **Save Settings**.

## Running Automated Core Tests

```bash
python -m unittest discover -s tests -v
```
