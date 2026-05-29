from __future__ import annotations

import importlib.util
import http.client
import json
import tempfile
import unittest
from unittest import mock
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[3]
BURN_SUBTITLES = REPO_ROOT / "vendor" / "subtitle-tools" / "burn_subtitles.py"
EXTRACT_SUBTITLES = REPO_ROOT / "vendor" / "subtitle-tools" / "extract_subtitles_with_gemini.py"

spec = importlib.util.spec_from_file_location("burn_subtitles", BURN_SUBTITLES)
assert spec and spec.loader
burn_subtitles = importlib.util.module_from_spec(spec)
spec.loader.exec_module(burn_subtitles)

extract_spec = importlib.util.spec_from_file_location("extract_subtitles_with_gemini", EXTRACT_SUBTITLES)
assert extract_spec and extract_spec.loader
extract_subtitles = importlib.util.module_from_spec(extract_spec)
extract_spec.loader.exec_module(extract_subtitles)


class _FakeResponse:
    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None

    def read(self) -> bytes:
        return json.dumps({"choices": [{"message": {"content": "{\"frames\": []}"}}]}).encode("utf-8")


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

    def test_chat_completion_retries_remote_disconnect(self) -> None:
        attempts = {"count": 0}

        def flaky_urlopen(_request, timeout):
            attempts["count"] += 1
            if attempts["count"] == 1:
                raise http.client.RemoteDisconnected("closed")
            return _FakeResponse()

        with mock.patch.object(extract_subtitles.urllib.request, "urlopen", side_effect=flaky_urlopen):
            with mock.patch.object(extract_subtitles.time, "sleep"):
                raw = extract_subtitles.chat_completion([], "https://example.test", "secret", ["model-a"])

        self.assertEqual(raw, "{\"frames\": []}")
        self.assertEqual(attempts["count"], 2)


if __name__ == "__main__":
    unittest.main()
