from __future__ import annotations

from contextlib import contextmanager
from io import BytesIO
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient
from PIL import Image


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import main as worker_main  # noqa: E402


def _png_1x1() -> bytes:
    output = BytesIO()
    Image.new("RGB", (1, 1), color=(24, 48, 72)).save(output, format="PNG")
    return output.getvalue()


PNG_1X1 = _png_1x1()


class CharacterUploadValidationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(worker_main.app, client=("127.0.0.1", 50000))

    @contextmanager
    def _patch_character_uploads(self, tmp_dir: str):
        uploads_dir = Path(tmp_dir)
        index_path = uploads_dir / "characters.json"
        with (
            mock.patch.object(worker_main, "CHARACTER_UPLOADS_DIR", uploads_dir),
            mock.patch.object(worker_main, "CHARACTER_UPLOADS_INDEX", index_path),
        ):
            yield

    def test_valid_png_upload_registers_character_and_preview(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with self._patch_character_uploads(tmp_dir):
                response = self.client.post(
                    "/api/characters/upload",
                    data={"label": "Mascot", "slot": "left", "brandName": "Acme"},
                    files={"file": ("mascot.png", PNG_1X1, "image/png")},
                )

                self.assertEqual(response.status_code, 200)
                payload = response.json()
                character = payload["character"]
                self.assertEqual(character["name"], "Mascot")
                self.assertEqual(character["slot"], "left")
                self.assertTrue(Path(character["assetPath"]).exists())

                preview = self.client.get(character["previewUrl"])
                self.assertEqual(preview.status_code, 200)

    def test_missing_extension_is_rejected_before_index_write(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with self._patch_character_uploads(tmp_dir):
                response = self.client.post(
                    "/api/characters/upload",
                    data={"label": "Mascot", "slot": "right", "brandName": "Acme"},
                    files={"file": ("mascot", PNG_1X1, "image/png")},
                )

            self.assertEqual(response.status_code, 400)
            self.assertEqual(list(Path(tmp_dir).iterdir()), [])

    def test_oversized_upload_is_rejected_and_partial_file_removed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                self._patch_character_uploads(tmp_dir),
                mock.patch.object(worker_main, "CHARACTER_UPLOAD_MAX_BYTES", 4, create=True),
            ):
                response = self.client.post(
                    "/api/characters/upload",
                    data={"label": "Mascot", "slot": "right", "brandName": "Acme"},
                    files={"file": ("mascot.png", PNG_1X1, "image/png")},
                )

            self.assertEqual(response.status_code, 413)
            self.assertEqual(list(Path(tmp_dir).iterdir()), [])

    def test_empty_upload_is_rejected_and_partial_file_removed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with self._patch_character_uploads(tmp_dir):
                response = self.client.post(
                    "/api/characters/upload",
                    data={"label": "Mascot", "slot": "right", "brandName": "Acme"},
                    files={"file": ("mascot.png", b"", "image/png")},
                )

            self.assertEqual(response.status_code, 400)
            self.assertEqual(list(Path(tmp_dir).iterdir()), [])

    def test_fake_image_payload_is_rejected_and_partial_file_removed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with self._patch_character_uploads(tmp_dir):
                response = self.client.post(
                    "/api/characters/upload",
                    data={"label": "Mascot", "slot": "right", "brandName": "Acme"},
                    files={"file": ("mascot.png", b"<html>not an image</html>", "image/png")},
                )

            self.assertEqual(response.status_code, 400)
            self.assertIn("valid character image", response.json()["error"])
            self.assertEqual(list(Path(tmp_dir).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
