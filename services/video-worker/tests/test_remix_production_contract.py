from __future__ import annotations

import tempfile
import time
import unittest
import sys
from pathlib import Path
from unittest import mock

WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import db
from app.remix_delivery_evidence import RemixDeliveryVerdict


def _deliver_all(_master, children):
    return {
        str(child["id"]): RemixDeliveryVerdict(
            state="deliverable",
            reason="authoritative_artifact_ready",
            artifact_id=f"remix-version:{'a' * 64}",
        )
        for child in children
    }


class RemixProductionContractAcceptanceTests(unittest.TestCase):
    @staticmethod
    def _payload(
        job_id: str,
        *,
        status: str = "QUEUED",
        day: str = "2026-08-17",
        company_id: str = "interviewcoder",
    ) -> dict[str, object]:
        now = "2026-08-17T00:00:00Z"
        return {
            "id": job_id,
            "source_video_id": f"source-{job_id}",
            "title": job_id,
            "status": status,
            "phase": "Ready" if status == "COMPLETED" else "Queued",
            "progress": 100 if status == "COMPLETED" else 0,
            "created_at": now,
            "updated_at": now,
            "duration_label": "00:30",
            "source_type": "profile",
            "source_label": "@source",
            "poster_seed": job_id,
            "credits_cost": 0,
            "selected_character_ids": (
                '["stewie_clean", "peter_cluely"]'
                if company_id == "cluely"
                else '["stewie_clean", "peter_interviewcoder"]'
            ),
            "subtitle_template_id": "signal-yellow",
            "subtitle_position": "safe",
            "resolution": "1080x1920",
            "output_label": job_id,
            "project_mode": "growth",
            "pipeline": "remix",
            "company_id": company_id,
            "batch_day_key": day,
            "delivery_root_id": f"daily-remix:{day}:{company_id}",
        }

    def test_eight_staged_packs_converge_to_520_successes_after_failure(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            database = Path(tmp_dir) / "remix-contract.sqlite"
            with (
                mock.patch.object(db, "DB_PATH", database),
                mock.patch.object(
                    db, "remix_delivery_verdicts", side_effect=_deliver_all
                ),
            ):
                db.init_db()
                started = time.perf_counter()
                for pack_index in range(1, 9):
                    master_id = f"job_master_{pack_index}"
                    company_id = "interviewcoder" if pack_index <= 4 else "cluely"
                    master = self._payload(
                        master_id,
                        status="COMPLETED",
                        company_id=company_id,
                    )
                    master.update(
                        {
                            "request_key": f"daily-remix:2026-08-17:{company_id}:{((pack_index - 1) % 4) + 1}",
                            "batch_variant_target": 65,
                            "batch_variant_canary": 3,
                        }
                    )
                    db.insert_job(master)

                    def factory(index: int, *, root: str = master_id, brand: str = company_id):
                        return self._payload(f"{root}_v{index}", company_id=brand)

                    canary = db.insert_batch_variant_jobs(
                        master_id,
                        3,
                        factory,
                        target_total=3,
                        completed_fanout_state=db.FANOUT_STATE_CANARY,
                    )
                    self.assertEqual(canary["count"], 3)
                    with db.connect() as conn:
                        conn.execute(
                            "UPDATE jobs SET status = 'COMPLETED' WHERE parent_job_id = ?",
                            (master_id,),
                        )
                    fanout = db.insert_batch_variant_jobs(
                        master_id,
                        65,
                        factory,
                        target_total=65,
                        completed_fanout_state=db.FANOUT_STATE_FANOUT,
                    )
                    self.assertEqual(fanout["count"], 62)
                    with db.connect() as conn:
                        conn.execute(
                            "UPDATE jobs SET status = 'COMPLETED' WHERE parent_job_id = ?",
                            (master_id,),
                        )
                        if pack_index == 8:
                            conn.execute(
                                "UPDATE jobs SET status = 'FAILED', error_message = 'ffmpeg encode failed' "
                                "WHERE parent_job_id = ? AND variant_index = 65",
                                (master_id,),
                            )
                    reconciled = db.insert_batch_variant_replacement_jobs(
                        master_id,
                        65,
                        130,
                        factory,
                    )
                    if pack_index == 8:
                        self.assertEqual(reconciled["count"], 1)
                        with db.connect() as conn:
                            conn.execute(
                                "UPDATE jobs SET status = 'COMPLETED' WHERE parent_job_id = ? AND variant_index = 66",
                                (master_id,),
                            )
                        reconciled = db.insert_batch_variant_replacement_jobs(
                            master_id,
                            65,
                            130,
                            factory,
                        )
                    self.assertTrue(reconciled["targetSatisfied"])
                    self.assertEqual(reconciled["fanoutState"], db.FANOUT_STATE_READY)

                manifests = db.list_daily_remix_pack_manifests("2026-08-17")
                elapsed = time.perf_counter() - started

        self.assertEqual(len(manifests), 8)
        self.assertTrue(all(manifest["ready"] for manifest in manifests))
        self.assertEqual(sum(int(manifest["completed"]) for manifest in manifests), 520)
        self.assertEqual(sum(int(manifest["failed"]) for manifest in manifests), 1)
        # This is a control-plane guard, not a renderer benchmark. A generous
        # ceiling catches accidental O(n^2) scans while staying CI-friendly.
        self.assertLess(elapsed, 5.0)


if __name__ == "__main__":
    unittest.main()
