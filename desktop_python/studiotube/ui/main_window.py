from __future__ import annotations

import threading
import urllib.request
from pathlib import Path
from typing import Any

from PySide6.QtCore import QObject, Qt, QUrl, Signal
from PySide6.QtGui import QDesktopServices, QKeySequence, QPixmap, QShortcut
from PySide6.QtWidgets import (
    QApplication,
    QCheckBox,
    QComboBox,
    QDialog,
    QDialogButtonBox,
    QFileDialog,
    QFormLayout,
    QFrame,
    QHBoxLayout,
    QHeaderView,
    QInputDialog,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QMainWindow,
    QMenu,
    QMessageBox,
    QPlainTextEdit,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSpinBox,
    QSplitter,
    QStackedWidget,
    QSystemTrayIcon,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)

from ..database import StudioDatabase
from ..download_manager import DownloadManager
from ..storage import get_storage_usage_summary, write_playlist_json_export
from ..youtube_engine import inspect_youtube_url
from .theme import (
    DARK_QSS,
    LIGHT_QSS,
    format_bytes,
    format_duration,
    format_eta,
    format_speed,
    format_views,
)


class AppSignals(QObject):
    queue_changed = Signal()
    download_completed = Signal(dict)
    download_failed = Signal(dict)
    inspect_finished = Signal(list, list)
    inspect_error = Signal(str)
    thumbnail_loaded = Signal(str, bytes)


class PlaylistListWidget(QListWidget):
    """QListWidget supporting drag-and-drop row reordering with permanent callback."""

    order_changed = Signal(list)

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setDragDropMode(QListWidget.DragDropMode.InternalMove)
        self.setDefaultDropAction(Qt.DropAction.MoveAction)
        self.setSelectionMode(QListWidget.SelectionMode.SingleSelection)
        self.setSpacing(4)

    def dropEvent(self, event) -> None:  # type: ignore[override]
        super().dropEvent(event)
        ordered_ids = []
        for i in range(self.count()):
            vid_id = self.item(i).data(Qt.ItemDataRole.UserRole)
            if vid_id:
                ordered_ids.append(vid_id)
        self.order_changed.emit(ordered_ids)


