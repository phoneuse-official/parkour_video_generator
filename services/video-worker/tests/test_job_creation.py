from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.main import (  # noqa: E402
    BatchVariantsRequest,
    JobCreateRequest,
    _batch_variant_base_character_ids,
    _normalized_parent_title,
    _queue_job_payload,
    _renamed_job_title_for_parent,
    _variant_selected_character_ids,
)


class JobCreationTests(unittest.TestCase):
    def test_parent_rename_helpers_normalize_and_variant_titles(self) -> None:
        self.assertEqual(_normalized_parent_title("  New\nParent   Name  "), "New Parent Name")
        self.assertEqual(
            _renamed_job_title_for_parent(
                {"id": "parent", "title": "Old Parent", "parent_job_id": None, "variant_index": None},
                "New Parent Name",
                1,
            ),
            "New Parent Name",
        )
        self.assertEqual(
            _renamed_job_title_for_parent(
                {"id": "child", "title": "Old Parent · variant 7", "parent_job_id": "parent", "variant_index": 7},
                "New Parent Name",
                2,
            ),
            "New Parent Name · variant 7",
        )

    def test_initial_variant_payloads_get_distinct_titles_and_seeds(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="bottom",
            variantCount=4,
            projectMode="growth",
            videoStyleId="educational",
            scriptInputMode="remix",
        )
        source = {
            "id": "source_reel",
            "title": "Uploaded source",
            "sourceType": "upload",
            "sourceLabel": "Local file",
            "sourceRef": "/uploads/source.mp4",
            "previewUrl": "/api/uploads/source.mp4",
        }

        first = _queue_job_payload(source, request, variant_index=1, variant_count=4)
        second = _queue_job_payload(source, request, variant_index=2, variant_count=4)

        self.assertEqual(first["title"], "Uploaded source · variant 1")
        self.assertEqual(second["title"], "Uploaded source · variant 2")
        self.assertEqual(first["source_video_id"], "source_reel_v1")
        self.assertEqual(second["source_video_id"], "source_reel_v2")
        self.assertEqual(first["variant_index"], 1)
        self.assertEqual(second["variant_index"], 2)
        self.assertNotEqual(first["poster_seed"], second["poster_seed"])

    def test_balanced_variants_rotate_visual_settings(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="bottom",
            variantCount=4,
            variationStrategy="balanced",
            projectMode="growth",
            videoStyleId="educational",
            scriptInputMode="remix",
        )
        source = {
            "id": "source_reel",
            "title": "Uploaded source",
            "sourceType": "upload",
            "sourceLabel": "Local file",
            "sourceRef": "/uploads/source.mp4",
            "previewUrl": "/api/uploads/source.mp4",
        }

        payloads = [
            _queue_job_payload(source, request, variant_index=index, variant_count=4)
            for index in range(1, 5)
        ]

        self.assertEqual(
            [item["subtitle_position"] for item in payloads],
            ["bottom", "center", "center", "safe"],
        )
        self.assertEqual(
            [item["video_style_id"] for item in payloads],
            ["educational", "comedy", "educational", "comedy"],
        )
        self.assertEqual(
            [json.loads(item["selected_character_ids"])[0] for item in payloads],
            ["stewie_clean", "stewie_nano", "stewie_tux_shocked", "stewie_tux_excited"],
        )
        self.assertEqual(
            [json.loads(item["selected_character_ids"])[1] for item in payloads],
            ["peter_clean", "peter_clean", "peter_clean", "peter_clean"],
        )
        self.assertIn("visual mix 2", payloads[1]["output_label"])

    def test_variant_rotation_preserves_selected_peter(self) -> None:
        available = {
            "stewie_clean": {"id": "stewie_clean", "slot": "left"},
            "stewie_nano": {"id": "stewie_nano", "slot": "left"},
            "peter_clean": {"id": "peter_clean", "slot": "right"},
            "peter_kled": {"id": "peter_kled", "slot": "right"},
        }

        self.assertEqual(
            _variant_selected_character_ids(["stewie_clean", "peter_kled"], 2, available),
            ["stewie_nano", "peter_kled"],
        )

    def test_variant_rotation_preserves_uploaded_stewie(self) -> None:
        available = {
            "brand_left": {"id": "brand_left", "slot": "left", "uploaded": True},
            "stewie_clean": {"id": "stewie_clean", "slot": "left"},
            "stewie_nano": {"id": "stewie_nano", "slot": "left"},
            "peter_clean": {"id": "peter_clean", "slot": "right"},
        }

        self.assertEqual(
            _variant_selected_character_ids(["brand_left", "peter_clean"], 3, available),
            ["brand_left", "peter_clean"],
        )

    def test_same_settings_variants_still_get_visual_mix_label_and_pose_cycle(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="bottom",
            variantCount=2,
            variationStrategy="same-settings",
            projectMode="growth",
            videoStyleId="educational",
            scriptInputMode="remix",
        )
        source = {
            "id": "source_reel",
            "title": "Uploaded source",
            "sourceType": "upload",
            "sourceLabel": "Local file",
            "sourceRef": "/uploads/source.mp4",
            "previewUrl": "/api/uploads/source.mp4",
        }

        second = _queue_job_payload(source, request, variant_index=2, variant_count=2)

        self.assertIn("visual mix 2", second["output_label"])
        self.assertEqual(json.loads(second["selected_character_ids"])[0], "stewie_nano")
        self.assertEqual(second["subtitle_position"], "center")
        self.assertEqual(second["video_style_id"], "educational")

    def test_batch_variants_prefer_request_characters_when_valid(self) -> None:
        available = {
            "stewie_clean": {"id": "stewie_clean", "slot": "left"},
            "stewie_nano": {"id": "stewie_nano", "slot": "left"},
            "peter_clean": {"id": "peter_clean", "slot": "right"},
            "peter_kled": {"id": "peter_kled", "slot": "right"},
        }
        row = {"selected_character_ids": json.dumps(["stewie_nano", "peter_kled"])}
        request = BatchVariantsRequest(
            count=3,
            selectedCharacterIds=["stewie_clean", "peter_clean"],
        )

        self.assertEqual(
            _batch_variant_base_character_ids(row, request, available),
            ["stewie_clean", "peter_clean"],
        )

    def test_batch_variants_fall_back_to_parent_characters(self) -> None:
        available = {
            "stewie_clean": {"id": "stewie_clean", "slot": "left"},
            "stewie_nano": {"id": "stewie_nano", "slot": "left"},
            "peter_clean": {"id": "peter_clean", "slot": "right"},
            "peter_kled": {"id": "peter_kled", "slot": "right"},
        }
        row = {"selected_character_ids": json.dumps(["stewie_nano", "peter_kled"])}
        request = BatchVariantsRequest(count=3, selectedCharacterIds=[])

        self.assertEqual(
            _batch_variant_base_character_ids(row, request, available),
            ["stewie_nano", "peter_kled"],
        )


if __name__ == "__main__":
    unittest.main()
