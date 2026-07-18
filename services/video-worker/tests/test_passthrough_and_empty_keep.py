import json
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

from app.pipeline import apply_final_negative_profile_clamp_to_plan, validate_case_only_not_empty


def _write_case_video(path: Path, *, seconds: float = 3.0, fps: int = 5) -> None:
    """Synthetic case-only video: pure green everywhere except a colored panel
    in the top-left quadrant (x 0.05-0.45, y 0.05-0.35)."""
    width, height = 216, 384
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
    frame = np.zeros((height, width, 3), dtype=np.uint8)
    frame[:, :, 1] = 255  # pure green (BGR)
    x0, y0 = int(0.05 * width), int(0.05 * height)
    x1, y1 = int(0.45 * width), int(0.35 * height)
    frame[y0:y1, x0:x1] = (30, 60, 200)  # a decidedly non-green panel
    for _ in range(int(seconds * fps)):
        writer.write(frame)
    writer.release()


class FinalClampPassthroughTests(unittest.TestCase):
    def test_residuals_become_passthrough_windows_instead_of_raising(self):
        with tempfile.TemporaryDirectory() as tmp:
            case_plan = Path(tmp) / "case.plan.json"
            profile_path = Path(tmp) / "negative_profile.json"
            # Circle keeps cannot be bottom-clamped, so both rows stay
            # overlapping the subtitle band: zero events, two residuals —
            # exactly the state that used to raise the hard gate.
            case_plan.write_text(json.dumps({
                "frame_size": [1080, 1920],
                "frames": [
                    {"time_sec": 0.0, "action": "keep_regions",
                     "regions_norm": [{"shape": "circle", "cx": 0.5, "cy": 0.5, "r": 0.2}],
                     "bbox_norm": None},
                    {"time_sec": 1.0, "action": "keep_regions",
                     "regions_norm": [{"shape": "circle", "cx": 0.5, "cy": 0.52, "r": 0.2}],
                     "bbox_norm": None},
                ],
            }), encoding="utf-8")
            profile_path.write_text(json.dumps({
                "subtitle_tracks": [
                    {"start": 0.0, "end": 2.0, "confidence": 100,
                     "band_norm": {"x": 0.2, "y": 0.45, "w": 0.6, "h": 0.1}},
                ],
                "character_tracks": [],
            }), encoding="utf-8")

            count, note, payload = apply_final_negative_profile_clamp_to_plan(case_plan, profile_path)

            self.assertIn("passthrough", note)
            windows = payload.get("subtitle_passthrough_windows") or []
            self.assertEqual(len(windows), 2)
            self.assertEqual(windows[0]["type"], "subtitle")
            self.assertIn("region", windows[0])
            self.assertIn("layerBox", windows[0])
            # The plan must be written back even with zero clamp events, or
            # downstream steps would never see the declared windows.
            on_disk = json.loads(case_plan.read_text(encoding="utf-8"))
            self.assertEqual(len(on_disk.get("subtitle_passthrough_windows") or []), 2)
            self.assertTrue(case_plan.with_suffix(".pre_negative_profile_clamp.json").exists())


class EmptyKeepDowngradeTests(unittest.TestCase):
    def _plan(self, rows):
        return {"frame_size": [216, 384], "frames": rows}

    def test_partial_empty_keeps_are_downgraded_not_fatal(self):
        with tempfile.TemporaryDirectory() as tmp:
            case_video = Path(tmp) / "case.mp4"
            case_plan = Path(tmp) / "case.plan.json"
            _write_case_video(case_video)
            good = {"time_sec": 0.2, "action": "keep_regions",
                    "regions_norm": [{"shape": "rect", "x": 0.05, "y": 0.05, "w": 0.4, "h": 0.3}],
                    "bbox_norm": {"x": 0.05, "y": 0.05, "w": 0.4, "h": 0.3}}
            empty = {"time_sec": 1.2, "action": "keep_regions",
                     "regions_norm": [{"shape": "rect", "x": 0.55, "y": 0.55, "w": 0.35, "h": 0.3}],
                     "bbox_norm": {"x": 0.55, "y": 0.55, "w": 0.35, "h": 0.3}}
            case_plan.write_text(json.dumps(self._plan([good, empty])), encoding="utf-8")

            ok, note = validate_case_only_not_empty(case_plan, case_video)

            self.assertTrue(ok, note)
            self.assertIn("empty-keep repair", note)
            on_disk = json.loads(case_plan.read_text(encoding="utf-8"))
            actions = [row["action"] for row in on_disk["frames"]]
            self.assertEqual(actions, ["keep_regions", "full_green"])
            self.assertTrue(case_plan.with_suffix(".pre_empty_keep_downgrade.json").exists())

    def test_small_panel_is_not_a_false_positive(self):
        # A small keep rect used to fail the whole-frame ratio check even when
        # its interior was perfect material. In-rect measurement must pass it.
        with tempfile.TemporaryDirectory() as tmp:
            case_video = Path(tmp) / "case.mp4"
            case_plan = Path(tmp) / "case.plan.json"
            _write_case_video(case_video)
            small_good = {"time_sec": 0.2, "action": "keep_regions",
                          "regions_norm": [{"shape": "rect", "x": 0.08, "y": 0.08, "w": 0.2, "h": 0.15}],
                          "bbox_norm": {"x": 0.08, "y": 0.08, "w": 0.2, "h": 0.15}}
            case_plan.write_text(json.dumps(self._plan([small_good])), encoding="utf-8")

            ok, note = validate_case_only_not_empty(case_plan, case_video)

            self.assertTrue(ok, note)
            self.assertNotIn("empty-keep repair", note)

    def test_all_empty_keeps_still_fail(self):
        with tempfile.TemporaryDirectory() as tmp:
            case_video = Path(tmp) / "case.mp4"
            case_plan = Path(tmp) / "case.plan.json"
            _write_case_video(case_video)
            rows = [
                {"time_sec": t, "action": "keep_regions",
                 "regions_norm": [{"shape": "rect", "x": 0.55, "y": 0.55, "w": 0.35, "h": 0.3}],
                 "bbox_norm": {"x": 0.55, "y": 0.55, "w": 0.35, "h": 0.3}}
                for t in (0.2, 1.2, 2.2)
            ]
            case_plan.write_text(json.dumps(self._plan(rows)), encoding="utf-8")

            ok, note = validate_case_only_not_empty(case_plan, case_video)

            self.assertFalse(ok)
            self.assertIn("every sampled keep region is green", note)


