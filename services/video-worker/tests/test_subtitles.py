from __future__ import annotations

import importlib.util
import http.client
import json
import os
import sys
import tempfile
import unittest
from unittest import mock
from pathlib import Path

import numpy as np


REPO_ROOT = Path(__file__).resolve().parents[3]
WORKER_ROOT = REPO_ROOT / "services" / "video-worker"
BURN_SUBTITLES = REPO_ROOT / "vendor" / "subtitle-tools" / "burn_subtitles.py"
EXTRACT_SUBTITLES = REPO_ROOT / "vendor" / "subtitle-tools" / "extract_subtitles_with_gemini.py"
sys.path.insert(0, str(WORKER_ROOT))

spec = importlib.util.spec_from_file_location("burn_subtitles", BURN_SUBTITLES)
assert spec and spec.loader
burn_subtitles = importlib.util.module_from_spec(spec)
spec.loader.exec_module(burn_subtitles)

extract_spec = importlib.util.spec_from_file_location("extract_subtitles_with_gemini", EXTRACT_SUBTITLES)
assert extract_spec and extract_spec.loader
extract_subtitles = importlib.util.module_from_spec(extract_spec)
extract_spec.loader.exec_module(extract_subtitles)

from app import pipeline as worker_pipeline  # noqa: E402
from app.pipeline import gemini_subtitle_sampling_args, is_subtitle_provider_quota_error  # noqa: E402
from app.variant_visual_profile import (  # noqa: E402
    build_variant_visual_profile,
    profile_subtitle_position,
    profile_subtitle_template,
)


class _FakeResponse:
    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None

    def read(self) -> bytes:
        return json.dumps({"choices": [{"message": {"content": "{\"frames\": []}"}}]}).encode("utf-8")


