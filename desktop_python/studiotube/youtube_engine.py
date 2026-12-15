from __future__ import annotations

import html as html_lib
import json
import re
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from .database import StudioDatabase
from .security import validate_youtube_url
from .storage import save_thumbnail_file, write_video_sidecars


def _import_yt_dlp():
    try:
        import yt_dlp  # type: ignore

        return yt_dlp
    except ImportError:
        # Also allow bundled zipapp ./bin/yt-dlp if present
        import sys

        for candidate in (
            Path.cwd() / "bin" / "yt-dlp",
            Path(__file__).resolve().parents[2] / "bin" / "yt-dlp",
        ):
            if candidate.exists():
                sys.path.insert(0, str(candidate))
                import yt_dlp  # type: ignore

                return yt_dlp
        raise RuntimeError("yt-dlp is not installed. Run: pip install yt-dlp")


def build_standard_formats() -> list[dict[str, Any]]:
    return [
        {"format_id": "bestvideo[height<=2160]+bestaudio/best", "ext": "mp4", "resolution": "2160p (4K)", "height": 2160, "has_video": True, "has_audio": True, "label": "2160p 4K · MP4"},
        {"format_id": "bestvideo[height<=1080]+bestaudio/best", "ext": "mp4", "resolution": "1080p", "height": 1080, "has_video": True, "has_audio": True, "label": "1080p Full HD · MP4"},
        {"format_id": "bestvideo[height<=720]+bestaudio/best", "ext": "mp4", "resolution": "720p", "height": 720, "has_video": True, "has_audio": True, "label": "720p HD · MP4"},
        {"format_id": "bestvideo[height<=480]+bestaudio/best", "ext": "mp4", "resolution": "480p", "height": 480, "has_video": True, "has_audio": True, "label": "480p SD · MP4"},
        {"format_id": "bestaudio/best", "ext": "mp3", "resolution": "Audio Only", "height": None, "has_video": False, "has_audio": True, "label": "Audio Only · MP3 / M4A"},
    ]


