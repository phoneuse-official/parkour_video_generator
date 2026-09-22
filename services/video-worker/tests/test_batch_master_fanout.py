"""Regressions for the growth-master fan-out race.

2026-08-01 production evidence: job_042d51a5 and job_f9a7a5f4 both COMPLETED
and both lost their work dir within ~90 seconds, before anything had fanned
them. The fanner then returned HTTP 400 "Parent job work dir is missing" every
three minutes forever, and because a master with no children can never acquire
any, they were unfannable permanently. Net output from a 7-master run: 2
videos instead of ~460. This was the second occurrence (2026-07-29 was first).

The root cause is structural, not a single bad predicate: "has children yet"
is a lagging signal, and the window between a master completing and its first
fan is exactly where every reclaimer reads it as disposable. So the fix is
three-part — snapshot the fan-out inputs out of the jobs tree at completion,
fan from the completion path instead of a poll, and return an actionable
terminal error when the inputs are genuinely gone.
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

from fastapi import HTTPException


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import batch_master_snapshot, db, job_completion, pipeline, storage_cleanup  # noqa: E402
from app.remix_delivery_evidence import RemixDeliveryVerdict  # noqa: E402
from app.main import (  # noqa: E402
    BatchVariantsRequest,
    _contract_json_with_remix_recipe,
    create_batch_variants,
)


def write_file(path: Path, payload: bytes = b"x") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)
    return path


def deliver_all(_master, children):
    return {
        str(child["id"]): RemixDeliveryVerdict(
            state="deliverable",
            reason="authoritative_artifact_ready",
            artifact_id=f"remix-version:{'a' * 64}",
        )
        for child in children
    }


class RemixRecipeContractTests(unittest.TestCase):
    def test_valid_recipe_deep_preserves_parent_contract(self) -> None:
        parent = json.dumps(
            {
                "identity": {"peter": "peter_cluely"},
                "hardAdId": None,
                "arbitraryFutureKey": [1, {"keep": True}],
            },
            separators=(",", ":"),
        )
        recipe = {
            "enabled": True,
            "weightsVersion": "abcdef0123456789",
            "companyId": "cluely",
            "dimensions": ["subtitle_position", "subtitle_template"],
        }

        merged = json.loads(_contract_json_with_remix_recipe(parent, recipe))

        self.assertEqual(merged["identity"], {"peter": "peter_cluely"})
        self.assertIsNone(merged["hardAdId"])
        self.assertEqual(merged["arbitraryFutureKey"], [1, {"keep": True}])
        self.assertEqual(merged["remixRecipe"], recipe)

    def test_disabled_recipe_keeps_parent_bytes_unchanged(self) -> None:
        parent = '{ "keepWhitespace": true, "remixRecipe": {"old": true} }'
        self.assertIs(
            _contract_json_with_remix_recipe(parent, {"enabled": False}),
            parent,
        )

    def test_enabled_recipe_refuses_malformed_or_nonobject_parent(self) -> None:
        recipe = {
            "enabled": True,
            "weightsVersion": "abcdef0123456789",
            "dimensions": ["subtitle_template"],
        }
        for raw in ("{broken", "[]", '"scalar"'):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                _contract_json_with_remix_recipe(raw, recipe)


def build_master(jobs_dir: Path, job_id: str = "job_master") -> dict[str, object]:
    """A completed growth master with the artifacts fan-out actually reads."""

    work_dir = jobs_dir / job_id
    run_dir = work_dir / "proven_runtime" / job_id
    final_path = write_file(work_dir / f"{job_id}_subtitled.mp4", b"final")
    source_path = write_file(work_dir / f"{job_id}_source_with_hard_ad.mp4", b"audio")
    write_file(run_dir / f"{job_id}_full_video_case_v4_precise.mp4", b"case")
    effective_plan = write_file(
        run_dir / f"{job_id}_full_video_case_v4_precise.plan.json", b"{}"
    )
    write_file(run_dir / f"{job_id}_full_video_plan_v4_precise.json", b"{}")
    write_file(run_dir / f"{job_id}_negative_profile.json", b"{}")
    write_file(run_dir / f"{job_id}_v1_precise_report.json", b"{}")
    write_file(work_dir / "subtitle_track.json", b'{"segments":[]}')
    write_file(work_dir / "speaker_track.json", b"{}")
    write_file(work_dir / "creator_contamination_manifest.json", b"{}")
    write_file(work_dir / "creator_contamination_commit.json", b"{}")
    write_file(work_dir / "subtitle_frames" / "frame_001.png", b"png")
    broll_asset = write_file(work_dir / "broll_assets" / "broll_001.mp4", b"broll-video")
    write_file(
        work_dir / "broll_asset_ledger.json",
        json.dumps(
            {
                "version": 4,
                "renderStrategy": "standalone_image_video_assets_no_chroma_key",
                "sourcePath": str(source_path.resolve()),
                "planPath": str(effective_plan.resolve()),
                "itemCount": 1,
                "items": [
                    {
                        "mediaType": "video",
                        "assetPath": str(broll_asset.resolve()),
                    }
                ],
            }
        ).encode("utf-8"),
    )
    write_file(work_dir / "hard_ad_master_remix.json", b'{"version":2}')
    write_file(run_dir / "dense_keep_raw" / "sample_001.txt", b"cache")
    return {
        "id": job_id,
        "status": "COMPLETED",
        "project_mode": "growth",
        "parent_job_id": "",
        "updated_at": "2026-08-01T02:42:18Z",
        "work_dir": str(work_dir),
        "final_path": str(final_path),
        "original_path": str(source_path),
    }


class BatchMasterSnapshotTests(unittest.TestCase):
    def test_adaptive_local_case_is_preserved_for_batch_variants(self) -> None:
        """A deterministic local master must snapshot its actual case MP4."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            snapshot_dir = tmp / "batch_masters"
            row = build_master(jobs_dir)
            work_dir = Path(str(row["work_dir"]))
            adaptive_dir = work_dir / "adaptive_local" / "job_master"
            adaptive_video = write_file(
                adaptive_dir / "job_master_admission_geometry_case.mp4",
                b"adaptive-case",
            )
            write_file(
                adaptive_video.with_suffix(".plan.json"),
                b"{}",
            )

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
                mock.patch.object(
                    batch_master_snapshot,
                    "BATCH_MASTER_SNAPSHOT_DIR",
                    snapshot_dir,
                ),
            ):
                snapshot = batch_master_snapshot.snapshot_batch_master(row)
                stable_work_dir = batch_master_snapshot.batch_master_snapshot_work_dir(
                    "job_master"
                )

            self.assertTrue(snapshot["ok"], snapshot)
            self.assertIsNotNone(stable_work_dir)
            snapshotted_video = (
                stable_work_dir
                / "adaptive_local"
                / "job_master"
                / adaptive_video.name
            )
            self.assertTrue(snapshotted_video.is_file())
            self.assertEqual(snapshotted_video.read_bytes(), b"adaptive-case")

    def test_completed_master_survives_a_work_dir_reclaim(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            snapshot_dir = tmp / "batch_masters"
            row = build_master(jobs_dir)
            work_dir = Path(str(row["work_dir"]))

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir),
            ):
                snapshot = batch_master_snapshot.snapshot_batch_master(row)
                self.assertTrue(snapshot["ok"], snapshot)
                self.assertTrue(batch_master_snapshot.batch_master_snapshot_available("job_master"))

                # The janitor takes the whole work dir, exactly as production did.
                shutil.rmtree(work_dir)
                self.assertFalse(work_dir.exists())

                restored = batch_master_snapshot.restore_batch_master_work_dir(row)

            self.assertIsNotNone(restored)
            case_video, case_plan, negative_profile = pipeline.resolve_batch_case_artifacts(restored)
            self.assertIsNotNone(case_video)
            self.assertIsNotNone(case_plan)
            self.assertIsNotNone(negative_profile)
            for required in (
                "subtitle_track.json",
                "speaker_track.json",
                "creator_contamination_manifest.json",
                "creator_contamination_commit.json",
            ):
                self.assertTrue((restored / required).is_file(), required)
            self.assertTrue((restored / "subtitle_frames" / "frame_001.png").is_file())

    def test_variant_ledger_reads_snapshot_after_live_broll_is_pruned(self) -> None:
        """The external janitor may leave the parent dir but empty broll_assets."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            snapshot_dir = tmp / "batch_masters"
            row = build_master(jobs_dir)
            live_work_dir = Path(str(row["work_dir"]))
            variant_dir = jobs_dir / "job_master_v1"

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir),
            ):
                self.assertTrue(batch_master_snapshot.snapshot_batch_master(row)["ok"])
                stable_work_dir = batch_master_snapshot.batch_master_snapshot_work_dir(
                    "job_master"
                )
                self.assertIsNotNone(stable_work_dir)

                # Match production: only the media files disappear while the
                # directory and ledger remain, so an existence-only parent
                # check cannot notice the damage.
                for item in (live_work_dir / "broll_assets").iterdir():
                    item.unlink()
                self.assertTrue(live_work_dir.is_dir())
                self.assertEqual(list((live_work_dir / "broll_assets").iterdir()), [])

                rebound = pipeline._write_variant_snapshot_broll_ledger(
                    ledger_path=stable_work_dir / "broll_asset_ledger.json",
                    live_work_dir=live_work_dir,
                    stable_work_dir=stable_work_dir,
                    output_path=variant_dir / "broll_asset_ledger.snapshot.json",
                )

            payload = json.loads(rebound.read_text(encoding="utf-8"))
            asset_path = Path(str(payload["items"][0]["assetPath"]))
            self.assertTrue(asset_path.is_file())
            asset_path.resolve().relative_to(snapshot_dir.resolve())
            self.assertTrue(Path(str(payload["sourcePath"])).is_file())
            self.assertTrue(Path(str(payload["planPath"])).is_file())

    def test_repaired_master_ledger_rebinds_its_applied_plan_from_snapshot(self) -> None:
        """Add Missing B-roll must remain fan-outable after live-dir reclaim."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            snapshot_dir = tmp / "batch_masters"
            row = build_master(jobs_dir)
            live_work_dir = Path(str(row["work_dir"]))
            applied_plan = write_file(
                live_work_dir / "fix_segments" / "fixed_case.plan.json",
                b'{"frames":[]}',
            )
            ledger_path = live_work_dir / "broll_asset_ledger.json"
            ledger = json.loads(ledger_path.read_text(encoding="utf-8"))
            ledger["planPath"] = str(applied_plan.resolve())
            ledger_path.write_text(json.dumps(ledger), encoding="utf-8")

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir),
            ):
                snapshot = batch_master_snapshot.snapshot_batch_master(row)
                self.assertTrue(snapshot["ok"], snapshot)
                stable_work_dir = batch_master_snapshot.batch_master_snapshot_work_dir(
                    "job_master"
                )
                self.assertIsNotNone(stable_work_dir)
                shutil.rmtree(live_work_dir)
                rebound = pipeline._write_variant_snapshot_broll_ledger(
                    ledger_path=stable_work_dir / "broll_asset_ledger.json",
                    live_work_dir=live_work_dir,
                    stable_work_dir=stable_work_dir,
                    output_path=jobs_dir / "job_master_v1" / "broll_asset_ledger.snapshot.json",
                )

            payload = json.loads(rebound.read_text(encoding="utf-8"))
            rebound_plan = Path(str(payload["planPath"]))
            self.assertTrue(rebound_plan.is_file())
            self.assertEqual(rebound_plan.name, "fixed_case.plan.json")
            rebound_plan.resolve().relative_to(snapshot_dir.resolve())

    def test_snapshot_costs_no_extra_bytes(self) -> None:
        """Hard links, not copies: the reclaimer's pressure is real."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            snapshot_dir = tmp / "batch_masters"
            row = build_master(jobs_dir)
            case_video = (
                Path(str(row["work_dir"])) / "proven_runtime" / "job_master"
                / "job_master_full_video_case_v4_precise.mp4"
            )

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir),
            ):
                result = batch_master_snapshot.snapshot_batch_master(row)
                linked = (
                    snapshot_dir
                    / "job_master"
                    / "files"
                    / "proven_runtime"
                    / "job_master"
                    / "job_master_full_video_case_v4_precise.mp4"
                )

                self.assertEqual(result["copied"], 0)
                self.assertGreater(result["linked"], 0)
                self.assertEqual(linked.stat().st_ino, case_video.stat().st_ino)

    def test_partial_snapshot_is_never_published(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            snapshot_dir = tmp / "batch_masters"
            row = build_master(jobs_dir)
            real_link = batch_master_snapshot._link_or_copy

            def fail_one(source, destination):
                if source.name == "speaker_track.json":
                    return "failed"
                return real_link(source, destination)

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir),
                mock.patch.object(batch_master_snapshot, "_link_or_copy", side_effect=fail_one),
            ):
                result = batch_master_snapshot.snapshot_batch_master(row)
                available = batch_master_snapshot.batch_master_snapshot_available("job_master")

            self.assertFalse(result["ok"])
            self.assertEqual(result["failed"], 1)
            self.assertIn("incomplete", result["reason"])
            self.assertFalse(available)

    def test_existing_work_dir_is_repaired_from_the_complete_snapshot(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            snapshot_dir = tmp / "batch_masters"
            row = build_master(jobs_dir)
            work_dir = Path(str(row["work_dir"]))
            speaker = work_dir / "speaker_track.json"

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir),
            ):
                self.assertTrue(batch_master_snapshot.snapshot_batch_master(row)["ok"])
                speaker.unlink()
                self.assertFalse(speaker.exists())
                restored = batch_master_snapshot.restore_batch_master_work_dir(row)

            self.assertEqual(restored, work_dir.resolve())
            self.assertEqual(speaker.read_bytes(), b"{}")

    def test_snapshot_availability_requires_every_manifest_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            snapshot_dir = tmp / "batch_masters"
            row = build_master(jobs_dir)
            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir),
            ):
                self.assertTrue(batch_master_snapshot.snapshot_batch_master(row)["ok"])
                manifest = batch_master_snapshot.read_snapshot_manifest("job_master")
                missing = manifest["files"][0]["path"]
                (snapshot_dir / "job_master" / "files" / missing).unlink()
                self.assertFalse(batch_master_snapshot.batch_master_snapshot_available("job_master"))

    def test_malformed_manifest_version_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            snapshot_dir = Path(tmp_dir) / "batch_masters"
            root = snapshot_dir / "job_master"
            root.mkdir(parents=True)
            (root / "manifest.json").write_text(
                json.dumps({"version": "not-an-integer", "files": []}),
                encoding="utf-8",
            )
            with mock.patch.object(
                batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir
            ):
                self.assertFalse(
                    batch_master_snapshot.batch_master_snapshot_available("job_master")
                )

    def test_variant_rows_are_never_snapshotted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            snapshot_dir = tmp / "batch_masters"
            row = build_master(jobs_dir, "job_master_v3_abc123")
            row["parent_job_id"] = "job_master"

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir),
            ):
                result = batch_master_snapshot.snapshot_batch_master(row)

            self.assertTrue(result["skipped"])
            self.assertFalse(snapshot_dir.exists())

    def test_snapshot_is_dropped_only_when_the_job_is_deleted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            jobs_dir = tmp / "jobs"
            snapshot_dir = tmp / "batch_masters"
            remote_dir = tmp / "remote_worker_uploads"
            row = build_master(jobs_dir)

            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(storage_cleanup, "REMOTE_WORKER_UPLOADS_DIR", remote_dir),
                mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir),
                mock.patch.object(storage_cleanup, "_child_status_counts", return_value={}),
            ):
                batch_master_snapshot.snapshot_batch_master(row)
                # A cache sweep must leave the snapshot alone.
                storage_cleanup.cleanup_completed_job_cache(row, ignore_root_grace=True)
                self.assertTrue(batch_master_snapshot.batch_master_snapshot_available("job_master"))

                storage_cleanup.remove_job_storage(row)
                self.assertFalse(batch_master_snapshot.batch_master_snapshot_available("job_master"))


class SnapshotReleaseTests(unittest.TestCase):
    """B4: a snapshot that never releases makes reclaiming free nothing.

    The snapshot hard-links every preserved artifact, so after the janitor
    deletes the work dir those inodes stay referenced and ``rm -rf`` reports
    success while freeing close to zero. Before this, the only release paths
    were job deletion and "every variant COMPLETED" — so an unfanned master
    (the default) or a single FAILED variant pinned the blocks forever.
    """

    def _snapshotted(self, tmp: Path, children: list[tuple[str, str]], row):
        jobs_dir = tmp / "jobs"
        snapshot_dir = tmp / "batch_masters"
        with (
            mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
            mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
            mock.patch.object(
                batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir
            ),
            mock.patch.object(batch_master_snapshot, "get_job_row", return_value=row),
            mock.patch.object(batch_master_snapshot, "_child_rows", return_value=children),
        ):
            batch_master_snapshot.snapshot_batch_master(build_master(jobs_dir))
            verdict = batch_master_snapshot.snapshot_release_verdict("job_master")
            sweep = batch_master_snapshot.sweep_batch_master_snapshots()
            available = batch_master_snapshot.batch_master_snapshot_available("job_master")
        return verdict, sweep, available

    def test_orphan_snapshot_is_collected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            verdict, sweep, available = self._snapshotted(Path(tmp_dir), [], None)

        self.assertTrue(verdict["release"])
        self.assertIn("job row is gone", verdict["reason"])
        self.assertEqual(sweep["released"], 1)
        self.assertFalse(available)

    def test_one_failed_variant_no_longer_pins_the_snapshot(self) -> None:
        row = {"id": "job_master", "status": "COMPLETED"}
        children = [
            ("COMPLETED", "2026-07-01T00:00:00Z"),
            ("FAILED", "2026-07-01T00:00:00Z"),
        ]
        with tempfile.TemporaryDirectory() as tmp_dir:
            verdict, sweep, available = self._snapshotted(Path(tmp_dir), children, row)

        self.assertTrue(verdict["release"])
        self.assertEqual(sweep["released"], 1)
        self.assertFalse(available)

    def test_running_variants_still_hold_the_snapshot(self) -> None:
        row = {"id": "job_master", "status": "COMPLETED"}
        children = [("COMPLETED", "2026-07-01T00:00:00Z"), ("QUEUED", "")]
        with tempfile.TemporaryDirectory() as tmp_dir:
            verdict, sweep, available = self._snapshotted(Path(tmp_dir), children, row)

        self.assertFalse(verdict["release"])
        self.assertIn("still running", verdict["reason"])
        self.assertEqual(sweep["released"], 0)
        self.assertTrue(available)

    def test_grace_window_survives_a_retry_after_the_last_variant(self) -> None:
        row = {"id": "job_master", "status": "COMPLETED"}
        just_now = (
            datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        )
        children = [("COMPLETED", just_now), ("FAILED", just_now)]
        with tempfile.TemporaryDirectory() as tmp_dir:
            verdict, sweep, available = self._snapshotted(Path(tmp_dir), children, row)

        self.assertFalse(verdict["release"])
        self.assertIn("grace", verdict["reason"])
        self.assertTrue(available)

    def test_unfanned_master_is_held_until_the_ttl(self) -> None:
        row = {"id": "job_master", "status": "COMPLETED"}
        with tempfile.TemporaryDirectory() as tmp_dir:
            verdict, sweep, available = self._snapshotted(Path(tmp_dir), [], row)

        self.assertFalse(verdict["release"])
        self.assertIn("not been fanned", verdict["reason"])
        self.assertTrue(available)

    def test_unfanned_master_is_collected_past_the_ttl(self) -> None:
        row = {"id": "job_master", "status": "COMPLETED"}
        with (
            tempfile.TemporaryDirectory() as tmp_dir,
            mock.patch.dict(os.environ, {"CODEX_BATCH_MASTER_SNAPSHOT_TTL_SEC": "1"}),
        ):
            snapshot_dir = Path(tmp_dir) / "batch_masters"
            jobs_dir = Path(tmp_dir) / "jobs"
            with (
                mock.patch.object(storage_cleanup, "JOBS_DIR", jobs_dir),
                mock.patch.object(batch_master_snapshot, "JOBS_DIR", jobs_dir),
                mock.patch.object(
                    batch_master_snapshot, "BATCH_MASTER_SNAPSHOT_DIR", snapshot_dir
                ),
                mock.patch.object(batch_master_snapshot, "get_job_row", return_value=row),
                mock.patch.object(batch_master_snapshot, "_child_rows", return_value=[]),
                mock.patch.object(
                    batch_master_snapshot, "_age_sec", return_value=10_000.0
                ),
            ):
                batch_master_snapshot.snapshot_batch_master(build_master(jobs_dir))
                verdict = batch_master_snapshot.snapshot_release_verdict("job_master")

        self.assertTrue(verdict["release"])
        self.assertIn("TTL", verdict["reason"])

    def test_runtime_cleanup_sweeps_the_snapshot_tree(self) -> None:
        """cleanup_runtime_storage covered job dirs only; the linked blocks lived on."""

        with mock.patch.object(
            batch_master_snapshot,
            "sweep_batch_master_snapshots",
            return_value={"action": "sweep_batch_master_snapshots", "bytesRemoved": 7},
        ):
            with (
                mock.patch.object(storage_cleanup, "cleanup_orphan_job_dirs", return_value={"bytesRemoved": 0}),
                mock.patch.object(storage_cleanup, "cleanup_completed_job_caches", return_value={"bytesRemoved": 0}),
            ):
                result = storage_cleanup.cleanup_runtime_storage(dry_run=True)

        actions = [str(section.get("action") or "") for section in result["sections"]]
        self.assertIn("sweep_batch_master_snapshots", actions)
        self.assertEqual(result["bytesRemoved"], 7)


class ReclaimVerdictTests(unittest.TestCase):
    """B1: retire 'has children yet' as the reclaim predicate."""

    def test_completed_but_unfanned_master_is_protected(self) -> None:
        with (
            mock.patch.object(storage_cleanup, "_child_status_counts", return_value={}),
            mock.patch.object(
                batch_master_snapshot, "batch_master_snapshot_available", return_value=False
            ),
        ):
            verdict = storage_cleanup.job_dir_reclaim_verdict(
                {
                    "id": "job_042d51a5",
                    "status": "COMPLETED",
                    "project_mode": "growth",
                    "parent_job_id": "",
                    "fanout_state": None,
                }
            )

        self.assertFalse(verdict["reclaimable"])
        self.assertIn("not been fanned", verdict["reason"])

    def test_fanout_mark_alone_does_not_release_the_work_dir(self) -> None:
        """_mark_fanout fires when the rows are INSERTED, not when they render.

        render_batch_variant_job reads the parent work dir for every variant,
        so acting on the mark deletes the inputs out from under in-flight
        variants.
        """

        with (
            mock.patch.object(storage_cleanup, "_child_status_counts", return_value={}),
            mock.patch.object(
                batch_master_snapshot, "batch_master_snapshot_available", return_value=False
            ),
        ):
            verdict = storage_cleanup.job_dir_reclaim_verdict(
                {
                    "id": "job_a707136a",
                    "status": "COMPLETED",
                    "project_mode": "growth",
                    "parent_job_id": "",
                    "fanout_state": "complete",
                }
            )

        self.assertFalse(verdict["reclaimable"])

    def test_master_with_running_variants_is_protected(self) -> None:
        with (
            mock.patch.object(
                storage_cleanup,
                "_child_status_counts",
                return_value={"COMPLETED": 12, "PROCESSING": 1, "QUEUED": 52},
            ),
            mock.patch.object(
                batch_master_snapshot, "batch_master_snapshot_available", return_value=False
            ),
        ):
            verdict = storage_cleanup.job_dir_reclaim_verdict(
                {
                    "id": "job_a707136a",
                    "status": "COMPLETED",
                    "project_mode": "growth",
                    "parent_job_id": "",
                    "fanout_state": "complete",
                }
            )

        self.assertFalse(verdict["reclaimable"])
        self.assertIn("still rendering", verdict["reason"])

    def test_master_whose_variants_all_completed_is_reclaimable(self) -> None:
        with (
            mock.patch.object(
                storage_cleanup, "_child_status_counts", return_value={"COMPLETED": 65}
            ),
            mock.patch.object(
                batch_master_snapshot, "batch_master_snapshot_available", return_value=False
            ),
        ):
            verdict = storage_cleanup.job_dir_reclaim_verdict(
                {
                    "id": "job_a707136a",
                    "status": "COMPLETED",
                    "project_mode": "growth",
                    "parent_job_id": "",
                    "fanout_state": None,
                }
            )

        self.assertTrue(verdict["reclaimable"])

    def test_snapshotted_master_is_reclaimable_before_any_fan(self) -> None:
        """The snapshot is what makes the work dir disposable, not the mark."""

        with (
            mock.patch.object(storage_cleanup, "_child_status_counts", return_value={}),
            mock.patch.object(
                batch_master_snapshot, "batch_master_snapshot_available", return_value=True
            ),
        ):
            verdict = storage_cleanup.job_dir_reclaim_verdict(
                {
                    "id": "job_042d51a5",
                    "status": "COMPLETED",
                    "project_mode": "growth",
                    "parent_job_id": "",
                    "fanout_state": None,
                }
            )

        self.assertTrue(verdict["reclaimable"])
        self.assertIn("snapshot", verdict["reason"])

    def test_snapshot_does_not_allow_reclaim_during_an_active_variant(self) -> None:
        with (
            mock.patch.object(
                storage_cleanup, "_child_status_counts", return_value={"PROCESSING": 1}
            ),
            mock.patch.object(
                batch_master_snapshot, "batch_master_snapshot_available", return_value=True
            ),
        ):
            verdict = storage_cleanup.job_dir_reclaim_verdict(
                {
                    "id": "job_master",
                    "status": "COMPLETED",
                    "project_mode": "growth",
                    "parent_job_id": "",
                }
            )

        self.assertFalse(verdict["reclaimable"])
        self.assertIn("actively", verdict["reason"])

    def test_variants_are_always_reclaimable(self) -> None:
        verdict = storage_cleanup.job_dir_reclaim_verdict(
            {
                "id": "job_master_v7_abc",
                "status": "COMPLETED",
                "project_mode": "growth",
                "parent_job_id": "job_master",
            }
        )

        self.assertTrue(verdict["reclaimable"])

    def test_active_jobs_are_never_reclaimable(self) -> None:
        for status in ("QUEUED", "PROCESSING", "PAUSED"):
            with self.subTest(status=status):
                verdict = storage_cleanup.job_dir_reclaim_verdict(
                    {
                        "id": "job_live",
                        "status": status,
                        "project_mode": "growth",
                        "parent_job_id": "",
                    }
                )
                self.assertFalse(verdict["reclaimable"])


class TerminalMasterArtifactResolutionTests(unittest.TestCase):
    def test_adaptive_local_case_is_discoverable_after_live_parent_is_gone(self) -> None:
        """A snapshot report may retain dead absolute paths; scan its mirror."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir) / "snapshot" / "files"
            run_dir = work_dir / "adaptive_local" / "job_master"
            case_video = write_file(
                run_dir / "job_master_admission_geometry_case.mp4",
                b"case",
            )
            case_plan = write_file(case_video.with_suffix(".plan.json"), b"{}")
            write_file(
                run_dir / "job_master_v1_precise_report.json",
                json.dumps(
                    {
                        "artifacts": {
                            "selected_video": "/deleted/live/job_master_admission_geometry_case.mp4",
                            "selected_plan": "/deleted/live/job_master_admission_geometry_case.plan.json",
                        }
                    }
                ).encode("utf-8"),
            )

            resolved_video, resolved_plan, _profile = pipeline.resolve_batch_case_artifacts(
                work_dir
            )

            self.assertEqual(resolved_video, case_video)
            self.assertEqual(resolved_plan, case_plan)

    def test_v7_terminal_master_is_discoverable_by_the_fanner(self) -> None:
        """A5: a terminal no-B-roll master must not fall off the glob ladder."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir) / "job_master"
            run_dir = work_dir / "proven_runtime" / "job_master"
            case_video = write_file(
                run_dir / "job_master_full_video_case_v7_terminal_no_broll.mp4", b"case"
            )
            plan = write_file(
                run_dir / "job_master_full_video_plan_v7_terminal_no_broll.json", b"{}"
            )
            write_file(run_dir / "job_master_negative_profile.json", b"{}")

            resolved_video, resolved_plan, _profile = pipeline.resolve_batch_case_artifacts(work_dir)

            self.assertEqual(resolved_video, case_video)
            self.assertEqual(resolved_plan, plan)

    def test_report_artifacts_prefer_the_selected_terminal_render(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir) / "job_master"
            run_dir = work_dir / "proven_runtime" / "job_master"
            v4_video = write_file(run_dir / "job_master_full_video_case_v4_precise.mp4", b"v4")
            v7_video = write_file(
                run_dir / "job_master_full_video_case_v7_terminal_no_broll.mp4", b"v7"
            )
            v7_plan = write_file(
                run_dir / "job_master_full_video_plan_v7_terminal_no_broll.json", b"{}"
            )
            write_file(
                run_dir / "job_master_v1_precise_report.json",
                json.dumps(
                    {
                        "artifacts": {
                            "video_v4": str(v4_video),
                            "video_v7": str(v7_video),
                            "plan_v7": str(v7_plan),
                            "selected_video": str(v7_video),
                            "selected_plan": str(v7_plan),
                        }
                    }
                ).encode("utf-8"),
            )

            resolved_video, resolved_plan, _profile = pipeline.resolve_batch_case_artifacts(work_dir)

            self.assertEqual(resolved_video, v7_video)
            self.assertEqual(resolved_plan, v7_plan)


class SpeakerComposeProofRequirementTests(unittest.TestCase):
    def test_subtitles_without_an_explicit_speaker_track_do_not_require_proof(self) -> None:
        """Regression: zero-AI variants may use deterministic speaker timing."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            subtitles = write_file(
                root / "subtitle_track.json",
                b'{"segments":[{"start":0,"end":1,"text":"hello"}]}',
            )
            missing_speakers = root / "speaker_track.json"

            self.assertFalse(
                pipeline._should_validate_authoritative_speaker_compose(
                    subtitles,
                    missing_speakers,
                )
            )

    def test_explicit_speaker_track_still_requires_authoritative_proof(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            subtitles = write_file(
                root / "subtitle_track.json",
                b'{"segments":[{"start":0,"end":1,"text":"hello"}]}',
            )
            speakers = write_file(
                root / "speaker_track.json",
                b'{"segments":[{"speaker":"peter","start":0,"end":1}]}',
            )

            self.assertTrue(
                pipeline._should_validate_authoritative_speaker_compose(
                    subtitles,
                    speakers,
                )
            )


class FanOutApiTests(unittest.TestCase):
    """B4: the fanner must be able to tell 'retry' from 'never going to work'."""

    def _patched_variant_creation(self, row, *, restored, snapshot_available, resolved_from=None):
        inserted: list[dict[str, object]] = []

        def resolve(parent_work_dir):
            if resolved_from is not None:
                resolved_from.append(parent_work_dir)
            return Path("/case.mp4"), Path("/case.plan.json"), None

        def insert_variants(parent_job_id, count, payload_factory, *, target_total=None):
            created = [payload_factory(index) for index in range(1, count + 1)]
            inserted.extend(created)
            return {
                "created": created,
                "count": len(created),
                "existingCount": 0,
                "totalCount": len(created),
                "targetTotal": target_total,
                "targetSatisfied": target_total is not None and len(created) >= target_total,
            }

        return inserted, (
            mock.patch("app.main.get_job_row", return_value=row),
            mock.patch("app.main.restore_batch_master_work_dir", return_value=restored),
            mock.patch("app.main.batch_master_snapshot_available", return_value=snapshot_available),
            mock.patch("app.main.resolve_batch_case_artifacts", side_effect=resolve),
            mock.patch(
                "app.main._all_character_options",
                return_value=[{"id": "stewie_clean", "slot": "left"}, {"id": "peter_clean", "slot": "right"}],
            ),
            mock.patch("app.main.insert_batch_variant_jobs", side_effect=insert_variants),
            mock.patch("app.main.trigger_queue"),
            mock.patch("app.main.update_job_fanout"),
        )

    @staticmethod
    def _row(work_dir: str) -> dict[str, object]:
        return {
            "id": "job_master",
            "status": "COMPLETED",
            "project_mode": "growth",
            "work_dir": work_dir,
            "source_video_id": "source",
            "title": "Master",
            "duration_label": "00:30",
            "source_type": "profile",
            "source_label": "@handle",
            "poster_seed": "seed",
            "source_ref": "https://www.instagram.com/reel/REEL123/",
            "preview_url": None,
            "selected_character_ids": json.dumps(["stewie_clean", "peter_clean"]),
            "subtitle_template_id": "signal-yellow",
            "subtitle_position": "bottom",
            "resolution": "1080x1920",
            "original_path": "/original.mp4",
            "video_style_id": "educational",
            "script_input_mode": "remix",
            "product_name": None,
            "product_summary": None,
            "product_url": None,
            "target_audience": None,
            "cta_text": None,
            "editor_state_json": None,
            "hard_ad_id": None,
            "remix_source_key": "instagram:REEL123",
            "source_identity_json": None,
            "contamination_manifest_path": None,
            "delivery_root_id": "remix:job_master",
        }

    def test_reclaimed_work_dir_with_a_snapshot_still_fans(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            restored = Path(tmp_dir) / "restored"
            restored.mkdir()
            row = self._row("/gone/job_master")
            resolved_from: list[Path] = []
            inserted, patches = self._patched_variant_creation(
                row, restored=restored, snapshot_available=True, resolved_from=resolved_from
            )

            with mock.patch("app.main._validated_hard_ad_id", return_value=""):
                for patch in patches:
                    patch.start()
                try:
                    result = create_batch_variants("job_master", BatchVariantsRequest(count=2))
                finally:
                    for patch in patches:
                        patch.stop()

            self.assertTrue(result["ok"])
            self.assertEqual(result["count"], 2)
            self.assertEqual(len(inserted), 2)
            # The rebuilt dir — not the reclaimed path — is what fan-out reads.
            self.assertEqual(resolved_from, [restored])

    def test_partially_pruned_parent_fans_from_snapshot_proof(self) -> None:
        """Fan-out must not race the five-minute operator janitor either."""

        with tempfile.TemporaryDirectory() as tmp_dir:
            stable = Path(tmp_dir) / "snapshot" / "files"
            stable.mkdir(parents=True)
            row = self._row("/live/job_master")
            row["hard_ad_id"] = "ad_interviewcoder"
            resolved_from: list[Path] = []
            inserted, patches = self._patched_variant_creation(
                row,
                restored=None,
                snapshot_available=True,
                resolved_from=resolved_from,
            )

            with (
                mock.patch("app.main._validated_hard_ad_id", return_value="ad_interviewcoder"),
                mock.patch("app.main.batch_master_snapshot_work_dir", return_value=stable),
                mock.patch(
                    "app.main.read_interviewcoder_master_quality_proof",
                    return_value={"ok": True, "applicable": True},
                ) as read_proof,
                mock.patch(
                    "app.main.interviewcoder_master_quality_verdict",
                    side_effect=AssertionError("live quality contract must not be read"),
                ),
            ):
                for patch in patches:
                    patch.start()
                try:
                    result = create_batch_variants(
                        "job_master",
                        BatchVariantsRequest(
                            count=2,
                            hardAdId="ad_interviewcoder",
                        ),
                    )
                finally:
                    for patch in patches:
                        patch.stop()

            self.assertTrue(result["ok"])
            self.assertEqual(len(inserted), 2)
            self.assertEqual(resolved_from, [stable])
            read_proof.assert_called_once_with(row, work_dir=stable)

    def test_reclaimed_work_dir_without_a_snapshot_is_a_terminal_409(self) -> None:
        row = self._row("/gone/job_master")
        _inserted, patches = self._patched_variant_creation(
            row, restored=None, snapshot_available=False
        )

        with mock.patch("app.main._validated_hard_ad_id", return_value=""):
            for patch in patches:
                patch.start()
            try:
                with self.assertRaises(HTTPException) as caught:
                    create_batch_variants("job_master", BatchVariantsRequest(count=2))
            finally:
                for patch in patches:
                    patch.stop()

        exc = caught.exception
        self.assertEqual(exc.status_code, 409)
        self.assertIsInstance(exc.detail, dict)
        self.assertEqual(exc.detail["code"], "master_artifacts_reclaimed")
        self.assertFalse(exc.detail["retryable"])
        self.assertIn("re-render the master", str(exc.detail["remedy"]).lower())

    def test_terminal_failure_is_recorded_on_the_row(self) -> None:
        row = self._row("/gone/job_master")
        _inserted, patches = self._patched_variant_creation(
            row, restored=None, snapshot_available=False
        )
        marked: list[dict[str, object]] = []

        with (
            mock.patch("app.main._validated_hard_ad_id", return_value=""),
            mock.patch(
                "app.main.update_job_fanout",
                side_effect=lambda job_id, **kwargs: marked.append({"jobId": job_id, **kwargs}),
            ),
        ):
            for patch in patches[:-1]:
                patch.start()
            try:
                with self.assertRaises(HTTPException):
                    create_batch_variants("job_master", BatchVariantsRequest(count=2))
            finally:
                for patch in patches[:-1]:
                    patch.stop()

        self.assertEqual(len(marked), 1)
        self.assertEqual(marked[0]["state"], "blocked")
        self.assertIn("reclaimed", str(marked[0]["blocked_reason"]))


class AtomicFanOutDatabaseTests(unittest.TestCase):
    """The target is reconciled in one transaction, including its row inserts."""

    @staticmethod
    def _payload(
        job_id: str,
        *,
        status: str = "QUEUED",
        parent_job_id: str | None = None,
        variant_index: int | None = None,
    ) -> dict[str, object]:
        now = "2026-08-01T00:00:00Z"
        return {
            "id": job_id,
            "source_video_id": "source",
            "title": job_id,
            "status": status,
            "phase": "Queued",
            "progress": 0,
            "created_at": now,
            "updated_at": now,
            "duration_label": "00:30",
            "source_type": "profile",
            "source_label": "@source",
            "poster_seed": job_id,
            "credits_cost": 0,
            "selected_character_ids": '["stewie_clean", "peter_interviewcoder"]',
            "subtitle_template_id": "signal-yellow",
            "subtitle_position": "bottom",
            "resolution": "1080x1920",
            "output_label": job_id,
            "project_mode": "growth",
            "pipeline": "remix",
            "company_id": "interviewcoder",
            "batch_day_key": "2026-08-17",
            "delivery_root_id": "remix:job_master",
            "parent_job_id": parent_job_id,
            "variant_index": variant_index,
        }

    def _with_db(self, callback):
        with tempfile.TemporaryDirectory() as tmp_dir:
            database = Path(tmp_dir) / "fanout.sqlite3"
            with mock.patch.object(db, "DB_PATH", database):
                db.init_db()
                db.insert_job(self._payload("job_master", status="COMPLETED"))
                return callback()

    def test_declared_target_is_idempotent_and_manual_waves_still_add(self) -> None:
        def exercise():
            factory = lambda index: self._payload(f"job_master_v{index}")
            first = db.insert_batch_variant_jobs(
                "job_master", 3, factory, target_total=3
            )
            replay = db.insert_batch_variant_jobs(
                "job_master", 3, factory, target_total=3
            )
            manual = db.insert_batch_variant_jobs("job_master", 2, factory)
            with db.connect() as conn:
                indexes = [
                    int(row["variant_index"])
                    for row in conn.execute(
                        "SELECT variant_index FROM jobs WHERE parent_job_id = ? ORDER BY variant_index",
                        ("job_master",),
                    ).fetchall()
                ]
            return first, replay, manual, indexes

        first, replay, manual, indexes = self._with_db(exercise)
        self.assertEqual(first["count"], 3)
        self.assertTrue(first["targetSatisfied"])
        self.assertEqual(replay["count"], 0)
        self.assertTrue(replay["targetSatisfied"])
        self.assertEqual(manual["count"], 2)
        self.assertEqual(indexes, [1, 2, 3, 4, 5])

    def test_repair_reservation_atomically_blocks_variant_fanout(self) -> None:
        def exercise():
            prior = db.begin_childless_job_repair(
                "job_master",
                fix_state_json='{"status":"processing"}',
            )
            with self.assertRaisesRegex(ValueError, "Only completed jobs"):
                db.insert_batch_variant_jobs(
                    "job_master",
                    3,
                    lambda index: self._payload(f"job_master_v{index}"),
                    target_total=3,
                )
            with db.connect() as conn:
                row = conn.execute(
                    "SELECT status, phase, fix_state_json FROM jobs WHERE id = ?",
                    ("job_master",),
                ).fetchone()
                child_count = int(
                    conn.execute(
                        "SELECT COUNT(*) FROM jobs WHERE parent_job_id = ?",
                        ("job_master",),
                    ).fetchone()[0]
                )
            return prior, dict(row), child_count

        prior, row, child_count = self._with_db(exercise)
        self.assertEqual(prior, "COMPLETED")
        self.assertEqual(row["status"], "PROCESSING")
        self.assertEqual(row["phase"], "B-roll repair")
        self.assertEqual(json.loads(row["fix_state_json"])["status"], "processing")
        self.assertEqual(child_count, 0)

    def test_repair_reservation_rejects_a_parent_with_existing_children(self) -> None:
        def exercise():
            db.insert_batch_variant_jobs(
                "job_master",
                1,
                lambda index: self._payload(f"job_master_v{index}"),
                target_total=1,
            )
            with self.assertRaisesRegex(ValueError, "already has Variant children"):
                db.begin_childless_job_repair(
                    "job_master",
                    fix_state_json='{"status":"processing"}',
                )
            with db.connect() as conn:
                return str(
                    conn.execute(
                        "SELECT status FROM jobs WHERE id = ?",
                        ("job_master",),
                    ).fetchone()[0]
                )

        self.assertEqual(self._with_db(exercise), "COMPLETED")

    def test_factory_failure_rolls_back_the_entire_wave(self) -> None:
        def exercise():
            def factory(index):
                if index == 2:
                    raise RuntimeError("payload build failed")
                return self._payload(f"job_master_v{index}")

            with self.assertRaisesRegex(RuntimeError, "payload build failed"):
                db.insert_batch_variant_jobs("job_master", 3, factory)
            with db.connect() as conn:
                return int(
                    conn.execute(
                        "SELECT COUNT(*) AS n FROM jobs WHERE parent_job_id = ?",
                        ("job_master",),
                    ).fetchone()["n"]
                )

        self.assertEqual(self._with_db(exercise), 0)

    def test_concurrent_declared_calls_create_exactly_one_target(self) -> None:
        def exercise():
            counts: list[int] = []
            failures: list[Exception] = []

            def run() -> None:
                try:
                    result = db.insert_batch_variant_jobs(
                        "job_master",
                        10,
                        lambda index: self._payload(
                            f"job_master_v{index}_{threading.get_ident()}"
                        ),
                        target_total=10,
                    )
                    counts.append(int(result["count"]))
                except Exception as exc:  # pragma: no cover - asserted below
                    failures.append(exc)

            threads = [threading.Thread(target=run) for _ in range(2)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            with db.connect() as conn:
                total = int(
                    conn.execute(
                        "SELECT COUNT(*) AS n FROM jobs WHERE parent_job_id = ?",
                        ("job_master",),
                    ).fetchone()["n"]
                )
            return counts, failures, total

        counts, failures, total = self._with_db(exercise)
        self.assertEqual(failures, [])
        self.assertEqual(sorted(counts), [0, 10])
        self.assertEqual(total, 10)

    def test_replacement_allocator_targets_successes_without_overcreating(self) -> None:
        def exercise():
            factory = lambda index: self._payload(f"job_master_v{index}")
            db.insert_batch_variant_jobs("job_master", 5, factory, target_total=5)
            with db.connect() as conn:
                conn.execute(
                    "UPDATE jobs SET status = 'COMPLETED' WHERE parent_job_id = ? AND variant_index <= 4",
                    ("job_master",),
                )
                conn.execute(
                    "UPDATE jobs SET status = 'FAILED' WHERE parent_job_id = ? AND variant_index = 5",
                    ("job_master",),
                )
            first = db.insert_batch_variant_replacement_jobs(
                "job_master", 5, 10, factory
            )
            replay = db.insert_batch_variant_replacement_jobs(
                "job_master", 5, 10, factory
            )
            return first, replay

        first, replay = self._with_db(exercise)
        self.assertEqual(first["count"], 1)
        self.assertEqual(first["viableCount"], 5)
        self.assertEqual(first["fanoutState"], "fanout")
        self.assertEqual(replay["count"], 0)
        self.assertEqual(replay["viableCount"], 5)

    def test_concurrent_replacement_reconciliation_fills_one_success_deficit(self) -> None:
        def exercise():
            factory = lambda index: self._payload(
                f"job_master_v{index}_{threading.get_ident()}"
            )
            db.insert_batch_variant_jobs("job_master", 5, factory, target_total=5)
            with db.connect() as conn:
                conn.execute(
                    "UPDATE jobs SET status = 'COMPLETED' WHERE parent_job_id = ? AND variant_index <= 4",
                    ("job_master",),
                )
                conn.execute(
                    "UPDATE jobs SET status = 'FAILED' WHERE parent_job_id = ? AND variant_index = 5",
                    ("job_master",),
                )
            counts: list[int] = []
            failures: list[Exception] = []

            def run() -> None:
                try:
                    result = db.insert_batch_variant_replacement_jobs(
                        "job_master", 5, 10, factory
                    )
                    counts.append(int(result["count"]))
                except Exception as exc:  # pragma: no cover - asserted below
                    failures.append(exc)

            threads = [threading.Thread(target=run) for _ in range(2)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            with db.connect() as conn:
                total = int(conn.execute(
                    "SELECT COUNT(*) FROM jobs WHERE parent_job_id = ?",
                    ("job_master",),
                ).fetchone()[0])
            return counts, failures, total

        counts, failures, total = self._with_db(exercise)
        self.assertEqual(failures, [])
        self.assertEqual(sorted(counts), [0, 1])
        self.assertEqual(total, 6)

    def test_replacement_allocator_marks_ready_only_after_success_target(self) -> None:
        def exercise():
            factory = lambda index: self._payload(f"job_master_v{index}")
            db.insert_batch_variant_jobs("job_master", 3, factory, target_total=3)
            with db.connect() as conn:
                conn.execute(
                    "UPDATE jobs SET status = 'COMPLETED' WHERE parent_job_id = ?",
                    ("job_master",),
                )
            return db.insert_batch_variant_replacement_jobs(
                "job_master", 3, 6, factory
            )

        result = self._with_db(exercise)
        self.assertEqual(result["count"], 0)
        self.assertTrue(result["targetSatisfied"])
        self.assertEqual(result["fanoutState"], "ready")

    def test_daily_pack_manifest_reports_success_deficit_and_ready_state(self) -> None:
        def exercise():
            factory = lambda index: self._payload(f"job_master_v{index}")
            with db.connect() as conn:
                conn.execute(
                    """
                    UPDATE jobs
                    SET request_key = 'daily-remix:2026-08-17:interviewcoder:1',
                        company_id = 'interviewcoder', batch_day_key = '2026-08-17',
                        batch_variant_target = 3, batch_variant_canary = 1
                    WHERE id = 'job_master'
                    """
                )
            db.insert_batch_variant_jobs("job_master", 3, factory, target_total=3)
            with db.connect() as conn:
                conn.execute(
                    "UPDATE jobs SET status = 'COMPLETED' WHERE parent_job_id = ? AND variant_index <= 2",
                    ("job_master",),
                )
                conn.execute(
                    "UPDATE jobs SET status = 'FAILED' WHERE parent_job_id = ? AND variant_index = 3",
                    ("job_master",),
                )
            with mock.patch.object(
                db, "remix_delivery_verdicts", side_effect=deliver_all
            ):
                before = db.list_daily_remix_pack_manifests("2026-08-17")[0]
            db.insert_batch_variant_replacement_jobs("job_master", 3, 6, factory)
            with db.connect() as conn:
                conn.execute(
                    "UPDATE jobs SET status = 'COMPLETED' WHERE parent_job_id = ? AND variant_index = 4",
                    ("job_master",),
                )
            db.insert_batch_variant_replacement_jobs("job_master", 3, 6, factory)
            with mock.patch.object(
                db, "remix_delivery_verdicts", side_effect=deliver_all
            ):
                after = db.list_daily_remix_pack_manifests("2026-08-17")[0]
            return before, after

        before, after = self._with_db(exercise)
        self.assertEqual(before["status"], "fanout")
        self.assertEqual(before["successDeficit"], 1)
        self.assertFalse(before["ready"])
        self.assertEqual(after["status"], "ready")
        self.assertEqual(after["completed"], 3)
        self.assertTrue(after["ready"])

    def test_daily_pack_manifest_counts_replacement_master_as_one_obligation(self) -> None:
        def exercise():
            with db.connect() as conn:
                conn.execute(
                    """
                    UPDATE jobs
                    SET status = 'FAILED',
                        request_key = 'daily-remix:2026-08-17:cluely:1',
                        company_id = 'cluely', batch_day_key = '2026-08-17',
                        selected_character_ids = '["stewie_clean", "peter_cluely"]',
                        batch_variant_target = 65, batch_variant_canary = 3
                    WHERE id = 'job_master'
                    """
                )
            replacement = self._payload("job_replacement", status="COMPLETED")
            replacement.update({
                "request_key": "daily-remix:2026-08-17:cluely:1:replacement:1",
                "company_id": "cluely",
                "batch_day_key": "2026-08-17",
                "selected_character_ids": '["stewie_clean", "peter_cluely"]',
                "batch_variant_target": 65,
                "batch_variant_canary": 3,
            })
            db.insert_job(replacement)
            return db.list_daily_remix_pack_manifests("2026-08-17")

        manifests = self._with_db(exercise)
        self.assertEqual(len(manifests), 1)
        self.assertEqual(manifests[0]["masterId"], "job_replacement")
        self.assertEqual(manifests[0]["attempt"], 1)
        self.assertEqual(manifests[0]["priorAttemptCount"], 1)


class CompletionTriggeredFanOutTests(unittest.TestCase):
    """B2: fan at completion so no reclaimer ever sees an unfanned master."""

    @staticmethod
    def _master_row() -> dict[str, object]:
        return {
            "id": "job_master",
            "status": "COMPLETED",
            "project_mode": "growth",
            "parent_job_id": "",
            "work_dir": "/jobs/job_master",
            "final_path": "/jobs/job_master/final.mp4",
            "batch_variant_target": 65,
            "fanout_state": None,
            "selected_character_ids": '["stewie_clean", "peter_interviewcoder"]',
            "subtitle_template_id": "signal-yellow",
            "subtitle_position": "safe",
            "hard_ad_id": "ad_interviewcoder",
        }

    def _run(self, row, *, has_children: bool, fanner):
        with (
            mock.patch.object(job_completion, "get_job_row", return_value=row),
            mock.patch.object(job_completion, "snapshot_batch_master", return_value={"ok": True}),
            mock.patch.object(job_completion, "sweep_batch_master_snapshots", return_value={"checked": 0}),
            mock.patch.object(job_completion, "cleanup_after_job_completed", return_value=[]),
            mock.patch.object(job_completion, "_start_render_artifact_sync", return_value={"ok": True}),
            mock.patch("app.main.create_declared_batch_variants", side_effect=fanner),
        ):
            return job_completion.handle_job_completed("job_master")

    def test_declared_target_fans_immediately_on_completion(self) -> None:
        calls: list[tuple[str, object]] = []

        def fanner(job_id, request):
            calls.append((job_id, request))
            return {
                "ok": True,
                "count": request.count,
                "totalCount": request.count,
                "targetSatisfied": True,
            }

        result = self._run(self._master_row(), has_children=False, fanner=fanner)

        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], "job_master")
        request = calls[0][1]
        self.assertEqual(request.count, 65)
        self.assertEqual(request.hardAdId, "ad_interviewcoder")
        self.assertEqual(
            request.selectedCharacterIds,
            ["stewie_clean", "peter_interviewcoder"],
        )
        self.assertEqual(request.subtitleTemplateId, "signal-yellow")
        self.assertEqual(request.subtitlePosition, "safe")
        self.assertTrue(result["fanout"]["ok"])
        self.assertEqual(result["fanout"]["count"], 65)

    def test_declared_canary_creates_only_three_variants_first(self) -> None:
        row = self._master_row()
        row["batch_variant_canary"] = 3
        calls: list[tuple[str, object, dict[str, object]]] = []

        def fanner(job_id, request, **kwargs):
            calls.append((job_id, request, kwargs))
            return {"count": 3, "totalCount": 3, "targetSatisfied": True}

        with (
            mock.patch.object(job_completion, "list_batch_variant_status_rows", return_value=[]),
            mock.patch("app.main.create_declared_batch_variants", side_effect=fanner),
        ):
            result = job_completion._fan_out_declared_variants(row)

        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][1].count, 3)
        self.assertEqual(calls[0][2]["target_total"], 3)
        self.assertEqual(calls[0][2]["completed_fanout_state"], "canary")
        self.assertEqual(result["stage"], "canary")
        self.assertEqual(result["finalTarget"], 65)

    def test_declared_canary_waits_while_any_child_is_nonterminal(self) -> None:
        row = self._master_row()
        row["batch_variant_canary"] = 3
        children = [
            {"id": "v1", "status": "COMPLETED"},
            {"id": "v2", "status": "PROCESSING"},
            {"id": "v3", "status": "QUEUED"},
        ]
        with (
            mock.patch.object(job_completion, "list_batch_variant_status_rows", return_value=children),
            mock.patch.object(job_completion, "update_job_fanout"),
            mock.patch("app.main.create_declared_batch_variants") as fanner,
        ):
            result = job_completion._fan_out_declared_variants(row)

        fanner.assert_not_called()
        self.assertTrue(result["ok"])
        self.assertEqual(result["stage"], "canary_waiting")
        self.assertEqual(result["canary"]["completed"], 1)

    def test_declared_canary_promotes_remaining_sixty_two_after_three_pass(self) -> None:
        row = self._master_row()
        row["batch_variant_canary"] = 3
        children = [
            {"id": f"v{index}", "status": "COMPLETED"}
            for index in range(1, 4)
        ]
        calls: list[tuple[object, dict[str, object]]] = []

        def fanner(job_id, request, **kwargs):
            calls.append((request, kwargs))
            return {"count": 62, "totalCount": 65, "targetSatisfied": True}

        with (
            mock.patch.object(job_completion, "list_batch_variant_status_rows", return_value=children),
            mock.patch("app.main.create_declared_batch_variants", side_effect=fanner),
        ):
            result = job_completion._fan_out_declared_variants(row)

        self.assertEqual(calls[0][0].count, 65)
        self.assertEqual(calls[0][1]["target_total"], 65)
        self.assertEqual(calls[0][1]["completed_fanout_state"], "fanout")
        self.assertEqual(result["count"], 62)
        self.assertEqual(result["stage"], "fanout")

    def test_failed_canary_blocks_lineage_with_stable_fingerprint(self) -> None:
        row = self._master_row()
        row["batch_variant_canary"] = 3
        children = [
            {"id": "v1", "status": "COMPLETED"},
            {
                "id": "v2",
                "status": "FAILED",
                "phase": "Rendering variant",
                "error_message": "ffmpeg encode failed for job_v2",
            },
            {"id": "v3", "status": "QUEUED"},
        ]
        with (
            mock.patch.object(job_completion, "list_batch_variant_status_rows", return_value=children),
            mock.patch.object(job_completion, "update_job_fanout") as update_fanout,
            mock.patch("app.main.create_declared_batch_variants") as fanner,
        ):
            result = job_completion._fan_out_declared_variants(row)

        fanner.assert_not_called()
        blocked_reason = update_fanout.call_args.kwargs["blocked_reason"]
        self.assertTrue(blocked_reason.startswith("canary_variant_failed:variant:compose:"))
        self.assertNotIn("v2", blocked_reason)
        self.assertFalse(result["ok"])
        self.assertEqual(result["stage"], "blocked")

        replacement_children = [
            {"id": "different-success", "status": "COMPLETED"},
            {
                "id": "different-failure-id",
                "status": "FAILED",
                "phase": "Rendering variant",
                "error_message": "ffmpeg encode failed for job_different_failure_id",
            },
            {"id": "different-queued", "status": "QUEUED"},
        ]
        with (
            mock.patch.object(
                job_completion,
                "list_batch_variant_status_rows",
                return_value=replacement_children,
            ),
            mock.patch.object(job_completion, "update_job_fanout") as replacement_update,
            mock.patch("app.main.create_declared_batch_variants") as replacement_fanner,
        ):
            replacement_result = job_completion._fan_out_declared_variants(row)

        replacement_fanner.assert_not_called()
        self.assertEqual(
            replacement_update.call_args.kwargs["blocked_reason"],
            blocked_reason,
        )
        self.assertEqual(replacement_result["reason"], blocked_reason)

    def test_master_without_a_declared_target_is_left_to_the_poller(self) -> None:
        row = self._master_row()
        row["batch_variant_target"] = None
        calls: list[str] = []

        with mock.patch.dict("os.environ", {}, clear=False):
            result = self._run(row, has_children=False, fanner=lambda job_id, request: calls.append(job_id))

        self.assertEqual(calls, [])
        self.assertTrue(result["fanout"]["skipped"])

    def test_already_fanned_master_reconciles_without_a_second_wave(self) -> None:
        calls: list[str] = []

        def already_satisfied(job_id, request):
            calls.append(job_id)
            return {"count": 0, "totalCount": request.count, "targetSatisfied": True}

        result = self._run(
            self._master_row(),
            has_children=True,
            fanner=already_satisfied,
        )

        self.assertEqual(calls, ["job_master"])
        self.assertTrue(result["fanout"]["ok"])
        self.assertEqual(result["fanout"]["count"], 0)

    def test_variant_completion_never_fans(self) -> None:
        row = self._master_row()
        row["parent_job_id"] = "job_master"
        row["id"] = "job_master_v1_abc"
        calls: list[str] = []

        result = self._run(row, has_children=False, fanner=lambda job_id, request: calls.append(job_id))

        self.assertEqual(calls, [])
        self.assertTrue(result["fanout"]["skipped"])

    def test_a_failing_fan_never_fails_the_completed_render(self) -> None:
        def boom(job_id, request):
            raise RuntimeError("worker busy")

        result = self._run(self._master_row(), has_children=False, fanner=boom)

        self.assertTrue(result["ok"])
        self.assertFalse(result["fanout"]["ok"])
        self.assertIn("worker busy", result["fanout"]["reason"])

    def test_snapshot_is_released_once_every_variant_has_landed(self) -> None:
        variant = self._master_row()
        variant["id"] = "job_master_v65_abc"
        variant["parent_job_id"] = "job_master"
        pruned: list[str] = []

        with (
            mock.patch.object(job_completion, "get_job_row", return_value=variant),
            mock.patch.object(job_completion, "snapshot_batch_master", return_value={"ok": True}),
            mock.patch.object(job_completion, "sweep_batch_master_snapshots", return_value={"checked": 0}),
            mock.patch.object(job_completion, "cleanup_after_job_completed", return_value=[]),
            mock.patch.object(job_completion, "_start_render_artifact_sync", return_value={"ok": True}),
            mock.patch.object(
                job_completion,
                "snapshot_release_verdict",
                return_value={"release": True, "reason": "every variant reached a terminal state"},
            ),
            mock.patch.object(
                job_completion,
                "prune_batch_master_snapshot",
                side_effect=lambda job_id: pruned.append(job_id) or {"removed": True},
            ),
        ):
            result = job_completion.handle_job_completed("job_master_v65_abc")

        self.assertEqual(pruned, ["job_master"])
        self.assertTrue(result["snapshotRelease"]["removed"])

    def test_snapshot_is_held_while_siblings_are_still_running(self) -> None:
        variant = self._master_row()
        variant["id"] = "job_master_v3_abc"
        variant["parent_job_id"] = "job_master"
        pruned: list[str] = []

        with (
            mock.patch.object(job_completion, "get_job_row", return_value=variant),
            mock.patch.object(job_completion, "snapshot_batch_master", return_value={"ok": True}),
            mock.patch.object(job_completion, "sweep_batch_master_snapshots", return_value={"checked": 0}),
            mock.patch.object(job_completion, "cleanup_after_job_completed", return_value=[]),
            mock.patch.object(job_completion, "_start_render_artifact_sync", return_value={"ok": True}),
            mock.patch.object(
                job_completion,
                "snapshot_release_verdict",
                return_value={"release": False, "reason": "variants are still running"},
            ),
            mock.patch.object(
                job_completion,
                "prune_batch_master_snapshot",
                side_effect=lambda job_id: pruned.append(job_id) or {"removed": True},
            ),
        ):
            result = job_completion.handle_job_completed("job_master_v3_abc")

        self.assertEqual(pruned, [])
        self.assertTrue(result["snapshotRelease"]["skipped"])

    def test_master_completion_never_releases_its_own_snapshot(self) -> None:
        pruned: list[str] = []

        with (
            mock.patch.object(job_completion, "get_job_row", return_value=self._master_row()),
            mock.patch.object(job_completion, "snapshot_batch_master", return_value={"ok": True}),
            mock.patch.object(job_completion, "sweep_batch_master_snapshots", return_value={"checked": 0}),
            mock.patch.object(job_completion, "cleanup_after_job_completed", return_value=[]),
            mock.patch.object(job_completion, "_start_render_artifact_sync", return_value={"ok": True}),
            mock.patch.object(
                job_completion,
                "prune_batch_master_snapshot",
                side_effect=lambda job_id: pruned.append(job_id) or {"removed": True},
            ),
        ):
            job_completion.handle_job_completed("job_master")

        self.assertEqual(pruned, [])

    def test_snapshot_runs_before_anything_can_reclaim_the_work_dir(self) -> None:
        order: list[str] = []

        with (
            mock.patch.object(job_completion, "get_job_row", return_value=self._master_row()),
            mock.patch.object(
                job_completion,
                "snapshot_batch_master",
                side_effect=lambda row: order.append("snapshot") or {"ok": True},
            ),
            mock.patch.object(
                job_completion,
                "cleanup_after_job_completed",
                side_effect=lambda job_id: order.append("cleanup") or [],
            ),
            mock.patch.object(job_completion, "_start_render_artifact_sync", return_value={"ok": True}),
            mock.patch.object(job_completion, "sweep_batch_master_snapshots", return_value={"checked": 0}),
            mock.patch(
                "app.main.create_declared_batch_variants",
                side_effect=lambda job_id, request: order.append("fanout") or {
                    "count": request.count,
                    "totalCount": request.count,
                    "targetSatisfied": True,
                },
            ),
        ):
            job_completion.handle_job_completed("job_master")

        self.assertEqual(order, ["snapshot", "fanout", "cleanup"])


if __name__ == "__main__":
    unittest.main()
