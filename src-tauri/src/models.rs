use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoFormat {
    pub format_id: String,
    pub ext: String,
    pub resolution: String,
    pub height: Option<i64>,
    pub fps: Option<i64>,
    pub vcodec: Option<String>,
    pub acodec: Option<String>,
    pub filesize: Option<i64>,
    pub tbr: Option<i64>,
    pub has_video: bool,
    pub has_audio: bool,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRecord {
    pub id: String,
    pub youtube_id: String,
    pub url: String,
    pub title: String,
    pub description: String,
    pub channel_name: String,
    pub channel_url: String,
    pub channel_avatar: String,
    pub duration_seconds: i64,
    pub upload_date: String,
    pub view_count: i64,
    pub tags: Vec<String>,
    pub categories: Vec<String>,
    pub thumbnail_url: String,
    pub local_thumbnail_path: Option<String>,
    pub local_media_path: Option<String>,
    pub local_description_path: Option<String>,
    pub local_metadata_path: Option<String>,
    pub media_type: String,
    pub format_label: Option<String>,
    pub file_size_bytes: i64,
    pub is_downloaded: bool,
    pub formats: Vec<VideoFormat>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoWithPlaylists {
    #[serde(flatten)]
    pub video: VideoRecord,
    pub playlist_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedPlaylistSummary {
    pub youtube_playlist_id: String,
    pub url: String,
    pub title: String,
    pub channel_name: String,
    pub channel_url: String,
    pub description: String,
    pub thumbnail_url: String,
    pub video_count: usize,
    pub view_count: Option<i64>,
    pub entries: Vec<VideoRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedUrlResult {
    pub kind: String,
    pub video: Option<VideoRecord>,
    pub playlist: Option<InspectedPlaylistSummary>,
    pub auth_notice: Option<String>,
    pub source_engine: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistRecord {
    pub id: String,
    pub name: String,
    pub description: String,
    pub creator: String,
    pub source_url: Option<String>,
    pub youtube_playlist_id: Option<String>,
    pub cover_thumbnail: Option<String>,
    pub total_views: Option<i64>,
    pub video_count: i64,
    pub downloaded_count: i64,
    pub total_duration_seconds: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistItemRecord {
    pub item_id: String,
    pub playlist_id: String,
    pub video_id: String,
    pub position: i64,
    pub added_at: String,
    pub video: VideoRecord,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistWithItems {
    #[serde(flatten)]
    pub playlist: PlaylistRecord,
    pub items: Vec<PlaylistItemRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadJobRecord {
    pub id: String,
    pub video_id: String,
    pub playlist_id: Option<String>,
    pub playlist_name: Option<String>,
    pub url: String,
    pub title: String,
    pub channel_name: String,
    pub thumbnail_url: String,
    pub duration_seconds: i64,
    pub quality: String,
    pub format: String,
    pub audio_only: bool,
    pub status: String,
    pub progress: f64,
    pub speed_bytes_per_sec: f64,
    pub eta_seconds: Option<i64>,
    pub downloaded_bytes: i64,
    pub total_bytes: i64,
    pub retry_count: i64,
    pub error_message: Option<String>,
    pub output_path: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub max_concurrent_downloads: i64,
    pub default_quality: String,
    pub default_video_format: String,
    pub default_audio_format: String,
    pub audio_only_default: bool,
    pub output_directory: String,
    pub filename_template: String,
    pub rate_limit_kbps: i64,
    pub request_delay_seconds: i64,
    pub max_retries: i64,
    pub theme: String,
    pub has_cookies_file: bool,
    pub cookies_updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderUsageSummary {
    pub root_path: String,
    pub videos_count: usize,
    pub audio_count: usize,
    pub thumbnails_count: usize,
    pub descriptions_count: usize,
    pub metadata_count: usize,
    pub playlists_count: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSummary {
    pub total_videos: usize,
    pub downloaded_videos: usize,
    pub total_playlists: usize,
    pub active_downloads: usize,
    pub queued_downloads: usize,
    pub paused_downloads: usize,
    pub failed_downloads: usize,
    pub completed_downloads: usize,
    pub storage: FolderUsageSummary,
}
