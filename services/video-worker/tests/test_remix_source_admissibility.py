from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402
from app.remix_source_admissibility import (  # noqa: E402
    REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
    REMIX_SOURCE_RELEASE_COVERAGE_RATIO,
    normalize_source_admissibility,
    required_clean_broll_sec,
    source_admissibility_report_is_valid,
    source_admissibility_block_reason,
)
import run_remix_source_admissibility as source_admission  # noqa: E402


class RemixSourceAdmissibilityPolicyTests(unittest.TestCase):
    def test_prompt_classifies_layers_instead_of_banning_content_categories(self) -> None:
        prompt = source_admission.build_prompt(60.0)[0]["text"]

        self.assertIn("Judge layer membership, not object category", prompt)
        self.assertIn("people", prompt)
        self.assertIn("naturally inside the subject footage are valid B-roll content", prompt)
        self.assertIn("Gameplay or a HUD that is itself the topic is not template gameplay", prompt)
        self.assertIn("Text that belongs inside a slide", prompt)
        self.assertIn("generation/editor tool watermark", prompt)
        self.assertIn("never infer a watermark merely from faint text", prompt)
        self.assertIn("dedicated creator/editor watermark check", prompt)
        self.assertIn("Pikachu shown with Pikachu footage", prompt)
        self.assertIn("their changing with the depicted Pokemon proves", prompt)
        self.assertIn("sameOverlayAcrossDifferentContentFrames", prompt)
        self.assertNotIn("faces, reaction overlays", prompt)
        self.assertGreaterEqual(source_admission.SOURCE_ADMISSION_REVIEW_WIDTH, 540)
        self.assertEqual(source_admission.SOURCE_ADMISSION_SEMANTIC_ATTEMPTS, 2)

    def test_required_duration_matches_master_publish_contract(self) -> None:
        self.assertEqual(required_clean_broll_sec(20.0), 4.0)
        self.assertEqual(required_clean_broll_sec(60.0), 9.0)
        self.assertEqual(required_clean_broll_sec(100.0), 12.0)

    def test_confident_source_with_enough_clean_material_passes(self) -> None:
        result = normalize_source_admissibility(
            {
                "admissible": True,
                "confidence": 94,
                "cleanExtractableBrollSecEstimate": 13.0,
                "cleanSegments": [
                    {
                        "start": 2.0,
                        "end": 15.0,
                        "content": "street interview and map UI",
                        "intrinsicContent": "person and labels belong to the report",
                        "excludedTemplateLayers": ["subtitle band", "gameplay"],
                        "watermarkCheck": "none visible",
                    }
                ],
                "summary": "Several clean static screenshots remain.",
                "blockingReasons": [],
            },
            content_duration_sec=80.0,
        )
        self.assertTrue(result["admissible"])
        self.assertEqual(result["requiredCleanBrollSec"], 12.0)
        self.assertEqual(
            result["segmentEvidence"],
            [
                {
                    "start": 2.0,
                    "end": 15.0,
                    "content": "street interview and map UI",
                    "intrinsicContent": "person and labels belong to the report",
                    "excludedTemplateLayers": ["subtitle band", "gameplay"],
                    "watermarkCheck": "none visible",
                }
            ],
        )

    def test_subject_labels_are_not_watermark_evidence(self) -> None:
        result = normalize_source_admissibility(
            {
                "admissible": True,
                "confidence": 95,
                "cleanSegments": [{"start": 3.0, "end": 14.0}],
                "blockingReasons": [
                    {
                        "type": "embedded_watermark",
                        "start": 0.0,
                        "end": 3.0,
                        "description": "Pikachu/Caterpie labels",
                        "layerEvidence": {
                            "observedPixels": "Pikachu, then Caterpie",
                            "screenPosition": "inside the Pokemon footage",
                            "temporalBehavior": "changes with the depicted Pokemon",
                            "intrinsicToDepictedSubject": True,
                            "recurringTemplateLayer": False,
                            "sameOverlayAcrossDifferentContentFrames": False,
                        },
                    }
                ],
            },
            content_duration_sec=20.0,
        )
        self.assertFalse(result["admissible"])
        self.assertIn("not proven unrelated", result["evidenceErrors"][0])

    def test_real_persistent_overlay_has_auditable_watermark_evidence(self) -> None:
        result = normalize_source_admissibility(
            {
                "admissible": True,
                "confidence": 95,
                "cleanSegments": [{"start": 3.0, "end": 14.0}],
                "blockingReasons": [
                    {
                        "type": "embedded_watermark",
                        "start": 0.0,
                        "end": 3.0,
                        "description": "fixed editor mark",
                        "layerEvidence": {
                            "observedPixels": "Runway logo",
                            "screenPosition": "top-left",
                            "temporalBehavior": "unchanged through unrelated shots",
                            "intrinsicToDepictedSubject": False,
                            "recurringTemplateLayer": True,
                            "sameOverlayAcrossDifferentContentFrames": True,
                        },
                    }
                ],
            },
            content_duration_sec=20.0,
        )
        self.assertTrue(result["admissible"])
        self.assertEqual(result["evidenceErrors"], [])

    def test_intrinsic_text_people_and_game_content_cannot_be_excluded_as_template(self) -> None:
        for reason_type in (
            "embedded_subtitles",
            "template_character_or_face",
            "template_gameplay",
            "template_only",
        ):
            with self.subTest(reason_type=reason_type):
                result = normalize_source_admissibility(
                    {
                        "admissible": True,
                        "confidence": 95,
                        "cleanSegments": [{"start": 3.0, "end": 14.0}],
                        "blockingReasons": [
                            {
                                "type": reason_type,
                                "start": 0.0,
                                "end": 3.0,
                                "description": "natural subject content",
                                "layerEvidence": {
                                    "observedPixels": "person, UI labels and game HUD",
                                    "screenPosition": "inside the subject panel",
                                    "temporalBehavior": "moves with the subject footage",
                                    "intrinsicToDepictedSubject": True,
                                    "recurringTemplateLayer": False,
                                    "sameOverlayAcrossDifferentContentFrames": False,
                                },
                            }
                        ],
                    },
                    content_duration_sec=20.0,
                )
                self.assertFalse(result["admissible"])
                self.assertTrue(result["evidenceErrors"])

    def test_provider_pass_cannot_override_insufficient_material_or_uncertainty(self) -> None:
        too_short = normalize_source_admissibility(
            {
                "admissible": True,
                "confidence": 95,
                "cleanExtractableBrollSecEstimate": 3.5,
                "cleanSegments": [{"start": 2.0, "end": 5.5}],
            },
            content_duration_sec=60.0,
        )
        uncertain = normalize_source_admissibility(
            {
                "admissible": True,
                "confidence": 40,
                "cleanExtractableBrollSecEstimate": 30.0,
                "cleanSegments": [{"start": 1.0, "end": 31.0}],
            },
            content_duration_sec=60.0,
        )
        self.assertFalse(too_short["admissible"])
        self.assertFalse(uncertain["admissible"])
        self.assertIn("at least 9.0s", source_admissibility_block_reason(too_short))

    def test_cached_report_requires_exact_segments_and_matching_duration_claim(self) -> None:
        incomplete = {
            "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
            "admissible": True,
            "confidence": 95,
            "requiredCleanBrollSec": 9.0,
            "cleanExtractableBrollSecEstimate": 20.0,
        }
        valid = {
            **incomplete,
            "cleanExtractableBrollSecEstimate": 9.0,
            "cleanSegments": [{"start": 1.0, "end": 10.0}],
        }
        self.assertFalse(
            source_admissibility_report_is_valid(incomplete, content_duration_sec=60.0)
        )
        self.assertTrue(
            source_admissibility_report_is_valid(valid, content_duration_sec=60.0)
        )


