use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde_json::Value;

use crate::db::Database;
use crate::models::{
    InspectedPlaylistSummary, InspectedUrlResult, VideoFormat, VideoRecord,
};
use crate::security::{is_valid_video_id, validate_youtube_url};
use crate::storage::{save_thumbnail_file, write_video_sidecars};

pub fn resolve_yt_dlp_binary() -> String {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let bundled = dir.join("yt-dlp");
            if bundled.is_file() {
                return bundled.to_string_lossy().to_string();
            }
        }
    }
    let cwd_bin = PathBuf::from("bin").join("yt-dlp");
    if cwd_bin.is_file() {
        return cwd_bin.to_string_lossy().to_string();
    }
    for candidate in ["/usr/local/bin/yt-dlp", "/usr/bin/yt-dlp"] {
        if Path::new(candidate).is_file() {
            return candidate.to_string();
        }
    }
    "yt-dlp".to_string()
}

pub fn resolve_ffmpeg_binary() -> String {
    for candidate in ["/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg"] {
        if Path::new(candidate).is_file() {
            return candidate.to_string();
        }
    }
    "ffmpeg".to_string()
}

pub fn build_standard_fallback_formats() -> Vec<VideoFormat> {
    vec![
        VideoFormat {
            format_id: "bestvideo[height<=2160]+bestaudio/best".into(),
            ext: "mp4".into(),
            resolution: "2160p (4K)".into(),
            height: Some(2160),
            fps: Some(60),
            vcodec: Some("vp9/avc1".into()),
            acodec: Some("mp4a".into()),
            filesize: None,
            tbr: None,
            has_video: true,
            has_audio: true,
            label: "2160p 4K · MP4 (Adaptive)".into(),
        },
        VideoFormat {
            format_id: "bestvideo[height<=1080]+bestaudio/best".into(),
            ext: "mp4".into(),
            resolution: "1080p".into(),
            height: Some(1080),
            fps: Some(60),
            vcodec: Some("avc1".into()),
            acodec: Some("mp4a".into()),
            filesize: None,
            tbr: None,
            has_video: true,
            has_audio: true,
            label: "1080p Full HD · MP4".into(),
        },
        VideoFormat {
            format_id: "bestvideo[height<=720]+bestaudio/best".into(),
            ext: "mp4".into(),
            resolution: "720p".into(),
            height: Some(720),
            fps: Some(30),
            vcodec: Some("avc1".into()),
            acodec: Some("mp4a".into()),
            filesize: None,
            tbr: None,
            has_video: true,
            has_audio: true,
            label: "720p HD · MP4".into(),
        },
        VideoFormat {
            format_id: "bestvideo[height<=480]+bestaudio/best".into(),
            ext: "mp4".into(),
            resolution: "480p".into(),
            height: Some(480),
            fps: Some(30),
            vcodec: Some("avc1".into()),
            acodec: Some("mp4a".into()),
            filesize: None,
            tbr: None,
            has_video: true,
            has_audio: true,
            label: "480p SD · MP4".into(),
        },
        VideoFormat {
            format_id: "bestaudio/best".into(),
            ext: "mp3".into(),
            resolution: "Audio Only".into(),
            height: None,
            fps: None,
            vcodec: None,
            acodec: Some("mp3".into()),
            filesize: None,
            tbr: Some(192),
            has_video: false,
            has_audio: true,
            label: "Audio Only · MP3 / M4A".into(),
        },
    ]
}

