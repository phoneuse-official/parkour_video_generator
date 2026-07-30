from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np


REPO_ROOT = Path(__file__).resolve().parents[3]
MINECRAFT_ROOT = REPO_ROOT / "vendor" / "Minecraft"
sys.path.insert(0, str(MINECRAFT_ROOT))

from source_mask_provider import (  # noqa: E402
    RequiredSourceMaskMissing,
    SourceMaskProvider,
)


class SourceMaskProviderTests(unittest.TestCase):
    def test_loads_relative_soft_mask_and_resizes_to_frame(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            masks = root / "masks"
            masks.mkdir()
            alpha = np.zeros((4, 6), dtype=np.uint8)
            alpha[:, :3] = 255
            self.assertTrue(cv2.imwrite(str(masks / "000000.png"), alpha))
            manifest = root / "source_mask_manifest.json"
            manifest.write_text(
                json.dumps(
                    {
                        "version": 1,
                        "tracks": [
                            {
                                "id": "subject",
                                "directory": "masks",
                                "filePattern": "{frame:06d}.png",
                                "required": True,
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )

            provider = SourceMaskProvider(manifest)
            loaded = provider.alpha_for("subject", 0, (8, 12), required=True)

            self.assertIsNotNone(loaded)
            assert loaded is not None
            self.assertEqual(loaded.shape, (8, 12))
            self.assertGreater(int(loaded[:, :5].mean()), int(loaded[:, 7:].mean()))

    def test_required_missing_frame_raises(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            masks = root / "masks"
            masks.mkdir()
            manifest = root / "source_mask_manifest.json"
            manifest.write_text(
                json.dumps(
                    {
                        "version": 1,
                        "tracks": [
                            {
                                "id": "subject",
                                "directory": "masks",
                                "required": True,
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )

            provider = SourceMaskProvider(manifest)

            with self.assertRaises(RequiredSourceMaskMissing):
                provider.alpha_for("subject", 0, (8, 12), required=True)


if __name__ == "__main__":
    unittest.main()
