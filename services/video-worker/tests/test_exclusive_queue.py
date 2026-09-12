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

    def _legacy_credit_balance(self) -> int:
        with db.connect() as conn:
            return int(conn.execute("SELECT credits FROM workspace_user LIMIT 1").fetchone()[0])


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
            "goal_target",
            "goal_status",
            "goal_circuit_reason",
            "replacement_for_job_id",
        ):
            self.assertIn(name, columns)
        with db.connect() as conn:
            goal_table = conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'exclusive_job_goals'"
            ).fetchone()
        self.assertIsNotNone(goal_table)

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
                goal_target=120,
                goal_status="active",
                goal_circuit_reason="test circuit",
                replacement_for_job_id="job_old",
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
        self.assertEqual(exclusive["goalTarget"], 120)
        self.assertEqual(exclusive["goalStatus"], "active")
        self.assertEqual(exclusive["goalCircuitReason"], "test circuit")
        self.assertEqual(exclusive["replacementForJobId"], "job_old")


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
    def test_stale_exclusive_processing_fails_attempt_never_requeues(self) -> None:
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
    def test_legacy_paid_job_retries_without_internal_credit_gate(self) -> None:
        db.insert_job(
            _job_payload(
                "job_free_retry",
                status="PAUSED",
                phase="Paused by user",
                credits_cost=22,
                credits_refunded=1,
            )
        )
        with db.connect() as conn:
            conn.execute("UPDATE workspace_user SET credits = 0")

        main._retry_job_from_row(self._row("job_free_retry"), trigger=False)

        row = self._row("job_free_retry")
        self.assertEqual(row["status"], "QUEUED")
        self.assertEqual(int(row["credits_cost"]), 0)
        self.assertEqual(int(row["credits_refunded"]), 0)
        self.assertEqual(self._legacy_credit_balance(), 0)
        with db.connect() as conn:
            debit_count = int(
                conn.execute(
                    "SELECT COUNT(*) FROM transactions WHERE kind = 'debit'"
                ).fetchone()[0]
            )
        self.assertEqual(debit_count, 0)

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
        credits_before = self._legacy_credit_balance()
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
        with self.assertRaises(db.ExclusiveRequestKeyConflictError):
            db.create_exclusive_jobs(
                self._payloads("k1", 2), company_id="dapital", request_key="k1"
            )
        different_day = self._payloads("k1", 3)
        for payload in different_day:
            payload["batch_day_key"] = "2026-07-29"
        with self.assertRaises(db.ExclusiveRequestKeyConflictError):
            db.create_exclusive_jobs(
                different_day, company_id="dapital", request_key="k1"
            )

        self.assertEqual(credits_before, self._legacy_credit_balance())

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


