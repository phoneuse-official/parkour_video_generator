from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi import HTTPException


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import main as worker_main  # noqa: E402
from app.broll_manual_annotations import artifact_binding  # noqa: E402
from app.schemas import FixSegmentsRequest  # noqa: E402


class FixEditorManualRegionApiTests(unittest.TestCase):
    @staticmethod
    def _row(status: str = "FAILED", error: str = "B-roll extraction QA blocked release: background_leak"):
        return {
            "id": "job-failed",
            "title": "Failed B-roll master",
            "status": status,
            "project_mode": "growth",
            "error_message": error,
        }

    def test_failed_broll_qa_job_gets_source_context_and_hash_binding(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            case = root / "case.mp4"
            plan = root / "case.plan.json"
            for path in (source, case):
                path.write_bytes(b"video")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            qa = root / "final_qa.json"
            qa.write_text(
                json.dumps({"issues": [{"start": 1, "end": 2, "type": "character_leak"}]}),
                encoding="utf-8",
            )

            with (
                mock.patch.object(worker_main, "get_job_row", return_value=self._row()),
                mock.patch.object(
                    worker_main,
                    "_resolve_job_artifacts",
                    return_value=(source, case, plan, None, root),
                ),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=10.0),
            ):
                payload = worker_main.fix_context("job-failed")
                response = worker_main.fix_source("job-failed")
                expected_binding = artifact_binding(source, plan)

        self.assertEqual(payload["artifactBinding"], expected_binding)
        self.assertEqual(payload["qaIssues"][0]["issue_type"], "character_leak")
        self.assertEqual(response.path, str(source))

    def test_non_broll_failure_stays_ineligible(self) -> None:
        with mock.patch.object(
            worker_main,
            "get_job_row",
            return_value=self._row(error="TTS provider failed"),
        ):
            with self.assertRaises(HTTPException) as caught:
                worker_main._fix_editor_row("job-failed")
        self.assertEqual(caught.exception.status_code, 400)

    def test_natural_language_broll_qa_failures_are_eligible(self) -> None:
        errors = [
            "Severe background leakage occurs from 12.0s to 28.8s.",
            "There is one remaining character leak near the lower edge.",
            "The crop has missing material and is overtrimmed.",
        ]
        for error in errors:
            with self.subTest(error=error), mock.patch.object(
                worker_main,
                "get_job_row",
                return_value=self._row(error=error),
            ):
                row = worker_main._fix_editor_row("job-failed")
            self.assertEqual(row["status"], "FAILED")

    def test_manual_submit_rejects_stale_binding_and_starts_only_when_current(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            case = root / "case.mp4"
            plan = root / "case.plan.json"
            for path in (source, case):
                path.write_bytes(b"video")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            request = FixSegmentsRequest(
                segments=[
                    {
                        "start": 1.0,
                        "end": 2.0,
                        "issue_type": "background_leak",
                        "regions_norm": [{"x": 0.4, "y": 0.7, "w": 0.5, "h": 0.1}],
                    }
                ],
                artifact_binding={"version": 1},
            )

            common = (
                mock.patch.object(worker_main, "get_job_row", return_value=self._row()),
                mock.patch.object(
                    worker_main,
                    "_resolve_job_artifacts",
                    return_value=(source, case, plan, None, root),
                ),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=10.0),
            )
            with common[0], common[1], common[2]:
                with self.assertRaises(HTTPException) as caught:
                    worker_main.fix_segments("job-failed", request)
            self.assertEqual(caught.exception.status_code, 409)

            request.artifact_binding = artifact_binding(source, plan)
            with (
                mock.patch.object(worker_main, "get_job_row", return_value=self._row()),
                mock.patch.object(
                    worker_main,
                    "_resolve_job_artifacts",
                    return_value=(source, case, plan, None, root),
                ),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=10.0),
                mock.patch.object(worker_main, "update_job"),
                mock.patch.object(worker_main.threading, "Thread") as thread,
            ):
                payload = worker_main.fix_segments("job-failed", request)

        self.assertTrue(payload["ok"])
        self.assertEqual(payload["segmentCount"], 1)
        thread.assert_called_once()
        thread.return_value.start.assert_called_once()


if __name__ == "__main__":
    unittest.main()
