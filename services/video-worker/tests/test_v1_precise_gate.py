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


if __name__ == "__main__":
    unittest.main()
