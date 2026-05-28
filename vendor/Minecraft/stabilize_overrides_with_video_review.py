#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from final_repair_plan_with_gemini import bbox_area_norm, is_keep_override, stabilize_overrides


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--overrides", required=True)
    parser.add_argument("--video-review", required=True)
    parser.add_argument("--output", required=True)
    return parser.parse_args()


def overlap(start_a: float, end_a: float, start_b: float, end_b: float) -> float:
    return max(0.0, min(end_a, end_b) - max(start_a, start_b))


def choose_bbox(rows: list[dict[str, Any]], mode: str) -> dict[str, float] | None:
    candidates = [row for row in rows if row.get("bbox_norm")]
    if not candidates:
        return None
    if mode == "tight":
        chosen = min(candidates, key=bbox_area_norm)
    else:
        chosen = max(candidates, key=bbox_area_norm)
    return chosen.get("bbox_norm")


def main() -> int:
    args = parse_args()
    payload = json.loads(Path(args.overrides).read_text(encoding="utf-8"))
    review = json.loads(Path(args.video_review).read_text(encoding="utf-8"))
    rows: list[dict[str, Any]] = payload.get("overrides", [])

    for issue in review.get("issues", []):
        if not isinstance(issue, dict):
            continue
        issue_type = str(issue.get("type", ""))
        start = float(issue.get("start_sec", 0.0))
        end = float(issue.get("end_sec", start))
        overlapping = [
            row
            for row in rows
            if overlap(start, end, float(row["start_sec"]), float(row["end_sec"])) > 0.0
        ]
        keep_rows = [row for row in overlapping if is_keep_override(row)]
        if issue_type in {"over_crop", "material_missing", "layout_jump"} and keep_rows:
            bbox = choose_bbox(keep_rows, "expand")
            if bbox:
                for row in keep_rows:
                    row["action"] = "keep_bbox_raw"
                    row["bbox_norm"] = bbox
        elif issue_type in {"background_leak", "source_subtitle_leak", "character_leak"} and keep_rows:
            bbox = choose_bbox(keep_rows, "tight")
            if bbox:
                for row in keep_rows:
                    row["action"] = "keep_bbox"
                    row["bbox_norm"] = bbox

    payload["overrides"] = stabilize_overrides(rows)
    Path(args.output).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(args.output)
    print(f"overrides={len(payload['overrides'])}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
