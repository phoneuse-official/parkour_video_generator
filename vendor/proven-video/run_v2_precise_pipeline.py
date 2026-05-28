#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

from pipeline_review_windows import run_issue_repair_plans, run_segmented_targeted_audit


PYTHON = sys.executable
PROJECT_ROOT = Path(__file__).resolve().parent
APP_ROOT = PROJECT_ROOT.parents[1]
CODEX_ROOT = Path(os.getenv("CODEX_VIDEO_ROOT_DIR", APP_ROOT / "services" / "video-worker"))
FINAL_QA = CODEX_ROOT / "run_full_video_final_qa.py"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--tag", default="")
    parser.add_argument("--window-sec", type=float, default=5.0)
    parser.add_argument("--dense-step-sec", type=float, default=0.1)
    parser.add_argument("--dense-pad-sec", type=float, default=0.16)
    parser.add_argument("--dense-window-sec", type=float, default=0.05)
    parser.add_argument("--dense-clip-radius-sec", type=float, default=0.45)
    parser.add_argument("--max-risk-points", type=int, default=9)
    parser.add_argument("--direct-full-green-max-sec", type=float, default=0.6)
    parser.add_argument("--desktop-dir", default=str(PROJECT_ROOT / ".runtime" / "exports"))
    parser.add_argument("--planner-temperature", type=float, default=0.3)
    parser.add_argument("--reviewer-temperature", type=float, default=0.0)
    parser.add_argument("--director-sample-every-sec", type=float, default=1.0)
    parser.add_argument("--director-clip-radius-sec", type=float, default=0.9)
    parser.add_argument("--director-max-workers", type=int, default=4)
    return parser.parse_args()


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


def run_step_cached(name: str, cmd: list[str], outputs: list[Path]) -> dict[str, object]:
    if outputs and all(path.exists() for path in outputs):
        return {
            "name": name,
            "cmd": cmd,
            "seconds": 0.0,
            "returncode": 0,
            "stdout": "",
            "stderr": "",
            "reused": True,
        }
    return run_step(name, cmd)


def read_json(path: Path) -> dict[str, object]:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def ffprobe_duration(path: Path) -> float:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return float((result.stdout or "0").strip() or "0")


def merge_issues(issues: list[dict[str, object]], gap_sec: float = 0.15) -> list[dict[str, object]]:
    if not issues:
        return []
    ordered = sorted(issues, key=lambda item: (float(item.get("start", 0.0)), float(item.get("end", 0.0))))
    merged = [dict(ordered[0])]
    for issue in ordered[1:]:
        prev = merged[-1]
        same_type = str(prev.get("type")) == str(issue.get("type"))
        same_action = str(prev.get("suggested_action")) == str(issue.get("suggested_action"))
        gap = float(issue.get("start", 0.0)) - float(prev.get("end", 0.0))
        if same_type and same_action and gap <= gap_sec:
            prev["end"] = max(float(prev.get("end", 0.0)), float(issue.get("end", 0.0)))
            prev["severity"] = "high" if "high" in {prev.get("severity"), issue.get("severity")} else prev.get("severity")
            prev["description"] = " | ".join(
                part
                for part in dict.fromkeys(
                    [str(prev.get("description", "")).strip(), str(issue.get("description", "")).strip()]
                )
                if part
            )
            prev["material_present"] = bool(prev.get("material_present")) or bool(issue.get("material_present"))
            prev["background_present"] = bool(prev.get("background_present")) or bool(issue.get("background_present"))
            prev["safe_to_apply"] = bool(prev.get("safe_to_apply", True)) and bool(issue.get("safe_to_apply", True))
            prev["material_integrity_score"] = min(
                float(prev.get("material_integrity_score", 100.0)),
                float(issue.get("material_integrity_score", 100.0)),
            )
            prev["background_leak_score"] = min(
                float(prev.get("background_leak_score", 100.0)),
                float(issue.get("background_leak_score", 100.0)),
            )
            prev_kf = list(prev.get("suggested_regions_keyframes") or [])
            next_kf = list(issue.get("suggested_regions_keyframes") or [])
            if prev_kf and next_kf:
                prev["suggested_regions_keyframes"] = [prev_kf[0], next_kf[-1]]
            continue
        merged.append(dict(issue))
    for issue in merged:
        issue["start"] = round(float(issue.get("start", 0.0)), 3)
        issue["end"] = round(float(issue.get("end", 0.0)), 3)
    return merged


