from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.extraction_policy import must_cut_policy_block  # noqa: E402
from run_full_video_final_qa import build_full_video_qa_prompt  # noqa: E402
from app.pipeline import final_qa_has_creator_identity_leak  # noqa: E402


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