fn normalize_yt_dlp_formats(raw: Option<&Value>) -> Vec<VideoFormat> {
    let Some(Value::Array(arr)) = raw else {
        return build_standard_fallback_formats();
    };

    let mut seen_heights: BTreeMap<i64, VideoFormat> = BTreeMap::new();
    let mut best_audio: Option<VideoFormat> = None;

    for item in arr {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let vcodec = obj
            .get("vcodec")
            .and_then(|v| v.as_str())
            .filter(|s| *s != "none" && !s.is_empty())
            .map(str::to_string);
        let acodec = obj
            .get("acodec")
            .and_then(|v| v.as_str())
            .filter(|s| *s != "none" && !s.is_empty())
            .map(str::to_string);
        let height = obj.get("height").and_then(|v| v.as_i64());
        let fps = obj
            .get("fps")
            .and_then(|v| v.as_f64())
            .map(|f| f.round() as i64);
        let ext = obj
            .get("ext")
            .and_then(|v| v.as_str())
            .unwrap_or("mp4")
            .to_string();
        let filesize = obj
            .get("filesize")
            .and_then(|v| v.as_i64())
            .or_else(|| obj.get("filesize_approx").and_then(|v| v.as_i64()));
        let tbr = obj
            .get("tbr")
            .and_then(|v| v.as_f64())
            .map(|f| f.round() as i64);
        let format_id = obj
            .get("format_id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        if vcodec.is_none() && acodec.is_some() {
            let cur_tbr = tbr.unwrap_or(0);
            let prev_tbr = best_audio.as_ref().and_then(|a| a.tbr).unwrap_or(-1);
            if best_audio.is_none() || cur_tbr > prev_tbr {
                let tbr_suffix = tbr.map(|t| format!(" ({} kbps)", t)).unwrap_or_default();
                best_audio = Some(VideoFormat {
                    format_id: if format_id.is_empty() {
                        "bestaudio".into()
                    } else {
                        format_id
                    },
                    ext: ext.clone(),
                    resolution: "Audio Only".into(),
                    height: None,
                    fps: None,
                    vcodec: None,
                    acodec,
                    filesize,
                    tbr,
                    has_video: false,
                    has_audio: true,
                    label: format!("Audio Only · {}{}", ext.to_uppercase(), tbr_suffix),
                });
            }
            continue;
        }

        if let (Some(vc), Some(h)) = (vcodec, height) {
            if h >= 240 {
                let prefer = match seen_heights.get(&h) {
                    None => true,
                    Some(existing) => {
                        (ext == "mp4" && existing.ext != "mp4")
                            || filesize.unwrap_or(0) > existing.filesize.unwrap_or(0)
                    }
                };
                if prefer {
                    let fps_label = fps
                        .filter(|f| *f >= 50)
                        .map(|f| format!(" {}fps", f))
                        .unwrap_or_default();
                    seen_heights.insert(
                        h,
                        VideoFormat {
                            format_id: format!(
                                "bestvideo[height<={}]+bestaudio/best[height<={}]",
                                h, h
                            ),
                            ext: "mp4".into(),
                            resolution: format!("{}p", h),
                            height: Some(h),
                            fps,
                            vcodec: Some(vc),
                            acodec: Some(acodec.unwrap_or_else(|| "mp4a".into())),
                            filesize,
                            tbr,
                            has_video: true,
                            has_audio: true,
                            label: format!("{}p{} · MP4", h, fps_label),
                        },
                    );
                }
            }
        }
    }

    let mut out: Vec<VideoFormat> = seen_heights.into_values().rev().collect();
    if let Some(audio) = best_audio {
        out.push(audio);
    }
    if out.is_empty() {
        build_standard_fallback_formats()
    } else {
        out
    }
}

fn format_upload_date(raw: Option<&str>) -> String {
    let s = raw.unwrap_or("").trim();
    if s.len() == 8 && s.chars().all(|c| c.is_ascii_digit()) {
        return format!("{}-{}-{}", &s[0..4], &s[4..6], &s[6..8]);
    }
    s.to_string()
}

fn json_str(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string()
}

fn json_i64(v: &Value, key: &str) -> i64 {
    if let Some(n) = v.get(key).and_then(|x| x.as_i64()) {
        return n;
    }
    if let Some(f) = v.get(key).and_then(|x| x.as_f64()) {
        return f.round() as i64;
    }
    if let Some(s) = v.get(key).and_then(|x| x.as_str()) {
        return s.parse::<i64>().unwrap_or(0);
    }
    0
}

fn decode_xml_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

