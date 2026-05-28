#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2

from material_window_refiner import bbox_to_pixels, is_false_positive_window
from plan_action_utils import is_keep_action
from videocoding2_plan import enrich_rows_videocoding2


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--report")
    parser.add_argument("--min-area", type=float, default=0.045)
    parser.add_argument("--min-width", type=float, default=0.18)
    parser.add_argument("--min-height", type=float, default=0.16)
    parser.add_argument("--fill-gap-sec", type=float, default=0.85)
    parser.add_argument("--neighbor-gap-sec", type=float, default=1.8)
    parser.add_argument("--low-confidence", type=float, default=0.72)
    return parser.parse_args()


def read_frame_at(cap: cv2.VideoCapture, time_sec: float) -> cv2.typing.MatLike:
    cap.set(cv2.CAP_PROP_POS_MSEC, time_sec * 1000.0)
    ok, frame = cap.read()
    if not ok or frame is None:
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        if total_frames > 0:
            cap.set(cv2.CAP_PROP_POS_FRAMES, total_frames - 1)
            ok, frame = cap.read()
        if not ok or frame is None:
            raise RuntimeError(f"Failed to read frame at {time_sec:.3f}s")
    return frame


def clamp_bbox(bbox: dict[str, float] | None) -> dict[str, float] | None:
    if bbox is None:
        return None
    x = max(0.0, min(1.0, float(bbox["x"])))
    y = max(0.0, min(1.0, float(bbox["y"])))
    w = max(0.0, min(1.0 - x, float(bbox["w"])))
    h = max(0.0, min(1.0 - y, float(bbox["h"])))
    return {"x": round(x, 6), "y": round(y, 6), "w": round(w, 6), "h": round(h, 6)}


def bbox_area(bbox: dict[str, float]) -> float:
    return max(0.0, float(bbox["w"])) * max(0.0, float(bbox["h"]))


def bbox_center(bbox: dict[str, float]) -> tuple[float, float]:
    return float(bbox["x"]) + float(bbox["w"]) / 2.0, float(bbox["y"]) + float(bbox["h"]) / 2.0


def bbox_iou(a: dict[str, float], b: dict[str, float]) -> float:
    ax1 = float(a["x"])
    ay1 = float(a["y"])
    ax2 = ax1 + float(a["w"])
    ay2 = ay1 + float(a["h"])
    bx1 = float(b["x"])
    by1 = float(b["y"])
    bx2 = bx1 + float(b["w"])
    by2 = by1 + float(b["h"])
    ix1 = max(ax1, bx1)
    iy1 = max(ay1, by1)
    ix2 = min(ax2, bx2)
    iy2 = min(ay2, by2)
    iw = max(0.0, ix2 - ix1)
    ih = max(0.0, iy2 - iy1)
    inter = iw * ih
    union = bbox_area(a) + bbox_area(b) - inter
    if union <= 0.0:
        return 0.0
    return inter / union


def area_ratio(a: dict[str, float], b: dict[str, float]) -> float:
    area_a = bbox_area(a)
    area_b = bbox_area(b)
    if area_a <= 0.0 or area_b <= 0.0:
        return 0.0
    return min(area_a, area_b) / max(area_a, area_b)


def center_shift(a: dict[str, float], b: dict[str, float]) -> float:
    ax, ay = bbox_center(a)
    bx, by = bbox_center(b)
    return max(abs(ax - bx), abs(ay - by))


def similar_bbox(a: dict[str, float], b: dict[str, float], relaxed: bool = False) -> bool:
    min_iou = 0.18 if relaxed else 0.32
    min_area_ratio = 0.28 if relaxed else 0.44
    max_center_shift = 0.16 if relaxed else 0.11
    return bbox_iou(a, b) >= min_iou and area_ratio(a, b) >= min_area_ratio and center_shift(a, b) <= max_center_shift


def interpolate_bbox(a: dict[str, float], b: dict[str, float], ratio: float) -> dict[str, float]:
    return {
        "x": round(float(a["x"]) + (float(b["x"]) - float(a["x"])) * ratio, 6),
        "y": round(float(a["y"]) + (float(b["y"]) - float(a["y"])) * ratio, 6),
        "w": round(float(a["w"]) + (float(b["w"]) - float(a["w"])) * ratio, 6),
        "h": round(float(a["h"]) + (float(b["h"]) - float(a["h"])) * ratio, 6),
    }


def union_bbox(boxes: list[dict[str, float]]) -> dict[str, float]:
    x1 = min(float(box["x"]) for box in boxes)
    y1 = min(float(box["y"]) for box in boxes)
    x2 = max(float(box["x"]) + float(box["w"]) for box in boxes)
    y2 = max(float(box["y"]) + float(box["h"]) for box in boxes)
    return clamp_bbox({"x": x1, "y": y1, "w": x2 - x1, "h": y2 - y1}) or boxes[0]


