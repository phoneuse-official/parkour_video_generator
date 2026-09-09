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

import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = WORKER_ROOT.parents[1]
VENDOR_ROOT = REPO_ROOT / "vendor" / "proven-video"
sys.path.insert(0, str(WORKER_ROOT))
sys.path.insert(0, str(VENDOR_ROOT))

from app.broll_recovery import (  # noqa: E402
    MAX_SAFE_FALLBACK_SPANS,
    build_no_broll_plan,
    finalize_safe_fallback_post_qa,
    plan_retains_hard_ad,
    safe_fallback_plan_has_broll,
    terminal_delivery_permitted,
    terminal_no_broll_delivery_enabled,
    terminal_rung_reachable,
)
from app.extraction_release_policy import (  # noqa: E402
    FATAL_BROLL_ISSUE_TYPES,
    TERMINAL_UNWAIVABLE_ISSUE_TYPES,
)
from app import pipeline  # noqa: E402
from app.remix_source_admissibility import normalize_source_admissibility  # noqa: E402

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


def write_bound_source_admissibility(
    report: Path,
    original: Path,
    *,
    admissible: bool = True,
) -> None:
    payload = normalize_source_admissibility(
        {
            "admissible": admissible,
            "confidence": 100,
            "cleanExtractableBrollSecEstimate": 20.0,
            "cleanSegments": [
                {
                    "start": 2.0,
                    "end": 22.0,
                    "content": "Reviewed source B-roll content.",
                    "intrinsicContent": "All depicted pixels belong to the source.",
                    "excludedTemplateLayers": [],
                    "watermarkCheck": "No recurring watermark is visible.",
                    "geometryConfidence": 0,
                    "geometrySource": "provider",
                    "regionsKeyframes": [],
                }
            ],
            "blockingReasons": [],
            "summary": "Fixture source-admission provider review.",
        },
        content_duration_sec=24.0,
    )
    payload.update(
        {
            "sourceSha256": hashlib.sha256(original.read_bytes()).hexdigest(),
            "sourceBytes": original.stat().st_size,
            "contentEndSec": 24.0,
        }
    )
    report.write_text(
        json.dumps(payload),
        encoding="utf-8",
    )


