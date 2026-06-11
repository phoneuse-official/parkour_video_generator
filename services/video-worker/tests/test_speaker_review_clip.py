from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402


def write_bytes(path: Path, size: int) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)
    return path


class SpeakerReviewClipTests(unittest.TestCase):
    def test_small_source_is_used_directly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            original = write_bytes(tmp / "source.mp4", 1024)

            with mock.patch.object(pipeline, "speaker_review_max_video_bytes", return_value=2048):
                selected = pipeline.prepare_speaker_review_video(original, tmp)

        self.assertEqual(selected, original)

    def test_large_source_reuses_valid_cached_review_clip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            original = write_bytes(tmp / "source.mov", 4096)
            review = write_bytes(tmp / "speaker_review_source.mp4", 1536)

            with (
                mock.patch.object(pipeline, "speaker_review_max_video_bytes", return_value=2048),
                mock.patch.object(pipeline, "_safe_video_duration", return_value=10.0),
                mock.patch.object(pipeline, "run_process", side_effect=AssertionError("should reuse cache")),
            ):
                selected = pipeline.prepare_speaker_review_video(original, tmp)

        self.assertEqual(selected, review)

    def test_large_source_transcodes_until_clip_fits_limit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            original = write_bytes(tmp / "source.mov", 4096)
            writes = [3072, 1536]

            def fake_run_process(args: list[str], **_kwargs: object) -> str:
                output = Path(args[-1])
                write_bytes(output, writes.pop(0))
                return ""

            with (
                mock.patch.object(pipeline, "speaker_review_max_video_bytes", return_value=2048),
                mock.patch.object(pipeline, "_safe_video_duration", return_value=10.0),
                mock.patch.object(pipeline, "run_process", side_effect=fake_run_process) as run_mock,
            ):
                selected = pipeline.prepare_speaker_review_video(original, tmp)

            metadata = tmp / "speaker_review_source.json"
            selected_size = selected.stat().st_size
            metadata_exists = metadata.exists()

            self.assertEqual(selected.name, "speaker_review_source.mp4")
            self.assertEqual(selected_size, 1536)
            self.assertEqual(run_mock.call_count, 2)
            self.assertTrue(metadata_exists)


if __name__ == "__main__":
    unittest.main()
