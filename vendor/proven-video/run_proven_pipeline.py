#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path


PYTHON = sys.executable
PROJECT_ROOT = Path(__file__).resolve().parent
APP_ROOT = PROJECT_ROOT.parents[1]
ROOT = Path(os.getenv("CODEX_VIDEO_ROOT_DIR", APP_ROOT / "services" / "video-worker"))
DEFAULT_EXPORT_DIR = ROOT / ".runtime" / "exports"
PRODUCTION = ROOT / "run_full_video_production_report.py"
PRECISE = ROOT / "run_full_video_test_report.py"
FINALIZE = ROOT / "run_post_extract_finalize.py"
V1_PRECISE = PROJECT_ROOT / "run_v1_precise_pipeline.py"
V2_PRECISE = PROJECT_ROOT / "run_v2_precise_pipeline.py"


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


def run(cmd: list[str]) -> dict[str, object]:
    result = subprocess.run(cmd, capture_output=True, text=True)
    payload = {
        "cmd": cmd,
        "returncode": result.returncode,
        "stdout": result.stdout.strip(),
        "stderr": result.stderr.strip(),
    }
    if result.returncode != 0:
        raise SystemExit(json.dumps(payload, ensure_ascii=False, indent=2))
    if result.stdout.strip():
        try:
            return json.loads(result.stdout)
        except Exception:
            return payload
    return payload


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="mode", required=True)

    extract = sub.add_parser("extract")
    extract.add_argument("--original", required=True)
    extract.add_argument("--work-dir", required=True)
    extract.add_argument("--tag", default="")
    extract.add_argument("--planner-temperature", type=float, default=0.3)
    extract.add_argument("--reviewer-temperature", type=float, default=0.0)
    extract.add_argument("--director-mode", choices=("dual", "single"), default="dual")
    extract.add_argument("--model", default="gemini-3.1-pro-preview")
    extract.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3-flash-preview")
    extract.add_argument("--director-sample-every-sec", type=float, default=1.0)
    extract.add_argument("--director-clip-radius-sec", type=float, default=0.9)
    extract.add_argument("--director-max-workers", type=int, default=4)
    extract.add_argument("--max-risk-points", type=int, default=9)
    extract.add_argument("--timeline-chunk-sec", type=float, default=0.0)
    extract.add_argument("--final-qa-timeout-sec", type=int, default=_env_int("PROVEN_FINAL_QA_TIMEOUT_SEC", 420, 0, 1800))
    extract.add_argument("--hard-ad-start-sec", type=float)
    extract.add_argument("--source-admissibility-report")

    candidate = sub.add_parser("fast-candidate")
    candidate.add_argument("--original", required=True)
    candidate.add_argument("--work-dir", required=True)
    candidate.add_argument("--tag", default="")

    precise = sub.add_parser("precise")
    precise.add_argument("--original", required=True)
    precise.add_argument("--work-dir", required=True)
    precise.add_argument("--tag", default="")
    precise.add_argument("--planner-temperature", type=float, default=0.3)
    precise.add_argument("--reviewer-temperature", type=float, default=0.0)
    precise.add_argument("--director-mode", choices=("dual", "single"), default="dual")
    precise.add_argument("--model", default="gemini-3.1-pro-preview")
    precise.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3-flash-preview")
    precise.add_argument("--director-sample-every-sec", type=float, default=1.0)
    precise.add_argument("--director-clip-radius-sec", type=float, default=0.9)
    precise.add_argument("--director-max-workers", type=int, default=4)
    precise.add_argument("--max-risk-points", type=int, default=9)
    precise.add_argument("--timeline-chunk-sec", type=float, default=0.0)
    precise.add_argument("--final-qa-timeout-sec", type=int, default=_env_int("PROVEN_FINAL_QA_TIMEOUT_SEC", 420, 0, 1800))
    precise.add_argument("--hard-ad-start-sec", type=float)
    precise.add_argument("--source-admissibility-report")

    precise_v2 = sub.add_parser("precise-v2")
    precise_v2.add_argument("--original", required=True)
    precise_v2.add_argument("--work-dir", required=True)
    precise_v2.add_argument("--tag", default="")
    precise_v2.add_argument("--planner-temperature", type=float, default=0.3)
    precise_v2.add_argument("--reviewer-temperature", type=float, default=0.0)
    precise_v2.add_argument("--director-mode", choices=("dual", "single"), default="dual")
    precise_v2.add_argument("--model", default="gemini-3.1-pro-preview")
    precise_v2.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3-flash-preview")
    precise_v2.add_argument("--director-sample-every-sec", type=float, default=1.0)
    precise_v2.add_argument("--director-clip-radius-sec", type=float, default=0.9)
    precise_v2.add_argument("--director-max-workers", type=int, default=4)
    precise_v2.add_argument("--max-risk-points", type=int, default=9)
    precise_v2.add_argument("--timeline-chunk-sec", type=float, default=0.0)
    precise_v2.add_argument("--final-qa-timeout-sec", type=int, default=_env_int("PROVEN_FINAL_QA_TIMEOUT_SEC", 420, 0, 1800))
    precise_v2.add_argument("--hard-ad-start-sec", type=float)
    precise_v2.add_argument("--source-admissibility-report")

    finalize = sub.add_parser("finalize")
    finalize.add_argument("--report", required=True)
    finalize.add_argument("--output-dir", default=str(DEFAULT_EXPORT_DIR))
    finalize.add_argument("--template", default="signal-yellow")
    finalize.add_argument("--position", default="center")
    finalize.add_argument("--case-video")
    finalize.add_argument("--plan")

    full = sub.add_parser("full")
    full.add_argument("--original", required=True)
    full.add_argument("--work-dir", required=True)
    full.add_argument("--tag", default="")
    full.add_argument("--output-dir", default=str(DEFAULT_EXPORT_DIR))
    full.add_argument("--template", default="signal-yellow")
    full.add_argument("--position", default="center")
    full.add_argument("--case-video")
    full.add_argument("--plan")
    full.add_argument("--planner-temperature", type=float, default=0.3)
    full.add_argument("--reviewer-temperature", type=float, default=0.0)
    full.add_argument("--director-mode", choices=("dual", "single"), default="dual")
    full.add_argument("--model", default="gemini-3.1-pro-preview")
    full.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3-flash-preview")
    full.add_argument("--director-sample-every-sec", type=float, default=1.0)
    full.add_argument("--director-clip-radius-sec", type=float, default=0.9)
    full.add_argument("--director-max-workers", type=int, default=4)
    full.add_argument("--max-risk-points", type=int, default=9)
    full.add_argument("--timeline-chunk-sec", type=float, default=0.0)
    full.add_argument("--final-qa-timeout-sec", type=int, default=_env_int("PROVEN_FINAL_QA_TIMEOUT_SEC", 420, 0, 1800))
    full.add_argument("--hard-ad-start-sec", type=float)
    full.add_argument("--source-admissibility-report")

    return parser.parse_args()


