from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.hard_ads import build_hard_ad_filter_complex  # noqa: E402


class HardAdVariantTests(unittest.TestCase):
    def test_inset_blur_filter_preserves_full_ad_foreground_and_audio_concat(self) -> None:
        filter_complex = build_hard_ad_filter_complex("0:a", "1:a", "inset_blur")

        self.assertIn("split=2", filter_complex)
        self.assertIn("scale=972:1728:force_original_aspect_ratio=decrease", filter_complex)
        self.assertIn("overlay=(W-w)/2:(H-h)/2", filter_complex)
        self.assertIn("[0:a]aformat=sample_rates=44100:channel_layouts=stereo,aresample=44100[a0]", filter_complex)
        self.assertIn("[1:a]aformat=sample_rates=44100:channel_layouts=stereo,aresample=44100[a1]", filter_complex)
        self.assertIn("[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]", filter_complex)

    def test_original_filter_does_not_apply_inset_or_blur(self) -> None:
        filter_complex = build_hard_ad_filter_complex("2:a", "3:a", "original")

        self.assertIn("scale=1080:1920:force_original_aspect_ratio=decrease", filter_complex)
        self.assertNotIn("gblur", filter_complex)
        self.assertNotIn("overlay=(W-w)/2:(H-h)/2", filter_complex)


if __name__ == "__main__":
    unittest.main()
