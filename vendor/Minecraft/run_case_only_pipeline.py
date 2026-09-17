#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from case_only_memory import record_run


SCRIPT_DIR = Path(__file__).resolve().parent
APP_ROOT = SCRIPT_DIR.parents[1]
DEFAULT_ENV_FILE = Path(os.getenv("PARKOURFORGE_ENV_FILE", APP_ROOT / ".env.local"))


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", help="Local mp4 path")
    parser.add_argument("--reel-url", help="Instagram reel URL")
    parser.add_argument("--env-file", default=str(DEFAULT_ENV_FILE))
    parser.add_argument("--output-dir", default=str(SCRIPT_DIR))
    parser.add_argument("--sample-every-sec", type=float, default=0.5)
    parser.add_argument("--analysis-sample-every-sec", type=float, default=2.0)
    parser.add_argument("--batch-size", type=int, default=6)
    parser.add_argument("--plan-target-height", type=int, default=540)
    parser.add_argument("--plan-request-timeout-sec", type=int, default=90)
    parser.add_argument("--plan-max-retries", type=int, default=2)
    parser.add_argument("--plan-retry-backoff-sec", type=float, default=4.0)
    parser.add_argument("--plan-temperature", type=float, default=0.0)
    parser.add_argument("--plan-top-p", type=float, default=0.0)
    parser.add_argument("--plan-batch-workers", type=int, default=3)
    parser.add_argument("--plan-chunk-window-sec", type=float, default=0.0)
    parser.add_argument("--plan-chunk-overlap-sec", type=float, default=0.5)
    parser.add_argument("--video-request-timeout-sec", type=int, default=240)
    parser.add_argument("--video-max-retries", type=int, default=3)
    parser.add_argument("--video-retry-backoff-sec", type=float, default=4.0)
    parser.add_argument("--video-max-upload-mb", type=float, default=19.0)
    parser.add_argument("--video-temperature", type=float, default=0.0)
    parser.add_argument("--video-top-p", type=float, default=0.0)
    parser.add_argument("--qa-sample-every-sec", type=float, default=1.5)
    parser.add_argument("--qa-batch-size", type=int, default=3)
    parser.add_argument("--qa-batch-workers", type=int, default=1)
    parser.add_argument("--final-audit-batch-size", type=int, default=2)
    parser.add_argument("--final-audit-max-targets", type=int, default=6)
    parser.add_argument("--refine-max-targets", type=int, default=8)
    parser.add_argument("--refine-low-confidence-threshold", type=float, default=0.78)
    parser.add_argument("--refine-min-area-ratio", type=float, default=0.68)
    parser.add_argument("--refine-min-iou", type=float, default=0.42)
    parser.add_argument("--refine-max-center-shift", type=float, default=0.12)
    parser.add_argument("--iterative-max-rounds", type=int, default=1)
    parser.add_argument("--iterative-frame-threshold", type=float, default=90.0)
    parser.add_argument("--iterative-window-sec", type=float, default=0.8)
    parser.add_argument("--iterative-sample-every-sec", type=float, default=0.12)
    parser.add_argument("--iterative-max-windows", type=int, default=8)
    parser.add_argument("--iterative-batch-size", type=int, default=4)
    parser.add_argument("--iterative-model", default="gemini-3-flash-preview")
    parser.add_argument("--iterative-fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--video-understanding-model", default="")
    parser.add_argument("--video-review-model", default="")
    parser.add_argument("--app-fast-mode", action="store_true")
    parser.add_argument("--skip-video-understanding", action="store_true")
    parser.add_argument("--skip-video-review", action="store_true")
    parser.add_argument("--skip-video-review-repair", action="store_true")
    parser.add_argument("--video-review-repair-max-issues", type=int, default=6)
    parser.add_argument("--video-review-repair-max-targets", type=int, default=12)
    parser.add_argument("--fast-exit-min-score", type=float, default=92.0)
    parser.add_argument("--fast-exit-score-margin", type=float, default=4.0)
    parser.add_argument("--min-average-score", type=float, default=88.0)
    parser.add_argument("--min-frame-score", type=float, default=72.0)
    parser.add_argument("--max-low-score-frames", type=int, default=1)
    parser.add_argument("--fail-on-quality-gate", action="store_true")
    parser.add_argument("--legacy-multipass", action="store_true")
    parser.add_argument("--memory-file")
    return parser.parse_args()


def run(cmd: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, check=True, text=True, capture_output=True)


def env_value(env_file: Path, key: str) -> str:
    result = run(
        [
            "/bin/zsh",
            "-lc",
            f'set -a; source "{env_file}"; set +a; printf "%s" "${key}"',
        ]
    )
    return result.stdout


def shortcode_from_name(path: Path) -> str:
    match = re.match(r"([A-Za-z0-9_-]+)_original\.mp4$", path.name)
    if match:
        return match.group(1)
    return path.stem


def timed_python(args: list[str]) -> tuple[float, str]:
    start = time.time()
    result = run([str(Path(sys.executable).resolve()), *args])
    return time.time() - start, result.stdout


def timed_python_retry(args: list[str], attempts: int = 1, fallback_output: Path | None = None) -> tuple[float, str]:
    start = time.time()
    last_error: Exception | None = None
    for attempt in range(attempts):
        try:
            result = run([str(Path(sys.executable).resolve()), *args])
            return time.time() - start, result.stdout
        except Exception as exc:
            last_error = exc
            if attempt < attempts - 1:
                time.sleep(min(30, 3 * (2**attempt)))
                continue
    if fallback_output and fallback_output.exists():
        return time.time() - start, ""
    if last_error:
        raise last_error
    raise RuntimeError("timed_python_retry failed without an exception")


def summarize_score_batches(raw_dir: Path) -> tuple[int, float, list[dict[str, object]]]:
    rows: list[dict[str, object]] = []
    for path in sorted(raw_dir.glob("batch_*_raw.txt")):
        text = path.read_text(encoding="utf-8", errors="ignore")
        match = re.search(r"\{.*\}", text, re.S)
        if not match:
            continue
        payload = json.loads(match.group(0))
        rows.extend(payload.get("frames", []))
    if not rows:
        return 0, 0.0, []
    average = round(sum(int(row["score"]) for row in rows) / len(rows), 1)
    return len(rows), average, rows


def write_score_payload(output: Path, score_avg: float, score_rows: list[dict[str, object]], source: str | None = None) -> None:
    payload: dict[str, object] = {
        "overall_score": round(float(score_avg), 1),
        "frames": sorted(score_rows, key=lambda row: float(row.get("time_sec", 0.0))),
    }
    if source:
        payload["source"] = source
    output.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def run_plan_guardrail(
    original: Path,
    plan_path: Path,
    report_path: Path,
) -> tuple[float, dict[str, object]]:
    elapsed, _ = timed_python(
        [
            str(SCRIPT_DIR / "guardrail_case_only_plan.py"),
            "--original",
            str(original),
            "--plan",
            str(plan_path),
            "--output",
            str(plan_path),
            "--report",
            str(report_path),
        ]
    )
    report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.exists() else {}
    return elapsed, report


def run_video_context_guardrail(
    plan_path: Path,
    video_context_path: Path | None,
    report_path: Path,
) -> tuple[float, dict[str, object]]:
    if not video_context_path or not video_context_path.exists():
        return 0.0, {}
    elapsed, _ = timed_python(
        [
            str(SCRIPT_DIR / "video_context_plan_guardrail.py"),
            "--plan",
            str(plan_path),
            "--video-context",
            str(video_context_path),
            "--output",
            str(plan_path),
            "--report",
            str(report_path),
        ]
    )
    report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.exists() else {}
    return elapsed, report


