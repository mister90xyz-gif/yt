from __future__ import annotations

import json
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .security import resolve_safe_path, sanitize_filename, slugify_name, validate_thumbnail_url


def ensure_storage_tree(base_dir: str | Path) -> dict[str, Path]:
    root = Path(base_dir).resolve()
    folders = {
        "root": root,
        "videos": resolve_safe_path(root, "Videos"),
        "audio": resolve_safe_path(root, "Audio"),
        "thumbnails": resolve_safe_path(root, "Thumbnails"),
        "descriptions": resolve_safe_path(root, "Descriptions"),
        "metadata": resolve_safe_path(root, "Metadata"),
        "playlists": resolve_safe_path(root, "Playlists"),
    }
    for folder in folders.values():
        folder.mkdir(parents=True, exist_ok=True)
    return folders


def get_media_target_dir(base_dir: str | Path, audio_only: bool, playlist_name: str | None = None) -> Path:
    folders = ensure_storage_tree(base_dir)
    parent = folders["audio"] if audio_only else folders["videos"]
    sub = sanitize_filename(playlist_name, "Playlist") if playlist_name else "Singles"
    target = resolve_safe_path(parent, sub)
    target.mkdir(parents=True, exist_ok=True)
    return target


def save_thumbnail_file(thumbnail_url: str, youtube_id: str, base_dir: str | Path) -> str | None:
    safe_url = validate_thumbnail_url(thumbnail_url)
    if not safe_url:
        return None
    folders = ensure_storage_tree(base_dir)
    safe_id = sanitize_filename(youtube_id, "thumb")
    try:
        req = urllib.request.Request(safe_url, headers={"User-Agent": "StudioTube-PC/1.0"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            ctype = resp.headers.get("Content-Type", "")
            ext = "webp" if "webp" in ctype else "png" if "png" in ctype else "jpg"
            target = resolve_safe_path(folders["thumbnails"], f"{safe_id}.{ext}")
            target.write_bytes(resp.read())
            return str(target)
    except Exception:
        return None


def write_video_sidecars(video: dict[str, Any], base_dir: str | Path) -> tuple[str, str]:
    folders = ensure_storage_tree(base_dir)
    base_name = f"{sanitize_filename(video['title'], video['youtube_id'])}_{sanitize_filename(video['youtube_id'], 'id')}"

    desc_path = resolve_safe_path(folders["descriptions"], f"{base_name}.txt")
    desc_lines = [
        f"Title: {video['title']}",
        f"Channel: {video.get('channel_name') or 'Unknown'}",
        f"URL: {video['url']}",
        f"Video ID: {video['youtube_id']}",
        f"Upload Date: {video.get('upload_date') or 'Unknown'}",
        f"Duration (sec): {video.get('duration_seconds', 0)}",
        f"View Count: {int(video.get('view_count', 0)):,}",
        f"Categories: {', '.join(video.get('categories', [])) or 'None'}",
        f"Tags: {', '.join(video.get('tags', [])) or 'None'}",
        "",
        "--- Description ---",
        "",
        video.get("description") or "(No description available)",
        "",
    ]
    desc_path.write_text("\n".join(desc_lines), encoding="utf-8")

    meta_path = resolve_safe_path(folders["metadata"], f"{base_name}.json")
    payload = {
        "id": video["id"],
        "youtube_id": video["youtube_id"],
        "url": video["url"],
        "title": video["title"],
        "description": video.get("description", ""),
        "channel_name": video.get("channel_name", ""),
        "channel_url": video.get("channel_url", ""),
        "channel_avatar": video.get("channel_avatar", ""),
        "duration_seconds": video.get("duration_seconds", 0),
        "upload_date": video.get("upload_date", ""),
        "view_count": video.get("view_count", 0),
        "tags": video.get("tags", []),
        "categories": video.get("categories", []),
        "thumbnail_url": video.get("thumbnail_url", ""),
        "local_thumbnail_path": video.get("local_thumbnail_path"),
        "local_media_path": video.get("local_media_path"),
        "media_type": video.get("media_type", "video"),
        "format_label": video.get("format_label"),
        "file_size_bytes": video.get("file_size_bytes", 0),
        "saved_at": datetime.now(timezone.utc).isoformat(),
    }
    meta_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return str(desc_path), str(meta_path)


def write_playlist_json_export(playlist: dict[str, Any], base_dir: str | Path) -> str:
    folders = ensure_storage_tree(base_dir)
    filename = f"{slugify_name(playlist['name'], 'playlist')}_{playlist['id'][:8]}.json"
    target = resolve_safe_path(folders["playlists"], filename)
    payload = {
        "id": playlist["id"],
        "name": playlist["name"],
        "description": playlist.get("description", ""),
        "creator": playlist.get("creator", "StudioTube User"),
        "source_url": playlist.get("source_url"),
        "youtube_playlist_id": playlist.get("youtube_playlist_id"),
        "video_count": playlist.get("video_count", 0),
        "downloaded_count": playlist.get("downloaded_count", 0),
        "total_duration_seconds": playlist.get("total_duration_seconds", 0),
        "total_views": playlist.get("total_views"),
        "updated_at": playlist.get("updated_at"),
        "items": [
            {
                "position": it["position"],
                "added_at": it["added_at"],
                "video_id": it["video"]["id"],
                "youtube_id": it["video"]["youtube_id"],
                "title": it["video"]["title"],
                "channel_name": it["video"].get("channel_name", ""),
                "duration_seconds": it["video"].get("duration_seconds", 0),
                "url": it["video"]["url"],
                "is_downloaded": it["video"].get("is_downloaded", False),
                "local_media_path": it["video"].get("local_media_path"),
                "local_metadata_path": it["video"].get("local_metadata_path"),
            }
            for it in playlist.get("items", [])
        ],
    }
    target.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return str(target)


def _walk_folder(folder: Path) -> tuple[int, int]:
    if not folder.exists():
        return (0, 0)
    count = 0
    total_bytes = 0
    for item in folder.rglob("*"):
        if item.is_file() and not item.name.endswith((".part", ".ytdl")):
            count += 1
            try:
                total_bytes += item.stat().st_size
            except OSError:
                pass
    return (count, total_bytes)


def get_storage_usage_summary(base_dir: str | Path) -> dict[str, Any]:
    folders = ensure_storage_tree(base_dir)
    vc, vb = _walk_folder(folders["videos"])
    ac, ab = _walk_folder(folders["audio"])
    tc, tb = _walk_folder(folders["thumbnails"])
    dc, db_ = _walk_folder(folders["descriptions"])
    mc, mb = _walk_folder(folders["metadata"])
    pc, pb = _walk_folder(folders["playlists"])
    return {
        "root_path": str(folders["root"]),
        "videos_count": vc,
        "audio_count": ac,
        "thumbnails_count": tc,
        "descriptions_count": dc,
        "metadata_count": mc,
        "playlists_count": pc,
        "total_bytes": vb + ab + tb + db_ + mb + pb,
    }
