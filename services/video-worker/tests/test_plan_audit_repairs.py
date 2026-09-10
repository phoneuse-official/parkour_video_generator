import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.pipeline import (
    _append_source_admissibility_report_arg,
    _apply_post_selection_repair,
    _bounded_post_selection_exact_leak_omission,
    _explicit_post_selection_repair_payload,
    _hard_ad_manifest_region_rows,
    _dual_review_supports_advisory_middle_text,
    _green_rect_removals_for_release,
    _post_selection_cleanup_payload,
    _post_selection_repair_and_reqa,
    _post_selection_precision_prompt_allowed,
    _preserve_post_selection_hard_ad_tail,
    _reset_case_plan_from_selected_full_plan,
    _restore_extracted_hard_ad_regions,
    _restore_release_coverage_checkpoint_if_regressed,
    _run_post_selection_final_qa,
    apply_dense_audit_repairs_to_plan,
)
from app.remix_source_admissibility import REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION


def frames_plan(rows):
    return {"frames": rows, "frame_size": [1080, 1920]}


def keep_row(t, rect=None, notes="source panel"):
    rect = rect or {"shape": "rect", "x": 0.2, "y": 0.05, "w": 0.6, "h": 0.4}
    return {
        "time_sec": t,
        "action": "keep_regions",
        "confidence": 100.0,
        "regions_norm": [dict(rect)],
        "bbox_norm": {k: rect[k] for k in ("x", "y", "w", "h")},
        "notes": notes,
    }


