from __future__ import annotations

import sys
import types
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))
sys.modules.setdefault("cv2", types.SimpleNamespace())

import run_full_video_plan_once as planner  # noqa: E402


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
        self.assertEqual(planner.choose_effective_sample_every(69.567, 4.0), 1.0)
        self.assertEqual(planner.choose_effective_sample_every(69.567, 0.5), 0.5)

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

    def test_conservative_prune_still_removes_unreviewed_isolated_large_keep(self) -> None:
        rows = [full_green(0.0), keep_rect(4.0, notes="short"), full_green(8.0)]

        pruned, events = planner.conservative_prune_rows(rows)

        self.assertEqual(pruned[1]["action"], "full_green")
        self.assertEqual(len(events), 1)


if __name__ == "__main__":
    unittest.main()
