from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from app import pipeline
from app.green_screen_qa import GreenQaReport
from app.local_source_admission import (
    SAFE_PANEL_BOTTOM_RATIO,
    _track_candidates,
)


def detection(timestamp: float, box: tuple[int, int, int, int]) -> dict[str, object]:
    return {
        "t": timestamp,
        "box": box,
        "staticRatio": 0.9,
        "edgeDensity": 0.08,
        "insideMotion": 1.0,
        "outsideMotion": 20.0,
    }


class LocalSourceAdmissionTests(unittest.TestCase):
    def test_tracking_requires_three_consecutive_observations(self) -> None:
        rows = [
            detection(1.0, (20, 10, 300, 240)),
            detection(1.5, (20, 10, 300, 240)),
        ]

        self.assertEqual(
            _track_candidates(rows, width=360, height=640, content_end_sec=10.0),
            [],
        )

    def test_tracking_clamps_card_above_dialogue_caption_band(self) -> None:
        rows = [
            detection(1.0, (20, 10, 300, 240)),
            detection(1.5, (22, 8, 296, 245)),
            detection(2.0, (20, 10, 300, 240)),
        ]

        segments = _track_candidates(
            rows,
            width=360,
            height=640,
            content_end_sec=10.0,
        )

        self.assertEqual(len(segments), 1)
        region = segments[0]["regionsKeyframes"][0]["regionsNorm"][0]
        self.assertLessEqual(region["y"] + region["h"], SAFE_PANEL_BOTTOM_RATIO)
        self.assertEqual(segments[0]["excludedTemplateLayers"][1], "dialogue subtitle band")

    def test_master_preflight_uses_local_proof_without_provider_call(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"exact-source")
            local_report = {
                "admissible": True,
                "sourceSha256": pipeline._sha256_file(source),
                "sourceBytes": source.stat().st_size,
                "contentEndSec": 20.0,
                "reviewMethod": "deterministic_static_panel_v1",
            }
            with (
                mock.patch.object(
                    pipeline,
                    "_source_admission_video_duration",
                    return_value=20.0,
                ),
                mock.patch.object(
                    pipeline,
                    "_hard_ad_start_for_visual_qa",
                    return_value=None,
                ),
                mock.patch.object(
                    pipeline,
                    "load_verified_broll_geometry_memory",
                    return_value=None,
                ),
                mock.patch.object(
                    pipeline,
                    "adaptive_geometry_extract_enabled",
                    return_value=True,
                ),
                mock.patch.object(
                    pipeline,
                    "detect_local_source_admission",
                    return_value=local_report,
                ),
                mock.patch.object(
                    pipeline,
                    "source_admissibility_report_is_valid",
                    return_value=True,
                ),
                mock.patch.object(pipeline, "update_job"),
                mock.patch.object(pipeline, "run_process") as provider_review,
            ):
                selected = pipeline.ensure_remix_source_admissible(
                    "job_local",
                    {"id": "job_local"},
                    source,
                    root,
                )

            self.assertEqual(selected, source)
            provider_review.assert_not_called()
            persisted = json.loads(
                (root / "source_admissibility" / "source_admissibility.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(persisted["reviewMethod"], "deterministic_static_panel_v1")

    def test_intrinsic_panel_text_is_advisory_only_for_local_static_proof(self) -> None:
        report = GreenQaReport(
            ok=False,
            note="green-qa: 1 middle-subtitle span(s)",
            middle_subtitle_spans=[{"start": 1.0, "end": 2.0, "hits": 2}],
        )

        self.assertTrue(
            pipeline._local_static_panel_green_qa_is_safe(
                {"reviewMethod": "deterministic_static_panel_v1"},
                report,
            )
        )
        self.assertFalse(
            pipeline._local_static_panel_green_qa_is_safe(
                {"reviewMethod": "provider"},
                report,
            )
        )
        report.leak_spans = [{"start": 1.0, "end": 2.0}]
        self.assertFalse(
            pipeline._local_static_panel_green_qa_is_safe(
                {"reviewMethod": "deterministic_static_panel_v1"},
                report,
            )
        )


if __name__ == "__main__":
    unittest.main()
