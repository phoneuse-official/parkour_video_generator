import hashlib
import json
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

from app.pipeline import (
    _apply_subtitle_passthrough_identity_policy,
    apply_final_negative_profile_clamp_to_plan,
    apply_non_extraction_release_compatibility,
    validate_case_only_not_empty,
)


def _write_case_video(path: Path, *, seconds: float = 3.0, fps: int = 5) -> None:
    """Synthetic case-only video: pure green everywhere except a colored panel
    in the top-left quadrant (x 0.05-0.45, y 0.05-0.35)."""
    width, height = 216, 384
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
    frame = np.zeros((height, width, 3), dtype=np.uint8)
    frame[:, :, 1] = 255  # pure green (BGR)
    x0, y0 = int(0.05 * width), int(0.05 * height)
    x1, y1 = int(0.45 * width), int(0.35 * height)
    frame[y0:y1, x0:x1] = (30, 60, 200)  # a decidedly non-green panel
    for _ in range(int(seconds * fps)):
        writer.write(frame)
    writer.release()


def _write_boundary_case_video(path: Path, *, seconds: float = 3.0, fps: int = 10) -> None:
    """Green through the keep boundary, then real full-frame material.

    This mirrors a terminal no-B-roll render: seeking to the exact boundary
    can still return green, while the final plan row is an EOF marker and has
    no decodable frame.
    """
    width, height = 216, 384
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
    for index in range(int(seconds * fps)):
        frame = np.zeros((height, width, 3), dtype=np.uint8)
        if index <= fps:
            frame[:, :, 1] = 255
        else:
            frame[:, :] = (40, 80, 180)
        writer.write(frame)
    writer.release()


