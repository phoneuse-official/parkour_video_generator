from __future__ import annotations

import unittest

from pydantic import ValidationError

from app.schemas import RenderRequest


class BoundarySchemaTests(unittest.TestCase):
    def test_render_plan_requires_at_least_one_scene(self) -> None:
        with self.assertRaises(ValidationError):
            RenderRequest(plan={"scenes": []})

    def test_scene_timeline_must_move_forward(self) -> None:
        with self.assertRaises(ValidationError):
            RenderRequest(plan={"scenes": [{"line": "hello", "start": 3.0, "end": 2.0}]})

    def test_scene_media_requires_a_bounded_integer_index(self) -> None:
        with self.assertRaises(ValidationError):
            RenderRequest(
                plan={"scenes": [{"line": "hello"}]},
                sceneMedia=[{"sceneIndex": "0", "assetId": "asset"}],
            )

    def test_valid_boundary_data_stays_dictionary_shaped_for_existing_core(self) -> None:
        request = RenderRequest(
            plan={"scenes": [{"line": "hello", "speaker": "peter", "duration": 2.0}]},
            assets=[{"id": "asset", "url": "/api/uploads/image.png", "custom": "kept"}],
            sceneMedia=[{"sceneIndex": 0, "assetId": "asset", "placement": "top-card"}],
        )
        self.assertEqual(request.plan["scenes"][0]["line"], "hello")
        self.assertEqual(request.assets[0]["custom"], "kept")


if __name__ == "__main__":
    unittest.main()
