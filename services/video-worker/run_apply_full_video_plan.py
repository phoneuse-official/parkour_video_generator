#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
from pathlib import Path

from app.video_case_loop import apply_plan, clamp_bbox, normalize_regions


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--full-plan", required=True)
    parser.add_argument("--output", required=True)
    return parser.parse_args()


def bbox_from_regions(regions: list[dict[str, object]]) -> dict[str, float] | None:
    if not regions:
        return None
    left = min(float(r["cx"]) - float(r["r"]) if r.get("shape") == "circle" else float(r["x"]) for r in regions)
    top = min(float(r["cy"]) - float(r["r"]) if r.get("shape") == "circle" else float(r["y"]) for r in regions)
    right = max(
        float(r["cx"]) + float(r["r"]) if r.get("shape") == "circle" else float(r["x"]) + float(r["w"])
        for r in regions
    )
    bottom = max(
        float(r["cy"]) + float(r["r"]) if r.get("shape") == "circle" else float(r["y"]) + float(r["h"])
        for r in regions
    )
    return clamp_bbox({"x": left, "y": top, "w": right - left, "h": bottom - top})


def main() -> int:
    args = parse_args()
    full_plan_path = Path(args.full_plan)
    payload = json.loads(full_plan_path.read_text(encoding="utf-8"))
    segments = payload.get("segments", [])

    rows_by_time: dict[float, dict[str, object]] = {}
    frame_rows = [row for row in list(payload.get("frames") or []) if isinstance(row, dict)]
    if frame_rows:
        for row in frame_rows:
            t = round(float(row.get("time_sec", 0.0)), 3)
            action = str(row.get("action") or "full_green")
            regions = normalize_regions(row.get("regions_norm"), 720, 1280) if action != "full_green" else []
            if not regions and action != "full_green" and isinstance(row.get("bbox_norm"), dict):
                regions = normalize_regions([row["bbox_norm"]], 720, 1280)
            rows_by_time[t] = {
                "time_sec": t,
                "action": "keep_regions" if regions else "full_green",
                "confidence": float(row.get("confidence") or 0.0),
                "regions_norm": regions,
                "bbox_norm": bbox_from_regions(regions),
                "notes": str(row.get("notes") or row.get("reason") or ""),
                "safe_fallback": str(row.get("safe_fallback") or ""),
                "source_admissibility_seed_blocked": (
                    row.get("source_admissibility_seed_blocked") is True
                ),
                "source_admissibility_seed_block_reason": str(
                    row.get("source_admissibility_seed_block_reason") or ""
                ),
            }
    else:
        for segment in segments:
            start = round(float(segment["start"]), 3)
            end = round(float(segment["end"]), 3)
            action = str(segment.get("action") or "full_green")
            confidence = float(segment.get("confidence") or 0.0)
            reason = str(segment.get("reason") or "")
            if action == "full_green":
                rows_by_time[start] = {
                    "time_sec": start,
                    "action": "full_green",
                    "confidence": confidence,
                    "regions_norm": [],
                    "bbox_norm": None,
                    "notes": reason,
                    "safe_fallback": str(segment.get("safe_fallback") or ""),
                    "source_admissibility_seed_blocked": (
                        segment.get("source_admissibility_seed_blocked") is True
                    ),
                    "source_admissibility_seed_block_reason": str(
                        segment.get("source_admissibility_seed_block_reason") or ""
                    ),
                }
                rows_by_time[end] = {
                    "time_sec": end,
                    "action": "full_green",
                    "confidence": confidence,
                    "regions_norm": [],
                    "bbox_norm": None,
                    "notes": reason,
                    "safe_fallback": str(segment.get("safe_fallback") or ""),
                    "source_admissibility_seed_blocked": (
                        segment.get("source_admissibility_seed_blocked") is True
                    ),
                    "source_admissibility_seed_block_reason": str(
                        segment.get("source_admissibility_seed_block_reason") or ""
                    ),
                }
                continue

            keyframes = segment.get("regions_keyframes") or []
            for keyframe in keyframes:
                t = round(float(keyframe["t"]), 3)
                regions = normalize_regions(keyframe.get("regions_norm"), 720, 1280)
                bbox = bbox_from_regions(regions)
                rows_by_time[t] = {
                    "time_sec": t,
                    "action": "keep_regions" if regions else "full_green",
                    "confidence": confidence,
                    "regions_norm": regions,
                    "bbox_norm": bbox,
                    "notes": reason,
                    "safe_fallback": str(segment.get("safe_fallback") or ""),
                    "source_admissibility_seed_blocked": (
                        segment.get("source_admissibility_seed_blocked") is True
                    ),
                    "source_admissibility_seed_block_reason": str(
                        segment.get("source_admissibility_seed_block_reason") or ""
                    ),
                }
            rows_by_time.setdefault(
                end,
                {
                    "time_sec": end,
                    "action": "full_green",
                    "confidence": confidence,
                    "regions_norm": [],
                    "bbox_norm": None,
                    "notes": f"segment boundary after {reason}",
                    "safe_fallback": "",
                },
            )

    rows = [rows_by_time[key] for key in sorted(rows_by_time)]
    plan_path = Path(args.output).with_suffix(".plan.json")
    # Keep hash-bound policy evidence (source admission, hard-ad manifest,
    # selected-plan provenance) beside the normalized rows.  Dropping these
    # fields here made a post-render QA incapable of proving why a dirty source
    # interval was intentionally omitted.
    normalized_plan = {
        key: value
        for key, value in payload.items()
        if key not in {"frames", "segments", "temporal_region_tracking"}
    }
    normalized_plan["frames"] = rows
    plan_path.write_text(
        json.dumps(normalized_plan, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    apply_plan(Path(args.original), plan_path, Path(args.output))
    print(json.dumps({"plan": str(plan_path), "video": str(Path(args.output))}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
