#!/usr/bin/env bash
set -euo pipefail

echo "=== StudioTube Kali Linux x86_64 (Rust + Tauri v2) Builder ==="

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "Warning: This script is tailored for Debian/Kali Linux x86_64."
fi

echo "[1/5] Checking system build dependencies..."
if command -v apt-get >/dev/null 2>&1; then
  sudo apt-get update
  sudo apt-get install -y \
    libwebkit2gtk-4.1-dev \
    build-essential \
    curl \
    wget \
    file \
    libxdo-dev \
    libssl-dev \
    libayatana-appindicator3-dev \
    librsvg2-dev \
    pkg-config \
    libpcre2-8-0 \
    libpcre2-dev \
    nodejs \
    npm \
    ffmpeg \
    yt-dlp
  sudo ldconfig
fi

echo "[2/5] Checking Rust toolchain..."
if [ -f "$HOME/.cargo/env" ]; then
  # shellcheck source=/dev/null
  source "$HOME/.cargo/env"
fi
export PATH="$HOME/.cargo/bin:$PATH"

if ! command -v cargo >/dev/null 2>&1 || ! command -v rustc >/dev/null 2>&1; then
  echo "Rust (cargo/rustc) not found. Installing via rustup..."
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
  # shellcheck source=/dev/null
  source "$HOME/.cargo/env"
fi

echo "[3/5] Checking tauri-cli..."
if ! cargo tauri --version >/dev/null 2>&1; then
  cargo install tauri-cli --locked
fi

echo "[4/5] Building frontend assets (dist/)..."
npm install --no-audit --no-fund || npm install --no-audit --no-fund --legacy-peer-deps
npm run build

echo "[5/5] Running Rust tests and compiling native Tauri desktop bundle (.deb & .AppImage)..."
cargo test --manifest-path src-tauri/Cargo.toml
NO_STRIP=true cargo tauri build

echo ""
echo "Build complete! Output installers:"
find src-tauri/target/release/bundle -maxdepth 3 -type f \( -name "*.deb" -o -name "*.AppImage" \) 2>/dev/null || true
