from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import config  # noqa: E402


class WorkerPathTests(unittest.TestCase):
    def test_worker_paths_resolve_inside_combined_repo(self) -> None:
        self.assertEqual(config.ROOT_DIR, WORKER_ROOT)
        self.assertEqual(config.VENDOR_DIR, config.REPO_ROOT / "vendor")
        self.assertTrue(config.VENDOR_DIR.exists())
        self.assertEqual(config.RUNTIME_DIR, config.ROOT_DIR / ".runtime")
        self.assertEqual(config.ENV_FILE, config.REPO_ROOT / ".env.local")

    def test_pipeline_entrypoints_point_at_vendored_sources(self) -> None:
        self.assertTrue(config.RUN_CASE_ONLY.exists())
        self.assertTrue(config.BURN_SUBTITLES.exists())
        self.assertTrue(config.PROVEN_ROUTE_ROOT.exists())

    def test_minecraft_background_defaults_are_local_media_files(self) -> None:
        names = [path.name for path in config.MINECRAFT_BACKGROUNDS]
        self.assertEqual(names, ["85.mp4", "100.mp4", "14.mp4", "104.mp4"])
        for path in config.MINECRAFT_BACKGROUNDS:
            self.assertEqual(path.parent, config.VENDOR_DIR / "media" / "backgrounds")


if __name__ == "__main__":
    unittest.main()
