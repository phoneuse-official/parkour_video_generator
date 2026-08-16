from __future__ import annotations

import argparse
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

import run_apply_full_video_qa_repairs as repairs  # noqa: E402
import run_apply_full_video_plan as apply_full_plan  # noqa: E402


class FullVideoQaRepairTests(unittest.TestCase):
    def test_frames_plan_repair_does_not_count_restore_without_an_executable_change(self) -> None:
        frames = [
            {
                "time_sec": time_sec,
                "action": "keep_regions",
                "regions_norm": [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
            }
            for time_sec in (0.0, 1.0, 2.0)
        ]

        repaired, changed = repairs.apply_repairs_to_frames(
            frames,
            [{"start": 0.5, "end": 1.5, "suggested_action": "adjust_regions"}],
        )

        self.assertEqual(changed, 0)
        self.assertEqual(repaired, frames)

    def test_frames_plan_repair_changes_regions_and_records_changed_frames(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan_path = root / "case.plan.json"
            qa_path = root / "qa.json"
            output_path = root / "repaired.json"
            original_regions = [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}]
            corrected_regions = [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.72, "h": 0.8}]
            plan_path.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": time_sec,
                                "action": "keep_regions",
                                "regions_norm": original_regions,
                                "bbox_norm": original_regions[0],
                            }
                            for time_sec in (0.0, 1.0, 2.0)
                        ]
                    }
                ),
                encoding="utf-8",
            )
            qa_path.write_text(
                json.dumps(
                    {
                        "issues": [
                            {
                                "start": 0.5,
                                "end": 1.5,
                                "type": "background_leak",
                                "description": "right-edge template strip",
                                "suggested_action": "adjust_regions",
                                "suggested_regions_keyframes": [
                                    {"t": 0.5, "regions_norm": corrected_regions},
                                    {"t": 1.499, "regions_norm": corrected_regions},
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            args = argparse.Namespace(
                full_plan=str(plan_path),
                qa=str(qa_path),
                output=str(output_path),
                negative_profile=None,
                hard_ad_start_sec=None,
            )

            with mock.patch.object(repairs, "parse_args", return_value=args):
                self.assertEqual(repairs.main(), 0)

            payload = json.loads(output_path.read_text(encoding="utf-8"))
            self.assertGreater(payload["repair_changed_frames"], 0)
            self.assertGreater(payload["repair_changed_segments"], 0)
            frames = {float(row["time_sec"]): row for row in payload["frames"]}
            self.assertEqual(frames[1.0]["regions_norm"], corrected_regions)
            self.assertEqual(frames[1.5]["regions_norm"], original_regions)

    def test_frames_plan_repair_clamps_restored_crop_above_negative_profile(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan_path = root / "case.plan.json"
            qa_path = root / "qa.json"
            profile_path = root / "negative-profile.json"
            output_path = root / "repaired.json"
            plan_path.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": time_sec,
                                "action": "full_green",
                                "regions_norm": [],
                                "bbox_norm": None,
                            }
                            for time_sec in (5.0, 6.0, 12.5, 13.0)
                        ]
                    }
                ),
                encoding="utf-8",
            )
            qa_path.write_text(
                json.dumps(
                    {
                        "issues": [
                            {
                                "start": 6.0,
                                "end": 12.5,
                                "type": "wrong_region",
                                "description": "restore clean top product panel",
                                "suggested_action": "adjust_regions",
                                "suggested_regions_keyframes": [
                                    {
                                        "t": 6.0,
                                        "regions_norm": [
                                            {
                                                "shape": "rect",
                                                "x": 0.0,
                                                "y": 0.0,
                                                "w": 1.0,
                                                "h": 0.43,
                                            }
                                        ],
                                    },
                                    {
                                        "t": 12.5,
                                        "regions_norm": [
                                            {
                                                "shape": "rect",
                                                "x": 0.0,
                                                "y": 0.0,
                                                "w": 1.0,
                                                "h": 0.43,
                                            }
                                        ],
                                    },
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            profile_path.write_text(
                json.dumps(
                    {
                        "subtitle_tracks": [
                            {
                                "start": 0.0,
                                "end": 42.0,
                                "band_norm": {"x": 0.15, "y": 0.42, "w": 0.7, "h": 0.12},
                            }
                        ],
                        "character_tracks": [],
                    }
                ),
                encoding="utf-8",
            )
            args = argparse.Namespace(
                full_plan=str(plan_path),
                qa=str(qa_path),
                output=str(output_path),
                negative_profile=str(profile_path),
                hard_ad_start_sec=None,
            )

            with mock.patch.object(repairs, "parse_args", return_value=args):
                self.assertEqual(repairs.main(), 0)

            payload = json.loads(output_path.read_text(encoding="utf-8"))
            restored = next(
                row for row in payload["frames"] if float(row["time_sec"]) == 6.0
            )
            region = restored["regions_norm"][0]
            self.assertAlmostEqual(region["y"] + region["h"], 0.412, places=6)
            self.assertEqual(
                restored["bbox_norm"],
                {key: region[key] for key in ("x", "y", "w", "h")},
            )

    def test_operator_broll_rectangle_is_not_reclamped_by_the_disputed_profile(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan_path = root / "case.plan.json"
            qa_path = root / "qa.json"
            profile_path = root / "negative-profile.json"
            output_path = root / "repaired.json"
            original = {"shape": "rect", "x": 0.0, "y": 0.0, "w": 0.5, "h": 0.3}
            manual = {
                "shape": "rect",
                "x": 0.4,
                "y": 0.7,
                "w": 0.55,
                "h": 0.12,
                "manual_broll_region": True,
            }
            plan_path.write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": time_sec, "action": "keep_regions", "regions_norm": [original]}
                            for time_sec in (1.0, 2.0, 3.0)
                        ]
                    }
                ),
                encoding="utf-8",
            )
            qa_path.write_text(
                json.dumps(
                    {
                        "issues": [
                            {
                                "start": 1.0,
                                "end": 3.0,
                                "type": "character_leak",
                                "suggested_action": "adjust_regions",
                                "manual_operator_annotation": True,
                                "suggested_regions_keyframes": [
                                    {"t": 1.0, "regions_norm": [manual]},
                                    {"t": 3.0, "regions_norm": [manual]},
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            profile_path.write_text(
                json.dumps(
                    {
                        "subtitle_tracks": [],
                        "character_tracks": [
                            {
                                "start": 0.0,
                                "end": 10.0,
                                "bbox_norm": {"x": 0.35, "y": 0.65, "w": 0.62, "h": 0.2},
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            args = argparse.Namespace(
                full_plan=str(plan_path),
                qa=str(qa_path),
                output=str(output_path),
                negative_profile=str(profile_path),
                hard_ad_start_sec=None,
            )

            with mock.patch.object(repairs, "parse_args", return_value=args):
                self.assertEqual(repairs.main(), 0)

            payload = json.loads(output_path.read_text(encoding="utf-8"))
            repaired = next(row for row in payload["frames"] if float(row["time_sec"]) == 2.0)
            self.assertEqual(repaired["regions_norm"], [manual])

    def test_frames_creator_repair_does_not_modify_first_party_hard_ad(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan_path = root / "case.plan.json"
            qa_path = root / "qa.json"
            output_path = root / "repaired.json"
            regions = [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}]
            source_frames = [
                {
                    "time_sec": time_sec,
                    "action": "keep_regions",
                    "regions_norm": regions,
                    "bbox_norm": regions[0],
                }
                for time_sec in (0.0, 8.0, 9.0)
            ]
            plan_path.write_text(json.dumps({"frames": source_frames}), encoding="utf-8")
            qa_path.write_text(
                json.dumps(
                    {
                        "issues": [
                            {
                                "start": 8.2,
                                "end": 9.0,
                                "type": "creator_identity_leak",
                                "suggested_action": "full_green",
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            args = argparse.Namespace(
                full_plan=str(plan_path),
                qa=str(qa_path),
                output=str(output_path),
                negative_profile=None,
                hard_ad_start_sec=8.0,
            )

            with mock.patch.object(repairs, "parse_args", return_value=args):
                self.assertEqual(repairs.main(), 0)

            payload = json.loads(output_path.read_text(encoding="utf-8"))
            self.assertEqual(payload["repair_changed_frames"], 0)
            self.assertEqual(payload["frames"], source_frames)

    def test_apply_full_video_plan_consumes_frames_payload(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan_path = root / "repaired.json"
            output_path = root / "fixed_case.mp4"
            original_path = root / "original.mp4"
            regions = [{"shape": "circle", "cx": 0.5, "cy": 0.4, "r": 0.15}]
            plan_path.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": regions,
                                "bbox_norm": None,
                            },
                            {
                                "time_sec": 1.0,
                                "action": "full_green",
                                "regions_norm": [],
                                "bbox_norm": None,
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )
            args = argparse.Namespace(
                original=str(original_path),
                full_plan=str(plan_path),
                output=str(output_path),
            )

            with mock.patch.object(apply_full_plan, "parse_args", return_value=args), mock.patch.object(
                apply_full_plan, "apply_plan"
            ) as apply_plan:
                self.assertEqual(apply_full_plan.main(), 0)

            sidecar = json.loads(output_path.with_suffix(".plan.json").read_text(encoding="utf-8"))
            self.assertEqual(sidecar["frames"][0]["action"], "keep_regions")
            self.assertEqual(sidecar["frames"][0]["regions_norm"], regions)
            apply_plan.assert_called_once()

    def test_apply_full_video_plan_preserves_source_card_metadata(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan_path = root / "safe_fallback.json"
            output_path = root / "fixed_case.mp4"
            original_path = root / "original.mp4"
            region = {
                "shape": "rect",
                "x": 0.1,
                "y": 0.2,
                "w": 0.4,
                "h": 0.3,
                "presentation": "source_card",
                "safe_fallback_id": "broll-fallback-1",
                "safe_fallback_reason": "background_leak",
            }
            plan_path.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [region],
                                "bbox_norm": None,
                                "safe_fallback": "source_card",
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            args = argparse.Namespace(
                original=str(original_path),
                full_plan=str(plan_path),
                output=str(output_path),
            )

            with mock.patch.object(apply_full_plan, "parse_args", return_value=args), mock.patch.object(
                apply_full_plan, "apply_plan"
            ):
                self.assertEqual(apply_full_plan.main(), 0)

            sidecar = json.loads(output_path.with_suffix(".plan.json").read_text(encoding="utf-8"))
            self.assertEqual(sidecar["frames"][0]["regions_norm"], [region])
            self.assertEqual(sidecar["frames"][0]["safe_fallback"], "source_card")

    def test_apply_full_video_plan_preserves_bbox_only_frame(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan_path = root / "repaired.json"
            output_path = root / "fixed_case.mp4"
            original_path = root / "original.mp4"
            bbox = {"x": 0.1, "y": 0.2, "w": 0.7, "h": 0.4}
            plan_path.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_bbox_raw",
                                "regions_norm": [],
                                "bbox_norm": bbox,
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            args = argparse.Namespace(
                original=str(original_path),
                full_plan=str(plan_path),
                output=str(output_path),
            )

            with mock.patch.object(apply_full_plan, "parse_args", return_value=args), mock.patch.object(
                apply_full_plan, "apply_plan"
            ):
                self.assertEqual(apply_full_plan.main(), 0)

            sidecar = json.loads(output_path.with_suffix(".plan.json").read_text(encoding="utf-8"))
            self.assertEqual(sidecar["frames"][0]["action"], "keep_regions")
            self.assertEqual(sidecar["frames"][0]["regions_norm"], [{"shape": "rect", **bbox}])

    def test_creator_full_green_wins_even_when_merged_flags_claim_material_present(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan_path = root / "plan.json"
            qa_path = root / "qa.json"
            output_path = root / "repaired.json"
            full_regions = [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}]
            smaller_regions = [{"shape": "rect", "x": 0.2, "y": 0.2, "w": 0.6, "h": 0.6}]
            plan_path.write_text(
                json.dumps(
                    {
                        "segments": [
                            {
                                "start": 0.0,
                                "end": 10.0,
                                "action": "keep_regions",
                                "reason": "fixture",
                                "regions_keyframes": [
                                    {"t": 0.0, "regions_norm": full_regions},
                                    {"t": 10.0, "regions_norm": full_regions},
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            qa_path.write_text(
                json.dumps(
                    {
                        "issues": [
                            {
                                "start": 5.0,
                                "end": 6.0,
                                "type": "background_leak",
                                "description": "ordinary boundary adjustment",
                                "suggested_action": "adjust_regions",
                                "background_present": True,
                                "material_present": True,
                                "safe_to_apply": True,
                                "suggested_regions_keyframes": [
                                    {"t": 5.0, "regions_norm": smaller_regions},
                                    {"t": 6.0, "regions_norm": smaller_regions},
                                ],
                            },
                            {
                                "start": 5.0,
                                "end": 6.0,
                                "type": "creator_identity_leak",
                                "description": "source Follow end card",
                                "suggested_action": "full_green",
                                "background_present": False,
                                "material_present": True,
                                "safe_to_apply": True,
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )
            args = argparse.Namespace(
                full_plan=str(plan_path),
                qa=str(qa_path),
                output=str(output_path),
                negative_profile=None,
                hard_ad_start_sec=None,
            )

            with mock.patch.object(repairs, "parse_args", return_value=args):
                self.assertEqual(repairs.main(), 0)

            payload = json.loads(output_path.read_text(encoding="utf-8"))
            creator_window = [
                segment
                for segment in payload["segments"]
                if float(segment["start"]) == 5.0 and float(segment["end"]) == 6.0
            ]
            self.assertEqual(len(creator_window), 1)
            self.assertEqual(creator_window[0]["action"], "full_green")
            self.assertEqual(creator_window[0]["regions_keyframes"], [])

    def test_creator_full_green_is_not_applied_inside_first_party_hard_ad(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            plan_path = root / "plan.json"
            qa_path = root / "qa.json"
            output_path = root / "repaired.json"
            regions = [{"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}]
            plan_path.write_text(
                json.dumps(
                    {
                        "segments": [
                            {
                                "start": 0.0,
                                "end": 10.0,
                                "action": "keep_regions",
                                "regions_keyframes": [
                                    {"t": 0.0, "regions_norm": regions},
                                    {"t": 10.0, "regions_norm": regions},
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            qa_path.write_text(
                json.dumps(
                    {
                        "issues": [
                            {
                                "start": 8.2,
                                "end": 9.0,
                                "type": "creator_identity_leak",
                                "suggested_action": "full_green",
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            args = argparse.Namespace(
                full_plan=str(plan_path),
                qa=str(qa_path),
                output=str(output_path),
                negative_profile=None,
                hard_ad_start_sec=8.0,
            )

            with mock.patch.object(repairs, "parse_args", return_value=args):
                self.assertEqual(repairs.main(), 0)

            payload = json.loads(output_path.read_text(encoding="utf-8"))
            self.assertEqual(payload["repair_changed_segments"], 0)
            self.assertEqual(payload["segments"][0]["action"], "keep_regions")


if __name__ == "__main__":
    unittest.main()
