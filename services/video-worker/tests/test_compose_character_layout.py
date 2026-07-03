from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path
from unittest import mock


REPO_ROOT = Path(__file__).resolve().parents[3]
COMPOSE_SCRIPT = REPO_ROOT / "vendor" / "Minecraft" / "compose_case_only_with_minecraft.py"
sys.path.insert(0, str(COMPOSE_SCRIPT.parent))

spec = importlib.util.spec_from_file_location("compose_case_only_with_minecraft", COMPOSE_SCRIPT)
assert spec and spec.loader
compose = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = compose
spec.loader.exec_module(compose)


class ComposeCharacterLayoutTests(unittest.TestCase):
    def test_peter_layout_bottom_aligns_to_tiktok_safe_band(self) -> None:
        for layout in ("normal", "swapped"):
            _x, y, _w, h = compose.peter_billboard_layout(
                (1920, 1080, 3),
                asset_aspect=0.72,
                layout=layout,
                scale_multiplier=0.84,
            )

            self.assertEqual(y + h, compose.character_safe_bottom_y(1920))

    def test_speaker_layout_bottom_aligns_to_tiktok_safe_band(self) -> None:
        for layout in ("normal", "swapped"):
            for speaker in ("peter", "stewie"):
                track = compose.speaker_layout_track(speaker, 0, 2, 1080, 1920, 2, layout)

                self.assertEqual(track.y + track.h, compose.character_safe_bottom_y(1920))

    def test_peter_flips_only_when_placed_on_right_side(self) -> None:
        self.assertFalse(compose.should_flip_peter_on_right("peter", 80, 300, 1080))
        self.assertTrue(compose.should_flip_peter_on_right("peter", 700, 300, 1080))
        self.assertFalse(compose.should_flip_peter_on_right("stewie", 700, 300, 1080))

    def test_source_destination_rect_applies_variant_offset_inside_frame(self) -> None:
        variation = compose.VisualVariation(source_scale=0.965, source_x_offset_px=24, source_y_offset_px=-14)

        x, y, w, h = compose.source_destination_rect(120, 300, 640, 540, 1080, 1920, variation)

        self.assertEqual(w, 618)
        self.assertEqual(h, 521)
        self.assertGreater(x, 120)
        self.assertLess(y, 300)
        self.assertGreaterEqual(x, 0)
        self.assertGreaterEqual(y, 0)
        self.assertLessEqual(x + w, 1080)
        self.assertLessEqual(y + h, 1920)

    def test_character_drift_offset_is_time_based_and_fades_in(self) -> None:
        variation = compose.VisualVariation(
            peter_drift_x_px=10,
            peter_drift_y_px=4,
            stewie_drift_x_px=-7,
            stewie_drift_y_px=6,
            character_drift_period_sec=4.0,
            character_drift_phase=0.0,
        )

        self.assertEqual(compose.character_drift_offset("peter", 1.0, 0.0, 0.0, variation), (0, 0))
        self.assertEqual(compose.character_drift_offset("peter", 1.0, 0.0, 1.0, variation)[0], 10)
        self.assertNotEqual(
            compose.character_drift_offset("peter", 1.0, 0.0, 1.0, variation),
            compose.character_drift_offset("stewie", 1.0, 0.0, 1.0, variation),
        )

    def test_keep_to_full_green_holds_keep_until_explicit_keyframe(self) -> None:
        bbox = {"x": 0.0, "y": 0.0, "w": 1.0, "h": 0.38}
        rows = [
            {"time_sec": 6.0, "action": "keep_regions", "bbox_norm": bbox},
            {"time_sec": 6.42, "action": "full_green", "bbox_norm": None},
        ]

        action, resolved_bbox = compose.resolve_action(rows, 6.3)
        boundary_action, boundary_bbox = compose.resolve_action(rows, 6.42)

        self.assertTrue(compose.is_keep_action(action))
        self.assertEqual(resolved_bbox, bbox)
        self.assertEqual(boundary_action, "full_green")
        self.assertIsNone(boundary_bbox)

    def test_plan_rows_smooth_short_full_green_segment_between_close_keeps(self) -> None:
        bbox = {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.38}
        payload = {
            "segments": [
                {
                    "start": 6.0,
                    "end": 6.42,
                    "action": "keep_regions",
                    "regions_keyframes": [{"t": 6.0, "regions_norm": [bbox]}, {"t": 6.42, "regions_norm": [bbox]}],
                },
                {
                    "start": 6.42,
                    "end": 6.96,
                    "action": "full_green",
                    "reason": "source is fading but still visible",
                    "regions_keyframes": [],
                },
                {
                    "start": 6.96,
                    "end": 7.0,
                    "action": "keep_regions",
                    "regions_keyframes": [{"t": 6.96, "regions_norm": [bbox]}, {"t": 7.0, "regions_norm": [bbox]}],
                },
            ]
        }
        debug_stats: dict[str, object] = {}

        rows = compose.plan_rows_from_payload(payload, debug_stats)
        action, resolved_bbox = compose.resolve_action(rows, 6.5)

        self.assertEqual(action, "keep_bbox_raw")
        self.assertEqual(resolved_bbox["h"], 0.38)
        self.assertEqual(debug_stats["smoothed_short_full_green_gap_count"], 1)

    def test_plan_rows_keeps_long_full_green_segment(self) -> None:
        bbox = {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.38}
        payload = {
            "segments": [
                {
                    "start": 6.0,
                    "end": 6.42,
                    "action": "keep_regions",
                    "regions_keyframes": [{"t": 6.0, "regions_norm": [bbox]}, {"t": 6.42, "regions_norm": [bbox]}],
                },
                {"start": 6.42, "end": 7.42, "action": "full_green", "regions_keyframes": []},
                {
                    "start": 7.42,
                    "end": 8.0,
                    "action": "keep_regions",
                    "regions_keyframes": [{"t": 7.42, "regions_norm": [bbox]}, {"t": 8.0, "regions_norm": [bbox]}],
                },
            ]
        }
        debug_stats: dict[str, object] = {}

        rows = compose.plan_rows_from_payload(payload, debug_stats)
        action, resolved_bbox = compose.resolve_action(rows, 6.8)

        self.assertEqual(action, "full_green")
        self.assertIsNone(resolved_bbox)
        self.assertNotIn("smoothed_short_full_green_gap_count", debug_stats)

    def test_composite_holds_last_valid_source_rect_for_short_refiner_miss(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        original[10:70, 10:70] = 255
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        bbox = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        rows = [
            {"time_sec": 0.0, "action": "keep_bbox", "bbox_norm": bbox},
            {"time_sec": 1.0, "action": "keep_bbox", "bbox_norm": bbox},
        ]
        hold_state: dict[str, object] = {"rect": None, "frames_left": 0}
        debug_stats: dict[str, object] = {}

        with mock.patch.object(compose, "resolve_material_window", return_value=(10, 10, 60, 60)):
            _frame, accepted = compose.composite_from_plan(
                background,
                original,
                rows,
                0.0,
                hold_state=hold_state,
                max_hold_frames=3,
                debug_stats=debug_stats,
            )
        self.assertTrue(accepted)

        with mock.patch.object(compose, "resolve_material_window", return_value=None):
            held_frame, held = compose.composite_from_plan(
                background,
                original,
                rows,
                0.03,
                hold_state=hold_state,
                max_hold_frames=3,
                debug_stats=debug_stats,
            )

        self.assertTrue(held)
        self.assertEqual(debug_stats["keep_request_failures"], 1)
        self.assertEqual(debug_stats["held_source_frames"], 1)
        self.assertGreater(int(held_frame[20, 20, 0]), 0)
        self.assertNotIn("rejected_keep_frames", debug_stats)

    def test_read_frame_time_sec_prefers_pos_msec_with_non_monotonic_guard(self) -> None:
        class FakeCap:
            def __init__(self, values: list[float]) -> None:
                self._values = iter(values)

            def get(self, _prop: int) -> float:
                return next(self._values)

        fps = 30.0
        cap = FakeCap([0.0, 33.4, 0.0, 100.2])

        t0 = compose.read_frame_time_sec(cap, 0, fps, -1.0)
        t1 = compose.read_frame_time_sec(cap, 1, fps, t0)
        t2 = compose.read_frame_time_sec(cap, 2, fps, t1)
        t3 = compose.read_frame_time_sec(cap, 3, fps, t2)

        self.assertEqual(t0, 0.0)
        self.assertAlmostEqual(t1, 0.0334)
        self.assertAlmostEqual(t2, t1 + 1.0 / fps)
        self.assertAlmostEqual(t3, 0.1002)

    def test_composite_drops_raw_keep_rect_only_after_two_consecutive_background_verdicts(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        bbox = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        rows = [
            {"time_sec": 0.0, "action": "keep_regions", "bbox_norm": bbox},
            {"time_sec": 2.0, "action": "keep_regions", "bbox_norm": bbox},
        ]
        check_state: dict[str, object] = {}
        debug_stats: dict[str, object] = {}

        def composite_at(t: float) -> bool:
            _frame, accepted = compose.composite_from_plan(
                background,
                original,
                rows,
                t,
                raw_keep_check_state=check_state,
                debug_stats=debug_stats,
            )
            return accepted

        with mock.patch.object(compose, "is_false_positive_window", return_value=True) as check:
            first = composite_at(0.0)
            cached = composite_at(0.1)
            second = composite_at(0.6)

        self.assertTrue(first)
        self.assertTrue(cached)
        self.assertFalse(second)
        self.assertEqual(check.call_count, 2)
        self.assertEqual(debug_stats["dropped_background_keep_rects"], 1)
        self.assertEqual(debug_stats["rejected_keep_frames"], 1)
        self.assertEqual(debug_stats["dropped_keep_frame_samples"][0]["reason"], "background_raw_rect")

    def test_composite_background_drop_streak_resets_on_clear_verdict(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        bbox = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        rows = [
            {"time_sec": 0.0, "action": "keep_regions", "bbox_norm": bbox},
            {"time_sec": 2.0, "action": "keep_regions", "bbox_norm": bbox},
        ]
        check_state: dict[str, object] = {}
        debug_stats: dict[str, object] = {}

        with mock.patch.object(compose, "is_false_positive_window", side_effect=[True, False, True]) as check:
            accepted = [
                compose.composite_from_plan(
                    background,
                    original,
                    rows,
                    t,
                    raw_keep_check_state=check_state,
                    debug_stats=debug_stats,
                )[1]
                for t in (0.0, 0.6, 1.2)
            ]

        self.assertEqual(accepted, [True, True, True])
        self.assertEqual(check.call_count, 3)
        self.assertNotIn("dropped_background_keep_rects", debug_stats)
        self.assertNotIn("rejected_keep_frames", debug_stats)

    def test_plan_rows_lock_keep_run_collapses_sampling_noise_to_median(self) -> None:
        # Measured oscillation from the diagnosis: alternating 6x between two
        # rects with IoU 0.62 must collapse to a single per-coordinate median.
        rect_a = {"x": 0.045, "y": 0.108, "w": 0.912, "h": 0.288}
        rect_b = {"x": 0.150, "y": 0.040, "w": 0.700, "h": 0.380}
        frames = []
        for index in range(6):
            bbox = dict(rect_a if index % 2 == 0 else rect_b)
            frames.append(
                {
                    "time_sec": index * 0.5,
                    "action": "keep_regions",
                    "bbox_norm": bbox,
                    "regions_norm": [dict(bbox, shape="rect")],
                }
            )
        debug_stats: dict[str, object] = {}

        rows = compose.plan_rows_from_payload({"frames": frames}, debug_stats)

        median = {"x": 0.0975, "y": 0.074, "w": 0.806, "h": 0.334}
        self.assertEqual(len(rows), 6)
        for row in rows:
            for key, value in median.items():
                self.assertAlmostEqual(row["bbox_norm"][key], value, places=9)
                self.assertAlmostEqual(row["regions_norm"][0][key], value, places=9)
        self.assertEqual(debug_stats["rect_locked_runs"], 1)
        self.assertEqual(debug_stats["rect_locked_rows"], 6)

        # Identical adjacent bboxes make resolve_action's lerp a no-op.
        for t in (0.25, 0.75, 1.25, 1.75, 2.25):
            action, resolved = compose.resolve_action(rows, t)
            self.assertTrue(compose.is_keep_action(action))
            for key, value in median.items():
                self.assertAlmostEqual(resolved[key], value, places=9)

    def test_plan_rows_lock_keep_run_preserves_genuine_panel_switch(self) -> None:
        run_a = [
            {"x": 0.10, "y": 0.10, "w": 0.40, "h": 0.30},
            {"x": 0.11, "y": 0.10, "w": 0.40, "h": 0.30},
            {"x": 0.10, "y": 0.11, "w": 0.40, "h": 0.30},
        ]
        run_b = [
            {"x": 0.55, "y": 0.60, "w": 0.35, "h": 0.30},
            {"x": 0.56, "y": 0.60, "w": 0.35, "h": 0.30},
            {"x": 0.55, "y": 0.60, "w": 0.35, "h": 0.30},
        ]
        frames = [
            {"time_sec": index * 0.5, "action": "keep_regions", "bbox_norm": bbox}
            for index, bbox in enumerate(run_a + run_b)
        ]
        debug_stats: dict[str, object] = {}

        rows = compose.plan_rows_from_payload({"frames": frames}, debug_stats)

        median_a = {"x": 0.10, "y": 0.10, "w": 0.40, "h": 0.30}
        median_b = {"x": 0.55, "y": 0.60, "w": 0.35, "h": 0.30}
        for row in rows[:3]:
            self.assertEqual(row["bbox_norm"], median_a)
        for row in rows[3:]:
            self.assertEqual(row["bbox_norm"], median_b)
        self.assertNotEqual(rows[2]["bbox_norm"], rows[3]["bbox_norm"])
        self.assertEqual(debug_stats["rect_locked_runs"], 2)
        self.assertEqual(debug_stats["rect_locked_rows"], 3)

    def test_composite_never_drops_audit_material_provenance_raw_keep(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        original[10:70, 10:70] = 255
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        bbox = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        row = {
            "time_sec": 0.0,
            "action": "keep_regions",
            "bbox_norm": bbox,
            "confidence": 0.62,
            "notes": "qa repair v5: dense audit overtrimmed repair, material_present=True",
        }

        # Low confidence means the text-panel exemption does not apply; the
        # audit-provenance match alone must protect the row.
        self.assertFalse(compose._protected_text_panel_row(row))
        self.assertTrue(compose._audit_material_provenance_row(row))

        with mock.patch.object(compose, "is_false_positive_window", return_value=True) as check:
            _frame, accepted = compose.composite_from_plan(
                background,
                original,
                [row],
                0.0,
                raw_keep_check_state={},
                debug_stats={},
            )

        self.assertTrue(accepted)
        check.assert_not_called()

    def test_composite_small_rect_holds_previous_containing_rect(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        original[10:70, 10:70] = 255
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        big = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        # e74f3c06 t=68.08-68.77 blink: area 0.053 is below the 0.06 fragment
        # threshold while the panel scales up.
        small = {"x": 0.31, "y": 0.20, "w": 0.38, "h": 0.14}
        rows = [
            {"time_sec": 0.0, "action": "keep_regions", "bbox_norm": big},
            {"time_sec": 1.0, "action": "keep_regions", "bbox_norm": small},
        ]
        hold_state: dict[str, object] = {"rect": None, "frames_left": 0}
        debug_stats: dict[str, object] = {}

        with mock.patch.object(compose, "is_false_positive_window", return_value=False):
            _frame, first = compose.composite_from_plan(
                background,
                original,
                rows,
                0.0,
                hold_state=hold_state,
                max_hold_frames=0,
                debug_stats=debug_stats,
            )
            held_frame, held = compose.composite_from_plan(
                background,
                original,
                rows,
                0.9,
                hold_state=hold_state,
                max_hold_frames=0,
                debug_stats=debug_stats,
            )

        self.assertTrue(first)
        # max_hold_frames=0 proves the sub-threshold hold is independent of
        # the frames_left budget: the previous rect contains the small rect's
        # center, so it keeps pasting instead of blinking to background.
        self.assertTrue(held)
        self.assertEqual(hold_state["rect"], (10, 10, 60, 60))
        self.assertEqual(debug_stats["small_rect_hold_frames"], 1)
        self.assertNotIn("rejected_keep_frames", debug_stats)
        self.assertGreater(int(held_frame[20, 20, 0]), 0)

    def test_composite_small_rect_rejected_without_containing_previous_rect(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        small = {"x": 0.31, "y": 0.20, "w": 0.38, "h": 0.14}
        rows = [{"time_sec": 0.0, "action": "keep_regions", "bbox_norm": small}]

        for hold_state in (
            {"rect": None, "frames_left": 0},
            # Valid previous rect that does not contain the small rect center.
            {"rect": (5, 60, 60, 35), "frames_left": 0},
        ):
            debug_stats: dict[str, object] = {}
            _frame, accepted = compose.composite_from_plan(
                background,
                original,
                rows,
                0.0,
                hold_state=hold_state,
                max_hold_frames=0,
                debug_stats=debug_stats,
            )

            self.assertFalse(accepted)
            self.assertNotIn("small_rect_hold_frames", debug_stats)
            self.assertEqual(debug_stats["rejected_keep_frames"], 1)
            self.assertEqual(debug_stats["dropped_keep_frame_samples"][0]["reason"], "blocking_bbox")

    def test_composite_never_drops_confident_text_panel_raw_keep(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        original[10:70, 10:70] = 255
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        bbox = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        rows = [
            {
                "time_sec": 0.0,
                "action": "keep_regions",
                "bbox_norm": bbox,
                "confidence": 100.0,
                "reason": "subtitle text panel stays readable",
            },
        ]

        with mock.patch.object(compose, "is_false_positive_window", return_value=True) as check:
            _frame, accepted = compose.composite_from_plan(
                background,
                original,
                rows,
                0.0,
                raw_keep_check_state={},
                debug_stats={},
            )

        self.assertTrue(accepted)
        check.assert_not_called()


if __name__ == "__main__":
    unittest.main()