fn extract_balanced_json(source: &str, marker: &str) -> Option<Value> {
    let idx = source.find(marker)?;
    let after = &source[idx + marker.len()..];
    let rel_start = after.find('{')?;
    let json_slice = &after[rel_start..];

    let mut depth = 0i32;
    let mut in_string = false;
    let mut escaped = false;

    for (byte_idx, ch) in json_slice.char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    let end = byte_idx + ch.len_utf8();
                    return serde_json::from_str(&json_slice[..end]).ok();
                }
            }
            _ => {}
        }
    }
    None
}

fn extract_tag_inner<'a>(block: &'a str, open_tag: &str, close_tag: &str) -> Option<&'a str> {
    let start_idx = block.find(open_tag)? + open_tag.len();
    let rest = &block[start_idx..];
    let end_idx = rest.find(close_tag)?;
    Some(&rest[..end_idx])
}

fn extract_meta_attr(html: &str, marker: &str) -> Option<String> {
    let idx = html.find(marker)?;
    let slice = &html[idx..html.len().min(idx + 1200)];
    let content_key = "content=\"";
    let c_idx = slice.find(content_key)? + content_key.len();
    let rest = &slice[c_idx..];
    let end = rest.find('"')?;
    Some(decode_xml_entities(&rest[..end]))
}

fn parse_iso_duration_seconds(iso: &str) -> i64 {
    let s = iso.trim();
    if !s.starts_with("PT") {
        return 0;
    }
    let mut total = 0i64;
    let mut num = String::new();
    for ch in s[2..].chars() {
        if ch.is_ascii_digit() {
            num.push(ch);
        } else {
            let val = num.parse::<i64>().unwrap_or(0);
            num.clear();
            match ch {
                'H' => total += val * 3600,
                'M' => total += val * 60,
                'S' => total += val,
                _ => {}
            }
        }
    }
    total
}

fn make_empty_video(youtube_id: &str, url: &str) -> VideoRecord {
    VideoRecord {
        id: String::new(),
        youtube_id: youtube_id.to_string(),
        url: url.to_string(),
        title: format!("YouTube Video ({})", youtube_id),
        description: String::new(),
        channel_name: "YouTube Creator".into(),
        channel_url: String::new(),
        channel_avatar: String::new(),
        duration_seconds: 0,
        upload_date: String::new(),
        view_count: 0,
        tags: vec![],
        categories: vec![],
        thumbnail_url: format!("https://i.ytimg.com/vi/{}/maxresdefault.jpg", youtube_id),
        local_thumbnail_path: None,
        local_media_path: None,
        local_description_path: None,
        local_metadata_path: None,
        media_type: "video".into(),
        format_label: None,
        file_size_bytes: 0,
        is_downloaded: false,
        formats: build_standard_fallback_formats(),
        created_at: String::new(),
        updated_at: String::new(),
    }
}

