"""Regressions for the last rung of the B-roll escape ladder.

2026-08-01 production evidence: 7 remix masters started, 5 failed. Four of them
(job_739be41c representative) spent the bounded safe-fallback budget with
blocking B-roll issues still standing and died, because
``terminal_no_broll_delivery`` only ever fired when the plan already retained
no B-roll — budget exhaustion could not reach it. A fifth (job_da2f1a38) DID
reach it and still refused to ship, because two downstream consumers recomputed
the block and vetoed the flag.

The operator's rule is "去掉 broll 也要交付主体视频": when repair runs out of
moves, strip every B-roll unit and deliver the main video. Fatal classes ship
someone else's face or the wrong content and no amount of stripping fixes that,
so they keep their hard block.
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = WORKER_ROOT.parents[1]
VENDOR_ROOT = REPO_ROOT / "vendor" / "proven-video"
sys.path.insert(0, str(WORKER_ROOT))
sys.path.insert(0, str(VENDOR_ROOT))

from app.broll_recovery import (  # noqa: E402
    MAX_SAFE_FALLBACK_SPANS,
    build_no_broll_plan,
    finalize_safe_fallback_post_qa,
    safe_fallback_plan_has_broll,
    terminal_delivery_permitted,
)
from app.extraction_release_policy import (  # noqa: E402
    FATAL_BROLL_ISSUE_TYPES,
    TERMINAL_UNWAIVABLE_ISSUE_TYPES,
)
from app import pipeline  # noqa: E402

import run_v1_precise_pipeline as precise_v1  # noqa: E402


def keep_frame(time_sec: float) -> dict[str, object]:
    return {
        "time_sec": time_sec,
        "action": "keep_regions",
        "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.4, "h": 0.4}],
    }


def exhausted_v6_plan() -> dict[str, object]:
    """A v6 safe-fallback plan that still paints B-roll (job_739be41c shape)."""

    return {
        "frames": [
            keep_frame(0.0),
            {
                "time_sec": 4.0,
                "action": "full_green",
                "regions_norm": [],
                "bbox_norm": None,
                "safe_fallback": "omit",
            },
            keep_frame(8.0),
            {"time_sec": 12.0, "action": "full_green", "regions_norm": []},
        ]
    }


def residual_non_fatal_qa() -> dict[str, object]:
    """The v6 post-render re-audit findings that budget exhaustion left behind."""

    return {
        "pass": False,
        "overall_score": 61,
        "summary": "Source background remains around two panels.",
        "issues": [
            {"type": "background_leak", "severity": "high", "start": 1.0, "end": 1.4},
            {"type": "background_leak", "severity": "medium", "start": 9.2, "end": 9.6},
            {"type": "missing_material", "severity": "high", "start": 4.0, "end": 6.0},
            {"type": "undertrimmed", "severity": "medium", "start": 10.0, "end": 10.4},
        ],
    }


def run_terminal_gate_chain(
    tmp: Path,
    *,
    v6_plan: dict[str, object],
    residual_qa: dict[str, object],
    prior_gate: dict[str, object],
) -> tuple[dict[str, object], dict[str, object], int]:
    """Replay the v7 rung's gate chain exactly as the orchestrator runs it."""

    video = tmp / "v7.mp4"
    video.write_bytes(b"video")
    negative_profile = tmp / "negative_profile.json"
    negative_profile.write_text("{}", encoding="utf-8")

    no_broll_plan, stripped = build_no_broll_plan(v6_plan)
    plan_path = tmp / "v7-plan.json"
    plan_path.write_text(json.dumps(no_broll_plan), encoding="utf-8")

    permitted = terminal_delivery_permitted(residual_qa, None)
    if not permitted or stripped <= 0:
        gate = precise_v1.constrain_release_gate(
            prior_gate,
            qa_payload=residual_qa,
            negative_profile_path=negative_profile,
            dense_payload={"flagged_count": 0, "issues": []},
            selected_version="v6_safe_fallback",
        )
        return gate, no_broll_plan, stripped

    reconciled = finalize_safe_fallback_post_qa(
        {
            "pass": False,
            "summary": str(prior_gate.get("reason") or ""),
            "issues": list(residual_qa.get("issues") or []),
            "safe_fallback": dict(no_broll_plan.get("safe_fallback") or {}),
        },
        residual_qa,
        plan_payload=no_broll_plan,
    )
    gate = {
        **prior_gate,
        "release_ready": True,
        "forced_delivery": False,
        "terminal_no_broll_delivery": True,
        "terminal_no_broll_stripped_units": stripped,
        "recovery_budget_exhausted": True,
        "warning": str(prior_gate.get("reason") or ""),
    }
    gate = precise_v1.constrain_release_gate(
        gate,
        qa_payload=reconciled,
        negative_profile_path=negative_profile,
        dense_payload={
            "flagged_count": len(precise_v1.blocking_broll_issues(reconciled)),
            "issues": precise_v1.blocking_broll_issues(reconciled),
        },
        selected_version="v7_terminal_no_broll",
    )
    return gate, no_broll_plan, stripped


