from __future__ import annotations

import sys
import types
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))
sys.modules.setdefault("cv2", types.SimpleNamespace())

import run_full_video_plan_once as planner  # noqa: E402
from app.video_case_loop import normalize_plan_row  # noqa: E402
from app.adaptive_sampling import augment_times_near_scene_cuts  # noqa: E402


def full_green(time_sec: float) -> dict[str, object]:
    return {
        "time_sec": time_sec,
        "action": "full_green",
        "confidence": 100.0,
        "regions_norm": [],
        "bbox_norm": None,
        "notes": "",
    }


def keep_rect(
    time_sec: float,
    *,
    confidence: float = 100.0,
    notes: str = "short",
    reviewer_passed: bool = False,
    rect: dict[str, float | str] | None = None,
) -> dict[str, object]:
    rect = rect or {"shape": "rect", "x": 0.078, "y": 0.059, "w": 0.844, "h": 0.413}
    return {
        "time_sec": time_sec,
        "action": "keep_regions",
        "confidence": confidence,
        "regions_norm": [rect],
        "bbox_norm": {key: rect[key] for key in ("x", "y", "w", "h")},
        "notes": notes,
        "reviewer_passed": reviewer_passed,
    }


class FullVideoPlanOnceTests(unittest.TestCase):
    def test_sample_cadence_respects_requested_value(self) -> None:
        self.assertEqual(planner.choose_effective_sample_every(52.0, 1.0), 1.0)
        self.assertEqual(planner.choose_effective_sample_every(52.0, 0.75), 0.75)

    def test_sample_cadence_caps_coarse_requests(self) -> None:
        self.assertEqual(planner.choose_effective_sample_every(69.567, 4.0), 4.0)
        self.assertEqual(planner.choose_effective_sample_every(69.567, 0.5), 0.5)

    def test_planner_sample_cap_preserves_timeline_endpoints(self) -> None:
        times = [float(value) for value in range(101)]

        limited = planner.limit_sample_times(times, 12)

        self.assertEqual(len(limited), 12)
        self.assertEqual(limited[0], 0.0)
        self.assertEqual(limited[-1], 100.0)
        self.assertEqual(limited, sorted(set(limited)))

    def test_scene_cuts_add_dense_samples_without_replacing_base_cadence(self) -> None:
        times = augment_times_near_scene_cuts(
            [0.0, 1.0, 2.0, 3.0],
            [1.6],
            duration=3.2,
            dense_step_sec=0.25,
            radius_sec=0.5,
        )

        self.assertTrue({0.0, 1.0, 2.0, 3.0}.issubset(set(times)))
        self.assertTrue({1.1, 1.35, 1.6, 1.85, 2.1}.issubset(set(times)))
        self.assertEqual(times, sorted(set(times)))

    def test_scene_cut_samples_are_clamped_to_safe_video_range(self) -> None:
        times = augment_times_near_scene_cuts(
            [0.0],
            [0.1, 1.95],
            duration=2.0,
            dense_step_sec=0.25,
            radius_sec=0.5,
        )

        self.assertGreaterEqual(min(times), 0.0)
        self.assertLessEqual(max(times), 1.88)

    def test_conservative_prune_keeps_reviewer_approved_material(self) -> None:
        rows = [
            full_green(0.0),
            keep_rect(
                4.0,
                notes="The reviewer confirmed the source material panel at the top of the frame.",
                reviewer_passed=True,
            ),
            full_green(8.0),
        ]

        pruned, events = planner.conservative_prune_rows(rows)

        self.assertEqual(pruned[1]["action"], "keep_regions")
        self.assertEqual(events, [])

    def test_conservative_prune_keeps_evidenced_source_material(self) -> None:
        rows = [
            full_green(0.0),
            keep_rect(4.0, notes="The source material panel at the top of the frame is visible."),
            full_green(8.0),
        ]

        pruned, events = planner.conservative_prune_rows(rows)

        self.assertEqual(pruned[1]["action"], "keep_regions")
        self.assertEqual(events, [])

    def test_conservative_prune_removes_isolated_tiny_keep(self) -> None:
        rows = [
            full_green(20.0),
            keep_rect(
                24.0,
                notes="The draft isolates a source UI panel.",
                rect={"shape": "rect", "x": 0.187, "y": 0.315, "w": 0.626, "h": 0.06},
            ),
            full_green(28.0),
        ]

        pruned, events = planner.conservative_prune_rows(rows)

        self.assertEqual(pruned[1]["action"], "full_green")
        self.assertEqual(events[0]["rule"], "isolated_tiny_keep")

    def test_conservative_prune_keeps_transition_material_next_to_keep(self) -> None:
        rows = [full_green(28.0), keep_rect(32.0, notes="short"), keep_rect(36.0, notes="code panel")]

        pruned, events = planner.conservative_prune_rows(rows)

        self.assertEqual(pruned[1]["action"], "keep_regions")
        self.assertEqual(events, [])

    def test_conservative_prune_keeps_unreviewed_isolated_large_keep(self) -> None:
        rows = [full_green(0.0), keep_rect(4.0, notes="short"), full_green(8.0)]

        pruned, events = planner.conservative_prune_rows(rows)

        self.assertEqual(pruned[1]["action"], "keep_regions")
        self.assertEqual(events, [])

    def test_conservative_prune_removes_weak_isolated_keep_below_area_threshold(self) -> None:
        rows = [
            full_green(0.0),
            keep_rect(
                4.0,
                notes="short",
                rect={"shape": "rect", "x": 0.3, "y": 0.2, "w": 0.4, "h": 0.2},
            ),
            full_green(8.0),
        ]

        pruned, events = planner.conservative_prune_rows(rows)

        self.assertEqual(pruned[1]["action"], "full_green")
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["rule"], "generic_transition_keep")
        self.assertEqual(events[0]["rect"]["area"], 0.08)

    def test_conservative_prune_keeps_weak_isolated_keep_at_area_threshold(self) -> None:
        rows = [
            full_green(0.0),
            keep_rect(
                4.0,
                notes="short",
                rect={"shape": "rect", "x": 0.25, "y": 0.2, "w": 0.5, "h": 0.2},
            ),
            full_green(8.0),
        ]

        pruned, events = planner.conservative_prune_rows(rows)

        self.assertEqual(pruned[1]["action"], "keep_regions")
        self.assertEqual(events, [])

    def test_profile_backed_template_pruning_preserves_bottom_region_without_overlap(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18}
        subtitle_tracks = [
            {
                "start": 3.0,
                "end": 5.0,
                "confidence": 100,
                "band_norm": {"x": 0.1, "y": 0.8, "w": 0.3, "h": 0.1},
            }
        ]

        normalized = normalize_plan_row(
            4.0,
            {"action": "keep_regions", "regions_norm": [region], "reason": "source panel"},
            1080,
            1920,
            subtitle_tracks=subtitle_tracks,
            character_tracks=[],
        )

        self.assertEqual(normalized["action"], "keep_regions")
        self.assertEqual(normalized["regions_norm"], [region])
        self.assertNotIn("_negative_profile_prune_events", normalized)

    def test_profile_backed_template_pruning_logs_active_bottom_overlap(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18}
        character_tracks = [
            {
                "start": 3.0,
                "end": 5.0,
                "confidence": 100,
                "regions_norm": [{"shape": "rect", "x": 0.75, "y": 0.75, "w": 0.2, "h": 0.2}],
            }
        ]

        normalized = normalize_plan_row(
            4.0,
            {"action": "keep_regions", "regions_norm": [region], "reason": "source panel"},
            1080,
            1920,
            subtitle_tracks=[],
            character_tracks=character_tracks,
        )
        events = planner.take_negative_profile_prune_events([normalized])

        self.assertEqual(normalized["action"], "full_green")
        self.assertEqual(normalized["regions_norm"], [])
        self.assertEqual(events[0]["rule"], "negative_profile_template_region")
        self.assertEqual(events[0]["sources"], ["character"])
        self.assertNotIn("_negative_profile_prune_events", normalized)

    def test_profile_backed_template_pruning_keeps_other_regions_in_same_frame(self) -> None:
        top = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.6, "h": 0.3}
        bottom = {"shape": "rect", "x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18}
        subtitle_tracks = [
            {
                "start": 3.0,
                "end": 5.0,
                "confidence": 100,
                "band_norm": {"x": 0.65, "y": 0.8, "w": 0.3, "h": 0.1},
            }
        ]

        normalized = normalize_plan_row(
            4.0,
            {"action": "keep_regions", "regions_norm": [top, bottom], "reason": "source panels"},
            1080,
            1920,
            subtitle_tracks=subtitle_tracks,
            character_tracks=[],
        )
        events = planner.take_negative_profile_prune_events([normalized])

        self.assertEqual(normalized["action"], "keep_regions")
        self.assertEqual(normalized["regions_norm"], [top])
        self.assertEqual(normalized["bbox_norm"], {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.3})
        self.assertEqual(len(events), 1)

    def test_profile_prune_preserves_bbox_fallback_and_discards_false_event(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18}
        subtitle_tracks = [
            {
                "start": 3.0,
                "end": 5.0,
                "confidence": 100,
                "band_norm": {"x": 0.65, "y": 0.8, "w": 0.3, "h": 0.1},
            }
        ]

        normalized = normalize_plan_row(
            4.0,
            {
                "action": "keep_regions",
                "regions_norm": [region],
                "bbox_norm": {"x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18},
                "reason": "source panel",
            },
            1080,
            1920,
            subtitle_tracks=subtitle_tracks,
            character_tracks=[],
        )

        self.assertEqual(normalized["action"], "keep_regions")
        self.assertEqual(normalized["regions_norm"], [region])
        self.assertNotIn("_negative_profile_prune_events", normalized)


if __name__ == "__main__":
    unittest.main()
