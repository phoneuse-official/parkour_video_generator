from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[3]
VENDOR_ROOT = REPO_ROOT / "vendor" / "proven-video"
sys.path.insert(0, str(VENDOR_ROOT))

import run_v1_precise_pipeline as precise_v1  # noqa: E402


class V1PreciseGateTests(unittest.TestCase):
    def test_dense_keep_step_defaults_to_balanced(self) -> None:
        self.assertEqual(precise_v1.effective_dense_keep_step(None, "balanced"), 0.75)
        self.assertEqual(precise_v1.effective_dense_keep_step(None, "fast"), 1.25)
        self.assertEqual(precise_v1.effective_dense_keep_step(None, "strict"), 0.25)
        self.assertEqual(precise_v1.effective_dense_keep_step(0.25, "balanced"), 0.25)
        self.assertEqual(precise_v1.effective_dense_keep_step(3.0, "balanced"), 1.5)
        self.assertEqual(precise_v1.dense_keep_sample_budget("balanced"), 96)
        self.assertEqual(precise_v1.dense_keep_sample_budget("fast"), 64)
        self.assertEqual(precise_v1.dense_keep_sample_budget("strict"), 0)

    def test_new_hard_ad_scope_invalidates_old_cached_plans_once(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            run_dir = Path(tmp_dir)
            stem = "source"
            stale_plan = run_dir / f"{stem}_full_video_plan_v5_repaired.json"
            stale_plan.write_text("{}", encoding="utf-8")
            stale_dense = run_dir / "dense_keep_v5"
            stale_dense.mkdir()
            (stale_dense / "issues.json").write_text("{}", encoding="utf-8")

            precise_v1.ensure_hard_ad_scope_cache_version(run_dir, stem, 48.0)

            self.assertFalse(stale_plan.exists())
            self.assertFalse(stale_dense.exists())
            marker = run_dir / ".hard_ad_qa_scope.json"
            self.assertTrue(marker.exists())

            current_plan = run_dir / f"{stem}_full_video_plan_v5_repaired.json"
            current_plan.write_text("{}", encoding="utf-8")
            precise_v1.ensure_hard_ad_scope_cache_version(run_dir, stem, 48.0)
            self.assertTrue(current_plan.exists())

    def test_fallback_gate_blocks_when_dense_audit_flags_issues(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            negative_profile = Path(tmp_dir) / "negative_profile.json"
            negative_profile.write_text(
                json.dumps({"fallback_reason": "negative_profile_llm_disabled", "template_match_fallback": True}),
                encoding="utf-8",
            )

            gate = precise_v1.constrain_release_gate(
                {"release_ready": True, "reason": "fallback pass"},
                qa_payload={"pass": True, "fallback": True, "issues": []},
                negative_profile_path=negative_profile,
                dense_payload={"flagged_count": 1, "issues": [{"type": "background_leak"}]},
                selected_version="v4",
            )

            self.assertFalse(gate["release_ready"])
            self.assertTrue(gate["fallback_blocked"])
            self.assertTrue(gate["dense_keep_blocked"])

    def test_fallback_gate_allows_clean_dense_audit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            negative_profile = Path(tmp_dir) / "negative_profile.json"
            negative_profile.write_text(
                json.dumps({"fallback_reason": "negative_profile_llm_disabled", "template_match_fallback": True}),
                encoding="utf-8",
            )

            gate = precise_v1.constrain_release_gate(
                {"release_ready": True, "reason": "fallback pass"},
                qa_payload={"pass": True, "fallback": True, "issues": []},
                negative_profile_path=negative_profile,
                dense_payload={"flagged_count": 0, "issues": []},
                selected_version="v4",
            )

            self.assertTrue(gate["release_ready"])
            self.assertFalse(gate["fallback_blocked"])
            self.assertTrue(gate["dense_audit_passed"])

    def test_forced_delivery_never_overrides_creator_identity_leak(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            video = Path(tmp_dir) / "video.mp4"
            plan = Path(tmp_dir) / "plan.json"
            video.write_bytes(b"video")
            plan.write_text("{}", encoding="utf-8")

            gate = precise_v1.forced_delivery_gate(
                {
                    "pass": False,
                    "summary": "Creator profile remains",
                    "issues": [{"type": "creator_identity_leak", "severity": "high"}],
                },
                video=video,
                plan=plan,
            )

            self.assertFalse(gate["release_ready"])
            self.assertFalse(gate["forced_delivery"])
            self.assertTrue(gate["creator_identity_blocked"])

    def test_constrained_gate_blocks_creator_identity_even_with_real_qa_pass(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            negative_profile = Path(tmp_dir) / "negative_profile.json"
            negative_profile.write_text("{}", encoding="utf-8")
            gate = precise_v1.constrain_release_gate(
                {"release_ready": True, "reason": "inconsistent pass"},
                qa_payload={
                    "pass": True,
                    "issues": [{"type": "creator-identity-leak"}],
                },
                negative_profile_path=negative_profile,
                dense_payload={"flagged_count": 0, "issues": []},
                selected_version="v4",
            )

            self.assertFalse(gate["release_ready"])
            self.assertTrue(gate["creator_identity_blocked"])

    def test_dense_creator_identity_leak_blocks_even_when_final_qa_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            negative_profile = Path(tmp_dir) / "negative_profile.json"
            negative_profile.write_text("{}", encoding="utf-8")
            gate = precise_v1.constrain_release_gate(
                {"release_ready": True, "reason": "final QA passed"},
                qa_payload={"pass": True, "issues": []},
                negative_profile_path=negative_profile,
                dense_payload={
                    "flagged_count": 1,
                    "issues": [
                        {
                            "type": "background_leak",
                            "description": "Source creator profile and Follow button remain visible.",
                        }
                    ],
                },
                selected_version="v4",
            )

            self.assertFalse(gate["release_ready"])
            self.assertTrue(gate["creator_identity_blocked"])

    def test_forced_delivery_blocks_instagram_follow_summary_without_typed_issues(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            video = Path(tmp_dir) / "video.mp4"
            plan = Path(tmp_dir) / "plan.json"
            video.write_bytes(b"video")
            plan.write_text("{}", encoding="utf-8")
            gate = precise_v1.forced_delivery_gate(
                {
                    "pass": False,
                    "summary": "Instagram profile card and Follow button remain visible.",
                    "issues": [],
                },
                video=video,
                plan=plan,
            )

            self.assertFalse(gate["release_ready"])
            self.assertTrue(gate["creator_identity_blocked"])

    def test_vendor_gate_uses_shared_creator_visual_signal_policy(self) -> None:
        for issue_type in ("watermark", "follow_overlay", "follow_icon", "profile_broll"):
            with self.subTest(issue_type=issue_type):
                self.assertTrue(
                    precise_v1.qa_has_creator_identity_leak(
                        {"pass": True, "issues": [{"type": issue_type}]}
                    )
                )

        for payload in (
            {
                "pass": True,
                "issues": [
                    {"type": "other", "description": "@griffins.tech is visible"}
                ],
            },
            {"pass": True, "summary": "creator watermark remains", "issues": []},
        ):
            with self.subTest(payload=payload):
                self.assertTrue(precise_v1.qa_has_creator_identity_leak(payload))

        self.assertFalse(
            precise_v1.qa_has_creator_identity_leak(
                {
                    "pass": True,
                    "summary": "The product username field is preserved",
                    "issues": [],
                }
            )
        )


if __name__ == "__main__":
    unittest.main()
