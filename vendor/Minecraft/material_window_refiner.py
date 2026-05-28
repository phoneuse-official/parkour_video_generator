#!/usr/bin/env python3

from __future__ import annotations

import cv2
import numpy as np


EDGE_THRESHOLD = 18.0
MIN_WIDTH_RATIO = 0.22
MIN_HEIGHT_RATIO = 0.12
FALSE_POSITIVE_EDGE_THRESHOLD = 18.0
UI_EDGE_DENSITY_THRESHOLD = 0.018
UI_BRIGHT_RATIO_THRESHOLD = 0.42
UI_DARK_RATIO_THRESHOLD = 0.52

YELLOW_LOWER = np.array([14, 110, 120], dtype=np.uint8)
YELLOW_UPPER = np.array([48, 255, 255], dtype=np.uint8)
SUBTITLE_YELLOW_LOWER = np.array([12, 80, 100], dtype=np.uint8)
SUBTITLE_YELLOW_UPPER = np.array([52, 255, 255], dtype=np.uint8)
SKIN_LOWER = np.array([0, 30, 70], dtype=np.uint8)
SKIN_UPPER = np.array([32, 200, 255], dtype=np.uint8)
PALE_FABRIC_LOWER = np.array([0, 0, 155], dtype=np.uint8)
PALE_FABRIC_UPPER = np.array([180, 70, 255], dtype=np.uint8)

SHRINK_BUDGETS: dict[str, dict[str, float]] = {
    "top_window": {"top": 0.02, "bottom": 0.12, "left": 0.04, "right": 0.04},
    "center_window": {"top": 0.08, "bottom": 0.12, "left": 0.08, "right": 0.08},
    "full_frame": {"top": 0.06, "bottom": 0.10, "left": 0.06, "right": 0.06},
    "mixed_panel": {"top": 0.06, "bottom": 0.10, "left": 0.06, "right": 0.06},
    "unknown": {"top": 0.06, "bottom": 0.10, "left": 0.06, "right": 0.06},
}

BOTTOM_SCAN_ROWS = 40
BOTTOM_CONTAM_YELLOW_THRESH = 0.003
BOTTOM_CONTAM_SIMILARITY_THRESH = 28.0
BOTTOM_CONTAM_MIN_CLEAN_ROWS = 6
BOTTOM_CHARACTER_SCAN_ROWS = 56
BOTTOM_CHARACTER_SKIN_THRESH = 0.022
BOTTOM_CHARACTER_PALE_THRESH = 0.16
BOTTOM_CHARACTER_MIN_CLEAN_ROWS = 5


def bbox_to_pixels(bbox: dict[str, float], width: int, height: int) -> tuple[int, int, int, int]:
    x = int(round(bbox["x"] * width))
    y = int(round(bbox["y"] * height))
    w = int(round(bbox["w"] * width))
    h = int(round(bbox["h"] * height))
    x = max(0, min(width - 1, x))
    y = max(0, min(height - 1, y))
    w = max(1, min(width - x, w))
    h = max(1, min(height - y, h))
    return x, y, w, h


def pixels_to_bbox_norm(x: int, y: int, w: int, h: int, width: int, height: int) -> dict[str, float]:
    return {
        "x": round(x / float(width), 6),
        "y": round(y / float(height), 6),
        "w": round(w / float(width), 6),
        "h": round(h / float(height), 6),
    }


def _strip_score(a: np.ndarray, b: np.ndarray, vertical: bool) -> float:
    if a.size == 0 or b.size == 0:
        return 999.0
    size = (24, 96) if vertical else (96, 24)
    aa = cv2.resize(a, size, interpolation=cv2.INTER_AREA)
    bb = cv2.resize(b, size, interpolation=cv2.INTER_AREA)
    aa = cv2.GaussianBlur(aa, (0, 0), 1.2)
    bb = cv2.GaussianBlur(bb, (0, 0), 1.2)
    color_delta = float(np.mean(np.abs(aa.astype(np.float32) - bb.astype(np.float32))))
    aa_gray = cv2.cvtColor(aa, cv2.COLOR_BGR2GRAY)
    bb_gray = cv2.cvtColor(bb, cv2.COLOR_BGR2GRAY)
    aa_edge = cv2.Canny(aa_gray, 60, 140)
    bb_edge = cv2.Canny(bb_gray, 60, 140)
    edge_delta = float(np.mean(np.abs(aa_edge.astype(np.float32) - bb_edge.astype(np.float32))) / 255.0) * 25.0
    return color_delta + edge_delta


