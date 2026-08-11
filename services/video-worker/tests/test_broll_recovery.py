from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.broll_recovery import (  # noqa: E402
    MAX_SAFE_FALLBACK_SPANS,
    build_safe_fallback_plan,
    choose_best_extraction_candidate,
    delivery_qa_after_safe_fallback,
    finalize_safe_fallback_post_qa,
    plan_retains_hard_ad,
    preserve_hard_ad_full_frame,
)
from app.extraction_release_policy import blocking_broll_issues  # noqa: E402


class BrollRecoveryTests(unittest.TestCase):
    def test_extracted_hard_ad_starts_on_first_real_frame_after_boundary(self) -> None:
        plan = {
            "frames": [
                {"time_sec": 82.0667, "action": "full_green", "regions_norm": []},
                {"time_sec": 82.1, "action": "full_green", "regions_norm": []},
                {
                    "time_sec": 82.1333,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.07, "y": 0.32, "w": 0.86, "h": 0.35}
                    ],
                },
                {
                    "time_sec": 82.1667,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.04, "y": 0.32, "w": 0.91, "h": 0.35}
                    ],
                },
            ]
        }

        self.assertTrue(
            plan_retains_hard_ad(
                plan,
                protected_start_sec=82.105,
                extracted_broll_only=True,
            )
        )
        # The extracted product panel is intentionally not a legacy full-frame ad.
        self.assertFalse(plan_retains_hard_ad(plan, protected_start_sec=82.105))

    def test_extracted_hard_ad_cannot_skip_more_than_one_frame_at_boundary(self) -> None:
        plan = {
            "frames": [
                {"time_sec": 82.1, "action": "full_green", "regions_norm": []},
                {
                    "time_sec": 82.2,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.3, "w": 1.0, "h": 0.4}
                    ],
                },
                {
                    "time_sec": 82.3,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.3, "w": 1.0, "h": 0.4}
                    ],
                },
            ]
        }

        self.assertFalse(
            plan_retains_hard_ad(
                plan,
                protected_start_sec=82.105,
                extracted_broll_only=True,
            )
        )

    def test_extracted_hard_ad_rejects_a_later_blank_frame(self) -> None:
        plan = {
            "frames": [
                {
                    "time_sec": 12.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.3, "w": 1.0, "h": 0.4}
                    ],
                },
                {"time_sec": 12.0333, "action": "full_green", "regions_norm": []},
            ]
        }

        self.assertFalse(
            plan_retains_hard_ad(
                plan,
                protected_start_sec=12.0,
                extracted_broll_only=True,
            )
        )

    def test_reauthored_hard_ad_splits_a_segment_that_straddles_boundary(self) -> None:
        plan = {
            "duration_sec": 79.533,
            "segments": [
                {
                    "start": 70.15,
                    "end": 70.4,
                    "action": "full_green",
                    "regions_norm": [],
                },
                {
                    "start": 70.4,
                    "end": 79.533,
                    "action": "keep_regions",
                    "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
                },
            ],
        }

        recovered, changed = preserve_hard_ad_full_frame(
            plan,
            protected_start_sec=70.386,
        )

        self.assertGreater(changed, 0)
        self.assertTrue(plan_retains_hard_ad(recovered, protected_start_sec=70.386))
        source_piece = recovered["segments"][0]
        self.assertEqual(source_piece["start"], 70.15)
        self.assertEqual(source_piece["end"], 70.386)
        hard_ad = recovered["segments"][1]
        self.assertEqual(hard_ad["start"], 70.386)
        self.assertEqual(hard_ad["end"], 79.533)
        self.assertEqual(hard_ad["regions_norm"], [{"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}])

    def test_reauthored_hard_ad_is_preserved_as_full_frame_after_boundary(self) -> None:
        plan = {
            "frames": [
                {"time_sec": 69.0, "action": "keep_regions", "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.4, "h": 0.3}]},
                {"time_sec": 70.2, "action": "full_green", "regions_norm": []},
                {"time_sec": 70.45, "action": "keep_regions", "regions_norm": [{"shape": "rect", "x": 0.05, "y": 0.15, "w": 0.9, "h": 0.6}]},
                {"time_sec": 79.5, "action": "keep_regions", "regions_norm": [{"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.7}]},
            ]
        }

        self.assertFalse(plan_retains_hard_ad(plan, protected_start_sec=70.386))
        recovered, changed = preserve_hard_ad_full_frame(
            plan,
            protected_start_sec=70.386,
        )

        self.assertGreater(changed, 0)
        self.assertTrue(plan_retains_hard_ad(recovered, protected_start_sec=70.386))
        marker = next(row for row in recovered["frames"] if row["time_sec"] == 70.386)
        self.assertEqual(marker["regions_norm"], [{"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}])
        self.assertEqual(recovered["frames"][0], plan["frames"][0])

    def test_candidate_selection_keeps_v4_when_repair_is_worse(self) -> None:
        selected = choose_best_extraction_candidate(
            [
                {
                    "version": "v4",
                    "repair_round": 0,
                    "qa_payload": {
                        "pass": False,
                        "overall_score": 75,
                        "issues": [{"type": "background_leak"}],
                    },
                    "dense_payload": {"flagged_count": 0, "issues": []},
                },
                {
                    "version": "v5",
                    "repair_round": 1,
                    "qa_payload": {
                        "pass": False,
                        "overall_score": 80,
                        "issues": [
                            {"type": "background_leak"},
                            {"type": "missing_material"},
                        ],
                    },
                    "dense_payload": {"flagged_count": 1, "issues": [{"type": "undertrimmed"}]},
                },
            ]
        )

        self.assertEqual(selected["version"], "v4")

    def test_candidate_selection_prefers_clean_repair(self) -> None:
        selected = choose_best_extraction_candidate(
            [
                {
                    "version": "v4",
                    "repair_round": 0,
                    "qa_payload": {"pass": False, "issues": [{"type": "background_leak"}]},
                    "dense_payload": {"flagged_count": 1, "issues": [{"type": "background_leak"}]},
                },
                {
                    "version": "v5",
                    "repair_round": 1,
                    "qa_payload": {"pass": True, "overall_score": 90, "issues": []},
                    "dense_payload": {"flagged_count": 0, "issues": []},
                },
            ]
        )

        self.assertEqual(selected["version"], "v5")

    def test_candidate_selection_penalizes_untyped_fatal_signal(self) -> None:
        selected = choose_best_extraction_candidate(
            [
                {
                    "version": "v4",
                    "repair_round": 0,
                    "fatal_signal": True,
                    "qa_payload": {"pass": True, "overall_score": 95, "issues": []},
                    "dense_payload": {"flagged_count": 0, "issues": []},
                },
                {
                    "version": "v5",
                    "repair_round": 1,
                    "qa_payload": {
                        "pass": False,
                        "overall_score": 70,
                        "issues": [{"type": "background_leak"}],
                    },
                    "dense_payload": {"flagged_count": 0, "issues": []},
                },
            ]
        )

        self.assertEqual(selected["version"], "v5")

    def test_background_leak_uses_source_card_fallback_for_frame_plan(self) -> None:
        plan = {
            "frames": [
                {
                    "time_sec": 0.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.2}
                    ],
                },
                {
                    "time_sec": 1.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.2}
                    ],
                },
            ]
        }
        issue = {"type": "background_leak", "start": 0.2, "end": 0.6}

        recovered, events = build_safe_fallback_plan(plan, [issue])

        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["strategy"], "source_card")
        card_rows = [
            row
            for row in recovered["frames"]
            if row.get("safe_fallback") == "source_card"
        ]
        self.assertTrue(card_rows)
        self.assertEqual(
            card_rows[0]["regions_norm"][0]["presentation"],
            "source_card",
        )

    def test_background_leak_uses_reviewed_crop_instead_of_deleting_broll(self) -> None:
        plan = {
            "duration_sec": 12.0,
            "segments": [
                {
                    "start": 0.0,
                    "end": 4.0,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {
                            "t": 0.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.0, "y": 0.05, "w": 1.0, "h": 0.40}
                            ],
                        },
                        {
                            "t": 4.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.0, "y": 0.05, "w": 1.0, "h": 0.40}
                            ],
                        },
                    ],
                },
                {
                    "start": 4.0,
                    "end": 6.0,
                    "action": "full_green",
                    "regions_keyframes": [],
                },
                {
                    "start": 6.0,
                    "end": 12.0,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {
                            "t": 6.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.0, "y": 0.05, "w": 1.0, "h": 0.40}
                            ],
                        },
                        {
                            "t": 12.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.0, "y": 0.05, "w": 1.0, "h": 0.40}
                            ],
                        },
                    ],
                },
            ],
        }
        issue = {
            "type": "background_leak",
            "severity": "high",
            "start": 0.0,
            "end": 10.5,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 1.0,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.095, "w": 1.0, "h": 0.315}
                    ],
                },
                {
                    "t": 6.0,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.098, "w": 1.0, "h": 0.277}
                    ],
                },
            ],
        }

        recovered, events = build_safe_fallback_plan(plan, [issue])

        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["strategy"], "restore_regions")
        repaired = [
            segment
            for segment in recovered["segments"]
            if segment.get("safe_fallback") == "restore_regions"
        ]
        self.assertEqual(len(repaired), 2)
        self.assertTrue(all(segment["action"] == "keep_regions" for segment in repaired))
        untouched_gap = next(
            segment
            for segment in recovered["segments"]
            if segment["start"] == 4.0 and segment["end"] == 6.0
        )
        self.assertEqual(untouched_gap["action"], "full_green")
        self.assertIsNone(untouched_gap.get("safe_fallback"))
        self.assertEqual(
            repaired[0]["regions_keyframes"][0]["regions_norm"][0]["h"],
            0.315,
        )
        self.assertEqual(
            repaired[0]["regions_keyframes"][-1]["regions_norm"][0]["h"],
            0.277,
        )

    def test_temporal_background_crop_never_invents_panel_in_empty_segment(self) -> None:
        region = {"shape": "rect", "x": 0.15, "y": 0.1, "w": 0.7, "h": 0.15}
        plan = {
            "segments": [
                {"start": 0.0, "end": 1.0, "action": "full_green", "regions_keyframes": []},
                {"start": 1.0, "end": 2.0, "action": "keep_regions", "regions_keyframes": [
                    {"t": 1.0, "regions_norm": [region]},
                    {"t": 2.0, "regions_norm": [region]},
                ]},
                {"start": 2.0, "end": 3.0, "action": "full_green", "regions_keyframes": []},
            ]
        }
        issue = {
            "type": "background_leak",
            "severity": "high",
            "start": 0.5,
            "end": 2.5,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 0.5, "regions_norm": []},
                {"t": 0.6, "regions_norm": [region]},
                {"t": 1.5, "regions_norm": []},
            ],
        }

        recovered, events = build_safe_fallback_plan(plan, [issue])

        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["strategy"], "restore_regions")
        visible = [
            segment
            for segment in recovered["segments"]
            if segment.get("safe_fallback") == "restore_regions"
            and segment["action"] == "keep_regions"
        ]
        self.assertEqual((visible[0]["start"], visible[-1]["end"]), (1.0, 1.5))
        self.assertTrue(all(segment["regions_keyframes"][0]["regions_norm"] for segment in visible))
        hidden = [
            segment
            for segment in recovered["segments"]
            if segment.get("safe_fallback") == "restore_regions"
            and segment["action"] == "full_green"
        ]
        self.assertTrue(any(segment["start"] == 0.5 and segment["end"] == 0.6 for segment in hidden))
        post_panel_hidden = [
            segment for segment in hidden if segment["start"] >= 1.5
        ]
        self.assertEqual(post_panel_hidden[0]["start"], 1.5)
        self.assertEqual(post_panel_hidden[-1]["end"], 2.5)

    def test_repeated_background_crop_cannot_delete_more_than_fifteen_percent(self) -> None:
        current = {
            "shape": "rect",
            "x": 0.08,
            "y": 0.10,
            "w": 0.68,
            "h": 0.25,
            "presentation": "source_card",
            "safe_fallback_id": "prior-round",
            "safe_fallback_reason": "background_leak",
        }
        plan = {
            "segments": [
                {
                    "start": 28.18,
                    "end": 30.42,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 28.18, "regions_norm": [current]},
                        {"t": 30.42, "regions_norm": [current]},
                    ],
                }
            ]
        }
        issue = {
            "type": "background_leak",
            "severity": "high",
            "start": 28.18,
            "end": 30.42,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 28.18,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.08, "y": 0.10, "w": 0.48, "h": 0.25}
                    ],
                }
            ],
        }

        recovered, events = build_safe_fallback_plan(plan, [issue])

        self.assertEqual(len(events), 1)
        region = recovered["segments"][0]["regions_keyframes"][0]["regions_norm"][0]
        self.assertAlmostEqual(region["w"], 0.578, places=6)
        self.assertAlmostEqual(region["x"], 0.08, places=6)
        self.assertEqual(region["h"], 0.25)

    def test_temporal_crop_authors_panel_on_off_rows_in_frame_plan(self) -> None:
        region = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.68, "h": 0.25}
        plan = {
            "frames": [
                {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                {"time_sec": 1.0, "action": "keep_regions", "regions_norm": [region]},
                {"time_sec": 2.0, "action": "full_green", "regions_norm": []},
                {"time_sec": 3.0, "action": "full_green", "regions_norm": []},
            ]
        }
        issue = {
            "type": "missing_material",
            "severity": "high",
            "start": 0.5,
            "end": 2.5,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 0.5, "regions_norm": []},
                {"t": 0.6, "regions_norm": [region]},
                {"t": 1.5, "regions_norm": []},
            ],
        }

        recovered, events = build_safe_fallback_plan(plan, [issue])
        rows = {row["time_sec"]: row for row in recovered["frames"]}

        self.assertEqual(len(events), 1)
        self.assertEqual(rows[0.5]["action"], "full_green")
        self.assertEqual(rows[0.6]["action"], "keep_regions")
        self.assertEqual(rows[0.6]["regions_norm"][0]["w"], 0.68)
        self.assertEqual(rows[1.5]["action"], "full_green")
        self.assertEqual(rows[2.5]["action"], "full_green")

    def test_all_empty_temporal_crop_remains_fail_closed(self) -> None:
        plan = {
            "segments": [
                {"start": 0.0, "end": 2.0, "action": "keep_regions", "regions_keyframes": [
                    {"t": 0.0, "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.7, "h": 0.2}]},
                    {"t": 2.0, "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.7, "h": 0.2}]},
                ]},
            ]
        }
        issue = {
            "type": "background_leak",
            "start": 0.5,
            "end": 1.5,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 0.5, "regions_norm": []},
                {"t": 1.5, "regions_norm": []},
            ],
        }

        recovered, events = build_safe_fallback_plan(plan, [issue])

        self.assertEqual(events, [])
        self.assertEqual(recovered["segments"], plan["segments"])

    def test_background_leak_with_malformed_review_geometry_keeps_card_fallback(self) -> None:
        plan = {
            "frames": [
                {
                    "time_sec": 0.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.2}
                    ],
                },
                {
                    "time_sec": 1.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.2}
                    ],
                },
            ]
        }
        issue = {
            "type": "background_leak",
            "start": 0.2,
            "end": 0.6,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [],
        }

        recovered, events = build_safe_fallback_plan(plan, [issue])

        self.assertEqual(events[0]["strategy"], "source_card")
        self.assertTrue(
            any(row.get("safe_fallback") == "source_card" for row in recovered["frames"])
        )

    def test_dense_crop_repairs_the_whole_keep_segment_but_not_adjacent_green(self) -> None:
        original_region = {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.4}
        corrected_region = {"shape": "rect", "x": 0.0, "y": 0.08, "w": 1.0, "h": 0.32}
        plan = {
            "segments": [
                {
                    "start": 19.0,
                    "end": 20.0,
                    "action": "full_green",
                    "regions_keyframes": [],
                },
                {
                    "start": 20.0,
                    "end": 21.0,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 20.0, "regions_norm": [original_region]},
                        {"t": 21.0, "regions_norm": [original_region]},
                    ],
                },
                {
                    "start": 21.0,
                    "end": 22.0,
                    "action": "full_green",
                    "regions_keyframes": [],
                },
            ]
        }
        dense_issue = {
            "type": "background_leak",
            "severity": "high",
            "start": 20.13,
            "end": 20.29,
            "safe_to_apply": True,
            "material_present": True,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 20.13, "regions_norm": [corrected_region]},
                {"t": 20.29, "regions_norm": [corrected_region]},
            ],
        }

        recovered, events = build_safe_fallback_plan(plan, [dense_issue])

        self.assertEqual(events[0]["strategy"], "restore_regions")
        repaired = next(
            segment for segment in recovered["segments"] if segment.get("safe_fallback")
        )
        self.assertEqual((repaired["start"], repaired["end"]), (20.0, 21.0))
        self.assertTrue(
            all(
                keyframe["regions_norm"][0]["y"] == 0.08
                and keyframe["regions_norm"][0]["h"] == 0.32
                for keyframe in repaired["regions_keyframes"]
            )
        )
        self.assertEqual(recovered["segments"][0]["action"], "full_green")
        self.assertEqual(recovered["segments"][-1]["action"], "full_green")

    def test_subtitle_leak_uses_omission_fallback(self) -> None:
        plan = {
            "segments": [
                {
                    "start": 0.0,
                    "end": 2.0,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {
                            "t": 0.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.2}
                            ],
                        },
                        {
                            "t": 2.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.2}
                            ],
                        },
                    ],
                }
            ]
        }
        issue = {"type": "subtitle_leak", "start": 0.5, "end": 1.0}

        recovered, events = build_safe_fallback_plan(plan, [issue])

        self.assertEqual(events[0]["strategy"], "omit")
        omitted = [
            segment
            for segment in recovered["segments"]
            if segment.get("safe_fallback") == "omit"
        ]
        self.assertEqual(len(omitted), 1)
        self.assertEqual(omitted[0]["action"], "full_green")
        self.assertLess(float(omitted[0]["start"]), 0.5)
        self.assertGreater(float(omitted[0]["end"]), 1.0)

    def test_missing_material_restores_reviewed_regions_instead_of_omitting_them(self) -> None:
        plan = {
            "frames": [
                {
                    "time_sec": float(second),
                    "action": "full_green",
                    "regions_norm": [],
                    "bbox_norm": None,
                }
                for second in range(35, 48)
            ]
        }
        issue = {
            "type": "missing_material",
            "severity": "high",
            "start": 35.64,
            "end": 46.4,
            "suggested_action": "keep_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 35.64,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.05, "y": 0.0, "w": 0.9, "h": 0.41}
                    ],
                }
            ],
        }

        recovered, events = build_safe_fallback_plan(plan, [issue])

        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["strategy"], "restore_regions")
        restored = [
            row
            for row in recovered["frames"]
            if row.get("safe_fallback") == "restore_regions"
        ]
        self.assertTrue(restored)
        self.assertTrue(all(row["action"] == "keep_regions" for row in restored))
        self.assertTrue(
            all(row["regions_norm"][0]["presentation"] == "source_card" for row in restored)
        )
        delivery = delivery_qa_after_safe_fallback(
            {"pass": False, "issues": [issue]},
            events,
        )
        self.assertTrue(delivery["pass"])

    def test_missing_material_with_unsafe_full_frame_restore_stays_blocking(self) -> None:
        issue = {
            "type": "missing_material",
            "start": 1.0,
            "end": 2.0,
            "suggested_action": "keep_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 1.0,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}
                    ],
                }
            ],
        }
        recovered, events = build_safe_fallback_plan(
            {
                "frames": [
                    {"time_sec": 1.0, "action": "full_green", "regions_norm": []},
                    {"time_sec": 2.0, "action": "full_green", "regions_norm": []},
                ]
            },
            [issue],
        )

        self.assertEqual(events, [])
        self.assertEqual(recovered["frames"][0]["action"], "full_green")
        delivery = delivery_qa_after_safe_fallback(
            {"pass": False, "issues": [issue]}, events
        )
        self.assertFalse(delivery["pass"])

    def test_missing_material_with_out_of_bounds_restore_stays_blocking(self) -> None:
        issue = {
            "type": "missing_material",
            "start": 1.0,
            "end": 2.0,
            "suggested_action": "keep_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 1.0,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.8, "y": 0.1, "w": 0.4, "h": 0.3}
                    ],
                }
            ],
        }
        plan = {
            "frames": [
                {"time_sec": 1.0, "action": "full_green", "regions_norm": []}
            ]
        }

        recovered, events = build_safe_fallback_plan(plan, [issue])

        self.assertEqual(events, [])
        self.assertEqual(recovered["frames"][0]["action"], "full_green")

    def test_full_frame_background_leak_is_omitted_instead_of_carded(self) -> None:
        plan = {
            "frames": [
                {
                    "time_sec": 0.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}
                    ],
                },
                {
                    "time_sec": 1.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}
                    ],
                },
            ]
        }

        recovered, events = build_safe_fallback_plan(
            plan,
            [{"type": "background_leak", "start": 0.0, "end": 0.5}],
        )

        self.assertEqual(events[0]["strategy"], "omit")
        self.assertEqual(recovered["frames"][0]["action"], "full_green")

    def test_fatal_wrong_region_is_not_hidden_by_safe_fallback(self) -> None:
        plan = {"frames": []}
        issue = {"type": "wrong_region", "start": 0.0, "end": 1.0}

        _recovered, events = build_safe_fallback_plan(plan, [issue])
        delivery = delivery_qa_after_safe_fallback(
            {"pass": False, "issues": [issue]},
            events,
        )

        self.assertEqual(events, [])
        self.assertFalse(delivery["pass"])
        self.assertEqual(delivery["issues"], [issue])

    def test_delivery_qa_keeps_uncovered_fatal_issue_visible(self) -> None:
        background = {"type": "background_leak", "start": 0.0, "end": 0.5}
        fatal = {"type": "wrong_region", "start": 1.0, "end": 1.5}
        plan = {
            "frames": [
                {
                    "time_sec": 0.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.2}
                    ],
                }
            ]
        }
        _recovered, events = build_safe_fallback_plan(plan, [background, fatal])

        delivery = delivery_qa_after_safe_fallback(
            {"pass": False, "issues": [background, fatal]},
            events,
        )

        self.assertFalse(delivery["pass"])
        self.assertEqual(delivery["issues"], [fatal])

    def test_safe_fallback_span_budget_is_bounded_without_broad_overflow_omit(self) -> None:
        plan = {
            "frames": [
                {
                    "time_sec": float(index),
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.2}
                    ],
                }
                for index in range(MAX_SAFE_FALLBACK_SPANS + 3)
            ]
        }
        issues = [
            {
                "type": "subtitle_leak",
                "start": float(index),
                "end": float(index) + 0.2,
            }
            for index in range(MAX_SAFE_FALLBACK_SPANS + 1)
        ]

        _recovered, events = build_safe_fallback_plan(plan, issues)
        delivery = delivery_qa_after_safe_fallback(
            {"pass": False, "issues": issues},
            events,
        )

        self.assertEqual(len(events), MAX_SAFE_FALLBACK_SPANS)
        self.assertFalse(delivery["pass"])
        self.assertEqual(len(delivery["issues"]), 1)
        self.assertNotEqual(events[-1]["id"], "broll-fallback-overflow")
        self.assertNotEqual(events[-1]["issue_type"], "safe_fallback_overflow")

    def test_tiled_minor_edge_leaks_over_video_budget_recover_as_exact_spans(self) -> None:
        plan = {
            "segments": [
                {
                    "start": 0.0,
                    "end": 6.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.08, "y": 0.1, "w": 0.84, "h": 0.5}
                    ],
                }
            ]
        }
        issues = [
            {
                "type": "background_leak",
                "severity": "high",
                "start": round(index * 0.59, 2),
                "end": round(index * 0.59 + 0.16, 2),
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": round(index * 0.59, 2),
                        "regions_norm": [
                            {
                                "shape": "rect",
                                "x": 0.1,
                                "y": 0.12,
                                "w": 0.8,
                                "h": 0.46,
                            }
                        ],
                    }
                ],
            }
            for index in range(9)
        ]

        blockers = blocking_broll_issues({"issues": issues})
        recovered, events = build_safe_fallback_plan(plan, blockers)
        delivery = delivery_qa_after_safe_fallback(
            {"pass": False, "issues": issues},
            events,
        )

        self.assertEqual(len(blockers), 9)
        self.assertEqual(len(events), 9)
        self.assertTrue(all(event["strategy"] == "restore_regions" for event in events))
        self.assertTrue(delivery["pass"])
        self.assertEqual(delivery["issues"], [])
        self.assertTrue(
            all(
                segment.get("safe_fallback") == "restore_regions"
                for segment in recovered["segments"]
            )
        )

    def test_post_render_missing_material_inside_omit_is_intentional(self) -> None:
        omitted_plan = {
            "segments": [
                {
                    "start": 0.0,
                    "end": 32.98,
                    "action": "full_green",
                    "safe_fallback": "omit",
                },
                {
                    "start": 32.98,
                    "end": 40.0,
                    "action": "full_green",
                    "safe_fallback": "omit",
                },
            ]
        }
        missing_issues = [
            {
                "type": "missing_material",
                "severity": "high",
                "start": float(index) * 4.0,
                "end": min(39.9, float(index) * 4.0 + 3.2),
            }
            for index in range(8)
        ]
        merged = finalize_safe_fallback_post_qa(
            {
                "pass": True,
                "issues": [],
                "safe_fallback": {
                    "events": [
                        {
                            "id": "broll-fallback-overflow",
                            "strategy": "omit",
                            "start": 0.0,
                            "end": 32.9,
                        }
                    ]
                },
            },
            {
                "pass": False,
                "summary": "Eight source-material windows are absent.",
                "issues": missing_issues,
            },
            plan_payload=omitted_plan,
        )

        self.assertTrue(merged["pass"])
        self.assertEqual(merged["issues"], [])
        fallback = merged["safe_fallback"]
        self.assertEqual(fallback["post_render_raw_issue_count"], 8)
        self.assertEqual(fallback["intentional_omit_missing_material_count"], 8)
        self.assertTrue(fallback["terminal_no_broll_delivery"])
        self.assertFalse(fallback["post_render_pass"])
        self.assertTrue(fallback["post_render_effective_pass"])

    def test_production_omit_budget_keeps_large_missing_material_blocking(self) -> None:
        plan = {
            "segments": [
                {
                    "start": 0.0,
                    "end": 6.0,
                    "action": "full_green",
                    "safe_fallback": "omit",
                }
            ]
        }
        bookkeeping = {
            "pass": True,
            "issues": [],
            "safe_fallback": {
                "events": [
                    {"id": "broll-fallback-1", "strategy": "omit", "start": 0.0, "end": 6.0}
                ]
            },
        }

        large = finalize_safe_fallback_post_qa(
            bookkeeping,
            {
                "pass": False,
                "issues": [
                    {
                        "type": "missing_material",
                        "severity": "high",
                        "start": 0.5,
                        "end": 5.3,
                    }
                ],
            },
            plan_payload=plan,
            max_intentional_omit_issue_duration_sec=1.5,
            max_intentional_omit_total_duration_sec=2.0,
        )
        self.assertFalse(large["pass"])
        self.assertEqual(len(large["issues"]), 1)
        self.assertEqual(
            large["safe_fallback"]["intentional_omit_missing_material_count"],
            0,
        )

        bounded = finalize_safe_fallback_post_qa(
            bookkeeping,
            {
                "pass": False,
                "issues": [
                    {
                        "type": "missing_material",
                        "severity": "high",
                        "start": 1.0,
                        "end": 2.3,
                    }
                ],
            },
            plan_payload=plan,
            max_intentional_omit_issue_duration_sec=1.5,
            max_intentional_omit_total_duration_sec=2.0,
        )
        self.assertTrue(bounded["pass"])
        self.assertEqual(bounded["issues"], [])
        self.assertEqual(
            bounded["safe_fallback"]["intentional_omit_missing_material_count"],
            1,
        )

    def _trailing_keep_row_plan(self, duration_sec: float | None):
        """A plan whose only surviving keep lives in the FINAL frame row."""

        issue = {
            "type": "missing_material",
            "severity": "high",
            "start": 0.0,
            "end": 9.92,
        }
        source: dict[str, object] = {
            "frames": [
                {
                    "time_sec": 0.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {
                            "shape": "rect",
                            "x": 0.1,
                            "y": 0.1,
                            "w": 0.4,
                            "h": 0.4,
                        }
                    ],
                },
                {
                    "time_sec": 10.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {
                            "shape": "rect",
                            "x": 0.1,
                            "y": 0.1,
                            "w": 0.4,
                            "h": 0.4,
                        }
                    ],
                },
            ]
        }
        if duration_sec is not None:
            source["duration_sec"] = duration_sec
        recovered, events = build_safe_fallback_plan(source, [issue])
        return finalize_safe_fallback_post_qa(
            {
                "pass": True,
                "issues": [],
                "safe_fallback": {"events": events},
            },
            {"pass": False, "issues": [issue]},
            plan_payload=recovered,
        )

    def test_zero_length_final_row_does_not_fake_retained_broll(self) -> None:
        """A final row at the declared duration paints nothing."""

        merged = self._trailing_keep_row_plan(10.0)

        self.assertTrue(merged["pass"])
        self.assertTrue(merged["safe_fallback"]["terminal_no_broll_delivery"])

    def test_trailing_keep_row_is_not_a_zero_broll_claim(self) -> None:
        """resolve_action_at holds the last row for every frame at or past it.

        The last row is render-visible, so a plan whose surviving keep lives
        there still paints B-roll to the end of the video. Claiming
        terminal_no_broll_delivery here is what promoted an unstripped render.
        """

        for duration_sec in (12.5, None):
            with self.subTest(duration_sec=duration_sec):
                merged = self._trailing_keep_row_plan(duration_sec)
                self.assertFalse(
                    merged["safe_fallback"]["terminal_no_broll_delivery"]
                )

    def test_post_render_missing_material_outside_omit_still_blocks(self) -> None:
        merged = finalize_safe_fallback_post_qa(
            {
                "pass": True,
                "issues": [],
                "safe_fallback": {
                    "events": [
                        {
                            "id": "broll-fallback-1",
                            "strategy": "omit",
                            "start": 0.0,
                            "end": 10.0,
                        }
                    ]
                },
            },
            {
                "pass": False,
                "issues": [
                    {
                        "type": "missing_material",
                        "severity": "high",
                        "start": 9.8,
                        "end": 10.8,
                    }
                ],
            },
            plan_payload={
                "segments": [
                    {
                        "start": 0.0,
                        "end": 10.08,
                        "action": "full_green",
                        "safe_fallback": "omit",
                    },
                    {
                        "start": 10.08,
                        "end": 20.0,
                        "action": "keep_regions",
                        "regions_keyframes": [
                            {
                                "t": 10.08,
                                "regions_norm": [
                                    {
                                        "shape": "rect",
                                        "x": 0.1,
                                        "y": 0.1,
                                        "w": 0.4,
                                        "h": 0.4,
                                    }
                                ],
                            }
                        ],
                    },
                ]
            },
        )

        self.assertFalse(merged["pass"])
        self.assertEqual(len(merged["issues"]), 1)
        self.assertEqual(
            merged["safe_fallback"]["intentional_omit_missing_material_count"],
            0,
        )
        self.assertFalse(merged["safe_fallback"]["terminal_no_broll_delivery"])

    def test_post_render_qa_overrides_bookkeeping_pass(self) -> None:
        merged = finalize_safe_fallback_post_qa(
            {
                "pass": True,
                "summary": "Issue timestamps were covered by omission.",
                "issues": [],
                "safe_fallback": {"events": [{"id": "broll-fallback-1"}]},
            },
            {
                "pass": False,
                "summary": "Subtitle still visible after the omitted span.",
                "issues": [
                    {
                        "type": "subtitle_leak",
                        "start": 1.08,
                        "end": 1.22,
                    }
                ],
            },
            plan_payload={
                "segments": [
                    {
                        "start": 1.0,
                        "end": 1.3,
                        "action": "full_green",
                        "safe_fallback": "omit",
                    }
                ]
            },
        )

        self.assertFalse(merged["pass"])
        self.assertEqual(merged["issues"][0]["type"], "subtitle_leak")
        self.assertTrue(merged["safe_fallback"]["post_render_reviewed"])
        self.assertTrue(merged["safe_fallback"]["bookkeeping_pass"])


if __name__ == "__main__":
    unittest.main()
