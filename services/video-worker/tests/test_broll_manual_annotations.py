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


if __name__ == "__main__":
    unittest.main()
