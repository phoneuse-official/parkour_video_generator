import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from app.pipeline import (
    _reset_case_plan_from_selected_full_plan,
    apply_dense_audit_repairs_to_plan,
)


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
