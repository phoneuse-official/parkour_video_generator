import os
import unittest
from pathlib import Path
from unittest import mock

from app import pipeline, remix_ai_policy


def admission_payload(*, geometry_end: float = 10.0) -> dict[str, object]:
    region = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5}
    return {
        "admissible": True,
        "blockingReasons": [],
        "contentEndSec": 10.0,
        "requiredCleanBrollSec": 4.0,
        "cleanSegments": [{"start": 0.0, "end": 10.0}],
        "segmentEvidence": [
            {
                "start": 0.0,
                "end": geometry_end,
                "geometryConfidence": 95,
                "autoGeometryReady": True,
                "regionsKeyframes": [
                    {"t": 0.0, "regionsNorm": [region]},
                    {"t": max(0.0, geometry_end - 0.001), "regionsNorm": [region]},
                ],
            }
        ],
    }


class RemixAiPolicyTests(unittest.TestCase):
    def test_adaptive_mode_is_the_low_cost_default(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(remix_ai_policy.remix_ai_mode(), "adaptive")
            self.assertTrue(remix_ai_policy.adaptive_geometry_extract_enabled())
            self.assertFalse(remix_ai_policy.speaker_review_ai_enabled())
            self.assertFalse(remix_ai_policy.publish_qa_ai_enabled())

    def test_legacy_mode_restores_optional_ai_reviews(self) -> None:
        with mock.patch.dict(os.environ, {"REMIX_AI_MODE": "legacy"}, clear=True):
            self.assertFalse(remix_ai_policy.adaptive_geometry_extract_enabled())
            self.assertTrue(remix_ai_policy.speaker_review_ai_enabled())
            self.assertTrue(remix_ai_policy.publish_qa_ai_enabled())

    def test_signed_geometry_must_cover_release_target(self) -> None:
        complete = pipeline.admission_geometry_extract_verdict(admission_payload())
        incomplete = pipeline.admission_geometry_extract_verdict(
            admission_payload(geometry_end=6.0)
        )
        self.assertTrue(complete["ok"])
        self.assertEqual(complete["signedGeometrySec"], 10.0)
        self.assertFalse(incomplete["ok"])
        self.assertIn("7.000s is required", str(incomplete["reason"]))

    def test_adaptive_extract_does_not_call_ai_when_local_path_succeeds(self) -> None:
        expected = {"adaptive_local_extract": True}
        with (
            mock.patch.object(pipeline, "adaptive_geometry_extract_enabled", return_value=True),
            mock.patch.object(
                pipeline,
                "run_admission_geometry_extract",
                return_value=expected,
            ) as local_extract,
            mock.patch.object(pipeline, "run_proven_extract") as ai_extract,
        ):
            result = pipeline.run_adaptive_extract(
                "job_local",
                Path("/tmp/source.mp4"),
                Path("/tmp/work"),
                {"id": "job_local"},
            )
        self.assertIs(result, expected)
        local_extract.assert_called_once()
        ai_extract.assert_not_called()

    def test_adaptive_extract_escalates_uncertain_geometry(self) -> None:
        expected = {"adaptive_local_extract": False}
        with (
            mock.patch.object(pipeline, "adaptive_geometry_extract_enabled", return_value=True),
            mock.patch.object(
                pipeline,
                "run_admission_geometry_extract",
                side_effect=RuntimeError("geometry incomplete"),
            ),
            mock.patch.object(pipeline, "job_was_paused", return_value=False),
            mock.patch.object(pipeline, "update_job"),
            mock.patch.object(pipeline, "run_proven_extract", return_value=expected) as ai_extract,
        ):
            result = pipeline.run_adaptive_extract(
                "job_uncertain",
                Path("/tmp/source.mp4"),
                Path("/tmp/work"),
                {"id": "job_uncertain"},
            )
        self.assertIs(result, expected)
        ai_extract.assert_called_once()


if __name__ == "__main__":
    unittest.main()
