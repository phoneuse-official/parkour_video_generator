#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import os
import subprocess
import tempfile
from pathlib import Path

import cv2
import numpy as np

from material_window_refiner import resolve_material_window
from plan_action_utils import action_uses_refiner, bbox_for_action, is_keep_action, merged_keep_action
from videocoding2_plan import (
    derive_exclude_zones_norm,
    normalize_plan_row_videocoding2,
)

GREEN = (0, 255, 0)
ANCHOR_TIME_EPS = 1e-3
YELLOW_LOWER = np.array([14, 110, 120], dtype=np.uint8)
YELLOW_UPPER = np.array([48, 255, 255], dtype=np.uint8)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--overrides")
    parser.add_argument("--output", required=True)
    return parser.parse_args()


def mux_audio(source_video: str, silent_video: str, output_video: str) -> None:
    if not source_has_audio(source_video):
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                silent_video,
                "-c:v",
                "copy",
                output_video,
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            silent_video,
            "-i",
            source_video,
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-shortest",
            output_video,
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def source_has_audio(source_video: str) -> bool:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=index",
            "-of",
            "csv=p=0",
            source_video,
        ],
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        return False
    return bool(result.stdout.strip())


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def is_anchor_time(t: float, row_time: float) -> bool:
    return abs(float(t) - float(row_time)) <= ANCHOR_TIME_EPS


def interpolate_bbox(a: dict[str, float], b: dict[str, float], ratio: float) -> dict[str, float]:
    return {
        "x": lerp(a["x"], b["x"], ratio),
        "y": lerp(a["y"], b["y"], ratio),
        "w": lerp(a["w"], b["w"], ratio),
        "h": lerp(a["h"], b["h"], ratio),
    }


def bbox_area(bbox: dict[str, float]) -> float:
    return max(0.0, float(bbox["w"])) * max(0.0, float(bbox["h"]))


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


def bbox_is_release_blocking_fragment(bbox: dict[str, float] | None) -> bool:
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


def rect_is_release_blocking_fragment(x: int, y: int, w: int, h: int, frame_width: int, frame_height: int) -> bool:
    if w <= 0 or h <= 0 or frame_width <= 0 or frame_height <= 0:
        return True
    return bbox_is_release_blocking_fragment(
        {
            "x": max(0.0, float(x) / float(frame_width)),
            "y": max(0.0, float(y) / float(frame_height)),
            "w": max(0.0, float(w) / float(frame_width)),
            "h": max(0.0, float(h) / float(frame_height)),
        }
    )


def bbox_is_stable_large_keep(bbox: dict[str, float] | None) -> bool:
    if not bbox:
        return False
    width = max(0.0, float(bbox.get("w", 0.0)))
    height = max(0.0, float(bbox.get("h", 0.0)))
    area = width * height
    return area >= 0.16 and width >= 0.5 and height >= 0.18


def rect_is_stable_large_keep(x: int, y: int, w: int, h: int, frame_width: int, frame_height: int) -> bool:
    if w <= 0 or h <= 0 or frame_width <= 0 or frame_height <= 0:
        return False
    return bbox_is_stable_large_keep(
        {
            "x": max(0.0, float(x) / float(frame_width)),
            "y": max(0.0, float(y) / float(frame_height)),
            "w": max(0.0, float(w) / float(frame_width)),
            "h": max(0.0, float(h) / float(frame_height)),
        }
    )


def rect_iou_pixels(a: tuple[int, int, int, int] | None, b: tuple[int, int, int, int] | None) -> float:
    if not a or not b:
        return 0.0
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ax2 = ax + aw
    ay2 = ay + ah
    bx2 = bx + bw
    by2 = by + bh
    ix1 = max(ax, bx)
    iy1 = max(ay, by)
    ix2 = min(ax2, bx2)
    iy2 = min(ay2, by2)
    iw = max(0, ix2 - ix1)
    ih = max(0, iy2 - iy1)
    inter = iw * ih
    union = aw * ah + bw * bh - inter
    if union <= 0:
        return 0.0
    return float(inter) / float(union)