class BuildNoBrollPlanTests(unittest.TestCase):
    def test_frames_plan_is_stripped_and_predicate_agrees(self) -> None:
        plan, stripped = build_no_broll_plan(exhausted_v6_plan())

        self.assertEqual(stripped, 2)
        self.assertFalse(safe_fallback_plan_has_broll(plan))
        for frame in plan["frames"]:
            self.assertEqual(frame["action"], "full_green")
            self.assertEqual(frame["regions_norm"], [])
            self.assertIsNone(frame["bbox_norm"])
        # The terminal boundary row must survive: dropping it would make the
        # has-B-roll predicate misread the result.
        self.assertEqual(len(plan["frames"]), 4)
        self.assertTrue(plan["safe_fallback"]["terminal_strip_all"])

    def test_segments_plan_is_stripped(self) -> None:
        plan, stripped = build_no_broll_plan(
            {
                "segments": [
                    {
                        "start": 0.0,
                        "end": 5.0,
                        "action": "keep_regions",
                        "regions_keyframes": [
                            {"t": 0.0, "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.3}]}
                        ],
                    },
                    {"start": 5.0, "end": 9.0, "action": "full_green", "safe_fallback": "omit"},
                ]
            }
        )

        self.assertEqual(stripped, 1)
        self.assertFalse(safe_fallback_plan_has_broll(plan))
        self.assertEqual(plan["segments"][0]["regions_keyframes"], [])

    def test_already_empty_plan_reports_nothing_to_strip(self) -> None:
        plan, stripped = build_no_broll_plan(
            {"segments": [{"start": 0.0, "end": 30.0, "action": "full_green", "safe_fallback": "omit"}]}
        )

        self.assertEqual(stripped, 0)
        self.assertFalse(safe_fallback_plan_has_broll(plan))

    def test_source_payload_is_not_mutated(self) -> None:
        original = exhausted_v6_plan()
        build_no_broll_plan(original)

        self.assertTrue(safe_fallback_plan_has_broll(original))


class TerminalDeliveryPermissionTests(unittest.TestCase):
    def test_every_fatal_class_refuses_the_rung(self) -> None:
        # Pinned against the policy set so widening FATAL_BROLL_ISSUE_TYPES
        # cannot silently start shipping a class this rung cannot fix.
        self.assertEqual(
            set(FATAL_BROLL_ISSUE_TYPES),
            {"creator_identity_leak", "qa_timeout_risky_fallback", "wrong_region"},
        )
        for issue_type in FATAL_BROLL_ISSUE_TYPES:
            with self.subTest(issue_type=issue_type):
                self.assertFalse(
                    terminal_delivery_permitted(
                        {"issues": [{"type": issue_type, "severity": "high"}]},
                        None,
                    )
                )

    def test_dense_payload_fatal_also_refuses(self) -> None:
        self.assertFalse(
            terminal_delivery_permitted(
                {"issues": [{"type": "background_leak"}]},
                {"issues": [{"type": "wrong_region", "severity": "high"}]},
            )
        )

    def test_untyped_creator_identity_signal_refuses(self) -> None:
        self.assertFalse(
            terminal_delivery_permitted(
                {"summary": "Instagram profile card and Follow button remain visible.", "issues": []},
                None,
            )
        )

    def test_non_fatal_blockers_are_permitted(self) -> None:
        self.assertTrue(terminal_delivery_permitted(residual_non_fatal_qa(), None))

    def test_base_video_leaks_refuse_the_rung(self) -> None:
        # A caption or a person still flagged AFTER every region is stripped is
        # baked into the base video, so the strip provably did not clear it.
        # Shipping would deliver the source's captions or a stranger on screen.
        self.assertEqual(
            set(TERMINAL_UNWAIVABLE_ISSUE_TYPES), {"subtitle_leak", "character_leak"}
        )
        for issue_type in TERMINAL_UNWAIVABLE_ISSUE_TYPES:
            with self.subTest(issue_type=issue_type, payload="qa"):
                self.assertFalse(
                    terminal_delivery_permitted(
                        {"issues": [{"type": issue_type, "severity": "high"}]},
                        None,
                    )
                )
            with self.subTest(issue_type=issue_type, payload="dense"):
                self.assertFalse(
                    terminal_delivery_permitted(
                        {"issues": [{"type": "background_leak"}]},
                        {"issues": [{"type": issue_type, "severity": "medium"}]},
                    )
                )

    def test_base_video_leak_beside_recoverable_blockers_still_refuses(self) -> None:
        payload = residual_non_fatal_qa()
        issues = list(payload["issues"])  # type: ignore[arg-type]
        issues.append({"type": "subtitle_leak", "severity": "medium", "start": 2.0, "end": 2.4})
        payload["issues"] = issues
        self.assertFalse(terminal_delivery_permitted(payload, None))


class TerminalRungEntryTests(unittest.TestCase):
    """The rung must be reachable from budget exhaustion, and only then."""

    def test_budget_exhaustion_reaches_the_rung(self) -> None:
        entered, reason = precise_v1.terminal_rung_entry_decision(
            gate_result={
                "release_ready": False,
                "recovery_budget_exhausted": True,
                "safe_fallback_count": MAX_SAFE_FALLBACK_SPANS,
            },
            fatal_recovery_blocked=False,
            qa_payload=residual_non_fatal_qa(),
            dense_payload={},
        )

        self.assertTrue(entered)
        self.assertEqual(reason, "")

    def test_surviving_blockers_reach_the_rung_without_an_exhaustion_flag(self) -> None:
        entered, _reason = precise_v1.terminal_rung_entry_decision(
            gate_result={"release_ready": False},
            fatal_recovery_blocked=False,
            qa_payload=residual_non_fatal_qa(),
            dense_payload={},
        )

        self.assertTrue(entered)

    def test_fatal_recovery_block_never_reaches_the_rung(self) -> None:
        entered, reason = precise_v1.terminal_rung_entry_decision(
            gate_result={"release_ready": False, "recovery_budget_exhausted": True},
            fatal_recovery_blocked=True,
            qa_payload=residual_non_fatal_qa(),
            dense_payload={},
        )

        self.assertFalse(entered)
        self.assertIn("fatal", reason.lower())

    def test_fatal_residual_issue_refuses_the_rung(self) -> None:
        entered, reason = precise_v1.terminal_rung_entry_decision(
            gate_result={"release_ready": False, "recovery_budget_exhausted": True},
            fatal_recovery_blocked=False,
            qa_payload={"pass": False, "issues": [{"type": "wrong_region", "severity": "high"}]},
            dense_payload={},
        )

        self.assertFalse(entered)
        self.assertIn("fatal", reason.lower())

    def test_fatal_dense_issue_refuses_the_rung(self) -> None:
        entered, _reason = precise_v1.terminal_rung_entry_decision(
            gate_result={"release_ready": False, "recovery_budget_exhausted": True},
            fatal_recovery_blocked=False,
            qa_payload={"pass": False, "issues": [{"type": "background_leak"}]},
            dense_payload={"issues": [{"type": "creator_identity_leak", "severity": "critical"}]},
        )

        self.assertFalse(entered)

    def test_releasable_gate_never_enters_the_rung(self) -> None:
        entered, reason = precise_v1.terminal_rung_entry_decision(
            gate_result={"release_ready": True},
            fatal_recovery_blocked=False,
            qa_payload={"pass": True, "issues": []},
            dense_payload={},
        )

        self.assertFalse(entered)
        self.assertEqual(reason, "")

    def test_clean_but_unreleasable_gate_does_not_strip_broll(self) -> None:
        """No blockers and no exhaustion means something else is wrong — leave B-roll alone."""

        entered, _reason = precise_v1.terminal_rung_entry_decision(
            gate_result={"release_ready": False, "reason": "negative profile fallback"},
            fatal_recovery_blocked=False,
            qa_payload={"pass": False, "issues": []},
            dense_payload={},
        )

        self.assertFalse(entered)


class TerminalRungGateTests(unittest.TestCase):
    def test_budget_exhausted_with_non_fatal_blockers_ships_without_broll(self) -> None:
        """job_739be41c: 12 spans spent, budget exhausted, 4 residual non-fatal."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            gate, delivered_plan, stripped = run_terminal_gate_chain(
                Path(tmp_dir),
                v6_plan=exhausted_v6_plan(),
                residual_qa=residual_non_fatal_qa(),
                prior_gate={
                    "release_ready": False,
                    "reason": "B-roll extraction QA blocked release: background_leak.",
                    "safe_fallback_applied": True,
                    "safe_fallback_count": MAX_SAFE_FALLBACK_SPANS,
                    "recovery_budget_exhausted": True,
                    "terminal_no_broll_delivery": False,
                    "broll_quality_blocked": True,
                    "blocking_broll_issue_count": 4,
                },
            )

            self.assertTrue(gate["release_ready"])
            self.assertTrue(gate["terminal_no_broll_delivery"])
            self.assertFalse(gate["forced_delivery"])
            self.assertEqual(gate["terminal_no_broll_stripped_units"], stripped)
            self.assertGreater(stripped, 0)
            # The delivered plan must contain zero B-roll — that is the whole
            # claim this rung is allowed to make.
            self.assertFalse(safe_fallback_plan_has_broll(delivered_plan))
            self.assertIn("Terminal no-B-roll delivery", gate["reason"])

    def test_budget_exhausted_with_fatal_issue_stays_hard_blocked(self) -> None:
        """job_7b036c0f: a creator_identity_leak must survive the whole ladder."""

        fatal_qa = {
            "pass": False,
            "summary": "Source creator profile remains.",
            "issues": [
                {"type": "background_leak", "severity": "high", "start": 1.0, "end": 1.4},
                {"type": "creator_identity_leak", "severity": "critical", "start": 2.0, "end": 2.5},
            ],
        }
        with tempfile.TemporaryDirectory() as tmp_dir:
            gate, _plan, _stripped = run_terminal_gate_chain(
                Path(tmp_dir),
                v6_plan=exhausted_v6_plan(),
                residual_qa=fatal_qa,
                prior_gate={
                    "release_ready": False,
                    "reason": "B-roll extraction QA blocked release.",
                    "recovery_budget_exhausted": True,
                    "broll_quality_blocked": True,
                },
            )

            self.assertFalse(gate["release_ready"])
            self.assertTrue(gate["creator_identity_blocked"])
            self.assertFalse(gate.get("forced_delivery"))

    def test_wrong_region_is_not_survivable_even_if_the_flag_is_stamped(self) -> None:
        """Defense in depth: the gate re-checks fatality, it does not trust the flag."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            negative_profile = Path(tmp_dir) / "negative_profile.json"
            negative_profile.write_text("{}", encoding="utf-8")

            gate = precise_v1.constrain_release_gate(
                {
                    "release_ready": True,
                    "reason": "terminal delivery",
                    "terminal_no_broll_delivery": True,
                    "recovery_budget_exhausted": True,
                },
                qa_payload={
                    "pass": False,
                    "issues": [{"type": "wrong_region", "severity": "high"}],
                },
                negative_profile_path=negative_profile,
                dense_payload={"flagged_count": 0, "issues": []},
                selected_version="v7_terminal_no_broll",
            )

            self.assertFalse(gate["release_ready"])
            self.assertFalse(gate["terminal_no_broll_delivery"])
            self.assertTrue(gate["broll_quality_blocked"])

    def test_already_terminal_v6_delivery_is_no_longer_vetoed(self) -> None:
        """job_da2f1a38: the flag was already true and the gate ignored it."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            negative_profile = Path(tmp_dir) / "negative_profile.json"
            negative_profile.write_text("{}", encoding="utf-8")
            plan_payload = {
                "segments": [
                    {"start": 0.0, "end": 32.98, "action": "full_green", "safe_fallback": "omit"}
                ]
            }
            reconciled = finalize_safe_fallback_post_qa(
                {"pass": True, "issues": [], "safe_fallback": {"events": []}},
                {
                    "pass": False,
                    "summary": "B-roll material is absent.",
                    "issues": [
                        {"type": "missing_material", "severity": "high", "start": 40.0, "end": 41.0},
                        {"type": "missing_material", "severity": "high", "start": 44.0, "end": 45.0},
                    ],
                },
                plan_payload=plan_payload,
            )
            # Reproduce the production shape: residual blockers outside the
            # reconciled omit window, with the terminal flag already set.
            self.assertTrue(reconciled["safe_fallback"]["terminal_no_broll_delivery"])
            self.assertEqual(len(precise_v1.blocking_broll_issues(reconciled)), 2)

            gate = precise_v1.constrain_release_gate(
                {
                    "release_ready": True,
                    "reason": "Repair budget exhausted; shipping without B-roll.",
                    "forced_delivery": False,
                    "terminal_no_broll_delivery": True,
                    "recovery_budget_exhausted": True,
                    "safe_fallback_count": MAX_SAFE_FALLBACK_SPANS,
                },
                qa_payload=reconciled,
                negative_profile_path=negative_profile,
                dense_payload={"flagged_count": 2, "issues": precise_v1.blocking_broll_issues(reconciled)},
                selected_version="v6_safe_fallback",
            )

            self.assertTrue(gate["release_ready"])
            self.assertTrue(gate["terminal_no_broll_delivery"])
            self.assertFalse(gate["forced_delivery"])
            # Still reported honestly, just no longer a veto.
            self.assertTrue(gate["broll_quality_blocked"])

    def test_terminal_flag_does_not_rescue_a_gate_that_never_promoted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            negative_profile = Path(tmp_dir) / "negative_profile.json"
            negative_profile.write_text("{}", encoding="utf-8")

            gate = precise_v1.constrain_release_gate(
                {
                    "release_ready": False,
                    "reason": "B-roll extraction QA blocked release.",
                    "terminal_no_broll_delivery": True,
                },
                qa_payload={"pass": False, "issues": [{"type": "background_leak"}]},
                negative_profile_path=negative_profile,
                dense_payload={"flagged_count": 0, "issues": []},
                selected_version="v6_safe_fallback",
            )

            self.assertFalse(gate["release_ready"])

    def test_forced_delivery_is_never_used_for_extraction_dirt(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            video = Path(tmp_dir) / "video.mp4"
            plan = Path(tmp_dir) / "plan.json"
            video.write_bytes(b"video")
            plan.write_text("{}", encoding="utf-8")

            gate = precise_v1.forced_delivery_gate(
                residual_non_fatal_qa(),
                video=video,
                plan=plan,
            )

            self.assertFalse(gate["release_ready"])
            self.assertFalse(gate["forced_delivery"])
            self.assertTrue(gate["broll_quality_blocked"])


class WorkerReleaseDecisionTests(unittest.TestCase):
    """A4: the worker honors the orchestrator's verdict instead of re-deciding."""

    def test_terminal_delivery_is_not_re_blocked_by_the_worker(self) -> None:
        decision = pipeline.resolve_extraction_release_decision(
            {
                "release_ready": True,
                "terminal_no_broll_delivery": True,
                "broll_quality_blocked": True,
                "blocking_broll_issue_count": 4,
            },
            residual_non_fatal_qa(),
        )

        self.assertTrue(decision["terminal_no_broll"])
        self.assertFalse(decision["broll_quality_blocked"])
        self.assertFalse(decision["creator_identity_blocked"])
        self.assertEqual(len(decision["blocking_issues"]), 4)

    def test_worker_still_blocks_a_fatal_class_under_the_terminal_flag(self) -> None:
        decision = pipeline.resolve_extraction_release_decision(
            {"release_ready": True, "terminal_no_broll_delivery": True},
            {
                "pass": False,
                "issues": [{"type": "wrong_region", "severity": "high"}],
            },
        )

        self.assertFalse(decision["terminal_no_broll"])
        self.assertTrue(decision["broll_quality_blocked"])
        self.assertEqual(len(decision["fatal_issues"]), 1)

    def test_worker_still_blocks_creator_identity_under_the_terminal_flag(self) -> None:
        decision = pipeline.resolve_extraction_release_decision(
            {"release_ready": True, "terminal_no_broll_delivery": True},
            {
                "pass": False,
                "summary": "Source creator watermark remains.",
                "issues": [{"type": "background_leak"}],
            },
        )

        self.assertFalse(decision["terminal_no_broll"])
        self.assertTrue(decision["creator_identity_blocked"])
        self.assertTrue(decision["broll_quality_blocked"])

    def test_non_terminal_dirt_still_blocks(self) -> None:
        decision = pipeline.resolve_extraction_release_decision(
            {"release_ready": False},
            residual_non_fatal_qa(),
        )

        self.assertFalse(decision["terminal_no_broll"])
        self.assertTrue(decision["broll_quality_blocked"])

    def test_compatibility_shim_never_forces_a_terminal_delivery(self) -> None:
        gate = pipeline.apply_non_extraction_release_compatibility(
            {"release_ready": False, "reason": "blocked"},
            "repair budget exhausted",
            broll_quality_blocked=False,
            creator_identity_blocked=False,
            terminal_no_broll=True,
        )

        self.assertTrue(gate["release_ready"])
        self.assertTrue(gate["terminal_no_broll_delivery"])
        self.assertNotIn("forced_delivery", gate)
        self.assertNotIn("legacy_quality_warning", gate)

    def test_compatibility_shim_still_refuses_creator_identity(self) -> None:
        gate = pipeline.apply_non_extraction_release_compatibility(
            {"release_ready": False, "reason": "blocked"},
            "warning",
            broll_quality_blocked=False,
            creator_identity_blocked=True,
            terminal_no_broll=True,
        )

        self.assertFalse(gate["release_ready"])


if __name__ == "__main__":
    unittest.main()