class SubtitleParsingTests(unittest.TestCase):
    def test_karaoke_subtitle_renderer_dependency_is_available(self) -> None:
        self.assertIsNotNone(
            importlib.util.find_spec("PIL"),
            "karaoke subtitle templates require Pillow/PIL in the worker environment",
        )

    def test_frame_time_sec_prefers_pos_msec_with_non_monotonic_guard(self) -> None:
        class FakeCap:
            def __init__(self, values: list[float]) -> None:
                self._values = iter(values)

            def get(self, _prop: int) -> float:
                return next(self._values)

        fps = 25.0
        cap = FakeCap([0.0, 40.0, 0.0, 120.0])

        t0 = burn_subtitles.frame_time_sec(cap, 0, fps, -1.0)
        t1 = burn_subtitles.frame_time_sec(cap, 1, fps, t0)
        t2 = burn_subtitles.frame_time_sec(cap, 2, fps, t1)
        t3 = burn_subtitles.frame_time_sec(cap, 3, fps, t2)

        self.assertEqual(t0, 0.0)
        self.assertAlmostEqual(t1, 0.04)
        self.assertAlmostEqual(t2, t1 + 1.0 / fps)
        self.assertAlmostEqual(t3, 0.12)

    def test_json_segments_are_normalized_and_collapsed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            track_path = Path(tmp_dir) / "track.json"
            track_path.write_text(
                """
                {
                  "segments": [
                    {"start": -1, "end": 0.2, "text": "  Hello   world "},
                    {"start": 0.25, "end": 0.7, "text": "Hello world"}
                  ]
                }
                """,
                encoding="utf-8",
            )

            segments = burn_subtitles.load_segments(track_path)

        self.assertEqual(len(segments), 1)
        self.assertEqual(segments[0]["start"], 0.0)
        self.assertEqual(segments[0]["end"], 0.7)
        self.assertEqual(segments[0]["text"], "Hello world")

    def test_ass_segments_strip_tags_and_line_breaks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            track_path = Path(tmp_dir) / "track.ass"
            track_path.write_text(
                "\n".join(
                    [
                        "[Events]",
                        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
                        "Dialogue: 0,0:00:01.20,0:00:02.45,Default,,0,0,0,,{\\an8}Ship\\Nfast",
                    ]
                ),
                encoding="utf-8",
            )

            segments = burn_subtitles.load_segments(track_path)

        self.assertEqual(
            segments,
            [
                {
                    "start": 1.2,
                    "end": 2.45,
                    "text": "Ship fast",
                }
            ],
        )

    def test_subtitle_position_defaults_to_bottom_band(self) -> None:
        self.assertEqual(burn_subtitles.subtitle_y_ratio("center"), 0.30)
        self.assertEqual(burn_subtitles.subtitle_y_ratio("safe"), 0.48)
        self.assertEqual(burn_subtitles.subtitle_y_ratio("bottom"), 0.80)
        self.assertEqual(burn_subtitles.subtitle_y_ratio("unknown"), 0.80)
        self.assertEqual(burn_subtitles.subtitle_max_width_ratio("center"), 0.62)
        self.assertEqual(burn_subtitles.subtitle_max_width_ratio("safe"), 0.54)
        self.assertEqual(burn_subtitles.subtitle_max_width_ratio("bottom"), 0.38)

    def test_boxed_subtitle_template_draws_translucent_background(self) -> None:
        overlay = np.full((720, 1080, 3), 255, dtype=np.uint8)
        style = burn_subtitles.TEMPLATES["signal-yellow-boxed"]

        rendered = burn_subtitles.draw_background_boxes(
            overlay,
            ["TRADE NOW"],
            [(220, 48)],
            style,
            font_scale=1.0,
            thickness=2,
            line_height=64,
            baseline_y=300,
            offset_x=0,
        )

        inside_box_pixel = rendered[304, 540]
        outside_box_pixel = rendered[100, 100]
        self.assertTrue(np.all(inside_box_pixel < 255))
        self.assertTrue(np.array_equal(outside_box_pixel, np.array([255, 255, 255], dtype=np.uint8)))

    def test_variant_profile_rotates_subtitle_template_and_position(self) -> None:
        profile = build_variant_visual_profile(
            job_id="job-1",
            parent_job_id="parent-1",
            variant_index=2,
            subtitle_template_id="signal-yellow",
            subtitle_position="bottom",
        )

        self.assertEqual(profile_subtitle_template("signal-yellow", profile), "arc-blue-boxed")
        self.assertEqual(profile_subtitle_position("bottom", profile), "center")
        self.assertLess(profile["character_scale"], 0.88)
        self.assertLess(profile["peter_scale"], 1.0)

    def test_chat_completion_retries_remote_disconnect(self) -> None:
        attempts = {"count": 0}

        def flaky_urlopen(_request, timeout):
            attempts["count"] += 1
            if attempts["count"] == 1:
                raise http.client.RemoteDisconnected("closed")
            return _FakeResponse()

        with mock.patch.object(extract_subtitles.urllib.request, "urlopen", side_effect=flaky_urlopen):
            with mock.patch.object(extract_subtitles.time, "sleep"):
                raw = extract_subtitles.chat_completion([], "https://example.test", "secret", ["model-a"])

        self.assertEqual(raw, "{\"frames\": []}")
        self.assertEqual(attempts["count"], 2)

    def test_gemini_subtitle_fallback_uses_operator_sized_batches(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(
                gemini_subtitle_sampling_args(),
                ["--sample-every-sec", "0.5", "--batch-size", "20"],
            )

    def test_gemini_subtitle_fallback_bounds_env_overrides(self) -> None:
        with mock.patch.dict(
            os.environ,
            {
                "SUBTITLE_GEMINI_SAMPLE_EVERY_SEC": "0.01",
                "SUBTITLE_GEMINI_BATCH_SIZE": "999",
            },
            clear=True,
        ):
            self.assertEqual(
                gemini_subtitle_sampling_args(),
                ["--sample-every-sec", "0.12", "--batch-size", "64"],
            )

    def test_provider_quota_error_detection(self) -> None:
        self.assertTrue(
            is_subtitle_provider_quota_error(
                "HTTP 403 from Gemini provider: insufficient quota for this model"
            )
        )
        self.assertFalse(is_subtitle_provider_quota_error("ffmpeg failed because input file is missing"))

    def test_subtitle_quota_failure_degrades_to_no_track(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            row = {"original_path": str(work_dir / "source.mp4")}
            with mock.patch.object(
                worker_pipeline,
                "run_process",
                side_effect=[
                    RuntimeError("local ASR failed"),
                    RuntimeError("HTTP 403 from Gemini provider: insufficient quota"),
                ],
            ), mock.patch.object(worker_pipeline, "update_job") as update_job:
                result = worker_pipeline.ensure_subtitle_track("job-quota", row, work_dir)

            self.assertIsNone(result)
            self.assertFalse((work_dir / "subtitle_track.json").exists())
            self.assertTrue((work_dir / "subtitle_track.unavailable.json").exists())
            update_job.assert_called()

    def test_render_subtitles_returns_base_video_when_track_unavailable(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            base_video = work_dir / "base.mp4"
            base_video.write_bytes(b"not-a-real-video")
            row = {
                "original_path": str(work_dir / "source.mp4"),
                "subtitle_template_id": "signal-yellow",
                "subtitle_position": "bottom",
            }

            with mock.patch.object(worker_pipeline, "update_job"), mock.patch.object(
                worker_pipeline,
                "ensure_subtitle_track",
                return_value=None,
            ):
                result = worker_pipeline.render_subtitles("job-no-track", row, work_dir, base_video)

            self.assertEqual(result, base_video)

    def test_growth_center_subtitles_keep_upper_center_band(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            base_video = work_dir / "base.mp4"
            base_video.write_bytes(b"not-a-real-video")
            (work_dir / "subtitle_track.json").write_text(
                json.dumps({"segments": [{"start": 0.0, "end": 0.5, "text": "One toggle in"}]}),
                encoding="utf-8",
            )
            row = {
                "original_path": str(work_dir / "source.mp4"),
                "subtitle_template_id": "karaoke-solo-yellow-medium",
                "subtitle_position": "center",
                "project_mode": "growth",
            }

            with mock.patch.object(worker_pipeline, "update_job"), mock.patch.object(
                worker_pipeline,
                "run_process",
            ) as run_process:
                result = worker_pipeline.render_subtitles("job-center", row, work_dir, base_video)

            command = run_process.call_args.args[0]
            self.assertEqual(command[command.index("--position") + 1], "center")
            self.assertEqual(result, work_dir / "job-center_karaoke-solo-yellow-medium_subtitled.mp4")

    def test_soft_ad_center_subtitles_remain_centered(self) -> None:
        self.assertEqual(
            worker_pipeline.character_safe_subtitle_position({"project_mode": "ad"}, "center"),
            "center",
        )

    def test_growth_bottom_subtitles_move_to_character_safe_band(self) -> None:
        self.assertEqual(
            worker_pipeline.character_safe_subtitle_position({"project_mode": "growth"}, "bottom"),
            "safe",
        )
        self.assertEqual(
            worker_pipeline.character_safe_subtitle_position({"project_mode": "growth"}, "none"),
            "none",
        )

    def test_soft_ad_bottom_subtitles_keep_requested_band(self) -> None:
        self.assertEqual(
            worker_pipeline.character_safe_subtitle_position({"project_mode": "ad"}, "bottom"),
            "bottom",
        )

    def test_variant_render_subtitles_preserves_track_text_and_uses_profile_position(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            base_video = work_dir / "base.mp4"
            base_video.write_bytes(b"not-a-real-video")
            track_path = work_dir / "subtitle_track.json"
            track_path.write_text(
                json.dumps(
                    {
                        "segments": [
                            {"start": 0.0, "end": 0.5, "text": "COMMENT"},
                            {"start": 0.5, "end": 1.0, "text": "TRADE"},
                            {"start": 1.0, "end": 1.5, "text": "NOW"},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            row = {
                "original_path": str(work_dir / "source.mp4"),
                "subtitle_template_id": "signal-yellow",
                "subtitle_position": "bottom",
                "project_mode": "growth",
                "product_name": "RiskPilot",
                "product_summary": "AI stock app that explains downside risk.",
                "cta_text": "Comment trade to get it",
            }
            profile = build_variant_visual_profile(
                job_id="job-demo-v2",
                parent_job_id="job-demo",
                variant_index=2,
                subtitle_template_id="signal-yellow",
                subtitle_position="bottom",
            )

            with mock.patch.object(worker_pipeline, "update_job"), mock.patch.object(
                worker_pipeline,
                "run_process",
            ) as run_process:
                worker_pipeline.render_subtitles(
                    "job-demo-v2",
                    row,
                    work_dir,
                    base_video,
                    variant_profile=profile,
                )

            command = run_process.call_args.args[0]
            preserved = json.loads(track_path.read_text(encoding="utf-8"))

        self.assertEqual(command[command.index("--position") + 1], "center")
        self.assertEqual(command[command.index("--template") + 1], "studio-white")
        self.assertNotIn("script_variant", preserved)
        self.assertEqual([item["text"] for item in preserved["segments"]], ["COMMENT", "TRADE", "NOW"])


if __name__ == "__main__":
    unittest.main()
