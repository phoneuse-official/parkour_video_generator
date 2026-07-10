from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.hard_ads import (  # noqa: E402
    build_hard_ad_filter_complex,
    get_hard_ad,
    list_hard_ads,
    path_looks_like_hard_ad_source,
    row_has_preappended_hard_ad_source,
    should_preappend_hard_ad_to_source,
)


class HardAdVariantTests(unittest.TestCase):
    def test_inset_blur_filter_preserves_full_ad_foreground_and_audio_concat(self) -> None:
        filter_complex = build_hard_ad_filter_complex("0:a", "1:a", "inset_blur")

        self.assertIn("split=2", filter_complex)
        self.assertIn("scale=972:1728:force_original_aspect_ratio=decrease", filter_complex)
        self.assertIn("overlay=(W-w)/2:(H-h)/2", filter_complex)
        self.assertIn("[0:a]aformat=sample_rates=44100:channel_layouts=stereo,aresample=44100[a0]", filter_complex)
        self.assertIn("[1:a]aformat=sample_rates=44100:channel_layouts=stereo,aresample=44100[a1]", filter_complex)
        self.assertIn("[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]", filter_complex)

    def test_original_filter_does_not_apply_inset_or_blur(self) -> None:
        filter_complex = build_hard_ad_filter_complex("2:a", "3:a", "original")

        self.assertIn("scale=1080:1920:force_original_aspect_ratio=decrease", filter_complex)
        self.assertNotIn("gblur", filter_complex)
        self.assertNotIn("overlay=(W-w)/2:(H-h)/2", filter_complex)

    def test_growth_hard_ad_rows_preappend_to_source(self) -> None:
        self.assertTrue(should_preappend_hard_ad_to_source({"project_mode": "growth", "hard_ad_id": "ad_1"}))
        self.assertFalse(should_preappend_hard_ad_to_source({"project_mode": "ad", "hard_ad_id": "ad_1"}))
        self.assertFalse(should_preappend_hard_ad_to_source({"project_mode": "growth", "hard_ad_id": ""}))

    def test_detects_preappended_source_path(self) -> None:
        source = "/tmp/job_123_source_with_hard_ad.mp4"

        self.assertTrue(path_looks_like_hard_ad_source(source))
        self.assertTrue(row_has_preappended_hard_ad_source({"original_path": source}))
        self.assertFalse(row_has_preappended_hard_ad_source({"original_path": "/tmp/job_123_original.mp4"}))

    def test_local_final_append_skips_preappended_source(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            final_output = work_dir / "final.mp4"
            row = {
                "project_mode": "growth",
                "hard_ad_id": "ad_1",
                "original_path": str(work_dir / "job_1_source_with_hard_ad.mp4"),
            }

            with mock.patch.object(pipeline, "append_hard_ad_to_video") as append:
                result = pipeline._append_hard_ad_if_configured("job_1", row, final_output, work_dir)

            self.assertEqual(result, final_output)
            append.assert_not_called()

    def test_prepare_remix_source_video_prepends_hard_ad(self) -> None:
        from app import pipeline

        def fake_append(*, main_video: Path, ad: dict, output_path: Path, variant_profile=None) -> Path:
            output_path.write_bytes(b"combined" * 256)
            return output_path

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            source = work_dir / "source.mp4"
            source.write_bytes(b"source-video")
            row = {"project_mode": "growth", "hard_ad_id": "ad_1"}

            with mock.patch.object(pipeline, "get_hard_ad", return_value={"id": "ad_1"}), mock.patch.object(
                pipeline, "append_hard_ad_to_video", side_effect=fake_append
            ) as append, mock.patch.object(pipeline, "update_job") as update_job:
                result = pipeline.prepare_remix_source_video("job_1", row, source, work_dir)

            self.assertEqual(result.name, "job_1_source_with_hard_ad.mp4")
            self.assertGreater(result.stat().st_size, 1024)
            append.assert_called_once()
            update_job.assert_any_call("job_1", {"original_path": str(result)})

    def test_server_final_append_skips_preappended_source(self) -> None:
        from app import main as worker_main

        with tempfile.TemporaryDirectory() as tmp_dir:
            final_output = Path(tmp_dir) / "final.mp4"
            row = {
                "project_mode": "growth",
                "hard_ad_id": "ad_1",
                "original_path": str(Path(tmp_dir) / "job_1_source_with_hard_ad.mp4"),
            }

            with mock.patch.object(worker_main, "append_hard_ad_to_video") as append:
                result = worker_main._append_hard_ad_for_job("job_1", row, final_output)

            self.assertEqual(result, final_output)
            append.assert_not_called()

    def test_server_worker_source_prepend_updates_original_path(self) -> None:
        from app import main as worker_main

        def fake_append(*, main_video: Path, ad: dict, output_path: Path, variant_profile=None) -> Path:
            output_path.write_bytes(b"combined" * 256)
            return output_path

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "upload.mp4"
            source.write_bytes(b"source-video")
            jobs_dir = root / "jobs"
            row = {"id": "job_1", "work_dir": "", "project_mode": "growth", "hard_ad_id": "ad_1"}

            with mock.patch.object(worker_main, "JOBS_DIR", jobs_dir), mock.patch.object(
                worker_main, "get_hard_ad", return_value={"id": "ad_1"}
            ), mock.patch.object(worker_main, "append_hard_ad_to_video", side_effect=fake_append), mock.patch.object(
                worker_main, "update_job"
            ) as update_job:
                result = worker_main._prepare_worker_source_with_hard_ad(row, source)

            self.assertEqual(result, jobs_dir / "job_1" / "job_1_source_with_hard_ad.mp4")
            self.assertGreater(result.stat().st_size, 1024)
            update_job.assert_any_call("job_1", {"original_path": str(result), "work_dir": str(jobs_dir / "job_1")})


class HardAdHealthTests(unittest.TestCase):
    def test_missing_enabled_file_is_disabled_in_server_list(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "hard_ads"
            index = ads_dir / "hard_ads.json"
            ads_dir.mkdir()
            index.write_text(
                '{"ads":[{"id":"ad_missing","filename":"gone.mp4","enabled":true}]}',
                encoding="utf-8",
            )
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                hard_ads, "HARD_ADS_INDEX", index
            ):
                rows = list_hard_ads()
                enabled_rows = list_hard_ads(enabled_only=True)

        self.assertEqual(len(rows), 1)
        self.assertTrue(rows[0]["configuredEnabled"])
        self.assertFalse(rows[0]["enabled"])
        self.assertEqual(rows[0]["health"], "missing")
        self.assertEqual(rows[0]["healthReason"], "file_missing")
        self.assertEqual(enabled_rows, [])

    def test_hard_ad_api_exposes_authoritative_disabled_health(self) -> None:
        from fastapi.testclient import TestClient
        from app import hard_ads
        from app import main as worker_main

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "hard_ads"
            index = ads_dir / "hard_ads.json"
            ads_dir.mkdir()
            index.write_text(
                '{"ads":[{"id":"ad_missing","filename":"gone.mp4","enabled":true}]}',
                encoding="utf-8",
            )
            client = TestClient(worker_main.app, client=("127.0.0.1", 50000))
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                hard_ads, "HARD_ADS_INDEX", index
            ), mock.patch.dict(os.environ, {"WORKER_PROXY_TOKEN": ""}):
                response = client.get("/api/hard-ads")

        self.assertEqual(response.status_code, 200)
        row = response.json()["hardAds"][0]
        self.assertTrue(row["configuredEnabled"])
        self.assertFalse(row["enabled"])
        self.assertEqual(row["health"], "missing")

    def test_empty_file_fails_closed_before_probe(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "hard_ads"
            index = ads_dir / "hard_ads.json"
            ads_dir.mkdir()
            (ads_dir / "empty.mp4").touch()
            index.write_text(
                '{"ads":[{"id":"ad_empty","filename":"empty.mp4","enabled":true}]}',
                encoding="utf-8",
            )
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                hard_ads, "HARD_ADS_INDEX", index
            ), mock.patch.object(hard_ads, "probe_video") as probe:
                row = get_hard_ad("ad_empty")

        self.assertIsNotNone(row)
        assert row is not None
        self.assertFalse(row["enabled"])
        self.assertEqual(row["health"], "unavailable")
        self.assertEqual(row["healthReason"], "file_empty")
        probe.assert_not_called()

    def test_current_file_is_read_and_probed_before_remaining_enabled(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "hard_ads"
            index = ads_dir / "hard_ads.json"
            ads_dir.mkdir()
            (ads_dir / "healthy.mp4").write_bytes(b"video-bytes")
            index.write_text(
                '{"ads":[{"id":"ad_ok","filename":"healthy.mp4","enabled":true}]}',
                encoding="utf-8",
            )
            metadata = {
                "durationSec": 4.25,
                "width": 1080,
                "height": 1920,
                "size": 11,
                "hasAudio": True,
            }
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                hard_ads, "HARD_ADS_INDEX", index
            ), mock.patch.object(hard_ads, "probe_video", return_value=metadata) as probe:
                row = get_hard_ad("ad_ok")

        self.assertIsNotNone(row)
        assert row is not None
        self.assertTrue(row["enabled"])
        self.assertTrue(row["configuredEnabled"])
        self.assertEqual(row["health"], "available")
        self.assertEqual(row["durationSec"], 4.25)
        probe.assert_called_once_with(ads_dir / "healthy.mp4")

    def test_invalid_video_file_fails_closed(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "hard_ads"
            index = ads_dir / "hard_ads.json"
            ads_dir.mkdir()
            (ads_dir / "invalid.mp4").write_bytes(b"not-a-video")
            index.write_text(
                '{"ads":[{"id":"ad_bad","filename":"invalid.mp4","enabled":true}]}',
                encoding="utf-8",
            )
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                hard_ads, "HARD_ADS_INDEX", index
            ), mock.patch.object(
                hard_ads,
                "probe_video",
                return_value={"durationSec": 0, "width": 0, "height": 0, "size": 11},
            ):
                row = get_hard_ad("ad_bad")

        self.assertIsNotNone(row)
        assert row is not None
        self.assertFalse(row["enabled"])
        self.assertEqual(row["health"], "unavailable")
        self.assertEqual(row["healthReason"], "invalid_video")

    def test_job_validation_rejects_missing_or_invalid_media_explicitly(self) -> None:
        from fastapi import HTTPException
        from app import main as worker_main

        for health, expected in [
            ("missing", "video file is missing"),
            ("unavailable", "unreadable or invalid"),
        ]:
            with self.subTest(health=health), mock.patch.object(
                worker_main,
                "get_hard_ad",
                return_value={
                    "id": "ad_broken",
                    "configuredEnabled": True,
                    "enabled": False,
                    "health": health,
                },
            ):
                with self.assertRaises(HTTPException) as raised:
                    worker_main._validated_hard_ad_id("ad_broken")
                self.assertEqual(raised.exception.status_code, 400)
                self.assertIn(expected, str(raised.exception.detail))

    def test_video_api_refuses_an_unavailable_index_entry(self) -> None:
        from fastapi import HTTPException
        from app import main as worker_main

        with mock.patch.object(
            worker_main,
            "get_hard_ad",
            return_value={"id": "ad_bad", "filename": "bad.mp4", "health": "unavailable"},
        ):
            with self.assertRaises(HTTPException) as raised:
                worker_main.hard_ad_video("ad_bad")

        self.assertEqual(raised.exception.status_code, 404)
        self.assertIn("missing or unavailable", str(raised.exception.detail))


if __name__ == "__main__":
    unittest.main()
