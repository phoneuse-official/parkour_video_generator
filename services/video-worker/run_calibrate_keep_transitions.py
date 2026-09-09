#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
from pathlib import Path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--full-plan", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--trim-start-sec", type=float, default=0.1)
    parser.add_argument("--trim-end-sec", type=float, default=0.1)
    parser.add_argument("--min-keep-sec", type=float, default=0.5)
    return parser.parse_args()


def clone_keep_segment(
    segment: dict[str, object],
    start: float,
    end: float,
    reason_suffix: str = "",
) -> dict[str, object]:
    cloned = dict(segment)
    cloned["start"] = round(start, 3)
    cloned["end"] = round(end, 3)
    if reason_suffix:
        cloned["reason"] = f"{segment.get('reason', '')} | {reason_suffix}".strip(" |")
    keyframes = list(segment.get("regions_keyframes") or [])
    if not keyframes:
        cloned["regions_keyframes"] = []
        return cloned
    first_regions = (keyframes[0] or {}).get("regions_norm") or []
    last_regions = (keyframes[-1] or {}).get("regions_norm") or first_regions
    cloned["regions_keyframes"] = [
        {"t": round(start, 3), "regions_norm": first_regions},
        {"t": round(end, 3), "regions_norm": last_regions},
    ]
    return cloned


def full_green_segment(start: float, end: float, reason: str) -> dict[str, object]:
    return {
        "start": round(start, 3),
        "end": round(end, 3),
        "action": "full_green",
        "confidence": 100,
        "reason": reason,
        "regions_keyframes": [],
        # This is a deliberate post-QA subtraction, not a planner omission.
        # Source-admission geometry must never seed the removed pixels back in.
        "source_admissibility_seed_blocked": True,
        "source_admissibility_seed_blocked_reason": reason,
    }


def merge_adjacent(segments: list[dict[str, object]]) -> list[dict[str, object]]:
    if not segments:
        return []
    ordered = sorted(segments, key=lambda item: float(item.get("start", 0.0)))
    merged = [ordered[0]]
    for segment in ordered[1:]:
        prev = merged[-1]
        contiguous = abs(float(prev["end"]) - float(segment["start"])) <= 1e-6
        same_action = prev.get("action") == segment.get("action")
        same_geometry = prev.get("regions_keyframes") == segment.get("regions_keyframes")
        same_reason = prev.get("reason") == segment.get("reason")
        if contiguous and same_action and same_geometry and same_reason:
            prev["end"] = segment["end"]
            continue
        merged.append(segment)
    return merged


def main() -> int:
    args = parse_args()
    full_plan_path = Path(args.full_plan)
    payload = json.loads(full_plan_path.read_text(encoding="utf-8"))
    segments = sorted(payload.get("segments") or [], key=lambda item: float(item.get("start", 0.0)))

    rebuilt: list[dict[str, object]] = []
    for idx, segment in enumerate(segments):
        action = str(segment.get("action") or "full_green")
        start = float(segment.get("start", 0.0))
        end = float(segment.get("end", start))
        if action != "keep_regions":
            rebuilt.append(segment)
            continue

        prev_action = str(segments[idx - 1].get("action") or "") if idx > 0 else ""
        next_action = str(segments[idx + 1].get("action") or "") if idx + 1 < len(segments) else ""
        duration = end - start
        if duration <= args.min_keep_sec:
            rebuilt.append(segment)
            continue

        new_start = start
        new_end = end

        if prev_action == "full_green":
            new_start = min(end - args.min_keep_sec, start + args.trim_start_sec)
        if next_action == "full_green":
            new_end = max(new_start + args.min_keep_sec, end - args.trim_end_sec)

        if new_start > start:
            rebuilt.append(
                full_green_segment(
                    start,
                    new_start,
                    "transition calibrator: keep start trimmed after full_green",
                )
            )
        rebuilt.append(
            clone_keep_segment(
                segment,
                new_start,
                new_end,
                "transition calibrator",
            )
        )
        if new_end < end:
            rebuilt.append(
                full_green_segment(
                    new_end,
                    end,
                    "transition calibrator: keep end trimmed before full_green",
                )
            )

    payload["segments"] = merge_adjacent(rebuilt)
    payload["transition_calibrator"] = {
        "trim_start_sec": args.trim_start_sec,
        "trim_end_sec": args.trim_end_sec,
        "min_keep_sec": args.min_keep_sec,
    }
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(output_path), "segment_count": len(payload["segments"])}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
