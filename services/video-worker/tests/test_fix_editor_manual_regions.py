from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi import HTTPException


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import main as worker_main  # noqa: E402
from app import pipeline  # noqa: E402
from app.broll_manual_annotations import artifact_binding  # noqa: E402
from app.schemas import FixSegmentsRequest  # noqa: E402


class FixEditorManualRegionApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.repair_reservation = mock.patch.object(
            worker_main,
            "begin_childless_job_repair",
            return_value="FAILED",
        )
        self.begin_repair = self.repair_reservation.start()
        self.children_guard = mock.patch.object(
            worker_main,
            "job_has_children",
            return_value=False,
        )
        self.has_children = self.children_guard.start()

    def tearDown(self) -> None:
        self.children_guard.stop()
        self.repair_reservation.stop()
        with worker_main.FIX_SEGMENTS_LOCK:
            worker_main.FIX_SEGMENTS_IN_FLIGHT.clear()

    @staticmethod
    def _row(status: str = "FAILED", error: str = "B-roll extraction QA blocked release: background_leak"):
        return {
            "id": "job-failed",
            "title": "Failed B-roll master",
            "status": status,
            "phase": "B-roll QA failed" if status == "FAILED" else "Ready to review",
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

    def test_fix_context_shows_only_newest_qa_round(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            case = root / "case.mp4"
            plan = root / "case.plan.json"
            for path in (source, case):
                path.write_bytes(b"video")
            plan.write_text('{"frames":[]}', encoding="utf-8")

            old_qa = root / "old_final_qa.json"
            old_qa.write_text(
                json.dumps(
                    {
                        "issues": [
                            {"start": 1, "end": 2, "type": "character_leak"},
                            {"start": 3, "end": 4, "type": "missing_material"},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            newest_dir = root / "final_qa_post_selection_v2"
            newest_dir.mkdir()
            newest_qa = newest_dir / "current_final_qa.json"
            newest_qa.write_text(
                json.dumps(
                    {
                        "issues": [
                            {"start": 8, "end": 9, "type": "overtrimmed"}
                        ]
                    }
                ),
                encoding="utf-8",
            )
            # CI overlay filesystems may give consecutive touch() calls the
            # same mtime. Make the chronology under test explicit.
            old_mtime_ns = 1_700_000_000_000_000_000
            os.utime(old_qa, ns=(old_mtime_ns, old_mtime_ns))
            os.utime(
                newest_qa,
                ns=(old_mtime_ns + 1_000_000_000, old_mtime_ns + 1_000_000_000),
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

        self.assertEqual(
            payload["qaIssues"],
            [
                {
                    "start": 8.0,
                    "end": 9.0,
                    "issue_type": "overtrimmed",
                    "description": "",
                    "severity": "",
                }
            ],
        )

    def test_clean_newest_qa_does_not_resurrect_old_findings(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            old_qa = root / "old_final_qa.json"
            old_qa.write_text(
                json.dumps(
                    {"issues": [{"start": 1, "end": 2, "type": "wrong_region"}]}
                ),
                encoding="utf-8",
            )
            current_qa = root / "current_targeted_audit.json"
            current_qa.write_text(json.dumps({"issues": []}), encoding="utf-8")
            old_mtime_ns = 1_700_000_000_000_000_000
            os.utime(old_qa, ns=(old_mtime_ns, old_mtime_ns))
            os.utime(
                current_qa,
                ns=(old_mtime_ns + 1_000_000_000, old_mtime_ns + 1_000_000_000),
            )

            issues = worker_main._fix_context_issues(root)

        self.assertEqual(issues, [])

    def test_non_broll_failure_stays_ineligible(self) -> None:
        with mock.patch.object(
            worker_main,
            "get_job_row",
            return_value=self._row(error="TTS provider failed"),
        ):
            with self.assertRaises(HTTPException) as caught:
                worker_main._fix_editor_row("job-failed")
        self.assertEqual(caught.exception.status_code, 400)

    def test_processing_broll_repair_stays_open_after_reload(self) -> None:
        row = self._row(status="PROCESSING", error="")
        row["phase"] = "B-roll repair"
        with mock.patch.object(worker_main, "get_job_row", return_value=row):
            reopened = worker_main._fix_editor_row("job-failed")

        self.assertEqual(reopened["status"], "PROCESSING")
        self.assertEqual(worker_main._fix_editor_mode(reopened), "qa")

    def test_failed_broll_repair_stays_open_for_correction(self) -> None:
        row = self._row(
            status="FAILED",
            error="B-roll verification is stale or unbound.",
        )
        row["phase"] = "B-roll repair failed"
        with mock.patch.object(worker_main, "get_job_row", return_value=row):
            reopened = worker_main._fix_editor_row("job-failed")

        self.assertEqual(reopened["status"], "FAILED")
        self.assertEqual(worker_main._fix_editor_mode(reopened), "qa")

    def test_coverage_editor_does_not_preload_rejected_qa_ranges(self) -> None:
        script = (WORKER_ROOT / "static" / "fix.js").read_text(encoding="utf-8")
        self.assertIn(
            'state.repairMode !== "coverage" && !payload.fixState && qaIssues.length',
            script,
        )
        self.assertNotIn("prompt(", script)
        html = (WORKER_ROOT / "static" / "fix.html").read_text(encoding="utf-8")
        self.assertIn('id="manualRangeDialog"', html)
        self.assertIn('id="variantCountDialog"', html)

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

    def test_clean_coverage_shortfall_is_eligible_and_exposes_deficit(self) -> None:
        error = (
            "Source suitability preflight could not be realized by the extraction plan: "
            "only 47.243s of admitted B-roll remains; 50.000s is required."
        )
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            case = root / "case.mp4"
            plan = root / "case.plan.json"
            source.write_bytes(b"source")
            case.write_bytes(b"case")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            row = self._row(error=error)
            with (
                mock.patch.object(worker_main, "get_job_row", return_value=row),
                mock.patch.object(
                    worker_main,
                    "_resolve_job_artifacts",
                    return_value=(source, case, plan, None, root),
                ),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=80.0),
                mock.patch.object(worker_main, "_hard_ad_start_for_visual_qa", return_value=70.0),
            ):
                payload = worker_main.fix_context("job-failed")

        self.assertEqual(payload["repairMode"], "coverage")
        self.assertEqual(payload["coverage"]["retainedSec"], 47.243)
        self.assertEqual(payload["coverage"]["requiredSec"], 50.0)
        self.assertEqual(payload["coverage"]["deficitSec"], 2.757)
        self.assertEqual(payload["maxEditableEndSec"], 70.0)

    def test_clean_coverage_submit_requires_rectangles(self) -> None:
        error = (
            "Source suitability preflight could not be realized by the extraction plan: "
            "only 4.000s of admitted B-roll remains; 5.000s is required."
        )
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            case = root / "case.mp4"
            plan = root / "case.plan.json"
            source.write_bytes(b"source")
            case.write_bytes(b"case")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            request = FixSegmentsRequest(
                segments=[{"start": 1.0, "end": 2.0, "issue_type": "missing_material"}],
                artifact_binding=artifact_binding(source, plan),
            )
            with (
                mock.patch.object(worker_main, "get_job_row", return_value=self._row(error=error)),
                mock.patch.object(
                    worker_main,
                    "_resolve_job_artifacts",
                    return_value=(source, case, plan, None, root),
                ),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=10.0),
            ):
                with self.assertRaises(HTTPException) as caught:
                    worker_main.fix_segments("job-failed", request)
        self.assertEqual(caught.exception.status_code, 400)
        self.assertIn("exact B-roll rectangle", str(caught.exception.detail))

    def test_clean_coverage_submit_carries_the_release_target_to_repair(self) -> None:
        error = (
            "Source suitability preflight could not be realized by the extraction plan: "
            "only 4.000s of admitted B-roll remains; 5.000s is required."
        )
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            case = root / "case.mp4"
            plan = root / "case.plan.json"
            source.write_bytes(b"source")
            case.write_bytes(b"case")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            request = FixSegmentsRequest(
                segments=[
                    {
                        "start": 1.0,
                        "end": 2.5,
                        "issue_type": "missing_material",
                        "regions_norm": [{"x": 0.2, "y": 0.1, "w": 0.5, "h": 0.4}],
                    }
                ],
                artifact_binding=artifact_binding(source, plan),
            )
            with (
                mock.patch.object(worker_main, "get_job_row", return_value=self._row(error=error)),
                mock.patch.object(
                    worker_main,
                    "_resolve_job_artifacts",
                    return_value=(source, case, plan, None, root),
                ),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=10.0),
                mock.patch.object(worker_main, "_hard_ad_start_for_visual_qa", return_value=8.0),
                mock.patch.object(worker_main, "update_job"),
                mock.patch.object(worker_main.threading, "Thread") as thread,
            ):
                payload = worker_main.fix_segments("job-failed", request)

        self.assertTrue(payload["ok"])
        self.assertEqual(thread.call_args.kwargs["args"][-2:], ("coverage", 5.0))

    def test_clean_coverage_submit_allows_audited_removal_alongside_rectangle(self) -> None:
        error = (
            "Source suitability preflight could not be realized by the extraction plan: "
            "only 4.000s of admitted B-roll remains; 5.000s is required."
        )
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            case = root / "case.mp4"
            plan = root / "case.plan.json"
            source.write_bytes(b"source")
            case.write_bytes(b"case")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            request = FixSegmentsRequest(
                segments=[
                    {
                        "start": 1.0,
                        "end": 2.5,
                        "issue_type": "missing_material",
                        "regions_norm": [{"x": 0.2, "y": 0.1, "w": 0.5, "h": 0.4}],
                    },
                    {
                        "start": 3.0,
                        "end": 3.5,
                        "issue_type": "background_leak",
                    },
                ],
                artifact_binding=artifact_binding(source, plan),
            )
            with (
                mock.patch.object(worker_main, "get_job_row", return_value=self._row(error=error)),
                mock.patch.object(
                    worker_main,
                    "_resolve_job_artifacts",
                    return_value=(source, case, plan, None, root),
                ),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=10.0),
                mock.patch.object(worker_main, "_hard_ad_start_for_visual_qa", return_value=8.0),
                mock.patch.object(worker_main, "update_job"),
                mock.patch.object(worker_main.threading, "Thread") as thread,
            ):
                payload = worker_main.fix_segments("job-failed", request)

        self.assertTrue(payload["ok"])
        self.assertEqual(payload["segmentCount"], 2)
        submitted_segments = thread.call_args.kwargs["args"][1]
        self.assertTrue(submitted_segments[0]["regions_norm"])
        self.assertEqual(submitted_segments[1]["regions_norm"], [])
        self.assertEqual(thread.call_args.kwargs["args"][-2:], ("coverage", 5.0))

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

    def test_second_repair_submission_is_rejected_while_first_is_running(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            case = root / "case.mp4"
            plan = root / "case.plan.json"
            source.write_bytes(b"source")
            case.write_bytes(b"case")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            request = FixSegmentsRequest(
                segments=[{"start": 1.0, "end": 2.0, "issue_type": "background_leak"}],
                artifact_binding=artifact_binding(source, plan),
            )
            with (
                mock.patch.object(worker_main, "get_job_row", return_value=self._row()),
                mock.patch.object(
                    worker_main,
                    "_resolve_job_artifacts",
                    return_value=(source, case, plan, None, root),
                ),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=10.0),
                mock.patch.object(worker_main.threading, "Thread") as thread,
            ):
                first = worker_main.fix_segments("job-failed", request)
                with self.assertRaises(HTTPException) as caught:
                    worker_main.fix_segments("job-failed", request)

        self.assertTrue(first["ok"])
        self.assertEqual(caught.exception.status_code, 409)
        self.assertIn("already running", str(caught.exception.detail))
        self.begin_repair.assert_called_once()
        thread.assert_called_once()

    def test_repair_reservation_rejects_a_master_that_gained_children(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            case = root / "case.mp4"
            plan = root / "case.plan.json"
            source.write_bytes(b"source")
            case.write_bytes(b"case")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            request = FixSegmentsRequest(
                segments=[{"start": 1.0, "end": 2.0, "issue_type": "background_leak"}],
                artifact_binding=artifact_binding(source, plan),
            )
            self.begin_repair.side_effect = ValueError(
                "This master already has Variant children; repair requires a new master lineage."
            )
            with (
                mock.patch.object(worker_main, "get_job_row", return_value=self._row()),
                mock.patch.object(worker_main, "job_has_children", return_value=False),
                mock.patch.object(
                    worker_main,
                    "_resolve_job_artifacts",
                    return_value=(source, case, plan, None, root),
                ),
                mock.patch.object(worker_main, "ffprobe_duration", return_value=10.0),
                mock.patch.object(worker_main.threading, "Thread") as thread,
            ):
                with self.assertRaises(HTTPException) as caught:
                    worker_main.fix_segments("job-failed", request)

        self.assertEqual(caught.exception.status_code, 409)
        self.assertIn("Variant children", str(caught.exception.detail))
        thread.assert_not_called()

    def test_artifact_resolution_prefers_the_last_paired_failure_plan(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"source")
            older_video = root / "sample_full_video_case_v4_precise.mp4"
            older_plan = root / "sample_full_video_case_v4_precise.plan.json"
            newer_video = root / "sample_full_video_case_v4_precise_post_selection_v1.mp4"
            newer_plan = root / "sample_full_video_case_v4_precise_post_selection_v1.plan.json"
            older_video.write_bytes(b"older")
            older_plan.write_text('{"frames":[]}', encoding="utf-8")
            newer_video.write_bytes(b"newer")
            newer_plan.write_text('{"frames":[]}', encoding="utf-8")
            newer_plan.touch()
            row = {
                "id": "job-failed",
                "work_dir": str(root),
                "original_path": str(source),
                "source_identity_json": None,
            }
            with mock.patch.object(pipeline, "get_job_row", return_value=row):
                _source, case_video, case_plan, _negative, _work = pipeline._resolve_job_artifacts(
                    "job-failed"
                )

        self.assertEqual(case_video, newer_video)
        self.assertEqual(case_plan, newer_plan)


if __name__ == "__main__":
    unittest.main()
