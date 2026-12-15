from __future__ import annotations

import sys
from pathlib import Path

from PySide6.QtWidgets import QApplication

from studiotube.database import StudioDatabase
from studiotube.download_manager import DownloadManager
from studiotube.storage import ensure_storage_tree
from studiotube.ui.main_window import StudioMainWindow


def main() -> int:
    app_root = Path(__file__).resolve().parent
    db_path = app_root / "data" / "studiotube_pc.db"
    default_downloads = app_root / "YouTube_Downloads"

    db = StudioDatabase(db_path=db_path, default_downloads_dir=default_downloads)
    settings = db.get_settings()
    ensure_storage_tree(settings["output_directory"])

    manager = DownloadManager(db=db)

    qt_app = QApplication(sys.argv)
    qt_app.setApplicationName("StudioTube")
    qt_app.setOrganizationName("StudioTube")

    window = StudioMainWindow(db=db, manager=manager)
    window.show()

    # Resume any crash-recovered queued downloads
    manager.schedule()
    return qt_app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