class PlanAuditRepairTests(unittest.TestCase):
    def test_deterministic_repair_applicator_does_not_receive_reviewer_evidence_arg(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            original = root / "source.mp4"
            original.write_bytes(b"source")
            source_plan = root / "source.plan.json"
            source_plan.write_text('{"frames":[]}', encoding="utf-8")
            report = root / "source_admissibility" / "source_admissibility.json"
            report.parent.mkdir()
            report.write_text('{"summary":"clean"}', encoding="utf-8")
            rendered_plan = root / "rendered.plan.json"
            rendered_video = root / "rendered.mp4"
            commands = []

            def fake_run_process(command, **_kwargs):
                commands.append(list(command))
                output = Path(command[command.index("--output") + 1])
                output.write_text('{"frames":[]}', encoding="utf-8")
                return '{"changed_frames":1}'

            with patch(
                "app.pipeline.run_process",
                side_effect=fake_run_process,
            ), patch(
                "app.pipeline.constrain_case_plan_to_admitted_source_segments",
            ), patch(
                "app.pipeline._preserve_post_selection_hard_ad_tail",
            ), patch(
                "app.pipeline._render_post_selection_case",
                return_value=(rendered_plan, rendered_video),
            ):
                result = _apply_post_selection_repair(
                    original_path=original,
                    source_plan=source_plan,
                    repair_payload={"issues": [{"type": "background_leak"}]},
                    negative_profile=None,
                    hard_ad_start_sec=None,
                    output_stem=root / "post-selection-v1",
                    job_id="job_test",
                    source_admission_work_dir=root,
                )

            self.assertEqual(result, (rendered_plan, rendered_video))
            self.assertEqual(len(commands), 1)
            self.assertEqual(
                commands[0][commands[0].index("--original") + 1],
                str(original),
            )
            self.assertNotIn("--source-admissibility-report", commands[0])

    def test_source_admissibility_report_argument_uses_job_root(self):
        with tempfile.TemporaryDirectory() as td:
            work_dir = Path(td)
            source = work_dir / "source.mp4"
            source.write_bytes(b"source")
            report = work_dir / "source_admissibility" / "source_admissibility.json"
            report.parent.mkdir()
            report.write_text('{"watermarkCheck":"none visible"}', encoding="utf-8")
            command = ["python", "review.py"]

            with patch(
                "app.pipeline._require_current_source_admissibility_report",
                return_value=(report, {}),
            ):
                selected = _append_source_admissibility_report_arg(
                    command,
                    work_dir,
                    source_path=source,
                )

            self.assertEqual(selected, report)
            self.assertEqual(
                command[-2:],
                ["--source-admissibility-report", str(report)],
            )

    def test_post_selection_qa_keeps_job_root_when_source_is_in_uploads(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            uploads = root / "uploads"
            job_root = root / "jobs" / "job_test"
            uploads.mkdir()
            job_root.mkdir(parents=True)
            original = uploads / "source.mp4"
            plan = job_root / "case.plan.json"
            video = job_root / "case.mp4"
            qa_dir = job_root / "final_qa"
            qa_path = qa_dir / "case_full_video_final_qa.json"
            original.write_bytes(b"source")
            plan.write_text('{"frames":[]}', encoding="utf-8")
            video.write_bytes(b"processed")
            qa_dir.mkdir()
            qa_path.write_text('{"pass":true,"issues":[]}', encoding="utf-8")

            with patch(
                "app.pipeline._append_source_admissibility_report_arg"
            ) as append_report, patch(
                "app.pipeline.run_process",
                return_value=json.dumps({"qa": str(qa_path)}),
            ), patch(
                "app.pipeline.validate_case_plan_realizes_admitted_source_duration"
            ) as validate_plan, patch(
                "app.pipeline.adjudicate_source_admissibility_qa",
                side_effect=lambda payload, **_kwargs: payload,
            ):
                _run_post_selection_final_qa(
                    original_path=original,
                    plan_path=plan,
                    video_path=video,
                    work_dir=qa_dir,
                    hard_ad_start_sec=None,
                    job_id="job_test",
                    source_admission_work_dir=job_root,
                )

            self.assertEqual(append_report.call_args.args[1], job_root)
            self.assertEqual(
                validate_plan.call_args.kwargs["source_admission_work_dir"],
                job_root,
            )

    def test_source_admissibility_report_argument_is_absent_without_evidence(self):
        with tempfile.TemporaryDirectory() as td:
            command = ["python", "review.py"]

            with patch(
                "app.pipeline._source_admissibility_preflight_enabled",
                return_value=False,
            ):
                selected = _append_source_admissibility_report_arg(command, Path(td))

            self.assertIsNone(selected)
            self.assertEqual(command, ["python", "review.py"])

    def test_middle_text_allows_real_geometry_only_qa_but_not_contamination(self):
        with tempfile.TemporaryDirectory() as td:
            plan_path = Path(td) / "case.plan.json"
            plan_path.write_text(
                json.dumps(
                    {
                        "frames": [keep_row(0.0), keep_row(4.0)],
                        "source_admissibility": {
                            "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                            "sourceSha256": "a" * 64,
                            "requiredCleanBrollSec": 2.0,
                            "cleanSegments": [{"start": 0.0, "end": 4.0}],
                        },
                    }
                ),
                encoding="utf-8",
            )

            self.assertTrue(
                _dual_review_supports_advisory_middle_text(
                    plan_path,
                    {"pass": True, "fallback": False},
                )
            )
            self.assertTrue(
                _dual_review_supports_advisory_middle_text(
                    plan_path,
                    {
                        "pass": False,
                        "fallback": False,
                        "issues": [
                            {
                                "type": "missing_material",
                                "start": 1.0,
                                "end": 1.2,
                            }
                        ],
                    },
                )
            )
            self.assertFalse(
                _dual_review_supports_advisory_middle_text(
                    plan_path,
                    {
                        "pass": False,
                        "fallback": False,
                        "issues": [
                            {
                                "type": "subtitle_leak",
                                "start": 1.0,
                                "end": 1.2,
                            }
                        ],
                    },
                )
            )
            self.assertFalse(
                _dual_review_supports_advisory_middle_text(
                    plan_path,
                    {"pass": False, "fallback": False, "issues": []},
                )
            )
            self.assertFalse(
                _dual_review_supports_advisory_middle_text(
                    plan_path,
                    {"pass": True, "fallback": True},
                )
            )

    def test_advisory_intrinsic_text_keeps_caption_rect_but_not_giant_motion(self):
        class Report:
            caption_keep_rects = [
                {
                    "start": 4.0,
                    "end": 6.0,
                    "rect": {"x": 0.2, "y": 0.1, "w": 0.6, "h": 0.3},
                }
            ]
            giant_motion_spans = [{"start": 8.0, "end": 10.0}]

        report = Report()

        enforced = _green_rect_removals_for_release(
            report,
            advisory_intrinsic_text=False,
        )
        advisory = _green_rect_removals_for_release(
            report,
            advisory_intrinsic_text=True,
        )

        self.assertEqual(len(enforced), 2)
        self.assertEqual(advisory, [{"start": 8.0, "end": 10.0, "rect": None}])

    def test_release_coverage_guard_restores_eligible_checkpoint(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            checkpoint = root / "checkpoint.json"
            plan_path = root / "case.plan.json"
            evidence = {
                "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
                "requiredCleanBrollSec": 2.0,
                "contentEndSec": 10.0,
                "cleanSegments": [{"start": 0.0, "end": 10.0}],
            }
            healthy = {
                "frames": [keep_row(0.0), keep_row(6.0), {"time_sec": 10.0, "action": "full_green", "regions_norm": []}],
                "source_admissibility": evidence,
            }
            sparse = {
                "frames": [keep_row(0.0), {"time_sec": 2.0, "action": "full_green", "regions_norm": []}],
                "source_admissibility": evidence,
            }
            checkpoint.write_text(json.dumps(healthy), encoding="utf-8")
            plan_path.write_text(json.dumps(sparse), encoding="utf-8")

            result = _restore_release_coverage_checkpoint_if_regressed(
                plan_path,
                checkpoint,
                hard_ad_start_sec=None,
                require_source_admission=False,
            )

            self.assertTrue(result["restored"])
            self.assertEqual(
                json.loads(plan_path.read_text(encoding="utf-8")),
                healthy,
            )

    def test_exact_character_leak_omission_allows_production_shaped_2_6_seconds(self):
        issue = {
            "type": "character_leak",
            "severity": "high",
            "start": 46.5,
            "end": 49.1,
            "suggested_action": "adjust_regions",
            "description": "Peter head enters the kept panel.",
        }

        omission = _bounded_post_selection_exact_leak_omission(issue, 87.899)

        self.assertIsNotNone(omission)
        self.assertEqual(omission["suggested_action"], "full_green")
        self.assertEqual(omission["adjudication"], "bounded_cleanup_exact_leak_omission")
        self.assertEqual((omission["start"], omission["end"]), (46.5, 49.1))

    def test_exact_cleanup_keeps_other_classes_at_two_seconds_and_protects_hard_ad(self):
        background = {
            "type": "background_leak",
            "start": 46.5,
            "end": 49.1,
        }
        hard_ad_character = {
            "type": "character_leak",
            "start": 88.0,
            "end": 89.0,
        }

        self.assertIsNone(_bounded_post_selection_exact_leak_omission(background, 87.899))
        self.assertIsNone(_bounded_post_selection_exact_leak_omission(hard_ad_character, 87.899))

    def test_second_cleanup_omits_short_character_leak_after_crop_did_not_fix_it(self):
        issue = {
            "type": "character_leak",
            "severity": "high",
            "start": 80.4,
            "end": 81.0,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 80.4,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0687, "y": 0.0629, "w": 0.8526, "h": 0.17}
                    ],
                }
            ],
        }
        qa = {"pass": False, "issues": [issue]}

        first = _post_selection_cleanup_payload(
            qa,
            97.478,
            prefer_exact_omission=False,
        )
        second = _post_selection_cleanup_payload(
            qa,
            97.478,
            prefer_exact_omission=True,
        )

        self.assertEqual(len(first["issues"]), 1)
        self.assertEqual(first["issues"][0]["suggested_action"], "adjust_regions")
        self.assertEqual(len(second["issues"]), 1)
        self.assertEqual(second["issues"][0]["suggested_action"], "full_green")
        self.assertEqual(
            second["issues"][0]["adjudication"],
            "bounded_cleanup_exact_leak_omission",
        )

    def test_second_cleanup_still_cannot_omit_hard_ad_character_finding(self):
        qa = {
            "pass": False,
            "issues": [
                {
                    "type": "character_leak",
                    "severity": "high",
                    "start": 98.0,
                    "end": 98.6,
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 98.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.2}
                            ],
                        }
                    ],
                }
            ],
        }

        cleanup = _post_selection_cleanup_payload(
            qa,
            97.478,
            prefer_exact_omission=True,
        )

        self.assertEqual(cleanup["issues"], [])

    def run_repair(self, plan, issues, extra_spans=None):
        with tempfile.TemporaryDirectory() as td:
            plan_path = Path(td) / "case.plan.json"
            plan_path.write_text(json.dumps(plan), encoding="utf-8")
            dense = Path(td) / "dense_keep_v5"
            dense.mkdir()
            (dense / "x_dense_keep_issues_summary.json").write_text(
                json.dumps({"issues": issues}), encoding="utf-8"
            )
            changed = apply_dense_audit_repairs_to_plan(plan_path, Path(td), extra_spans=extra_spans)
            return changed, json.loads(plan_path.read_text(encoding="utf-8")) if changed else (0, plan)[1]

    def leak(self, start, end, **kw):
        return {
            "type": "background_leak",
            "severity": "high",
            "safe_to_apply": True,
            "material_present": False,
            "suggested_action": "full_green",
            "start": start,
            "end": end,
            **kw,
        }

    def test_full_coverage_kills_row(self):
        plan = frames_plan([keep_row(4.0), keep_row(5.0)])
        changed, updated = self.run_repair(plan, [self.leak(3.9, 5.0)])
        self.assertEqual(changed, 1)
        actions = [f["action"] for f in updated["frames"]]
        self.assertEqual(actions, ["full_green", "keep_regions"])

    def test_partial_coverage_splits_row(self):
        # leak covers 4.6-4.8 of the 4.0-5.0 row (20%): row splits, keep survives.
        plan = frames_plan([keep_row(4.0), keep_row(5.0)])
        changed, updated = self.run_repair(plan, [self.leak(4.6, 4.8)])
        self.assertEqual(changed, 1)
        rows = [(f["time_sec"], f["action"]) for f in updated["frames"]]
        self.assertIn((4.0, "keep_regions"), rows)
        self.assertIn((4.6, "full_green"), rows)
        self.assertIn((4.8, "keep_regions"), rows)

    def test_material_verdict_protects_row(self):
        plan = frames_plan([keep_row(4.0), keep_row(5.0)])
        issues = [
            self.leak(4.0, 5.0),
            {
                "type": "background_leak",
                "severity": "high",
                "safe_to_apply": True,
                "material_present": True,
                "suggested_action": "adjust_regions",
                "start": 4.4,
                "end": 4.6,
            },
        ]
        changed, updated = self.run_repair(plan, issues)
        first = updated["frames"][0] if changed else plan["frames"][0]
        self.assertEqual(first["action"], "keep_regions")

    def test_overtrimmed_expands_rect_union(self):
        rect = {"shape": "rect", "x": 0.3, "y": 0.1, "w": 0.4, "h": 0.3}
        plan = frames_plan([keep_row(4.0, rect=rect), keep_row(5.0)])
        issues = [{
            "type": "overtrimmed",
            "safe_to_apply": True,
            "material_present": True,
            "start": 4.2,
            "end": 4.4,
            "suggested_regions_keyframes": [
                {"t": 4.2, "regions_norm": [{"x": 0.25, "y": 0.05, "w": 0.5, "h": 0.4}]},
            ],
        }]
        changed, updated = self.run_repair(plan, issues)
        self.assertEqual(changed, 1)
        expanded = updated["frames"][0]["regions_norm"][0]
        self.assertAlmostEqual(expanded["x"], 0.25)
        self.assertAlmostEqual(expanded["y"], 0.05)
        self.assertAlmostEqual(expanded["w"], 0.5)
        self.assertAlmostEqual(expanded["h"], 0.4, places=3)
        self.assertIn("overtrimmed repair", updated["frames"][0]["notes"])

    def test_residue_extra_spans_respect_material_guard(self):
        plan = frames_plan([keep_row(4.0), keep_row(5.0)])
        issues = [{
            "type": "background_leak",
            "severity": "high",
            "safe_to_apply": True,
            "material_present": True,
            "suggested_action": "adjust_regions",
            "start": 4.2,
            "end": 4.4,
        }]
        changed, updated = self.run_repair(plan, issues, extra_spans=[(4.0, 5.0)])
        first = (updated if changed else plan)["frames"][0]
        self.assertEqual(first["action"], "keep_regions")

    def test_selected_plan_does_not_replay_stale_dense_overtrimmed_repairs(self):
        plan = frames_plan([
            keep_row(9.0),
            {
                "time_sec": 10.0,
                "action": "full_green",
                "confidence": 100.0,
                "regions_norm": [],
                "bbox_norm": None,
                "notes": "source material is absent; full_green is correct",
            },
            keep_row(11.0),
        ])
        issue = {
            "type": "overtrimmed",
            "safe_to_apply": True,
            "material_present": True,
            "start": 9.88,
            "end": 10.04,
            "suggested_regions_keyframes": [
                {"t": 9.88, "regions_norm": [{"x": 0.05, "y": 0.08, "w": 0.9, "h": 0.3}]},
            ],
        }
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            plan_path = root / "case.plan.json"
            plan_path.write_text(json.dumps(plan), encoding="utf-8")
            dense = root / "dense_keep_v5"
            dense.mkdir()
            (dense / "x_dense_keep_issues_summary.json").write_text(
                json.dumps({"issues": [issue]}), encoding="utf-8"
            )

            changed = apply_dense_audit_repairs_to_plan(
                plan_path,
                root,
                include_dense_summary=False,
            )

            self.assertEqual(changed, 0)
            on_disk = json.loads(plan_path.read_text(encoding="utf-8"))
            self.assertEqual(on_disk["frames"][1]["action"], "full_green")

    def test_selected_full_plan_resets_a_stale_keep_sidecar(self):
        rect = {"shape": "rect", "x": 0.05, "y": 0.08, "w": 0.9, "h": 0.3}
        full_plan = {
            "segments": [
                {
                    "start": 9.0,
                    "end": 10.0,
                    "action": "keep_regions",
                    "confidence": 100.0,
                    "reason": "source panel",
                    "regions_keyframes": [
                        {"t": 9.0, "regions_norm": [rect]},
                        {"t": 10.0, "regions_norm": [rect]},
                    ],
                },
                {
                    "start": 10.0,
                    "end": 11.0,
                    "action": "full_green",
                    "confidence": 100.0,
                    "reason": "source material is absent; full_green is correct",
                    "regions_keyframes": [],
                },
                {
                    "start": 11.0,
                    "end": 12.0,
                    "action": "keep_regions",
                    "confidence": 100.0,
                    "reason": "next source panel",
                    "regions_keyframes": [
                        {"t": 11.0, "regions_norm": [rect]},
                        {"t": 12.0, "regions_norm": [rect]},
                    ],
                },
            ]
        }
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            selected = root / "selected.json"
            sidecar = root / "case.plan.json"
            selected.write_text(json.dumps(full_plan), encoding="utf-8")
            sidecar.write_text(
                json.dumps(frames_plan([keep_row(9.0), keep_row(10.0), keep_row(11.0)])),
                encoding="utf-8",
            )

            _reset_case_plan_from_selected_full_plan(selected, sidecar)

            on_disk = json.loads(sidecar.read_text(encoding="utf-8"))
            row_at_ten = next(row for row in on_disk["frames"] if row["time_sec"] == 10.0)
            self.assertEqual(row_at_ten["action"], "full_green")
            self.assertEqual(row_at_ten["regions_norm"], [])
            self.assertEqual(
                on_disk["selected_full_plan_sha256"],
                hashlib.sha256(selected.read_bytes()).hexdigest(),
            )

    def test_post_selection_repair_admits_only_exact_pre_ad_actions(self):
        payload = {
            "issues": [
                {
                    "type": "background_leak",
                    "start": 1.0,
                    "end": 2.0,
                    "severity": "high",
                    "suggested_action": "full_green",
                },
                {
                    "type": "subtitle_leak",
                    "start": 3.0,
                    "end": 4.0,
                    "severity": "high",
                    "suggested_action": "adjust_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 3.0,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.2}
                            ],
                        }
                    ],
                },
                {
                    "type": "missing_material",
                    "start": 5.0,
                    "end": 6.0,
                    "severity": "high",
                    "suggested_action": "adjust_regions",
                },
                {
                    "type": "creator_identity_leak",
                    "start": 7.0,
                    "end": 8.0,
                    "severity": "high",
                    "suggested_action": "full_green",
                },
                {
                    "type": "background_leak",
                    "start": 9.5,
                    "end": 10.5,
                    "severity": "high",
                    "suggested_action": "full_green",
                },
                {
                    "type": "missing_material",
                    "start": 10.5,
                    "end": 12.0,
                    "severity": "high",
                    "suggested_action": "keep_regions",
                    "suggested_regions_keyframes": [
                        {
                            "t": 10.5,
                            "regions_norm": [
                                {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.3}
                            ],
                        }
                    ],
                },
                {
                    "type": "background_leak",
                    "start": 12.0,
                    "end": 13.0,
                    "severity": "high",
                    "suggested_action": "full_green",
                },
            ]
        }

        selected = _explicit_post_selection_repair_payload(payload, 10.0)["issues"]

        self.assertEqual(
            [issue["type"] for issue in selected],
            ["background_leak", "subtitle_leak", "background_leak", "missing_material"],
        )
        self.assertEqual(selected[-2]["end"], 10.0)
        self.assertEqual(selected[-1]["start"], 10.5)
        self.assertNotIn(5.0, [issue["start"] for issue in selected])
        self.assertNotIn("creator_identity_leak", [issue["type"] for issue in selected])

    def test_precision_prompt_is_limited_to_ordinary_geometry(self):
        geometry = {
            "issues": [
                {
                    "type": "missing_material",
                    "start": 1.0,
                    "end": 2.0,
                    "severity": "high",
                    "suggested_action": "adjust_regions",
                }
            ]
        }
        subtitle = {
            "issues": [
                {
                    "type": "subtitle_leak",
                    "start": 1.0,
                    "end": 2.0,
                    "severity": "high",
                    "suggested_action": "adjust_regions",
                }
            ]
        }

        self.assertTrue(_post_selection_precision_prompt_allowed(geometry))
        self.assertFalse(_post_selection_precision_prompt_allowed(subtitle))

    def test_wrong_region_is_executable_only_for_attested_repair_plan_output(self):
        issue = {
            "type": "wrong_region",
            "start": 6.0,
            "end": 12.5,
            "severity": "high",
            "material_present": True,
            "background_present": False,
            "safe_to_apply": True,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 6.0,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.43}
                    ],
                },
                {
                    "t": 12.5,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.43}
                    ],
                },
            ],
        }

        self.assertEqual(
            _explicit_post_selection_repair_payload(
                {"issues": [issue]},
                None,
            )["issues"],
            [],
        )
        self.assertEqual(
            len(
                _explicit_post_selection_repair_payload(
                    {"issues": [issue]},
                    None,
                    repair_plan_output=True,
                )["issues"]
            ),
            1,
        )
        for key, value in (
            ("safe_to_apply", False),
            ("material_present", False),
            ("background_present", True),
        ):
            unsafe = {**issue, key: value}
            self.assertEqual(
                _explicit_post_selection_repair_payload(
                    {"issues": [unsafe]},
                    None,
                    repair_plan_output=True,
                )["issues"],
                [],
            )

    def test_long_single_keyframe_geometry_requires_repair_plan(self):
        long_issue = {
            "type": "background_leak",
            "start": 58.114,
            "end": 68.022,
            "severity": "high",
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 58.114,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.3, "y": 0.02, "w": 0.4, "h": 0.28}
                    ],
                }
            ],
        }
        short_issue = {**long_issue, "end": 59.5}

        self.assertEqual(
            _explicit_post_selection_repair_payload(
                {"issues": [long_issue]},
                None,
            )["issues"],
            [],
        )
        self.assertEqual(
            len(
                _explicit_post_selection_repair_payload(
                    {"issues": [short_issue]},
                    None,
                )["issues"]
            ),
            1,
        )

    def test_repair_plan_clips_long_single_keyframe_to_attested_island(self):
        long_issue = {
            "type": "overtrimmed",
            "start": 30.0,
            "end": 38.0,
            "severity": "high",
            "safe_to_apply": True,
            "material_present": True,
            "background_present": False,
            "suggested_action": "adjust_regions",
            "suggested_regions_keyframes": [
                {
                    "t": 30.5,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.0, "y": 0.068, "w": 1.0, "h": 0.324}
                    ],
                }
            ],
        }

        selected = _explicit_post_selection_repair_payload(
            {"issues": [long_issue]},
            None,
            repair_plan_output=True,
        )["issues"]

        self.assertEqual(len(selected), 1)
        self.assertEqual(selected[0]["start"], 30.5)
        self.assertEqual(selected[0]["end"], 32.5)

    def test_hash_bound_hard_ad_windows_become_exact_centered_rows(self):
        manifest = {
            "brollAssets": [
                {"id": "demo", "crop": {"width": 984, "height": 616}},
                {"id": "card", "crop": {"width": 864, "height": 575}},
            ],
            "productVisualWindows": [
                {"startSec": 0.0, "endSec": 4.8, "brollId": "demo"},
                {"startSec": 4.8, "endSec": 9.1, "brollId": "card"},
            ],
        }

        rows = _hard_ad_manifest_region_rows(manifest, 40.0)

        self.assertEqual([row["time_sec"] for row in rows], [40.0, 44.799, 44.8, 49.099])
        for row in rows:
            region = row["regions_norm"][0]
            self.assertEqual(region["x"], 0.0)
            self.assertEqual(region["w"], 1.0)
            self.assertFalse(region["temporal_refine"])
            self.assertAlmostEqual(region["y"] * 2.0 + region["h"], 1.0, places=5)

    def test_hash_bound_hard_ad_windows_probe_asset_dimensions_without_crop(self):
        with tempfile.TemporaryDirectory() as temporary:
            asset = Path(temporary) / "card.png"
            asset.write_bytes(b"image-placeholder")
            manifest = {
                "brollAssets": [
                    {"id": "card", "mediaType": "image", "path": str(asset)},
                ],
                "productVisualWindows": [
                    {"startSec": 1.0, "endSec": 3.0, "brollId": "card", "renderWidth": 1006},
                ],
            }
            image = type("Image", (), {"shape": (575, 864, 3)})()
            with patch("app.pipeline.cv2.imread", return_value=image):
                rows = _hard_ad_manifest_region_rows(manifest, 40.0)

        self.assertEqual([row["time_sec"] for row in rows], [41.0, 42.999])
        region = rows[0]["regions_norm"][0]
        self.assertAlmostEqual(region["w"], 1006 / 1080, places=6)
        self.assertAlmostEqual(region["y"] * 2.0 + region["h"], 1.0, places=5)

    def test_hash_bound_hard_ad_rows_replace_only_the_authored_tail(self):
        manifest = {
            "brollAssets": [
                {"id": "demo", "crop": {"width": 984, "height": 616}},
            ],
            "productVisualWindows": [
                {"startSec": 0.0, "endSec": 4.8, "brollId": "demo"},
            ],
        }
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            plan = root / "case.plan.json"
            manifest_path = root / "hard_ad_master_remix.json"
            plan.write_text(
                json.dumps(
                    {
                        "frames": [
                            keep_row(1.0),
                            keep_row(40.0),
                            keep_row(42.0),
                        ]
                    }
                ),
                encoding="utf-8",
            )
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            with patch("app.pipeline.hard_ad_remix_uses_extracted_broll_only", return_value=True), patch(
                "app.pipeline.hard_ad_master_remix_manifest_path", return_value=manifest_path
            ), patch(
                "app.pipeline.validate_interviewcoder_hard_ad_remix_manifest",
                return_value={"ok": True, "manifest": manifest},
            ):
                changed = _restore_extracted_hard_ad_regions(
                    case_plan=plan,
                    work_dir=root,
                    original_path=root / "source.mp4",
                    job_id="job_test",
                    row={"hard_ad_id": "ad_test"},
                    hard_ad_start_sec=40.0,
                )

            updated = json.loads(plan.read_text(encoding="utf-8"))
            self.assertEqual(changed, 2)
            self.assertEqual(updated["frames"][0]["time_sec"], 1.0)
            tail = updated["frames"][1:]
            self.assertEqual([row["time_sec"] for row in tail], [40.0, 44.799])
            self.assertTrue(all("hash-bound hard-ad" in row["notes"] for row in tail))

    def test_post_selection_repair_cannot_overwrite_hard_ad_boundary(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.plan.json"
            repaired = root / "repaired.full-plan.json"
            product = {
                "shape": "rect",
                "x": 0.04,
                "y": 0.32,
                "w": 0.92,
                "h": 0.35,
            }
            source.write_text(
                json.dumps(
                    {
                        "frames": [
                            keep_row(81.593),
                            keep_row(81.660, product, "hash-bound hard-ad product window"),
                            keep_row(81.693, product, "hash-bound hard-ad product window"),
                        ],
                        "hard_ad_manifest_regions": {"manifest_sha256": "signed"},
                    }
                ),
                encoding="utf-8",
            )
            repaired.write_text(
                json.dumps(
                    {
                        "frames": [
                            keep_row(81.593),
                            {
                                "time_sec": 81.633,
                                "action": "full_green",
                                "regions_norm": [],
                                "notes": "repair interval end marker",
                            },
                            keep_row(81.693, product),
                        ]
                    }
                ),
                encoding="utf-8",
            )

            changed = _preserve_post_selection_hard_ad_tail(
                source_plan=source,
                repaired_plan=repaired,
                hard_ad_start_sec=81.633,
            )

            payload = json.loads(repaired.read_text(encoding="utf-8"))
            tail = [
                row
                for row in payload["frames"]
                if float(row["time_sec"]) >= 81.633
            ]
            self.assertEqual(changed, 2)
            self.assertEqual([row["time_sec"] for row in tail], [81.66, 81.693])
            self.assertTrue(all(row["action"] == "keep_regions" for row in tail))
            self.assertEqual(
                payload["hard_ad_manifest_regions"],
                {"manifest_sha256": "signed"},
            )

    def test_geometry_free_finding_requests_one_bounded_repair_plan(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            original = root / "source.mp4"
            initial_plan = root / "case.plan.json"
            initial_video = root / "case.mp4"
            rendered_plan = root / "rendered.plan.json"
            rendered_video = root / "rendered.mp4"
            repaired_plan = root / "repaired.plan.json"
            repaired_video = root / "repaired.mp4"
            for path in (original, initial_video, rendered_video, repaired_video):
                path.write_bytes(b"video")
            for path in (initial_plan, rendered_plan, repaired_plan):
                path.write_text(json.dumps({"frames": [keep_row(0.0)]}), encoding="utf-8")

            qa_rows = [
                {
                    "pass": False,
                    "issues": [
                        {
                            "type": "missing_material",
                            "severity": "high",
                            "start": 1.0,
                            "end": 2.0,
                            "suggested_action": "adjust_regions",
                            "suggested_regions_keyframes": [],
                        }
                    ],
                },
                {
                    "issues": [
                        {
                            "type": "wrong_region",
                            "severity": "high",
                            "start": 1.0,
                            "end": 2.0,
                            "material_present": True,
                            "background_present": False,
                            "safe_to_apply": True,
                            "suggested_action": "adjust_regions",
                            "suggested_regions_keyframes": [
                                {
                                    "t": 1.0,
                                    "regions_norm": [
                                        {"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.3}
                                    ],
                                }
                            ],
                        }
                    ]
                },
                {"pass": True, "issues": [], "meta": {}},
            ]
            qa_calls = []

            def fake_qa(**kwargs):
                payload = qa_rows[len(qa_calls)]
                qa_path = root / f"qa-{len(qa_calls)}.json"
                qa_path.write_text(json.dumps(payload), encoding="utf-8")
                qa_calls.append(kwargs)
                return qa_path, payload

            with patch(
                "app.pipeline._render_post_selection_case",
                return_value=(rendered_plan, rendered_video),
            ), patch(
                "app.pipeline._apply_post_selection_repair",
                side_effect=[None, (repaired_plan, repaired_video)],
            ), patch(
                "app.pipeline._run_post_selection_final_qa",
                side_effect=fake_qa,
            ):
                result = _post_selection_repair_and_reqa(
                    job_id="job_test",
                    original_path=original,
                    run_dir=root,
                    case_plan=initial_plan,
                    case_video=initial_video,
                    negative_profile=None,
                    hard_ad_start_sec=None,
                    prior_qa_payload=qa_rows[0],
                    force_rerender=True,
                    source_admission_work_dir=root,
                    require_source_admission=False,
                )

            self.assertIsNotNone(result)
            self.assertEqual(len(qa_calls), 3)
            self.assertEqual(qa_calls[0].get("mode", "final-qa"), "final-qa")
            self.assertEqual(qa_calls[1]["mode"], "repair-plan")
            self.assertEqual(qa_calls[2].get("mode", "final-qa"), "final-qa")
            self.assertTrue(result[3]["pass"])

    def test_final_geometry_finding_gets_one_last_bounded_plan_and_reqa(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            original = root / "source.mp4"
            initial_plan = root / "case.plan.json"
            initial_video = root / "case.mp4"
            rendered_plan = root / "rendered.plan.json"
            rendered_video = root / "rendered.mp4"
            second_plan = root / "second.plan.json"
            second_video = root / "second.mp4"
            third_plan = root / "third.plan.json"
            third_video = root / "third.mp4"
            fourth_plan = root / "fourth.plan.json"
            fourth_video = root / "fourth.mp4"
            for path in (
                original,
                initial_video,
                rendered_video,
                second_video,
                third_video,
                fourth_video,
            ):
                path.write_bytes(b"video")
            for path in (initial_plan, rendered_plan, second_plan, third_plan, fourth_plan):
                path.write_text(json.dumps({"frames": [keep_row(0.0)]}), encoding="utf-8")

            exact_issue = {
                "type": "background_leak",
                "severity": "high",
                "start": 1.0,
                "end": 2.0,
                "suggested_action": "full_green",
                "suggested_regions_keyframes": [],
            }
            geometry_without_coordinates = {
                "type": "background_leak",
                "severity": "high",
                "start": 3.0,
                "end": 4.0,
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [],
            }
            geometry_with_coordinates = {
                **geometry_without_coordinates,
                "suggested_regions_keyframes": [
                    {
                        "t": 3.0,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.3}
                        ],
                    }
                ],
            }
            qa_rows = [
                {"pass": False, "issues": [exact_issue]},
                {"pass": False, "issues": [exact_issue]},
                {"pass": False, "issues": [geometry_without_coordinates]},
                {"issues": [geometry_with_coordinates]},
                {"pass": True, "issues": [], "meta": {}},
            ]
            qa_calls = []

            def fake_qa(**kwargs):
                payload = qa_rows[len(qa_calls)]
                qa_path = root / f"qa-{len(qa_calls)}.json"
                qa_path.write_text(json.dumps(payload), encoding="utf-8")
                qa_calls.append(kwargs)
                return qa_path, payload

            with patch(
                "app.pipeline._apply_post_selection_repair",
                side_effect=[
                    (rendered_plan, rendered_video),
                    (second_plan, second_video),
                    (third_plan, third_video),
                    (fourth_plan, fourth_video),
                ],
            ), patch(
                "app.pipeline._run_post_selection_final_qa",
                side_effect=fake_qa,
            ):
                result = _post_selection_repair_and_reqa(
                    job_id="job_test",
                    original_path=original,
                    run_dir=root,
                    case_plan=initial_plan,
                    case_video=initial_video,
                    negative_profile=None,
                    hard_ad_start_sec=None,
                    prior_qa_payload=qa_rows[0],
                    force_rerender=True,
                    source_admission_work_dir=root,
                    require_source_admission=False,
                )

            self.assertIsNotNone(result)
            self.assertEqual(len(qa_calls), 5)
            self.assertEqual(
                [call.get("mode", "final-qa") for call in qa_calls],
                ["final-qa", "final-qa", "final-qa", "repair-plan", "final-qa"],
            )
            # The fourth QA call is the one final coordinate request; the next
            # and last call proves the newly rendered pixels.
            self.assertEqual(qa_calls[3]["coarse_qa_path"], root / "qa-2.json")
            self.assertTrue(result[3]["pass"])
            self.assertEqual(
                result[3]["meta"]["post_selection_final_geometry_source"],
                str(root / "qa-3.json"),
            )

    def test_final_exact_geometry_skips_redundant_repair_prompt(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            original = root / "source.mp4"
            initial_plan = root / "case.plan.json"
            initial_video = root / "case.mp4"
            second_plan = root / "second.plan.json"
            second_video = root / "second.mp4"
            third_plan = root / "third.plan.json"
            third_video = root / "third.mp4"
            fourth_plan = root / "fourth.plan.json"
            fourth_video = root / "fourth.mp4"
            fifth_plan = root / "fifth.plan.json"
            fifth_video = root / "fifth.mp4"
            for path in (
                original,
                initial_video,
                second_video,
                third_video,
                fourth_video,
                fifth_video,
            ):
                path.write_bytes(b"video")
            for path in (initial_plan, second_plan, third_plan, fourth_plan, fifth_plan):
                path.write_text(json.dumps({"frames": [keep_row(0.0)]}), encoding="utf-8")

            exact_issue = {
                "type": "background_leak",
                "severity": "high",
                "start": 1.0,
                "end": 2.0,
                "suggested_action": "full_green",
                "suggested_regions_keyframes": [],
            }
            final_exact = {
                "type": "missing_material",
                "severity": "high",
                "start": 3.0,
                "end": 4.0,
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": 3.0,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.3}
                        ],
                    }
                ],
            }
            qa_rows = [
                {"pass": False, "issues": [exact_issue]},
                {"pass": False, "issues": [exact_issue]},
                {"pass": False, "issues": [final_exact]},
                {"pass": True, "issues": [], "meta": {}},
            ]
            qa_calls = []

            def fake_qa(**kwargs):
                payload = qa_rows[len(qa_calls)]
                qa_path = root / f"qa-{len(qa_calls)}.json"
                qa_path.write_text(json.dumps(payload), encoding="utf-8")
                qa_calls.append(kwargs)
                return qa_path, payload

            with patch(
                "app.pipeline._apply_post_selection_repair",
                side_effect=[
                    (second_plan, second_video),
                    (third_plan, third_video),
                    (fourth_plan, fourth_video),
                    (fifth_plan, fifth_video),
                ],
            ), patch(
                "app.pipeline._run_post_selection_final_qa",
                side_effect=fake_qa,
            ):
                result = _post_selection_repair_and_reqa(
                    job_id="job_test",
                    original_path=original,
                    run_dir=root,
                    case_plan=initial_plan,
                    case_video=initial_video,
                    negative_profile=None,
                    hard_ad_start_sec=None,
                    prior_qa_payload={"pass": False, "issues": [exact_issue]},
                    force_rerender=True,
                    source_admission_work_dir=root,
                    require_source_admission=False,
                )

            self.assertIsNotNone(result)
            self.assertEqual(len(qa_calls), 4)
            self.assertTrue(all(call.get("mode", "final-qa") == "final-qa" for call in qa_calls))
            self.assertTrue(result[3]["pass"])
            self.assertEqual(
                result[3]["meta"]["post_selection_final_geometry_source"],
                str(root / "qa-2.json"),
            )

    def test_final_restoration_gets_one_cleanup_only_pass(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            original = root / "source.mp4"
            initial_plan = root / "initial.plan.json"
            initial_video = root / "initial.mp4"
            plans = [root / f"stage-{index}.plan.json" for index in range(7)]
            videos = [root / f"stage-{index}.mp4" for index in range(7)]
            for path in [original, initial_video, *videos]:
                path.write_bytes(b"video")
            for path in [initial_plan, *plans]:
                path.write_text(json.dumps({"frames": [keep_row(0.0)]}), encoding="utf-8")

            exact_leak = {
                "type": "background_leak",
                "severity": "high",
                "start": 1.0,
                "end": 1.5,
                "suggested_action": "full_green",
                "suggested_regions_keyframes": [],
            }
            geometry_without_coordinates = {
                "type": "missing_material",
                "severity": "high",
                "start": 3.0,
                "end": 5.0,
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [],
            }
            geometry_with_coordinates = {
                **geometry_without_coordinates,
                "safe_to_apply": True,
                "material_present": True,
                "background_present": False,
                "suggested_regions_keyframes": [
                    {
                        "t": 3.0,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.3}
                        ],
                    }
                ],
            }
            subtitle_crop = {
                "type": "subtitle_leak",
                "severity": "high",
                "start": 3.2,
                "end": 3.8,
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [],
            }
            multi_anchor_restore = {
                "type": "missing_material",
                "severity": "high",
                "start": 6.0,
                "end": 10.0,
                "suggested_action": "adjust_regions",
                "suggested_regions_keyframes": [
                    {
                        "t": timestamp,
                        "regions_norm": [
                            {"shape": "rect", "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.3}
                        ],
                    }
                    for timestamp in (6.0, 9.0)
                ],
            }
            qa_rows = [
                {"pass": False, "issues": [exact_leak]},
                {"pass": False, "issues": [geometry_without_coordinates]},
                {"issues": [geometry_with_coordinates]},
                {"pass": False, "issues": [exact_leak]},
                {"pass": False, "issues": [subtitle_crop]},
                {"pass": False, "issues": [multi_anchor_restore]},
                {"pass": False, "issues": [exact_leak]},
                {"pass": True, "issues": [], "meta": {}},
            ]
            qa_calls = []

            def fake_qa(**kwargs):
                payload = qa_rows[len(qa_calls)]
                qa_path = root / f"qa-{len(qa_calls)}.json"
                qa_path.write_text(json.dumps(payload), encoding="utf-8")
                qa_calls.append(kwargs)
                return qa_path, payload

            with patch(
                "app.pipeline._apply_post_selection_repair",
                side_effect=list(zip(plans, videos)),
            ), patch(
                "app.pipeline._run_post_selection_final_qa",
                side_effect=fake_qa,
            ):
                result = _post_selection_repair_and_reqa(
                    job_id="job_test",
                    original_path=original,
                    run_dir=root,
                    case_plan=initial_plan,
                    case_video=initial_video,
                    negative_profile=None,
                    hard_ad_start_sec=None,
                    prior_qa_payload={"pass": False, "issues": [exact_leak]},
                    force_rerender=True,
                    source_admission_work_dir=root,
                    require_source_admission=False,
                )

            self.assertIsNotNone(result)
            self.assertEqual(
                [call.get("mode", "final-qa") for call in qa_calls],
                [
                    "final-qa",
                    "final-qa",
                    "repair-plan",
                    "final-qa",
                    "final-qa",
                    "final-qa",
                    "final-qa",
                    "final-qa",
                ],
            )
            self.assertTrue(result[3]["pass"])


if __name__ == "__main__":
    unittest.main()


class ExpansionGuardTests(PlanAuditRepairTests):
    def test_cross_panel_suggestion_rejected(self):
        # Tight logo card must not union with a full-width video-panel rect.
        rect = {"shape": "rect", "x": 0.208, "y": 0.05, "w": 0.584, "h": 0.33}
        plan = frames_plan([keep_row(3.0, rect=rect), keep_row(4.0)])
        issues = [{
            "type": "overtrimmed",
            "safe_to_apply": True,
            "material_present": True,
            "start": 3.5,
            "end": 3.9,
            "suggested_regions_keyframes": [
                {"t": 3.5, "regions_norm": [{"x": 0.05, "y": 0.10, "w": 0.90, "h": 0.27}]},
            ],
        }]
        changed, updated = self.run_repair(plan, issues)
        first = (updated if changed else plan)["frames"][0]
        self.assertAlmostEqual(first["regions_norm"][0]["w"], 0.584)

    def test_modest_same_panel_refinement_accepted(self):
        rect = {"shape": "rect", "x": 0.30, "y": 0.10, "w": 0.40, "h": 0.30}
        plan = frames_plan([keep_row(4.0, rect=rect), keep_row(5.0)])
        issues = [{
            "type": "overtrimmed",
            "safe_to_apply": True,
            "material_present": True,
            "start": 4.2,
            "end": 4.4,
            "suggested_regions_keyframes": [
                {"t": 4.2, "regions_norm": [{"x": 0.26, "y": 0.08, "w": 0.47, "h": 0.34}]},
            ],
        }]
        changed, updated = self.run_repair(plan, issues)
        self.assertEqual(changed, 1)
        self.assertAlmostEqual(updated["frames"][0]["regions_norm"][0]["x"], 0.26)