def build_quality_gate(
    score_avg: float,
    score_rows: list[dict[str, object]],
    min_average_score: float,
    min_frame_score: float,
    max_low_score_frames: int,
) -> dict[str, object]:
    reasons: list[str] = []
    if not score_rows:
        reasons.append("no score frames were produced")
    low_frames = [row for row in score_rows if float(row.get("score", 100.0)) < min_frame_score]
    if score_avg < min_average_score:
        reasons.append(f"average_score {score_avg:.1f} < {min_average_score:.1f}")
    if len(low_frames) > max_low_score_frames:
        reasons.append(f"low_score_frames {len(low_frames)} > {max_low_score_frames}")
    return {
        "pass": not reasons,
        "min_average_score": min_average_score,
        "min_frame_score": min_frame_score,
        "max_low_score_frames": max_low_score_frames,
        "average_score": score_avg,
        "low_score_frames": len(low_frames),
        "low_score_times": [round(float(row.get("time_sec", 0.0)), 3) for row in low_frames[:12]],
        "reasons": reasons,
    }


def apply_video_review_gate(quality_gate: dict[str, object], video_review: dict[str, object] | None) -> dict[str, object]:
    if not video_review:
        return quality_gate
    gate = dict(quality_gate)
    reasons = list(gate.get("reasons", []))
    high_issues = [
        issue for issue in video_review.get("issues", [])
        if isinstance(issue, dict) and str(issue.get("severity", "")).lower() == "high"
    ]
    if not bool(video_review.get("pass", False)):
        reasons.append(f"video_review_failed score={video_review.get('score', 'unknown')}")
    if high_issues:
        reasons.append(f"video_review_high_issues {len(high_issues)}")
    gate["reasons"] = reasons
    gate["pass"] = not reasons
    gate["video_review_pass"] = bool(video_review.get("pass", False))
    gate["video_review_score"] = video_review.get("score")
    gate["video_review_high_issues"] = len(high_issues)
    gate["video_review_issue_types"] = sorted(
        {
            str(issue.get("type"))
            for issue in video_review.get("issues", [])
            if isinstance(issue, dict) and issue.get("type")
        }
    )
    return gate


def load_json_if_exists(path: Path | None) -> dict[str, object] | None:
    if not path or not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def run_score_pass(
    original: Path,
    processed: Path,
    output: Path,
    frames_dir: Path,
    api_base: str,
    api_key: str,
    model: str,
    fallback_models: str,
    sample_every_sec: float,
    batch_size: int,
    batch_workers: int,
) -> tuple[float | None, int, float, list[dict[str, object]]]:
    score_cmd = [
        str(SCRIPT_DIR / "score_case_only_with_gemini.py"),
        "--original",
        str(original),
        "--processed",
        str(processed),
        "--output",
        str(output),
        "--frames-dir",
        str(frames_dir),
        "--api-base",
        api_base,
        "--api-key",
        api_key,
        "--model",
        model,
        "--fallback-models",
        fallback_models,
        "--sample-every-sec",
        str(sample_every_sec),
        "--batch-size",
        str(batch_size),
        "--batch-workers",
        str(batch_workers),
    ]
    start = time.time()
    try:
        run([str(Path(sys.executable).resolve()), *score_cmd])
    except Exception:
        pass
    score_sec = time.time() - start

    if output.exists():
        try:
            score_payload = json.loads(output.read_text(encoding="utf-8"))
            score_rows = score_payload.get("frames", [])
            score_avg = float(score_payload.get("overall_score", 0.0))
            return score_sec, len(score_rows), score_avg, score_rows
        except Exception:
            pass

    score_frames, score_avg, score_rows = summarize_score_batches(output.with_suffix(""))
    if score_rows:
        write_score_payload(output, score_avg, score_rows, source="summarized_from_raw_batches")
    return score_sec, score_frames, score_avg, score_rows


def run_video_review_pass(
    original: Path,
    processed: Path,
    output: Path,
    work_dir: Path,
    api_base: str,
    api_key: str,
    model: str,
    fallback_models: str,
    request_timeout_sec: int,
    max_retries: int,
    retry_backoff_sec: float,
    max_upload_mb: float,
) -> tuple[float, dict[str, object]]:
    elapsed, _ = timed_python(
        [
            str(SCRIPT_DIR / "review_video_with_gemini.py"),
            "--original",
            str(original),
            "--processed",
            str(processed),
            "--output",
            str(output),
            "--work-dir",
            str(work_dir),
            "--api-base",
            api_base,
            "--api-key",
            api_key,
            "--model",
            model,
            "--fallback-models",
            fallback_models,
            "--request-timeout-sec",
            str(request_timeout_sec),
            "--max-retries",
            str(max_retries),
            "--retry-backoff-sec",
            str(retry_backoff_sec),
            "--max-upload-mb",
            str(max_upload_mb),
            "--force-prepare",
        ]
    )
    return elapsed, json.loads(output.read_text(encoding="utf-8"))


def should_attempt_fast_exit(
    score_avg: float,
    quality_gate: dict[str, object],
    min_average_score: float,
    min_score: float,
    score_margin: float,
) -> bool:
    if not quality_gate.get("pass", False):
        return False
    if int(quality_gate.get("low_score_frames", 0)) != 0:
        return False
    return score_avg >= max(min_score, min_average_score + score_margin)


def severity_rank(value: str) -> int:
    return {"high": 3, "medium": 2, "low": 1}.get(str(value).lower(), 0)


def extract_video_review_focus_times(video_review: dict[str, object] | None, max_issues: int) -> list[float]:
    if not video_review:
        return []
    issues = [issue for issue in video_review.get("issues", []) if isinstance(issue, dict)]
    if not issues:
        return []
    ranked = sorted(
        issues,
        key=lambda issue: (
            -severity_rank(str(issue.get("severity", ""))),
            -(float(issue.get("end_sec", 0.0)) - float(issue.get("start_sec", 0.0))),
        ),
    )[: max(1, max_issues)]
    times: set[float] = set()
    for issue in ranked:
        start = round(float(issue.get("start_sec", 0.0)), 3)
        end = round(float(issue.get("end_sec", start)), 3)
        mid = round((start + end) / 2.0, 3)
        issue_type = str(issue.get("type", ""))
        severity = str(issue.get("severity", "")).lower()
        times.add(mid)
        if severity == "high" or issue_type in {"material_missing", "background_leak", "over_crop", "source_subtitle_leak", "character_leak"}:
            times.add(start)
            times.add(end)
        elif severity == "medium" and abs(end - start) >= 0.6:
            times.add(start)
    return sorted(times)


def should_accept_video_review_repair(
    current_score_avg: float,
    current_video_review: dict[str, object] | None,
    next_score_avg: float,
    next_video_review: dict[str, object] | None,
) -> bool:
    if not next_video_review:
        return False
    current_video_score = float(current_video_review.get("score", 0.0)) if current_video_review else 0.0
    next_video_score = float(next_video_review.get("score", 0.0))
    current_pass = bool(current_video_review.get("pass", False)) if current_video_review else False
    next_pass = bool(next_video_review.get("pass", False))
    current_high = sum(
        1
        for issue in (current_video_review or {}).get("issues", [])
        if isinstance(issue, dict) and str(issue.get("severity", "")).lower() == "high"
    )
    next_high = sum(
        1
        for issue in next_video_review.get("issues", [])
        if isinstance(issue, dict) and str(issue.get("severity", "")).lower() == "high"
    )
    if next_pass and not current_pass:
        return True
    if next_high < current_high:
        return True
    if next_video_score >= current_video_score + 8.0:
        return True
    if next_video_score >= current_video_score + 3.0 and next_score_avg >= current_score_avg + 1.0:
        return True
    return False