def pad_bbox(bbox: dict[str, float], pad_x: float = 0.018, pad_y: float = 0.022) -> dict[str, float]:
    return clamp_bbox(
        {
            "x": float(bbox["x"]) - pad_x,
            "y": float(bbox["y"]) - pad_y,
            "w": float(bbox["w"]) + pad_x * 2.0,
            "h": float(bbox["h"]) + pad_y * 2.0,
        }
    ) or bbox


def ensure_min_bbox(
    bbox: dict[str, float],
    min_width: float,
    min_height: float,
    min_area: float,
) -> dict[str, float]:
    cx, cy = bbox_center(bbox)
    width = max(float(bbox["w"]), min_width)
    height = max(float(bbox["h"]), min_height)
    if width * height < min_area:
        scale = (min_area / max(width * height, 1e-6)) ** 0.5
        width = min(1.0, width * scale)
        height = min(1.0, height * scale)
    x = min(max(0.0, cx - width / 2.0), max(0.0, 1.0 - width))
    y = min(max(0.0, cy - height / 2.0), max(0.0, 1.0 - height))
    return clamp_bbox({"x": x, "y": y, "w": width, "h": height}) or bbox


def keep_indices(rows: list[dict[str, object]], idx: int) -> tuple[int | None, int | None]:
    prev_idx = None
    next_idx = None
    for probe in range(idx - 1, -1, -1):
        if is_keep_action(str(rows[probe].get("action"))):
            prev_idx = probe
            break
    for probe in range(idx + 1, len(rows)):
        if is_keep_action(str(rows[probe].get("action"))):
            next_idx = probe
            break
    return prev_idx, next_idx


def fragment_like(bbox: dict[str, float], min_area: float, min_width: float, min_height: float) -> bool:
    width = float(bbox["w"])
    height = float(bbox["h"])
    area = bbox_area(bbox)
    skinny_vertical = width < max(0.12, min_width * 0.72) and height > min_height * 1.05
    skinny_horizontal = height < max(0.10, min_height * 0.66) and width > min_width * 1.35
    return area < min_area or width < min_width or height < min_height or skinny_vertical or skinny_horizontal


