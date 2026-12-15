use std::path::{Component, Path, PathBuf};
use url::Url;

const ALLOWED_YOUTUBE_HOSTS: &[&str] = &[
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
];

const ALLOWED_THUMB_HOSTS: &[&str] = &[
    "i.ytimg.com",
    "i9.ytimg.com",
    "s.ytimg.com",
    "yt3.ggpht.com",
    "yt3.googleusercontent.com",
];

#[derive(Debug, Clone)]
pub struct ParsedYouTubeTarget {
    pub normalized_url: String,
    pub kind: String, // "video" | "playlist"
    pub video_id: Option<String>,
    pub playlist_id: Option<String>,
}

pub fn is_valid_video_id(id: &str) -> bool {
    id.len() == 11
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn is_valid_playlist_id(id: &str) -> bool {
    (2..=128).contains(&id.len())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn validate_youtube_url(raw_input: &str) -> Result<ParsedYouTubeTarget, String> {
    let trimmed = raw_input.trim();
    if trimmed.is_empty() {
        return Err("Please enter a YouTube video or playlist URL.".to_string());
    }
    if trimmed.len() > 2048 {
        return Err("URL exceeds maximum allowed length.".to_string());
    }

    let candidate = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{}", trimmed)
    };

    let parsed = Url::parse(&candidate)
        .map_err(|_| "Invalid URL format. Paste a valid youtube.com or youtu.be link.".to_string())?;

    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Only HTTP/HTTPS YouTube URLs are supported.".to_string());
    }

    let host = parsed.host_str().unwrap_or("").to_lowercase();
    if !ALLOWED_YOUTUBE_HOSTS.contains(&host.as_str()) {
        return Err(
            "Only official YouTube URLs (youtube.com, youtu.be, music.youtube.com) are allowed."
                .to_string(),
        );
    }

    let mut video_id: Option<String> = None;
    let mut playlist_id: Option<String> = None;

    for (k, v) in parsed.query_pairs() {
        if k == "v" && is_valid_video_id(&v) {
            video_id = Some(v.into_owned());
        } else if k == "list" && is_valid_playlist_id(&v) {
            playlist_id = Some(v.into_owned());
        }
    }

    if host == "youtu.be" || host == "www.youtu.be" {
        if let Some(seg) = parsed.path_segments().and_then(|mut s| s.next()) {
            if is_valid_video_id(seg) {
                video_id = Some(seg.to_string());
            }
        }
    } else if video_id.is_none() {
        let path = parsed.path();
        if path.starts_with("/shorts/") || path.starts_with("/live/") || path.starts_with("/embed/") {
            let segs: Vec<&str> = parsed
                .path_segments()
                .map(|s| s.collect())
                .unwrap_or_default();
            if segs.len() >= 2 && is_valid_video_id(segs[1]) {
                video_id = Some(segs[1].to_string());
            }
        }
    }

    let is_explicit_playlist = parsed.path() == "/playlist" && playlist_id.is_some();
    if video_id.is_none() && playlist_id.is_none() {
        return Err("Could not detect a YouTube video ID or playlist ID in that URL.".to_string());
    }

    if is_explicit_playlist || (video_id.is_none() && playlist_id.is_some()) {
        let pl = playlist_id.clone().unwrap_or_default();
        return Ok(ParsedYouTubeTarget {
            normalized_url: format!("https://www.youtube.com/playlist?list={}", pl),
            kind: "playlist".to_string(),
            video_id: None,
            playlist_id: Some(pl),
        });
    }

    let vid = video_id.clone().unwrap_or_default();
    let normalized = match &playlist_id {
        Some(pl) => format!("https://www.youtube.com/watch?v={}&list={}", vid, pl),
        None => format!("https://www.youtube.com/watch?v={}", vid),
    };

    Ok(ParsedYouTubeTarget {
        normalized_url: normalized,
        kind: "video".to_string(),
        video_id: Some(vid),
        playlist_id,
    })
}

