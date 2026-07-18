import unittest

from app.negative_profile import clamp_case_plan_with_negative_profile, normalized_negative_profile


def frame_plan(rect):
    return {
        "frame_size": [1080, 1920],
        "frames": [
            {
                "time_sec": 0.0,
                "action": "keep_regions",
                "regions_norm": [dict(rect)],
                "bbox_norm": {key: rect[key] for key in ("x", "y", "w", "h")},
                "notes": "source panel",
            },
            {"time_sec": 1.0, "action": "full_green", "regions_norm": [], "bbox_norm": None},
        ],
    }


class NegativeProfileClampTests(unittest.TestCase):
    def test_final_clamp_trims_keep_box_above_subtitle_band(self):
        rect = {"shape": "rect", "x": 0.1, "y": 0.05, "w": 0.8, "h": 0.8}
        profile = {
            "subtitle_tracks": [
                {
                    "start": 0.0,
                    "end": 1.0,
                    "confidence": 100,
                    "band_norm": {"x": 0.05, "y": 0.45, "w": 0.9, "h": 0.12},
                }
            ],
            "character_tracks": [],
        }

        updated, events, residuals, warnings = clamp_case_plan_with_negative_profile(frame_plan(rect), profile)

        self.assertEqual(len(events), 1)
        self.assertEqual(residuals, [])
        self.assertEqual(warnings, [])
        trimmed = updated["frames"][0]["regions_norm"][0]
        self.assertAlmostEqual(trimmed["h"], 0.392, places=3)
        self.assertIn("negative-profile-final-clamp", updated["frames"][0]["notes"])

    def test_final_clamp_turns_tiny_tail_into_full_green(self):
        rect = {"shape": "rect", "x": 0.1, "y": 0.4, "w": 0.8, "h": 0.4}
        profile = {
            "subtitle_tracks": [
                {
                    "start": 0.0,
                    "end": 1.0,
                    "confidence": 100,
                    "band_norm": {"x": 0.05, "y": 0.43, "w": 0.9, "h": 0.12},
                }
            ],
            "character_tracks": [],
        }

        updated, events, residuals, warnings = clamp_case_plan_with_negative_profile(frame_plan(rect), profile)

        self.assertEqual(len(events), 1)
        self.assertEqual(residuals, [])
        self.assertEqual(warnings, [])
        self.assertEqual(updated["frames"][0]["action"], "full_green")
        self.assertEqual(updated["frames"][0]["regions_norm"], [])
        self.assertIsNone(updated["frames"][0]["bbox_norm"])

    def test_mixed_unit_character_geometry_is_discarded(self):
        profile = {
            "subtitle_tracks": [],
            "character_tracks": [
                {
                    "start": 0.0,
                    "end": 1.0,
                    "confidence": 100,
                    "label": "peter",
                    "regions_norm": [{"shape": "rect", "x": 0.25, "y": 550, "w": 0.5, "h": 0.4}],
                }
            ],
        }

        cleaned, warnings = normalized_negative_profile(profile)

        self.assertEqual(cleaned["character_tracks"], [])
        self.assertEqual(len(warnings), 1)
        self.assertIn("mixed-unit", warnings[0]["warning"])

    def test_pixel_unit_character_geometry_is_normalized(self):
        profile = {
            "subtitle_tracks": [],
            "character_tracks": [
                {
                    "start": 0.0,
                    "end": 1.0,
                    "confidence": 100,
                    "label": "peter",
                    "regions_norm": [{"shape": "rect", "x": 270, "y": 960, "w": 540, "h": 480}],
                }
            ],
        }

        cleaned, warnings = normalized_negative_profile(profile, frame_width=1080, frame_height=1920)

        self.assertEqual(warnings, [])
        rect = cleaned["character_tracks"][0]["regions_norm"][0]
        self.assertAlmostEqual(rect["x"], 0.25)
        self.assertAlmostEqual(rect["y"], 0.5)
        self.assertAlmostEqual(rect["w"], 0.5)
        self.assertAlmostEqual(rect["h"], 0.25)

    def test_residual_overlap_is_reported_for_non_rect_keep(self):
        plan = {
            "frames": [
                {
                    "time_sec": 0.0,
                    "action": "keep_regions",
                    "regions_norm": [{"shape": "circle", "cx": 0.5, "cy": 0.5, "r": 0.2}],
                    "bbox_norm": None,
                },
                {"time_sec": 1.0, "action": "full_green", "regions_norm": [], "bbox_norm": None},
            ]
        }
        profile = {
            "subtitle_tracks": [
                {
                    "start": 0.0,
                    "end": 1.0,
                    "confidence": 100,
                    "band_norm": {"x": 0.2, "y": 0.45, "w": 0.6, "h": 0.1},
                }
            ],
            "character_tracks": [],
        }

        _updated, events, residuals, warnings = clamp_case_plan_with_negative_profile(plan, profile)

        self.assertEqual(events, [])
        self.assertEqual(warnings, [])
        self.assertEqual(len(residuals), 1)
        self.assertEqual(residuals[0]["type"], "subtitle")

    def test_residual_carries_keep_and_layer_geometry(self):
        plan = {
            "frames": [
                {
                    "time_sec": 0.0,
                    "action": "keep_regions",
                    "regions_norm": [{"shape": "circle", "cx": 0.5, "cy": 0.5, "r": 0.2}],
                    "bbox_norm": None,
                },
            ]
        }
        profile = {
            "subtitle_tracks": [
                {
                    "start": 0.0,
                    "end": 1.0,
                    "confidence": 100,
                    "band_norm": {"x": 0.2, "y": 0.45, "w": 0.6, "h": 0.1},
                }
            ],
            "character_tracks": [],
        }

        _updated, _events, residuals, _warnings = clamp_case_plan_with_negative_profile(plan, profile)

        self.assertEqual(len(residuals), 1)
        region = residuals[0]["region"]
        layer = residuals[0]["layerBox"]
        # keep circle (cx .5, cy .5, r .2) -> bounding rect .3-.7 both axes
        self.assertAlmostEqual(region["x"], 0.3, places=4)
        self.assertAlmostEqual(region["y"], 0.3, places=4)
        self.assertAlmostEqual(region["w"], 0.4, places=4)
        self.assertAlmostEqual(region["h"], 0.4, places=4)
        self.assertAlmostEqual(layer["x"], 0.2, places=4)
        self.assertAlmostEqual(layer["y"], 0.45, places=4)
        self.assertAlmostEqual(layer["w"], 0.6, places=4)
        self.assertAlmostEqual(layer["h"], 0.1, places=4)


if __name__ == "__main__":
    unittest.main()