class StudioMainWindow(QMainWindow):
    def __init__(self, db: StudioDatabase, manager: DownloadManager) -> None:
        super().__init__()
        self.db = db
        self.manager = manager
        self.signals = AppSignals()
        self._thumb_cache: dict[str, QPixmap] = {}
        self._active_playlist_id: str | None = None
        self._inspected_results: list[dict[str, Any]] = []

        self.setWindowTitle("StudioTube — YouTube Downloader & Playlist Studio")
        self.resize(1360, 860)
        self.setMinimumSize(1024, 680)

        self.tray_icon = QSystemTrayIcon(self)
        if QSystemTrayIcon.isSystemTrayAvailable():
            self.tray_icon.show()

        self._wire_signals()
        self._build_shell()
        self._apply_theme()
        self._setup_shortcuts()
        self.refresh_all()

    def _wire_signals(self) -> None:
        self.manager.on_update = lambda: self.signals.queue_changed.emit()
        self.manager.on_complete = lambda job: self.signals.download_completed.emit(job)
        self.manager.on_error = lambda job: self.signals.download_failed.emit(job)

        self.signals.queue_changed.connect(self._refresh_queue_and_history)
        self.signals.download_completed.connect(self._on_download_completed)
        self.signals.download_failed.connect(self._on_download_failed)
        self.signals.inspect_finished.connect(self._on_inspect_finished)
        self.signals.inspect_error.connect(self._on_inspect_error)
        self.signals.thumbnail_loaded.connect(self._on_thumbnail_loaded)

    def _build_shell(self) -> None:
        root = QWidget()
        root_layout = QHBoxLayout(root)
        root_layout.setContentsMargins(0, 0, 0, 0)
        root_layout.setSpacing(0)

        # Sidebar
        sidebar = QWidget()
        sidebar.setObjectName("Sidebar")
        sidebar.setFixedWidth(230)
        sb_layout = QVBoxLayout(sidebar)
        sb_layout.setContentsMargins(12, 14, 12, 14)
        sb_layout.setSpacing(6)

        brand = QLabel("StudioTube")
        brand.setStyleSheet("font-size: 18px; font-weight: 700; padding: 4px 10px 14px 10px;")
        sb_layout.addWidget(brand)

        self.nav_buttons: list[QPushButton] = []
        nav_labels = [
            "Home Dashboard",
            "URL Downloader",
            "Playlist Library",
            "Download Queue",
            "Download History",
            "Video Library",
            "Settings",
        ]
        for idx, label in enumerate(nav_labels):
            btn = QPushButton(label)
            btn.setProperty("nav", "true")
            btn.clicked.connect(lambda _c=False, i=idx: self.switch_section(i))
            sb_layout.addWidget(btn)
            self.nav_buttons.append(btn)

        sb_layout.addStretch()
        shortcut_hint = QLabel("Ctrl+K Search · Alt+↑/↓ Reorder")
        shortcut_hint.setProperty("muted", "true")
        shortcut_hint.setStyleSheet("font-size: 11px; padding: 6px;")
        sb_layout.addWidget(shortcut_hint)

        # Right column: Top Bar + Stacked Views
        right_col = QWidget()
        right_layout = QVBoxLayout(right_col)
        right_layout.setContentsMargins(0, 0, 0, 0)
        right_layout.setSpacing(0)

        topbar = QWidget()
        topbar.setObjectName("TopBar")
        topbar.setFixedHeight(56)
        tb_layout = QHBoxLayout(topbar)
        tb_layout.setContentsMargins(20, 8, 20, 8)
        tb_layout.setSpacing(14)

        self.header_title = QLabel("Home Dashboard")
        self.header_title.setStyleSheet("font-size: 15px; font-weight: 600;")
        tb_layout.addWidget(self.header_title)

        tb_layout.addStretch()

        self.global_search = QLineEdit()
        self.global_search.setPlaceholderText("Search videos, playlists, or queue (Ctrl+K)...")
        self.global_search.setFixedWidth(320)
        self.global_search.textChanged.connect(self._on_search_changed)
        tb_layout.addWidget(self.global_search)

        self.theme_btn = QPushButton("Theme")
        self.theme_btn.clicked.connect(self._toggle_theme)
        tb_layout.addWidget(self.theme_btn)

        new_dl_btn = QPushButton("+ New Download")
        new_dl_btn.setProperty("primary", "true")
        new_dl_btn.clicked.connect(lambda: self.switch_section(1))
        tb_layout.addWidget(new_dl_btn)

        self.stack = QStackedWidget()
        self.stack.addWidget(self._build_dashboard_page())
        self.stack.addWidget(self._build_downloader_page())
        self.stack.addWidget(self._build_playlists_page())
        self.stack.addWidget(self._build_queue_page())
        self.stack.addWidget(self._build_history_page())
        self.stack.addWidget(self._build_library_page())
        self.stack.addWidget(self._build_settings_page())

        right_layout.addWidget(topbar)
        right_layout.addWidget(self.stack, 1)

        root_layout.addWidget(sidebar)
        root_layout.addWidget(right_col, 1)
        self.setCentralWidget(root)
        self.switch_section(0)

    def _setup_shortcuts(self) -> None:
        QShortcut(QKeySequence("Ctrl+K"), self, activated=self.global_search.setFocus)
        for i in range(7):
            QShortcut(QKeySequence(f"Ctrl+{i + 1}"), self, activated=lambda idx=i: self.switch_section(idx))

    def switch_section(self, idx: int) -> None:
        self.stack.setCurrentIndex(idx)
        for i, btn in enumerate(self.nav_buttons):
            btn.setProperty("active", "true" if i == idx else "false")
            btn.style().unpolish(btn)
            btn.style().polish(btn)
        self.header_title.setText(self.nav_buttons[idx].text())

    def _apply_theme(self) -> None:
        theme = self.db.get_settings().get("theme", "dark")
        app = QApplication.instance()
        if app:
            app.setStyleSheet(DARK_QSS if theme == "dark" else LIGHT_QSS)
        self.theme_btn.setText("Light Mode" if theme == "dark" else "Dark Mode")

    def _toggle_theme(self) -> None:
        current = self.db.get_settings().get("theme", "dark")
        self.db.update_settings({"theme": "light" if current == "dark" else "dark"})
        self._apply_theme()
        self._load_settings_form()

    def _notify(self, title: str, message: str) -> None:
        if QSystemTrayIcon.isSystemTrayAvailable():
            self.tray_icon.showMessage(title, message, QSystemTrayIcon.MessageIcon.Information, 4000)

    def _on_search_changed(self) -> None:
        self._refresh_playlists()
        self._refresh_queue_and_history()
        self._refresh_library()

    # 1. Dashboard Page
    def _build_dashboard_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 24, 24, 24)
        layout.setSpacing(18)

        hero = QFrame()
        hero.setProperty("card", "true")
        hl = QVBoxLayout(hero)
        hl.setContentsMargins(20, 20, 20, 20)
        hl.setSpacing(10)

        h_title = QLabel("Capture, inspect, and organize YouTube media locally")
        h_title.setStyleSheet("font-size: 18px; font-weight: 700;")
        h_sub = QLabel("Paste any YouTube video or playlist URL to inspect metadata, choose format, and archive neatly.")
        h_sub.setProperty("muted", "true")
        hl.addWidget(h_title)
        hl.addWidget(h_sub)

        row = QHBoxLayout()
        self.dash_quick_url = QLineEdit()
        self.dash_quick_url.setPlaceholderText("https://www.youtube.com/watch?v=... or playlist?list=...")
        self.dash_quick_url.returnPressed.connect(self._dash_inspect_now)
        go_btn = QPushButton("Inspect URL")
        go_btn.setProperty("primary", "true")
        go_btn.clicked.connect(self._dash_inspect_now)
        row.addWidget(self.dash_quick_url, 1)
        row.addWidget(go_btn)
        hl.addLayout(row)
        layout.addWidget(hero)

        # Stats cards
        stats_row = QHBoxLayout()
        stats_row.setSpacing(12)
        self.stat_labels: dict[str, QLabel] = {}
        for key, label in [
            ("downloaded", "Downloaded Media"),
            ("playlists", "Custom Playlists"),
            ("queue", "Active / Queued"),
            ("storage", "Archive Storage"),
        ]:
            card = QFrame()
            card.setProperty("card", "true")
            cl = QVBoxLayout(card)
            cl.setContentsMargins(16, 14, 16, 14)
            k_lbl = QLabel(label)
            k_lbl.setProperty("muted", "true")
            v_lbl = QLabel("0")
            v_lbl.setStyleSheet("font-size: 20px; font-weight: 700;")
            cl.addWidget(k_lbl)
            cl.addWidget(v_lbl)
            stats_row.addWidget(card)
            self.stat_labels[key] = v_lbl
        layout.addLayout(stats_row)

        # Folder breakdown card
        folder_card = QFrame()
        folder_card.setProperty("card", "true")
        fl = QVBoxLayout(folder_card)
        fl.setContentsMargins(18, 16, 18, 16)
        fl.setSpacing(8)
        f_head = QLabel("Organized YouTube_Downloads Archive")
        f_head.setStyleSheet("font-weight: 600; font-size: 14px;")
        self.folder_summary_label = QLabel("")
        self.folder_summary_label.setWordWrap(True)
        self.folder_summary_label.setProperty("muted", "true")
        open_dir_btn = QPushButton("Open Downloads Folder")
        open_dir_btn.clicked.connect(
            lambda: QDesktopServices.openUrl(QUrl.fromLocalFile(self.db.get_settings()["output_directory"]))
        )
        fl.addWidget(f_head)
        fl.addWidget(self.folder_summary_label)
        fl.addWidget(open_dir_btn, 0, Qt.AlignmentFlag.AlignLeft)
        layout.addWidget(folder_card)
        layout.addStretch()
        return page

    def _dash_inspect_now(self) -> None:
        url = self.dash_quick_url.text().strip()
        if not url:
            return
        self.dash_quick_url.clear()
        self.dl_urls_input.setPlainText(url)
        self.switch_section(1)
        self._inspect_urls()

    # 2. URL Downloader Page
    def _build_downloader_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 24, 24, 24)
        layout.setSpacing(14)

        top_card = QFrame()
        top_card.setProperty("card", "true")
        tl = QVBoxLayout(top_card)
        tl.setContentsMargins(18, 16, 18, 16)
        tl.setSpacing(10)

        lbl = QLabel("Paste one or multiple YouTube video or playlist URLs (one per line):")
        lbl.setStyleSheet("font-weight: 600;")
        self.dl_urls_input = QPlainTextEdit()
        self.dl_urls_input.setFixedHeight(84)
        self.dl_urls_input.setPlaceholderText(
            "https://www.youtube.com/watch?v=aqz-KE-bpKQ\nhttps://www.youtube.com/playlist?list=PL6B3937A5D230E335"
        )

        controls = QHBoxLayout()
        self.inspect_btn = QPushButton("Inspect & Preview")
        self.inspect_btn.setProperty("primary", "true")
        self.inspect_btn.clicked.connect(self._inspect_urls)
        controls.addWidget(self.inspect_btn)

        controls.addWidget(QLabel("Target Playlist:"))
        self.dl_target_playlist = QComboBox()
        self.dl_target_playlist.setMinimumWidth(200)
        controls.addWidget(self.dl_target_playlist)
        controls.addStretch()

        self.dl_status_label = QLabel("")
        self.dl_status_label.setProperty("muted", "true")
        controls.addWidget(self.dl_status_label)

        tl.addWidget(lbl)
        tl.addWidget(self.dl_urls_input)
        tl.addLayout(controls)
        layout.addWidget(top_card)

        self.dl_scroll = QScrollArea()
        self.dl_scroll.setWidgetResizable(True)
        self.dl_scroll.setFrameShape(QFrame.Shape.NoFrame)
        self.dl_results_container = QWidget()
        self.dl_results_layout = QVBoxLayout(self.dl_results_container)
        self.dl_results_layout.setContentsMargins(0, 0, 0, 0)
        self.dl_results_layout.setSpacing(12)
        self.dl_results_layout.addStretch()
        self.dl_scroll.setWidget(self.dl_results_container)
        layout.addWidget(self.dl_scroll, 1)
        return page

    def _inspect_urls(self) -> None:
        raw = self.dl_urls_input.toPlainText()
        urls = [line.strip() for line in raw.splitlines() if line.strip()]
        if not urls:
            QMessageBox.warning(self, "No URL", "Paste at least one YouTube URL first.")
            return
        self.inspect_btn.setEnabled(False)
        self.inspect_btn.setText("Inspecting...")
        self.dl_status_label.setText("Fetching YouTube metadata...")

        def worker() -> None:
            results, errors = [], []
            for u in urls[:20]:
                try:
                    results.append(inspect_youtube_url(self.db, u))
                except Exception as exc:
                    errors.append(f"{u}: {exc}")
            if results or not errors:
                self.signals.inspect_finished.emit(results, errors)
            else:
                self.signals.inspect_error.emit("\n".join(errors))

        threading.Thread(target=worker, daemon=True).start()

    def _on_inspect_error(self, msg: str) -> None:
        self.inspect_btn.setEnabled(True)
        self.inspect_btn.setText("Inspect & Preview")
        self.dl_status_label.setText("")
        QMessageBox.critical(self, "Inspection Failed", msg)

    def _on_inspect_finished(self, results: list[dict[str, Any]], errors: list[str]) -> None:
        self.inspect_btn.setEnabled(True)
        self.inspect_btn.setText("Inspect & Preview")
        self.dl_status_label.setText(f"{len(results)} item(s) loaded")
        if errors:
            QMessageBox.warning(self, "Partial Errors", "\n".join(errors))

        self._inspected_results = results
        while self.dl_results_layout.count() > 1:
            item = self.dl_results_layout.takeAt(0)
            if item.widget():
                item.widget().deleteLater()

        settings = self.db.get_settings()
        for res in results:
            if res.get("kind") == "video" and res.get("video"):
                card = self._create_video_preview_card(res["video"], res.get("auth_notice"), settings)
                self.dl_results_layout.insertWidget(self.dl_results_layout.count() - 1, card)
            elif res.get("kind") == "playlist" and res.get("playlist"):
                card = self._create_playlist_preview_card(res["playlist"], res.get("auth_notice"), settings)
                self.dl_results_layout.insertWidget(self.dl_results_layout.count() - 1, card)
        self.refresh_all()

    def _create_video_preview_card(self, video: dict[str, Any], auth_notice: str | None, settings: dict[str, Any]) -> QFrame:
        card = QFrame()
        card.setProperty("card", "true")
        hl = QHBoxLayout(card)
        hl.setContentsMargins(16, 16, 16, 16)
        hl.setSpacing(16)

        thumb_lbl = QLabel()
        thumb_lbl.setFixedSize(260, 146)
        thumb_lbl.setAlignment(Qt.AlignmentFlag.AlignCenter)
        thumb_lbl.setStyleSheet("background-color: #202020; border-radius: 8px;")
        self._load_pixmap_into(thumb_lbl, video.get("local_thumbnail_path") or video.get("thumbnail_url") or "")
        hl.addWidget(thumb_lbl)

        info_col = QVBoxLayout()
        info_col.setSpacing(6)
        title_lbl = QLabel(video["title"])
        title_lbl.setWordWrap(True)
        title_lbl.setStyleSheet("font-size: 15px; font-weight: 600;")
        meta_lbl = QLabel(
            f"{video.get('channel_name') or 'Unknown'} · {format_duration(video.get('duration_seconds'))} · "
            f"{format_views(video.get('view_count'))} · {video.get('upload_date') or '—'}"
        )
        meta_lbl.setProperty("muted", "true")
        info_col.addWidget(title_lbl)
        info_col.addWidget(meta_lbl)

        if video.get("tags"):
            tags_lbl = QLabel("Tags: " + " · ".join(video["tags"][:8]))
            tags_lbl.setWordWrap(True)
            tags_lbl.setProperty("muted", "true")
            info_col.addWidget(tags_lbl)

        desc = QPlainTextEdit(video.get("description") or "No description available.")
        desc.setReadOnly(True)
        desc.setFixedHeight(70)
        info_col.addWidget(desc)

        if auth_notice:
            warn = QLabel(auth_notice)
            warn.setWordWrap(True)
            warn.setStyleSheet("color: #f59e0b; font-size: 12px;")
            info_col.addWidget(warn)

        ctrl_row = QHBoxLayout()
        audio_chk = QCheckBox("Audio Only")
        audio_chk.setChecked(settings["audio_only_default"])

        qual_combo = QComboBox()
        formats = [f for f in (video.get("formats") or []) if f.get("has_video")]
        if formats:
            for f in formats:
                qual_combo.addItem(f["label"], f["resolution"])
        else:
            for q in ("2160p", "1080p", "720p", "480p"):
                qual_combo.addItem(q, q)

        fmt_combo = QComboBox()
        fmt_combo.addItems(["mp4", "mkv", "webm", "mp3", "m4a", "opus"])
        fmt_combo.setCurrentText(settings["default_audio_format"] if settings["audio_only_default"] else settings["default_video_format"])

        q_btn = QPushButton("Queue Download")
        q_btn.setProperty("primary", "true")

        def enqueue_single() -> None:
            pl_id = self.dl_target_playlist.currentData()
            if pl_id:
                self.db.add_video_to_playlist(pl_id, video["id"])
            self.manager.enqueue(
                [
                    {
                        "video_id": video["id"],
                        "playlist_id": pl_id,
                        "quality": qual_combo.currentData() or settings["default_quality"],
                        "format": fmt_combo.currentText(),
                        "audio_only": audio_chk.isChecked(),
                    }
                ]
            )
            self._notify("Queued Download", video["title"])
            self.switch_section(3)

        q_btn.clicked.connect(enqueue_single)
        ctrl_row.addWidget(audio_chk)
        ctrl_row.addWidget(qual_combo)
        ctrl_row.addWidget(fmt_combo)
        ctrl_row.addStretch()
        ctrl_row.addWidget(q_btn)
        info_col.addLayout(ctrl_row)

        hl.addLayout(info_col, 1)
        return card

    def _create_playlist_preview_card(self, pl: dict[str, Any], auth_notice: str | None, settings: dict[str, Any]) -> QFrame:
        card = QFrame()
        card.setProperty("card", "true")
        vl = QVBoxLayout(card)
        vl.setContentsMargins(18, 16, 18, 16)
        vl.setSpacing(10)

        head = QHBoxLayout()
        title_lbl = QLabel(f"Playlist: {pl['title']} ({len(pl.get('entries', []))} videos)")
        title_lbl.setStyleSheet("font-size: 16px; font-weight: 700;")
        head.addWidget(title_lbl)
        head.addStretch()

        audio_chk = QCheckBox("Audio Only")
        save_btn = QPushButton("Save Playlist")
        dl_btn = QPushButton("Import & Download All")
        dl_btn.setProperty("primary", "true")
        head.addWidget(audio_chk)
        head.addWidget(save_btn)
        head.addWidget(dl_btn)
        vl.addLayout(head)

        if auth_notice:
            warn = QLabel(auth_notice)
            warn.setWordWrap(True)
            warn.setStyleSheet("color: #f59e0b; font-size: 12px;")
            vl.addWidget(warn)

        entries_list = QListWidget()
        entries_list.setFixedHeight(200)
        for e in pl.get("entries", []):
            item = QListWidgetItem(f"{e['title']} · {e.get('channel_name', '')} · {format_duration(e.get('duration_seconds'))}")
            item.setData(Qt.ItemDataRole.UserRole, e["id"])
            item.setCheckState(Qt.CheckState.Checked)
            entries_list.addItem(item)
        vl.addWidget(entries_list)

        def do_import(start_download: bool) -> None:
            chosen_ids = []
            for i in range(entries_list.count()):
                it = entries_list.item(i)
                if it.checkState() == Qt.CheckState.Checked:
                    chosen_ids.append(it.data(Qt.ItemDataRole.UserRole))
            if not chosen_ids:
                return
            created = self.db.create_playlist(
                name=pl["title"],
                description=pl.get("description", ""),
                creator=pl.get("channel_name", "YouTube"),
                source_url=pl.get("url"),
                youtube_playlist_id=pl.get("youtube_playlist_id"),
                cover_thumbnail=pl.get("thumbnail_url"),
                total_views=pl.get("view_count"),
            )
            for vid_id in chosen_ids:
                self.db.add_video_to_playlist(created["id"], vid_id)
            full_pl = self.db.get_playlist_with_items(created["id"])
            if full_pl:
                write_playlist_json_export(full_pl, settings["output_directory"])
            self._active_playlist_id = created["id"]
            self.refresh_all()

            if start_download:
                self.manager.enqueue(
                    [
                        {"video_id": vid_id, "playlist_id": created["id"], "audio_only": audio_chk.isChecked()}
                        for vid_id in chosen_ids
                    ]
                )
                self._notify("Playlist Queued", f"{created['name']} ({len(chosen_ids)} videos)")
                self.switch_section(3)
            else:
                self._notify("Playlist Saved", created["name"])
                self.switch_section(2)

        save_btn.clicked.connect(lambda: do_import(False))
        dl_btn.clicked.connect(lambda: do_import(True))
        return card

    # 3. Split-View Playlist Library Page
    def _build_playlists_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 20, 24, 20)
        layout.setSpacing(12)

        top_row = QHBoxLayout()
        top_row.addWidget(QLabel("Select Playlist:"))
        self.pl_selector = QComboBox()
        self.pl_selector.setMinimumWidth(260)
        self.pl_selector.currentIndexChanged.connect(self._on_playlist_selected)
        top_row.addWidget(self.pl_selector)
        top_row.addStretch()

        new_pl_btn = QPushButton("+ New Playlist")
        new_pl_btn.setProperty("primary", "true")
        new_pl_btn.clicked.connect(self._create_playlist_dialog)
        top_row.addWidget(new_pl_btn)
        layout.addLayout(top_row)

        splitter = QSplitter(Qt.Orientation.Horizontal)

        # Left Pinned Cover Card
        left_card = QFrame()
        left_card.setProperty("card", "true")
        left_card.setFixedWidth(330)
        ll = QVBoxLayout(left_card)
        ll.setContentsMargins(18, 18, 18, 18)
        ll.setSpacing(10)

        self.pl_cover_lbl = QLabel("No Playlist")
        self.pl_cover_lbl.setFixedSize(294, 165)
        self.pl_cover_lbl.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.pl_cover_lbl.setStyleSheet("background-color: #202020; border-radius: 10px;")
        ll.addWidget(self.pl_cover_lbl)

        self.pl_title_lbl = QLabel("Select or create a playlist")
        self.pl_title_lbl.setWordWrap(True)
        self.pl_title_lbl.setStyleSheet("font-size: 17px; font-weight: 700;")
        self.pl_meta_lbl = QLabel("")
        self.pl_meta_lbl.setWordWrap(True)
        self.pl_meta_lbl.setProperty("muted", "true")
        self.pl_desc_lbl = QLabel("")
        self.pl_desc_lbl.setWordWrap(True)
        self.pl_desc_lbl.setProperty("muted", "true")
        ll.addWidget(self.pl_title_lbl)
        ll.addWidget(self.pl_meta_lbl)
        ll.addWidget(self.pl_desc_lbl)

        act_row = QHBoxLayout()
        self.pl_play_all_btn = QPushButton("Play All")
        self.pl_play_all_btn.clicked.connect(self._play_active_playlist)
        self.pl_dl_all_btn = QPushButton("Download All")
        self.pl_dl_all_btn.setProperty("primary", "true")
        self.pl_dl_all_btn.clicked.connect(self._download_active_playlist)
        act_row.addWidget(self.pl_play_all_btn)
        act_row.addWidget(self.pl_dl_all_btn)
        ll.addLayout(act_row)

        mgmt_row = QHBoxLayout()
        rename_btn = QPushButton("Rename")
        rename_btn.clicked.connect(self._rename_active_playlist)
        add_vid_btn = QPushButton("Add Videos")
        add_vid_btn.clicked.connect(self._add_videos_to_active_playlist)
        del_btn = QPushButton("Delete")
        del_btn.clicked.connect(self._delete_active_playlist)
        mgmt_row.addWidget(rename_btn)
        mgmt_row.addWidget(add_vid_btn)
        mgmt_row.addWidget(del_btn)
        ll.addLayout(mgmt_row)
        ll.addStretch()

        # Right Track List (Drag & Drop + Context Menu + Up/Down)
        right_panel = QWidget()
        rl = QVBoxLayout(right_panel)
        rl.setContentsMargins(12, 0, 0, 0)
        rl.setSpacing(8)

        hint = QLabel("Drag and drop rows or select a row and click Up / Down (Alt+↑ / Alt+↓) to save custom order permanently.")
        hint.setProperty("muted", "true")
        rl.addWidget(hint)

        self.pl_tracks_list = PlaylistListWidget()
        self.pl_tracks_list.order_changed.connect(self._on_playlist_reordered)
        self.pl_tracks_list.setContextMenuPolicy(Qt.ContextMenuPolicy.CustomContextMenu)
        self.pl_tracks_list.customContextMenuRequested.connect(self._on_playlist_context_menu)
        self.pl_tracks_list.itemDoubleClicked.connect(self._on_playlist_item_activated)
        rl.addWidget(self.pl_tracks_list, 1)

        order_row = QHBoxLayout()
        up_btn = QPushButton("Move Up")
        up_btn.clicked.connect(lambda: self._nudge_selected_track(-1))
        down_btn = QPushButton("Move Down")
        down_btn.clicked.connect(lambda: self._nudge_selected_track(1))
        order_row.addWidget(up_btn)
        order_row.addWidget(down_btn)
        order_row.addStretch()
        rl.addLayout(order_row)

        QShortcut(QKeySequence("Alt+Up"), self.pl_tracks_list, activated=lambda: self._nudge_selected_track(-1))
        QShortcut(QKeySequence("Alt+Down"), self.pl_tracks_list, activated=lambda: self._nudge_selected_track(1))

        splitter.addWidget(left_card)
        splitter.addWidget(right_panel)
        splitter.setStretchFactor(1, 1)
        layout.addWidget(splitter, 1)
        return page

    def _on_playlist_selected(self) -> None:
        pl_id = self.pl_selector.currentData()
        if pl_id:
            self._active_playlist_id = pl_id
            self._render_active_playlist()

    def _render_active_playlist(self) -> None:
        self.pl_tracks_list.clear()
        if not self._active_playlist_id:
            self.pl_title_lbl.setText("No Playlists Yet")
            self.pl_meta_lbl.setText("Create a custom playlist or import one from YouTube.")
            self.pl_desc_lbl.clear()
            return

        pl = self.db.get_playlist_with_items(self._active_playlist_id)
        if not pl:
            return

        self.pl_title_lbl.setText(pl["name"])
        views_txt = f" · {format_views(pl['total_views'])}" if pl.get("total_views") else ""
        self.pl_meta_lbl.setText(
            f"{pl['creator']} · {pl['video_count']} videos · {pl['downloaded_count']} downloaded · "
            f"{format_duration(pl['total_duration_seconds'])}{views_txt}"
        )
        self.pl_desc_lbl.setText(pl.get("description") or "")
        self._load_pixmap_into(self.pl_cover_lbl, pl.get("cover_thumbnail") or "")

        q = self.global_search.text().strip().lower()
        for idx, item in enumerate(pl["items"], start=1):
            v = item["video"]
            if q and q not in v["title"].lower() and q not in v.get("channel_name", "").lower():
                continue
            status = "Downloaded" if v["is_downloaded"] else "Not downloaded"
            row_text = (
                f"{idx:02d}.  {v['title']}\n"
                f"      {v.get('channel_name') or 'Unknown'} · {format_duration(v.get('duration_seconds'))} · {status}"
            )
            li = QListWidgetItem(row_text)
            li.setData(Qt.ItemDataRole.UserRole, v["id"])
            self.pl_tracks_list.addItem(li)

    def _on_playlist_reordered(self, ordered_video_ids: list[str]) -> None:
        if not self._active_playlist_id or not ordered_video_ids:
            return
        self.db.reorder_playlist_items(self._active_playlist_id, ordered_video_ids)
        pl = self.db.get_playlist_with_items(self._active_playlist_id)
        if pl:
            write_playlist_json_export(pl, self.db.get_settings()["output_directory"])
        self._render_active_playlist()

    def _nudge_selected_track(self, delta: int) -> None:
        if not self._active_playlist_id:
            return
        row = self.pl_tracks_list.currentRow()
        if row < 0:
            return
        target = row + delta
        if target < 0 or target >= self.pl_tracks_list.count():
            return
        ids = [self.pl_tracks_list.item(i).data(Qt.ItemDataRole.UserRole) for i in range(self.pl_tracks_list.count())]
        ids[row], ids[target] = ids[target], ids[row]
        self.db.reorder_playlist_items(self._active_playlist_id, ids)
        pl = self.db.get_playlist_with_items(self._active_playlist_id)
        if pl:
            write_playlist_json_export(pl, self.db.get_settings()["output_directory"])
        self._render_active_playlist()
        self.pl_tracks_list.setCurrentRow(target)

    def _on_playlist_context_menu(self, pos) -> None:
        item = self.pl_tracks_list.itemAt(pos)
        if not item or not self._active_playlist_id:
            return
        video_id = item.data(Qt.ItemDataRole.UserRole)
        video = self.db.get_video_by_id(video_id)
        if not video:
            return

        menu = QMenu(self)
        if video["is_downloaded"] and video.get("local_media_path"):
            menu.addAction("Play Local Media", lambda: QDesktopServices.openUrl(QUrl.fromLocalFile(video["local_media_path"])))
        menu.addAction(
            "Download Video",
            lambda: self.manager.enqueue([{"video_id": video_id, "playlist_id": self._active_playlist_id, "audio_only": False}]),
        )
        menu.addAction(
            "Download Audio Only",
            lambda: self.manager.enqueue([{"video_id": video_id, "playlist_id": self._active_playlist_id, "audio_only": True}]),
        )

        other_playlists = [p for p in self.db.list_playlists() if p["id"] != self._active_playlist_id]
        if other_playlists:
            add_sub = menu.addMenu("Add to Another Playlist")
            move_sub = menu.addMenu("Move to Playlist")
            for target_pl in other_playlists:
                add_sub.addAction(
                    target_pl["name"],
                    lambda _c=False, tid=target_pl["id"]: self._copy_to_playlist(tid, video_id),
                )
                move_sub.addAction(
                    target_pl["name"],
                    lambda _c=False, tid=target_pl["id"]: self._move_to_playlist(tid, video_id),
                )

        menu.addSeparator()
        menu.addAction("Remove from Playlist (Keep Media)", lambda: self._remove_from_playlist(video_id))
        menu.exec(self.pl_tracks_list.mapToGlobal(pos))

    def _copy_to_playlist(self, target_id: str, video_id: str) -> None:
        _, dup = self.db.add_video_to_playlist(target_id, video_id)
        pl = self.db.get_playlist_with_items(target_id)
        if pl:
            write_playlist_json_export(pl, self.db.get_settings()["output_directory"])
        self._notify("Playlist Updated", "Already in target playlist." if dup else "Added to playlist.")
        self.refresh_all()

    def _move_to_playlist(self, target_id: str, video_id: str) -> None:
        if not self._active_playlist_id:
            return
        self.db.move_video_between_playlists(self._active_playlist_id, target_id, video_id)
        out_dir = self.db.get_settings()["output_directory"]
        for pid in (self._active_playlist_id, target_id):
            pl = self.db.get_playlist_with_items(pid)
            if pl:
                write_playlist_json_export(pl, out_dir)
        self.refresh_all()

    def _remove_from_playlist(self, video_id: str) -> None:
        if not self._active_playlist_id:
            return
        self.db.remove_video_from_playlist(self._active_playlist_id, video_id)
        pl = self.db.get_playlist_with_items(self._active_playlist_id)
        if pl:
            write_playlist_json_export(pl, self.db.get_settings()["output_directory"])
        self.refresh_all()

    def _on_playlist_item_activated(self, item: QListWidgetItem) -> None:
        vid = self.db.get_video_by_id(item.data(Qt.ItemDataRole.UserRole))
        if vid and vid["is_downloaded"] and vid.get("local_media_path"):
            QDesktopServices.openUrl(QUrl.fromLocalFile(vid["local_media_path"]))

    def _play_active_playlist(self) -> None:
        if not self._active_playlist_id:
            return
        pl = self.db.get_playlist_with_items(self._active_playlist_id)
        if not pl:
            return
        downloaded = [it["video"]["local_media_path"] for it in pl["items"] if it["video"]["is_downloaded"] and it["video"].get("local_media_path")]
        if not downloaded:
            QMessageBox.information(self, "No Local Media", "Download videos in this playlist first to play them.")
            return
        # Write M3U playlist for system media player
        m3u_path = Path(self.db.get_settings()["output_directory"]) / "Playlists" / f"{pl['id'][:8]}_play_all.m3u"
        m3u_path.write_text("#EXTM3U\n" + "\n".join(downloaded) + "\n", encoding="utf-8")
        QDesktopServices.openUrl(QUrl.fromLocalFile(str(m3u_path)))

    def _download_active_playlist(self) -> None:
        if not self._active_playlist_id:
            return
        pl = self.db.get_playlist_with_items(self._active_playlist_id)
        if not pl:
            return
        items = [
            {"video_id": it["video_id"], "playlist_id": pl["id"]}
            for it in pl["items"]
            if not it["video"]["is_downloaded"]
        ]
        if not items:
            QMessageBox.information(self, "Already Downloaded", "All videos in this playlist are saved locally.")
            return
        self.manager.enqueue(items)
        self._notify("Playlist Queued", f"{len(items)} download(s) added to queue.")
        self.switch_section(3)

    def _create_playlist_dialog(self) -> None:
        name, ok = QInputDialog.getText(self, "New Playlist", "Playlist name:")
        if ok and name.strip():
            created = self.db.create_playlist(name=name.strip())
            write_playlist_json_export(created, self.db.get_settings()["output_directory"])
            self._active_playlist_id = created["id"]
            self.refresh_all()

    def _rename_active_playlist(self) -> None:
        if not self._active_playlist_id:
            return
        pl = self.db.get_playlist_with_items(self._active_playlist_id)
        if not pl:
            return
        name, ok = QInputDialog.getText(self, "Rename Playlist", "New name:", text=pl["name"])
        if ok and name.strip():
            updated = self.db.update_playlist(pl["id"], name=name.strip())
            if updated:
                write_playlist_json_export(updated, self.db.get_settings()["output_directory"])
            self.refresh_all()

    def _add_videos_to_active_playlist(self) -> None:
        if not self._active_playlist_id:
            return
        pl = self.db.get_playlist_with_items(self._active_playlist_id)
        if not pl:
            return
        existing_ids = {it["video_id"] for it in pl["items"]}
        all_vids = self.db.list_videos()
        dlg = QDialog(self)
        dlg.setWindowTitle(f"Add Videos to {pl['name']}")
        dlg.resize(460, 420)
        dl = QVBoxLayout(dlg)
        lw = QListWidget()
        for v in all_vids:
            it = QListWidgetItem(v["title"])
            it.setData(Qt.ItemDataRole.UserRole, v["id"])
            if v["id"] in existing_ids:
                it.setFlags(it.flags() & ~Qt.ItemFlag.ItemIsEnabled)
                it.setText(f"[Already in playlist] {v['title']}")
            else:
                it.setCheckState(Qt.CheckState.Unchecked)
            lw.addItem(it)
        dl.addWidget(lw)
        btns = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        btns.accepted.connect(dlg.accept)
        btns.rejected.connect(dlg.reject)
        dl.addWidget(btns)
        if dlg.exec() == QDialog.DialogCode.Accepted:
            for i in range(lw.count()):
                it = lw.item(i)
                if it.checkState() == Qt.CheckState.Checked:
                    self.db.add_video_to_playlist(pl["id"], it.data(Qt.ItemDataRole.UserRole))
            updated = self.db.get_playlist_with_items(pl["id"])
            if updated:
                write_playlist_json_export(updated, self.db.get_settings()["output_directory"])
            self.refresh_all()

    def _delete_active_playlist(self) -> None:
        if not self._active_playlist_id:
            return
        if QMessageBox.question(self, "Delete Playlist", "Delete this playlist? Downloaded media files will be kept.") == QMessageBox.StandardButton.Yes:
            self.db.delete_playlist(self._active_playlist_id)
            self._active_playlist_id = None
            self.refresh_all()

    # 4. Download Queue & 5. Download History Pages
    def _build_queue_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 20, 24, 20)
        layout.setSpacing(12)

        bar = QHBoxLayout()
        pause_all = QPushButton("Pause All")
        resume_all = QPushButton("Resume All")
        retry_failed = QPushButton("Retry Failed")
        pause_all.clicked.connect(lambda: [self.manager.pause(j["id"]) for j in self.db.list_download_jobs() if j["status"] in ("downloading", "queued")])
        resume_all.clicked.connect(lambda: [self.manager.resume(j["id"]) for j in self.db.list_download_jobs() if j["status"] == "paused"])
        retry_failed.clicked.connect(lambda: [self.manager.retry(j["id"]) for j in self.db.list_download_jobs() if j["status"] == "failed"])
        bar.addWidget(pause_all)
        bar.addWidget(resume_all)
        bar.addWidget(retry_failed)
        bar.addStretch()
        layout.addLayout(bar)

        self.queue_table = QTableWidget(0, 7)
        self.queue_table.setHorizontalHeaderLabels(["Title", "Status", "Progress", "Speed", "ETA", "Size", "Actions"])
        self.queue_table.horizontalHeader().setSectionResizeMode(0, QHeaderView.ResizeMode.Stretch)
        self.queue_table.verticalHeader().setVisible(False)
        layout.addWidget(self.queue_table, 1)
        return page

    def _build_history_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 20, 24, 20)
        layout.setSpacing(12)

        bar = QHBoxLayout()
        clear_btn = QPushButton("Clear History")
        clear_btn.clicked.connect(lambda: (self.db.clear_finished_history(), self._refresh_queue_and_history()))
        bar.addStretch()
        bar.addWidget(clear_btn)
        layout.addLayout(bar)

        self.history_table = QTableWidget(0, 5)
        self.history_table.setHorizontalHeaderLabels(["Title", "Status", "Quality / Format", "Size", "Actions"])
        self.history_table.horizontalHeader().setSectionResizeMode(0, QHeaderView.ResizeMode.Stretch)
        self.history_table.verticalHeader().setVisible(False)
        layout.addWidget(self.history_table, 1)
        return page

    def _refresh_queue_and_history(self) -> None:
        jobs = self.db.list_download_jobs()
        q = self.global_search.text().strip().lower()
        if q:
            jobs = [j for j in jobs if q in j["title"].lower() or q in (j.get("channel_name") or "").lower()]

        queue_jobs = [j for j in jobs if j["status"] in ("downloading", "queued", "paused", "failed")]
        hist_jobs = [j for j in jobs if j["status"] in ("completed", "failed", "canceled")]

        self.queue_table.setRowCount(len(queue_jobs))
        for r, job in enumerate(queue_jobs):
            self.queue_table.setRowHeight(r, 46)
            self.queue_table.setItem(r, 0, QTableWidgetItem(job["title"]))
            self.queue_table.setItem(r, 1, QTableWidgetItem(job["status"].capitalize()))

            pbar = QProgressBar()
            pbar.setValue(int(job["progress"]))
            self.queue_table.setCellWidget(r, 2, pbar)
            self.queue_table.setItem(r, 3, QTableWidgetItem(format_speed(job["speed_bytes_per_sec"])))
            self.queue_table.setItem(r, 4, QTableWidgetItem(format_eta(job["eta_seconds"])))
            self.queue_table.setItem(
                r,
                5,
                QTableWidgetItem(
                    f"{format_bytes(job['downloaded_bytes'])} / {format_bytes(job['total_bytes'])}"
                    if job["total_bytes"] > 0
                    else format_bytes(job["downloaded_bytes"])
                ),
            )

            actions = QWidget()
            al = QHBoxLayout(actions)
            al.setContentsMargins(4, 2, 4, 2)
            al.setSpacing(4)
            jid = job["id"]
            if job["status"] in ("downloading", "queued"):
                b = QPushButton("Pause")
                b.clicked.connect(lambda _c=False, i=jid: self.manager.pause(i))
                al.addWidget(b)
            elif job["status"] == "paused":
                b = QPushButton("Resume")
                b.setProperty("primary", "true")
                b.clicked.connect(lambda _c=False, i=jid: self.manager.resume(i))
                al.addWidget(b)
            elif job["status"] == "failed":
                b = QPushButton("Retry")
                b.clicked.connect(lambda _c=False, i=jid: self.manager.retry(i))
                al.addWidget(b)
            c = QPushButton("Cancel")
            c.clicked.connect(lambda _c=False, i=jid: self.manager.cancel(i))
            al.addWidget(c)
            self.queue_table.setCellWidget(r, 6, actions)

        self.history_table.setRowCount(len(hist_jobs))
        for r, job in enumerate(hist_jobs):
            self.history_table.setRowHeight(r, 42)
            self.history_table.setItem(r, 0, QTableWidgetItem(job["title"]))
            self.history_table.setItem(r, 1, QTableWidgetItem(job["status"].capitalize()))
            self.history_table.setItem(r, 2, QTableWidgetItem(f"{job['quality']} · {job['format'].upper()}"))
            self.history_table.setItem(r, 3, QTableWidgetItem(format_bytes(job["total_bytes"])))
            actions = QWidget()
            al = QHBoxLayout(actions)
            al.setContentsMargins(4, 2, 4, 2)
            jid = job["id"]
            if job["status"] in ("failed", "canceled"):
                b = QPushButton("Retry")
                b.clicked.connect(lambda _c=False, i=jid: self.manager.retry(i))
                al.addWidget(b)
            rm = QPushButton("Remove")
            rm.clicked.connect(lambda _c=False, i=jid: (self.db.delete_download_job(i), self._refresh_queue_and_history()))
            al.addWidget(rm)
            self.history_table.setCellWidget(r, 4, actions)

    # 6. Video Library Page
    def _build_library_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 20, 24, 20)
        layout.setSpacing(12)

        top = QHBoxLayout()
        self.lib_filter = QComboBox()
        self.lib_filter.addItems(["All Media", "Downloaded Only", "Video", "Audio"])
        self.lib_filter.currentIndexChanged.connect(self._refresh_library)
        self.lib_sort = QComboBox()
        self.lib_sort.addItems(["Most Recent", "Title (A-Z)", "Longest Duration", "Largest File"])
        self.lib_sort.currentIndexChanged.connect(self._refresh_library)
        top.addWidget(self.lib_filter)
        top.addWidget(self.lib_sort)
        top.addStretch()
        layout.addLayout(top)

        self.library_table = QTableWidget(0, 6)
        self.library_table.setHorizontalHeaderLabels(["Title", "Channel", "Duration", "Size", "Status", "Actions"])
        self.library_table.horizontalHeader().setSectionResizeMode(0, QHeaderView.ResizeMode.Stretch)
        self.library_table.verticalHeader().setVisible(False)
        layout.addWidget(self.library_table, 1)
        return page

    def _refresh_library(self) -> None:
        vids = self.db.list_videos()
        q = self.global_search.text().strip().lower()
        mode = self.lib_filter.currentText()
        if mode == "Downloaded Only":
            vids = [v for v in vids if v["is_downloaded"]]
        elif mode == "Video":
            vids = [v for v in vids if v["media_type"] == "video"]
        elif mode == "Audio":
            vids = [v for v in vids if v["media_type"] == "audio"]
        if q:
            vids = [v for v in vids if q in v["title"].lower() or q in v["channel_name"].lower()]

        sort_mode = self.lib_sort.currentText()
        if sort_mode == "Title (A-Z)":
            vids.sort(key=lambda x: x["title"].lower())
        elif sort_mode == "Longest Duration":
            vids.sort(key=lambda x: x["duration_seconds"], reverse=True)
        elif sort_mode == "Largest File":
            vids.sort(key=lambda x: x["file_size_bytes"], reverse=True)

        self.library_table.setRowCount(len(vids))
        for r, v in enumerate(vids):
            self.library_table.setRowHeight(r, 42)
            self.library_table.setItem(r, 0, QTableWidgetItem(v["title"]))
            self.library_table.setItem(r, 1, QTableWidgetItem(v.get("channel_name") or ""))
            self.library_table.setItem(r, 2, QTableWidgetItem(format_duration(v["duration_seconds"])))
            self.library_table.setItem(r, 3, QTableWidgetItem(format_bytes(v["file_size_bytes"])))
            self.library_table.setItem(r, 4, QTableWidgetItem("Saved" if v["is_downloaded"] else "Metadata only"))

            actions = QWidget()
            al = QHBoxLayout(actions)
            al.setContentsMargins(4, 2, 4, 2)
            al.setSpacing(4)
            vid = v["id"]
            if v["is_downloaded"] and v.get("local_media_path"):
                p_btn = QPushButton("Play")
                p_btn.clicked.connect(lambda _c=False, path=v["local_media_path"]: QDesktopServices.openUrl(QUrl.fromLocalFile(path)))
                al.addWidget(p_btn)
            else:
                d_btn = QPushButton("Download")
                d_btn.clicked.connect(lambda _c=False, i=vid: self.manager.enqueue([{"video_id": i}]))
                al.addWidget(d_btn)
            del_btn = QPushButton("Delete")
            del_btn.clicked.connect(lambda _c=False, i=vid: (self.db.delete_video(i), self.refresh_all()))
            al.addWidget(del_btn)
            self.library_table.setCellWidget(r, 5, actions)

    # 7. Settings Page
    def _build_settings_page(self) -> QWidget:
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        scroll.setFrameShape(QFrame.Shape.NoFrame)
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 20, 24, 20)
        layout.setSpacing(16)

        card = QFrame()
        card.setProperty("card", "true")
        form = QFormLayout(card)
        form.setContentsMargins(20, 20, 20, 20)
        form.setSpacing(12)

        self.set_conc = QSpinBox()
        self.set_conc.setRange(1, 5)
        self.set_quality = QComboBox()
        self.set_quality.addItems(["2160p", "1440p", "1080p", "720p", "480p", "best"])
        self.set_vfmt = QComboBox()
        self.set_vfmt.addItems(["mp4", "mkv", "webm"])
        self.set_afmt = QComboBox()
        self.set_afmt.addItems(["mp3", "m4a", "opus", "wav"])
        self.set_audio_default = QCheckBox("Default to Audio-Only downloads")

        dir_row = QHBoxLayout()
        self.set_out_dir = QLineEdit()
        browse_dir = QPushButton("Browse...")
        browse_dir.clicked.connect(self._browse_output_dir)
        dir_row.addWidget(self.set_out_dir, 1)
        dir_row.addWidget(browse_dir)

        self.set_template = QLineEdit()
        self.set_rate = QSpinBox()
        self.set_rate.setRange(0, 1000000)
        self.set_delay = QSpinBox()
        self.set_delay.setRange(0, 30)
        self.set_retries = QSpinBox()
        self.set_retries.setRange(0, 10)
        self.set_theme = QComboBox()
        self.set_theme.addItems(["dark", "light"])

        cookies_row = QHBoxLayout()
        self.set_cookies = QLineEdit()
        self.set_cookies.setPlaceholderText("Optional path to authorized Netscape cookies.txt")
        browse_cookies = QPushButton("Select cookies.txt")
        browse_cookies.clicked.connect(self._browse_cookies_file)
        cookies_row.addWidget(self.set_cookies, 1)
        cookies_row.addWidget(browse_cookies)

        form.addRow("Max Simultaneous Downloads:", self.set_conc)
        form.addRow("Default Video Quality:", self.set_quality)
        form.addRow("Default Video Container:", self.set_vfmt)
        form.addRow("Default Audio Format:", self.set_afmt)
        form.addRow("", self.set_audio_default)
        form.addRow("Output Directory:", dir_row)
        form.addRow("Filename Template ({title}, {id}, {channel}, {index}, {date}):", self.set_template)
        form.addRow("Bandwidth Limit (KB/s, 0 = Unlimited):", self.set_rate)
        form.addRow("Delay Between Jobs (seconds):", self.set_delay)
        form.addRow("Max Backoff Retries:", self.set_retries)
        form.addRow("Theme:", self.set_theme)
        form.addRow("Authorized Session Cookies:", cookies_row)

        guide = QLabel(
            "How to export cookies.txt: Sign in to youtube.com in Chrome/Firefox (ideally Incognito), "
            "use the open-source 'Get cookies.txt LOCALLY' extension -> Export, and select the file above."
        )
        guide.setWordWrap(True)
        guide.setProperty("muted", "true")
        form.addRow("", guide)

        save_btn = QPushButton("Save Settings")
        save_btn.setProperty("primary", "true")
        save_btn.clicked.connect(self._save_settings)
        form.addRow("", save_btn)

        layout.addWidget(card)
        layout.addStretch()
        scroll.setWidget(page)
        self._load_settings_form()
        return scroll

    def _load_settings_form(self) -> None:
        s = self.db.get_settings()
        self.set_conc.setValue(s["max_concurrent_downloads"])
        self.set_quality.setCurrentText(s["default_quality"])
        self.set_vfmt.setCurrentText(s["default_video_format"])
        self.set_afmt.setCurrentText(s["default_audio_format"])
        self.set_audio_default.setChecked(s["audio_only_default"])
        self.set_out_dir.setText(s["output_directory"])
        self.set_template.setText(s["filename_template"])
        self.set_rate.setValue(s["rate_limit_kbps"])
        self.set_delay.setValue(s["request_delay_seconds"])
        self.set_retries.setValue(s["max_retries"])
        self.set_theme.setCurrentText(s["theme"])
        self.set_cookies.setText(s["cookies_path"])

    def _browse_output_dir(self) -> None:
        chosen = QFileDialog.getExistingDirectory(self, "Select Output Directory", self.set_out_dir.text())
        if chosen:
            self.set_out_dir.setText(chosen)

    def _browse_cookies_file(self) -> None:
        chosen, _ = QFileDialog.getOpenFileName(self, "Select Netscape cookies.txt", "", "Text Files (*.txt);;All Files (*)")
        if chosen:
            self.set_cookies.setText(chosen)

    def _save_settings(self) -> None:
        self.db.update_settings(
            {
                "max_concurrent_downloads": self.set_conc.value(),
                "default_quality": self.set_quality.currentText(),
                "default_video_format": self.set_vfmt.currentText(),
                "default_audio_format": self.set_afmt.currentText(),
                "audio_only_default": self.set_audio_default.isChecked(),
                "output_directory": self.set_out_dir.text().strip() or str(self.db.default_downloads_dir),
                "filename_template": self.set_template.text().strip() or "{title}",
                "rate_limit_kbps": self.set_rate.value(),
                "request_delay_seconds": self.set_delay.value(),
                "max_retries": self.set_retries.value(),
                "theme": self.set_theme.currentText(),
                "cookies_path": self.set_cookies.text().strip(),
            }
        )
        self._apply_theme()
        self.manager.schedule()
        self.refresh_all()
        QMessageBox.information(self, "Settings Saved", "StudioTube configuration updated.")

    # Refresh & Image helpers
    def refresh_all(self) -> None:
        self._refresh_dashboard()
        self._refresh_playlists()
        self._refresh_queue_and_history()
        self._refresh_library()

    def _refresh_dashboard(self) -> None:
        vids = self.db.list_videos()
        playlists = self.db.list_playlists()
        jobs = self.db.list_download_jobs()
        out_dir = self.db.get_settings()["output_directory"]
        storage = get_storage_usage_summary(out_dir)

        dl_count = sum(1 for v in vids if v["is_downloaded"])
        active_cnt = sum(1 for j in jobs if j["status"] in ("downloading", "queued"))
        self.stat_labels["downloaded"].setText(f"{dl_count} / {len(vids)}")
        self.stat_labels["playlists"].setText(str(len(playlists)))
        self.stat_labels["queue"].setText(str(active_cnt))
        self.stat_labels["storage"].setText(format_bytes(storage["total_bytes"]))
        self.folder_summary_label.setText(
            f"Root: {storage['root_path']}\n"
            f"Videos: {storage['videos_count']} · Audio: {storage['audio_count']} · "
            f"Thumbnails: {storage['thumbnails_count']} · Descriptions: {storage['descriptions_count']} · "
            f"Metadata JSON: {storage['metadata_count']} · Playlists JSON: {storage['playlists_count']}"
        )

    def _refresh_playlists(self) -> None:
        playlists = self.db.list_playlists()
        self.dl_target_playlist.blockSignals(True)
        self.pl_selector.blockSignals(True)
        self.dl_target_playlist.clear()
        self.dl_target_playlist.addItem("None (Singles)", None)
        self.pl_selector.clear()

        for p in playlists:
            self.dl_target_playlist.addItem(p["name"], p["id"])
            self.pl_selector.addItem(f"{p['name']} ({p['video_count']})", p["id"])

        if playlists:
            if not self._active_playlist_id or not any(p["id"] == self._active_playlist_id for p in playlists):
                self._active_playlist_id = playlists[0]["id"]
            idx = self.pl_selector.findData(self._active_playlist_id)
            if idx >= 0:
                self.pl_selector.setCurrentIndex(idx)
        else:
            self._active_playlist_id = None

        self.dl_target_playlist.blockSignals(False)
        self.pl_selector.blockSignals(False)
        self._render_active_playlist()

    def _on_download_completed(self, job: dict[str, Any]) -> None:
        self._notify("Download Completed", job["title"])
        self.refresh_all()

    def _on_download_failed(self, job: dict[str, Any]) -> None:
        self._notify("Download Failed", job.get("error_message") or job["title"])
        self.refresh_all()

    def _load_pixmap_into(self, label: QLabel, source: str) -> None:
        if not source:
            label.setText("No Thumbnail")
            return
        if source in self._thumb_cache:
            label.setPixmap(self._thumb_cache[source].scaled(label.size(), Qt.AspectRatioMode.KeepAspectRatioByExpanding, Qt.TransformationMode.SmoothTransformation))
            return
        local_p = Path(source)
        if local_p.exists():
            pm = QPixmap(str(local_p))
            if not pm.isNull():
                self._thumb_cache[source] = pm
                label.setPixmap(pm.scaled(label.size(), Qt.AspectRatioMode.KeepAspectRatioByExpanding, Qt.TransformationMode.SmoothTransformation))
                return
        if source.startswith("https://"):
            def fetch_img() -> None:
                try:
                    req = urllib.request.Request(source, headers={"User-Agent": "StudioTube-PC/1.0"})
                    with urllib.request.urlopen(req, timeout=8) as r:
                        self.signals.thumbnail_loaded.emit(source, r.read())
                except Exception:
                    pass
            threading.Thread(target=fetch_img, daemon=True).start()

    def _on_thumbnail_loaded(self, url: str, data: bytes) -> None:
        pm = QPixmap()
        if pm.loadFromData(data):
            self._thumb_cache[url] = pm
            self._render_active_playlist()

    def closeEvent(self, event) -> None:  # type: ignore[override]
        self.manager.shutdown()
        self.db.close()
        super().closeEvent(event)
