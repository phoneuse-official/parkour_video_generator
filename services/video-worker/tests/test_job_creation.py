from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.main import JobCreateRequest, _queue_job_payload  # noqa: E402


class JobCreationTests(unittest.TestCase):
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
            ["bottom", "center", "bottom", "center"],
        )
        self.assertEqual(
            [item["video_style_id"] for item in payloads],
            ["educational", "comedy", "educational", "comedy"],
        )
        self.assertIn("visual mix 2", payloads[1]["output_label"])


if __name__ == "__main__":
    unittest.main()
