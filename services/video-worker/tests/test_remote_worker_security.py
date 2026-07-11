from __future__ import annotations

import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from fastapi import HTTPException

from app import main as worker_main


class RemoteWorkerSecurityTests(unittest.TestCase):
    def test_complete_accepts_only_files_from_worker_upload_directory(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            runtime_dir = Path(tmp_dir) / "runtime"
            uploaded = runtime_dir / "remote_worker_uploads" / "job_123" / "final" / "final.mp4"
            uploaded.parent.mkdir(parents=True)
            uploaded.write_bytes(b"mp4")

            with mock.patch.object(worker_main, "RUNTIME_DIR", runtime_dir):
                resolved = worker_main._worker_uploaded_path(
                    "job_123",
                    "final",
                    str(uploaded),
                    missing_detail="Uploaded final video is missing.",
                )

        self.assertEqual(resolved, uploaded.resolve())

    def test_complete_rejects_existing_paths_outside_worker_upload_directory(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            runtime_dir = Path(tmp_dir) / "runtime"
            outside = Path(tmp_dir) / "outside.mp4"
            outside.write_bytes(b"mp4")

            with mock.patch.object(worker_main, "RUNTIME_DIR", runtime_dir):
                with self.assertRaises(HTTPException) as raised:
                    worker_main._worker_uploaded_path(
                        "job_123",
                        "final",
                        str(outside),
                        missing_detail="Uploaded final video is missing.",
                    )

        self.assertEqual(raised.exception.status_code, 400)
        self.assertIn("outside the worker upload directory", str(raised.exception.detail))

    def test_extract_worker_bundle_allows_safe_bundle_at_size_boundary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            jobs_dir = Path(tmp_dir) / "jobs"
            bundle = Path(tmp_dir) / "bundle.zip"
            with zipfile.ZipFile(bundle, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("output.txt", b"1234")

            with (
                mock.patch.object(worker_main, "JOBS_DIR", jobs_dir),
                mock.patch.object(worker_main, "MAX_WORKER_BUNDLE_UNCOMPRESSED_BYTES", 4, create=True),
                mock.patch.object(worker_main, "MAX_WORKER_BUNDLE_FILES", 1, create=True),
            ):
                extracted = worker_main._extract_worker_bundle("job_123", bundle)

            self.assertEqual((extracted / "output.txt").read_bytes(), b"1234")
            self.assertFalse((jobs_dir / "job_123").exists())
            self.assertIn(".job_123.remote-staging-", extracted.name)

    def test_extract_worker_bundle_rejects_uncompressed_size_limit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            jobs_dir = Path(tmp_dir) / "jobs"
            bundle = Path(tmp_dir) / "bundle.zip"
            with zipfile.ZipFile(bundle, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("output.txt", b"12345")

            with (
                mock.patch.object(worker_main, "JOBS_DIR", jobs_dir),
                mock.patch.object(worker_main, "MAX_WORKER_BUNDLE_UNCOMPRESSED_BYTES", 4, create=True),
                self.assertRaises(HTTPException) as raised,
            ):
                worker_main._extract_worker_bundle("job_123", bundle)

            self.assertEqual(raised.exception.status_code, 413)
            self.assertFalse((jobs_dir / "job_123").exists())
            self.assertEqual(list(jobs_dir.glob(".job_123.remote-staging-*")), [])

    def test_extract_worker_bundle_rejects_file_count_limit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            jobs_dir = Path(tmp_dir) / "jobs"
            bundle = Path(tmp_dir) / "bundle.zip"
            with zipfile.ZipFile(bundle, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("a.txt", b"a")
                archive.writestr("b.txt", b"b")

            with (
                mock.patch.object(worker_main, "JOBS_DIR", jobs_dir),
                mock.patch.object(worker_main, "MAX_WORKER_BUNDLE_FILES", 1, create=True),
                self.assertRaises(HTTPException) as raised,
            ):
                worker_main._extract_worker_bundle("job_123", bundle)

            self.assertEqual(raised.exception.status_code, 413)
            self.assertFalse((jobs_dir / "job_123").exists())
            self.assertEqual(list(jobs_dir.glob(".job_123.remote-staging-*")), [])

    def test_public_job_bundle_uses_project_and_job_subdirectories(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            runtime_dir = Path(tmp_dir) / "runtime"
            work_dir = Path(tmp_dir) / "work"
            work_dir.mkdir()
            (work_dir / "plan.json").write_text("{}", encoding="utf-8")
            final_path = Path(tmp_dir) / "final.mp4"
            final_path.write_bytes(b"mp4")
            row = {
                "id": "job_123",
                "source_video_id": "source_0531",
                "title": "0531 main remix",
                "status": "COMPLETED",
                "phase": "Ready",
                "progress": 100,
                "created_at": "2026-05-31T00:00:00Z",
                "updated_at": "2026-05-31T00:01:00Z",
                "duration_label": "00:40",
                "source_type": "upload",
                "source_label": "Local file",
                "poster_seed": "job_123",
                "source_ref": "",
                "preview_url": "",
                "selected_character_ids": '["stewie_clean","peter_clean"]',
                "subtitle_template_id": "signal-yellow",
                "subtitle_position": "safe",
                "resolution": "1080x1920",
                "output_label": "Growth final render",
                "original_path": None,
                "work_dir": str(work_dir),
                "final_path": str(final_path),
                "error_message": None,
                "project_mode": "growth",
                "video_style_id": "educational",
                "script_input_mode": "remix",
                "product_name": None,
                "product_summary": None,
                "product_url": None,
                "target_audience": None,
                "cta_text": None,
                "editor_state_json": None,
                "parent_job_id": None,
                "variant_index": None,
                "fix_state_json": None,
            }

            with mock.patch.object(worker_main, "RUNTIME_DIR", runtime_dir):
                bundle = worker_main._write_public_job_bundle([row], "0531 main remix")

            with zipfile.ZipFile(bundle) as archive:
                names = set(archive.namelist())

            self.assertIn("0531_main_remix/main-job_123/job.json", names)
            self.assertIn("0531_main_remix/main-job_123/final/final.mp4", names)
            self.assertIn("0531_main_remix/main-job_123/artifacts/plan.json", names)

            with mock.patch.object(worker_main, "RUNTIME_DIR", runtime_dir):
                final_only_bundle = worker_main._write_public_job_bundle(
                    [row],
                    "0531 main remix",
                    include_artifacts=False,
                    include_metadata=False,
                )

            with zipfile.ZipFile(final_only_bundle) as archive:
                final_only_names = set(archive.namelist())

            self.assertEqual(final_only_names, {"0531_main_remix/main-job_123.mp4"})


if __name__ == "__main__":
    unittest.main()
