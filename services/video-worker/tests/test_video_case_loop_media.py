from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import video_case_loop  # noqa: E402


class FakeCapture:
    def __init__(self) -> None:
        self.released = False

    def isOpened(self) -> bool:
        return True

    def get(self, prop: int) -> float:
        values = {
            video_case_loop.cv2.CAP_PROP_FPS: 29.947297,
            video_case_loop.cv2.CAP_PROP_FRAME_COUNT: 1142.0,
            video_case_loop.cv2.CAP_PROP_FRAME_WIDTH: 720.0,
            video_case_loop.cv2.CAP_PROP_FRAME_HEIGHT: 1280.0,
        }
        return values.get(prop, 0.0)

    def release(self) -> None:
        self.released = True


class VideoCaseLoopMediaTests(unittest.TestCase):
    def test_video_duration_prefers_ffprobe_stream_duration(self) -> None:
        payload = {
            "streams": [
                {
                    "codec_type": "video",
                    "width": 720,
                    "height": 1280,
                    "duration": "35.321029",
                    "avg_frame_rate": "17541120/585733",
                }
            ],
            "format": {"duration": "35.321029"},
        }

        with mock.patch.object(video_case_loop.cv2, "VideoCapture", return_value=FakeCapture()), mock.patch(
            "subprocess.run",
            return_value=SimpleNamespace(stdout=json.dumps(payload)),
        ):
            duration, width, height, fps = video_case_loop.video_duration(Path("source.mp4"))

        self.assertAlmostEqual(duration, 35.321029, places=6)
        self.assertEqual(width, 720)
        self.assertEqual(height, 1280)
        self.assertAlmostEqual(fps, 29.947297, places=5)

    def test_sample_times_stay_inside_decodable_tail_padding(self) -> None:
        times = video_case_loop.sample_times(35.321029, 4.0)

        self.assertNotIn(36.0, times)
        self.assertEqual(times[-1], 35.201)
        self.assertTrue(all(time <= 35.321029 - video_case_loop.SAFE_FRAME_END_PADDING_SEC for time in times))

    def test_extract_frame_image_retries_near_eof_at_safe_time(self) -> None:
        calls: list[list[str]] = []

        def fake_run_process(args: list[str]) -> str:
            calls.append(args)
            if len(calls) == 1:
                raise RuntimeError("Nothing was written into output file")
            Path(args[-1]).write_bytes(b"jpg")
            return ""

        with tempfile.TemporaryDirectory() as tmp_dir:
            output = Path(tmp_dir) / "frame.jpg"
            with mock.patch.object(video_case_loop, "run_process", side_effect=fake_run_process), mock.patch.object(
                video_case_loop,
                "video_duration",
                return_value=(35.321029, 720, 1280, 29.947297),
            ):
                video_case_loop.extract_frame_image(Path("source.mp4"), output, 36.0)

        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0][calls[0].index("-ss") + 1], "36.000")
        self.assertEqual(calls[1][calls[1].index("-ss") + 1], "35.201")


if __name__ == "__main__":
    unittest.main()
