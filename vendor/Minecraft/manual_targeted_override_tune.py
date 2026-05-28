#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
from pathlib import Path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    return parser.parse_args()


def clamp_bbox(bbox: dict[str, float] | None) -> dict[str, float] | None:
    if bbox is None:
        return None
    x = max(0.0, min(1.0, float(bbox["x"])))
    y = max(0.0, min(1.0, float(bbox["y"])))
    w = max(0.0, min(1.0 - x, float(bbox["w"])))
    h = max(0.0, min(1.0 - y, float(bbox["h"])))
    return {"x": round(x, 6), "y": round(y, 6), "w": round(w, 6), "h": round(h, 6)}


def area(bbox: dict[str, float] | None) -> float:
    if not bbox:
        return 0.0
    return float(bbox["w"]) * float(bbox["h"])


def overlaps(row: dict[str, object], start: float, end: float) -> bool:
    return float(row["start_sec"]) < end and float(row["end_sec"]) > start


def main() -> int:
    args = parse_args()
    payload = json.loads(Path(args.input).read_text(encoding="utf-8"))
    rows = payload.get("overrides", [])
    tuned: list[dict[str, object]] = []

    for row in rows:
        row = dict(row)
        bbox = row.get("bbox_norm")

        # Early leakage segment: keep the broad candidate but let the refiner tighten it.
        if overlaps(row, 6.2, 10.5) and row.get("action") == "keep_bbox_raw" and area(bbox) >= 0.18:
            row["action"] = "keep_bbox"

        # Drop obviously tiny sliver overrides that destabilize transitions.
        if overlaps(row, 9.8, 11.0) and row.get("action") == "keep_bbox_raw" and area(bbox) <= 0.06:
            continue

        # Late logo segment: expand downward and slightly widen to recover the bottom logo list.
        if overlaps(row, 26.0, 27.8) and row.get("action") in {"keep_bbox", "keep_bbox_raw"} and bbox:
            tuned_bbox = {
                "x": float(bbox["x"]) - 0.008,
                "y": float(bbox["y"]) - 0.01,
                "w": float(bbox["w"]) + 0.016,
                "h": float(bbox["h"]) + 0.11,
            }
            row["action"] = "keep_bbox_raw"
            row["bbox_norm"] = clamp_bbox(tuned_bbox)

        if bbox and row.get("bbox_norm"):
            row["bbox_norm"] = clamp_bbox(row["bbox_norm"])
        tuned.append(row)

    payload["overrides"] = tuned
    Path(args.output).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(args.output)
    print(f"overrides={len(tuned)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
