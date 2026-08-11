from __future__ import annotations

import sys
import json
import shutil
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

import cv2
import numpy as np


REPO_ROOT = Path(__file__).resolve().parents[3]
MINECRAFT_ROOT = REPO_ROOT / "vendor" / "Minecraft"
sys.path.insert(0, str(MINECRAFT_ROOT))

from temporal_region_tracker import (  # noqa: E402
    RegionTrackRequest,
    TemporalRegionTracker,
    snap_rect_to_ui_edges,
    temporal_region_tracking_mode,
)
from app.video_case_loop import apply_plan


def panel_frame(
    *,
    panel_rect: tuple[int, int, int, int] = (30, 20, 61, 51),
    textured: bool = False,
) -> np.ndarray:
    frame = np.full((100, 140, 3), 28, dtype=np.uint8)
    x, y, w, h = panel_rect
    if textured:
        rng = np.random.default_rng(7)
        panel = rng.integers(70, 230, size=(h, w, 3), dtype=np.uint8)
        frame[y : y + h, x : x + w] = panel
    else:
        frame[y : y + h, x : x + w] = 220
    cv2.rectangle(frame, (x, y), (x + w - 1, y + h - 1), (250, 250, 250), 2)
    return frame


class TemporalRegionTrackerTests(unittest.TestCase):
    def test_default_mode_is_shadow_until_rollout_promotes_it(self) -> None:
        with patch.dict("os.environ", {}, clear=True):
            self.assertEqual(temporal_region_tracking_mode(), "shadow")

    def test_edge_snap_removes_uniform_overhang_around_panel(self) -> None:
        frame = panel_frame()

        snapped, confidence = snap_rect_to_ui_edges(
            frame,
            (24, 14, 73, 63),
            max_inset_ratio=0.12,
        )

        self.assertGreater(confidence, 0.6)
        self.assertLessEqual(abs(snapped[0] - 30), 3)
        self.assertLessEqual(abs(snapped[1] - 20), 3)
        self.assertLessEqual(abs((snapped[0] + snapped[2]) - 91), 3)
        self.assertLessEqual(abs((snapped[1] + snapped[3]) - 71), 3)

    def test_tracker_applies_only_when_edge_evidence_is_confident(self) -> None:
        tracker = TemporalRegionTracker(enabled=True, min_confidence=0.55, max_inset_ratio=0.12)
        request = RegionTrackRequest("panel", (24, 14, 73, 63))

        result = tracker.update(panel_frame(), [request])["panel"]

        self.assertTrue(result.applied)
        self.assertGreaterEqual(result.confidence, 0.55)
        self.assertNotEqual(result.rect, request.rect)

    def test_tracker_falls_back_to_plan_on_textureless_frame(self) -> None:
        tracker = TemporalRegionTracker(enabled=True, min_confidence=0.55)
        request = RegionTrackRequest("panel", (24, 14, 73, 63))
        frame = np.full((100, 140, 3), 90, dtype=np.uint8)

        result = tracker.update(frame, [request])["panel"]

        self.assertFalse(result.applied)
        self.assertEqual(result.rect, request.rect)

    def test_optical_flow_contributes_on_moving_textured_panel(self) -> None:
        tracker = TemporalRegionTracker(enabled=True, min_confidence=0.50, max_inset_ratio=0.14)
        request = RegionTrackRequest("panel", (22, 12, 78, 68))
        tracker.update(
            panel_frame(panel_rect=(30, 20, 61, 51), textured=True),
            [request],
        )

        result = tracker.update(
            panel_frame(panel_rect=(32, 21, 61, 51), textured=True),
            [request],
        )["panel"]

        self.assertGreater(result.flow_confidence, 0.2)
        self.assertTrue(result.applied)
        self.assertGreaterEqual(result.rect[0], request.rect[0])
        self.assertGreaterEqual(result.rect[1], request.rect[1])
        self.assertLessEqual(
            result.rect[0] + result.rect[2],
            request.rect[0] + request.rect[2],
        )
        self.assertLessEqual(
            result.rect[1] + result.rect[3],
            request.rect[1] + request.rect[3],
        )

    def test_negative_region_can_conservatively_trim_candidate(self) -> None:
        tracker = TemporalRegionTracker(enabled=True, min_confidence=0.55)
        request = RegionTrackRequest("panel", (20, 20, 80, 60))
        frame = np.full((100, 140, 3), 90, dtype=np.uint8)

        result = tracker.update(
            frame,
            [request],
            negative_rects=[(25, 60, 70, 35)],
        )["panel"]

        self.assertTrue(result.applied)
        self.assertTrue(result.negative_clamped)
        self.assertLessEqual(result.rect[1] + result.rect[3], 60)

    def test_scene_cut_resets_temporal_state(self) -> None:
        tracker = TemporalRegionTracker(enabled=True, min_confidence=0.50, max_inset_ratio=0.12)
        request = RegionTrackRequest("panel", (24, 14, 73, 63))
        tracker.update(panel_frame(), [request])
        cut_frame = 255 - panel_frame()

        result = tracker.update(cut_frame, [request])["panel"]

        self.assertTrue(result.reset)

    def test_disabled_tracker_never_changes_plan(self) -> None:
        tracker = TemporalRegionTracker(enabled=False)
        request = RegionTrackRequest("panel", (24, 14, 73, 63))

        result = tracker.update(panel_frame(), [request])["panel"]

        self.assertFalse(result.applied)
        self.assertEqual(result.rect, request.rect)

    def test_shadow_mode_reports_candidate_without_changing_plan(self) -> None:
        tracker = TemporalRegionTracker(
            mode="shadow",
            min_confidence=0.55,
            max_inset_ratio=0.12,
        )
        request = RegionTrackRequest("panel", (24, 14, 73, 63))

        result = tracker.update(panel_frame(), [request])["panel"]

        self.assertTrue(result.would_apply)
        self.assertFalse(result.applied)
        self.assertEqual(result.rect, request.rect)
        self.assertNotEqual(tracker.states["panel"].rect, request.rect)

    def test_downscaled_analysis_maps_candidate_back_to_source_pixels(self) -> None:
        frame = cv2.resize(
            panel_frame(),
            (560, 400),
            interpolation=cv2.INTER_NEAREST,
        )
        request = RegionTrackRequest("panel", (96, 56, 292, 252))
        tracker = TemporalRegionTracker(
            enabled=True,
            min_confidence=0.55,
            max_inset_ratio=0.12,
            analysis_max_dimension=240,
        )

        result = tracker.update(frame, [request])["panel"]

        self.assertTrue(result.applied)
        self.assertLessEqual(abs(result.rect[0] - 120), 8)
        self.assertLessEqual(abs(result.rect[1] - 80), 8)
        self.assertLessEqual(abs((result.rect[0] + result.rect[2]) - 364), 10)
        self.assertLessEqual(abs((result.rect[1] + result.rect[3]) - 284), 8)

    def test_apply_plan_persists_per_frame_temporal_crops(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.mp4"
            plan_path = root / "case.plan.json"
            output = root / "output.mp4"
            writer = cv2.VideoWriter(
                str(source),
                cv2.VideoWriter_fourcc(*"mp4v"),
                10.0,
                (140, 100),
            )
            self.assertTrue(writer.isOpened())
            for _ in range(10):
                writer.write(panel_frame())
            writer.release()
            rect = {"shape": "rect", "x": 24 / 140, "y": 14 / 100, "w": 73 / 140, "h": 63 / 100}
            plan_path.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "keep_regions", "regions_norm": [rect]},
                            {"time_sec": 1.0, "action": "keep_regions", "regions_norm": [rect]},
                        ]
                    }
                ),
                encoding="utf-8",
            )

            def copy_silent(_source: Path, silent: Path, target: Path) -> None:
                shutil.copy2(silent, target)

            with patch.dict(
                "os.environ",
                {"PROVEN_EXTRACTION_TEMPORAL_REGION_TRACKING": "apply"},
                clear=False,
            ), patch("app.video_case_loop.mux_audio", side_effect=copy_silent):
                apply_plan(source, plan_path, output)

            updated = json.loads(plan_path.read_text(encoding="utf-8"))
            metrics = updated["temporal_region_tracking"]
            self.assertGreater(metrics["applied_frames"], 0)
            self.assertEqual(metrics["candidate_frames"], metrics["applied_frames"])
            refined = next(
                row["regions_norm"][0]
                for row in updated["frames"]
                if row["regions_norm"]
            )
            self.assertGreater(refined["x"], rect["x"])
            self.assertGreater(refined["y"], rect["y"])
            self.assertTrue(output.is_file())


if __name__ == "__main__":
    unittest.main()