def rect_center_shift_pixels(a: tuple[int, int, int, int] | None, b: tuple[int, int, int, int] | None) -> float:
    if not a or not b:
        return 0.0
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    acx = ax + aw / 2.0
    acy = ay + ah / 2.0
    bcx = bx + bw / 2.0
    bcy = by + bh / 2.0
    return max(abs(acx - bcx), abs(acy - bcy))


def clamp_rect(rect: tuple[int, int, int, int], frame_width: int, frame_height: int) -> tuple[int, int, int, int]:
    x, y, w, h = rect
    x = max(0, min(frame_width - 1, int(round(x))))
    y = max(0, min(frame_height - 1, int(round(y))))
    w = max(1, min(frame_width - x, int(round(w))))
    h = max(1, min(frame_height - y, int(round(h))))
    return x, y, w, h


def blend_rect(a: tuple[int, int, int, int], b: tuple[int, int, int, int], weight_a: float = 0.72) -> tuple[int, int, int, int]:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    weight_b = 1.0 - weight_a
    x = ax * weight_a + bx * weight_b
    y = ay * weight_a + by * weight_b
    w = aw * weight_a + bw * weight_b
    h = ah * weight_a + bh * weight_b
    return int(round(x)), int(round(y)), int(round(w)), int(round(h))


def clamp_rect_to_plan_trust(
    rect: tuple[int, int, int, int],
    plan_rect: tuple[int, int, int, int] | None,
    frame_width: int,
    frame_height: int,
) -> tuple[int, int, int, int]:
    rect = clamp_rect(rect, frame_width, frame_height)
    if not plan_rect:
        return rect
    px, py, pw, ph = clamp_rect(plan_rect, frame_width, frame_height)
    rx, ry, rw, rh = rect
    plan_right = px + pw
    plan_bottom = py + ph
    rect_right = rx + rw
    rect_bottom = ry + rh
    top_window = (py / float(max(1, frame_height))) <= 0.18 and (pw / float(max(1, frame_width))) >= 0.72
    pad_x = max(2, int(round(frame_width * 0.004)))
    pad_y = max(2, int(round(frame_height * 0.004)))
    left_limit = int(round(pw * (0.04 if top_window else 0.08)))
    right_limit = int(round(pw * (0.04 if top_window else 0.08)))
    top_limit = int(round(ph * (0.05 if top_window else 0.08)))
    bottom_limit = int(round(ph * (0.14 if top_window else 0.12)))

    rx = max(px - pad_x, min(rx, px + left_limit))
    ry = max(py - pad_y, min(ry, py + top_limit))
    rect_right = min(plan_right + pad_x, max(rect_right, plan_right - right_limit))
    rect_bottom = min(plan_bottom + pad_y, max(rect_bottom, plan_bottom - bottom_limit))
    rw = max(1, rect_right - rx)
    rh = max(1, rect_bottom - ry)
    return clamp_rect((rx, ry, rw, rh), frame_width, frame_height)


def stabilize_keep_rect(
    rect: tuple[int, int, int, int],
    plan_rect: tuple[int, int, int, int] | None,
    trust_rect: tuple[int, int, int, int] | None,
    prev_rect: tuple[int, int, int, int] | None,
    prev_plan_rect: tuple[int, int, int, int] | None,
    frame_width: int,
    frame_height: int,
) -> tuple[int, int, int, int]:
    current = clamp_rect_to_plan_trust(rect, trust_rect or plan_rect, frame_width, frame_height)
    if not prev_rect or not prev_plan_rect:
        return current
    if not rect_is_stable_large_keep(*current, frame_width, frame_height):
        return current
    if not rect_is_stable_large_keep(*prev_rect, frame_width, frame_height):
        return current
    if rect_iou_pixels(plan_rect, prev_plan_rect) < 0.55 and rect_center_shift_pixels(plan_rect, prev_plan_rect) > max(14.0, frame_width * 0.035):
        return current
    if rect_iou_pixels(current, prev_rect) < 0.35 and rect_center_shift_pixels(current, prev_rect) > max(16.0, frame_width * 0.04):
        return current
    blended = blend_rect(current, prev_rect, weight_a=0.72)
    return clamp_rect_to_plan_trust(blended, trust_rect or plan_rect, frame_width, frame_height)


