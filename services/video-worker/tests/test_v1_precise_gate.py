from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


REPO_ROOT = Path(__file__).resolve().parents[3]
VENDOR_ROOT = REPO_ROOT / "vendor" / "proven-video"
WORKER_ROOT = REPO_ROOT / "services" / "video-worker"
sys.path.insert(0, str(WORKER_ROOT))
sys.path.insert(0, str(VENDOR_ROOT))

import run_v1_precise_pipeline as precise_v1  # noqa: E402
from app.remix_source_admissibility import normalize_source_admissibility  # noqa: E402


def write_source_admissibility(
    report: Path,
    original: Path,
    *,
    summary: str,
) -> None:
    payload = normalize_source_admissibility(
        {
            "admissible": True,
            "confidence": 100,
            "cleanExtractableBrollSecEstimate": 10.0,
            "cleanSegments": [
                {
                    "start": 0.0,
                    "end": 10.0,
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
            "summary": summary,
        },
        content_duration_sec=10.0,
    )
    payload.update(
        {
            "sourceSha256": hashlib.sha256(original.read_bytes()).hexdigest(),
            "sourceBytes": original.stat().st_size,
            "contentEndSec": 10.0,
        }
    )
    report.write_text(
        json.dumps(payload),
        encoding="utf-8",
    )


class V1PreciseGateTests(unittest.TestCase):
    def test_final_qa_cache_is_bound_to_processed_video_and_plan_hashes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            original = root / "original.mp4"
            plan = root / "candidate.plan.json"
            processed = root / "candidate.mp4"
            qa_dir = root / "final_qa_v7"
            qa_path = qa_dir / "candidate_full_video_final_qa.json"
            original.write_bytes(b"original-v1")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            processed.write_bytes(b"processed-v1")
            qa_dir.mkdir()
            qa_path.write_text('{"pass":false}', encoding="utf-8")
            stale_review = qa_dir / "candidate_qa_processed_review.mp4"
            stale_review.write_bytes(b"stale-review")
            cmd = [
                precise_v1.PYTHON,
                str(precise_v1.FINAL_QA),
                "--original",
                str(original),
                "--plan",
                str(plan),
                "--processed",
                str(processed),
                "--work-dir",
                str(qa_dir),
                "--model",
                "gemini-test",
            ]
            calls: list[str] = []

            def run_fresh(name: str, _cmd: list[str], timeout_sec: int | None) -> dict[str, object]:
                calls.append(name)
                qa_path.write_text('{"pass":true}', encoding="utf-8")
                return {"name": name, "returncode": 0, "timeout_sec": timeout_sec}

            with mock.patch.object(
                precise_v1, "run_step_with_timeout", side_effect=run_fresh
            ):
                first = precise_v1.run_step_cached_with_timeout(
                    "qa", cmd, [qa_path], timeout_sec=30
                )
                self.assertEqual(first["returncode"], 0)
                self.assertEqual(calls, ["qa"])
                self.assertFalse(stale_review.exists())
                self.assertTrue((qa_dir / ".final_qa_input_contract.json").is_file())
                contract = json.loads(
                    (qa_dir / ".final_qa_input_contract.json").read_text(
                        encoding="utf-8"
                    )
                )
                self.assertIn("reviewer_code", contract["inputs"])

                second = precise_v1.run_step_cached_with_timeout(
                    "qa", cmd, [qa_path], timeout_sec=30
                )
                self.assertTrue(second["reused"])
                self.assertEqual(calls, ["qa"])

                processed.write_bytes(b"processed-v2")
                stale_review.write_bytes(b"stale-again")
                precise_v1.run_step_cached_with_timeout(
                    "qa", cmd, [qa_path], timeout_sec=30
                )
                self.assertEqual(calls, ["qa", "qa"])
                self.assertFalse(stale_review.exists())

    def test_final_qa_cache_is_bound_to_source_admissibility_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            original = root / "original.mp4"
            plan = root / "candidate.plan.json"
            processed = root / "candidate.mp4"
            admission = root / "source_admissibility.json"
            qa_dir = root / "final_qa_v4"
            qa_path = qa_dir / "candidate_full_video_final_qa.json"
            original.write_bytes(b"original")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            processed.write_bytes(b"processed")
            write_source_admissibility(
                admission,
                original,
                summary="none visible",
            )
            qa_dir.mkdir()
            calls: list[str] = []
            cmd = [
                precise_v1.PYTHON,
                str(precise_v1.FINAL_QA),
                "--original",
                str(original),
                "--plan",
                str(plan),
                "--processed",
                str(processed),
                "--work-dir",
                str(qa_dir),
            ]

            def run_fresh(
                name: str, _cmd: list[str], timeout_sec: int | None
            ) -> dict[str, object]:
                calls.append(name)
                qa_path.write_text('{"pass":true}', encoding="utf-8")
                return {"name": name, "returncode": 0, "timeout_sec": timeout_sec}

            with mock.patch.dict(
                os.environ,
                {"PROVEN_SOURCE_ADMISSIBILITY_REPORT": str(admission)},
                clear=False,
            ), mock.patch.object(
                precise_v1, "run_step_with_timeout", side_effect=run_fresh
            ), mock.patch.object(
                precise_v1, "source_admission_video_duration", return_value=10.0
            ):
                precise_v1.run_step_cached_with_timeout(
                    "qa", cmd, [qa_path], timeout_sec=30
                )
                reused = precise_v1.run_step_cached_with_timeout(
                    "qa", cmd, [qa_path], timeout_sec=30
                )
                self.assertTrue(reused["reused"])
                self.assertEqual(calls, ["qa"])

                write_source_admissibility(
                    admission,
                    original,
                    summary="creator handle visible",
                )
                precise_v1.run_step_cached_with_timeout(
                    "qa", cmd, [qa_path], timeout_sec=30
                )
                self.assertEqual(calls, ["qa", "qa"])

                admission.write_text("not-json", encoding="utf-8")
                with self.assertRaisesRegex(RuntimeError, "unreadable"):
                    precise_v1.run_step_cached_with_timeout(
                        "qa", cmd, [qa_path], timeout_sec=30
                    )

                missing = root / "missing-source-admissibility.json"
                with mock.patch.dict(
                    os.environ,
                    {"PROVEN_SOURCE_ADMISSIBILITY_REPORT": str(missing)},
                    clear=False,
                ):
                    with self.assertRaisesRegex(RuntimeError, "report not found"):
                        precise_v1.run_step_cached_with_timeout(
                            "qa", cmd, [qa_path], timeout_sec=30
                        )

    def test_final_qa_cache_uses_stream_duration_for_admission_binding(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            original = root / "original.mp4"
            plan = root / "candidate.plan.json"
            processed = root / "candidate.mp4"
            admission = root / "source_admissibility.json"
            qa_dir = root / "final_qa"
            qa_path = qa_dir / "candidate_full_video_final_qa.json"
            original.write_bytes(b"original")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            processed.write_bytes(b"processed")
            write_source_admissibility(admission, original, summary="clean")
            qa_dir.mkdir()
            cmd = [
                precise_v1.PYTHON,
                str(precise_v1.FINAL_QA),
                "--original",
                str(original),
                "--plan",
                str(plan),
                "--processed",
                str(processed),
                "--work-dir",
                str(qa_dir),
                "--source-admissibility-report",
                str(admission),
            ]

            def run_fresh(
                name: str, _cmd: list[str], timeout_sec: int | None
            ) -> dict[str, object]:
                qa_path.write_text('{"pass":true}', encoding="utf-8")
                return {"name": name, "returncode": 0, "timeout_sec": timeout_sec}

            with mock.patch.object(
                precise_v1, "source_admission_video_duration", return_value=10.0
            ), mock.patch.object(
                precise_v1, "ffprobe_duration", return_value=10.171
            ), mock.patch.object(
                precise_v1, "run_step_with_timeout", side_effect=run_fresh
            ):
                result = precise_v1.run_step_cached_with_timeout(
                    "qa", cmd, [qa_path], timeout_sec=30
                )

            self.assertEqual(result["returncode"], 0)

    def test_broad_rect_repair_remains_as_baseline_between_dense_samples(self) -> None:
        final_issue = {
            "type": "background_leak",
            "start": 4.0,
            "end": 11.0,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 4.0,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.25, "y": 0.02, "w": 0.5, "h": 0.28}
                    ],
                }
            ],
        }
        dense_issue = {
            "type": "background_leak",
            "start": 4.42,
            "end": 4.58,
            "suggested_action": "adjust_regions",
            "safe_to_apply": True,
            "material_present": True,
            "suggested_regions_keyframes": [
                {
                    "t": 4.42,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.251, "y": 0.02, "w": 0.498, "h": 0.278}
                    ],
                }
            ],
        }
        transition_issue = {
            "type": "background_leak",
            "start": 10.84,
            "end": 11.0,
            "suggested_action": "full_green",
            "safe_to_apply": True,
            "material_present": False,
            "background_present": True,
        }

        preferred = precise_v1.prefer_dense_repairs(
            [final_issue], [dense_issue, transition_issue]
        )

        self.assertEqual(preferred, [final_issue, transition_issue])

    def test_broad_background_contraction_consumes_overlapping_dense_overtrim_expansion(self) -> None:
        final_issue = {
            "type": "background_leak",
            "start": 69.0,
            "end": 72.0,
            "severity": "high",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 70.5,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.06, "y": 0.1, "w": 0.88, "h": 0.22}
                    ],
                }
            ],
        }
        conflicting_dense_overtrim = {
            "type": "overtrimmed",
            "start": 70.795,
            "end": 70.955,
            "severity": "medium",
            "suggested_action": "adjust_regions",
            "safe_to_apply": True,
            "material_present": True,
            "background_present": False,
            "suggested_regions_keyframes": [
                {
                    "t": 70.795,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.018, "y": 0.088, "w": 0.964, "h": 0.288}
                    ],
                },
                {
                    "t": 70.955,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.018, "y": 0.088, "w": 0.964, "h": 0.288}
                    ],
                },
            ],
        }

        preferred = precise_v1.prefer_dense_repairs(
            [final_issue], [conflicting_dense_overtrim]
        )

        self.assertEqual(preferred, [final_issue])

    def test_dense_geometry_supersedes_broad_full_video_crop_guess(self) -> None:
        final_issues = [
            {
                "type": "background_leak",
                "start": 59.0,
                "end": 62.0,
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": 60.5,
                        "regions_norm": [
                            {"shape": "circle", "cx": 0.5, "cy": 0.23, "r": 0.16}
                        ],
                    }
                ],
            }
        ]
        dense_issues = [
            {
                "type": "background_leak",
                "start": 59.42,
                "end": 59.58,
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": 59.5,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.39}
                        ],
                    }
                ],
            },
            {
                "type": "background_leak",
                "start": 60.67,
                "end": 60.83,
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": 60.75,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.0, "y": 0.065, "w": 1.0, "h": 0.325}
                        ],
                    }
                ],
            },
            {
                "type": "background_leak",
                "start": 61.67,
                "end": 61.83,
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": 61.75,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.0, "y": 0.07, "w": 1.0, "h": 0.32}
                        ],
                    }
                ],
            },
        ]

        preferred = precise_v1.prefer_dense_repairs(final_issues, dense_issues)

        self.assertEqual(len(preferred), 4)
        self.assertTrue(preferred[0]["dense_geometry_override"])
        self.assertEqual(preferred[0]["start"], 59.0)
        self.assertEqual(preferred[0]["end"], 62.0)
        self.assertEqual(
            preferred[0]["suggested_regions_keyframes"][0]["regions_norm"][0]["shape"],
            "rect",
        )
        geometry = preferred[0]["suggested_regions_keyframes"][0]["regions_norm"][0]
        self.assertEqual(geometry, {"shape": "rect", "x": 0.0, "y": 0.07, "w": 1.0, "h": 0.32})

    def test_dense_geometry_does_not_supersede_high_risk_leak_types(self) -> None:
        final_issue = {
            "type": "character_leak",
            "start": 10.0,
            "end": 12.0,
            "suggested_action": "full_green",
        }
        dense_issue = {
            "type": "character_leak",
            "start": 10.5,
            "end": 10.7,
            "suggested_action": "full_green",
        }

        preferred = precise_v1.prefer_dense_repairs([final_issue], [dense_issue])

        self.assertEqual(preferred, [final_issue, dense_issue])

    def test_repeated_safe_context_rects_replace_character_leak_circle_without_waiving_issue(self) -> None:
        final_issue = {
            "type": "character_leak",
            "start": 59.0,
            "end": 60.0,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 59.0,
                    "regions_norm": [
                        {"shape": "circle", "cx": 0.5, "cy": 0.315, "r": 0.165}
                    ],
                }
            ],
        }
        dense_issues = [
            {
                "type": "background_leak",
                "start": start,
                "end": end,
                "suggested_action": "adjust_regions",
                "safe_to_apply": True,
                "material_present": True,
                "suggested_regions_keyframes": [
                    {"t": start, "regions_norm": [{"shape": "rect", **geometry}]}
                ],
            }
            for start, end, geometry in [
                (59.42, 59.58, {"x": 0.0, "y": 0.0, "w": 1.0, "h": 0.39}),
                (60.67, 60.83, {"x": 0.0, "y": 0.065, "w": 1.0, "h": 0.325}),
                (61.67, 61.83, {"x": 0.0, "y": 0.07, "w": 1.0, "h": 0.32}),
            ]
        ]

        preferred = precise_v1.prefer_dense_repairs([final_issue], dense_issues)

        self.assertEqual(len(preferred), 1)
        rewritten = preferred[0]
        self.assertEqual(rewritten["type"], "character_leak")
        self.assertTrue(rewritten["dense_geometry_override"])
        self.assertEqual(rewritten["end"], 61.83)
        self.assertEqual(
            rewritten["suggested_regions_keyframes"],
            [
                {
                    "t": 59.0,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.07, "w": 1.0, "h": 0.32}
                    ],
                },
                {
                    "t": 61.83,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.07, "w": 1.0, "h": 0.32}
                    ],
                },
            ],
        )

    def test_one_dense_rect_cannot_override_character_leak_circle(self) -> None:
        final_issue = {
            "type": "character_leak",
            "start": 59.0,
            "end": 62.0,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 59.0,
                    "regions_norm": [
                        {"shape": "circle", "cx": 0.5, "cy": 0.315, "r": 0.165}
                    ],
                }
            ],
        }
        dense_issue = {
            "type": "background_leak",
            "start": 60.67,
            "end": 60.83,
            "suggested_action": "adjust_regions",
            "safe_to_apply": True,
            "material_present": True,
            "suggested_regions_keyframes": [
                {
                    "t": 60.67,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.07, "w": 1.0, "h": 0.32}
                    ],
                }
            ],
        }

        preferred = precise_v1.prefer_dense_repairs([final_issue], [dense_issue])

        self.assertEqual(preferred, [final_issue, dense_issue])

    def test_precision_overtrim_repair_accepts_only_explicit_crop_expansions(self) -> None:
        issues = [
            {
                "type": "overtrimmed",
                "start": 28.7,
                "end": 28.95,
                "severity": "medium",
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": 28.7,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.0, "y": 0.055, "w": 1.0, "h": 0.345}
                        ],
                    }
                ],
            },
            {
                "type": "overtrimmed",
                "start": 54.6,
                "end": 58.0,
                "severity": "medium",
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": 54.6,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.024, "y": 0.03, "w": 0.952, "h": 0.36}
                        ],
                    }
                ],
            },
        ]

        selected = precise_v1.precision_overtrim_repair_issues(
            {"issues": issues},
            70.386,
        )

        self.assertEqual(selected, issues)

    def test_precision_overtrim_repair_rejects_mixed_or_hard_ad_findings(self) -> None:
        overtrim = {
            "type": "overtrimmed",
            "start": 54.6,
            "end": 58.0,
            "severity": "medium",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 54.6,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.024, "y": 0.03, "w": 0.952, "h": 0.36}
                    ],
                }
            ],
        }
        mixed = {
            "type": "subtitle_leak",
            "start": 12.0,
            "end": 13.0,
            "severity": "high",
            "suggested_action": "full_green",
        }
        hard_ad_only = {**overtrim, "start": 72.0, "end": 73.0}

        self.assertEqual(
            precise_v1.precision_overtrim_repair_issues(
                {"issues": [overtrim, mixed]},
                70.386,
            ),
            [],
        )
        self.assertEqual(
            precise_v1.precision_overtrim_repair_issues(
                {"issues": [hard_ad_only]},
                70.386,
            ),
            [],
        )

    def test_precision_material_repair_accepts_explicit_missing_and_timed_geometry(self) -> None:
        """Production job_af628dc0 may spend its one v8 repair on this set."""

        issues = [
            {
                "type": "missing_material",
                "start": 7.9,
                "end": 9.0,
                "severity": "high",
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": 7.9,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.25, "y": 0.05, "w": 0.5, "h": 0.35}
                        ],
                    },
                    {
                        "t": 8.96,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.25, "y": 0.05, "w": 0.5, "h": 0.35}
                        ],
                    },
                ],
            },
            {
                "type": "background_leak",
                "start": 25.42,
                "end": 26.4,
                "severity": "high",
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": 25.42,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.07, "y": 0.03, "w": 0.86, "h": 0.274}
                        ],
                    },
                    {
                        "t": 26.4,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.07, "y": 0.035, "w": 0.86, "h": 0.265},
                            {"shape": "rect", "x": 0.1, "y": 0.315, "w": 0.78, "h": 0.07},
                        ],
                    },
                ],
            },
        ]

        self.assertEqual(
            precise_v1.precision_material_repair_issues(
                {"pass": False, "issues": issues},
                39.271,
            ),
            issues,
        )

    def test_precision_material_repair_rejects_unsafe_or_implicit_findings(self) -> None:
        explicit = {
            "type": "missing_material",
            "start": 7.9,
            "end": 9.0,
            "severity": "high",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 7.9,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.25, "y": 0.05, "w": 0.5, "h": 0.35}
                    ],
                }
            ],
        }
        unsafe = (
            {**explicit, "type": "subtitle_leak"},
            {**explicit, "type": "character_leak"},
            {**explicit, "type": "wrong_region"},
            {**explicit, "suggested_action": "full_green"},
            {**explicit, "suggested_action": "manual_review"},
            {**explicit, "suggested_regions_keyframes": []},
        )
        for issue in unsafe:
            with self.subTest(issue=issue):
                self.assertEqual(
                    precise_v1.precision_material_repair_issues(
                        {"pass": False, "issues": [issue]},
                        39.271,
                    ),
                    [],
                )

        self.assertEqual(
            precise_v1.precision_material_repair_issues(
                {
                    "pass": False,
                    "issues": [
                        {**explicit, "start": 40.0, "end": 41.0}
                    ],
                },
                39.271,
            ),
            [],
        )

    def test_wrong_region_v8_only_removes_a_proven_extra_rectangle(self) -> None:
        primary = {"shape": "rect", "x": 0.038, "y": 0.068, "w": 0.924, "h": 0.324}
        extra = {"shape": "rect", "x": 0.75, "y": 0.575, "w": 0.19, "h": 0.107}
        plan = {
            "segments": [
                {
                    "start": start,
                    "end": end,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": start, "regions_norm": [primary, extra]},
                        {"t": end, "regions_norm": [primary, extra]},
                    ],
                }
                for start, end in ((3.0, 4.0), (4.0, 5.0), (5.0, 5.92))
            ]
        }
        issue = {
            "start": 3.0,
            "end": 5.92,
            "severity": "high",
            "type": "wrong_region",
            "description": "A second box captures a template-added logo sticker.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 4.5, "regions_norm": [primary]},
            ],
        }
        payload = {"pass": False, "issues": [issue]}

        self.assertEqual(
            precise_v1.precision_wrong_region_subtraction_issues(
                payload,
                plan,
                59.0,
            ),
            [issue],
        )
        selected, selected_issues = precise_v1.select_precision_repair_payload(
            payload,
            None,
            59.0,
            plan,
        )
        self.assertEqual(selected["issues"], [issue])
        self.assertEqual(selected_issues, [issue])

    def test_wrong_region_subtraction_rejects_addition_risk_and_mixed_findings(self) -> None:
        primary = {"shape": "rect", "x": 0.038, "y": 0.068, "w": 0.924, "h": 0.324}
        extra = {"shape": "rect", "x": 0.75, "y": 0.575, "w": 0.19, "h": 0.107}
        base_plan = {
            "segments": [
                {
                    "start": 3.0,
                    "end": 5.92,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 3.0, "regions_norm": [primary, extra]},
                        {"t": 5.92, "regions_norm": [primary, extra]},
                    ],
                }
            ]
        }
        base_issue = {
            "start": 3.0,
            "end": 5.92,
            "severity": "high",
            "type": "wrong_region",
            "description": "A second box captures a decorative logo sticker.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 4.5, "regions_norm": [primary]},
            ],
        }
        attacks = [
            (
                {"pass": False, "issues": [base_issue]},
                {
                    "segments": [
                        {
                            **base_plan["segments"][0],
                            "regions_keyframes": [
                                {"t": 3.0, "regions_norm": [primary]},
                                {"t": 5.92, "regions_norm": [primary]},
                            ],
                        }
                    ]
                },
            ),
            (
                {
                    "pass": False,
                    "issues": [
                        {
                            **base_issue,
                            "suggested_regions_keyframes": [
                                {
                                    "t": 4.5,
                                    "regions_norm": [
                                        {"shape": "rect", "x": 0.2, "y": 0.2, "w": 0.4, "h": 0.2}
                                    ],
                                }
                            ],
                        }
                    ],
                },
                base_plan,
            ),
            (
                {
                    "pass": False,
                    "issues": [
                        {**base_issue, "description": "The box captures a source subtitle."}
                    ],
                },
                base_plan,
            ),
            (
                {
                    "pass": False,
                    "issues": [
                        base_issue,
                        {**base_issue, "type": "background_leak"},
                    ],
                },
                base_plan,
            ),
            (
                {
                    "pass": False,
                    "issues": [
                        {
                            **base_issue,
                            "suggested_regions_keyframes": [
                                {
                                    "t": 4.5,
                                    "regions_norm": [
                                        {"shape": "circle", "cx": 0.5, "cy": 0.2, "r": 0.15}
                                    ],
                                }
                            ],
                        }
                    ],
                },
                base_plan,
            ),
        ]
        for payload, plan in attacks:
            with self.subTest(payload=payload, plan=plan):
                self.assertEqual(
                    precise_v1.precision_wrong_region_subtraction_issues(
                        payload,
                        plan,
                        59.0,
                    ),
                    [],
                )

    def test_final_character_crop_is_a_strict_existing_rectangle_contraction(self) -> None:
        current = {"shape": "rect", "x": 0.16, "y": 0.09, "w": 0.68, "h": 0.30}
        contracted = {"shape": "rect", "x": 0.16, "y": 0.09, "w": 0.68, "h": 0.26}
        plan = {
            "segments": [
                {
                    "start": 54.0,
                    "end": 54.92,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 54.0, "regions_norm": [current]},
                        {"t": 54.92, "regions_norm": [current]},
                    ],
                }
            ]
        }
        issue = {
            "start": 54.0,
            "end": 54.92,
            "severity": "high",
            "type": "character_leak",
            "description": "The bottom edge includes the top of Peter's head.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 54.5, "regions_norm": [contracted]},
            ],
        }

        self.assertEqual(
            precise_v1.final_character_contraction_repair_issues(
                {"pass": False, "issues": [issue]},
                plan,
                58.429,
            ),
            [issue],
        )

    def test_final_character_crop_rejects_non_contractive_or_unsafe_shapes(self) -> None:
        current = {"shape": "rect", "x": 0.16, "y": 0.09, "w": 0.68, "h": 0.30}
        contracted = {"shape": "rect", "x": 0.16, "y": 0.09, "w": 0.68, "h": 0.26}
        plan = {
            "segments": [
                {
                    "start": 54.0,
                    "end": 54.92,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 54.0, "regions_norm": [current]},
                        {"t": 54.92, "regions_norm": [current]},
                    ],
                }
            ]
        }
        issue = {
            "start": 54.0,
            "end": 54.92,
            "severity": "high",
            "type": "character_leak",
            "description": "The bottom edge includes a character head.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 54.5, "regions_norm": [contracted]},
            ],
        }
        attacks = (
            {**issue, "type": "subtitle_leak"},
            {
                **issue,
                "suggested_regions_keyframes": [
                    {"t": 54.5, "regions_norm": [current]},
                ],
            },
            {
                **issue,
                "suggested_regions_keyframes": [
                    {
                        "t": 54.5,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.10, "y": 0.05, "w": 0.80, "h": 0.35}
                        ],
                    },
                ],
            },
            {
                **issue,
                "suggested_regions_keyframes": [
                    {
                        "t": 54.5,
                        "regions_norm": [
                            {
                                "shape": "rect",
                                "x": 0.155,
                                "y": 0.09,
                                "w": 0.68,
                                "h": 0.26,
                            }
                        ],
                    },
                ],
            },
            {
                **issue,
                "suggested_regions_keyframes": [
                    {
                        "t": 54.5,
                        "regions_norm": [
                            {"shape": "circle", "cx": 0.5, "cy": 0.2, "r": 0.12}
                        ],
                    },
                ],
            },
            {
                **issue,
                "suggested_regions_keyframes": [
                    {"t": 54.2, "regions_norm": [contracted]},
                    {"t": 54.7, "regions_norm": [contracted]},
                ],
            },
            {**issue, "start": 58.5, "end": 59.0},
        )
        for attack in attacks:
            with self.subTest(attack=attack):
                self.assertEqual(
                    precise_v1.final_character_contraction_repair_issues(
                        {"pass": False, "issues": [attack]},
                        plan,
                        58.429,
                    ),
                    [],
                )
        self.assertEqual(
            precise_v1.final_character_contraction_repair_issues(
                {"pass": False, "issues": [issue, issue]},
                plan,
                58.429,
            ),
            [],
        )

    def test_final_mixed_crop_accepts_two_disjoint_production_contractions(self) -> None:
        wide = {"shape": "rect", "x": 0.038, "y": 0.068, "w": 0.924, "h": 0.324}
        narrow = {**wide, "w": 0.71}
        tall = {"shape": "rect", "x": 0.16, "y": 0.09, "w": 0.68, "h": 0.26}
        shorter = {**tall, "h": 0.235}
        plan = {
            "segments": [
                {
                    "start": 3.0,
                    "end": 4.0,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 3.0, "regions_norm": [wide]},
                        {"t": 4.0, "regions_norm": [wide]},
                    ],
                },
                {
                    "start": 4.0,
                    "end": 5.92,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 4.0, "regions_norm": [wide]},
                        {"t": 5.92, "regions_norm": [wide]},
                    ],
                },
                {
                    "start": 54.0,
                    "end": 54.92,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 54.0, "regions_norm": [tall]},
                        {"t": 54.92, "regions_norm": [tall]},
                    ],
                },
            ]
        }
        background = {
            "type": "background_leak",
            "start": 3.0,
            "end": 5.92,
            "description": "The panel rectangle is too wide.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 3.0, "regions_norm": [narrow]},
                {"t": 5.92, "regions_norm": [narrow]},
            ],
        }
        character = {
            "type": "character_leak",
            "start": 54.0,
            "end": 54.92,
            "description": "The top of the cartoon character head reaches the edge.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 54.0, "regions_norm": [shorter]},
                {"t": 54.92, "regions_norm": [shorter]},
            ],
        }

        self.assertEqual(
            precise_v1.final_mixed_contraction_repair_issues(
                {"pass": False, "issues": [background, character]},
                plan,
                58.429,
            ),
            [background, character],
        )

    def test_final_mixed_crop_rejects_general_or_temporal_repair(self) -> None:
        current = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.7, "h": 0.3}
        contracted = {**current, "w": 0.6}
        plan = {
            "segments": [
                {
                    "start": 3.0,
                    "end": 5.0,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 3.0, "regions_norm": [current]},
                        {"t": 5.0, "regions_norm": [current]},
                    ],
                },
                {
                    "start": 10.0,
                    "end": 11.0,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 10.0, "regions_norm": [current]},
                        {"t": 11.0, "regions_norm": [current]},
                    ],
                },
            ]
        }
        background = {
            "type": "background_leak",
            "start": 3.0,
            "end": 5.0,
            "description": "The panel crop is too wide.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 3.0, "regions_norm": [contracted]},
                {"t": 5.0, "regions_norm": [contracted]},
            ],
        }
        character = {
            "type": "character_leak",
            "start": 10.0,
            "end": 11.0,
            "description": "A character face reaches the edge.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 10.0, "regions_norm": [contracted]},
                {"t": 11.0, "regions_norm": [contracted]},
            ],
        }
        attacks = (
            [background],
            [{**background, "type": "subtitle_leak"}, character],
            [{**background, "description": "A creator face leaks."}, character],
            [
                {
                    **background,
                    "suggested_regions_keyframes": [
                        {"t": 3.0, "regions_norm": [contracted]},
                        {"t": 5.0, "regions_norm": [{**contracted, "w": 0.55}]},
                    ],
                },
                character,
            ],
            [
                {**background, "start": 10.2, "end": 10.8},
                character,
            ],
            [
                {
                    **background,
                    "suggested_regions_keyframes": [
                        {"t": 3.0, "regions_norm": [{**current, "w": 0.75}]}
                    ],
                },
                character,
            ],
        )
        for issues in attacks:
            with self.subTest(issues=issues):
                self.assertEqual(
                    precise_v1.final_mixed_contraction_repair_issues(
                        {"pass": False, "issues": issues},
                        plan,
                        58.429,
                    ),
                    [],
                )

    def test_inverse_geometry_conflict_accepts_exact_contract_restore_pair(self) -> None:
        wide = {"shape": "rect", "x": 0.038, "y": 0.068, "w": 0.924, "h": 0.324}
        narrow = {"shape": "rect", "x": 0.038, "y": 0.068, "w": 0.71, "h": 0.324}
        restore = {"shape": "rect", "x": 0.04, "y": 0.07, "w": 0.92, "h": 0.32}
        previous_plan = {
            "segments": [
                {
                    "start": 3.0,
                    "end": 5.92,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 3.0, "regions_norm": [wide]},
                        {"t": 5.92, "regions_norm": [wide]},
                    ],
                }
            ]
        }
        current_plan = {
            "segments": [
                {
                    "start": 3.0,
                    "end": 5.92,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {"t": 3.0, "regions_norm": [narrow]},
                        {"t": 5.92, "regions_norm": [narrow]},
                    ],
                }
            ]
        }
        prior = {
            "type": "background_leak",
            "start": 3.0,
            "end": 5.92,
            "description": "The crop is too wide.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 3.0, "regions_norm": [narrow]},
                {"t": 5.92, "regions_norm": [narrow]},
            ],
        }
        inverse = {
            "type": "overtrimmed",
            "start": 3.0,
            "end": 5.92,
            "description": "The right-side GPU graphs were cropped out.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 3.0, "regions_norm": [restore]},
            ],
        }

        self.assertEqual(
            precise_v1.final_inverse_geometry_conflict_repair_issues(
                {"pass": False, "issues": [prior]},
                {"pass": False, "issues": [inverse]},
                previous_plan,
                current_plan,
                58.429,
            ),
            [inverse],
        )

    def test_inverse_geometry_conflict_rejects_unproven_or_risky_restore(self) -> None:
        wide = {"shape": "rect", "x": 0.04, "y": 0.07, "w": 0.92, "h": 0.32}
        narrow = {**wide, "w": 0.71}
        previous_plan = {
            "frames": [{"time_sec": 3.0, "action": "keep_regions", "regions_norm": [wide]}]
        }
        current_plan = {
            "frames": [{"time_sec": 3.0, "action": "keep_regions", "regions_norm": [narrow]}]
        }
        prior = {
            "type": "background_leak",
            "start": 3.0,
            "end": 5.0,
            "description": "The crop is too wide.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [{"t": 3.0, "regions_norm": [narrow]}],
        }
        inverse = {
            "type": "overtrimmed",
            "start": 3.0,
            "end": 5.0,
            "description": "The content is cropped.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [{"t": 3.0, "regions_norm": [wide]}],
        }
        attacks = (
            ({"pass": False, "issues": []}, {"pass": False, "issues": [inverse]}),
            ({"pass": False, "issues": [prior]}, {"pass": False, "issues": [{**inverse, "type": "subtitle_leak"}]}),
            ({"pass": False, "issues": [prior]}, {"pass": False, "issues": [{**inverse, "description": "A creator face was cropped."}]}),
            (
                {"pass": False, "issues": [prior]},
                {
                    "pass": False,
                    "issues": [
                        {
                            **inverse,
                            "suggested_regions_keyframes": [
                                {"t": 3.0, "regions_norm": [{**wide, "x": 0.0, "w": 1.0}]}
                            ],
                        }
                    ],
                },
            ),
            ({"pass": False, "issues": [prior]}, {"pass": False, "issues": [inverse, inverse]}),
        )
        for previous_qa, current_qa in attacks:
            with self.subTest(current_qa=current_qa):
                self.assertEqual(
                    precise_v1.final_inverse_geometry_conflict_repair_issues(
                        previous_qa,
                        current_qa,
                        previous_plan,
                        current_plan,
                        58.429,
                    ),
                    [],
                )

    def test_dense_truth_clips_broad_restore_and_retimes_second_panel(self) -> None:
        qa = {
            "pass": False,
            "issues": [
                {
                    "type": "missing_material",
                    "start": 7.9,
                    "end": 9.0,
                    "severity": "high",
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 7.9,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.25, "y": 0.05, "w": 0.5, "h": 0.35}
                            ],
                        }
                    ],
                },
                {
                    "type": "background_leak",
                    "start": 25.42,
                    "end": 26.4,
                    "severity": "high",
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 25.42,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.07, "y": 0.03, "w": 0.86, "h": 0.274}
                            ],
                        },
                        {
                            "t": 26.4,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.07, "y": 0.035, "w": 0.86, "h": 0.265},
                                {"shape": "rect", "x": 0.1, "y": 0.315, "w": 0.78, "h": 0.07},
                            ],
                        },
                    ],
                },
            ],
        }
        dense = {
            "frames": [
                {
                    "time_sec": 7.795,
                    "repair": {"material_present": True, "needed": False},
                },
                {
                    "time_sec": 8.0,
                    "repair": {"material_present": True, "needed": False},
                },
                {
                    "time_sec": 8.06,
                    "repair": {
                        "material_present": False,
                        "needed": True,
                        "action": "full_green",
                    },
                },
                {
                    "time_sec": 8.25,
                    "repair": {
                        "material_present": False,
                        "needed": True,
                        "action": "full_green",
                    },
                },
                {
                    "time_sec": 25.315,
                    "repair": {
                        "material_present": True,
                        "needed": True,
                        "action": "keep_regions",
                        "regions_norm": [
                            {"shape": "rect", "x": 0.068, "y": 0.034, "w": 0.864, "h": 0.265}
                        ],
                    },
                },
                {
                    "time_sec": 25.58,
                    "repair": {
                        "material_present": True,
                        "needed": True,
                        "action": "keep_regions",
                        "regions_norm": [
                            {"shape": "rect", "x": 0.07, "y": 0.03, "w": 0.86, "h": 0.274},
                            {"shape": "rect", "x": 0.1, "y": 0.304, "w": 0.8, "h": 0.082},
                        ],
                    },
                },
            ]
        }

        constrained = precise_v1.dense_constrained_precision_repair_payload(
            qa,
            dense,
            39.271,
        )

        missing, leak = constrained["issues"]
        self.assertEqual((missing["start"], missing["end"]), (7.9, 8.06))
        self.assertEqual(
            [row["t"] for row in missing["suggested_regions_keyframes"]],
            [7.9, 8.06],
        )
        self.assertEqual(leak["start"], 25.315)
        self.assertEqual(
            [row["t"] for row in leak["suggested_regions_keyframes"]],
            [25.315, 25.58],
        )
        self.assertTrue(
            constrained["meta"]["dense_constrained_precision_repair"]["applied"]
        )

        selected, selected_issues = precise_v1.select_precision_repair_payload(
            qa,
            dense,
            39.271,
        )
        self.assertEqual(selected_issues, selected["issues"])

    def test_mixed_precision_repair_requires_dense_evidence(self) -> None:
        mixed = {
            "pass": False,
            "issues": [
                {
                    "type": "missing_material",
                    "start": 7.9,
                    "end": 9.0,
                    "severity": "high",
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 7.9,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.25, "y": 0.05, "w": 0.5, "h": 0.35}
                            ],
                        }
                    ],
                }
            ],
        }
        _payload, issues = precise_v1.select_precision_repair_payload(
            mixed,
            None,
            39.271,
        )
        self.assertEqual(issues, [])

        pure_overtrim = {
            "pass": False,
            "issues": [
                {
                    "type": "overtrimmed",
                    "start": 4.0,
                    "end": 4.3,
                    "severity": "medium",
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 4.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.3}
                            ],
                        }
                    ],
                }
            ],
        }
        _payload, issues = precise_v1.select_precision_repair_payload(
            pure_overtrim,
            None,
            39.271,
        )
        self.assertEqual(issues, pure_overtrim["issues"])

    def test_mixed_precision_repair_requires_dense_evidence_for_every_issue(self) -> None:
        missing = {
            "type": "missing_material",
            "start": 7.9,
            "end": 9.0,
            "severity": "high",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 7.9,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.25, "y": 0.05, "w": 0.5, "h": 0.35}
                    ],
                }
            ],
        }
        leak_without_dense_support = {
            "type": "background_leak",
            "start": 25.42,
            "end": 26.4,
            "severity": "high",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 25.42,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.07, "y": 0.03, "w": 0.86, "h": 0.274}
                    ],
                }
            ],
        }
        dense_for_missing_only = {
            "frames": [
                {"time_sec": 8.0, "repair": {"material_present": True, "needed": False}},
                {
                    "time_sec": 8.06,
                    "repair": {
                        "material_present": False,
                        "needed": True,
                        "action": "full_green",
                    },
                },
            ]
        }

        _payload, issues = precise_v1.select_precision_repair_payload(
            {"pass": False, "issues": [missing, leak_without_dense_support]},
            dense_for_missing_only,
            39.271,
        )

        self.assertEqual(issues, [])

    def test_dense_plan_restores_every_large_omission_without_expanding_dirty_edges(self) -> None:
        rect_a = {"shape": "rect", "x": 0.03, "y": 0.12, "w": 0.94, "h": 0.31}
        rect_b = {"shape": "rect", "x": 0.15, "y": 0.05, "w": 0.7, "h": 0.39}
        rect_c = {"shape": "rect", "x": 0.21, "y": 0.15, "w": 0.59, "h": 0.28}
        rect_c_clean = {"shape": "rect", "x": 0.22, "y": 0.16, "w": 0.56, "h": 0.26}
        issues = [
            {
                "type": "missing_material",
                "start": 8.8,
                "end": 13.1,
                "severity": "high",
                "suggested_action": "keep_regions",
                "suggested_regions_keyframes": [
                    {"t": 10.0, "regions_norm": [rect_a]},
                    {"t": 12.5, "regions_norm": [rect_c]},
                ],
            },
            {
                "type": "missing_material",
                "start": 20.3,
                "end": 25.1,
                "severity": "high",
                "suggested_action": "keep_regions",
                "suggested_regions_keyframes": [
                    {"t": 20.8, "regions_norm": [rect_b]},
                    {"t": 24.0, "regions_norm": [rect_c]},
                ],
            },
        ]
        dense = {
            "frames": [
                {
                    "time_sec": 9.2,
                    "repair": {
                        "needed": True,
                        "action": "keep_regions",
                        "regions_norm": [rect_a],
                        "material_present": True,
                        "background_present": False,
                    },
                },
                {
                    "time_sec": 9.45,
                    "repair": {
                        "needed": True,
                        "action": "keep_regions",
                        "regions_norm": [rect_a],
                        "material_present": True,
                        "background_present": False,
                    },
                },
                {
                    "time_sec": 9.7,
                    "repair": {
                        "needed": True,
                        "action": "keep_regions",
                        "regions_norm": [rect_a],
                        "material_present": True,
                        "background_present": False,
                    },
                },
                {
                    "time_sec": 11.8,
                    "repair": {
                        "material_present": False,
                        "background_present": False,
                        "needed": True,
                        "action": "full_green",
                    },
                },
                {
                    "time_sec": 20.4,
                    "pass": True,
                    "repair": {"material_present": True, "background_present": False},
                },
                {
                    "time_sec": 23.3,
                    "repair": {
                        "material_present": True,
                        "background_present": False,
                        "needed": True,
                        "action": "keep_regions",
                        "regions_norm": [rect_c_clean],
                    },
                },
                {
                    "time_sec": 23.55,
                    "pass": True,
                    "repair": {"material_present": True, "background_present": False},
                },
                {
                    "time_sec": 23.8,
                    "pass": True,
                    "repair": {"material_present": True, "background_present": False},
                },
                {
                    "time_sec": 24.05,
                    "pass": True,
                    "repair": {"material_present": True, "background_present": False},
                },
            ]
        }
        dense_plan = {
            "frames": [
                {"time_sec": 9.0, "action": "keep_regions", "regions_norm": [rect_a]},
                {"time_sec": 11.0, "action": "keep_regions", "regions_norm": [rect_a]},
                {"time_sec": 20.0, "action": "keep_regions", "regions_norm": [rect_b]},
                {"time_sec": 23.0, "action": "keep_regions", "regions_norm": [rect_c]},
                {"time_sec": 24.0, "action": "keep_regions", "regions_norm": [rect_c]},
            ]
        }

        selected, selected_issues = precise_v1.select_precision_repair_payload(
            {"pass": False, "issues": issues},
            dense,
            63.333,
            dense_plan_payload=dense_plan,
        )

        self.assertEqual(len(selected_issues), 2)
        events = selected["meta"]["dense_constrained_precision_repair"]["events"]
        self.assertEqual(len(events), 2)
        first, second = selected_issues
        self.assertEqual((first["start"], first["end"]), (9.19, 9.71))
        self.assertEqual((second["start"], second["end"]), (23.29, 24.06))
        second_keyframes = second["suggested_regions_keyframes"]
        self.assertIn(
            rect_c_clean,
            [region for row in second_keyframes for region in row["regions_norm"]],
        )

    def test_dense_noop_consensus_requires_three_independent_clean_samples(self) -> None:
        rect = {"shape": "rect", "x": 0.1, "y": 0.15, "w": 0.8, "h": 0.25}
        issue = {
            "type": "missing_material",
            "start": 1.0,
            "end": 3.0,
            "severity": "high",
            "suggested_action": "keep_regions",
            "suggested_regions_keyframes": [
                {"t": 1.0, "regions_norm": [rect]},
                {"t": 3.0, "regions_norm": [rect]},
            ],
        }

        def clean_frame(time_sec: float) -> dict[str, object]:
            return {
                "time_sec": time_sec,
                "pass": True,
                "score": 100.0,
                "repair": {
                    "needed": False,
                    "action": "none",
                    "material_present": True,
                    "background_present": False,
                    "safe_to_apply": True,
                    "material_integrity_score": 100.0,
                    "background_leak_score": 100.0,
                },
            }

        plan = {
            "frames": [
                {"time_sec": 1.0, "action": "keep_regions", "regions_norm": [rect]},
                {"time_sec": 3.0, "action": "keep_regions", "regions_norm": [rect]},
            ]
        }
        two_samples = {"frames": [clean_frame(1.2), clean_frame(1.45)]}
        _payload, selected = precise_v1.select_precision_repair_payload(
            {"pass": False, "issues": [issue]},
            two_samples,
            10.0,
            dense_plan_payload=plan,
        )
        self.assertEqual(selected, [])

        three_samples = {
            "frames": [*two_samples["frames"], clean_frame(1.7)]
        }
        payload, selected = precise_v1.select_precision_repair_payload(
            {"pass": False, "issues": [issue]},
            three_samples,
            10.0,
            dense_plan_payload=plan,
        )
        self.assertEqual(len(selected), 1)
        self.assertEqual((selected[0]["start"], selected[0]["end"]), (1.19, 1.71))
        self.assertTrue(
            payload["meta"]["dense_constrained_precision_repair"]["applied"]
        )

    def test_v8_dense_noop_geometry_accepts_exact_production_shape(self) -> None:
        rect_start = {"shape": "rect", "x": 0.125, "y": 0.095, "w": 0.75, "h": 0.29}
        rect_menu = {"shape": "rect", "x": 0.16, "y": 0.035, "w": 0.65, "h": 0.357}
        rect_top = {"shape": "rect", "x": 0.068, "y": 0.034, "w": 0.864, "h": 0.265}
        split_menu = [
            {"shape": "rect", "x": 0.235, "y": 0.035, "w": 0.555, "h": 0.335},
            {"shape": "rect", "x": 0.16, "y": 0.37, "w": 0.275, "h": 0.04},
        ]
        split_netsh = [
            {"shape": "rect", "x": 0.07, "y": 0.03, "w": 0.86, "h": 0.274},
            {"shape": "rect", "x": 0.1, "y": 0.304, "w": 0.8, "h": 0.082},
        ]
        plan = {
            "frames": [
                {"time_sec": 17.8, "action": "keep_regions", "regions_norm": [rect_start]},
                {
                    "time_sec": 17.9,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.155, "y": 0.096, "w": 0.69, "h": 0.282}
                    ],
                },
                {"time_sec": 23.0, "action": "keep_regions", "regions_norm": [rect_menu]},
                {"time_sec": 23.21, "action": "keep_regions", "regions_norm": split_menu},
                {"time_sec": 25.42, "action": "keep_regions", "regions_norm": [rect_top]},
                {"time_sec": 25.58, "action": "keep_regions", "regions_norm": split_netsh},
            ]
        }
        dense_plan = {"frames": list(plan["frames"])}
        issues = [
            {
                "type": "overtrimmed",
                "start": 17.8,
                "end": 18.0,
                "severity": "medium",
                "description": "The rectangle is too narrow.",
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [{"t": 17.8, "regions_norm": [rect_start]}],
            },
            {
                "type": "overtrimmed",
                "start": 23.0,
                "end": 23.58,
                "severity": "high",
                "description": "The menu was split incorrectly.",
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [{"t": 23.0, "regions_norm": [rect_menu]}],
            },
            {
                "type": "background_leak",
                "start": 25.42,
                "end": 26.0,
                "severity": "high",
                "description": "The secondary lower rectangle appears prematurely.",
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": 25.42,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.07, "y": 0.03, "w": 0.86, "h": 0.274}
                        ],
                    }
                ],
            },
        ]
        dense = {
            "frames": [
                {
                    "time_sec": 17.9,
                    "pass": True,
                    "score": 100,
                    "issues": [],
                    "repair": {
                        "needed": False,
                        "material_present": True,
                        "background_present": False,
                        "safe_to_apply": True,
                    },
                },
                {
                    "time_sec": 23.21,
                    "pass": False,
                    "score": 40,
                    "repair": {
                        "needed": True,
                        "action": "keep_regions",
                        "regions_norm": split_menu,
                        "material_present": True,
                        "safe_to_apply": True,
                    },
                },
                {
                    "time_sec": 25.58,
                    "pass": True,
                    "score": 100,
                    "repair": {
                        "needed": True,
                        "action": "keep_regions",
                        "regions_norm": split_netsh,
                        "material_present": True,
                        "safe_to_apply": True,
                    },
                },
            ]
        }

        resolved = precise_v1.accept_v8_dense_noop_geometry_warnings(
            {"pass": False, "issues": issues},
            selected_plan_payload=plan,
            dense_frame_payload=dense,
            dense_plan_payload=dense_plan,
            hard_ad_start_sec=39.271,
        )

        self.assertTrue(resolved["pass"])
        self.assertEqual(resolved["issues"], [])
        self.assertEqual(
            resolved["meta"]["v8_dense_noop_geometry_warnings"]["issue_count"],
            3,
        )

    def test_v8_dense_noop_geometry_rejects_risk_or_unmatched_geometry(self) -> None:
        rect = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.5, "h": 0.3}
        plan = {
            "frames": [
                {"time_sec": 2.0, "action": "keep_regions", "regions_norm": [rect]},
            ]
        }
        issue = {
            "type": "overtrimmed",
            "start": 2.0,
            "end": 2.2,
            "severity": "high",
            "description": "The card is cropped.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [{"t": 2.0, "regions_norm": [rect]}],
        }
        dense = {
            "frames": [
                {
                    "time_sec": 2.1,
                    "pass": True,
                    "score": 100,
                    "issues": [],
                    "repair": {
                        "needed": False,
                        "material_present": True,
                        "background_present": False,
                        "safe_to_apply": True,
                    },
                }
            ]
        }

        attacks = (
            {**issue, "type": "subtitle_leak"},
            {**issue, "description": "A source character face is cropped."},
            {
                **issue,
                "suggested_regions_keyframes": [
                    {
                        "t": 2.0,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.7, "h": 0.3}
                        ],
                    }
                ],
            },
            {**issue, "start": 39.3, "end": 39.5},
        )
        for attack in attacks:
            with self.subTest(attack=attack):
                resolved = precise_v1.accept_v8_dense_noop_geometry_warnings(
                    {"pass": False, "issues": [attack]},
                    selected_plan_payload=plan,
                    dense_frame_payload=dense,
                    dense_plan_payload=plan,
                    hard_ad_start_sec=39.271,
                )
                self.assertFalse(resolved["pass"])

    def test_repeated_dense_rect_samples_downgrade_false_circle_leak(self) -> None:
        qa = {
            "overall_score": 85,
            "pass": False,
            "summary": "The rectangular spyware card should be a circle.",
            "issues": [
                {
                    "type": "background_leak",
                    "start": 60.08,
                    "end": 62.0,
                    "severity": "high",
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 60.08,
                            "regions_norm": [
                                {"shape": "circle", "cx": 0.5, "cy": 0.23, "r": 0.285}
                            ],
                        }
                    ],
                }
            ],
        }
        dense = {
            "issues": [
                {
                    "type": "background_leak",
                    "start": start,
                    "end": end,
                    "safe_to_apply": True,
                    "material_present": True,
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {"t": start, "regions_norm": [{"shape": "rect", **rect}]},
                        {"t": end, "regions_norm": [{"shape": "rect", **rect}]},
                    ],
                }
                for start, end, rect in [
                    (59.42, 59.58, {"x": 0.0, "y": 0.0, "w": 1.0, "h": 0.39}),
                    (60.67, 60.83, {"x": 0.0, "y": 0.065, "w": 1.0, "h": 0.325}),
                    (61.67, 61.83, {"x": 0.0, "y": 0.07, "w": 1.0, "h": 0.32}),
                ]
            ]
        }

        resolved = precise_v1.accept_contextually_verified_rect_warning(qa, dense)

        self.assertTrue(resolved["pass"])
        self.assertEqual(resolved["issues"], [])
        warning = resolved["meta"]["contextually_verified_rect_warning"]
        self.assertEqual(warning["dense_sample_count"], 3)
        self.assertEqual(warning["dense_overlapping_count"], 2)

    def test_rect_warning_never_waives_mixed_or_weak_evidence(self) -> None:
        circle_issue = {
            "type": "background_leak",
            "start": 60.08,
            "end": 62.0,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {"t": 60.08, "regions_norm": [{"shape": "circle", "cx": 0.5, "cy": 0.23, "r": 0.2}]}
            ],
        }
        mixed = {
            "overall_score": 95,
            "pass": False,
            "issues": [circle_issue, {"type": "subtitle_leak", "start": 5.0, "end": 6.0}],
        }
        weak_dense = {
            "issues": [
                {
                    "type": "background_leak",
                    "start": 60.67,
                    "end": 60.83,
                    "safe_to_apply": True,
                    "material_present": True,
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {"t": 60.67, "regions_norm": [{"shape": "rect", "x": 0, "y": 0.07, "w": 1, "h": 0.32}]},
                        {"t": 60.83, "regions_norm": [{"shape": "rect", "x": 0, "y": 0.07, "w": 1, "h": 0.32}]},
                    ],
                }
            ]
        }

        self.assertEqual(
            precise_v1.accept_contextually_verified_rect_warning(mixed, weak_dense),
            mixed,
        )
        single = {"overall_score": 85, "pass": False, "issues": [circle_issue]}
        self.assertEqual(
            precise_v1.accept_contextually_verified_rect_warning(single, weak_dense),
            single,
        )
        mislabeled_character = {
            "overall_score": 90,
            "pass": False,
            "summary": "A source character face remains in the rectangle.",
            "issues": [{**circle_issue, "description": "Visible creator person."}],
        }
        self.assertEqual(
            precise_v1.accept_contextually_verified_rect_warning(
                mislabeled_character,
                {"issues": weak_dense["issues"] * 3},
            ),
            mislabeled_character,
        )

    def test_three_clean_dense_samples_accept_unchanged_rect_card_warning(self) -> None:
        qa = {
            "overall_score": 75,
            "pass": False,
            "summary": "Other extraction classes are clean.",
            "issues": [
                {
                    "type": "background_leak",
                    "severity": "high",
                    "start": 45.0,
                    "end": 46.92,
                    "description": "The solid card background was mistaken for gameplay.",
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 45.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.18, "y": 0.15, "w": 0.64, "h": 0.18}
                            ],
                        }
                    ],
                }
            ],
        }
        clean_repair = {
            "needed": False,
            "material_present": True,
            "background_present": False,
            "safe_to_apply": True,
            "material_integrity_score": 100.0,
            "background_leak_score": 100.0,
        }
        dense = {
            "issues": [],
            "frames": [
                {
                    "time_sec": time_sec,
                    "pass": True,
                    "score": 100.0,
                    "issues": [],
                    "repair": clean_repair,
                }
                for time_sec in (45.5, 45.875, 46.88)
            ],
        }
        reference = {
            "segments": [
                {
                    "start": 45.0,
                    "end": 47.0,
                    "action": "keep_regions",
                    "regions_keyframes": [
                        {
                            "t": 45.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.05, "y": 0.115, "w": 0.9, "h": 0.27}
                            ],
                        }
                    ],
                }
            ]
        }
        selected = {
            "segments": [
                {
                    **reference["segments"][0],
                    "end": 46.92,
                }
            ]
        }

        resolved = precise_v1.accept_dense_verified_clean_rect_warning(
            qa,
            dense,
            selected_plan_payload=selected,
            dense_plan_payload=reference,
        )

        self.assertTrue(resolved["pass"])
        self.assertEqual(resolved["issues"], [])
        warning = resolved["meta"]["dense_verified_clean_rect_warning"]
        self.assertEqual(warning["dense_clean_sample_count"], 3)
        self.assertEqual(warning["dense_clean_sample_times"], [45.5, 45.875, 46.88])
        mismatched_reference = {
            "frames": [
                {
                    "time_sec": 45.0,
                    "action": "full_green",
                    "regions_norm": [],
                }
            ]
        }
        resolved_from_second_candidate = (
            precise_v1.accept_matching_dense_clean_rect_warning(
                qa,
                selected_plan_payload=selected,
                dense_evidence=[
                    (dense, mismatched_reference),
                    (dense, reference),
                ],
            )
        )
        self.assertTrue(resolved_from_second_candidate["pass"])
        self.assertEqual(
            resolved_from_second_candidate["meta"][
                "dense_verified_clean_evidence_index"
            ],
            2,
        )

    def test_dense_clean_warning_rejects_changed_geometry_or_risky_issue(self) -> None:
        issue = {
            "type": "background_leak",
            "start": 45.0,
            "end": 46.92,
            "description": "A source character remains around the card.",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 45.0,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.18, "y": 0.15, "w": 0.64, "h": 0.18}
                    ],
                }
            ],
        }
        qa = {"overall_score": 90, "pass": False, "issues": [issue]}
        dense = {
            "issues": [],
            "frames": [
                {
                    "time_sec": time_sec,
                    "pass": True,
                    "score": 100,
                    "issues": [],
                    "repair": {
                        "needed": False,
                        "material_present": True,
                        "background_present": False,
                        "safe_to_apply": True,
                        "material_integrity_score": 100,
                        "background_leak_score": 100,
                    },
                }
                for time_sec in (45.5, 45.875, 46.88)
            ],
        }
        reference = {
            "frames": [
                {
                    "time_sec": 45.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.05, "y": 0.115, "w": 0.9, "h": 0.27}
                    ],
                }
            ]
        }
        changed = {
            "frames": [
                {
                    "time_sec": 45.0,
                    "action": "keep_regions",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.18, "y": 0.15, "w": 0.64, "h": 0.18}
                    ],
                }
            ]
        }

        self.assertEqual(
            precise_v1.accept_dense_verified_clean_rect_warning(
                qa,
                dense,
                selected_plan_payload=reference,
                dense_plan_payload=reference,
            ),
            qa,
        )
        safe_qa = {**qa, "issues": [{**issue, "description": "Solid card background."}]}
        self.assertEqual(
            precise_v1.accept_dense_verified_clean_rect_warning(
                safe_qa,
                dense,
                selected_plan_payload=changed,
                dense_plan_payload=reference,
            ),
            safe_qa,
        )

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
            marker_payload = json.loads(marker.read_text(encoding="utf-8"))
            self.assertEqual(
                marker_payload["pipeline_sha256"],
                precise_v1._sha256_file(Path(precise_v1.__file__)),
            )

            current_plan = run_dir / f"{stem}_full_video_plan_v5_repaired.json"
            current_plan.write_text("{}", encoding="utf-8")
            precise_v1.ensure_hard_ad_scope_cache_version(run_dir, stem, 48.0)
            self.assertTrue(current_plan.exists())

    def test_zero_passthrough_policy_invalidates_old_scoped_qa_cache(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            run_dir = Path(tmp_dir)
            stem = "source"
            stale_qa = run_dir / "final_qa_v4"
            stale_qa.mkdir()
            (stale_qa / "result.json").write_text("{}", encoding="utf-8")
            (run_dir / ".hard_ad_qa_scope.json").write_text(
                json.dumps(
                    {
                        "version": 1,
                        "subtitle_passthrough_windows": [
                            {"start": 0.0, "end": 2.0}
                        ],
                    }
                ),
                encoding="utf-8",
            )

            precise_v1.ensure_hard_ad_scope_cache_version(
                run_dir,
                stem,
                None,
                [],
            )

            self.assertFalse(stale_qa.exists())
            marker = json.loads(
                (run_dir / ".hard_ad_qa_scope.json").read_text(encoding="utf-8")
            )
            self.assertEqual(
                marker["extraction_qa_scope_version"],
                precise_v1.EXTRACTION_QA_SCOPE_VERSION,
            )
            self.assertNotIn("subtitle_passthrough_windows", marker)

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

    def test_forced_delivery_never_overrides_broll_geometry_failure(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            video = Path(tmp_dir) / "video.mp4"
            plan = Path(tmp_dir) / "plan.json"
            video.write_bytes(b"video")
            plan.write_text("{}", encoding="utf-8")

            gate = precise_v1.forced_delivery_gate(
                {
                    "pass": False,
                    "summary": "Source background remains around the panel.",
                    "issues": [
                        {
                            "type": "background_leak",
                            "severity": "medium",
                        }
                    ],
                },
                video=video,
                plan=plan,
            )

            self.assertFalse(gate["release_ready"])
            self.assertFalse(gate["forced_delivery"])
            self.assertTrue(gate["broll_quality_blocked"])

    def test_safe_fallback_converts_repairable_failure_into_release_ready_delivery(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            video = root / "video.mp4"
            plan = root / "plan.json"
            negative_profile = root / "negative_profile.json"
            video.write_bytes(b"video")
            negative_profile.write_text("{}", encoding="utf-8")
            issue = {
                "type": "background_leak",
                "severity": "medium",
                "start": 0.1,
                "end": 0.5,
            }
            recovered, events = precise_v1.build_safe_fallback_plan(
                {
                    "frames": [
                        {
                            "time_sec": 0.0,
                            "action": "keep_regions",
                            "regions_norm": [
                                {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.4, "h": 0.4}
                            ],
                        },
                        {
                            "time_sec": 1.0,
                            "action": "keep_regions",
                            "regions_norm": [
                                {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.4, "h": 0.4}
                            ],
                        },
                    ]
                },
                [issue],
            )
            plan.write_text(json.dumps(recovered), encoding="utf-8")
            delivery = precise_v1.delivery_qa_after_safe_fallback(
                {"pass": False, "issues": [issue]},
                events,
            )

            gate = precise_v1.forced_delivery_gate(delivery, video=video, plan=plan)
            gate = precise_v1.constrain_release_gate(
                gate,
                qa_payload=delivery,
                negative_profile_path=negative_profile,
                dense_payload={"flagged_count": 0, "issues": []},
                selected_version="v6_safe_fallback",
            )

            self.assertTrue(delivery["pass"])
            self.assertTrue(gate["release_ready"])
            self.assertEqual(events[0]["strategy"], "source_card")

    def test_intentional_no_broll_v6_missing_material_releases(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            video = root / "v6.mp4"
            plan_path = root / "v6-plan.json"
            negative_profile = root / "negative-profile.json"
            video.write_bytes(b"video")
            plan_payload = {
                "segments": [
                    {
                        "start": 0.0,
                        "end": 32.98,
                        "action": "full_green",
                        "safe_fallback": "omit",
                    }
                ]
            }
            plan_path.write_text(json.dumps(plan_payload), encoding="utf-8")
            negative_profile.write_text("{}", encoding="utf-8")

            reconciled = precise_v1.finalize_safe_fallback_post_qa(
                {
                    "pass": True,
                    "issues": [],
                    "safe_fallback": {
                        "events": [
                            {
                                "strategy": "omit",
                                "start": 0.0,
                                "end": 32.9,
                            }
                        ]
                    },
                },
                {
                    "pass": False,
                    "summary": "B-roll is absent.",
                    "issues": [
                        {
                            "type": "missing_material",
                            "severity": "high",
                            "start": 0.0,
                            "end": 32.9,
                        }
                    ],
                },
                plan_payload=plan_payload,
            )
            gate = precise_v1.forced_delivery_gate(
                reconciled,
                video=video,
                plan=plan_path,
            )
            gate = precise_v1.constrain_release_gate(
                gate,
                qa_payload=reconciled,
                negative_profile_path=negative_profile,
                dense_payload={"flagged_count": 0, "issues": []},
                selected_version="v6_safe_fallback",
            )

            self.assertTrue(gate["release_ready"])
            self.assertFalse(gate["broll_quality_blocked"])
            self.assertEqual(gate["blocking_broll_issue_count"], 0)
            self.assertTrue(
                reconciled["safe_fallback"]["terminal_no_broll_delivery"]
            )

    def test_constrained_gate_cannot_hide_dense_broll_failure_behind_qa_pass(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            negative_profile = Path(tmp_dir) / "negative_profile.json"
            negative_profile.write_text("{}", encoding="utf-8")

            gate = precise_v1.constrain_release_gate(
                {"release_ready": True, "reason": "Final QA passed."},
                qa_payload={"pass": True, "issues": []},
                negative_profile_path=negative_profile,
                dense_payload={
                    "flagged_count": 1,
                    "issues": [
                        {
                            "type": "wrong_region",
                            "severity": "high",
                        }
                    ],
                },
                selected_version="v4",
            )

            self.assertFalse(gate["release_ready"])
            self.assertTrue(gate["broll_quality_blocked"])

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
        self.assertFalse(
            precise_v1.qa_has_creator_identity_leak(
                {
                    "pass": True,
                    "summary": (
                        "The extraction perfectly isolated the valid source panels while correctly "
                        "applying full_green to the template gameplay, subtitles, character overlays, "
                        "and the configured creator self-promotion card."
                    ),
                    "issues": [],
                }
            )
        )


if __name__ == "__main__":
    unittest.main()
