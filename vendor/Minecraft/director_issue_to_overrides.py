#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
from pathlib import Path
from statistics import median

from plan_action_utils import is_keep_action


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--review", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--video-context")
    parser.add_argument("--issue-limit", type=int, default=12)
    parser.add_argument("--padding-sec", type=float, default=0.08)
    return parser.parse_args()


def load_json(path: Path) -> dict[str, object]:
    return json.loads(path.read_text(encoding="utf-8"))


def clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def clamp_bbox(bbox: dict[str, float] | None) -> dict[str, float] | None:
    if not bbox:
        return None
    x = clamp(float(bbox["x"]), 0.0, 1.0)
    y = clamp(float(bbox["y"]), 0.0, 1.0)
    w = clamp(float(bbox["w"]), 0.0, 1.0 - x)
    h = clamp(float(bbox["h"]), 0.0, 1.0 - y)
    return {
        "x": round(x, 6),
        "y": round(y, 6),
        "w": round(w, 6),
        "h": round(h, 6),
    }


def bbox_area(bbox: dict[str, float] | None) -> float:
    if not bbox:
        return 0.0
    return max(0.0, float(bbox["w"])) * max(0.0, float(bbox["h"]))


def bbox_is_fragment(bbox: dict[str, float] | None) -> bool:
    if not bbox:
        return True
    w = max(0.0, float(bbox["w"]))
    h = max(0.0, float(bbox["h"]))
    area = w * h
    if area < 0.06:
        return True
    if area < 0.1 and (w < 0.45 or h < 0.18):
        return True
    if w < 0.16 or h < 0.08:
        return True
    return False


def interval_overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def issue_rank(issue: dict[str, object]) -> tuple[int, float]:
    severity = str(issue.get("severity", "")).lower()
    sev_rank = {"high": 3, "medium": 2, "low": 1}.get(severity, 0)
    duration = float(issue.get("end_sec", 0.0)) - float(issue.get("start_sec", 0.0))
    return (sev_rank, duration)


def segment_for_issue(
    issue: dict[str, object],
    segments: list[dict[str, object]],
) -> dict[str, object] | None:
    start = float(issue.get("start_sec", 0.0))
    end = float(issue.get("end_sec", start))
    best = None
    best_overlap = -1.0
    for seg in segments:
        overlap = interval_overlap(start, end, float(seg["start_sec"]), float(seg["end_sec"]))
        if overlap > best_overlap:
            best_overlap = overlap
            best = seg
    return best


def rows_for_window(rows: list[dict[str, object]], start: float, end: float) -> list[dict[str, object]]:
    picked: list[dict[str, object]] = []
    for row in rows:
        t = float(row["time_sec"])
        if start - 0.2 <= t <= end + 0.2:
            picked.append(row)
    return picked


