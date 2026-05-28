from __future__ import annotations

import json
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Callable


MergeIssuesFn = Callable[[list[dict[str, object]], float], list[dict[str, object]]]
IssueDescriptionFn = Callable[[dict[str, object]], str]


def run_step(name: str, cmd: list[str]) -> dict[str, object]:
    return run_step_with_timeout(name, cmd, timeout_sec=None)


def run_step_with_timeout(name: str, cmd: list[str], timeout_sec: float | None) -> dict[str, object]:
    started = time.perf_counter()
    timeout = None if timeout_sec is None else max(1.0, float(timeout_sec))
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        elapsed = round(time.perf_counter() - started, 3)
        stdout = (exc.stdout or "").strip()
        stderr = (exc.stderr or "").strip()
        payload: dict[str, object] = {
            "name": name,
            "cmd": cmd,
            "seconds": elapsed,
            "returncode": 124,
            "stdout": stdout,
            "stderr": stderr,
            "timed_out": True,
            "timeout_sec": timeout,
        }
        raise RuntimeError(json.dumps(payload, ensure_ascii=False, indent=2))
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


def run_step_cached(
    name: str,
    cmd: list[str],
    outputs: list[Path],
    *,
    timeout_sec: float | None = None,
) -> dict[str, object]:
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
    return run_step_with_timeout(name, cmd, timeout_sec=timeout_sec)


def read_json(path: Path) -> dict[str, object]:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def build_windows(duration: float, window_sec: float) -> list[tuple[int, float, float]]:
    if duration <= 0:
        return []
    if window_sec <= 0:
        raise ValueError("window_sec must be positive")
    windows: list[tuple[int, float, float]] = []
    index = 1
    start = 0.0
    while start < duration - 1e-6:
        end = min(duration, start + window_sec)
        windows.append((index, round(start, 3), round(end, 3)))
        start = round(start + window_sec, 3)
        index += 1
    return windows


def issue_duration(issue: dict[str, object]) -> float:
    start = float(issue.get("start", 0.0))
    end = float(issue.get("end", start))
    return max(0.0, end - start)


def issue_has_full_span_keyframes(issue: dict[str, object], tolerance_sec: float = 0.25) -> bool:
    keyframes = list(issue.get("suggested_regions_keyframes") or [])
    if len(keyframes) < 2:
        return False
    start = float(issue.get("start", 0.0))
    end = float(issue.get("end", start))
    first_t = float((keyframes[0] or {}).get("t", start))
    last_t = float((keyframes[-1] or {}).get("t", end))
    return abs(first_t - start) <= tolerance_sec and abs(last_t - end) <= tolerance_sec


def region_bounds(region: dict[str, object]) -> tuple[float, float, float, float] | None:
    if str(region.get("shape") or "") == "circle":
        cx = float(region.get("cx", 0.5))
        cy = float(region.get("cy", 0.5))
        r = max(0.0, float(region.get("r", 0.0)))
        return (cx - r, cy - r, cx + r, cy + r)
    if str(region.get("shape") or "") == "rect":
        x = float(region.get("x", 0.0))
        y = float(region.get("y", 0.0))
        w = max(0.0, float(region.get("w", 0.0)))
        h = max(0.0, float(region.get("h", 0.0)))
        return (x, y, x + w, y + h)
    return None


def region_area(region: dict[str, object]) -> float:
    if str(region.get("shape") or "") == "circle":
        radius = max(0.0, float(region.get("r", 0.0)))
        return 3.141592653589793 * radius * radius
    if str(region.get("shape") or "") == "rect":
        return max(0.0, float(region.get("w", 0.0))) * max(0.0, float(region.get("h", 0.0)))
    return 0.0


def issue_keyframes(issue: dict[str, object]) -> list[dict[str, object]]:
    return [frame for frame in list(issue.get("suggested_regions_keyframes") or []) if isinstance(frame, dict)]


def issue_average_region_area(issue: dict[str, object]) -> float:
    keyframes = issue_keyframes(issue)
    if not keyframes:
        return 0.0
    totals: list[float] = []
    for keyframe in keyframes:
        regions = [region for region in list(keyframe.get("regions_norm") or []) if isinstance(region, dict)]
        totals.append(sum(region_area(region) for region in regions))
    if not totals:
        return 0.0
    return sum(totals) / float(len(totals))