class FinalClampPassthroughTests(unittest.TestCase):
    def test_residuals_become_omission_windows_instead_of_passthrough(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case_plan = root / "case.plan.json"
            profile_path = root / "negative_profile.json"
            source_path = root / "source.mp4"
            source_path.write_bytes(b"source")
            # Circle keeps cannot be bottom-clamped, so both rows stay
            # overlapping the subtitle band: zero events, two residuals —
            # exactly the state that used to raise the hard gate.
            case_plan.write_text(json.dumps({
                "frame_size": [1080, 1920],
                "frames": [
                    {"time_sec": 0.0, "action": "keep_regions",
                     "regions_norm": [{"shape": "circle", "cx": 0.5, "cy": 0.5, "r": 0.2}],
                     "bbox_norm": None},
                    {"time_sec": 1.0, "action": "keep_regions",
                     "regions_norm": [{"shape": "circle", "cx": 0.5, "cy": 0.52, "r": 0.2}],
                     "bbox_norm": None},
                ],
            }), encoding="utf-8")
            profile_path.write_text(json.dumps({
                "contractVersion": "negative-profile.v2",
                "evidencePolicyVersion": 2,
                "timeUnit": "seconds",
                "sourceBinding": {
                    "sha256": hashlib.sha256(source_path.read_bytes()).hexdigest(),
                    "bytes": source_path.stat().st_size,
                    "durationSec": 2.0,
                },
                "subtitle_tracks": [
                    {"start": 0.0, "end": 2.0, "confidence": 100,
                     "band_norm": {"x": 0.2, "y": 0.45, "w": 0.6, "h": 0.1},
                     "templateEvidence": {
                         "method": "cross_content_temporal",
                         "layerMembership": "outer_recurring_template",
                         "categoryOnlyBasis": False,
                         "sourceIntrinsicRuledOut": True,
                         "sourceIntrinsicReason": "outer caption recurs across three changing panels",
                         "independentFromDepictedSourceWindow": True,
                         "sameFullFrameGeometry": True,
                         "samePixelsAcrossContentFrames": False,
                         "independentMotionFromSource": True,
                         "observations": [
                             {"timeSec": 0.0, "contentSignature": "panel-a", "geometryObserved": True},
                             {"timeSec": 1.0, "contentSignature": "panel-b", "geometryObserved": True},
                             {"timeSec": 2.0, "contentSignature": "panel-c", "geometryObserved": True},
                         ],
                     }},
                ],
                "character_tracks": [],
            }), encoding="utf-8")

            count, note, payload = apply_final_negative_profile_clamp_to_plan(
                case_plan,
                profile_path,
                source_path=source_path,
            )

            self.assertIn("removed from delivery", note)
            events = payload.get("subtitle_omit_events") or []
            self.assertEqual(len(events), 2)
            self.assertTrue(
                all(event["issue_type"] == "subtitle_leak" for event in events)
            )
            self.assertTrue(all(event["strategy"] == "omit" for event in events))
            on_disk = json.loads(case_plan.read_text(encoding="utf-8"))
            self.assertFalse(on_disk.get("subtitle_passthrough_windows"))
            omitted = [
                row
                for row in on_disk["frames"]
                if row.get("safe_fallback") == "omit"
            ]
            self.assertTrue(omitted)
            self.assertTrue(case_plan.with_suffix(".pre_negative_profile_clamp.json").exists())

    def test_legacy_passthrough_windows_are_omitted_and_suppression_is_removed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case_plan = root / "case.plan.json"
            work_dir = root / "work"
            work_dir.mkdir()
            (work_dir / "subtitle_suppression_windows.json").write_text(
                '[{"start":0,"end":1}]',
                encoding="utf-8",
            )
            case_plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {
                                        "shape": "rect",
                                        "x": 0.1,
                                        "y": 0.1,
                                        "w": 0.5,
                                        "h": 0.5,
                                    }
                                ],
                            },
                            {
                                "time_sec": 1.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {
                                        "shape": "rect",
                                        "x": 0.1,
                                        "y": 0.1,
                                        "w": 0.5,
                                        "h": 0.5,
                                    }
                                ],
                            },
                        ],
                        "subtitle_passthrough_windows": [
                            {"start": 0.2, "end": 0.6}
                        ],
                    }
                ),
                encoding="utf-8",
            )

            passthrough, omitted = _apply_subtitle_passthrough_identity_policy(
                case_plan,
                None,
                work_dir,
            )

            self.assertEqual(passthrough, 0)
            self.assertEqual(omitted, 1)
            on_disk = json.loads(case_plan.read_text(encoding="utf-8"))
            self.assertFalse(on_disk.get("subtitle_passthrough_windows"))
            self.assertFalse((work_dir / "subtitle_suppression_windows.json").exists())

    def test_fallback_and_dense_warnings_remain_deliverable(self):
        gate = apply_non_extraction_release_compatibility(
            {
                "release_ready": False,
                "fallback_blocked": True,
                "dense_keep_blocked": True,
                "reason": "legacy quality warning",
            },
            "legacy quality warning",
            broll_quality_blocked=False,
            creator_identity_blocked=False,
        )

        self.assertTrue(gate["release_ready"])
        self.assertTrue(gate["forced_delivery"])
        self.assertTrue(gate["legacy_quality_warning"])

    def test_extraction_failure_is_never_compatibility_forced(self):
        gate = apply_non_extraction_release_compatibility(
            {"release_ready": False, "reason": "subtitle leak"},
            "subtitle leak",
            broll_quality_blocked=True,
            creator_identity_blocked=False,
        )

        self.assertFalse(gate["release_ready"])
        self.assertFalse(gate.get("forced_delivery", False))


