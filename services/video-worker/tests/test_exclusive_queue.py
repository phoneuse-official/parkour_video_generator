from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import db  # noqa: E402
from app import main  # noqa: E402
from app import pipeline  # noqa: E402
from app import schemas  # noqa: E402


WORKER_TOKEN = "test-worker-token"


def _old_iso(minutes: int) -> str:
    return (
        datetime.now(timezone.utc) - timedelta(minutes=minutes)
    ).isoformat(timespec="seconds").replace("+00:00", "Z")


def _job_payload(job_id: str, **overrides) -> dict:
    payload = {
        "id": job_id,
        "source_video_id": job_id,
        "title": f"Job {job_id}",
        "status": "QUEUED",
        "phase": "Waiting for slot",
        "progress": 0,
        "created_at": db.now_iso(),
        "updated_at": db.now_iso(),
        "duration_label": "00:40",
        "source_type": "video",
        "source_label": "Instagram reel",
        "poster_seed": job_id,
        "source_ref": "",
        "preview_url": "",
        "credits_cost": 0,
        "selected_character_ids": "[]",
        "subtitle_template_id": "none",
        "subtitle_position": "none",
        "resolution": "1080x1920",
        "output_label": "final render",
    }
    payload.update(overrides)
    return payload


def _exclusive_payload(job_id: str, company_id: str = "dapital", **overrides) -> dict:
    return _job_payload(
        job_id,
        source_type="exclusive",
        source_label=company_id,
        pipeline="exclusive",
        company_id=company_id,
        **overrides,
    )


class ExclusiveQueueDbTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        root = Path(self.temp_dir.name)
        self.patches = [
            mock.patch.object(db, "RUNTIME_DIR", root),
            mock.patch.object(db, "DB_PATH", root / "video-worker.sqlite"),
        ]
        for patch in self.patches:
            patch.start()
        db.init_db()

    def tearDown(self) -> None:
        for patch in reversed(self.patches):
            patch.stop()
        self.temp_dir.cleanup()

    def _set_status(self, job_id: str, status: str, *, updated_at: str | None = None) -> None:
        with db.connect() as conn:
            conn.execute(
                "UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?",
                (status, updated_at or db.now_iso(), job_id),
            )

    def _row(self, job_id: str) -> sqlite3.Row:
        row = db.get_job_row(job_id)
        assert row is not None
        return row


class ExclusiveSchemaTests(ExclusiveQueueDbTestCase):
    def test_schema_gains_exclusive_columns_and_request_key_uniqueness(self) -> None:
        with db.connect() as conn:
            columns = {row["name"] for row in conn.execute("PRAGMA table_info(jobs)").fetchall()}
        for name in (
            "pipeline",
            "company_id",
            "script_json",
            "contract_json",
            "provenance_json",
            "batch_day_key",
            "request_key",
            "generate_post_intent",
        ):
            self.assertIn(name, columns)

        db.insert_job(_exclusive_payload("job_uidx_1", request_key="key-1", variant_index=1))
        with self.assertRaises(sqlite3.IntegrityError):
            db.insert_job(_exclusive_payload("job_uidx_2", request_key="key-1", variant_index=1))
        # NULL request keys (every remix row) stay exempt from the partial index.
        db.insert_job(_job_payload("job_remix_a"))
        db.insert_job(_job_payload("job_remix_b"))

    def test_row_to_job_defaults_null_pipeline_to_remix(self) -> None:
        db.insert_job(_job_payload("job_remix"))
        db.insert_job(
            _exclusive_payload(
                "job_excl",
                batch_day_key="2026-07-28",
                script_json=json.dumps({"hook": "hi"}),
                generate_post_intent=1,
            )
        )
        remix = db.row_to_job(self._row("job_remix"))
        exclusive = db.row_to_job(self._row("job_excl"))
        self.assertEqual(remix["pipeline"], "remix")
        self.assertFalse(remix["generatePostIntent"])
        self.assertEqual(exclusive["pipeline"], "exclusive")
        self.assertEqual(exclusive["companyId"], "dapital")
        self.assertEqual(exclusive["batchDayKey"], "2026-07-28")
        self.assertEqual(exclusive["script"], {"hook": "hi"})
        self.assertTrue(exclusive["generatePostIntent"])


