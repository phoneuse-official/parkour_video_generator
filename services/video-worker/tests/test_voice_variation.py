from __future__ import annotations

import math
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
            profile = {
                "is_variant": True,
                "seed": "job_demo:1",
                "voice_variation": {"id": "slightly-bright", "semitones": 0.35},
            }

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
            self.assertIn("atempo=", audio_filter)
            self.assertIn("bass=g=", audio_filter)
            self.assertIn("treble=g=", audio_filter)
            self.assertIn("apad", audio_filter)
            self.assertIn("-shortest", args)

    def test_voice_variation_is_continuous_and_seed_derived(self) -> None:
        def filter_for_seed(seed: str, work_dir: Path) -> str:
            input_path = work_dir / f"composite_{seed.replace(':', '_')}.mp4"
            input_path.write_bytes(b"video" * 300_000)
            profile = {"is_variant": True, "seed": seed, "voice_variation": {"id": "slightly-bright", "semitones": 0.35}}

            def fake_run_process(args, cwd=None, on_heartbeat=None, heartbeat_sec=4.0):
                Path(str(args[-1])).write_bytes(b"video" * 300_000)
                return ""

            with mock.patch.object(pipeline, "ffprobe_has_audio", return_value=True), mock.patch.object(
                pipeline,
                "ffprobe_audio_sample_rate",
                return_value=48000,
            ), mock.patch.object(pipeline, "run_process", side_effect=fake_run_process) as run_process:
                pipeline.apply_voice_variation_for_profile(input_path, work_dir, profile)
            args = run_process.call_args.args[0]
            return str(args[args.index("-filter:a") + 1])

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            first = filter_for_seed("job_demo:1", work_dir)
            repeat = filter_for_seed("job_demo:1", work_dir)
            second = filter_for_seed("job_demo:2", work_dir)

        self.assertEqual(first, repeat)
        self.assertNotEqual(first, second)

        pitch_factor = float(first.split("asetrate=48000*")[1].split(",")[0])
        tempo = float(first.split("atempo=")[1].split(",")[0])
        semitones = 12.0 * math.log2(pitch_factor)
        self.assertGreaterEqual(abs(semitones), 0.25 - 1e-6)
        self.assertLessEqual(abs(semitones), 0.85 + 1e-6)
        # atempo does not exactly compensate pitch: the net tempo factor drifts.
        net_tempo_factor = tempo * pitch_factor
        self.assertGreaterEqual(net_tempo_factor, 0.988 - 1e-4)
        self.assertLessEqual(net_tempo_factor, 1.012 + 1e-4)
        for gain_token in ("bass=g=", "treble=g="):
            gain = float(first.split(gain_token)[1].split(",")[0])
            self.assertLessEqual(abs(gain), 1.5)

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
