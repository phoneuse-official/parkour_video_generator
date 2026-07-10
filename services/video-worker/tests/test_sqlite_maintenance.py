from __future__ import annotations

import importlib.util
import json
import os
import sqlite3
import stat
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
restore_sqlite = _load_script("parkourforge_restore_sqlite", "restore_sqlite_snapshot.py")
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


class SqliteRestoreTests(unittest.TestCase):
    DATABASE_NAMES = ("render-artifacts", "production", "publishing", "video-worker")

    @staticmethod
    def _write_database(path: Path, *, value: str, user_version: int) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(path) as connection:
            connection.execute(f"PRAGMA user_version={user_version}")
            connection.execute(
                "CREATE TABLE IF NOT EXISTS records (id INTEGER PRIMARY KEY, value TEXT NOT NULL)"
            )
            connection.execute("DELETE FROM records")
            connection.execute("INSERT INTO records(value) VALUES (?)", (value,))
            connection.commit()

    def _snapshot(self, root: Path, targets: list[restore_sqlite.Target]) -> Path:
        result = backup_sqlite.create_snapshot(
            sources=[backup_sqlite.Source(target.name, target.path) for target in targets],
            backup_root=root / "backups",
            mirror_dir=None,
            allow_missing=False,
            require_mirror=False,
            retention_days=30,
            retention_count=30,
        )
        return Path(str(result["snapshot"]))

    def _targets(self, root: Path, *, prefix: str) -> list[restore_sqlite.Target]:
        targets: list[restore_sqlite.Target] = []
        for index, name in enumerate(self.DATABASE_NAMES, start=1):
            path = root / "live" / f"{name}.sqlite"
            self._write_database(path, value=f"{prefix}-{name}", user_version=index)
            targets.append(restore_sqlite.Target(name, path))
        return targets

    @staticmethod
    def _values(targets: list[restore_sqlite.Target]) -> dict[str, tuple[str, int]]:
        values: dict[str, tuple[str, int]] = {}
        for target in targets:
            with sqlite3.connect(target.path) as connection:
                value = str(connection.execute("SELECT value FROM records").fetchone()[0])
                user_version = int(connection.execute("PRAGMA user_version").fetchone()[0])
            values[target.name] = (value, user_version)
        return values

    def test_restores_four_databases_and_sets_marker_atomically(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-sqlite-restore-") as raw_root:
            root = Path(raw_root)
            targets = self._targets(root, prefix="snapshot")
            snapshot = self._snapshot(root, targets)
            for index, target in enumerate(targets, start=1):
                self._write_database(target.path, value=f"newer-{target.name}", user_version=100 + index)
                os.chmod(target.path, (0o600, 0o640, 0o644, 0o660)[index - 1])
            target_modes = {
                target.name: stat.S_IMODE(target.path.stat().st_mode) for target in targets
            }
            marker = root / "live" / ".migration-complete"

            result = restore_sqlite.restore_snapshot(
                snapshot=snapshot,
                targets=targets,
                marker_path=marker,
                marker_state="present",
            )

            self.assertTrue(result["ok"])
            self.assertEqual(result["databaseCount"], 4)
            self.assertEqual(
                self._values(targets),
                {
                    name: (f"snapshot-{name}", index)
                    for index, name in enumerate(self.DATABASE_NAMES, start=1)
                },
            )
            self.assertTrue(marker.is_file())
            self.assertIn(str(result["snapshotId"]), marker.read_text(encoding="utf-8"))
            for target in targets:
                self.assertEqual(stat.S_IMODE(target.path.stat().st_mode), target_modes[target.name])
                self.assertFalse(Path(f"{target.path}-wal").exists())
                self.assertFalse(Path(f"{target.path}-shm").exists())

    def test_corrupt_snapshot_fails_before_any_live_write(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-sqlite-restore-corrupt-") as raw_root:
            root = Path(raw_root)
            targets = self._targets(root, prefix="snapshot")
            snapshot = self._snapshot(root, targets)
            for index, target in enumerate(targets, start=1):
                self._write_database(target.path, value=f"live-{target.name}", user_version=200 + index)
            marker = root / "live" / ".migration-complete"
            marker.write_text("original marker\n", encoding="utf-8")
            before_databases = {target.name: target.path.read_bytes() for target in targets}
            before_marker = marker.read_bytes()
            manifest = json.loads((snapshot / "manifest.json").read_text(encoding="utf-8"))
            corrupt_path = snapshot / str(manifest["databases"][0]["file"])
            with corrupt_path.open("r+b") as handle:
                handle.seek(128)
                byte = handle.read(1)
                handle.seek(128)
                handle.write(bytes([byte[0] ^ 0xFF]))

            with self.assertRaisesRegex(RuntimeError, "checksum mismatch"):
                restore_sqlite.restore_snapshot(
                    snapshot=snapshot,
                    targets=targets,
                    marker_path=marker,
                    marker_state="absent",
                )

            self.assertEqual(
                {target.name: target.path.read_bytes() for target in targets}, before_databases
            )
            self.assertEqual(marker.read_bytes(), before_marker)
            self.assertEqual(self._values(targets)["production"], ("live-production", 202))

    def test_refuses_a_symlinked_live_database_before_any_write(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-sqlite-restore-symlink-") as raw_root:
            root = Path(raw_root)
            targets = self._targets(root, prefix="snapshot")
            snapshot = self._snapshot(root, targets)
            for index, target in enumerate(targets, start=1):
                self._write_database(
                    target.path,
                    value=f"live-{target.name}",
                    user_version=250 + index,
                )
            victim = targets[0]
            real_target = victim.path.with_name(f"{victim.path.stem}-real.sqlite")
            victim.path.replace(real_target)
            victim.path.symlink_to(real_target)
            before_real = real_target.read_bytes()
            before_others = {
                target.name: target.path.read_bytes()
                for target in targets[1:]
            }
            marker = root / "live" / ".migration-complete"

            with self.assertRaisesRegex(RuntimeError, "must not be a symlink"):
                restore_sqlite.restore_snapshot(
                    snapshot=snapshot,
                    targets=targets,
                    marker_path=marker,
                    marker_state="absent",
                )

            self.assertTrue(victim.path.is_symlink())
            self.assertEqual(real_target.read_bytes(), before_real)
            self.assertEqual(
                {target.name: target.path.read_bytes() for target in targets[1:]},
                before_others,
            )
            self.assertFalse(marker.exists())

    def test_mid_replace_failure_restores_every_database_and_marker(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-sqlite-restore-rollback-") as raw_root:
            root = Path(raw_root)
            targets = self._targets(root, prefix="snapshot")
            snapshot = self._snapshot(root, targets)
            for index, target in enumerate(targets, start=1):
                self._write_database(target.path, value=f"live-{target.name}", user_version=300 + index)
                os.chmod(target.path, (0o600, 0o640, 0o644, 0o660)[index - 1])
            marker = root / "live" / ".migration-complete"
            marker.write_text("keep this exact marker\n", encoding="utf-8")
            before_databases = {target.name: target.path.read_bytes() for target in targets}
            before_modes = {
                target.name: stat.S_IMODE(target.path.stat().st_mode) for target in targets
            }
            before_sidecars: dict[Path, bytes] = {}
            for target in targets:
                for suffix in ("-wal", "-shm"):
                    sidecar = Path(f"{target.path}{suffix}")
                    contents = f"original {target.name}{suffix}\n".encode()
                    sidecar.write_bytes(contents)
                    before_sidecars[sidecar] = contents
            before_marker = marker.read_bytes()
            replacements = 0
            injected = False

            def replace_then_fail_once(source: Path, destination: Path) -> None:
                nonlocal replacements, injected
                os.replace(source, destination)
                replacements += 1
                # target 1 WAL, SHM, and database have all been replaced by the
                # time the fourth replacement mutates target 2's WAL.
                if replacements == 4 and not injected:
                    injected = True
                    raise OSError("injected replacement failure")

            with self.assertRaisesRegex(OSError, "injected replacement failure"):
                restore_sqlite.restore_snapshot(
                    snapshot=snapshot,
                    targets=targets,
                    marker_path=marker,
                    marker_state="absent",
                    replace_file=replace_then_fail_once,
                )

            self.assertTrue(injected)
            self.assertEqual(
                {target.name: target.path.read_bytes() for target in targets}, before_databases
            )
            self.assertEqual(
                {
                    target.name: stat.S_IMODE(target.path.stat().st_mode)
                    for target in targets
                },
                before_modes,
            )
            self.assertEqual(
                {sidecar: sidecar.read_bytes() for sidecar in before_sidecars}, before_sidecars
            )
            self.assertEqual(marker.read_bytes(), before_marker)
            # The synthetic sidecars prove byte-for-byte rollback but are not
            # valid SQLite WAL files; remove them before checking logical rows.
            for sidecar in before_sidecars:
                sidecar.unlink()
            self.assertEqual(
                self._values(targets),
                {
                    name: (f"live-{name}", 300 + index)
                    for index, name in enumerate(self.DATABASE_NAMES, start=1)
                },
            )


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