fn fetch_public_video_metadata(db: &Database, video_id: &str) -> Result<(VideoRecord, Option<String>), String> {
    let watch_url = format!("https://www.youtube.com/watch?v={}", video_id);
    let mut video = make_empty_video(video_id, &watch_url);
    let mut auth_notice: Option<String> = None;

    let oembed_url = format!(
        "https://www.youtube.com/oembed?url={}&format=json",
        url::form_urlencoded::byte_serialize(watch_url.as_bytes()).collect::<String>()
    );
    if let Ok(resp) = ureq::get(&oembed_url)
        .timeout(Duration::from_secs(8))
        .call()
    {
        if let Ok(text) = resp.into_string() {
            if let Ok(oe) = serde_json::from_str::<Value>(&text) {
                let t = json_str(&oe, "title");
                if !t.is_empty() {
                    video.title = t;
                }
                let an = json_str(&oe, "author_name");
                if !an.is_empty() {
                    video.channel_name = an;
                }
                let au = json_str(&oe, "author_url");
                if !au.is_empty() {
                    video.channel_url = au;
                }
                let tu = json_str(&oe, "thumbnail_url");
                if !tu.is_empty() {
                    video.thumbnail_url = tu;
                }
            }
        }
    }

    if let Ok(resp) = ureq::get(&watch_url)
        .set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36")
        .set("Accept-Language", "en-US,en;q=0.9")
        .timeout(Duration::from_secs(12))
        .call()
    {
        if let Ok(html) = resp.into_string() {
            if let Some(player) = extract_balanced_json(&html, "var ytInitialPlayerResponse =") {
                if let Some(playability) = player.get("playabilityStatus") {
                    let st = json_str(playability, "status");
                    if !st.is_empty() && st != "OK" {
                        let reason = playability
                            .get("reason")
                            .and_then(|r| r.as_str())
                            .unwrap_or("Authentication required");
                        auth_notice = Some(format!(
                            "Metadata preview retrieved via public video page. Upload an authorized cookies.txt in Settings if download requires verification ({}).",
                            reason
                        ));
                    }
                }
                if let Some(details) = player.get("videoDetails") {
                    let t = json_str(details, "title");
                    if !t.is_empty() {
                        video.title = t;
                    }
                    let d = json_str(details, "shortDescription");
                    if !d.is_empty() {
                        video.description = d;
                    }
                    let a = json_str(details, "author");
                    if !a.is_empty() {
                        video.channel_name = a;
                    }
                    let cid = json_str(details, "channelId");
                    if !cid.is_empty() && video.channel_url.is_empty() {
                        video.channel_url = format!("https://www.youtube.com/channel/{}", cid);
                    }
                    let dur = json_i64(details, "lengthSeconds");
                    if dur > 0 {
                        video.duration_seconds = dur;
                    }
                    let vc = json_i64(details, "viewCount");
                    if vc > 0 {
                        video.view_count = vc;
                    }
                    if let Some(Value::Array(kws)) = details.get("keywords") {
                        video.tags = kws
                            .iter()
                            .filter_map(|x| x.as_str().map(str::to_string))
                            .collect();
                    }
                    if let Some(Value::Array(thumbs)) = details
                        .get("thumbnail")
                        .and_then(|t| t.get("thumbnails"))
                    {
                        if let Some(best) = thumbs.last().and_then(|x| x.get("url")).and_then(|u| u.as_str()) {
                            video.thumbnail_url = best.to_string();
                        }
                    }
                }
                if let Some(micro) = player
                    .get("microformat")
                    .and_then(|m| m.get("playerMicroformatRenderer"))
                {
                    let ud = json_str(micro, "uploadDate");
                    let pd = json_str(micro, "publishDate");
                    if !ud.is_empty() {
                        video.upload_date = ud.chars().take(10).collect();
                    } else if !pd.is_empty() {
                        video.upload_date = pd.chars().take(10).collect();
                    }
                    let cat = json_str(micro, "category");
                    if !cat.is_empty() {
                        video.categories = vec![cat];
                    }
                }
            }

            if let Some(initial) = extract_balanced_json(&html, "var ytInitialData =") {
                let s = initial.to_string();
                if let Some(pos) = s.find("https://yt3.ggpht.com/") {
                    let rest = &s[pos..];
                    if let Some(end) = rest.find('"') {
                        video.channel_avatar = rest[..end].to_string();
                    }
                }
                if video.description.is_empty() {
                    if let Some(pos) = s.find("\"attributedDescriptionBodyText\":{\"content\":\"") {
                        let start = pos + "\"attributedDescriptionBodyText\":{\"content\":\"".len();
                        let rest = &s[start..];
                        if let Some(end) = rest.find("\",\"") {
                            let quoted = format!("\"{}\"", &rest[..end]);
                            if let Ok(decoded) = serde_json::from_str::<String>(&quoted) {
                                video.description = decoded;
                            }
                        }
                    }
                }
            }

            if video.description.is_empty() {
                if let Some(desc) = extract_meta_attr(&html, "<meta name=\"description\"") {
                    video.description = desc;
                }
            }
            if video.upload_date.is_empty() {
                if let Some(d) = extract_meta_attr(&html, "<meta itemprop=\"uploadDate\"")
                    .or_else(|| extract_meta_attr(&html, "<meta itemprop=\"datePublished\""))
                {
                    video.upload_date = d.chars().take(10).collect();
                }
            }
            if video.duration_seconds == 0 {
                if let Some(d) = extract_meta_attr(&html, "<meta itemprop=\"duration\"") {
                    video.duration_seconds = parse_iso_duration_seconds(&d);
                }
            }
        }
    }

    let settings = db.get_settings();
    let out_dir = PathBuf::from(&settings.output_directory);
    video.local_thumbnail_path = save_thumbnail_file(&video.thumbnail_url, video_id, &out_dir);

    let saved = db.upsert_video(&video)?;
    let (desc_path, meta_path) = write_video_sidecars(&saved, &out_dir)?;
    let mut patched = saved;
    patched.local_description_path = Some(desc_path);
    patched.local_metadata_path = Some(meta_path);
    let final_video = db.upsert_video(&patched)?;
    Ok((final_video, auth_notice))
}

