from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

ALLOWED_YOUTUBE_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
}

ALLOWED_THUMB_HOSTS = {
    "i.ytimg.com",
    "i9.ytimg.com",
    "s.ytimg.com",
    "yt3.ggpht.com",
    "yt3.googleusercontent.com",
}

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
PLAYLIST_ID_RE = re.compile(r"^[A-Za-z0-9_-]{2,128}$")


@dataclass(frozen=True)
class ParsedYouTubeTarget:
    normalized_url: str
    kind: str  # "video" | "playlist"
    video_id: str | None
    playlist_id: str | None


def validate_youtube_url(raw_input: str) -> ParsedYouTubeTarget:
    """Validate and normalize a YouTube URL to prevent SSRF and unsafe schemes."""
    trimmed = (raw_input or "").strip()
    if not trimmed:
        raise ValueError("Please enter a YouTube video or playlist URL.")
    if len(trimmed) > 2048:
        raise ValueError("URL exceeds maximum allowed length.")

    candidate = trimmed if re.match(r"^https?://", trimmed, re.IGNORECASE) else f"https://{trimmed}"
    parsed = urlparse(candidate)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("Only HTTP/HTTPS YouTube URLs are supported.")

    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_YOUTUBE_HOSTS:
        raise ValueError("Only official YouTube URLs (youtube.com, youtu.be, music.youtube.com) are allowed.")

    qs = parse_qs(parsed.query)
    video_id: str | None = None
    playlist_id: str | None = qs.get("list", [None])[0]

    if host in ("youtu.be", "www.youtu.be"):
        parts = [p for p in parsed.path.split("/") if p]
        if parts and VIDEO_ID_RE.match(parts[0]):
            video_id = parts[0]
    else:
        v_param = qs.get("v", [None])[0]
        if v_param and VIDEO_ID_RE.match(v_param):
            video_id = v_param
        elif parsed.path.startswith(("/shorts/", "/live/", "/embed/")):
            parts = [p for p in parsed.path.split("/") if p]
            if len(parts) >= 2 and VIDEO_ID_RE.match(parts[1]):
                video_id = parts[1]

    if playlist_id and not PLAYLIST_ID_RE.match(playlist_id):
        playlist_id = None

    is_explicit_playlist = parsed.path == "/playlist" and bool(playlist_id)
    if not video_id and not playlist_id:
        raise ValueError("Could not detect a YouTube video ID or playlist ID in that URL.")

    if is_explicit_playlist or (not video_id and playlist_id):
        return ParsedYouTubeTarget(
            normalized_url=f"https://www.youtube.com/playlist?list={quote(playlist_id or '')}",
            kind="playlist",
            video_id=None,
            playlist_id=playlist_id,
        )

    normalized = (
        f"https://www.youtube.com/watch?v={quote(video_id or '')}&list={quote(playlist_id)}"
        if playlist_id
        else f"https://www.youtube.com/watch?v={quote(video_id or '')}"
    )
    return ParsedYouTubeTarget(
        normalized_url=normalized,
        kind="video",
        video_id=video_id,
        playlist_id=playlist_id,
    )


def validate_thumbnail_url(raw_url: str) -> str | None:
    if not raw_url:
        return None
    parsed = urlparse(raw_url.strip())
    if parsed.scheme != "https" or (parsed.hostname or "").lower() not in ALLOWED_THUMB_HOSTS:
        return None
    return raw_url.strip()


def sanitize_filename(raw: str, fallback: str = "untitled") -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", raw or "")
    cleaned = re.sub(r"\.\.+", ".", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    truncated = cleaned[:120].strip(" .")
    if not truncated or truncated in (".", ".."):
        return fallback
    return truncated


def slugify_name(raw: str, fallback: str = "playlist") -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", (raw or "").lower()).strip("_")[:80]
    return slug or fallback


def resolve_safe_path(base_dir: str | Path, *segments: str) -> Path:
    base = Path(base_dir).resolve()
    target = base.joinpath(*segments).resolve()
    if target != base and not target.is_relative_to(base):
        raise ValueError("Access denied: resolved path escapes the managed downloads directory.")
    return target


def render_filename_template(
    template: str,
    title: str,
    video_id: str,
    channel: str,
    index: int = 1,
    date: str = "",
) -> str:
    safe_tpl = (template or "{title}").strip()
    replacements = {
        "{title}": sanitize_filename(title, video_id),
        "{id}": sanitize_filename(video_id, "video"),
        "{channel}": sanitize_filename(channel, "channel"),
        "{index}": str(index).zfill(2),
        "{date}": sanitize_filename(date or "unknown_date", "date"),
    }
    rendered = safe_tpl
    for token, value in replacements.items():
        rendered = re.sub(re.escape(token), lambda _m, v=value: v, rendered, flags=re.IGNORECASE)
    return sanitize_filename(rendered, f"{sanitize_filename(title)}_{video_id}")
