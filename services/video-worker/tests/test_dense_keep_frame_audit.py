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
    def test_prompt_treats_source_editor_watermarks_as_non_broll(self) -> None:
        prompt = dense_audit.build_dense_keep_audit_prompt(
            1.0,
            keep_rect(1.0),
            "",
        )[0]["text"]

        self.assertIn("source creator/editor watermark", prompt)
        self.assertIn("trim it out or omit that interval", prompt)
        self.assertIn("generation/editor tool watermark", prompt)

    def test_prompt_preserves_text_people_and_gameplay_inside_real_material(self) -> None:
        prompt = dense_audit.build_dense_keep_audit_prompt(
            1.0,
            keep_rect(1.0),
            "",
        )[0]["text"]

        self.assertIn("Do NOT cut a region merely because it contains text", prompt)
        self.assertIn("people, or game-like imagery", prompt)
        self.assertIn("Do NOT complain about internal UI", prompt)

    def test_creator_identity_issue_survives_dense_normalization_and_is_high_severity(self) -> None:
        self.assertEqual(
            dense_audit.normalize_issue_type("creator_identity_leak"),
            "creator_identity_leak",
        )
        self.assertEqual(
            dense_audit.infer_issue_type(
                ["Instagram profile card and Follow button remain visible"],
                "",
                False,
            ),
            "creator_identity_leak",
        )
        issue = dense_audit.build_issue_from_audit(
            {
                "time_sec": 4.0,
                "issues": ["creator promotion remains"],
                "repair": {
                    "needed": True,
                    "issue_type": "creator_identity_leak",
                    "action": "full_green",
                    "regions_norm": [],
                    "reason": "source creator profile card",
                    "background_present": False,
                    "material_present": False,
                },
            },
            10.0,
            0.1,
        )
        self.assertIsNotNone(issue)
        assert issue is not None
        self.assertEqual(issue["type"], "creator_identity_leak")
        self.assertEqual(issue["severity"], "high")

    def test_dense_creator_detection_uses_the_same_exact_visual_signals(self) -> None:
        for issue_type in (
            "watermark",
            "username",
            "follow_overlay",
            "follow_icon",
            "subscribe",
            "profile_page",
            "profile_broll",
            "self_promo",
        ):
            with self.subTest(issue_type=issue_type):
                self.assertEqual(
                    dense_audit.normalize_issue_type(issue_type),
                    "creator_identity_leak",
                )
                self.assertEqual(
                    summarize_dense.normalize_issue_type(issue_type),
                    "creator_identity_leak",
                )

        positive_descriptions = (
            "@griffins.tech is visible",
            "creator watermark remains",
            "Instagram username remains visible",
            "Follow icon remains",
            "Subscribe overlay remains",
            "source creator profile page remains",
            "creator self-promo remains",
        )
        for description in positive_descriptions:
            with self.subTest(description=description):
                self.assertEqual(
                    dense_audit.infer_issue_type([description], "", False),
                    "creator_identity_leak",
                )
                self.assertEqual(
                    summarize_dense.infer_issue_type([description], "", False),
                    "creator_identity_leak",
                )

    def test_dense_creator_detection_does_not_reclassify_ordinary_content(self) -> None:
        ordinary = "Follow these steps in the app's username and profile settings"
        self.assertEqual(
            dense_audit.infer_issue_type([ordinary], "", False),
            "overtrimmed",
        )
        self.assertEqual(
            summarize_dense.infer_issue_type([ordinary], "", False),
            "overtrimmed",
        )

    def test_dense_summary_preserves_creator_identity_type(self) -> None:
        row = summarize_dense.normalize_audit_payload(
            {
                "time_sec": 2.0,
                "issues": ["Instagram profile card remains"],
                "repair": {
                    "needed": True,
                    "issue_type": "creator_identity_leak",
                    "action": "full_green",
                    "reason": "Follow button remains",
                    "background_present": False,
                },
            },
            Path("fixture.txt"),
            1080,
            1920,
        )
        issue = summarize_dense.build_issue_from_audit(row, 10.0, 0.1)
        self.assertIsNotNone(issue)
        assert issue is not None
        self.assertEqual(issue["type"], "creator_identity_leak")
        self.assertEqual(issue["severity"], "high")

    def test_dense_creator_issue_inside_hard_ad_is_ignored(self) -> None:
        row = {
            "time_sec": 48.2,
            "issues": ["interviewpeter Follow CTA remains"],
            "repair": {
                "needed": True,
                "issue_type": "creator_identity_leak",
                "action": "full_green",
                "reason": "creator end card",
                "background_present": False,
                "material_present": True,
            },
        }

        self.assertIsNone(dense_audit.build_issue_from_audit(row, 50.0, 0.1, 48.0))
        self.assertIsNone(summarize_dense.build_issue_from_audit(row, 50.0, 0.1, 48.0))

    def test_dense_creator_issue_crossing_boundary_is_clamped_to_source(self) -> None:
        row = {
            "time_sec": 47.95,
            "issues": ["Follow icon remains"],
            "repair": {
                "needed": True,
                "issue_type": "creator_identity_leak",
                "action": "full_green",
                "reason": "source creator CTA",
                "background_present": False,
                "material_present": False,
            },
        }

        issue = dense_audit.build_issue_from_audit(row, 50.0, 0.1, 48.0)

        self.assertIsNotNone(issue)
        assert issue is not None
        self.assertEqual(issue["start"], 47.85)
        self.assertEqual(issue["end"], 48.0)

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

    def test_dense_keep_sampling_stops_before_hard_ad_decode_boundary(self) -> None:
        rows = [keep_rect(53.0), keep_rect(56.75), full_green(65.0)]

        times = dense_audit.sample_dense_keep_times(
            rows,
            65.0,
            0.2,
            hard_ad_start_sec=56.751,
        )

        self.assertTrue(times)
        self.assertTrue(all(time <= 56.631 for time in times))
        self.assertNotIn(56.75, times)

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
