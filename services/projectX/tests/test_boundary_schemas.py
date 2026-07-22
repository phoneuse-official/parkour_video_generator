from __future__ import annotations

import unittest

from pydantic import ValidationError

from app.schemas import RenderRequest


class BoundarySchemaTests(unittest.TestCase):
    def test_legacy_nullable_and_loose_values_remain_compatible(self) -> None:
        payload = {
            "scenes": [
                {"line": "", "speaker": None, "start": 3.0, "end": 3.0, "duration": 0},
                {"line": "long", "duration": 150},
            ],
            "nullableExtension": None,
        }
        request = RenderRequest(
            plan=payload,
            assets=[{"id": 123, "url": None}],
            sceneMedia=[{"assetId": 123}],
        )
        self.assertEqual(request.plan, payload)
        self.assertIsNone(request.plan["nullableExtension"])
        self.assertIsNone(request.plan["scenes"][0]["speaker"])
        self.assertEqual(request.assets[0]["id"], 123)
        self.assertNotIn("sceneIndex", request.sceneMedia[0])

    def test_empty_scene_list_remains_compatible(self) -> None:
        self.assertEqual(RenderRequest(plan={"scenes": []}).plan, {"scenes": []})

    def test_structurally_invalid_boundary_types_are_rejected(self) -> None:
        with self.assertRaises(ValidationError):
            RenderRequest(plan={"scenes": "not-a-list"})
        with self.assertRaises(ValidationError):
            RenderRequest(plan={"scenes": []}, assets=["not-an-object"])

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
