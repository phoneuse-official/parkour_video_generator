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
    def test_final_clamp_deep_subtitle_overlap_keeps_panel_whole(self):
        # The band cuts ~51% into the panel: trimming would destroy content
        # (操作者: 面板整取). The rect must stay whole and surface as a
        # residual → passthrough window, NOT get clamped.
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

        self.assertEqual(events, [])
        self.assertEqual(len(residuals), 1)
        self.assertEqual(residuals[0]["type"], "subtitle")
        kept = updated["frames"][0]["regions_norm"][0]
        self.assertAlmostEqual(kept["h"], 0.8, places=4)

    def test_final_clamp_still_trims_subtitle_sliver(self):
        # Band only brushes the bottom 10% of the panel — a sliver trim is a
        # clean win and must still happen.
        rect = {"shape": "rect", "x": 0.1, "y": 0.05, "w": 0.8, "h": 0.8}
        profile = {
            "subtitle_tracks": [
                {
                    "start": 0.0,
                    "end": 1.0,
                    "confidence": 100,
                    "band_norm": {"x": 0.05, "y": 0.78, "w": 0.9, "h": 0.12},
                }
            ],
            "character_tracks": [],
        }

        updated, events, residuals, warnings = clamp_case_plan_with_negative_profile(frame_plan(rect), profile)

        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["action"], "clamp_bottom")
        self.assertEqual(residuals, [])
        self.assertEqual(warnings, [])
        trimmed = updated["frames"][0]["regions_norm"][0]
        self.assertAlmostEqual(trimmed["h"], 0.722, places=3)
        self.assertIn("negative-profile-final-clamp", updated["frames"][0]["notes"])

    def test_final_clamp_deep_character_overlap_still_drops(self):
        # Character layers (source mascots) never pass through: a deep
        # character overlap still trims, and a sub-minimum tail still drops
        # the region to full_green.
        rect = {"shape": "rect", "x": 0.1, "y": 0.4, "w": 0.8, "h": 0.4}
        profile = {
            "subtitle_tracks": [],
            "character_tracks": [
                {
                    "start": 0.0,
                    "end": 1.0,
                    "confidence": 100,
                    "regions_norm": [{"shape": "rect", "x": 0.05, "y": 0.43, "w": 0.9, "h": 0.12}],
                }
            ],
        }

        updated, events, residuals, warnings = clamp_case_plan_with_negative_profile(frame_plan(rect), profile)

        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["action"], "drop_region")
        self.assertEqual(residuals, [])
        self.assertEqual(warnings, [])
        self.assertEqual(updated["frames"][0]["action"], "full_green")
        self.assertEqual(updated["frames"][0]["regions_norm"], [])
        self.assertIsNone(updated["frames"][0]["bbox_norm"])

    def test_final_clamp_deep_subtitle_tail_becomes_residual_not_drop(self):
        # Same geometry as the character case but as a SUBTITLE band: the old
        # behavior dropped the region; the new policy keeps the panel whole
        # and reports a residual (passthrough window).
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

        self.assertEqual(events, [])
        self.assertEqual(len(residuals), 1)
        self.assertEqual(residuals[0]["type"], "subtitle")
        self.assertEqual(updated["frames"][0]["action"], "keep_regions")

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