class ExclusiveWorkerCountTests(unittest.TestCase):
    def test_default_and_clamp_and_close(self) -> None:
        cases = [
            (None, 3),
            ("", 3),
            ("junk", 3),
            ("0", 0),
            ("-2", 0),
            ("1", 1),
            ("2", 2),
            ("9", 4),
        ]
        for raw, expected in cases:
            env = {} if raw is None else {"CODEX_EXCLUSIVE_WORKERS": raw}
            with mock.patch.dict(os.environ, env, clear=False):
                if raw is None:
                    os.environ.pop("CODEX_EXCLUSIVE_WORKERS", None)
                self.assertEqual(db.exclusive_worker_count(), expected, raw)


class ExclusiveClaimTests(ExclusiveQueueDbTestCase):
    def test_remix_lanes_never_claim_exclusive_jobs(self) -> None:
        db.insert_job(_exclusive_payload("job_excl"))
        db.insert_job(_job_payload("job_master"))

        self.assertEqual(db.claim_next_queued_job("master"), "job_master")
        # Only the exclusive job is left QUEUED: any/master must not touch it.
        self.assertIsNone(db.claim_next_queued_job("any"))
        self.assertIsNone(db.claim_next_queued_job("master"))
        self.assertEqual(db.claim_next_queued_job("exclusive"), "job_excl")
        self.assertEqual(self._row("job_excl")["phase"], "Worker claimed")

    def test_exclusive_lane_is_fifo_and_capped_by_worker_count(self) -> None:
        db.insert_job(_exclusive_payload("job_excl_1"))
        db.insert_job(_exclusive_payload("job_excl_2"))
        with mock.patch.dict(os.environ, {"CODEX_EXCLUSIVE_WORKERS": "1"}, clear=False):
            self.assertEqual(db.claim_next_queued_job("exclusive"), "job_excl_1")
            # One PROCESSING exclusive job saturates a width-1 lane.
            self.assertIsNone(db.claim_next_queued_job("exclusive"))
            self._set_status("job_excl_1", "COMPLETED")
            self.assertEqual(db.claim_next_queued_job("exclusive"), "job_excl_2")

    def test_exclusive_lane_closed_at_zero(self) -> None:
        db.insert_job(_exclusive_payload("job_excl"))
        with mock.patch.dict(os.environ, {"CODEX_EXCLUSIVE_WORKERS": "0"}, clear=False):
            self.assertIsNone(db.claim_next_queued_job("exclusive"))
        self.assertEqual(self._row("job_excl")["status"], "QUEUED")