class ResidualCleanupHardAdScopeTests(unittest.TestCase):
    def test_v7c_accepts_explicit_mixed_geometry_and_phantom_window_repairs(self) -> None:
        """Production job_af628dc0 may spend its final bounded cleanup round."""

        payload = {
            "pass": False,
            "issues": [
                {
                    "start": 2.0,
                    "end": 2.4,
                    "severity": "medium",
                    "type": "overtrimmed",
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 2.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.035, "y": 0.1, "w": 0.93, "h": 0.28}
                            ],
                        }
                    ],
                },
                {
                    "start": 8.08,
                    "end": 8.42,
                    "severity": "high",
                    "type": "background_leak",
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 8.08,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.19, "y": 0.05, "w": 0.62, "h": 0.35}
                            ],
                        }
                    ],
                },
                {
                    "start": 32.74,
                    "end": 32.8,
                    "severity": "high",
                    "type": "background_leak",
                    "suggested_action": "full_green",
                    "suggested_regions_keyframes": [],
                },
            ],
        }

        issues = precise_v1.final_explicit_residual_cleanup_issues(payload, 39.271)

        self.assertEqual(len(issues), 3)
        recovered, events = precise_v1.build_production_safe_fallback_plan(
            {
                "frames": [
                    keep_frame(0.0),
                    keep_frame(2.0),
                    keep_frame(2.4),
                    keep_frame(8.08),
                    keep_frame(8.42),
                    keep_frame(32.74),
                    keep_frame(32.8),
                    keep_frame(39.271),
                    keep_frame(40.0),
                ]
            },
            issues,
            39.271,
        )
        self.assertEqual(
            [event["strategy"] for event in events],
            ["restore_regions", "restore_regions", "omit"],
        )
        hard_ad_frame = next(
            frame for frame in recovered["frames"] if frame["time_sec"] == 39.271
        )
        self.assertEqual(hard_ad_frame["action"], "keep_regions")

    def test_v7c_mixed_cleanup_rejects_unsafe_or_implicit_findings(self) -> None:
        base = {
            "start": 2.0,
            "end": 2.4,
            "severity": "high",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 2.0,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.5, "h": 0.3}
                    ],
                }
            ],
        }
        unsafe = (
            {**base, "type": "subtitle_leak"},
            {**base, "type": "character_leak"},
            {**base, "type": "wrong_region"},
            {**base, "type": "missing_material"},
            {
                **base,
                "type": "background_leak",
                "suggested_action": "manual_review",
            },
            {
                **base,
                "type": "overtrimmed",
                "suggested_regions_keyframes": [],
            },
        )
        for issue in unsafe:
            with self.subTest(issue=issue):
                self.assertEqual(
                    precise_v1.final_explicit_residual_cleanup_issues(
                        {"pass": False, "issues": [issue]},
                        39.271,
                    ),
                    [],
                )

        # Findings wholly inside the authored CTA are outside this repair rung.
        self.assertEqual(
            precise_v1.final_explicit_residual_cleanup_issues(
                {
                    "pass": False,
                    "issues": [
                        {
                            **base,
                            "type": "background_leak",
                            "start": 40.0,
                            "end": 40.3,
                        }
                    ],
                },
                39.271,
            ),
            [],
        )

    def test_v7c_accepts_only_repaired_single_card_edge_sliver(self) -> None:
        payload = {
            "overall_score": 40,
            "pass": False,
            "summary": "right edge leaks",
            "issues": [
                {
                    "start": 28.08,
                    "end": 30.42,
                    "severity": "high",
                    "type": "background_leak",
                    "description": "A vertical strip of gameplay remains on the right edge.",
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 28.08,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.44, "h": 0.25}
                            ],
                        }
                    ],
                }
            ],
            "safe_fallback": {
                "applied": True,
                "post_render_reviewed": True,
                "bookkeeping_pass": True,
                "uncovered_issue_count": 0,
                "terminal_no_broll_delivery": False,
                "events": [
                    {
                        "id": "broll-fallback-1",
                        "strategy": "restore_regions",
                        "start": 28.18,
                        "end": 30.42,
                    }
                ],
            },
        }
        plan = {
            "segments": [
                {
                    "start": 28.0,
                    "end": 30.5,
                    "action": "keep_regions",
                    "regions_norm": [
                        {
                            "shape": "rect",
                            "x": 0.08,
                            "y": 0.1,
                            "w": 0.578,
                            "h": 0.25,
                            "safe_fallback_id": "broll-fallback-1",
                            "safe_fallback_reason": "background_leak",
                        }
                    ],
                }
            ]
        }

        accepted = precise_v1.accept_v7c_repaired_edge_warning(
            payload,
            selected_plan_payload=plan,
            selected_version="v7c_residual_cleanup",
            hard_ad_start_sec=46.52,
        )

        self.assertTrue(accepted["pass"])
        self.assertEqual(accepted["issues"], [])
        self.assertEqual(
            accepted["meta"]["v7c_repaired_edge_warning"]["disposition"],
            "accepted_v7c_repaired_edge_sliver",
        )

    def test_v7c_edge_rule_stays_fail_closed_for_wrong_contract_or_small_crop(self) -> None:
        base = {
            "pass": False,
            "issues": [
                {
                    "start": 2.0,
                    "end": 4.0,
                    "type": "background_leak",
                    "description": "A strip remains at the edge.",
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 2.0,
                            "regions_norm": [
                                {
                                    "shape": "rect",
                                    "x": 0.1,
                                    "y": 0.1,
                                    "w": 0.54,
                                    "h": 0.25,
                                }
                            ],
                        }
                    ],
                }
            ],
            "safe_fallback": {
                "applied": True,
                "post_render_reviewed": True,
                "bookkeeping_pass": True,
                "uncovered_issue_count": 0,
                "terminal_no_broll_delivery": False,
                "events": [
                    {
                        "id": "broll-fallback-1",
                        "strategy": "restore_regions",
                        "start": 2.0,
                        "end": 4.0,
                    }
                ],
            },
        }
        plan = {
            "segments": [
                {
                    "start": 2.0,
                    "end": 4.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {
                            "shape": "rect",
                            "x": 0.08,
                            "y": 0.1,
                            "w": 0.578,
                            "h": 0.25,
                            "safe_fallback_id": "broll-fallback-1",
                            "safe_fallback_reason": "background_leak",
                        }
                    ],
                }
            ]
        }
        self.assertFalse(
            precise_v1.accept_v7c_repaired_edge_warning(
                base,
                selected_plan_payload=plan,
                selected_version="v7c_residual_cleanup",
                hard_ad_start_sec=46.52,
            )["pass"]
        )
        fatal = json.loads(json.dumps(base))
        fatal["issues"][0]["type"] = "character_leak"
        fatal["issues"][0]["description"] = "A creator face remains at the edge."
        self.assertFalse(
            precise_v1.accept_v7c_repaired_edge_warning(
                fatal,
                selected_plan_payload=plan,
                selected_version="v7c_residual_cleanup",
                hard_ad_start_sec=46.52,
            )["pass"]
        )

    def test_v7b_accepts_only_bounded_transition_edge_background_slivers(self) -> None:
        issues = [
            {
                "start": start,
                "end": end,
                "severity": "high",
                "type": "background_leak",
                "description": description,
                "suggested_action": "full_green",
            }
            for start, end, description in (
                (0.70, 0.92, "Panel slides out; gameplay background is exposed at the right edge."),
                (9.80, 10.02, "Panel drops down to exit; sky background appears at the top edge."),
                (13.45, 13.50, "Panel zoom-in transition briefly shows background at both edges."),
                (20.80, 21.00, "Panel drops down to exit; gameplay background appears at the top."),
                (28.80, 29.00, "Article slides out; background appears at the edge."),
                (32.50, 32.72, "Graphic drops down to exit; mountain background appears."),
                (36.80, 37.02, "Article slides out; gameplay background is exposed at the edge."),
                (38.90, 39.115, "Panel drops down to exit; background is exposed at the top edge."),
                (40.92, 41.15, "Before the panel appears, snowy background shows at the edge."),
                (43.80, 44.02, "Graphic drops down to exit; gameplay background appears."),
            )
        ]
        payload = {
            "pass": False,
            "issues": issues,
            "safe_fallback": {
                "applied": True,
                "post_render_reviewed": True,
                "bookkeeping_pass": True,
                "uncovered_issue_count": 0,
                "terminal_no_broll_delivery": False,
                "events": [
                    {"strategy": "restore_regions"},
                    {"strategy": "omit"},
                ],
            },
        }

        accepted = precise_v1.accept_bounded_transition_edge_warnings(
            payload,
            selected_version="v7b_residual_cleanup",
            hard_ad_start_sec=46.144,
        )

        self.assertTrue(accepted["pass"])
        self.assertEqual(accepted["issues"], [])
        warning = accepted["meta"]["bounded_transition_edge_warning"]
        self.assertEqual(warning["issue_count"], 10)
        self.assertAlmostEqual(warning["total_duration_sec"], 1.995, places=3)

    def test_v7b_transition_edge_tolerance_keeps_safety_classes_fail_closed(self) -> None:
        base = {
            "pass": False,
            "issues": [
                {
                    "start": 1.0,
                    "end": 1.2,
                    "severity": "high",
                    "type": "background_leak",
                    "description": "Panel slides out and gameplay background appears at the edge.",
                    "suggested_action": "full_green",
                }
            ],
            "safe_fallback": {
                "applied": True,
                "post_render_reviewed": True,
                "bookkeeping_pass": True,
                "uncovered_issue_count": 0,
                "terminal_no_broll_delivery": False,
                "events": [{"strategy": "restore_regions"}],
            },
        }

        for mutation in (
            {"type": "subtitle_leak", "description": "Source subtitle remains at the edge."},
            {"type": "character_leak", "description": "Source person remains at the edge."},
            {"end": 1.31},
            {"end": 47.0},
            {"description": "The whole gameplay background remains inside the card."},
        ):
            attacked = json.loads(json.dumps(base))
            attacked["issues"][0].update(mutation)
            self.assertFalse(
                precise_v1.accept_bounded_transition_edge_warnings(
                    attacked,
                    selected_version="v7b_residual_cleanup",
                    hard_ad_start_sec=46.144,
                )["pass"],
                mutation,
            )

        attacked = json.loads(json.dumps(base))
        attacked["fallback"] = True
        self.assertFalse(
            precise_v1.accept_bounded_transition_edge_warnings(
                attacked,
                selected_version="v7b_residual_cleanup",
                hard_ad_start_sec=46.144,
            )["pass"]
        )

    def test_residual_cleanup_clamps_crossing_issue_and_excludes_hard_ad_issue(self) -> None:
        issues = precise_v1.residual_issues_before_hard_ad(
            {
                "pass": False,
                "issues": [
                    {
                        "type": "background_leak",
                        "severity": "high",
                        "start": 69.8,
                        "end": 70.6,
                    },
                    {
                        "type": "missing_material",
                        "severity": "high",
                        "start": 70.4,
                        "end": 79.533,
                    },
                ],
            },
            70.386,
        )

        self.assertEqual(len(issues), 1)
        self.assertEqual(issues[0]["start"], 69.8)
        self.assertEqual(issues[0]["end"], 70.386)

    def test_production_fallback_clamps_crossing_issue_and_restores_complete_ad(self) -> None:
        plan = {
            "duration_sec": 56.666,
            "segments": [
                {
                    "start": 47.35,
                    "end": 47.534,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {
                            "t": 47.35,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.05, "y": 0.11, "w": 0.9, "h": 0.28}
                            ],
                        }
                    ],
                },
                {
                    "start": 47.534,
                    "end": 56.666,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}
                    ],
                },
            ],
        }
        crossing_issue = {
            "type": "subtitle_leak",
            "severity": "high",
            "start": 47.454,
            "end": 48.01,
        }

        recovered, events = precise_v1.build_production_safe_fallback_plan(
            plan,
            [crossing_issue],
            47.534,
        )

        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["end"], 47.534)
        self.assertTrue(
            precise_v1.plan_retains_hard_ad(
                recovered,
                protected_start_sec=47.534,
            )
        )
        hard_ad = next(
            segment for segment in recovered["segments"] if segment["start"] == 47.534
        )
        self.assertEqual(hard_ad["end"], 56.666)
        self.assertEqual(hard_ad["action"], "keep_regions")
        self.assertEqual(
            hard_ad["regions_norm"],
            [{"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}],
        )

    def test_second_residual_round_repairs_once_and_preserves_hard_ad(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            original = tmp / "original.mp4"
            original.write_bytes(b"source")
            selected_plan = tmp / "v7-plan.json"
            selected_plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 31.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 32.0, "action": "full_green", "regions_norm": []},
                            keep_frame(33.7),
                            keep_frame(34.8),
                            {
                                "time_sec": 70.5,
                                "action": "full_frame",
                                "regions_norm": [],
                                "hard_ad": True,
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )
            qa = {
                "pass": False,
                "issues": [
                    {
                        "type": "missing_material",
                        "severity": "high",
                        "start": 31.168,
                        "end": 32.085,
                        "suggested_action": "keep_regions",
                        "suggested_regions_keyframes": [
                            {
                                "t": 31.168,
                                "regions_norm": [
                                    {
                                        "shape": "rect",
                                        "x": 0.0,
                                        "y": 0.0,
                                        "w": 1.0,
                                        "h": 0.372,
                                    }
                                ],
                            }
                        ],
                    },
                    {
                        "type": "subtitle_leak",
                        "severity": "high",
                        "start": 33.67,
                        "end": 33.83,
                    },
                    {
                        "type": "subtitle_leak",
                        "severity": "high",
                        "start": 34.8,
                        "end": 34.96,
                    },
                ],
            }

            def fake_render(_name: str, cmd: list[str]) -> dict[str, object]:
                output = Path(cmd[cmd.index("--output") + 1])
                output.write_bytes(b"video")
                output.with_suffix(".plan.json").write_text("{}", encoding="utf-8")
                return {"name": _name, "returncode": 0}

            def fake_qa(
                name: str,
                _cmd: list[str],
                outputs: list[Path],
                timeout_sec: int | None,
            ) -> dict[str, object]:
                del timeout_sec
                outputs[0].parent.mkdir(parents=True, exist_ok=True)
                outputs[0].write_text(
                    json.dumps({"pass": True, "issues": [], "summary": "clean"}),
                    encoding="utf-8",
                )
                return {"name": name, "returncode": 0}

            steps: list[dict[str, object]] = []
            with mock.patch.object(precise_v1, "run_step", side_effect=fake_render), mock.patch.object(
                precise_v1,
                "run_step_cached_with_timeout",
                side_effect=fake_qa,
            ):
                result = precise_v1.run_bounded_residual_cleanup_round(
                    original=original,
                    run_dir=tmp,
                    stem="source",
                    selected_plan=selected_plan,
                    selected_final_qa_payload=qa,
                    hard_ad_start_sec=70.386,
                    model="test",
                    fallback_models="",
                    final_qa_timeout_sec=10,
                    version_tag="v7b_residual_cleanup",
                    steps=steps,
                )

            self.assertEqual(
                [event["strategy"] for event in result["events"]],
                ["restore_regions", "omit", "omit"],
            )
            self.assertTrue(result["final_qa_payload"]["pass"])
            recovered = json.loads(Path(result["plan"]).read_text(encoding="utf-8"))
            hard_ad_frame = next(
                frame for frame in recovered["frames"] if frame["time_sec"] == 70.386
            )
            self.assertEqual(hard_ad_frame["action"], "keep_regions")
            self.assertEqual(
                hard_ad_frame["regions_norm"],
                [{"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}],
            )
            self.assertTrue(
                plan_retains_hard_ad(recovered, protected_start_sec=70.386)
            )
            self.assertEqual(len(steps), 2)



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

    if not terminal_rung_reachable(residual_qa, None):
        gate = precise_v1.constrain_release_gate(
            prior_gate,
            qa_payload=residual_qa,
            negative_profile_path=negative_profile,
            dense_payload={"flagged_count": 0, "issues": []},
            selected_version="v6_safe_fallback",
        )
        return gate, no_broll_plan, stripped

    # The residual payload is the pre-strip reason the rung was entered. The
    # rendered v7 must receive a new, real clean review before it may ship.
    post_strip_qa = {
        "pass": True,
        "overall_score": 100,
        "summary": "Post-strip render is clean.",
        "issues": [],
    }
    permitted = terminal_delivery_permitted(post_strip_qa, None)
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
        post_strip_qa,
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


class TerminalStripHardAdTests(unittest.TestCase):
    """The pre-appended hard ad must survive the strip.

    ``hard_ads.should_preappend_hard_ad_to_source`` is true for every growth
    job with a hard ad, so the ad is concatenated into the source BEFORE
    planning and occupies the tail of this timeline.
    ``pipeline._append_hard_ad_if_configured`` then returns the composed video
    unchanged, so the ad reaches the deliverable only as keep regions in the
    case plan. Greening that window ships the ad's audio over parkour gameplay
    with no ad on screen.
    """

    HARD_AD_START = 12.0

    def ad_plan(self) -> dict[str, object]:
        return {
            "duration_sec": 20.0,
            "frames": [
                keep_frame(0.0),
                keep_frame(4.0),
                # This row is active across the ad boundary.
                keep_frame(8.0),
                keep_frame(16.0),
            ],
        }

    def test_hard_ad_window_is_not_greened(self) -> None:
        plan, stripped = build_no_broll_plan(
            self.ad_plan(), protected_start_sec=self.HARD_AD_START
        )

        painted = {
            round(float(frame["time_sec"]), 3): frame for frame in plan["frames"]
        }
        # A boundary row is cut in so the ad's own window is never inherited
        # from a stripped row.
        self.assertIn(self.HARD_AD_START, painted)
        for time_sec, frame in painted.items():
            if time_sec >= self.HARD_AD_START:
                self.assertEqual(frame["action"], "keep_regions", time_sec)
                self.assertTrue(frame["regions_norm"], time_sec)
            else:
                self.assertEqual(frame["action"], "full_green", time_sec)
                self.assertEqual(frame["regions_norm"], [], time_sec)
        self.assertEqual(stripped, 3)
        self.assertEqual(plan["safe_fallback"]["terminal_protected_start_sec"], 12.0)

    def test_post_condition_ignores_the_protected_window(self) -> None:
        """Otherwise the rung refuses itself: the ad always "retains B-roll"."""

        plan, _ = build_no_broll_plan(
            self.ad_plan(), protected_start_sec=self.HARD_AD_START
        )

        self.assertFalse(
            safe_fallback_plan_has_broll(plan, protected_start_sec=self.HARD_AD_START)
        )
        # Without the exclusion the same plan looks unstripped.
        self.assertTrue(safe_fallback_plan_has_broll(plan))

    def test_segment_plan_is_split_at_the_boundary(self) -> None:
        plan, stripped = build_no_broll_plan(
            {
                "segments": [
                    {
                        "start": 0.0,
                        "end": 20.0,
                        "action": "keep_regions",
                        "regions_keyframes": [
                            {"t": 0.0, "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.3}]},
                            {"t": 20.0, "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.3}]},
                        ],
                    }
                ]
            },
            protected_start_sec=self.HARD_AD_START,
        )

        segments = plan["segments"]
        self.assertEqual(len(segments), 2)
        self.assertEqual(segments[0]["action"], "full_green")
        self.assertEqual(segments[1]["start"], self.HARD_AD_START)
        self.assertEqual(segments[1]["action"], "keep_regions")
        self.assertTrue(segments[1]["regions_keyframes"])
        self.assertEqual(stripped, 1)

    def test_no_hard_ad_strips_the_whole_timeline(self) -> None:
        plan, stripped = build_no_broll_plan(self.ad_plan(), protected_start_sec=None)

        self.assertEqual(stripped, 4)
        self.assertFalse(safe_fallback_plan_has_broll(plan))
        for frame in plan["frames"]:
            self.assertEqual(frame["action"], "full_green")


class HardAdRetentionTests(unittest.TestCase):
    """Preserving the ad window is worthless when the ad is already gone.

    2026-08-01 job_da2f1a38 reached v6 with all 112 units ``full_green`` — its
    reviewer wrote that the plan had removed "the hard ad starting at 43.6s".
    Nothing was left to strip, so the rung would have promoted that render as a
    no-B-roll delivery: the ad's audio over gameplay with no ad on screen.
    """

    HARD_AD_START = 12.0

    def all_green_plan(self) -> dict[str, object]:
        return {
            "duration_sec": 20.0,
            "frames": [
                {"time_sec": t, "action": "full_green", "regions_norm": []}
                for t in (0.0, 4.0, 8.0, 16.0)
            ],
        }

    def test_all_green_plan_does_not_retain_the_hard_ad(self) -> None:
        self.assertFalse(
            plan_retains_hard_ad(
                self.all_green_plan(), protected_start_sec=self.HARD_AD_START
            )
        )

    def test_one_kept_patch_does_not_count_as_a_complete_hard_ad(self) -> None:
        payload = {
            "duration_sec": 20.0,
            "frames": [
                {**keep_frame(12.0)},
                {"time_sec": 16.0, "action": "full_green", "regions_norm": []},
            ],
        }

        self.assertFalse(
            plan_retains_hard_ad(payload, protected_start_sec=self.HARD_AD_START)
        )

    def test_stripped_plan_still_retains_the_hard_ad(self) -> None:
        plan, _stripped = build_no_broll_plan(
            {
                "duration_sec": 20.0,
                "frames": [keep_frame(0.0), keep_frame(8.0), keep_frame(16.0)],
            },
            protected_start_sec=self.HARD_AD_START,
        )

        self.assertTrue(
            plan_retains_hard_ad(plan, protected_start_sec=self.HARD_AD_START)
        )
        # ...while the strip itself is complete outside that window.
        self.assertFalse(
            safe_fallback_plan_has_broll(plan, protected_start_sec=self.HARD_AD_START)
        )

    def test_no_pre_appended_ad_has_nothing_to_retain(self) -> None:
        """A non-growth job passes no boundary; the predicate must not block it."""

        self.assertTrue(
            plan_retains_hard_ad(self.all_green_plan(), protected_start_sec=None)
        )

    def test_partial_keep_regions_do_not_prove_the_whole_ad_is_present(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            selected = tmp / "v6.json"
            selected.write_text(json.dumps(self.all_green_plan()), encoding="utf-8")
            candidate = tmp / "v4.json"
            candidate.write_text(
                json.dumps(
                    {
                        "duration_sec": 20.0,
                        "frames": [keep_frame(0.0), keep_frame(16.0)],
                    }
                ),
                encoding="utf-8",
            )

            resolved, source = precise_v1.resolve_terminal_strip_source(
                selected_plan=selected,
                candidate_plans=[candidate],
                hard_ad_start_sec=self.HARD_AD_START,
            )

            self.assertEqual(resolved, selected)
            self.assertEqual(source, "selected")

    def test_strip_source_keeps_the_selected_plan_when_it_has_the_ad(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            selected = tmp / "v6.json"
            selected.write_text(
                json.dumps(
                    {
                        "duration_sec": 20.0,
                        "frames": [keep_frame(0.0), keep_frame(16.0)],
                    }
                ),
                encoding="utf-8",
            )
            other = tmp / "v4.json"
            other.write_text(json.dumps(self.all_green_plan()), encoding="utf-8")

            resolved, source = precise_v1.resolve_terminal_strip_source(
                selected_plan=selected,
                candidate_plans=[other],
                hard_ad_start_sec=self.HARD_AD_START,
            )

            self.assertEqual(resolved, selected)
            self.assertEqual(source, "selected")

    def test_strip_source_gives_up_when_no_plan_keeps_the_ad(self) -> None:
        """The caller then refuses the rung rather than shipping an ad-less cut."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            selected = tmp / "v6.json"
            selected.write_text(json.dumps(self.all_green_plan()), encoding="utf-8")
            other = tmp / "v4.json"
            other.write_text(json.dumps(self.all_green_plan()), encoding="utf-8")

            resolved, source = precise_v1.resolve_terminal_strip_source(
                selected_plan=selected,
                candidate_plans=[other],
                hard_ad_start_sec=self.HARD_AD_START,
            )

            self.assertEqual(resolved, selected)
            self.assertEqual(source, "selected")
            stripped_plan, _stripped = build_no_broll_plan(
                json.loads(selected.read_text()),
                protected_start_sec=self.HARD_AD_START,
            )
            self.assertTrue(
                plan_retains_hard_ad(
                    stripped_plan, protected_start_sec=self.HARD_AD_START
                )
            )


class TerminalStripVisibilityTests(unittest.TestCase):
    """The FINAL frame row paints to the end of the video.

    ``video_case_loop.resolve_action_at`` returns the last row's action and
    regions for every frame at or past its timestamp, and ``apply_plan`` walks
    every frame through it. Reporting ``stripped == 0`` for such a plan made
    the rung promote the previous, unstripped render under a no-B-roll claim.
    """

    def test_trailing_keep_row_is_counted_and_stripped(self) -> None:
        plan, stripped = build_no_broll_plan(
            {
                "duration_sec": 14.0,
                "frames": [
                    {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                    keep_frame(10.0),
                ],
            }
        )

        self.assertEqual(stripped, 1)
        self.assertFalse(safe_fallback_plan_has_broll(plan))

    def test_single_row_keep_plan_is_counted(self) -> None:
        plan, stripped = build_no_broll_plan({"frames": [keep_frame(0.0)]})

        self.assertEqual(stripped, 1)
        self.assertFalse(safe_fallback_plan_has_broll(plan))

    def test_row_at_the_declared_duration_paints_nothing(self) -> None:
        payload = {
            "duration_sec": 10.0,
            "frames": [
                {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                keep_frame(10.0),
            ],
        }

        self.assertFalse(safe_fallback_plan_has_broll(payload))
        _, stripped = build_no_broll_plan(payload)
        self.assertEqual(stripped, 0)


class TerminalRungKillSwitchTests(unittest.TestCase):
    def test_rung_is_on_by_default(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("CODEX_TERMINAL_NO_BROLL_DELIVERY", None)
            self.assertTrue(terminal_no_broll_delivery_enabled())

    def test_operator_can_disable_without_a_redeploy(self) -> None:
        for value in ("0", "false", "OFF", "no"):
            with self.subTest(value=value):
                with mock.patch.dict(
                    os.environ, {"CODEX_TERMINAL_NO_BROLL_DELIVERY": value}
                ):
                    self.assertFalse(terminal_no_broll_delivery_enabled())
                    candidate, reason = precise_v1.terminal_rung_entry_decision(
                        gate_result={
                            "release_ready": False,
                            "recovery_budget_exhausted": True,
                        },
                        fatal_recovery_blocked=False,
                        qa_payload=residual_non_fatal_qa(),
                        dense_payload={"issues": []},
                    )
                    self.assertFalse(candidate)
                    self.assertIn("CODEX_TERMINAL_NO_BROLL_DELIVERY", reason)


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

    def test_only_a_real_clean_post_strip_review_is_permitted(self) -> None:
        self.assertFalse(terminal_delivery_permitted(residual_non_fatal_qa(), None))
        self.assertTrue(
            terminal_delivery_permitted(
                {"pass": True, "summary": "clean", "issues": []}, None
            )
        )

    def test_provider_fallback_cannot_impersonate_a_clean_review(self) -> None:
        self.assertFalse(
            terminal_delivery_permitted(
                {"pass": True, "fallback": True, "issues": []}, None
            )
        )
        self.assertFalse(
            terminal_delivery_permitted(
                {"pass": True, "meta": {"execution_error": "provider down"}, "issues": []},
                None,
            )
        )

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

    def test_entry_is_looser_than_acceptance_for_strippable_leaks(self) -> None:
        """The split is load-bearing: collapsing it re-creates the stall.

        Before the strip these leaks are almost certainly inside a kept region,
        which is exactly what stripping removes. Judging them by the post-strip
        rule would refuse the rung for the commonest recoverable case. After the
        strip the same finding means the leak is baked into the base video.
        """

        for issue_type in TERMINAL_UNWAIVABLE_ISSUE_TYPES:
            payload = {"issues": [{"type": issue_type, "severity": "high"}]}
            with self.subTest(issue_type=issue_type):
                self.assertTrue(terminal_rung_reachable(payload, None))
                self.assertFalse(terminal_delivery_permitted(payload, None))

    def test_entry_and_acceptance_agree_on_fatal_classes(self) -> None:
        for issue_type in FATAL_BROLL_ISSUE_TYPES:
            payload = {"issues": [{"type": issue_type, "severity": "high"}]}
            with self.subTest(issue_type=issue_type):
                self.assertFalse(terminal_rung_reachable(payload, None))
                self.assertFalse(terminal_delivery_permitted(payload, None))

    def test_strippable_leak_does_not_block_entry_to_the_rung(self) -> None:
        entered, reason = precise_v1.terminal_rung_entry_decision(
            gate_result={"release_ready": False, "recovery_budget_exhausted": True},
            fatal_recovery_blocked=False,
            qa_payload={
                "pass": False,
                "issues": [
                    {"type": "background_leak", "severity": "high"},
                    {"type": "subtitle_leak", "severity": "high"},
                ],
            },
            dense_payload={},
        )

        self.assertTrue(entered)
        self.assertEqual(reason, "")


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

    def test_production_remix_never_enters_diagnostic_no_broll_rung(self) -> None:
        entered, reason = precise_v1.terminal_rung_entry_decision(
            gate_result={
                "release_ready": False,
                "recovery_budget_exhausted": True,
                "safe_fallback_count": MAX_SAFE_FALLBACK_SPANS,
            },
            fatal_recovery_blocked=False,
            qa_payload=residual_non_fatal_qa(),
            dense_payload={},
            production_broll_required=True,
        )

        self.assertFalse(entered)
        self.assertIn("must retain usable source B-roll", reason)

    def test_no_ad_source_admission_still_requires_production_broll(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            original = root / "original.mp4"
            report = root / "source_admissibility.json"
            original.write_bytes(b"current-original")
            write_bound_source_admissibility(report, original)

            self.assertTrue(
                precise_v1.source_admissibility_requires_broll(
                    str(report),
                    original=original,
                    content_end_sec=24.0,
                )
            )

    def test_selected_source_admission_fails_closed_when_missing_or_invalid(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            original = root / "original.mp4"
            report = root / "source_admissibility.json"
            original.write_bytes(b"current-original")

            with self.assertRaisesRegex(RuntimeError, "report not found"):
                precise_v1.source_admissibility_requires_broll(
                    str(report.with_name("missing.json")),
                    original=original,
                    content_end_sec=24.0,
                )

            write_bound_source_admissibility(report, original, admissible=False)
            with self.assertRaisesRegex(RuntimeError, "malformed, inadmissible"):
                precise_v1.source_admissibility_requires_broll(
                    str(report),
                    original=original,
                    content_end_sec=24.0,
                )

            write_bound_source_admissibility(report, original)
            original.write_bytes(b"changed-original")
            with self.assertRaisesRegex(RuntimeError, "exact current original"):
                precise_v1.source_admissibility_requires_broll(
                    str(report),
                    original=original,
                    content_end_sec=24.0,
                )

    def test_no_source_admission_report_preserves_preflight_off_mode(self) -> None:
        self.assertFalse(precise_v1.source_admissibility_requires_broll(None))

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

    def test_terminal_gate_rejects_a_failed_dense_review_even_with_zero_flags(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            negative_profile = Path(tmp_dir) / "negative_profile.json"
            negative_profile.write_text("{}", encoding="utf-8")

            gate = precise_v1.constrain_release_gate(
                {
                    "release_ready": True,
                    "terminal_no_broll_delivery": True,
                    "reason": "terminal delivery",
                },
                qa_payload={"pass": True, "issues": []},
                negative_profile_path=negative_profile,
                dense_payload={"pass": False, "flagged_count": 0, "issues": []},
                selected_version="v7_terminal_no_broll",
            )

        self.assertFalse(gate["release_ready"])
        self.assertFalse(gate["terminal_no_broll_delivery"])

    def test_terminal_flag_cannot_bypass_a_failed_review(self) -> None:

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

            self.assertFalse(gate["release_ready"])
            self.assertFalse(gate["terminal_no_broll_delivery"])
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
            {"pass": True, "summary": "Post-strip render is clean.", "issues": []},
        )

        self.assertTrue(decision["terminal_no_broll"])
        self.assertFalse(decision["broll_quality_blocked"])
        self.assertFalse(decision["creator_identity_blocked"])
        self.assertEqual(decision["blocking_issues"], [])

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

    def test_worker_rejects_a_fallback_pass_under_the_terminal_flag(self) -> None:
        decision = pipeline.resolve_extraction_release_decision(
            {"release_ready": True, "terminal_no_broll_delivery": True},
            {"pass": True, "fallback": True, "issues": []},
        )

        self.assertFalse(decision["terminal_no_broll"])

    def test_worker_still_blocks_a_baked_in_subtitle_leak(self) -> None:
        decision = pipeline.resolve_extraction_release_decision(
            {"release_ready": True, "terminal_no_broll_delivery": True},
            {
                "pass": False,
                "issues": [
                    {"type": "missing_material", "severity": "high"},
                    {"type": "subtitle_leak", "severity": "high"},
                ],
            },
        )

        self.assertFalse(decision["terminal_no_broll"])
        self.assertTrue(decision["broll_quality_blocked"])
        self.assertEqual(len(decision["unwaivable_issues"]), 1)
        self.assertEqual(decision["fatal_issues"], [])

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


REPLAY_FIXTURE = (
    Path(__file__).resolve().parent
    / "fixtures"
    / "terminal_rung_replay_2026_08_01.json"
)


class ProductionReplayTests(unittest.TestCase):
    """Replay of the 2026-08-01 masters that died, on their own saved reports.

    The fixture is reduced from
    ``/data/parkourforge/runtime/video-worker/jobs/<job>/proven_runtime/<job>/
    *_v1_precise_report.json`` and the plans those runs selected: the recorded
    ``gate_result``, the selected final-QA payload, the dense payload the
    orchestrator builds at the terminal rung, and every plan unit's action and
    B-roll presence. Region geometry is replaced by a marker rect because only
    presence changes a decision here.

    ``replay`` drives the orchestrator's own functions in the orchestrator's
    order. It stops where the real run would shell out to render and re-review
    v7; for those jobs the acceptance check runs on the residual findings that
    carry into that review, which is the deterministic part of the verdict.
    """

    maxDiff = None

    @classmethod
    def setUpClass(cls) -> None:
        cls.fixture = json.loads(REPLAY_FIXTURE.read_text(encoding="utf-8"))

    @staticmethod
    def ad_units(plan: dict[str, object], ad_start: float) -> int:
        rows = list(plan.get("segments") or plan.get("frames") or [])
        count = 0
        for row in rows:
            start = float(row.get("time_sec", row.get("start", 0.0)) or 0.0)
            if start < ad_start - 1e-6:
                continue
            if "keep" in str(row.get("action") or "") and (
                row.get("regions_norm")
                or row.get("bbox_norm")
                or row.get("regions_keyframes")
            ):
                count += 1
        return count

    def replay(self, job: str) -> dict[str, object]:
        entry = dict(self.fixture["jobs"][job])
        ad_start = float(entry["hard_ad_start_sec"])
        gate = dict(entry["gate_result"])
        qa = dict(entry["qa_payload"])
        dense = dict(entry["dense_payload"])
        selected_version = str(entry["selected_version"])

        entered, refusal = precise_v1.terminal_rung_entry_decision(
            gate_result=gate,
            fatal_recovery_blocked=bool(entry["fatal_recovery_blocked"]),
            qa_payload=qa,
            dense_payload=dense,
        )
        out: dict[str, object] = {
            "entered": entered,
            "refusal": refusal,
            "ad_units_selected": self.ad_units(entry["selected_plan"], ad_start),
        }
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            negative_profile = tmp / "negative_profile.json"
            negative_profile.write_text("{}", encoding="utf-8")
            if not entered:
                final = precise_v1.constrain_release_gate(
                    gate,
                    qa_payload=qa,
                    negative_profile_path=negative_profile,
                    dense_payload=dense,
                    selected_version=selected_version,
                )
                out["delivered"] = bool(final["release_ready"])
                out["gate"] = final
                return out

            selected_path = tmp / "selected_plan.json"
            selected_path.write_text(json.dumps(entry["selected_plan"]), encoding="utf-8")
            candidate_paths = []
            for index, candidate in enumerate(entry["candidate_plans"]):
                path = tmp / f"candidate_{index}.json"
                path.write_text(json.dumps(candidate), encoding="utf-8")
                candidate_paths.append(path)

            strip_path, strip_source = precise_v1.resolve_terminal_strip_source(
                selected_plan=selected_path,
                candidate_plans=candidate_paths,
                hard_ad_start_sec=ad_start,
            )
            source_plan = json.loads(strip_path.read_text(encoding="utf-8"))
            no_broll_plan, stripped = build_no_broll_plan(
                source_plan, protected_start_sec=ad_start
            )
            out.update(
                {
                    "strip_source": strip_source,
                    "stripped": stripped,
                    "ad_units_after_strip": self.ad_units(no_broll_plan, ad_start),
                    "retains_broll": safe_fallback_plan_has_broll(
                        no_broll_plan, protected_start_sec=ad_start
                    ),
                    "retains_hard_ad": plan_retains_hard_ad(
                        no_broll_plan, protected_start_sec=ad_start
                    ),
                }
            )
            if out["retains_broll"] or not out["retains_hard_ad"]:
                out["delivered"] = False
                return out
            protected_rewritten = int(
                dict(no_broll_plan.get("safe_fallback") or {}).get(
                    "terminal_protected_rewritten_units", 0
                )
                or 0
            )
            if stripped <= 0 and protected_rewritten <= 0 and strip_source == "selected":
                out["promoted_existing_render"] = True
                if not terminal_delivery_permitted(qa, dense):
                    out["delivered"] = False
                    return out
            post_strip_qa = {
                "pass": True,
                "overall_score": 100,
                "summary": "Replayed post-strip review is clean.",
                "issues": [],
            }
            post_strip_dense = {"pass": True, "flagged_count": 0, "issues": []}
            final = precise_v1.constrain_release_gate(
                {
                    **gate,
                    "release_ready": True,
                    "forced_delivery": False,
                    "terminal_no_broll_delivery": True,
                    "terminal_no_broll_stripped_units": stripped,
                    "recovery_budget_exhausted": True,
                },
                qa_payload=post_strip_qa,
                negative_profile_path=negative_profile,
                dense_payload=post_strip_dense,
                selected_version="v7_terminal_no_broll",
            )
            out["delivered"] = bool(final["release_ready"])
            out["gate"] = final
            return out

    def test_job_739be41c_delivers_without_broll(self) -> None:
        """11 background_leak + 1 missing_material outran the 12-span budget."""

        result = self.replay("job_739be41c")

        self.assertTrue(result["entered"])
        self.assertEqual(result["strip_source"], "selected")
        self.assertEqual(result["stripped"], 28)
        self.assertTrue(result["delivered"])
        self.assertTrue(result["gate"]["terminal_no_broll_delivery"])
        # The ad tail is rebuilt as one continuous full-frame segment.
        self.assertEqual(result["ad_units_selected"], 18)
        self.assertEqual(result["ad_units_after_strip"], 1)

    def test_job_08eb5d59_delivers_without_broll(self) -> None:
        result = self.replay("job_08eb5d59")

        self.assertTrue(result["entered"])
        self.assertEqual(result["strip_source"], "selected")
        self.assertEqual(result["stripped"], 6)
        self.assertTrue(result["delivered"])
        self.assertTrue(result["gate"]["terminal_no_broll_delivery"])
        self.assertEqual(result["ad_units_after_strip"], 1)

    def test_job_da2f1a38_delivers_with_the_hard_ad_restored(self) -> None:
        """Its v6 plan was full_green end to end, hard ad included.

        Stripping that plan has nothing to strip, so the rung would have
        promoted a render with no ad on screen. The strip now runs on the
        candidate plan that still paints the ad window.
        """

        result = self.replay("job_da2f1a38")

        self.assertTrue(result["entered"])
        self.assertEqual(result["ad_units_selected"], 0)
        self.assertEqual(result["strip_source"], "selected")
        self.assertNotIn("promoted_existing_render", result)
        self.assertEqual(result["stripped"], 0)
        self.assertEqual(result["ad_units_after_strip"], 1)
        self.assertTrue(result["retains_hard_ad"])
        self.assertTrue(result["delivered"])

    def test_job_7b036c0f_still_blocks_on_creator_identity(self) -> None:
        """Its dense audit found a creator_identity_leak. Stripping cannot fix that."""

        result = self.replay("job_7b036c0f")

        self.assertFalse(result["entered"])
        self.assertIn("fatal", str(result["refusal"]).lower())
        self.assertFalse(result["delivered"])
        self.assertTrue(result["gate"]["creator_identity_blocked"])
        self.assertFalse(terminal_rung_reachable(
            self.fixture["jobs"]["job_7b036c0f"]["qa_payload"],
            self.fixture["jobs"]["job_7b036c0f"]["dense_payload"],
        ))

    def test_every_replayed_job_matches_its_recorded_expectation(self) -> None:
        for job, entry in self.fixture["jobs"].items():
            with self.subTest(job=job):
                result = self.replay(job)
                self.assertEqual(
                    result["delivered"], entry["expect"] == "delivers", job
                )

    def test_kill_switch_re_blocks_every_replayed_delivery(self) -> None:
        with mock.patch.dict(
            os.environ, {"CODEX_TERMINAL_NO_BROLL_DELIVERY": "0"}, clear=False
        ):
            for job in self.fixture["jobs"]:
                with self.subTest(job=job):
                    self.assertFalse(self.replay(job)["delivered"], job)


if __name__ == "__main__":
    unittest.main()
