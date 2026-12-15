mod db;
mod models;
mod queue;
mod security;
mod server;
mod storage;
mod youtube;

use std::path::{Path, PathBuf};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("./studiotube_data"));
            let downloads_dir = app
                .path()
                .download_dir()
                .or_else(|_| app.path().home_dir().map(|h| h.join("Downloads")))
                .unwrap_or_else(|_| PathBuf::from("."))
                .join("YouTube_Downloads");

            let db = db::Database::open(data_dir, downloads_dir)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            let settings = db.get_settings();
            let _ = storage::ensure_storage_tree(Path::new(&settings.output_directory));

            let queue = queue::QueueManager::new(db.clone());

            let mut dist_candidates: Vec<PathBuf> = Vec::new();
            if let Ok(res_dir) = app.path().resource_dir() {
                dist_candidates.push(res_dir.join("dist"));
                dist_candidates.push(res_dir.join("_up_").join("dist"));
            }
            dist_candidates.push(PathBuf::from("dist"));
            dist_candidates.push(PathBuf::from("../dist"));

            let dist_dir = dist_candidates
                .into_iter()
                .find(|p| p.join("index.html").is_file())
                .unwrap_or_else(|| PathBuf::from("../dist"));

            let port = server::start_embedded_server(db, queue.clone(), dist_dir)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

            queue.schedule();

            let app_url = format!("http://127.0.0.1:{}", port);
            let parsed_url = tauri::Url::parse(&app_url)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;

            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed_url))
                .title("StudioTube — YouTube Downloader & Playlist Manager")
                .inner_size(1440.0, 920.0)
                .min_inner_size(1024.0, 680.0)
                .center()
                .build()?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running StudioTube");
}
