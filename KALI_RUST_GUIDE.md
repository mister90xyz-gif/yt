# StudioTube — Kali Linux x86_64 (Rust + Tauri v2) Desktop Guide

This project includes a native **Rust + Tauri v2** desktop application (`src-tauri/`) tailored for **Kali Linux `amd64` (`x86_64`)** alongside the React studio UI (`dist/`).

## Architecture
- **Native Shell**: Tauri v2 (`WebKitGTK 4.1`) window with zero Electron/Node.js runtime overhead in the packaged binary.
- **Rust Backend (`src-tauri/src/`)**:
  - `server.rs` — Embedded multithreaded HTTP/1.1 + SSE (`tiny_http`) + HTTP Range (`206 Partial Content`) media streaming + SPA static server.
  - `db.rs` — Bundled `rusqlite` SQLite database (`studiotube_rust.db`) with crash-recovery of interrupted downloads and permanent playlist ordering.
  - `youtube.rs` — `yt-dlp` JSON inspection + public YouTube HTML/oEmbed/Atom fallback.
  - `queue.rs` — Concurrent download queue manager (`yt-dlp` + `ffmpeg`) with live progress streaming, pause/resume (`--continue`), cancel, and exponential backoff retries.
  - `storage.rs` & `security.rs` — Organized `YouTube_Downloads/` tree (`Videos/`, `Audio/`, `Thumbnails/`, `Descriptions/`, `Metadata/`, `Playlists/`), URL allowlist, and path traversal checks.

---

## Build on Kali Linux (`rio@kali`)

From the project root directory, run:

```bash
chmod +x build_kali.sh
./build_kali.sh
```

Or run the steps manually:

```bash
# 1. Install Kali / Debian system packages for Tauri v2 + media tools
sudo apt update && sudo apt install -y \
  libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev \
  libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config \
  ffmpeg yt-dlp

# 2. Install Rust toolchain (if not installed)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"

# 3. Install Tauri CLI
cargo install tauri-cli --locked

# 4. Build React UI + compile Rust desktop installer
npm install && npm run build
cargo test --manifest-path src-tauri/Cargo.toml
cargo tauri build
```

---

## Installing & Running

After `cargo tauri build` finishes, installers are generated under `src-tauri/target/release/bundle/`:

- **Debian / Kali `.deb` package**:
  ```bash
  sudo dpkg -i src-tauri/target/release/bundle/deb/StudioTube_*.deb
  studiotube
  ```
- **Portable AppImage**:
  ```bash
  chmod +x src-tauri/target/release/bundle/appimage/StudioTube_*.AppImage
  ./src-tauri/target/release/bundle/appimage/StudioTube_*.AppImage
  ```

### Tip for Kali Linux VMs / Wayland
If WebKitGTK renders a blank frame inside a VM or hybrid GPU setup, launch with:
```bash
WEBKIT_DISABLE_DMABUF_RENDERER=1 studiotube
```

### Authorized `cookies.txt`
Inside the app, open **Settings -> Authorized YouTube Cookies** and upload a single Netscape-format `cookies.txt` file exported from your logged-in browser session when downloading age-restricted or verification-gated videos you are authorized to access.
