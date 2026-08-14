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

    def test_non_bottom_center_template_candidate_keeps_existing_prune_behavior(self) -> None:
        region = {"shape": "rect", "x": 0.7, "y": 0.55, "w": 0.22, "h": 0.18}

        kept = video_case_loop.prune_template_regions([region], target_time=4.0)

        self.assertEqual(kept, [])


if __name__ == "__main__":
    unittest.main()
