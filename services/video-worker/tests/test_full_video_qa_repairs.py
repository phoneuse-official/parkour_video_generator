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


class FullVideoQaRepairTests(unittest.TestCase):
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
