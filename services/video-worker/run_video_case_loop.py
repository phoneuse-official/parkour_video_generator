#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
from pathlib import Path

from app.video_case_loop import run_video_case_loop


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--times", default="")
    parser.add_argument("--sample-every-sec", type=float, default=0.5)
    parser.add_argument("--clip-radius-sec", type=float, default=0.7)
    parser.add_argument("--max-repair-rounds", type=int, default=1)
    parser.add_argument("--max-workers", type=int, default=3)
    parser.add_argument("--model", default="gemini-3.1-pro-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3-flash-preview")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    explicit_times = [float(part.strip()) for part in args.times.split(",") if part.strip()]
    summary = run_video_case_loop(
        Path(args.original),
        Path(args.work_dir),
        explicit_times=explicit_times or None,
        sample_every_sec=args.sample_every_sec,
        clip_radius_sec=args.clip_radius_sec,
        max_repair_rounds=args.max_repair_rounds,
        max_workers=args.max_workers,
        model=args.model,
        fallback_models=args.fallback_models,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
