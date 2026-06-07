from __future__ import annotations

import json
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable

from .config import (
    APPLY_CASE_ONLY,
    ENV_FILE,
    FINAL_REPAIR_PLAN,
    MEMORY_FILE,
    RUN_APPLY_FULL_VIDEO_PLAN,
    RUN_APPLY_FULL_VIDEO_QA_REPAIRS,
    RUN_CALIBRATE_KEEP_TRANSITIONS,
    RUN_CASE_ONLY,
    RUN_FULL_VIDEO_NEGATIVE_PROFILE,
    RUN_FULL_VIDEO_TARGETED_AUDIT,
    SCORE_CASE_ONLY,
)
from .video_case_loop import clamp_bbox, normalize_regions


Heartbeat = Callable[[], None] | None
StageCallback = Callable[[str, int], None] | None


def read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        values[key.strip()] = value.strip().strip("'\"")
    return values


def latest_matching_file(directory: Path, suffix: str) -> Path | None:
    matches = sorted(directory.glob(f"*{suffix}"), key=lambda item: item.stat().st_mtime, reverse=True)
    return matches[0] if matches else None


def any_matching_path(directory: Path, pattern: str) -> bool:
    return any(directory.glob(pattern))


def run_process(
    args: list[str],
    on_heartbeat: Heartbeat = None,
    heartbeat_sec: float = 4.0,
) -> str:
    process = subprocess.Popen(
        args,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=dict(**dict(), **__import__("os").environ),
    )
    last_beat = time.time()
    while True:
        try:
            stdout, stderr = process.communicate(timeout=heartbeat_sec)
            if process.returncode != 0:
                raise RuntimeError((stderr or stdout or f"Process failed: {args[0]}").strip())
            return stdout
        except subprocess.TimeoutExpired:
            if on_heartbeat and time.time() - last_beat >= heartbeat_sec:
                on_heartbeat()
                last_beat = time.time()


def probe_duration(path: Path) -> float:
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
        capture_output=True,
        text=True,
        check=True,
    )
    try:
        return float(result.stdout.strip())
    except ValueError:
        return 0.0


def parse_score_payload(score_path: Path) -> tuple[float, list[dict[str, object]], list[dict[str, object]]]:
    payload = json.loads(score_path.read_text(encoding="utf-8"))
    rows = payload.get("frames", [])
    rows = sorted(rows, key=lambda item: (float(item.get("score", 100.0)), float(item.get("time_sec", 0.0))))
    low_rows = [row for row in rows if float(row.get("score", 100.0)) < 88.0]
    return float(payload.get("overall_score", 0.0)), rows, low_rows