def main() -> int:
    args = parse_args()

    def precise_cmd(script_path: Path) -> list[str]:
        cmd = [
            PYTHON,
            str(script_path),
            "--original",
            args.original,
            "--work-dir",
            args.work_dir,
            "--tag",
            args.tag,
            "--planner-temperature",
            str(args.planner_temperature),
            "--reviewer-temperature",
            str(args.reviewer_temperature),
            "--director-mode",
            str(args.director_mode),
            "--model",
            str(args.model),
            "--fallback-models",
            str(args.fallback_models),
            "--director-sample-every-sec",
            str(args.director_sample_every_sec),
            "--director-clip-radius-sec",
            str(args.director_clip_radius_sec),
            "--director-max-workers",
            str(args.director_max_workers),
            "--max-risk-points",
            str(args.max_risk_points),
            "--timeline-chunk-sec",
            str(args.timeline_chunk_sec),
            "--final-qa-timeout-sec",
            str(args.final_qa_timeout_sec),
        ]
        if getattr(args, "hard_ad_start_sec", None) is not None:
            cmd.extend(["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"])
        if str(getattr(args, "source_admissibility_report", None) or "").strip():
            cmd.extend(
                [
                    "--source-admissibility-report",
                    str(args.source_admissibility_report),
                ]
            )
        return cmd

    if args.mode == "extract":
        out = run(precise_cmd(V1_PRECISE))
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0

    if args.mode == "fast-candidate":
        out = run([PYTHON, str(PRODUCTION), "--original", args.original, "--work-dir", args.work_dir, "--tag", args.tag])
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0

    if args.mode == "precise":
        out = run(precise_cmd(V1_PRECISE))
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0

    if args.mode == "precise-v2":
        out = run(precise_cmd(V2_PRECISE))
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0

    if args.mode == "finalize":
        cmd = [
            PYTHON,
            str(FINALIZE),
            "--report",
            args.report,
            "--output-dir",
            args.output_dir,
            "--template",
            args.template,
            "--position",
            args.position,
        ]
        if args.case_video:
            cmd.extend(["--case-video", args.case_video])
        if args.plan:
            cmd.extend(["--plan", args.plan])
        out = run(cmd)
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0

    # full
    extract = run(precise_cmd(V1_PRECISE))
    report_path = extract["report"]
    finalize_cmd = [
        PYTHON,
        str(FINALIZE),
        "--report",
        report_path,
        "--output-dir",
        args.output_dir,
        "--template",
        args.template,
        "--position",
        args.position,
    ]
    if args.case_video:
        finalize_cmd.extend(["--case-video", args.case_video])
    if args.plan:
        finalize_cmd.extend(["--plan", args.plan])
    finalize = run(finalize_cmd)
    print(json.dumps({"extract": extract, "finalize": finalize}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
