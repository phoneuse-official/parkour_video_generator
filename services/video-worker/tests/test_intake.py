from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.intake import parse_instagram_input, shortcode_from_url  # noqa: E402


class InstagramIntakeTests(unittest.TestCase):
    def test_instagram_post_url_is_parsed_as_single_video(self) -> None:
        parsed = parse_instagram_input("https://www.instagram.com/p/DS-tWvXE8mn/")

        self.assertEqual(parsed["type"], "video")
        self.assertEqual(shortcode_from_url(str(parsed["trimmed"])), "DS-tWvXE8mn")

    def test_instagram_reel_url_extracts_shortcode(self) -> None:
        self.assertEqual(shortcode_from_url("https://www.instagram.com/reel/ABC123xyz/"), "ABC123xyz")

    def test_instagram_tv_url_extracts_shortcode(self) -> None:
        self.assertEqual(shortcode_from_url("https://www.instagram.com/tv/TV123xyz/"), "TV123xyz")

    def test_instagram_profile_url_stays_profile_input(self) -> None:
        parsed = parse_instagram_input("https://www.instagram.com/minecraft/")

        self.assertEqual(parsed["type"], "profile")


if __name__ == "__main__":
    unittest.main()
