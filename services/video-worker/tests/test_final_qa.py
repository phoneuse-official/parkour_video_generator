from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import cv2
import numpy as np


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

import run_full_video_final_qa as final_qa  # noqa: E402


def write_solid_video(path: Path, color_bgr: tuple[int, int, int], frames: int = 4) -> None:
    writer = cv2.VideoWriter(
        str(path),
        cv2.VideoWriter_fourcc(*"mp4v"),
        2.0,
        (64, 96),
    )
    assert writer.isOpened()
    try:
        frame = np.zeros((96, 64, 3), dtype=np.uint8)
        frame[:, :] = color_bgr
        for _ in range(frames):
            writer.write(frame)
    finally:
        writer.release()


class FullVideoFinalQaTests(unittest.TestCase):
    def test_final_qa_mode_does_not_require_repair_only_lower_right_review(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            original = root / "original.mp4"
            processed = root / "processed.mp4"
            plan = root / "plan.json"
            work_dir = root / "qa"
            write_solid_video(original, (0, 0, 255))
            write_solid_video(processed, (255, 0, 0))
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {
                                        "shape": "rect",
                                        "x": 0.1,
                                        "y": 0.1,
                                        "w": 0.8,
                                        "h": 0.8,
                                    }
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            argv = [
                "run_full_video_final_qa.py",
                "--original",
                str(original),
                "--plan",
                str(plan),
                "--processed",
                str(processed),
                "--work-dir",
                str(work_dir),
            ]

            with mock.patch.object(sys, "argv", argv), mock.patch.dict(
                os.environ,
                {
                    "HEYTOKEN_API_BASE": "https://example.test/v1",
                    "HEYTOKEN_API_KEY": "test-key",
                    "PROVEN_FINAL_QA_LLM": "0",
                },
                clear=False,
            ):
                self.assertEqual(final_qa.main(), 0)

            qa_path = work_dir / "processed_full_video_final_qa.json"
            self.assertTrue(qa_path.exists())
            self.assertTrue(json.loads(qa_path.read_text(encoding="utf-8"))["fallback"])


if __name__ == "__main__":
    unittest.main()
