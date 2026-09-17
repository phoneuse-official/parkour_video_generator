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


SCRIPT_DIR = Path(__file__).resolve().parent
APP_ROOT = SCRIPT_DIR.parents[1]
DEFAULT_ENV_FILE = Path(os.getenv("PARKOURFORGE_ENV_FILE", APP_ROOT / ".env.local"))


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", help="Local mp4 path")
    parser.add_argument("--reel-url", help="Instagram reel URL")
    parser.add_argument("--minecraft", required=True, help="Minecraft background video path")
    parser.add_argument("--output-dir", default=str(SCRIPT_DIR))
    parser.add_argument("--env-file", default=str(DEFAULT_ENV_FILE))
    parser.add_argument("--seed", type=int, default=None)
    parser.add_argument("--memory-file")
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--sample-every-sec", type=float, default=2.0)
    parser.add_argument("--batch-size", type=int, default=3)
    parser.add_argument("--qa-sample-every-sec", type=float, default=2.0)
    parser.add_argument("--qa-batch-size", type=int, default=1)
    parser.add_argument("--final-audit-batch-size", type=int, default=1)
    parser.add_argument("--final-audit-max-targets", type=int, default=8)
    parser.add_argument("--iterative-max-rounds", type=int, default=0)
    parser.add_argument("--iterative-batch-size", type=int, default=4)
    parser.add_argument("--iterative-frame-threshold", type=float, default=94.0)
    parser.add_argument("--iterative-window-sec", type=float, default=0.8)
    parser.add_argument("--iterative-sample-every-sec", type=float, default=0.12)
    parser.add_argument("--iterative-max-windows", type=int, default=8)
    parser.add_argument("--iterative-model", default="gemini-3-flash-preview")
    parser.add_argument("--iterative-fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument(
        "--stewie-asset",
        default=str(SCRIPT_DIR / "character_assets" / "stewie_nano_banana_model_test_transparent_v2.png"),
    )
    parser.add_argument(
        "--peter-asset",
        default=str(SCRIPT_DIR / "character_assets" / "peter_nano_banana_model_test_transparent_v2.png"),
    )
    parser.add_argument(
        "--stewie-template",
        default=str(SCRIPT_DIR / "character_assets" / "stewie_cutout_clean_transparent.png"),
    )
    parser.add_argument(
        "--peter-template",
        default=str(SCRIPT_DIR / "character_refs" / "peter_ref_v3.png"),
    )
    return parser.parse_args()


def run(cmd: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, check=True, text=True, capture_output=True)


def shortcode_from_name(path: Path) -> str:
    match = re.match(r"([A-Za-z0-9_-]+)_original\.mp4$", path.name)
    if match:
        return match.group(1)
    return path.stem


def timed_run(cmd: list[str]) -> tuple[float, subprocess.CompletedProcess[str]]:
    start = time.time()
    result = run(cmd)
    return time.time() - start, result


def main() -> int:
    args = parse_args()
    if not args.original and not args.reel_url:
        raise SystemExit("Provide --original or --reel-url")

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    memory_file = Path(args.memory_file) if args.memory_file else output_dir / "case_only_memory.json"

    case_cmd = [
        str(Path(sys.executable).resolve()),
        str(SCRIPT_DIR / "run_case_only_pipeline.py"),
    ]
    if args.original:
        original_path = Path(args.original)
        case_cmd.extend(["--original", str(original_path)])
        shortcode = shortcode_from_name(original_path)
    else:
        case_cmd.extend(["--reel-url", str(args.reel_url)])
        shortcode = None
    case_cmd.extend(
        [
            "--output-dir",
            str(output_dir),
            "--env-file",
            str(args.env_file),
            "--sample-every-sec",
            str(args.sample_every_sec),
            "--batch-size",
            str(args.batch_size),
            "--qa-sample-every-sec",
            str(args.qa_sample_every_sec),
            "--qa-batch-size",
            str(args.qa_batch_size),
            "--final-audit-batch-size",
            str(args.final_audit_batch_size),
            "--final-audit-max-targets",
            str(args.final_audit_max_targets),
            "--iterative-max-rounds",
            str(args.iterative_max_rounds),
            "--iterative-batch-size",
            str(args.iterative_batch_size),
            "--iterative-frame-threshold",
            str(args.iterative_frame_threshold),
            "--iterative-window-sec",
            str(args.iterative_window_sec),
            "--iterative-sample-every-sec",
            str(args.iterative_sample_every_sec),
            "--iterative-max-windows",
            str(args.iterative_max_windows),
            "--iterative-model",
            str(args.iterative_model),
            "--iterative-fallback-models",
            str(args.iterative_fallback_models),
            "--model",
            str(args.model),
            "--memory-file",
            str(memory_file),
        ]
    )

    case_sec, _ = timed_run(case_cmd)

    if not shortcode:
        summaries = sorted(output_dir.glob("*_case_only_pipeline_summary.json"), key=lambda p: p.stat().st_mtime)
        if not summaries:
            raise RuntimeError("Failed to locate case-only pipeline summary")
        summary_path = summaries[-1]
    else:
        summary_path = output_dir / f"{shortcode}_case_only_pipeline_summary.json"

    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    original = Path(summary["original"])
    shortcode = summary["shortcode"]
    final_video = Path(summary.get("final_video") or summary["video_v2"])
    final_plan = Path(summary.get("final_plan") or summary["plan_v2"])
    final_overrides = Path(summary["final_overrides"]) if summary.get("final_overrides") else None

    final_output = output_dir / f"{shortcode}_minecraft_rebuild_final.mp4"
    bg_output = output_dir / f"{shortcode}_minecraft_bg_segment.mp4"
    debug_json = output_dir / f"{shortcode}_minecraft_rebuild_final.json"

    compose_cmd = [
        str(Path(sys.executable).resolve()),
        str(SCRIPT_DIR / "compose_case_only_with_minecraft.py"),
        "--original",
        str(original),
        "--case-only",
        str(final_video),
        "--plan",
        str(final_plan),
        "--minecraft",
        str(args.minecraft),
        "--output",
        str(final_output),
        "--background-output",
        str(bg_output),
        "--debug-json",
        str(debug_json),
        "--stewie-asset",
        str(args.stewie_asset),
        "--peter-asset",
        str(args.peter_asset),
        "--stewie-template",
        str(args.stewie_template),
        "--peter-template",
        str(args.peter_template),
    ]
    if final_overrides and final_overrides.exists():
        compose_cmd.extend(["--overrides", str(final_overrides)])
    if args.seed is not None:
        compose_cmd.extend(["--seed", str(args.seed)])

    compose_sec, _ = timed_run(compose_cmd)

    full_summary = {
        "shortcode": shortcode,
        "original": str(original),
        "case_only_summary": str(summary_path),
        "case_only_video": str(final_video),
        "case_only_plan": str(final_plan),
        "case_only_overrides": None if not final_overrides else str(final_overrides),
        "minecraft_background": str(args.minecraft),
        "background_segment": str(bg_output),
        "final_video": str(final_output),
        "compose_debug": str(debug_json),
        "timing_sec": {
            "case_only_pipeline": round(case_sec, 2),
            "compose": round(compose_sec, 2),
            "total": round(case_sec + compose_sec, 2),
        },
    }
    full_summary_path = output_dir / f"{shortcode}_full_minecraft_pipeline_summary.json"
    full_summary_path.write_text(json.dumps(full_summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(full_summary_path)
    print(json.dumps(full_summary["timing_sec"], ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