pub fn validate_thumbnail_url(raw: &str) -> Option<String> {
    let parsed = Url::parse(raw.trim()).ok()?;
    let host = parsed.host_str()?.to_lowercase();
    if parsed.scheme() == "https" && ALLOWED_THUMB_HOSTS.contains(&host.as_str()) {
        Some(raw.trim().to_string())
    } else {
        None
    }
}

pub fn sanitize_filename(raw: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control() {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    let collapsed: String = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches(|c| c == '.' || c == ' ');
    let limited: String = trimmed.chars().take(120).collect();
    let clean = limited.trim_matches(|c| c == '.' || c == ' ').to_string();
    if clean.is_empty() || clean == "." || clean == ".." {
        fallback.to_string()
    } else {
        clean
    }
}

pub fn slugify_name(raw: &str, fallback: &str) -> String {
    let mut slug = String::new();
    let mut prev_us = false;
    for ch in raw.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch);
            prev_us = false;
        } else if !prev_us {
            slug.push('_');
            prev_us = true;
        }
    }
    let trimmed = slug.trim_matches('_').chars().take(80).collect::<String>();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

pub fn resolve_safe_path(base_dir: &Path, segments: &[&str]) -> Result<PathBuf, String> {
    let base = base_dir
        .canonicalize()
        .unwrap_or_else(|_| base_dir.to_path_buf());
    let mut target = base.clone();
    for seg in segments {
        let p = Path::new(seg);
        for comp in p.components() {
            match comp {
                Component::Normal(part) => target.push(part),
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err("Access denied: path traversal segment detected.".to_string());
                }
            }
        }
    }
    if !target.starts_with(&base) {
        return Err("Access denied: resolved path escapes managed directory.".to_string());
    }
    Ok(target)
}

pub fn render_filename_template(
    template: &str,
    title: &str,
    video_id: &str,
    channel: &str,
    index: usize,
    date: &str,
) -> String {
    let base_tpl = if template.trim().is_empty() {
        "{title}"
    } else {
        template.trim()
    };
    let rendered = base_tpl
        .replace("{title}", &sanitize_filename(title, video_id))
        .replace("{TITLE}", &sanitize_filename(title, video_id))
        .replace("{id}", &sanitize_filename(video_id, "video"))
        .replace("{ID}", &sanitize_filename(video_id, "video"))
        .replace("{channel}", &sanitize_filename(channel, "channel"))
        .replace("{CHANNEL}", &sanitize_filename(channel, "channel"))
        .replace("{index}", &format!("{:02}", index))
        .replace("{INDEX}", &format!("{:02}", index))
        .replace(
            "{date}",
            &sanitize_filename(if date.is_empty() { "unknown_date" } else { date }, "date"),
        )
        .replace(
            "{DATE}",
            &sanitize_filename(if date.is_empty() { "unknown_date" } else { date }, "date"),
        );
    sanitize_filename(&rendered, &format!("{}_{}", sanitize_filename(title, "video"), video_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_validation_rejects_ssrf_and_accepts_youtube() {
        assert!(validate_youtube_url("http://127.0.0.1:8080/watch?v=dQw4w9WgXcQ").is_err());
        assert!(validate_youtube_url("https://evil.com/?v=dQw4w9WgXcQ").is_err());
        let ok = validate_youtube_url("https://youtu.be/dQw4w9WgXcQ").unwrap();
        assert_eq!(ok.kind, "video");
        assert_eq!(ok.video_id.as_deref(), Some("dQw4w9WgXcQ"));
        let pl = validate_youtube_url("https://www.youtube.com/playlist?list=PL1234567890").unwrap();
        assert_eq!(pl.kind, "playlist");
        assert_eq!(pl.playlist_id.as_deref(), Some("PL1234567890"));
    }

    #[test]
    fn path_traversal_rejected() {
        let base = std::env::temp_dir();
        assert!(resolve_safe_path(&base, &["../etc/passwd"]).is_err());
        assert!(resolve_safe_path(&base, &["/etc/passwd"]).is_err());
        assert!(resolve_safe_path(&base, &["Videos", "Singles"]).is_ok());
    }
}
