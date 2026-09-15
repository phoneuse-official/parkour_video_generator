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

from app import db, job_completion, main, pipeline  # noqa: E402
from app.remix_lineage_contract import (  # noqa: E402
    daily_remix_child_contract_mismatch,
    daily_remix_master_contract,
    parse_daily_remix_request_key,
    row_is_daily_remix_namespace_owned,
)
from app.remix_delivery_evidence import RemixDeliveryVerdict  # noqa: E402


def deliver_all(_master, children):
    return {
        str(child["id"]): RemixDeliveryVerdict(
            state="deliverable",
            reason="authoritative_artifact_ready",
            artifact_id=f"remix-version:{'a' * 64}",
        )
        for child in children
    }


def payload(
    job_id: str,
    *,
    status: str = "QUEUED",
    company_id: str = "interviewcoder",
    day: str = "2026-08-18",
    request_key: str | None = None,
    parent_job_id: str | None = None,
    variant_index: int | None = None,
    hard_ad_id: str = "",
    delivery_root_id: str = "remix:job_master",
) -> dict[str, object]:
    peter_id = (
        "peter_cluely" if company_id == "cluely" else "peter_interviewcoder"
    )
    now = f"{day}T00:00:00Z"
    return {
        "id": job_id,
        "source_video_id": f"source-{job_id}",
        "title": job_id,
        "status": status,
        "phase": "Remote render" if status == "PROCESSING" else "Queued",
        "progress": 90 if status == "PROCESSING" else 0,
        "created_at": now,
        "updated_at": now,
        "duration_label": "00:30",
        "source_type": "profile",
        "source_label": "@source",
        "poster_seed": job_id,
        "credits_cost": 0,
        "selected_character_ids": json.dumps(["stewie_clean", peter_id]),
        "subtitle_template_id": "signal-yellow",
        "subtitle_position": "safe",
        "resolution": "1080x1920",
        "output_label": job_id,
        "project_mode": "growth",
        "pipeline": "remix",
        "company_id": company_id,
        "batch_day_key": day,
        "request_key": request_key,
        "parent_job_id": parent_job_id,
        "variant_index": variant_index,
        "hard_ad_id": hard_ad_id,
        "delivery_root_id": delivery_root_id,
        "batch_variant_target": 65 if parent_job_id is None else None,
        "batch_variant_canary": 3 if parent_job_id is None else None,
    }


