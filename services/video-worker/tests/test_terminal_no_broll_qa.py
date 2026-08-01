from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.broll_recovery import (  # noqa: E402
    finalize_safe_fallback_post_qa,
    terminal_delivery_permitted,
)
from app.terminal_no_broll_qa import (  # noqa: E402
    TERMINAL_NO_BROLL_QA_CONTRACT_VERSION,
    scope_terminal_no_broll_payload,
    terminal_no_broll_cache_is_current,
)
from run_full_video_final_qa import (  # noqa: E402
    build_terminal_no_broll_qa_prompt,
    provider_fallback_payload,
)


class TerminalNoBrollQaContractTests(unittest.TestCase):
    HARD_AD_START = 22.566
    DURATION = 31.7

    def test_prompt_uses_terminal_contract_instead_of_extraction_fidelity(self) -> None:
        prompt = str(
            build_terminal_no_broll_qa_prompt(
                self.DURATION,
                [{"start": 0.0, "end": self.HARD_AD_START, "action": "full_green"}],
                self.HARD_AD_START,
            )[0]["text"]
        )

        self.assertIn("intentionally NOT an extraction-fidelity review", prompt)
        self.assertIn("must be solid chroma green", prompt)
        self.assertIn("do not report missing_material", prompt)
        self.assertIn("complete configured hard ad full-frame", prompt)
        self.assertIn("must not be reported as background/subtitle/character", prompt)

    def test_production_old_ruler_findings_reconcile_to_a_clean_terminal_pass(self) -> None:
        # Exact failure shape from the job_739be41c E2E: the old reviewer calls
        # deliberate omission "missing material" and official ad content a
        # "background leak".
        scoped = scope_terminal_no_broll_payload(
            {
                "pass": False,
                "summary": (
                    "The draft completely failed. It incorrectly deleted all genuine "
                    "source material in the first 20 seconds using full_green, and then "
                    "incorrectly kept the full frame during the hard ad, causing massive "
                    "leaks of Minecraft background, subtitles, and cartoon characters."
                ),
                "issues": [
                    {
                        "start": 8.2,
                        "end": 20.0,
                        "severity": "high",
                        "type": "missing_material",
                        "description": (
                            "The draft applied full_green, completely deleting the actual "
                            "source material (the Windows search menu and command prompt)."
                        ),
                    },
                    {
                        "start": self.HARD_AD_START,
                        "end": self.DURATION,
                        "severity": "high",
                        "type": "background_leak",
                        "description": (
                            "The hard ad was kept full-frame, heavily leaking Minecraft "
                            "gameplay, template subtitles, and cartoon characters."
                        ),
                    },
                ],
            },
            self.HARD_AD_START,
        )
        self.assertEqual([issue["type"] for issue in scoped["issues"]], ["missing_material"])

        plan = {
            "segments": [
                {
                    "start": 0.0,
                    "end": self.HARD_AD_START,
                    "action": "full_green",
                    "safe_fallback": "terminal_omit",
                },
                {
                    "start": self.HARD_AD_START,
                    "end": self.DURATION,
                    "action": "keep_regions",
                    "regions_keyframes": [],
                },
            ]
        }
        reconciled = finalize_safe_fallback_post_qa(
            {"pass": False, "issues": [], "safe_fallback": {"events": []}},
            scoped,
            plan_payload=plan,
            protected_start_sec=self.HARD_AD_START,
        )

        self.assertTrue(reconciled["pass"])
        self.assertEqual(reconciled["issues"], [])
        self.assertTrue(terminal_delivery_permitted(reconciled, None))

    def test_real_pre_ad_residue_and_hard_ad_failure_still_block(self) -> None:
        for issue in (
            {
                "start": 5.0,
                "end": 5.5,
                "type": "terminal_residue",
                "description": "A source panel remains outside the hard ad.",
            },
            {
                "start": self.HARD_AD_START,
                "end": self.DURATION,
                "type": "hard_ad_missing",
                "description": "The configured hard ad is greened out.",
            },
        ):
            with self.subTest(issue_type=issue["type"]):
                scoped = scope_terminal_no_broll_payload(
                    {"pass": False, "issues": [issue]}, self.HARD_AD_START
                )
                self.assertEqual(len(scoped["issues"]), 1)
                self.assertFalse(terminal_delivery_permitted(scoped, None))

    def test_leak_crossing_the_boundary_keeps_its_pre_ad_part(self) -> None:
        scoped = scope_terminal_no_broll_payload(
            {
                "pass": False,
                "issues": [
                    {
                        "start": 22.2,
                        "end": 22.9,
                        "type": "character_leak",
                    }
                ],
            },
            self.HARD_AD_START,
        )

        self.assertEqual(scoped["issues"][0]["end"], self.HARD_AD_START)
        self.assertEqual(
            scoped["meta"]["clamped_terminal_hard_ad_issue_count"], 1
        )

    def test_old_cached_review_is_invalidated_by_contract_version(self) -> None:
        self.assertFalse(
            terminal_no_broll_cache_is_current({"pass": False, "issues": []})
        )
        self.assertTrue(
            terminal_no_broll_cache_is_current(
                {
                    "meta": {
                        "terminal_no_broll_qa_contract_version": (
                            TERMINAL_NO_BROLL_QA_CONTRACT_VERSION
                        )
                    }
                }
            )
        )

    def test_terminal_provider_fallback_is_explicitly_blocking(self) -> None:
        payload = provider_fallback_payload(
            "terminal-no-broll-qa", RuntimeError("provider unavailable")
        )

        self.assertFalse(payload["pass"])
        self.assertTrue(payload["fallback"])
        self.assertEqual(payload["issues"][0]["type"], "qa_timeout_risky_fallback")


if __name__ == "__main__":
    unittest.main()
