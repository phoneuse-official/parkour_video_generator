from __future__ import annotations

import tempfile
import unittest
import uuid
from pathlib import Path

from app import reference_video
from app.reference_video import ReferenceVideoError


class ReferenceVideoSourceTests(unittest.TestCase):
    def _write_video(self, root: Path | None = None, suffix: str = ".mp4") -> Path:
        directory = root or reference_video.REFERENCE_VIDEOS_DIR
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / f"test_reference_{uuid.uuid4().hex[:8]}{suffix}"
        path.write_bytes(b"not-a-real-video")
        self.addCleanup(path.unlink, missing_ok=True)
        return path

    def test_api_rejects_raw_local_paths(self) -> None:
        local_video = self._write_video()

        with self.assertRaises(ReferenceVideoError) as raised:
            reference_video.stage_reference_video(source_url=str(local_video))

        self.assertIn("Upload the video instead", str(raised.exception))

    def test_trusted_bridge_allows_project_local_video_paths(self) -> None:
        local_video = self._write_video()

        source_path, meta = reference_video.stage_reference_video(
            source_url=str(local_video),
            allow_local_path=True,
        )

        self.assertEqual(source_path, local_video.resolve())
        self.assertEqual(meta["type"], "local-path")

    def test_trusted_bridge_rejects_non_video_local_paths(self) -> None:
        local_file = self._write_video(suffix=".txt")

        with self.assertRaises(ReferenceVideoError) as raised:
            reference_video.stage_reference_video(
                source_url=str(local_file),
                allow_local_path=True,
            )

        self.assertIn("Reference video must", str(raised.exception))

    def test_reference_asset_rejects_direct_paths_outside_project_media(self) -> None:
        temp = tempfile.NamedTemporaryFile(suffix=".mp4", delete=False)
        temp.close()
        outside_path = Path(temp.name)
        self.addCleanup(outside_path.unlink, missing_ok=True)

        with self.assertRaises(ReferenceVideoError) as raised:
            reference_video.stage_reference_video(
                reference_asset_id="asset_1",
                assets=[
                    {
                        "id": "asset_1",
                        "filename": "outside.mp4",
                        "mediaType": "video/mp4",
                        "path": str(outside_path),
                    }
                ],
            )

        self.assertIn("project media directory", str(raised.exception))

    def test_reference_asset_accepts_uploaded_video_url(self) -> None:
        upload_video = self._write_video(reference_video.UPLOADS_DIR)

        source_path, meta = reference_video.stage_reference_video(
            reference_asset_id="asset_1",
            assets=[
                {
                    "id": "asset_1",
                    "filename": upload_video.name,
                    "mediaType": "video/mp4",
                    "url": f"/api/uploads/{upload_video.name}",
                }
            ],
        )

        self.assertEqual(source_path, upload_video.resolve())
        self.assertEqual(meta["type"], "upload")

    def test_remote_reference_url_rejects_private_hosts(self) -> None:
        with self.assertRaises(ReferenceVideoError) as raised:
            reference_video.stage_reference_video(source_url="http://127.0.0.1/video.mp4")

        self.assertIn("public internet host", str(raised.exception))

    def test_remote_reference_url_requires_video_suffix(self) -> None:
        with self.assertRaises(ReferenceVideoError) as raised:
            reference_video._validate_remote_reference_url("https://example.com/reference.txt")

        self.assertIn("must point to", str(raised.exception))


if __name__ == "__main__":
    unittest.main()
