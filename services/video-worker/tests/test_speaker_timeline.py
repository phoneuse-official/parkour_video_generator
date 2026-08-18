from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402


class SpeakerTimelineTests(unittest.TestCase):
    def test_tts_words_follow_review_and_unknown_speakers_map_to_stewie(self) -> None:
        reviewed = [
            {"start": 0.0, "end": 1.0, "speaker": "peter", "confidence": 1.0},
            {"start": 1.0, "end": 2.0, "speaker": "brian", "confidence": 0.9},
            {"start": 2.0, "end": 3.0, "speaker": "stewie", "confidence": 1.0},
        ]
        words = [
            {"start": 0.1, "end": 0.9, "text": "Peter line"},
            {"start": 1.1, "end": 1.9, "text": "Brian line"},
            {"start": 2.1, "end": 2.9, "text": "Stewie line"},
            {"start": 3.2, "end": 3.5, "text": "Unclassified line"},
        ]

        aligned = pipeline.align_reviewed_speakers_to_subtitles(reviewed, words)

        self.assertEqual([row["speaker"] for row in aligned], ["peter", "stewie"])
        self.assertEqual(aligned[0]["start"], 0.1)
        self.assertEqual(aligned[0]["end"], 0.9)
        self.assertEqual(aligned[1]["start"], 1.1)
        self.assertEqual(aligned[1]["end"], 3.5)

    def test_confirmed_track_is_bound_to_source_subtitle_and_contract(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            subtitles = root / "subtitle_track.json"
            confirmed = root / "speaker_track.confirmed.json"
            source.write_bytes(b"source-audio")
            subtitles.write_text(json.dumps({"segments": []}), encoding="utf-8")
            confirmed.write_text(
                json.dumps(
                    {
                        "contractVersion": pipeline.SPEAKER_TRACK_CONTRACT_VERSION,
                        "sourceSha256": pipeline._sha256_file(source),
                        "subtitleTrackSha256": pipeline._sha256_file(subtitles),
                        "segments": [{"start": 0.0, "end": 1.0, "speaker": "peter"}],
                    }
                ),
                encoding="utf-8",
            )

            self.assertTrue(
                pipeline._confirmed_speaker_track_is_current(confirmed, source, subtitles)
            )
            source.write_bytes(b"different-audio")
            self.assertFalse(
                pipeline._confirmed_speaker_track_is_current(confirmed, source, subtitles)
            )


if __name__ == "__main__":
    unittest.main()
