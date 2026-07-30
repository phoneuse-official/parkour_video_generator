from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path


VIDEO_WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(VIDEO_WORKER_ROOT))

from app.broll_regression_set import build_broll_regression_manifest  # noqa: E402


def create_database(path: Path) -> None:
    connection = sqlite3.connect(path)
    connection.execute(
        """
        CREATE TABLE render_artifacts (
          id TEXT PRIMARY KEY,
          variant_id TEXT NOT NULL,
          pipeline TEXT NOT NULL,
          file_path TEXT NOT NULL,
          qa_status TEXT NOT NULL,
          availability TEXT NOT NULL,
          gate_issues_json TEXT NOT NULL,
          gate_report_path TEXT,
          metadata_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
        """
    )
    rows = [
        (
            "remix-background",
            "v1",
            "remix",
            "/data/parkourforge/generated/renders/background.mp4",
            "repair",
            "available",
            json.dumps([{"type": "background_leak", "startSec": 1, "endSec": 2}]),
            None,
            json.dumps({"workerJobId": "job_bg"}),
            "2026-07-03T00:00:00Z",
        ),
        (
            "exclusive-subtitle",
            "v2",
            "exclusive",
            "/data/parkourforge/generated/renders/subtitle.mp4",
            "repair",
            "available",
            json.dumps([{"flag": "subtitle_leak"}]),
            None,
            "{}",
            "2026-07-02T00:00:00Z",
        ),
        (
            "remix-superseded",
            "v3",
            "remix",
            "/data/parkourforge/generated/renders/old.mp4",
            "superseded",
            "available",
            "[]",
            None,
            "{}",
            "2026-07-01T00:00:00Z",
        ),
        (
            "exclusive-generic",
            "v4",
            "exclusive",
            "/data/parkourforge/generated/renders/generic.mp4",
            "repair",
            "available",
            json.dumps([{"type": "broll_mismatch"}]),
            None,
            "{}",
            "2026-06-30T00:00:00Z",
        ),
        (
            "exclusive-missing",
            "v5",
            "exclusive",
            "/data/parkourforge/generated/renders/missing.mp4",
            "unscored",
            "missing",
            "[]",
            None,
            "{}",
            "2026-06-29T00:00:00Z",
        ),
    ]
    connection.executemany(
        "INSERT INTO render_artifacts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        rows,
    )
    connection.commit()
    connection.close()


def create_worker_database(path: Path, source_path: Path, work_dir: Path) -> None:
    connection = sqlite3.connect(path)
    connection.execute(
        """
        CREATE TABLE jobs (
          id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          parent_job_id TEXT,
          work_dir TEXT,
          original_path TEXT,
          final_path TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
        """
    )
    connection.execute(
        "INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            "job_bg",
            "COMPLETED",
            None,
            str(work_dir),
            str(source_path),
            str(work_dir / "final.mp4"),
            None,
            "2026-07-03T00:00:00Z",
            "2026-07-03T01:00:00Z",
        ),
    )
    connection.commit()
    connection.close()


class BrollRegressionSetTests(unittest.TestCase):
    def test_selection_prioritizes_balanced_exact_flags_then_remix_attention(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            database = root / "render-artifacts.sqlite"
            generated = root / "generated"
            renders = generated / "renders"
            renders.mkdir(parents=True)
            for name in ("background.mp4", "subtitle.mp4", "old.mp4", "generic.mp4"):
                (renders / name).write_bytes(b"video")
            create_database(database)

            manifest = build_broll_regression_manifest(
                database,
                target_count=3,
                artifact_roots=[generated],
            )

        selected = manifest["artifacts"]
        self.assertEqual(
            [artifact["id"] for artifact in selected],
            ["remix-background", "exclusive-subtitle", "remix-superseded"],
        )
        self.assertEqual(manifest["summary"]["needsAttentionArtifacts"], 2)
        self.assertEqual(
            manifest["summary"]["exactExtractionIssueCounts"]["background_leak"],
            1,
        )
        self.assertEqual(manifest["summary"]["selectedReplayReadyOnCurrentHost"], 3)

    def test_require_replay_ready_excludes_missing_files(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            database = root / "render-artifacts.sqlite"
            generated = root / "generated"
            renders = generated / "renders"
            renders.mkdir(parents=True)
            (renders / "background.mp4").write_bytes(b"video")
            create_database(database)

            manifest = build_broll_regression_manifest(
                database,
                target_count=5,
                artifact_roots=[generated],
                require_replay_ready=True,
            )

        self.assertEqual(manifest["summary"]["selectedArtifacts"], 1)
        self.assertEqual(manifest["summary"]["selectedReplayReadyOnCurrentHost"], 1)
        self.assertEqual(manifest["summary"]["replayShortfall"], 4)

    def test_worker_database_enriches_and_filters_source_replay_cases(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            database = root / "render-artifacts.sqlite"
            worker_database = root / "video-worker.sqlite"
            work_dir = root / "worker" / "job_bg"
            work_dir.mkdir(parents=True)
            source_path = work_dir / "source.mp4"
            source_path.write_bytes(b"source")
            report_path = work_dir / "job_bg_v1_precise_report.json"
            report_path.write_text("{}", encoding="utf-8")
            create_database(database)
            create_worker_database(worker_database, source_path, work_dir)

            manifest = build_broll_regression_manifest(
                database,
                worker_database_path=worker_database,
                target_count=5,
                require_source_replay_ready=True,
            )

        self.assertEqual(manifest["summary"]["selectedArtifacts"], 1)
        self.assertEqual(
            manifest["summary"]["selectedSourceReplayReadyOnCurrentHost"], 1
        )
        self.assertEqual(manifest["summary"]["selectedWorkerJobsFound"], 1)
        self.assertEqual(manifest["artifacts"][0]["workerJobId"], "job_bg")
        self.assertEqual(
            manifest["artifacts"][0]["preciseReportPath"], str(report_path.resolve())
        )


if __name__ == "__main__":
    unittest.main()
