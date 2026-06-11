from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.hard_ads import (  # noqa: E402
    build_hard_ad_filter_complex,
    path_looks_like_hard_ad_source,
    row_has_preappended_hard_ad_source,
    should_preappend_hard_ad_to_source,
)


class HardAdVariantTests(unittest.TestCase):
    def test_inset_blur_filter_preserves_full_ad_foreground_and_audio_concat(self) -> None:
        filter_complex = build_hard_ad_filter_complex("0:a", "1:a", "inset_blur")

        self.assertIn("split=2", filter_complex)
        self.assertIn("scale=972:1728:force_original_aspect_ratio=decrease", filter_complex)
        self.assertIn("overlay=(W-w)/2:(H-h)/2", filter_complex)
        self.assertIn("[0:a]aformat=sample_rates=44100:channel_layouts=stereo,aresample=44100[a0]", filter_complex)
        self.assertIn("[1:a]aformat=sample_rates=44100:channel_layouts=stereo,aresample=44100[a1]", filter_complex)
        self.assertIn("[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]", filter_complex)

    def test_original_filter_does_not_apply_inset_or_blur(self) -> None:
        filter_complex = build_hard_ad_filter_complex("2:a", "3:a", "original")

        self.assertIn("scale=1080:1920:force_original_aspect_ratio=decrease", filter_complex)
        self.assertNotIn("gblur", filter_complex)
        self.assertNotIn("overlay=(W-w)/2:(H-h)/2", filter_complex)

    def test_growth_hard_ad_rows_preappend_to_source(self) -> None:
        self.assertTrue(should_preappend_hard_ad_to_source({"project_mode": "growth", "hard_ad_id": "ad_1"}))
        self.assertFalse(should_preappend_hard_ad_to_source({"project_mode": "ad", "hard_ad_id": "ad_1"}))
        self.assertFalse(should_preappend_hard_ad_to_source({"project_mode": "growth", "hard_ad_id": ""}))

    def test_detects_preappended_source_path(self) -> None:
        source = "/tmp/job_123_source_with_hard_ad.mp4"

        self.assertTrue(path_looks_like_hard_ad_source(source))
        self.assertTrue(row_has_preappended_hard_ad_source({"original_path": source}))
        self.assertFalse(row_has_preappended_hard_ad_source({"original_path": "/tmp/job_123_original.mp4"}))

    def test_local_final_append_skips_preappended_source(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            final_output = work_dir / "final.mp4"
            row = {
                "project_mode": "growth",
                "hard_ad_id": "ad_1",
                "original_path": str(work_dir / "job_1_source_with_hard_ad.mp4"),
            }

            with mock.patch.object(pipeline, "append_hard_ad_to_video") as append:
                result = pipeline._append_hard_ad_if_configured("job_1", row, final_output, work_dir)

            self.assertEqual(result, final_output)
            append.assert_not_called()

    def test_prepare_remix_source_video_prepends_hard_ad(self) -> None:
        from app import pipeline

        def fake_append(*, main_video: Path, ad: dict, output_path: Path, variant_profile=None) -> Path:
            output_path.write_bytes(b"combined" * 256)
            return output_path

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            source = work_dir / "source.mp4"
            source.write_bytes(b"source-video")
            row = {"project_mode": "growth", "hard_ad_id": "ad_1"}

            with mock.patch.object(pipeline, "get_hard_ad", return_value={"id": "ad_1"}), mock.patch.object(
                pipeline, "append_hard_ad_to_video", side_effect=fake_append
            ) as append, mock.patch.object(pipeline, "update_job") as update_job:
                result = pipeline.prepare_remix_source_video("job_1", row, source, work_dir)

            self.assertEqual(result.name, "job_1_source_with_hard_ad.mp4")
            self.assertGreater(result.stat().st_size, 1024)
            append.assert_called_once()
            update_job.assert_any_call("job_1", {"original_path": str(result)})

    def test_server_final_append_skips_preappended_source(self) -> None:
        from app import main as worker_main

        with tempfile.TemporaryDirectory() as tmp_dir:
            final_output = Path(tmp_dir) / "final.mp4"
            row = {
                "project_mode": "growth",
                "hard_ad_id": "ad_1",
                "original_path": str(Path(tmp_dir) / "job_1_source_with_hard_ad.mp4"),
            }

            with mock.patch.object(worker_main, "append_hard_ad_to_video") as append:
                result = worker_main._append_hard_ad_for_job("job_1", row, final_output)

            self.assertEqual(result, final_output)
            append.assert_not_called()

    def test_server_worker_source_prepend_updates_original_path(self) -> None:
        from app import main as worker_main

        def fake_append(*, main_video: Path, ad: dict, output_path: Path, variant_profile=None) -> Path:
            output_path.write_bytes(b"combined" * 256)
            return output_path

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "upload.mp4"
            source.write_bytes(b"source-video")
            jobs_dir = root / "jobs"
            row = {"id": "job_1", "work_dir": "", "project_mode": "growth", "hard_ad_id": "ad_1"}

            with mock.patch.object(worker_main, "JOBS_DIR", jobs_dir), mock.patch.object(
                worker_main, "get_hard_ad", return_value={"id": "ad_1"}
            ), mock.patch.object(worker_main, "append_hard_ad_to_video", side_effect=fake_append), mock.patch.object(
                worker_main, "update_job"
            ) as update_job:
                result = worker_main._prepare_worker_source_with_hard_ad(row, source)

            self.assertEqual(result, jobs_dir / "job_1" / "job_1_source_with_hard_ad.mp4")
            self.assertGreater(result.stat().st_size, 1024)
            update_job.assert_any_call("job_1", {"original_path": str(result), "work_dir": str(jobs_dir / "job_1")})


if __name__ == "__main__":
    unittest.main()