def score_issue_type(issue_text: str) -> str | None:
    text = issue_text.lower()
    if "over-cropped" in text or "cut off" in text or "missing the bottom half" in text:
        return "over_crop"
    if "material window disappeared" in text or "material window is missing" in text:
        return "material_missing"
    if "subtitle" in text:
        return "source_subtitle_leak"
    if "character" in text:
        return "character_leak"
    if "background" in text or "minecraft" in text or "bubbles" in text:
        return "background_leak"
    return None


def score_rows_to_director_issues(score_rows: list[dict[str, object]], min_frame_score: float) -> list[dict[str, object]]:
    synthetic: list[dict[str, object]] = []
    for row in score_rows:
        score = float(row.get("score", 100.0))
        if score >= min_frame_score:
            continue
        time_sec = round(float(row.get("time_sec", 0.0)), 3)
        for issue_text in row.get("issues", []):
            if not isinstance(issue_text, str):
                continue
            issue_type = score_issue_type(issue_text)
            if not issue_type:
                continue
            synthetic.append(
                {
                    "type": issue_type,
                    "severity": "high" if score <= max(40.0, min_frame_score - 12.0) else "medium",
                    "start_sec": time_sec,
                    "end_sec": time_sec,
                    "details": issue_text,
                    "recommended_fix": f"Score-driven fix: {issue_type}",
                    "source": "score_v1",
                }
            )
    return synthetic


def merge_director_issues(
    review_payload: dict[str, object] | None,
    score_rows: list[dict[str, object]],
    min_frame_score: float,
) -> dict[str, object]:
    issues: list[dict[str, object]] = []
    seen: set[tuple[str, float, float]] = set()
    for issue in (review_payload or {}).get("issues", []):
        if not isinstance(issue, dict):
            continue
        start = round(float(issue.get("start_sec", 0.0)), 3)
        end = round(float(issue.get("end_sec", start)), 3)
        key = (str(issue.get("type", "")), start, end)
        if key in seen:
            continue
        seen.add(key)
        issues.append(dict(issue))
    for issue in score_rows_to_director_issues(score_rows, min_frame_score):
        start = round(float(issue.get("start_sec", 0.0)), 3)
        end = round(float(issue.get("end_sec", start)), 3)
        key = (str(issue.get("type", "")), start, end)
        if key in seen:
            continue
        seen.add(key)
        issues.append(issue)
    return {
        "score": (review_payload or {}).get("score"),
        "pass": bool((review_payload or {}).get("pass", False)),
        "issues": issues,
    }


