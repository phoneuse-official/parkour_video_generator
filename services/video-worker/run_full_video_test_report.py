#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path


PYTHON = sys.executable
ROOT = Path(__file__).resolve().parent


def script(name: str) -> str:
    return str(ROOT / name)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--tag", default="")
    return parser.parse_args()


def read_json(path: Path) -> dict[str, object]:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def export_video_path(run_dir: Path, filename: str) -> Path:
    export_dir = run_dir / "exports"
    export_dir.mkdir(parents=True, exist_ok=True)
    return export_dir / filename


def run_step(name: str, cmd: list[str]) -> dict[str, object]:
    started = time.perf_counter()
    result = subprocess.run(cmd, capture_output=True, text=True)
    elapsed = round(time.perf_counter() - started, 3)
    payload: dict[str, object] = {
        "name": name,
        "cmd": cmd,
        "seconds": elapsed,
        "returncode": result.returncode,
        "stdout": result.stdout.strip(),
        "stderr": result.stderr.strip(),
    }
    if result.returncode != 0:
        raise RuntimeError(json.dumps(payload, ensure_ascii=False, indent=2))
    return payload


def main() -> int:
    args = parse_args()
    original = Path(args.original).resolve()
    if not original.exists():
        raise SystemExit(f"Original video not found: {original}")

    tag = args.tag.strip() or original.stem
    work_dir = Path(args.work_dir).resolve()
    run_dir = work_dir / tag
    run_dir.mkdir(parents=True, exist_ok=True)

    stem = original.stem
    steps: list[dict[str, object]] = []

    plan_v1_path = run_dir / f"{stem}_full_video_plan.json"
    plan_v1_raw = run_dir / f"{stem}_full_video_plan_raw.txt"
    negative_profile_path = run_dir / f"{stem}_negative_profile.json"
    video_v1 = run_dir / f"{stem}_full_video_case_v1.mp4"
    video_v1_plan = video_v1.with_suffix(".plan.json")

    steps.append(
        run_step(
            "negative_profile_v0",
            [
                PYTHON,
                script("run_full_video_negative_profile.py"),
                "--original",
                str(original),
                "--work-dir",
                str(run_dir),
            ],
        )
    )

    steps.append(
        run_step(
            "full_plan_v1",
            [
                PYTHON,
                script("run_full_video_plan_once.py"),
                "--original",
                str(original),
                "--work-dir",
                str(run_dir),
                "--negative-profile",
                str(negative_profile_path),
            ],
        )
    )

    steps.append(
        run_step(
            "render_v1",
            [
                PYTHON,
                script("run_apply_full_video_plan.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v1_path),
                "--output",
                str(video_v1),
            ],
        )
    )

    targeted_v1_dir = run_dir / "targeted_v1"
    steps.append(
        run_step(
            "targeted_audit_v1",
            [
                PYTHON,
                script("run_full_video_targeted_audit.py"),
                "--original",
                str(original),
                "--plan",
                str(video_v1_plan),
                "--processed",
                str(video_v1),
                "--work-dir",
                str(targeted_v1_dir),
                "--negative-profile",
                str(negative_profile_path),
            ],
        )
    )

    targeted_audit_v1 = targeted_v1_dir / f"{video_v1.stem}_targeted_audit.json"
    plan_v2_path = run_dir / f"{stem}_full_video_plan_v2_targeted.json"
    video_v2 = run_dir / f"{stem}_full_video_case_v2_targeted.mp4"

    steps.append(
        run_step(
            "apply_targeted_repairs_v2",
            [
                PYTHON,
                script("run_apply_full_video_qa_repairs.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v1_path),
                "--qa",
                str(targeted_audit_v1),
                "--negative-profile",
                str(negative_profile_path),
                "--output",
                str(plan_v2_path),
            ],
        )
    )

    steps.append(
        run_step(
            "render_v2",
            [
                PYTHON,
                script("run_apply_full_video_plan.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v2_path),
                "--output",
                str(video_v2),
            ],
        )
    )

    plan_v3_path = run_dir / f"{stem}_full_video_plan_v3_boundary.json"
    video_v3 = run_dir / f"{stem}_full_video_case_v3_boundary.mp4"

    steps.append(
        run_step(
            "transition_calibrator_v3",
            [
                PYTHON,
                script("run_calibrate_keep_transitions.py"),
                "--full-plan",
                str(plan_v2_path),
                "--output",
                str(plan_v3_path),
            ],
        )
    )

    steps.append(
        run_step(
            "render_v3",
            [
                PYTHON,
                script("run_apply_full_video_plan.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v3_path),
                "--output",
                str(video_v3),
            ],
        )
    )

    final_qa_dir = run_dir / "final_qa_v3"
    steps.append(
        run_step(
            "full_video_final_qa_v3",
            [
                PYTHON,
                script("run_full_video_final_qa.py"),
                "--original",
                str(original),
                "--plan",
                str(video_v3.with_suffix(".plan.json")),
                "--processed",
                str(video_v3),
                "--work-dir",
                str(final_qa_dir),
            ],
        )
    )

    final_qa_path = final_qa_dir / f"{video_v3.stem}_full_video_final_qa.json"
    final_qa_payload = read_json(final_qa_path)
    coarse_issues = list(final_qa_payload.get("issues") or [])
    repair_dir = run_dir / "repair_plan_v4"
    precise_steps: list[dict[str, object]] = []
    merged_precise_issues: list[dict[str, object]] = []
    for issue_index, issue in enumerate(coarse_issues, start=1):
        issue_start = float(issue.get("start", 0.0))
        issue_end = float(issue.get("end", issue_start))
        repair_start = max(0.0, round(issue_start - 0.45, 3))
        repair_end = round(issue_end + 0.45, 3)
        issue_dir = repair_dir / f"issue_{issue_index:02d}"
        precise_steps.append(
            run_step(
                f"precise_repair_issue_{issue_index:02d}",
                [
                    PYTHON,
                    script("run_full_video_targeted_audit.py"),
                    "--mode",
                    "repair-plan",
                    "--original",
                    str(original),
                    "--plan",
                    str(video_v3.with_suffix(".plan.json")),
                    "--processed",
                    str(video_v3),
                    "--start",
                    f"{repair_start:.3f}",
                    "--end",
                    f"{repair_end:.3f}",
                    "--issue-description",
                    str(issue.get("description") or issue.get("type") or ""),
                    "--work-dir",
                    str(issue_dir),
                    "--negative-profile",
                    str(negative_profile_path),
                ],
            )
        )
        repair_issue_path = issue_dir / f"{video_v3.stem}_repair_plan.json"
        repair_issue_payload = read_json(repair_issue_path)
        merged_precise_issues.extend(list(repair_issue_payload.get("issues") or []))

    steps.append(
        {
            "name": "precise_repair_plan_v4",
            "cmd": ["per-issue precise repair aggregation"],
            "seconds": round(sum(float(step["seconds"]) for step in precise_steps), 3),
            "returncode": 0,
            "stdout": "",
            "stderr": "",
            "substeps": precise_steps,
        }
    )

    repair_plan_v4 = repair_dir / f"{video_v3.stem}_repair_plan_merged.json"
    write_json(repair_plan_v4, {"issues": merged_precise_issues})
    plan_v4_path = run_dir / f"{stem}_full_video_plan_v4_precise.json"
    video_v4 = run_dir / f"{stem}_full_video_case_v4_precise.mp4"

    steps.append(
        run_step(
            "apply_precise_repairs_v4",
            [
                PYTHON,
                script("run_apply_full_video_qa_repairs.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v3_path),
                "--qa",
                str(repair_plan_v4),
                "--negative-profile",
                str(negative_profile_path),
                "--output",
                str(plan_v4_path),
            ],
        )
    )

    steps.append(
        run_step(
            "render_v4",
            [
                PYTHON,
                script("run_apply_full_video_plan.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v4_path),
                "--output",
                str(video_v4),
            ],
        )
    )

    final_qa_v4_dir = run_dir / "final_qa_v4"
    steps.append(
        run_step(
            "full_video_final_qa_v4",
            [
                PYTHON,
                script("run_full_video_final_qa.py"),
                "--original",
                str(original),
                "--plan",
                str(video_v4.with_suffix(".plan.json")),
                "--processed",
                str(video_v4),
                "--work-dir",
                str(final_qa_v4_dir),
            ],
        )
    )

    targeted_payload = read_json(targeted_audit_v1)
    repair_plan_payload = read_json(repair_plan_v4)
    final_qa_v4_path = final_qa_v4_dir / f"{video_v4.stem}_full_video_final_qa.json"
    final_qa_v4_payload = read_json(final_qa_v4_path)

    exported_video = export_video_path(run_dir, f"{stem}_{tag}_auto_v4_precise.mp4")
    shutil.copy2(video_v4, exported_video)

    report = {
        "original": str(original),
        "run_dir": str(run_dir),
        "exported_video": str(exported_video),
        "desktop_video": str(exported_video),
        "steps": steps,
        "durations": {step["name"]: step["seconds"] for step in steps},
        "total_seconds": round(sum(float(step["seconds"]) for step in steps), 3),
        "artifacts": {
            "negative_profile": str(negative_profile_path),
            "plan_v1": str(plan_v1_path),
            "plan_v2": str(plan_v2_path),
            "plan_v3": str(plan_v3_path),
            "plan_v4": str(plan_v4_path),
            "video_v1": str(video_v1),
            "video_v2": str(video_v2),
            "video_v3": str(video_v3),
            "video_v4": str(video_v4),
            "targeted_audit_v1": str(targeted_audit_v1),
            "final_qa_v3": str(final_qa_path),
            "repair_plan_v4": str(repair_plan_v4),
            "final_qa_v4": str(final_qa_v4_path),
        },
        "targeted_audit_summary": {
            "issue_count": len(targeted_payload.get("issues") or []),
            "issues": targeted_payload.get("issues") or [],
        },
        "final_qa_summary": {
            "overall_score": final_qa_payload.get("overall_score"),
            "pass": final_qa_payload.get("pass"),
            "issue_count": len(final_qa_payload.get("issues") or []),
            "issues": final_qa_payload.get("issues") or [],
        },
        "repair_plan_summary": {
            "issue_count": len(repair_plan_payload.get("issues") or []),
            "issues": repair_plan_payload.get("issues") or [],
        },
        "final_qa_v4_summary": {
            "overall_score": final_qa_v4_payload.get("overall_score"),
            "pass": final_qa_v4_payload.get("pass"),
            "issue_count": len(final_qa_v4_payload.get("issues") or []),
            "issues": final_qa_v4_payload.get("issues") or [],
        },
    }

    report_path = run_dir / f"{stem}_{tag}_test_report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"report": str(report_path), "desktop_video": str(desktop_video), "total_seconds": report["total_seconds"]}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
