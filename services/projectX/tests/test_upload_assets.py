from __future__ import annotations

import unittest

from fastapi import HTTPException

from app import main as projectx_main


class UploadAssetTests(unittest.TestCase):
    def test_allows_common_image_and_video_assets(self) -> None:
        self.assertEqual(projectx_main._safe_upload_asset_suffix("clip.MP4"), ".mp4")
        self.assertEqual(projectx_main._safe_upload_asset_suffix("poster.webp"), ".webp")

    def test_rejects_non_media_uploads(self) -> None:
        with self.assertRaises(HTTPException) as raised:
            projectx_main._safe_upload_asset_suffix("script.py")

        self.assertEqual(raised.exception.status_code, 400)
        self.assertIn("image, GIF, or video", str(raised.exception.detail))


if __name__ == "__main__":
    unittest.main()
