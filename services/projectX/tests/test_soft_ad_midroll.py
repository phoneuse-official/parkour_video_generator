from __future__ import annotations

import sys
import types
import unittest
from unittest import mock

sys.modules.setdefault("cv2", types.ModuleType("cv2"))

from app import reference_video


def reference_scene(line: str, start: float, end: float) -> dict:
    return {
        "speaker": "Peter",
        "purpose": "reference beat",
        "line": line,
        "visual": "Reuse source.",
        "start": start,
        "end": end,
        "duration": end - start,
        "sourceSegments": [
            {
                "start": start,
                "end": end,
                "duration": end - start,
                "text": line,
            }
        ],
    }


class SoftAdMidrollTests(unittest.TestCase):
    def test_selects_semantic_midroll_boundary(self) -> None:
        scenes = [
            reference_scene("Here is the setup.", 0, 4),
            reference_scene("The phone is already slow.", 4, 8),
            reference_scene("Wait, what do I do now?", 8, 12),
            reference_scene("Then the story keeps going.", 12, 16),
            reference_scene("The payoff lands here.", 16, 20),
            reference_scene("Final wrap.", 20, 24),
        ]

        _next_scenes, insertion_index, _context, meta = reference_video._select_soft_ad_midroll_insert(scenes)

        self.assertEqual(insertion_index, 3)
        self.assertEqual(meta["strategy"], "semantic-midroll-boundary")

    def test_hard_inserts_near_middle_when_no_semantic_boundary_matches(self) -> None:
        scenes = [
            reference_scene("Scene one.", 0, 4),
            reference_scene("Scene two.", 4, 8),
            reference_scene("Scene three.", 8, 12),
            reference_scene("Scene four.", 12, 16),
            reference_scene("Scene five.", 16, 20),
            reference_scene("Scene six.", 20, 24),
        ]

        _next_scenes, insertion_index, _context, meta = reference_video._select_soft_ad_midroll_insert(scenes)

        self.assertEqual(insertion_index, 3)
        self.assertEqual(meta["strategy"], "fixed-midroll-boundary")

    def test_splits_single_long_reference_scene_for_midroll(self) -> None:
        scene = reference_scene("A long source beat that should be split.", 0, 12)
        scene["sourceSegments"] = [
            {"start": 0, "end": 3, "duration": 3, "text": "First part."},
            {"start": 3, "end": 6, "duration": 3, "text": "Second part."},
            {"start": 6, "end": 9, "duration": 3, "text": "Third part."},
            {"start": 9, "end": 12, "duration": 3, "text": "Fourth part."},
        ]

        next_scenes, insertion_index, _context, meta = reference_video._select_soft_ad_midroll_insert([scene])

        self.assertEqual(insertion_index, 1)
        self.assertEqual(meta["strategy"], "split-long-reference-scene")
        self.assertEqual(len(next_scenes), 2)
        self.assertLessEqual(next_scenes[0]["end"], next_scenes[1]["start"])
        self.assertNotEqual(next_scenes[0]["sourceSegments"], next_scenes[1]["sourceSegments"])

    def test_build_soft_ad_inserts_ad_scenes_before_remaining_reference_scenes(self) -> None:
        scenes = [
            reference_scene("Here is the setup.", 0, 4),
            reference_scene("The phone is already slow.", 4, 8),
            reference_scene("Wait, what do I do now?", 8, 12),
            reference_scene("Then the story keeps going.", 12, 16),
            reference_scene("The payoff lands here.", 16, 20),
            reference_scene("Final wrap.", 20, 24),
        ]
        ad_brief = {
            "productName": "Zhuanzhuan",
            "productSummary": "A resale app for old phones.",
            "productUrl": "",
            "targetAudience": "mobile users",
            "ctaText": "Open Zhuanzhuan and check the offer.",
        }

        with (
            mock.patch.object(reference_video, "_product_site_context", return_value=""),
            mock.patch.object(reference_video, "chat_completion", side_effect=reference_video.ComflyError("offline")),
        ):
            next_scenes, bridge = reference_video._build_soft_ad_tail(scenes, ad_brief, "comedy")

        ad_indexes = [index for index, scene in enumerate(next_scenes) if scene.get("softAdInsertion")]
        self.assertTrue(ad_indexes)
        self.assertEqual(bridge["strategy"], "midroll-soft-ad")
        self.assertGreater(ad_indexes[0], 0)
        self.assertTrue(any(scene.get("sourceSegments") for scene in next_scenes[ad_indexes[-1] + 1:]))
        self.assertTrue(all(not next_scenes[index].get("sourceSegments") for index in ad_indexes))

    def test_build_soft_ad_splits_single_long_scene_before_insert(self) -> None:
        scene = reference_scene("A long source beat that should be split.", 0, 12)
        scene["sourceSegments"] = [
            {"start": 0, "end": 3, "duration": 3, "text": "First part."},
            {"start": 3, "end": 6, "duration": 3, "text": "Second part."},
            {"start": 6, "end": 9, "duration": 3, "text": "Third part."},
            {"start": 9, "end": 12, "duration": 3, "text": "Fourth part."},
        ]
        ad_brief = {
            "productName": "Zhuanzhuan",
            "productSummary": "A resale app for old phones.",
            "productUrl": "",
            "targetAudience": "mobile users",
            "ctaText": "Open Zhuanzhuan and check the offer.",
        }

        with (
            mock.patch.object(reference_video, "_product_site_context", return_value=""),
            mock.patch.object(reference_video, "chat_completion", side_effect=reference_video.ComflyError("offline")),
        ):
            next_scenes, bridge = reference_video._build_soft_ad_tail([scene], ad_brief, "comedy")

        ad_indexes = [index for index, item in enumerate(next_scenes) if item.get("softAdInsertion")]
        self.assertTrue(ad_indexes)
        self.assertEqual(bridge["insertion"]["strategy"], "split-long-reference-scene")
        self.assertEqual(next_scenes[0].get("softAdSplitPart"), "before")
        self.assertEqual(next_scenes[ad_indexes[-1] + 1].get("softAdSplitPart"), "after")
        self.assertTrue(next_scenes[0].get("sourceSegments"))
        self.assertTrue(next_scenes[ad_indexes[-1] + 1].get("sourceSegments"))


if __name__ == "__main__":
    unittest.main()
