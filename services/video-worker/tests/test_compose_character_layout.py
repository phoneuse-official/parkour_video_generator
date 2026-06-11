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
    def test_peter_layout_bottom_aligns_to_tiktok_safe_band(self) -> None:
        for layout in ("normal", "swapped"):
            _x, y, _w, h = compose.peter_billboard_layout(
                (1920, 1080, 3),
                asset_aspect=0.72,
                layout=layout,
                scale_multiplier=0.84,
            )

            self.assertEqual(y + h, compose.character_safe_bottom_y(1920))

    def test_speaker_layout_bottom_aligns_to_tiktok_safe_band(self) -> None:
        for layout in ("normal", "swapped"):
            for speaker in ("peter", "stewie"):
                track = compose.speaker_layout_track(speaker, 0, 2, 1080, 1920, 2, layout)

                self.assertEqual(track.y + track.h, compose.character_safe_bottom_y(1920))

    def test_peter_flips_only_when_placed_on_right_side(self) -> None:
        self.assertFalse(compose.should_flip_peter_on_right("peter", 80, 300, 1080))
        self.assertTrue(compose.should_flip_peter_on_right("peter", 700, 300, 1080))
        self.assertFalse(compose.should_flip_peter_on_right("stewie", 700, 300, 1080))

    def test_source_destination_rect_applies_variant_offset_inside_frame(self) -> None:
        variation = compose.VisualVariation(source_scale=0.965, source_x_offset_px=24, source_y_offset_px=-14)

        x, y, w, h = compose.source_destination_rect(120, 300, 640, 540, 1080, 1920, variation)

        self.assertEqual(w, 618)
        self.assertEqual(h, 521)
        self.assertGreater(x, 120)
        self.assertLess(y, 300)
        self.assertGreaterEqual(x, 0)
        self.assertGreaterEqual(y, 0)
        self.assertLessEqual(x + w, 1080)
        self.assertLessEqual(y + h, 1920)

    def test_character_drift_offset_is_time_based_and_fades_in(self) -> None:
        variation = compose.VisualVariation(
            peter_drift_x_px=10,
            peter_drift_y_px=4,
            stewie_drift_x_px=-7,
            stewie_drift_y_px=6,
            character_drift_period_sec=4.0,
            character_drift_phase=0.0,
        )

        self.assertEqual(compose.character_drift_offset("peter", 1.0, 0.0, 0.0, variation), (0, 0))
        self.assertEqual(compose.character_drift_offset("peter", 1.0, 0.0, 1.0, variation)[0], 10)
        self.assertNotEqual(
            compose.character_drift_offset("peter", 1.0, 0.0, 1.0, variation),
            compose.character_drift_offset("stewie", 1.0, 0.0, 1.0, variation),
        )


if __name__ == "__main__":
    unittest.main()