if __name__ == "__main__":
    unittest.main()


class PlanStabilizationTests(unittest.TestCase):
    def _profile(self, tmp: Path) -> Path:
        p = tmp / "neg.json"
        p.write_text(json.dumps({
            "subtitle_tracks": [
                {"start": 0.0, "end": 10.0, "confidence": 100,
                 "band_norm": {"x": 0.2, "y": 0.45, "w": 0.6, "h": 0.1}},
            ],
            "character_tracks": [],
        }), encoding="utf-8")
        return p

    def test_vertical_merge_across_caption_band(self):
        from app.pipeline import _stabilize_plan_regions
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            plan_path = tmp_path / "case.plan.json"
            top = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.34}
            bottom = {"shape": "rect", "x": 0.1, "y": 0.56, "w": 0.8, "h": 0.3}
            plan_path.write_text(json.dumps({"frames": [
                {"time_sec": 1.0, "action": "keep_regions",
                 "regions_norm": [dict(top), dict(bottom)], "bbox_norm": None},
            ]}), encoding="utf-8")
            stats = _stabilize_plan_regions(plan_path, self._profile(tmp_path))
            self.assertEqual(stats["merged"], 1)
            on_disk = json.loads(plan_path.read_text(encoding="utf-8"))
            regions = on_disk["frames"][0]["regions_norm"]
            self.assertEqual(len(regions), 1)
            self.assertAlmostEqual(regions[0]["y"], 0.1, places=4)
            self.assertAlmostEqual(regions[0]["h"], 0.76, places=4)

    def test_gap_fill_and_isolated_drop(self):
        from app.pipeline import _stabilize_plan_regions
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            plan_path = tmp_path / "case.plan.json"
            panel = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.6, "h": 0.3}
            stray = {"shape": "rect", "x": 0.7, "y": 0.7, "w": 0.2, "h": 0.2}
            plan_path.write_text(json.dumps({"frames": [
                {"time_sec": 0.0, "action": "keep_regions", "regions_norm": [dict(panel)], "bbox_norm": None},
                {"time_sec": 1.0, "action": "keep_regions", "regions_norm": [dict(stray)], "bbox_norm": None},
                {"time_sec": 2.0, "action": "keep_regions", "regions_norm": [dict(panel)], "bbox_norm": None},
            ]}), encoding="utf-8")
            stats = _stabilize_plan_regions(plan_path, None)
            self.assertEqual(stats["filled"], 1)
            self.assertEqual(stats["dropped"], 1)
            on_disk = json.loads(plan_path.read_text(encoding="utf-8"))
            mid = on_disk["frames"][1]["regions_norm"]
            self.assertEqual(len(mid), 1)
            self.assertAlmostEqual(mid[0]["x"], 0.1, places=4)

    def test_geometric_suppression_spans(self):
        from app.pipeline import _geometric_suppression_spans
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            profile = self._profile(tmp_path)
            plan = {"frames": [
                {"time_sec": 0.0, "action": "keep_regions",
                 "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.6}]},
                {"time_sec": 1.0, "action": "keep_regions",
                 "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.05, "w": 0.8, "h": 0.2}]},
                {"time_sec": 2.0, "action": "full_green", "regions_norm": []},
            ]}
            spans = _geometric_suppression_spans(plan, profile)
            self.assertEqual(len(spans), 1)
            self.assertAlmostEqual(spans[0]["start"], 0.0, places=3)
            self.assertAlmostEqual(spans[0]["end"], 1.0, places=3)
