#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

from case_only_memory import record_run


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--memory-file", required=True)
    parser.add_argument("--shortcode", required=True)
    parser.add_argument("--plan-v1", required=True)
    parser.add_argument("--plan-v2", required=True)
    parser.add_argument("--score-dir", required=True)
    return parser.parse_args()


def load_score_rows(score_dir: Path) -> tuple[int, float, list[dict]]:
    rows: list[dict] = []
    for path in sorted(score_dir.glob("batch_*_raw.txt")):
        text = path.read_text(encoding="utf-8", errors="ignore")
        match = re.search(r"\{.*\}", text, re.S)
        if not match:
            continue
        payload = json.loads(match.group(0))
        rows.extend(payload.get("frames", []))
    avg = round(sum(int(row["score"]) for row in rows) / max(1, len(rows)), 1) if rows else 0.0
    return len(rows), avg, rows


def main() -> int:
    args = parse_args()
    frames, avg, rows = load_score_rows(Path(args.score_dir))
    plan_v1 = json.loads(Path(args.plan_v1).read_text(encoding="utf-8"))
    plan_v2 = json.loads(Path(args.plan_v2).read_text(encoding="utf-8"))
    record_run(
        args.memory_file,
        shortcode=args.shortcode,
        average_score=avg,
        sampled_frames=frames,
        score_rows=rows,
        plan_v1=plan_v1,
        plan_v2=plan_v2,
    )
    print(args.memory_file)
    print(f"frames={frames}")
    print(f"average_score={avg}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
