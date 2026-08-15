from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.extraction_policy import must_cut_policy_block  # noqa: E402
from run_full_video_final_qa import (  # noqa: E402
    build_full_video_qa_prompt,
    build_repair_plan_prompt,
)
from app.pipeline import final_qa_has_creator_identity_leak  # noqa: E402
from app.hard_ad_qa_scope import (  # noqa: E402
    scope_creator_identity_payload,
    scope_dense_payload_to_source_timeline,
)


class CreatorVisualPolicyTests(unittest.TestCase):
    def test_extraction_policy_forbids_profile_broll_and_follow_overlays(self) -> None:
        policy = must_cut_policy_block()
        self.assertIn("Source-creator self-promotion layer", policy)
        self.assertIn("Follow button", policy)
        self.assertIn("use full_green", policy)
        self.assertIn("@griffins.tech", policy)
        self.assertIn("@petercodelogic", policy)

    def test_final_visual_qa_is_zero_tolerance_for_creator_identity_leaks(self) -> None:
        prompt = str(build_full_video_qa_prompt(30.0, [])[0]["text"])
        self.assertIn("Zero-tolerance rule", prompt)
        self.assertIn("source-creator profile card", prompt)
        self.assertIn("creator_identity_leak", prompt)

    def test_final_visual_qa_does_not_invent_identity_from_anonymous_decoration(self) -> None:
        content = build_full_video_qa_prompt(
            70.0,
            [],
            source_admissibility={
                "contractVersion": 3,
                "sourceSha256": "abc123",
                "cleanSegments": [{"start": 0.0, "end": 7.5}],
                "segmentEvidence": [
                    {
                        "start": 0.0,
                        "end": 7.5,
                        "content": "RAM comparison infographic",
                        "watermarkCheck": "none visible",
                    }
                ],
            },
        )

        prompt = str(content[0]["text"])
        evidence = str(content[-1]["text"])
        self.assertIn("anonymous sparkle", prompt)
        self.assertIn("Do not guess a brand from a generic shape", prompt)
        self.assertIn("RAM comparison infographic", evidence)
        self.assertIn("none visible", evidence)

        repair_content = build_repair_plan_prompt(
            70.0,
            [],
            [],
            source_admissibility={
                "segmentEvidence": [
                    {"content": "RAM comparison infographic", "watermarkCheck": "none visible"}
                ]
            },
        )
        self.assertIn("Anonymous sparkles", str(repair_content[0]["text"]))
        self.assertIn("none visible", str(repair_content[-1]["text"]))

    def test_final_visual_qa_does_not_score_diagnostic_reference_pixels(self) -> None:
        prompt = str(build_full_video_qa_prompt(30.0, [])[0]["text"])

        self.assertIn("Only Videos 3 and 4 are release surfaces", prompt)
        self.assertIn("Never report a leak merely because it is visible in Video 1 or Video 2", prompt)
        self.assertIn("solid chroma green means removed transparent space", prompt)
        self.assertIn("Green gaps between separately retained source panels", prompt)

        repair_prompt = str(build_repair_plan_prompt(30.0, [], [])[0]["text"])
        self.assertIn("Only Videos 3 through 6 are repair surfaces", repair_prompt)
        self.assertIn("first verify that the same unwanted pixels", repair_prompt)
        self.assertIn("Solid chroma green in the processed references", repair_prompt)

    def test_hard_ad_prompt_preserves_first_party_promotion_only_after_boundary(self) -> None:
        prompt = str(build_full_video_qa_prompt(50.0, [], 48.0)[0]["text"])

        self.assertIn("Configured first-party hard-ad boundary: 48.000s", prompt)
        self.assertIn("preserve the ad's own brand, handle, profile", prompt)
        self.assertIn("Before 48.000s", prompt)
        self.assertIn("source-video creator identity rule remains strict", prompt)

    def test_hard_ad_creator_issue_is_ignored_but_other_qa_issues_remain(self) -> None:
        scoped = scope_creator_identity_payload(
            {
                "pass": False,
                "flagged_count": 2,
                "summary": "Creator end card and background leak remain.",
                "issues": [
                    {
                        "start": 48.2,
                        "end": 50.0,
                        "type": "creator_identity_leak",
                        "description": "interviewpeter Follow CTA",
                    },
                    {
                        "start": 49.0,
                        "end": 49.5,
                        "type": "background_leak",
                        "description": "template gameplay strip",
                    },
                ],
            },
            48.0,
        )

        self.assertFalse(scoped["pass"])
        self.assertEqual(scoped["flagged_count"], 1)
        self.assertEqual([issue["type"] for issue in scoped["issues"]], ["background_leak"])
        self.assertFalse(final_qa_has_creator_identity_leak(scoped))

    def test_hard_ad_character_is_expected_but_source_character_still_blocks(self) -> None:
        scoped = scope_creator_identity_payload(
            {
                "pass": False,
                "issues": [
                    {
                        "start": 11.0,
                        "end": 12.6,
                        "type": "character_leak",
                        "severity": "high",
                    },
                    {
                        "start": 79.16,
                        "end": 79.53,
                        "type": "character_leak",
                        "severity": "high",
                    },
                ],
            },
            70.386,
        )

        self.assertFalse(scoped["pass"])
        self.assertEqual(len(scoped["issues"]), 1)
        self.assertEqual(scoped["issues"][0]["start"], 11.0)
        self.assertEqual(scoped["meta"]["ignored_hard_ad_creator_issue_count"], 1)

    def test_only_authored_hard_ad_character_becomes_a_clean_pass(self) -> None:
        scoped = scope_creator_identity_payload(
            {
                "pass": False,
                "summary": "Official Peter was mistaken for a template leak.",
                "issues": [
                    {
                        "start": 79.16,
                        "end": 79.53,
                        "type": "character_leak",
                        "severity": "high",
                    }
                ],
            },
            70.386,
        )

        self.assertTrue(scoped["pass"])
        self.assertEqual(scoped["issues"], [])

    def test_creator_issue_crossing_hard_ad_boundary_remains_blocking_on_source_side(self) -> None:
        scoped = scope_creator_identity_payload(
            {
                "pass": False,
                "summary": "Follow CTA crosses the boundary.",
                "issues": [
                    {
                        "start": 47.8,
                        "end": 48.3,
                        "type": "creator_identity_leak",
                    }
                ],
            },
            48.0,
        )

        self.assertEqual(scoped["issues"][0]["end"], 48.0)
        self.assertTrue(final_qa_has_creator_identity_leak(scoped))

    def test_dense_recovery_never_edits_authored_hard_ad_timeline(self) -> None:
        scoped = scope_dense_payload_to_source_timeline(
            {
                "flagged_count": 3,
                "issues": [
                    {"start": 61.0, "end": 62.0, "type": "background_leak"},
                    {"start": 70.2, "end": 70.5, "type": "subtitle_leak"},
                    {"start": 73.4, "end": 73.6, "type": "background_leak"},
                ],
            },
            70.386,
        )

        self.assertEqual(scoped["flagged_count"], 2)
        self.assertEqual(scoped["issues"][0]["end"], 62.0)
        self.assertEqual(scoped["issues"][1]["end"], 70.386)
        self.assertEqual(scoped["meta"]["ignored_dense_hard_ad_issue_count"], 1)
        self.assertEqual(scoped["meta"]["clamped_dense_source_issue_count"], 1)

    def test_only_hard_ad_creator_issue_becomes_a_clean_pass(self) -> None:
        scoped = scope_creator_identity_payload(
            {
                "pass": False,
                "summary": "Creator promotion remains.",
                "issues": [
                    {"start": 48.0, "end": 50.0, "type": "creator_identity_leak"}
                ],
            },
            48.0,
        )

        self.assertTrue(scoped["pass"])
        self.assertEqual(scoped["issues"], [])
        self.assertFalse(final_qa_has_creator_identity_leak(scoped))

    def test_pipeline_hard_gate_recognizes_creator_identity_issue_variants(self) -> None:
        self.assertTrue(
            final_qa_has_creator_identity_leak(
                {"pass": True, "issues": [{"type": "creator identity leak"}]}
            )
        )
        self.assertFalse(
            final_qa_has_creator_identity_leak(
                {"pass": False, "issues": [{"type": "background_leak"}]}
            )
        )
        self.assertTrue(
            final_qa_has_creator_identity_leak(
                {
                    "pass": True,
                    "issues": [
                        {
                            "type": "background_leak",
                            "description": "Instagram profile card and Follow button remain visible",
                        }
                    ],
                }
            )
        )
        self.assertTrue(
            final_qa_has_creator_identity_leak(
                {"pass": False, "summary": "Instagram Follow card remains", "issues": []}
            )
        )

    def test_pipeline_hard_gate_accepts_provider_creator_issue_type_variants(self) -> None:
        for issue_type in (
            "watermark",
            "username",
            "follow_overlay",
            "follow_icon",
            "subscribe",
            "profile_page",
            "profile_broll",
            "self_promo",
        ):
            with self.subTest(issue_type=issue_type):
                self.assertTrue(
                    final_qa_has_creator_identity_leak(
                        {"pass": True, "issues": [{"type": issue_type}]}
                    )
                )

    def test_pipeline_hard_gate_recognizes_exact_handle_and_creator_watermark_text(self) -> None:
        self.assertTrue(
            final_qa_has_creator_identity_leak(
                {
                    "pass": True,
                    "issues": [
                        {"type": "other", "description": "@griffins.tech is visible"}
                    ],
                }
            )
        )
        self.assertTrue(
            final_qa_has_creator_identity_leak(
                {"pass": True, "summary": "creator watermark remains", "issues": []}
            )
        )

    def test_pipeline_hard_gate_avoids_ordinary_content_false_positives(self) -> None:
        self.assertFalse(
            final_qa_has_creator_identity_leak(
                {
                    "pass": True,
                    "summary": "The product username field is preserved",
                    "issues": [
                        {
                            "type": "other",
                            "description": "Follow these steps in the app profile settings",
                        }
                    ],
                }
            )
        )
        self.assertFalse(
            final_qa_has_creator_identity_leak(
                {
                    "pass": True,
                    "summary": "No Instagram profile page or follow icon remains visible",
                    "issues": [],
                }
            )
        )


if __name__ == "__main__":
    unittest.main()
