from __future__ import annotations

import tempfile
import unittest
import uuid
from pathlib import Path

from app import media_plan


class MediaPlanPathTests(unittest.TestCase):
    def _write_upload(self, suffix: str = ".png") -> Path:
        media_plan.UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        path = media_plan.UPLOADS_DIR / f"test_media_{uuid.uuid4().hex[:8]}{suffix}"
        path.write_bytes(b"media")
        self.addCleanup(path.unlink, missing_ok=True)
        return path

    def test_resolves_uploaded_asset_url(self) -> None:
        upload = self._write_upload(".mp4")

        resolved = media_plan.resolve_asset_path({"url": f"/api/uploads/{upload.name}"})

        self.assertEqual(resolved, upload.resolve())

    def test_accepts_direct_paths_inside_project_media_roots(self) -> None:
        upload = self._write_upload(".png")

        resolved = media_plan.resolve_asset_path({"path": str(upload)})

        self.assertEqual(resolved, upload.resolve())

    def test_ignores_direct_paths_outside_project_media_roots(self) -> None:
        temp = tempfile.NamedTemporaryFile(suffix=".mp4", delete=False)
        temp.close()
        outside_path = Path(temp.name)
        self.addCleanup(outside_path.unlink, missing_ok=True)

        resolved = media_plan.resolve_asset_path({"path": str(outside_path)})

        self.assertIsNone(resolved)

    def test_ignores_non_media_direct_paths(self) -> None:
        temp = tempfile.NamedTemporaryFile(suffix=".txt", delete=False)
        temp.close()
        outside_path = Path(temp.name)
        self.addCleanup(outside_path.unlink, missing_ok=True)

        resolved = media_plan.resolve_asset_path({"path": str(outside_path)})

        self.assertIsNone(resolved)


if __name__ == "__main__":
    unittest.main()
