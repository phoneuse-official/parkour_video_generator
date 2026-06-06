from __future__ import annotations

import unittest
from pathlib import Path

from app import config


class ProjectXConfigPathTests(unittest.TestCase):
    def test_codex_video_root_defaults_to_current_video_worker_service(self) -> None:
        repo_root = Path(__file__).resolve().parents[3]

        self.assertEqual(config.CODEX_VIDEO_ROOT, repo_root / "services" / "video-worker")


if __name__ == "__main__":
    unittest.main()
