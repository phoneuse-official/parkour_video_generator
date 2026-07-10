from __future__ import annotations

import importlib.util
import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[3]


def _load_script(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, REPO_ROOT / "scripts" / filename)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load {filename}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


backup_sqlite = _load_script("parkourforge_backup_sqlite", "backup_sqlite.py")
cleanup_storage = _load_script("parkourforge_cleanup_vps_storage", "cleanup_vps_storage.py")


class SqliteBackupTests(unittest.TestCase):
    def test_online_backup_captures_four_live_databases_and_verifies_mirror(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-sqlite-backup-") as raw_root:
            root = Path(raw_root)
            sources = []
            live_connections: list[sqlite3.Connection] = []
            for index, name in enumerate(
                ("render-artifacts", "production", "publishing", "video-worker"),
                start=1,
            ):
                source_path = root / "live" / f"{name}.sqlite"
                source_path.parent.mkdir(parents=True, exist_ok=True)
                connection = sqlite3.connect(source_path)
                connection.execute("PRAGMA journal_mode=WAL")
                connection.execute(f"PRAGMA user_version={index}")
                connection.execute("CREATE TABLE records (id INTEGER PRIMARY KEY, value TEXT NOT NULL)")
                connection.execute("INSERT INTO records(value) VALUES (?)", (f"live-{name}",))
                connection.commit()
                live_connections.append(connection)
                sources.append(backup_sqlite.Source(name, source_path))

            old_snapshot = root / "backups" / "20250101T000000Z-deadbeef"
            old_snapshot.mkdir(parents=True)
            old_time = time.time() - 90 * 24 * 60 * 60
            os.utime(old_snapshot, (old_time, old_time))
            mirror_root = root / "off-host-mirror"
            mirror_root.mkdir()
            (mirror_root / ".parkourforge-backup-target").write_text("parkourforge\n", encoding="utf-8")
            try:
                result = backup_sqlite.create_snapshot(
                    sources=sources,
                    backup_root=root / "backups",
                    mirror_dir=mirror_root,
                    allow_missing=False,
                    require_mirror=True,
                    retention_days=30,
                    retention_count=1,
                )
            finally:
                for connection in live_connections:
                    connection.close()

            self.assertTrue(result["ok"])
            self.assertEqual(result["databaseCount"], 4)
            self.assertFalse(old_snapshot.exists())
            snapshot = Path(str(result["snapshot"]))
            mirror = Path(str(result["mirroredTo"]))
            manifest = json.loads((snapshot / "manifest.json").read_text(encoding="utf-8"))
            self.assertTrue(manifest["complete"])
            self.assertEqual(len(manifest["databases"]), 4)
            for entry in manifest["databases"]:
                local_db = snapshot / entry["file"]
                mirror_db = mirror / entry["file"]
                with sqlite3.connect(local_db) as connection:
                    value = connection.execute("SELECT value FROM records").fetchone()[0]
                self.assertEqual(value, f"live-{entry['name']}")
                self.assertEqual(local_db.read_bytes(), mirror_db.read_bytes())

    def test_missing_authoritative_database_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-sqlite-missing-") as raw_root:
            root = Path(raw_root)
            with self.assertRaises(FileNotFoundError):
                backup_sqlite.create_snapshot(
                    sources=[backup_sqlite.Source("production", root / "missing.sqlite")],
                    backup_root=root / "backups",
                    mirror_dir=None,
                    allow_missing=False,
                    require_mirror=False,
                    retention_days=30,
                    retention_count=30,
                )

    def test_mirror_must_be_pre_mounted_and_marked(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-sqlite-mirror-") as raw_root:
            root = Path(raw_root)
            source_path = root / "live.sqlite"
            with sqlite3.connect(source_path) as connection:
                connection.execute("CREATE TABLE records (value TEXT NOT NULL)")
                connection.execute("INSERT INTO records(value) VALUES ('safe')")
            missing_mount = root / "missing-mirror"
            with self.assertRaisesRegex(RuntimeError, "not mounted"):
                backup_sqlite.create_snapshot(
                    sources=[backup_sqlite.Source("production", source_path)],
                    backup_root=root / "backups",
                    mirror_dir=missing_mount,
                    allow_missing=False,
                    require_mirror=True,
                    retention_days=30,
                    retention_count=30,
                )
            self.assertFalse(missing_mount.exists())


class SafeCleanupTests(unittest.TestCase):
    @staticmethod
    def _old(path: Path) -> None:
        old_time = time.time() - 10 * 24 * 60 * 60
        os.utime(path, (old_time, old_time), follow_symlinks=False)

    def test_cleanup_only_deletes_old_allowlisted_ephemeral_files(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-cleanup-") as raw_root:
            root = Path(raw_root)
            generated = root / "generated"
            runtime = root / "video-worker-runtime"
            protected_files = [
                generated / "history" / "render-artifacts.sqlite",
                generated / "history" / "production.sqlite",
                generated / "history" / "publishing.sqlite",
                generated / "renders" / "final.mp4",
                generated / "broll" / "asset.mp4",
                generated / "backgrounds" / "background.mp4",
                runtime / "codex_video.sqlite",
            ]
            for path in protected_files:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"authoritative")
                self._old(path)

            old_audio = generated / "audio" / "old.wav"
            recent_audio = generated / "audio" / "recent.wav"
            old_props = generated / "props" / "old.json"
            accidental_db = generated / "audio" / "must-not-delete.sqlite"
            old_preview = runtime / "previews" / "old.mp4"
            old_capture = runtime / "page_captures" / "old.png"
            for path in (old_audio, recent_audio, old_props, accidental_db, old_preview, old_capture):
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"ephemeral")
            for path in (old_audio, old_props, accidental_db, old_preview, old_capture):
                self._old(path)

            preview = cleanup_storage.cleanup(
                generated_dir=generated,
                worker_runtime=runtime,
                max_age_hours=72,
                dry_run=True,
                include_temp=False,
            )
            self.assertGreaterEqual(preview["totals"]["files"], 4)
            self.assertTrue(old_audio.exists())

            result = cleanup_storage.cleanup(
                generated_dir=generated,
                worker_runtime=runtime,
                max_age_hours=72,
                dry_run=False,
                include_temp=False,
            )
            self.assertTrue(result["ok"])
            for path in protected_files:
                self.assertTrue(path.exists(), str(path))
            self.assertFalse(old_audio.exists())
            self.assertFalse(old_props.exists())
            self.assertFalse(old_preview.exists())
            self.assertFalse(old_capture.exists())
            self.assertTrue(recent_audio.exists())
            self.assertTrue(accidental_db.exists())
            self.assertEqual(result["totals"]["protectedSkipped"], 1)


if __name__ == "__main__":
    unittest.main()