fn fetch_public_playlist_metadata(
    db: &Database,
    playlist_id: &str,
) -> Result<(InspectedPlaylistSummary, Option<String>), String> {
    let playlist_url = format!("https://www.youtube.com/playlist?list={}", playlist_id);
    let feed_url = format!("https://www.youtube.com/feeds/videos.xml?playlist_id={}", playlist_id);

    let mut title = format!("YouTube Playlist ({})", playlist_id);
    let mut channel_name = "YouTube Channel".to_string();
    let mut channel_url = String::new();
    let mut description = String::new();
    let mut total_views: Option<i64> = None;
    let mut entries: Vec<VideoRecord> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();

    if let Ok(resp) = ureq::get(&playlist_url)
        .set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36")
        .set("Accept-Language", "en-US,en;q=0.9")
        .timeout(Duration::from_secs(12))
        .call()
    {
        if let Ok(html) = resp.into_string() {
            if let Some(initial) = extract_balanced_json(&html, "var ytInitialData =") {
                if let Some(header) = initial
                    .get("header")
                    .and_then(|h| h.get("playlistHeaderRenderer"))
                {
                    if let Some(t) = header
                        .get("title")
                        .and_then(|x| x.get("simpleText"))
                        .and_then(|x| x.as_str())
                    {
                        title = t.to_string();
                    }
                    if let Some(owner) = header
                        .get("ownerText")
                        .and_then(|x| x.get("runs"))
                        .and_then(|r| r.as_array())
                        .and_then(|arr| arr.first())
                        .and_then(|r| r.get("text"))
                        .and_then(|t| t.as_str())
                    {
                        channel_name = owner.to_string();
                    }
                    if let Some(d) = header
                        .get("descriptionText")
                        .and_then(|x| x.get("simpleText"))
                        .and_then(|x| x.as_str())
                    {
                        description = d.to_string();
                    }
                    if let Some(v) = header
                        .get("viewCountText")
                        .and_then(|x| x.get("simpleText"))
                        .and_then(|x| x.as_str())
                    {
                        let digits: String = v.chars().filter(|c| c.is_ascii_digit()).collect();
                        if let Ok(n) = digits.parse::<i64>() {
                            if n > 0 {
                                total_views = Some(n);
                            }
                        }
                    }
                }

                let serialized = initial.to_string();
                let marker = "\"playlistVideoRenderer\":{\"videoId\":\"";
                let mut cursor = 0usize;
                while entries.len() < 100 {
                    let Some(rel) = serialized[cursor..].find(marker) else {
                        break;
                    };
                    let vid_start = cursor + rel + marker.len();
                    let Some(vid_slice) = serialized.get(vid_start..vid_start + 11) else {
                        break;
                    };
                    cursor = vid_start + 11;
                    if !is_valid_video_id(vid_slice) || seen_ids.contains(vid_slice) {
                        continue;
                    }
                    seen_ids.insert(vid_slice.to_string());

                    let window = &serialized[vid_start..serialized.len().min(vid_start + 2500)];
                    let vtitle = extract_tag_inner(window, "\"title\":{\"runs\":[{\"text\":\"", "\"")
                        .unwrap_or("YouTube Video")
                        .to_string();
                    let dur_str = extract_tag_inner(window, "\"lengthSeconds\":\"", "\"").unwrap_or("0");
                    let dur = dur_str.parse::<i64>().unwrap_or(0);

                    let mut rec = make_empty_video(
                        vid_slice,
                        &format!("https://www.youtube.com/watch?v={}", vid_slice),
                    );
                    rec.title = vtitle;
                    rec.channel_name = channel_name.clone();
                    rec.duration_seconds = dur;
                    rec.thumbnail_url = format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", vid_slice);
                    if let Ok(saved) = db.upsert_video(&rec) {
                        entries.push(saved);
                    }
                }
            }
        }
    }

    if entries.is_empty() {
        if let Ok(resp) = ureq::get(&feed_url).timeout(Duration::from_secs(10)).call() {
            if let Ok(xml) = resp.into_string() {
                if let Some(ft) = extract_tag_inner(&xml, "<title>", "</title>") {
                    title = decode_xml_entities(ft);
                }
                if let Some(author_block) = extract_tag_inner(&xml, "<author>", "</author>") {
                    if let Some(an) = extract_tag_inner(author_block, "<name>", "</name>") {
                        channel_name = decode_xml_entities(an);
                    }
                    if let Some(au) = extract_tag_inner(author_block, "<uri>", "</uri>") {
                        channel_url = decode_xml_entities(au);
                    }
                }
                for block in xml.split("<entry>").skip(1) {
                    let Some(vid_raw) = extract_tag_inner(block, "<yt:videoId>", "</yt:videoId>") else {
                        continue;
                    };
                    let vid = vid_raw.trim();
                    if !is_valid_video_id(vid) || seen_ids.contains(vid) {
                        continue;
                    }
                    seen_ids.insert(vid.to_string());

                    let mut rec = make_empty_video(vid, &format!("https://www.youtube.com/watch?v={}", vid));
                    rec.title = extract_tag_inner(block, "<title>", "</title>")
                        .map(decode_xml_entities)
                        .unwrap_or_else(|| format!("Video {}", vid));
                    rec.description = extract_tag_inner(block, "<media:description>", "</media:description>")
                        .map(decode_xml_entities)
                        .unwrap_or_default();
                    rec.channel_name = channel_name.clone();
                    rec.channel_url = channel_url.clone();
                    rec.upload_date = extract_tag_inner(block, "<published>", "</published>")
                        .map(|s| s.chars().take(10).collect())
                        .unwrap_or_default();
                    rec.thumbnail_url = format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", vid);
                    if let Ok(saved) = db.upsert_video(&rec) {
                        entries.push(saved);
                    }
                }
            }
        }
    }

    let thumb = entries
        .first()
        .map(|v| v.thumbnail_url.clone())
        .unwrap_or_default();
    if !thumb.is_empty() {
        let settings = db.get_settings();
        let _ = save_thumbnail_file(
            &thumb,
            &format!("pl_{}", playlist_id),
            Path::new(&settings.output_directory),
        );
    }

    let notice = if entries.is_empty() {
        None
    } else {
        Some("Playlist preview loaded from public feed. Upload an authorized cookies.txt in Settings if YouTube requests verification during download.".into())
    };

    Ok((
        InspectedPlaylistSummary {
            youtube_playlist_id: playlist_id.to_string(),
            url: playlist_url,
            title,
            channel_name,
            channel_url,
            description,
            thumbnail_url: thumb,
            video_count: entries.len(),
            view_count: total_views,
            entries,
        },
        notice,
    ))
}

