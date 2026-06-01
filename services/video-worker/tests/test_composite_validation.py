from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.pipeline import validate_composite_preserves_material  # noqa: E402


def write_solid_video(path: Path, color_bgr: tuple[int, int, int], frames: int = 4) -> None:
    writer = cv2.VideoWriter(
        str(path),
        cv2.VideoWriter_fourcc(*"mp4v"),
        2.0,
        (64, 64),
    )
    assert writer.isOpened()
    try:
        frame = np.zeros((64, 64, 3), dtype=np.uint8)
        frame[:, :] = color_bgr
        for _ in range(frames):
            writer.write(frame)
    finally:
        writer.release()


class CompositeValidationTests(unittest.TestCase):
    def test_allows_transformed_non_green_composite_regions(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan = root / "plan.json"
            case_video = root / "case.mp4"
            composed_video = root / "composed.mp4"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 0.1,
                                "action": "keep",
                                "bbox_norm": {"x": 0, "y": 0, "w": 1, "h": 1},
                            },
                            {
                                "time_sec": 0.6,
                                "action": "keep",
                                "bbox_norm": {"x": 0, "y": 0, "w": 1, "h": 1},
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )
            write_solid_video(case_video, (0, 0, 255))
            write_solid_video(composed_video, (255, 0, 0))

            ok, note, payload = validate_composite_preserves_material(plan, case_video, composed_video)

        self.assertTrue(ok, note)
        statuses = [sample["status"] for sample in payload["samples"]]
        self.assertIn("transformed", statuses)

    def test_fails_when_composite_region_is_green_empty(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan = root / "plan.json"
            case_video = root / "case.mp4"
            composed_video = root / "composed.mp4"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 0.1,
                                "action": "keep",
                                "bbox_norm": {"x": 0, "y": 0, "w": 1, "h": 1},
                            },
                            {
                                "time_sec": 0.6,
                                "action": "keep",
                                "bbox_norm": {"x": 0, "y": 0, "w": 1, "h": 1},
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )
            write_solid_video(case_video, (0, 0, 255))
            write_solid_video(composed_video, (0, 255, 0))

            ok, note, payload = validate_composite_preserves_material(plan, case_video, composed_video)

        self.assertFalse(ok, note)
        self.assertGreater(payload["bad_hits"], payload["allowed_bad_hits"])


if __name__ == "__main__":
    unittest.main()
