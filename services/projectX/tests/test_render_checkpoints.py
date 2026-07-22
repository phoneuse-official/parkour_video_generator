from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from app import render_pipeline


class RenderCheckpointTests(unittest.TestCase):
    def test_checkpoint_is_loaded_only_for_matching_input_and_existing_artifact(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            artifact = root / "scene.mp4"
            artifact.write_bytes(b"video")
            checkpoint = root / "scene.json"
            render_pipeline._write_checkpoint(checkpoint, {
                "fingerprint": "same",
                "outputPath": str(artifact),
            })

            self.assertIsNotNone(render_pipeline._read_checkpoint(checkpoint, "same", "outputPath"))
            self.assertIsNone(render_pipeline._read_checkpoint(checkpoint, "different", "outputPath"))
            artifact.unlink()
            self.assertIsNone(render_pipeline._read_checkpoint(checkpoint, "same", "outputPath"))

    def test_fingerprint_is_stable_across_dictionary_order(self) -> None:
        self.assertEqual(
            render_pipeline._checkpoint_fingerprint({"scene": 1, "line": "hello"}),
            render_pipeline._checkpoint_fingerprint({"line": "hello", "scene": 1}),
        )

    def test_completed_render_checkpoint_returns_without_rebuilding_scenes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan = {"scenes": [{"line": "hello"}]}
            work_dir = root / "render_job-one"
            work_dir.mkdir()
            output = work_dir / "mvp_video.mp4"
            output.write_bytes(b"finished")
            fingerprint = render_pipeline._checkpoint_fingerprint({
                "plan": plan,
                "backgroundIndex": 0,
                "assets": [],
                "adBrief": None,
                "sceneMedia": [],
                "ttsSettings": {},
                "subtitleTemplateId": "signal-yellow",
                "subtitlePosition": "center",
                "referenceAudioMode": "paced",
                "characterId": "peter",
                "soundEffectsEnabled": True,
            })
            expected = {"renderId": "render_job-one", "outputPath": str(output)}
            render_pipeline._write_checkpoint(work_dir / "render_result_checkpoint.json", {
                "fingerprint": fingerprint,
                "outputPath": str(output),
                "result": expected,
            })

            with (
                mock.patch.object(render_pipeline, "RENDERS_DIR", root),
                mock.patch.object(render_pipeline, "PLANS_DIR", root / "plans"),
                mock.patch.object(render_pipeline, "build_audio_plan", return_value={"scenes": [], "duration": 0}),
                mock.patch.object(render_pipeline, "build_media_plan", return_value={"sceneMedia": []}),
                mock.patch.object(render_pipeline, "_render_scene_voice") as render_voice,
            ):
                result = render_pipeline.render_mvp_video(plan, resume_key="job-one")

            self.assertEqual(result, expected)
            render_voice.assert_not_called()


if __name__ == "__main__":
    unittest.main()
