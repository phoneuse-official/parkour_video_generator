from __future__ import annotations

import importlib.util
import tempfile
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[3]
BURN_SUBTITLES = REPO_ROOT / "vendor" / "subtitle-tools" / "burn_subtitles.py"

spec = importlib.util.spec_from_file_location("burn_subtitles", BURN_SUBTITLES)
assert spec and spec.loader
burn_subtitles = importlib.util.module_from_spec(spec)
spec.loader.exec_module(burn_subtitles)


class SubtitleParsingTests(unittest.TestCase):
    def test_json_segments_are_normalized_and_collapsed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            track_path = Path(tmp_dir) / "track.json"
            track_path.write_text(
                """
                {
                  "segments": [
                    {"start": -1, "end": 0.2, "text": "  Hello   world "},
                    {"start": 0.25, "end": 0.7, "text": "Hello world"}
                  ]
                }
                """,
                encoding="utf-8",
            )

            segments = burn_subtitles.load_segments(track_path)

        self.assertEqual(len(segments), 1)
        self.assertEqual(segments[0]["start"], 0.0)
        self.assertEqual(segments[0]["end"], 0.7)
        self.assertEqual(segments[0]["text"], "Hello world")

    def test_ass_segments_strip_tags_and_line_breaks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            track_path = Path(tmp_dir) / "track.ass"
            track_path.write_text(
                "\n".join(
                    [
                        "[Events]",
                        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
                        "Dialogue: 0,0:00:01.20,0:00:02.45,Default,,0,0,0,,{\\an8}Ship\\Nfast",
                    ]
                ),
                encoding="utf-8",
            )

            segments = burn_subtitles.load_segments(track_path)

        self.assertEqual(
            segments,
            [
                {
                    "start": 1.2,
                    "end": 2.45,
                    "text": "Ship fast",
                }
            ],
        )

    def test_subtitle_position_defaults_to_bottom_band(self) -> None:
        self.assertEqual(burn_subtitles.subtitle_y_ratio("center"), 0.35)
        self.assertEqual(burn_subtitles.subtitle_y_ratio("bottom"), 0.84)
        self.assertEqual(burn_subtitles.subtitle_y_ratio("unknown"), 0.84)


if __name__ == "__main__":
    unittest.main()