def _similarity_to_outside(inside: np.ndarray, outside: np.ndarray) -> float:
    if inside.size == 0 or outside.size == 0:
        return 0.0
    size = (32, 32)
    a = cv2.resize(inside, size, interpolation=cv2.INTER_AREA).astype(np.float32)
    b = cv2.resize(outside, size, interpolation=cv2.INTER_AREA).astype(np.float32)
    color_delta = float(np.mean(np.abs(a - b)))
    ag = cv2.cvtColor(a.astype(np.uint8), cv2.COLOR_BGR2GRAY)
    bg = cv2.cvtColor(b.astype(np.uint8), cv2.COLOR_BGR2GRAY)
    a_var = float(ag.astype(np.float32).var())
    b_var = float(bg.astype(np.float32).var())
    var_ratio = min(a_var, b_var) / max(a_var, b_var) if max(a_var, b_var) > 1 else 1.0
    if color_delta < 35 and var_ratio > 0.3:
        return 1.0
    if color_delta < 50 and var_ratio > 0.5:
        return 0.8
    return 0.0


def _is_ui_block(block: np.ndarray) -> bool:
    if block.size == 0:
        return False
    gray = cv2.cvtColor(block, cv2.COLOR_BGR2GRAY)
    dark = float((gray < 40).mean())
    bright = float((gray > 215).mean())
    return dark > 0.5 or bright > 0.4


