from __future__ import annotations

from io import BytesIO
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient
from PIL import Image


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import main as worker_main  # noqa: E402
from app import media_library  # noqa: E402


def _png_1x1() -> bytes:
    output = BytesIO()
    Image.new("RGB", (1, 1), color=(0, 0, 0)).save(output, format="PNG")
    return output.getvalue()


PNG_1X1 = _png_1x1()


class MediaLibraryUploadValidationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(worker_main.app, client=("127.0.0.1", 50000))

    @contextmanager
    def _patch_media_library(self, tmp_dir: str):
        media_dir = Path(tmp_dir)
        index_path = media_dir / "media-library.json"
        with (
            mock.patch.object(worker_main, "MEDIA_LIBRARY_DIR", media_dir),
            mock.patch.object(media_library, "MEDIA_LIBRARY_DIR", media_dir),
            mock.patch.object(media_library, "MEDIA_LIBRARY_INDEX", index_path),
        ):
            yield

    def test_valid_png_upload_registers_image_asset(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with self._patch_media_library(tmp_dir):
                response = self.client.post(
                    "/api/media-library/upload",
                    files={"file": ("logo.png", PNG_1X1, "image/png")},
                )

            self.assertEqual(response.status_code, 200)
            asset = response.json()["asset"]
            self.assertEqual(asset["mediaType"], "image")
            self.assertEqual(asset["label"], "logo")
            self.assertTrue((Path(tmp_dir) / asset["filename"]).exists())
            self.assertEqual(asset["previewImageUrl"], asset["url"])

    def test_valid_mp4_upload_registers_video_asset(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                self._patch_media_library(tmp_dir),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=0.5) as ffprobe,
            ):
                response = self.client.post(
                    "/api/media-library/upload",
                    files={"file": ("clip.mp4", b"fake mp4 bytes", "video/mp4")},
                )

            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["asset"]["mediaType"], "video")
            ffprobe.assert_called_once()

    def test_text_upload_is_rejected_before_registration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                self._patch_media_library(tmp_dir),
                mock.patch.object(worker_main, "media_library_asset_from_file") as register,
            ):
                response = self.client.post(
                    "/api/media-library/upload",
                    files={"file": ("notes.txt", b"not media", "text/plain")},
                )

            self.assertEqual(response.status_code, 400)
            self.assertIn("PNG, JPG, GIF, WEBP, MP4, MOV, M4V, or WEBM", response.json()["error"])
            register.assert_not_called()

    def test_svg_upload_is_rejected_before_registration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                self._patch_media_library(tmp_dir),
                mock.patch.object(worker_main, "media_library_asset_from_file") as register,
            ):
                response = self.client.post(
                    "/api/media-library/upload",
                    files={"file": ("unsafe.svg", b"<svg><script>alert(1)</script></svg>", "image/svg+xml")},
                )

            self.assertEqual(response.status_code, 400)
            register.assert_not_called()

    def test_oversized_upload_is_rejected_and_partial_file_removed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                self._patch_media_library(tmp_dir),
                mock.patch.object(worker_main, "MEDIA_LIBRARY_UPLOAD_MAX_BYTES", 4, create=True),
                mock.patch.object(worker_main, "media_library_asset_from_file") as register,
            ):
                response = self.client.post(
                    "/api/media-library/upload",
                    files={"file": ("logo.png", PNG_1X1, "image/png")},
                )

            self.assertEqual(response.status_code, 413)
            self.assertEqual(list(Path(tmp_dir).iterdir()), [])
            register.assert_not_called()

    def test_fake_image_payload_is_rejected_and_partial_file_removed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                self._patch_media_library(tmp_dir),
                mock.patch.object(worker_main, "media_library_asset_from_file") as register,
            ):
                response = self.client.post(
                    "/api/media-library/upload",
                    files={"file": ("logo.png", b"<html>not an image</html>", "image/png")},
                )

            self.assertEqual(response.status_code, 400)
            self.assertIn("valid media file", response.json()["error"])
            self.assertEqual(list(Path(tmp_dir).iterdir()), [])
            register.assert_not_called()

    def test_empty_upload_is_rejected_and_partial_file_removed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                self._patch_media_library(tmp_dir),
                mock.patch.object(worker_main, "media_library_asset_from_file") as register,
            ):
                response = self.client.post(
                    "/api/media-library/upload",
                    files={"file": ("logo.png", b"", "image/png")},
                )

            self.assertEqual(response.status_code, 400)
            self.assertEqual(list(Path(tmp_dir).iterdir()), [])
            register.assert_not_called()


if __name__ == "__main__":
    unittest.main()
