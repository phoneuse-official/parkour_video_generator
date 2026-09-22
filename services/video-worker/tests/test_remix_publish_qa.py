import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from app import remix_publish_qa


def clean_provider_payload() -> str:
    return json.dumps(
        {
            "publish_score": 96,
            "decision": "pass",
            "summary": "Complete and publishable.",
            "issues": [],
            "checks": {
                "hook_clear_in_2s": True,
                "script_matches_visuals": True,
                "captions_readable": True,
                "cta_visible": True,
                "brand_safe": True,
                "music_not_overpowering": True,
                "background_not_distracting": True,
                "looks_publish_ready": True,
            },
        }
    )


class RemixPublishQaTests(unittest.TestCase):
    def test_exclusive_job_is_not_sent_to_remix_publish_qa(self) -> None:
        reviewer = mock.Mock()
        result = remix_publish_qa.remix_publish_qa_snapshot(
            {
                "id": "exclusive_job",
                "pipeline": "exclusive",
                "work_dir": "/does/not/matter",
                "final_path": "/does/not/matter.mp4",
            },
            reviewer=reviewer,
        )
        self.assertIsNone(result)
        reviewer.assert_not_called()

    def test_provider_publish_qa_is_off_by_default(self) -> None:
        reviewer = mock.Mock()
        with mock.patch.dict("os.environ", {}, clear=True):
            result = remix_publish_qa.remix_publish_qa_snapshot(
                {"id": "normal_job", "pipeline": "remix"},
                reviewer=reviewer,
            )
        self.assertIsNone(result)
        reviewer.assert_not_called()

    def test_writes_hash_bound_provider_pass_and_reuses_it(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            work = Path(temp_dir)
            final = work / "final.mp4"
            final.write_bytes(b"final-video")
            review = work / "review.mp4"
            review.write_bytes(b"review-video")
            row = {
                "id": "job_pass",
                "work_dir": str(work),
                "final_path": str(final),
                "selected_character_ids": json.dumps(["peter_interviewcoder", "stewie_clean"]),
                "hard_ad_id": None,
            }
            reviewer = mock.Mock(return_value=clean_provider_payload())
            binding = {
                "finalSha256": "a" * 64,
                "finalBytes": final.stat().st_size,
                "finalDurationSec": 12.0,
            }
            with (
                mock.patch.dict("os.environ", {"REMIX_PUBLISH_QA_AI": "1"}, clear=False),
                mock.patch.object(remix_publish_qa, "_stable_binding", return_value=binding),
                mock.patch.object(remix_publish_qa, "_prepare_review", return_value=review),
                mock.patch.object(remix_publish_qa, "video_content", return_value={"type": "image_url"}),
            ):
                first = remix_publish_qa.remix_publish_qa_snapshot(row, reviewer=reviewer)
                second = remix_publish_qa.remix_publish_qa_snapshot(row, reviewer=reviewer)

            self.assertEqual(first, second)
            self.assertEqual(first["status"], "completed")
            self.assertTrue(first["providerReview"])
            self.assertFalse(first["fallback"])
            self.assertEqual(first["publishScore"], 96)
            self.assertEqual(first["decision"], "pass")
            self.assertEqual(first["artifactBinding"], binding)
            reviewer.assert_called_once()

    def test_provider_error_is_persisted_but_never_becomes_a_review(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            work = Path(temp_dir)
            final = work / "final.mp4"
            final.write_bytes(b"final-video")
            row = {"id": "job_error", "work_dir": str(work), "final_path": str(final)}
            binding = {
                "finalSha256": "b" * 64,
                "finalBytes": final.stat().st_size,
                "finalDurationSec": 8.0,
            }
            with (
                mock.patch.dict("os.environ", {"REMIX_PUBLISH_QA_AI": "1"}, clear=False),
                mock.patch.object(remix_publish_qa, "_stable_binding", return_value=binding),
                mock.patch.object(remix_publish_qa, "_prepare_review", side_effect=RuntimeError("provider unavailable")),
            ):
                result = remix_publish_qa.remix_publish_qa_snapshot(row)

            self.assertEqual(result["status"], "error")
            self.assertFalse(result["providerReview"])
            self.assertIn("provider unavailable", result["reason"])

    def test_incomplete_pass_is_downgraded_to_repair(self) -> None:
        payload = json.loads(clean_provider_payload())
        payload["checks"]["captions_readable"] = False
        normalized = remix_publish_qa._normalize_payload(payload)
        self.assertEqual(normalized["decision"], "repair")
        self.assertFalse(normalized["checks"]["captionsReadable"])

    def test_malformed_checks_fail_closed(self) -> None:
        payload = json.loads(clean_provider_payload())
        del payload["checks"]["looks_publish_ready"]
        with self.assertRaisesRegex(RuntimeError, "looks_publish_ready"):
            remix_publish_qa._normalize_payload(payload)


if __name__ == "__main__":
    unittest.main()
