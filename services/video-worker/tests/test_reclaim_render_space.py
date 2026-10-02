from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT_PATH = REPO_ROOT / "scripts" / "reclaim_render_space.py"
SPEC = importlib.util.spec_from_file_location("parkourforge_reclaim_render_space", SCRIPT_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError(f"Unable to load {SCRIPT_PATH}")
reclaim_render_space = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = reclaim_render_space
SPEC.loader.exec_module(reclaim_render_space)


class ReclaimRenderSpaceTests(unittest.TestCase):
    @staticmethod
    def _database(path: Path) -> None:
        with sqlite3.connect(path) as connection:
            connection.executescript(
                """
                CREATE TABLE render_artifacts (
                    id TEXT PRIMARY KEY,
                    pipeline TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    updated_at TEXT NOT NULL,
                    availability TEXT NOT NULL,
                    qa_status TEXT NOT NULL,
                    superseded_by TEXT,
                    ready_to_post INTEGER NOT NULL DEFAULT 1,
                    missing_since TEXT,
                    metadata_json TEXT NOT NULL DEFAULT '{}'
                );
                CREATE TABLE render_artifact_download_receipts (
                    artifact_id TEXT NOT NULL,
                    downloaded_at TEXT NOT NULL
                );
                """
            )

    @staticmethod
    def _args(
        render_dir: Path,
        database: Path,
        *,
        include_undelivered_pipeline: str | None = None,
        include_unregistered_exclusive_manifest: Path | None = None,
        unregistered_exclusive_manifest_sha256: str | None = None,
        include_delivered_worker_copies: bool = False,
        worker_db: Path | None = None,
        worker_jobs_dir: Path | None = None,
        dry_run: bool = False,
    ) -> argparse.Namespace:
        return argparse.Namespace(
            render_dir=render_dir,
            db=database,
            target_free_gb=10_000.0,
            delivered_min_age_days=7,
            include_undelivered_pipeline=include_undelivered_pipeline,
            include_unregistered_exclusive_manifest=include_unregistered_exclusive_manifest,
            unregistered_exclusive_manifest_sha256=unregistered_exclusive_manifest_sha256,
            include_delivered_worker_copies=include_delivered_worker_copies,
            worker_db=worker_db or reclaim_render_space.DEFAULT_WORKER_DB,
            worker_jobs_dir=worker_jobs_dir or reclaim_render_space.DEFAULT_WORKER_JOBS_DIR,
            dry_run=dry_run,
        )

    @staticmethod
    def _insert_artifact(
        database: Path,
        artifact_id: str,
        pipeline: str,
        file_path: Path,
        metadata: dict | None = None,
    ) -> None:
        with sqlite3.connect(database) as connection:
            connection.execute(
                """
                INSERT INTO render_artifacts (
                    id, pipeline, file_path, size_bytes, updated_at,
                    availability, qa_status, superseded_by, ready_to_post, metadata_json
                ) VALUES (?, ?, ?, ?, '2026-08-01T00:00:00Z', 'available', 'passed', NULL, 1, ?)
                """,
                (
                    artifact_id,
                    pipeline,
                    str(file_path),
                    file_path.stat().st_size,
                    json.dumps(metadata or {}),
                ),
            )

    @staticmethod
    def _worker_database(path: Path) -> None:
        with sqlite3.connect(path) as connection:
            connection.execute(
                """
                CREATE TABLE jobs (
                    id TEXT PRIMARY KEY,
                    status TEXT NOT NULL,
                    parent_job_id TEXT,
                    work_dir TEXT,
                    original_path TEXT,
                    final_path TEXT,
                    preview_url TEXT
                )
                """
            )

    def test_default_refuses_undelivered_exclusive_render(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-reclaim-default-") as raw_root:
            root = Path(raw_root)
            render_dir = root / "renders"
            render_dir.mkdir()
            database = root / "render-artifacts.sqlite"
            self._database(database)
            artifact_path = render_dir / "exclusive.mp4"
            artifact_path.write_bytes(b"undelivered-exclusive")
            self._insert_artifact(database, "artifact-exclusive", "exclusive", artifact_path)

            result = reclaim_render_space.reclaim(self._args(render_dir, database))

            self.assertEqual(result["removed"], {"superseded": 0, "delivered": 0})
            self.assertTrue(result["refusedLiveUndelivered"])
            self.assertTrue(artifact_path.is_file())
            with sqlite3.connect(database) as connection:
                row = connection.execute(
                    "SELECT availability, ready_to_post FROM render_artifacts WHERE id = ?",
                    ("artifact-exclusive",),
                ).fetchone()
            self.assertEqual(row, ("available", 1))

    def test_explicit_exclusive_opt_in_has_dry_run_apply_parity_and_retains_row(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-reclaim-exclusive-") as raw_root:
            root = Path(raw_root)
            render_dir = root / "renders"
            render_dir.mkdir()
            database = root / "render-artifacts.sqlite"
            self._database(database)
            artifact_path = render_dir / "exclusive.mp4"
            payload = b"undelivered-exclusive"
            artifact_path.write_bytes(payload)
            self._insert_artifact(database, "artifact-exclusive", "exclusive", artifact_path)

            dry_run = reclaim_render_space.reclaim(
                self._args(
                    render_dir,
                    database,
                    include_undelivered_pipeline="exclusive",
                    dry_run=True,
                )
            )
            self.assertTrue(artifact_path.is_file())

            applied = reclaim_render_space.reclaim(
                self._args(
                    render_dir,
                    database,
                    include_undelivered_pipeline="exclusive",
                )
            )

            self.assertEqual(dry_run["removed"], applied["removed"])
            self.assertEqual(dry_run["bytesFreed"], applied["bytesFreed"])
            self.assertEqual(applied["removed"]["undeliveredExclusive"], 1)
            self.assertEqual(applied["bytesFreed"], len(payload))
            self.assertFalse(artifact_path.exists())
            with sqlite3.connect(database) as connection:
                row = connection.execute(
                    """
                    SELECT availability, ready_to_post, missing_since
                    FROM render_artifacts
                    WHERE id = ?
                    """,
                    ("artifact-exclusive",),
                ).fetchone()
            self.assertEqual(row[:2], ("missing", 0))
            self.assertTrue(row[2])

    def test_nonexclusive_undelivered_pipeline_opt_in_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-reclaim-invalid-") as raw_root:
            root = Path(raw_root)
            render_dir = root / "renders"
            render_dir.mkdir()
            database = root / "render-artifacts.sqlite"
            self._database(database)

            with self.assertRaisesRegex(ValueError, "only accepts 'exclusive'"):
                reclaim_render_space.reclaim(
                    self._args(
                        render_dir,
                        database,
                        include_undelivered_pipeline="remix",
                    )
                )

    def test_delivered_worker_variant_copy_is_reclaimed_with_dry_run_parity(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-reclaim-worker-copy-") as raw_root:
            root = Path(raw_root).resolve()
            render_dir = root / "renders"
            jobs_dir = root / "jobs"
            render_dir.mkdir()
            jobs_dir.mkdir()
            artifact_db = root / "render-artifacts.sqlite"
            worker_db = root / "worker.sqlite"
            self._database(artifact_db)
            self._worker_database(worker_db)

            payload = b"delivered-variant-video"
            digest = hashlib.sha256(payload).hexdigest()
            job_id = "job_parent_v1_abcdef"
            artifact_path = render_dir / f"{digest}.mp4"
            artifact_path.write_bytes(payload)
            work_dir = jobs_dir / job_id
            work_dir.mkdir()
            final_path = work_dir / "final.mp4"
            final_path.write_bytes(payload)
            (work_dir / "temporary-cache.bin").write_bytes(b"cache")
            self._insert_artifact(
                artifact_db,
                f"remix-version:{digest}",
                "remix",
                artifact_path,
                metadata={"workerJobId": job_id},
            )
            with sqlite3.connect(artifact_db) as connection:
                connection.execute(
                    "INSERT INTO render_artifact_download_receipts (artifact_id, downloaded_at) VALUES (?, ?)",
                    (f"remix-version:{digest}", "2026-01-01T00:00:00Z"),
                )
            with sqlite3.connect(worker_db) as connection:
                connection.execute(
                    """
                    INSERT INTO jobs (id, status, parent_job_id, work_dir, original_path, final_path, preview_url)
                    VALUES (?, 'COMPLETED', 'job_parent', ?, ?, ?, '/preview')
                    """,
                    (job_id, str(work_dir), str(work_dir / "source.mp4"), str(final_path)),
                )

            dry_run = reclaim_render_space.reclaim(
                self._args(
                    render_dir,
                    artifact_db,
                    include_delivered_worker_copies=True,
                    worker_db=worker_db,
                    worker_jobs_dir=jobs_dir,
                    dry_run=True,
                )
            )
            self.assertTrue(work_dir.is_dir())
            self.assertTrue(artifact_path.is_file())

            applied = reclaim_render_space.reclaim(
                self._args(
                    render_dir,
                    artifact_db,
                    include_delivered_worker_copies=True,
                    worker_db=worker_db,
                    worker_jobs_dir=jobs_dir,
                )
            )

            self.assertEqual(dry_run["removed"], applied["removed"])
            self.assertEqual(dry_run["bytesFreed"], applied["bytesFreed"])
            self.assertEqual(applied["removed"]["deliveredWorkerCopy"], 1)
            self.assertEqual(applied["removed"]["delivered"], 1)
            self.assertFalse(work_dir.exists())
            self.assertFalse(artifact_path.exists())
            with sqlite3.connect(worker_db) as connection:
                row = connection.execute(
                    "SELECT work_dir, original_path, final_path, preview_url FROM jobs WHERE id = ?",
                    (job_id,),
                ).fetchone()
            self.assertEqual(row, (None, None, None, None))

    def test_delivered_worker_master_is_never_reclaimed(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-reclaim-worker-master-") as raw_root:
            root = Path(raw_root).resolve()
            render_dir = root / "renders"
            jobs_dir = root / "jobs"
            render_dir.mkdir()
            jobs_dir.mkdir()
            artifact_db = root / "render-artifacts.sqlite"
            worker_db = root / "worker.sqlite"
            self._database(artifact_db)
            self._worker_database(worker_db)
            payload = b"master-video"
            digest = hashlib.sha256(payload).hexdigest()
            job_id = "job_master"
            artifact_path = render_dir / f"{digest}.mp4"
            artifact_path.write_bytes(payload)
            work_dir = jobs_dir / job_id
            work_dir.mkdir()
            final_path = work_dir / "final.mp4"
            final_path.write_bytes(payload)
            self._insert_artifact(
                artifact_db,
                f"remix-version:{digest}",
                "remix",
                artifact_path,
                metadata={"workerJobId": job_id},
            )
            with sqlite3.connect(artifact_db) as connection:
                connection.execute(
                    "INSERT INTO render_artifact_download_receipts (artifact_id, downloaded_at) VALUES (?, ?)",
                    (f"remix-version:{digest}", "2026-01-01T00:00:00Z"),
                )
            with sqlite3.connect(worker_db) as connection:
                connection.execute(
                    """
                    INSERT INTO jobs (id, status, parent_job_id, work_dir, final_path)
                    VALUES (?, 'COMPLETED', NULL, ?, ?)
                    """,
                    (job_id, str(work_dir), str(final_path)),
                )

            result = reclaim_render_space.reclaim(
                self._args(
                    render_dir,
                    artifact_db,
                    include_delivered_worker_copies=True,
                    worker_db=worker_db,
                    worker_jobs_dir=jobs_dir,
                )
            )

            self.assertEqual(result["removed"]["deliveredWorkerCopy"], 0)
            self.assertGreater(result["skipped"]["workerCopyRejected"], 0)
            self.assertTrue(work_dir.is_dir())

    def test_pinned_legacy_manifest_has_dry_run_apply_parity_without_creating_rows(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-reclaim-legacy-") as raw_root:
            root = Path(raw_root).resolve()
            render_dir = root / "renders"
            render_dir.mkdir()
            database = root / "render-artifacts.sqlite"
            self._database(database)
            entries = []
            total_bytes = 0
            for relative_path in sorted(
                reclaim_render_space.KNOWN_LEGACY_UNREGISTERED_EXCLUSIVE_PATHS
            ):
                artifact_path = render_dir / relative_path
                artifact_path.parent.mkdir(parents=True, exist_ok=True)
                payload = f"legacy:{relative_path}".encode()
                artifact_path.write_bytes(payload)
                artifact_stat = artifact_path.stat()
                total_bytes += len(payload)
                entries.append(
                    {
                        "bytes": len(payload),
                        "device": artifact_stat.st_dev,
                        "inode": artifact_stat.st_ino,
                        "kind": "legacy_unregistered_exclusive",
                        "path": str(artifact_path),
                        "regular": True,
                        "sha256": hashlib.sha256(payload).hexdigest(),
                        "symlink": False,
                    }
                )
            manifest_path = root / "evidence.json"
            manifest_path.write_text(
                json.dumps(
                    {
                        "capturedAt": "2026-08-19T04:20:56Z",
                        "legacyUnregisteredExclusive": entries,
                        "schemaVersion": 1,
                    },
                    sort_keys=True,
                ),
                encoding="utf-8",
            )
            manifest_sha256 = hashlib.sha256(manifest_path.read_bytes()).hexdigest()
            registered_path = Path(entries[0]["path"])
            self._insert_artifact(
                database,
                "unexpected-registered-artifact",
                "exclusive",
                registered_path,
            )

            with mock.patch.object(
                reclaim_render_space,
                "KNOWN_LEGACY_UNREGISTERED_EXCLUSIVE_MANIFEST_SHA256",
                manifest_sha256,
            ):
                with self.assertRaisesRegex(RuntimeError, "registered artifact"):
                    reclaim_render_space.reclaim(
                        self._args(
                            render_dir,
                            database,
                            include_unregistered_exclusive_manifest=manifest_path,
                            unregistered_exclusive_manifest_sha256=manifest_sha256,
                            dry_run=True,
                        )
                    )
                with sqlite3.connect(database) as connection:
                    connection.execute(
                        "DELETE FROM render_artifacts WHERE id = ?",
                        ("unexpected-registered-artifact",),
                    )
                dry_run = reclaim_render_space.reclaim(
                    self._args(
                        render_dir,
                        database,
                        include_unregistered_exclusive_manifest=manifest_path,
                        unregistered_exclusive_manifest_sha256=manifest_sha256,
                        dry_run=True,
                    )
                )
                applied = reclaim_render_space.reclaim(
                    self._args(
                        render_dir,
                        database,
                        include_unregistered_exclusive_manifest=manifest_path,
                        unregistered_exclusive_manifest_sha256=manifest_sha256,
                    )
                )

            self.assertEqual(dry_run["removed"], applied["removed"])
            self.assertEqual(dry_run["bytesFreed"], applied["bytesFreed"])
            self.assertEqual(applied["removed"]["unregisteredExclusive"], 6)
            self.assertEqual(applied["bytesFreed"], total_bytes)
            for entry in entries:
                self.assertFalse(Path(entry["path"]).exists())
            with sqlite3.connect(database) as connection:
                row_count = connection.execute("SELECT COUNT(*) FROM render_artifacts").fetchone()[0]
            self.assertEqual(row_count, 0)

    def test_legacy_manifest_requires_matching_digest_and_unregistered_paths(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pf-reclaim-legacy-reject-") as raw_root:
            root = Path(raw_root).resolve()
            render_dir = root / "renders"
            render_dir.mkdir()
            database = root / "render-artifacts.sqlite"
            self._database(database)
            manifest_path = root / "evidence.json"
            manifest_path.write_text(
                json.dumps({"schemaVersion": 1, "legacyUnregisteredExclusive": []}),
                encoding="utf-8",
            )

            with self.assertRaisesRegex(ValueError, "must be provided together"):
                reclaim_render_space.reclaim(
                    self._args(
                        render_dir,
                        database,
                        include_unregistered_exclusive_manifest=manifest_path,
                    )
                )

            with self.assertRaisesRegex(ValueError, "pinned evidence digest"):
                reclaim_render_space.reclaim(
                    self._args(
                        render_dir,
                        database,
                        include_unregistered_exclusive_manifest=manifest_path,
                        unregistered_exclusive_manifest_sha256="0" * 64,
                    )
                )


if __name__ == "__main__":
    unittest.main()