def issue_region_envelope(issue: dict[str, object]) -> tuple[float, float, float, float] | None:
    left = top = right = bottom = None
    for keyframe in issue_keyframes(issue):
        for region in list(keyframe.get("regions_norm") or []):
            if not isinstance(region, dict):
                continue
            bounds = region_bounds(region)
            if bounds is None:
                continue
            x1, y1, x2, y2 = bounds
            left = x1 if left is None else min(left, x1)
            top = y1 if top is None else min(top, y1)
            right = x2 if right is None else max(right, x2)
            bottom = y2 if bottom is None else max(bottom, y2)
    if None in {left, top, right, bottom}:
        return None
    return (float(left), float(top), float(right), float(bottom))


def repair_is_looser_background_fix(
    source_issue: dict[str, object],
    repair_issue: dict[str, object],
    *,
    expansion_tol: float = 0.02,
    area_ratio_tol: float = 1.08,
) -> bool:
    if str(source_issue.get("type") or "").strip().lower() != "background_leak":
        return False
    if str(repair_issue.get("type") or "").strip().lower() != "background_leak":
        return False
    if str(source_issue.get("suggested_action") or "").strip().lower() != "adjust_regions":
        return False
    if str(repair_issue.get("suggested_action") or "").strip().lower() != "adjust_regions":
        return False
    if not bool(source_issue.get("safe_to_apply", False)):
        return False
    if not bool(source_issue.get("material_present", True)):
        return False

    source_area = issue_average_region_area(source_issue)
    repair_area = issue_average_region_area(repair_issue)
    if source_area > 0.0 and repair_area > source_area * area_ratio_tol:
        return True

    source_bounds = issue_region_envelope(source_issue)
    repair_bounds = issue_region_envelope(repair_issue)
    if source_bounds is None or repair_bounds is None:
        return False

    src_left, src_top, src_right, src_bottom = source_bounds
    rep_left, rep_top, rep_right, rep_bottom = repair_bounds
    if rep_left < src_left - expansion_tol:
        return True
    if rep_top < src_top - expansion_tol:
        return True
    if rep_right > src_right + expansion_tol:
        return True
    if rep_bottom > src_bottom + expansion_tol:
        return True

    src_width = src_right - src_left
    rep_width = rep_right - rep_left
    if src_width < 0.92 and rep_width >= 0.98:
        return True
    return False


def stabilize_issue_repairs(source_issue: dict[str, object], repaired_issues: list[dict[str, object]]) -> list[dict[str, object]]:
    if len(repaired_issues) != 1:
        return repaired_issues
    repair_issue = dict(repaired_issues[0])
    if repair_is_looser_background_fix(source_issue, repair_issue):
        coarse_issue = dict(source_issue)
        coarse_issue["repair_guardrail"] = "kept_coarse_background_fix"
        return [coarse_issue]
    return repaired_issues


def issue_is_directly_executable(issue: dict[str, object]) -> bool:
    issue_type = str(issue.get("type") or "").strip().lower()
    suggested_action = str(issue.get("suggested_action") or "").strip().lower()
    safe_to_apply = bool(issue.get("safe_to_apply", False))
    material_present = bool(issue.get("material_present", True))
    background_present = bool(issue.get("background_present", False))
    if not safe_to_apply:
        return False
    if suggested_action == "full_green":
        return background_present and not material_present
    if suggested_action != "adjust_regions":
        return False
    if not issue_has_full_span_keyframes(issue):
        return False
    if issue_type == "overtrimmed" and not background_present and issue_duration(issue) <= 2.0:
        return True
    return False