class ExclusiveRequeueTests(ExclusiveQueueDbTestCase):
    def test_stale_exclusive_processing_fails_for_human_retry_never_requeues(self) -> None:
        db.insert_job(_exclusive_payload("job_excl"))
        db.insert_job(_job_payload("job_remix"))
        self._set_status("job_excl", "PROCESSING", updated_at=_old_iso(120))
        self._set_status("job_remix", "PROCESSING", updated_at=_old_iso(120))

        requeued = db.requeue_processing_jobs()

        self.assertEqual(requeued, 1)
        exclusive = self._row("job_excl")
        self.assertEqual(exclusive["status"], "FAILED")
        self.assertEqual(exclusive["phase"], db.EXCLUSIVE_WORKER_LOST_PHASE)
        remix = self._row("job_remix")
        self.assertEqual(remix["status"], "QUEUED")
        self.assertEqual(int(remix["resume_attempts"]), 1)

    def test_liveness_callback_vetoes_the_updated_at_only_requeue(self) -> None:
        db.insert_job(_job_payload("job_live"))
        self._set_status("job_live", "PROCESSING", updated_at=_old_iso(120))

        self.assertEqual(db.requeue_processing_jobs(job_is_live=lambda row: True), 0)
        self.assertEqual(self._row("job_live")["status"], "PROCESSING")

    def test_heartbeat_between_snapshot_and_write_spares_the_job(self) -> None:
        # The snapshot and the UPDATEs run in separate connect() blocks, so a
        # heartbeat/progress post can land in between. The UPDATEs must
        # re-check ``updated_at < cutoff`` and spare a freshly-touched row.
        db.insert_job(_exclusive_payload("job_excl"))
        db.insert_job(_job_payload("job_remix"))
        self._set_status("job_excl", "PROCESSING", updated_at=_old_iso(120))
        self._set_status("job_remix", "PROCESSING", updated_at=_old_iso(120))

        def heartbeat_lands_mid_sweep(row) -> bool:
            # Simulate a worker heartbeat arriving after the stale snapshot
            # was taken but before the sweep writes its verdict.
            self._set_status(str(row["id"]), "PROCESSING", updated_at=db.now_iso())
            return False

        requeued = db.requeue_processing_jobs(job_is_live=heartbeat_lands_mid_sweep)

        self.assertEqual(requeued, 0)
        self.assertEqual(self._row("job_excl")["status"], "PROCESSING")
        self.assertEqual(self._row("job_remix")["status"], "PROCESSING")
        self.assertEqual(int(self._row("job_remix")["resume_attempts"] or 0), 0)

    def test_three_minute_sweep_rechecks_cutoff_after_liveness_snapshot(self) -> None:
        db.insert_job(
            _exclusive_payload(
                "job_excl",
                status="PROCESSING",
                updated_at=_old_iso(120),
                work_dir=str(Path(self.temp_dir.name) / "work"),
            )
        )

        def heartbeat_lands_during_process_check(_path: Path) -> bool:
            with db.connect() as conn:
                conn.execute(
                    "UPDATE jobs SET updated_at = ? WHERE id = ?",
                    (db.now_iso(), "job_excl"),
                )
            return False

        with (
            mock.patch.object(pipeline, "ACTIVE_JOBS", set()),
            mock.patch.object(
                pipeline,
                "active_processes_file_has_live_group",
                side_effect=heartbeat_lands_during_process_check,
            ),
        ):
            requeued = pipeline.requeue_inactive_processing_jobs_without_processes(60)

        self.assertEqual(requeued, 0)
        self.assertEqual(self._row("job_excl")["status"], "PROCESSING")


