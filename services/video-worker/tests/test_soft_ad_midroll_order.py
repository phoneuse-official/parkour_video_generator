from __future__ import annotations

import sys
import unittest
from pathlib import Path

WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import soft_ad_bridge  # noqa: E402


class SoftAdMidrollOrderTests(unittest.TestCase):
    def test_tts_optimization_preserves_midroll_ad_scene_order(self) -> None:
        plan = {
            "scenes": [
                {
                    "speaker": "Peter",
                    "line": "Original before.",
                    "start": 0,
                    "end": 3,
                    "duration": 3,
                    "sourceSegments": [{"start": 0, "end": 3, "text": "Original before."}],
                },
                {
                    "speaker": "Stewie",
                    "purpose": "natural bridge reaction",
                    "line": "Wait, what happens to the old phone?",
                    "duration": 2.8,
                    "sourceSegments": [],
                    "softAdInsertion": True,
                },
                {
                    "speaker": "Peter",
                    "line": "Original after.",
                    "start": 3,
                    "end": 6,
                    "duration": 3,
                    "sourceSegments": [{"start": 3, "end": 6, "text": "Original after."}],
                },
            ],
        }
        scene_media = [
            {"sceneIndex": 0, "assetId": "reference_a"},
            {"sceneIndex": 1, "assetId": "ad_asset"},
            {"sceneIndex": 2, "assetId": "reference_b"},
        ]

        next_plan, next_scene_media = soft_ad_bridge._optimize_soft_ad_tts_plan(plan, scene_media)

        lines = [scene["line"] for scene in next_plan["scenes"]]
        self.assertEqual(lines, ["Original before.", "Wait, what happens to the old phone?", "Original after."])
        self.assertEqual([item["assetId"] for item in next_scene_media], ["reference_a", "ad_asset", "reference_b"])
        self.assertEqual(next_plan["scenes"][1]["sourceSegments"], [])
        self.assertNotIn("start", next_plan["scenes"][1])
        self.assertNotIn("end", next_plan["scenes"][1])


if __name__ == "__main__":
    unittest.main()
