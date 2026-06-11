from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402


class VoiceVariationTests(unittest.TestCase):
    def test_voice_variation_applies_audio_filter_for_variant_profile(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            input_path = work_dir / "composite.mp4"
            input_path.write_bytes(b"video" * 300_000)
            profile = {"is_variant": True, "voice_variation": {"id": "slightly-bright", "semitones": 0.35}}

            def fake_run_process(args, cwd=None, on_heartbeat=None, heartbeat_sec=4.0):
                output = Path(str(args[-1]))
                output.write_bytes(b"video" * 300_000)
                return ""

            with mock.patch.object(pipeline, "ffprobe_has_audio", return_value=True), mock.patch.object(
                pipeline,
                "ffprobe_audio_sample_rate",
                return_value=48000,
            ), mock.patch.object(pipeline, "run_process", side_effect=fake_run_process) as run_process:
                output = pipeline.apply_voice_variation_for_profile(input_path, work_dir, profile)

            self.assertNotEqual(output, input_path)
            args = run_process.call_args.args[0]
            self.assertIn("-filter:a", args)
            audio_filter = args[args.index("-filter:a") + 1]
            self.assertIn("asetrate=48000*", audio_filter)
            self.assertIn("aresample=48000", audio_filter)
            self.assertIn("apad", audio_filter)
            self.assertIn("-shortest", args)

    def test_voice_variation_skips_natural_profile(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            input_path = work_dir / "composite.mp4"
            input_path.write_bytes(b"video" * 300_000)

            with mock.patch.object(pipeline, "run_process") as run_process:
                output = pipeline.apply_voice_variation_for_profile(input_path, work_dir, {"is_variant": False})

            self.assertEqual(output, input_path)
            run_process.assert_not_called()


if __name__ == "__main__":
    unittest.main()