def main() -> int:
    args = parse_args()
    if args.app_fast_mode:
        # App fast mode keeps the upstream extractor single-pass and lets the web layer own later repairs.
        args.iterative_max_rounds = 0
        args.skip_video_review = True
        args.skip_video_review_repair = True
        args.min_average_score = 0.0
        args.min_frame_score = 0.0
        args.max_low_score_frames = 999
        args.plan_batch_workers = max(args.plan_batch_workers, 4)
        if args.plan_chunk_window_sec <= 0.0:
            args.plan_chunk_window_sec = 5.0
        args.qa_sample_every_sec = max(args.qa_sample_every_sec, 2.0)
        args.qa_batch_size = max(args.qa_batch_size, 4)
        args.qa_batch_workers = max(args.qa_batch_workers, 4)

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    env_file = Path(args.env_file)
    memory_file = Path(args.memory_file) if args.memory_file else output_dir / "case_only_memory.json"

    if not args.original and not args.reel_url:
        raise SystemExit("Provide --original or --reel-url")

    if args.original:
        original = Path(args.original)
    else:
        elapsed, stdout = timed_python(
            [
                str(SCRIPT_DIR / "download_instagram_reel.py"),
                "--url",
                str(args.reel_url),
                "--output-dir",
                str(output_dir),
            ]
        )
        original = Path(stdout.strip().splitlines()[-1])
        print(f"download_sec={elapsed:.2f}")

    shortcode = shortcode_from_name(original)
    api_base = env_value(env_file, "HEYTOKEN_API_BASE")
    api_key = env_value(env_file, "HEYTOKEN_API_KEY")
    video_understanding_model = args.video_understanding_model or args.model
    video_review_model = args.video_review_model or args.iterative_model

    video_understanding = output_dir / f"{shortcode}_video_understanding.json"
    video_understanding_dir = output_dir / f"{shortcode}_video_understanding"
    video_review_v1 = output_dir / f"{shortcode}_video_review_v1.json"
    video_review_v1_dir = output_dir / f"{shortcode}_video_review_v1"
    director_review_v1 = output_dir / f"{shortcode}_director_review_v1.json"
    video_review = output_dir / f"{shortcode}_video_review.json"
    video_review_dir = output_dir / f"{shortcode}_video_review"

    video_understanding_sec = 0.0
    video_understanding_error = None
    video_understanding_payload: dict[str, object] | None = None
    if not args.skip_video_understanding:
        try:
            video_understanding_sec, _ = timed_python_retry(
                [
                    str(SCRIPT_DIR / "video_understanding_with_gemini.py"),
                    "--original",
                    str(original),
                    "--output",
                    str(video_understanding),
                    "--work-dir",
                    str(video_understanding_dir),
                    "--api-base",
                    api_base,
                    "--api-key",
                    api_key,
                    "--model",
                    video_understanding_model,
                    "--fallback-models",
                    args.fallback_models,
                    "--request-timeout-sec",
                    str(args.video_request_timeout_sec),
                    "--max-retries",
                    str(args.video_max_retries),
                    "--retry-backoff-sec",
                    str(args.video_retry_backoff_sec),
                    "--max-upload-mb",
                    str(args.video_max_upload_mb),
                    "--temperature",
                    str(args.video_temperature),
                    "--top-p",
                    str(args.video_top_p),
                ],
                attempts=2,
                fallback_output=video_understanding,
            )
            video_understanding_payload = json.loads(video_understanding.read_text(encoding="utf-8"))
        except Exception as exc:
            video_understanding_error = str(exc)

    plan_v1 = output_dir / f"{shortcode}_case_only_green_gemini_plan_v1.json"
    guardrail_v1_report = output_dir / f"{shortcode}_case_only_guardrail_v1.json"
    video_context_guardrail_v1_report = output_dir / f"{shortcode}_case_only_video_context_guardrail_v1.json"
    frames_v1 = output_dir / f"{shortcode}_plan_frames_v1"
    video_v1 = output_dir / f"{shortcode}_case_only_green_gemini_v1.mp4"
    plan_v2 = output_dir / f"{shortcode}_case_only_green_gemini_plan_v2.json"
    guardrail_v2_report = output_dir / f"{shortcode}_case_only_guardrail_v2.json"
    video_context_guardrail_v2_report = output_dir / f"{shortcode}_case_only_video_context_guardrail_v2.json"
    video_v2 = output_dir / f"{shortcode}_case_only_green_gemini_v2.mp4"
    plan_v3 = output_dir / f"{shortcode}_case_only_green_gemini_plan_v3.json"
    guardrail_v3_report = output_dir / f"{shortcode}_case_only_guardrail_v3.json"
    video_context_guardrail_v3_report = output_dir / f"{shortcode}_case_only_video_context_guardrail_v3.json"
    video_v3 = output_dir / f"{shortcode}_case_only_green_gemini_v3.mp4"
    overrides_v4 = output_dir / f"{shortcode}_case_only_green_gemini_overrides_v4.json"
    video_v4 = output_dir / f"{shortcode}_case_only_green_gemini_v4.mp4"
    refine_frames_v2 = output_dir / f"{shortcode}_refine_frames_v2"
    tighten_frames_v3 = output_dir / f"{shortcode}_tighten_frames_v3"
    final_audit_frames_v4 = output_dir / f"{shortcode}_final_audit_frames_v4"
    score_v1 = output_dir / f"{shortcode}_case_only_green_gemini_score_v1_light.json"
    score_frames_v1 = output_dir / f"{shortcode}_score_frames_v1_light"
    score_v2 = output_dir / f"{shortcode}_case_only_green_gemini_score_v2_light.json"
    score_frames_v2 = output_dir / f"{shortcode}_score_frames_v2_light"

    plan_sec, _ = timed_python_retry(
        [
            str(SCRIPT_DIR / "plan_case_only_with_gemini.py"),
            "--original",
            str(original),
            "--output",
            str(plan_v1),
            "--frames-dir",
            str(frames_v1),
            "--api-base",
            api_base,
            "--api-key",
            api_key,
            "--model",
            args.model,
            "--sample-every-sec",
            str(args.sample_every_sec),
            "--analysis-sample-every-sec",
            str(args.analysis_sample_every_sec),
            "--batch-size",
            str(args.batch_size),
            "--target-height",
            str(args.plan_target_height),
            "--request-timeout-sec",
            str(args.plan_request_timeout_sec),
            "--max-retries",
            str(args.plan_max_retries),
            "--retry-backoff-sec",
            str(args.plan_retry_backoff_sec),
            "--temperature",
            str(args.plan_temperature),
            "--top-p",
            str(args.plan_top_p),
            "--batch-workers",
            str(args.plan_batch_workers),
            "--chunk-window-sec",
            str(args.plan_chunk_window_sec),
            "--chunk-overlap-sec",
            str(args.plan_chunk_overlap_sec),
            "--fallback-models",
            args.fallback_models,
            "--memory-file",
            str(memory_file),
            *(["--video-context-file", str(video_understanding)] if video_understanding.exists() else []),
        ],
        attempts=3,
        fallback_output=plan_v1,
    )
    guardrail_v1_sec, guardrail_v1 = run_plan_guardrail(original, plan_v1, guardrail_v1_report)
    video_context_guardrail_v1_sec, video_context_guardrail_v1 = run_video_context_guardrail(
        plan_v1,
        video_understanding if video_understanding.exists() else None,
        video_context_guardrail_v1_report,
    )

    apply_v1_sec, _ = timed_python(
        [
            str(SCRIPT_DIR / "apply_case_only_plan.py"),
            "--original",
            str(original),
            "--plan",
            str(plan_v1),
            "--output",
            str(video_v1),
        ]
    )

    score_sec: float | None = None
    score_frames = 0
    score_avg = 0.0
    score_rows: list[dict[str, object]] = []
    final_overrides: Path | None = None
    final_score_path = score_v1
    early_exit_stage: str | None = None
    early_quality_gate: dict[str, object] | None = None
    video_review_sec = 0.0
    video_review_error = None
    video_review_payload: dict[str, object] | None = None

    refine_v2_error = None
    refine_v2_sec = 0.0
    guardrail_v2 = {}
    guardrail_v2_sec = 0.0
    video_context_guardrail_v2 = {}
    video_context_guardrail_v2_sec = 0.0
    apply_v2_sec = 0.0
    tighten_v3_error = None
    tighten_v3_sec = 0.0
    guardrail_v3 = {}
    guardrail_v3_sec = 0.0
    video_context_guardrail_v3 = {}
    video_context_guardrail_v3_sec = 0.0
    apply_v3_sec = 0.0
    final_audit_v4_error = None
    final_audit_v4_sec = 0.0
    apply_v4_sec = 0.0
    final_plan = plan_v1
    final_video = video_v1
    score_sec, score_frames, score_avg, score_rows = run_score_pass(
        original,
        final_video,
        score_v1,
        score_frames_v1,
        api_base,
        api_key,
        args.model,
        args.fallback_models,
        args.qa_sample_every_sec,
        args.qa_batch_size,
        args.qa_batch_workers,
    )
    early_quality_gate = build_quality_gate(
        score_avg,
        score_rows,
        args.min_average_score,
        args.min_frame_score,
        args.max_low_score_frames,
    )
    if not args.legacy_multipass:
        video_review_v1_payload: dict[str, object] | None = None
        try:
            if not args.skip_video_review:
                video_review_sec, video_review_v1_payload = run_video_review_pass(
                    original,
                    final_video,
                    video_review_v1,
                    video_review_v1_dir,
                    api_base,
                    api_key,
                    video_review_model,
                    args.iterative_fallback_models,
                    args.video_request_timeout_sec,
                    args.video_max_retries,
                    args.video_retry_backoff_sec,
                    args.video_max_upload_mb,
                )
        except Exception as exc:
            video_review_error = str(exc)

        quality_gate_v1 = apply_video_review_gate(dict(early_quality_gate), video_review_v1_payload)
        quality_gate = quality_gate_v1
        director_repair_info: dict[str, object] | None = None
        final_video = video_v1
        final_plan = plan_v1
        final_overrides = None
        video_review_payload = video_review_v1_payload
        early_exit_stage = "director_v1"
        score_avg_v1 = score_avg
        score_frames_v1_count = score_frames
        score_rows_v1 = list(score_rows)
        score_sec_v1 = score_sec

        director_review_payload = merge_director_issues(video_review_v1_payload, score_rows_v1, args.min_frame_score)
        director_review_v1.write_text(json.dumps(director_review_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        director_issues = director_review_payload.get("issues", [])

        if not quality_gate.get("pass", False) and director_issues:
            director_overrides_v2 = output_dir / f"{shortcode}_director_overrides_v2.json"
            director_sec, _ = timed_python(
                [
                    str(SCRIPT_DIR / "director_issue_to_overrides.py"),
                    "--review",
                    str(director_review_v1),
                    "--plan",
                    str(plan_v1),
                    "--output",
                    str(director_overrides_v2),
                    *(["--video-context", str(video_understanding)] if video_understanding.exists() else []),
                ]
            )
            director_payload = load_json_if_exists(director_overrides_v2) or {"overrides": []}
            director_overrides = director_payload.get("overrides", [])
            director_repair_info = {
                "overrides": str(director_overrides_v2),
                "override_count": len(director_overrides),
                "timing_sec": round(director_sec, 2),
                "issues": director_payload.get("director_issues", []),
                "director_review": str(director_review_v1),
            }
            if director_overrides:
                apply_v2_sec, _ = timed_python(
                    [
                        str(SCRIPT_DIR / "apply_case_only_plan.py"),
                        "--original",
                        str(original),
                        "--plan",
                        str(plan_v1),
                        "--overrides",
                        str(director_overrides_v2),
                        "--output",
                        str(video_v2),
                    ]
                )
                final_video = video_v2
                final_overrides = director_overrides_v2
                score_sec, score_frames, score_avg, score_rows = run_score_pass(
                    original,
                    final_video,
                    score_v2,
                    score_frames_v2,
                    api_base,
                    api_key,
                    args.model,
                    args.fallback_models,
                    args.qa_sample_every_sec,
                    args.qa_batch_size,
                    args.qa_batch_workers,
                )
                final_score_path = score_v2
                try:
                    if not args.skip_video_review:
                        video_review_sec, video_review_payload = run_video_review_pass(
                            original,
                            final_video,
                            video_review,
                            video_review_dir,
                            api_base,
                            api_key,
                            video_review_model,
                            args.iterative_fallback_models,
                            args.video_request_timeout_sec,
                            args.video_max_retries,
                            args.video_retry_backoff_sec,
                            args.video_max_upload_mb,
                        )
                except Exception as exc:
                    video_review_error = str(exc)
                quality_gate_v2 = apply_video_review_gate(
                    build_quality_gate(
                        score_avg,
                        score_rows,
                        args.min_average_score,
                        args.min_frame_score,
                        args.max_low_score_frames,
                    ),
                    video_review_payload,
                )
                accepted_v2 = should_accept_video_review_repair(
                    score_avg_v1,
                    video_review_v1_payload,
                    score_avg,
                    video_review_payload,
                )
                if accepted_v2:
                    quality_gate = quality_gate_v2
                    early_exit_stage = "director_v2"
                else:
                    final_video = video_v1
                    final_plan = plan_v1
                    final_overrides = None
                    final_score_path = score_v1
                    score_avg = score_avg_v1
                    score_frames = score_frames_v1_count
                    score_rows = score_rows_v1
                    score_sec = score_sec_v1
                    video_review_payload = video_review_v1_payload
                    quality_gate = quality_gate_v1
                    early_exit_stage = "director_v1_fallback"
                    director_repair_info["accepted"] = False
                    director_repair_info["fallback_to"] = str(video_v1)
                    director_repair_info["rejected_video"] = str(video_v2)
                if director_repair_info is not None and "accepted" not in director_repair_info:
                    director_repair_info["accepted"] = accepted_v2

        try:
            plan_v1_payload = json.loads(plan_v1.read_text(encoding="utf-8"))
            record_run(
                memory_file,
                shortcode=shortcode,
                average_score=score_avg,
                sampled_frames=score_frames,
                score_rows=score_rows,
                plan_v1=plan_v1_payload,
                plan_v2=plan_v1_payload,
            )
        except Exception:
            pass

        summary = {
            "shortcode": shortcode,
            "original": str(original),
            "memory_file": str(memory_file),
            "video_understanding": str(video_understanding) if video_understanding.exists() else None,
            "video_review": str(video_review) if video_review.exists() else (str(video_review_v1) if video_review_v1.exists() else None),
            "video_review_repair": director_repair_info,
            "director_review_v1": str(director_review_v1),
            "plan_v1": str(plan_v1),
            "video_v1": str(video_v1),
            "plan_v2": str(plan_v1),
            "video_v2": str(video_v2) if video_v2.exists() else str(video_v1),
            "plan_v3": str(plan_v1),
            "video_v3": str(final_video),
            "overrides_v4": str(final_overrides) if final_overrides else None,
            "video_v4": str(final_video),
            "final_overrides": str(final_overrides) if final_overrides else None,
            "final_plan": str(final_plan),
            "final_video": str(final_video),
            "score_v1": str(score_v1),
            "final_score": str(final_score_path),
            "guardrail_v1_report": str(guardrail_v1_report) if guardrail_v1_report.exists() else None,
            "video_context_guardrail_v1_report": str(video_context_guardrail_v1_report) if video_context_guardrail_v1_report.exists() else None,
            "guardrail_v2_report": None,
            "video_context_guardrail_v2_report": None,
            "guardrail_v3_report": None,
            "video_context_guardrail_v3_report": None,
            "refine_v2_error": None,
            "tighten_v3_error": None,
            "final_audit_v4_error": None,
            "video_understanding_error": video_understanding_error,
            "video_review_error": video_review_error,
            "timing_sec": {
                "video_understanding": round(video_understanding_sec, 2),
                "plan_v1": round(plan_sec, 2),
                "guardrail_v1": round(guardrail_v1_sec, 2),
                "video_context_guardrail_v1": round(video_context_guardrail_v1_sec, 2),
                "apply_v1": round(apply_v1_sec, 2),
                "refine_v2": 0.0,
                "guardrail_v2": 0.0,
                "video_context_guardrail_v2": 0.0,
                "apply_v2": round(apply_v2_sec, 2),
                "tighten_v3": 0.0,
                "guardrail_v3": 0.0,
                "video_context_guardrail_v3": 0.0,
                "apply_v3": 0.0,
                "final_audit_v4": 0.0,
                "apply_v4": 0.0,
                "score_v1": None if score_sec is None else round(score_sec, 2),
                "video_review": round(video_review_sec, 2),
                "total_without_download": round(
                    video_understanding_sec
                    + plan_sec
                    + guardrail_v1_sec
                    + video_context_guardrail_v1_sec
                    + apply_v1_sec
                    + (score_sec or 0.0)
                    + video_review_sec
                    + apply_v2_sec,
                    2,
                ),
                "iterative_total": 0.0,
            },
            "video_understanding_summary": video_understanding_payload,
            "video_review_summary": video_review_payload,
            "early_exit_stage": early_exit_stage,
            "iterative_rounds": [],
            "score_summary": {
                "sampled_frames": score_frames,
                "average_score": score_avg,
                "frames": score_rows,
            },
            "guardrail_summary": {
                "v1": guardrail_v1,
                "video_context_v1": video_context_guardrail_v1,
                "v2": {},
                "video_context_v2": {},
                "v3": {},
                "video_context_v3": {},
            },
            "quality_gate": quality_gate,
        }
        summary_path = output_dir / f"{shortcode}_case_only_pipeline_summary.json"
        summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        print(summary_path)
        print(json.dumps(summary["timing_sec"], ensure_ascii=False))
        if args.fail_on_quality_gate and not quality_gate["pass"]:
            print(json.dumps(quality_gate, ensure_ascii=False), file=sys.stderr)
            return 2
        return 0

    if should_attempt_fast_exit(
        score_avg,
        early_quality_gate,
        args.min_average_score,
        args.fast_exit_min_score,
        args.fast_exit_score_margin,
    ):
        if args.skip_video_review:
            early_exit_stage = "v1"
        else:
            try:
                video_review_sec, video_review_payload = run_video_review_pass(
                    original,
                    final_video,
                    video_review,
                    video_review_dir,
                    api_base,
                    api_key,
                    video_review_model,
                    args.iterative_fallback_models,
                    args.video_request_timeout_sec,
                    args.video_max_retries,
                    args.video_retry_backoff_sec,
                    args.video_max_upload_mb,
                )
                early_quality_gate = apply_video_review_gate(early_quality_gate, video_review_payload)
                if early_quality_gate.get("pass", False):
                    early_exit_stage = "v1"
            except Exception as exc:
                video_review_error = str(exc)

    if early_exit_stage is None:
        try:
            refine_v2_sec, _ = timed_python(
                [
                    str(SCRIPT_DIR / "refine_case_only_plan_with_gemini.py"),
                    "--original",
                    str(original),
                    "--processed",
                    str(video_v1),
                    "--plan",
                    str(plan_v1),
                    "--output",
                    str(plan_v2),
                    "--frames-dir",
                    str(refine_frames_v2),
                    "--api-base",
                    api_base,
                    "--api-key",
                    api_key,
                    "--model",
                    args.model,
                    "--fallback-models",
                    args.fallback_models,
                    "--batch-size",
                    str(args.qa_batch_size),
                    "--max-targets",
                    str(args.refine_max_targets),
                    "--low-confidence-threshold",
                    str(args.refine_low_confidence_threshold),
                    "--min-area-ratio",
                    str(args.refine_min_area_ratio),
                    "--min-iou",
                    str(args.refine_min_iou),
                    "--max-center-shift",
                    str(args.refine_max_center_shift),
                    "--memory-file",
                    str(memory_file),
                ]
            )
            guardrail_v2_sec, guardrail_v2 = run_plan_guardrail(original, plan_v2, guardrail_v2_report)
            video_context_guardrail_v2_sec, video_context_guardrail_v2 = run_video_context_guardrail(
                plan_v2,
                video_understanding if video_understanding.exists() else None,
                video_context_guardrail_v2_report,
            )

            apply_v2_sec, _ = timed_python(
                [
                    str(SCRIPT_DIR / "apply_case_only_plan.py"),
                    "--original",
                    str(original),
                    "--plan",
                    str(plan_v2),
                    "--output",
                    str(video_v2),
                ]
            )
            final_plan = plan_v2
            final_video = video_v2
            score_sec, score_frames, score_avg, score_rows = run_score_pass(
                original,
                final_video,
                score_v2,
                score_frames_v2,
                api_base,
                api_key,
                args.model,
                args.fallback_models,
                args.qa_sample_every_sec,
                args.qa_batch_size,
                args.qa_batch_workers,
            )
            final_score_path = score_v2
            early_quality_gate = build_quality_gate(
                score_avg,
                score_rows,
                args.min_average_score,
                args.min_frame_score,
                args.max_low_score_frames,
            )
            if should_attempt_fast_exit(
                score_avg,
                early_quality_gate,
                args.min_average_score,
                args.fast_exit_min_score,
                args.fast_exit_score_margin,
            ):
                if args.skip_video_review:
                    early_exit_stage = "v2"
                else:
                    try:
                        video_review_sec, video_review_payload = run_video_review_pass(
                            original,
                            final_video,
                            video_review,
                            video_review_dir,
                            api_base,
                            api_key,
                            video_review_model,
                            args.iterative_fallback_models,
                            args.video_request_timeout_sec,
                            args.video_max_retries,
                            args.video_retry_backoff_sec,
                            args.video_max_upload_mb,
                        )
                        early_quality_gate = apply_video_review_gate(early_quality_gate, video_review_payload)
                        if early_quality_gate.get("pass", False):
                            early_exit_stage = "v2"
                    except Exception as exc:
                        video_review_error = str(exc)
        except Exception as exc:
            refine_v2_error = str(exc)
            guardrail_v2 = {}

    if early_exit_stage is None:
        try:
            tighten_v3_sec, stdout = timed_python(
                [
                    str(SCRIPT_DIR / "tighten_case_only_plan_with_gemini.py"),
                    "--original",
                    str(original),
                    "--plan",
                    str(final_plan),
                    "--output",
                    str(plan_v3),
                    "--frames-dir",
                    str(tighten_frames_v3),
                    "--api-base",
                    api_base,
                    "--api-key",
                    api_key,
                    "--model",
                    args.model,
                    "--fallback-models",
                    args.fallback_models,
                    "--batch-size",
                    "1",
                ]
            )
            updated_match = re.search(r"updated_frames=(\d+)", stdout)
            updated_frames = int(updated_match.group(1)) if updated_match else 0
            if updated_frames > 0:
                guardrail_v3_sec, guardrail_v3 = run_plan_guardrail(original, plan_v3, guardrail_v3_report)
                video_context_guardrail_v3_sec, video_context_guardrail_v3 = run_video_context_guardrail(
                    plan_v3,
                    video_understanding if video_understanding.exists() else None,
                    video_context_guardrail_v3_report,
                )
                apply_v3_sec, _ = timed_python(
                    [
                        str(SCRIPT_DIR / "apply_case_only_plan.py"),
                        "--original",
                        str(original),
                        "--plan",
                        str(plan_v3),
                        "--output",
                        str(video_v3),
                    ]
                )
                final_plan = plan_v3
                final_video = video_v3
            else:
                guardrail_v3 = {}
        except Exception as exc:
            tighten_v3_error = str(exc)
            guardrail_v3 = {}

        try:
            final_audit_v4_sec, stdout = timed_python(
                [
                    str(SCRIPT_DIR / "final_repair_plan_with_gemini.py"),
                    "--original",
                    str(original),
                    "--processed",
                    str(final_video),
                    "--plan",
                    str(final_plan),
                    "--output",
                    str(overrides_v4),
                    "--frames-dir",
                    str(final_audit_frames_v4),
                    "--api-base",
                    api_base,
                    "--api-key",
                    api_key,
                    "--model",
                    args.iterative_model,
                    "--fallback-models",
                    args.iterative_fallback_models,
                    "--batch-size",
                    str(args.iterative_batch_size),
                    "--max-targets",
                    str(args.final_audit_max_targets),
                    "--memory-file",
                    str(memory_file),
                ]
            )
            updated_match = re.search(r"updated_overrides=(\d+)", stdout)
            updated_overrides = int(updated_match.group(1)) if updated_match else 0
            if updated_overrides > 0:
                apply_v4_sec, _ = timed_python(
                    [
                        str(SCRIPT_DIR / "apply_case_only_plan.py"),
                        "--original",
                        str(original),
                        "--plan",
                        str(final_plan),
                        "--overrides",
                        str(overrides_v4),
                        "--output",
                        str(video_v4),
                    ]
                )
                final_video = video_v4
                final_overrides = overrides_v4
        except Exception as exc:
            final_audit_v4_error = str(exc)

    if early_exit_stage is None:
        final_overrides = overrides_v4 if overrides_v4.exists() else final_overrides
        score_sec, score_frames, score_avg, score_rows = run_score_pass(
            original,
            final_video,
            score_v1,
            score_frames_v1,
            api_base,
            api_key,
            args.model,
            args.fallback_models,
            args.qa_sample_every_sec,
            args.qa_batch_size,
            args.qa_batch_workers,
        )
        final_score_path = score_v1

    iterative_rounds: list[dict[str, object]] = []
    if early_exit_stage is None:
        for round_index in range(1, max(0, args.iterative_max_rounds) + 1):
            low_score_frames = [
                row for row in score_rows if float(row.get("score", 100.0)) < float(args.iterative_frame_threshold)
            ]
            if not low_score_frames:
                break

            version = 4 + round_index
            dense_overrides = output_dir / f"{shortcode}_case_only_green_gemini_overrides_v{version}.json"
            dense_video = output_dir / f"{shortcode}_case_only_green_gemini_v{version}.mp4"
            dense_frames = output_dir / f"{shortcode}_dense_audit_frames_v{version}"
            dense_score = output_dir / f"{shortcode}_case_only_green_gemini_score_v{version}.json"
            dense_score_frames = output_dir / f"{shortcode}_score_frames_v{version}"

            dense_repair_sec, stdout = timed_python(
                [
                    str(SCRIPT_DIR / "dense_repair_from_scores_with_gemini.py"),
                    "--original",
                    str(original),
                    "--processed",
                    str(final_video),
                    "--plan",
                    str(final_plan),
                    "--score",
                    str(final_score_path),
                    "--output",
                    str(dense_overrides),
                    "--frames-dir",
                    str(dense_frames),
                    "--api-base",
                    api_base,
                    "--api-key",
                    api_key,
                    "--model",
                    args.model,
                    "--fallback-models",
                    args.fallback_models,
                    "--batch-size",
                    str(args.iterative_batch_size),
                    "--sample-every-sec",
                    str(args.iterative_sample_every_sec),
                    "--window-sec",
                    str(args.iterative_window_sec),
                    "--frame-threshold",
                    str(args.iterative_frame_threshold),
                    "--max-windows",
                    str(args.iterative_max_windows),
                    "--memory-file",
                    str(memory_file),
                    *(["--base-overrides", str(final_overrides)] if final_overrides else []),
                ]
            )
            updated_match = re.search(r"updated_overrides=(\d+)", stdout)
            updated_overrides = int(updated_match.group(1)) if updated_match else 0
            if updated_overrides <= 0:
                iterative_rounds.append(
                    {
                        "round": round_index,
                        "version": version,
                        "updated_overrides": 0,
                        "timing_sec": {"dense_repair": round(dense_repair_sec, 2)},
                        "score_before": score_avg,
                        "low_frames_before": len(low_score_frames),
                    }
                )
                break

            apply_dense_sec, _ = timed_python(
                [
                    str(SCRIPT_DIR / "apply_case_only_plan.py"),
                    "--original",
                    str(original),
                    "--plan",
                    str(final_plan),
                    "--overrides",
                    str(dense_overrides),
                    "--output",
                    str(dense_video),
                ]
            )

            dense_score_sec, _ = timed_python(
                [
                    str(SCRIPT_DIR / "score_case_only_with_gemini.py"),
                    "--original",
                    str(original),
                    "--processed",
                    str(dense_video),
                    "--output",
                    str(dense_score),
                    "--frames-dir",
                    str(dense_score_frames),
                    "--api-base",
                    api_base,
                    "--api-key",
                    api_key,
                    "--model",
                    args.model,
                    "--fallback-models",
                    args.fallback_models,
                    "--sample-every-sec",
                    str(args.qa_sample_every_sec),
                    "--batch-size",
                    str(args.qa_batch_size),
                ]
            )

            dense_score_payload = json.loads(dense_score.read_text(encoding="utf-8"))
            next_score_rows = dense_score_payload.get("frames", [])
            next_score_avg = float(dense_score_payload.get("overall_score", 0.0))
            next_low_score_frames = [
                row for row in next_score_rows if float(row.get("score", 100.0)) < float(args.iterative_frame_threshold)
            ]

            iterative_rounds.append(
                {
                    "round": round_index,
                    "version": version,
                    "overrides": str(dense_overrides),
                    "video": str(dense_video),
                    "score": str(dense_score),
                    "updated_overrides": updated_overrides,
                    "score_before": score_avg,
                    "score_after": next_score_avg,
                    "low_frames_before": len(low_score_frames),
                    "low_frames_after": len(next_low_score_frames),
                    "timing_sec": {
                        "dense_repair": round(dense_repair_sec, 2),
                        "apply": round(apply_dense_sec, 2),
                        "score": round(dense_score_sec, 2),
                    },
                }
            )

            prev_score_avg = score_avg
            prev_low_count = len(low_score_frames)
            final_overrides = dense_overrides
            final_video = dense_video
            final_score_path = dense_score
            score_rows = next_score_rows
            score_avg = next_score_avg
            score_frames = len(next_score_rows)

            if not next_low_score_frames:
                break
            if next_score_avg <= prev_score_avg + 0.3 and len(next_low_score_frames) >= prev_low_count:
                break

    if not args.skip_video_review and video_review_payload is None:
        try:
            video_review_sec, video_review_payload = run_video_review_pass(
                original,
                final_video,
                video_review,
                video_review_dir,
                api_base,
                api_key,
                video_review_model,
                args.iterative_fallback_models,
                args.video_request_timeout_sec,
                args.video_max_retries,
                args.video_retry_backoff_sec,
                args.video_max_upload_mb,
            )
        except Exception as exc:
            video_review_error = str(exc)

    video_review_repair_info: dict[str, object] | None = None
    if not args.skip_video_review_repair and video_review_payload:
        focus_times = extract_video_review_focus_times(video_review_payload, args.video_review_repair_max_issues)
        if focus_times:
            review_repair_overrides = output_dir / f"{shortcode}_case_only_green_gemini_overrides_video_review.json"
            review_repair_frames = output_dir / f"{shortcode}_video_review_repair_frames"
            review_repair_video = output_dir / f"{shortcode}_case_only_green_gemini_video_review_fix.mp4"
            review_repair_score = output_dir / f"{shortcode}_case_only_green_gemini_score_video_review_fix.json"
            review_repair_score_frames = output_dir / f"{shortcode}_score_frames_video_review_fix"
            review_repair_review = output_dir / f"{shortcode}_video_review_post_repair.json"
            review_repair_review_dir = output_dir / f"{shortcode}_video_review_post_repair"
            base_overrides_payload = load_json_if_exists(final_overrides)
            base_overrides_rows = (base_overrides_payload or {}).get("overrides", [])
            review_repair_info = {
                "focus_times": focus_times,
                "applied": False,
                "accepted": False,
            }
            try:
                repair_sec, _ = timed_python(
                    [
                        str(SCRIPT_DIR / "final_repair_plan_with_gemini.py"),
                        "--original",
                        str(original),
                        "--processed",
                        str(final_video),
                        "--plan",
                        str(final_plan),
                        *(["--overrides", str(final_overrides)] if final_overrides else []),
                        "--output",
                        str(review_repair_overrides),
                        "--frames-dir",
                        str(review_repair_frames),
                        "--api-base",
                        api_base,
                        "--api-key",
                        api_key,
                        "--model",
                        args.iterative_model,
                        "--fallback-models",
                        args.iterative_fallback_models,
                        "--batch-size",
                        str(args.iterative_batch_size),
                        "--max-targets",
                        str(args.video_review_repair_max_targets),
                        "--focus-times",
                        ",".join(f"{value:.3f}" for value in focus_times),
                        "--memory-file",
                        str(memory_file),
                    ]
                )
                repair_payload = load_json_if_exists(review_repair_overrides) or {"overrides": []}
                updated_rows = repair_payload.get("overrides", [])
                review_repair_info["repair_timing_sec"] = round(repair_sec, 2)
                review_repair_info["overrides"] = str(review_repair_overrides)
                review_repair_info["override_count"] = len(updated_rows)
                if updated_rows != base_overrides_rows:
                    apply_repair_sec, _ = timed_python(
                        [
                            str(SCRIPT_DIR / "apply_case_only_plan.py"),
                            "--original",
                            str(original),
                            "--plan",
                            str(final_plan),
                            "--overrides",
                            str(review_repair_overrides),
                            "--output",
                            str(review_repair_video),
                        ]
                    )
                    repair_score_sec, _ = timed_python(
                        [
                            str(SCRIPT_DIR / "score_case_only_with_gemini.py"),
                            "--original",
                            str(original),
                            "--processed",
                            str(review_repair_video),
                            "--output",
                            str(review_repair_score),
                            "--frames-dir",
                            str(review_repair_score_frames),
                            "--api-base",
                            api_base,
                            "--api-key",
                            api_key,
                            "--model",
                            args.model,
                            "--fallback-models",
                            args.fallback_models,
                            "--sample-every-sec",
                            str(args.qa_sample_every_sec),
                            "--batch-size",
                            str(args.qa_batch_size),
                        ]
                    )
                    review_repair_score_payload = json.loads(review_repair_score.read_text(encoding="utf-8"))
                    next_score_rows = review_repair_score_payload.get("frames", [])
                    next_score_avg = float(review_repair_score_payload.get("overall_score", 0.0))
                    review_repair_review_sec, _ = timed_python(
                        [
                            str(SCRIPT_DIR / "review_video_with_gemini.py"),
                            "--original",
                            str(original),
                            "--processed",
                            str(review_repair_video),
                            "--output",
                            str(review_repair_review),
                            "--work-dir",
                            str(review_repair_review_dir),
                            "--api-base",
                            api_base,
                            "--api-key",
                            api_key,
                            "--model",
                            video_review_model,
                            "--fallback-models",
                            args.iterative_fallback_models,
                            "--request-timeout-sec",
                            str(args.video_request_timeout_sec),
                            "--max-retries",
                            str(args.video_max_retries),
                            "--retry-backoff-sec",
                            str(args.video_retry_backoff_sec),
                            "--max-upload-mb",
                            str(args.video_max_upload_mb),
                            "--force-prepare",
                        ]
                    )
                    next_video_review_payload = json.loads(review_repair_review.read_text(encoding="utf-8"))
                    accepted = should_accept_video_review_repair(
                        score_avg,
                        video_review_payload,
                        next_score_avg,
                        next_video_review_payload,
                    )
                    review_repair_info.update(
                        {
                            "applied": True,
                            "accepted": accepted,
                            "video": str(review_repair_video),
                            "score": str(review_repair_score),
                            "video_review": str(review_repair_review),
                            "score_before": score_avg,
                            "score_after": next_score_avg,
                            "video_review_score_before": video_review_payload.get("score"),
                            "video_review_score_after": next_video_review_payload.get("score"),
                            "apply_timing_sec": round(apply_repair_sec, 2),
                            "score_timing_sec": round(repair_score_sec, 2),
                            "video_review_timing_sec": round(review_repair_review_sec, 2),
                        }
                    )
                    if accepted:
                        final_overrides = review_repair_overrides
                        final_video = review_repair_video
                        final_score_path = review_repair_score
                        score_rows = next_score_rows
                        score_avg = next_score_avg
                        score_frames = len(next_score_rows)
                        video_review = review_repair_review
                        video_review_payload = next_video_review_payload
            except Exception as exc:
                if review_repair_info is None:
                    review_repair_info = {}
                review_repair_info["error"] = str(exc)

    try:
        plan_v1_payload = json.loads(plan_v1.read_text(encoding="utf-8"))
        plan_v2_payload = (
            json.loads(plan_v2.read_text(encoding="utf-8"))
            if plan_v2.exists()
            else plan_v1_payload
        )
        record_run(
            memory_file,
            shortcode=shortcode,
            average_score=score_avg,
            sampled_frames=score_frames,
            score_rows=score_rows,
            plan_v1=plan_v1_payload,
            plan_v2=plan_v2_payload,
        )
    except Exception:
        pass

    quality_gate = build_quality_gate(
        score_avg,
        score_rows,
        args.min_average_score,
        args.min_frame_score,
        args.max_low_score_frames,
    )
    quality_gate = apply_video_review_gate(quality_gate, video_review_payload)

    summary = {
        "shortcode": shortcode,
        "original": str(original),
        "memory_file": str(memory_file),
        "video_understanding": str(video_understanding) if video_understanding.exists() else None,
        "video_review": str(video_review) if video_review.exists() else None,
        "video_review_repair": video_review_repair_info,
        "plan_v1": str(plan_v1),
        "video_v1": str(video_v1),
        "plan_v2": str(plan_v2) if plan_v2.exists() else str(plan_v1),
        "video_v2": str(video_v2) if video_v2.exists() else str(video_v1),
        "plan_v3": str(plan_v3) if plan_v3.exists() else str(final_plan),
        "video_v3": str(video_v3) if video_v3.exists() else str(final_video),
        "overrides_v4": str(overrides_v4) if overrides_v4.exists() else None,
        "video_v4": str(video_v4) if video_v4.exists() else str(final_video),
        "final_overrides": str(final_overrides) if final_overrides else None,
        "final_plan": str(final_plan),
        "final_video": str(final_video),
        "score_v1": str(score_v1),
        "final_score": str(final_score_path),
        "guardrail_v1_report": str(guardrail_v1_report) if guardrail_v1_report.exists() else None,
        "video_context_guardrail_v1_report": str(video_context_guardrail_v1_report) if video_context_guardrail_v1_report.exists() else None,
        "guardrail_v2_report": str(guardrail_v2_report) if guardrail_v2_report.exists() else None,
        "video_context_guardrail_v2_report": str(video_context_guardrail_v2_report) if video_context_guardrail_v2_report.exists() else None,
        "guardrail_v3_report": str(guardrail_v3_report) if guardrail_v3_report.exists() else None,
        "video_context_guardrail_v3_report": str(video_context_guardrail_v3_report) if video_context_guardrail_v3_report.exists() else None,
        "refine_v2_error": refine_v2_error,
        "tighten_v3_error": tighten_v3_error,
        "final_audit_v4_error": final_audit_v4_error,
        "video_understanding_error": video_understanding_error,
        "video_review_error": video_review_error,
        "timing_sec": {
            "video_understanding": round(video_understanding_sec, 2),
            "plan_v1": round(plan_sec, 2),
            "guardrail_v1": round(guardrail_v1_sec, 2),
            "video_context_guardrail_v1": round(video_context_guardrail_v1_sec, 2),
            "apply_v1": round(apply_v1_sec, 2),
            "refine_v2": round(refine_v2_sec, 2),
            "guardrail_v2": round(guardrail_v2_sec, 2),
            "video_context_guardrail_v2": round(video_context_guardrail_v2_sec, 2),
            "apply_v2": round(apply_v2_sec, 2),
            "tighten_v3": round(tighten_v3_sec, 2),
            "guardrail_v3": round(guardrail_v3_sec, 2),
            "video_context_guardrail_v3": round(video_context_guardrail_v3_sec, 2),
            "apply_v3": round(apply_v3_sec, 2),
            "final_audit_v4": round(final_audit_v4_sec, 2),
            "apply_v4": round(apply_v4_sec, 2),
            "score_v1": None if score_sec is None else round(score_sec, 2),
            "video_review": round(video_review_sec, 2),
            "total_without_download": round(
                video_understanding_sec
                + plan_sec
                + guardrail_v1_sec
                + video_context_guardrail_v1_sec
                + apply_v1_sec
                + refine_v2_sec
                + guardrail_v2_sec
                + video_context_guardrail_v2_sec
                + apply_v2_sec
                + tighten_v3_sec
                + guardrail_v3_sec
                + video_context_guardrail_v3_sec
                + apply_v3_sec
                + final_audit_v4_sec
                + apply_v4_sec
                + (score_sec or 0.0)
                + video_review_sec,
                2,
            ),
            "iterative_total": round(
                sum(
                    float(round_info["timing_sec"].get("dense_repair", 0.0))
                    + float(round_info["timing_sec"].get("apply", 0.0))
                    + float(round_info["timing_sec"].get("score", 0.0))
                    for round_info in iterative_rounds
                ),
                2,
            ),
        },
        "video_understanding_summary": video_understanding_payload,
        "video_review_summary": video_review_payload,
        "early_exit_stage": early_exit_stage,
        "iterative_rounds": iterative_rounds,
        "score_summary": {
            "sampled_frames": score_frames,
            "average_score": score_avg,
            "frames": score_rows,
        },
        "guardrail_summary": {
            "v1": guardrail_v1,
            "video_context_v1": video_context_guardrail_v1,
            "v2": guardrail_v2,
            "video_context_v2": video_context_guardrail_v2,
            "v3": guardrail_v3,
            "video_context_v3": video_context_guardrail_v3,
        },
        "quality_gate": quality_gate,
    }

    summary_path = output_dir / f"{shortcode}_case_only_pipeline_summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(summary_path)
    print(json.dumps(summary["timing_sec"], ensure_ascii=False))
    if args.fail_on_quality_gate and not quality_gate["pass"]:
        print(json.dumps(quality_gate, ensure_ascii=False), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
