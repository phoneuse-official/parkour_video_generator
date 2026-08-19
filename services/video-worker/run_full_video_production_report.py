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


def count_raw_files(run_dir: Path) -> int:
    return sum(1 for _ in run_dir.rglob("*_raw.txt"))


def export_video_path(run_dir: Path, filename: str) -> Path:
    export_dir = run_dir / "exports"
    export_dir.mkdir(parents=True, exist_ok=True)
    return export_dir / filename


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

    exported_video = export_video_path(run_dir, f"{stem}_{tag}_auto_v3_boundary.mp4")
    shutil.copy2(video_v3, exported_video)

    targeted_payload = read_json(targeted_audit_v1)
    report = {
        "original": str(original),
        "run_dir": str(run_dir),
        "exported_video": str(exported_video),
        "desktop_video": str(exported_video),
        "steps": steps,
        "durations": {step["name"]: step["seconds"] for step in steps},
        "total_seconds": round(sum(float(step["seconds"]) for step in steps), 3),
        "gemini_raw_count": count_raw_files(run_dir),
        "artifacts": {
            "negative_profile": str(negative_profile_path),
            "plan_v1": str(plan_v1_path),
            "plan_v2": str(plan_v2_path),
            "plan_v3": str(plan_v3_path),
            "video_v1": str(video_v1),
            "video_v2": str(video_v2),
            "video_v3": str(video_v3),
            "targeted_audit_v1": str(targeted_audit_v1),
        },
        "targeted_audit_summary": {
            "issue_count": len(targeted_payload.get("issues") or []),
            "issues": targeted_payload.get("issues") or [],
        },
    }
    report_path = run_dir / f"{stem}_{tag}_production_report.json"
    write_json(report_path, report)
    print(json.dumps({"report": str(report_path), "desktop_video": str(desktop_video), "total_seconds": report["total_seconds"]}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