def run_segmented_targeted_audit(
    *,
    name: str,
    python_bin: str,
    audit_script: Path,
    original: Path,
    plan: Path,
    processed: Path,
    work_dir: Path,
    negative_profile: Path | None,
    reviewer_temperature: float,
    duration: float,
    window_sec: float,
    max_workers: int,
    issue_description: str,
    merged_output_path: Path,
    merge_gap_sec: float,
    merge_issues: MergeIssuesFn,
    mode: str = "targeted-audit",
    step_timeout_sec: float = 120.0,
) -> dict[str, object]:
    work_dir.mkdir(parents=True, exist_ok=True)
    windows = build_windows(duration, window_sec)
    if not windows:
        write_json(
            merged_output_path,
            {
                "original": str(original),
                "processed": str(processed),
                "plan": str(plan),
                "issue_count": 0,
                "window_sec": window_sec,
                "max_workers": max(1, max_workers),
                "issues": [],
            },
        )
        return {
            "name": name,
            "cmd": [f"fixed {window_sec:.1f}s review windows"],
            "seconds": 0.0,
            "returncode": 0,
            "stdout": "",
            "stderr": "",
            "window_sec": window_sec,
            "max_workers": max(1, max_workers),
            "substeps": [],
        }

    pad = max(2, len(str(len(windows))))

    def run_window(job: tuple[int, float, float]) -> tuple[int, dict[str, object], list[dict[str, object]]]:
        index, window_start, window_end = job
        window_dir = work_dir / f"window_{index:0{pad}d}"
        audit_path = window_dir / f"{processed.stem}_targeted_audit.json"
        cmd = [
            python_bin,
            str(audit_script),
            "--mode",
            mode,
            "--original",
            str(original),
            "--plan",
            str(plan),
            "--processed",
            str(processed),
            "--start",
            f"{window_start:.3f}",
            "--end",
            f"{window_end:.3f}",
            "--work-dir",
            str(window_dir),
            "--reviewer-temperature",
            str(reviewer_temperature),
        ]
        if issue_description:
            cmd.extend(["--issue-description", issue_description])
        if negative_profile:
            cmd.extend(["--negative-profile", str(negative_profile)])
        step = run_step_cached(
            f"{name}_window_{index:0{pad}d}",
            cmd,
            [audit_path],
            timeout_sec=step_timeout_sec,
        )
        payload = read_json(audit_path)
        return index, step, list(payload.get("issues") or [])

    started = time.perf_counter()
    ordered_steps: dict[int, dict[str, object]] = {}
    window_issues: list[dict[str, object]] = []
    failed_windows: list[dict[str, object]] = []
    worker_count = max(1, max_workers)
    with ThreadPoolExecutor(max_workers=worker_count) as executor:
        future_map = {executor.submit(run_window, job): job for job in windows}
        for future in as_completed(future_map):
            try:
                index, step, issues = future.result()
                ordered_steps[index] = step
                window_issues.extend(issues)
            except Exception as exc:
                index, window_start, window_end = future_map[future]
                error_payload = str(exc)
                failed_windows.append(
                    {
                        "window_index": index,
                        "start": window_start,
                        "end": window_end,
                        "error": error_payload,
                    }
                )
                ordered_steps[index] = {
                    "name": f"{name}_window_{index:0{pad}d}",
                    "cmd": ["window_failed_continue"],
                    "seconds": 0.0,
                    "returncode": 124,
                    "stdout": "",
                    "stderr": error_payload,
                    "failed_continue": True,
                    "timeout_sec": step_timeout_sec,
                }

    merged_issues = merge_issues(window_issues, gap_sec=merge_gap_sec)
    write_json(
        merged_output_path,
        {
            "original": str(original),
            "processed": str(processed),
            "plan": str(plan),
            "negative_profile": str(negative_profile) if negative_profile else "",
            "issue_count": len(merged_issues),
            "window_sec": window_sec,
            "max_workers": worker_count,
            "failed_window_count": len(failed_windows),
            "failed_windows": failed_windows,
            "issues": merged_issues,
        },
    )
    return {
        "name": name,
        "cmd": [f"fixed {window_sec:.1f}s review windows"],
        "seconds": round(time.perf_counter() - started, 3),
        "returncode": 0,
        "stdout": "",
        "stderr": "",
        "window_sec": window_sec,
        "max_workers": worker_count,
        "failed_window_count": len(failed_windows),
        "substeps": [ordered_steps[index] for index, _start, _end in windows],
    }


