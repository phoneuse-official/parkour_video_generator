from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

import run_full_video_targeted_audit as targeted  # noqa: E402


class TargetedAuditEvidenceTests(unittest.TestCase):
    def setUp(self) -> None:
        self._real_media_validator = targeted._validated_media_duration

        def fake_media_duration(path: Path, *, label: str) -> float:
            data = path.read_bytes()
            if data.startswith(b"bad-text-media"):
                raise RuntimeError(f"Targeted audit {label} is not a decodable video")
            if data.startswith(b"short-processed-media"):
                return 2.0
            return 5.0

        patcher = mock.patch.object(
            targeted,
            "_validated_media_duration",
            side_effect=fake_media_duration,
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def _inputs(self, root: Path) -> tuple[Path, Path, Path]:
        original = root / "original.mp4"
        plan = root / "plan.json"
        processed = root / "processed.mp4"
        original.write_bytes(b"original-video-bytes" * 32)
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
                                    "h": 0.5,
                                }
                            ],
                        },
                        {"time_sec": 5.0, "action": "full_green", "regions_norm": []},
                    ]
                }
            ),
            encoding="utf-8",
        )
        processed.write_bytes(b"processed-video-bytes" * 32)
        return original, plan, processed

    @staticmethod
    def _write_faststart_video(path: Path, *, duration: float = 4.0) -> None:
        subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=64x64:r=10",
                "-t",
                str(duration),
                "-c:v",
                "mpeg4",
                "-q:v",
                "5",
                "-movflags",
                "+faststart",
                str(path),
            ],
            check=True,
        )

    def test_missing_or_malformed_issues_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            original, plan, processed = self._inputs(Path(tmp))
            for payload in ({}, [], {"issues": None}, {"issues": ["not-an-object"]}):
                with self.subTest(payload=payload), self.assertRaisesRegex(
                    RuntimeError,
                    "JSON object|issues",
                ):
                    targeted.finalize_audit_payload(
                        payload,
                        mode="targeted-audit",
                        original=original,
                        plan=plan,
                        processed=processed,
                        focus_start=0.0,
                        focus_end=5.0,
                    )

    def test_malformed_explicit_negative_profile_stops_before_provider(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original, plan, processed = self._inputs(root)
            profile = root / "negative-profile.json"
            profile.write_text("{not-json", encoding="utf-8")
            args = argparse.Namespace(
                original=str(original),
                plan=str(plan),
                processed=str(processed),
                work_dir=str(root / "audit"),
                start=0.0,
                end=5.0,
                mode="targeted-audit",
                issue_description="",
                negative_profile=str(profile),
                manual_region_evidence=None,
                model="model",
                fallback_models="",
                reviewer_temperature=0.0,
            )
            with (
                mock.patch.object(targeted, "parse_args", return_value=args),
                mock.patch.object(
                    targeted,
                    "read_env_file",
                    return_value={
                        "HEYTOKEN_API_BASE": "https://provider.invalid",
                        "HEYTOKEN_API_KEY": "key",
                    },
                ),
                mock.patch.object(
                    targeted,
                    "video_duration",
                    return_value=(5.0, 1080, 1920, 30.0),
                ),
                mock.patch.object(targeted, "chat_completion") as provider,
            ):
                with self.assertRaisesRegex(RuntimeError, "malformed_negative_profile"):
                    targeted.main()
            provider.assert_not_called()

    def test_clean_provider_response_gets_explicit_hash_bound_pass(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            original, plan, processed = self._inputs(Path(tmp))
            binding = targeted.capture_artifact_binding(
                original=original,
                plan=plan,
                processed=processed,
            )
            review_key = targeted.review_artifact_key(
                binding,
                focus_start=0.0,
                focus_end=5.0,
            )
            result = targeted.finalize_audit_payload(
                {"issues": []},
                mode="targeted-audit",
                original=original,
                plan=plan,
                processed=processed,
                focus_start=0.0,
                focus_end=5.0,
                expected_binding=binding,
                review_key=review_key,
            )

            self.assertEqual(
                result["auditContractVersion"],
                targeted.TARGETED_AUDIT_CONTRACT_VERSION,
            )
            self.assertEqual(result["reviewMode"], "targeted-audit")
            self.assertIs(result["providerReview"], True)
            self.assertIs(result["fallback"], False)
            self.assertIs(result["pass"], True)
            self.assertEqual(result["focusStartSec"], 0.0)
            self.assertEqual(result["focusEndSec"], 5.0)
            self.assertEqual(result["reviewArtifactKey"], review_key)
            self.assertEqual(result["artifactBinding"], binding)
            self.assertEqual(binding["originalDurationSec"], 5.0)
            self.assertEqual(binding["processedDurationSec"], 5.0)

    def test_text_disguised_as_mp4_is_rejected_before_review(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            original, plan, processed = self._inputs(Path(tmp))
            original.write_text("this is text, not video", encoding="utf-8")
            with mock.patch.object(
                targeted,
                "_validated_media_duration",
                side_effect=self._real_media_validator,
            ):
                with self.assertRaisesRegex(RuntimeError, "decodable video|video frame"):
                    targeted.capture_artifact_binding(
                        original=original,
                        plan=plan,
                        processed=processed,
                    )

    def test_short_processed_video_cannot_cover_review_focus(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            original, plan, processed = self._inputs(Path(tmp))
            processed.write_bytes(b"short-processed-media")
            binding = targeted.capture_artifact_binding(
                original=original,
                plan=plan,
                processed=processed,
            )
            self.assertEqual(binding["processedDurationSec"], 2.0)
            with self.assertRaisesRegex(RuntimeError, "shorter than the reviewed focus"):
                targeted.finalize_audit_payload(
                    {"issues": []},
                    mode="targeted-audit",
                    original=original,
                    plan=plan,
                    processed=processed,
                    focus_start=0.0,
                    focus_end=5.0,
                    expected_binding=binding,
                )

    def test_faststart_tail_truncation_fails_media_and_review_clip_coverage(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original = root / "original.mp4"
            processed = root / "processed.mp4"
            plan = root / "plan.json"
            self._write_faststart_video(original)
            processed.write_bytes(original.read_bytes())
            plan.write_text('{"frames":[]}', encoding="utf-8")
            truncated = processed.read_bytes()
            processed.write_bytes(truncated[: int(len(truncated) * 0.58)])
            # faststart retains the full header duration and decodable prefix.
            self.assertAlmostEqual(targeted.video_duration(processed)[0], 4.0, places=1)

            with mock.patch.object(
                targeted,
                "_validated_media_duration",
                side_effect=self._real_media_validator,
            ):
                with self.assertRaisesRegex(RuntimeError, "decodes only through"):
                    targeted.capture_artifact_binding(
                        original=original,
                        plan=plan,
                        processed=processed,
                    )
                with self.assertRaisesRegex(RuntimeError, "decodes only through"):
                    targeted.validate_provider_review_clip(
                        processed,
                        expected_duration_sec=4.0,
                        label="truncated review clip",
                    )

    def test_issue_or_repair_plan_response_never_gets_clean_pass(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            original, plan, processed = self._inputs(Path(tmp))
            common = {
                "original": original,
                "plan": plan,
                "processed": processed,
                "focus_start": 0.0,
                "focus_end": 5.0,
            }
            issue_result = targeted.finalize_audit_payload(
                {"issues": [{"type": "background_leak"}]},
                mode="targeted-audit",
                **common,
            )
            repair_result = targeted.finalize_audit_payload(
                {"issues": []},
                mode="repair-plan",
                **common,
            )
            self.assertIs(issue_result["pass"], False)
            self.assertIs(repair_result["pass"], False)
            self.assertIs(issue_result["providerReview"], True)
            self.assertIs(repair_result["providerReview"], True)

    def test_mismatched_review_key_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            original, plan, processed = self._inputs(Path(tmp))
            with self.assertRaisesRegex(RuntimeError, "review key"):
                targeted.finalize_audit_payload(
                    {"issues": []},
                    mode="targeted-audit",
                    original=original,
                    plan=plan,
                    processed=processed,
                    focus_start=0.0,
                    focus_end=5.0,
                    review_key="not-the-artifact-bound-key",
                )

    def test_guard_rejects_drift_before_provider_call(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            original, plan, processed = self._inputs(Path(tmp))
            binding = targeted.capture_artifact_binding(
                original=original,
                plan=plan,
                processed=processed,
            )
            plan.write_text('{"frames":[]}', encoding="utf-8")
            with mock.patch.object(targeted, "chat_completion") as provider:
                with self.assertRaisesRegex(RuntimeError, "before the provider call"):
                    targeted.guarded_provider_review(
                        [],
                        "https://provider.invalid",
                        "key",
                        ["model"],
                        expected_binding=binding,
                        original=original,
                        plan=plan,
                        processed=processed,
                        timeout_sec=1,
                        temperature=0.0,
                    )
            provider.assert_not_called()

    def test_guard_rejects_drift_during_provider_call(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            original, plan, processed = self._inputs(Path(tmp))
            binding = targeted.capture_artifact_binding(
                original=original,
                plan=plan,
                processed=processed,
            )

            def mutate_processed(*_args: object, **_kwargs: object) -> str:
                processed.write_bytes(b"changed-while-provider-was-running")
                return '{"issues":[]}'

            with mock.patch.object(
                targeted,
                "chat_completion",
                side_effect=mutate_processed,
            ) as provider:
                with self.assertRaisesRegex(RuntimeError, "during the provider call"):
                    targeted.guarded_provider_review(
                        [],
                        "https://provider.invalid",
                        "key",
                        ["model"],
                        expected_binding=binding,
                        original=original,
                        plan=plan,
                        processed=processed,
                        timeout_sec=1,
                        temperature=0.0,
                    )
            provider.assert_called_once()

    def test_review_key_changes_with_artifact_or_focus(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            original, plan, processed = self._inputs(Path(tmp))
            binding = targeted.capture_artifact_binding(
                original=original,
                plan=plan,
                processed=processed,
            )
            first = targeted.review_artifact_key(
                binding,
                focus_start=0.0,
                focus_end=5.0,
            )
            focused = targeted.review_artifact_key(
                binding,
                focus_start=1.0,
                focus_end=5.0,
            )
            processed.write_bytes(b"new-processed-video" * 32)
            changed_binding = targeted.capture_artifact_binding(
                original=original,
                plan=plan,
                processed=processed,
            )
            changed = targeted.review_artifact_key(
                changed_binding,
                focus_start=0.0,
                focus_end=5.0,
            )
            changed_duration_binding = dict(binding)
            changed_duration_binding["processedDurationSec"] = 4.8
            duration_changed = targeted.review_artifact_key(
                changed_duration_binding,
                focus_start=0.0,
                focus_end=5.0,
            )
            self.assertNotEqual(first, focused)
            self.assertNotEqual(first, changed)
            self.assertNotEqual(first, duration_changed)

    def test_main_rebuilds_every_review_artifact_under_hash_key(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original, plan, processed = self._inputs(root)
            work_dir = root / "audit"
            expected_binding = targeted.capture_artifact_binding(
                original=original,
                plan=plan,
                processed=processed,
            )
            expected_review_key = targeted.review_artifact_key(
                expected_binding,
                focus_start=0.0,
                focus_end=5.0,
            )
            review_dir = work_dir / "review_inputs" / expected_review_key
            review_dir.mkdir(parents=True)
            for filename in (
                "original_review.mp4",
                "overlay_review.mp4",
                "processed_review.mp4",
                "processed_upper_review.mp4",
                "overlay_review_full.mp4",
                "processed_upper_review_full.mp4",
            ):
                (review_dir / filename).write_bytes(b"stale-cache-sentinel")
            args = argparse.Namespace(
                original=str(original),
                plan=str(plan),
                processed=str(processed),
                work_dir=str(work_dir),
                start=0.0,
                end=5.0,
                mode="targeted-audit",
                issue_description="",
                negative_profile=None,
                manual_region_evidence=None,
                model="model",
                fallback_models="",
                reviewer_temperature=0.0,
            )
            with (
                mock.patch.object(targeted, "parse_args", return_value=args),
                mock.patch.object(
                    targeted,
                    "read_env_file",
                    return_value={
                        "HEYTOKEN_API_BASE": "https://provider.invalid",
                        "HEYTOKEN_API_KEY": "key",
                    },
                ),
                mock.patch.object(
                    targeted,
                    "video_duration",
                    return_value=(5.0, 1080, 1920, 30.0),
                ),
                mock.patch.object(targeted, "model_sequence", return_value=["model"]),
                mock.patch.object(targeted, "build_learning_prompt_block", return_value=""),
                mock.patch.object(targeted, "extract_clip") as extract,
                mock.patch.object(targeted, "render_full_overlay_review") as overlay,
                mock.patch.object(targeted, "render_cropped_review") as cropped,
                mock.patch.object(targeted, "validate_provider_review_clip") as validate_clip,
                mock.patch.object(targeted, "video_content", return_value={"type": "video"}),
                mock.patch.object(
                    targeted,
                    "guarded_provider_review",
                    return_value='{"issues":[]}',
                ) as provider,
            ):
                self.assertEqual(targeted.main(), 0)

            self.assertEqual(extract.call_count, 4)
            overlay.assert_called_once()
            cropped.assert_called_once()
            self.assertEqual(validate_clip.call_count, 4)
            self.assertTrue(
                all(
                    call.kwargs["expected_duration_sec"] == 5.0
                    for call in validate_clip.call_args_list
                )
            )
            review_paths = [Path(call.args[1]) for call in extract.call_args_list]
            self.assertTrue(
                all("review_inputs" in path.parts for path in review_paths),
                review_paths,
            )
            self.assertEqual(len({path.parent for path in review_paths}), 1)
            self.assertEqual(
                provider.call_args.kwargs["expected_binding"],
                expected_binding,
            )
            report_path = work_dir / "processed_targeted_audit.json"
            report = json.loads(report_path.read_text(encoding="utf-8"))
            self.assertIs(report["providerReview"], True)
            self.assertIs(report["pass"], True)
            self.assertEqual(report["artifactBinding"], expected_binding)
            self.assertEqual(report["reviewArtifactKey"], expected_review_key)


if __name__ == "__main__":
    unittest.main()