class ExclusiveHumanRetryTests(ExclusiveQueueDbTestCase):
    def test_stale_stop_cannot_rewrite_worker_failure_as_paused(self) -> None:
        from fastapi import HTTPException

        db.insert_job(
            _exclusive_payload(
                "job_stop_loses",
                status="PROCESSING",
                phase="Rendering",
            )
        )
        stale_stop_snapshot = self._row("job_stop_loses")

        self.assertTrue(
            db.fail_exclusive_job(
                "job_stop_loses",
                phase="QA gate failed",
                error="render failed",
            )
        )
        with (
            mock.patch.object(main, "stop_job") as stop,
            self.assertRaises(HTTPException) as caught,
        ):
            main._stop_job_from_row(stale_stop_snapshot)

        self.assertEqual(caught.exception.status_code, 409)
        stop.assert_not_called()
        row = self._row("job_stop_loses")
        self.assertEqual(row["status"], "FAILED")
        self.assertEqual(row["phase"], "QA gate failed")

    def test_operator_pause_wins_when_it_commits_before_worker_failure(self) -> None:
        db.insert_job(
            _exclusive_payload(
                "job_stop_wins",
                status="PROCESSING",
                phase="Rendering",
            )
        )

        with mock.patch.object(main, "stop_job") as stop:
            self.assertEqual(
                main._stop_job_from_row(self._row("job_stop_wins")),
                {"ok": True},
            )

        stop.assert_called_once_with("job_stop_wins", None)
        self.assertFalse(
            db.fail_exclusive_job(
                "job_stop_wins",
                phase="QA gate failed",
                error="late worker failure",
            )
        )
        row = self._row("job_stop_wins")
        self.assertEqual(row["status"], "PAUSED")
        self.assertEqual(row["phase"], "Paused by user")

    def test_batch_stop_reports_stale_failure_race_as_skipped(self) -> None:
        db.insert_job(
            _exclusive_payload(
                "job_batch_stop_loses",
                status="PROCESSING",
                phase="Rendering",
            )
        )

        def failure_and_replacement_land_before_stop(job_id: str, **snapshot) -> bool:
            self.assertEqual(job_id, "job_batch_stop_loses")
            self.assertTrue(
                db.fail_exclusive_job(
                    job_id,
                    phase="Render failed",
                    error="worker failure won the race",
                )
            )
            db.insert_job(_exclusive_payload("job_replacement"))
            return db.pause_job_if_active_snapshot(job_id, **snapshot)

        with (
            mock.patch.object(
                main,
                "pause_job_if_active_snapshot",
                side_effect=failure_and_replacement_land_before_stop,
            ),
            mock.patch.object(main, "stop_job") as stop,
        ):
            result = main.batch_job_action(
                schemas.JobBatchActionRequest(
                    jobIds=["job_batch_stop_loses"],
                    action="stop",
                )
            )

        self.assertEqual(result["changed"], [])
        self.assertEqual(
            result["skipped"],
            [
                {
                    "id": "job_batch_stop_loses",
                    "reason": "Job state changed before the stop could be applied.",
                }
            ],
        )
        stop.assert_not_called()
        self.assertEqual(self._row("job_batch_stop_loses")["status"], "FAILED")
        self.assertEqual(self._row("job_replacement")["status"], "QUEUED")

    def test_worker_lost_spend_marker_enforces_orphan_cooldown(self) -> None:
        from fastapi import HTTPException

        db.insert_job(
            _exclusive_payload(
                "job_retry",
                status="FAILED",
                phase=db.EXCLUSIVE_WORKER_LOST_PHASE,
                generate_post_intent=1,
            )
        )
        with (
            mock.patch.dict(
                os.environ,
                {"EXCLUSIVE_GENERATE_RETRY_COOLDOWN_SECONDS": "300"},
                clear=False,
            ),
            self.assertRaises(HTTPException) as caught,
        ):
            main._retry_job_from_row(self._row("job_retry"), trigger=False)

        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(caught.exception.headers.get("Retry-After"), "300")
        row = self._row("job_retry")
        self.assertEqual(row["status"], "FAILED")
        self.assertEqual(int(row["generate_post_intent"]), 1)

    def test_human_retry_opens_fresh_attempt_and_clears_prior_marker(self) -> None:
        db.insert_job(
            _exclusive_payload(
                "job_retry",
                status="FAILED",
                phase=db.EXCLUSIVE_WORKER_LOST_PHASE,
                updated_at=_old_iso(10),
                generate_post_intent=1,
                script_json=json.dumps({"number": 9, "angle": "G01", "script": "kept"}),
            )
        )
        with mock.patch.dict(
            os.environ,
            {"EXCLUSIVE_GENERATE_RETRY_COOLDOWN_SECONDS": "60"},
            clear=False,
        ):
            main._retry_job_from_row(self._row("job_retry"), trigger=False)

        row = self._row("job_retry")
        self.assertEqual(row["status"], "QUEUED")
        self.assertEqual(row["phase"], "Waiting for slot")
        self.assertEqual(int(row["generate_post_intent"]), 0)
        self.assertEqual(json.loads(row["script_json"])["script"], "kept")

    def test_same_attempt_paused_resume_keeps_spend_marker_fail_closed(self) -> None:
        db.insert_job(
            _exclusive_payload(
                "job_paused",
                status="PAUSED",
                phase="Paused by user",
                generate_post_intent=1,
            )
        )
        main._retry_job_from_row(self._row("job_paused"), trigger=False)
        row = self._row("job_paused")
        self.assertEqual(row["status"], "QUEUED")
        self.assertEqual(int(row["generate_post_intent"]), 1)


