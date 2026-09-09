from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import video_case_loop  # noqa: E402
from app.extraction_policy import preserve_policy_block  # noqa: E402


class FakeCapture:
    def __init__(self) -> None:
        self.released = False

    def isOpened(self) -> bool:
        return True

    def get(self, prop: int) -> float:
        values = {
            video_case_loop.cv2.CAP_PROP_FPS: 29.947297,
            video_case_loop.cv2.CAP_PROP_FRAME_COUNT: 1142.0,
            video_case_loop.cv2.CAP_PROP_FRAME_WIDTH: 720.0,
            video_case_loop.cv2.CAP_PROP_FRAME_HEIGHT: 1280.0,
        }
        return values.get(prop, 0.0)

    def release(self) -> None:
        self.released = True


class VideoCaseLoopMediaTests(unittest.TestCase):
    def test_action_boundary_accepts_same_frame_millisecond_rounding(self) -> None:
        region = {"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.7, "h": 0.3}
        green_then_keep = [
            {"time_sec": 61.933, "action": "full_green", "regions_norm": []},
            {"time_sec": 61.967, "action": "keep_regions", "regions_norm": [region]},
        ]

        action, regions = video_case_loop.resolve_action_at(
            green_then_keep,
            1859 / 30.0,
        )

        self.assertEqual(action, "keep_regions")
        self.assertEqual(regions, [region])

    def test_action_boundary_does_not_switch_a_genuinely_earlier_frame(self) -> None:
        region = {"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.7, "h": 0.3}
        green_then_keep = [
            {"time_sec": 61.933, "action": "full_green", "regions_norm": []},
            {"time_sec": 61.967, "action": "keep_regions", "regions_norm": [region]},
        ]

        action, regions = video_case_loop.resolve_action_at(
            green_then_keep,
            61.966,
        )

        self.assertEqual(action, "full_green")
        self.assertEqual(regions, [])

    def test_noninterpolatable_region_change_waits_for_right_keyframe(self) -> None:
        left_region = {"shape": "rect", "x": 0.05, "y": 0.1, "w": 0.2, "h": 0.2}
        right_region = {"shape": "rect", "x": 0.72, "y": 0.65, "w": 0.2, "h": 0.2}
        rows = [
            {"time_sec": 0.0, "action": "keep_regions", "regions_norm": [left_region]},
            {"time_sec": 10.0, "action": "keep_regions", "regions_norm": [right_region]},
        ]

        action_after_midpoint, regions_after_midpoint = video_case_loop.resolve_action_at(rows, 7.5)
        action_before_boundary, regions_before_boundary = video_case_loop.resolve_action_at(rows, 9.999)
        action_at_boundary, regions_at_boundary = video_case_loop.resolve_action_at(rows, 10.0)

        self.assertEqual((action_after_midpoint, regions_after_midpoint), ("keep_regions", [left_region]))
        self.assertEqual((action_before_boundary, regions_before_boundary), ("keep_regions", [left_region]))
        self.assertEqual((action_at_boundary, regions_at_boundary), ("keep_regions", [right_region]))

    def test_normalize_region_preserves_compositor_metadata(self) -> None:
        normalized = video_case_loop.normalize_region(
            {
                "shape": "rect",
                "x": 0.1,
                "y": 0.2,
                "w": 0.3,
                "h": 0.4,
                "presentation": "source_card",
                "mask_ref": "subject",
                "mask_required": True,
                "safe_fallback_id": "fallback-1",
            },
            720,
            1280,
        )

        self.assertIsNotNone(normalized)
        assert normalized is not None
        self.assertEqual(normalized["presentation"], "source_card")
        self.assertEqual(normalized["mask_ref"], "subject")
        self.assertTrue(normalized["mask_required"])
        self.assertEqual(normalized["safe_fallback_id"], "fallback-1")

    def test_video_duration_prefers_ffprobe_stream_duration(self) -> None:
        payload = {
            "streams": [
                {
                    "codec_type": "video",
                    "width": 720,
                    "height": 1280,
                    "duration": "35.321029",
                    "avg_frame_rate": "17541120/585733",
                }
            ],
            "format": {"duration": "35.321029"},
        }

        with mock.patch.object(video_case_loop.cv2, "VideoCapture", return_value=FakeCapture()), mock.patch(
            "subprocess.run",
            return_value=SimpleNamespace(stdout=json.dumps(payload)),
        ):
            duration, width, height, fps = video_case_loop.video_duration(Path("source.mp4"))

        self.assertAlmostEqual(duration, 35.321029, places=6)
        self.assertEqual(width, 720)
        self.assertEqual(height, 1280)
        self.assertAlmostEqual(fps, 29.947297, places=5)

    def test_sample_times_stay_inside_decodable_tail_padding(self) -> None:
        times = video_case_loop.sample_times(35.321029, 4.0)

        self.assertNotIn(36.0, times)
        self.assertEqual(times[-1], 35.201)
        self.assertTrue(all(time <= 35.321029 - video_case_loop.SAFE_FRAME_END_PADDING_SEC for time in times))

    def test_extract_frame_image_retries_near_eof_at_safe_time(self) -> None:
        calls: list[list[str]] = []

        def fake_run_process(args: list[str]) -> str:
            calls.append(args)
            if len(calls) == 1:
                raise RuntimeError("Nothing was written into output file")
            Path(args[-1]).write_bytes(b"jpg")
            return ""

        with tempfile.TemporaryDirectory() as tmp_dir:
            output = Path(tmp_dir) / "frame.jpg"
            with mock.patch.object(video_case_loop, "run_process", side_effect=fake_run_process), mock.patch.object(
                video_case_loop,
                "video_duration",
                return_value=(35.321029, 720, 1280, 29.947297),
            ):
                video_case_loop.extract_frame_image(Path("source.mp4"), output, 36.0)

        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0][calls[0].index("-ss") + 1], "36.000")
        self.assertEqual(calls[1][calls[1].index("-ss") + 1], "35.201")

    def test_bottom_template_candidate_is_preserved_without_active_negative_track(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18}

        kept = video_case_loop.prune_template_regions([region], target_time=4.0)

        self.assertEqual(kept, [region])

    def test_bottom_template_candidate_is_preserved_when_negative_track_does_not_overlap(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18}
        subtitle_tracks = [
            {
                "start": 3.0,
                "end": 5.0,
                "confidence": 100,
                "band_norm": {"x": 0.1, "y": 0.8, "w": 0.3, "h": 0.1},
            }
        ]

        kept = video_case_loop.prune_template_regions(
            [region],
            target_time=4.0,
            subtitle_tracks=subtitle_tracks,
        )

        self.assertEqual(kept, [region])

    def test_bottom_template_candidate_is_preserved_when_overlapping_track_is_inactive(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18}
        subtitle_tracks = [
            {
                "start": 5.0,
                "end": 6.0,
                "confidence": 100,
                "band_norm": {"x": 0.65, "y": 0.8, "w": 0.3, "h": 0.1},
            }
        ]

        kept = video_case_loop.prune_template_regions(
            [region],
            target_time=4.0,
            subtitle_tracks=subtitle_tracks,
        )

        self.assertEqual(kept, [region])

    def test_bottom_template_candidate_is_preserved_for_low_confidence_overlap(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18}
        subtitle_tracks = [
            {
                "start": 3.0,
                "end": 5.0,
                "confidence": 0,
                "band_norm": {"x": 0.65, "y": 0.8, "w": 0.3, "h": 0.1},
            }
        ]

        kept = video_case_loop.prune_template_regions(
            [region],
            target_time=4.0,
            subtitle_tracks=subtitle_tracks,
        )

        self.assertEqual(kept, [region])

    def test_bottom_template_candidate_is_preserved_for_malformed_profile_geometry(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18}
        subtitle_tracks = [
            {
                "start": 3.0,
                "end": 5.0,
                "confidence": 100,
                "band_norm": {"x": "invalid", "y": 0.8, "w": 0.3, "h": 0.1},
            }
        ]

        kept = video_case_loop.prune_template_regions(
            [region],
            target_time=4.0,
            subtitle_tracks=subtitle_tracks,
        )

        self.assertEqual(kept, [region])

    def test_bottom_template_candidate_is_pruned_for_active_overlapping_subtitle_track(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18}
        events: list[dict[str, object]] = []
        subtitle_tracks = [
            {
                "start": 3.0,
                "end": 5.0,
                "confidence": 100,
                "band_norm": {"x": 0.65, "y": 0.8, "w": 0.3, "h": 0.1},
            }
        ]

        kept = video_case_loop.prune_template_regions(
            [region],
            target_time=4.0,
            subtitle_tracks=subtitle_tracks,
            events=events,
        )

        self.assertEqual(kept, [])
        self.assertEqual(events[0]["rule"], "negative_profile_template_region")
        self.assertEqual(events[0]["sources"], ["subtitle"])

    def test_bottom_template_candidate_is_pruned_for_active_overlapping_character_track(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.72, "w": 0.22, "h": 0.18}
        character_tracks = [
            {
                "start": 3.0,
                "end": 5.0,
                "confidence": 100,
                "regions_norm": [{"shape": "rect", "x": 0.75, "y": 0.75, "w": 0.2, "h": 0.2}],
            }
        ]

        kept = video_case_loop.prune_template_regions(
            [region],
            target_time=4.0,
            character_tracks=character_tracks,
        )

        self.assertEqual(kept, [])

    def test_non_bottom_center_candidate_is_preserved_without_layer_proof(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.55, "w": 0.22, "h": 0.18}

        kept = video_case_loop.prune_template_regions([region], target_time=4.0)

        self.assertEqual(kept, [region])

    def test_non_bottom_center_candidate_is_pruned_with_recurring_layer_proof(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.55, "w": 0.22, "h": 0.18}
        character_tracks = [
            {
                "start": 3.0,
                "end": 5.0,
                "confidence": 100,
                "regions_norm": [{"shape": "rect", "x": 0.68, "y": 0.53, "w": 0.25, "h": 0.22}],
            }
        ]

        kept = video_case_loop.prune_template_regions(
            [region],
            target_time=4.0,
            character_tracks=character_tracks,
        )

        self.assertEqual(kept, [])

    def test_near_fullframe_generic_gameplay_notes_do_not_erase_source(self) -> None:
        row = {
            "action": "keep_regions",
            "regions_norm": [{"shape": "rect", "x": 0.01, "y": 0.02, "w": 0.97, "h": 0.94}],
            "bbox_norm": {"x": 0.01, "y": 0.02, "w": 0.97, "h": 0.94},
            "notes": "full frame gameplay background with Pikachu and Caterpie labels",
        }

        guarded = video_case_loop.apply_near_fullframe_guardrail(row, Path("unused.jpg"))

        self.assertEqual(guarded["action"], "keep_regions")
        self.assertEqual(guarded["regions_norm"], row["regions_norm"])
        self.assertIn("near-fullframe-source-candidate-awaiting-qa", guarded["notes"])

    def test_near_fullframe_structured_provenance_still_waits_for_independent_qa(self) -> None:
        row = {
            "action": "keep_regions",
            "regions_norm": [{"shape": "rect", "x": 0.01, "y": 0.02, "w": 0.97, "h": 0.94}],
            "bbox_norm": {"x": 0.01, "y": 0.02, "w": 0.97, "h": 0.94},
            "notes": "cross-frame review",
            "layer_membership": "outer_template",
            "template_provenance": {
                "proven": True,
                "evidence_type": "cross_frame_independent_motion",
                "evidence": "layer remains fixed while the source panel cuts independently",
            },
        }

        guarded = video_case_loop.apply_near_fullframe_guardrail(row, Path("unused.jpg"))

        self.assertEqual(guarded["action"], "keep_regions")
        self.assertEqual(guarded["regions_norm"], row["regions_norm"])
        self.assertEqual(guarded["bbox_norm"], row["bbox_norm"])
        self.assertIn(
            "near-fullframe-outer-template-candidate-awaiting-qa",
            guarded["notes"],
        )

    def test_near_fullframe_rejects_unstructured_or_unknown_provenance(self) -> None:
        row = {
            "action": "keep_regions",
            "regions_norm": [{"shape": "rect", "x": 0.01, "y": 0.02, "w": 0.97, "h": 0.94}],
            "bbox_norm": {"x": 0.01, "y": 0.02, "w": 0.97, "h": 0.94},
            "notes": "full frame background",
            "layer_membership": "outer_template",
            "template_provenance": {
                "proven": "true",
                "evidence_type": "single_frame_category_guess",
                "evidence": "looks like gameplay",
            },
        }

        guarded = video_case_loop.apply_near_fullframe_guardrail(row, Path("unused.jpg"))

        self.assertEqual(guarded["action"], "keep_regions")

    def test_plan_normalization_preserves_auditable_layer_provenance(self) -> None:
        payload = {
            "action": "keep_regions",
            "confidence": 91,
            "regions_norm": [{"shape": "rect", "x": 0.01, "y": 0.02, "w": 0.97, "h": 0.94}],
            "layer_membership": "outer-recurring-template",
            "template_provenance": {
                "proven": True,
                "evidence_type": "registered-template-asset",
                "asset_id": "template/gameplay/v3",
            },
            "reason": "registered template match",
        }

        normalized = video_case_loop.normalize_plan_row(4.0, payload, 720, 1280)

        self.assertEqual(normalized["layer_membership"], "outer_template")
        self.assertEqual(
            normalized["template_provenance"],
            {
                "proven": True,
                "evidence_type": "registered_template_asset",
                "evidence": "template/gameplay/v3",
            },
        )

    def test_audit_correction_normalizes_corrected_provenance_fields(self) -> None:
        payload = {
            "needs_change": True,
            "corrected_action": "keep_regions",
            "corrected_regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
            "corrected_layer_membership": "source_intrinsic",
            "corrected_template_provenance": {
                "proven": False,
                "evidence_type": "none",
                "evidence": "",
            },
            "score": 93,
            "reason": "Pokemon labels belong to the source footage",
        }

        normalized = video_case_loop.normalize_plan_row(4.0, payload, 720, 1280)

        self.assertEqual(normalized["layer_membership"], "source_intrinsic")
        self.assertFalse(normalized["template_provenance"]["proven"])

    def test_preserve_policy_treats_category_as_non_provenance(self) -> None:
        policy = preserve_policy_block()

        self.assertIn("Appearance is never proof of layer membership", policy)
        self.assertIn("Pikachu", policy)
        self.assertIn("Caterpie", policy)
        self.assertIn("game HUD", policy)
        self.assertIn("independent temporal or structural evidence", policy)
        self.assertNotIn("those layers are template layer and must be cut", policy)

    def test_extract_prompts_require_provenance_and_preserve_ambiguity(self) -> None:
        video_prompt = str(video_case_loop.build_plan_prompt(4.0, 2.0, 6.0)[0]["text"])
        image_prompt = str(video_case_loop.build_image_only_plan_prompt(4.0, 2.0, 6.0)[0]["text"])
        audit_prompt = str(video_case_loop.build_audit_prompt(4.0)[0]["text"])

        for prompt in (video_prompt, image_prompt, audit_prompt):
            self.assertIn("template_provenance", prompt)
            self.assertIn("outer_template", prompt)
        self.assertIn("ambiguity alone is never a reason to erase it", video_prompt)
        self.assertIn("merely ambiguous, preserve it", image_prompt)
        self.assertNotIn("gameplay/template background layer is NEVER source material", audit_prompt)


if __name__ == "__main__":
    unittest.main()
