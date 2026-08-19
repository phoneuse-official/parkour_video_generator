from __future__ import annotations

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

from app import quality_loop  # noqa: E402


class QualityLoopAuditCacheTests(unittest.TestCase):
    def setUp(self) -> None:
        self._real_media_validator = quality_loop._validated_audit_media_duration

        def fake_media_duration(path: Path, *, label: str) -> float:
            data = path.read_bytes()
            if data.startswith(b"bad-text-media"):
                raise ValueError(f"{label} is not a decodable video")
            if data.startswith(b"short-processed-media"):
                return 2.0
            return 5.0

        patcher = mock.patch.object(
            quality_loop,
            "_validated_audit_media_duration",
            side_effect=fake_media_duration,
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_issue_windows_cover_every_valid_repair_not_only_first_three(self) -> None:
        issues = [
            {
                "start": float(index * 2),
                "end": float(index * 2) + 0.5,
                "severity": "high" if index % 2 else "medium",
            }
            for index in range(5)
        ]
        issues.extend(
            [
                {"start": "not-a-number", "end": 2.0},
                {"start": float("nan"), "end": 3.0},
            ]
        )

        windows = quality_loop.build_issue_windows(
            issues,
            duration_sec=12.0,
            padding_sec=0.1,
        )

        self.assertEqual(len(windows), 5)
        self.assertEqual(windows[0], (0.0, 0.6))
        self.assertEqual(windows[-1], (7.9, 8.6))

    def test_focus_duration_uses_same_resolver_as_targeted_audit(self) -> None:
        source = Path("source.mp4")
        with mock.patch.object(
            quality_loop,
            "video_duration",
            return_value=(4.967, 1080, 1920, 30.0),
        ) as resolver:
            self.assertEqual(quality_loop.probe_duration(source), 4.967)
        resolver.assert_called_once_with(source)

    def _inputs(self, root: Path) -> tuple[Path, Path, Path]:
        original = root / "source.mp4"
        plan = root / "plan.json"
        processed = root / "processed.mp4"
        original.write_bytes(b"source-video" * 64)
        plan.write_text(
            json.dumps(
                {
                    "segments": [
                        {
                            "start": 0.0,
                            "end": 5.0,
                            "action": "keep_regions",
                            "regions_keyframes": [],
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )
        processed.write_bytes(b"processed-video" * 64)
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
                "color=c=green:s=64x64:r=10",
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

    def _audit_payload(
        self,
        *,
        original: Path,
        plan: Path,
        processed: Path,
        negative_profile: Path | None = None,
        issues: list[dict[str, object]] | None = None,
        focus_start: float = 0.0,
        focus_end: float = 5.0,
    ) -> dict[str, object]:
        issue_rows = [] if issues is None else issues
        binding = quality_loop.targeted_audit_artifact_binding(
            original=original,
            plan=plan,
            processed=processed,
            negative_profile=negative_profile,
        )
        return {
            "auditContractVersion": quality_loop.TARGETED_AUDIT_CONTRACT_VERSION,
            "reviewMode": "targeted-audit",
            "providerReview": True,
            "fallback": False,
            "pass": not issue_rows,
            "issues": issue_rows,
            "focusStartSec": focus_start,
            "focusEndSec": focus_end,
            "reviewArtifactKey": quality_loop._targeted_audit_review_key(
                binding,
                focus_start=focus_start,
                focus_end=focus_end,
            ),
            "artifactBinding": binding,
        }

    def _write_current_profile(self, path: Path, original: Path) -> Path:
        fingerprint = quality_loop._file_fingerprint(original)
        path.write_text(
            json.dumps(
                {
                    "contractVersion": "negative-profile.v2",
                    "evidencePolicyVersion": 2,
                    "timeUnit": "seconds",
                    "sourceBinding": {
                        "sha256": fingerprint["sha256"],
                        "bytes": fingerprint["bytes"],
                        "durationSec": 5.0,
                    },
                    "subtitle_tracks": [],
                    "character_tracks": [],
                }
            ),
            encoding="utf-8",
        )
        return path

    def test_only_current_hash_bound_audit_is_reusable(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original, plan, processed = self._inputs(root)
            audit_path = root / "audit.json"
            audit_path.write_text(
                json.dumps(
                    self._audit_payload(
                        original=original,
                        plan=plan,
                        processed=processed,
                    )
                ),
                encoding="utf-8",
            )
            self.assertIsNotNone(
                quality_loop.load_reusable_targeted_audit(
                    audit_path,
                    original=original,
                    plan=plan,
                    processed=processed,
                    focus_start=0.0,
                    focus_end=5.0,
                )
            )

    def test_non_video_media_and_short_processed_output_reject_cache(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original, plan, processed = self._inputs(root)
            audit_path = root / "audit.json"
            audit_path.write_text(
                json.dumps(
                    self._audit_payload(
                        original=original,
                        plan=plan,
                        processed=processed,
                    )
                ),
                encoding="utf-8",
            )
            original.write_bytes(b"bad-text-media")
            self.assertIsNone(
                quality_loop.load_reusable_targeted_audit(
                    audit_path,
                    original=original,
                    plan=plan,
                    processed=processed,
                    focus_start=0.0,
                    focus_end=5.0,
                )
            )

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original, plan, processed = self._inputs(root)
            processed.write_bytes(b"short-processed-media")
            audit_path = root / "audit.json"
            audit_path.write_text(
                json.dumps(
                    self._audit_payload(
                        original=original,
                        plan=plan,
                        processed=processed,
                    )
                ),
                encoding="utf-8",
            )
            self.assertIsNone(
                quality_loop.load_reusable_targeted_audit(
                    audit_path,
                    original=original,
                    plan=plan,
                    processed=processed,
                    focus_start=0.0,
                    focus_end=5.0,
                )
            )

    def test_consumer_rejects_exactly_bound_faststart_with_truncated_tail(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original = root / "original.mp4"
            processed = root / "processed.mp4"
            plan = root / "plan.json"
            self._write_faststart_video(original)
            processed.write_bytes(original.read_bytes())
            plan.write_text('{"segments":[]}', encoding="utf-8")
            truncated = processed.read_bytes()
            processed.write_bytes(truncated[: int(len(truncated) * 0.58)])
            self.assertAlmostEqual(quality_loop.video_duration(processed)[0], 4.0, places=1)

            original_fp = quality_loop._file_fingerprint(original)
            plan_fp = quality_loop._file_fingerprint(plan)
            processed_fp = quality_loop._file_fingerprint(processed)
            binding = {
                "originalSha256": original_fp["sha256"],
                "originalBytes": original_fp["bytes"],
                "originalDurationSec": 4.0,
                "planSha256": plan_fp["sha256"],
                "planBytes": plan_fp["bytes"],
                "processedSha256": processed_fp["sha256"],
                "processedBytes": processed_fp["bytes"],
                "processedDurationSec": 4.0,
            }
            payload = {
                "auditContractVersion": quality_loop.TARGETED_AUDIT_CONTRACT_VERSION,
                "reviewMode": "targeted-audit",
                "providerReview": True,
                "fallback": False,
                "pass": True,
                "issues": [],
                "focusStartSec": 0.0,
                "focusEndSec": 4.0,
                "reviewArtifactKey": quality_loop._targeted_audit_review_key(
                    binding,
                    focus_start=0.0,
                    focus_end=4.0,
                ),
                "artifactBinding": binding,
            }
            with mock.patch.object(
                quality_loop,
                "_validated_audit_media_duration",
                side_effect=self._real_media_validator,
            ):
                self.assertFalse(
                    quality_loop.targeted_audit_payload_is_reusable(
                        payload,
                        original=original,
                        plan=plan,
                        processed=processed,
                        focus_start=0.0,
                        focus_end=4.0,
                    )
                )

    def test_source_plan_and_processed_drift_each_reject_cache(self) -> None:
        for changed_name in ("original", "plan", "processed"):
            with self.subTest(changed_name=changed_name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                original, plan, processed = self._inputs(root)
                audit_path = root / "audit.json"
                audit_path.write_text(
                    json.dumps(
                        self._audit_payload(
                            original=original,
                            plan=plan,
                            processed=processed,
                        )
                    ),
                    encoding="utf-8",
                )
                changed_path = {
                    "original": original,
                    "plan": plan,
                    "processed": processed,
                }[changed_name]
                changed_path.write_bytes(f"changed-{changed_name}".encode("utf-8"))

                self.assertIsNone(
                    quality_loop.load_reusable_targeted_audit(
                        audit_path,
                        original=original,
                        plan=plan,
                        processed=processed,
                        focus_start=0.0,
                        focus_end=5.0,
                    )
                )

    def test_legacy_or_malformed_audit_is_not_reusable(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original, plan, processed = self._inputs(root)
            audit_path = root / "audit.json"
            payloads: list[object] = [
                {"issues": []},
                {},
                {"auditContractVersion": 1, "issues": None},
                self._audit_payload(
                    original=original,
                    plan=plan,
                    processed=processed,
                    focus_end=4.0,
                ),
            ]
            for payload in payloads:
                with self.subTest(payload=payload):
                    audit_path.write_text(json.dumps(payload), encoding="utf-8")
                    self.assertIsNone(
                        quality_loop.load_reusable_targeted_audit(
                            audit_path,
                            original=original,
                            plan=plan,
                            processed=processed,
                            focus_start=0.0,
                            focus_end=5.0,
                        )
                    )

    def test_frame_plan_conversion_is_regenerated_after_plan_change(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            frame_plan = root / "frames.json"
            frame_plan.write_text(
                json.dumps(
                    {
                        "frame_size": [720, 1280],
                        "frames": [
                            {"time_sec": 0.0, "action": "full_green"},
                            {"time_sec": 5.0, "action": "full_green"},
                        ],
                    }
                ),
                encoding="utf-8",
            )
            converted = quality_loop.ensure_segment_plan(frame_plan, root, 5.0)
            first_bytes = converted.read_bytes()
            frame_plan.write_text(
                json.dumps(
                    {
                        "frame_size": [720, 1280],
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
                            {"time_sec": 5.0, "action": "full_green"},
                        ],
                    }
                ),
                encoding="utf-8",
            )
            self.assertEqual(
                quality_loop.ensure_segment_plan(frame_plan, root, 5.0),
                converted,
            )
            self.assertNotEqual(converted.read_bytes(), first_bytes)

    def test_global_calibration_requires_a_full_rerender_audit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original, plan, processed = self._inputs(root)
            calls = 0

            def runner(args: list[str], **_kwargs: object) -> str:
                nonlocal calls
                calls += 1
                self.assertEqual(Path(args[1]), quality_loop.RUN_FULL_VIDEO_TARGETED_AUDIT)
                start = round(float(args[args.index("--start") + 1]), 3)
                end = round(float(args[args.index("--end") + 1]), 3)
                # The repair window is clean, but an unrelated boundary that
                # the global calibrator touched still regressed.
                issues = [] if calls == 1 else [
                    {
                        "type": "wrong_region",
                        "start": 4.0,
                        "end": 4.4,
                        "description": "regression outside the repair window",
                    }
                ]
                audit_dir = Path(args[args.index("--work-dir") + 1])
                audit_dir.mkdir(parents=True, exist_ok=True)
                audit_path = audit_dir / f"{processed.stem}_targeted_audit.json"
                audit_path.write_text(
                    json.dumps(
                        self._audit_payload(
                            original=original,
                            plan=plan,
                            processed=processed,
                            issues=issues,
                            focus_start=start,
                            focus_end=end,
                        )
                    ),
                    encoding="utf-8",
                )
                return json.dumps({"audit": str(audit_path)})

            with (
                mock.patch.object(quality_loop, "probe_duration", return_value=5.0),
                mock.patch.object(quality_loop, "run_process", side_effect=runner),
            ):
                summary = quality_loop.verify_repaired_windows(
                    root,
                    original=original,
                    plan_path=plan,
                    processed=processed,
                    negative_profile_path=None,
                    source_issues=[{"start": 1.0, "end": 2.0, "severity": "high"}],
                )

            self.assertEqual(calls, 2)
            self.assertTrue(summary["full_video_audited"])
            self.assertEqual(summary["full_video_issue_count"], 1)
            self.assertEqual(summary["issue_count_after"], 1)

    def _fake_postprocess_runner(
        self,
        *,
        original: Path,
        plan: Path,
        processed: Path,
        issues: list[dict[str, object]],
        counters: dict[str, int],
    ):
        def run(args: list[str], **_kwargs: object) -> str:
            script = Path(args[1])
            if script == quality_loop.RUN_FULL_VIDEO_NEGATIVE_PROFILE:
                counters["profile"] += 1
                profile_dir = Path(args[args.index("--work-dir") + 1])
                profile = self._write_current_profile(
                    profile_dir / f"{original.stem}_negative_profile.json",
                    original,
                )
                return json.dumps({"profile": str(profile)})
            if script == quality_loop.RUN_FULL_VIDEO_TARGETED_AUDIT:
                counters["audit"] += 1
                audit_dir = Path(args[args.index("--work-dir") + 1])
                audit_dir.mkdir(parents=True, exist_ok=True)
                audit_path = audit_dir / f"{processed.stem}_targeted_audit.json"
                negative_profile = (
                    Path(args[args.index("--negative-profile") + 1])
                    if "--negative-profile" in args
                    else None
                )
                audit_path.write_text(
                    json.dumps(
                        self._audit_payload(
                            original=original,
                            plan=plan,
                            processed=processed,
                            negative_profile=negative_profile,
                            issues=issues,
                        )
                    ),
                    encoding="utf-8",
                )
                return json.dumps({"audit": str(audit_path)})
            if script == quality_loop.RUN_APPLY_FULL_VIDEO_QA_REPAIRS:
                counters["repair"] += 1
                self.assertEqual(
                    args[args.index("--original") + 1],
                    str(original),
                )
                output = Path(args[args.index("--output") + 1])
                output.write_text(
                    json.dumps({"repair_changed_segments": 1, "segments": []}),
                    encoding="utf-8",
                )
                return ""
            if script == quality_loop.RUN_CALIBRATE_KEEP_TRANSITIONS:
                counters["calibrate"] += 1
                output = Path(args[args.index("--output") + 1])
                output.write_text(json.dumps({"segments": []}), encoding="utf-8")
                return ""
            if script == quality_loop.RUN_APPLY_FULL_VIDEO_PLAN:
                counters["render"] += 1
                output = Path(args[args.index("--output") + 1])
                output.write_bytes(b"rerendered-video")
                output.with_suffix(".plan.json").write_text(
                    json.dumps({"frames": []}),
                    encoding="utf-8",
                )
                return ""
            raise AssertionError(f"Unexpected subprocess: {args}")

        return run

    def test_malformed_profile_and_legacy_audit_rebuild_all_dependents(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original, plan, processed = self._inputs(root)
            (root / f"{original.stem}_negative_profile.json").write_text(
                "{not-json",
                encoding="utf-8",
            )
            audit_dir = root / f"{processed.stem}_targeted_audit_v1"
            audit_dir.mkdir()
            (audit_dir / f"{processed.stem}_targeted_audit.json").write_text(
                '{"issues":[]}',
                encoding="utf-8",
            )
            issues = [
                {
                    "start": 1.0,
                    "end": 2.0,
                    "severity": "high",
                    "type": "background_leak",
                }
            ]
            counters = {"profile": 0, "audit": 0, "repair": 0, "calibrate": 0, "render": 0}
            runner = self._fake_postprocess_runner(
                original=original,
                plan=plan,
                processed=processed,
                issues=issues,
                counters=counters,
            )
            with (
                mock.patch.object(quality_loop, "probe_duration", return_value=5.0),
                mock.patch.object(quality_loop, "run_process", side_effect=runner),
                mock.patch.object(
                    quality_loop,
                    "verify_repaired_windows",
                    return_value={"issue_count_after": 0, "summary": "verify.json"},
                ),
            ):
                quality_loop.run_case_plan_postprocess(
                    root,
                    original=original,
                    plan_path=plan,
                    current_video=processed,
                    current_score_path=None,
                    api_base="unused",
                    api_key="unused",
                )

            self.assertEqual(
                counters,
                {"profile": 1, "audit": 1, "repair": 1, "calibrate": 1, "render": 1},
            )

    def test_changed_audit_invalidates_repair_calibration_and_render_cache(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original, plan, processed = self._inputs(root)
            negative_profile = self._write_current_profile(
                root / f"{original.stem}_negative_profile.json",
                original,
            )
            audit_dir = root / f"{processed.stem}_targeted_audit_v1"
            audit_dir.mkdir()
            audit_path = audit_dir / f"{processed.stem}_targeted_audit.json"
            issues = [
                {
                    "start": 1.0,
                    "end": 2.0,
                    "severity": "high",
                    "type": "background_leak",
                    "description": "first provider verdict",
                }
            ]
            audit_path.write_text(
                json.dumps(
                    self._audit_payload(
                        original=original,
                        plan=plan,
                        processed=processed,
                        negative_profile=negative_profile,
                        issues=issues,
                    )
                ),
                encoding="utf-8",
            )
            counters = {"profile": 0, "audit": 0, "repair": 0, "calibrate": 0, "render": 0}
            runner = self._fake_postprocess_runner(
                original=original,
                plan=plan,
                processed=processed,
                issues=issues,
                counters=counters,
            )
            patches = (
                mock.patch.object(quality_loop, "probe_duration", return_value=5.0),
                mock.patch.object(quality_loop, "run_process", side_effect=runner),
                mock.patch.object(
                    quality_loop,
                    "verify_repaired_windows",
                    return_value={"issue_count_after": 0, "summary": "verify.json"},
                ),
            )
            with patches[0], patches[1], patches[2]:
                for _ in range(2):
                    quality_loop.run_case_plan_postprocess(
                        root,
                        original=original,
                        plan_path=plan,
                        current_video=processed,
                        current_score_path=None,
                        api_base="unused",
                        api_key="unused",
                    )

                self.assertEqual(
                    counters,
                    {"profile": 0, "audit": 0, "repair": 1, "calibrate": 1, "render": 1},
                )

                changed_issues = [dict(issues[0], description="changed provider verdict")]
                audit_path.write_text(
                    json.dumps(
                        self._audit_payload(
                            original=original,
                            plan=plan,
                            processed=processed,
                            negative_profile=negative_profile,
                            issues=changed_issues,
                        )
                    ),
                    encoding="utf-8",
                )
                quality_loop.run_case_plan_postprocess(
                    root,
                    original=original,
                    plan_path=plan,
                    current_video=processed,
                    current_score_path=None,
                    api_base="unused",
                    api_key="unused",
                )

            self.assertEqual(
                counters,
                {"profile": 0, "audit": 0, "repair": 2, "calibrate": 2, "render": 2},
            )

    def test_invalid_rebuilt_profile_stops_before_audit_or_repair(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original, plan, processed = self._inputs(root)
            profile = root / f"{original.stem}_negative_profile.json"
            profile.write_text("{}", encoding="utf-8")
            calls: list[Path] = []

            def invalid_profile_runner(args: list[str], **_kwargs: object) -> str:
                script = Path(args[1])
                calls.append(script)
                self.assertEqual(script, quality_loop.RUN_FULL_VIDEO_NEGATIVE_PROFILE)
                profile.write_text("{}", encoding="utf-8")
                return json.dumps({"profile": str(profile)})

            with (
                mock.patch.object(quality_loop, "probe_duration", return_value=5.0),
                mock.patch.object(
                    quality_loop,
                    "run_process",
                    side_effect=invalid_profile_runner,
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, "current v2 profile"):
                    quality_loop.run_case_plan_postprocess(
                        root,
                        original=original,
                        plan_path=plan,
                        current_video=processed,
                        current_score_path=None,
                        api_base="unused",
                        api_key="unused",
                    )

            self.assertEqual(calls, [quality_loop.RUN_FULL_VIDEO_NEGATIVE_PROFILE])

    def test_clean_bound_audit_returns_base_without_running_repairs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original, plan, processed = self._inputs(root)
            counters = {"profile": 0, "audit": 0, "repair": 0, "calibrate": 0, "render": 0}
            runner = self._fake_postprocess_runner(
                original=original,
                plan=plan,
                processed=processed,
                issues=[],
                counters=counters,
            )
            with (
                mock.patch.object(quality_loop, "probe_duration", return_value=5.0),
                mock.patch.object(quality_loop, "run_process", side_effect=runner),
                mock.patch.object(quality_loop, "verify_repaired_windows") as verify,
            ):
                result = quality_loop.run_case_plan_postprocess(
                    root,
                    original=original,
                    plan_path=plan,
                    current_video=processed,
                    current_score_path=None,
                    api_base="unused",
                    api_key="unused",
                )

            self.assertIs(result["no_repair_needed"], True)
            self.assertIs(result["verified_clean_audit"], True)
            self.assertEqual(result["issue_count"], 0)
            self.assertEqual(result["video"], str(processed))
            self.assertEqual(
                counters,
                {"profile": 1, "audit": 1, "repair": 0, "calibrate": 0, "render": 0},
            )
            verify.assert_not_called()

    def _write_base_quality_summary(self, root: Path) -> Path:
        original, plan, processed = self._inputs(root)
        score = root / "score.json"
        score.write_text(
            json.dumps({"overall_score": 95.0, "frames": []}),
            encoding="utf-8",
        )
        (root / "base_case_only_pipeline_summary.json").write_text(
            json.dumps(
                {
                    "shortcode": "base",
                    "original": str(original),
                    "plan_v1": str(plan),
                    "video_v1": str(processed),
                    "score_v1": str(score),
                }
            ),
            encoding="utf-8",
        )
        return original

    def test_quality_loop_fails_closed_on_postprocess_error_or_known_issues(self) -> None:
        cases: tuple[tuple[str, object, str], ...] = (
            (
                "exception",
                RuntimeError("provider verification exploded"),
                "verification failed",
            ),
            (
                "known-issues",
                {"accepted": False, "issue_count": 2},
                "did not converge",
            ),
        )
        for name, outcome, message in cases:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                original = self._write_base_quality_summary(root)
                postprocess = mock.patch.object(
                    quality_loop,
                    "run_case_plan_postprocess",
                    side_effect=outcome if isinstance(outcome, Exception) else None,
                    return_value=None if isinstance(outcome, Exception) else outcome,
                )
                with (
                    mock.patch.object(
                        quality_loop,
                        "read_env_file",
                        return_value={
                            "HEYTOKEN_API_BASE": "https://provider.invalid",
                            "HEYTOKEN_API_KEY": "key",
                        },
                    ),
                    mock.patch.object(quality_loop, "run_process", return_value=""),
                    postprocess,
                ):
                    with self.assertRaisesRegex(RuntimeError, message):
                        quality_loop.run_case_quality_loop(
                            root,
                            original_path=original,
                            max_rounds=0,
                        )

    def test_quality_loop_allows_only_explicit_clean_no_repair_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original = self._write_base_quality_summary(root)
            clean = {
                "accepted": False,
                "no_repair_needed": True,
                "verified_clean_audit": True,
                "issue_count": 0,
                "video": str(root / "processed.mp4"),
                "plan": str(root / "plan.json"),
            }
            with (
                mock.patch.object(
                    quality_loop,
                    "read_env_file",
                    return_value={
                        "HEYTOKEN_API_BASE": "https://provider.invalid",
                        "HEYTOKEN_API_KEY": "key",
                    },
                ),
                mock.patch.object(quality_loop, "run_process", return_value=""),
                mock.patch.object(
                    quality_loop,
                    "run_case_plan_postprocess",
                    return_value=clean,
                ),
            ):
                summary = quality_loop.run_case_quality_loop(
                    root,
                    original_path=original,
                    max_rounds=0,
                )
            self.assertEqual(summary["video"], str(root / "processed.mp4"))
            self.assertEqual(summary["postprocess"], clean)


if __name__ == "__main__":
    unittest.main()