def build_sparse_probe_times(
    start: float,
    end: float,
    duration: float,
    step_sec: float,
    pad_sec: float,
    max_points: int,
) -> list[float]:
    lo = max(0.0, start - pad_sec)
    hi = min(duration, end + pad_sec)
    center = (start + end) / 2.0
    risk_len = max(0.0, end - start)
    candidates = {
        round(lo, 3),
        round(start, 3),
        round(min(duration, start + step_sec), 3),
        round(center, 3),
        round(max(0.0, end - step_sec), 3),
        round(end, 3),
        round(hi, 3),
    }
    if risk_len > 0.6:
        candidates.add(round(start + risk_len * 0.25, 3))
        candidates.add(round(start + risk_len * 0.75, 3))
    if risk_len > 1.2:
        candidates.add(round(start + risk_len * 0.125, 3))
        candidates.add(round(start + risk_len * 0.875, 3))
    ordered = sorted(value for value in candidates if lo - 1e-6 <= value <= hi + 1e-6)
    if len(ordered) <= max_points:
        return ordered
    # Prefer edge and center probes; then downsample the rest evenly.
    keep = [ordered[0], ordered[1], ordered[len(ordered) // 2], ordered[-2], ordered[-1]]
    keep = sorted(set(keep))
    remaining = [value for value in ordered if value not in keep]
    while len(keep) < max_points and remaining:
        stride = max(1, len(remaining) // max(1, max_points - len(keep)))
        keep.extend(remaining[::stride][: max_points - len(keep)])
        keep = sorted(set(keep))
        remaining = [value for value in ordered if value not in keep]
    return keep[:max_points]


def issue_duration(issue: dict[str, object]) -> float:
    return max(0.0, float(issue.get("end", 0.0)) - float(issue.get("start", 0.0)))


def should_direct_apply_issue(issue: dict[str, object], max_sec: float) -> bool:
    return (
        str(issue.get("suggested_action") or "") == "full_green"
        and bool(issue.get("background_present", False))
        and not bool(issue.get("material_present", True))
        and bool(issue.get("safe_to_apply", True))
        and issue_duration(issue) <= max_sec
    )


def choose_effective_window_sec(duration: float, requested_window_sec: float) -> float:
    window_sec = max(1.0, float(requested_window_sec))
    if window_sec > 5.0:
        return round(window_sec, 3)
    if duration >= 55.0:
        return 6.5
    if duration >= 40.0:
        return 6.0
    return round(window_sec, 3)


def issue_overlap_ratio(a_start: float, a_end: float, b_start: float, b_end: float) -> float:
    overlap = max(0.0, min(a_end, b_end) - max(a_start, b_start))
    denom = max(1e-6, min(a_end - a_start, b_end - b_start))
    return overlap / denom


def issue_is_covered(
    issue: dict[str, object],
    repairs: list[dict[str, object]],
    min_ratio: float = 0.6,
    point_tolerance_sec: float = 0.15,
) -> bool:
    issue_start = float(issue.get("start", 0.0))
    issue_end = float(issue.get("end", issue_start))
    issue_len = max(0.0, issue_end - issue_start)
    for repair in repairs:
        repair_start = float(repair.get("start", 0.0))
        repair_end = float(repair.get("end", repair_start))
        if str(repair.get("suggested_action") or "").strip() not in {"adjust_regions", "full_green"}:
            continue
        if issue_len <= point_tolerance_sec:
            point = issue_start
            if repair_start - point_tolerance_sec <= point <= repair_end + point_tolerance_sec:
                return True
            if abs(repair_start - point) <= point_tolerance_sec:
                return True
            if abs(repair_end - point) <= point_tolerance_sec:
                return True
            continue
        if issue_overlap_ratio(issue_start, issue_end, repair_start, repair_end) < min_ratio:
            continue
        return True
    return False


def build_interval_issue_description(issue: dict[str, object]) -> str:
    issue_type = str(issue.get("type") or "unknown")
    description = str(issue.get("description") or "").strip()
    material_present = bool(issue.get("material_present", True))
    background_present = bool(issue.get("background_present", False))
    return (
        "Generate the final executable boundary plan for this entire focused interval. "
        f"Current coarse issue type: {issue_type}. "
        f"material_present={str(material_present).lower()}, background_present={str(background_present).lower()}. "
        f"Coarse report: {description}"
    )


def count_raw_files(path: Path) -> int:
    return sum(1 for _ in path.rglob("*_raw.txt"))


def collect_fallback_events(run_dir: Path, negative_profile_path: Path) -> list[dict[str, object]]:
    events: list[dict[str, object]] = []
    if negative_profile_path.exists():
        try:
            negative_payload = read_json(negative_profile_path)
        except Exception:
            negative_payload = {}
        fallback_reason = str(negative_payload.get("fallback_reason") or "").strip()
        if fallback_reason:
            events.append(
                {
                    "stage": "negative_profile",
                    "path": str(negative_profile_path),
                    "reason": fallback_reason,
                }
            )
    for raw_path in sorted(run_dir.rglob("*.txt")):
        try:
            payload = json.loads(raw_path.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(payload, dict) or not payload.get("fallback"):
            continue
        events.append(
            {
                "stage": str(payload.get("stage") or "unknown"),
                "path": str(raw_path),
                "time_sec": payload.get("time_sec"),
                "reason": str(payload.get("error") or "").strip(),
            }
        )
    return events


def build_gate_result(final_qa_payload: dict[str, object]) -> dict[str, object]:
    qa_pass = bool(final_qa_payload.get("pass"))
    issues = list(final_qa_payload.get("issues") or [])
    summary = str(final_qa_payload.get("summary") or "").strip()
    if qa_pass:
        reason = summary or "Final QA passed."
    else:
        reason = summary or f"Final QA failed with {len(issues)} issue(s)."
    return {
        "release_ready": qa_pass,
        "reason": reason,
        "overall_score": final_qa_payload.get("overall_score"),
        "issue_count": len(issues),
    }


def main() -> int:
    args = parse_args()
    original = Path(args.original).resolve()
    if not original.exists():
        raise SystemExit(f"Original video not found: {original}")

    tag = args.tag.strip() or original.stem
    work_root = Path(args.work_dir).resolve()
    run_dir = work_root / tag
    run_dir.mkdir(parents=True, exist_ok=True)
    desktop_dir = Path(args.desktop_dir).resolve()
    desktop_dir.mkdir(parents=True, exist_ok=True)

    stem = original.stem
    steps: list[dict[str, object]] = []

    negative_profile_path = run_dir / f"{stem}_negative_profile.json"
    plan_v1 = run_dir / f"{stem}_full_video_plan.json"
    video_v1 = run_dir / f"{stem}_full_video_case_v1.mp4"
    targeted_v1_dir = run_dir / "targeted_v1"
    targeted_v1_json = targeted_v1_dir / f"{video_v1.stem}_targeted_audit.json"
    plan_v2 = run_dir / f"{stem}_full_video_plan_v2_targeted.json"
    video_v2 = run_dir / f"{stem}_full_video_case_v2_targeted.mp4"
    plan_v3 = run_dir / f"{stem}_full_video_plan_v3_boundary.json"
    video_v3 = run_dir / f"{stem}_full_video_case_v3_boundary.mp4"

    steps.append(
        run_step_cached(
            "negative_profile_v0",
            [
                PYTHON,
                str(CODEX_ROOT / "run_full_video_negative_profile.py"),
                "--original",
                str(original),
                "--work-dir",
                str(run_dir),
            ],
            [negative_profile_path],
        )
    )
    steps.append(
        run_step_cached(
            "full_plan_v1",
            [
                PYTHON,
                str(CODEX_ROOT / "run_full_video_plan_once.py"),
                "--original",
                str(original),
                "--work-dir",
                str(run_dir),
                "--negative-profile",
                str(negative_profile_path),
                "--planner-temperature",
                str(args.planner_temperature),
                "--reviewer-temperature",
                str(args.reviewer_temperature),
                "--sample-every-sec",
                str(args.director_sample_every_sec),
                "--clip-radius-sec",
                str(args.director_clip_radius_sec),
                "--max-workers",
                str(args.director_max_workers),
            ],
            [plan_v1],
        )
    )
    steps.append(
        run_step_cached(
            "render_v1",
            [
                PYTHON,
                str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v1),
                "--output",
                str(video_v1),
            ],
            [video_v1, video_v1.with_suffix(".plan.json")],
        )
    )
    duration = ffprobe_duration(original)
    effective_window_sec = choose_effective_window_sec(duration, args.window_sec)
    steps.append(
        run_segmented_targeted_audit(
            name="targeted_audit_v1",
            python_bin=PYTHON,
            audit_script=CODEX_ROOT / "run_full_video_targeted_audit.py",
            original=original,
            plan=video_v1.with_suffix(".plan.json"),
            processed=video_v1,
            work_dir=targeted_v1_dir,
            negative_profile=negative_profile_path,
            reviewer_temperature=args.reviewer_temperature,
            duration=duration,
            window_sec=effective_window_sec,
            max_workers=args.director_max_workers,
            issue_description=(
                f"Audit this fixed {effective_window_sec:.1f}s candidate window for background leakage, subtitle leakage, "
                "character leakage, or overtrimmed source material."
            ),
            merged_output_path=targeted_v1_json,
            merge_gap_sec=0.15,
            merge_issues=merge_issues,
        )
    )
    steps.append(
        run_step_cached(
            "apply_targeted_repairs_v2",
            [
                PYTHON,
                str(CODEX_ROOT / "run_apply_full_video_qa_repairs.py"),
                "--full-plan",
                str(plan_v1),
                "--qa",
                str(targeted_v1_json),
                "--negative-profile",
                str(negative_profile_path),
                "--output",
                str(plan_v2),
            ],
            [plan_v2],
        )
    )
    steps.append(
        run_step_cached(
            "render_v2",
            [
                PYTHON,
                str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v2),
                "--output",
                str(video_v2),
            ],
            [video_v2, video_v2.with_suffix(".plan.json")],
        )
    )
    steps.append(
        run_step_cached(
            "transition_calibrator_v3",
            [
                PYTHON,
                str(CODEX_ROOT / "run_calibrate_keep_transitions.py"),
                "--full-plan",
                str(plan_v2),
                "--output",
                str(plan_v3),
            ],
            [plan_v3],
        )
    )
    steps.append(
        run_step_cached(
            "render_v3",
            [
                PYTHON,
                str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v3),
                "--output",
                str(video_v3),
            ],
            [video_v3, video_v3.with_suffix(".plan.json")],
        )
    )

    compare_dir = run_dir / "compare_windows_v4"
    coarse_path = compare_dir / f"{stem}_compare_windows_merged_issues.json"
    steps.append(
        run_segmented_targeted_audit(
            name="compare_windows_v4",
            python_bin=PYTHON,
            audit_script=CODEX_ROOT / "run_full_video_targeted_audit.py",
            original=original,
            plan=video_v3.with_suffix(".plan.json"),
            processed=video_v3,
            work_dir=compare_dir,
            negative_profile=negative_profile_path,
            reviewer_temperature=args.reviewer_temperature,
            duration=duration,
            window_sec=effective_window_sec,
            max_workers=args.director_max_workers,
            issue_description=f"Audit this fixed {effective_window_sec:.1f}s compare clip for background leakage or overtrimmed source material.",
            merged_output_path=coarse_path,
            merge_gap_sec=0.15,
            merge_issues=merge_issues,
        )
    )
    coarse_merged = list(read_json(coarse_path).get("issues") or [])

    interval_repair_dir = run_dir / "interval_repair_v5"
    interval_repair_path = interval_repair_dir / f"{stem}_interval_repair_merged_issues.json"
    steps.append(
        run_issue_repair_plans(
            name="interval_repair_v5",
            python_bin=PYTHON,
            audit_script=CODEX_ROOT / "run_full_video_targeted_audit.py",
            original=original,
            plan=video_v3.with_suffix(".plan.json"),
            processed=video_v3,
            work_dir=interval_repair_dir,
            negative_profile=negative_profile_path,
            reviewer_temperature=args.reviewer_temperature,
            issues=coarse_merged,
            max_workers=args.director_max_workers,
            issue_description_builder=build_interval_issue_description,
            merged_output_path=interval_repair_path,
            merge_gap_sec=0.04,
            merge_issues=merge_issues,
        )
    )
    interval_repairs = list(read_json(interval_repair_path).get("issues") or [])
    unresolved_coarse = [issue for issue in coarse_merged if not issue_is_covered(issue, interval_repairs)]

    dense_dir = run_dir / "dense_v2"
    dense_dir.mkdir(parents=True, exist_ok=True)
    dense_steps: list[dict[str, object]] = []
    dense_issues: list[dict[str, object]] = []
    for index, issue in enumerate(unresolved_coarse, start=1):
        if should_direct_apply_issue(issue, args.direct_full_green_max_sec):
            dense_issues.append(dict(issue))
            dense_steps.append(
                {
                    "name": f"dense_issue_{index:02d}",
                    "cmd": ["direct_apply_short_full_green"],
                    "seconds": 0.0,
                    "returncode": 0,
                    "stdout": "",
                    "stderr": "",
                    "reused": False,
                    "skipped_dense": True,
                }
            )
            continue
        issue_dir = dense_dir / f"issue_{index:02d}"
        times = build_sparse_probe_times(
            float(issue.get("start", 0.0)),
            float(issue.get("end", 0.0)),
            duration,
            args.dense_step_sec,
            args.dense_pad_sec,
            args.max_risk_points,
        )
        dense_issue_path = issue_dir / f"{video_v3.stem}_dense_keep_issues.json"
        dense_steps.append(
            run_step_cached(
                f"dense_issue_{index:02d}",
                [
                    PYTHON,
                    str(CODEX_ROOT / "run_dense_keep_frame_audit.py"),
                    "--original",
                    str(original),
                    "--plan",
                    str(video_v3.with_suffix(".plan.json")),
                    "--full-plan",
                    str(plan_v3),
                    "--processed",
                    str(video_v3),
                    "--work-dir",
                    str(issue_dir),
                    "--times",
                    ",".join(f"{value:.3f}" for value in times),
                    "--window-sec",
                    f"{args.dense_window_sec:.2f}",
                    "--clip-radius-sec",
                    f"{args.dense_clip_radius_sec:.2f}",
                    "--max-workers",
                    "2",
                    "--reviewer-temperature",
                    str(args.reviewer_temperature),
                ],
                [dense_issue_path],
            )
        )
        dense_payload = read_json(dense_issue_path)
        dense_issues.extend(list(dense_payload.get("issues") or []))
    steps.append(
        {
            "name": "dense_frame_recheck_v2",
            "cmd": ["sparse dense scan only on Gemini-flagged risk windows"],
            "seconds": round(sum(float(step["seconds"]) for step in dense_steps), 3),
            "returncode": 0,
            "stdout": "",
            "stderr": "",
            "substeps": dense_steps,
        }
    )

    dense_merged = merge_issues(interval_repairs + dense_issues, gap_sec=0.04)
    dense_path = dense_dir / f"{video_v3.stem}_dense_merged_issues.json"
    write_json(
        dense_path,
        {
            "original": str(original),
            "processed": str(video_v3),
            "issue_count": len(dense_merged),
            "issues": dense_merged,
        },
    )

    plan_v4 = run_dir / f"{stem}_full_video_plan_v4_precise.json"
    video_v4 = run_dir / f"{stem}_full_video_case_v4_precise.mp4"
    steps.append(
        run_step_cached(
            "apply_precise_repairs_v2",
            [
                PYTHON,
                str(CODEX_ROOT / "run_apply_full_video_qa_repairs.py"),
                "--full-plan",
                str(plan_v3),
                "--qa",
                str(dense_path),
                "--negative-profile",
                str(negative_profile_path),
                "--output",
                str(plan_v4),
            ],
            [plan_v4],
        )
    )
    steps.append(
        run_step_cached(
            "render_v4",
            [
                PYTHON,
                str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v4),
                "--output",
                str(video_v4),
            ],
            [video_v4, video_v4.with_suffix(".plan.json")],
        )
    )
    final_qa_dir = run_dir / "final_qa_v4"
    final_qa_path = final_qa_dir / f"{video_v4.stem}_full_video_final_qa.json"
    steps.append(
        run_step_cached(
            "full_video_final_qa_v4",
            [
                PYTHON,
                str(FINAL_QA),
                "--original",
                str(original),
                "--plan",
                str(video_v4.with_suffix(".plan.json")),
                "--processed",
                str(video_v4),
                "--work-dir",
                str(final_qa_dir),
            ],
            [final_qa_path],
        )
    )
    final_qa_payload = read_json(final_qa_path)
    gate_result = build_gate_result(final_qa_payload)

    rough_desktop = desktop_dir / f"{stem}_rough_auto_v3_boundary.mp4"
    precise_desktop = desktop_dir / f"{stem}_precise_auto_v4.mp4"
    shutil.copy2(video_v3, rough_desktop)
    shutil.copy2(video_v4, precise_desktop)
    fallback_events = collect_fallback_events(run_dir, negative_profile_path)

    report = {
        "original": str(original),
        "run_dir": str(run_dir),
        "rough_video": str(rough_desktop),
        "precise_video": str(precise_desktop),
        "steps": steps,
        "durations": {step["name"]: step["seconds"] for step in steps},
        "total_seconds": round(sum(float(step["seconds"]) for step in steps), 3),
        "gemini_raw_count": count_raw_files(run_dir),
        "fallback_count": len(fallback_events),
        "fallback_events": fallback_events,
        "director_settings": {
            "planner_temperature": args.planner_temperature,
            "reviewer_temperature": args.reviewer_temperature,
            "sample_every_sec": args.director_sample_every_sec,
            "clip_radius_sec": args.director_clip_radius_sec,
            "max_workers": args.director_max_workers,
            "window_sec": effective_window_sec,
        },
        "artifacts": {
            "negative_profile": str(negative_profile_path),
            "plan_v1": str(plan_v1),
            "plan_v2": str(plan_v2),
            "plan_v3": str(plan_v3),
            "plan_v4": str(plan_v4),
            "video_v1": str(video_v1),
            "video_v2": str(video_v2),
            "video_v3": str(video_v3),
            "video_v4": str(video_v4),
            "targeted_audit_v1": str(targeted_v1_json),
            "compare_windows_merged": str(coarse_path),
            "interval_repair_merged": str(interval_repair_path),
            "dense_merged": str(dense_path),
            "final_qa_v4": str(final_qa_path),
        },
        "compare_window_issue_count": len(coarse_merged),
        "interval_repair_issue_count": len(interval_repairs),
        "dense_fallback_issue_count": len(dense_issues),
        "dense_issue_count": len(dense_merged),
        "final_qa_summary": final_qa_payload,
        "final_qa_v4_summary": final_qa_payload,
        "gate_result": gate_result,
    }
    report_path = run_dir / f"{stem}_{tag}_v2_precise_report.json"
    write_json(report_path, report)
    print(
        json.dumps(
            {
                "report": str(report_path),
                "rough_video": str(rough_desktop),
                "precise_video": str(precise_desktop),
                "total_seconds": report["total_seconds"],
                "gemini_raw_count": report["gemini_raw_count"],
                "final_qa_pass": bool(final_qa_payload.get("pass")),
                "release_ready": bool(gate_result.get("release_ready")),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