class ExclusiveCreateTests(ExclusiveQueueDbTestCase):
    def _payloads(self, key: str, count: int, company: str = "dapital") -> list[dict]:
        return [
            _exclusive_payload(
                f"job_{key}_{ordinal}",
                company_id=company,
                request_key=key,
                variant_index=ordinal,
                batch_day_key="2026-07-28",
            )
            for ordinal in range(1, count + 1)
        ]

    def test_create_is_idempotent_per_request_key_and_debits_nothing(self) -> None:
        user_before = db.get_user()
        jobs, created = db.create_exclusive_jobs(
            self._payloads("k1", 3), company_id="dapital", request_key="k1"
        )
        self.assertTrue(created)
        self.assertEqual(len(jobs), 3)
        self.assertTrue(all(job["status"] == "QUEUED" for job in jobs))
        self.assertTrue(all(job["phase"] == "Waiting for slot" for job in jobs))

        replay, replay_created = db.create_exclusive_jobs(
            self._payloads("k1", 3), company_id="dapital", request_key="k1"
        )
        self.assertFalse(replay_created)
        self.assertEqual([job["id"] for job in replay], [job["id"] for job in jobs])

        with self.assertRaises(db.ExclusiveRequestKeyConflictError):
            db.create_exclusive_jobs(
                self._payloads("k1", 1, company="cluely"), company_id="cluely", request_key="k1"
            )

        user_after = db.get_user()
        assert user_before is not None and user_after is not None
        self.assertEqual(user_before["credits"], user_after["credits"])

    def test_rolling_daily_limit_is_enforced_at_creation(self) -> None:
        with mock.patch.dict(
            os.environ, {"EXCLUSIVE_DAILY_REQUEST_LIMIT_PER_CLIENT": "3"}, clear=False
        ):
            db.create_exclusive_jobs(
                self._payloads("k1", 2), company_id="dapital", request_key="k1"
            )
            with self.assertRaises(db.ExclusiveDailyLimitError):
                db.create_exclusive_jobs(
                    self._payloads("k2", 2), company_id="dapital", request_key="k2"
                )
            # Another company keeps its own budget.
            db.create_exclusive_jobs(
                self._payloads("k3", 2, company="cluely"), company_id="cluely", request_key="k3"
            )


class BootstrapRowCapTests(ExclusiveQueueDbTestCase):
    def test_row_cap_prunes_terminal_history_but_keeps_active_jobs(self) -> None:
        db.insert_job(_job_payload("job_active_old", status="QUEUED"))
        for index in range(5):
            db.insert_job(_job_payload(f"job_done_{index}", status="COMPLETED"))

        jobs = db.list_jobs(limit=2)
        ids = [job["id"] for job in jobs]
        self.assertIn("job_active_old", ids)
        self.assertIn("job_done_4", ids)
        self.assertIn("job_done_3", ids)
        self.assertNotIn("job_done_0", ids)

        # Unbounded listing is untouched (legacy behavior).
        self.assertEqual(len(db.list_jobs()), 6)


