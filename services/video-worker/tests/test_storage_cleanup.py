from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import storage_cleanup  # noqa: E402


def write_file(path: Path, payload: bytes = b"x") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)
    return path


class StorageCleanupTests(unittest.TestCase):
    def test_completed_root_growth_cleanup_preserves_batch_variant_artifacts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            remote_dir = tmp / "remote_worker_uploads"
            work_dir = jobs_dir / "job_parent"
            run_dir = work_dir / "proven_runtime" / "job_parent"
            final_path = write_file(work_dir / "job_parent_signal-yellow_subtitled.mp4")
            original_path = write_file(work_dir / "job_parent_source_with_hard_ad.mp4")
            case_video = write_file(run_dir / "job_parent_full_video_case_v4_precise.mp4")
            case_plan = write_file(run_dir / "job_parent_full_video_plan_v4_precise.json", b"{}")
            plan_sidecar = write_file(run_dir / "job_parent_full_video_case_v4_precise.plan.json", b"{}")
            report = write_file(run_dir / "job_parent_v1_precise_report.json", b"{}")
            negative_profile = write_file(run_dir / "job_parent_negative_profile.json", b"{}")
            subtitle_track = write_file(work_dir / "subtitle_track.json", b'{"segments":[]}')
            source_track = write_file(work_dir / "subtitle_track.creator_source.json", b'{"segments":[]}')
            sanitized_track = write_file(work_dir / "subtitle_track.creator_sanitized.json", b'{"segments":[]}')
            contamination_manifest = write_file(work_dir / "creator_contamination_manifest.json", b"{}")
            contamination_commit = write_file(work_dir / "creator_contamination_commit.json", b"{}")
            speaker_track = write_file(work_dir / "speaker_track.json", b"{}")
            subtitle_frame = write_file(work_dir / "subtitle_frames" / "frame_001.png")
            junk = write_file(run_dir / "dense_keep_raw" / "sample_001.txt", b"cache")
            junk_video = write_file(run_dir / "temporary_render.mp4", b"cache")

            row = {
                "id": "job_parent",
                "status": "COMPLETED",
                "project_mode": "growth",
                "parent_job_id": "",
                "updated_at": "2026-06-01T00:00:00Z",
                "work_dir": str(work_dir),
                "final_path": str(final_path),
                "original_path": str(original_path),
            }

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(storage_cleanup, "REMOTE_WORKER_UPLOADS_DIR", remote_dir),
                mock.patch.object(storage_cleanup, "_child_status_counts", return_value={}),
            ):
                result = storage_cleanup.cleanup_completed_job_cache(row, ignore_root_grace=True)

            self.assertTrue(result["ok"])
            for preserved in (
                final_path,
                original_path,
                case_video,
                case_plan,
                plan_sidecar,
                report,
                negative_profile,
                subtitle_track,
                source_track,
                sanitized_track,
                contamination_manifest,
                contamination_commit,
                speaker_track,
                subtitle_frame,
            ):
                self.assertTrue(preserved.exists(), preserved)
            self.assertFalse(junk.exists())
            self.assertFalse(junk_video.exists())

    def test_completed_variant_cleanup_keeps_final_and_publish_qa_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            remote_dir = tmp / "remote_worker_uploads"
            work_dir = jobs_dir / "job_parent_v1_abcdef"
            run_dir = work_dir / "proven_runtime" / "job_parent_v1_abcdef"
            final_path = write_file(work_dir / "job_parent_v1_abcdef_with_hard_ad.mp4")
            original_path = write_file(work_dir / "job_parent_v1_abcdef_source_with_hard_ad.mp4")
            case_video = write_file(run_dir / "job_parent_v1_abcdef_full_video_case_v4_precise.mp4")
            subtitle_track = write_file(work_dir / "subtitle_track.json", b'{"segments":[]}')
            publish_qa_report = write_file(work_dir / "remix_publish_qa.json", b'{"version":1}')
            publish_qa_review = write_file(work_dir / "remix_publish_qa_review.mp4", b"cache")

            row = {
                "id": "job_parent_v1_abcdef",
                "status": "COMPLETED",
                "project_mode": "growth",
                "parent_job_id": "job_parent",
                "updated_at": "2026-06-01T00:00:00Z",
                "work_dir": str(work_dir),
                "final_path": str(final_path),
                "original_path": str(original_path),
            }

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(storage_cleanup, "REMOTE_WORKER_UPLOADS_DIR", remote_dir),
            ):
                result = storage_cleanup.cleanup_completed_job_cache(row, ignore_root_grace=True)

            self.assertTrue(result["ok"])
            self.assertTrue(final_path.exists())
            self.assertTrue(publish_qa_report.exists())
            self.assertFalse(publish_qa_review.exists())
            self.assertFalse(original_path.exists())
            self.assertFalse(case_video.exists())
            self.assertFalse(subtitle_track.exists())

    def test_remote_final_outside_work_dir_still_preserves_master_commit_artifacts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            remote_dir = tmp / "remote_worker_uploads"
            work_dir = jobs_dir / "job_remote_parent"
            final_path = write_file(remote_dir / "job_remote_parent" / "final.mp4")
            original_path = write_file(work_dir / "job_remote_parent_creator_sanitized.mp4")
            commit = write_file(work_dir / "creator_contamination_commit.json", b"{}")
            manifest = write_file(work_dir / "creator_contamination_manifest.json", b"{}")
            sanitized_track = write_file(
                work_dir / "subtitle_track.creator_sanitized.json", b'{"segments":[]}'
            )
            junk = write_file(work_dir / "temporary-cache.bin", b"cache")
            row = {
                "id": "job_remote_parent",
                "status": "COMPLETED",
                "project_mode": "growth",
                "parent_job_id": "",
                "updated_at": "2026-06-01T00:00:00Z",
                "work_dir": str(work_dir),
                "final_path": str(final_path),
                "original_path": str(original_path),
            }

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(storage_cleanup, "REMOTE_WORKER_UPLOADS_DIR", remote_dir),
                mock.patch.object(storage_cleanup, "_child_status_counts", return_value={}),
            ):
                result = storage_cleanup.cleanup_completed_job_cache(row, ignore_root_grace=True)

            self.assertTrue(result["ok"])
            for preserved in (original_path, commit, manifest, sanitized_track):
                self.assertTrue(preserved.exists(), preserved)
            self.assertFalse(junk.exists())

    def test_cleanup_after_job_completed_is_manual_by_default(self) -> None:
        with (
            mock.patch.object(storage_cleanup, "get_job_row", side_effect=AssertionError("auto cleanup should not read job")),
            mock.patch.dict("os.environ", {storage_cleanup.AUTO_COMPLETED_CLEANUP_ENV: ""}, clear=False),
        ):
            self.assertEqual(storage_cleanup.cleanup_after_job_completed("job_parent"), [])

    def test_cleanup_after_job_completed_ignores_auto_cleanup_env(self) -> None:
        row = {
            "id": "job_parent",
            "status": "COMPLETED",
            "project_mode": "growth",
            "parent_job_id": "",
            "updated_at": "2026-06-01T00:00:00Z",
            "work_dir": "",
            "final_path": "",
            "original_path": "",
        }
        with (
            mock.patch.object(storage_cleanup, "get_job_row", side_effect=AssertionError("auto cleanup should not read job")),
            mock.patch.object(storage_cleanup, "cleanup_completed_job_cache", return_value={"ok": True}) as cleanup,
            mock.patch.dict("os.environ", {storage_cleanup.AUTO_COMPLETED_CLEANUP_ENV: "1"}, clear=False),
        ):
            self.assertEqual(storage_cleanup.cleanup_after_job_completed("job_parent"), [])
        cleanup.assert_not_called()

    def test_expired_failed_cleanup_removes_only_validated_scratch_roots(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            remote_dir = tmp / "remote_worker_uploads"
            work_dir = jobs_dir / "job_failed"
            work_file = write_file(work_dir / "partial-render.mp4", b"partial")
            remote_file = write_file(remote_dir / "job_failed" / "upload.mp4", b"upload")
            outside = write_file(tmp / "must-stay.txt", b"safe")
            row = {
                "id": "job_failed",
                "status": "FAILED",
                "work_dir": str(work_dir),
            }

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(storage_cleanup, "REMOTE_WORKER_UPLOADS_DIR", remote_dir),
            ):
                result = storage_cleanup.cleanup_expired_failed_job_cache(row)

            self.assertTrue(result["ok"])
            self.assertGreater(result["bytesRemoved"], 0)
            self.assertFalse(work_file.exists())
            self.assertFalse(remote_file.exists())
            self.assertTrue(outside.exists())

    def test_pressure_reclaimer_does_nothing_above_free_space_threshold(self) -> None:
        usage = mock.Mock(total=1000, used=600, free=400)
        with (
            mock.patch.object(storage_cleanup.shutil, "disk_usage", return_value=usage),
            mock.patch.object(
                storage_cleanup,
                "job_dir_reclaim_verdict",
                side_effect=AssertionError("no candidate should be inspected"),
            ),
        ):
            result = storage_cleanup.reclaim_job_workdirs_under_pressure(
                min_free_percent=30.0
            )

        self.assertTrue(result["stoppedAtThreshold"])
        self.assertEqual(result["checked"], 0)

    def test_pressure_reclaimer_never_cleans_a_protected_master(self) -> None:
        row = {"id": "job_master", "status": "COMPLETED"}
        usage = mock.Mock(total=1000, used=800, free=200)
        connection = mock.MagicMock()
        connection.__enter__.return_value.execute.return_value.fetchall.return_value = [row]
        with (
            mock.patch.object(storage_cleanup.shutil, "disk_usage", return_value=usage),
            mock.patch.object(storage_cleanup, "connect", return_value=connection),
            mock.patch.object(
                storage_cleanup,
                "job_dir_reclaim_verdict",
                return_value={
                    "jobId": "job_master",
                    "reclaimable": False,
                    "reason": "completed growth master has not been fanned yet",
                },
            ),
            mock.patch.object(storage_cleanup, "cleanup_completed_job_cache") as cleanup,
        ):
            result = storage_cleanup.reclaim_job_workdirs_under_pressure(
                min_free_percent=30.0
            )

        cleanup.assert_not_called()
        self.assertEqual(result["protected"], 1)
        self.assertEqual(result["reclaimed"], 0)

    def test_pressure_reclaimer_checks_verdict_immediately_before_cleanup(self) -> None:
        row = {"id": "job_variant", "status": "COMPLETED"}
        usage = mock.Mock(total=1000, used=800, free=200)
        connection = mock.MagicMock()
        connection.__enter__.return_value.execute.return_value.fetchall.return_value = [row]
        calls: list[str] = []

        def verdict(_row: object) -> dict[str, object]:
            calls.append("verdict")
            return {
                "jobId": "job_variant",
                "reclaimable": True,
                "reason": "row is a variant",
            }

        def cleanup(_row: object, **_kwargs: object) -> dict[str, object]:
            calls.append("cleanup")
            return {"ok": True, "skipped": False, "bytesRemoved": 123}

        with (
            mock.patch.object(storage_cleanup.shutil, "disk_usage", return_value=usage),
            mock.patch.object(storage_cleanup, "connect", return_value=connection),
            mock.patch.object(storage_cleanup, "job_dir_reclaim_verdict", side_effect=verdict),
            mock.patch.object(storage_cleanup, "cleanup_completed_job_cache", side_effect=cleanup),
        ):
            result = storage_cleanup.reclaim_job_workdirs_under_pressure(
                min_free_percent=30.0
            )

        self.assertEqual(calls, ["verdict", "cleanup"])
        self.assertEqual(result["reclaimed"], 1)
        self.assertEqual(result["bytesRemoved"], 123)

    def test_pressure_reclaimer_bounds_each_tick_and_journal_details(self) -> None:
        rows = [
            {"id": f"job_{index}", "status": "COMPLETED", "_reclaim_rowid": index}
            for index in range(11, 14)
        ]
        usage = mock.Mock(total=1000, used=800, free=200)
        connection = mock.MagicMock()
        connection.__enter__.return_value.execute.return_value.fetchall.return_value = rows

        def verdict(row: dict[str, object]) -> dict[str, object]:
            return {
                "jobId": row["id"],
                "reclaimable": False,
                "reason": "protected",
            }

        with (
            mock.patch.object(storage_cleanup.shutil, "disk_usage", return_value=usage),
            mock.patch.object(storage_cleanup, "connect", return_value=connection),
            mock.patch.object(storage_cleanup, "job_dir_reclaim_verdict", side_effect=verdict),
        ):
            result = storage_cleanup.reclaim_job_workdirs_under_pressure(
                min_free_percent=30.0,
                after_rowid=10,
                max_candidates=3,
                max_details=1,
            )

        execute = connection.__enter__.return_value.execute
        query_args = execute.call_args.args[1]
        self.assertEqual(query_args[-2:], (10, 3))
        self.assertEqual(result["checked"], 3)
        self.assertEqual(result["lastRowId"], 13)
        self.assertEqual(len(result["details"]), 1)
        self.assertEqual(result["detailsOmitted"], 2)

    def test_pressure_reclaimer_wraps_cursor_after_end_of_table(self) -> None:
        row = {"id": "job_wrapped", "status": "COMPLETED", "_reclaim_rowid": 4}
        usage = mock.Mock(total=1000, used=800, free=200)
        first_connection = mock.MagicMock()
        first_connection.__enter__.return_value.execute.return_value.fetchall.return_value = []
        wrapped_connection = mock.MagicMock()
        wrapped_connection.__enter__.return_value.execute.return_value.fetchall.return_value = [row]

        with (
            mock.patch.object(storage_cleanup.shutil, "disk_usage", return_value=usage),
            mock.patch.object(
                storage_cleanup,
                "connect",
                side_effect=[first_connection, wrapped_connection],
            ),
            mock.patch.object(
                storage_cleanup,
                "job_dir_reclaim_verdict",
                return_value={
                    "jobId": "job_wrapped",
                    "reclaimable": False,
                    "reason": "protected",
                },
            ),
        ):
            result = storage_cleanup.reclaim_job_workdirs_under_pressure(
                min_free_percent=30.0,
                after_rowid=999,
                max_candidates=5,
            )

        self.assertTrue(result["wrapped"])
        self.assertEqual(result["checked"], 1)
        self.assertEqual(result["lastRowId"], 4)

    def test_pressure_reclaimer_removes_expired_failed_scratch(self) -> None:
        row = {
            "id": "job_failed",
            "status": "FAILED",
            "_reclaim_rowid": 7,
        }
        usage = mock.Mock(total=1000, used=800, free=200)
        connection = mock.MagicMock()
        connection.__enter__.return_value.execute.return_value.fetchall.return_value = [row]
        with (
            mock.patch.object(storage_cleanup.shutil, "disk_usage", return_value=usage),
            mock.patch.object(storage_cleanup, "connect", return_value=connection),
            mock.patch.object(
                storage_cleanup,
                "job_dir_reclaim_verdict",
                return_value={
                    "jobId": "job_failed",
                    "reclaimable": True,
                    "reason": "growth root did not complete",
                },
            ),
            mock.patch.object(
                storage_cleanup,
                "cleanup_expired_failed_job_cache",
                return_value={"ok": True, "skipped": False, "bytesRemoved": 456},
            ) as cleanup_failed,
            mock.patch.object(storage_cleanup, "cleanup_completed_job_cache") as cleanup_completed,
        ):
            result = storage_cleanup.reclaim_job_workdirs_under_pressure(
                min_free_percent=30.0
            )

        cleanup_failed.assert_called_once_with(row, dry_run=False)
        cleanup_completed.assert_not_called()
        self.assertEqual(result["reclaimed"], 1)
        self.assertEqual(result["bytesRemoved"], 456)


if __name__ == "__main__":
    unittest.main()