class ExclusiveSuccessGoalTests(ExclusiveQueueDbTestCase):
    def _create(self, count: int = 3, key: str = "goal-1") -> list[dict]:
        payloads = [
            _exclusive_payload(
                f"job_{key}_{ordinal}",
                company_id="dapital",
                request_key=key,
                variant_index=ordinal,
                batch_day_key="2026-07-30",
            )
            for ordinal in range(1, count + 1)
        ]
        jobs, created = db.create_exclusive_jobs(
            payloads,
            company_id="dapital",
            request_key=key,
        )
        self.assertTrue(created)
        return jobs

    def test_pre_and_post_spend_failures_get_fresh_replacements(self) -> None:
        jobs = self._create()
        first_id = jobs[0]["id"]
        second_id = jobs[1]["id"]
        self._set_status(first_id, "PROCESSING")
        self.assertTrue(
            db.fail_exclusive_job(first_id, phase="Script rejected", error="no accepted script")
        )
        with db.connect() as conn:
            conn.execute(
                "UPDATE jobs SET status = 'PROCESSING', generate_post_intent = 1 WHERE id = ?",
                (second_id,),
            )
        self.assertTrue(
            db.fail_exclusive_job(second_id, phase="Render failed", error="paid attempt failed")
        )

        with db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM jobs WHERE request_key = 'goal-1' ORDER BY variant_index"
            ).fetchall()
        self.assertEqual(len(rows), 5)
        self.assertEqual([row["variant_index"] for row in rows], [1, 2, 3, 4, 5])
        self.assertEqual(rows[0]["status"], "FAILED")
        self.assertEqual(int(rows[0]["generate_post_intent"]), 0)
        self.assertEqual(rows[1]["status"], "FAILED")
        self.assertEqual(int(rows[1]["generate_post_intent"]), 1)
        replacements = rows[3:]
        self.assertEqual(
            [row["replacement_for_job_id"] for row in replacements],
            [first_id, second_id],
        )
        self.assertTrue(all(row["status"] == "QUEUED" for row in replacements))
        self.assertTrue(all(int(row["generate_post_intent"]) == 0 for row in replacements))
        self.assertTrue(all(row["script_json"] is None for row in replacements))
        self.assertNotIn(first_id, [row["id"] for row in replacements])
        self.assertNotIn(second_id, [row["id"] for row in replacements])

        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["targetCompleted"], 3)
        self.assertEqual(summary["attempts"], 5)
        self.assertEqual(summary["failed"], 2)
        self.assertEqual(summary["queued"], 3)
        self.assertEqual(summary["status"], "active")

        # A duplicate/straggler fail cannot create a second replacement.
        self.assertFalse(
            db.fail_exclusive_job(first_id, phase="late", error="duplicate")
        )
        self.assertEqual(db.get_exclusive_goal_summary("goal-1")["attempts"], 5)

    def test_goal_completes_only_after_target_successes(self) -> None:
        jobs = self._create(count=2)
        first_id = jobs[0]["id"]
        self._set_status(first_id, "PROCESSING")
        self.assertTrue(db.fail_exclusive_job(first_id, phase="failed", error="failed"))
        rows = [
            row
            for row in db.list_jobs()
            if row["requestKey"] == "goal-1" and row["status"] == "QUEUED"
        ]
        self.assertEqual(len(rows), 2)
        for row in rows:
            self._set_status(row["id"], "PROCESSING")
            self.assertTrue(
                db.complete_exclusive_job(
                    row["id"],
                    phase="Ready to post",
                    final_path=f"/tmp/{row['id']}.mp4",
                )
            )
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["completed"], 2)
        self.assertEqual(summary["remaining"], 0)
        self.assertEqual(summary["status"], "completed")
        goal_jobs = [row for row in db.list_jobs() if row["requestKey"] == "goal-1"]
        self.assertTrue(all(row["goalStatus"] == "completed" for row in goal_jobs))

    def test_max_attempt_budget_opens_circuit_without_replaying(self) -> None:
        with mock.patch.dict(
            os.environ,
            {"EXCLUSIVE_GOAL_MAX_ATTEMPTS_MULTIPLIER": "1"},
            clear=False,
        ):
            jobs = self._create(count=2)
            sibling_updated_at = _old_iso(30)
            self._set_status(
                jobs[1]["id"],
                "QUEUED",
                updated_at=sibling_updated_at,
            )
            self._set_status(jobs[0]["id"], "PROCESSING")
            self.assertTrue(
                db.fail_exclusive_job(jobs[0]["id"], phase="failed", error="failed")
            )
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["attempts"], 2)
        self.assertEqual(summary["status"], "circuit_open")
        self.assertIn("Maximum attempt budget", summary["circuitReason"])
        circuit_jobs = [job for job in db.list_jobs() if job["requestKey"] == "goal-1"]
        self.assertTrue(all("Maximum attempt budget" in job["goalCircuitReason"] for job in circuit_jobs))
        self.assertEqual(self._row(jobs[1]["id"])["updated_at"], sibling_updated_at)

    def test_full_live_coverage_does_not_trip_attempt_budget_early(self) -> None:
        with mock.patch.dict(
            os.environ,
            {"EXCLUSIVE_GOAL_MAX_ATTEMPTS_MULTIPLIER": "1"},
            clear=False,
        ):
            jobs = self._create(count=2)
            self._set_status(jobs[0]["id"], "PROCESSING")
            self.assertTrue(
                db.complete_exclusive_job(
                    jobs[0]["id"],
                    phase="Ready to post",
                    final_path="/tmp/goal-coverage.mp4",
                )
            )
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["attempts"], 2)
        self.assertEqual(summary["completed"], 1)
        self.assertEqual(summary["queued"], 1)
        self.assertEqual(summary["status"], "active")

    def test_daily_request_limit_caps_targets_not_replacement_attempts(self) -> None:
        with mock.patch.dict(
            os.environ,
            {"EXCLUSIVE_DAILY_REQUEST_LIMIT_PER_CLIENT": "3"},
            clear=False,
        ):
            jobs = self._create(count=2)
            self._set_status(jobs[0]["id"], "PROCESSING")
            self.assertTrue(
                db.fail_exclusive_job(jobs[0]["id"], phase="failed", error="failed")
            )
            second_payload = _exclusive_payload(
                "job_goal_2_1",
                request_key="goal-2",
                variant_index=1,
                batch_day_key="2026-07-30",
            )
            second_jobs, second_created = db.create_exclusive_jobs(
                [second_payload],
                company_id="dapital",
                request_key="goal-2",
            )
            self.assertTrue(second_created)
            self.assertEqual(len(second_jobs), 1)
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["attempts"], 3)
        self.assertEqual(summary["status"], "active")

    def test_abnormal_failure_rate_opens_circuit(self) -> None:
        with mock.patch.dict(
            os.environ,
            {
                "EXCLUSIVE_GOAL_FAILURE_RATE_LIMIT": "0.5",
                "EXCLUSIVE_GOAL_FAILURE_RATE_MIN_SAMPLES": "2",
            },
            clear=False,
        ):
            jobs = self._create(count=10)
            for job in jobs[:2]:
                self._set_status(job["id"], "PROCESSING")
                self.assertTrue(
                    db.fail_exclusive_job(job["id"], phase="failed", error="failed")
                )
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        # The first failure gets one replacement. The second trips the breaker
        # before another attempt can be inserted.
        self.assertEqual(summary["attempts"], 11)
        self.assertEqual(summary["status"], "circuit_open")
        self.assertIn("Failure-rate circuit", summary["circuitReason"])

    def test_stale_worker_failure_also_creates_a_fresh_replacement(self) -> None:
        jobs = self._create(count=2)
        lost_id = jobs[0]["id"]
        self._set_status(lost_id, "PROCESSING", updated_at=_old_iso(120))
        self.assertEqual(db.requeue_processing_jobs(stale_after_minutes=60), 0)
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["attempts"], 3)
        self.assertEqual(summary["failed"], 1)
        replacement = next(
            row
            for row in db.list_jobs()
            if row["replacementForJobId"] == lost_id
        )
        self.assertEqual(replacement["status"], "QUEUED")
        self.assertEqual(self._row(lost_id)["status"], "FAILED")

    def test_fast_worker_lost_sweep_uses_goal_reconciliation(self) -> None:
        jobs = self._create(count=2)
        lost_id = jobs[0]["id"]
        self._set_status(lost_id, "PROCESSING", updated_at=_old_iso(10))
        with mock.patch.object(pipeline, "ACTIVE_JOBS", {}):
            self.assertEqual(
                pipeline.requeue_inactive_processing_jobs_without_processes(
                    stale_after_sec=180
                ),
                0,
            )
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["attempts"], 3)
        self.assertEqual(summary["failed"], 1)
        replacement = next(
            row
            for row in db.list_jobs()
            if row["replacementForJobId"] == lost_id
        )
        self.assertEqual(replacement["status"], "QUEUED")
        self.assertEqual(self._row(lost_id)["error_message"], db.EXCLUSIVE_WORKER_LOST_ERROR)

    def test_fast_sweep_heartbeat_after_snapshot_wins(self) -> None:
        jobs = self._create(count=2)
        lost_id = jobs[0]["id"]
        self._set_status(lost_id, "PROCESSING", updated_at=_old_iso(10))
        original_fail_stale = db.fail_stale_exclusive_jobs

        def heartbeat_then_fail(job_ids, **kwargs):
            self._set_status(lost_id, "PROCESSING", updated_at=db.now_iso())
            return original_fail_stale(job_ids, **kwargs)

        with (
            mock.patch.object(pipeline, "ACTIVE_JOBS", {}),
            mock.patch.object(
                pipeline,
                "fail_stale_exclusive_jobs",
                side_effect=heartbeat_then_fail,
            ),
        ):
            self.assertEqual(
                pipeline.requeue_inactive_processing_jobs_without_processes(
                    stale_after_sec=180
                ),
                0,
            )
        self.assertEqual(self._row(lost_id)["status"], "PROCESSING")
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["attempts"], 2)
        self.assertEqual(summary["failed"], 0)

    def test_worker_fail_wins_race_with_fast_sweep_without_double_replacement(self) -> None:
        jobs = self._create(count=2)
        lost_id = jobs[0]["id"]
        self._set_status(lost_id, "PROCESSING", updated_at=_old_iso(10))
        self.assertTrue(
            db.fail_exclusive_job(
                lost_id,
                phase="Worker failed",
                error="worker reported first",
            )
        )
        self.assertEqual(
            db.fail_stale_exclusive_jobs(
                [lost_id],
                updated_before=db.now_iso(),
            ),
            0,
        )
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["attempts"], 3)
        self.assertEqual(summary["failed"], 1)
        self.assertEqual(
            len(
                [
                    row
                    for row in db.list_jobs()
                    if row["replacementForJobId"] == lost_id
                ]
            ),
            1,
        )

    def test_batch_start_cannot_resurrect_goal_attempt_failed_mid_action(self) -> None:
        jobs = self._create(count=2)
        lost_id = jobs[0]["id"]
        self._set_status(lost_id, "PROCESSING", updated_at=_old_iso(10))

        def worker_fail_lands(_job_id: str) -> bool:
            self.assertTrue(
                db.fail_exclusive_job(
                    lost_id,
                    phase="Worker failed",
                    error="failure raced with operator start",
                )
            )
            return False

        with mock.patch.object(
            main,
            "_job_has_live_process",
            side_effect=worker_fail_lands,
        ):
            result = main.batch_job_action(
                schemas.JobBatchActionRequest(
                    jobIds=[lost_id],
                    action="start",
                )
            )
        self.assertEqual(result["changed"], [])
        self.assertEqual(result["skipped"][0]["id"], lost_id)
        self.assertEqual(self._row(lost_id)["status"], "FAILED")
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["attempts"], 3)
        self.assertEqual(summary["failed"], 1)
        self.assertEqual(summary["queued"], 2)

    def test_batch_stop_cannot_launder_goal_attempt_failed_mid_action(self) -> None:
        # /fail (spawning a replacement) commits between the batch-stop
        # snapshot and its write. The unguarded legacy write would flip the
        # FAILED goal original to PAUSED, from where "start" could replay it
        # alongside its replacement. The stop CAS must lose the race.
        jobs = self._create(count=2)
        lost_id = jobs[0]["id"]
        self._set_status(lost_id, "PROCESSING", updated_at=_old_iso(10))
        row_snapshot = self._row(lost_id)
        self.assertTrue(
            db.fail_exclusive_job(
                lost_id,
                phase="Worker failed",
                error="failure raced with operator stop",
            )
        )

        with mock.patch.object(main, "get_job_row", return_value=row_snapshot):
            result = main.batch_job_action(
                schemas.JobBatchActionRequest(
                    jobIds=[lost_id],
                    action="stop",
                )
            )
        self.assertEqual(result["changed"], [])
        self.assertEqual(result["skipped"][0]["id"], lost_id)
        self.assertEqual(self._row(lost_id)["status"], "FAILED")
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["failed"], 1)
        self.assertEqual(summary["queued"], 2)

    def test_stop_cas_pauses_only_the_observed_active_revision(self) -> None:
        jobs = self._create(count=1)
        job_id = jobs[0]["id"]
        self._set_status(job_id, "PROCESSING", updated_at=_old_iso(10))
        row = self._row(job_id)
        self.assertTrue(
            db.pause_job_if_active_snapshot(
                job_id,
                expected_status=str(row["status"]),
                expected_updated_at=str(row["updated_at"]),
            )
        )
        self.assertEqual(self._row(job_id)["status"], "PAUSED")
        # A second stop against the stale snapshot must miss.
        self.assertFalse(
            db.pause_job_if_active_snapshot(
                job_id,
                expected_status="PROCESSING",
                expected_updated_at=str(row["updated_at"]),
            )
        )

    def test_managed_failed_attempt_cannot_be_replayed_over_its_replacement(self) -> None:
        from fastapi import HTTPException

        jobs = self._create(count=2)
        failed_id = jobs[0]["id"]
        self._set_status(failed_id, "PROCESSING")
        self.assertTrue(
            db.fail_exclusive_job(failed_id, phase="failed", error="failed")
        )
        with self.assertRaises(HTTPException) as caught:
            main.retry_job(failed_id)
        self.assertEqual(caught.exception.status_code, 409)
        self.assertIn("cannot be replayed", str(caught.exception.detail))
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["attempts"], 3)
        self.assertEqual(summary["queued"], 2)

    def test_managed_attempt_cannot_be_deleted_out_of_goal_accounting(self) -> None:
        from fastapi import HTTPException

        jobs = self._create(count=1)
        with self.assertRaises(HTTPException) as caught:
            main.remove_job(jobs[0]["id"])
        self.assertEqual(caught.exception.status_code, 409)
        self.assertIsNotNone(db.get_job_row(jobs[0]["id"]))
        summary = db.get_exclusive_goal_summary("goal-1")
        assert summary is not None
        self.assertEqual(summary["attempts"], 1)

    def test_pre_upgrade_request_is_not_adopted_during_failure(self) -> None:
        db.insert_job(
            _exclusive_payload(
                "job_legacy_goal",
                request_key="legacy-key",
                variant_index=1,
            )
        )
        self._set_status("job_legacy_goal", "PROCESSING")
        self.assertTrue(
            db.fail_exclusive_job("job_legacy_goal", phase="failed", error="failed")
        )
        self.assertEqual(
            len([job for job in db.list_jobs() if job["requestKey"] == "legacy-key"]),
            1,
        )
        self.assertIsNone(db.get_exclusive_goal_summary("legacy-key"))
        retry = main.retry_job("job_legacy_goal")
        self.assertTrue(retry["ok"])
        self.assertEqual(self._row("job_legacy_goal")["status"], "QUEUED")


