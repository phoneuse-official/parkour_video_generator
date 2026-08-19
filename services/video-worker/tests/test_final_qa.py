from __future__ import annotations

import hashlib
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
from app.remix_source_admissibility import normalize_source_admissibility  # noqa: E402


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


def write_source_admissibility(
    report: Path,
    original: Path,
    *,
    content_end_sec: float = 10.0,
    summary: str = "admitted",
) -> dict[str, object]:
    payload: dict[str, object] = normalize_source_admissibility(
        {
            "admissible": True,
            "confidence": 100,
            "cleanExtractableBrollSecEstimate": content_end_sec,
            "cleanSegments": [
                {
                    "start": 0.0,
                    "end": content_end_sec,
                    "content": "Reviewed source B-roll content.",
                    "intrinsicContent": "All depicted pixels belong to the source.",
                    "excludedTemplateLayers": [],
                    "watermarkCheck": "none visible",
                    "geometryConfidence": 0,
                    "geometrySource": "provider",
                    "regionsKeyframes": [],
                }
            ],
            "blockingReasons": [],
            "summary": summary,
        },
        content_duration_sec=content_end_sec,
    )
    payload.update({
        "sourceSha256": hashlib.sha256(original.read_bytes()).hexdigest(),
        "sourceBytes": original.stat().st_size,
        "contentEndSec": content_end_sec,
        "watermarkCheck": "none visible",
    })
    report.write_text(json.dumps(payload), encoding="utf-8")
    return payload


class FullVideoFinalQaTests(unittest.TestCase):
    def test_cli_source_admissibility_report_is_loaded_as_reviewer_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            original = Path(tmp_dir) / "original.mp4"
            report = Path(tmp_dir) / "source-admissibility.json"
            original.write_bytes(b"current-original")
            write_source_admissibility(report, original)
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
                    args.source_admissibility_report,
                    original_path=original,
                    content_end_sec=10.0,
                )["watermarkCheck"],
                "none visible",
            )

    def test_cli_source_admissibility_report_overrides_legacy_environment(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            original = root / "original.mp4"
            explicit = root / "explicit.json"
            legacy = root / "legacy.json"
            original.write_bytes(b"current-original")
            write_source_admissibility(explicit, original, summary="explicit")
            write_source_admissibility(legacy, original, summary="legacy")

            with mock.patch.dict(
                os.environ,
                {"PROVEN_SOURCE_ADMISSIBILITY_REPORT": str(legacy)},
                clear=False,
            ):
                payload = final_qa.load_source_admissibility_evidence(
                    str(explicit),
                    original_path=original,
                    content_end_sec=10.0,
                )

            self.assertEqual(payload["summary"], "explicit")

    def test_selected_source_admissibility_report_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            original = root / "original.mp4"
            report = root / "source-admissibility.json"
            original.write_bytes(b"current-original")

            with self.assertRaisesRegex(RuntimeError, "report not found"):
                final_qa.load_source_admissibility_evidence(
                    str(report),
                    original_path=original,
                    content_end_sec=10.0,
                )
            with mock.patch.dict(
                os.environ,
                {"PROVEN_SOURCE_ADMISSIBILITY_REPORT": str(report)},
                clear=True,
            ):
                with self.assertRaisesRegex(RuntimeError, "report not found"):
                    final_qa.load_source_admissibility_evidence(
                        original_path=original,
                        content_end_sec=10.0,
                    )

            report.write_text("not-json", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "unreadable"):
                final_qa.load_source_admissibility_evidence(
                    str(report),
                    original_path=original,
                    content_end_sec=10.0,
                )

            payload = write_source_admissibility(report, original)
            for field, value in (
                ("contractVersion", 0),
                ("admissible", False),
                ("sourceSha256", "0" * 64),
                ("sourceBytes", original.stat().st_size + 1),
                ("contentEndSec", 9.0),
            ):
                with self.subTest(field=field):
                    mutated = dict(payload)
                    mutated[field] = value
                    report.write_text(json.dumps(mutated), encoding="utf-8")
                    with self.assertRaisesRegex(RuntimeError, "malformed, inadmissible"):
                        final_qa.load_source_admissibility_evidence(
                            str(report),
                            original_path=original,
                            content_end_sec=10.0,
                        )

    def test_absent_report_keeps_explicit_preflight_off_mode(self) -> None:
        with mock.patch.dict(
            os.environ,
            {"REMIX_SOURCE_ADMISSIBILITY_PREFLIGHT": "0"},
            clear=True,
        ):
            self.assertEqual(final_qa.load_source_admissibility_evidence(), {})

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
