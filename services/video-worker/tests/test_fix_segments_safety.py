from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402
from app import quality_loop  # noqa: E402
from app.broll_manual_annotations import artifact_binding  # noqa: E402
import run_full_video_targeted_audit as targeted_audit  # noqa: E402


def _write_bound_audit(command: list[str], issues: list[dict[str, object]]) -> Path:
    def value(flag: str) -> str:
        return command[command.index(flag) + 1]

    original = Path(value("--original"))
    plan = Path(value("--plan"))
    processed = Path(value("--processed"))
    negative = Path(value("--negative-profile")) if "--negative-profile" in command else None
    manual = (
        Path(value("--manual-region-evidence"))
        if "--manual-region-evidence" in command
        else None
    )
    focus_start = round(float(value("--start")), 3)
    focus_end = round(float(value("--end")), 3)
    with mock.patch.object(
        targeted_audit,
        "_validated_media_duration",
        return_value=5.0,
    ):
        payload = targeted_audit.finalize_audit_payload(
            {"issues": issues},
            mode="targeted-audit",
            original=original,
            plan=plan,
            processed=processed,
            negative_profile=negative,
            manual_region_evidence=manual,
            focus_start=focus_start,
            focus_end=focus_end,
        )
    audit_dir = Path(value("--work-dir"))
    audit_dir.mkdir(parents=True, exist_ok=True)
    audit = audit_dir / "audit.json"
    audit.write_text(json.dumps(payload), encoding="utf-8")
    return audit


class FixSegmentsSafetyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.children_guard = mock.patch.object(
            pipeline,
            "job_has_children",
            return_value=False,
        )
        self.has_children = self.children_guard.start()
        self.media_duration = mock.patch.object(
            quality_loop,
            "_validated_audit_media_duration",
            return_value=5.0,
        )
        self.media_duration.start()

    def tearDown(self) -> None:
        self.media_duration.stop()
        self.children_guard.stop()

    def test_targeted_audit_producer_round_trips_through_fix_consumer(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            original = root / "original.mp4"
            processed = root / "processed.mp4"
            plan = root / "plan.json"
            original.write_bytes(b"original-video")
            processed.write_bytes(b"processed-video")
            plan.write_text('{"frames":[]}', encoding="utf-8")

            with mock.patch.object(
                targeted_audit,
                "_validated_media_duration",
                return_value=5.0,
            ):
                payload = targeted_audit.finalize_audit_payload(
                    {"issues": []},
                    mode="targeted-audit",
                    original=original,
                    plan=plan,
                    processed=processed,
                    focus_start=0.0,
                    focus_end=5.0,
                )

            self.assertEqual(
                pipeline._validated_fix_audit_issues(
                    payload,
                    original=original,
                    plan=plan,
                    processed=processed,
                    focus_start=0.0,
                    focus_end=5.0,
                ),
                [],
            )
            self.assertIn("originalDurationSec", payload["artifactBinding"])
            self.assertIn("processedDurationSec", payload["artifactBinding"])

            payload["artifactBinding"]["processedDurationSec"] = 4.0
            with self.assertRaisesRegex(RuntimeError, "missing, stale, unbound"):
                pipeline._validated_fix_audit_issues(
                    payload,
                    original=original,
                    plan=plan,
                    processed=processed,
                    focus_start=0.0,
                    focus_end=5.0,
                )

    def test_full_verification_uses_shorter_processed_duration(self) -> None:
        original = Path("/tmp/source.mp4")
        processed = Path("/tmp/reapplied.mp4")

        with mock.patch.object(
            pipeline,
            "_safe_video_duration",
            side_effect=lambda path: 51.988 if path == original else 51.867,
        ):
            focus_end = pipeline._fix_verification_end(original, processed)

        self.assertEqual(focus_end, 51.867)

    @staticmethod
    def _row(work_dir: Path, original: Path, *, protected: bool = False) -> dict[str, object]:
        return {
            "id": "job_fix",
            "title": "Fix job",
            "work_dir": str(work_dir),
            "original_path": str(original),
            "selected_character_ids": json.dumps(["stewie_clean", "peter_clean"]),
            "subtitle_template_id": "signal-yellow",
            "subtitle_position": "none",
            "hard_ad_id": "ad_tail",
            "source_identity_json": (
                json.dumps({"handles": ["griffins.tech"]}) if protected else None
            ),
        }

    def test_artifact_resolution_fails_closed_when_creator_commit_is_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            original = work_dir / "raw.mp4"
            original.write_bytes(b"raw")
            row = self._row(work_dir, original, protected=True)

            with mock.patch.object(pipeline, "get_job_row", return_value=row):
                resolved = pipeline._resolve_job_artifacts("job_fix")

        self.assertIsNone(resolved[0])
        self.assertEqual(resolved[4], work_dir)

    def test_fixed_output_appends_the_selected_hard_ad_exactly_once(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            work_dir = root / "job_fix"
            work_dir.mkdir()
            original = root / "original.mp4"
            case_video = root / "case.mp4"
            case_plan = root / "case.plan.json"
            background = root / "background.mp4"
            for path in (original, case_video, background):
                path.write_bytes(b"video")
            case_plan.write_text(json.dumps({"segments": []}), encoding="utf-8")
            row = self._row(work_dir, original)
            updates: list[dict[str, object]] = []
            fix_states: list[dict[str, object]] = []
            commands: list[list[str]] = []
            ad_output = work_dir / "job_fix_with_hard_ad.mp4"

            def fake_process(command, **_kwargs):
                values = [str(value) for value in command]
                commands.append(values)
                if str(pipeline.RUN_FULL_VIDEO_TARGETED_AUDIT) in values:
                    audit = _write_bound_audit(values, [])
                    return json.dumps({"audit": str(audit)})
                if str(pipeline.COMPOSE_WITH_MINECRAFT) in values:
                    Path(values[values.index("--output") + 1]).write_bytes(b"composite")
                    return ""
                raise AssertionError(values)

            def fake_transcode(_source: Path, target: Path) -> None:
                target.write_bytes(b"base-web")

            def fake_append(*_args, **_kwargs) -> Path:
                ad_output.write_bytes(b"fixed-plus-ad")
                return ad_output

            def fake_build_ledger(*, work_dir: Path, **_kwargs):
                ledger = work_dir / pipeline.BROLL_ASSET_LEDGER_NAME
                ledger.write_text(
                    json.dumps({"items": [{"assetPath": "asset.mp4"}]}),
                    encoding="utf-8",
                )
                return {"ledgerPath": str(ledger)}

            with (
                mock.patch.object(pipeline, "get_job_row", return_value=row),
                mock.patch.object(
                    pipeline,
                    "_resolve_job_artifacts",
                    return_value=(original, case_video, case_plan, None, work_dir),
                ),
                mock.patch.object(pipeline, "run_process", side_effect=fake_process),
                mock.patch.object(pipeline, "variant_visual_profile_for_row", return_value={}),
                mock.patch.object(pipeline, "write_variant_visual_profile"),
                mock.patch.object(
                    pipeline, "choose_character_assets", return_value=("stewie.png", "peter.png")
                ),
                mock.patch.object(
                    pipeline,
                    "_prepare_master_background",
                    return_value=(background, 7, 0.0),
                ),
                mock.patch.object(pipeline, "_ensure_background_video", return_value=background),
                mock.patch.object(pipeline, "_safe_video_duration", return_value=5.0),
                mock.patch.object(
                    pipeline, "build_broll_asset_ledger", side_effect=fake_build_ledger
                ) as build_ledger,
                mock.patch.object(
                    pipeline,
                    "validate_case_plan_realizes_admitted_source_duration",
                    return_value=5.0,
                ),
                mock.patch.object(
                    pipeline,
                    "validate_standalone_broll_compose_debug",
                    return_value={"ok": True},
                ) as validate_ledger_compose,
                mock.patch.object(
                    pipeline, "apply_voice_variation_for_profile", side_effect=lambda path, *_a, **_k: path
                ),
                mock.patch.object(pipeline, "transcode_for_web", side_effect=fake_transcode),
                mock.patch.object(
                    pipeline, "_append_hard_ad_if_configured", side_effect=fake_append
                ) as append,
                mock.patch.object(
                    pipeline, "update_job", side_effect=lambda _job_id, patch: updates.append(dict(patch))
                ),
                mock.patch.object(
                    pipeline,
                    "_update_fix_state",
                    side_effect=lambda _job_id, patch: fix_states.append(dict(patch)),
                ),
                mock.patch.object(pipeline, "handle_job_completed") as completed,
                mock.patch.object(pipeline, "FIX_ANNOTATIONS_FILE", root / "annotations.jsonl"),
            ):
                pipeline.run_fix_segments_job(
                    "job_fix",
                    [{"start": 0.0, "end": 1.0, "issue_type": "wrong_region"}],
                    force_recompose=True,
                )

            append.assert_called_once()
            build_ledger.assert_called_once_with(
                source=original,
                plan_path=case_plan,
                work_dir=work_dir,
                protected_start_sec=None,
            )
            validate_ledger_compose.assert_called_once()
            compose_command = next(
                command
                for command in commands
                if str(pipeline.COMPOSE_WITH_MINECRAFT) in command
            )
            self.assertEqual(
                compose_command[compose_command.index("--broll-ledger") + 1],
                str(work_dir / pipeline.BROLL_ASSET_LEDGER_NAME),
            )
            self.assertTrue(any(patch.get("final_path") == str(ad_output) for patch in updates))
            completion_patch = next(
                patch for patch in updates if patch.get("final_path") == str(ad_output)
            )
            self.assertEqual(completion_patch["status"], "COMPLETED")
            self.assertEqual(completion_patch["progress"], 100)
            self.assertIsNone(completion_patch["error_message"])
            completed_fix_state = next(
                state for state in reversed(fix_states) if state.get("status") == "completed"
            )
            self.assertIsNone(completed_fix_state["error"])
            self.assertEqual(completed_fix_state["verification_issues"], [])
            completed.assert_called_once_with("job_fix")

    def test_creator_verification_blocks_a_remaining_follow_overlay(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            work_dir = root / "job_fix"
            work_dir.mkdir()
            original = root / "original.mp4"
            case_video = root / "case.mp4"
            case_plan = root / "case.plan.json"
            for path in (original, case_video):
                path.write_bytes(b"video")
            case_plan.write_text(json.dumps({"segments": []}), encoding="utf-8")
            row = self._row(work_dir, original, protected=True)
            audit_calls = 0
            fix_states: list[dict[str, object]] = []

            def fake_process(command, **_kwargs):
                nonlocal audit_calls
                values = [str(value) for value in command]
                if str(pipeline.RUN_FULL_VIDEO_TARGETED_AUDIT) not in values:
                    raise AssertionError(values)
                audit_calls += 1
                issues = [] if audit_calls == 1 else [
                    {"type": "follow_overlay", "description": "Follow icon remains beside @griffins.tech"}
                ]
                audit = _write_bound_audit(values, issues)
                return json.dumps({"audit": str(audit)})

            with (
                mock.patch.object(pipeline, "get_job_row", return_value=row),
                mock.patch.object(
                    pipeline,
                    "_resolve_job_artifacts",
                    return_value=(original, case_video, case_plan, None, work_dir),
                ),
                mock.patch.object(pipeline, "run_process", side_effect=fake_process),
                mock.patch.object(pipeline, "_safe_video_duration", return_value=5.0),
                mock.patch.object(
                    pipeline,
                    "_update_fix_state",
                    side_effect=lambda _job_id, patch: fix_states.append(dict(patch)),
                ),
                mock.patch.object(pipeline, "_append_hard_ad_if_configured") as append,
                mock.patch.object(pipeline, "handle_job_completed") as completed,
            ):
                pipeline.run_fix_segments_job(
                    "job_fix",
                    [{"start": 0.0, "end": 1.0, "issue_type": "creator_identity_leak"}],
                    force_recompose=True,
                )

            self.assertEqual(audit_calls, 2)
            self.assertTrue(any(state.get("status") == "failed" for state in fix_states))
            append.assert_not_called()
            completed.assert_not_called()

    def test_automatic_repair_requires_fresh_full_video_verification(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            work_dir = root / "job_fix"
            work_dir.mkdir()
            original = root / "original.mp4"
            case_video = root / "case.mp4"
            case_plan = root / "case.plan.json"
            original.write_bytes(b"original")
            case_video.write_bytes(b"case")
            case_plan.write_text(json.dumps({"segments": []}), encoding="utf-8")
            row = self._row(work_dir, original)
            audit_calls = 0
            fix_states: list[dict[str, object]] = []

            def fake_process(command, **_kwargs):
                nonlocal audit_calls
                values = [str(value) for value in command]
                if str(pipeline.RUN_FULL_VIDEO_TARGETED_AUDIT) in values:
                    audit_calls += 1
                    issues = [
                        {
                            "type": "background_leak" if audit_calls == 1 else "wrong_region",
                            "start": 0.1,
                            "end": 0.8,
                            "description": "remaining bad pixels",
                        }
                    ]
                    return json.dumps({"audit": str(_write_bound_audit(values, issues))})
                if str(pipeline.RUN_APPLY_FULL_VIDEO_QA_REPAIRS) in values:
                    output = Path(values[values.index("--output") + 1])
                    output.write_text(case_plan.read_text(encoding="utf-8"), encoding="utf-8")
                    return json.dumps({"changed_segments": 1})
                if str(pipeline.RUN_APPLY_FULL_VIDEO_PLAN) in values:
                    output = Path(values[values.index("--output") + 1])
                    output.write_bytes(b"fixed-case")
                    applied_plan = output.with_suffix(".plan.json")
                    applied_plan.write_text(case_plan.read_text(encoding="utf-8"), encoding="utf-8")
                    return json.dumps({"video": str(output), "plan": str(applied_plan)})
                raise AssertionError(values)

            with (
                mock.patch.object(pipeline, "get_job_row", return_value=row),
                mock.patch.object(
                    pipeline,
                    "_resolve_job_artifacts",
                    return_value=(original, case_video, case_plan, None, work_dir),
                ),
                mock.patch.object(pipeline, "run_process", side_effect=fake_process),
                mock.patch.object(pipeline, "_hard_ad_start_for_visual_qa", return_value=None),
                mock.patch.object(pipeline, "_safe_video_duration", return_value=5.0),
                mock.patch.object(
                    pipeline,
                    "_update_fix_state",
                    side_effect=lambda _job_id, patch: fix_states.append(dict(patch)),
                ),
                mock.patch.object(pipeline, "build_broll_asset_ledger") as build_ledger,
                mock.patch.object(pipeline, "handle_job_completed") as completed,
            ):
                pipeline.run_fix_segments_job(
                    "job_fix",
                    [{"start": 0.0, "end": 1.0, "issue_type": "wrong_region"}],
                )

            self.assertEqual(audit_calls, 2)
            self.assertTrue(any(state.get("status") == "failed" for state in fix_states))
            build_ledger.assert_not_called()
            completed.assert_not_called()

    def test_manual_regions_skip_guessing_and_fail_closed_on_fresh_qa_issue(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            work_dir = root / "job_fix"
            work_dir.mkdir()
            original = root / "original.mp4"
            case_video = root / "case.mp4"
            case_plan = root / "case.plan.json"
            original.write_bytes(b"original")
            case_video.write_bytes(b"case")
            case_plan.write_text(json.dumps({"frames": []}), encoding="utf-8")
            row = self._row(work_dir, original)
            commands: list[list[str]] = []
            fix_states: list[dict[str, object]] = []

            def fake_process(command, **_kwargs):
                values = [str(value) for value in command]
                commands.append(values)
                if str(pipeline.RUN_APPLY_FULL_VIDEO_QA_REPAIRS) in values:
                    Path(values[values.index("--output") + 1]).write_text(
                        case_plan.read_text(encoding="utf-8"), encoding="utf-8"
                    )
                    return json.dumps({"changed_segments": 1})
                if str(pipeline.RUN_APPLY_FULL_VIDEO_PLAN) in values:
                    output = Path(values[values.index("--output") + 1])
                    output.write_bytes(b"fixed-case")
                    applied_plan = output.with_suffix(".plan.json")
                    applied_plan.write_text(case_plan.read_text(encoding="utf-8"), encoding="utf-8")
                    return json.dumps({"video": str(output), "plan": str(applied_plan)})
                if str(pipeline.RUN_FULL_VIDEO_TARGETED_AUDIT) in values:
                    self.assertIn("--manual-region-evidence", values)
                    audit = _write_bound_audit(
                        values,
                        [
                            {
                                "type": "background_leak",
                                "description": "template pixels remain outside the manual rectangle",
                            }
                        ],
                    )
                    return json.dumps({"audit": str(audit)})
                raise AssertionError(values)

            segment = {
                "start": 1.0,
                "end": 2.0,
                "issue_type": "background_leak",
                "regions_norm": [
                    {
                        "shape": "rect",
                        "x": 0.4,
                        "y": 0.7,
                        "w": 0.5,
                        "h": 0.1,
                        "manual_broll_region": True,
                    }
                ],
            }
            with (
                mock.patch.object(pipeline, "get_job_row", return_value=row),
                mock.patch.object(
                    pipeline,
                    "_resolve_job_artifacts",
                    return_value=(original, case_video, case_plan, None, work_dir),
                ),
                mock.patch.object(pipeline, "run_process", side_effect=fake_process),
                mock.patch.object(pipeline, "_hard_ad_start_for_visual_qa", return_value=None),
                mock.patch.object(pipeline, "_safe_video_duration", return_value=5.0),
                mock.patch.object(
                    pipeline,
                    "_update_fix_state",
                    side_effect=lambda _job_id, patch: fix_states.append(dict(patch)),
                ),
                mock.patch.object(pipeline, "handle_job_completed") as completed,
            ):
                pipeline.run_fix_segments_job(
                    "job_fix",
                    [
                        segment,
                        {
                            "start": 2.0,
                            "end": 2.5,
                            "issue_type": "background_leak",
                            "regions_norm": [],
                        },
                    ],
                    artifact_binding=artifact_binding(original, case_plan),
                )

            self.assertEqual(
                [
                    Path(command[1]).name
                    for command in commands
                ],
                [
                    Path(pipeline.RUN_APPLY_FULL_VIDEO_QA_REPAIRS).name,
                    Path(pipeline.RUN_APPLY_FULL_VIDEO_PLAN).name,
                    Path(pipeline.RUN_FULL_VIDEO_TARGETED_AUDIT).name,
                ],
            )
            self.assertTrue(any(state.get("status") == "failed" for state in fix_states))
            combined = json.loads(
                (work_dir / "fix_segments" / "combined_audit.json").read_text(
                    encoding="utf-8"
                )
            )
            exclusion = next(
                issue
                for issue in combined["issues"]
                if issue.get("manual_no_region_annotation")
            )
            self.assertEqual(exclusion["suggested_action"], "full_green")
            completed.assert_not_called()


if __name__ == "__main__":
    unittest.main()