class RemixSourceAdmissibilityPipelineTests(unittest.TestCase):
    def test_post_selection_render_script_preserves_admission_evidence(self) -> None:
        script = (WORKER_ROOT / "run_apply_full_video_plan.py").read_text(encoding="utf-8")
        self.assertIn('if key not in {"frames", "segments", "temporal_region_tracking"}', script)
        self.assertIn('normalized_plan["frames"] = rows', script)

    def test_plan_constraint_only_keeps_admitted_source_and_hard_ad_tail(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    {
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "cleanSegments": [{"start": 2.0, "end": 4.0}],
                    }
                ),
                encoding="utf-8",
            )
            plan_path = root / "case.plan.json"
            plan_path.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "keep_regions", "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5}]},
                            {"time_sec": 2.0, "action": "keep_regions", "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5}]},
                            {"time_sec": 4.0, "action": "keep_regions", "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5}]},
                            {"time_sec": 6.0, "action": "keep_regions", "regions_norm": [{"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}]},
                        ]
                    }
                ),
                encoding="utf-8",
            )

            changed = pipeline.constrain_case_plan_to_admitted_source_segments(
                plan_path,
                work_dir=root,
                source_path=source,
                hard_ad_start_sec=6.0,
            )
            result = json.loads(plan_path.read_text(encoding="utf-8"))
            rows = {float(row["time_sec"]): row for row in result["frames"]}

            self.assertEqual(changed, 2)
            self.assertEqual(rows[0.0]["action"], "full_green")
            self.assertEqual(rows[2.0]["action"], "keep_regions")
            self.assertAlmostEqual(rows[2.0]["regions_norm"][0]["x"], 0.105)
            self.assertAlmostEqual(rows[2.0]["regions_norm"][0]["w"], 0.49)
            self.assertEqual(rows[4.0]["action"], "full_green")
            self.assertEqual(rows[6.0]["action"], "keep_regions")
            self.assertEqual(rows[6.0]["regions_norm"][0]["w"], 1.0)
            self.assertEqual(result["source_admissibility"]["backfilledCleanSegmentStarts"], 0)

    def test_qa_waives_only_missing_material_fully_outside_admitted_segments(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            plan = Path(tmp_dir) / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "cleanSegments": [{"start": 10.0, "end": 20.0}]
                        }
                    }
                ),
                encoding="utf-8",
            )
            result = pipeline.adjudicate_source_admissibility_qa(
                {
                    "pass": False,
                    "issues": [
                        {"start": 1.0, "end": 5.0, "type": "missing_material", "severity": "high"},
                        {"start": 12.0, "end": 15.0, "type": "background_leak", "severity": "high"},
                    ],
                },
                plan_path=plan,
                hard_ad_start_sec=30.0,
            )
            self.assertFalse(result["pass"])
            self.assertEqual([issue["type"] for issue in result["issues"]], ["background_leak"])
            self.assertEqual(
                len(result["meta"]["source_admissibility_adjudication"]["waivedMissingMaterial"]),
                1,
            )

    def test_clean_segment_start_backfills_first_verified_crop(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    {
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "cleanSegments": [{"start": 2.0, "end": 4.0}],
                    }
                ),
                encoding="utf-8",
            )
            plan = root / "plan.json"
            region = {"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.4}
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 2.8, "action": "keep_regions", "regions_norm": [region]},
                            {"time_sec": 4.0, "action": "full_green", "regions_norm": []},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            pipeline.constrain_case_plan_to_admitted_source_segments(
                plan,
                work_dir=root,
                source_path=source,
                hard_ad_start_sec=6.0,
            )
            rows = {
                float(row["time_sec"]): row
                for row in json.loads(plan.read_text(encoding="utf-8"))["frames"]
            }
            self.assertEqual(rows[2.0]["action"], "keep_regions")
            self.assertAlmostEqual(rows[2.0]["regions_norm"][0]["x"], 0.206)
            self.assertEqual(rows[4.0]["action"], "full_green")
            evidence = json.loads(plan.read_text(encoding="utf-8"))["source_admissibility"]
            self.assertEqual(evidence["backfilledCleanSegmentStarts"], 1)

    def test_realized_plan_must_retain_the_promised_clean_duration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    {
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 10.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [{"start": 2.0, "end": 6.0}],
                    }
                ),
                encoding="utf-8",
            )
            plan = root / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                            {
                                "time_sec": 4.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.4}
                                ],
                            },
                            {"time_sec": 6.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(RuntimeError, "only 2.000s"):
                pipeline.constrain_case_plan_to_admitted_source_segments(
                    plan,
                    work_dir=root,
                    source_path=source,
                    hard_ad_start_sec=10.0,
                )

    def test_intermediate_repair_records_shortfall_but_final_validation_blocks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    {
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 10.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [{"start": 2.0, "end": 6.0}],
                    }
                ),
                encoding="utf-8",
            )
            plan = root / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                            {
                                "time_sec": 4.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.4}
                                ],
                            },
                            {"time_sec": 6.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                        ]
                    }
                ),
                encoding="utf-8",
            )

            pipeline.constrain_case_plan_to_admitted_source_segments(
                plan,
                work_dir=root,
                source_path=source,
                hard_ad_start_sec=10.0,
                enforce_required_duration=False,
            )

            evidence = json.loads(plan.read_text(encoding="utf-8"))["source_admissibility"]
            self.assertEqual(evidence["retainedCleanBrollSec"], 2.0)
            with self.assertRaisesRegex(RuntimeError, "only 2.000s"):
                pipeline.validate_case_plan_realizes_admitted_source_duration(
                    plan,
                    hard_ad_start_sec=10.0,
                )

    def test_final_duration_counts_only_admitted_clean_intersections(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            plan = Path(tmp_dir) / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "contentEndSec": 10.0,
                            "requiredCleanBrollSec": 5.0,
                            "cleanSegments": [{"start": 2.0, "end": 6.0}],
                        },
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.3}
                                ],
                            },
                            {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            with self.assertRaisesRegex(RuntimeError, "only 4.000s"):
                pipeline.validate_case_plan_realizes_admitted_source_duration(
                    plan,
                    hard_ad_start_sec=10.0,
                )
            with self.assertRaisesRegex(RuntimeError, "6.000s is required"):
                pipeline.validate_case_plan_realizes_admitted_source_duration(
                    plan,
                    hard_ad_start_sec=10.0,
                    minimum_required_sec=6.0,
                )

    def test_qa_passes_when_only_intentional_missing_material_remains(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            plan = Path(tmp_dir) / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "cleanSegments": [{"start": 10.0, "end": 20.0}]
                        }
                    }
                ),
                encoding="utf-8",
            )
            result = pipeline.adjudicate_source_admissibility_qa(
                {
                    "pass": False,
                    "issues": [
                        {"start": 21.0, "end": 25.0, "type": "missing_material", "severity": "high"}
                    ],
                },
                plan_path=plan,
                hard_ad_start_sec=30.0,
            )
            self.assertTrue(result["pass"])
            self.assertEqual(result["issues"], [])

    def test_qa_waives_optional_body_omissions_after_high_coverage_is_realized(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            plan = Path(tmp_dir) / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "contentEndSec": 10.0,
                            "requiredCleanBrollSec": 4.0,
                            "cleanSegments": [{"start": 0.0, "end": 10.0}],
                        },
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.3}
                                ],
                            },
                            {"time_sec": 8.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            result = pipeline.adjudicate_source_admissibility_qa(
                {
                    "pass": False,
                    "issues": [
                        {"start": 8.0, "end": 9.0, "type": "missing_material", "severity": "high"},
                        {"start": 1.0, "end": 1.5, "type": "background_leak", "severity": "high"},
                    ],
                },
                plan_path=plan,
                hard_ad_start_sec=10.0,
            )

            self.assertFalse(result["pass"])
            self.assertEqual([issue["type"] for issue in result["issues"]], ["background_leak"])
            adjudication = result["meta"]["source_admissibility_adjudication"]
            self.assertTrue(adjudication["minimumCleanDurationRealized"])
            self.assertEqual(adjudication["retainedCleanBrollSec"], 8.0)
            self.assertEqual(adjudication["releaseCleanTargetSec"], 8.0)
            self.assertEqual(REMIX_SOURCE_RELEASE_COVERAGE_RATIO, 0.80)
            self.assertEqual(
                adjudication["waivedMissingMaterial"][0]["adjudication"],
                "high_coverage_admitted_source_realized",
            )

    def test_qa_does_not_waive_missing_material_below_high_coverage_target(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            plan = Path(tmp_dir) / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "contentEndSec": 10.0,
                            "requiredCleanBrollSec": 4.0,
                            "cleanSegments": [{"start": 0.0, "end": 10.0}],
                        },
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.3}
                                ],
                            },
                            {"time_sec": 7.9, "action": "full_green", "regions_norm": []},
                            {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            result = pipeline.adjudicate_source_admissibility_qa(
                {
                    "pass": False,
                    "issues": [
                        {"start": 7.9, "end": 9.0, "type": "missing_material", "severity": "high"}
                    ],
                },
                plan_path=plan,
                hard_ad_start_sec=10.0,
            )

            self.assertFalse(result["pass"])
            self.assertEqual(len(result["issues"]), 1)
            with self.assertRaisesRegex(RuntimeError, "8.000s is required"):
                pipeline.validate_case_plan_realizes_admitted_source_duration(
                    plan,
                    hard_ad_start_sec=10.0,
                    enforce_release_target=True,
                )

    def test_qa_keeps_omissions_blocking_for_sparse_minimum_only_plan(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            plan = Path(tmp_dir) / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "contentEndSec": 10.0,
                            "requiredCleanBrollSec": 4.0,
                            "cleanSegments": [{"start": 0.0, "end": 10.0}],
                        },
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.3}
                                ],
                            },
                            {"time_sec": 4.4, "action": "full_green", "regions_norm": []},
                            {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            result = pipeline.adjudicate_source_admissibility_qa(
                {
                    "pass": False,
                    "issues": [
                        {"start": 4.4, "end": 9.0, "type": "missing_material", "severity": "high"}
                    ],
                },
                plan_path=plan,
                hard_ad_start_sec=10.0,
            )

            self.assertFalse(result["pass"])
            self.assertEqual(len(result["issues"]), 1)
            with self.assertRaisesRegex(RuntimeError, "only 4.400s"):
                pipeline.validate_case_plan_realizes_admitted_source_duration(
                    plan,
                    hard_ad_start_sec=10.0,
                    enforce_release_target=True,
                )

    def test_qa_waives_one_bounded_clean_segment_boundary_omission(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            plan = Path(tmp_dir) / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "cleanSegments": [{"start": 39.0, "end": 42.5}]
                        }
                    }
                ),
                encoding="utf-8",
            )
            result = pipeline.adjudicate_source_admissibility_qa(
                {
                    "pass": False,
                    "issues": [
                        {"start": 38.8, "end": 39.43, "type": "missing_material", "severity": "medium"}
                    ],
                },
                plan_path=plan,
                hard_ad_start_sec=88.0,
            )
            self.assertTrue(result["pass"])
            adjudication = result["meta"]["source_admissibility_adjudication"]
            self.assertEqual(adjudication["boundaryOmissionTotalSec"], 0.63)

    def test_qa_keeps_long_or_mid_segment_missing_material_blocking(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            plan = Path(tmp_dir) / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "cleanSegments": [{"start": 10.0, "end": 20.0}]
                        }
                    }
                ),
                encoding="utf-8",
            )
            for issue in (
                {"start": 9.8, "end": 10.8, "type": "missing_material", "severity": "high"},
                {"start": 14.0, "end": 14.5, "type": "missing_material", "severity": "high"},
            ):
                with self.subTest(issue=issue):
                    result = pipeline.adjudicate_source_admissibility_qa(
                        {"pass": False, "issues": [issue]},
                        plan_path=plan,
                        hard_ad_start_sec=30.0,
                    )
                    self.assertFalse(result["pass"])
                    self.assertEqual(len(result["issues"]), 1)

    def test_qa_splits_coarse_missing_material_around_admitted_clean_islands(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            plan = Path(tmp_dir) / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "cleanSegments": [
                                {"start": 5.2, "end": 8.2},
                                {"start": 11.5, "end": 14.5},
                                {"start": 15.2, "end": 17.0},
                                {"start": 21.2, "end": 24.2},
                            ]
                        }
                    }
                ),
                encoding="utf-8",
            )
            result = pipeline.adjudicate_source_admissibility_qa(
                {
                    "pass": False,
                    "issues": [
                        {
                            "start": 7.86,
                            "end": 22.0,
                            "type": "missing_material",
                            "severity": "high",
                            "suggested_action": "adjust_regions",
                        }
                    ],
                },
                plan_path=plan,
                hard_ad_start_sec=53.621,
            )

            self.assertFalse(result["pass"])
            self.assertEqual(
                [(issue["start"], issue["end"]) for issue in result["issues"]],
                [(7.86, 8.2), (11.5, 14.5), (15.2, 17.0), (21.2, 22.0)],
            )
            waived = result["meta"]["source_admissibility_adjudication"][
                "waivedMissingMaterial"
            ]
            self.assertEqual(
                [(issue["start"], issue["end"]) for issue in waived],
                [(8.2, 11.5), (14.5, 15.2), (17.0, 21.2)],
            )

    def test_reapplying_admission_bounds_does_not_repeat_crop_inset(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    {
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 10.0,
                        "requiredCleanBrollSec": 2.0,
                        "cleanSegments": [{"start": 2.0, "end": 4.0}],
                    }
                ),
                encoding="utf-8",
            )
            plan = root / "plan.json"
            region = {"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.4}
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "keep_regions", "regions_norm": [region]},
                            {"time_sec": 2.0, "action": "keep_regions", "regions_norm": [region]},
                            {"time_sec": 4.0, "action": "keep_regions", "regions_norm": [region]},
                            {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                        ]
                    }
                ),
                encoding="utf-8",
            )

            changed = pipeline.constrain_case_plan_to_admitted_source_segments(
                plan,
                work_dir=root,
                source_path=source,
                hard_ad_start_sec=10.0,
                inset_admitted_regions=False,
            )
            rows = {
                float(row["time_sec"]): row
                for row in json.loads(plan.read_text(encoding="utf-8"))["frames"]
            }
            self.assertEqual(changed, 2)
            self.assertEqual(rows[0.0]["action"], "full_green")
            self.assertEqual(rows[2.0]["regions_norm"][0], region)
            self.assertEqual(rows[4.0]["action"], "full_green")

    def test_hash_bound_cached_pass_avoids_a_second_provider_call(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"exact-source-bytes")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            report = {
                "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                "admissible": True,
                "confidence": 95,
                "requiredCleanBrollSec": 4.0,
                "cleanExtractableBrollSecEstimate": 4.0,
                "cleanSegments": [{"start": 1.0, "end": 5.0}],
                "sourceSha256": pipeline._sha256_file(source),
                "sourceBytes": source.stat().st_size,
                "contentEndSec": 20.0,
            }
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(report), encoding="utf-8"
            )
            with (
                mock.patch.object(pipeline, "RUN_REMIX_SOURCE_ADMISSIBILITY", Path(__file__)),
                mock.patch.object(pipeline, "_safe_video_duration", return_value=30.0),
                mock.patch.object(pipeline, "_hard_ad_start_for_visual_qa", return_value=20.0),
                mock.patch.object(pipeline, "run_process") as run_process,
            ):
                selected = pipeline.ensure_remix_source_admissible(
                    "job_test", {}, source, root
                )
            self.assertEqual(selected, source)
            run_process.assert_not_called()

    def test_rejected_source_stops_before_precise_extraction(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"source")
            decision = normalize_source_admissibility(
                {
                    "admissible": False,
                    "confidence": 98,
                    "cleanExtractableBrollSecEstimate": 2.0,
                    "cleanSegments": [{"start": 10.0, "end": 12.0}],
                    "blockingReasons": [
                        {
                            "type": "perspective_or_animated_panel",
                            "description": "Most panels continuously scale over gameplay.",
                        }
                    ],
                },
                content_duration_sec=30.0,
            )
            with (
                mock.patch.object(pipeline, "RUN_REMIX_SOURCE_ADMISSIBILITY", Path(__file__)),
                mock.patch.object(pipeline, "_safe_video_duration", return_value=30.0),
                mock.patch.object(pipeline, "_hard_ad_start_for_visual_qa", return_value=None),
                mock.patch.object(pipeline, "update_job"),
                mock.patch.object(
                    pipeline,
                    "run_process",
                    return_value=json.dumps({"decision": decision}),
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, "Source suitability preflight rejected"):
                    pipeline.ensure_remix_source_admissible(
                        "job_test", {}, source, root
                    )


if __name__ == "__main__":
    unittest.main()