pub fn inspect_youtube_url(db: &Database, raw_url: &str) -> Result<InspectedUrlResult, String> {
    let target = validate_youtube_url(raw_url)?;
    let yt_dlp = resolve_yt_dlp_binary();
    let settings = db.get_settings();

    let mut args: Vec<String> = vec![
        "--dump-single-json".into(),
        "--no-warnings".into(),
        "--skip-download".into(),
        "--flat-playlist".into(),
        "--playlist-end".into(),
        "100".into(),
    ];

    let cookies = db.cookies_path();
    if cookies.is_file() {
        args.push("--cookies".into());
        args.push(cookies.to_string_lossy().to_string());
    }
    args.push(target.normalized_url.clone());

    let cmd_res = Command::new(&yt_dlp).args(&args).output();

    if let Ok(output) = cmd_res {
        if output.status.success() {
            if let Ok(data) = serde_json::from_slice::<Value>(&output.stdout) {
                let is_playlist = data.get("_type").and_then(|v| v.as_str()) == Some("playlist")
                    || data.get("entries").and_then(|v| v.as_array()).is_some();

                if is_playlist {
                    let raw_entries = data
                        .get("entries")
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let mut entries: Vec<VideoRecord> = Vec::new();
                    let pl_uploader = {
                        let u = json_str(&data, "uploader");
                        if u.is_empty() {
                            json_str(&data, "channel")
                        } else {
                            u
                        }
                    };

                    for raw_entry in raw_entries {
                        let vid = json_str(&raw_entry, "id");
                        if !is_valid_video_id(&vid) {
                            continue;
                        }
                        let thumb = {
                            let t = json_str(&raw_entry, "thumbnail");
                            if !t.is_empty() {
                                t
                            } else if let Some(last_t) = raw_entry
                                .get("thumbnails")
                                .and_then(|x| x.as_array())
                                .and_then(|arr| arr.last())
                                .and_then(|x| x.get("url"))
                                .and_then(|u| u.as_str())
                            {
                                last_t.to_string()
                            } else {
                                format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", vid)
                            }
                        };

                        let mut rec = make_empty_video(&vid, &format!("https://www.youtube.com/watch?v={}", vid));
                        let title = json_str(&raw_entry, "title");
                        if !title.is_empty() {
                            rec.title = title;
                        }
                        rec.description = json_str(&raw_entry, "description");
                        let ch = {
                            let u = json_str(&raw_entry, "uploader");
                            if !u.is_empty() {
                                u
                            } else {
                                let c = json_str(&raw_entry, "channel");
                                if !c.is_empty() {
                                    c
                                } else if !pl_uploader.is_empty() {
                                    pl_uploader.clone()
                                } else {
                                    "YouTube".into()
                                }
                            }
                        };
                        rec.channel_name = ch;
                        rec.channel_url = json_str(&raw_entry, "uploader_url");
                        rec.duration_seconds = json_i64(&raw_entry, "duration");
                        rec.upload_date = format_upload_date(
                            raw_entry.get("upload_date").and_then(|v| v.as_str()),
                        );
                        rec.view_count = json_i64(&raw_entry, "view_count");
                        rec.thumbnail_url = thumb;

                        if let Ok(saved) = db.upsert_video(&rec) {
                            entries.push(saved);
                        }
                    }

                    let playlist_thumb = data
                        .get("thumbnails")
                        .and_then(|t| t.as_array())
                        .and_then(|arr| arr.last())
                        .and_then(|x| x.get("url"))
                        .and_then(|u| u.as_str())
                        .map(str::to_string)
                        .or_else(|| entries.first().map(|v| v.thumbnail_url.clone()))
                        .unwrap_or_default();

                    return Ok(InspectedUrlResult {
                        kind: "playlist".into(),
                        video: None,
                        playlist: Some(InspectedPlaylistSummary {
                            youtube_playlist_id: {
                                let id = json_str(&data, "id");
                                if id.is_empty() {
                                    target.playlist_id.clone().unwrap_or_default()
                                } else {
                                    id
                                }
                            },
                            url: target.normalized_url,
                            title: {
                                let t = json_str(&data, "title");
                                if t.is_empty() { "YouTube Playlist".into() } else { t }
                            },
                            channel_name: if pl_uploader.is_empty() {
                                "YouTube Creator".into()
                            } else {
                                pl_uploader
                            },
                            channel_url: json_str(&data, "uploader_url"),
                            description: json_str(&data, "description"),
                            thumbnail_url: playlist_thumb,
                            video_count: entries.len(),
                            view_count: data.get("view_count").and_then(|v| v.as_i64()),
                            entries,
                        }),
                        auth_notice: None,
                        source_engine: "yt-dlp".into(),
                    });
                }

                // Single video via yt-dlp
                let youtube_id = {
                    let id = json_str(&data, "id");
                    if id.is_empty() {
                        target.video_id.clone().unwrap_or_default()
                    } else {
                        id
                    }
                };
                let thumb = {
                    let t = json_str(&data, "thumbnail");
                    if t.is_empty() {
                        format!("https://i.ytimg.com/vi/{}/maxresdefault.jpg", youtube_id)
                    } else {
                        t
                    }
                };
                let out_dir = PathBuf::from(&settings.output_directory);
                let local_thumb = save_thumbnail_file(&thumb, &youtube_id, &out_dir);

                let mut rec = make_empty_video(
                    &youtube_id,
                    &format!("https://www.youtube.com/watch?v={}", youtube_id),
                );
                let title = json_str(&data, "title");
                if !title.is_empty() {
                    rec.title = title;
                }
                rec.description = json_str(&data, "description");
                rec.channel_name = {
                    let u = json_str(&data, "uploader");
                    if !u.is_empty() {
                        u
                    } else {
                        let c = json_str(&data, "channel");
                        if c.is_empty() { "YouTube Creator".into() } else { c }
                    }
                };
                rec.channel_url = {
                    let u = json_str(&data, "uploader_url");
                    if u.is_empty() { json_str(&data, "channel_url") } else { u }
                };
                rec.channel_avatar = json_str(&data, "uploader_avatar_url");
                rec.duration_seconds = json_i64(&data, "duration");
                rec.upload_date = format_upload_date(data.get("upload_date").and_then(|v| v.as_str()));
                rec.view_count = json_i64(&data, "view_count");
                rec.tags = data
                    .get("tags")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                    .unwrap_or_default();
                rec.categories = data
                    .get("categories")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                    .unwrap_or_default();
                rec.thumbnail_url = thumb;
                rec.local_thumbnail_path = local_thumb;
                rec.formats = normalize_yt_dlp_formats(data.get("formats"));

                let saved = db.upsert_video(&rec)?;
                let (desc_path, meta_path) = write_video_sidecars(&saved, &out_dir)?;
                let mut patched = saved;
                patched.local_description_path = Some(desc_path);
                patched.local_metadata_path = Some(meta_path);
                let final_video = db.upsert_video(&patched)?;

                return Ok(InspectedUrlResult {
                    kind: "video".into(),
                    video: Some(final_video),
                    playlist: None,
                    auth_notice: None,
                    source_engine: "yt-dlp".into(),
                });
            }
        } else {
            let err_txt = String::from_utf8_lossy(&output.stderr);
            db.log_event(
                "warn",
                "youtube.inspect",
                &format!("yt-dlp fallback triggered for {}: {}", target.normalized_url, err_txt),
            );
        }
    }

    if target.kind == "playlist" {
        if let Some(pl_id) = target.playlist_id {
            let (playlist, notice) = fetch_public_playlist_metadata(db, &pl_id)?;
            if playlist.entries.is_empty() {
                return Err(
                    "Could not extract entries from this playlist. Verify it is public/unlisted or upload cookies.txt in Settings."
                        .into(),
                );
            }
            return Ok(InspectedUrlResult {
                kind: "playlist".into(),
                video: None,
                playlist: Some(playlist),
                auth_notice: notice,
                source_engine: "public-fallback".into(),
            });
        }
    }

    if let Some(vid) = target.video_id {
        let (video, notice) = fetch_public_video_metadata(db, &vid)?;
        return Ok(InspectedUrlResult {
            kind: "video".into(),
            video: Some(video),
            playlist: None,
            auth_notice: notice,
            source_engine: "public-fallback".into(),
        });
    }

    Err("Failed to inspect YouTube URL.".into())
}