def keep_rows(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    return [row for row in rows if is_keep_action(str(row.get("action", ""))) and row.get("bbox_norm")]


def support_rows(rows: list[dict[str, object]], start: float, end: float) -> list[dict[str, object]]:
    return keep_rows(rows_for_window(rows, start, end))


def cluster_rows(rows: list[dict[str, object]], max_gap_sec: float = 0.45) -> list[list[dict[str, object]]]:
    if not rows:
        return []
    ordered = sorted(rows, key=lambda row: float(row["time_sec"]))
    clusters: list[list[dict[str, object]]] = [[ordered[0]]]
    for row in ordered[1:]:
        prev = clusters[-1][-1]
        if float(row["time_sec"]) - float(prev["time_sec"]) <= max_gap_sec:
            clusters[-1].append(row)
        else:
            clusters.append([row])
    return clusters


def safe_bbox_from_rows(rows: list[dict[str, object]], segment: dict[str, object] | None) -> dict[str, float] | None:
    kept = keep_rows(rows)
    if not kept:
        return None
    xs = [float(row["bbox_norm"]["x"]) for row in kept]
    ys = [float(row["bbox_norm"]["y"]) for row in kept]
    x2s = [float(row["bbox_norm"]["x"]) + float(row["bbox_norm"]["w"]) for row in kept]
    y2s = [float(row["bbox_norm"]["y"]) + float(row["bbox_norm"]["h"]) for row in kept]
    x = min(xs)
    y = min(ys)
    x2 = max(x2s)
    y2 = max(y2s)

    subtitle_pollution = str((segment or {}).get("source_subtitle_pollution", "")).lower()
    character_pollution = str((segment or {}).get("character_pollution", "")).lower()
    bottom_cap = 0.60
    if subtitle_pollution == "heavy" or character_pollution == "heavy":
        bottom_cap = 0.54
    elif subtitle_pollution == "medium" or character_pollution == "medium":
        bottom_cap = 0.57
    y2 = min(y2, bottom_cap)
    bbox = clamp_bbox({"x": x, "y": y, "w": x2 - x, "h": y2 - y})
    if bbox_is_fragment(bbox):
        return None
    return bbox


def nearby_safe_bbox(
    rows: list[dict[str, object]],
    center_start: float,
    center_end: float,
    segment: dict[str, object] | None,
) -> dict[str, float] | None:
    for radius in (0.8, 1.5, 3.0, 6.0):
        probe = rows_for_window(rows, center_start - radius, center_end + radius)
        bbox = safe_bbox_from_rows(probe, segment)
        if bbox:
            return bbox
    return None


def edge_trimmed_bbox(
    bbox: dict[str, float] | None,
    issue_type: str,
    details: str,
    severity: str,
) -> dict[str, float] | None:
    if not bbox:
        return None
    x = float(bbox["x"])
    y = float(bbox["y"])
    x2 = x + float(bbox["w"])
    y2 = y + float(bbox["h"])
    details_l = details.lower()
    trim = 0.02 if severity == "low" else 0.03 if severity == "medium" else 0.04

    if issue_type == "source_subtitle_leak":
        y2 -= max(trim, 0.07)
    elif issue_type == "character_leak":
        y2 -= max(trim, 0.05)
    elif issue_type == "background_leak":
        touched = False
        if "left" in details_l:
            x += trim
            touched = True
        if "right" in details_l:
            x2 -= trim
            touched = True
        if "top" in details_l:
            y += trim
            touched = True
        if "bottom" in details_l:
            y2 -= trim
            touched = True
        if not touched:
            x += trim * 0.7
            x2 -= trim * 0.7
            y += trim * 0.5
            y2 -= trim * 0.7

    trimmed = clamp_bbox({"x": x, "y": y, "w": x2 - x, "h": y2 - y})
    if bbox_is_fragment(trimmed):
        return None
    return trimmed


def build_override(
    issue: dict[str, object],
    rows: list[dict[str, object]],
    segments: list[dict[str, object]],
    padding_sec: float,
) -> list[dict[str, object]]:
    issue_type = str(issue.get("type", "")).strip()
    severity = str(issue.get("severity", "medium")).lower()
    details = str(issue.get("details", ""))
    start = max(0.0, float(issue.get("start_sec", 0.0)) - padding_sec)
    end = max(start, float(issue.get("end_sec", start)) + padding_sec)
    segment = segment_for_issue(issue, segments)
    segment_present = bool((segment or {}).get("material_present", False))
    overlap_rows = rows_for_window(rows, start, end)
    safe_bbox = safe_bbox_from_rows(overlap_rows, segment)
    if not safe_bbox and segment:
        seg_rows = rows_for_window(rows, float(segment["start_sec"]), float(segment["end_sec"]))
        safe_bbox = safe_bbox_from_rows(seg_rows, segment)
    direct_support = support_rows(rows, start, end)

    recovery_issue = issue_type in {
        "over_crop",
        "material_missing",
        "wrong_full_green",
        "material_unreadable",
        "layout_jump",
    }
    if issue_type == "material_missing" and not segment_present:
        if not direct_support:
            return []
        support_times = [float(row["time_sec"]) for row in direct_support]
        start = max(start, min(support_times) - 0.12)
        end = min(end, max(support_times) + 0.12)
    elif issue_type == "material_missing" and direct_support:
        clustered = cluster_rows(direct_support)
        if len(clustered) > 1:
            overrides: list[dict[str, object]] = []
            for cluster in clustered:
                cluster_times = [float(row["time_sec"]) for row in cluster]
                cluster_start = max(start, min(cluster_times) - 0.12)
                cluster_end = min(end, max(cluster_times) + 0.12)
                cluster_bbox = safe_bbox_from_rows(cluster, segment) or nearby_safe_bbox(
                    rows, cluster_start, cluster_end, segment
                )
                if not cluster_bbox:
                    continue
                overrides.append(
                    {
                        "start_sec": round(cluster_start, 3),
                        "end_sec": round(cluster_end, 3),
                        "action": "keep_bbox_raw",
                        "bbox_norm": cluster_bbox,
                        "notes": f"director fix split: {issue_type}",
                    }
                )
            return overrides
    if recovery_issue and not safe_bbox:
        safe_bbox = nearby_safe_bbox(rows, start, end, segment)

    if recovery_issue:
        if safe_bbox:
            return [
                {
                    "start_sec": round(start, 3),
                    "end_sec": round(end, 3),
                    "action": "keep_bbox_raw",
                    "bbox_norm": safe_bbox,
                    "notes": f"director fix: {issue_type}",
                }
            ]
        return [
            {
                "start_sec": round(start, 3),
                "end_sec": round(end, 3),
                "action": "full_green",
                "notes": f"director fix fallback: {issue_type}",
            }
        ]

    if not segment_present:
        return [
            {
                "start_sec": round(start, 3),
                "end_sec": round(end, 3),
                "action": "full_green",
                "notes": f"director fix: {issue_type}",
            }
        ]

    if issue_type in {"source_subtitle_leak", "character_leak", "background_leak"}:
        leak_fix = edge_trimmed_bbox(safe_bbox, issue_type, details, severity)
        if not leak_fix:
            return [
                {
                    "start_sec": round(start, 3),
                    "end_sec": round(end, 3),
                    "action": "full_green",
                    "notes": f"director fix: {issue_type}",
                }
            ]
        return [
            {
                "start_sec": round(start, 3),
                "end_sec": round(end, 3),
                "action": "keep_bbox_raw",
                "bbox_norm": leak_fix,
                "notes": f"director fix: {issue_type}",
            }
        ]

    return []


def merge_overrides(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    if not rows:
        return []
    rows = sorted(rows, key=lambda row: (float(row["start_sec"]), float(row["end_sec"])))
    merged = [rows[0]]
    for row in rows[1:]:
        prev = merged[-1]
        touching = float(row["start_sec"]) <= float(prev["end_sec"]) + 0.05
        same_action = str(prev["action"]) == str(row["action"])
        same_bbox = prev.get("bbox_norm") == row.get("bbox_norm")
        if touching and same_action and same_bbox:
            prev["end_sec"] = round(max(float(prev["end_sec"]), float(row["end_sec"])), 3)
            continue
        merged.append(row)
    return merged


def main() -> int:
    args = parse_args()
    review = load_json(Path(args.review))
    plan = load_json(Path(args.plan))
    rows = sorted(plan.get("frames", []), key=lambda row: float(row["time_sec"]))
    video_context = load_json(Path(args.video_context)) if args.video_context else {}
    segments = video_context.get("segments", []) if isinstance(video_context, dict) else []

    issues = [issue for issue in review.get("issues", []) if isinstance(issue, dict)]
    issues = sorted(issues, key=issue_rank, reverse=True)[: max(1, args.issue_limit)]
    overrides: list[dict[str, object]] = []
    for issue in issues:
        overrides.extend(build_override(issue, rows, segments, args.padding_sec))

    payload = {
        "overrides": merge_overrides(overrides),
        "director_issues": issues,
    }
    Path(args.output).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(args.output)
    print(len(payload["overrides"]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
