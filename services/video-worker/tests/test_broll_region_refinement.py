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

from app.broll_region_refinement import (  # noqa: E402
    refine_axis_aligned_light_card_region,
    refine_broll_plan_regions,
)


def dirty_card_frame(width: int = 360, height: int = 640) -> np.ndarray:
    rng = np.random.default_rng(7)
    frame = rng.integers(10, 150, size=(height, width, 3), dtype=np.uint8)
    # Separate white template character/hand on the lower left.
    cv2.rectangle(frame, (24, 350), (140, 545), (238, 238, 238), -1)
    # Intended lower search-result card, touching the right edge.
    cv2.rectangle(frame, (147, 451), (359, 526), (247, 247, 247), -1)
    cv2.circle(frame, (164, 468), 9, (18, 18, 18), -1)
    cv2.rectangle(frame, (182, 463), (330, 468), (55, 55, 55), -1)
    cv2.rectangle(frame, (182, 482), (350, 490), (90, 90, 90), -1)
    return frame


def write_video(path: Path, frames: list[np.ndarray], fps: float = 5.0) -> None:
    frame = frames[0]
    writer = cv2.VideoWriter(
        str(path),
        cv2.VideoWriter_fourcc(*"mp4v"),
        fps,
        (frame.shape[1], frame.shape[0]),
    )
    if not writer.isOpened():
        raise RuntimeError("test video writer did not open")
    for item in frames:
        writer.write(item)
    writer.release()


class BrollRegionRefinementTests(unittest.TestCase):
    def test_partially_overlapping_semantic_box_locks_to_light_card(self) -> None:
        frame = dirty_card_frame()
        proposed = {"shape": "rect", "x": 0.455, "y": 0.5522, "w": 0.49, "h": 0.2156}

        refined, evidence = refine_axis_aligned_light_card_region(frame, proposed)

        self.assertIsNotNone(refined)
        assert refined is not None
        self.assertTrue(evidence["accepted"])
        self.assertAlmostEqual(float(refined["x"]), 147 / 360, delta=0.025)
        self.assertAlmostEqual(float(refined["y"]), 451 / 640, delta=0.025)
        self.assertAlmostEqual(float(refined["w"]), 213 / 360, delta=0.035)
        self.assertAlmostEqual(float(refined["h"]), 76 / 640, delta=0.035)
        self.assertGreater(float(refined["x"]), 0.39)
        self.assertGreater(float(refined["y"]), 0.68)

    def test_no_pixel_proof_keeps_the_original_region(self) -> None:
        frame = np.full((640, 360, 3), (20, 80, 130), dtype=np.uint8)
        proposed = {"shape": "rect", "x": 0.455, "y": 0.5522, "w": 0.49, "h": 0.2156}

        refined, evidence = refine_axis_aligned_light_card_region(frame, proposed)

        self.assertIsNone(refined)
        self.assertFalse(evidence["accepted"])

    def test_full_width_panel_is_not_shrunk_to_an_inner_button(self) -> None:
        frame = dirty_card_frame()
        proposed = {"shape": "rect", "x": 0.01, "y": 0.04, "w": 0.98, "h": 0.35}

        refined, evidence = refine_axis_aligned_light_card_region(frame, proposed)

        self.assertIsNone(refined)
        self.assertFalse(evidence["accepted"])

    def test_plan_refinement_is_atomic_and_skips_hard_ad_tail(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            plan = root / "plan.json"
            frame = dirty_card_frame()
            write_video(source, [frame] * 15)
            proposed = {"shape": "rect", "x": 0.455, "y": 0.5522, "w": 0.49, "h": 0.2156}
            plan.write_text(
                json.dumps(
                    {
                        "duration_sec": 3.0,
                        "frames": [
                            {"time_sec": 0.0, "action": "keep_regions", "regions_norm": [proposed]},
                            {"time_sec": 2.0, "action": "keep_regions", "regions_norm": [proposed]},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            result = refine_broll_plan_regions(
                source=source,
                plan_path=plan,
                protected_start_sec=1.0,
            )
            payload = json.loads(plan.read_text(encoding="utf-8"))

        self.assertEqual(result["changed"], 1)
        self.assertTrue(payload["frames"][0]["regions_norm"][0]["pixel_refined"])
        self.assertEqual(payload["frames"][1]["regions_norm"][0], proposed)
        self.assertEqual(payload["pixel_region_refinement"]["version"], 1)

    def test_unproved_model_fallback_is_omitted_instead_of_leaking_gameplay(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            plan = root / "plan.json"
            gameplay = np.full((640, 360, 3), (20, 95, 145), dtype=np.uint8)
            write_video(source, [gameplay] * 5)
            proposed = {
                "shape": "rect",
                "x": 0.455,
                "y": 0.5522,
                "w": 0.49,
                "h": 0.2156,
                "safe_fallback_id": "qa-recovery-1",
                "presentation": "source_card",
            }
            plan.write_text(
                json.dumps(
                    {
                        "duration_sec": 1.0,
                        "frames": [
                            {"time_sec": 0.0, "action": "keep_regions", "regions_norm": [proposed]}
                        ],
                    }
                ),
                encoding="utf-8",
            )

            result = refine_broll_plan_regions(
                source=source,
                plan_path=plan,
                protected_start_sec=None,
            )
            payload = json.loads(plan.read_text(encoding="utf-8"))

        self.assertEqual(result["changed"], 1)
        self.assertEqual(payload["frames"][0]["action"], "full_green")
        self.assertEqual(payload["frames"][0]["regions_norm"], [])
        self.assertTrue(result["events"][0]["omitted"])

    def test_full_width_authored_panel_is_kept_but_absent_fallback_is_omitted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            plan = root / "plan.json"
            absent = np.full((640, 360, 3), (35, 140, 205), dtype=np.uint8)
            # A white webpage/slide is just as valid as a dark UI panel; the
            # presence check must not learn a single source's color theme.
            present = absent.copy()
            cv2.rectangle(present, (4, 32), (355, 224), (245, 245, 245), -1)
            for y in range(54, 210, 24):
                cv2.rectangle(present, (28, y), (320, y + 5), (40, 40, 40), -1)
            write_video(source, [absent] * 5 + [present] * 5)
            proposed = {
                "shape": "rect",
                "x": 0.01,
                "y": 0.04,
                "w": 0.98,
                "h": 0.31,
                "safe_fallback_id": "wide-panel",
                "presentation": "source_card",
            }
            plan.write_text(
                json.dumps(
                    {
                        "duration_sec": 2.0,
                        "frames": [
                            {"time_sec": 0.0, "action": "keep_regions", "regions_norm": [proposed]},
                            {"time_sec": 1.0, "action": "keep_regions", "regions_norm": [proposed]},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            result = refine_broll_plan_regions(
                source=source,
                plan_path=plan,
                protected_start_sec=None,
            )
            payload = json.loads(plan.read_text(encoding="utf-8"))

        self.assertEqual(result["changed"], 1)
        self.assertEqual(payload["frames"][0]["action"], "full_green")
        self.assertEqual(payload["frames"][1]["regions_norm"], [proposed])
        self.assertFalse(result["events"][0]["accepted"])
        self.assertTrue(result["events"][1]["accepted"])


if __name__ == "__main__":
    unittest.main()
