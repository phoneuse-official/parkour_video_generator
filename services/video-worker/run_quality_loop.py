#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
from pathlib import Path

from app.quality_loop import run_case_quality_loop


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--original")
    parser.add_argument("--reel-url")
    parser.add_argument("--score-target", type=float, default=94.0)
    parser.add_argument("--max-rounds", type=int, default=3)
    parser.add_argument("--min-improve", type=float, default=0.8)
    parser.add_argument("--max-focus-times", type=int, default=8)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if not args.original and not args.reel_url:
        raise SystemExit("Provide --original or --reel-url")
    summary = run_case_quality_loop(
        Path(args.work_dir),
        original_path=Path(args.original) if args.original else None,
        reel_url=args.reel_url,
        score_target=args.score_target,
        max_rounds=args.max_rounds,
        min_improve=args.min_improve,
        max_focus_times=args.max_focus_times,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