class ExclusiveWorkerEndpointTests(ExclusiveQueueDbTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.env_patch = mock.patch.dict(
            os.environ, {"CODEX_REMOTE_WORKER_TOKEN": WORKER_TOKEN}, clear=False
        )
        self.env_patch.start()

    def tearDown(self) -> None:
        self.env_patch.stop()
        super().tearDown()

    def _claimed_exclusive_job(self, job_id: str = "job_excl") -> str:
        db.insert_job(_exclusive_payload(job_id))
        result = main.worker_claim(
            schemas.WorkerClaimRequest(workerId="node-1", lane="exclusive"),
            x_worker_token=WORKER_TOKEN,
        )
        self.assertTrue(result["claimed"])
        self.assertEqual(result["job"]["id"], job_id)
        self.assertEqual(result["job"]["pipeline"], "exclusive")
        return job_id

    def test_claim_skips_source_original_for_exclusive_lane(self) -> None:
        with mock.patch.object(main, "_ensure_worker_source_original") as ensure_source:
            job_id = self._claimed_exclusive_job()
        ensure_source.assert_not_called()
        self.assertEqual(self._row(job_id)["status"], "PROCESSING")

    def test_claim_reports_lane_closed_when_env_zero(self) -> None:
        db.insert_job(_exclusive_payload("job_excl"))
        with mock.patch.dict(os.environ, {"CODEX_EXCLUSIVE_WORKERS": "0"}, clear=False):
            result = main.worker_claim(
                schemas.WorkerClaimRequest(workerId="node-1", lane="exclusive"),
                x_worker_token=WORKER_TOKEN,
            )
        self.assertFalse(result["claimed"])
        self.assertTrue(result["laneClosed"])
        self.assertEqual(self._row("job_excl")["status"], "QUEUED")

    def test_progress_persists_payloads_and_never_touches_error_message(self) -> None:
        job_id = self._claimed_exclusive_job()
        main.worker_job_progress(
            job_id,
            schemas.WorkerProgressRequest(
                workerId="node-1",
                phase="Script authoring",
                progress=12,
                message="narration that must not become an error",
                script={"hook": "hi"},
                contract={"digest": "abc"},
                provenance={"writer": "anthropic-messages"},
                generatePostIntent=True,
                batchDayKey="2026-07-28",
            ),
            x_worker_token=WORKER_TOKEN,
        )
        row = self._row(job_id)
        self.assertEqual(row["status"], "PROCESSING")
        self.assertEqual(row["phase"], "Script authoring")
        self.assertEqual(int(row["progress"]), 12)
        self.assertIsNone(row["error_message"])
        self.assertEqual(json.loads(row["script_json"]), {"hook": "hi"})
        self.assertEqual(json.loads(row["contract_json"]), {"digest": "abc"})
        self.assertEqual(json.loads(row["provenance_json"]), {"writer": "anthropic-messages"})
        self.assertEqual(int(row["generate_post_intent"]), 1)
        self.assertEqual(row["batch_day_key"], "2026-07-28")

    def test_progress_rejects_non_processing_rows(self) -> None:
        from fastapi import HTTPException

        job_id = self._claimed_exclusive_job()
        self._set_status(job_id, "PAUSED")
        with self.assertRaises(HTTPException) as caught:
            main.worker_job_progress(
                job_id,
                schemas.WorkerProgressRequest(workerId="node-1", phase="Rendering", progress=50),
                x_worker_token=WORKER_TOKEN,
            )
        self.assertEqual(caught.exception.status_code, 409)
        row = self._row(job_id)
        self.assertEqual(row["status"], "PAUSED")
        self.assertNotEqual(row["phase"], "Rendering")

    def test_progress_rejects_malformed_batch_day_key(self) -> None:
        from fastapi import HTTPException

        job_id = self._claimed_exclusive_job()
        for bad_key in ("2026-07-28T00:00:00Z", "07/28/2026", "garbage"):
            with self.assertRaises(HTTPException) as caught:
                main.worker_job_progress(
                    job_id,
                    schemas.WorkerProgressRequest(
                        workerId="node-1", phase="Rendering", batchDayKey=bad_key
                    ),
                    x_worker_token=WORKER_TOKEN,
                )
            self.assertEqual(caught.exception.status_code, 400)
        # The malformed key never corrupts the day-grouping column.
        self.assertIsNone(self._row(job_id)["batch_day_key"])

    def test_complete_rejects_empty_final_path(self) -> None:
        from fastapi import HTTPException

        job_id = self._claimed_exclusive_job()
        with self.assertRaises(HTTPException) as caught:
            main.worker_job_complete(
                job_id,
                schemas.WorkerCompleteRequest(workerId="node-1", phase="Ready to post"),
                x_worker_token=WORKER_TOKEN,
            )
        self.assertEqual(caught.exception.status_code, 400)
        row = self._row(job_id)
        self.assertEqual(row["status"], "PROCESSING")
        self.assertIsNone(row["final_path"])

    def test_complete_is_guarded_and_idempotent(self) -> None:
        from fastapi import HTTPException

        job_id = self._claimed_exclusive_job()
        final_path = Path(self.temp_dir.name) / "dapital-final.mp4"
        final_path.write_bytes(b"final video bytes")

        result = main.worker_job_complete(
            job_id,
            schemas.WorkerCompleteRequest(
                workerId="node-1", phase="Ready to post", finalPath=str(final_path)
            ),
            x_worker_token=WORKER_TOKEN,
        )
        self.assertFalse(result["idempotent"])
        row = self._row(job_id)
        self.assertEqual(row["status"], "COMPLETED")
        self.assertEqual(row["phase"], "Ready to post")
        self.assertEqual(int(row["progress"]), 100)
        self.assertEqual(row["final_path"], str(final_path))

        replay = main.worker_job_complete(
            job_id,
            schemas.WorkerCompleteRequest(
                workerId="node-1", phase="Ready to post", finalPath=str(final_path)
            ),
            x_worker_token=WORKER_TOKEN,
        )
        self.assertTrue(replay["idempotent"])

        # A straggler completion cannot undo an operator decision.
        self._set_status(job_id, "FAILED")
        with self.assertRaises(HTTPException) as caught:
            main.worker_job_complete(
                job_id,
                schemas.WorkerCompleteRequest(
                    workerId="node-1", phase="Ready to post", finalPath=str(final_path)
                ),
                x_worker_token=WORKER_TOKEN,
            )
        self.assertEqual(caught.exception.status_code, 409)

    def test_fail_respects_operator_pause_and_terminal_states(self) -> None:
        job_id = self._claimed_exclusive_job()
        self._set_status(job_id, "PAUSED")
        result = main.worker_job_fail(
            job_id,
            schemas.WorkerFailRequest(workerId="node-1", error="render exploded"),
            x_worker_token=WORKER_TOKEN,
        )
        self.assertTrue(result["ignored"])
        self.assertEqual(self._row(job_id)["status"], "PAUSED")

        self._set_status(job_id, "PROCESSING")
        result = main.worker_job_fail(
            job_id,
            schemas.WorkerFailRequest(workerId="node-1", phase="QA gate failed", error="render exploded"),
            x_worker_token=WORKER_TOKEN,
        )
        self.assertFalse(result["ignored"])
        row = self._row(job_id)
        self.assertEqual(row["status"], "FAILED")
        self.assertEqual(row["phase"], "QA gate failed")
        self.assertEqual(row["error_message"], "render exploded")

    def test_job_heartbeat_bumps_updated_at_only_while_processing(self) -> None:
        job_id = self._claimed_exclusive_job()
        self._set_status(job_id, "PROCESSING", updated_at=_old_iso(10))
        stale = self._row(job_id)["updated_at"]

        result = main.worker_job_heartbeat(
            job_id,
            schemas.WorkerHeartbeatRequest(workerId="node-1"),
            x_worker_token=WORKER_TOKEN,
        )
        self.assertTrue(result["applied"])
        row = self._row(job_id)
        self.assertGreater(row["updated_at"], stale)
        self.assertEqual(row["phase"], "Claimed by node-1")

        paused_stale = _old_iso(10)
        self._set_status(job_id, "PAUSED", updated_at=paused_stale)
        result = main.worker_job_heartbeat(
            job_id,
            schemas.WorkerHeartbeatRequest(workerId="node-1"),
            x_worker_token=WORKER_TOKEN,
        )
        self.assertFalse(result["applied"])
        self.assertEqual(result["status"], "PAUSED")
        self.assertEqual(self._row(job_id)["updated_at"], paused_stale)

    def test_create_endpoint_creates_queued_rows_and_replays_by_key(self) -> None:
        result = main.create_exclusive_jobs_endpoint(
            schemas.ExclusiveJobsCreateRequest(
                companyId="Dapital", count=2, requestKey="req-1", batchDayKey="2026-07-28"
            )
        )
        self.assertTrue(result["created"])
        self.assertEqual(result["companyId"], "dapital")
        self.assertEqual(len(result["jobs"]), 2)
        for job in result["jobs"]:
            self.assertEqual(job["status"], "QUEUED")
            self.assertEqual(job["phase"], "Waiting for slot")
            self.assertEqual(job["pipeline"], "exclusive")
            self.assertEqual(job["companyId"], "dapital")
            self.assertEqual(job["batchDayKey"], "2026-07-28")
            self.assertEqual(int(job["creditsCost"]), 0)

        replay = main.create_exclusive_jobs_endpoint(
            schemas.ExclusiveJobsCreateRequest(
                companyId="dapital", count=2, requestKey="req-1", batchDayKey="2026-07-28"
            )
        )
        self.assertFalse(replay["created"])
        self.assertEqual(
            [job["id"] for job in replay["jobs"]],
            [job["id"] for job in result["jobs"]],
        )


if __name__ == "__main__":
    unittest.main()