class DailyRemixLineageContractTests(unittest.TestCase):
    def test_namespace_is_owned_even_when_contract_key_is_malformed(self) -> None:
        row = payload(
            "job_master",
            request_key="daily-remix:not-a-day:interviewcoder:1",
        )

        self.assertTrue(row_is_daily_remix_namespace_owned(row))
        self.assertIsNone(parse_daily_remix_request_key(row["request_key"]))

    def test_manifest_surfaces_malformed_daily_master_as_blocked(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            database = Path(tmp_dir) / "manifest.sqlite3"
            with mock.patch.object(db, "DB_PATH", database):
                db.init_db()
                master = payload(
                    "job_master",
                    status="COMPLETED",
                    request_key="daily-remix:not-a-day:interviewcoder:1",
                )
                db.insert_job(master)
                with mock.patch.object(
                    db, "remix_delivery_verdicts", side_effect=deliver_all
                ):
                    manifest = db.list_daily_remix_pack_manifests("2026-08-18")[0]

        self.assertEqual(manifest["status"], db.FANOUT_STATE_BLOCKED)
        self.assertEqual(manifest["obligationKey"], master["request_key"])
        self.assertEqual(
            manifest["contractMismatches"],
            [{"jobId": "job_master", "reason": "request_key_invalid"}],
        )

    def test_child_must_inherit_company_peter_hard_ad_and_delivery_root(self) -> None:
        master = payload(
            "job_master",
            request_key="daily-remix:2026-08-18:cluely:1",
            company_id="cluely",
            hard_ad_id="ad_cluely_v1",
        )
        child = payload(
            "job_child",
            company_id="cluely",
            parent_job_id="job_master",
            variant_index=1,
            hard_ad_id="ad_cluely_v1",
        )

        contract = daily_remix_master_contract(master)
        self.assertEqual(contract.peter_id, "peter_cluely")
        self.assertIsNone(daily_remix_child_contract_mismatch(master, child))

        child["hard_ad_id"] = ""
        self.assertEqual(
            daily_remix_child_contract_mismatch(master, child),
            "child_hard_ad_mismatch",
        )

    def test_allocator_blocks_contract_invalid_success_and_excludes_it_from_counts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            database = Path(tmp_dir) / "lineage.sqlite3"
            with mock.patch.object(db, "DB_PATH", database):
                db.init_db()
                master = payload(
                    "job_master",
                    status="COMPLETED",
                    request_key="daily-remix:2026-08-18:interviewcoder:1",
                )
                db.insert_job(master)

                def factory(index: int) -> dict[str, object]:
                    return payload(
                        f"job_child_{index}",
                        parent_job_id="job_master",
                        variant_index=index,
                    )

                created = db.insert_batch_variant_jobs(
                    "job_master",
                    3,
                    factory,
                    target_total=3,
                    completed_fanout_state=db.FANOUT_STATE_CANARY,
                )
                self.assertEqual(created["count"], 3)
                with db.connect() as conn:
                    conn.execute(
                        "UPDATE jobs SET status = 'COMPLETED' WHERE parent_job_id = ?",
                        ("job_master",),
                    )
                    conn.execute(
                        "UPDATE jobs SET hard_ad_id = 'wrong-ad' "
                        "WHERE parent_job_id = ? AND variant_index = 2",
                        ("job_master",),
                    )

                result = db.insert_batch_variant_replacement_jobs(
                    "job_master",
                    65,
                    130,
                    factory,
                )
                with mock.patch.object(
                    db, "remix_delivery_verdicts", side_effect=deliver_all
                ):
                    manifest = db.list_daily_remix_pack_manifests("2026-08-18")[0]

        self.assertEqual(result["count"], 0)
        self.assertEqual(result["fanoutState"], db.FANOUT_STATE_BLOCKED)
        self.assertEqual(result["completedCount"], 2)
        self.assertEqual(result["viableCount"], 2)
        self.assertIn("child_hard_ad_mismatch", str(result["blockedReason"]))
        self.assertEqual(manifest["completed"], 2)
        self.assertEqual(len(manifest["contractMismatches"]), 1)
        self.assertFalse(manifest["ready"])

    def test_canary_completion_with_wrong_contract_blocks_before_fanout(self) -> None:
        master = payload(
            "job_master",
            status="COMPLETED",
            request_key="daily-remix:2026-08-18:interviewcoder:1",
        )
        children = [
            payload(
                f"job_child_{index}",
                status="COMPLETED",
                parent_job_id="job_master",
                variant_index=index,
            )
            for index in range(1, 4)
        ]
        children[1]["selected_character_ids"] = json.dumps(
            ["stewie_clean", "peter_cluely"]
        )
        with (
            mock.patch.object(
                job_completion,
                "list_batch_variant_status_rows",
                return_value=children,
            ),
            mock.patch.object(job_completion, "update_job_fanout") as update_fanout,
        ):
            result = job_completion._canary_gate(master, 3)

        self.assertEqual(result["state"], db.FANOUT_STATE_BLOCKED)
        self.assertFalse(result["ready"])
        self.assertEqual(result["completed"], 2)
        self.assertIn("child_peter_mismatch", result["reason"])
        update_fanout.assert_called_once()


class RemoteRemixTerminalCasTests(unittest.TestCase):
    def _with_db(self, callback):
        with tempfile.TemporaryDirectory() as tmp_dir:
            database = Path(tmp_dir) / "remote-cas.sqlite3"
            with mock.patch.object(db, "DB_PATH", database):
                db.init_db()
                return callback()

    def test_complete_claim_wins_and_late_fail_cannot_override_it(self) -> None:
        def exercise():
            db.insert_job(payload("job_remote", status="PROCESSING"))
            claimed = db.begin_remote_remix_finalization(
                "job_remote", phase="Remote finalize validation"
            )
            late_fail = db.fail_remote_remix_if_processing(
                "job_remote", phase="Worker failed", error="late timeout"
            )
            completed = db.complete_remote_remix_finalization(
                "job_remote",
                phase="Ready to review",
                final_path="/jobs/job_remote/final.mp4",
                work_dir="/jobs/job_remote",
                preview_url="/api/jobs/job_remote/download",
            )
            finalizer_fail = db.fail_remote_remix_if_processing(
                "job_remote",
                phase="Finalize failed",
                error="too late",
                finalizing_only=True,
            )
            return claimed, late_fail, completed, finalizer_fail, db.get_job_row("job_remote")

        claimed, late_fail, completed, finalizer_fail, row = self._with_db(exercise)
        self.assertTrue(claimed)
        self.assertFalse(late_fail)
        self.assertTrue(completed)
        self.assertFalse(finalizer_fail)
        self.assertEqual(row["status"], "COMPLETED")

    def test_fail_claim_wins_and_late_complete_cannot_revive_it(self) -> None:
        def exercise():
            db.insert_job(payload("job_remote", status="PROCESSING"))
            failed = db.fail_remote_remix_if_processing(
                "job_remote", phase="Worker failed", error="render failed"
            )
            finalize_claim = db.begin_remote_remix_finalization(
                "job_remote", phase="Remote finalize validation"
            )
            completed = db.complete_remote_remix_finalization(
                "job_remote",
                phase="Ready to review",
                final_path="/jobs/job_remote/final.mp4",
                work_dir="/jobs/job_remote",
                preview_url="/api/jobs/job_remote/download",
            )
            return failed, finalize_claim, completed, db.get_job_row("job_remote")

        failed, finalize_claim, completed, row = self._with_db(exercise)
        self.assertTrue(failed)
        self.assertFalse(finalize_claim)
        self.assertFalse(completed)
        self.assertEqual(row["status"], "FAILED")

    def test_operator_pause_during_finalize_cannot_be_overwritten(self) -> None:
        def exercise():
            db.insert_job(payload("job_remote", status="PROCESSING"))
            self.assertTrue(
                db.begin_remote_remix_finalization(
                    "job_remote", phase="Remote finalize validation"
                )
            )
            db.update_job("job_remote", {"status": "PAUSED", "phase": "Paused"})
            completed = db.complete_remote_remix_finalization(
                "job_remote",
                phase="Ready to review",
                final_path="/jobs/job_remote/final.mp4",
                work_dir="/jobs/job_remote",
                preview_url="/api/jobs/job_remote/download",
            )
            failed = db.fail_remote_remix_if_processing(
                "job_remote",
                phase="Finalize failed",
                error="late validation error",
                finalizing_only=True,
            )
            return completed, failed, db.get_job_row("job_remote")

        completed, failed, row = self._with_db(exercise)
        self.assertFalse(completed)
        self.assertFalse(failed)
        self.assertEqual(row["status"], "PAUSED")

    def test_straggler_progress_cannot_steal_finalize_phase(self) -> None:
        def exercise():
            db.insert_job(payload("job_remote", status="PROCESSING"))
            self.assertTrue(
                db.begin_remote_remix_finalization(
                    "job_remote", phase="Remote finalize validation"
                )
            )
            progress = db.update_job_progress_if_processing(
                "job_remote",
                phase="Remote render heartbeat",
                progress=95,
                preserve_remote_finalization=True,
            )
            return progress, db.get_job_row("job_remote")

        progress, row = self._with_db(exercise)
        self.assertFalse(progress)
        self.assertEqual(row["phase"], "Remote finalize validation")


class ManagedLineageMutationGuardTests(unittest.TestCase):
    def setUp(self) -> None:
        self.master = payload(
            "job_master",
            status="COMPLETED",
            request_key="daily-remix:2026-08-18:interviewcoder:1",
        )
        self.child = payload(
            "job_child",
            status="FAILED",
            parent_job_id="job_master",
            variant_index=1,
        )

    def test_public_batch_and_child_retry_are_rejected(self) -> None:
        with mock.patch.object(main, "get_job_row", return_value=self.master):
            with self.assertRaises(HTTPException) as batch_error:
                main.create_batch_variants(
                    "job_master",
                    main.BatchVariantsRequest(count=3),
                )
        self.assertEqual(batch_error.exception.status_code, 409)

        with mock.patch.object(main, "get_job_row", return_value=self.master):
            with self.assertRaises(HTTPException) as retry_error:
                main._retry_job_from_row(self.child, trigger=False)
        self.assertEqual(retry_error.exception.status_code, 409)

    def test_master_with_children_cannot_be_deleted(self) -> None:
        ordinary_master = dict(self.master)
        ordinary_master["request_key"] = None
        with (
            mock.patch.object(main, "get_job_row", return_value=ordinary_master),
            mock.patch.object(main, "job_has_children", return_value=True),
            mock.patch.object(main, "remove_job_storage") as remove_storage,
            mock.patch.object(main, "delete_job_if_batch_inactive") as delete,
        ):
            with self.assertRaises(HTTPException) as error:
                main.remove_job("job_master")

        self.assertEqual(error.exception.status_code, 409)
        remove_storage.assert_not_called()
        delete.assert_not_called()

    def test_daily_master_retry_and_daily_child_delete_are_rejected(self) -> None:
        with self.assertRaises(HTTPException) as retry_error:
            main._retry_job_from_row(self.master, trigger=False)
        self.assertEqual(retry_error.exception.status_code, 409)

        with (
            mock.patch.object(
                main,
                "get_job_row",
                side_effect=[self.child, self.master],
            ),
            mock.patch.object(main, "remove_job_storage") as remove_storage,
            mock.patch.object(main, "delete_job_if_batch_inactive") as delete,
        ):
            with self.assertRaises(HTTPException) as delete_error:
                main.remove_job("job_child")

        self.assertEqual(delete_error.exception.status_code, 409)
        remove_storage.assert_not_called()
        delete.assert_not_called()

    def test_batch_start_cannot_requeue_a_daily_attempt(self) -> None:
        processing_child = dict(self.child)
        processing_child.update(
            {
                "status": "PROCESSING",
                "phase": "Remote render",
                "updated_at": "2026-08-18T00:00:00Z",
            }
        )
        with (
            mock.patch.object(
                main,
                "get_job_row",
                side_effect=[processing_child, self.master],
            ),
            mock.patch.object(main, "list_jobs", return_value=[]),
            mock.patch.object(main, "get_user", return_value={}),
            mock.patch.object(main, "requeue_processing_job_if_unchanged") as requeue,
        ):
            result = main.batch_job_action(
                main.JobBatchActionRequest(
                    action="start",
                    jobIds=["job_child"],
                )
            )

        self.assertEqual(result["changed"], [])
        self.assertEqual(result["skipped"][0]["id"], "job_child")
        self.assertIn("automation-managed", result["skipped"][0]["reason"])
        requeue.assert_not_called()

    def test_paused_daily_attempt_can_resume_without_replay(self) -> None:
        paused_child = dict(self.child)
        paused_child.update(
            {
                "status": "PAUSED",
                "phase": "Paused by user",
                "updated_at": "2026-08-18T00:00:00Z",
            }
        )
        with (
            mock.patch.object(
                main,
                "get_job_row",
                side_effect=[paused_child, self.master, self.master],
            ),
            mock.patch.object(main, "list_jobs", return_value=[]),
            mock.patch.object(main, "get_user", return_value={}),
            mock.patch.object(
                main,
                "resume_paused_job_if_unchanged",
                return_value=True,
            ) as resume,
            mock.patch.object(main, "trigger_queue") as trigger,
        ):
            result = main.batch_job_action(
                main.JobBatchActionRequest(
                    action="start",
                    jobIds=["job_child"],
                )
            )

        self.assertEqual(result["changed"], ["job_child"])
        self.assertEqual(result["skipped"], [])
        resume.assert_called_once_with(
            "job_child",
            expected_updated_at="2026-08-18T00:00:00Z",
        )
        trigger.assert_called_once()

    def test_local_variant_failure_reconciles_parent(self) -> None:
        with (
            mock.patch.object(pipeline, "update_job") as update,
            mock.patch.object(pipeline, "reconcile_declared_fanout") as reconcile,
        ):
            pipeline._mark_batch_variant_failed(
                "job_child",
                parent_job_id="job_master",
                error="ffmpeg failed",
            )

        update.assert_called_once()
        reconcile.assert_called_once_with("job_master")

    def test_render_early_failure_uses_the_reconciling_failure_path(self) -> None:
        with (
            mock.patch.object(
                pipeline,
                "get_job_row",
                side_effect=[self.child, None],
            ),
            mock.patch.object(pipeline, "update_job") as update,
            mock.patch.object(pipeline, "reconcile_declared_fanout") as reconcile,
        ):
            pipeline.render_batch_variant_job("job_child")

        self.assertEqual(update.call_args.args[1]["status"], "FAILED")
        reconcile.assert_called_once_with("job_master")


class PublicBatchDeleteGuardTests(unittest.TestCase):
    def _with_db(self, callback):
        with tempfile.TemporaryDirectory() as tmp_dir:
            database = Path(tmp_dir) / "public-delete.sqlite3"
            with mock.patch.object(db, "DB_PATH", database):
                db.init_db()
                return callback()

    def test_completed_child_cannot_be_deleted_while_sibling_is_queued(self) -> None:
        def exercise():
            db.insert_job(payload("job_master", status="COMPLETED"))
            db.insert_job(
                payload(
                    "job_completed_child",
                    status="COMPLETED",
                    parent_job_id="job_master",
                    variant_index=1,
                )
            )
            db.insert_job(
                payload(
                    "job_queued_child",
                    status="QUEUED",
                    parent_job_id="job_master",
                    variant_index=2,
                )
            )
            with mock.patch.object(main, "remove_job_storage") as remove_storage:
                with self.assertRaises(HTTPException) as caught:
                    main.remove_job("job_completed_child")
            return caught.exception, remove_storage, db.get_job_row("job_completed_child")

        error, remove_storage, remaining = self._with_db(exercise)
        self.assertEqual(error.status_code, 409)
        self.assertIn("active batch", str(error.detail))
        remove_storage.assert_not_called()
        self.assertIsNotNone(remaining)

    def test_queued_child_cannot_delete_itself_from_active_batch(self) -> None:
        def exercise():
            db.insert_job(payload("job_master", status="COMPLETED"))
            db.insert_job(
                payload(
                    "job_queued_child",
                    status="QUEUED",
                    parent_job_id="job_master",
                    variant_index=1,
                )
            )
            return db.delete_job_if_batch_inactive("job_queued_child")

        self.assertEqual(self._with_db(exercise), "batch_active")

    def test_batch_delete_skips_every_child_when_batch_is_active(self) -> None:
        def exercise():
            db.insert_job(payload("job_master", status="COMPLETED"))
            db.insert_job(
                payload(
                    "job_completed_child",
                    status="COMPLETED",
                    parent_job_id="job_master",
                    variant_index=1,
                )
            )
            db.insert_job(
                payload(
                    "job_queued_child",
                    status="QUEUED",
                    parent_job_id="job_master",
                    variant_index=2,
                )
            )
            with mock.patch.object(main, "remove_job_storage") as remove_storage:
                result = main.remove_jobs(
                    main.JobBatchDeleteRequest(
                        jobIds=["job_completed_child", "job_queued_child"]
                    )
                )
            return (
                result,
                remove_storage,
                db.get_job_row("job_completed_child"),
                db.get_job_row("job_queued_child"),
            )

        result, remove_storage, completed, queued = self._with_db(exercise)
        self.assertEqual(result["deleted"], [])
        self.assertEqual(len(result["skipped"]), 2)
        remove_storage.assert_not_called()
        self.assertIsNotNone(completed)
        self.assertIsNotNone(queued)

    def test_terminal_child_can_be_deleted_after_batch_finishes(self) -> None:
        def exercise():
            db.insert_job(payload("job_master", status="COMPLETED"))
            child = payload(
                "job_completed_child",
                status="COMPLETED",
                parent_job_id="job_master",
                variant_index=1,
            )
            db.insert_job(child)
            with mock.patch.object(
                main,
                "remove_job_storage",
                return_value={"jobId": "job_completed_child"},
            ) as remove_storage:
                result = main.remove_job("job_completed_child")
            return result, remove_storage, db.get_job_row("job_completed_child")

        result, remove_storage, remaining = self._with_db(exercise)
        self.assertTrue(result["ok"])
        remove_storage.assert_called_once()
        self.assertIsNone(remaining)


if __name__ == "__main__":
    unittest.main()
