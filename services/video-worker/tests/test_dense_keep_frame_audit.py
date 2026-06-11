from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

import run_dense_keep_frame_audit as dense_audit  # noqa: E402
import run_summarize_dense_keep_raw as summarize_dense  # noqa: E402


def full_green(time_sec: float) -> dict[str, object]:
    return {
        "time_sec": time_sec,
        "action": "full_green",
        "regions_norm": [],
        "bbox_norm": None,
    }


def keep_rect(time_sec: float) -> dict[str, object]:
    rect = {"shape": "rect", "x": 0.25, "y": 0.178, "w": 0.5, "h": 0.117}
    return {
        "time_sec": time_sec,
        "action": "keep_regions",
        "regions_norm": [rect],
        "bbox_norm": {key: rect[key] for key in ("x", "y", "w", "h")},
    }


class DenseKeepFrameAuditTests(unittest.TestCase):
    def test_dense_keep_sampling_adds_tail_probe_for_long_keep_interval(self) -> None:
        rows = [full_green(56.0), keep_rect(60.0), full_green(64.0), full_green(69.567)]

        times = dense_audit.sample_dense_keep_times(rows, 69.567, 0.2)

        self.assertIn(60.0, times)
        self.assertIn(63.5, times)

    def test_dense_keep_sampling_limit_preserves_edges(self) -> None:
        times = [float(index) for index in range(100)]

        limited = dense_audit.limit_dense_keep_times(times, 12)

        self.assertEqual(len(limited), 12)
        self.assertEqual(limited[0], 0.0)
        self.assertEqual(limited[-1], 99.0)

    def test_dense_keep_sampling_avoids_exact_video_end(self) -> None:
        rows = [keep_rect(46.2)]

        times = dense_audit.sample_dense_keep_times(rows, 46.2, 1.0)

        self.assertNotIn(46.2, times)
        self.assertIn(46.12, times)
        self.assertTrue(all(time < 46.2 for time in times))

    def test_malformed_gemini_json_becomes_uncertain_non_blocking_audit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            media_paths = [tmp / name for name in ("original.mp4", "target.jpg", "overlay.mp4", "overlay.jpg", "processed.mp4", "processed.jpg")]
            for path in media_paths:
                path.write_bytes(b"placeholder")
            raw_path = tmp / "sample_001_00.00.txt"

            with mock.patch.object(dense_audit, "chat_completion", return_value='{"time_sec": 0.0, "repair": '):
                result = dense_audit.request_dense_keep_audit_for_time(
                    media_paths[0],
                    media_paths[1],
                    media_paths[2],
                    media_paths[3],
                    media_paths[4],
                    media_paths[5],
                    0.0,
                    keep_rect(0.0),
                    1080,
                    1920,
                    "https://example.invalid",
                    "key",
                    ["gemini-3.1-pro-preview"],
                    raw_path,
                    "",
                    0.0,
                )

            self.assertTrue(result["pass"])
            self.assertTrue(result["uncertain"])
            self.assertFalse(result["repair"]["needed"])
            self.assertTrue(raw_path.exists())
            self.assertTrue(raw_path.with_suffix(".txt.bad.txt").exists())

    def test_malformed_cached_json_becomes_uncertain_without_requery(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            media_paths = [tmp / name for name in ("original.mp4", "target.jpg", "overlay.mp4", "overlay.jpg", "processed.mp4", "processed.jpg")]
            raw_path = tmp / "sample_001_00.00.txt"
            raw_path.write_text('{"time_sec": 0.0, "repair": ', encoding="utf-8")

            with mock.patch.object(dense_audit, "chat_completion", side_effect=AssertionError("cache should not requery")):
                result = dense_audit.request_dense_keep_audit_for_time(
                    media_paths[0],
                    media_paths[1],
                    media_paths[2],
                    media_paths[3],
                    media_paths[4],
                    media_paths[5],
                    0.0,
                    keep_rect(0.0),
                    1080,
                    1920,
                    "https://example.invalid",
                    "key",
                    ["gemini-3.1-pro-preview"],
                    raw_path,
                    "",
                    0.0,
                )

            self.assertTrue(result["pass"])
            self.assertTrue(result["uncertain"])
            self.assertFalse(result["repair"]["needed"])
            self.assertIn("Cached dense keep audit JSON was malformed", result["issues"][0])

    def test_dense_keep_summary_ignores_bad_json_sidecars(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            raw_path = tmp / "sample_001_00.00.txt"
            bad_path = tmp / "sample_001_00.00.txt.bad.txt"
            raw_path.write_text(
                '{"time_sec": 0.0, "score": 100, "pass": true, "repair": {"needed": false}}',
                encoding="utf-8",
            )
            bad_path.write_text('{"time_sec": 0.0, "repair": ', encoding="utf-8")

            raw_files = summarize_dense.raw_audit_files([str(tmp)])
            row = summarize_dense.read_raw_audit(raw_path, 1080, 1920)

            self.assertEqual(raw_files, [raw_path])
            self.assertTrue(row["pass"])
            self.assertFalse(row["repair"]["needed"])

    def test_dense_keep_summary_malformed_raw_is_non_blocking(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            raw_path = Path(tmp_dir) / "sample_026_15.88.txt"
            raw_path.write_text('{"time_sec": 15.88, "repair": ', encoding="utf-8")

            row = summarize_dense.read_raw_audit(raw_path, 1080, 1920)

            self.assertEqual(row["time_sec"], 15.88)
            self.assertTrue(row["pass"])
            self.assertTrue(row["uncertain"])
            self.assertFalse(row["repair"]["needed"])

    def test_dense_keep_summary_prefers_frame_audit_over_stale_raw_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp = Path(tmp_dir)
            raw_dir = tmp / "case_dense_keep_raw"
            raw_dir.mkdir()
            (raw_dir / "sample_001_00.00.txt").write_text(
                '{"time_sec": 0.0, "score": 1, "pass": false, "repair": {"needed": true, "action": "full_green"}}',
                encoding="utf-8",
            )
            frame_path = tmp / "case_dense_keep_frame_audit.json"
            frame_path.write_text(
                '{"frames": [{"time_sec": 2.0, "score": 100, "pass": true, "repair": {"needed": false}}]}',
                encoding="utf-8",
            )

            rows = summarize_dense.frame_audit_rows([str(raw_dir)], 1080, 1920)

            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["time_sec"], 2.0)
            self.assertTrue(rows[0]["pass"])


if __name__ == "__main__":
    unittest.main()
