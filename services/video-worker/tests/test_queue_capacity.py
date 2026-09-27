from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402


class QueueCapacityTests(unittest.TestCase):
    def test_capacity_check_honors_configured_reserve(self) -> None:
        usage = mock.Mock(total=1000, used=901, free=99)
        with (
            mock.patch.object(pipeline.shutil, "disk_usage", return_value=usage),
            mock.patch.dict(
                "os.environ",
                {pipeline.QUEUE_MIN_FREE_DISK_BYTES_ENV: "100"},
                clear=False,
            ),
        ):
            self.assertFalse(pipeline.queue_has_storage_capacity())

    def test_low_disk_does_not_claim_a_job(self) -> None:
        with (
            mock.patch.object(pipeline, "recover_stale_queue_jobs_once"),
            mock.patch.object(pipeline, "queue_has_storage_capacity", return_value=False),
            mock.patch.object(pipeline, "claim_next_queued_job") as claim,
        ):
            self.assertFalse(pipeline.pump_queue_once("master"))

        claim.assert_not_called()

    def test_startup_enospc_requeues_claimed_job(self) -> None:
        updates: list[tuple[str, dict[str, object]]] = []
        with (
            mock.patch.object(pipeline, "recover_stale_queue_jobs_once"),
            mock.patch.object(pipeline, "queue_has_storage_capacity", return_value=True),
            mock.patch.object(pipeline, "claim_next_queued_job", return_value="job_full"),
            mock.patch.object(
                pipeline,
                "process_queued_job",
                side_effect=OSError(28, "No space left on device"),
            ),
            mock.patch.object(
                pipeline,
                "get_job_row",
                return_value={"id": "job_full", "status": "PROCESSING"},
            ),
            mock.patch.object(
                pipeline,
                "update_job",
                side_effect=lambda job_id, changes: updates.append((job_id, changes)),
            ),
            mock.patch.object(pipeline, "clear_current_job_context"),
            mock.patch.object(pipeline, "refund_failed_job_credits") as refund,
        ):
            with self.assertRaises(OSError):
                pipeline.pump_queue_once("master")

        self.assertEqual(updates[0][0], "job_full")
        self.assertEqual(updates[0][1]["status"], "QUEUED")
        self.assertEqual(updates[0][1]["phase"], "Waiting for storage capacity")
        self.assertEqual(updates[0][1]["progress"], 0)
        refund.assert_not_called()

    def test_non_storage_startup_failure_is_visible_and_terminal(self) -> None:
        updates: list[tuple[str, dict[str, object]]] = []
        with (
            mock.patch.object(pipeline, "recover_stale_queue_jobs_once"),
            mock.patch.object(pipeline, "queue_has_storage_capacity", return_value=True),
            mock.patch.object(pipeline, "claim_next_queued_job", return_value="job_broken"),
            mock.patch.object(
                pipeline,
                "process_queued_job",
                side_effect=RuntimeError("bad startup configuration"),
            ),
            mock.patch.object(
                pipeline,
                "get_job_row",
                return_value={"id": "job_broken", "status": "PROCESSING"},
            ),
            mock.patch.object(
                pipeline,
                "update_job",
                side_effect=lambda job_id, changes: updates.append((job_id, changes)),
            ),
            mock.patch.object(pipeline, "clear_current_job_context"),
            mock.patch.object(pipeline, "refund_failed_job_credits") as refund,
        ):
            with self.assertRaisesRegex(RuntimeError, "bad startup"):
                pipeline.pump_queue_once("master")

        self.assertEqual(updates[0][0], "job_broken")
        self.assertEqual(updates[0][1]["status"], "FAILED")
        self.assertEqual(updates[0][1]["phase"], "Worker startup failed")
        self.assertIn("bad startup configuration", str(updates[0][1]["error_message"]))
        refund.assert_called_once()


if __name__ == "__main__":
    unittest.main()