def run_issue_repair_plans(
    *,
    name: str,
    python_bin: str,
    audit_script: Path,
    original: Path,
    plan: Path,
    processed: Path,
    work_dir: Path,
    negative_profile: Path | None,
    reviewer_temperature: float,
    issues: list[dict[str, object]],
    max_workers: int,
    issue_description_builder: IssueDescriptionFn,
    merged_output_path: Path,
    merge_gap_sec: float,
    merge_issues: MergeIssuesFn,
    step_timeout_sec: float = 120.0,
) -> dict[str, object]:
    work_dir.mkdir(parents=True, exist_ok=True)
    if not issues:
        write_json(
            merged_output_path,
            {
                "original": str(original),
                "processed": str(processed),
                "plan": str(plan),
                "issue_count": 0,
                "max_workers": max(1, max_workers),
                "issues": [],
            },
        )
        return {
            "name": name,
            "cmd": ["issue repair plans"],
            "seconds": 0.0,
            "returncode": 0,
            "stdout": "",
            "stderr": "",
            "max_workers": max(1, max_workers),
            "substeps": [],
        }

    direct_issues = [dict(issue) for issue in issues if issue_is_directly_executable(issue)]
    issues_for_repair = [issue for issue in issues if not issue_is_directly_executable(issue)]
    pad = max(2, len(str(len(issues_for_repair) or 1)))

    def run_issue(job: tuple[int, dict[str, object]]) -> tuple[int, dict[str, object], list[dict[str, object]]]:
        index, issue = job
        issue_start = float(issue.get("start", 0.0))
        issue_end = float(issue.get("end", issue_start))
        issue_dir = work_dir / f"issue_{index:0{pad}d}"
        repair_path = issue_dir / f"{processed.stem}_repair_plan.json"
        cmd = [
            python_bin,
            str(audit_script),
            "--mode",
            "repair-plan",
            "--original",
            str(original),
            "--plan",
            str(plan),
            "--processed",
            str(processed),
            "--start",
            f"{issue_start:.3f}",
            "--end",
            f"{issue_end:.3f}",
            "--work-dir",
            str(issue_dir),
            "--reviewer-temperature",
            str(reviewer_temperature),
        ]
        issue_description = issue_description_builder(issue).strip()
        if issue_description:
            cmd.extend(["--issue-description", issue_description])
        if negative_profile:
            cmd.extend(["--negative-profile", str(negative_profile)])
        step = run_step_cached(
            f"{name}_issue_{index:0{pad}d}",
            cmd,
            [repair_path],
            timeout_sec=step_timeout_sec,
        )
        payload = read_json(repair_path)
        repaired_issues = list(payload.get("issues") or [])
        repaired_issues = stabilize_issue_repairs(issue, repaired_issues)
        return index, step, repaired_issues

    started = time.perf_counter()
    ordered_steps: dict[int, dict[str, object]] = {}
    repaired_issues: list[dict[str, object]] = list(direct_issues)
    failed_repairs: list[dict[str, object]] = []
    worker_count = max(1, max_workers)
    jobs = list(enumerate(issues_for_repair, start=1))
    direct_steps = [
        {
            "name": f"{name}_issue_direct_{index:0{pad}d}",
            "cmd": ["direct_apply_coarse_issue"],
            "seconds": 0.0,
            "returncode": 0,
            "stdout": "",
            "stderr": "",
            "reused": False,
            "skipped_repair_plan": True,
        }
        for index, _issue in enumerate(direct_issues, start=1)
    ]
    if jobs:
        with ThreadPoolExecutor(max_workers=worker_count) as executor:
            future_map = {executor.submit(run_issue, job): job for job in jobs}
            for future in as_completed(future_map):
                try:
                    index, step, issue_repairs = future.result()
                    ordered_steps[index] = step
                    repaired_issues.extend(issue_repairs)
                except Exception as exc:
                    index, issue = future_map[future]
                    error_payload = str(exc)
                    failed_repairs.append(
                        {
                            "issue_index": index,
                            "start": float(issue.get("start", 0.0)),
                            "end": float(issue.get("end", issue.get("start", 0.0))),
                            "type": str(issue.get("type") or ""),
                            "error": error_payload,
                        }
                    )
                    ordered_steps[index] = {
                        "name": f"{name}_issue_{index:0{pad}d}",
                        "cmd": ["repair_plan_failed_continue"],
                        "seconds": 0.0,
                        "returncode": 124,
                        "stdout": "",
                        "stderr": error_payload,
                        "failed_continue": True,
                        "timeout_sec": step_timeout_sec,
                    }

    merged_repaired_issues = merge_issues(repaired_issues, gap_sec=merge_gap_sec)
    write_json(
        merged_output_path,
        {
            "original": str(original),
            "processed": str(processed),
            "plan": str(plan),
            "negative_profile": str(negative_profile) if negative_profile else "",
            "issue_count": len(merged_repaired_issues),
            "max_workers": worker_count,
            "failed_repair_count": len(failed_repairs),
            "failed_repairs": failed_repairs,
            "issues": merged_repaired_issues,
        },
    )
    return {
        "name": name,
        "cmd": ["issue repair plans"],
        "seconds": round(time.perf_counter() - started, 3),
        "returncode": 0,
        "stdout": "",
        "stderr": "",
        "max_workers": worker_count,
        "failed_repair_count": len(failed_repairs),
        "substeps": direct_steps + [ordered_steps[index] for index, _issue in jobs],
    }
