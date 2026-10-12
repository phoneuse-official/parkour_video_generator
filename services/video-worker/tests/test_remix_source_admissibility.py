from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]


def complete_admission_report(payload: dict) -> dict:
    """Fill the semantic fields required by a real cached admission report."""

    result = dict(payload)
    segments = [
        item
        for item in list(result.get("cleanSegments") or [])
        if isinstance(item, dict)
    ]
    result.setdefault("confidence", 100)
    result.setdefault(
        "cleanExtractableBrollSecEstimate",
        round(
            sum(float(item["end"]) - float(item["start"]) for item in segments),
            3,
        ),
    )
    result.setdefault("providerAdmissible", True)
    result.setdefault(
        "providerCleanExtractableBrollSecEstimate",
        result["cleanExtractableBrollSecEstimate"],
    )
    provided_evidence = [
        dict(item)
        for item in list(result.get("segmentEvidence") or [])
        if isinstance(item, dict)
    ]
    if not provided_evidence:
        provided_evidence = [dict(item) for item in segments]
    for item in provided_evidence:
        item.setdefault("content", "Reviewed source B-roll content")
        item.setdefault("intrinsicContent", "All depicted pixels belong to the source content")
        item.setdefault("excludedTemplateLayers", [])
        item.setdefault("watermarkCheck", "No recurring creator watermark is visible")
        item.setdefault("geometryConfidence", 0)
        item.setdefault("geometrySource", "provider")
        item.setdefault("regionsKeyframes", [])
        item.setdefault("autoGeometryReady", False)
    result.setdefault("blockingReasons", [])
    result.setdefault("summary", "Fixture source-admission provider review")
    content_end = float(
        result.get("contentEndSec")
        or max((float(item.get("end") or 0.0) for item in provided_evidence), default=0.0)
    )
    normalized = normalize_source_admissibility(
        {
            "admissible": result["providerAdmissible"],
            "confidence": result["confidence"],
            "cleanExtractableBrollSecEstimate": result[
                "providerCleanExtractableBrollSecEstimate"
            ],
            "cleanSegments": provided_evidence,
            "blockingReasons": result["blockingReasons"],
            "summary": result["summary"],
        },
        content_duration_sec=content_end,
    )
    result.update(normalized)
    return result
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402
from app.broll_manual_annotations import (  # noqa: E402
    artifact_binding as manual_artifact_binding,
    extend_source_admissibility_with_manual_regions,
    write_evidence as write_manual_broll_evidence,
)
from app.remix_source_admissibility import (  # noqa: E402
    REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
    REMIX_SOURCE_RELEASE_COVERAGE_RATIO,
    normalize_source_admissibility,
    normalize_source_geometry_region,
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
        self.assertIn("regionsKeyframes", prompt)
        self.assertIn("again at end-0.001 seconds", prompt)
        self.assertIn("Every keyframe must include", prompt)
        self.assertIn("geometryConfidence below 80", prompt)
        self.assertIn("complete depicted source content", prompt)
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
                    "geometryConfidence": 0,
                    "geometrySource": "provider",
                    "regionsKeyframes": [],
                    "autoGeometryReady": False,
                }
            ],
        )

    def test_geometry_keyframes_are_normalized_and_auditable(self) -> None:
        result = normalize_source_admissibility(
            {
                "admissible": True,
                "confidence": 96,
                "cleanSegments": [
                    {
                        "start": 2.0,
                        "end": 8.0,
                        "geometryConfidence": 93,
                        "regionsKeyframes": [
                            {
                                "t": 2.0,
                                "regionsNorm": [
                                    {
                                        "shape": "rect",
                                        "x": 0.05,
                                        "y": 0.1,
                                        "w": 0.8,
                                        "h": 0.5,
                                    }
                                ],
                                "contentBoundaryEvidence": "full demo window",
                            },
                            {
                                "t": 7.999,
                                "regionsNorm": [
                                    {"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.75, "h": 0.5}
                                ],
                                "contentBoundaryEvidence": "same complete demo at final frame",
                            },
                        ],
                    }
                ],
            },
            content_duration_sec=20.0,
        )

        evidence = result["segmentEvidence"][0]
        self.assertTrue(evidence["autoGeometryReady"])
        self.assertEqual(result["autoGeometryReadySegments"], 1)
        self.assertEqual(evidence["regionsKeyframes"][0]["regionsNorm"][0]["x"], 0.05)
        self.assertEqual(evidence["regionsKeyframes"][1]["regionsNorm"][0]["w"], 0.75)
        self.assertEqual(
            evidence["regionsKeyframes"][0]["contentBoundaryEvidence"],
            "full demo window",
        )

    def test_nonfinite_geometry_is_rejected_instead_of_clamped(self) -> None:
        for value in (float("nan"), float("inf"), float("-inf")):
            with self.subTest(value=value):
                self.assertIsNone(
                    normalize_source_geometry_region(
                        {"shape": "rect", "x": value, "y": 0.1, "w": 0.8, "h": 0.5}
                    )
                )

    def test_out_of_bounds_geometry_and_fabricated_anchors_are_rejected(self) -> None:
        for region in (
            {"shape": "rect", "x": -0.4, "y": 0.1, "w": 0.5, "h": 0.5},
            {"shape": "rect", "x": 0.8, "y": 0.1, "w": 0.5, "h": 0.5},
            {"shape": "circle", "cx": 0.1, "cy": 0.5, "r": 0.2},
        ):
            with self.subTest(region=region):
                self.assertIsNone(normalize_source_geometry_region(region))

        result = normalize_source_admissibility(
            {
                "admissible": True,
                "confidence": 96,
                "cleanSegments": [
                    {
                        "start": 2.0,
                        "end": 6.5,
                        "geometryConfidence": 99,
                        "regionsKeyframes": [
                            {
                                "t": -100.0,
                                "regionsNorm": [
                                    {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.7, "h": 0.6}
                                ],
                                "contentBoundaryEvidence": "not a real start anchor",
                            },
                            {
                                "t": 999.0,
                                "regionsNorm": [
                                    {"shape": "rect", "x": 0.12, "y": 0.1, "w": 0.7, "h": 0.6}
                                ],
                                "contentBoundaryEvidence": "not a real end anchor",
                            },
                        ],
                    }
                ],
            },
            content_duration_sec=20.0,
        )
        self.assertFalse(result["segmentEvidence"][0]["autoGeometryReady"])
        self.assertEqual(result["segmentEvidence"][0]["regionsKeyframes"], [])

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
                "cleanExtractableBrollSecEstimate": 11.0,
                "cleanSegments": [
                    {
                        "start": 3.0,
                        "end": 14.0,
                        "content": "Reviewed product demonstration.",
                        "intrinsicContent": "The product and labels belong to the source.",
                        "excludedTemplateLayers": ["fixed editor mark"],
                        "watermarkCheck": "The fixed mark is outside the admitted interval.",
                    }
                ],
                "summary": "A clean source interval remains after excluding the overlay.",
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

    def test_timestamp_only_clean_segment_is_not_semantic_admission_evidence(self) -> None:
        result = normalize_source_admissibility(
            {
                "admissible": True,
                "confidence": 100,
                "cleanExtractableBrollSecEstimate": 9.0,
                "cleanSegments": [{"start": 1.0, "end": 10.0}],
                "blockingReasons": [],
                "summary": "looks good",
            },
            content_duration_sec=60.0,
        )

        self.assertFalse(result["admissible"])
        self.assertEqual(
            result["evidenceErrors"],
            [
                "clean segment 0 is missing semantic evidence field content",
                "clean segment 0 is missing semantic evidence field intrinsicContent",
                "clean segment 0 is missing semantic evidence field watermarkCheck",
            ],
        )
        self.assertFalse(
            source_admissibility_report_is_valid(
                result,
                content_duration_sec=60.0,
            )
        )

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

    def test_out_of_range_clean_segment_cannot_be_clamped_into_full_coverage(self) -> None:
        result = normalize_source_admissibility(
            {
                "admissible": True,
                "confidence": 99,
                "cleanSegments": [{"start": -100.0, "end": 999.0}],
                "blockingReasons": [],
            },
            content_duration_sec=40.0,
        )
        self.assertFalse(result["admissible"])
        self.assertEqual(result["cleanSegments"], [])
        self.assertEqual(result["cleanExtractableBrollSecEstimate"], 0)

    def test_cached_report_requires_exact_segments_and_matching_duration_claim(self) -> None:
        incomplete = {
            "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
            "admissible": True,
            "confidence": 95,
            "contentEndSec": 60.0,
            "requiredCleanBrollSec": 9.0,
            "cleanExtractableBrollSecEstimate": 20.0,
        }
        minimal = {
            **incomplete,
            "cleanExtractableBrollSecEstimate": 9.0,
            "cleanSegments": [{"start": 1.0, "end": 10.0}],
        }
        valid = complete_admission_report(minimal)
        self.assertFalse(
            source_admissibility_report_is_valid(incomplete, content_duration_sec=60.0)
        )
        self.assertFalse(
            source_admissibility_report_is_valid(minimal, content_duration_sec=60.0)
        )
        self.assertTrue(
            source_admissibility_report_is_valid(valid, content_duration_sec=60.0)
        )


class RemixSourceAdmissibilityPipelineTests(unittest.TestCase):
    def test_exact_source_geometry_memory_skips_provider_review(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"remembered-source")
            report = normalize_source_admissibility(
                {
                    "admissible": True,
                    "confidence": 100,
                    "cleanExtractableBrollSecEstimate": 4.0,
                    "cleanSegments": [
                        {
                            "start": 1.0,
                            "end": 5.0,
                            "content": "Reviewed product demonstration.",
                            "intrinsicContent": "The product pixels belong to the source.",
                            "excludedTemplateLayers": [],
                            "watermarkCheck": "No recurring watermark is visible.",
                            "geometryConfidence": 100,
                            "regionsKeyframes": [
                                {
                                    "t": 1.0,
                                    "regionsNorm": [
                                        {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5}
                                    ],
                                }
                            ],
                        }
                    ],
                    "blockingReasons": [],
                    "summary": "Exact-source geometry accepted by fresh QA.",
                },
                content_duration_sec=20.0,
            )
            report.update(
                {
                    "sourceSha256": pipeline._sha256_file(source),
                    "sourceBytes": source.stat().st_size,
                    "contentEndSec": 20.0,
                    "memoryVersion": 1,
                    "learningMode": "exact_source_verified",
                    "manualAnnotationSha256": "a" * 64,
                    "verificationReportSha256": "b" * 64,
                }
            )
            with (
                mock.patch.object(
                    pipeline, "_source_admission_video_duration", return_value=20.0
                ),
                mock.patch.object(pipeline, "_hard_ad_start_for_visual_qa", return_value=None),
                mock.patch.object(
                    pipeline,
                    "load_verified_broll_geometry_memory",
                    return_value=report,
                ),
                mock.patch.object(pipeline, "run_process") as provider_review,
                mock.patch.object(pipeline, "update_job"),
            ):
                result = pipeline.ensure_remix_source_admissible(
                    "job_memory",
                    {"id": "job_memory"},
                    source,
                    root,
                )

            self.assertEqual(result, source)
            provider_review.assert_not_called()
            persisted = json.loads(
                (root / "source_admissibility" / "source_admissibility.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(persisted["learningMode"], "exact_source_verified")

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
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 10.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [{"start": 2.0, "end": 6.0}],
                    })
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
                            {"time_sec": 6.0, "action": "keep_regions", "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5}]},
                            {"time_sec": 10.0, "action": "keep_regions", "regions_norm": [{"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}]},
                        ]
                    }
                ),
                encoding="utf-8",
            )

            changed = pipeline.constrain_case_plan_to_admitted_source_segments(
                plan_path,
                work_dir=root,
                source_path=source,
                hard_ad_start_sec=10.0,
            )
            result = json.loads(plan_path.read_text(encoding="utf-8"))
            rows = {float(row["time_sec"]): row for row in result["frames"]}

            self.assertEqual(changed, 2)
            self.assertEqual(rows[0.0]["action"], "full_green")
            self.assertEqual(rows[2.0]["action"], "keep_regions")
            self.assertAlmostEqual(rows[2.0]["regions_norm"][0]["x"], 0.105)
            self.assertAlmostEqual(rows[2.0]["regions_norm"][0]["w"], 0.49)
            self.assertEqual(rows[6.0]["action"], "full_green")
            self.assertEqual(rows[10.0]["regions_norm"][0]["w"], 1.0)
            self.assertEqual(result["source_admissibility"]["backfilledCleanSegmentStarts"], 0)

    def test_enabled_constraint_rejects_missing_or_semantically_malformed_report(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            plan = root / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5}
                                ],
                            },
                            {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(RuntimeError, "report is missing"):
                pipeline.constrain_case_plan_to_admitted_source_segments(
                    plan,
                    work_dir=root,
                    source_path=source,
                    hard_ad_start_sec=10.0,
                )

            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            malformed = complete_admission_report(
                {
                    "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                    "admissible": True,
                    "sourceSha256": pipeline._sha256_file(source),
                    "sourceBytes": source.stat().st_size,
                    "contentEndSec": 10.0,
                    "requiredCleanBrollSec": 4.0,
                    "cleanSegments": [{"start": 2.0, "end": 6.0}],
                }
            )
            malformed["confidence"] = 0
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(malformed),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(RuntimeError, "malformed, incomplete"):
                pipeline.constrain_case_plan_to_admitted_source_segments(
                    plan,
                    work_dir=root,
                    source_path=source,
                    hard_ad_start_sec=10.0,
                )

    def test_strict_release_gate_rejects_plan_evidence_report_drift(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            report = complete_admission_report(
                {
                    "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                    "admissible": True,
                    "sourceSha256": pipeline._sha256_file(source),
                    "sourceBytes": source.stat().st_size,
                    "contentEndSec": 10.0,
                    "requiredCleanBrollSec": 4.0,
                    "cleanSegments": [{"start": 2.0, "end": 6.0}],
                }
            )
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(report),
                encoding="utf-8",
            )
            plan = root / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 2.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5}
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
            )
            payload = json.loads(plan.read_text(encoding="utf-8"))
            payload["source_admissibility"]["cleanSegments"] = [
                {"start": 0.0, "end": 4.0}
            ]
            plan.write_text(json.dumps(payload), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "does not match"):
                pipeline.validate_case_plan_realizes_admitted_source_duration(
                    plan,
                    hard_ad_start_sec=10.0,
                    enforce_release_target=True,
                    require_source_admission=True,
                    source_path=source,
                    source_admission_work_dir=root,
                )

    def test_strict_release_gate_rejects_forged_manual_extension_marker(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            report = complete_admission_report(
                {
                    "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                    "admissible": True,
                    "sourceSha256": pipeline._sha256_file(source),
                    "sourceBytes": source.stat().st_size,
                    "contentEndSec": 10.0,
                    "requiredCleanBrollSec": 4.0,
                    "cleanSegments": [{"start": 0.0, "end": 4.0}],
                }
            )
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(report),
                encoding="utf-8",
            )
            plan = root / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                            "sourceSha256": report["sourceSha256"],
                            "sourceBytes": report["sourceBytes"],
                            "contentEndSec": 10.0,
                            "requiredCleanBrollSec": 4.0,
                            "cleanSegments": [{"start": 0.0, "end": 10.0}],
                            "manualCleanSegments": [{"start": 4.0, "end": 10.0}],
                            "manualExcludedSegments": [],
                            "manualAnnotationSha256": "a" * 64,
                            "manualAnnotationVersion": 1,
                        },
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5}
                                ],
                            },
                            {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            with self.assertRaisesRegex(RuntimeError, "manual source-admission evidence"):
                pipeline.validate_case_plan_realizes_admitted_source_duration(
                    plan,
                    hard_ad_start_sec=None,
                    enforce_release_target=True,
                    require_source_admission=True,
                    source_path=source,
                    source_admission_work_dir=root,
                )

    def test_strict_release_gate_accepts_exact_bound_manual_extension(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            report = complete_admission_report(
                {
                    "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                    "admissible": True,
                    "sourceSha256": pipeline._sha256_file(source),
                    "sourceBytes": source.stat().st_size,
                    "contentEndSec": 10.0,
                    "requiredCleanBrollSec": 4.0,
                    "cleanSegments": [{"start": 0.0, "end": 4.0}],
                }
            )
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(report),
                encoding="utf-8",
            )
            fix_dir = root / "fix_segments"
            fix_dir.mkdir()
            bound_plan = fix_dir / "manual_annotation_input.plan.json"
            bound_payload = {
                "source_admissibility": {
                    "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                    "sourceSha256": report["sourceSha256"],
                    "sourceBytes": report["sourceBytes"],
                    "contentEndSec": 10.0,
                    "requiredCleanBrollSec": 4.0,
                    "cleanSegments": [{"start": 0.0, "end": 4.0}],
                },
                "frames": [
                    {
                        "time_sec": 0.0,
                        "action": "keep_regions",
                        "regions_norm": [
                            {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5}
                        ],
                    },
                    {"time_sec": 8.0, "action": "full_green", "regions_norm": []},
                    {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                ],
            }
            bound_plan.write_text(json.dumps(bound_payload), encoding="utf-8")
            manual_segments = [
                {
                    "start": 4.0,
                    "end": 8.0,
                    "issue_type": "missing_material",
                    "regions_norm": [
                        {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5}
                    ],
                }
            ]
            evidence = write_manual_broll_evidence(
                fix_dir / "manual_broll_evidence.json",
                job_id="job-bound-manual",
                binding=manual_artifact_binding(source, bound_plan),
                segments=manual_segments,
            )
            plan = root / "plan.json"
            plan.write_text(json.dumps(bound_payload), encoding="utf-8")
            extend_source_admissibility_with_manual_regions(
                plan,
                segments=manual_segments,
                evidence=evidence,
                hard_ad_start_sec=None,
                coverage_required_sec=4.0,
            )

            retained = pipeline.validate_case_plan_realizes_admitted_source_duration(
                plan,
                hard_ad_start_sec=None,
                enforce_release_target=True,
                require_source_admission=True,
                source_path=source,
                source_admission_work_dir=root,
            )
            self.assertEqual(retained, 8.0)

    def test_high_confidence_admission_geometry_recovers_a_zero_second_plan(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            region = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5}
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 10.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [{"start": 2.0, "end": 6.0}],
                        "segmentEvidence": [
                            {
                                "start": 2.0,
                                "end": 6.0,
                                "geometryConfidence": 94,
                                "autoGeometryReady": True,
                                "regionsKeyframes": [
                                    {
                                        "t": 2.0,
                                        "regionsNorm": [region],
                                        "contentBoundaryEvidence": "complete panel at start",
                                    },
                                    {
                                        "t": 4.0,
                                        "regionsNorm": [region],
                                        "contentBoundaryEvidence": "same panel at change sample",
                                    },
                                    {
                                        "t": 5.999,
                                        "regionsNorm": [region],
                                        "contentBoundaryEvidence": "complete panel at final frame",
                                    },
                                ],
                            }
                        ],
                    })
                ),
                encoding="utf-8",
            )
            plan = root / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 2.0, "action": "full_green", "regions_norm": []},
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
            )

            payload = json.loads(plan.read_text(encoding="utf-8"))
            rows = {float(row["time_sec"]): row for row in payload["frames"]}
            self.assertEqual(rows[2.0]["action"], "keep_regions")
            self.assertEqual(rows[4.0]["action"], "keep_regions")
            self.assertAlmostEqual(rows[2.0]["regions_norm"][0]["x"], 0.108)
            self.assertEqual(rows[6.0]["action"], "full_green")
            self.assertEqual(payload["source_admissibility"]["retainedCleanBrollSec"], 4.0)
            self.assertEqual(payload["source_admissibility"]["autoSeededGeometryRows"], 3)

    def test_anchored_geometry_wins_over_unreviewed_future_crop_backfill(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            reviewed = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5}
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 8.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [{"start": 2.0, "end": 6.0}],
                        "segmentEvidence": [
                            {
                                "start": 2.0,
                                "end": 6.0,
                                "geometryConfidence": 95,
                                "autoGeometryReady": True,
                                "regionsKeyframes": [
                                    {"t": 2.0, "regionsNorm": [reviewed], "contentBoundaryEvidence": "start"},
                                    {"t": 5.999, "regionsNorm": [reviewed], "contentBoundaryEvidence": "end"},
                                ],
                            }
                        ],
                    })
                ),
                encoding="utf-8",
            )
            wrong = {"shape": "rect", "x": 0.45, "y": 0.1, "w": 0.4, "h": 0.4}
            plan = root / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 2.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 2.8, "action": "keep_regions", "regions_norm": [wrong]},
                            {"time_sec": 6.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 8.0, "action": "full_green", "regions_norm": []},
                        ]
                    }
                ),
                encoding="utf-8",
            )

            pipeline.constrain_case_plan_to_admitted_source_segments(
                plan,
                work_dir=root,
                source_path=source,
                hard_ad_start_sec=8.0,
            )

            payload = json.loads(plan.read_text(encoding="utf-8"))
            rows = {float(row["time_sec"]): row for row in payload["frames"]}
            self.assertAlmostEqual(rows[2.0]["regions_norm"][0]["x"], 0.108)
            self.assertNotAlmostEqual(rows[2.0]["regions_norm"][0]["x"], 0.454)
            self.assertEqual(payload["source_admissibility"]["backfilledCleanSegmentStarts"], 0)

    def test_adjacent_evidence_islands_survive_clean_interval_merge(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            region_a = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.7, "h": 0.5}
            region_b = {"shape": "rect", "x": 0.2, "y": 0.15, "w": 0.6, "h": 0.45}
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 8.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [{"start": 0.0, "end": 8.0}],
                        "segmentEvidence": [
                            {
                                "start": 0.0,
                                "end": 4.0,
                                "geometryConfidence": 95,
                                "autoGeometryReady": True,
                                "regionsKeyframes": [
                                    {"t": 0.0, "regionsNorm": [region_a], "contentBoundaryEvidence": "panel A start"},
                                    {"t": 3.999, "regionsNorm": [region_a], "contentBoundaryEvidence": "panel A end"},
                                ],
                            },
                            {
                                "start": 4.0,
                                "end": 8.0,
                                "geometryConfidence": 95,
                                "autoGeometryReady": True,
                                "regionsKeyframes": [
                                    {"t": 4.0, "regionsNorm": [region_b], "contentBoundaryEvidence": "panel B start"},
                                    {"t": 7.999, "regionsNorm": [region_b], "contentBoundaryEvidence": "panel B end"},
                                ],
                            },
                        ],
                    })
                ),
                encoding="utf-8",
            )
            plan = root / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 4.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 8.0, "action": "full_green", "regions_norm": []},
                        ]
                    }
                ),
                encoding="utf-8",
            )

            pipeline.constrain_case_plan_to_admitted_source_segments(
                plan,
                work_dir=root,
                source_path=source,
                hard_ad_start_sec=8.0,
            )

            payload = json.loads(plan.read_text(encoding="utf-8"))
            rows = {float(row["time_sec"]): row for row in payload["frames"]}
            self.assertEqual(rows[0.0]["action"], "keep_regions")
            self.assertEqual(rows[4.0]["action"], "keep_regions")
            self.assertAlmostEqual(rows[0.0]["regions_norm"][0]["x"], 0.107)
            self.assertAlmostEqual(rows[4.0]["regions_norm"][0]["x"], 0.206)
            self.assertEqual(payload["source_admissibility"]["retainedCleanBrollSec"], 8.0)

    def test_provider_geometry_respects_qa_tombstone(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            region = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5}
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 8.0,
                        "requiredCleanBrollSec": 4.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [{"start": 2.0, "end": 6.0}],
                        "segmentEvidence": [
                            {
                                "start": 2.0,
                                "end": 6.0,
                                "geometryConfidence": 95,
                                "autoGeometryReady": True,
                                "regionsKeyframes": [
                                    {"t": 2.0, "regionsNorm": [region], "contentBoundaryEvidence": "start"},
                                    {"t": 5.999, "regionsNorm": [region], "contentBoundaryEvidence": "end"},
                                ],
                            }
                        ],
                    })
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
                                "time_sec": 2.0,
                                "action": "full_green",
                                "regions_norm": [],
                                "source_admissibility_seed_blocked": True,
                            },
                            {"time_sec": 6.0, "action": "full_green", "regions_norm": []},
                        ]
                    }
                ),
                encoding="utf-8",
            )

            with self.assertRaisesRegex(RuntimeError, "only 0.000s"):
                pipeline.constrain_case_plan_to_admitted_source_segments(
                    plan,
                    work_dir=root,
                    source_path=source,
                    hard_ad_start_sec=8.0,
                )
            payload = json.loads(plan.read_text(encoding="utf-8"))
            self.assertFalse(
                any(
                    "keep" in str(row.get("action") or "")
                    for row in payload["frames"]
                    if 2.0 <= float(row["time_sec"]) < 6.0
                )
            )

    def test_exact_operator_geometry_overrides_wrong_crop_without_reinset(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            exact = {"shape": "rect", "x": 0.08, "y": 0.1, "w": 0.84, "h": 0.62}
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "learningMode": "exact_source_verified",
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 8.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [{"start": 2.0, "end": 6.0}],
                        "segmentEvidence": [
                            {
                                "start": 2.0,
                                "end": 6.0,
                                "geometryConfidence": 100,
                                "geometrySource": "operator_verified",
                                "autoGeometryReady": True,
                                "regionsKeyframes": [
                                    {"t": 2.0, "regionsNorm": [exact], "contentBoundaryEvidence": "reviewed start"},
                                    {"t": 5.999, "regionsNorm": [exact], "contentBoundaryEvidence": "reviewed end"},
                                ],
                            }
                        ],
                    })
                ),
                encoding="utf-8",
            )
            wrong = {"shape": "rect", "x": 0.45, "y": 0.1, "w": 0.4, "h": 0.4}
            plan = root / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                            {
                                "time_sec": 2.0,
                                "action": "keep_regions",
                                "regions_norm": [wrong],
                                "source_admissibility_seed_blocked": True,
                            },
                            {"time_sec": 6.0, "action": "full_green", "regions_norm": []},
                        ]
                    }
                ),
                encoding="utf-8",
            )

            pipeline.constrain_case_plan_to_admitted_source_segments(
                plan,
                work_dir=root,
                source_path=source,
                hard_ad_start_sec=8.0,
            )

            payload = json.loads(plan.read_text(encoding="utf-8"))
            rows = {float(row["time_sec"]): row for row in payload["frames"]}
            self.assertEqual(rows[2.0]["regions_norm"], [exact])
            self.assertEqual(
                rows[2.0]["source_admissibility_geometry_source"],
                "operator_verified",
            )

    def test_subtractive_repair_does_not_resurrect_admission_geometry(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 8.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [{"start": 2.0, "end": 6.0}],
                        "segmentEvidence": [
                            {
                                "start": 2.0,
                                "end": 6.0,
                                "geometryConfidence": 99,
                                "regionsKeyframes": [
                                    {
                                        "t": 2.0,
                                        "regionsNorm": [
                                            {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5}
                                        ],
                                    }
                                ],
                            }
                        ],
                    })
                ),
                encoding="utf-8",
            )
            plan = root / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 2.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 6.0, "action": "full_green", "regions_norm": []},
                        ],
                        "source_admissibility": {"autoSeededGeometryRows": 1},
                    }
                ),
                encoding="utf-8",
            )

            pipeline.constrain_case_plan_to_admitted_source_segments(
                plan,
                work_dir=root,
                source_path=source,
                hard_ad_start_sec=8.0,
                inset_admitted_regions=False,
                enforce_required_duration=False,
            )

            payload = json.loads(plan.read_text(encoding="utf-8"))
            rows = {float(row["time_sec"]): row for row in payload["frames"]}
            self.assertEqual(rows[2.0]["action"], "full_green")
            self.assertEqual(payload["source_admissibility"]["autoSeededGeometryRows"], 1)

    def test_subtractive_repair_preserves_strict_full_frame_source_proof(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"bound-source")
            report_dir = root / "source_admissibility"
            report_dir.mkdir()
            full = {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "confidence": 100,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 30.0,
                        "requiredCleanBrollSec": 4.5,
                        "cleanSegments": [{"start": 0.0, "end": 30.0}],
                        "blockingReasons": [],
                        "segmentEvidence": [
                            {
                                "start": 0.0,
                                "end": 30.0,
                                "content": "Standalone abstract source animation",
                                "intrinsicContent": "Every pixel belongs to the source animation",
                                "excludedTemplateLayers": [],
                                "watermarkCheck": "No recurring watermark is visible",
                                "geometryConfidence": 100,
                                "autoGeometryReady": True,
                                "regionsKeyframes": [
                                    {"t": 0.0, "regionsNorm": [full], "contentBoundaryEvidence": "full frame start"},
                                    {"t": 29.999, "regionsNorm": [full], "contentBoundaryEvidence": "full frame end"},
                                ],
                            }
                        ],
                    })
                ),
                encoding="utf-8",
            )
            plan = root / "plan.json"
            plan.write_text(
                json.dumps({
                    "frames": [
                        {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                        {"time_sec": 30.0, "action": "full_green", "regions_norm": []},
                    ]
                }),
                encoding="utf-8",
            )

            pipeline.constrain_case_plan_to_admitted_source_segments(
                plan,
                work_dir=root,
                source_path=source,
                hard_ad_start_sec=None,
                inset_admitted_regions=False,
                enforce_required_duration=False,
            )

            payload = json.loads(plan.read_text(encoding="utf-8"))
            rows = {float(row["time_sec"]): row for row in payload["frames"]}
            self.assertEqual(rows[0.0]["action"], "keep_regions")
            self.assertEqual(rows[0.0]["regions_norm"], [full])
            self.assertEqual(
                rows[0.0]["source_admissibility_geometry_source"],
                "provider_full_frame",
            )
            self.assertEqual(payload["source_admissibility"]["retainedCleanBrollSec"], 30.0)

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
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 6.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [
                            {"start": 2.0, "end": 4.0},
                            {"start": 4.0, "end": 6.0},
                        ],
                    })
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
                enforce_required_duration=False,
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
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 10.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [{"start": 2.0, "end": 6.0}],
                    })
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
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 10.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [{"start": 2.0, "end": 6.0}],
                    })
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
                    require_source_admission=False,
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
                    require_source_admission=False,
                )
            with self.assertRaisesRegex(RuntimeError, "6.000s is required"):
                pipeline.validate_case_plan_realizes_admitted_source_duration(
                    plan,
                    hard_ad_start_sec=10.0,
                    minimum_required_sec=6.0,
                    require_source_admission=False,
                )

    def test_issue_free_final_qa_can_absorb_one_dense_audit_window(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            plan = Path(tmp_dir) / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "contentEndSec": 42.8,
                            "requiredCleanBrollSec": 12.0,
                            "cleanSegments": [{"start": 0.0, "end": 42.8}],
                        },
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.3}
                                ],
                            },
                            {"time_sec": 29.8, "action": "full_green", "regions_norm": []},
                            {"time_sec": 42.8, "action": "full_green", "regions_norm": []},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            with self.assertRaisesRegex(RuntimeError, "29.960s is required"):
                pipeline.validate_case_plan_realizes_admitted_source_duration(
                    plan,
                    hard_ad_start_sec=42.8,
                    enforce_release_target=True,
                    require_source_admission=False,
                )

            retained = pipeline.validate_case_plan_realizes_admitted_source_duration(
                plan,
                hard_ad_start_sec=42.8,
                enforce_release_target=True,
                require_source_admission=False,
                release_target_tolerance_sec=(
                    pipeline._final_qa_release_target_tolerance_sec(
                        {"pass": True, "issues": []}
                    )
                ),
            )
            self.assertEqual(retained, 29.8)

            with self.assertRaisesRegex(RuntimeError, "29.900s is required"):
                pipeline.validate_case_plan_realizes_admitted_source_duration(
                    plan,
                    hard_ad_start_sec=42.8,
                    minimum_required_sec=29.9,
                    require_source_admission=False,
                    release_target_tolerance_sec=(
                        pipeline.SOURCE_RELEASE_FINAL_QA_TOLERANCE_SEC
                    ),
                )

    def test_release_tolerance_requires_real_issue_free_final_qa(self) -> None:
        self.assertEqual(
            pipeline._final_qa_release_target_tolerance_sec(
                {"pass": True, "issues": []}
            ),
            pipeline.SOURCE_RELEASE_FINAL_QA_TOLERANCE_SEC,
        )
        for payload in (
            {"pass": False, "issues": []},
            {"pass": True, "issues": [{"type": "missing_material"}]},
            {"pass": True, "issues": [], "fallback": True},
            {"pass": True, "issues": [], "meta": {"execution_error": "timeout"}},
        ):
            self.assertEqual(
                pipeline._final_qa_release_target_tolerance_sec(payload),
                0.0,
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

    def test_qa_does_not_promote_pass_while_an_unknown_critical_issue_remains(self) -> None:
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
                        {
                            "start": 21.0,
                            "end": 25.0,
                            "type": "missing_material",
                            "severity": "high",
                        },
                        {
                            "start": 12.0,
                            "end": 13.0,
                            "type": "novel_visual_failure",
                            "severity": "critical",
                        },
                    ],
                },
                plan_path=plan,
                hard_ad_start_sec=30.0,
            )

            self.assertFalse(result["pass"])
            self.assertEqual(
                [issue["type"] for issue in result["issues"]],
                ["novel_visual_failure"],
            )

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
            self.assertEqual(adjudication["releaseCleanTargetSec"], 7.0)
            self.assertEqual(REMIX_SOURCE_RELEASE_COVERAGE_RATIO, 0.70)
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
                            {"time_sec": 6.9, "action": "full_green", "regions_norm": []},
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
                        {"start": 6.9, "end": 9.0, "type": "missing_material", "severity": "high"}
                    ],
                },
                plan_path=plan,
                hard_ad_start_sec=10.0,
            )

            self.assertFalse(result["pass"])
            self.assertEqual(len(result["issues"]), 1)
            with self.assertRaisesRegex(RuntimeError, "7.000s is required"):
                pipeline.validate_case_plan_realizes_admitted_source_duration(
                    plan,
                    hard_ad_start_sec=10.0,
                    enforce_release_target=True,
                    require_source_admission=False,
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
                    require_source_admission=False,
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
                    complete_admission_report({
                        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                        "admissible": True,
                        "sourceSha256": pipeline._sha256_file(source),
                        "sourceBytes": source.stat().st_size,
                        "contentEndSec": 10.0,
                        "requiredCleanBrollSec": 4.0,
                        "cleanSegments": [
                            {"start": 2.0, "end": 4.0},
                            {"start": 7.0, "end": 9.0},
                        ],
                    })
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
                enforce_required_duration=False,
            )
            rows = {
                float(row["time_sec"]): row
                for row in json.loads(plan.read_text(encoding="utf-8"))["frames"]
            }
            self.assertEqual(changed, 3)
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
            report = complete_admission_report({
                "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                "admissible": True,
                "confidence": 95,
                "requiredCleanBrollSec": 4.0,
                "cleanExtractableBrollSecEstimate": 4.0,
                "cleanSegments": [{"start": 1.0, "end": 5.0}],
                "sourceSha256": pipeline._sha256_file(source),
                "sourceBytes": source.stat().st_size,
                "contentEndSec": 20.0,
            })
            (report_dir / "source_admissibility.json").write_text(
                json.dumps(report), encoding="utf-8"
            )
            with (
                mock.patch.object(pipeline, "RUN_REMIX_SOURCE_ADMISSIBILITY", Path(__file__)),
                mock.patch.object(
                    pipeline, "_source_admission_video_duration", return_value=30.0
                ),
                mock.patch.object(pipeline, "_hard_ad_start_for_visual_qa", return_value=20.0),
                mock.patch.object(pipeline, "run_process") as run_process,
            ):
                selected = pipeline.ensure_remix_source_admissible(
                    "job_test", {}, source, root
                )
            self.assertEqual(selected, source)
            run_process.assert_not_called()

    def test_exact_source_review_is_reused_across_separate_jobs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            runtime = root / "runtime"
            source = root / "source.mp4"
            source.write_bytes(b"shared-exact-source-bytes")
            decision = complete_admission_report({
                "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                "admissible": True,
                "confidence": 95,
                "requiredCleanBrollSec": 4.0,
                "cleanExtractableBrollSecEstimate": 4.0,
                "cleanSegments": [{"start": 1.0, "end": 5.0}],
                "sourceSha256": pipeline._sha256_file(source),
                "sourceBytes": source.stat().st_size,
                "contentEndSec": 20.0,
            })
            first_work_dir = runtime / "jobs" / "job-a"
            second_work_dir = runtime / "jobs" / "job-b"

            with (
                mock.patch.object(pipeline, "RUNTIME_DIR", runtime),
                mock.patch.object(pipeline, "RUN_REMIX_SOURCE_ADMISSIBILITY", Path(__file__)),
                mock.patch.object(
                    pipeline, "_source_admission_video_duration", return_value=20.0
                ),
                mock.patch.object(pipeline, "_hard_ad_start_for_visual_qa", return_value=None),
                mock.patch.object(pipeline, "update_job"),
                mock.patch.object(
                    pipeline,
                    "run_process",
                    return_value=json.dumps({"decision": decision}),
                ) as run_process,
            ):
                first = pipeline.ensure_remix_source_admissible(
                    "job-a", {}, source, first_work_dir
                )
                second = pipeline.ensure_remix_source_admissible(
                    "job-b", {}, source, second_work_dir
                )

            self.assertEqual(first, source)
            self.assertEqual(second, source)
            self.assertEqual(run_process.call_count, 1)
            self.assertTrue(
                (second_work_dir / "source_admissibility" / "source_admissibility.json").is_file()
            )

    def test_admission_uses_runner_stream_duration_not_container_tail(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"exact-source-bytes")
            decision = complete_admission_report({
                "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                "admissible": True,
                "confidence": 95,
                "requiredCleanBrollSec": 4.0,
                "cleanExtractableBrollSecEstimate": 4.0,
                "cleanSegments": [{"start": 1.0, "end": 5.0}],
                "sourceSha256": pipeline._sha256_file(source),
                "sourceBytes": source.stat().st_size,
                "contentEndSec": 20.0,
            })

            with (
                mock.patch.object(pipeline, "RUN_REMIX_SOURCE_ADMISSIBILITY", Path(__file__)),
                mock.patch.object(
                    pipeline,
                    "_source_admission_video_duration",
                    side_effect=[20.0, 20.0],
                ),
                mock.patch.object(pipeline, "_safe_video_duration", return_value=20.171),
                mock.patch.object(pipeline, "_hard_ad_start_for_visual_qa", return_value=None),
                mock.patch.object(pipeline, "update_job"),
                mock.patch.object(
                    pipeline,
                    "run_process",
                    return_value=json.dumps({"decision": decision}),
                ) as run_process,
            ):
                selected = pipeline.ensure_remix_source_admissible(
                    "job_stream_duration", {}, source, root
                )

            self.assertEqual(selected, source)
            command = run_process.call_args.args[0]
            self.assertEqual(command[command.index("--content-end-sec") + 1], "20.000")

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
            decision.update(
                {
                    "sourceSha256": pipeline._sha256_file(source),
                    "sourceBytes": source.stat().st_size,
                    "contentEndSec": 30.0,
                }
            )
            with (
                mock.patch.object(pipeline, "RUN_REMIX_SOURCE_ADMISSIBILITY", Path(__file__)),
                mock.patch.object(
                    pipeline, "_source_admission_video_duration", return_value=30.0
                ),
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

    def test_provider_result_is_rejected_if_source_changes_during_review(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"source-A")
            stale_decision = normalize_source_admissibility(
                {
                    "admissible": True,
                    "confidence": 98,
                    "cleanExtractableBrollSecEstimate": 12.0,
                    "cleanSegments": [{"start": 0.0, "end": 12.0}],
                },
                content_duration_sec=30.0,
            )
            stale_decision.update(
                {
                    "sourceSha256": pipeline._sha256_file(source),
                    "sourceBytes": source.stat().st_size,
                    "contentEndSec": 30.0,
                }
            )

            def mutate_source_after_review(*_args, **_kwargs):
                source.write_bytes(b"source-B")
                return json.dumps({"decision": stale_decision})

            with (
                mock.patch.object(pipeline, "RUN_REMIX_SOURCE_ADMISSIBILITY", Path(__file__)),
                mock.patch.object(
                    pipeline, "_source_admission_video_duration", return_value=30.0
                ),
                mock.patch.object(pipeline, "_hard_ad_start_for_visual_qa", return_value=None),
                mock.patch.object(pipeline, "update_job"),
                mock.patch.object(
                    pipeline,
                    "run_process",
                    side_effect=mutate_source_after_review,
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, "exact current source"):
                    pipeline.ensure_remix_source_admissible(
                        "job_source_drift",
                        {},
                        source,
                        root,
                    )

    def test_proven_extract_rerenders_admission_geometry_before_empty_validation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"source")
            case_video = root / "selected.mp4"
            case_video.write_bytes(b"stale-selected-video")
            case_plan = case_video.with_suffix(".plan.json")
            case_plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "full_green",
                                "regions_norm": [],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            report = root / "proven-report.json"
            report.write_text(
                json.dumps(
                    {
                        "artifacts": {
                            "selected_plan": str(case_plan),
                            "selected_video": str(case_video),
                        }
                    }
                ),
                encoding="utf-8",
            )
            rerendered_video = root / "source-admission-rerender.mp4"
            rerendered_video.write_bytes(b"fresh-rerender")
            validated: list[tuple[Path, Path]] = []

            def seed_geometry(plan_path: Path, **_kwargs) -> int:
                payload = json.loads(plan_path.read_text(encoding="utf-8"))
                payload["frames"][0].update(
                    {
                        "action": "keep_regions",
                        "regions_norm": [
                            {
                                "shape": "rect",
                                "x": 0.1,
                                "y": 0.1,
                                "w": 0.8,
                                "h": 0.8,
                            }
                        ],
                    }
                )
                plan_path.write_text(json.dumps(payload), encoding="utf-8")
                return 0

            def validate_fresh(plan_path: Path, video_path: Path) -> tuple[bool, str]:
                validated.append((plan_path, video_path))
                return False, "stop-after-validation-proof"

            with (
                mock.patch.object(pipeline, "update_job"),
                mock.patch.object(
                    pipeline,
                    "_source_admissibility_preflight_enabled",
                    return_value=False,
                ),
                mock.patch.object(
                    pipeline,
                    "run_process",
                    return_value=json.dumps({"report": str(report)}),
                ),
                mock.patch.object(
                    pipeline,
                    "constrain_case_plan_to_admitted_source_segments",
                    side_effect=seed_geometry,
                ),
                mock.patch.object(
                    pipeline,
                    "_render_post_selection_case",
                    return_value=(case_plan, rerendered_video),
                ) as rerender,
                mock.patch.object(
                    pipeline,
                    "validate_case_only_not_empty",
                    side_effect=validate_fresh,
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, "stop-after-validation-proof"):
                    pipeline.run_proven_extract("job_test", source, root)

            rerender.assert_called_once()
            self.assertEqual(validated, [(case_plan, rerendered_video)])
            rendered_payload = json.loads(case_plan.read_text(encoding="utf-8"))
            self.assertEqual(rendered_payload["frames"][0]["action"], "keep_regions")


if __name__ == "__main__":
    unittest.main()
