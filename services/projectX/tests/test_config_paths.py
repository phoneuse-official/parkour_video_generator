from __future__ import annotations

import os
import subprocess
import sys
import unittest
from pathlib import Path

from app import config


class ProjectXConfigPathTests(unittest.TestCase):
    def test_blank_projectx_root_uses_the_installed_service_path(self) -> None:
        service_root = Path(__file__).resolve().parents[1]
        for configured_root in ("", "  "):
            with self.subTest(configured_root=configured_root):
                result = subprocess.check_output(
                    [sys.executable, "-c", "from app.config import ROOT_DIR; print(ROOT_DIR)"],
                    cwd=service_root,
                    env={**os.environ, "PROJECTX_ROOT_DIR": configured_root},
                    text=True,
                )
                self.assertEqual(Path(result.strip()), service_root)

    def test_codex_video_root_defaults_to_current_video_worker_service(self) -> None:
        repo_root = Path(__file__).resolve().parents[3]

        self.assertEqual(config.CODEX_VIDEO_ROOT, repo_root / "services" / "video-worker")


if __name__ == "__main__":
    unittest.main()