class BootstrapRowCapTests(ExclusiveQueueDbTestCase):
    def test_bootstrap_does_not_expose_internal_credit_wallet(self) -> None:
        payload = main.bootstrap()

        self.assertNotIn("credits", payload["user"])
        self.assertNotIn("planName", payload["user"])
        self.assertNotIn("renewalLabel", payload["user"])
        self.assertNotIn("transactions", payload)
        self.assertNotIn("creditPacks", payload)
        self.assertNotIn(
            "/api/wallet/top-up",
            {route.path for route in main.app.routes},
        )

    def test_bootstrap_omits_large_payloads_that_have_dedicated_endpoints(self) -> None:
        payload = _exclusive_payload("job_heavy")
        payload.update(
            {
                "script_json": json.dumps({"script": "large"}),
                "contract_json": json.dumps({"lines": ["large"]}),
                "provenance_json": json.dumps({"provider": "large"}),
                "editor_state_json": json.dumps({"timeline": ["large"]}),
            }
        )
        db.insert_job(payload)

        job = next(item for item in main.bootstrap()["jobs"] if item["id"] == "job_heavy")

        for field in ("script", "contract", "provenance", "editorState"):
            self.assertNotIn(field, job)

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

    def test_remote_remix_failure_refunds_the_debited_job_once(self) -> None:
        job_id = "job_remote_remix"
        db.insert_job(
            _job_payload(
                job_id,
                status="PROCESSING",
                credits_cost=22,
                credits_refunded=0,
            )
        )
        with mock.patch.object(main, "refund_failed_job_credits") as refund:
            result = main.worker_job_fail(
                job_id,
                schemas.WorkerFailRequest(workerId="node-1", error="source rejected"),
                x_worker_token=WORKER_TOKEN,
            )
            replay = main.worker_job_fail(
                job_id,
                schemas.WorkerFailRequest(workerId="node-1", error="late duplicate"),
                x_worker_token=WORKER_TOKEN,
            )

        self.assertFalse(result["ignored"])
        self.assertTrue(replay["ignored"])
        refund.assert_called_once_with(job_id, "Refunded failed remote Remix job")

    def test_refund_failed_job_credits_is_transactionally_idempotent(self) -> None:
        job_id = "job_atomic_refund"
        db.insert_job(
            _job_payload(
                job_id,
                status="FAILED",
                credits_cost=22,
                credits_refunded=0,
            )
        )
        before = self._legacy_credit_balance()

        self.assertTrue(db.refund_failed_job_credits(job_id, "QA failed"))
        self.assertFalse(db.refund_failed_job_credits(job_id, "duplicate callback"))

        self.assertEqual(self._legacy_credit_balance(), before + 22)
        self.assertEqual(int(self._row(job_id)["credits_refunded"]), 1)
        refunds = [
            item
            for item in db.list_transactions()
            if item["id"] == f"txn_refund_{job_id}"
        ]
        self.assertEqual(len(refunds), 1)

    def test_refund_after_paid_retry_uses_attempt_scoped_receipt(self) -> None:
        job_id = "job_retry_refund"
        db.insert_job(
            _job_payload(
                job_id,
                status="FAILED",
                credits_cost=22,
                credits_refunded=0,
            )
        )
        db.insert_transaction(
            {
                "id": f"txn_{job_id}",
                "kind": "debit",
                "label": "Queued render",
                "credits_delta": -22,
                "amount_label": "22 credits",
                "created_at": "Aug 10, 2026 10:40",
            }
        )
        db.insert_transaction(
            {
                "id": f"txn_refund_{job_id}",
                "kind": "topup",
                "label": "Refunded failed job",
                "credits_delta": 22,
                "amount_label": "22 credits",
                "created_at": "Aug 10, 2026 12:54",
            }
        )
        retry_id = f"txn_retry_{job_id}_a5b05b"
        db.insert_transaction(
            {
                "id": retry_id,
                "kind": "debit",
                "label": "Retry render",
                "credits_delta": -22,
                "amount_label": "22 credits",
                "created_at": "Aug 11, 2026 08:54",
            }
        )
        before = self._legacy_credit_balance()

        self.assertTrue(db.refund_failed_job_credits(job_id, "QA failed again"))
        self.assertFalse(db.refund_failed_job_credits(job_id, "duplicate callback"))

        self.assertEqual(self._legacy_credit_balance(), before + 22)
        refunds = [
            item
            for item in db.list_transactions()
            if item["id"] == f"txn_refund_{retry_id.removeprefix('txn_')}"
        ]
        self.assertEqual(len(refunds), 1)
        self.assertEqual(int(refunds[0]["creditsDelta"]), 22)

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
        self.assertEqual(result["goal"]["targetCompleted"], 2)
        self.assertEqual(result["goal"]["status"], "active")
        self.assertEqual(len(result["jobs"]), 2)
        for job in result["jobs"]:
            self.assertEqual(job["status"], "QUEUED")
            self.assertEqual(job["phase"], "Waiting for slot")
            self.assertEqual(job["pipeline"], "exclusive")
            self.assertEqual(job["companyId"], "dapital")
            self.assertEqual(job["batchDayKey"], "2026-07-28")
            self.assertNotIn("creditsCost", job)
            self.assertEqual(job["goalTarget"], 2)
            self.assertEqual(job["goalStatus"], "active")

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

    def test_idempotent_replay_reuses_original_utc_day_across_midnight(self) -> None:
        original = main.create_exclusive_jobs_endpoint(
            schemas.ExclusiveJobsCreateRequest(
                companyId="cluely",
                count=1,
                requestKey="overnight-1",
                title="Overnight goal",
                batchDayKey="2026-07-29",
            )
        )
        replay = main.create_exclusive_jobs_endpoint(
            schemas.ExclusiveJobsCreateRequest(
                companyId="cluely",
                count=1,
                requestKey="overnight-1",
            )
        )
        self.assertFalse(replay["created"])
        self.assertEqual(replay["batchDayKey"], "2026-07-29")
        self.assertEqual(replay["goal"]["baseTitle"], "Overnight goal")
        self.assertEqual(replay["jobs"][0]["id"], original["jobs"][0]["id"])

    def test_create_endpoint_generates_goal_key_when_client_omits_one(self) -> None:
        result = main.create_exclusive_jobs_endpoint(
            schemas.ExclusiveJobsCreateRequest(
                companyId="cluely",
                count=1,
                batchDayKey="2026-07-30",
            )
        )
        self.assertRegex(result["requestKey"], r"^exclusive:cluely:[0-9a-f]{32}$")
        self.assertEqual(result["goal"]["targetCompleted"], 1)
        self.assertEqual(result["jobs"][0]["requestKey"], result["requestKey"])


if __name__ == "__main__":
    unittest.main()
