from __future__ import annotations

import tempfile
import unittest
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


if __name__ == "__main__":
    unittest.main()
