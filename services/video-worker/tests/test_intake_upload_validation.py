from __future__ import annotations

import sys
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import main as worker_main  # noqa: E402


class IntakeUploadValidationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(worker_main.app, client=("127.0.0.1", 50000))

    def test_valid_mp4_upload_is_registered_as_source_video(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            uploads_dir = Path(tmp_dir)
            with (
                mock.patch.object(worker_main, "UPLOADS_DIR", uploads_dir),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=12.0),
            ):
                response = self.client.post(
                    "/api/intake/upload",
                    files={"file": ("clip.mp4", b"fake mp4 bytes", "video/mp4")},
                )

            self.assertEqual(response.status_code, 200)
            payload = response.json()
            self.assertEqual(payload["inputType"], "upload")
            source = payload["sourceVideos"][0]
            self.assertEqual(source["title"], "clip")
            self.assertEqual(source["durationLabel"], "00:12")
            self.assertTrue(source["sourceRef"].startswith("upload:upload_"))
            uploaded_name = source["sourceRef"].split(":", 1)[1]
            self.assertEqual((uploads_dir / uploaded_name).read_bytes(), b"fake mp4 bytes")

    def test_non_video_extension_is_rejected_before_ffprobe(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                mock.patch.object(worker_main, "UPLOADS_DIR", Path(tmp_dir)),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=0.0) as ffprobe,
            ):
                response = self.client.post(
                    "/api/intake/upload",
                    files={"file": ("notes.txt", b"not a video", "text/plain")},
            )

            self.assertEqual(response.status_code, 400)
            self.assertIn("MP4, MOV, M4V, or WEBM", response.json()["error"])
            ffprobe.assert_not_called()

    def test_missing_extension_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                mock.patch.object(worker_main, "UPLOADS_DIR", Path(tmp_dir)),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=0.0) as ffprobe,
            ):
                response = self.client.post(
                    "/api/intake/upload",
                    files={"file": ("clip", b"fake mp4 bytes", "video/mp4")},
                )

            self.assertEqual(response.status_code, 400)
            ffprobe.assert_not_called()

    def test_oversized_upload_is_rejected_and_partial_file_removed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            uploads_dir = Path(tmp_dir)
            with (
                mock.patch.object(worker_main, "UPLOADS_DIR", uploads_dir),
                mock.patch.object(worker_main, "SOURCE_UPLOAD_MAX_BYTES", 4, create=True),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=0.0) as ffprobe,
            ):
                response = self.client.post(
                    "/api/intake/upload",
                    files={"file": ("clip.mp4", b"12345", "video/mp4")},
                )

            self.assertEqual(response.status_code, 413)
            self.assertEqual(list(uploads_dir.iterdir()), [])
            ffprobe.assert_not_called()

    def test_empty_upload_is_rejected_and_partial_file_removed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            uploads_dir = Path(tmp_dir)
            with (
                mock.patch.object(worker_main, "UPLOADS_DIR", uploads_dir),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=0.0) as ffprobe,
            ):
                response = self.client.post(
                    "/api/intake/upload",
                    files={"file": ("clip.mp4", b"", "video/mp4")},
                )

            self.assertEqual(response.status_code, 400)
            self.assertEqual(list(uploads_dir.iterdir()), [])
            ffprobe.assert_not_called()

    def test_unreadable_video_upload_is_rejected_and_file_removed(self) -> None:
        client = TestClient(worker_main.app, client=("127.0.0.1", 50000), raise_server_exceptions=False)
        with tempfile.TemporaryDirectory() as tmp_dir:
            uploads_dir = Path(tmp_dir)
            with (
                mock.patch.object(worker_main, "UPLOADS_DIR", uploads_dir),
                mock.patch.object(
                    worker_main,
                    "ffprobe_duration",
                    side_effect=subprocess.CalledProcessError(1, ["ffprobe"]),
                ),
            ):
                response = client.post(
                    "/api/intake/upload",
                    files={"file": ("clip.mp4", b"not really an mp4", "video/mp4")},
                )

            self.assertEqual(response.status_code, 400)
            self.assertIn("valid source video", response.json()["error"])
            self.assertEqual(list(uploads_dir.iterdir()), [])

    def test_unhandled_upload_processing_error_returns_json_500(self) -> None:
        client = TestClient(worker_main.app, client=("127.0.0.1", 50000), raise_server_exceptions=False)
        with tempfile.TemporaryDirectory() as tmp_dir:
            uploads_dir = Path(tmp_dir)
            with (
                mock.patch.object(worker_main, "UPLOADS_DIR", uploads_dir),
                mock.patch.object(worker_main, "_copy_source_upload", side_effect=RuntimeError("disk write failed")),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=12.0) as ffprobe,
            ):
                response = client.post(
                    "/api/intake/upload",
                    files={"file": ("clip.mp4", b"fake mp4 bytes", "video/mp4")},
                )

            self.assertEqual(response.status_code, 500)
            self.assertIn("Upload failed while processing the video", response.json()["error"])
            self.assertEqual(list(uploads_dir.iterdir()), [])
            ffprobe.assert_not_called()


if __name__ == "__main__":
    unittest.main()
