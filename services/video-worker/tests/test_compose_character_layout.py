from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[3]
COMPOSE_SCRIPT = REPO_ROOT / "vendor" / "Minecraft" / "compose_case_only_with_minecraft.py"
sys.path.insert(0, str(COMPOSE_SCRIPT.parent))

spec = importlib.util.spec_from_file_location("compose_case_only_with_minecraft", COMPOSE_SCRIPT)
assert spec and spec.loader
compose = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = compose
spec.loader.exec_module(compose)


class ComposeCharacterLayoutTests(unittest.TestCase):
    def test_peter_layout_bottom_aligns_to_frame(self) -> None:
        for layout in ("normal", "swapped"):
            _x, y, _w, h = compose.peter_billboard_layout(
                (1920, 1080, 3),
                asset_aspect=0.72,
                layout=layout,
                scale_multiplier=0.84,
            )

            self.assertEqual(y + h, 1920)

    def test_peter_flips_only_when_placed_on_right_side(self) -> None:
        self.assertFalse(compose.should_flip_peter_on_right("peter", 80, 300, 1080))
        self.assertTrue(compose.should_flip_peter_on_right("peter", 700, 300, 1080))
        self.assertFalse(compose.should_flip_peter_on_right("stewie", 700, 300, 1080))


if __name__ == "__main__":
    unittest.main()
