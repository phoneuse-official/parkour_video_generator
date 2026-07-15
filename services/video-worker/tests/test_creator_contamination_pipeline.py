from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402


class CreatorContaminationPipelineTests(unittest.TestCase):
    def _source_video(self, root: Path, duration: float = 4.0) -> Path:
        source = root / "source.mp4"
        subprocess.run(
            [
                "ffmpeg", "-y",
                "-f", "lavfi", "-i", f"color=c=blue:s=320x568:r=30:d={duration}",
                "-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=44100:duration={duration}",
                "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                str(source),
            ],
            check=True,
            capture_output=True,
        )
        return source

    def test_ffmpeg_cut_keeps_audio_and_expected_duration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = self._source_video(root)
            output = root / "cut.mp4"

            pipeline._cut_video_timeline(
                source,
                output,
                [{"start": 0.0, "end": 1.0}, {"start": 2.0, "end": 4.0}],
            )

            self.assertTrue(output.exists())
            self.assertTrue(pipeline.ffprobe_has_audio(output))
            self.assertAlmostEqual(pipeline.ffprobe_duration(str(output)), 3.0, delta=0.2)

    def test_sanitizer_physically_cuts_creator_cta_and_remaps_subtitles(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            source = self._source_video(work_dir)
            track_path = pipeline.subtitle_track_path_for_job(work_dir)
            track_path.write_text(
                json.dumps(
                    {
                        "segments": [
                            {"start": 0.0, "end": 0.8, "text": "Useful opening"},
                            {"start": 1.0, "end": 2.0, "text": "Follow @griffins.tech for more"},
                            {"start": 2.3, "end": 3.8, "text": "Useful ending"},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            stale_run_cache = work_dir / "proven_runtime" / "job_creator" / "stale.json"
            stale_run_cache.parent.mkdir(parents=True)
            stale_run_cache.write_text("{}", encoding="utf-8")
            stale_speaker = work_dir / "speaker_track.json"
            stale_speaker.write_text("{}", encoding="utf-8")
            row = {
                "id": "job_creator",
                "original_path": str(source),
                "hard_ad_id": None,
                "source_identity_json": json.dumps(
                    {"authorHandle": "griffins.tech", "handles": ["griffins.tech"]}
                ),
            }

            with mock.patch.object(pipeline, "update_job") as update_job:
                sanitized = pipeline.sanitize_creator_contamination(
                    "job_creator", row, source, work_dir
                )

            self.assertNotEqual(sanitized, source)
            self.assertTrue(sanitized.exists())
            self.assertLess(pipeline.ffprobe_duration(str(sanitized)), 3.2)
            payload = json.loads(track_path.read_text(encoding="utf-8"))
            self.assertEqual(
                [segment["text"] for segment in payload["segments"]],
                ["Useful opening", "Useful ending"],
            )
            manifest = json.loads(
                pipeline.creator_contamination_manifest_path(work_dir).read_text(encoding="utf-8")
            )
            commit = json.loads(
                pipeline.creator_contamination_commit_path(work_dir).read_text(encoding="utf-8")
            )
            self.assertEqual(len(manifest["dropTimelineSpans"]), 1)
            self.assertTrue(manifest["visualPolicy"]["excludeSourceCreatorProfileBroll"])
            self.assertFalse(stale_run_cache.exists())
            self.assertFalse(stale_speaker.exists())
            self.assertEqual(commit["status"], "committed")
            self.assertEqual(
                pipeline.committed_creator_sanitized_source("job_creator", work_dir),
                sanitized,
            )
            update_job.assert_any_call(
                "job_creator",
                {
                    "original_path": str(sanitized),
                    "contamination_manifest_path": str(
                        pipeline.creator_contamination_manifest_path(work_dir)
                    ),
                },
            )
            retry_row = {**row, "work_dir": str(work_dir), "original_path": str(sanitized)}
            with mock.patch.object(pipeline, "update_job"), mock.patch.object(
                pipeline,
                "_cut_video_timeline",
                side_effect=AssertionError("committed retry must not cut again"),
            ):
                self.assertEqual(
                    pipeline.sanitize_creator_contamination(
                        "job_creator", retry_row, sanitized, work_dir
                    ),
                    sanitized,
                )

            commit_path = pipeline.creator_contamination_commit_path(work_dir)
            bad_commit = json.loads(commit_path.read_text(encoding="utf-8"))
            bad_commit["jobId"] = "job_other"
            commit_path.write_text(json.dumps(bad_commit), encoding="utf-8")
            with self.assertRaises(pipeline.CreatorContaminationError):
                pipeline.sanitize_creator_contamination(
                    "job_creator", retry_row, sanitized, work_dir
                )

    def test_sanitizer_can_commit_after_invalidating_preappended_hard_ad_source(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            generated = self._source_video(work_dir)
            source = work_dir / "job_creator_source_with_hard_ad.mp4"
            generated.replace(source)
            track_path = pipeline.subtitle_track_path_for_job(work_dir)
            track_path.write_text(
                json.dumps(
                    {
                        "segments": [
                            {"start": 0.0, "end": 0.8, "text": "Useful opening"},
                            {"start": 1.0, "end": 2.0, "text": "Follow @griffins.tech for more"},
                            {"start": 2.3, "end": 3.8, "text": "Useful ending"},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            row = {
                "id": "job_creator",
                "work_dir": str(work_dir),
                "original_path": str(source),
                "hard_ad_id": "hard-ad-fixture",
                "source_identity_json": json.dumps({"handles": ["griffins.tech"]}),
            }

            with mock.patch.object(pipeline, "update_job"), mock.patch.object(
                pipeline, "_creator_analysis_end", return_value=4.0
            ), mock.patch.object(
                pipeline, "row_has_preappended_hard_ad_source", return_value=True
            ):
                sanitized = pipeline.sanitize_creator_contamination(
                    "job_creator", row, source, work_dir
                )

            self.assertFalse(source.exists())
            self.assertTrue(sanitized.exists())
            commit = json.loads(
                pipeline.creator_contamination_commit_path(work_dir).read_text(encoding="utf-8")
            )
            self.assertGreater(commit["sourceBytes"], 1024)
            self.assertEqual(len(commit["sourceSha256"]), 64)

    def test_visual_qa_boundary_uses_sanitized_duration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            source = work_dir / "job_creator_creator_sanitized.mp4"
            source.write_bytes(b"video" * 300)
            row = {"hard_ad_id": "hard-ad-fixture"}

            with mock.patch.object(
                pipeline, "row_has_preappended_hard_ad_source", return_value=False
            ), mock.patch.object(
                pipeline, "creator_sanitization_preappended_hard_ad", return_value=True
            ), mock.patch.object(
                pipeline, "_safe_video_duration", return_value=49.2
            ), mock.patch.object(
                pipeline, "get_hard_ad", return_value={"durationSec": 2.0}
            ):
                boundary = pipeline._hard_ad_start_for_visual_qa(
                    "job_creator", row, source, work_dir
                )

            self.assertEqual(boundary, 47.2)

    def test_no_cut_commit_binds_and_reuses_the_prepared_workdir_source(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            source_dir = work_dir / "source_download"
            source_dir.mkdir()
            source = self._source_video(source_dir)
            track_path = pipeline.subtitle_track_path_for_job(work_dir)
            track_path.write_text(
                json.dumps(
                    {"segments": [{"start": 0.0, "end": 2.0, "text": "Three useful coding steps."}]}
                ),
                encoding="utf-8",
            )
            row = {
                "id": "job_clean",
                "original_path": str(source),
                "hard_ad_id": None,
                "source_identity_json": json.dumps({"handles": ["griffins.tech"]}),
            }

            with mock.patch.object(pipeline, "update_job"):
                clean_source = pipeline.sanitize_creator_contamination(
                    "job_clean", row, source, work_dir
                )

            self.assertEqual(clean_source, source)
            commit = json.loads(
                pipeline.creator_contamination_commit_path(work_dir).read_text(encoding="utf-8")
            )
            self.assertTrue(commit["sourceUnchanged"])
            self.assertEqual(commit["videoFile"], "source_download/source.mp4")
            self.assertEqual(
                pipeline.committed_creator_sanitized_source(
                    "job_clean", work_dir, unchanged_source=work_dir / "different-raw.mp4"
                ),
                source,
            )

    def test_cut_failure_never_exposes_a_partial_final_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"source")
            output = root / "job_creator_sanitized.mp4"

            def fail_after_partial(command, **_kwargs):
                staged = Path(command[-1])
                staged.write_bytes(b"partial" * 300)
                raise RuntimeError("simulated interruption")

            with mock.patch.object(pipeline, "ffprobe_has_audio", return_value=False), mock.patch.object(
                pipeline, "run_process", side_effect=fail_after_partial
            ):
                with self.assertRaises(RuntimeError):
                    pipeline._cut_video_timeline(
                        source,
                        output,
                        [{"start": 0.0, "end": 1.0}],
                    )

            self.assertFalse(output.exists())
            self.assertEqual(list(root.glob("*.part.mp4")), [])

    def test_uncommitted_cached_sanitized_video_is_rejected_on_retry(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            cached = pipeline.creator_sanitized_video_path(
                "job_creator", work_dir / "raw.mp4", work_dir
            )
            cached.write_bytes(b"uncommitted" * 300)
            row = {
                "id": "job_creator",
                "work_dir": str(work_dir),
                "original_path": str(cached),
                "source_identity_json": json.dumps({"handles": ["griffins.tech"]}),
                "source_type": "profile",
            }

            with self.assertRaises(pipeline.CreatorContaminationError):
                pipeline.ensure_local_original("job_creator", row, work_dir)

    def test_malformed_nonempty_source_identity_falls_back_to_all_safe_handles(self) -> None:
        handles = pipeline.source_identity_handles({"source_identity_json": "{broken"})

        self.assertEqual(set(handles), set(pipeline.SOURCE_AUTHOR_HANDLES))
        self.assertNotIn("peter", handles)
        self.assertNotIn("griffin", handles)

    def test_batch_variant_rewrite_cannot_reintroduce_creator_cta(self) -> None:
        parent = {
            "source_identity_json": json.dumps({"handles": ["griffins.tech"]})
        }
        variant = {"source_identity_json": None}
        rewritten = {
            "segments": [
                {"start": 0.0, "end": 1.0, "text": "Follow @griffins.tech for more"}
            ]
        }

        with self.assertRaises(pipeline.CreatorContaminationError):
            pipeline._assert_batch_variant_creator_subtitle_payload(
                variant,
                parent,
                rewritten,
            )

    def test_interrupted_track_commit_restores_source_backup_before_retry(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            source = self._source_video(work_dir)
            raw_payload = {
                "segments": [
                    {"start": 0.0, "end": 0.8, "text": "Useful opening"},
                    {"start": 1.0, "end": 2.0, "text": "Follow griffinstech for more"},
                    {"start": 2.3, "end": 3.8, "text": "Useful ending"},
                ]
            }
            track = pipeline.subtitle_track_path_for_job(work_dir)
            backup = pipeline.creator_source_subtitle_backup_path(work_dir)
            backup.write_text(json.dumps(raw_payload), encoding="utf-8")
            track.write_text(
                json.dumps({"segments": [raw_payload["segments"][0]]}),
                encoding="utf-8",
            )
            uncommitted = pipeline.creator_sanitized_video_path(
                "job_creator", source, work_dir
            )
            uncommitted.write_bytes(b"partial" * 300)
            row = {
                "id": "job_creator",
                "work_dir": str(work_dir),
                "original_path": str(source),
                "hard_ad_id": None,
                "source_identity_json": json.dumps({"handles": ["griffins.tech"]}),
            }

            with mock.patch.object(pipeline, "update_job"):
                sanitized = pipeline.sanitize_creator_contamination(
                    "job_creator", row, source, work_dir
                )

            self.assertTrue(sanitized.exists())
            texts = [
                segment["text"]
                for segment in json.loads(track.read_text(encoding="utf-8"))["segments"]
            ]
            self.assertEqual(texts, ["Useful opening", "Useful ending"])
            self.assertTrue(pipeline.creator_contamination_commit_path(work_dir).exists())


if __name__ == "__main__":
    unittest.main()