def _has_strong_ui_signal(frame: np.ndarray, x: int, y: int, w: int, h: int) -> bool:
    crop = frame[y : y + h, x : x + w]
    if crop.size == 0:
        return False
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    dark = float((gray < 40).mean())
    bright = float((gray > 215).mean())
    if dark >= 0.60 or bright >= 0.50:
        return True
    if dark >= 0.30 or bright >= 0.25:
        edges = cv2.Canny(gray, 50, 150)
        lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=40, minLineLength=max(12, w // 5), maxLineGap=10)
        if lines is not None and len(lines) >= 3:
            return True
    return False


def _has_material_signal(
    frame: np.ndarray,
    x: int,
    y: int,
    w: int,
    h: int,
    layout_type: str = "unknown",
) -> bool:
    if _has_strong_ui_signal(frame, x, y, w, h):
        return True
    crop = frame[y : y + h, x : x + w]
    if crop.size == 0:
        return False
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(gray, 50, 150)
    edge_density = float((edges > 0).mean())
    sat = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)[:, :, 1]
    sat_ratio = float((sat > 80).mean())
    std = float(gray.std())
    lines = cv2.HoughLinesP(
        edges,
        1,
        np.pi / 180,
        threshold=40,
        minLineLength=max(12, w // 5),
        maxLineGap=10,
    )
    line_count = 0 if lines is None else len(lines)
    if layout_type == "top_window":
        if edge_density >= 0.022 and (line_count >= 2 or sat_ratio >= 0.25 or std >= 40.0):
            return True
        if edge_density >= 0.03:
            return True
        return False
    return edge_density >= 0.024 and (line_count >= 2 or std >= 42.0)


def _replace_background_edges(
    out: np.ndarray,
    original_frame: np.ndarray,
    fill_frame: np.ndarray,
    x: int,
    y: int,
    w: int,
    h: int,
    block_size: int = 8,
    max_blocks: int = 4,
) -> np.ndarray:
    fh, fw = out.shape[:2]

    def replace_block(x0: int, y0: int, x1: int, y1: int) -> None:
        out[y0:y1, x0:x1] = fill_frame[y0:y1, x0:x1]

    for i in range(max_blocks):
        bx = x + i * block_size
        if bx + block_size > x + w // 3:
            break
        inside = original_frame[y : y + h, bx : bx + block_size]
        ox = max(0, bx - block_size)
        outside = original_frame[y : y + h, ox : ox + block_size]
        if _is_ui_block(inside):
            break
        if _similarity_to_outside(inside, outside) >= 0.8:
            replace_block(bx, y, bx + block_size, y + h)
        else:
            break

    for i in range(max_blocks):
        bx = x + w - (i + 1) * block_size
        if bx < x + w * 2 // 3:
            break
        inside = original_frame[y : y + h, bx : bx + block_size]
        ox = min(fw - block_size, bx + block_size)
        outside = original_frame[y : y + h, ox : ox + block_size]
        if _is_ui_block(inside):
            break
        if _similarity_to_outside(inside, outside) >= 0.8:
            replace_block(bx, y, bx + block_size, y + h)
        else:
            break

    for i in range(max_blocks):
        by = y + i * block_size
        if by + block_size > y + h // 3:
            break
        inside = original_frame[by : by + block_size, x : x + w]
        oy = max(0, by - block_size)
        outside = original_frame[oy : oy + block_size, x : x + w]
        if _is_ui_block(inside):
            break
        if _similarity_to_outside(inside, outside) >= 0.8:
            replace_block(x, by, x + w, by + block_size)
        else:
            break

    for i in range(max_blocks):
        by = y + h - (i + 1) * block_size
        if by < y + h * 2 // 3:
            break
        inside = original_frame[by : by + block_size, x : x + w]
        oy = min(fh - block_size, by + block_size)
        outside = original_frame[oy : oy + block_size, x : x + w]
        if _is_ui_block(inside):
            break
        if _similarity_to_outside(inside, outside) >= 0.8:
            replace_block(x, by, x + w, by + block_size)
        else:
            break
    return out


def should_interpolate_bbox(a: dict[str, float], b: dict[str, float]) -> bool:
    area_a = bbox_area(a)
    area_b = bbox_area(b)
    if area_a <= 0.0 or area_b <= 0.0:
        return False
    area_ratio = min(area_a, area_b) / max(area_a, area_b)
    iou = bbox_iou(a, b)
    center_ax = float(a["x"]) + float(a["w"]) / 2.0
    center_ay = float(a["y"]) + float(a["h"]) / 2.0
    center_bx = float(b["x"]) + float(b["w"]) / 2.0
    center_by = float(b["y"]) + float(b["h"]) / 2.0
    center_shift = max(abs(center_ax - center_bx), abs(center_ay - center_by))
    return area_ratio >= 0.72 and iou >= 0.52 and center_shift <= 0.08


def normalize_keep_row(row: dict[str, object]) -> dict[str, object]:
    return normalize_plan_row_videocoding2(row)


def build_state_from_row(row: dict[str, object], source: str) -> dict[str, object]:
    normalized = normalize_keep_row(row)
    return {
        "action": str(normalized.get("action") or "full_green"),
        "outer_bbox_norm": normalized.get("outer_bbox_norm") or normalized.get("bbox_norm"),
        "content_bbox_norm": normalized.get("content_bbox_norm") or normalized.get("bbox_norm"),
        "exclude_zones_norm": normalized.get("exclude_zones_norm") if isinstance(normalized.get("exclude_zones_norm"), list) else [],
        "layout_type": str(normalized.get("layout_type") or "unknown"),
        "transition_risk": str(normalized.get("transition_risk") or "unknown"),
        "source": source,
    }


def interpolate_optional_bbox(
    left: dict[str, object],
    right: dict[str, object],
    ratio: float,
    key: str,
) -> dict[str, float] | None:
    left_bbox = left.get(key) or left.get("bbox_norm")
    right_bbox = right.get(key) or right.get("bbox_norm")
    if not isinstance(left_bbox, dict) or not isinstance(right_bbox, dict):
        return None
    return interpolate_bbox(left_bbox, right_bbox, ratio)


def build_interpolated_state(
    left: dict[str, object],
    right: dict[str, object],
    ratio: float,
    source: str,
) -> dict[str, object]:
    left_state = normalize_keep_row(left)
    right_state = normalize_keep_row(right)
    action = merged_keep_action(str(left_state.get("action")), str(right_state.get("action")))
    outer_bbox_norm = interpolate_optional_bbox(left_state, right_state, ratio, "outer_bbox_norm")
    content_bbox_norm = interpolate_optional_bbox(left_state, right_state, ratio, "content_bbox_norm") or outer_bbox_norm
    layout_type = (
        str(left_state.get("layout_type"))
        if str(left_state.get("layout_type")) == str(right_state.get("layout_type"))
        else "mixed_panel"
    )
    transition_risk = "high" if source == "keep_interpolated" else "medium"
    exclude_zones_norm = derive_exclude_zones_norm(
        outer_bbox_norm,
        content_bbox_norm,
        layout_type,
        "",
    )
    return {
        "action": action,
        "outer_bbox_norm": outer_bbox_norm,
        "content_bbox_norm": content_bbox_norm,
        "exclude_zones_norm": exclude_zones_norm,
        "layout_type": layout_type,
        "transition_risk": transition_risk,
        "source": source,
    }


def apply_exclude_zones(
    out: np.ndarray,
    fill_frame: np.ndarray,
    zones: list[dict[str, float]],
    accepted_rect: tuple[int, int, int, int],
    frame_width: int,
    frame_height: int,
) -> np.ndarray:
    if not zones:
        return out
    ax, ay, aw, ah = accepted_rect
    right_limit = ax + aw
    bottom_limit = ay + ah
    for zone in zones:
        if not isinstance(zone, dict):
            continue
        zx = int(round(float(zone["x"]) * frame_width))
        zy = int(round(float(zone["y"]) * frame_height))
        zw = int(round(float(zone["w"]) * frame_width))
        zh = int(round(float(zone["h"]) * frame_height))
        zx, zy, zw, zh = clamp_rect((zx, zy, zw, zh), frame_width, frame_height)
        x0 = max(ax, zx)
        y0 = max(ay, zy)
        x1 = min(right_limit, zx + zw)
        y1 = min(bottom_limit, zy + zh)
        if x1 <= x0 or y1 <= y0:
            continue
        out[y0:y1, x0:x1] = fill_frame[y0:y1, x0:x1]
    return out


def resolve_override(
    rows: list[dict[str, object]],
    t: float,
) -> tuple[dict[str, object], bool] | None:
    matched: tuple[dict[str, object], bool] | None = None
    for row in rows:
        start = float(row["start_sec"])
        end = float(row["end_sec"])
        if start <= t <= end:
            action = str(row["action"])
            refine = action_uses_refiner(action)
            if is_keep_action(action):
                row = {
                    **row,
                    "action": "keep_bbox",
                    "bbox_norm": row.get("bbox_norm"),
                }
            matched = (build_state_from_row(row, "override"), refine)
    return matched


def resolve_action(rows: list[dict[str, object]], t: float) -> dict[str, object]:
    if not rows:
        return {
            "action": "full_green",
            "outer_bbox_norm": None,
            "content_bbox_norm": None,
            "exclude_zones_norm": [],
            "layout_type": "no_material",
            "transition_risk": "high",
            "source": "empty",
        }
    for row in rows:
        if is_anchor_time(t, float(row["time_sec"])):
            return build_state_from_row(row, "anchor")
    if len(rows) == 1:
        row = rows[0]
        return build_state_from_row(row, "single")

    if t <= float(rows[0]["time_sec"]):
        row = rows[0]
        return build_state_from_row(row, "anchor")
    if t >= float(rows[-1]["time_sec"]):
        row = rows[-1]
        return build_state_from_row(row, "anchor")

    for idx in range(len(rows) - 1):
        left = rows[idx]
        right = rows[idx + 1]
        t0 = float(left["time_sec"])
        t1 = float(right["time_sec"])
        if not (t0 <= t <= t1):
            continue
        mid = (t0 + t1) / 2.0
        left_action = str(left["action"])
        right_action = str(right["action"])
        left_bbox = left.get("bbox_norm")
        right_bbox = right.get("bbox_norm")

        if is_keep_action(left_action) and is_keep_action(right_action) and left_bbox and right_bbox:
            if not should_interpolate_bbox(left_bbox, right_bbox):
                if t <= mid:
                    return build_state_from_row({**left, "action": merged_keep_action(left_action)}, "keep_hold_left")
                return build_state_from_row({**right, "action": merged_keep_action(right_action)}, "keep_hold_right")
            ratio = 0.0 if t1 == t0 else (t - t0) / (t1 - t0)
            return build_interpolated_state(left, right, ratio, "keep_interpolated")

        if left_action == right_action:
            return build_state_from_row({**left, "action": left_action, "bbox_norm": bbox_for_action(left_action, left_bbox)}, "same_action")

        if t <= mid:
            return build_state_from_row({**left, "action": left_action, "bbox_norm": bbox_for_action(left_action, left_bbox)}, "left_choice")
        return build_state_from_row({**right, "action": right_action, "bbox_norm": bbox_for_action(right_action, right_bbox)}, "right_choice")

    row = rows[-1]
    return build_state_from_row(row, "fallback")


def main() -> int:
    args = parse_args()
    plan = json.loads(Path(args.plan).read_text(encoding="utf-8"))
    rows = sorted(plan.get("frames", []), key=lambda item: float(item["time_sec"]))
    override_rows: list[dict[str, object]] = []
    if args.overrides:
        override_payload = json.loads(Path(args.overrides).read_text(encoding="utf-8"))
        override_rows = sorted(override_payload.get("overrides", []), key=lambda item: float(item["start_sec"]))

    cap = cv2.VideoCapture(args.original)
    if not cap.isOpened():
        raise RuntimeError(f"Failed to open {args.original}")

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))

    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    fd, temp_video = tempfile.mkstemp(suffix=".mp4")
    os.close(fd)
    writer = cv2.VideoWriter(temp_video, cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
    if not writer.isOpened():
        raise RuntimeError("Failed to create output writer")

    green_frame = np.full((height, width, 3), GREEN, dtype=np.uint8)
    frame_index = 0
    reject_streak = 0
    prev_keep_rect: tuple[int, int, int, int] | None = None
    prev_keep_plan_rect: tuple[int, int, int, int] | None = None
    while True:
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        t = frame_index / fps
        override = resolve_override(override_rows, t)
        if override is not None:
            state, use_refiner = override
        else:
            state = resolve_action(rows, t)
            action = str(state.get("action") or "full_green")
            use_refiner = action_uses_refiner(action)
        action = str(state.get("action") or "full_green")
        outer_bbox = state.get("outer_bbox_norm")
        content_bbox = state.get("content_bbox_norm") or outer_bbox
        layout_type = str(state.get("layout_type") or "unknown")
        exclude_zones = state.get("exclude_zones_norm") if isinstance(state.get("exclude_zones_norm"), list) else []
        action_source = str(state.get("source") or "unknown")
        out = green_frame.copy()
        accepted = False
        accepted_rect: tuple[int, int, int, int] | None = None
        plan_rect: tuple[int, int, int, int] | None = None
        trust_rect: tuple[int, int, int, int] | None = None
        content_rect: tuple[int, int, int, int] | None = None
        if is_keep_action(action) and outer_bbox is not None and not bbox_is_release_blocking_fragment(outer_bbox):
            px = int(round(float(outer_bbox["x"]) * width))
            py = int(round(float(outer_bbox["y"]) * height))
            pw = int(round(float(outer_bbox["w"]) * width))
            ph = int(round(float(outer_bbox["h"]) * height))
            plan_rect = clamp_rect((px, py, pw, ph), width, height)
            tx = int(round(float(outer_bbox["x"]) * width))
            ty = int(round(float(outer_bbox["y"]) * height))
            tw = int(round(float(outer_bbox["w"]) * width))
            th = int(round(float(outer_bbox["h"]) * height))
            trust_rect = clamp_rect((tx, ty, tw, th), width, height)
            cx = int(round(float(content_bbox["x"]) * width))
            cy = int(round(float(content_bbox["y"]) * height))
            cw = int(round(float(content_bbox["w"]) * width))
            ch = int(round(float(content_bbox["h"]) * height))
            content_rect = clamp_rect((cx, cy, cw, ch), width, height)
            if use_refiner:
                resolved = resolve_material_window(frame, outer_bbox, layout_hint=layout_type)
                if resolved is not None:
                    x, y, w, h = stabilize_keep_rect(
                        resolved,
                        plan_rect,
                        trust_rect,
                        prev_keep_rect,
                        prev_keep_plan_rect,
                        width,
                        height,
                    )
                    if not rect_is_release_blocking_fragment(x, y, w, h, width, height):
                        material_signal = _has_material_signal(frame, x, y, w, h, layout_type)
                        if (
                            action_source == "keep_interpolated"
                            and not material_signal
                            and not rect_is_stable_large_keep(x, y, w, h, width, height)
                        ):
                            accepted = False
                        elif rect_is_stable_large_keep(x, y, w, h, width, height) or material_signal or reject_streak <= 1:
                            out[y : y + h, x : x + w] = frame[y : y + h, x : x + w]
                            out = _replace_background_edges(out, frame, green_frame, x, y, w, h)
                            out = apply_exclude_zones(out, green_frame, exclude_zones, (x, y, w, h), width, height)
                            accepted = True
                            accepted_rect = (x, y, w, h)
            else:
                x, y, w, h = stabilize_keep_rect(
                    plan_rect,
                    plan_rect,
                    trust_rect,
                    prev_keep_rect,
                    prev_keep_plan_rect,
                    width,
                    height,
                )
                if not rect_is_release_blocking_fragment(x, y, w, h, width, height):
                    material_signal = _has_material_signal(frame, x, y, w, h, layout_type)
                    if (
                        action_source == "keep_interpolated"
                        and not material_signal
                        and not rect_is_stable_large_keep(x, y, w, h, width, height)
                    ):
                        accepted = False
                    elif rect_is_stable_large_keep(x, y, w, h, width, height) or material_signal or reject_streak <= 1:
                        out[y : y + h, x : x + w] = frame[y : y + h, x : x + w]
                        out = _replace_background_edges(out, frame, green_frame, x, y, w, h)
                        out = apply_exclude_zones(out, green_frame, exclude_zones, (x, y, w, h), width, height)
                        accepted = True
                        accepted_rect = (x, y, w, h)
        reject_streak = 0 if accepted else (reject_streak + 1)
        if accepted and accepted_rect is not None:
            prev_keep_rect = accepted_rect
            prev_keep_plan_rect = plan_rect
        else:
            prev_keep_rect = None
            prev_keep_plan_rect = None
        writer.write(out)
        frame_index += 1

    cap.release()
    writer.release()
    mux_audio(args.original, temp_video, args.output)
    os.unlink(temp_video)
    print(args.output)
    print(f"frames={frame_index}/{frame_count}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
