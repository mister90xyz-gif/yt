use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use crate::db::now_iso;
use crate::models::{FolderUsageSummary, PlaylistWithItems, VideoRecord};
use crate::security::{resolve_safe_path, sanitize_filename, slugify_name, validate_thumbnail_url};

pub struct StorageFolders {
    pub root: PathBuf,
    pub videos: PathBuf,
    pub audio: PathBuf,
    pub thumbnails: PathBuf,
    pub descriptions: PathBuf,
    pub metadata: PathBuf,
    pub playlists: PathBuf,
}

pub fn ensure_storage_tree(base_dir: &Path) -> Result<StorageFolders, String> {
    fs::create_dir_all(base_dir).map_err(|e| e.to_string())?;
    let root = base_dir
        .canonicalize()
        .unwrap_or_else(|_| base_dir.to_path_buf());
    let folders = StorageFolders {
        root: root.clone(),
        videos: resolve_safe_path(&root, &["Videos"])?,
        audio: resolve_safe_path(&root, &["Audio"])?,
        thumbnails: resolve_safe_path(&root, &["Thumbnails"])?,
        descriptions: resolve_safe_path(&root, &["Descriptions"])?,
        metadata: resolve_safe_path(&root, &["Metadata"])?,
        playlists: resolve_safe_path(&root, &["Playlists"])?,
    };
    for p in [
        &folders.videos,
        &folders.audio,
        &folders.thumbnails,
        &folders.descriptions,
        &folders.metadata,
        &folders.playlists,
    ] {
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    Ok(folders)
}

pub fn get_media_target_dir(
    base_dir: &Path,
    audio_only: bool,
    playlist_name: Option<&str>,
) -> Result<PathBuf, String> {
    let folders = ensure_storage_tree(base_dir)?;
    let parent = if audio_only { folders.audio } else { folders.videos };
    let sub = match playlist_name {
        Some(name) if !name.trim().is_empty() => sanitize_filename(name, "Playlist"),
        _ => "Singles".to_string(),
    };
    let target = resolve_safe_path(&parent, &[&sub])?;
    fs::create_dir_all(&target).map_err(|e| e.to_string())?;
    Ok(target)
}

pub fn save_thumbnail_file(thumbnail_url: &str, youtube_id: &str, base_dir: &Path) -> Option<String> {
    let safe_url = validate_thumbnail_url(thumbnail_url)?;
    let folders = ensure_storage_tree(base_dir).ok()?;
    let safe_id = sanitize_filename(youtube_id, "thumb");

    let resp = ureq::get(&safe_url)
        .set("User-Agent", "StudioTube-Rust/1.0")
        .call()
        .ok()?;
    let ctype = resp.header("Content-Type").unwrap_or("").to_lowercase();
    let ext = if ctype.contains("webp") {
        "webp"
    } else if ctype.contains("png") {
        "png"
    } else {
        "jpg"
    };
    let mut bytes = Vec::new();
    resp.into_reader().take(15 * 1024 * 1024).read_to_end(&mut bytes).ok()?;
    let target = resolve_safe_path(&folders.thumbnails, &[&format!("{}.{}", safe_id, ext)]).ok()?;
    fs::write(&target, bytes).ok()?;
    Some(target.to_string_lossy().to_string())
}

pub fn write_video_sidecars(video: &VideoRecord, base_dir: &Path) -> Result<(String, String), String> {
    let folders = ensure_storage_tree(base_dir)?;
    let base_name = format!(
        "{}_{}",
        sanitize_filename(&video.title, &video.youtube_id),
        sanitize_filename(&video.youtube_id, "id")
    );

    let desc_path = resolve_safe_path(&folders.descriptions, &[&format!("{}.txt", base_name)])?;
    let desc_content = format!(
        "Title: {}\nChannel: {}\nURL: {}\nVideo ID: {}\nUpload Date: {}\nDuration (sec): {}\nView Count: {}\nCategories: {}\nTags: {}\n\n--- Description ---\n\n{}\n",
        video.title,
        if video.channel_name.is_empty() { "Unknown" } else { &video.channel_name },
        video.url,
        video.youtube_id,
        if video.upload_date.is_empty() { "Unknown" } else { &video.upload_date },
        video.duration_seconds,
        video.view_count,
        if video.categories.is_empty() { "None".to_string() } else { video.categories.join(", ") },
        if video.tags.is_empty() { "None".to_string() } else { video.tags.join(", ") },
        if video.description.is_empty() { "(No description available)" } else { &video.description },
    );
    fs::write(&desc_path, desc_content).map_err(|e| e.to_string())?;

    let meta_path = resolve_safe_path(&folders.metadata, &[&format!("{}.json", base_name)])?;
    let mut meta_val = serde_json::to_value(video).map_err(|e| e.to_string())?;
    if let Some(obj) = meta_val.as_object_mut() {
        obj.insert("savedAt".into(), serde_json::Value::String(now_iso()));
    }
    fs::write(
        &meta_path,
        serde_json::to_string_pretty(&meta_val).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    Ok((
        desc_path.to_string_lossy().to_string(),
        meta_path.to_string_lossy().to_string(),
    ))
}

pub fn write_playlist_json_export(pl: &PlaylistWithItems, base_dir: &Path) -> Result<String, String> {
    let folders = ensure_storage_tree(base_dir)?;
    let short_id: String = pl.playlist.id.chars().take(8).collect();
    let file_name = format!("{}_{}.json", slugify_name(&pl.playlist.name, "playlist"), short_id);
    let target = resolve_safe_path(&folders.playlists, &[&file_name])?;
    let json_text = serde_json::to_string_pretty(pl).map_err(|e| e.to_string())?;
    fs::write(&target, json_text).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().to_string())
}

fn walk_folder(dir: &Path) -> (usize, u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    let mut count = 0usize;
    let mut bytes = 0u64;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            let (c, b) = walk_folder(&p);
            count += c;
            bytes += b;
        } else if p.is_file() {
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if !name.ends_with(".part") && !name.ends_with(".ytdl") {
                count += 1;
                if let Ok(meta) = p.metadata() {
                    bytes += meta.len();
                }
            }
        }
    }
    (count, bytes)
}

pub fn get_storage_usage_summary(base_dir: &Path) -> FolderUsageSummary {
    let Ok(folders) = ensure_storage_tree(base_dir) else {
        return FolderUsageSummary {
            root_path: base_dir.to_string_lossy().to_string(),
            videos_count: 0,
            audio_count: 0,
            thumbnails_count: 0,
            descriptions_count: 0,
            metadata_count: 0,
            playlists_count: 0,
            total_bytes: 0,
        };
    };
    let (vc, vb) = walk_folder(&folders.videos);
    let (ac, ab) = walk_folder(&folders.audio);
    let (tc, tb) = walk_folder(&folders.thumbnails);
    let (dc, db_) = walk_folder(&folders.descriptions);
    let (mc, mb) = walk_folder(&folders.metadata);
    let (pc, pb) = walk_folder(&folders.playlists);
    FolderUsageSummary {
        root_path: folders.root.to_string_lossy().to_string(),
        videos_count: vc,
        audio_count: ac,
        thumbnails_count: tc,
        descriptions_count: dc,
        metadata_count: mc,
        playlists_count: pc,
        total_bytes: vb + ab + tb + db_ + mb + pb,
    }
}
