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

from app.pipeline import (  # noqa: E402
    apply_final_composite_residue_gate,
    residue_candidate_regions,
    validate_composite_preserves_material,
)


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
    def test_residue_gate_does_not_treat_intentional_source_card_as_dirty_cutout(self) -> None:
        regions = [
            {
                "shape": "rect",
                "x": 0.1,
                "y": 0.1,
                "w": 0.3,
                "h": 0.3,
                "presentation": "source_card",
            },
            {"shape": "rect", "x": 0.5, "y": 0.1, "w": 0.3, "h": 0.3},
        ]

        candidates = residue_candidate_regions(regions)

        self.assertEqual(candidates, [regions[1]])

    def test_final_residue_gate_blocks_repair_grade_samples(self) -> None:
        ok, note = apply_final_composite_residue_gate(
            True,
            "material preserved",
            "residue warning: 1/4 flagged",
            {"repair_grade": 1},
        )

        self.assertFalse(ok)
        self.assertIn("final composite gate", note)
        self.assertIn("residue warning", note)

    def test_final_residue_gate_keeps_clean_composite_result(self) -> None:
        ok, note = apply_final_composite_residue_gate(
            True,
            "material preserved",
            "residue check ok (0/4 flagged)",
            {"repair_grade": 0},
        )

        self.assertTrue(ok)
        self.assertEqual(note, "material preserved")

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

    def test_accepts_frame_plan_regions_without_legacy_bbox(self) -> None:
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
                                "action": "keep_regions",
                                "regions_norm": [{"shape": "rect", "x": 0, "y": 0, "w": 1, "h": 1}],
                                "bbox_norm": None,
                            },
                            {
                                "time_sec": 0.6,
                                "action": "keep_regions",
                                "regions_norm": [{"shape": "rect", "x": 0, "y": 0, "w": 1, "h": 1}],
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
        self.assertEqual(payload["sample_count"], 2)
        self.assertTrue(all(sample["bbox_norm"] == {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0} for sample in payload["samples"]))


if __name__ == "__main__":
    unittest.main()
