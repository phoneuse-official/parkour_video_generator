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


def main() -> int:
    args = parse_args()
    payload = json.loads(Path(args.input).read_text(encoding="utf-8"))
    rows = payload.get("overrides", [])
    tuned: list[dict[str, object]] = []

    for row in rows:
        start = float(row["start_sec"])
        end = float(row["end_sec"])

        # Replace the unstable 12.18-16.38 window sequence with one consistent centered box.
        if start >= 12.18 and end <= 16.38:
            continue
        # Replace the tiny 18.125-18.75 sliver with the same stable box family.
        if start >= 18.125 and end <= 18.75:
            continue
        tuned.append(dict(row))

    tuned.append(
        {
            "start_sec": 12.18,
            "end_sec": 16.38,
            "action": "keep_bbox",
            "bbox_norm": {
                "x": 0.030937,
                "y": 0.070141,
                "w": 0.919199,
                "h": 0.439761,
            },
            "notes": "manual consistency tune: use one stable centered browser/material window for the entire 12.18-16.38 segment",
        }
    )
    tuned.append(
        {
            "start_sec": 18.125,
            "end_sec": 18.75,
            "action": "keep_bbox",
            "bbox_norm": {
                "x": 0.030937,
                "y": 0.070141,
                "w": 0.919199,
                "h": 0.439761,
            },
            "notes": "manual consistency tune: replace tiny sliver with a stable centered material window",
        }
    )

    tuned.sort(key=lambda item: (float(item["start_sec"]), float(item["end_sec"])))
    payload["overrides"] = tuned
    Path(args.output).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(args.output)
    print(f"overrides={len(tuned)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
