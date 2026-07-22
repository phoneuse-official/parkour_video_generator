from __future__ import annotations

import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from app import main


class JobClaimingTests(unittest.TestCase):
    def test_live_lease_is_not_orphaned_and_expired_lease_is(self) -> None:
        self.assertFalse(main._job_lease_expired({"leaseExpiresAt": 200.0}, 100.0))
        self.assertTrue(main._job_lease_expired({"leaseExpiresAt": 99.0}, 100.0))
        self.assertTrue(main._job_lease_expired({"leaseExpiresAt": "broken"}, 100.0))

    def test_only_one_worker_can_claim_a_queued_job(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            jobs_dir = Path(tmp_dir)
            path = jobs_dir / "render_job_one.json"
            path.write_text(json.dumps({"id": "render_job_one", "status": "queued"}), encoding="utf-8")

            first = main._claim_queued_job(
                jobs_dir=jobs_dir,
                pattern="render_job_*.json",
                worker_id="worker-a",
            )
            second = main._claim_queued_job(
                jobs_dir=jobs_dir,
                pattern="render_job_*.json",
                worker_id="worker-b",
            )

            self.assertEqual(first["workerId"], "worker-a")
            self.assertIsNone(second)
            persisted = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(persisted["status"], "running")
            self.assertEqual(persisted["workerId"], "worker-a")
            self.assertGreater(persisted["leaseExpiresAt"], persisted["updatedAt"])

    def test_concurrent_workers_have_exactly_one_winner(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            jobs_dir = Path(tmp_dir)
            (jobs_dir / "render_job_one.json").write_text(
                json.dumps({"id": "render_job_one", "status": "queued"}),
                encoding="utf-8",
            )

            def claim(index: int):
                return main._claim_queued_job(
                    jobs_dir=jobs_dir,
                    pattern="render_job_*.json",
                    worker_id=f"worker-{index}",
                )

            with ThreadPoolExecutor(max_workers=8) as executor:
                results = list(executor.map(claim, range(8)))
            winners = [result for result in results if result is not None]
            self.assertEqual(len(winners), 1)

    def test_polling_worker_reclaims_an_expired_running_job(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            jobs_dir = Path(tmp_dir)
            path = jobs_dir / "render_job_one.json"
            path.write_text(json.dumps({
                "id": "render_job_one",
                "status": "running",
                "workerId": "dead-worker",
                "leaseExpiresAt": 1,
            }), encoding="utf-8")

            claimed = main._claim_queued_job(
                jobs_dir=jobs_dir,
                pattern="render_job_*.json",
                worker_id="replacement-worker",
            )

            self.assertIsNotNone(claimed)
            self.assertEqual(claimed["workerId"], "replacement-worker")
            self.assertIn("reclaimedAt", claimed)

    def test_atomic_write_never_leaves_the_temporary_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            path = Path(tmp_dir) / "job.json"
            main._atomic_write_json(path, {"status": "queued"})
            self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["status"], "queued")
            self.assertEqual([item for item in path.parent.iterdir() if item.name.endswith(".tmp")], [])


if __name__ == "__main__":
    unittest.main()