class EmptyKeepDowngradeTests(unittest.TestCase):
    def _plan(self, rows):
        return {"frame_size": [216, 384], "frames": rows}

    def test_partial_empty_keeps_are_downgraded_not_fatal(self):
        with tempfile.TemporaryDirectory() as tmp:
            case_video = Path(tmp) / "case.mp4"
            case_plan = Path(tmp) / "case.plan.json"
            _write_case_video(case_video)
            good = {"time_sec": 0.2, "action": "keep_regions",
                    "regions_norm": [{"shape": "rect", "x": 0.05, "y": 0.05, "w": 0.4, "h": 0.3}],
                    "bbox_norm": {"x": 0.05, "y": 0.05, "w": 0.4, "h": 0.3}}
            empty = {"time_sec": 1.2, "action": "keep_regions",
                     "regions_norm": [{"shape": "rect", "x": 0.55, "y": 0.55, "w": 0.35, "h": 0.3}],
                     "bbox_norm": {"x": 0.55, "y": 0.55, "w": 0.35, "h": 0.3}}
            case_plan.write_text(json.dumps(self._plan([good, empty])), encoding="utf-8")

            ok, note = validate_case_only_not_empty(case_plan, case_video)

            self.assertTrue(ok, note)
            self.assertIn("empty-keep repair", note)
            on_disk = json.loads(case_plan.read_text(encoding="utf-8"))
            actions = [row["action"] for row in on_disk["frames"]]
            self.assertEqual(actions, ["keep_regions", "full_green"])
            self.assertTrue(case_plan.with_suffix(".pre_empty_keep_downgrade.json").exists())

    def test_small_panel_is_not_a_false_positive(self):
        # A small keep rect used to fail the whole-frame ratio check even when
        # its interior was perfect material. In-rect measurement must pass it.
        with tempfile.TemporaryDirectory() as tmp:
            case_video = Path(tmp) / "case.mp4"
            case_plan = Path(tmp) / "case.plan.json"
            _write_case_video(case_video)
            small_good = {"time_sec": 0.2, "action": "keep_regions",
                          "regions_norm": [{"shape": "rect", "x": 0.08, "y": 0.08, "w": 0.2, "h": 0.15}],
                          "bbox_norm": {"x": 0.08, "y": 0.08, "w": 0.2, "h": 0.15}}
            case_plan.write_text(json.dumps(self._plan([small_good])), encoding="utf-8")

            ok, note = validate_case_only_not_empty(case_plan, case_video)

            self.assertTrue(ok, note)
            self.assertNotIn("empty-keep repair", note)

    def test_all_empty_keeps_still_fail(self):
        with tempfile.TemporaryDirectory() as tmp:
            case_video = Path(tmp) / "case.mp4"
            case_plan = Path(tmp) / "case.plan.json"
            _write_case_video(case_video)
            rows = [
                {"time_sec": t, "action": "keep_regions",
                 "regions_norm": [{"shape": "rect", "x": 0.55, "y": 0.55, "w": 0.35, "h": 0.3}],
                 "bbox_norm": {"x": 0.55, "y": 0.55, "w": 0.35, "h": 0.3}}
                for t in (0.2, 1.2, 2.2)
            ]
            case_plan.write_text(json.dumps(self._plan(rows)), encoding="utf-8")

            ok, note = validate_case_only_not_empty(case_plan, case_video)

            self.assertFalse(ok)
            self.assertIn("every sampled keep region is green", note)

    def test_keep_interval_samples_inside_boundary_and_ignores_eof_marker(self):
        with tempfile.TemporaryDirectory() as tmp:
            case_video = Path(tmp) / "case.mp4"
            case_plan = Path(tmp) / "case.plan.json"
            _write_boundary_case_video(case_video)
            full = {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}
            case_plan.write_text(
                json.dumps(
                    self._plan(
                        [
                            {
                                "time_sec": 0.0,
                                "action": "full_green",
                                "regions_norm": [],
                                "bbox_norm": None,
                            },
                            {
                                "time_sec": 1.0,
                                "action": "keep_regions",
                                "regions_norm": [{"shape": "rect", **full}],
                                "bbox_norm": full,
                            },
                            {
                                "time_sec": 3.0,
                                "action": "keep_regions",
                                "regions_norm": [{"shape": "rect", **full}],
                                "bbox_norm": full,
                            },
                        ]
                    )
                ),
                encoding="utf-8",
            )

            ok, note = validate_case_only_not_empty(case_plan, case_video)

            self.assertTrue(ok, note)
            self.assertNotIn("every sampled keep region is green", note)


if __name__ == "__main__":
    unittest.main()


