from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.broll_manual_annotations import (  # noqa: E402
    artifact_binding,
    binding_matches,
    extend_source_admissibility_with_manual_regions,
    manual_exclusion_issue,
    manual_issue,
    normalize_segments,
    write_evidence,
)


class ManualBrollAnnotationTests(unittest.TestCase):
    def test_normalizes_exact_rectangles_and_builds_two_boundary_keyframes(self) -> None:
        segments = normalize_segments(
            [
                {
                    "start": 4.2,
                    "end": 6.7,
                    "issue_type": "character_leak",
                    "regions_norm": [{"x": 0.4, "y": 0.7, "w": 0.59, "h": 0.11}],
                }
            ],
            duration_sec=10.0,
        )
        issue = manual_issue(segments[0])

        self.assertTrue(segments[0]["regions_norm"][0]["manual_broll_region"])
        self.assertEqual(issue["suggested_action"], "adjust_regions")
        self.assertEqual(
            [row["t"] for row in issue["suggested_regions_keyframes"]],
            [4.2, 6.7],
        )
        self.assertTrue(issue["manual_operator_annotation"])

    def test_rejects_out_of_frame_and_tiny_rectangles(self) -> None:
        for region in (
            {"x": 0.9, "y": 0.2, "w": 0.2, "h": 0.2},
            {"x": 0.2, "y": 0.2, "w": 0.005, "h": 0.2},
        ):
            with self.subTest(region=region), self.assertRaises(ValueError):
                normalize_segments(
                    [{"start": 1.0, "end": 2.0, "regions_norm": [region]}],
                    duration_sec=3.0,
                )

    def test_operator_no_region_annotation_forces_full_green(self) -> None:
        issue = manual_exclusion_issue(
            {"start": 78.1, "end": 78.5, "issue_type": "background_leak"}
        )

        self.assertEqual(issue["suggested_action"], "full_green")
        self.assertEqual(issue["suggested_regions_keyframes"], [])
        self.assertFalse(issue["material_present"])
        self.assertTrue(issue["background_present"])
        self.assertTrue(issue["manual_no_region_annotation"])

    def test_binding_and_evidence_are_hash_bound(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            plan = root / "plan.json"
            evidence = root / "manual.json"
            source.write_bytes(b"source-v1")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            binding = artifact_binding(source, plan)
            payload = write_evidence(
                evidence,
                job_id="job-1",
                binding=binding,
                segments=[
                    {
                        "start": 1.0,
                        "end": 2.0,
                        "issue_type": "wrong_region",
                        "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.4}],
                    }
                ],
            )

            self.assertTrue(binding_matches(binding, source, plan))
            self.assertEqual(
                json.loads(evidence.read_text(encoding="utf-8"))["annotationSha256"],
                payload["annotationSha256"],
            )
            plan.write_text('{"frames":[{}]}', encoding="utf-8")
            self.assertFalse(binding_matches(binding, source, plan))

    def test_manual_regions_extend_coverage_without_crossing_hard_ad(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan = root / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "contentEndSec": 10.0,
                            "requiredCleanBrollSec": 5.0,
                            "cleanSegments": [{"start": 0.0, "end": 3.0}],
                        },
                        "frames": [],
                    }
                ),
                encoding="utf-8",
            )
            admission = extend_source_admissibility_with_manual_regions(
                plan,
                segments=[
                    {
                        "start": 3.0,
                        "end": 5.5,
                        "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.5, "h": 0.4}],
                    }
                ],
                evidence={"annotationSha256": "evidence-sha"},
                hard_ad_start_sec=8.0,
                coverage_required_sec=5.0,
            )

            self.assertEqual(admission["cleanSegments"], [{"start": 0.0, "end": 5.5}])
            self.assertEqual(admission["manualCleanSegments"], [{"start": 3.0, "end": 5.5}])
            self.assertEqual(admission["manualExcludedSegments"], [])
            self.assertEqual(admission["manualAnnotationSha256"], "evidence-sha")
            self.assertEqual(admission["manualCoverageTargetSec"], 5.0)

            with self.assertRaisesRegex(ValueError, "hard-ad boundary"):
                extend_source_admissibility_with_manual_regions(
                    plan,
                    segments=[
                        {
                            "start": 7.5,
                            "end": 8.5,
                            "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.5, "h": 0.4}],
                        }
                    ],
                    evidence={"annotationSha256": "second-sha"},
                    hard_ad_start_sec=8.0,
                )

    def test_operator_exclusions_correct_false_positive_clean_intervals(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            plan = Path(tmp_dir) / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "source_admissibility": {
                            "contentEndSec": 10.0,
                            "requiredCleanBrollSec": 2.0,
                            "cleanSegments": [{"start": 0.0, "end": 8.0}],
                        },
                        "frames": [],
                    }
                ),
                encoding="utf-8",
            )

            admission = extend_source_admissibility_with_manual_regions(
                plan,
                segments=[
                    {
                        "start": 8.0,
                        "end": 9.0,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.5, "h": 0.4}
                        ],
                    }
                ],
                excluded_segments=[
                    {"start": 2.0, "end": 3.0, "issue_type": "background_leak"},
                    {"start": 5.0, "end": 6.5, "issue_type": "background_leak"},
                ],
                evidence={"annotationSha256": "corrected-evidence-sha"},
                hard_ad_start_sec=None,
            )

            self.assertEqual(
                admission["cleanSegments"],
                [
                    {"start": 0.0, "end": 2.0},
                    {"start": 3.0, "end": 5.0},
                    {"start": 6.5, "end": 9.0},
                ],
            )
            self.assertEqual(
                admission["manualExcludedSegments"],
                [{"start": 2.0, "end": 3.0}, {"start": 5.0, "end": 6.5}],
            )


if __name__ == "__main__":
    unittest.main()
