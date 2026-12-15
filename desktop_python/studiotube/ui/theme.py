from __future__ import annotations


def format_duration(seconds: int | float | None) -> str:
    s = max(0, int(seconds or 0))
    h = s // 3600
    m = (s % 3600) // 60
    rem = s % 60
    if h > 0:
        return f"{h}:{m:02d}:{rem:02d}"
    return f"{m}:{rem:02d}"


def format_bytes(size: int | float | None) -> str:
    val = float(size or 0)
    if val <= 0:
        return "0 B"
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if val < 1024.0 or unit == "TB":
            return f"{val:.0f} {unit}" if val >= 10 or unit == "B" else f"{val:.1f} {unit}"
        val /= 1024.0
    return "0 B"


def format_speed(bps: float | None) -> str:
    if not bps or bps <= 0:
        return "—"
    return f"{format_bytes(bps)}/s"


def format_eta(seconds: int | None) -> str:
    if seconds is None or seconds < 0:
        return "—"
    if seconds == 0:
        return "0s"
    m, s = divmod(int(seconds), 60)
    h, m = divmod(m, 60)
    if h > 0:
        return f"{h}h {m}m"
    if m > 0:
        return f"{m}m {s}s"
    return f"{s}s"


def format_views(count: int | None) -> str:
    n = int(count or 0)
    if n <= 0:
        return "0 views"
    if n >= 1_000_000_000:
        return f"{n / 1_000_000_000:.1f}B views"
    if n >= 1_000_000:
        return f"{n / 1_000_000:.1f}M views"
    if n >= 1_000:
        return f"{n / 1_000:.1f}K views"
    return f"{n:,} views"


DARK_QSS = """
QMainWindow, QWidget {
    background-color: #0f0f0f;
    color: #f5f5f5;
    font-family: "Segoe UI", "Inter", "Noto Sans", sans-serif;
    font-size: 13px;
}
#Sidebar {
    background-color: #141414;
    border-right: 1px solid #262626;
}
#TopBar {
    background-color: #0f0f0f;
    border-bottom: 1px solid #262626;
}
QFrame[card="true"] {
    background-color: #161616;
    border: 1px solid #262626;
    border-radius: 12px;
}
QPushButton {
    background-color: #1e1e1e;
    color: #f5f5f5;
    border: 1px solid #2e2e2e;
    border-radius: 8px;
    padding: 7px 14px;
    font-weight: 500;
}
QPushButton:hover {
    background-color: #282828;
}
QPushButton[primary="true"] {
    background-color: #dc2626;
    color: #ffffff;
    border: none;
    font-weight: 600;
}
QPushButton[primary="true"]:hover {
    background-color: #b91c1c;
}
QPushButton[nav="true"] {
    text-align: left;
    background-color: transparent;
    border: none;
    border-radius: 10px;
    padding: 10px 14px;
    color: #a3a3a3;
}
QPushButton[nav="true"]:hover {
    background-color: #222222;
    color: #ffffff;
}
QPushButton[nav="true"][active="true"] {
    background-color: #ffffff;
    color: #0f0f0f;
    font-weight: 600;
}
QLineEdit, QTextEdit, QPlainTextEdit, QComboBox, QSpinBox {
    background-color: #121212;
    color: #f5f5f5;
    border: 1px solid #2e2e2e;
    border-radius: 8px;
    padding: 7px 10px;
}
QLineEdit:focus, QTextEdit:focus, QPlainTextEdit:focus, QComboBox:focus {
    border: 1px solid #dc2626;
}
QListWidget, QTableWidget {
    background-color: #141414;
    border: 1px solid #262626;
    border-radius: 10px;
    outline: none;
}
QHeaderView::section {
    background-color: #181818;
    color: #a3a3a3;
    border: none;
    border-bottom: 1px solid #262626;
    padding: 8px;
    font-weight: 600;
}
QProgressBar {
    background-color: #262626;
    border: none;
    border-radius: 4px;
    height: 7px;
    text-align: center;
}
QProgressBar::chunk {
    background-color: #dc2626;
    border-radius: 4px;
}
QLabel[muted="true"] {
    color: #a3a3a3;
}
"""

LIGHT_QSS = """
QMainWindow, QWidget {
    background-color: #ffffff;
    color: #0a0a0a;
    font-family: "Segoe UI", "Inter", "Noto Sans", sans-serif;
    font-size: 13px;
}
#Sidebar {
    background-color: #f8f9fa;
    border-right: 1px solid #e5e7eb;
}
#TopBar {
    background-color: #ffffff;
    border-bottom: 1px solid #e5e7eb;
}
QFrame[card="true"] {
    background-color: #f8f9fa;
    border: 1px solid #e5e7eb;
    border-radius: 12px;
}
QPushButton {
    background-color: #ffffff;
    color: #171717;
    border: 1px solid #d4d4d8;
    border-radius: 8px;
    padding: 7px 14px;
    font-weight: 500;
}
QPushButton:hover {
    background-color: #f4f4f5;
}
QPushButton[primary="true"] {
    background-color: #dc2626;
    color: #ffffff;
    border: none;
    font-weight: 600;
}
QPushButton[primary="true"]:hover {
    background-color: #b91c1c;
}
QPushButton[nav="true"] {
    text-align: left;
    background-color: transparent;
    border: none;
    border-radius: 10px;
    padding: 10px 14px;
    color: #52525b;
}
QPushButton[nav="true"]:hover {
    background-color: #e4e4e7;
    color: #0a0a0a;
}
QPushButton[nav="true"][active="true"] {
    background-color: #0a0a0a;
    color: #ffffff;
    font-weight: 600;
}
QLineEdit, QTextEdit, QPlainTextEdit, QComboBox, QSpinBox {
    background-color: #ffffff;
    color: #0a0a0a;
    border: 1px solid #d4d4d8;
    border-radius: 8px;
    padding: 7px 10px;
}
QLineEdit:focus, QTextEdit:focus, QPlainTextEdit:focus, QComboBox:focus {
    border: 1px solid #dc2626;
}
QListWidget, QTableWidget {
    background-color: #ffffff;
    border: 1px solid #e5e7eb;
    border-radius: 10px;
    outline: none;
}
QHeaderView::section {
    background-color: #f8f9fa;
    color: #52525b;
    border: none;
    border-bottom: 1px solid #e5e7eb;
    padding: 8px;
    font-weight: 600;
}
QProgressBar {
    background-color: #e5e7eb;
    border: none;
    border-radius: 4px;
    height: 7px;
}
QProgressBar::chunk {
    background-color: #dc2626;
    border-radius: 4px;
}
QLabel[muted="true"] {
    color: #52525b;
}
"""
