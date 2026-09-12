from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402


class VideoResolutionMetadataTests(unittest.TestCase):
    def test_reads_real_final_file_dimensions(self) -> None:
        capture = mock.Mock()
        capture.isOpened.return_value = True
        capture.get.side_effect = lambda key: {
            pipeline.cv2.CAP_PROP_FRAME_WIDTH: 720,
            pipeline.cv2.CAP_PROP_FRAME_HEIGHT: 1280,
        }.get(key, 0)

        with mock.patch.object(pipeline.cv2, "VideoCapture", return_value=capture):
            self.assertEqual(
                pipeline._safe_video_resolution(Path("final.mp4"), "1080x1920"),
                "720x1280",
            )

        capture.release.assert_called_once_with()

    def test_keeps_existing_label_when_probe_cannot_open(self) -> None:
        capture = mock.Mock()
        capture.isOpened.return_value = False

        with mock.patch.object(pipeline.cv2, "VideoCapture", return_value=capture):
            self.assertEqual(
                pipeline._safe_video_resolution(Path("missing.mp4"), "1080x1920"),
                "1080x1920",
            )

        capture.release.assert_called_once_with()

    def test_keeps_existing_label_when_probe_constructor_fails(self) -> None:
        with mock.patch.object(
            pipeline.cv2,
            "VideoCapture",
            side_effect=RuntimeError("probe unavailable"),
        ):
            self.assertEqual(
                pipeline._safe_video_resolution(Path("final.mp4"), "1080x1920"),
                "1080x1920",
            )


if __name__ == "__main__":
    unittest.main()
