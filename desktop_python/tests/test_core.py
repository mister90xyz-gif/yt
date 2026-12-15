from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from studiotube.database import StudioDatabase
from studiotube.security import (
    render_filename_template,
    resolve_safe_path,
    sanitize_filename,
    validate_youtube_url,
)
from studiotube.storage import (
    ensure_storage_tree,
    get_storage_usage_summary,
    write_playlist_json_export,
    write_video_sidecars,
)


class StudioTubeCoreTests(unittest.TestCase):
    def test_youtube_url_validation_and_ssrf_block(self) -> None:
        v = validate_youtube_url("https://youtu.be/aqz-KE-bpKQ")
        self.assertEqual(v.kind, "video")
        self.assertEqual(v.video_id, "aqz-KE-bpKQ")

        pl = validate_youtube_url("https://www.youtube.com/playlist?list=PL6B3937A5D230E335")
        self.assertEqual(pl.kind, "playlist")
        self.assertEqual(pl.playlist_id, "PL6B3937A5D230E335")

        for bad in (
            "http://169.254.169.254/latest/meta-data",
            "http://127.0.0.1:3000/api/health",
            "https://evil.example.com/watch?v=aqz-KE-bpKQ",
            "file:///etc/passwd",
        ):
            with self.assertRaises(ValueError):
                validate_youtube_url(bad)

    def test_path_confinement_and_filename_templates(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp) / "YouTube_Downloads"
            base.mkdir()
            ok = resolve_safe_path(base, "Videos", "Singles")
            self.assertTrue(ok.is_relative_to(base.resolve()))
            with self.assertRaises(ValueError):
                resolve_safe_path(base, "..", "..", "etc", "passwd")

        rendered = render_filename_template(
            "{index} - {channel} - {title}",
            title="Test: Video/Name?",
            video_id="aqz-KE-bpKQ",
            channel="Blender*",
            index=3,
        )
        self.assertEqual(rendered, "03 - Blender - Test Video Name")
        self.assertEqual(sanitize_filename(".."), "untitled")

    def test_playlist_crud_duplicate_prevention_reorder_and_recovery(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db_path = root / "studiotube.db"
            dl_dir = root / "YouTube_Downloads"

            db = StudioDatabase(db_path=db_path, default_downloads_dir=dl_dir)
            v1 = db.upsert_video({"youtube_id": "aaaaaaaaaaa", "url": "https://www.youtube.com/watch?v=aaaaaaaaaaa", "title": "First Video"})
            v2 = db.upsert_video({"youtube_id": "bbbbbbbbbbb", "url": "https://www.youtube.com/watch?v=bbbbbbbbbbb", "title": "Second Video"})

            pl1 = db.create_playlist("Tutorials", creator="Alice")
            pl2 = db.create_playlist("Favorites", creator="Alice")

            added, dup = db.add_video_to_playlist(pl1["id"], v1["id"])
            self.assertTrue(added)
            self.assertFalse(dup)

            # Duplicate prevention in same playlist
            added2, dup2 = db.add_video_to_playlist(pl1["id"], v1["id"])
            self.assertFalse(added2)
            self.assertTrue(dup2)

            # Multi-playlist membership
            db.add_video_to_playlist(pl1["id"], v2["id"])
            db.add_video_to_playlist(pl2["id"], v1["id"])

            # Permanent reorder
            db.reorder_playlist_items(pl1["id"], [v2["id"], v1["id"]])

            # Create an active downloading job to verify crash recovery on restart
            job = db.create_download_job(
                video_id=v1["id"],
                url=v1["url"],
                title=v1["title"],
                channel_name="Blender",
                thumbnail_url="",
                duration_seconds=60,
                quality="1080p",
                fmt="mp4",
                audio_only=False,
                playlist_id=pl1["id"],
            )
            db.update_download_job(job["id"], status="downloading")

            # Export sidecars and playlist JSON
            desc_p, meta_p = write_video_sidecars(v1, dl_dir)
            self.assertTrue(Path(desc_p).exists())
            self.assertTrue(Path(meta_p).exists())
            full_pl1 = db.get_playlist_with_items(pl1["id"])
            assert full_pl1 is not None
            pl_json = write_playlist_json_export(full_pl1, dl_dir)
            self.assertTrue(Path(pl_json).exists())

            usage = get_storage_usage_summary(dl_dir)
            self.assertEqual(usage["descriptions_count"], 1)
            self.assertEqual(usage["metadata_count"], 1)
            self.assertEqual(usage["playlists_count"], 1)
            db.close()

            # Simulate app restart: verify playlist order persisted & downloading job recovered to queued
            db_restarted = StudioDatabase(db_path=db_path, default_downloads_dir=dl_dir)
            reloaded_pl = db_restarted.get_playlist_with_items(pl1["id"])
            assert reloaded_pl is not None
            self.assertEqual([it["video_id"] for it in reloaded_pl["items"]], [v2["id"], v1["id"]])
            reloaded_job = db_restarted.get_download_job(job["id"])
            assert reloaded_job is not None
            self.assertEqual(reloaded_job["status"], "queued")

            # Move v2 from pl1 to pl2 and verify v1 stays in pl2 without deleting media
            db_restarted.move_video_between_playlists(pl1["id"], pl2["id"], v2["id"])
            pl1_after = db_restarted.get_playlist_with_items(pl1["id"])
            pl2_after = db_restarted.get_playlist_with_items(pl2["id"])
            assert pl1_after is not None and pl2_after is not None
            self.assertEqual([it["video_id"] for it in pl1_after["items"]], [v1["id"]])
            self.assertEqual({it["video_id"] for it in pl2_after["items"]}, {v1["id"], v2["id"]})
            db_restarted.close()

            ensure_storage_tree(dl_dir)


if __name__ == "__main__":
    unittest.main()