def guardrail_plan(
    original_path: Path,
    payload: dict[str, object],
    min_area: float,
    min_width: float,
    min_height: float,
    fill_gap_sec: float,
    neighbor_gap_sec: float,
    low_confidence: float,
) -> tuple[dict[str, object], dict[str, object]]:
    rows = sorted(payload.get("frames", []), key=lambda item: float(item["time_sec"]))
    cap = cv2.VideoCapture(str(original_path))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open {original_path}")

    diagnostics: list[dict[str, object]] = []
    stats = {
        "tiny_or_fragment_rows": 0,
        "false_positive_rows": 0,
        "filled_short_gaps": 0,
        "expanded_rows": 0,
        "smoothed_jumps": 0,
        "converted_to_full_green": 0,
    }

    for row in rows:
        action = str(row.get("action") or "full_green")
        bbox = clamp_bbox(row.get("bbox_norm"))
        row["bbox_norm"] = bbox
        diag = {"fragment": False, "false_positive": False}
        if is_keep_action(action) and bbox:
            frame = read_frame_at(cap, float(row["time_sec"]))
            x, y, w, h = bbox_to_pixels(bbox, frame.shape[1], frame.shape[0])
            diag["fragment"] = fragment_like(bbox, min_area, min_width, min_height)
            diag["false_positive"] = bool(
                is_false_positive_window(frame, x, y, w, h)
                and (float(row.get("confidence", 1.0) or 0.0) < low_confidence or diag["fragment"])
            )
            if diag["fragment"]:
                stats["tiny_or_fragment_rows"] += 1
            if diag["false_positive"]:
                stats["false_positive_rows"] += 1
        diagnostics.append(diag)

    for idx, row in enumerate(rows):
        if is_keep_action(str(row.get("action"))):
            continue
        prev_idx, next_idx = keep_indices(rows, idx)
        if prev_idx is None or next_idx is None:
            continue
        prev_row = rows[prev_idx]
        next_row = rows[next_idx]
        prev_bbox = prev_row.get("bbox_norm")
        next_bbox = next_row.get("bbox_norm")
        if not prev_bbox or not next_bbox:
            continue
        time_gap = float(next_row["time_sec"]) - float(prev_row["time_sec"])
        if time_gap > fill_gap_sec:
            continue
        if not similar_bbox(prev_bbox, next_bbox, relaxed=True):
            continue
        ratio = 0.0 if time_gap <= 1e-6 else (float(row["time_sec"]) - float(prev_row["time_sec"])) / time_gap
        row["action"] = "keep_bbox_raw"
        row["bbox_norm"] = pad_bbox(interpolate_bbox(prev_bbox, next_bbox, ratio))
        row["notes"] = "guardrail: filled short keep-window gap"
        stats["filled_short_gaps"] += 1

    for idx, row in enumerate(rows):
        action = str(row.get("action") or "full_green")
        if not is_keep_action(action):
            continue
        bbox = row.get("bbox_norm")
        if not bbox:
            row["action"] = "full_green"
            stats["converted_to_full_green"] += 1
            continue
        prev_idx, next_idx = keep_indices(rows, idx)
        prev_row = rows[prev_idx] if prev_idx is not None else None
        next_row = rows[next_idx] if next_idx is not None else None
        prev_bbox = prev_row.get("bbox_norm") if prev_row else None
        next_bbox = next_row.get("bbox_norm") if next_row else None
        prev_gap = abs(float(row["time_sec"]) - float(prev_row["time_sec"])) if prev_row else 999.0
        next_gap = abs(float(next_row["time_sec"]) - float(row["time_sec"])) if next_row else 999.0
        suspicious = bool(diagnostics[idx]["fragment"] or diagnostics[idx]["false_positive"])

        if suspicious and prev_bbox and next_bbox and prev_gap <= neighbor_gap_sec and next_gap <= neighbor_gap_sec and similar_bbox(prev_bbox, next_bbox, relaxed=True):
            blended = union_bbox([prev_bbox, next_bbox, bbox])
            row["action"] = "keep_bbox_raw"
            row["bbox_norm"] = pad_bbox(ensure_min_bbox(blended, min_width, min_height, min_area))
            row["notes"] = "guardrail: expanded suspicious fragment using neighbor anchors"
            stats["expanded_rows"] += 1
            diagnostics[idx]["fragment"] = False
            diagnostics[idx]["false_positive"] = False
            continue

        if suspicious and prev_bbox and prev_gap <= neighbor_gap_sec and similar_bbox(prev_bbox, bbox, relaxed=True):
            row["action"] = "keep_bbox_raw"
            row["bbox_norm"] = pad_bbox(ensure_min_bbox(union_bbox([prev_bbox, bbox]), min_width, min_height, min_area))
            row["notes"] = "guardrail: widened fragment using previous anchor"
            stats["expanded_rows"] += 1
            diagnostics[idx]["fragment"] = False
            diagnostics[idx]["false_positive"] = False
            continue

        if suspicious and next_bbox and next_gap <= neighbor_gap_sec and similar_bbox(next_bbox, bbox, relaxed=True):
            row["action"] = "keep_bbox_raw"
            row["bbox_norm"] = pad_bbox(ensure_min_bbox(union_bbox([next_bbox, bbox]), min_width, min_height, min_area))
            row["notes"] = "guardrail: widened fragment using next anchor"
            stats["expanded_rows"] += 1
            diagnostics[idx]["fragment"] = False
            diagnostics[idx]["false_positive"] = False
            continue

        if diagnostics[idx]["false_positive"] and not prev_bbox and not next_bbox:
            row["action"] = "full_green"
            row["bbox_norm"] = None
            row["notes"] = "guardrail: removed false-positive keep window"
            stats["converted_to_full_green"] += 1

    for idx in range(1, len(rows) - 1):
        row = rows[idx]
        if not is_keep_action(str(row.get("action"))):
            continue
        prev_idx, next_idx = keep_indices(rows, idx)
        if prev_idx is None or next_idx is None:
            continue
        prev_bbox = rows[prev_idx].get("bbox_norm")
        next_bbox = rows[next_idx].get("bbox_norm")
        cur_bbox = row.get("bbox_norm")
        if not prev_bbox or not next_bbox or not cur_bbox:
            continue
        if not similar_bbox(prev_bbox, next_bbox, relaxed=True):
            continue
        if similar_bbox(cur_bbox, prev_bbox, relaxed=True) or similar_bbox(cur_bbox, next_bbox, relaxed=True):
            continue
        t0 = float(rows[prev_idx]["time_sec"])
        t1 = float(rows[next_idx]["time_sec"])
        if t1 - t0 > neighbor_gap_sec:
            continue
        ratio = 0.0 if t1 <= t0 else (float(row["time_sec"]) - t0) / (t1 - t0)
        row["action"] = "keep_bbox_raw"
        row["bbox_norm"] = pad_bbox(interpolate_bbox(prev_bbox, next_bbox, ratio))
        row["notes"] = "guardrail: smoothed isolated bbox jump"
        stats["smoothed_jumps"] += 1

    cap.release()

    payload["videocoding_version"] = "2.0"
    payload["frames"] = enrich_rows_videocoding2(rows)
    payload["guardrail"] = {
        **stats,
        "min_area": min_area,
        "min_width": min_width,
        "min_height": min_height,
        "fill_gap_sec": fill_gap_sec,
        "neighbor_gap_sec": neighbor_gap_sec,
    }
    return payload, payload["guardrail"]


def main() -> int:
    args = parse_args()
    payload = json.loads(Path(args.plan).read_text(encoding="utf-8"))
    guarded_payload, report = guardrail_plan(
        Path(args.original),
        payload,
        args.min_area,
        args.min_width,
        args.min_height,
        args.fill_gap_sec,
        args.neighbor_gap_sec,
        args.low_confidence,
    )
    Path(args.output).write_text(json.dumps(guarded_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    if args.report:
        Path(args.report).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(args.output)
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