def synthesize_score_payload(score_path: Path | None) -> Path | None:
    if score_path is None:
        return None
    if score_path.exists():
        return score_path

    raw_dir = score_path.with_suffix("")
    if not raw_dir.exists() or not raw_dir.is_dir():
        return None

    rows: list[dict[str, object]] = []
    for raw_path in sorted(raw_dir.glob("batch_*_raw.txt")):
        text = raw_path.read_text(encoding="utf-8", errors="ignore")
        match = re.search(r"\{.*\}", text, re.S)
        if not match:
            continue
        try:
            payload = json.loads(match.group(0))
        except Exception:
            continue
        for row in payload.get("frames", []) or []:
            if isinstance(row, dict):
                rows.append(row)

    if not rows:
        return None

    score_path.write_text(
        json.dumps(
            {
                "overall_score": round(sum(float(row.get("score", 0.0)) for row in rows) / len(rows), 1),
                "frames": sorted(rows, key=lambda item: float(item.get("time_sec", 0.0))),
                "source": "synthesized_from_raw_batches",
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return score_path


def score_tuple_for_path(score_path: Path | None) -> tuple[float, list[dict[str, object]], list[dict[str, object]]] | None:
    score_path = synthesize_score_payload(score_path)
    if score_path is None or not score_path.exists():
        return None
    try:
        return parse_score_payload(score_path)
    except Exception:
        return None


def focus_times_from_rows(rows: list[dict[str, object]], max_count: int) -> list[float]:
    values: list[float] = []
    for row in rows:
        time_sec = round(float(row.get("time_sec", 0.0)), 3)
        if time_sec in values:
            continue
        values.append(time_sec)
        if len(values) >= max_count:
            break
    return values


def severity_rank(value: object) -> int:
    return {"high": 3, "medium": 2, "low": 1}.get(str(value or "").lower(), 0)


def build_issue_windows(
    issues: list[dict[str, object]],
    *,
    duration_sec: float,
    padding_sec: float = 0.35,
    max_windows: int = 3,
) -> list[tuple[float, float]]:
    ranked = sorted(
        [issue for issue in issues if isinstance(issue, dict)],
        key=lambda issue: (
            -severity_rank(issue.get("severity")),
            -(float(issue.get("end", issue.get("start", 0.0))) - float(issue.get("start", 0.0))),
            float(issue.get("start", 0.0)),
        ),
    )
    windows: list[tuple[float, float]] = []
    for issue in ranked[: max_windows]:
        start = max(0.0, float(issue.get("start", 0.0)) - padding_sec)
        end = min(duration_sec, float(issue.get("end", start)) + padding_sec)
        if end - start < 0.2:
            end = min(duration_sec, start + 0.2)
        windows.append((round(start, 3), round(end, 3)))
    if not windows:
        return []
    windows.sort()
    merged: list[tuple[float, float]] = [windows[0]]
    for start, end in windows[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end + 0.15:
            merged[-1] = (prev_start, max(prev_end, end))
            continue
        merged.append((start, end))
    return merged


def merged_override_count(path: Path | None) -> int:
    if path is None or not path.exists():
        return 0
    payload = json.loads(path.read_text(encoding="utf-8"))
    return len(payload.get("overrides", []))


def report_stage(on_stage: StageCallback, phase: str, progress: int) -> None:
    if on_stage:
        on_stage(phase, progress)


def infer_base_case_stage(work_dir: Path) -> tuple[str, int]:
    if any_matching_path(work_dir, "*_case_only_green_gemini_score_v1*.json") or any_matching_path(work_dir, "*_score_frames_v1*"):
        return "Case Scoring", 40
    if any_matching_path(work_dir, "*_case_only_green_gemini_v1.mp4"):
        return "Case Rendering", 32
    if any_matching_path(work_dir, "*_case_only_green_gemini_plan_v1.json") or any_matching_path(
        work_dir, "*_case_only_green_gemini_plan_v1"
    ):
        return "Case Planning", 24
    if any_matching_path(work_dir, "*_video_understanding.json") or any_matching_path(work_dir, "*_video_understanding.raw.txt"):
        return "Video Understanding", 16
    return "Video Understanding", 12


def normalize_row_action(raw: object) -> str:
    action = str(raw or "full_green").strip().lower()
    if action == "keep_bbox":
        action = "keep_regions"
    if action not in {"keep_regions", "full_green"}:
        return "full_green"
    return action


def row_regions(row: dict[str, object], width: int, height: int) -> list[dict[str, object]]:
    regions = normalize_regions(row.get("regions_norm"), width, height)
    if regions:
        return regions
    bbox = row.get("bbox_norm")
    if isinstance(bbox, dict):
        rect = clamp_bbox(bbox, width, height)
        if rect and rect["w"] > 0.0 and rect["h"] > 0.0:
            return [{"shape": "rect", **rect}]
    return []


def merge_segment_plan(segments: list[dict[str, object]]) -> list[dict[str, object]]:
    if not segments:
        return []
    merged = [segments[0]]
    for segment in segments[1:]:
        prev = merged[-1]
        contiguous = abs(float(prev.get("end", 0.0)) - float(segment.get("start", 0.0))) <= 1e-6
        same_action = prev.get("action") == segment.get("action")
        same_reason = prev.get("reason") == segment.get("reason")
        if not (contiguous and same_action and same_reason):
            merged.append(segment)
            continue
        if prev.get("action") == "full_green":
            prev["end"] = segment["end"]
            continue
        prev_keyframes = list(prev.get("regions_keyframes") or [])
        next_keyframes = list(segment.get("regions_keyframes") or [])
        if not prev_keyframes or not next_keyframes:
            merged.append(segment)
            continue
        if prev_keyframes[-1].get("regions_norm") != next_keyframes[0].get("regions_norm"):
            merged.append(segment)
            continue
        prev["end"] = segment["end"]
        prev["regions_keyframes"] = [prev_keyframes[0], next_keyframes[-1]]
    return merged


def frames_to_segments_payload(frame_plan: dict[str, object], duration_sec: float) -> dict[str, object]:
    rows = sorted(frame_plan.get("frames") or [], key=lambda item: float(item.get("time_sec", 0.0)))
    frame_size = frame_plan.get("frame_size") or [720, 1280]
    width = int(frame_size[0]) if isinstance(frame_size, list) and len(frame_size) >= 2 else 720
    height = int(frame_size[1]) if isinstance(frame_size, list) and len(frame_size) >= 2 else 1280

    segments: list[dict[str, object]] = []
    for index, row in enumerate(rows):
        start = round(float(row.get("time_sec", 0.0)), 3)
        if index + 1 < len(rows):
            end = round(float(rows[index + 1].get("time_sec", start)), 3)
        else:
            end = round(max(start, duration_sec), 3)
        if end - start <= 1e-6:
            continue

        action = normalize_row_action(row.get("action"))
        confidence = float(row.get("confidence") or 0.0)
        reason = str(row.get("reason") or row.get("notes") or "")

        if action == "keep_regions":
            start_regions = row_regions(row, width, height)
            if not start_regions:
                action = "full_green"
        else:
            start_regions = []

        if action == "full_green":
            segments.append(
                {
                    "start": start,
                    "end": end,
                    "action": "full_green",
                    "confidence": confidence,
                    "reason": reason,
                    "regions_keyframes": [],
                }
            )
            continue

        next_row = rows[index + 1] if index + 1 < len(rows) else None
        next_action = normalize_row_action(next_row.get("action")) if next_row else "keep_regions"
        end_regions = row_regions(next_row, width, height) if next_row and next_action == "keep_regions" else start_regions
        if not end_regions:
            end_regions = start_regions

        segments.append(
            {
                "start": start,
                "end": end,
                "action": "keep_regions",
                "confidence": confidence,
                "reason": reason,
                "regions_keyframes": [
                    {"t": start, "regions_norm": start_regions},
                    {"t": end, "regions_norm": end_regions},
                ],
            }
        )

    return {
        "segments": merge_segment_plan(segments),
        "frame_size": [width, height],
        "source_plan_format": "frames",
        "guardrail": frame_plan.get("guardrail"),
    }


def ensure_segment_plan(plan_path: Path, work_dir: Path, duration_sec: float) -> Path:
    payload = json.loads(plan_path.read_text(encoding="utf-8"))
    if isinstance(payload.get("segments"), list):
        return plan_path
    segment_plan_path = work_dir / f"{plan_path.stem}_segments.json"
    if not segment_plan_path.exists():
        converted = frames_to_segments_payload(payload, duration_sec)
        segment_plan_path.write_text(json.dumps(converted, ensure_ascii=False, indent=2), encoding="utf-8")
    return segment_plan_path


def score_improved(
    current_score_tuple: tuple[float, list[dict[str, object]], list[dict[str, object]]] | None,
    candidate_score_tuple: tuple[float, list[dict[str, object]], list[dict[str, object]]] | None,
) -> bool:
    if candidate_score_tuple is None:
        return False
    if current_score_tuple is None:
        return True
    current_score, _current_rows, current_low_rows = current_score_tuple
    candidate_score, _candidate_rows, candidate_low_rows = candidate_score_tuple
    return candidate_score > current_score + 0.3 or (
        len(candidate_low_rows) < len(current_low_rows) and candidate_score >= current_score - 0.3
    )


def json_output_path(stdout: str, key: str) -> Path | None:
    try:
        payload = json.loads(stdout.strip())
    except Exception:
        return None
    value = payload.get(key)
    return Path(str(value)) if value else None


def verify_repaired_windows(
    work_dir: Path,
    *,
    original: Path,
    plan_path: Path,
    processed: Path,
    negative_profile_path: Path | None,
    source_issues: list[dict[str, object]],
    on_stage: StageCallback = None,
) -> dict[str, object]:
    duration_sec = probe_duration(original)
    windows = build_issue_windows(source_issues, duration_sec=duration_sec)
    verify_dir = work_dir / f"{processed.stem}_targeted_verify_v3"
    verify_dir.mkdir(parents=True, exist_ok=True)

    issue_count_after = 0
    audit_paths: list[str] = []
    for index, (start, end) in enumerate(windows, start=1):
        report_stage(on_stage, f"Targeted Verify {index}/{len(windows)}", 61)
        window_dir = verify_dir / f"window_{index:02d}"
        audit_args = [
            sys.executable,
            str(RUN_FULL_VIDEO_TARGETED_AUDIT),
            "--original",
            str(original),
            "--plan",
            str(plan_path),
            "--processed",
            str(processed),
            "--work-dir",
            str(window_dir),
            "--start",
            f"{start:.3f}",
            "--end",
            f"{end:.3f}",
        ]
        if negative_profile_path and negative_profile_path.exists():
            audit_args.extend(["--negative-profile", str(negative_profile_path)])
        audit_stdout = run_process(audit_args)
        audit_path = json_output_path(audit_stdout, "audit")
        if audit_path is None:
            audit_path = latest_matching_file(window_dir, "_targeted_audit.json")
        if audit_path is None or not audit_path.exists():
            continue
        audit_paths.append(str(audit_path))
        verify_payload = json.loads(audit_path.read_text(encoding="utf-8"))
        issue_count_after += len(verify_payload.get("issues") or [])

    summary = {
        "windows": windows,
        "audit_paths": audit_paths,
        "issue_count_after": issue_count_after,
    }
    summary_path = verify_dir / f"{processed.stem}_targeted_verify_summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    summary["summary"] = str(summary_path)
    return summary


def run_case_plan_postprocess(
    work_dir: Path,
    *,
    original: Path,
    plan_path: Path,
    current_video: Path,
    current_score_path: Path | None,
    api_base: str,
    api_key: str,
    on_stage: StageCallback = None,
) -> dict[str, object]:
    duration_sec = probe_duration(original)
    segment_plan_path = ensure_segment_plan(plan_path, work_dir, duration_sec)
    negative_profile_path = work_dir / f"{original.stem}_negative_profile.json"

    report_stage(on_stage, "Negative Profile", 46)
    if not negative_profile_path.exists():
        profile_stdout = run_process(
            [
                sys.executable,
                str(RUN_FULL_VIDEO_NEGATIVE_PROFILE),
                "--original",
                str(original),
                "--work-dir",
                str(work_dir),
            ]
        )
        maybe_profile = json_output_path(profile_stdout, "profile")
        if maybe_profile is not None:
            negative_profile_path = maybe_profile

    audit_dir = work_dir / f"{current_video.stem}_targeted_audit_v1"
    audit_path = audit_dir / f"{current_video.stem}_targeted_audit.json"
    report_stage(on_stage, "Targeted Audit", 52)
    if not audit_path.exists():
        audit_args = [
            sys.executable,
            str(RUN_FULL_VIDEO_TARGETED_AUDIT),
            "--original",
            str(original),
            "--plan",
            str(segment_plan_path),
            "--processed",
            str(current_video),
            "--work-dir",
            str(audit_dir),
        ]
        if negative_profile_path.exists():
            audit_args.extend(["--negative-profile", str(negative_profile_path)])
        audit_stdout = run_process(audit_args)
        maybe_audit = json_output_path(audit_stdout, "audit")
        if maybe_audit is not None:
            audit_path = maybe_audit

    audit_payload = json.loads(audit_path.read_text(encoding="utf-8"))
    issue_count = len(audit_payload.get("issues") or [])

    repaired_segment_plan = work_dir / f"{current_video.stem}_targeted_repair_v2.json"
    report_stage(on_stage, "Plan Repairs", 56)
    if not repaired_segment_plan.exists():
        repair_args = [
            sys.executable,
            str(RUN_APPLY_FULL_VIDEO_QA_REPAIRS),
            "--full-plan",
            str(segment_plan_path),
            "--qa",
            str(audit_path),
            "--output",
            str(repaired_segment_plan),
        ]
        if negative_profile_path.exists():
            repair_args.extend(["--negative-profile", str(negative_profile_path)])
        run_process(repair_args)

    repaired_payload = json.loads(repaired_segment_plan.read_text(encoding="utf-8"))
    changed_segments = int(repaired_payload.get("repair_changed_segments", 0))

    calibrated_segment_plan = work_dir / f"{current_video.stem}_boundary_v3.json"
    report_stage(on_stage, "Transition Calibration", 58)
    if not calibrated_segment_plan.exists():
        run_process(
            [
                sys.executable,
                str(RUN_CALIBRATE_KEEP_TRANSITIONS),
                "--full-plan",
                str(repaired_segment_plan),
                "--output",
                str(calibrated_segment_plan),
            ]
        )

    rerendered_video = work_dir / f"{current_video.stem}_quality_v3.mp4"
    rerendered_plan = rerendered_video.with_suffix(".plan.json")
    report_stage(on_stage, "Case Re-Render", 60)
    if not rerendered_video.exists() or not rerendered_plan.exists():
        run_process(
            [
                sys.executable,
                str(RUN_APPLY_FULL_VIDEO_PLAN),
                "--original",
                str(original),
                "--full-plan",
                str(calibrated_segment_plan),
                "--output",
                str(rerendered_video),
            ]
        )

    verify_summary = verify_repaired_windows(
        work_dir,
        original=original,
        plan_path=rerendered_plan if rerendered_plan.exists() else plan_path,
        processed=rerendered_video,
        negative_profile_path=negative_profile_path if negative_profile_path.exists() else None,
        source_issues=audit_payload.get("issues") or [],
        on_stage=on_stage,
    )
    current_score_tuple = score_tuple_for_path(current_score_path)
    candidate_score_tuple = None
    accepted = issue_count > 0 and changed_segments > 0 and int(verify_summary.get("issue_count_after", 0)) == 0

    return {
        "accepted": accepted,
        "issue_count": issue_count,
        "issue_count_after": int(verify_summary.get("issue_count_after", 0)),
        "changed_segments": changed_segments,
        "negative_profile": str(negative_profile_path) if negative_profile_path.exists() else None,
        "segment_plan": str(segment_plan_path),
        "audit": str(audit_path),
        "verification": str(verify_summary.get("summary")),
        "repaired_segment_plan": str(repaired_segment_plan),
        "calibrated_segment_plan": str(calibrated_segment_plan),
        "video": str(rerendered_video),
        "plan": str(rerendered_plan if rerendered_plan.exists() else plan_path),
        "score": None,
        "score_before": None if current_score_tuple is None else round(current_score_tuple[0], 1),
        "score_after": None,
        "low_frames_before": None if current_score_tuple is None else len(current_score_tuple[2]),
        "low_frames_after": None,
    }


def run_case_quality_loop(
    work_dir: Path,
    *,
    original_path: Path | None = None,
    reel_url: str | None = None,
    on_heartbeat: Heartbeat = None,
    on_stage: StageCallback = None,
    score_target: float = 94.0,
    max_rounds: int = 3,
    min_improve: float = 0.8,
    max_focus_times: int = 8,
) -> dict[str, object]:
    if original_path is None and not reel_url:
        raise ValueError("Provide original_path or reel_url")

    work_dir.mkdir(parents=True, exist_ok=True)
    env_values = read_env_file(ENV_FILE)
    api_base = env_values.get("HEYTOKEN_API_BASE", "")
    api_key = env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini API credentials are missing from the environment file.")

    base_cmd = [
        sys.executable,
        str(RUN_CASE_ONLY),
        "--output-dir",
        str(work_dir),
        "--env-file",
        str(ENV_FILE),
        "--memory-file",
        str(MEMORY_FILE),
        "--app-fast-mode",
        "--model",
        "gemini-3-flash-preview-nothinking",
        "--fallback-models",
        "gemini-3-flash-preview",
        "--plan-temperature",
        "0",
        "--plan-top-p",
        "0",
        "--plan-batch-workers",
        "3",
        "--plan-chunk-window-sec",
        "5.0",
        "--plan-chunk-overlap-sec",
        "0.5",
        "--iterative-max-rounds",
        "0",
        "--qa-sample-every-sec",
        "1.0",
        "--qa-batch-size",
        "1",
        "--final-audit-batch-size",
        "1",
        "--final-audit-max-targets",
        "8",
    ]
    if original_path is not None:
        base_cmd.extend(["--original", str(original_path)])
    else:
        base_cmd.extend(["--reel-url", str(reel_url)])

    report_stage(on_stage, "Video Understanding", 12)
    last_base_stage: tuple[str, int] | None = None

    def base_heartbeat() -> None:
        nonlocal last_base_stage
        stage = infer_base_case_stage(work_dir)
        if stage != last_base_stage:
            report_stage(on_stage, stage[0], stage[1])
            last_base_stage = stage
        if on_heartbeat:
            on_heartbeat()

    run_process(base_cmd, on_heartbeat=base_heartbeat if (on_stage or on_heartbeat) else None)
    summary_path = latest_matching_file(work_dir, "_case_only_pipeline_summary.json")
    if summary_path is None:
        raise RuntimeError("Base case-only pipeline summary was not produced.")

    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    shortcode = summary["shortcode"]
    original = Path(summary["original"])
    # Treat the external pipeline as a single-pass extractor. App-owned repairs decide what wins next.
    plan_path = Path(summary.get("plan_v1") or summary.get("final_plan") or summary.get("plan_v2") or summary["plan_v1"])
    current_video = Path(summary.get("video_v1") or summary.get("final_video") or summary.get("video_v2") or summary["video_v1"])
    current_overrides = Path(summary["final_overrides"]) if summary.get("final_overrides") else None
    current_score_path = synthesize_score_payload(Path(summary.get("score_v1") or summary.get("final_score")))
    if current_score_path is None:
        raise RuntimeError("Base case-only score summary was not produced.")
    current_score, score_rows, low_rows = parse_score_payload(current_score_path)

    accepted_rounds: list[dict[str, object]] = []
    seen_focus_sets: set[tuple[float, ...]] = set()
    postprocess_summary: dict[str, object] | None = None
    allow_iterative_repairs = True

    try:
        postprocess_summary = run_case_plan_postprocess(
            work_dir,
            original=original,
            plan_path=plan_path,
            current_video=current_video,
            current_score_path=current_score_path,
            api_base=api_base,
            api_key=api_key,
            on_stage=on_stage,
        )
    except Exception as exc:
        postprocess_summary = {"accepted": False, "error": str(exc)}

    if postprocess_summary and postprocess_summary.get("accepted"):
        postprocess_score_tuple = None
        if postprocess_summary.get("score"):
            postprocess_score_path = Path(str(postprocess_summary["score"]))
            postprocess_score_tuple = score_tuple_for_path(postprocess_score_path)
            if postprocess_score_tuple is not None:
                current_score, score_rows, low_rows = postprocess_score_tuple
                current_score_path = postprocess_score_path
        current_video = Path(str(postprocess_summary["video"]))
        plan_path = Path(str(postprocess_summary["plan"]))
        current_overrides = None
        allow_iterative_repairs = False
        accepted_rounds.append(
            {
                "round": "targeted_repair_v1",
                "issue_count": postprocess_summary.get("issue_count"),
                "issue_count_after": postprocess_summary.get("issue_count_after"),
                "changed_segments": postprocess_summary.get("changed_segments"),
                "score_before": postprocess_summary.get("score_before"),
                "score_after": postprocess_summary.get("score_after"),
                "low_frames_before": postprocess_summary.get("low_frames_before"),
                "low_frames_after": postprocess_summary.get("low_frames_after"),
                "accepted": True,
                "video": str(current_video),
                "plan": str(plan_path),
                "score": None if current_score_path is None else str(current_score_path),
                "verification": postprocess_summary.get("verification"),
            }
        )

    if allow_iterative_repairs:
        allow_iterative_repairs = False

    for round_index in range(1, max_rounds + 1):
        if not allow_iterative_repairs:
            break
        focus_times = focus_times_from_rows(low_rows, max_focus_times)
        focus_key = tuple(focus_times)
        if current_score >= score_target and not focus_times:
            break
        if not focus_times or focus_key in seen_focus_sets:
            break
        seen_focus_sets.add(focus_key)

        overrides_path = work_dir / f"{shortcode}_quality_overrides_r{round_index}.json"
        frames_dir = work_dir / f"{shortcode}_quality_audit_r{round_index}"
        candidate_video = work_dir / f"{shortcode}_quality_video_r{round_index}.mp4"
        candidate_score = work_dir / f"{shortcode}_quality_score_r{round_index}.json"
        candidate_score_frames = work_dir / f"{shortcode}_quality_score_frames_r{round_index}"

        report_stage(on_stage, f"Repair Round {round_index}: Plan", min(68, 62 + round_index * 2))
        repair_cmd = [
            sys.executable,
            str(FINAL_REPAIR_PLAN),
            "--original",
            str(summary["original"]),
            "--processed",
            str(current_video),
            "--plan",
            str(plan_path),
            "--output",
            str(overrides_path),
            "--frames-dir",
            str(frames_dir),
            "--api-base",
            api_base,
            "--api-key",
            api_key,
            "--model",
            "gemini-3-pro-preview",
            "--fallback-models",
            "gemini-3-flash-preview",
            "--batch-size",
            "1",
            "--max-targets",
            str(max_focus_times),
            "--focus-times",
            ",".join(f"{time_sec:.3f}" for time_sec in focus_times),
            "--memory-file",
            str(MEMORY_FILE),
        ]
        if current_overrides and current_overrides.exists():
            repair_cmd.extend(["--overrides", str(current_overrides)])

        repair_stdout = run_process(repair_cmd, on_heartbeat=on_heartbeat)
        updated_match = re.search(r"updated_overrides=(\d+)", repair_stdout)
        updated_count = int(updated_match.group(1)) if updated_match else merged_override_count(overrides_path)
        if updated_count <= 0 or not overrides_path.exists():
            break

        report_stage(on_stage, f"Repair Round {round_index}: Render", min(70, 64 + round_index * 2))
        run_process(
            [
                sys.executable,
                str(APPLY_CASE_ONLY),
                "--original",
                str(summary["original"]),
                "--plan",
                str(plan_path),
                "--overrides",
                str(overrides_path),
                "--output",
                str(candidate_video),
            ],
            on_heartbeat=on_heartbeat,
        )

        report_stage(on_stage, f"Repair Round {round_index}: Score", min(72, 66 + round_index * 2))
        run_process(
            [
                sys.executable,
                str(SCORE_CASE_ONLY),
                "--original",
                str(summary["original"]),
                "--processed",
                str(candidate_video),
                "--output",
                str(candidate_score),
                "--frames-dir",
                str(candidate_score_frames),
                "--api-base",
                api_base,
                "--api-key",
                api_key,
                "--model",
                "gemini-3-pro-preview",
                "--fallback-models",
                "gemini-3-flash-preview",
                "--sample-every-sec",
                "0.8",
                "--batch-size",
                "1",
            ],
            on_heartbeat=on_heartbeat,
        )

        candidate_score = synthesize_score_payload(candidate_score) or candidate_score
        next_score, next_rows, next_low_rows = parse_score_payload(candidate_score)
        better = next_score > current_score + min_improve or (
            len(next_low_rows) < len(low_rows) and next_score >= current_score - 0.3
        )
        accepted_rounds.append(
            {
                "round": round_index,
                "focus_times": focus_times,
                "score_before": round(current_score, 1),
                "score_after": round(next_score, 1),
                "low_frames_before": len(low_rows),
                "low_frames_after": len(next_low_rows),
                "accepted": better,
                "video": str(candidate_video),
                "overrides": str(overrides_path),
                "score": str(candidate_score),
            }
        )
        if not better:
            break

        current_video = candidate_video
        current_overrides = overrides_path
        current_score_path = candidate_score
        current_score = next_score
        score_rows = next_rows
        low_rows = next_low_rows

    loop_summary = {
        "shortcode": shortcode,
        "original": summary["original"],
        "plan": str(plan_path),
        "video": str(current_video),
        "overrides": None if current_overrides is None else str(current_overrides),
        "score": str(current_score_path),
        "overall_score": round(current_score, 1),
        "low_frame_count": len(low_rows),
        "accepted_rounds": accepted_rounds,
        "postprocess": postprocess_summary,
        "base_summary": str(summary_path),
    }
    loop_summary_path = work_dir / f"{shortcode}_quality_loop_summary.json"
    loop_summary_path.write_text(json.dumps(loop_summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return loop_summary
