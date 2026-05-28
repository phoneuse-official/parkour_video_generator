from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[3]
DOWNLOADER_PATH = REPO_ROOT / "vendor" / "Minecraft" / "download_instagram_reel.py"

spec = importlib.util.spec_from_file_location("download_instagram_reel", DOWNLOADER_PATH)
assert spec is not None
downloader = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(downloader)


class InstagramDownloaderTests(unittest.TestCase):
    def test_downloader_extracts_shortcode_from_post_url(self) -> None:
        self.assertEqual(
            downloader.shortcode_from_url("https://www.instagram.com/p/DS-tWvXE8mn/"),
            "DS-tWvXE8mn",
        )

    def test_downloader_extracts_shortcode_from_reel_url(self) -> None:
        self.assertEqual(
            downloader.shortcode_from_url("https://www.instagram.com/reel/ABC123xyz/"),
            "ABC123xyz",
        )


if __name__ == "__main__":
    unittest.main()
