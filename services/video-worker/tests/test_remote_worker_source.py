from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient


REPO_ROOT = Path(__file__).resolve().parents[3]
WORKER_PATH = REPO_ROOT / "workers" / "windows" / "worker.py"
SPEC = importlib.util.spec_from_file_location("parkourforge_windows_worker", WORKER_PATH)
assert SPEC and SPEC.loader
windows_worker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(windows_worker)

from app import main as worker_main  # noqa: E402
from app import pipeline  # noqa: E402


class RemoteWorkerSourceTests(unittest.TestCase):
    def test_new_hard_ad_job_mirrors_a_raw_source_without_legacy_marker(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            jobs_dir = Path(tmp_dir) / "jobs"

            def fake_download(_url: str, target: Path) -> None:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(b"preappended-source")

            with mock.patch.object(windows_worker.p, "JOBS_DIR", jobs_dir), mock.patch.object(
                windows_worker, "download_file", side_effect=fake_download
            ):
                target = windows_worker.mirror_source_original(
                    {
                        "id": "job_remote",
                        "source_type": "profile",
                        "source_ref": "https://www.instagram.com/reel/REMOTE123/",
                        "poster_seed": "REMOTE123",
                        "hard_ad_id": "ad_1",
                        "project_mode": "growth",
                    },
                    "/api/worker/jobs/job_remote/source-original",
                )

        self.assertIsNotNone(target)
        assert target is not None
        self.assertEqual(target.name, "REMOTE123_original.mp4")
        self.assertNotIn("_source_with_hard_ad", target.name)

    def test_server_explicitly_marks_a_true_legacy_preappended_source(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            jobs_dir = Path(tmp_dir) / "jobs"

            def fake_download(_url: str, target: Path) -> None:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(b"legacy-preappended-source")

            with mock.patch.object(windows_worker.p, "JOBS_DIR", jobs_dir), mock.patch.object(
                windows_worker, "download_file", side_effect=fake_download
            ):
                target = windows_worker.mirror_source_original(
                    {
                        "id": "job_remote",
                        "source_type": "profile",
                        "source_ref": "https://www.instagram.com/reel/REMOTE123/",
                        "poster_seed": "REMOTE123",
                        "hard_ad_id": "ad_1",
                        "project_mode": "growth",
                    },
                    "/api/worker/jobs/job_remote/source-original",
                    preappended_hard_ad=True,
                )

        self.assertIsNotNone(target)
        assert target is not None
        self.assertEqual(target.name, "job_remote_source_with_hard_ad.mp4")
        self.assertIn("_source_with_hard_ad", target.name)

    def test_parent_original_prefers_committed_sanitized_timeline(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            raw = work_dir / "source_download" / "REEL_original.mp4"
            sanitized = work_dir / "job_parent_creator_sanitized.mp4"
            raw.parent.mkdir(parents=True)
            raw.write_bytes(b"raw")
            sanitized.write_bytes(b"sanitized")

            self.assertEqual(windows_worker.find_original(work_dir), sanitized)

    def test_windows_variant_keeps_claimed_source_when_hard_ad_changes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            jobs_dir = Path(tmp_dir) / "jobs"
            parent_original = Path(tmp_dir) / "parent_source_with_hard_ad.mp4"
            child_original = Path(tmp_dir) / "child_source_with_hard_ad.mp4"
            parent_original.write_bytes(b"parent")
            child_original.write_bytes(b"child")
            inserted: list[dict[str, object]] = []
            parent = {"id": "parent", "hardAdId": "ad_1"}
            child = {
                "id": "child",
                "parentJobId": "parent",
                "hardAdId": "ad_2",
            }

            def payload(value: dict[str, object]) -> dict[str, object]:
                return {
                    "id": value["id"],
                    "parent_job_id": value.get("parentJobId"),
                    "hard_ad_id": value.get("hardAdId"),
                }

            with mock.patch.object(windows_worker.p, "JOBS_DIR", jobs_dir), mock.patch.object(
                windows_worker, "init_db"
            ), mock.patch.object(
                windows_worker, "delete_local_job_records"
            ), mock.patch.object(
                windows_worker, "find_original", return_value=parent_original
            ), mock.patch.object(
                windows_worker, "find_final", return_value=None
            ), mock.patch.object(
                windows_worker, "mirror_source_original", return_value=child_original
            ), mock.patch.object(
                windows_worker, "mirror_uploaded_source"
            ), mock.patch.object(
                windows_worker, "as_insert_payload", side_effect=payload
            ), mock.patch.object(
                windows_worker, "insert_job", side_effect=inserted.append
            ):
                windows_worker.prepare_local_job(
                    child,
                    parent,
                    parent_bundle_url="",
                    source_original_url="/api/worker/jobs/child/source-original",
                    source_original_preappended_hard_ad=True,
                )

            self.assertEqual(len(inserted), 2)
            self.assertEqual(inserted[1]["original_path"], str(child_original))

    def test_windows_receipt_binds_final_and_creator_commit_hashes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            final_path = work_dir / "final.mp4"
            final_path.write_bytes(b"final-video" * 256)
            commit_path = work_dir / "creator_contamination_commit.json"
            commit_path.write_text('{"status":"committed"}', encoding="utf-8")

            with mock.patch.object(windows_worker, "WORKER_ID", "windows-test"), mock.patch.object(
                windows_worker.p, "ffprobe_duration", return_value=2.5
            ):
                receipt_path = windows_worker.write_completion_receipt(
                    "job_receipt", work_dir, final_path
                )

            receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
            self.assertEqual(receipt["jobId"], "job_receipt")
            self.assertEqual(receipt["workerId"], "windows-test")
            self.assertEqual(receipt["finalBytes"], final_path.stat().st_size)
            self.assertEqual(receipt["finalSha256"], windows_worker.sha256_file(final_path))
            self.assertEqual(
                receipt["creatorCommitSha256"], windows_worker.sha256_file(commit_path)
            )

    def test_windows_request_json_keeps_fail_calls_compatible_and_extends_complete_timeout(self) -> None:
        response = mock.MagicMock()
        response.read.return_value = b'{"ok":true}'
        response.__enter__.return_value = response
        with mock.patch.object(
            windows_worker, "API_BASE", "https://worker.example"
        ), mock.patch.object(
            windows_worker.urllib.request, "urlopen", return_value=response
        ) as urlopen:
            windows_worker.request_json(
                "POST",
                "/api/worker/jobs/job_1/fail",
                {"workerId": "windows-test", "error": "failed"},
            )
            self.assertEqual(urlopen.call_args.kwargs["timeout"], 60)
            windows_worker.request_json(
                "POST",
                "/api/worker/jobs/job_1/complete",
                {"workerId": "windows-test"},
                timeout_sec=windows_worker.COMPLETE_TIMEOUT_SECONDS,
            )
            self.assertGreater(urlopen.call_args.kwargs["timeout"], 60)

    def test_server_variant_inherits_only_the_same_parent_preappended_hard_ad(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            parent_work = root / "parent"
            child_work = root / "child"
            parent_work.mkdir()
            child_work.mkdir()
            parent = {
                "id": "parent",
                "work_dir": str(parent_work),
                "original_path": str(parent_work / "parent_source_with_hard_ad.mp4"),
                "hard_ad_id": "ad_1",
            }
            child = {
                "id": "child",
                "parent_job_id": "parent",
                "work_dir": str(child_work),
                "original_path": str(child_work / "raw.mp4"),
                "hard_ad_id": "ad_1",
            }
            final_path = child_work / "final.mp4"

            with mock.patch.object(
                worker_main, "get_job_row", return_value=parent
            ), mock.patch.object(worker_main, "append_hard_ad_to_video") as append:
                result = worker_main._append_hard_ad_for_job("child", child, final_path)

            self.assertEqual(result, final_path)
            append.assert_not_called()

    def test_server_variant_with_a_different_ad_refuses_raw_final_append(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            parent_work = root / "parent"
            child_work = root / "child"
            parent_work.mkdir()
            child_work.mkdir()
            parent = {
                "id": "parent",
                "work_dir": str(parent_work),
                "original_path": str(parent_work / "parent_source_with_hard_ad.mp4"),
                "hard_ad_id": "ad_1",
            }
            child = {
                "id": "child",
                "parent_job_id": "parent",
                "work_dir": str(child_work),
                "original_path": str(child_work / "raw.mp4"),
                "hard_ad_id": "ad_2",
            }
            final_path = child_work / "final.mp4"
            with mock.patch.object(
                worker_main, "get_job_row", return_value=parent
            ), mock.patch.object(
                worker_main, "get_hard_ad", return_value={"id": "ad_2", "label": "ad-2"}
            ), mock.patch.object(
                worker_main, "append_hard_ad_to_video"
            ) as append, mock.patch.object(worker_main, "update_job"):
                with self.assertRaisesRegex(RuntimeError, "refusing to append an unchanged ad"):
                    worker_main._append_hard_ad_for_job("child", child, final_path)

            append.assert_not_called()


class RemoteWorkerCompletionApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(
            worker_main.app,
            client=("127.0.0.1", 50000),
            raise_server_exceptions=False,
        )

    @staticmethod
    def _video(root: Path, name: str = "remote-final.mp4") -> Path:
        path = root / name
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=160x284:r=15:d=0.8",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=44100:duration=0.8",
                "-shortest",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                str(path),
            ],
            check=True,
            capture_output=True,
        )
        return path

    @staticmethod
    def _write_receipt(
        work_dir: Path,
        final_path: Path,
        *,
        job_id: str,
        duration_sec: float | None = None,
    ) -> Path:
        commit_path = work_dir / "creator_contamination_commit.json"
        duration = (
            float(duration_sec)
            if duration_sec is not None
            else float(pipeline.ffprobe_duration(str(final_path)))
        )
        payload = {
            "version": 1,
            "jobId": job_id,
            "workerId": "windows-test",
            "finalFile": final_path.name,
            "finalBytes": final_path.stat().st_size,
            "finalSha256": windows_worker.sha256_file(final_path),
            "finalDurationSec": duration,
            "creatorCommitFile": commit_path.name if commit_path.exists() else None,
            "creatorCommitSha256": (
                windows_worker.sha256_file(commit_path) if commit_path.exists() else None
            ),
        }
        receipt = work_dir / worker_main.REMOTE_COMPLETION_RECEIPT_NAME
        receipt.write_text(json.dumps(payload), encoding="utf-8")
        return receipt

    @staticmethod
    def _zip_tree(source_dir: Path, bundle_path: Path) -> Path:
        with zipfile.ZipFile(bundle_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for path in sorted(source_dir.rglob("*")):
                if path.is_file():
                    archive.write(path, path.relative_to(source_dir).as_posix())
        return bundle_path

    @staticmethod
    def _write_creator_commit(
        work_dir: Path,
        *,
        job_id: str,
        central_original: Path,
    ) -> Path:
        normalized_source = work_dir / "source_download" / "normalized-original.mp4"
        normalized_source.parent.mkdir(parents=True, exist_ok=True)
        normalized_source.write_bytes(b"normalized worker source")
        manifest_path = pipeline.creator_contamination_manifest_path(work_dir)
        subtitle_path = pipeline.creator_sanitized_subtitle_track_path(work_dir)
        manifest_path.write_text(
            json.dumps(
                {
                    "dropTimelineSpans": [],
                    "sourceIdentity": {"handles": ["griffins.tech"]},
                    "sourcePreappendedHardAd": False,
                }
            ),
            encoding="utf-8",
        )
        subtitle_path.write_text(json.dumps({"segments": []}), encoding="utf-8")
        commit_path = pipeline.creator_contamination_commit_path(work_dir)
        commit_path.write_text(
            json.dumps(
                {
                    "version": 1,
                    "status": "committed",
                    "jobId": job_id,
                    "sourceUnchanged": True,
                    "sourcePreappendedHardAd": False,
                    "sourceBytes": central_original.stat().st_size,
                    "sourceDurationSec": 1.0,
                    "sourceSha256": pipeline._sha256_file(central_original),
                    "videoFile": "source_download/normalized-original.mp4",
                    "videoBytes": normalized_source.stat().st_size,
                    "videoDurationSec": 1.0,
                    "videoSha256": pipeline._sha256_file(normalized_source),
                    "subtitleTrackFile": subtitle_path.name,
                    "subtitleTrackSha256": pipeline._sha256_file(subtitle_path),
                    "manifestFile": manifest_path.name,
                    "manifestSha256": pipeline._sha256_file(manifest_path),
                    "committedAt": pipeline.now_iso(),
                }
            ),
            encoding="utf-8",
        )
        return normalized_source

    @staticmethod
    def _job_row(job_id: str, original_path: Path) -> dict[str, object]:
        return {
            "id": job_id,
            "status": "PROCESSING",
            "phase": "Remote render",
            "progress": 90,
            "original_path": str(original_path),
            "work_dir": None,
            "final_path": None,
            "preview_url": None,
            "error_message": None,
            "hard_ad_id": None,
            "parent_job_id": None,
            "variant_index": None,
            "subtitle_template_id": "signal-yellow",
            "subtitle_position": "safe",
            "source_identity_json": json.dumps(
                {"authorHandle": "griffins.tech", "handles": ["griffins.tech"]}
            ),
            "updated_at": "2026-07-10T18:00:00Z",
        }

    def _post_completion(
        self,
        *,
        row: dict[str, object],
        final_path: Path,
        bundle_path: Path,
        jobs_dir: Path,
    ):
        def uploaded_path(_job_id: str, kind: str, _value: str, **_kwargs) -> Path:
            return final_path if kind == "final" else bundle_path

        def update_job(_job_id: str, patch: dict[str, object]) -> None:
            row.update(patch)
            row["updated_at"] = pipeline.now_iso()

        def begin_finalization(_job_id: str, *, phase: str) -> bool:
            if row.get("status") != "PROCESSING":
                return False
            update_job(
                _job_id,
                {
                    "phase": phase,
                    "progress": 99,
                    "error_message": None,
                    "final_path": None,
                    "preview_url": None,
                },
            )
            return True

        def update_progress(_job_id: str, *, phase: str, progress: int) -> bool:
            if row.get("status") != "PROCESSING":
                return False
            update_job(_job_id, {"phase": phase, "progress": progress})
            return True

        def complete_finalization(
            _job_id: str,
            *,
            phase: str,
            final_path: str,
            work_dir: str,
            preview_url: str,
            resolution: str | None = None,
            original_path: str | None = None,
            contamination_manifest_path: str | None = None,
        ) -> bool:
            if row.get("status") != "PROCESSING":
                return False
            patch: dict[str, object] = {
                "status": "COMPLETED",
                "phase": phase,
                "progress": 100,
                "final_path": final_path,
                "work_dir": work_dir,
                "preview_url": preview_url,
                "error_message": None,
            }
            if original_path is not None:
                patch["original_path"] = original_path
            if resolution is not None:
                patch["resolution"] = resolution
            if contamination_manifest_path is not None:
                patch["contamination_manifest_path"] = contamination_manifest_path
            update_job(_job_id, patch)
            return True

        def fail_finalization(
            _job_id: str,
            *,
            phase: str,
            error: str,
            finalizing_only: bool = False,
        ) -> bool:
            del finalizing_only
            if row.get("status") != "PROCESSING":
                return False
            update_job(
                _job_id,
                {"status": "FAILED", "phase": phase, "error_message": error},
            )
            return True

        with mock.patch.dict(
            os.environ,
            {
                "CODEX_REMOTE_WORKER_TOKEN": "remote-test-token",
                "WORKER_PROXY_TOKEN": "",
            },
        ), mock.patch.object(
            worker_main, "get_job_row", return_value=row
        ), mock.patch.object(
            worker_main, "_worker_uploaded_path", side_effect=uploaded_path
        ), mock.patch.object(
            worker_main, "update_job", side_effect=update_job
        ), mock.patch.object(
            worker_main,
            "begin_remote_remix_finalization",
            side_effect=begin_finalization,
        ), mock.patch.object(
            worker_main,
            "update_job_progress_if_processing",
            side_effect=update_progress,
        ), mock.patch.object(
            worker_main,
            "complete_remote_remix_finalization",
            side_effect=complete_finalization,
        ), mock.patch.object(
            worker_main,
            "fail_remote_remix_if_processing",
            side_effect=fail_finalization,
        ), mock.patch.object(
            worker_main, "refund_failed_job_credits"
        ), mock.patch.object(
            worker_main, "JOBS_DIR", jobs_dir
        ), mock.patch.object(
            worker_main,
            "row_to_job",
            side_effect=lambda current: {
                "id": current["id"],
                "status": current["status"],
                "originalPath": current["original_path"],
            },
        ), mock.patch.object(
            pipeline, "_safe_video_duration", return_value=1.0
        ), mock.patch.object(worker_main, "handle_job_completed"):
            return self.client.post(
                f"/api/worker/jobs/{row['id']}/complete",
                headers={"X-Worker-Token": "remote-test-token"},
                json={
                    "workerId": "windows-test",
                    "finalUploadPath": str(final_path),
                    "bundleUploadPath": str(bundle_path),
                    "phase": "Ready to review",
                },
            )

    def test_source_identity_master_rejects_remote_completion_without_commit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            central_original = root / "central-original.mp4"
            final_path = self._video(root)
            bundle_path = root / "remote-bundle.zip"
            bundle_tree = root / "bundle-tree"
            bundle_tree.mkdir()
            jobs_dir = root / "jobs"
            central_original.write_bytes(b"central source")
            row = self._job_row("job_missing_commit", central_original)
            self._write_receipt(
                bundle_tree, final_path, job_id="job_missing_commit"
            )
            self._zip_tree(bundle_tree, bundle_path)

            response = self._post_completion(
                row=row,
                final_path=final_path,
                bundle_path=bundle_path,
                jobs_dir=jobs_dir,
            )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(row["status"], "FAILED")
        self.assertEqual(row["phase"], "Creator identity cleanup verification failed")
        self.assertIn("valid creator-cleanup commit", str(row["error_message"]))

    def test_source_identity_master_accepts_valid_unchanged_commit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            central_original = root / "central-original.mp4"
            final_path = self._video(root)
            bundle_path = root / "remote-bundle.zip"
            bundle_tree = root / "bundle-tree"
            bundle_tree.mkdir()
            jobs_dir = root / "jobs"
            central_original.write_bytes(b"central source")
            self._write_creator_commit(
                bundle_tree,
                job_id="job_unchanged_commit",
                central_original=central_original,
            )
            self._write_receipt(
                bundle_tree, final_path, job_id="job_unchanged_commit"
            )
            self._zip_tree(bundle_tree, bundle_path)
            row = self._job_row("job_unchanged_commit", central_original)

            response = self._post_completion(
                row=row,
                final_path=final_path,
                bundle_path=bundle_path,
                jobs_dir=jobs_dir,
            )
            canonical_work_dir = jobs_dir / "job_unchanged_commit"
            receipt_promoted = (
                canonical_work_dir / worker_main.REMOTE_COMPLETION_RECEIPT_NAME
            ).exists()
            self.assertEqual(response.status_code, 200)
            self.assertEqual(row["status"], "COMPLETED")
            self.assertEqual(
                row["original_path"],
                str(canonical_work_dir / "source_download" / "normalized-original.mp4"),
            )
            self.assertEqual(
                row["contamination_manifest_path"],
                str(canonical_work_dir / "creator_contamination_manifest.json"),
            )
            self.assertTrue(receipt_promoted)

    def test_fresh_bundle_does_not_reuse_a_stale_canonical_commit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            jobs_dir = root / "jobs"
            canonical = jobs_dir / "job_stale_commit"
            canonical.mkdir(parents=True)
            stale_commit = canonical / "creator_contamination_commit.json"
            stale_commit.write_text('{"old":true}', encoding="utf-8")
            central_original = root / "central-original.mp4"
            central_original.write_bytes(b"central source")
            final_path = self._video(root)
            bundle_tree = root / "bundle-tree"
            bundle_tree.mkdir()
            self._write_receipt(
                bundle_tree, final_path, job_id="job_stale_commit"
            )
            bundle_path = self._zip_tree(bundle_tree, root / "bundle.zip")
            row = self._job_row("job_stale_commit", central_original)

            response = self._post_completion(
                row=row,
                final_path=final_path,
                bundle_path=bundle_path,
                jobs_dir=jobs_dir,
            )

            self.assertEqual(response.status_code, 409)
            self.assertEqual(row["status"], "FAILED")
            self.assertEqual(stale_commit.read_text(encoding="utf-8"), '{"old":true}')
            self.assertEqual(list(jobs_dir.glob(".job_stale_commit.remote-staging-*")), [])

    def test_matching_receipt_still_rejects_an_unplayable_final(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            jobs_dir = root / "jobs"
            central_original = root / "central-original.mp4"
            central_original.write_bytes(b"central source")
            final_path = root / "remote-final.mp4"
            final_path.write_bytes(b"not-a-video" * 256)
            bundle_tree = root / "bundle-tree"
            bundle_tree.mkdir()
            self._write_receipt(
                bundle_tree,
                final_path,
                job_id="job_invalid_final",
                duration_sec=1.0,
            )
            bundle_path = self._zip_tree(bundle_tree, root / "bundle.zip")
            row = self._job_row("job_invalid_final", central_original)
            row["source_identity_json"] = None

            response = self._post_completion(
                row=row,
                final_path=final_path,
                bundle_path=bundle_path,
                jobs_dir=jobs_dir,
            )

            self.assertEqual(response.status_code, 422)
            self.assertEqual(row["status"], "FAILED")
            self.assertFalse((jobs_dir / "job_invalid_final").exists())

    def test_duplicate_complete_is_idempotent_after_first_success(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            jobs_dir = root / "jobs"
            central_original = root / "central-original.mp4"
            central_original.write_bytes(b"central source")
            final_path = self._video(root)
            bundle_tree = root / "bundle-tree"
            bundle_tree.mkdir()
            self._write_creator_commit(
                bundle_tree,
                job_id="job_duplicate",
                central_original=central_original,
            )
            self._write_receipt(bundle_tree, final_path, job_id="job_duplicate")
            bundle_path = self._zip_tree(bundle_tree, root / "bundle.zip")
            row = self._job_row("job_duplicate", central_original)

            first = self._post_completion(
                row=row,
                final_path=final_path,
                bundle_path=bundle_path,
                jobs_dir=jobs_dir,
            )
            second = self._post_completion(
                row=row,
                final_path=final_path,
                bundle_path=bundle_path,
                jobs_dir=jobs_dir,
            )

            self.assertEqual(first.status_code, 200)
            self.assertFalse(first.json()["idempotent"])
            self.assertEqual(second.status_code, 200)
            self.assertTrue(second.json()["idempotent"])
            self.assertEqual(row["status"], "COMPLETED")

    def test_worker_fail_does_not_override_finalizing_or_completed_jobs(self) -> None:
        row: dict[str, object] = {
            "id": "job_fail_race",
            "status": "PROCESSING",
            "phase": worker_main.REMOTE_FINALIZE_PHASE,
        }

        def update_job(_job_id: str, patch: dict[str, object]) -> None:
            row.update(patch)

        with mock.patch.dict(
            os.environ,
            {"CODEX_REMOTE_WORKER_TOKEN": "remote-test-token", "WORKER_PROXY_TOKEN": ""},
        ), mock.patch.object(
            worker_main, "get_job_row", return_value=row
        ), mock.patch.object(
            worker_main, "update_job", side_effect=update_job
        ) as update:
            finalizing = self.client.post(
                "/api/worker/jobs/job_fail_race/fail",
                headers={"X-Worker-Token": "remote-test-token"},
                json={"workerId": "windows-test", "phase": "Worker failed", "error": "timeout"},
            )
            row.update({"status": "COMPLETED", "phase": "Ready to review"})
            completed = self.client.post(
                "/api/worker/jobs/job_fail_race/fail",
                headers={"X-Worker-Token": "remote-test-token"},
                json={"workerId": "windows-test", "phase": "Worker failed", "error": "late timeout"},
            )

        self.assertEqual(finalizing.status_code, 200)
        self.assertTrue(finalizing.json()["ignored"])
        self.assertEqual(completed.status_code, 200)
        self.assertTrue(completed.json()["ignored"])
        update.assert_not_called()


if __name__ == "__main__":
    unittest.main()
