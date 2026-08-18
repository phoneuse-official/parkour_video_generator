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
from app.broll_manual_annotations import artifact_binding  # noqa: E402


class FixSegmentsSafetyTests(unittest.TestCase):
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
            commands: list[list[str]] = []
            ad_output = work_dir / "job_fix_with_hard_ad.mp4"

            def fake_process(command, **_kwargs):
                values = [str(value) for value in command]
                commands.append(values)
                if str(pipeline.RUN_FULL_VIDEO_TARGETED_AUDIT) in values:
                    audit_dir = Path(values[values.index("--work-dir") + 1])
                    audit_dir.mkdir(parents=True, exist_ok=True)
                    audit = audit_dir / "audit.json"
                    audit.write_text(json.dumps({"issues": []}), encoding="utf-8")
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
                mock.patch.object(pipeline, "_update_fix_state"),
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
                audit_dir = Path(values[values.index("--work-dir") + 1])
                audit_dir.mkdir(parents=True, exist_ok=True)
                audit = audit_dir / f"audit-{audit_calls}.json"
                issues = [] if audit_calls == 1 else [
                    {"type": "follow_overlay", "description": "Follow icon remains beside @griffins.tech"}
                ]
                audit.write_text(json.dumps({"issues": issues}), encoding="utf-8")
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
                    audit_dir = Path(values[values.index("--work-dir") + 1])
                    audit_dir.mkdir(parents=True, exist_ok=True)
                    audit = audit_dir / "audit.json"
                    audit.write_text(
                        json.dumps(
                            {
                                "issues": [
                                    {
                                        "type": "background_leak",
                                        "description": "template pixels remain outside the manual rectangle",
                                    }
                                ]
                            }
                        ),
                        encoding="utf-8",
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
