import unittest
import sys

from app import render_pipeline, subtitle_burner


class BuildWordSubtitleSegmentsTest(unittest.TestCase):
    def test_builds_word_level_segments_from_audio_plan(self) -> None:
        audio_plan = {
            "scenes": [
                {
                    "index": 0,
                    "line": "hello brave world",
                    "start": 1.0,
                    "end": 2.2,
                },
                {
                    "index": 1,
                    "line": "next",
                    "start": 2.5,
                    "end": 3.0,
                },
            ]
        }

        self.assertTrue(
            hasattr(render_pipeline, "build_word_subtitle_segments"),
            "render pipeline exposes fallback word subtitle builder",
        )
        segments = render_pipeline.build_word_subtitle_segments(audio_plan)

        self.assertEqual(
            [segment["text"] for segment in segments],
            ["HELLO", "BRAVE", "WORLD", "NEXT"],
        )
        self.assertEqual(segments[0]["start"], 1.0)
        self.assertGreater(segments[0]["end"], segments[0]["start"])
        self.assertEqual(segments[2]["end"], 2.2)
        self.assertEqual(segments[3]["start"], 2.5)
        self.assertEqual(segments[3]["end"], 3.0)

    def test_subtitle_burner_uses_current_python_by_default(self) -> None:
        self.assertTrue(
            hasattr(render_pipeline, "_subtitle_burner_python"),
            "render pipeline exposes subtitle burner interpreter resolver",
        )
        self.assertEqual(render_pipeline._subtitle_burner_python(), sys.executable)

    def test_subtitle_burner_accepts_safe_position(self) -> None:
        self.assertEqual(subtitle_burner.subtitle_y_ratio("safe"), 0.62)


if __name__ == "__main__":
    unittest.main()