class PlanStabilizationTests(unittest.TestCase):
    def _profile(self, tmp: Path, source: Path) -> Path:
        p = tmp / "neg.json"
        source_binding = {
            "sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
            "bytes": source.stat().st_size,
            "durationSec": 10.0,
        }
        p.write_text(json.dumps({
            "contractVersion": "negative-profile.v2",
            "evidencePolicyVersion": 2,
            "timeUnit": "seconds",
            "sourceBinding": source_binding,
            "subtitle_tracks": [
                {"start": 0.0, "end": 10.0, "confidence": 100,
                 "band_norm": {"x": 0.2, "y": 0.45, "w": 0.6, "h": 0.1},
                 "templateEvidence": {
                     "method": "cross_content_temporal",
                     "layerMembership": "outer_recurring_template",
                     "categoryOnlyBasis": False,
                     "sourceIntrinsicRuledOut": True,
                     "sourceIntrinsicReason": "outer caption recurs across three changing panels",
                     "independentFromDepictedSourceWindow": True,
                     "sameFullFrameGeometry": True,
                     "samePixelsAcrossContentFrames": False,
                     "independentMotionFromSource": True,
                     "observations": [
                         {"timeSec": 0.0, "contentSignature": "panel-a", "geometryObserved": True},
                         {"timeSec": 4.0, "contentSignature": "panel-b", "geometryObserved": True},
                         {"timeSec": 9.0, "contentSignature": "panel-c", "geometryObserved": True},
                     ],
                 }},
            ],
            "character_tracks": [],
        }), encoding="utf-8")
        return p

    def test_vertical_merge_across_caption_band(self):
        from app.pipeline import _stabilize_plan_regions
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            plan_path = tmp_path / "case.plan.json"
            source_path = tmp_path / "source.mp4"
            source_path.write_bytes(b"source")
            top = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.34}
            bottom = {"shape": "rect", "x": 0.1, "y": 0.56, "w": 0.8, "h": 0.3}
            plan_path.write_text(json.dumps({"frames": [
                {"time_sec": 1.0, "action": "keep_regions",
                 "regions_norm": [dict(top), dict(bottom)], "bbox_norm": None},
            ]}), encoding="utf-8")
            stats = _stabilize_plan_regions(
                plan_path,
                self._profile(tmp_path, source_path),
                source_path=source_path,
            )
            self.assertEqual(stats["merged"], 1)
            on_disk = json.loads(plan_path.read_text(encoding="utf-8"))
            regions = on_disk["frames"][0]["regions_norm"]
            self.assertEqual(len(regions), 1)
            self.assertAlmostEqual(regions[0]["y"], 0.1, places=4)
            self.assertAlmostEqual(regions[0]["h"], 0.76, places=4)

    def test_gap_fill_and_isolated_drop(self):
        from app.pipeline import _stabilize_plan_regions
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            plan_path = tmp_path / "case.plan.json"
            panel = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.6, "h": 0.3}
            stray = {"shape": "rect", "x": 0.7, "y": 0.7, "w": 0.2, "h": 0.2}
            plan_path.write_text(json.dumps({"frames": [
                {"time_sec": 0.0, "action": "keep_regions", "regions_norm": [dict(panel)], "bbox_norm": None},
                {"time_sec": 1.0, "action": "keep_regions", "regions_norm": [dict(stray)], "bbox_norm": None},
                {"time_sec": 2.0, "action": "keep_regions", "regions_norm": [dict(panel)], "bbox_norm": None},
            ]}), encoding="utf-8")
            stats = _stabilize_plan_regions(plan_path, None)
            self.assertEqual(stats["filled"], 1)
            self.assertEqual(stats["dropped"], 1)
            on_disk = json.loads(plan_path.read_text(encoding="utf-8"))
            mid = on_disk["frames"][1]["regions_norm"]
            self.assertEqual(len(mid), 1)
            self.assertAlmostEqual(mid[0]["x"], 0.1, places=4)

    def test_explicit_full_green_gap_is_never_resurrected(self):
        from app.pipeline import _stabilize_plan_regions
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            plan_path = tmp_path / "case.plan.json"
            panel = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.6, "h": 0.3}
            plan_path.write_text(json.dumps({"frames": [
                {"time_sec": 9.0, "action": "keep_regions", "regions_norm": [dict(panel)]},
                {
                    "time_sec": 10.0,
                    "action": "full_green",
                    "regions_norm": [],
                    "notes": "source material is absent; full_green is correct",
                },
                {"time_sec": 11.0, "action": "keep_regions", "regions_norm": [dict(panel)]},
            ]}), encoding="utf-8")

            stats = _stabilize_plan_regions(plan_path, None)

            self.assertEqual(stats["filled"], 0)
            on_disk = json.loads(plan_path.read_text(encoding="utf-8"))
            self.assertEqual(on_disk["frames"][1]["action"], "full_green")
            self.assertEqual(on_disk["frames"][1]["regions_norm"], [])

    def test_geometric_suppression_spans(self):
        from app.pipeline import _geometric_suppression_spans
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            source_path = tmp_path / "source.mp4"
            source_path.write_bytes(b"source")
            profile = self._profile(tmp_path, source_path)
            plan = {"frames": [
                {"time_sec": 0.0, "action": "keep_regions",
                 "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.6}]},
                {"time_sec": 1.0, "action": "keep_regions",
                 "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.05, "w": 0.8, "h": 0.2}]},
                {"time_sec": 2.0, "action": "full_green", "regions_norm": []},
            ]}
            spans = _geometric_suppression_spans(
                plan,
                profile,
                source_path=source_path,
            )
            self.assertEqual(len(spans), 1)
            self.assertAlmostEqual(spans[0]["start"], 0.0, places=3)
            self.assertAlmostEqual(spans[0]["end"], 1.0, places=3)

    def test_destructive_profile_consumers_fail_closed_on_other_source_binding(self):
        from app.pipeline import (
            _geometric_suppression_spans,
            _stabilize_plan_regions,
            apply_final_negative_profile_clamp_to_plan,
        )

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bound_source = root / "bound.mp4"
            current_source = root / "current.mp4"
            bound_source.write_bytes(b"bound-source")
            current_source.write_bytes(b"different-current-source")
            profile = self._profile(root, bound_source)
            top = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.34}
            bottom = {"shape": "rect", "x": 0.1, "y": 0.56, "w": 0.8, "h": 0.3}
            plan_payload = {
                "frames": [
                    {
                        "time_sec": 1.0,
                        "action": "keep_regions",
                        "regions_norm": [dict(top), dict(bottom)],
                        "bbox_norm": None,
                    }
                ]
            }
            plan_path = root / "case.plan.json"
            plan_path.write_text(json.dumps(plan_payload), encoding="utf-8")

            with self.assertRaisesRegex(RuntimeError, "source_binding_mismatch"):
                _stabilize_plan_regions(
                    plan_path,
                    profile,
                    source_path=current_source,
                )
            with self.assertRaisesRegex(RuntimeError, "source_binding_mismatch"):
                _geometric_suppression_spans(
                    plan_payload,
                    profile,
                    source_path=current_source,
                )
            with self.assertRaisesRegex(RuntimeError, "source_binding_mismatch"):
                apply_final_negative_profile_clamp_to_plan(
                    plan_path,
                    profile,
                    source_path=current_source,
                )
            self.assertEqual(
                len(json.loads(plan_path.read_text(encoding="utf-8"))["frames"][0]["regions_norm"]),
                2,
            )

    def test_final_clamp_rejects_malformed_explicit_profile(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plan_path = root / "case.plan.json"
            profile_path = root / "negative-profile.json"
            plan_path.write_text(json.dumps({"frames": []}), encoding="utf-8")
            profile_path.write_text("{not-json", encoding="utf-8")

            with self.assertRaisesRegex(RuntimeError, "malformed_negative_profile"):
                apply_final_negative_profile_clamp_to_plan(plan_path, profile_path)
