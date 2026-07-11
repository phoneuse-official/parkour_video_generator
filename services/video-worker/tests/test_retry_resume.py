from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.pipeline import resumable_subtitle_base_video_for_row  # noqa: E402


class RetryResumeTests(unittest.TestCase):
    def test_detects_failed_job_that_can_resume_at_subtitle_render(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            base_video = work_dir / "job_resume_base_web.mp4"
            base_video.write_bytes(b"fake mp4 bytes")
            (work_dir / "subtitle_track.json").write_text(
                json.dumps({"segments": [{"start": 0, "end": 1, "text": "hello"}]}),
                encoding="utf-8",
            )

            row = {
                "id": "job_resume",
                "status": "FAILED",
                "project_mode": "growth",
                "subtitle_position": "bottom",
                "work_dir": str(work_dir),
                "final_path": str(base_video),
            }

            self.assertEqual(
                resumable_subtitle_base_video_for_row(row, work_dir),
                base_video,
            )

    def test_does_not_resume_without_subtitle_segments(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            base_video = work_dir / "job_resume_base_web.mp4"
            base_video.write_bytes(b"fake mp4 bytes")
            (work_dir / "subtitle_track.json").write_text(
                json.dumps({"segments": []}),
                encoding="utf-8",
            )

            row = {
                "id": "job_resume",
                "status": "FAILED",
                "project_mode": "growth",
                "subtitle_position": "bottom",
                "work_dir": str(work_dir),
                "final_path": str(base_video),
            }

            self.assertIsNone(resumable_subtitle_base_video_for_row(row, work_dir))

    def test_creator_identity_job_never_resumes_without_a_valid_cleanup_commit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            base_video = work_dir / "job_creator_resume_base_web.mp4"
            base_video.write_bytes(b"fake mp4 bytes")
            (work_dir / "subtitle_track.json").write_text(
                json.dumps({"segments": [{"start": 0, "end": 1, "text": "hello"}]}),
                encoding="utf-8",
            )
            original = work_dir / "source.mp4"
            original.write_bytes(b"source")
            row = {
                "id": "job_creator_resume",
                "status": "FAILED",
                "project_mode": "growth",
                "subtitle_position": "bottom",
                "work_dir": str(work_dir),
                "original_path": str(original),
                "final_path": str(base_video),
                "source_identity_json": json.dumps({"handles": ["griffins.tech"]}),
            }

            self.assertIsNone(resumable_subtitle_base_video_for_row(row, work_dir))
            (work_dir / "creator_contamination_commit.json").write_text(
                json.dumps({"status": "committed", "version": 1, "jobId": "wrong-job"}),
                encoding="utf-8",
            )
            self.assertIsNone(resumable_subtitle_base_video_for_row(row, work_dir))


if __name__ == "__main__":
    unittest.main()
