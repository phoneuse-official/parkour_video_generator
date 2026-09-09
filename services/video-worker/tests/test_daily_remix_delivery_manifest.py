from __future__ import annotations

import hashlib
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import db  # noqa: E402


class DailyRemixDeliveryManifestTests(unittest.TestCase):
    @staticmethod
    def _payload(
        job_id: str,
        *,
        parent_job_id: str | None = None,
        variant_index: int | None = None,
        peter_id: str = "peter_interviewcoder",
        hard_ad_id: str = "",
    ) -> dict[str, object]:
        day = "2026-08-18"
        return {
            "id": job_id,
            "source_video_id": f"source-{job_id}",
            "title": job_id,
            "status": "COMPLETED",
            "phase": "Ready",
            "progress": 100,
            "created_at": f"{day}T00:00:00Z",
            "updated_at": f"{day}T00:00:00Z",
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
            "company_id": "interviewcoder",
            "batch_day_key": day,
            "request_key": (
                "daily-remix:2026-08-18:interviewcoder:1"
                if parent_job_id is None
                else None
            ),
            "parent_job_id": parent_job_id,
            "variant_index": variant_index,
            "hard_ad_id": hard_ad_id,
            "delivery_root_id": "remix:job_master",
            "batch_variant_target": 1 if parent_job_id is None else None,
            "batch_variant_canary": 1 if parent_job_id is None else None,
        }

    @staticmethod
    def _create_artifact_schema(path: Path) -> None:
        with sqlite3.connect(path) as connection:
            connection.executescript(
                """
                CREATE TABLE render_artifacts (
                  id TEXT PRIMARY KEY,
                  variant_id TEXT NOT NULL,
                  pipeline TEXT NOT NULL,
                  role TEXT NOT NULL,
                  batch_id TEXT,
                  group_id TEXT NOT NULL,
                  delivery_root_id TEXT,
                  file_path TEXT NOT NULL,
                  size_bytes INTEGER NOT NULL,
                  qa_status TEXT NOT NULL,
                  gate_score INTEGER,
                  ready_to_post INTEGER NOT NULL,
                  availability TEXT NOT NULL,
                  superseded_by TEXT,
                  metadata_json TEXT NOT NULL
                );
                CREATE TABLE render_artifact_id_aliases (
                  alias_id TEXT PRIMARY KEY,
                  artifact_id TEXT NOT NULL,
                  group_id TEXT
                );
                """
            )

    @staticmethod
    def _insert_artifact(
        database: Path,
        file_path: Path,
        *,
        peter_id: str = "peter_interviewcoder",
        hard_ad_id: str = "",
        qa_status: str = "pass",
        gate_score: int | None = 95,
        ready_to_post: int = 1,
        availability: str = "available",
        worker_job_id: str = "job_child",
    ) -> None:
        digest = file_path.stem
        metadata = {
            "contentSha256": digest,
            "workerJobId": worker_job_id,
            "workerRootJobId": "job_master",
            "workerParentJobId": "job_master",
            "workerVariantIndex": 1,
            "workerSelectedCharacterIds": ["stewie_clean", peter_id],
            "workerPeterAssetId": peter_id,
            "workerHasHardAd": bool(hard_ad_id),
            "extractionReleaseReady": True,
        }
        if hard_ad_id:
            metadata["workerHardAdId"] = hard_ad_id
        with sqlite3.connect(database) as connection:
            connection.execute(
                """
                INSERT INTO render_artifacts (
                  id, variant_id, pipeline, role, batch_id, group_id, delivery_root_id,
                  file_path, size_bytes, qa_status, gate_score, ready_to_post,
                  availability, superseded_by, metadata_json
                ) VALUES (?, 'job_child', 'remix', 'variant', 'job_master', 'remix:job_master',
                          'remix:job_master', ?, ?, ?, ?, ?, ?, NULL, ?)
                """,
                (
                    f"remix-version:{digest}",
                    str(file_path),
                    file_path.stat().st_size if file_path.exists() else 100,
                    qa_status,
                    gate_score,
                    ready_to_post,
                    availability,
                    json.dumps(metadata),
                ),
            )
            connection.execute(
                """
                INSERT INTO render_artifact_id_aliases (alias_id, artifact_id, group_id)
                VALUES ('remix:job_child', ?, 'remix:job_master')
                """,
                (f"remix-version:{digest}",),
            )

    def _manifest(
        self,
        root: Path,
        *,
        artifact_setup=None,
        child_peter_id: str = "peter_interviewcoder",
        child_hard_ad_id: str = "",
    ) -> dict[str, object]:
        worker_db = root / "worker.sqlite"
        artifact_db = root / "render-artifacts.sqlite"
        authority = root / "remix-artifacts"
        authority.mkdir()
        self._create_artifact_schema(artifact_db)
        if artifact_setup:
            artifact_setup(artifact_db, authority)
        with (
            mock.patch.object(db, "DB_PATH", worker_db),
            mock.patch.dict(
                "os.environ",
                {
                    "RENDER_ARTIFACT_DB_PATH": str(artifact_db),
                    "REMIX_ARTIFACT_DIR": str(authority),
                },
                clear=False,
            ),
        ):
            db.init_db()
            db.insert_job(
                self._payload("job_master", hard_ad_id=child_hard_ad_id)
            )
            db.insert_job(
                self._payload(
                    "job_child",
                    parent_job_id="job_master",
                    variant_index=1,
                    peter_id=child_peter_id,
                    hard_ad_id=child_hard_ad_id,
                )
            )
            return db.list_daily_remix_pack_manifests("2026-08-18")[0]

    @staticmethod
    def _real_artifact(authority: Path) -> Path:
        payload = b"immutable-remix-video-bytes"
        digest = hashlib.sha256(payload).hexdigest()
        target = authority / f"{digest}.mp4"
        target.write_bytes(payload)
        return target

    def test_completed_row_without_artifact_alias_is_pending_not_ready(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            manifest = self._manifest(Path(tmp_dir))

        self.assertEqual(manifest["terminalCompleted"], 1)
        self.assertEqual(manifest["deliverableCompleted"], 0)
        self.assertEqual(manifest["completed"], 0)
        self.assertEqual(manifest["deliveryPending"], 1)
        self.assertEqual(manifest["status"], "delivery_pending")
        self.assertEqual(manifest["successDeficit"], 1)
        self.assertEqual(manifest["renderSuccessDeficit"], 0)
        self.assertFalse(manifest["ready"])
        self.assertEqual(
            manifest["deliveryEvidence"][0]["reason"], "artifact_sync_pending"
        )

    def test_artifact_sync_lag_never_authorizes_a_paid_replacement(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            worker_db = root / "worker.sqlite"
            artifact_db = root / "render-artifacts.sqlite"
            authority = root / "remix-artifacts"
            authority.mkdir()
            self._create_artifact_schema(artifact_db)
            with (
                mock.patch.object(db, "DB_PATH", worker_db),
                mock.patch.dict(
                    "os.environ",
                    {
                        "RENDER_ARTIFACT_DB_PATH": str(artifact_db),
                        "REMIX_ARTIFACT_DIR": str(authority),
                    },
                    clear=False,
                ),
            ):
                db.init_db()
                db.insert_job(self._payload("job_master"))
                db.insert_job(
                    self._payload(
                        "job_child",
                        parent_job_id="job_master",
                        variant_index=1,
                    )
                )
                manifest = db.list_daily_remix_pack_manifests("2026-08-18")[0]
                allocation = db.insert_batch_variant_replacement_jobs(
                    "job_master",
                    1,
                    2,
                    lambda index: self._payload(
                        f"job_child_{index}",
                        parent_job_id="job_master",
                        variant_index=index,
                    ),
                )

        self.assertEqual(manifest["status"], "delivery_pending")
        self.assertEqual(manifest["terminalCompleted"], 1)
        self.assertEqual(manifest["deliverableCompleted"], 0)
        self.assertEqual(allocation["count"], 0)
        self.assertTrue(allocation["targetSatisfied"])
        self.assertEqual(allocation["completedCount"], 1)

    def test_missing_file_and_unpassed_qa_cannot_be_ready(self) -> None:
        def missing_file(database: Path, authority: Path) -> None:
            target = authority / f"{'a' * 64}.mp4"
            self._insert_artifact(database, target)

        def unpassed_qa(database: Path, authority: Path) -> None:
            target = self._real_artifact(authority)
            self._insert_artifact(
                database,
                target,
                qa_status="unscored",
                gate_score=None,
                ready_to_post=0,
            )

        with tempfile.TemporaryDirectory() as tmp_dir:
            missing = self._manifest(Path(tmp_dir), artifact_setup=missing_file)
        with tempfile.TemporaryDirectory() as tmp_dir:
            unpassed = self._manifest(Path(tmp_dir), artifact_setup=unpassed_qa)

        self.assertEqual(missing["deliveryRejected"], 1)
        self.assertEqual(missing["status"], "blocked")
        self.assertEqual(missing["blockedReason"], "delivery_evidence_rejected")
        self.assertEqual(
            missing["deliveryEvidence"][0]["reason"], "artifact_file_missing"
        )
        self.assertEqual(unpassed["deliveryPending"], 1)
        self.assertEqual(unpassed["status"], "delivery_pending")
        self.assertEqual(
            unpassed["deliveryEvidence"][0]["reason"], "artifact_qa_unscored"
        )
        self.assertFalse(missing["ready"])
        self.assertFalse(unpassed["ready"])

    def test_registry_availability_missing_cannot_be_ready(self) -> None:
        def unavailable(database: Path, authority: Path) -> None:
            target = self._real_artifact(authority)
            self._insert_artifact(database, target, availability="missing")

        with tempfile.TemporaryDirectory() as tmp_dir:
            manifest = self._manifest(Path(tmp_dir), artifact_setup=unavailable)

        self.assertEqual(manifest["deliveryRejected"], 1)
        self.assertEqual(manifest["status"], "blocked")
        self.assertEqual(
            manifest["deliveryEvidence"][0]["reason"],
            "artifact_availability_missing",
        )
        self.assertFalse(manifest["ready"])

    def test_failed_qa_or_unpublished_pass_cannot_be_ready(self) -> None:
        def failed_qa(database: Path, authority: Path) -> None:
            target = self._real_artifact(authority)
            self._insert_artifact(
                database,
                target,
                qa_status="fail",
                gate_score=20,
                ready_to_post=0,
            )

        def unpublished_pass(database: Path, authority: Path) -> None:
            target = self._real_artifact(authority)
            self._insert_artifact(
                database,
                target,
                qa_status="pass",
                gate_score=95,
                ready_to_post=0,
            )

        with tempfile.TemporaryDirectory() as tmp_dir:
            failed = self._manifest(Path(tmp_dir), artifact_setup=failed_qa)
        with tempfile.TemporaryDirectory() as tmp_dir:
            unpublished = self._manifest(
                Path(tmp_dir), artifact_setup=unpublished_pass
            )

        self.assertEqual(failed["deliveryRejected"], 1)
        self.assertEqual(failed["status"], "blocked")
        self.assertEqual(
            failed["deliveryEvidence"][0]["reason"], "artifact_qa_fail"
        )
        self.assertEqual(unpublished["deliveryPending"], 1)
        self.assertEqual(unpublished["status"], "delivery_pending")
        self.assertEqual(
            unpublished["deliveryEvidence"][0]["reason"],
            "artifact_publish_authority_pending",
        )
        self.assertFalse(failed["ready"])
        self.assertFalse(unpublished["ready"])

    def test_wrong_peter_or_hard_ad_contract_cannot_be_ready(self) -> None:
        def wrong_peter(database: Path, authority: Path) -> None:
            target = self._real_artifact(authority)
            self._insert_artifact(database, target, peter_id="peter_cluely")

        def wrong_hard_ad(database: Path, authority: Path) -> None:
            target = self._real_artifact(authority)
            self._insert_artifact(database, target, hard_ad_id="ad_wrong")

        with tempfile.TemporaryDirectory() as tmp_dir:
            peter = self._manifest(Path(tmp_dir), artifact_setup=wrong_peter)
        with tempfile.TemporaryDirectory() as tmp_dir:
            hard_ad = self._manifest(
                Path(tmp_dir),
                artifact_setup=wrong_hard_ad,
                child_hard_ad_id="ad_expected",
            )

        self.assertEqual(
            peter["deliveryEvidence"][0]["reason"],
            "artifact_character_contract_mismatch",
        )
        self.assertEqual(
            hard_ad["deliveryEvidence"][0]["reason"],
            "artifact_hard_ad_contract_mismatch",
        )
        self.assertFalse(peter["ready"])
        self.assertFalse(hard_ad["ready"])

    def test_alias_target_with_wrong_worker_job_identity_cannot_be_ready(self) -> None:
        def wrong_job(database: Path, authority: Path) -> None:
            target = self._real_artifact(authority)
            self._insert_artifact(
                database,
                target,
                worker_job_id="job_some_other_variant",
            )

        with tempfile.TemporaryDirectory() as tmp_dir:
            manifest = self._manifest(Path(tmp_dir), artifact_setup=wrong_job)

        self.assertEqual(manifest["deliveryRejected"], 1)
        self.assertEqual(manifest["status"], "blocked")
        self.assertEqual(
            manifest["deliveryEvidence"][0]["reason"],
            "artifact_worker_job_mismatch",
        )
        self.assertFalse(manifest["ready"])

    def test_valid_authoritative_artifact_is_the_only_ready_success(self) -> None:
        def valid(database: Path, authority: Path) -> None:
            target = self._real_artifact(authority)
            self._insert_artifact(database, target)

        with tempfile.TemporaryDirectory() as tmp_dir:
            manifest = self._manifest(Path(tmp_dir), artifact_setup=valid)

        self.assertEqual(manifest["terminalCompleted"], 1)
        self.assertEqual(manifest["deliverableCompleted"], 1)
        self.assertEqual(manifest["completed"], 1)
        self.assertEqual(manifest["deliveryPending"], 0)
        self.assertEqual(manifest["deliveryRejected"], 0)
        self.assertEqual(manifest["deliveryEvidence"], [])
        self.assertEqual(manifest["successDeficit"], 0)
        self.assertEqual(manifest["status"], "ready")
        self.assertTrue(manifest["ready"])


if __name__ == "__main__":
    unittest.main()