def _normalize_yt_dlp_formats(raw_formats: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    if not raw_formats:
        return build_standard_formats()
    seen_heights: dict[int, dict[str, Any]] = {}
    best_audio: dict[str, Any] | None = None

    for item in raw_formats:
        vcodec = item.get("vcodec") if item.get("vcodec") not in (None, "none") else None
        acodec = item.get("acodec") if item.get("acodec") not in (None, "none") else None
        height = item.get("height") if isinstance(item.get("height"), int) else None
        fps = round(item["fps"]) if isinstance(item.get("fps"), (int, float)) else None
        ext = str(item.get("ext") or "mp4")
        filesize = item.get("filesize") or item.get("filesize_approx")
        tbr = round(item["tbr"]) if isinstance(item.get("tbr"), (int, float)) else None

        if not vcodec and acodec:
            if not best_audio or (tbr or 0) > (best_audio.get("tbr") or 0):
                best_audio = {
                    "format_id": str(item.get("format_id") or "bestaudio"),
                    "ext": ext,
                    "resolution": "Audio Only",
                    "height": None,
                    "fps": None,
                    "filesize": filesize,
                    "tbr": tbr,
                    "has_video": False,
                    "has_audio": True,
                    "label": f"Audio Only · {ext.upper()}" + (f" ({tbr} kbps)" if tbr else ""),
                }
            continue

        if vcodec and height and height >= 240:
            existing = seen_heights.get(height)
            if not existing or (ext == "mp4" and existing["ext"] != "mp4") or (filesize or 0) > (existing.get("filesize") or 0):
                seen_heights[height] = {
                    "format_id": f"bestvideo[height<={height}]+bestaudio/best[height<={height}]",
                    "ext": "mp4",
                    "resolution": f"{height}p",
                    "height": height,
                    "fps": fps,
                    "filesize": filesize,
                    "tbr": tbr,
                    "has_video": True,
                    "has_audio": True,
                    "label": f"{height}p" + (f" {fps}fps" if fps and fps >= 50 else "") + " · MP4",
                }

    ordered = sorted(seen_heights.values(), key=lambda x: x.get("height") or 0, reverse=True)
    if best_audio:
        ordered.append(best_audio)
    return ordered or build_standard_formats()


def _format_upload_date(raw: str | None) -> str:
    s = (raw or "").strip()
    if re.fullmatch(r"\d{8}", s):
        return f"{s[:4]}-{s[4:6]}-{s[6:8]}"
    return s


def _extract_balanced_json(source: str, marker: str) -> dict[str, Any] | None:
    idx = source.find(marker)
    if idx == -1:
        return None
    start = source.find("{", idx + len(marker))
    if start == -1:
        return None
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(source)):
        ch = source[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    try:
                        return json.loads(source[start : i + 1])
                    except Exception:
                        return None
    return None


def _fetch_text(url: str, timeout: int = 12) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def _fallback_inspect_video(db: StudioDatabase, video_id: str, settings: dict[str, Any]) -> dict[str, Any]:
    url = f"https://www.youtube.com/watch?v={urllib.parse.quote(video_id)}"
    title = f"YouTube Video ({video_id})"
    description = ""
    channel_name = "YouTube Creator"
    channel_url = ""
    channel_avatar = ""
    duration_seconds = 0
    upload_date = ""
    view_count = 0
    tags: list[str] = []
    categories: list[str] = []
    thumbnail_url = f"https://i.ytimg.com/vi/{video_id}/maxresdefault.jpg"
    auth_notice: str | None = None

    try:
        oe = json.loads(_fetch_text(f"https://www.youtube.com/oembed?url={urllib.parse.quote(url)}&format=json", timeout=8))
        title = oe.get("title") or title
        channel_name = oe.get("author_name") or channel_name
        channel_url = oe.get("author_url") or channel_url
        thumbnail_url = oe.get("thumbnail_url") or thumbnail_url
    except Exception:
        pass

    try:
        page = _fetch_text(url, timeout=12)
        pr = _extract_balanced_json(page, "var ytInitialPlayerResponse =")
        idata = _extract_balanced_json(page, "var ytInitialData =")
        if pr:
            playability = pr.get("playabilityStatus") or {}
            if playability.get("status") and playability.get("status") != "OK":
                reason = playability.get("reason") or "Sign-in verification requested"
                auth_notice = f"Public metadata preview loaded. Downloading media requires an authorized cookies.txt in Settings ({reason})."
            details = pr.get("videoDetails") or {}
            if details:
                title = details.get("title") or title
                description = details.get("shortDescription") or description
                channel_name = details.get("author") or channel_name
                if details.get("channelId") and not channel_url:
                    channel_url = f"https://www.youtube.com/channel/{details['channelId']}"
                duration_seconds = int(details.get("lengthSeconds") or 0)
                view_count = int(details.get("viewCount") or 0)
                if isinstance(details.get("keywords"), list):
                    tags = [str(k) for k in details["keywords"]]
                thumbs = (details.get("thumbnail") or {}).get("thumbnails") or []
                if thumbs:
                    thumbnail_url = sorted(thumbs, key=lambda t: t.get("width", 0), reverse=True)[0].get("url") or thumbnail_url
            micro = (pr.get("microformat") or {}).get("playerMicroformatRenderer") or {}
            if micro:
                upload_date = str(micro.get("uploadDate") or micro.get("publishDate") or "")[:10]
                if micro.get("category"):
                    categories = [str(micro["category"])]

        if idata:
            s_data = json.dumps(idata)
            av = re.search(r"https://yt3\.ggpht\.com/[^\"\\]+", s_data)
            if av:
                channel_avatar = av.group(0)
            if not description:
                dm = re.search(r'"attributedDescriptionBodyText":\{"content":"([^"\\]*(?:\\.[^"\\]*)*)"', s_data)
                if dm:
                    description = json.loads(f'"{dm.group(1)}"')
            if not view_count:
                vm = re.search(r'"viewCount":\{"videoViewCountRenderer":\{"viewCount":\{"simpleText":"([0-9,]+)', s_data)
                if vm:
                    view_count = int(vm.group(1).replace(",", ""))

        if not description:
            md = re.search(r'<meta\s+name="description"\s+content="([^"]*)"', page, re.IGNORECASE)
            if md:
                description = html_lib.unescape(md.group(1))
    except Exception:
        pass

    out_dir = settings["output_directory"]
    local_thumb = save_thumbnail_file(thumbnail_url, video_id, out_dir)
    saved = db.upsert_video(
        {
            "youtube_id": video_id,
            "url": url,
            "title": title,
            "description": description,
            "channel_name": channel_name,
            "channel_url": channel_url,
            "channel_avatar": channel_avatar,
            "duration_seconds": duration_seconds,
            "upload_date": upload_date,
            "view_count": view_count,
            "tags": tags,
            "categories": categories,
            "thumbnail_url": thumbnail_url,
            "local_thumbnail_path": local_thumb,
            "formats": build_standard_formats(),
        }
    )
    desc_path, meta_path = write_video_sidecars(saved, out_dir)
    final_video = db.upsert_video(
        {**saved, "local_description_path": desc_path, "local_metadata_path": meta_path}
    )
    return {
        "kind": "video",
        "source_engine": "public-fallback",
        "auth_notice": auth_notice,
        "video": final_video,
    }


def _fallback_inspect_playlist(db: StudioDatabase, playlist_id: str, settings: dict[str, Any]) -> dict[str, Any]:
    feed_url = f"https://www.youtube.com/feeds/videos.xml?playlist_id={urllib.parse.quote(playlist_id)}"
    pl_url = f"https://www.youtube.com/playlist?list={urllib.parse.quote(playlist_id)}"
    xml = _fetch_text(feed_url, timeout=12)

    title_m = re.search(r"<feed[^>]*>.*?<title>([^<]+)</title>", xml, re.DOTALL)
    title = html_lib.unescape(title_m.group(1)) if title_m else f"YouTube Playlist ({playlist_id})"
    author_m = re.search(r"<author>\s*<name>([^<]+)</name>\s*<uri>([^<]+)</uri>", xml)
    channel_name = html_lib.unescape(author_m.group(1)) if author_m else "YouTube Channel"
    channel_url = html_lib.unescape(author_m.group(2)) if author_m else ""

    entries: list[dict[str, Any]] = []
    for block in xml.split("<entry>")[1:]:
        vid_m = re.search(r"<yt:videoId>([^<]+)</yt:videoId>", block)
        if not vid_m:
            continue
        vid = vid_m.group(1).strip()
        t_m = re.search(r"<title>([^<]+)</title>", block)
        p_m = re.search(r"<published>([^<]+)</published>", block)
        d_m = re.search(r"<media:description>(.*?)</media:description>", block, re.DOTALL)
        v_m = re.search(r'<media:statistics views="(\d+)"', block)
        thumb = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
        record = db.upsert_video(
            {
                "youtube_id": vid,
                "url": f"https://www.youtube.com/watch?v={vid}",
                "title": html_lib.unescape(t_m.group(1)) if t_m else f"Video {vid}",
                "description": html_lib.unescape(d_m.group(1)) if d_m else "",
                "channel_name": channel_name,
                "channel_url": channel_url,
                "upload_date": p_m.group(1)[:10] if p_m else "",
                "view_count": int(v_m.group(1)) if v_m else 0,
                "thumbnail_url": thumb,
                "formats": build_standard_formats(),
            }
        )
        entries.append(record)

    thumb_url = entries[0]["thumbnail_url"] if entries else ""
    if thumb_url:
        save_thumbnail_file(thumb_url, f"pl_{playlist_id}", settings["output_directory"])

    return {
        "kind": "playlist",
        "source_engine": "public-fallback",
        "auth_notice": "Playlist loaded via public feed. Configure an authorized cookies.txt in Settings if YouTube requests sign-in verification during download.",
        "playlist": {
            "youtube_playlist_id": playlist_id,
            "url": pl_url,
            "title": title,
            "channel_name": channel_name,
            "channel_url": channel_url,
            "description": "",
            "thumbnail_url": thumb_url,
            "video_count": len(entries),
            "view_count": None,
            "entries": entries,
        },
    }


def inspect_youtube_url(db: StudioDatabase, raw_url: str) -> dict[str, Any]:
    target = validate_youtube_url(raw_url)
    settings = db.get_settings()
    yt_dlp = _import_yt_dlp()

    ydl_opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "extract_flat": "in_playlist",
        "playlistend": 100,
    }
    cookies_path = settings.get("cookies_path") or ""
    if cookies_path and Path(cookies_path).is_file():
        ydl_opts["cookiefile"] = cookies_path

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(target.normalized_url, download=False)

        if not info:
            raise RuntimeError("No metadata returned.")

        if info.get("_type") == "playlist" or isinstance(info.get("entries"), list):
            entries: list[dict[str, Any]] = []
            for e in info.get("entries") or []:
                if not isinstance(e, dict):
                    continue
                vid = str(e.get("id") or "")
                if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
                    continue
                thumb = e.get("thumbnail") or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
                saved = db.upsert_video(
                    {
                        "youtube_id": vid,
                        "url": f"https://www.youtube.com/watch?v={vid}",
                        "title": str(e.get("title") or f"Video {vid}"),
                        "description": str(e.get("description") or ""),
                        "channel_name": str(e.get("uploader") or e.get("channel") or info.get("uploader") or "YouTube"),
                        "channel_url": str(e.get("uploader_url") or e.get("channel_url") or ""),
                        "duration_seconds": int(e.get("duration") or 0),
                        "upload_date": _format_upload_date(e.get("upload_date")),
                        "view_count": int(e.get("view_count") or 0),
                        "thumbnail_url": str(thumb),
                        "formats": build_standard_formats(),
                    }
                )
                entries.append(saved)

            pl_thumb = ""
            if isinstance(info.get("thumbnails"), list) and info["thumbnails"]:
                pl_thumb = str(info["thumbnails"][-1].get("url") or "")
            if not pl_thumb and entries:
                pl_thumb = entries[0]["thumbnail_url"]

            return {
                "kind": "playlist",
                "source_engine": "yt-dlp",
                "auth_notice": None,
                "playlist": {
                    "youtube_playlist_id": str(info.get("id") or target.playlist_id or ""),
                    "url": target.normalized_url,
                    "title": str(info.get("title") or "YouTube Playlist"),
                    "channel_name": str(info.get("uploader") or info.get("channel") or "YouTube Creator"),
                    "channel_url": str(info.get("uploader_url") or info.get("channel_url") or ""),
                    "description": str(info.get("description") or ""),
                    "thumbnail_url": pl_thumb,
                    "video_count": len(entries),
                    "view_count": info.get("view_count"),
                    "entries": entries,
                },
            }

        # Single Video
        vid = str(info.get("id") or target.video_id or "")
        thumb = str(info.get("thumbnail") or f"https://i.ytimg.com/vi/{vid}/maxresdefault.jpg")
        local_thumb = save_thumbnail_file(thumb, vid, settings["output_directory"])
        saved = db.upsert_video(
            {
                "youtube_id": vid,
                "url": f"https://www.youtube.com/watch?v={vid}",
                "title": str(info.get("title") or f"Video {vid}"),
                "description": str(info.get("description") or ""),
                "channel_name": str(info.get("uploader") or info.get("channel") or "YouTube Creator"),
                "channel_url": str(info.get("uploader_url") or info.get("channel_url") or ""),
                "channel_avatar": str(info.get("uploader_avatar_url") or ""),
                "duration_seconds": int(info.get("duration") or 0),
                "upload_date": _format_upload_date(info.get("upload_date")),
                "view_count": int(info.get("view_count") or 0),
                "tags": [str(t) for t in (info.get("tags") or [])],
                "categories": [str(c) for c in (info.get("categories") or [])],
                "thumbnail_url": thumb,
                "local_thumbnail_path": local_thumb,
                "formats": _normalize_yt_dlp_formats(info.get("formats")),
            }
        )
        desc_path, meta_path = write_video_sidecars(saved, settings["output_directory"])
        final_video = db.upsert_video(
            {**saved, "local_description_path": desc_path, "local_metadata_path": meta_path}
        )
        return {
            "kind": "video",
            "source_engine": "yt-dlp",
            "auth_notice": None,
            "video": final_video,
        }
    except Exception as exc:
        db.log_event("warn", "youtube.inspect", f"Fallback triggered for {target.normalized_url}: {exc}")
        if target.kind == "playlist" and target.playlist_id:
            return _fallback_inspect_playlist(db, target.playlist_id, settings)
        if target.video_id:
            return _fallback_inspect_video(db, target.video_id, settings)
        raise RuntimeError(f"Failed to inspect YouTube URL: {exc}") from exc
