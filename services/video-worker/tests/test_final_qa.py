from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import cv2
import numpy as np


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

import run_full_video_final_qa as final_qa  # noqa: E402


def write_solid_video(path: Path, color_bgr: tuple[int, int, int], frames: int = 4) -> None:
    writer = cv2.VideoWriter(
        str(path),
        cv2.VideoWriter_fourcc(*"mp4v"),
        2.0,
        (64, 96),
    )
    assert writer.isOpened()
    try:
        frame = np.zeros((96, 64, 3), dtype=np.uint8)
        frame[:, :] = color_bgr
        for _ in range(frames):
            writer.write(frame)
    finally:
        writer.release()


class FullVideoFinalQaTests(unittest.TestCase):
    def test_cli_source_admissibility_report_is_loaded_as_reviewer_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            report = Path(tmp_dir) / "source-admissibility.json"
            report.write_text(
                json.dumps(
                    {
                        "contractVersion": 3,
                        "watermarkCheck": "none visible",
                        "cleanSegments": [{"start": 0.0, "end": 2.0}],
                    }
                ),
                encoding="utf-8",
            )
            argv = [
                "run_full_video_final_qa.py",
                "--original",
                "original.mp4",
                "--plan",
                "plan.json",
                "--processed",
                "processed.mp4",
                "--work-dir",
                "qa",
                "--source-admissibility-report",
                str(report),
            ]

            with mock.patch.object(sys, "argv", argv):
                args = final_qa.parse_args()

            self.assertEqual(args.source_admissibility_report, str(report))
            self.assertEqual(
                final_qa.load_source_admissibility_evidence(
                    args.source_admissibility_report
                )["watermarkCheck"],
                "none visible",
            )

    def test_cli_source_admissibility_report_overrides_legacy_environment(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            explicit = root / "explicit.json"
            legacy = root / "legacy.json"
            explicit.write_text('{"summary":"explicit"}', encoding="utf-8")
            legacy.write_text('{"summary":"legacy"}', encoding="utf-8")

            with mock.patch.dict(
                os.environ,
                {"PROVEN_SOURCE_ADMISSIBILITY_REPORT": str(legacy)},
                clear=False,
            ):
                payload = final_qa.load_source_admissibility_evidence(str(explicit))

            self.assertEqual(payload["summary"], "explicit")

    def test_final_qa_mode_does_not_require_repair_only_lower_right_review(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            original = root / "original.mp4"
            processed = root / "processed.mp4"
            plan = root / "plan.json"
            work_dir = root / "qa"
            write_solid_video(original, (0, 0, 255))
            write_solid_video(processed, (255, 0, 0))
            plan.write_text(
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
                                        "w": 0.8,
                                        "h": 0.8,
                                    }
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            argv = [
                "run_full_video_final_qa.py",
                "--original",
                str(original),
                "--plan",
                str(plan),
                "--processed",
                str(processed),
                "--work-dir",
                str(work_dir),
            ]

            with mock.patch.object(sys, "argv", argv), mock.patch.dict(
                os.environ,
                {
                    "HEYTOKEN_API_BASE": "https://example.test/v1",
                    "HEYTOKEN_API_KEY": "test-key",
                    "PROVEN_FINAL_QA_LLM": "0",
                },
                clear=False,
            ):
                self.assertEqual(final_qa.main(), 0)

            qa_path = work_dir / "processed_full_video_final_qa.json"
            self.assertTrue(qa_path.exists())
            self.assertTrue(json.loads(qa_path.read_text(encoding="utf-8"))["fallback"])

    def test_terminal_mode_uses_its_contract_and_scopes_official_ad_content(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            original = root / "original.mp4"
            processed = root / "processed.mp4"
            plan = root / "plan.json"
            work_dir = root / "qa"
            write_solid_video(original, (0, 0, 255))
            write_solid_video(processed, (0, 255, 0))
            plan.write_text(
                json.dumps(
                    {
                        "duration_sec": 2.0,
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "full_green",
                                "regions_norm": [],
                                "safe_fallback": "terminal_omit",
                            },
                            {
                                "time_sec": 1.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}
                                ],
                            },
                        ],
                    }
                ),
                encoding="utf-8",
            )
            argv = [
                "run_full_video_final_qa.py",
                "--original",
                str(original),
                "--plan",
                str(plan),
                "--processed",
                str(processed),
                "--work-dir",
                str(work_dir),
                "--mode",
                "terminal-no-broll-qa",
                "--hard-ad-start-sec",
                "1.0",
            ]
            captured_prompt: list[object] = []

            def review(content, *_args, **_kwargs):
                captured_prompt.extend(content)
                return json.dumps(
                    {
                        "pass": False,
                        "issues": [
                            {"start": 0.2, "end": 0.8, "type": "missing_material"},
                            {"start": 1.0, "end": 2.0, "type": "background_leak"},
                        ],
                    }
                )

            with (
                mock.patch.object(sys, "argv", argv),
                mock.patch.dict(
                    os.environ,
                    {
                        "HEYTOKEN_API_BASE": "https://example.test/v1",
                        "HEYTOKEN_API_KEY": "test-key",
                        "PROVEN_FINAL_QA_LLM": "1",
                    },
                    clear=False,
                ),
                mock.patch.object(final_qa, "chat_completion", side_effect=review),
            ):
                self.assertEqual(final_qa.main(), 0)

            prompt_text = " ".join(
                str(item.get("text") or "")
                for item in captured_prompt
                if isinstance(item, dict) and item.get("type") == "text"
            )
            self.assertIn("TERMINAL NO-B-ROLL CONTRACT", prompt_text)
            payload = json.loads(
                (work_dir / "processed_full_video_final_qa.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(
                [issue["type"] for issue in payload["issues"]],
                ["missing_material"],
            )
            self.assertEqual(
                payload["meta"]["terminal_no_broll_qa_contract_version"], 1
            )


if __name__ == "__main__":
    unittest.main()
