from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline as worker_pipeline  # noqa: E402


class SourceNormalizationTests(unittest.TestCase):
    def test_normalize_source_video_uses_temp_output_when_source_is_target(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            source = work_dir / "job-retry_original.mp4"
            source.write_bytes(b"x" * 2048)
            commands: list[list[str]] = []

            def fake_run_process(command: list[str]) -> None:
                commands.append(command)
                Path(command[-1]).write_bytes(b"normalized" * 256)

            with (
                mock.patch.object(worker_pipeline, "probe_video_stream", return_value=("h264", "yuvj420p")),
                mock.patch.object(worker_pipeline, "run_process", side_effect=fake_run_process),
            ):
                result = worker_pipeline.normalize_source_video("job-retry", source, work_dir)

            self.assertEqual(result, source)
            self.assertEqual(len(commands), 1)
            self.assertEqual(Path(commands[0][commands[0].index("-i") + 1]), source)
            self.assertNotEqual(Path(commands[0][-1]), source)
            self.assertIn(".normalizing-", Path(commands[0][-1]).name)
            self.assertGreater(source.stat().st_size, 1024)


if __name__ == "__main__":
    unittest.main()
