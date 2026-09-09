from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.extraction_release_policy import (
    broll_safe_fallback_strategy,
    blocking_broll_issues,
    broll_quality_block_reason,
    issue_is_fatal_broll_failure,
    issue_blocks_broll_release,
)


class ExtractionReleasePolicyTests(unittest.TestCase):
    def test_blocks_geometry_and_contamination_failures(self) -> None:
        for issue_type in (
            "background_leak",
            "subtitle-leak",
            "character leak",
            "missing_material",
            "undertrimmed",
            "wrong_region",
        ):
            with self.subTest(issue_type=issue_type):
                self.assertTrue(issue_blocks_broll_release({"type": issue_type, "severity": "low"}))

    def test_only_blocks_material_overcrop_at_medium_or_higher(self) -> None:
        self.assertFalse(issue_blocks_broll_release({"type": "overtrimmed", "severity": "low"}))
        self.assertTrue(issue_blocks_broll_release({"type": "overtrimmed", "severity": "medium"}))
        self.assertTrue(issue_blocks_broll_release({"type": "overtrimmed", "severity": "high"}))

    def test_brief_adjustable_edge_leak_is_a_warning(self) -> None:
        self.assertFalse(
            issue_blocks_broll_release(
                {
                    "type": "background_leak",
                    "severity": "high",
                    "start": 35.92,
                    "end": 36.08,
                    "suggested_action": "adjust_regions",
                }
            )
        )

    def test_large_or_persistent_background_leak_still_blocks(self) -> None:
        self.assertTrue(
            issue_blocks_broll_release(
                {
                    "type": "background_leak",
                    "severity": "high",
                    "start": 46.42,
                    "end": 46.58,
                    "suggested_action": "full_green",
                }
            )
        )

    def test_small_measured_background_only_strip_is_a_warning(self) -> None:
        issue = {
            "type": "background_leak",
            "severity": "medium",
            "start": 12.75,
            "end": 21.34,
            "suggested_action": "adjust_regions",
            "material_present": True,
            "leak_area_ratio": 0.06,
            "template_character_present": False,
            "template_subtitle_present": False,
            "creator_identity_present": False,
        }

        self.assertFalse(issue_blocks_broll_release(issue))
        self.assertEqual(blocking_broll_issues({"issues": [issue]}), [])

    def test_background_tolerance_never_waives_contamination_or_large_leaks(self) -> None:
        base = {
            "type": "background_leak",
            "severity": "medium",
            "start": 12.75,
            "end": 21.34,
            "suggested_action": "adjust_regions",
            "material_present": True,
            "leak_area_ratio": 0.06,
            "template_character_present": False,
            "template_subtitle_present": False,
            "creator_identity_present": False,
        }

        self.assertTrue(issue_blocks_broll_release({**base, "leak_area_ratio": 0.11}))
        self.assertTrue(issue_blocks_broll_release({**base, "template_character_present": True}))
        self.assertTrue(issue_blocks_broll_release({**base, "template_subtitle_present": True}))
        self.assertTrue(issue_blocks_broll_release({**base, "creator_identity_present": True}))
        incomplete = dict(base)
        incomplete.pop("template_subtitle_present")
        self.assertTrue(issue_blocks_broll_release(incomplete))
        self.assertTrue(
            issue_blocks_broll_release(
                {
                    "type": "background_leak",
                    "severity": "high",
                    "start": 31.0,
                    "end": 32.0,
                    "suggested_action": "adjust_regions",
                }
            )
        )

    def test_tiled_minor_edge_leaks_exceeding_video_budget_block(self) -> None:
        issues = [
            {
                "type": "background_leak",
                "severity": "high",
                "start": round(index * 0.59, 2),
                "end": round(index * 0.59 + 0.16, 2),
                "suggested_action": "adjust_regions",
            }
            for index in range(9)
        ]
        issues[0]["suggested_regions_keyframes"] = [
            {
                "t": issues[0]["start"],
                "regions_norm": [
                    {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.3}
                ],
            }
        ]

        self.assertTrue(all(not issue_blocks_broll_release(issue) for issue in issues))
        blockers = blocking_broll_issues({"issues": issues})
        self.assertEqual(len(blockers), 9)
        self.assertTrue(all(issue_blocks_broll_release(issue) for issue in blockers))
        self.assertAlmostEqual(blockers[0]["minor_edge_aggregate_total_sec"], 1.44)
        self.assertEqual(broll_safe_fallback_strategy(blockers[0]), "restore_regions")
        self.assertEqual(broll_safe_fallback_strategy(blockers[1]), "source_card")
        self.assertEqual(
            broll_quality_block_reason({"issues": issues}),
            "B-roll extraction QA blocked release: background_leak.",
        )

    def test_overlapping_minor_edge_windows_count_union_once(self) -> None:
        issues = [
            {
                "type": "background_leak",
                "severity": "high",
                "start": 4.92,
                "end": 5.08,
                "suggested_action": "adjust_regions",
            }
            for _ in range(20)
        ]

        self.assertEqual(blocking_broll_issues({"issues": issues}), [])

    def test_ignores_non_extraction_advisories(self) -> None:
        self.assertFalse(issue_blocks_broll_release({"type": "style_mismatch", "severity": "high"}))

    def test_reason_lists_unique_blocking_types(self) -> None:
        payload = {
            "issues": [
                {"type": "background_leak"},
                {"type": "background-leak"},
                {"type": "wrong_region"},
                {"type": "style_mismatch"},
            ]
        }
        self.assertEqual(len(blocking_broll_issues(payload)), 3)
        self.assertEqual(
            broll_quality_block_reason(payload),
            "B-roll extraction QA blocked release: background_leak, wrong_region.",
        )

    def test_recovery_policy_separates_card_omit_and_fatal_issues(self) -> None:
        self.assertEqual(
            broll_safe_fallback_strategy({"type": "background_leak"}),
            "source_card",
        )
        self.assertEqual(
            broll_safe_fallback_strategy(
                {
                    "type": "background_leak",
                    "suggested_action": "full_green",
                }
            ),
            "omit",
        )
        self.assertEqual(
            broll_safe_fallback_strategy({"type": "subtitle_leak"}),
            "omit",
        )
        self.assertEqual(
            broll_safe_fallback_strategy(
                {
                    "type": "missing_material",
                    "suggested_action": "keep_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 1.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.1, "y": 0.0, "w": 0.8, "h": 0.4}
                            ],
                        }
                    ],
                }
            ),
            "restore_regions",
        )
        self.assertEqual(
            broll_safe_fallback_strategy({"type": "missing_material"}),
            "omit",
        )
        self.assertEqual(
            broll_safe_fallback_strategy({"type": "wrong_region"}),
            "",
        )
        self.assertTrue(issue_is_fatal_broll_failure({"type": "wrong-region"}))
        self.assertTrue(
            issue_blocks_broll_release({"type": "qa_timeout_risky_fallback"})
        )


if __name__ == "__main__":
    unittest.main()
