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
            self.assertEqual(list((jobs_dir / "job_123").iterdir()), [])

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
            self.assertEqual(list((jobs_dir / "job_123").iterdir()), [])


if __name__ == "__main__":
    unittest.main()