def _crop_ui_signal(crop: np.ndarray) -> bool:
    if crop.size == 0:
        return False
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(gray, 60, 140)
    edge_density = float((edges > 0).mean())
    bright_ratio = float((gray > 215).mean())
    dark_ratio = float((gray < 40).mean())
    return (
        edge_density >= UI_EDGE_DENSITY_THRESHOLD
        or bright_ratio >= UI_BRIGHT_RATIO_THRESHOLD
        or dark_ratio >= UI_DARK_RATIO_THRESHOLD
    )


def _top_header_signal(strip: np.ndarray) -> bool:
    if strip.size == 0:
        return False
    gray = cv2.cvtColor(strip, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(gray, 50, 140)
    edge_density = float((edges > 0).mean())
    bright_ratio = float((gray > 190).mean())
    dark_ratio = float((gray < 60).mean())
    sat = cv2.cvtColor(strip, cv2.COLOR_BGR2HSV)[:, :, 1]
    sat_ratio = float((sat > 70).mean())
    return (
        edge_density >= 0.014
        or (bright_ratio >= 0.06 and dark_ratio >= 0.14)
        or sat_ratio >= 0.16
    )


def _infer_layout(frame: np.ndarray, x: int, y: int, w: int, h: int) -> str:
    fh, fw = frame.shape[:2]
    if fh <= 0 or fw <= 0:
        return "unknown"
    ny = y / float(fh)
    nw = w / float(fw)
    nh = h / float(fh)
    if ny <= 0.18 and nw >= 0.72:
        return "top_window"
    if nw >= 0.72 and 0.20 <= nh <= 0.68:
        return "center_window"
    if nw >= 0.78 and nh >= 0.62:
        return "full_frame"
    return "unknown"


def _yellow_mask_ratio(strip: np.ndarray) -> float:
    if strip.size == 0:
        return 0.0
    hsv = cv2.cvtColor(strip, cv2.COLOR_BGR2HSV)
    return float((cv2.inRange(hsv, YELLOW_LOWER, YELLOW_UPPER) > 0).mean())


def _subtitle_yellow_ratio(strip: np.ndarray) -> float:
    if strip.size == 0:
        return 0.0
    hsv = cv2.cvtColor(strip, cv2.COLOR_BGR2HSV)
    return float((cv2.inRange(hsv, SUBTITLE_YELLOW_LOWER, SUBTITLE_YELLOW_UPPER) > 0).mean())


def _skin_ratio(strip: np.ndarray) -> float:
    if strip.size == 0:
        return 0.0
    hsv = cv2.cvtColor(strip, cv2.COLOR_BGR2HSV)
    return float((cv2.inRange(hsv, SKIN_LOWER, SKIN_UPPER) > 0).mean())


def _pale_fabric_ratio(strip: np.ndarray) -> float:
    if strip.size == 0:
        return 0.0
    hsv = cv2.cvtColor(strip, cv2.COLOR_BGR2HSV)
    return float((cv2.inRange(hsv, PALE_FABRIC_LOWER, PALE_FABRIC_UPPER) > 0).mean())


def _get_shrink_budget(layout: str, side: str, dim: int) -> int:
    budgets = SHRINK_BUDGETS.get(layout, SHRINK_BUDGETS["unknown"])
    return max(2, int(round(dim * budgets.get(side, 0.08))))


def _edge_candidate_v2(
    frame: np.ndarray,
    x: int,
    y: int,
    w: int,
    h: int,
    side: str,
    min_width: int,
    min_height: int,
    shrink_used: dict[str, int],
    layout: str,
) -> tuple[float, int] | None:
    sx = max(4, min(22, w // 10))
    sy = max(4, min(22, h // 10))

    if side == "top":
        if y < sy or h - sy < min_height:
            return None
        budget = _get_shrink_budget(layout, "top", h)
        if shrink_used["top"] + sy > budget:
            return None
        if layout == "top_window":
            inside_strip = frame[y : y + sy, x : x + w]
            if _top_header_signal(inside_strip) or _crop_ui_signal(inside_strip):
                return None
        return _strip_score(frame[y : y + sy, x : x + w], frame[y - sy : y, x : x + w], vertical=False), sy

    if side == "bottom":
        if y + h + sy > frame.shape[0] or h - sy < min_height:
            return None
        budget = _get_shrink_budget(layout, "bottom", h)
        if shrink_used["bottom"] + sy > budget:
            return None
        inside_strip = frame[y + h - sy : y + h, x : x + w]
        if layout == "top_window" and _crop_ui_signal(inside_strip) and _yellow_mask_ratio(inside_strip) < 0.006:
            return None
        return _strip_score(frame[y + h - sy : y + h, x : x + w], frame[y + h : y + h + sy, x : x + w], vertical=False), sy

    if side == "left":
        if x < sx or w - sx < min_width:
            return None
        budget = _get_shrink_budget(layout, "left", w)
        if shrink_used["left"] + sx > budget:
            return None
        return _strip_score(frame[y : y + h, x : x + sx], frame[y : y + h, x - sx : x], vertical=True), sx

    if side == "right":
        if x + w + sx > frame.shape[1] or w - sx < min_width:
            return None
        budget = _get_shrink_budget(layout, "right", w)
        if shrink_used["right"] + sx > budget:
            return None
        return _strip_score(frame[y : y + h, x + w - sx : x + w], frame[y : y + h, x + w : x + w + sx], vertical=True), sx

    return None


def detect_bottom_contamination(frame: np.ndarray, x: int, y: int, w: int, h: int, layout: str) -> int:
    fh, fw = frame.shape[:2]
    if h < 40 or w < 40:
        return 0

    bottom_y = y + h
    outside_available = min(30, fh - bottom_y)
    outside_strip = frame[bottom_y : bottom_y + outside_available, x : x + w] if outside_available >= 4 else None

    max_scan = min(BOTTOM_SCAN_ROWS, int(h * 0.18))
    if max_scan < 4:
        return 0

    contam_rows = 0
    clean_streak = 0

    for row_offset in range(max_scan):
        ry = bottom_y - 1 - row_offset
        if ry < y:
            break
        row_strip = frame[ry : ry + 1, x : x + w]
        if row_strip.size == 0:
            break

        is_contaminated = False
        if _yellow_mask_ratio(row_strip) >= BOTTOM_CONTAM_YELLOW_THRESH:
            is_contaminated = True
        if not is_contaminated and _subtitle_yellow_ratio(row_strip) >= 0.008:
            is_contaminated = True
        if not is_contaminated and outside_strip is not None and outside_strip.size > 0:
            row_mean = row_strip.astype(np.float32).mean(axis=(0, 1))
            out_mean = outside_strip.astype(np.float32).mean(axis=(0, 1))
            color_dist = float(np.sqrt(np.sum((row_mean - out_mean) ** 2)))
            if color_dist < BOTTOM_CONTAM_SIMILARITY_THRESH:
                is_contaminated = True

        if is_contaminated:
            contam_rows = row_offset + 1
            clean_streak = 0
        else:
            clean_streak += 1
            if clean_streak >= BOTTOM_CONTAM_MIN_CLEAN_ROWS:
                break

    if contam_rows < 2:
        return 0

    max_trim = int(h * 0.18)
    trim = min(contam_rows + 2, max_trim)
    cut_y = bottom_y - trim
    if cut_y <= y + int(h * 0.5):
        return 0

    check_strip = frame[cut_y - 4 : cut_y, x : x + w]
    if check_strip.size > 0 and not _crop_ui_signal(check_strip):
        trim = max(2, contam_rows)
    return trim


def detect_bottom_character_contamination(frame: np.ndarray, x: int, y: int, w: int, h: int, layout: str) -> int:
    if layout not in {"top_window", "center_window"}:
        return 0
    if h < 80 or w < 80:
        return 0

    max_scan = min(BOTTOM_CHARACTER_SCAN_ROWS, int(h * 0.22))
    if max_scan < 8:
        return 0

    contam_rows = 0
    clean_streak = 0

    for row_offset in range(max_scan):
        ry = y + h - 1 - row_offset
        if ry < y:
            break
        row_strip = frame[max(y, ry - 1) : ry + 1, x : x + w]
        if row_strip.size == 0:
            break

        skin_ratio = _skin_ratio(row_strip)
        pale_ratio = _pale_fabric_ratio(row_strip)
        ui_signal = _crop_ui_signal(row_strip)
        subtitle_ratio = _subtitle_yellow_ratio(row_strip)

        is_character = False
        if skin_ratio >= BOTTOM_CHARACTER_SKIN_THRESH:
            is_character = True
        elif skin_ratio >= 0.010 and pale_ratio >= BOTTOM_CHARACTER_PALE_THRESH and not ui_signal:
            is_character = True
        elif skin_ratio >= 0.010 and subtitle_ratio >= 0.006:
            is_character = True

        if is_character:
            contam_rows = row_offset + 1
            clean_streak = 0
        else:
            clean_streak += 1
            if clean_streak >= BOTTOM_CHARACTER_MIN_CLEAN_ROWS:
                break

    if contam_rows < 4:
        return 0

    max_trim = int(h * 0.22)
    trim = min(contam_rows + 4, max_trim)
    cut_y = y + h - trim
    if cut_y <= y + int(h * 0.48):
        return 0

    check_strip = frame[max(y, cut_y - 6) : cut_y, x : x + w]
    if check_strip.size > 0 and _crop_ui_signal(check_strip) and _skin_ratio(check_strip) < 0.006:
        return 0
    return trim


def detect_top_contamination(frame: np.ndarray, x: int, y: int, w: int, h: int, layout: str) -> int:
    if layout != "top_window":
        return 0
    if y < 2:
        return 0

    max_scan = min(12, int(h * 0.02), y)
    if max_scan < 2:
        return 0
    outside_strip = frame[max(0, y - max_scan) : y, x : x + w]
    if outside_strip.size == 0:
        return 0

    contam_rows = 0
    for row_offset in range(max_scan):
        ry = y + row_offset
        row_strip = frame[ry : ry + 1, x : x + w]
        if row_strip.size == 0:
            break
        row_mean = row_strip.astype(np.float32).mean(axis=(0, 1))
        out_mean = outside_strip.astype(np.float32).mean(axis=(0, 1))
        color_dist = float(np.sqrt(np.sum((row_mean - out_mean) ** 2)))
        if color_dist < 22.0:
            contam_rows = row_offset + 1
        else:
            break

    if contam_rows >= 2:
        check_strip = frame[y + contam_rows : y + contam_rows + 4, x : x + w]
        if check_strip.size > 0 and (_crop_ui_signal(check_strip) or _top_header_signal(check_strip)):
            return contam_rows
    return 0


def refine_material_window(
    frame: np.ndarray,
    bbox: dict[str, float] | tuple[int, int, int, int],
    layout_hint: str = "",
) -> tuple[int, int, int, int]:
    height, width = frame.shape[:2]
    if isinstance(bbox, dict):
        x, y, w, h = bbox_to_pixels(bbox, width, height)
    else:
        x, y, w, h = bbox

    layout = layout_hint or _infer_layout(frame, x, y, w, h)
    min_width = max(120, int(width * MIN_WIDTH_RATIO))
    min_height = max(120, int(height * MIN_HEIGHT_RATIO))
    shrink_used: dict[str, int] = {"top": 0, "bottom": 0, "left": 0, "right": 0}

    for _ in range(24):
        best_side = None
        best_score = None
        best_step = 0
        for side in ("top", "bottom", "left", "right"):
            candidate = _edge_candidate_v2(frame, x, y, w, h, side, min_width, min_height, shrink_used, layout)
            if candidate is None:
                continue
            score, step = candidate
            if score >= EDGE_THRESHOLD:
                continue
            if best_score is None or score < best_score:
                best_side = side
                best_score = score
                best_step = step

        if best_side is None:
            break

        if best_side == "top":
            y += best_step
            h -= best_step
        elif best_side == "bottom":
            h -= best_step
        elif best_side == "left":
            x += best_step
            w -= best_step
        elif best_side == "right":
            w -= best_step
        shrink_used[best_side] += best_step

    bottom_trim = detect_bottom_contamination(frame, x, y, w, h, layout)
    character_trim = detect_bottom_character_contamination(frame, x, y, w, h, layout)
    bottom_trim = max(bottom_trim, character_trim)
    if bottom_trim > 0 and h - bottom_trim >= min_height:
        h -= bottom_trim

    top_trim = detect_top_contamination(frame, x, y, w, h, layout)
    if top_trim > 0 and h - top_trim >= min_height:
        y += top_trim
        h -= top_trim

    return x, y, w, h


def _edge_scores(frame: np.ndarray, x: int, y: int, w: int, h: int) -> list[float]:
    min_width = max(120, int(frame.shape[1] * MIN_WIDTH_RATIO))
    min_height = max(120, int(frame.shape[0] * MIN_HEIGHT_RATIO))
    shrink_used = {"top": 0, "bottom": 0, "left": 0, "right": 0}
    layout = _infer_layout(frame, x, y, w, h)
    scores: list[float] = []
    for side in ("top", "bottom", "left", "right"):
        candidate = _edge_candidate_v2(frame, x, y, w, h, side, min_width, min_height, shrink_used, layout)
        if candidate is None:
            continue
        score, _ = candidate
        scores.append(float(score))
    return scores


def is_false_positive_window(frame: np.ndarray, x: int, y: int, w: int, h: int) -> bool:
    crop = frame[y : y + h, x : x + w]
    if crop.size == 0:
        return True
    scores = _edge_scores(frame, x, y, w, h)
    if not scores:
        return False
    low_edges = sum(score < FALSE_POSITIVE_EDGE_THRESHOLD for score in scores)
    required_low_edges = 2 if len(scores) <= 2 else min(3, len(scores))
    if low_edges < required_low_edges:
        return False
    return not _crop_ui_signal(crop)


def resolve_material_window(
    frame: np.ndarray,
    bbox: dict[str, float] | tuple[int, int, int, int],
    layout_hint: str = "",
) -> tuple[int, int, int, int] | None:
    x, y, w, h = refine_material_window(frame, bbox, layout_hint=layout_hint)
    if is_false_positive_window(frame, x, y, w, h):
        return None
    return x, y, w, h
