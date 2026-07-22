from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from app import main, visual_director


class AutoSourceCheckpointTests(unittest.TestCase):
    def test_checkpoint_round_trip_requires_the_same_request(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir, mock.patch.object(main, "AUTO_SOURCE_JOBS_DIR", Path(tmp_dir)):
            request = {"topic": "one", "plan": {"scenes": [{"line": "hello"}]}}
            state = {"sceneDecisions": [{"sceneIndex": 0, "status": "approved"}]}
            main._write_auto_source_checkpoint("job-one", request, state)

            self.assertEqual(main._read_auto_source_checkpoint("job-one", request), state)
            self.assertIsNone(main._read_auto_source_checkpoint("job-one", {**request, "topic": "changed"}))

    def test_visual_director_skips_a_scene_restored_from_checkpoint(self) -> None:
        plan = {"scenes": [{"line": "hello", "speaker": "peter"}]}
        directive = {"sceneType": "concept", "strategy": "generated_ai_image", "query": "hello"}
        decision = {
            "sceneIndex": 0,
            "directive": directive,
            "status": "approved",
            "selectedAssetId": "asset-one",
            "selectedLabel": "image.png",
            "sourceUrl": "generated:ai_image",
        }
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                mock.patch.object(visual_director, "VISUAL_DIRECTOR_DIR", Path(tmp_dir)),
                mock.patch.object(visual_director, "_plan_directives") as planner,
                mock.patch.object(visual_director, "generate_ai_scene_image") as generate_image,
            ):
                result = visual_director.run_visual_director(
                    topic="hello",
                    plan=plan,
                    scene_engine_mode="pro",
                    resume_state={
                        "directives": [directive],
                        "sceneDecisions": [decision],
                        "importedAssets": [{"assetId": "asset-one", "filename": "image.png"}],
                    },
                )

        self.assertEqual(result["sceneDecisions"][0]["selectedAssetId"], "asset-one")
        planner.assert_not_called()
        generate_image.assert_not_called()


if __name__ == "__main__":
    unittest.main()
