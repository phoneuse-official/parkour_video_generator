from __future__ import annotations

import os
import unittest
from unittest import mock

from app.neural_virality import _script_features, score_video_neural_virality


class NeuralViralityTests(unittest.TestCase):
    def test_disabled_scoring_does_not_require_video_file(self) -> None:
        with mock.patch.dict(os.environ, {"NEURAL_VIRALITY_ENABLED": "false"}):
            report = score_video_neural_virality(
                "/tmp/not-a-real-render.mp4",
                script="Wait, this hidden mistake just cost someone an interview.",
                write_report=False,
            )
        self.assertEqual(report["status"], "disabled")
        self.assertIsNone(report["score"])
        self.assertEqual(report["viralCandidate"], None)

    def test_script_features_reward_hook_and_reaction_tokens(self) -> None:
        strong = _script_features(
            "Stewie: Wait, this hidden interview mistake gets you rejected.\n"
            "Peter: The receipt is that one setting blocks the whole coding round.\n"
            "Stewie: Comment guide if you want the free checklist."
        )
        flat = _script_features(
            "Stewie: Today we will discuss interview preparation.\n"
            "Peter: There are several ways to improve over time."
        )
        self.assertGreater(strong["hookScore"], flat["hookScore"])
        self.assertGreater(strong["reactionScore"], flat["reactionScore"])


if __name__ == "__main__":
    unittest.main()
