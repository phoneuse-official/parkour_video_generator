#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import math
import os
import random
import re
import statistics
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

WORKER_ROOT = Path(__file__).resolve().parents[2] / "services" / "video-worker"
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from app.broll_asset_ledger import BROLL_ASSET_LEDGER_VERSION
from app.negative_profile import require_negative_profile

from material_window_refiner import bbox_to_pixels, is_false_positive_window, resolve_material_window
from plan_action_utils import action_uses_refiner, bbox_for_action, is_keep_action, merged_keep_action
from source_mask_provider import RequiredSourceMaskMissing, SourceMaskProvider
from temporal_region_tracker import (
    RegionTrackRequest,
    TemporalRegionTracker,
)

CHARACTER_SAFE_BOTTOM_RATIO = 0.68
# IC hard-ad reference contract: product media stays in the upper stage and
# the active character stays below it.  Landscape IC clips naturally fit well
# above this line; the cap matters for tall product cards (for example Cluely's
# transcript panel) and keeps every shared IC/Cluely variant profile from
# covering product content.
HARD_AD_PRODUCT_SAFE_BOTTOM_RATIO = 0.39
HARD_AD_PRODUCT_BORDER_CLEARANCE_PX = 8
# Cluely's reviewed Notes panel is taller than the landscape InterviewCoder
# product clips.  Its protected CTA uses this multiplier so the character
# remains in a separate lower stage; body Remix and InterviewCoder keep their
# existing scale.
HARD_AD_CHARACTER_SCALE_MULTIPLIER = 0.72
SHORT_FULL_GREEN_GAP_MAX_SEC = 0.6
SHORT_FULL_GREEN_GAP_BBOX_TOLERANCE = 0.04
KEEP_RUN_RECT_LOCK_MIN_IOU = 0.55
SINGLE_ROW_BRIDGE_NEIGHBOR_MIN_IOU = 0.5
TRANSITION_SNAP_SHARP_MAX_IOU = 0.45
TRANSITION_SNAP_SHARP_MAX_SIZE_RATIO = 1.35
TRANSITION_SNAP_MIN_DIFF_SAMPLES = 3
TRANSITION_SNAP_SPIKE_MEDIAN_FACTOR = 2.0
TRANSITION_SNAP_MIN_SPIKE_DIFF = 4.0
SUBTITLE_BLUR_SIGMA_FRAME_HEIGHT_RATIO = 0.02
SUBTITLE_BLUR_FEATHER_SIGMA_PX = 3.0
DEBUG_SAMPLE_LIMIT = 12
RAW_KEEP_BACKGROUND_CHECK_INTERVAL_SEC = 0.5
RAW_KEEP_BACKGROUND_CHECK_QUANT_PX = 32
RAW_KEEP_BACKGROUND_DROP_MIN_CONSECUTIVE_VERDICTS = 2
RAW_KEEP_PROTECTED_REASON_TAGS = ("text", "subtitle", "caption")
# Rows produced by the v4->v5 QA repair that re-instated overtrimmed material;
# the audit verified material_present there, so the paste-time background drop
# guard must never override that verdict.
RAW_KEEP_AUDIT_PROVENANCE_RE = re.compile(
    r"qa repair.*overtrimmed|material_present|dense audit overtrimmed repair",
    re.IGNORECASE,
)
BACKGROUND_CLIP_PAD_SEC = 0.25


@dataclass
class DetectionHit:
    sec: float
    score: float
    x: int
    y: int
    w: int
    h: int


@dataclass
class CharacterTrack:
    name: str
    start: float
    end: float
    x: int
    y: int
    w: int
    h: int


@dataclass
class VisualVariation:
    source_scale: float = 1.0
    source_x_offset_px: int = 0
    source_y_offset_px: int = 0
    source_brightness: float = 0.0
    source_contrast: float = 1.0
    source_saturation: float = 1.0
    source_border_style: str = "none"
    background_brightness: float = 0.0
    background_contrast: float = 1.0
    background_saturation: float = 1.0
    background_hue_deg: float = 0.0
    peter_x_offset_px: int = 0
    stewie_x_offset_px: int = 0
    character_y_offset_px: int = 0
    peter_drift_x_px: int = 0
    peter_drift_y_px: int = 0
    stewie_drift_x_px: int = 0
    stewie_drift_y_px: int = 0
    character_drift_period_sec: float = 0.0
    character_drift_phase: float = 0.0


@dataclass(frozen=True)
class PlannedSourceRegion:
    shape: str
    x: int
    y: int
    w: int
    h: int
    circle: tuple[int, int, int] | None = None
    mask_ref: str = ""
    mask_required: bool = False
    presentation: str = ""


@dataclass
class IdentityTemplate:
    name: str
    path: str
    edge: np.ndarray
    mask: np.ndarray | None


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--case-only", required=True)
    parser.add_argument("--plan", help="Optional case-only plan JSON; when provided, composite directly from original without green intermediate")
    parser.add_argument(
        "--broll-ledger",
        help="Versioned standalone image/video B-roll manifest. When set, final composition reads only these assets for the authored body.",
    )
    parser.add_argument(
        "--hard-ad-manifest",
        help="Extracted hard-ad B-roll/audio manifest; product assets are re-authored over Minecraft instead of preserving a pre-composed tail.",
    )
    parser.add_argument("--mask-manifest", help="Optional v1 source-mask manifest for per-frame alpha compositing")
    parser.add_argument("--negative-profile", help="Optional negative profile JSON used to exclude template character regions during compose")
    parser.add_argument("--overrides", help="Optional manual override JSON for case-only compositing")
    parser.add_argument("--minecraft", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--seed", type=int, default=None)
    parser.add_argument("--background-start-sec", type=float, default=None)
    parser.add_argument("--stewie-asset", required=True)
    parser.add_argument("--peter-asset", required=True)
    parser.add_argument("--stewie-template", required=True)
    parser.add_argument("--peter-template", required=True)
    parser.add_argument("--background-output", help="Optional path to save the random Minecraft clip used for compositing")
    parser.add_argument("--debug-json", help="Optional path to save chosen timeline/debug info")
    parser.add_argument("--speaker-track", help="Optional explicit Peter/Stewie speaker timeline JSON")
    parser.add_argument("--subtitle-track", help="Optional subtitle/word track JSON used as a speaker-track safety fallback")
    parser.add_argument("--character-layout", choices=["normal", "swapped"], default="normal")
    parser.add_argument("--character-scale", type=float, default=1.0)
    parser.add_argument("--stewie-scale", type=float, default=1.0)
    parser.add_argument("--peter-scale", type=float, default=1.0)
    parser.add_argument("--source-scale", type=float, default=1.0)
    parser.add_argument("--source-x-offset-px", type=int, default=0)
    parser.add_argument("--source-y-offset-px", type=int, default=0)
    parser.add_argument("--source-brightness", type=float, default=0.0)
    parser.add_argument("--source-contrast", type=float, default=1.0)
    parser.add_argument("--source-saturation", type=float, default=1.0)
    parser.add_argument("--source-border-style", choices=["none", "soft_shadow", "thin_outline"], default="none")
    parser.add_argument("--background-brightness", type=float, default=0.0)
    parser.add_argument("--background-contrast", type=float, default=1.0)
    parser.add_argument("--background-saturation", type=float, default=1.0)
    # PARKOURFORGE_DIVERSIFY_OPENING (auto-attribution design §1 lever 3):
    # bounded seeded hue term; only emitted by profile_compose_args when
    # nonzero, so legacy command lines and output are byte-identical.
    parser.add_argument("--background-hue", type=float, default=0.0)
    parser.add_argument("--peter-x-offset-px", type=int, default=0)
    parser.add_argument("--stewie-x-offset-px", type=int, default=0)
    parser.add_argument("--character-y-offset-px", type=int, default=0)
    parser.add_argument("--peter-drift-x-px", type=int, default=0)
    parser.add_argument("--peter-drift-y-px", type=int, default=0)
    parser.add_argument("--stewie-drift-x-px", type=int, default=0)
    parser.add_argument("--stewie-drift-y-px", type=int, default=0)
    parser.add_argument("--character-drift-period-sec", type=float, default=0.0)
    parser.add_argument("--character-drift-phase", type=float, default=0.0)
    return parser.parse_args()


def ffprobe_json(path: str) -> dict:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=width,height,r_frame_rate,duration",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            path,
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(result.stdout)


def read_frame_time_sec(cap: cv2.VideoCapture, frame_index: int, fps: float, last_time_sec: float) -> float:
    """Timestamp (seconds) of the frame about to be read; call before cap.read().

    Uses CAP_PROP_POS_MSEC so VFR sources keep their real timestamps, stepping
    from the last good timestamp when OpenCV reports 0 mid-stream or a
    non-monotonic value.
    """
    pos_msec = float(cap.get(cv2.CAP_PROP_POS_MSEC) or 0.0)
    time_sec = pos_msec / 1000.0
    if (pos_msec <= 0.0 and frame_index > 0) or time_sec <= last_time_sec:
        step = 1.0 / fps if fps > 0.0 else 0.0
        return last_time_sec + step if last_time_sec >= 0.0 else frame_index * step
    return time_sec


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def clamp_norm(value: float) -> float:
    return max(0.0, min(1.0, value))


def normalize_bbox(bbox: dict[str, object] | None) -> dict[str, float] | None:
    if not isinstance(bbox, dict):
        return None
    try:
        if {"x", "y", "w", "h"} <= set(bbox):
            x = float(bbox["x"])
            y = float(bbox["y"])
            w = float(bbox["w"])
            h = float(bbox["h"])
        elif str(bbox.get("shape") or "").lower() == "circle" and {"cx", "cy", "r"} <= set(bbox):
            cx = float(bbox["cx"])
            cy = float(bbox["cy"])
            r = max(0.0, float(bbox["r"]))
            x = cx - r
            y = cy - r
            w = r * 2.0
            h = r * 2.0
        elif {"x1", "y1", "x2", "y2"} <= set(bbox):
            x1 = float(bbox["x1"])
            y1 = float(bbox["y1"])
            x2 = float(bbox["x2"])
            y2 = float(bbox["y2"])
            x = min(x1, x2)
            y = min(y1, y2)
            w = abs(x2 - x1)
            h = abs(y2 - y1)
        elif {"left", "top", "right", "bottom"} <= set(bbox):
            left = float(bbox["left"])
            top = float(bbox["top"])
            right = float(bbox["right"])
            bottom = float(bbox["bottom"])
            x = min(left, right)
            y = min(top, bottom)
            w = abs(right - left)
            h = abs(bottom - top)
        else:
            return None
    except (TypeError, ValueError):
        return None

    x = clamp_norm(x)
    y = clamp_norm(y)
    w = max(0.0, min(1.0 - x, w))
    h = max(0.0, min(1.0 - y, h))
    return {"x": x, "y": y, "w": w, "h": h}


def interpolate_bbox(a: dict[str, float], b: dict[str, float], ratio: float) -> dict[str, float]:
    a = normalize_bbox(a) or a
    b = normalize_bbox(b) or b
    return {
        "x": lerp(a["x"], b["x"], ratio),
        "y": lerp(a["y"], b["y"], ratio),
        "w": lerp(a["w"], b["w"], ratio),
        "h": lerp(a["h"], b["h"], ratio),
    }


def bbox_area(bbox: dict[str, float]) -> float:
    bbox = normalize_bbox(bbox) or bbox
    return max(0.0, float(bbox["w"])) * max(0.0, float(bbox["h"]))


def bbox_iou(a: dict[str, float], b: dict[str, float]) -> float:
    a = normalize_bbox(a) or a
    b = normalize_bbox(b) or b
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
    bbox = normalize_bbox(bbox)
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
    core = original_frame[
        y + h // 3 : y + max(h // 3 + 1, (2 * h) // 3),
        x + w // 3 : x + max(w // 3 + 1, (2 * w) // 3),
    ]
    outside_samples = [
        original_frame[y : y + h, max(0, x - block_size) : x],
        original_frame[y : y + h, x + w : min(fw, x + w + block_size)],
        original_frame[max(0, y - block_size) : y, x : x + w],
        original_frame[y + h : min(fh, y + h + block_size), x : x + w],
    ]
    outside_samples = [sample for sample in outside_samples if sample.size]
    if not outside_samples or all(
        _similarity_to_outside(core, sample) >= 0.8 for sample in outside_samples
    ):
        return out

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


def _edge_reference_samples(
    frame: np.ndarray,
    side: str,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    sample_depth: int,
) -> list[np.ndarray]:
    fh, fw = frame.shape[:2]
    samples: list[np.ndarray] = []
    if side in {"left", "right"}:
        if y0 >= sample_depth:
            samples.append(frame[y0 - sample_depth : y0, x0:x1])
        if y1 + sample_depth <= fh:
            samples.append(frame[y1 : y1 + sample_depth, x0:x1])
    else:
        if x0 >= sample_depth:
            samples.append(frame[y0:y1, x0 - sample_depth : x0])
        if x1 + sample_depth <= fw:
            samples.append(frame[y0:y1, x1 : x1 + sample_depth])
    return [sample for sample in samples if sample.size]


def _confirmed_frame_edge_trim(
    frame: np.ndarray,
    side: str,
    x: int,
    y: int,
    w: int,
    h: int,
    max_trim_px: int,
) -> int:
    step = 4
    for trim in range(step, max_trim_px + 1, step):
        sample_depth = max(12, trim * 2)
        if side == "left":
            edge = frame[y : y + h, x : x + trim]
            interior = frame[y : y + h, x + trim : x + 2 * trim]
            refs = _edge_reference_samples(frame, side, x, y, x + trim, y + h, sample_depth)
        elif side == "right":
            edge = frame[y : y + h, x + w - trim : x + w]
            interior = frame[y : y + h, x + w - 2 * trim : x + w - trim]
            refs = _edge_reference_samples(
                frame,
                side,
                x + w - trim,
                y,
                x + w,
                y + h,
                sample_depth,
            )
        elif side == "top":
            edge = frame[y : y + trim, x : x + w]
            interior = frame[y + trim : y + 2 * trim, x : x + w]
            refs = _edge_reference_samples(frame, side, x, y, x + w, y + trim, sample_depth)
        else:
            edge = frame[y + h - trim : y + h, x : x + w]
            interior = frame[y + h - 2 * trim : y + h - trim, x : x + w]
            refs = _edge_reference_samples(
                frame,
                side,
                x,
                y + h - trim,
                x + w,
                y + h,
                sample_depth,
            )
        if edge.size == 0 or interior.size == 0 or not refs:
            continue
        outside_match = max(_similarity_to_outside(edge, reference) for reference in refs)
        interior_match = _similarity_to_outside(edge, interior)
        if outside_match >= 1.0 and interior_match < 0.8:
            return trim
    return 0


def trim_confirmed_frame_edge_overhang(
    frame: np.ndarray,
    x: int,
    y: int,
    w: int,
    h: int,
) -> tuple[int, int, int, int]:
    """Remove only a thin, visually confirmed template band at a frame edge."""
    fh, fw = frame.shape[:2]
    max_trim = max(4, min(28, int(round(min(fw, fh) * 0.03))))
    if w <= max_trim * 3 or h <= max_trim * 3:
        return x, y, w, h

    if x <= 1:
        amount = _confirmed_frame_edge_trim(frame, "left", x, y, w, h, max_trim)
        x += amount
        w -= amount
    if x + w >= fw - 1:
        w -= _confirmed_frame_edge_trim(frame, "right", x, y, w, h, max_trim)
    if y <= 1:
        amount = _confirmed_frame_edge_trim(frame, "top", x, y, w, h, max_trim)
        y += amount
        h -= amount
    if y + h >= fh - 1:
        h -= _confirmed_frame_edge_trim(frame, "bottom", x, y, w, h, max_trim)
    return x, y, max(2, w), max(2, h)


def should_interpolate_bbox(a: dict[str, float], b: dict[str, float]) -> bool:
    a = normalize_bbox(a) or a
    b = normalize_bbox(b) or b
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


def bbox_close_for_short_gap(a: dict[str, float] | None, b: dict[str, float] | None) -> bool:
    a = normalize_bbox(a)
    b = normalize_bbox(b)
    if not isinstance(a, dict) or not isinstance(b, dict):
        return False
    if should_interpolate_bbox(a, b):
        return True
    try:
        max_delta = max(abs(float(a[key]) - float(b[key])) for key in ("x", "y", "w", "h"))
    except (KeyError, TypeError, ValueError):
        return False
    return max_delta <= SHORT_FULL_GREEN_GAP_BBOX_TOLERANCE


def _debug_increment(debug_stats: dict[str, object] | None, key: str, amount: int = 1) -> None:
    if debug_stats is None:
        return
    debug_stats[key] = int(debug_stats.get(key, 0) or 0) + amount


def _debug_append_sample(debug_stats: dict[str, object] | None, key: str, sample: dict[str, object]) -> None:
    if debug_stats is None:
        return
    samples = debug_stats.setdefault(key, [])
    if isinstance(samples, list) and len(samples) < DEBUG_SAMPLE_LIMIT:
        samples.append(sample)


def _bbox_debug_payload(bbox: dict[str, float] | None) -> dict[str, float] | None:
    bbox = normalize_bbox(bbox)
    if not isinstance(bbox, dict):
        return None
    try:
        return {key: round(float(bbox[key]), 4) for key in ("x", "y", "w", "h")}
    except (KeyError, TypeError, ValueError):
        return None


def _region_bbox(region: dict[str, object] | None) -> dict[str, float] | None:
    return normalize_bbox(region)


def _regions_bbox(regions: object) -> dict[str, float] | None:
    if not isinstance(regions, list):
        return None
    boxes: list[dict[str, float]] = []
    for region in regions:
        bbox = _region_bbox(region if isinstance(region, dict) else None)
        if bbox is not None:
            boxes.append(bbox)
    if not boxes:
        return None
    left = min(float(box["x"]) for box in boxes)
    top = min(float(box["y"]) for box in boxes)
    right = max(float(box["x"]) + float(box["w"]) for box in boxes)
    bottom = max(float(box["y"]) + float(box["h"]) for box in boxes)
    return normalize_bbox({"x": left, "y": top, "w": right - left, "h": bottom - top})


def _row_bbox(row: dict[str, object]) -> dict[str, float] | None:
    bbox = row.get("bbox_norm")
    if isinstance(bbox, dict):
        return _region_bbox(bbox)
    return _regions_bbox(row.get("regions_norm"))


def _segment_bbox(segment: dict[str, object], *, last: bool) -> dict[str, float] | None:
    keyframes = [item for item in list(segment.get("regions_keyframes") or []) if isinstance(item, dict)]
    if keyframes:
        keyframe = keyframes[-1] if last else keyframes[0]
        return _regions_bbox(keyframe.get("regions_norm"))
    bbox = segment.get("bbox_norm")
    return _region_bbox(bbox if isinstance(bbox, dict) else None)


def _rect_region_from_bbox(bbox: dict[str, float]) -> dict[str, float | str]:
    bbox = normalize_bbox(bbox) or bbox
    return {
        "shape": "rect",
        "x": float(bbox["x"]),
        "y": float(bbox["y"]),
        "w": float(bbox["w"]),
        "h": float(bbox["h"]),
    }


def _append_reason_tag(value: object, tag: str) -> str:
    text = str(value or "").strip()
    if tag in text:
        return text
    return f"{text} | {tag}".strip(" |")


def _is_deliberate_full_green_removal(payload: dict[str, object]) -> bool:
    if str(payload.get("safe_fallback") or "").strip().lower() == "omit":
        return True
    note = f"{payload.get('notes') or ''} {payload.get('reason') or ''}".lower()
    return any(token in note for token in ("repair", "dense audit", "safe fallback"))


def _short_gap_sample(
    start: float,
    end: float,
    prev_bbox: dict[str, float] | None,
    next_bbox: dict[str, float] | None,
    reason: object = "",
) -> dict[str, object]:
    return {
        "start": round(start, 3),
        "end": round(end, 3),
        "duration": round(max(0.0, end - start), 3),
        "prev_bbox": _bbox_debug_payload(prev_bbox),
        "next_bbox": _bbox_debug_payload(next_bbox),
        "reason": str(reason or "")[:180],
    }


def smooth_short_full_green_segments(
    segments: list[dict[str, object]],
    debug_stats: dict[str, object] | None = None,
) -> list[dict[str, object]]:
    if len(segments) < 3:
        return segments
    ordered = sorted(segments, key=lambda item: (float(item.get("start") or 0.0), float(item.get("end") or 0.0)))
    smoothed: list[dict[str, object]] = []
    for index, segment in enumerate(ordered):
        action = str(segment.get("action") or "full_green")
        start = float(segment.get("start") or 0.0)
        end = float(segment.get("end") or start)
        duration = max(0.0, end - start)
        if action != "full_green" or duration <= 0.0 or duration > SHORT_FULL_GREEN_GAP_MAX_SEC or index <= 0 or index + 1 >= len(ordered):
            smoothed.append(segment)
            continue
        if _is_deliberate_full_green_removal(segment):
            smoothed.append(segment)
            continue

        prev_segment = ordered[index - 1]
        next_segment = ordered[index + 1]
        prev_action = str(prev_segment.get("action") or "")
        next_action = str(next_segment.get("action") or "")
        prev_end = float(prev_segment.get("end") or start)
        next_start = float(next_segment.get("start") or end)
        prev_bbox = _segment_bbox(prev_segment, last=True)
        next_bbox = _segment_bbox(next_segment, last=False)
        contiguous = abs(prev_end - start) <= 0.12 and abs(next_start - end) <= 0.12
        if contiguous and is_keep_action(prev_action) and is_keep_action(next_action):
            _debug_increment(debug_stats, "short_full_green_gap_count")
            _debug_append_sample(debug_stats, "short_full_green_gaps", _short_gap_sample(start, end, prev_bbox, next_bbox, segment.get("reason") or segment.get("notes")))
        if not (
            contiguous
            and is_keep_action(prev_action)
            and is_keep_action(next_action)
            and bbox_close_for_short_gap(prev_bbox, next_bbox)
        ):
            smoothed.append(segment)
            continue

        replacement = dict(segment)
        replacement["action"] = merged_keep_action(prev_action, next_action)
        replacement["regions_keyframes"] = [
            {"t": start, "regions_norm": [_rect_region_from_bbox(prev_bbox)]},
            {"t": end, "regions_norm": [_rect_region_from_bbox(next_bbox)]},
        ]
        replacement["reason"] = _append_reason_tag(segment.get("reason") or segment.get("notes"), "short-full-green-gap-smoothed")
        replacement["confidence"] = min(float(segment.get("confidence") or 100.0), 99.0)
        _debug_increment(debug_stats, "smoothed_short_full_green_gap_count")
        _debug_append_sample(debug_stats, "smoothed_short_full_green_gaps", _short_gap_sample(start, end, prev_bbox, next_bbox, segment.get("reason") or segment.get("notes")))
        smoothed.append(replacement)
    return smoothed


def smooth_short_full_green_rows(
    rows: list[dict[str, object]],
    debug_stats: dict[str, object] | None = None,
) -> list[dict[str, object]]:
    if len(rows) < 3:
        return rows
    smoothed = [dict(row) for row in sorted(rows, key=lambda item: float(item["time_sec"]))]
    for index in range(1, len(smoothed) - 1):
        row = smoothed[index]
        action = str(row.get("action") or "full_green")
        if action != "full_green":
            continue
        # Deliberate repairs must survive smoothing: the plan-level
        # background_leak splits are 0.16-0.6s full_green slices, exactly the
        # size this pass was re-filling with the previous keep bbox — which
        # silently resurrected the leaked background the repair removed.
        if _is_deliberate_full_green_removal(row):
            continue
        start = float(row["time_sec"])
        end = float(smoothed[index + 1]["time_sec"])
        duration = max(0.0, end - start)
        if duration <= 0.0 or duration > SHORT_FULL_GREEN_GAP_MAX_SEC:
            continue

        prev_row = smoothed[index - 1]
        next_row = smoothed[index + 1]
        prev_action = str(prev_row.get("action") or "")
        next_action = str(next_row.get("action") or "")
        prev_bbox = _row_bbox(prev_row)
        next_bbox = _row_bbox(next_row)
        if is_keep_action(prev_action) and is_keep_action(next_action):
            _debug_increment(debug_stats, "short_full_green_gap_count")
            _debug_append_sample(debug_stats, "short_full_green_gaps", _short_gap_sample(start, end, prev_bbox, next_bbox, row.get("reason") or row.get("notes")))
        if not (
            is_keep_action(prev_action)
            and is_keep_action(next_action)
            and bbox_close_for_short_gap(prev_bbox, next_bbox)
        ):
            continue

        row["action"] = merged_keep_action(prev_action, next_action)
        row["bbox_norm"] = dict(prev_bbox)
        row["notes"] = _append_reason_tag(row.get("notes") or row.get("reason"), "short-full-green-gap-smoothed")
        _debug_increment(debug_stats, "smoothed_short_full_green_gap_count")
        _debug_append_sample(debug_stats, "smoothed_short_full_green_gaps", _short_gap_sample(start, end, prev_bbox, next_bbox, row.get("reason") or row.get("notes")))
    return smoothed


def _row_is_bridgeable_gap(row: dict[str, object]) -> bool:
    action = str(row.get("action") or "full_green")
    if is_keep_action(action):
        return _row_bbox(row) is None
    return action == "full_green"


def bridge_single_row_dropouts(
    rows: list[dict[str, object]],
    debug_stats: dict[str, object] | None = None,
) -> tuple[list[dict[str, object]], int]:
    """Restore an isolated single-row dropout between two matching keep rows.

    The plan sampler occasionally emits one spurious full_green row (or a keep
    row with no region) in the middle of a stable keep run, which flickers the
    pasted b-roll off for ~1 row. When BOTH neighbor rows are keep rows whose
    rects agree (IoU >= SINGLE_ROW_BRIDGE_NEIGHBOR_MIN_IOU), the missing row is
    restored with the time-linear interpolation of the neighbor rects. Runs of
    2+ consecutive missing rows are intentional removals and are never bridged.
    Pure: returns a new rows list plus the number of bridged rows.
    """
    if len(rows) < 3:
        return rows, 0
    bridged = [dict(row) for row in sorted(rows, key=lambda item: float(item.get("time_sec") or 0.0))]
    gap_flags = [_row_is_bridgeable_gap(row) for row in bridged]
    count = 0
    for index in range(1, len(bridged) - 1):
        if not gap_flags[index]:
            continue
        # Only isolated single-row gaps: a missing neighbor means a 2+ row run.
        if gap_flags[index - 1] or gap_flags[index + 1]:
            continue
        row = bridged[index]
        # Deliberate repairs must survive bridging (same guard as smoothing):
        # re-filling them would resurrect the leaked background they removed.
        if _is_deliberate_full_green_removal(row):
            continue
        prev_row = bridged[index - 1]
        next_row = bridged[index + 1]
        prev_action = str(prev_row.get("action") or "")
        next_action = str(next_row.get("action") or "")
        if not (is_keep_action(prev_action) and is_keep_action(next_action)):
            continue
        prev_bbox = _row_bbox(prev_row)
        next_bbox = _row_bbox(next_row)
        if prev_bbox is None or next_bbox is None:
            continue
        if bbox_iou(prev_bbox, next_bbox) < SINGLE_ROW_BRIDGE_NEIGHBOR_MIN_IOU:
            continue
        t_prev = float(prev_row.get("time_sec") or 0.0)
        t_next = float(next_row.get("time_sec") or 0.0)
        t_row = float(row.get("time_sec") or 0.0)
        ratio = 0.5 if t_next <= t_prev else max(0.0, min(1.0, (t_row - t_prev) / (t_next - t_prev)))
        restored = interpolate_bbox(prev_bbox, next_bbox, ratio)
        row["action"] = merged_keep_action(prev_action, next_action)
        row["bbox_norm"] = dict(restored)
        row["regions_norm"] = [_rect_region_from_bbox(restored)]
        row["notes"] = _append_reason_tag(row.get("notes") or row.get("reason"), "single-row-dropout-bridged")
        count += 1
        _debug_increment(debug_stats, "bridged_single_row_dropouts")
    return bridged, count


def lock_keep_run_rects(
    rows: list[dict[str, object]],
    debug_stats: dict[str, object] | None = None,
) -> list[dict[str, object]]:
    """Lock each run of near-identical keep rows to one median rect.

    Adjacent plan rows for a single on-screen panel carry +/-1-4% Gemini
    sampling noise (plus A/B/A splices from the v4->v5 repair), and
    resolve_action lerps between every adjacent keep pair that passes
    should_interpolate_bbox, so the paste rect visibly drifts/oscillates.
    Collapsing every keep run (consecutive keep rows whose bbox IoU vs the
    run's first rect stays >= KEEP_RUN_RECT_LOCK_MIN_IOU) to its
    per-coordinate median makes adjacent bboxes identical, so the lerp is a
    no-op. Genuine panel switches fall below the IoU threshold, start a new
    run, and still change - once, cleanly.
    """
    if len(rows) < 2:
        return rows
    locked = [dict(row) for row in sorted(rows, key=lambda item: float(item.get("time_sec") or 0.0))]

    def flush_run(run: list[tuple[dict[str, object], dict[str, float]]]) -> None:
        if len(run) < 2:
            return
        median = {
            key: float(statistics.median(float(bbox[key]) for _row, bbox in run))
            for key in ("x", "y", "w", "h")
        }
        changed_rows = 0
        for row, bbox in run:
            if all(abs(float(bbox[key]) - median[key]) <= 1e-9 for key in ("x", "y", "w", "h")):
                continue
            changed_rows += 1
            row["bbox_norm"] = dict(median)
            regions = row.get("regions_norm")
            if isinstance(regions, list) and len(regions) == 1 and isinstance(regions[0], dict):
                if (
                    str(regions[0].get("shape") or "rect").lower() != "circle"
                    and not str(regions[0].get("mask_ref") or "").strip()
                    and not str(regions[0].get("presentation") or "").strip()
                ):
                    row["regions_norm"] = [_rect_region_from_bbox(median)]
        if changed_rows:
            _debug_increment(debug_stats, "rect_locked_runs")
            _debug_increment(debug_stats, "rect_locked_rows", changed_rows)

    run: list[tuple[dict[str, object], dict[str, float]]] = []
    reference: dict[str, float] | None = None
    for row in locked:
        bbox = _row_bbox(row) if is_keep_action(str(row.get("action") or "")) else None
        if bbox is None or (reference is not None and bbox_iou(reference, bbox) < KEEP_RUN_RECT_LOCK_MIN_IOU):
            flush_run(run)
            run = []
            reference = None
        if bbox is None:
            continue
        if reference is None:
            reference = bbox
        run.append((row, bbox))
    flush_run(run)
    return locked


def short_full_green_row_gaps(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    gaps: list[dict[str, object]] = []
    ordered = sorted(rows, key=lambda item: float(item["time_sec"]))
    for index in range(1, len(ordered) - 1):
        row = ordered[index]
        if str(row.get("action") or "full_green") != "full_green":
            continue
        start = float(row["time_sec"])
        end = float(ordered[index + 1]["time_sec"])
        duration = max(0.0, end - start)
        if duration <= 0.0 or duration > SHORT_FULL_GREEN_GAP_MAX_SEC:
            continue
        prev_row = ordered[index - 1]
        next_row = ordered[index + 1]
        prev_bbox = _row_bbox(prev_row)
        next_bbox = _row_bbox(next_row)
        if is_keep_action(str(prev_row.get("action") or "")) and is_keep_action(str(next_row.get("action") or "")):
            gaps.append(_short_gap_sample(start, end, prev_bbox, next_bbox, row.get("reason") or row.get("notes")))
    return gaps[:DEBUG_SAMPLE_LIMIT]


def resolve_override(
    rows: list[dict[str, object]],
    t: float,
) -> tuple[str, dict[str, float] | None, bool] | None:
    matched: tuple[str, dict[str, float] | None, bool] | None = None
    for row in rows:
        start = float(row["start_sec"])
        end = float(row["end_sec"])
        if start <= t <= end:
            action = str(row["action"])
            bbox = normalize_bbox(row.get("bbox_norm"))
            refine = action_uses_refiner(action)
            if is_keep_action(action):
                action = "keep_bbox"
            matched = (action, bbox, refine)
    return matched


def _region_rect_px(region: dict[str, object], fw: int, fh: int) -> tuple[int, int, int, int] | None:
    try:
        shape = str(region.get("shape") or "rect").lower()
        if shape == "circle" and all(key in region for key in ("cx", "cy", "r")):
            cx, cy, r = float(region["cx"]), float(region["cy"]), max(0.0, float(region["r"]))
            radius_px = max(1, int(round(r * min(fw, fh))))
            center_x = int(round(cx * fw))
            center_y = int(round(cy * fh))
            px = max(0, center_x - radius_px)
            py = max(0, center_y - radius_px)
            right = min(fw, center_x + radius_px + 1)
            bottom = min(fh, center_y + radius_px + 1)
            pw = right - px
            ph = bottom - py
            if pw < 2 or ph < 2:
                return None
            return px, py, pw, ph
        else:
            x, y = float(region.get("x", 0.0)), float(region.get("y", 0.0))
            w, h = float(region.get("w", 0.0)), float(region.get("h", 0.0))
    except (TypeError, ValueError):
        return None
    if w <= 0 or h <= 0:
        return None
    px = max(0, min(fw - 1, int(round(x * fw))))
    py = max(0, min(fh - 1, int(round(y * fh))))
    pw = min(fw - px, max(1, int(round(w * fw))))
    ph = min(fh - py, max(1, int(round(h * fh))))
    if pw < 2 or ph < 2:
        return None
    return px, py, pw, ph


def nearest_plan_row(rows: list[dict[str, object]], t: float) -> dict[str, object] | None:
    if not rows:
        return None
    ordered = sorted(rows, key=lambda row: float(row.get("time_sec") or 0.0))
    if len(ordered) == 1 or t <= float(ordered[0].get("time_sec") or 0.0):
        return ordered[0]
    if t >= float(ordered[-1].get("time_sec") or 0.0):
        return ordered[-1]
    for index in range(len(ordered) - 1):
        left, right = ordered[index], ordered[index + 1]
        right_time = float(right.get("time_sec") or 0.0)
        if float(left.get("time_sec") or 0.0) <= t <= right_time:
            left_keep = is_keep_action(str(left.get("action") or ""))
            right_keep = is_keep_action(str(right.get("action") or ""))
            if left_keep != right_keep and t < right_time:
                # Preserve the established boundary rule: a keep/full-green
                # transition happens at the explicit right keyframe, never at
                # the midpoint where it could remove valid source content.
                return left
            return min(
                (left, right),
                key=lambda row: (
                    abs(float(row.get("time_sec") or 0.0) - float(t)),
                    float(row.get("time_sec") or 0.0),
                ),
            )
    return ordered[-1]


def plan_multi_region_rects(
    rows: list[dict[str, object]],
    t: float,
    fw: int,
    fh: int,
) -> list[tuple[int, int, int, int]] | None:
    """Per-region paste rects for plan rows with MULTIPLE keep regions.

    The paste path historically used one bbox per row — the UNION box of all
    regions — so two distant keeps (panel top + icon bottom-left) dragged in
    everything between them: the source's own captions, characters, and
    background (operator-reported leak class, recurrence #5, 2026-07-06).
    Returns None for single-region rows. Between keyframes, use only the
    nearest keyframe's regions so a panel that exists in one sample is not
    painted across the entire interval."""
    governing = nearest_plan_row(rows, t)
    if governing is None or not is_keep_action(str(governing.get("action") or "")):
        return None
    regions = [region for region in list(governing.get("regions_norm") or []) if isinstance(region, dict)]
    if len(regions) <= 1:
        return None
    rects: list[tuple[int, int, int, int]] = []
    for region in regions:
        rect = _region_rect_px(region, fw, fh)
        if rect is not None:
            rects.append(rect)
    return rects or None


def plan_source_regions(
    rows: list[dict[str, object]],
    t: float,
    fw: int,
    fh: int,
) -> list[PlannedSourceRegion] | None:
    governing = nearest_plan_row(rows, t)
    if governing is None:
        return None
    if not is_keep_action(str(governing.get("action") or "")):
        return []
    raw_regions = governing.get("regions_norm")
    if not isinstance(raw_regions, list) or not raw_regions:
        return None
    planned: list[PlannedSourceRegion] = []
    for region in raw_regions:
        if not isinstance(region, dict):
            continue
        rect = _region_rect_px(region, fw, fh)
        if rect is None:
            continue
        shape = str(region.get("shape") or "rect").lower()
        circle: tuple[int, int, int] | None = None
        if shape == "circle" and all(key in region for key in ("cx", "cy", "r")):
            circle = (
                int(round(float(region["cx"]) * fw)),
                int(round(float(region["cy"]) * fh)),
                max(1, int(round(float(region["r"]) * min(fw, fh)))),
            )
        x, y, w, h = rect
        planned.append(
            PlannedSourceRegion(
                shape,
                x,
                y,
                w,
                h,
                circle,
                str(region.get("mask_ref") or "").strip(),
                bool(region.get("mask_required")),
                str(region.get("presentation") or "").strip(),
            )
        )
    return planned or None


def bbox_union(a: dict[str, float], b: dict[str, float]) -> dict[str, float]:
    a = normalize_bbox(a) or a
    b = normalize_bbox(b) or b
    left = min(float(a["x"]), float(b["x"]))
    top = min(float(a["y"]), float(b["y"]))
    right = max(float(a["x"]) + float(a["w"]), float(b["x"]) + float(b["w"]))
    bottom = max(float(a["y"]) + float(a["h"]), float(b["y"]) + float(b["h"]))
    return normalize_bbox({"x": left, "y": top, "w": right - left, "h": bottom - top}) or a


def sharp_rect_transition(a: dict[str, float], b: dict[str, float]) -> bool:
    """True when consecutive keyframe rects differ so much that lerping smears
    the paste window across a source cut (different-sized panel)."""
    a = normalize_bbox(a) or a
    b = normalize_bbox(b) or b
    if bbox_iou(a, b) < TRANSITION_SNAP_SHARP_MAX_IOU:
        return True
    w_ratio = max(float(a["w"]), float(b["w"])) / max(1e-6, min(float(a["w"]), float(b["w"])))
    h_ratio = max(float(a["h"]), float(b["h"])) / max(1e-6, min(float(a["h"]), float(b["h"])))
    return max(w_ratio, h_ratio) > TRANSITION_SNAP_SHARP_MAX_SIZE_RATIO


def _sharp_transition_snap_time(
    transition_state: dict[str, object] | None,
    source_frame: np.ndarray | None,
    left_bbox: dict[str, float],
    right_bbox: dict[str, float],
    t0: float,
    t1: float,
    t: float,
) -> float:
    """Snap time for a sharp inter-keyframe rect change.

    Samples the decoded source frames (at the compositor's existing frame
    cadence) inside the UNION rect of the two keyframe rects and snaps the
    rect change at the first absdiff spike — the actual source cut. With no
    clear spike (diff below TRANSITION_SNAP_MIN_SPIKE_DIFF or below 2x the
    running median), the OLD rect holds until the LATER keyframe's time.
    """
    if transition_state is None or source_frame is None:
        return t1
    key = (round(t0, 3), round(t1, 3))
    if transition_state.get("key") != key:
        transition_state.clear()
        transition_state["key"] = key
        transition_state["diffs"] = []
        transition_state["prev_crop"] = None
        transition_state["snap_time"] = None
    snap_time = transition_state.get("snap_time")
    if isinstance(snap_time, float):
        return snap_time
    fh, fw = source_frame.shape[:2]
    rect = _region_rect_px(_rect_region_from_bbox(bbox_union(left_bbox, right_bbox)), fw, fh)
    if rect is None:
        return t1
    x, y, w, h = rect
    crop = cv2.cvtColor(source_frame[y : y + h, x : x + w], cv2.COLOR_BGR2GRAY)
    crop = cv2.resize(crop, (64, 64), interpolation=cv2.INTER_AREA).astype(np.float32)
    prev_crop = transition_state.get("prev_crop")
    diffs = transition_state.get("diffs")
    if not isinstance(diffs, list):
        diffs = []
        transition_state["diffs"] = diffs
    if isinstance(prev_crop, np.ndarray) and prev_crop.shape == crop.shape:
        diff = float(np.mean(np.abs(crop - prev_crop)))
        is_spike = (
            len(diffs) >= TRANSITION_SNAP_MIN_DIFF_SAMPLES
            and diff >= TRANSITION_SNAP_MIN_SPIKE_DIFF
            and diff >= TRANSITION_SNAP_SPIKE_MEDIAN_FACTOR * float(statistics.median(diffs))
        )
        diffs.append(diff)
        if is_spike:
            transition_state["snap_time"] = float(t)
            transition_state["prev_crop"] = crop
            return float(t)
    transition_state["prev_crop"] = crop
    return t1


def resolve_action(
    rows: list[dict[str, object]],
    t: float,
    source_frame: np.ndarray | None = None,
    transition_state: dict[str, object] | None = None,
) -> tuple[str, dict[str, float] | None]:
    if not rows:
        return "full_green", None
    if len(rows) == 1:
        row = rows[0]
        return str(row["action"]), normalize_bbox(row.get("bbox_norm"))

    if t <= float(rows[0]["time_sec"]):
        row = rows[0]
        return str(row["action"]), normalize_bbox(row.get("bbox_norm"))
    if t >= float(rows[-1]["time_sec"]):
        row = rows[-1]
        return str(row["action"]), normalize_bbox(row.get("bbox_norm"))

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
        left_bbox = normalize_bbox(left.get("bbox_norm"))
        right_bbox = normalize_bbox(right.get("bbox_norm"))

        if is_keep_action(left_action) and is_keep_action(right_action) and left_bbox and right_bbox:
            # Cut detection needs the decoded source frame plus persistent
            # state; stateless callers (QA/audit paths) keep legacy behavior.
            if transition_state is not None and source_frame is not None and sharp_rect_transition(left_bbox, right_bbox):
                # Different-sized panel: never lerp. Snap at the detected
                # source cut, holding the OLD rect until then (or until the
                # later keyframe when no clear cut shows up).
                snap_time = _sharp_transition_snap_time(
                    transition_state, source_frame, left_bbox, right_bbox, t0, t1, t
                )
                if t < snap_time:
                    return merged_keep_action(left_action), left_bbox
                return merged_keep_action(right_action), right_bbox
            if not should_interpolate_bbox(left_bbox, right_bbox):
                if t <= mid:
                    return merged_keep_action(left_action), left_bbox
                return merged_keep_action(right_action), right_bbox
            ratio = 0.0 if t1 == t0 else (t - t0) / (t1 - t0)
            return merged_keep_action(left_action, right_action), interpolate_bbox(left_bbox, right_bbox, ratio)

        if left_action == right_action:
            return left_action, bbox_for_action(left_action, left_bbox)

        # Hold boundary transitions until the explicit right keyframe. Midpoint
        # cutover exposes background for near-boundary source material frames.
        if left_action == "full_green":
            if t < t1:
                return left_action, None
            return right_action, bbox_for_action(right_action, right_bbox)
        if right_action == "full_green":
            if transition_state is not None and source_frame is not None and is_keep_action(left_action) and left_bbox:
                # The source panel usually vanishes at a cut BETWEEN the last
                # keep row and this full_green row. Holding the keep rect all
                # the way to t1 pastes post-cut source content (背景/人物/字幕)
                # into the panel window for those frames. End the keep at the
                # detected source cut instead; with no clear cut the old rect
                # still holds to t1, matching the prior behavior.
                snap_time = _sharp_transition_snap_time(
                    transition_state, source_frame, left_bbox, left_bbox, t0, t1, t
                )
                if t < snap_time:
                    return left_action, bbox_for_action(left_action, left_bbox)
                return right_action, bbox_for_action(right_action, right_bbox)
            if t < t1:
                return left_action, bbox_for_action(left_action, left_bbox)
            return right_action, bbox_for_action(right_action, right_bbox)

        if t < mid:
            return left_action, bbox_for_action(left_action, left_bbox)
        return right_action, bbox_for_action(right_action, right_bbox)

    row = rows[-1]
    return str(row["action"]), normalize_bbox(row.get("bbox_norm"))


def _finalize_plan_rows(
    rows: list[dict[str, object]],
    debug_stats: dict[str, object] | None = None,
) -> list[dict[str, object]]:
    rows = smooth_short_full_green_rows(rows, debug_stats)
    rows, bridged_count = bridge_single_row_dropouts(rows, debug_stats)
    print(f"[compose] bridged single-row dropout rows: {bridged_count}", file=sys.stderr)
    return lock_keep_run_rects(rows, debug_stats)


def plan_rows_from_payload(
    plan_payload: dict[str, object],
    debug_stats: dict[str, object] | None = None,
) -> list[dict[str, object]]:
    frame_rows = plan_payload.get("frames")
    if isinstance(frame_rows, list) and frame_rows:
        normalized_rows: list[dict[str, object]] = []
        for row in frame_rows:
            if not isinstance(row, dict):
                continue
            normalized = dict(row)
            if isinstance(normalized.get("bbox_norm"), dict):
                normalized["bbox_norm"] = normalize_bbox(normalized.get("bbox_norm"))
            normalized_rows.append(normalized)
        return _finalize_plan_rows(normalized_rows, debug_stats)

    rows: list[dict[str, object]] = []
    segments = [segment for segment in list(plan_payload.get("segments") or []) if isinstance(segment, dict)]
    segments = smooth_short_full_green_segments(segments, debug_stats)
    for segment in segments:
        if not isinstance(segment, dict):
            continue
        action = str(segment.get("action") or "full_green")
        keyframes = list(segment.get("regions_keyframes") or [])
        if keyframes:
            for keyframe in keyframes:
                if not isinstance(keyframe, dict):
                    continue
                regions = [r for r in list(keyframe.get("regions_norm") or []) if isinstance(r, dict)]
                bbox = _regions_bbox(regions)
                rows.append(
                    {
                        "time_sec": float(keyframe.get("t", segment.get("start") or 0)),
                        "action": action,
                        "bbox_norm": bbox,
                        "regions_norm": regions,
                        "notes": str(segment.get("notes") or segment.get("reason") or ""),
                        "safe_fallback": str(segment.get("safe_fallback") or ""),
                    }
                )
            continue

        start = float(segment.get("start") or 0)
        end = float(segment.get("end") or start)
        bbox = normalize_bbox(segment.get("bbox_norm"))
        for t in (start, end):
            rows.append(
                {
                    "time_sec": t,
                    "action": action,
                    "bbox_norm": bbox,
                    "notes": str(segment.get("notes") or segment.get("reason") or ""),
                    "safe_fallback": str(segment.get("safe_fallback") or ""),
                }
            )

    return _finalize_plan_rows(rows, debug_stats)


def plan_has_keep_rows(rows: list[dict[str, object]]) -> bool:
    return any(is_keep_action(str(row.get("action") or "")) and row.get("bbox_norm") for row in rows)


def pick_background_start(bg_duration: float, target_duration: float, seed: int | None) -> float:
    max_start = max(0.0, bg_duration - target_duration - 0.05)
    rng = random.Random(seed)
    return 0.0 if max_start <= 0 else rng.uniform(0.0, max_start)


def prepare_background_clip(source: str, duration: float, start: float, width: int, height: int, fps: float) -> str:
    fd, out_path = tempfile.mkstemp(suffix="_bg.mp4")
    os.close(fd)
    vf = f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},fps={fps:.5f}"
    # Pad past the requested duration so fps-filter rounding cannot starve the
    # compose loop of background frames before the source video ends.
    padded_duration = duration + (1.0 / fps if fps > 0.0 else 0.0) + BACKGROUND_CLIP_PAD_SEC
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-ss",
            f"{start:.3f}",
            "-i",
            source,
            "-t",
            f"{padded_duration:.3f}",
            "-vf",
            vf,
            "-an",
            out_path,
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return out_path


def mux_audio(source_video: str, silent_video: str, output_video: str) -> None:
    Path(output_video).unlink(missing_ok=True)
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
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-shortest",
            output_video,
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def merge_seconds_to_tracks(
    name: str,
    hits: list[DetectionHit],
    min_gap: float = 1.1,
    start_pad: float = 0.12,
    end_pad: float = 0.95,
) -> list[CharacterTrack]:
    if not hits:
        return []
    hits = sorted(hits, key=lambda item: item.sec)
    groups: list[list[DetectionHit]] = [[hits[0]]]
    for hit in hits[1:]:
        if hit.sec - groups[-1][-1].sec <= min_gap:
            groups[-1].append(hit)
        else:
            groups.append([hit])

    tracks: list[CharacterTrack] = []
    for group in groups:
        xs = [item.x for item in group]
        ys = [item.y for item in group]
        ws = [item.w for item in group]
        hs = [item.h for item in group]
        start = max(0.0, group[0].sec - start_pad)
        end = group[-1].sec + end_pad
        tracks.append(
            CharacterTrack(
                name=name,
                start=start,
                end=end,
                x=int(round(statistics.median(xs))),
                y=int(round(statistics.median(ys))),
                w=int(round(statistics.median(ws))),
                h=int(round(statistics.median(hs))),
            )
        )
    return tracks


def speaker_layout_track(name: str, start: float, end: float, width: int, height: int, duration: float, layout: str = "normal") -> CharacterTrack:
    swapped = str(layout or "normal") == "swapped"
    if name == "stewie":
        rel_x, rel_w, rel_h = (0.055, 0.430, 0.395) if swapped else (0.545, 0.430, 0.395)
    else:
        rel_x, rel_w, rel_h = (0.430, 0.579, 0.368) if swapped else (0.094, 0.579, 0.368)
    w = max(8, int(round(width * rel_w)))
    h = max(8, int(round(height * rel_h)))
    x = max(0, min(width - w, int(round(width * rel_x))))
    y = clamp_character_y(character_safe_bottom_y(height) - h, h, height)
    return CharacterTrack(
        name=name,
        start=max(0.0, float(start)),
        end=min(max(0.0, duration), max(float(start), float(end))),
        x=x,
        y=y,
        w=w,
        h=h,
    )


def speaker_layout_tracks(tracks: list[CharacterTrack], width: int, height: int, duration: float, layout: str = "normal") -> list[CharacterTrack]:
    laid_out = [speaker_layout_track(track.name, track.start, track.end, width, height, duration, layout) for track in tracks]
    return trim_overlapping_tracks(laid_out)


def labelled_profile_tracks(
    negative_profile: dict[str, object] | None,
    width: int,
    height: int,
    duration: float,
    layout: str = "normal",
) -> list[CharacterTrack]:
    tracks: list[CharacterTrack] = []
    for row in list((negative_profile or {}).get("character_tracks") or []):
        label = str(row.get("label") or "").strip().lower()
        if label not in {"peter", "stewie"}:
            continue
        tracks.append(
            speaker_layout_track(
                label,
                float(row.get("start", 0.0)),
                float(row.get("end", duration)),
                width,
                height,
                duration,
                layout,
            )
        )
    return trim_overlapping_tracks(tracks)


def merge_adjacent_same_speaker(tracks: list[CharacterTrack], max_gap: float = 0.35) -> list[CharacterTrack]:
    merged: list[CharacterTrack] = []
    for track in sorted(tracks, key=lambda item: (item.start, item.name)):
        if merged and track.name == merged[-1].name and track.start - merged[-1].end <= max_gap:
            merged[-1].end = max(merged[-1].end, track.end)
            continue
        merged.append(track)
    return merged


def trim_overlapping_tracks(tracks: list[CharacterTrack]) -> list[CharacterTrack]:
    ordered = merge_adjacent_same_speaker(tracks)
    trimmed: list[CharacterTrack] = []
    for track in ordered:
        if trimmed and track.start < trimmed[-1].end:
            trimmed[-1].end = max(trimmed[-1].start, track.start - 0.03)
        if track.end - track.start >= 0.12:
            trimmed.append(track)
    return merge_adjacent_same_speaker(trimmed, max_gap=0.85)


def track_coverage_sec(tracks: list[CharacterTrack], duration: float) -> float:
    intervals = sorted(
        (max(0.0, track.start), min(float(duration), track.end))
        for track in tracks
        if track.end > track.start
    )
    if not intervals:
        return 0.0
    merged: list[list[float]] = []
    for start, end in intervals:
        if not merged or start > merged[-1][1]:
            merged.append([start, end])
        else:
            merged[-1][1] = max(merged[-1][1], end)
    return sum(max(0.0, end - start) for start, end in merged)


def track_coverage_ratio(tracks: list[CharacterTrack], duration: float) -> float:
    if duration <= 0:
        return 0.0
    return track_coverage_sec(tracks, duration) / duration


def _clean_speaker_marker(text: object) -> str:
    cleaned = re.sub(r"[^a-z]", "", str(text or "").strip().lower())
    if cleaned in {"peter", "stewie"}:
        return cleaned
    return ""


def _subtitle_speech_windows(
    subtitle_track_path: str | None,
    duration: float,
    fallback_speaker: str,
    max_gap: float = 0.95,
) -> list[tuple[str, float, float]]:
    if not subtitle_track_path:
        return []
    path = Path(subtitle_track_path)
    if not path.exists():
        return []
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return []
    segments = sorted(list(payload.get("segments") or []), key=lambda item: float(item.get("start", 0.0)))
    if not segments:
        return []

    current_speaker = fallback_speaker if fallback_speaker in {"peter", "stewie"} else "peter"
    marker_count = sum(1 for segment in segments if _clean_speaker_marker(segment.get("text")))
    alternate_dialog = marker_count <= 1 and duration >= 12.0
    windows: list[tuple[str, float, float]] = []
    active_start: float | None = None
    active_end: float | None = None
    sentence_text: list[str] = []

    def other_speaker(speaker: str) -> str:
        return "stewie" if speaker == "peter" else "peter"

    def flush() -> None:
        nonlocal active_start, active_end, current_speaker, sentence_text
        if active_start is None or active_end is None:
            active_start = None
            active_end = None
            sentence_text = []
            return
        start = max(0.0, active_start - 0.08)
        end = min(float(duration), active_end + 0.32)
        if end - start >= 0.18:
            windows.append((current_speaker, start, end))
        if alternate_dialog:
            current_speaker = other_speaker(current_speaker)
        active_start = None
        active_end = None
        sentence_text = []

    for segment in segments:
        try:
            start = float(segment.get("start", 0.0))
            end = float(segment.get("end", start))
        except Exception:
            continue
        if end <= start:
            end = start + 0.18
        marker = _clean_speaker_marker(segment.get("text"))
        if marker:
            flush()
            # A lone opening "Peter,"/"Stewie," in these reels is often a
            # vocative address, not a speaker label: "Peter, if people..."
            # means Stewie is talking to Peter. Explicit labels usually appear
            # repeatedly or with a colon throughout the transcript.
            raw_marker_text = str(segment.get("text") or "").strip()
            looks_like_opening_address = (
                marker_count <= 1
                and not windows
                and raw_marker_text.endswith(",")
                and start <= 0.8
            )
            if looks_like_opening_address:
                current_speaker = other_speaker(marker)
                active_start = start
                active_end = max(end, start + 0.18)
                sentence_text = [raw_marker_text]
            else:
                current_speaker = marker
            continue
        if active_start is not None and start - (active_end or start) > max_gap:
            flush()
        if active_start is None:
            active_start = start
        active_end = max(active_end or end, end)
        text = str(segment.get("text") or "").strip()
        if text:
            sentence_text.append(text)
        sentence_duration = (active_end or end) - active_start
        if text.endswith((".", "?", "!")) or sentence_duration >= 7.0:
            flush()

    flush()
    return windows


def explicit_speaker_track_tracks(
    speaker_track_path: str | None,
    width: int,
    height: int,
    duration: float,
    layout: str = "normal",
) -> list[CharacterTrack]:
    if not speaker_track_path:
        return []
    path = Path(speaker_track_path)
    if not path.exists():
        return []
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return []
    rows = payload.get("segments") if isinstance(payload, dict) else payload
    tracks: list[CharacterTrack] = []
    for row in list(rows or []):
        if not isinstance(row, dict):
            continue
        speaker = str(row.get("speaker") or row.get("name") or "").strip().lower()
        if speaker not in {"peter", "stewie"}:
            continue
        try:
            start = float(row.get("start") if "start" in row else row.get("start_sec"))
            end = float(row.get("end") if "end" in row else row.get("end_sec"))
        except Exception:
            continue
        tracks.append(speaker_layout_track(speaker, start, end, width, height, duration, layout))
    return trim_overlapping_tracks(tracks)


def subtitle_fallback_tracks(
    subtitle_track_path: str | None,
    width: int,
    height: int,
    duration: float,
    fallback_speaker: str,
    layout: str = "normal",
) -> list[CharacterTrack]:
    windows = _subtitle_speech_windows(subtitle_track_path, duration, fallback_speaker)
    tracks = [speaker_layout_track(speaker, start, end, width, height, duration, layout) for speaker, start, end in windows]
    return trim_overlapping_tracks(tracks)


def speaker_duration_totals(tracks: list[CharacterTrack]) -> dict[str, float]:
    totals = {"peter": 0.0, "stewie": 0.0}
    for track in tracks:
        if track.name in totals:
            totals[track.name] += max(0.0, track.end - track.start)
    return totals


def has_two_speaker_coverage(tracks: list[CharacterTrack], duration: float) -> bool:
    if duration <= 0:
        return False
    totals = speaker_duration_totals(tracks)
    return totals["peter"] >= min(2.0, duration * 0.03) and totals["stewie"] >= min(2.0, duration * 0.03)


def dominant_track_speaker(tracks: list[CharacterTrack]) -> str:
    totals = speaker_duration_totals(tracks)
    return "stewie" if totals["stewie"] > totals["peter"] else "peter"


def detect_peter_tracks(original_path: str, template_path: str) -> list[CharacterTrack]:
    cap = cv2.VideoCapture(original_path)
    template = cv2.imread(template_path, cv2.IMREAD_COLOR)
    if template is None:
        raise RuntimeError(f"Failed to read {template_path}")

    roi_x, roi_y, roi_w, roi_h = 340, 620, 380, 660
    threshold = 0.45
    hits: list[DetectionHit] = []
    for sec in np.arange(0.0, 3600.0, 1.0):
        cap.set(cv2.CAP_PROP_POS_MSEC, float(sec * 1000.0))
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        sub = frame[roi_y : roi_y + roi_h, roi_x : roi_x + roi_w]
        best_score = -1.0
        best_loc = (0, 0)
        best_size = (0, 0)
        for scale in (0.7, 0.8, 0.9, 1.0, 1.1):
            tw = max(20, int(template.shape[1] * scale))
            th = max(20, int(template.shape[0] * scale))
            if tw > sub.shape[1] or th > sub.shape[0]:
                continue
            tpl = cv2.resize(template, (tw, th), interpolation=cv2.INTER_AREA)
            res = cv2.matchTemplate(sub, tpl, cv2.TM_CCOEFF_NORMED)
            _, max_val, _, max_loc = cv2.minMaxLoc(res)
            if max_val > best_score:
                best_score = float(max_val)
                best_loc = max_loc
                best_size = (tw, th)
        if best_score >= threshold:
            hits.append(
                DetectionHit(
                    sec=float(sec),
                    score=best_score,
                    x=roi_x + best_loc[0],
                    y=roi_y + best_loc[1],
                    w=best_size[0],
                    h=best_size[1],
                )
            )
    cap.release()
    return merge_seconds_to_tracks("peter", hits)


def detect_stewie_tracks(original_path: str, template_path: str) -> list[CharacterTrack]:
    cap = cv2.VideoCapture(original_path)
    tpl_rgba = cv2.imread(template_path, cv2.IMREAD_UNCHANGED)
    if tpl_rgba is None:
        raise RuntimeError(f"Failed to read {template_path}")
    mask = tpl_rgba[:, :, 3]
    tpl_gray = cv2.cvtColor(tpl_rgba[:, :, :3], cv2.COLOR_BGR2GRAY)
    tpl_edge = cv2.Canny(tpl_gray, 80, 160)

    roi_x, roi_y, roi_w, roi_h = 0, 620, 320, 660
    threshold = 0.235
    hits: list[DetectionHit] = []
    for sec in np.arange(0.0, 3600.0, 1.0):
        cap.set(cv2.CAP_PROP_POS_MSEC, float(sec * 1000.0))
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        sub = frame[roi_y : roi_y + roi_h, roi_x : roi_x + roi_w]
        sub_gray = cv2.cvtColor(sub, cv2.COLOR_BGR2GRAY)
        sub_edge = cv2.Canny(sub_gray, 80, 160)
        best_score = -1.0
        best_loc = (0, 0)
        best_size = (0, 0)
        for scale in (0.6, 0.7, 0.8, 0.9, 1.0):
            tw = max(20, int(tpl_edge.shape[1] * scale))
            th = max(20, int(tpl_edge.shape[0] * scale))
            if tw > sub.shape[1] or th > sub.shape[0]:
                continue
            tpl = cv2.resize(tpl_edge, (tw, th), interpolation=cv2.INTER_AREA)
            mask_s = cv2.resize(mask, (tw, th), interpolation=cv2.INTER_NEAREST)
            try:
                res = cv2.matchTemplate(sub_edge, tpl, cv2.TM_CCORR_NORMED, mask=mask_s)
            except cv2.error:
                continue
            _, max_val, _, max_loc = cv2.minMaxLoc(res)
            if max_val > best_score:
                best_score = float(max_val)
                best_loc = max_loc
                best_size = (tw, th)
        if best_score >= threshold:
            hits.append(
                DetectionHit(
                    sec=float(sec),
                    score=best_score,
                    x=roi_x + best_loc[0],
                    y=roi_y + best_loc[1],
                    w=best_size[0],
                    h=best_size[1],
                )
            )
    cap.release()
    return merge_seconds_to_tracks("stewie", hits)


def _foreground_bbox(image: np.ndarray) -> tuple[int, int, int, int]:
    if image.shape[2] == 4:
        mask = image[:, :, 3] > 20
    else:
        bgr = image[:, :, :3]
        hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
        corner_pixels = np.concatenate(
            [
                bgr[:8, :8].reshape(-1, 3),
                bgr[:8, -8:].reshape(-1, 3),
                bgr[-8:, :8].reshape(-1, 3),
                bgr[-8:, -8:].reshape(-1, 3),
            ],
            axis=0,
        )
        corner = np.median(corner_pixels, axis=0)
        distance = np.linalg.norm(bgr.astype(np.float32) - corner.astype(np.float32), axis=2)
        saturation = hsv[:, :, 1]
        mask = (distance > 28) | (saturation > 45)
    ys, xs = np.where(mask)
    if len(xs) == 0 or len(ys) == 0:
        return 0, 0, image.shape[1], image.shape[0]
    return int(xs.min()), int(ys.min()), int(xs.max() + 1), int(ys.max() + 1)


def _template_paths(seed_path: str, name: str) -> list[Path]:
    seed = Path(seed_path)
    roots = [seed.parent, seed.parent.parent / "character_assets", seed.parent.parent / "character_refs"]
    paths: list[Path] = []
    for root in roots:
        if not root.exists():
            continue
        for path in sorted(root.iterdir()):
            if path.suffix.lower() not in {".png", ".jpg", ".jpeg"}:
                continue
            if name not in path.stem.lower():
                continue
            if path not in paths:
                paths.append(path)
    if seed.exists() and seed not in paths:
        paths.insert(0, seed)
    return paths[:3]


def _template_crops(image: np.ndarray) -> list[np.ndarray]:
    x0, y0, x1, y1 = _foreground_bbox(image)
    cropped = image[y0:y1, x0:x1]
    if cropped.size == 0:
        return []
    h, w = cropped.shape[:2]
    crops = [cropped]
    if h >= 60:
        crops.append(cropped[: max(20, int(round(h * 0.58))), :])
    if w >= 70 and h >= 70:
        mx = int(round(w * 0.10))
        my = int(round(h * 0.08))
        crops.append(cropped[my : max(my + 20, int(round(h * 0.62))), mx : max(mx + 20, w - mx)])
    return crops


def build_identity_templates(peter_template_path: str, stewie_template_path: str) -> list[IdentityTemplate]:
    templates: list[IdentityTemplate] = []
    for name, seed_path in (("peter", peter_template_path), ("stewie", stewie_template_path)):
        for path in _template_paths(seed_path, name):
            image = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
            if image is None:
                continue
            if image.shape[2] == 3:
                image = cv2.cvtColor(image, cv2.COLOR_BGR2BGRA)
            for index, crop in enumerate(_template_crops(image)[:1]):
                bgr = crop[:, :, :3]
                alpha = crop[:, :, 3] if crop.shape[2] == 4 else None
                gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
                edge = cv2.Canny(gray, 60, 140)
                if edge.shape[0] < 20 or edge.shape[1] < 20:
                    continue
                mask = None
                if alpha is not None and int((alpha > 20).sum()) > edge.size * 0.15:
                    mask = (alpha > 20).astype(np.uint8) * 255
                templates.append(IdentityTemplate(name=name, path=f"{path}#{index}", edge=edge, mask=mask))
    return templates


def template_identity_scores(frame: np.ndarray, templates: list[IdentityTemplate]) -> dict[str, float]:
    if not templates:
        return {"peter": 0.0, "stewie": 0.0}
    height, width = frame.shape[:2]
    y0 = int(round(height * 0.42))
    crop = frame[y0:height, :]
    if crop.shape[1] > 360:
        scale = 360.0 / float(crop.shape[1])
        crop = cv2.resize(crop, (360, max(1, int(round(crop.shape[0] * scale)))), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    edge = cv2.Canny(gray, 60, 140)
    scores = {"peter": 0.0, "stewie": 0.0}
    for template in templates:
        base_h, base_w = template.edge.shape[:2]
        for scale in (0.32, 0.44, 0.60, 0.80):
            tw = max(20, int(round(base_w * scale)))
            th = max(20, int(round(base_h * scale)))
            if tw >= edge.shape[1] or th >= edge.shape[0]:
                continue
            tpl = cv2.resize(template.edge, (tw, th), interpolation=cv2.INTER_AREA)
            mask = cv2.resize(template.mask, (tw, th), interpolation=cv2.INTER_NEAREST) if template.mask is not None else None
            try:
                res = cv2.matchTemplate(edge, tpl, cv2.TM_CCORR_NORMED, mask=mask) if mask is not None else cv2.matchTemplate(edge, tpl, cv2.TM_CCORR_NORMED)
            except cv2.error:
                continue
            _, max_val, _, _ = cv2.minMaxLoc(res)
            scores[template.name] = max(scores[template.name], float(max_val))
    return scores


def classify_visible_speaker(frame: np.ndarray, templates: list[IdentityTemplate] | None = None) -> tuple[str, float] | None:
    height, width = frame.shape[:2]
    crop_y = int(round(height * 0.45))
    crop = frame[crop_y:height, :]
    if crop.size == 0:
        return None

    scores = {"peter": 0.0, "stewie": 0.0}

    lower_y = int(round(height * 0.52))
    x0 = int(round(width * 0.12))
    x1 = int(round(width * 0.88))
    center_lower = frame[lower_y:height, x0:x1]
    center_hsv = cv2.cvtColor(center_lower, cv2.COLOR_BGR2HSV)
    blue_suit = cv2.inRange(center_hsv, np.array([90, 50, 20]), np.array([125, 255, 135]))
    blue_suit = cv2.morphologyEx(blue_suit, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)), iterations=1)
    blue_area = int((blue_suit > 0).sum())
    if blue_area > max(7500, int(round(width * height * 0.007))):
        return "peter", min(2.0, blue_area / max(1.0, width * height * 0.025))

    light_face = cv2.inRange(center_hsv, np.array([0, 10, 145]), np.array([32, 135, 255]))
    gray_body = cv2.inRange(center_hsv, np.array([0, 0, 20]), np.array([180, 70, 170]))
    light_area = int((light_face > 0).sum())
    gray_area = int((gray_body > 0).sum())
    if light_area > max(6500, int(round(width * height * 0.008))) and gray_area > max(1800, int(round(width * height * 0.002))):
        return "stewie", min(2.0, (light_area + gray_area) / max(1.0, width * height * 0.04))

    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    ycrcb = cv2.cvtColor(crop, cv2.COLOR_BGR2YCrCb)
    hsv_skin = cv2.inRange(hsv, np.array([0, 25, 70]), np.array([28, 190, 255]))
    ycrcb_skin = cv2.inRange(ycrcb, np.array([0, 128, 72]), np.array([255, 180, 142]))
    skin = cv2.bitwise_and(hsv_skin, ycrcb_skin)
    kernel_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))
    kernel_open = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    skin = cv2.morphologyEx(skin, cv2.MORPH_CLOSE, kernel_close, iterations=2)
    skin = cv2.morphologyEx(skin, cv2.MORPH_OPEN, kernel_open, iterations=1)

    components = cv2.connectedComponentsWithStats(skin, 8)
    count, _labels, stats, _centroids = components
    best: tuple[int, int, int, int, int] | None = None
    min_area = max(1200, int(round(width * height * 0.0012)))
    for idx in range(1, count):
        x, y, w, h, area = [int(value) for value in stats[idx]]
        if area < min_area or w < 45 or h < 35:
            continue
        global_cy = crop_y + y + h / 2.0
        if global_cy < height * 0.50:
            continue
        if best is None or area > best[4]:
            best = (x, y, w, h, area)

    if best is not None:
        _x, _y, w, h, area = best
        aspect = float(w) / max(1.0, float(h))
        area_ratio = float(area) / float(width * height)
        if aspect >= 1.55:
            scores["stewie"] += min(0.75, area_ratio * 7.0 + (aspect - 1.55) * 0.45)
        elif 0.65 <= aspect <= 1.52:
            scores["peter"] += min(0.70, area_ratio * 7.0 + (1.52 - aspect) * 0.25)

    winner = "peter" if scores["peter"] >= scores["stewie"] else "stewie"
    loser = "stewie" if winner == "peter" else "peter"
    confidence = scores[winner] - scores[loser]
    if scores[winner] >= 0.45 and confidence >= 0.12:
        return winner, scores[winner]
    if templates:
        template_scores = template_identity_scores(frame, templates)
        scores["peter"] += max(0.0, (template_scores["peter"] - 0.20) * 5.0)
        scores["stewie"] += max(0.0, (template_scores["stewie"] - 0.20) * 5.0)
        winner = "peter" if scores["peter"] >= scores["stewie"] else "stewie"
        loser = "stewie" if winner == "peter" else "peter"
        confidence = scores[winner] - scores[loser]
        if scores[winner] >= 0.45 and confidence >= 0.12:
            return winner, scores[winner]
    return None


def detect_visual_speaker_tracks(
    original_path: str,
    width: int,
    height: int,
    duration: float,
    peter_template_path: str = "",
    stewie_template_path: str = "",
    layout: str = "normal",
) -> list[CharacterTrack]:
    cap = cv2.VideoCapture(original_path)
    if not cap.isOpened():
        return []
    templates = build_identity_templates(peter_template_path, stewie_template_path) if peter_template_path and stewie_template_path else []
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    step = max(1, int(round(fps * 0.25)))
    peter_hits: list[DetectionHit] = []
    stewie_hits: list[DetectionHit] = []
    frame_index = 0
    while True:
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        if frame_index % step == 0:
            sec = frame_index / fps
            if sec > duration + 0.5:
                break
            classified = classify_visible_speaker(frame, templates)
            if classified is not None:
                name, score = classified
                laid_out = speaker_layout_track(name, sec, sec + 0.25, width, height, duration, layout)
                hit = DetectionHit(sec=sec, score=score, x=laid_out.x, y=laid_out.y, w=laid_out.w, h=laid_out.h)
                if name == "stewie":
                    stewie_hits.append(hit)
                else:
                    peter_hits.append(hit)
        frame_index += 1
    cap.release()
    tracks = merge_seconds_to_tracks("peter", peter_hits, min_gap=0.55, end_pad=0.28) + merge_seconds_to_tracks(
        "stewie",
        stewie_hits,
        min_gap=0.55,
        end_pad=0.28,
    )
    return trim_overlapping_tracks(sorted(tracks, key=lambda item: (item.start, item.name)))


def ease_out_back(t: float) -> float:
    c1 = 1.70158
    c3 = c1 + 1.0
    return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2


def ease_out_cubic(t: float) -> float:
    return 1 - (1 - t) ** 3


def active_tracks(tracks: list[CharacterTrack], t: float) -> list[CharacterTrack]:
    return [track for track in tracks if track.start <= t <= track.end]


def resize_rgba(image: np.ndarray, w: int, h: int) -> np.ndarray:
    return cv2.resize(image, (w, h), interpolation=cv2.INTER_AREA)


def infer_border_background_alpha(bgr: np.ndarray) -> np.ndarray:
    h, w = bgr.shape[:2]
    mask = np.zeros((h + 2, w + 2), dtype=np.uint8)
    step = max(1, min(h, w) // 18)
    seeds: list[tuple[int, int]] = []
    for x in range(0, w, step):
        seeds.append((x, 0))
    side_limit = max(1, int(round(h * 0.92)))
    for y in range(0, side_limit, step):
        seeds.append((0, y))
        seeds.append((w - 1, y))
    seeds.extend([(0, 0), (w - 1, 0)])

    work = bgr.copy()
    flags = 4 | cv2.FLOODFILL_FIXED_RANGE | cv2.FLOODFILL_MASK_ONLY | (255 << 8)
    for seed in seeds:
        cv2.floodFill(work, mask, seed, (0, 0, 0), (30, 30, 30), (30, 30, 30), flags)

    background = mask[1 : h + 1, 1 : w + 1] > 0
    if float(background.mean()) < 0.03:
        return np.full((h, w), 255, dtype=np.uint8)
    alpha = np.where(background, 0, 255).astype(np.uint8)
    alpha = cv2.GaussianBlur(alpha, (0, 0), 0.75)
    alpha[alpha < 16] = 0
    alpha[alpha > 239] = 255
    return alpha


def protect_lower_dark_foreground(bgr: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    base = (alpha > 128).astype(np.uint8) * 255
    contours, _ = cv2.findContours(base, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return alpha
    contour = max(contours, key=cv2.contourArea)
    if cv2.contourArea(contour) < bgr.shape[0] * bgr.shape[1] * 0.08:
        return alpha
    hull = cv2.convexHull(contour)
    hull_mask = np.zeros_like(base)
    cv2.fillConvexPoly(hull_mask, hull, 255)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    yy = np.arange(bgr.shape[0])[:, None]
    lower_body = yy > int(round(bgr.shape[0] * 0.58))
    dark_pixels = gray < 92
    protected = alpha.copy()
    protected[(hull_mask > 0) & lower_body & dark_pixels] = 255
    return protected


def ensure_character_rgba(image: np.ndarray) -> np.ndarray:
    if image.ndim == 2:
        bgr = cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)
        alpha = infer_border_background_alpha(bgr)
        return np.dstack([bgr, alpha])
    if image.shape[2] == 4:
        return image
    if image.shape[2] == 3:
        alpha = infer_border_background_alpha(image)
        alpha = protect_lower_dark_foreground(image, alpha)
        return np.dstack([image, alpha])
    raise RuntimeError(f"Unsupported character asset channels: {image.shape}")


def trim_character_alpha(image: np.ndarray, padding: int = 4) -> np.ndarray:
    if image.shape[2] < 4:
        return image
    alpha = image[:, :, 3]
    ys, xs = np.where(alpha > 6)
    if len(xs) == 0 or len(ys) == 0:
        return image
    x0 = max(0, int(xs.min()) - padding)
    x1 = min(image.shape[1], int(xs.max()) + padding + 1)
    y0 = max(0, int(ys.min()) - padding)
    y1 = min(image.shape[0], int(ys.max()) + padding + 1)
    if x1 <= x0 or y1 <= y0:
        return image
    return image[y0:y1, x0:x1].copy()


def character_safe_bottom_y(frame_height: int) -> int:
    return max(1, int(round(float(frame_height) * CHARACTER_SAFE_BOTTOM_RATIO)))


def clamp_character_y(y: int, h: int, frame_height: int) -> int:
    safe_max_y = max(0, min(frame_height - h, character_safe_bottom_y(frame_height) - h))
    return max(0, min(safe_max_y, int(y)))


def peter_billboard_layout(
    frame_shape: tuple[int, int, int],
    asset_aspect: float,
    *,
    layout: str = "normal",
    scale_multiplier: float = 1.0,
) -> tuple[int, int, int, int]:
    frame_h, frame_w = frame_shape[:2]
    h = max(4, int(round(frame_h * 0.368 * max(0.2, float(scale_multiplier)))))
    w = max(4, int(round(h * asset_aspect)))
    if str(layout or "normal") == "swapped":
        x = int(round(frame_w * 0.906)) - w
    else:
        x = int(round(frame_w * 0.094))
    if x + w > frame_w:
        scale = (frame_w - x) / float(w)
        w = max(4, int(round(w * scale)))
        h = max(4, int(round(h * scale)))
    if x < 0:
        scale = (frame_w + x) / float(w)
        w = max(4, int(round(w * scale)))
        h = max(4, int(round(h * scale)))
        x = 0
    y = clamp_character_y(character_safe_bottom_y(frame_h) - h, h, frame_h)
    return x, y, w, h


def should_flip_peter_on_right(track_name: str, x: int, w: int, frame_width: int) -> bool:
    if str(track_name or "") != "peter":
        return False
    return x + w / 2.0 > frame_width / 2.0


def peter_asset_allows_horizontal_flip(asset_path: str) -> bool:
    """Keep readable branded Peter shirt lettering in its authored direction."""
    stem = Path(str(asset_path or "")).stem.casefold()
    return not any(brand in stem for brand in ("interviewcoder", "cluely", "dapital", "levels", "kled"))


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    if edge1 <= edge0:
        return (x >= edge1).astype(np.float32)
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def build_green_alpha(case_frame: np.ndarray) -> np.ndarray:
    frame = case_frame.astype(np.float32)
    key = np.array([0.0, 255.0, 0.0], dtype=np.float32)
    distance = np.linalg.norm(frame - key, axis=2)
    alpha = smoothstep(42.0, 118.0, distance)
    key_similarity = 1.0 - smoothstep(52.0, 132.0, distance)
    alpha = np.clip(alpha - 0.26 * key_similarity, 0.0, 1.0)
    alpha = cv2.GaussianBlur(alpha, (0, 0), 1.1)
    alpha[distance <= 24.0] = 0.0
    alpha[distance >= 136.0] = 1.0
    return np.clip(alpha, 0.0, 1.0)


def despill_green(case_frame: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    frame = case_frame.astype(np.float32)
    max_rb = np.maximum(frame[:, :, 0], frame[:, :, 2])
    spill = np.clip(frame[:, :, 1] - max_rb - 6.0, 0.0, 255.0)
    # Push near-key edge pixels away from green without touching opaque interior.
    edge_weight = np.clip(1.15 - alpha, 0.0, 1.0)
    spill_weight = np.clip(spill / 84.0, 0.0, 1.0) * edge_weight
    target_green = max_rb + 6.0
    frame[:, :, 1] = frame[:, :, 1] * (1.0 - spill_weight) + target_green * spill_weight
    return np.clip(frame, 0.0, 255.0).astype(np.uint8)


def draw_pop_ring(frame: np.ndarray, center: tuple[int, int], progress: float, color: tuple[int, int, int]) -> np.ndarray:
    if progress <= 0.0 or progress >= 1.0:
        return frame
    overlay = frame.copy()
    radius = int(18 + 42 * progress)
    thickness = max(1, int(6 * (1.0 - progress)))
    alpha = 0.35 * (1.0 - progress)
    cv2.circle(overlay, center, radius, color, thickness, cv2.LINE_AA)
    return cv2.addWeighted(overlay, alpha, frame, 1.0 - alpha, 0.0)


def draw_stewie_glow(frame: np.ndarray, bbox: tuple[int, int, int, int], entrance_progress: float) -> np.ndarray:
    x, y, w, h = bbox
    hand_x = int(x + 0.83 * w)
    hand_y = int(y + 0.62 * h)
    overlay = frame.copy()
    glow_alpha = 0.18 + 0.12 * max(0.0, 1.0 - entrance_progress)
    cv2.circle(overlay, (hand_x, hand_y), max(10, int(0.07 * h)), (255, 255, 120), -1, cv2.LINE_AA)
    cv2.circle(overlay, (hand_x + 8, hand_y - 10), max(7, int(0.045 * h)), (255, 255, 180), -1, cv2.LINE_AA)
    frame = cv2.addWeighted(overlay, glow_alpha, frame, 1.0 - glow_alpha, 0.0)
    if entrance_progress < 1.0:
        for idx, offset in enumerate(((-4, -22), (14, -28), (18, 8), (4, 18))):
            cx = hand_x + offset[0]
            cy = hand_y + offset[1] - int((1.0 - entrance_progress) * (8 + idx * 4))
            radius = max(2, int((0.02 + idx * 0.004) * h))
            alpha = 0.12 + 0.08 * (1.0 - entrance_progress)
            particle = frame.copy()
            cv2.circle(particle, (cx, cy), radius, (255, 255, 180), -1, cv2.LINE_AA)
            frame = cv2.addWeighted(particle, alpha, frame, 1.0 - alpha, 0.0)
    return frame


def alpha_blend(base: np.ndarray, overlay_rgba: np.ndarray, x: int, y: int, opacity: float = 1.0) -> None:
    if opacity <= 0:
        return
    h, w = overlay_rgba.shape[:2]
    x0 = max(0, x)
    y0 = max(0, y)
    x1 = min(base.shape[1], x + w)
    y1 = min(base.shape[0], y + h)
    if x0 >= x1 or y0 >= y1:
        return
    overlay_crop = overlay_rgba[y0 - y : y1 - y, x0 - x : x1 - x]
    if overlay_crop.shape[2] >= 4:
        alpha = (overlay_crop[:, :, 3:4].astype(np.float32) / 255.0) * float(opacity)
    else:
        alpha = np.full((*overlay_crop.shape[:2], 1), float(opacity), dtype=np.float32)
    base_region = base[y0:y1, x0:x1].astype(np.float32)
    overlay_rgb = overlay_crop[:, :, :3].astype(np.float32)
    blended = overlay_rgb * alpha + base_region * (1.0 - alpha)
    base[y0:y1, x0:x1] = blended.astype(np.uint8)


def _is_noop_grade(brightness: float, contrast: float, saturation: float, hue_deg: float = 0.0) -> bool:
    return abs(float(brightness or 0.0)) < 0.0001 and abs(float(contrast or 1.0) - 1.0) < 0.0001 and abs(float(saturation or 1.0) - 1.0) < 0.0001 and abs(float(hue_deg or 0.0)) < 0.01


def grade_bgr(image: np.ndarray, *, brightness: float = 0.0, contrast: float = 1.0, saturation: float = 1.0, hue_deg: float = 0.0) -> np.ndarray:
    if _is_noop_grade(brightness, contrast, saturation, hue_deg):
        return image
    contrast = max(0.75, min(1.25, float(contrast or 1.0)))
    brightness = max(-0.10, min(0.10, float(brightness or 0.0)))
    saturation = max(0.75, min(1.25, float(saturation or 1.0)))
    # PARKOURFORGE_DIVERSIFY_OPENING: bounded hue shift beside the existing
    # grade. 0.0 (every legacy caller) keeps the pixel math byte-identical.
    hue_deg = max(-3.0, min(3.0, float(hue_deg or 0.0)))
    adjusted = cv2.convertScaleAbs(image, alpha=contrast, beta=brightness * 255.0)
    if abs(saturation - 1.0) >= 0.0001 or abs(hue_deg) >= 0.01:
        hsv = cv2.cvtColor(adjusted, cv2.COLOR_BGR2HSV).astype(np.float32)
        if abs(saturation - 1.0) >= 0.0001:
            hsv[:, :, 1] = np.clip(hsv[:, :, 1] * saturation, 0, 255)
        if abs(hue_deg) >= 0.01:
            # OpenCV uint8 hue is 0-179 in 2° steps; wrap instead of clipping.
            hsv[:, :, 0] = (hsv[:, :, 0] + hue_deg / 2.0) % 180.0
        adjusted = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)
    return adjusted


def variation_from_args(args: argparse.Namespace) -> VisualVariation:
    return VisualVariation(
        # Production invariant (2026-07-16): the adapted B-roll crop is always
        # rendered at its original pixel size. Keep accepting the legacy CLI
        # option for compatibility, but never apply its scale.
        source_scale=1.0,
        source_x_offset_px=max(-80, min(80, int(args.source_x_offset_px or 0))),
        source_y_offset_px=max(-80, min(80, int(args.source_y_offset_px or 0))),
        source_brightness=max(-0.10, min(0.10, float(args.source_brightness or 0.0))),
        source_contrast=max(0.75, min(1.25, float(args.source_contrast or 1.0))),
        source_saturation=max(0.75, min(1.25, float(args.source_saturation or 1.0))),
        source_border_style=str(args.source_border_style or "none"),
        background_brightness=max(-0.10, min(0.10, float(args.background_brightness or 0.0))),
        background_contrast=max(0.75, min(1.25, float(args.background_contrast or 1.0))),
        background_saturation=max(0.75, min(1.25, float(args.background_saturation or 1.0))),
        background_hue_deg=max(-3.0, min(3.0, float(args.background_hue or 0.0))),
        peter_x_offset_px=max(-80, min(80, int(args.peter_x_offset_px or 0))),
        stewie_x_offset_px=max(-80, min(80, int(args.stewie_x_offset_px or 0))),
        character_y_offset_px=max(-80, min(80, int(args.character_y_offset_px or 0))),
        peter_drift_x_px=max(-40, min(40, int(args.peter_drift_x_px or 0))),
        peter_drift_y_px=max(-40, min(40, int(args.peter_drift_y_px or 0))),
        stewie_drift_x_px=max(-40, min(40, int(args.stewie_drift_x_px or 0))),
        stewie_drift_y_px=max(-40, min(40, int(args.stewie_drift_y_px or 0))),
        character_drift_period_sec=max(0.0, min(12.0, float(args.character_drift_period_sec or 0.0))),
        character_drift_phase=max(0.0, min(1.0, float(args.character_drift_phase or 0.0))),
    )


def character_drift_offset(
    track_name: str,
    t: float,
    track_start: float,
    entrance_progress: float,
    variation: VisualVariation | None,
) -> tuple[int, int]:
    if variation is None or float(variation.character_drift_period_sec or 0.0) <= 0.0:
        return 0, 0
    if track_name == "peter":
        amplitude_x = float(variation.peter_drift_x_px or 0)
        amplitude_y = float(variation.peter_drift_y_px or 0)
        speaker_phase = 0.0
    else:
        amplitude_x = float(variation.stewie_drift_x_px or 0)
        amplitude_y = float(variation.stewie_drift_y_px or 0)
        speaker_phase = 0.37
    if abs(amplitude_x) < 0.5 and abs(amplitude_y) < 0.5:
        return 0, 0
    period = max(0.8, float(variation.character_drift_period_sec))
    phase = float(variation.character_drift_phase or 0.0) + speaker_phase
    local_t = max(0.0, float(t) - float(track_start))
    angle = 2.0 * math.pi * (local_t / period + phase)
    weight = min(1.0, max(0.0, float(entrance_progress)))
    dx = math.sin(angle) * amplitude_x * weight
    dy = math.cos(angle * 0.83 + speaker_phase * math.pi) * amplitude_y * weight
    return int(round(dx)), int(round(dy))


def source_destination_rect(
    x: int,
    y: int,
    w: int,
    h: int,
    frame_width: int,
    frame_height: int,
    variation: VisualVariation | None,
) -> tuple[int, int, int, int]:
    if variation is None:
        return x, y, w, h
    # Production invariant (2026-07-16): preserve the adapted crop's exact
    # pixel size and aspect ratio. Legacy scale values are intentionally
    # ignored; shrinking can break the original framing just like enlarging.
    dst_w = max(2, min(frame_width, int(w)))
    dst_h = max(2, min(frame_height, int(h)))
    center_x = x + w / 2.0 + float(variation.source_x_offset_px or 0)
    center_y = y + h / 2.0 + float(variation.source_y_offset_px or 0)
    dst_x = int(round(center_x - dst_w / 2.0))
    dst_y = int(round(center_y - dst_h / 2.0))
    dst_x = max(0, min(frame_width - dst_w, dst_x))
    dst_y = max(0, min(frame_height - dst_h, dst_y))
    return dst_x, dst_y, dst_w, dst_h


def source_card_destination_rect(
    x: int,
    y: int,
    w: int,
    h: int,
    frame_width: int,
    frame_height: int,
) -> tuple[int, int, int, int]:
    """Keep fallback cards at the source crop's exact size and aspect ratio."""

    dst_x = max(0, min(frame_width - 2, int(x)))
    dst_y = max(0, min(frame_height - 2, int(y)))
    dst_w = max(2, min(frame_width - dst_x, int(w)))
    dst_h = max(2, min(frame_height - dst_y, int(h)))
    return dst_x, dst_y, dst_w, dst_h


def draw_source_border(frame: np.ndarray, x: int, y: int, w: int, h: int, style: str) -> np.ndarray:
    style = str(style or "none")
    if style == "none" or w <= 4 or h <= 4:
        return frame
    x1 = min(frame.shape[1] - 1, x + w - 1)
    y1 = min(frame.shape[0] - 1, y + h - 1)
    if style == "soft_shadow":
        overlay = frame.copy()
        shadow_pad = 7
        sx0 = max(0, x + 4)
        sy0 = max(0, y + 4)
        sx1 = min(frame.shape[1] - 1, x1 + shadow_pad)
        sy1 = min(frame.shape[0] - 1, y1 + shadow_pad)
        cv2.rectangle(overlay, (sx0, sy0), (sx1, sy1), (0, 0, 0), 12, cv2.LINE_AA)
        frame = cv2.addWeighted(overlay, 0.16, frame, 0.84, 0.0)
        cv2.rectangle(frame, (x, y), (x1, y1), (248, 248, 248), 1, cv2.LINE_AA)
        return frame
    if style == "thin_outline":
        cv2.rectangle(frame, (x, y), (x1, y1), (20, 20, 20), 3, cv2.LINE_AA)
        cv2.rectangle(frame, (x, y), (x1, y1), (246, 246, 246), 1, cv2.LINE_AA)
        return frame
    return frame


def circle_destination_geometry(
    source_circle: tuple[int, int, int],
    source_rect: tuple[int, int, int, int],
    destination_rect: tuple[int, int, int, int],
) -> tuple[int, int, int, int]:
    source_cx, source_cy, source_radius = source_circle
    source_x, source_y, source_w, source_h = source_rect
    dst_x, dst_y, dst_w, dst_h = destination_rect
    scale_x = float(dst_w) / float(max(1, source_w))
    scale_y = float(dst_h) / float(max(1, source_h))
    center_x = int(round(dst_x + (source_cx - source_x) * scale_x))
    center_y = int(round(dst_y + (source_cy - source_y) * scale_y))
    radius_x = max(1, int(round(source_radius * scale_x)))
    radius_y = max(1, int(round(source_radius * scale_y)))
    return center_x, center_y, radius_x, radius_y


def draw_circle_source_border(
    frame: np.ndarray,
    center_x: int,
    center_y: int,
    radius_x: int,
    radius_y: int,
    style: str,
) -> np.ndarray:
    style = str(style or "none")
    if style == "none":
        return frame
    axes = (max(1, radius_x), max(1, radius_y))
    if style == "soft_shadow":
        overlay = frame.copy()
        cv2.ellipse(
            overlay,
            (center_x + 4, center_y + 4),
            (axes[0] + 7, axes[1] + 7),
            0,
            0,
            360,
            (0, 0, 0),
            12,
            cv2.LINE_AA,
        )
        frame = cv2.addWeighted(overlay, 0.16, frame, 0.84, 0.0)
        cv2.ellipse(frame, (center_x, center_y), axes, 0, 0, 360, (248, 248, 248), 1, cv2.LINE_AA)
        return frame
    if style == "thin_outline":
        cv2.ellipse(frame, (center_x, center_y), axes, 0, 0, 360, (20, 20, 20), 3, cv2.LINE_AA)
        cv2.ellipse(frame, (center_x, center_y), axes, 0, 0, 360, (246, 246, 246), 1, cv2.LINE_AA)
    return frame


def paste_circle_source_region(
    out: np.ndarray,
    source_region: np.ndarray,
    source_rect: tuple[int, int, int, int],
    destination_rect: tuple[int, int, int, int],
    source_circle: tuple[int, int, int],
    border_style: str,
    source_alpha: np.ndarray | None = None,
) -> np.ndarray:
    dst_x, dst_y, dst_w, dst_h = destination_rect
    resized = (
        source_region
        if source_region.shape[1] == dst_w and source_region.shape[0] == dst_h
        else cv2.resize(source_region, (dst_w, dst_h), interpolation=cv2.INTER_AREA)
    )
    center_x, center_y, radius_x, radius_y = circle_destination_geometry(
        source_circle,
        source_rect,
        destination_rect,
    )
    out = draw_circle_source_border(
        out,
        center_x,
        center_y,
        radius_x,
        radius_y,
        border_style,
    )
    mask = np.zeros((dst_h, dst_w), dtype=np.uint8)
    cv2.ellipse(
        mask,
        (center_x - dst_x, center_y - dst_y),
        (radius_x, radius_y),
        0,
        0,
        360,
        255,
        -1,
        cv2.LINE_AA,
    )
    alpha = mask.astype(np.float32) / 255.0
    if source_alpha is not None:
        resized_source_alpha = (
            source_alpha
            if source_alpha.shape[:2] == (dst_h, dst_w)
            else cv2.resize(source_alpha, (dst_w, dst_h), interpolation=cv2.INTER_LINEAR)
        )
        alpha *= resized_source_alpha.astype(np.float32) / 255.0
    alpha = alpha[:, :, None]
    destination = out[dst_y : dst_y + dst_h, dst_x : dst_x + dst_w].astype(np.float32)
    blended = resized.astype(np.float32) * alpha + destination * (1.0 - alpha)
    out[dst_y : dst_y + dst_h, dst_x : dst_x + dst_w] = blended.astype(np.uint8)
    return out


def paste_source_region(
    out: np.ndarray,
    original_frame: np.ndarray,
    background: np.ndarray,
    x: int,
    y: int,
    w: int,
    h: int,
    variation: VisualVariation | None,
    source_circle: tuple[int, int, int] | None = None,
    source_alpha: np.ndarray | None = None,
    source_presentation: str = "",
) -> np.ndarray:
    source_rect = (x, y, w, h)
    region = original_frame[y : y + h, x : x + w]
    if region.size == 0:
        return out
    if str(source_presentation or "").strip().lower() == "source_card":
        card_variation = variation or VisualVariation()
        card_region = grade_bgr(
            region,
            brightness=card_variation.source_brightness,
            contrast=card_variation.source_contrast,
            saturation=card_variation.source_saturation,
        )
        # Source-card fallback is a presentation change, not authorization to
        # scale the source. Variant scale/offset must never enlarge or move it.
        dst_x, dst_y, dst_w, dst_h = source_card_destination_rect(
            x,
            y,
            w,
            h,
            out.shape[1],
            out.shape[0],
        )
        out = draw_source_border(out, dst_x, dst_y, dst_w, dst_h, "soft_shadow")
        if card_region.shape[:2] != (dst_h, dst_w):
            card_region = cv2.resize(
                card_region,
                (dst_w, dst_h),
                interpolation=cv2.INTER_AREA,
            )
        out[dst_y : dst_y + dst_h, dst_x : dst_x + dst_w] = card_region
        return draw_source_border(out, dst_x, dst_y, dst_w, dst_h, "thin_outline")
    if variation is None:
        if source_circle is not None:
            return paste_circle_source_region(
                out,
                region,
                source_rect,
                source_rect,
                source_circle,
                "none",
                source_alpha,
            )
        if source_alpha is not None:
            alpha = source_alpha.astype(np.float32) / 255.0
            if alpha.shape[:2] != (h, w):
                alpha = cv2.resize(alpha, (w, h), interpolation=cv2.INTER_LINEAR)
            alpha_3 = alpha[:, :, None]
            destination = out[y : y + h, x : x + w].astype(np.float32)
            blended = (
                region.astype(np.float32) * alpha_3
                + destination * (1.0 - alpha_3)
            )
            out[y : y + h, x : x + w] = blended.astype(np.uint8)
            return out
        out[y : y + h, x : x + w] = original_frame[y : y + h, x : x + w]
        return _replace_background_edges(out, original_frame, background, x, y, w, h)
    region = grade_bgr(
        region,
        brightness=variation.source_brightness,
        contrast=variation.source_contrast,
        saturation=variation.source_saturation,
    )
    dst_x, dst_y, dst_w, dst_h = source_destination_rect(x, y, w, h, out.shape[1], out.shape[0], variation)
    if source_circle is not None:
        return paste_circle_source_region(
            out,
            region,
            source_rect,
            (dst_x, dst_y, dst_w, dst_h),
            source_circle,
            variation.source_border_style,
            source_alpha,
        )
    out = draw_source_border(out, dst_x, dst_y, dst_w, dst_h, variation.source_border_style)
    resized = cv2.resize(region, (dst_w, dst_h), interpolation=cv2.INTER_AREA)
    if source_alpha is None:
        out[dst_y : dst_y + dst_h, dst_x : dst_x + dst_w] = resized
        geometry_is_identity = (
            abs(float(variation.source_scale) - 1.0) < 1e-6
            and int(variation.source_x_offset_px) == 0
            and int(variation.source_y_offset_px) == 0
        )
        if geometry_is_identity:
            out = _replace_background_edges(
                out,
                original_frame,
                background,
                x,
                y,
                w,
                h,
            )
        return out
    resized_alpha = cv2.resize(
        source_alpha,
        (dst_w, dst_h),
        interpolation=cv2.INTER_LINEAR,
    ).astype(np.float32) / 255.0
    alpha_3 = resized_alpha[:, :, None]
    destination = out[dst_y : dst_y + dst_h, dst_x : dst_x + dst_w].astype(np.float32)
    out[dst_y : dst_y + dst_h, dst_x : dst_x + dst_w] = (
        resized.astype(np.float32) * alpha_3
        + destination * (1.0 - alpha_3)
    ).astype(np.uint8)
    return out


def active_negative_character_regions(
    negative_profile: dict[str, object] | None,
    t: float,
) -> list[dict[str, object]]:
    if not negative_profile:
        return []
    regions: list[dict[str, object]] = []
    for track in list(negative_profile.get("character_tracks") or []):
        start = float(track.get("start", 0.0))
        end = float(track.get("end", start))
        if start <= t <= end:
            regions.extend(list(track.get("regions_norm") or []))
    return regions


def active_negative_tracking_regions(
    negative_profile: dict[str, object] | None,
    t: float,
) -> list[dict[str, object]]:
    regions = active_negative_character_regions(negative_profile, t)
    if not negative_profile:
        return regions
    for track in list(negative_profile.get("subtitle_tracks") or []):
        start = float(track.get("start", 0.0))
        end = float(track.get("end", start))
        band = track.get("band_norm")
        if start <= t <= end and isinstance(band, dict):
            regions.append({"shape": "rect", **band})
    return regions


def apply_negative_character_regions(
    out: np.ndarray,
    background: np.ndarray,
    regions: list[dict[str, object]],
) -> np.ndarray:
    if not regions:
        return out
    fh, fw = out.shape[:2]
    for region in regions:
        shape = str(region.get("shape") or "rect")
        if shape == "circle":
            cx = int(round(float(region.get("cx", 0.0)) * fw))
            cy = int(round(float(region.get("cy", 0.0)) * fh))
            radius = max(1, int(round(float(region.get("r", 0.0)) * min(fw, fh))))
            mask = np.zeros((fh, fw), dtype=np.uint8)
            cv2.circle(mask, (cx, cy), radius, 255, -1, cv2.LINE_AA)
            mask_3 = (mask[:, :, None].astype(np.float32) / 255.0)
            out = (out.astype(np.float32) * (1.0 - mask_3) + background.astype(np.float32) * mask_3).astype(np.uint8)
            continue

        x = max(0, min(fw - 1, int(round(float(region.get("x", 0.0)) * fw))))
        y = max(0, min(fh - 1, int(round(float(region.get("y", 0.0)) * fh))))
        w = max(1, int(round(float(region.get("w", 0.0)) * fw)))
        h = max(1, int(round(float(region.get("h", 0.0)) * fh)))
        x1 = min(fw, x + w)
        y1 = min(fh, y + h)
        if x < x1 and y < y1:
            out[y:y1, x:x1] = background[y:y1, x:x1]
    return out


def apply_character(
    frame: np.ndarray,
    t: float,
    track: CharacterTrack,
    asset_rgba: np.ndarray,
    *,
    character_layout: str = "normal",
    character_scale: float = 1.0,
    stewie_scale: float = 1.0,
    peter_scale: float = 1.0,
    peter_allow_horizontal_flip: bool = True,
    peter_x_offset_px: int = 0,
    stewie_x_offset_px: int = 0,
    character_y_offset_px: int = 0,
    visual_variation: VisualVariation | None = None,
) -> np.ndarray:
    duration_in = 0.32
    p_in = min(1.0, max(0.0, (t - track.start) / duration_in))
    base_scale = 1.25 if track.name == "peter" else 0.92
    scale = (0.82 + 0.18 * ease_out_back(p_in)) * base_scale
    opacity = ease_out_cubic(p_in)
    if t > track.end - 0.18:
        p_out = min(1.0, max(0.0, (track.end - t) / 0.18))
        opacity *= p_out
    per_character_scale = peter_scale if track.name == "peter" else stewie_scale
    scale_multiplier = max(0.2, float(character_scale) * float(per_character_scale))
    target_h = max(4, int(round(track.h * scale * scale_multiplier)))
    asset_h, asset_w = asset_rgba.shape[:2]
    aspect = float(asset_w) / float(asset_h or 1)
    drift_x, drift_y = character_drift_offset(track.name, t, track.start, p_in, visual_variation)
    if track.name == "peter":
        x, y, w, h = peter_billboard_layout(
            frame.shape,
            aspect,
            layout=character_layout,
            scale_multiplier=scale_multiplier,
        )
        x += int(peter_x_offset_px or 0)
        y += int(character_y_offset_px or 0)
        x += int(round((1.0 - p_in) * 20))
        y += int(round((1.0 - p_in) * 30))
        x += drift_x
        y += drift_y
        x = max(0, min(max(0, frame.shape[1] - w), x))
        y = clamp_character_y(y, h, frame.shape[0])
        ring_center = (x + w // 2, y + h // 2)
    else:
        h = target_h
        w = max(4, int(round(h * aspect)))
        frame_center = frame.shape[1] / 2.0
        track_center = track.x + track.w / 2.0
        placed_left = track_center < frame_center
        x_shift = int(round((1.0 - p_in) * (-18 if placed_left else 18)))
        y_shift = int(round((1.0 - p_in) * 26))
        x = track.x + (track.w - w) // 2 + x_shift
        y = track.y + (track.h - h) + y_shift
        x += int(stewie_x_offset_px or 0)
        y += int(character_y_offset_px or 0)
        x += drift_x
        y += drift_y
        side_margin = int(round(frame.shape[1] * 0.08))
        min_x = side_margin if placed_left else 0
        max_x = frame.shape[1] - w - (0 if placed_left else side_margin)
        max_x = max(min_x, max_x)
        x = max(min_x, min(max_x, x))
        y = clamp_character_y(y, h, frame.shape[0])
        ring_center = (x + w // 2, y + h // 2)

    asset = resize_rgba(asset_rgba, w, h)
    if peter_allow_horizontal_flip and should_flip_peter_on_right(
        track.name, x, w, frame.shape[1]
    ):
        asset = cv2.flip(asset, 1)
    if p_in < 1.0:
        ring_color = (255, 220, 120) if track.name == "stewie" else (220, 220, 255)
        frame = draw_pop_ring(frame, ring_center, p_in, ring_color)
    alpha_blend(frame, asset, x, y, opacity=opacity)
    if track.name == "stewie":
        frame = draw_stewie_glow(frame, (x, y, w, h), p_in)
    return frame


def composite_case_only(background: np.ndarray, case_frame: np.ndarray) -> np.ndarray:
    alpha = build_green_alpha(case_frame)
    foreground = despill_green(case_frame, alpha)
    alpha_3 = alpha[:, :, None]
    blended = foreground.astype(np.float32) * alpha_3 + background.astype(np.float32) * (1.0 - alpha_3)
    return np.clip(blended, 0.0, 255.0).astype(np.uint8)


class StandaloneBrollAssets:
    """Sequential reader for the materialized no-chroma B-roll package."""

    def __init__(self, ledger_path: str, hard_ad_manifest_path: str | None = None) -> None:
        payload = json.loads(Path(ledger_path).read_text(encoding="utf-8"))
        if int(payload.get("version") or 0) != BROLL_ASSET_LEDGER_VERSION:
            raise RuntimeError("Standalone B-roll ledger is missing or stale.")
        if payload.get("renderStrategy") != "standalone_image_video_assets_no_chroma_key":
            raise RuntimeError("Standalone B-roll ledger uses an unsupported render strategy.")
        self.protected_start_sec = payload.get("protectedHardAdStartSec")
        self.items: list[dict[str, object]] = []
        self.hard_ad_items: list[dict[str, object]] = []
        self.hard_ad_manifest_path = str(hard_ad_manifest_path or "")
        self.hard_ad_render_strategy = "none"
        self.hard_ad_character_scale_multiplier = 1.0
        self.body_asset_frames = 0
        self.hard_ad_frames = 0
        self.hard_ad_expected_frames = 0
        for raw in list(payload.get("items") or []):
            if not isinstance(raw, dict):
                continue
            item = dict(raw)
            asset_path = Path(str(item.get("assetPath") or ""))
            if not asset_path.is_file():
                raise RuntimeError(f"Standalone B-roll asset is missing: {asset_path}")
            self._open_media(item, asset_path)
            self.items.append(item)
        if not self.items:
            raise RuntimeError("Standalone B-roll package contains no body assets.")
        if hard_ad_manifest_path:
            self._load_hard_ad_manifest(hard_ad_manifest_path)

    def _open_media(self, item: dict[str, object], asset_path: Path) -> None:
        if item.get("mediaType") == "image":
            image = cv2.imread(str(asset_path), cv2.IMREAD_COLOR)
            if image is None:
                raise RuntimeError(f"Standalone B-roll image is unreadable: {asset_path}")
            item["image"] = image
            return
        if item.get("mediaType") == "video":
            cap = cv2.VideoCapture(str(asset_path))
            if not cap.isOpened():
                raise RuntimeError(f"Standalone B-roll video is unreadable: {asset_path}")
            item["capture"] = cap
            item["lastLocalSec"] = -1.0
            fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
            frame_count = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0)
            item["mediaFps"] = fps
            item["mediaDurationSec"] = frame_count / fps if fps > 0.0 and frame_count > 0.0 else 0.0
            return
        raise RuntimeError("Standalone B-roll asset has no media type.")

    def _load_hard_ad_manifest(self, manifest_path: str) -> None:
        payload = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
        manifest_contracts = {
            (2, "extracted_source_broll_timeline_recomposition_v1"): ["image", "video", "video"],
            (1, "curated_cluely_broll_timeline_recomposition_v1"): ["image", "image", "video"],
            (1, "curated_cluely_broll_timeline_recomposition_v2"): ["image", "image", "video"],
            (1, "curated_cluely_broll_timeline_recomposition_v3"): ["image", "image", "video"],
            (1, "curated_cluely_broll_timeline_recomposition_v4"): ["image", "image", "video"],
            (1, "curated_cluely_broll_timeline_recomposition_v5"): ["image", "video"],
        }
        contract_key = (
            int(payload.get("version") or 0),
            str(payload.get("visualStrategy") or ""),
        )
        expected_media_types = manifest_contracts.get(contract_key)
        if expected_media_types is None:
            raise RuntimeError("Hard-ad B-roll manifest does not describe extracted source assets.")
        if str(payload.get("visualStrategy") or "").startswith(
            "curated_cluely_broll_timeline_recomposition_"
        ):
            self.hard_ad_character_scale_multiplier = HARD_AD_CHARACTER_SCALE_MULTIPLIER
        raw_boundary = payload.get("hardAdStartSec")
        boundary = float(raw_boundary) if raw_boundary is not None else -1.0
        if boundary < 0.0 or self.protected_start_sec is None or abs(
            boundary - float(self.protected_start_sec)
        ) > 0.05:
            raise RuntimeError("Hard-ad B-roll manifest boundary does not match the body ledger.")
        assets = {
            str(item.get("id") or ""): dict(item)
            for item in list(payload.get("brollAssets") or [])
            if isinstance(item, dict) and str(item.get("id") or "")
        }
        windows = list(payload.get("productVisualWindows") or [])
        if len(assets) != len(expected_media_types) or len(windows) != len(expected_media_types):
            raise RuntimeError("Hard-ad B-roll package does not match its reviewed product-asset contract.")
        duration = float(payload.get("durationSec") or 0.0)
        if duration <= 0.0:
            raise RuntimeError("Hard-ad B-roll package duration is invalid.")
        media_types = sorted(str(item.get("mediaType") or "") for item in assets.values())
        if media_types != expected_media_types:
            raise RuntimeError("Hard-ad B-roll package media types are invalid.")
        timeline: list[tuple[float, float, dict[str, object]]] = []
        for raw_window in windows:
            if not isinstance(raw_window, dict):
                raise RuntimeError("Hard-ad B-roll window is invalid.")
            asset = assets.get(str(raw_window.get("brollId") or ""))
            if asset is None:
                raise RuntimeError("Hard-ad B-roll window references an unknown asset.")
            start_rel = float(raw_window.get("startSec") or 0.0)
            end_rel = float(raw_window.get("endSec") or 0.0)
            if start_rel < 0.0 or end_rel <= start_rel:
                raise RuntimeError("Hard-ad B-roll window has invalid timing.")
            timeline.append((start_rel, end_rel, asset))
        timeline.sort(key=lambda row: (row[0], row[1]))
        cursor = 0.0
        allow_intro_without_product = contract_key in {
            (1, "curated_cluely_broll_timeline_recomposition_v4"),
            (1, "curated_cluely_broll_timeline_recomposition_v5"),
        }
        for index, (start_rel, end_rel, _asset) in enumerate(timeline):
            if index == 0 and allow_intro_without_product:
                cursor = start_rel
            if abs(start_rel - cursor) > 0.02:
                raise RuntimeError("Hard-ad B-roll windows do not continuously cover the CTA.")
            cursor = end_rel
        if abs(cursor - duration) > 0.05:
            raise RuntimeError("Hard-ad B-roll windows do not cover the complete CTA duration.")
        for start_rel, end_rel, asset in timeline:
            start = boundary + start_rel
            end = boundary + end_rel
            item: dict[str, object] = {
                "id": str(asset.get("id") or ""),
                "mediaType": str(asset.get("mediaType") or ""),
                "assetPath": str(asset.get("path") or ""),
                "targetStartSec": start,
                "targetEndSec": end,
            }
            asset_path = Path(str(item["assetPath"]))
            if not asset_path.is_file():
                raise RuntimeError(f"Hard-ad B-roll asset is missing: {asset_path}")
            self._open_media(item, asset_path)
            self.hard_ad_items.append(item)
        self.hard_ad_render_strategy = (
            "minecraft_plus_reviewed_product_broll"
            if contract_key in {
                (1, "curated_cluely_broll_timeline_recomposition_v4"),
                (1, "curated_cluely_broll_timeline_recomposition_v5"),
            }
            else "minecraft_plus_extracted_product_broll"
        )

    def close(self) -> None:
        for item in self.items + self.hard_ad_items:
            cap = item.get("capture")
            if isinstance(cap, cv2.VideoCapture):
                cap.release()

    def _frame(self, item: dict[str, object], local_sec: float) -> np.ndarray | None:
        image = item.get("image")
        if isinstance(image, np.ndarray):
            return image
        cap = item.get("capture")
        if not isinstance(cap, cv2.VideoCapture):
            return None
        media_fps = float(item.get("mediaFps") or 0.0)
        media_duration = float(item.get("mediaDurationSec") or 0.0)
        frame_step = 1.0 / media_fps if media_fps > 0.0 else 0.04
        last_frame = item.get("lastFrame")
        if media_duration > 0.0 and local_sec >= max(0.0, media_duration - frame_step):
            if isinstance(last_frame, np.ndarray):
                return last_frame
            local_sec = max(0.0, media_duration - frame_step)
        last_local = float(item.get("lastLocalSec") or -1.0)
        if isinstance(last_frame, np.ndarray) and abs(local_sec - last_local) < 1e-4:
            return last_frame
        if last_local < 0.0 or local_sec < last_local or local_sec - last_local > 0.25:
            cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, local_sec) * 1000.0)
        ok, frame = cap.read()
        item["lastLocalSec"] = local_sec
        if ok and frame is not None:
            item["lastFrame"] = frame
            return frame
        return last_frame if isinstance(last_frame, np.ndarray) else None

    def composite(
        self,
        background: np.ndarray,
        original_frame: np.ndarray,
        t: float,
        variation: VisualVariation | None,
    ) -> tuple[np.ndarray, bool]:
        out = background.copy()
        accepted = False
        frame_height, frame_width = out.shape[:2]
        in_hard_ad = self.protected_start_sec is not None and t >= float(self.protected_start_sec)
        active_items = self.hard_ad_items if in_hard_ad else self.items
        if in_hard_ad and not active_items:
            raise RuntimeError("Extracted hard-ad B-roll assets are required for the protected tail.")
        expected_product_frame = False
        for item in active_items:
            start = float(item.get("targetStartSec") or 0.0)
            end = float(item.get("targetEndSec") or start)
            if not (start <= t < end):
                continue
            if in_hard_ad:
                expected_product_frame = True
            frame = self._frame(item, t - start)
            bbox = normalize_bbox(item.get("targetBbox"))
            if frame is None:
                continue
            if bbox is not None:
                x = max(0, min(frame_width - 1, int(round(bbox["x"] * frame_width))))
                y = max(0, min(frame_height - 1, int(round(bbox["y"] * frame_height))))
                width = max(2, min(frame_width - x, int(round(bbox["w"] * frame_width))))
                height = max(2, min(frame_height - y, int(round(bbox["h"] * frame_height))))
            else:
                asset_height, asset_width = frame.shape[:2]
                max_width = frame_width * 0.90
                max_height = frame_height * 0.34
                base_y = int(round(frame_height * 0.07)) + (
                    variation.source_y_offset_px if variation else 0
                )
                if in_hard_ad:
                    product_safe_bottom = int(
                        round(frame_height * HARD_AD_PRODUCT_SAFE_BOTTOM_RATIO)
                    )
                    max_height = min(
                        max_height,
                        max(
                            2,
                            product_safe_bottom
                            - base_y
                            - HARD_AD_PRODUCT_BORDER_CLEARANCE_PX,
                        ),
                    )
                fit_scale = min(max_width / max(1, asset_width), max_height / max(1, asset_height))
                fit_scale *= max(0.72, min(1.18, variation.source_scale if variation else 1.0))
                width = max(2, min(frame_width, int(round(asset_width * fit_scale))))
                height = max(2, min(frame_height, int(round(asset_height * fit_scale))))
                x = int(round((frame_width - width) / 2.0)) + (
                    variation.source_x_offset_px if variation else 0
                )
                y = base_y
                x = max(0, min(frame_width - width, x))
                y = max(0, min(frame_height - height, y))
            asset = grade_bgr(
                frame,
                brightness=(variation.source_brightness if variation else 0.0),
                contrast=(variation.source_contrast if variation else 1.0),
                saturation=(variation.source_saturation if variation else 1.0),
            )
            asset = cv2.resize(asset, (width, height), interpolation=cv2.INTER_AREA)
            # A clean rectangular media card is intentional; it avoids the
            # floating-fragment/green-screen look of per-region source pastes.
            out = draw_source_border(out, x, y, width, height, "soft_shadow")
            out[y : y + height, x : x + width] = asset
            out = draw_source_border(out, x, y, width, height, "thin_outline")
            accepted = True
        if expected_product_frame:
            self.hard_ad_expected_frames += 1
        if accepted and in_hard_ad:
            self.hard_ad_frames += 1
        elif accepted:
            self.body_asset_frames += 1
        return out, accepted


def _plan_row_for_time(rows: list[dict[str, object]], t: float) -> dict[str, object] | None:
    best_row: dict[str, object] | None = None
    best_delta = float("inf")
    for row in rows:
        try:
            delta = abs(float(row["time_sec"]) - t)
        except (KeyError, TypeError, ValueError):
            continue
        if delta < best_delta:
            best_row = row
            best_delta = delta
    return best_row


def _protected_text_panel_row(row: dict[str, object] | None) -> bool:
    if not isinstance(row, dict):
        return False
    reason_text = " ".join(str(row.get(key) or "") for key in ("reason", "notes")).lower()
    if not any(tag in reason_text for tag in RAW_KEEP_PROTECTED_REASON_TAGS):
        return False
    try:
        confidence = float(row.get("confidence"))
    except (TypeError, ValueError):
        return False
    # Plans carry confidence on either a 0-100 or 0-1 scale; both full-confidence
    # forms protect text/subtitle/caption panels from the background drop guard.
    return confidence >= 100.0 or 0.999 <= confidence <= 1.0


def _audit_material_provenance_row(row: dict[str, object] | None) -> bool:
    """Rows re-instated by the QA repair audit (material_present verified)."""
    if not isinstance(row, dict):
        return False
    reason_text = " ".join(str(row.get(key) or "") for key in ("reason", "notes"))
    return bool(RAW_KEEP_AUDIT_PROVENANCE_RE.search(reason_text))


def _raw_keep_rect_is_background(
    original_frame: np.ndarray,
    x: int,
    y: int,
    w: int,
    h: int,
    rows: list[dict[str, object]],
    t: float,
    check_state: dict[str, object] | None,
    debug_stats: dict[str, object] | None,
) -> bool:
    plan_row = _plan_row_for_time(rows, t)
    if _protected_text_panel_row(plan_row) or _audit_material_provenance_row(plan_row):
        return False
    quant = RAW_KEEP_BACKGROUND_CHECK_QUANT_PX
    rect_key = (x // quant, y // quant, w // quant, h // quant)
    if check_state is not None:
        checked_at = check_state.get("checked_at")
        if (
            check_state.get("rect_key") == rect_key
            and isinstance(checked_at, float)
            and 0.0 <= t - checked_at < RAW_KEEP_BACKGROUND_CHECK_INTERVAL_SEC
        ):
            return bool(check_state.get("is_background"))
    verdict = bool(is_false_positive_window(original_frame, x, y, w, h))
    if check_state is None:
        # No cadence state to count consecutive verdicts against; keep the
        # legacy single-verdict behavior.
        streak = RAW_KEEP_BACKGROUND_DROP_MIN_CONSECUTIVE_VERDICTS if verdict else 0
    else:
        previous_streak = (
            int(check_state.get("background_streak", 0) or 0)
            if check_state.get("rect_key") == rect_key
            else 0
        )
        streak = previous_streak + 1 if verdict else 0
    # A single background verdict is often a transient false positive; only
    # start dropping after two consecutive verdicts across the re-check cadence.
    is_background = verdict and streak >= RAW_KEEP_BACKGROUND_DROP_MIN_CONSECUTIVE_VERDICTS
    if check_state is not None:
        check_state["rect_key"] = rect_key
        check_state["checked_at"] = float(t)
        check_state["is_background"] = is_background
        check_state["background_streak"] = streak
    if is_background:
        _debug_increment(debug_stats, "dropped_background_keep_rects")
        _debug_append_sample(
            debug_stats,
            "dropped_background_keep_rect_samples",
            {
                "time_sec": round(float(t), 3),
                "rect": {"x": int(x), "y": int(y), "w": int(w), "h": int(h)},
            },
        )
    return is_background


def _sub_threshold_hold_rect(
    hold_state: dict[str, object] | None,
    center_x: float,
    center_y: float,
    frame_width: int,
    frame_height: int,
    bbox: dict[str, float] | None,
    t: float,
    debug_stats: dict[str, object] | None,
) -> tuple[int, int, int, int] | None:
    """Hold the previous accepted keep rect through a sub-threshold window.

    A fragment-sized keep rect usually means a legit panel mid scale-up/down
    animation; when the last accepted rect still contains the candidate
    center, keep pasting that rect instead of blinking to background. Without
    a containing previous rect the outright fragment rejection stands.
    """
    if hold_state is None:
        return None
    rect = hold_state.get("rect")
    if not (isinstance(rect, tuple) and len(rect) == 4):
        return None
    x, y, w, h = (int(rect[0]), int(rect[1]), int(rect[2]), int(rect[3]))
    if rect_is_release_blocking_fragment(x, y, w, h, frame_width, frame_height):
        return None
    if not (x <= center_x <= x + w and y <= center_y <= y + h):
        return None
    _debug_increment(debug_stats, "small_rect_hold_frames")
    _debug_append_sample(
        debug_stats,
        "small_rect_hold_samples",
        {
            "time_sec": round(float(t), 3),
            "bbox": _bbox_debug_payload(bbox),
            "held_rect": {"x": x, "y": y, "w": w, "h": h},
        },
    )
    return (x, y, w, h)


def _intersect_bbox(a: dict[str, float] | None, b: dict[str, float] | None) -> dict[str, float] | None:
    if a is None:
        return b
    if b is None:
        return a
    x0 = max(float(a["x"]), float(b["x"]))
    y0 = max(float(a["y"]), float(b["y"]))
    x1 = min(float(a["x"]) + float(a["w"]), float(b["x"]) + float(b["w"]))
    y1 = min(float(a["y"]) + float(a["h"]), float(b["y"]) + float(b["h"]))
    if x1 - x0 <= 0.0 or y1 - y0 <= 0.0:
        return None
    return {"x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0}


def parse_subtitle_blur_windows(plan_payload: dict[str, object]) -> list[dict[str, float]]:
    """Plan key "subtitle_blur_windows": blur the sub-rect (layerBox
    intersected with region) of the pasted source content during [start,end].
    Entries: {type, start, end, regionIndex, region:{x,y,w,h}, layerBox:{x,y,w,h}}
    with all coords normalized 0-1. Absent/empty key -> [] (zero cost)."""
    windows: list[dict[str, float]] = []
    for entry in list(plan_payload.get("subtitle_blur_windows") or []):
        if not isinstance(entry, dict):
            continue
        try:
            start = float(entry.get("start"))
            end = float(entry.get("end"))
        except (TypeError, ValueError):
            continue
        if end <= start:
            continue
        target = _intersect_bbox(normalize_bbox(entry.get("layerBox")), normalize_bbox(entry.get("region")))
        if target is None or target["w"] <= 0.0 or target["h"] <= 0.0:
            continue
        windows.append(
            {
                "start": start,
                "end": end,
                "x": float(target["x"]),
                "y": float(target["y"]),
                "w": float(target["w"]),
                "h": float(target["h"]),
            }
        )
    return windows


def apply_subtitle_blur_windows(
    out: np.ndarray,
    windows: list[dict[str, float]],
    t: float,
) -> np.ndarray:
    if not windows:
        return out
    fh, fw = out.shape[:2]
    for window in windows:
        if not (float(window["start"]) <= t <= float(window["end"])):
            continue
        rect = _region_rect_px(
            {"shape": "rect", "x": window["x"], "y": window["y"], "w": window["w"], "h": window["h"]},
            fw,
            fh,
        )
        if rect is None:
            continue
        x, y, w, h = rect
        # Blur a padded ROI so the feathered edge has room, then blend back
        # through a 3px-blurred mask so the boundary is not a hard line.
        pad = 8
        rx0 = max(0, x - pad)
        ry0 = max(0, y - pad)
        rx1 = min(fw, x + w + pad)
        ry1 = min(fh, y + h + pad)
        roi = out[ry0:ry1, rx0:rx1]
        if roi.size == 0:
            continue
        sigma = max(1.0, SUBTITLE_BLUR_SIGMA_FRAME_HEIGHT_RATIO * float(fh))
        ksize = int(2 * round(3.0 * sigma) + 1)
        blurred = cv2.GaussianBlur(roi, (ksize, ksize), sigma)
        mask = np.zeros(roi.shape[:2], dtype=np.float32)
        mask[y - ry0 : y - ry0 + h, x - rx0 : x - rx0 + w] = 1.0
        mask = cv2.GaussianBlur(mask, (0, 0), SUBTITLE_BLUR_FEATHER_SIGMA_PX)
        mask_3 = mask[:, :, None]
        out[ry0:ry1, rx0:rx1] = (
            blurred.astype(np.float32) * mask_3 + roi.astype(np.float32) * (1.0 - mask_3)
        ).astype(np.uint8)
    return out


def composite_from_plan(
    background: np.ndarray,
    original_frame: np.ndarray,
    rows: list[dict[str, object]],
    t: float,
    negative_profile: dict[str, object] | None = None,
    override_rows: list[dict[str, object]] | None = None,
    variation: VisualVariation | None = None,
    hold_state: dict[str, object] | None = None,
    max_hold_frames: int = 0,
    raw_keep_check_state: dict[str, object] | None = None,
    transition_state: dict[str, object] | None = None,
    debug_stats: dict[str, object] | None = None,
    mask_provider: SourceMaskProvider | None = None,
    region_tracker: TemporalRegionTracker | None = None,
    frame_index: int = 0,
) -> tuple[np.ndarray, bool]:
    out = background.copy()
    override = resolve_override(override_rows or [], t)
    if override is not None:
        action, bbox, use_refiner = override
    else:
        action, bbox = resolve_action(rows, t, source_frame=original_frame, transition_state=transition_state)
        use_refiner = action_uses_refiner(action)
    accepted = False
    accepted_rect: tuple[int, int, int, int] | None = None
    keep_requested = is_keep_action(action)
    rejection_reason = ""
    frame_height, frame_width = original_frame.shape[:2]
    active_negative_regions = active_negative_character_regions(negative_profile, t)
    planned_regions = None if override is not None else plan_source_regions(rows, t, frame_width, frame_height)
    if planned_regions is not None:
        prepared_regions: list[tuple[PlannedSourceRegion, int, int, int, int, str]] = []
        tracking_requests: list[RegionTrackRequest] = []
        for index, planned in enumerate(planned_regions):
            px, py, pw, ph = planned.x, planned.y, planned.w, planned.h
            if planned.shape != "circle" and planned.presentation != "source_card":
                px, py, pw, ph = trim_confirmed_frame_edge_overhang(
                    original_frame,
                    px,
                    py,
                    pw,
                    ph,
                )
            track_key = (
                f"{index}:{planned.shape}:{planned.mask_ref}:"
                f"{planned.presentation}"
            )
            allow_refine = (
                planned.shape != "circle"
                and not planned.mask_ref
                and planned.presentation != "source_card"
            )
            prepared_regions.append((planned, px, py, pw, ph, track_key))
            tracking_requests.append(
                RegionTrackRequest(
                    key=track_key,
                    rect=(px, py, pw, ph),
                    allow_refine=allow_refine,
                )
            )
        tracked_results = {}
        if region_tracker is not None:
            negative_rects = [
                rect
                for rect in (
                    _region_rect_px(region, frame_width, frame_height)
                    for region in active_negative_tracking_regions(negative_profile, t)
                    if isinstance(region, dict)
                )
                if rect is not None
            ]
            tracked_results = region_tracker.update(
                original_frame,
                tracking_requests,
                negative_rects=negative_rects,
            )
        for planned, px, py, pw, ph, track_key in prepared_regions:
            tracked = tracked_results.get(track_key)
            if tracked is not None:
                if tracked.applied:
                    px, py, pw, ph = tracked.rect
                    _debug_increment(debug_stats, "temporal_region_applied_frames")
                    if tracked.negative_clamped:
                        _debug_increment(debug_stats, "temporal_region_negative_clamps")
                    _debug_append_sample(
                        debug_stats,
                        "temporal_region_samples",
                        {
                            "time_sec": round(float(t), 3),
                            "key": track_key,
                            "rect": [px, py, pw, ph],
                            "confidence": tracked.confidence,
                            "edge_confidence": tracked.edge_confidence,
                            "flow_confidence": tracked.flow_confidence,
                            "negative_clamped": tracked.negative_clamped,
                        },
                    )
                elif tracked.would_apply:
                    _debug_increment(debug_stats, "temporal_region_shadow_candidates")
                    if tracked.negative_clamped:
                        _debug_increment(debug_stats, "temporal_region_shadow_negative_clamps")
                    _debug_append_sample(
                        debug_stats,
                        "temporal_region_shadow_samples",
                        {
                            "time_sec": round(float(t), 3),
                            "key": track_key,
                            "candidate_rect": list(tracked.candidate_rect or tracked.rect),
                            "plan_rect": [px, py, pw, ph],
                            "confidence": tracked.confidence,
                            "edge_confidence": tracked.edge_confidence,
                            "flow_confidence": tracked.flow_confidence,
                            "negative_clamped": tracked.negative_clamped,
                        },
                    )
                elif tracked.confidence < 0.5:
                    _debug_increment(debug_stats, "temporal_region_plan_fallback_frames")
            source_alpha: np.ndarray | None = None
            if planned.mask_ref:
                if mask_provider is None:
                    if planned.mask_required:
                        raise RequiredSourceMaskMissing(
                            f"Region requires source-mask track {planned.mask_ref}, "
                            "but no --mask-manifest was provided."
                        )
                else:
                    full_alpha = mask_provider.alpha_for(
                        planned.mask_ref,
                        frame_index,
                        (frame_height, frame_width),
                        required=planned.mask_required,
                    )
                    if full_alpha is not None:
                        source_alpha = full_alpha[py : py + ph, px : px + pw]
                        _debug_increment(debug_stats, "masked_source_region_frames")
            out = paste_source_region(
                out,
                original_frame,
                background,
                px,
                py,
                pw,
                ph,
                variation,
                None if planned.presentation == "source_card" else planned.circle,
                source_alpha,
                planned.presentation,
            )
            if planned.presentation == "source_card":
                _debug_increment(debug_stats, "safe_fallback_source_cards")
        if len(planned_regions) > 1:
            _debug_increment(debug_stats, "multi_region_paste_frames")
        _debug_increment(debug_stats, "shape_accurate_plan_paste_frames")
        out = apply_negative_character_regions(out, background, active_negative_regions)
        return out, bool(planned_regions)
    if region_tracker is not None:
        region_tracker.update(original_frame, [])

    if keep_requested:
        if bbox is None:
            rejection_reason = "missing_bbox"
        elif bbox_is_release_blocking_fragment(bbox):
            accepted_rect = _sub_threshold_hold_rect(
                hold_state,
                (float(bbox["x"]) + float(bbox["w"]) / 2.0) * frame_width,
                (float(bbox["y"]) + float(bbox["h"]) / 2.0) * frame_height,
                frame_width,
                frame_height,
                bbox,
                t,
                debug_stats,
            )
            if accepted_rect is None:
                rejection_reason = "blocking_bbox"
        elif use_refiner:
            resolved = resolve_material_window(original_frame, bbox)
            if resolved is None:
                rejection_reason = "refiner_rejected"
            else:
                x, y, w, h = resolved
                if rect_is_release_blocking_fragment(x, y, w, h, frame_width, frame_height):
                    accepted_rect = _sub_threshold_hold_rect(
                        hold_state, x + w / 2.0, y + h / 2.0, frame_width, frame_height, bbox, t, debug_stats
                    )
                    if accepted_rect is None:
                        rejection_reason = "blocking_refined_rect"
                else:
                    accepted_rect = (x, y, w, h)
        else:
            x, y, w, h = bbox_to_pixels(bbox, frame_width, frame_height)
            if rect_is_release_blocking_fragment(x, y, w, h, frame_width, frame_height):
                accepted_rect = _sub_threshold_hold_rect(
                    hold_state, x + w / 2.0, y + h / 2.0, frame_width, frame_height, bbox, t, debug_stats
                )
                if accepted_rect is None:
                    rejection_reason = "blocking_raw_rect"
            elif override is None and _raw_keep_rect_is_background(
                original_frame, x, y, w, h, rows, t, raw_keep_check_state, debug_stats
            ):
                rejection_reason = "background_raw_rect"
            else:
                accepted_rect = (x, y, w, h)

    if accepted_rect is not None:
        x, y, w, h = accepted_rect
        out = paste_source_region(out, original_frame, background, x, y, w, h, variation)
        accepted = True
        if hold_state is not None:
            hold_state["rect"] = accepted_rect
            hold_state["frames_left"] = max(0, int(max_hold_frames))
    elif keep_requested:
        _debug_increment(debug_stats, "keep_request_failures")
        held = False
        rect = hold_state.get("rect") if hold_state is not None else None
        frames_left = int(hold_state.get("frames_left", 0) or 0) if hold_state is not None else 0
        if (
            isinstance(rect, tuple)
            and len(rect) == 4
            and frames_left > 0
            and not rect_is_release_blocking_fragment(int(rect[0]), int(rect[1]), int(rect[2]), int(rect[3]), original_frame.shape[1], original_frame.shape[0])
        ):
            x, y, w, h = (int(rect[0]), int(rect[1]), int(rect[2]), int(rect[3]))
            out = paste_source_region(out, original_frame, background, x, y, w, h, variation)
            accepted = True
            held = True
            if hold_state is not None:
                hold_state["frames_left"] = frames_left - 1
            _debug_increment(debug_stats, "held_source_frames")
            _debug_append_sample(
                debug_stats,
                "held_source_frame_samples",
                {
                    "time_sec": round(float(t), 3),
                    "reason": rejection_reason,
                    "action": str(action),
                    "bbox": _bbox_debug_payload(bbox if isinstance(bbox, dict) else None),
                    "held_rect": {"x": x, "y": y, "w": w, "h": h},
                },
            )
        if not held:
            _debug_increment(debug_stats, "rejected_keep_frames")
            _debug_append_sample(
                debug_stats,
                "dropped_keep_frame_samples",
                {
                    "time_sec": round(float(t), 3),
                    "reason": rejection_reason,
                    "action": str(action),
                    "bbox": _bbox_debug_payload(bbox if isinstance(bbox, dict) else None),
                },
            )
    elif hold_state is not None:
        hold_state["frames_left"] = 0

    if accepted:
        out = apply_negative_character_regions(out, background, active_negative_regions)
    return out, accepted


def main() -> int:
    args = parse_args()
    negative_profile: dict[str, object] | None = None
    if args.negative_profile:
        negative_profile = require_negative_profile(
            Path(args.negative_profile),
            source_path=Path(args.original),
            purpose="Minecraft compositor",
        )
    original_meta = ffprobe_json(args.original)
    case_meta = ffprobe_json(args.case_only)
    bg_meta = ffprobe_json(args.minecraft)

    case_stream = case_meta["streams"][0]
    width = int(case_stream["width"])
    height = int(case_stream["height"])
    # Plan/asset mode follows the original source timeline. The case-only file
    # is retained only as a compatibility and diagnostic artifact.
    timeline_meta = original_meta if args.plan or args.broll_ledger else case_meta
    timeline_stream = next(
        (stream for stream in timeline_meta["streams"] if stream.get("width") and stream.get("height")),
        timeline_meta["streams"][0],
    )
    fps_text = timeline_stream["r_frame_rate"]
    fps_num, fps_den = fps_text.split("/")
    fps = float(fps_num) / (float(fps_den) or 1.0)
    duration = float(timeline_meta["format"]["duration"])
    bg_duration = float(bg_meta["format"]["duration"])

    if args.background_start_sec is not None:
        max_start = max(0.0, bg_duration - duration - 0.05)
        start = min(max(0.0, float(args.background_start_sec)), max_start)
    else:
        start = pick_background_start(bg_duration, duration, args.seed)
    bg_clip = prepare_background_clip(args.minecraft, duration, start, width, height, fps)
    bg_clip_saved_path = args.background_output or bg_clip
    if args.background_output:
        os.makedirs(os.path.dirname(args.background_output), exist_ok=True)
        subprocess.run(
            ["cp", bg_clip, args.background_output],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    plan_rows: list[dict[str, object]] | None = None
    subtitle_blur_windows: list[dict[str, float]] = []
    compose_debug_stats: dict[str, object] = {}
    if args.plan:
        plan_payload = json.loads(Path(args.plan).read_text(encoding="utf-8"))
        plan_rows = plan_rows_from_payload(plan_payload, compose_debug_stats)
        subtitle_blur_windows = parse_subtitle_blur_windows(plan_payload)
    standalone_assets = (
        StandaloneBrollAssets(args.broll_ledger, args.hard_ad_manifest)
        if args.broll_ledger
        else None
    )
    mask_provider: SourceMaskProvider | None = None
    if args.mask_manifest:
        mask_provider = SourceMaskProvider(args.mask_manifest)
    character_layout = str(args.character_layout or "normal")
    character_scale = max(0.2, float(args.character_scale or 1.0))
    stewie_scale = max(0.2, float(args.stewie_scale or 1.0))
    peter_scale = max(0.2, float(args.peter_scale or 1.0))
    visual_variation = variation_from_args(args)
    min_expected_ratio = 0.18 if duration >= 20.0 else 0.10

    raw_tracks: list[CharacterTrack] = []
    profile_tracks = labelled_profile_tracks(negative_profile, width, height, duration, character_layout)
    explicit_tracks = explicit_speaker_track_tracks(args.speaker_track, width, height, duration, character_layout)
    explicit_ratio = track_coverage_ratio(explicit_tracks, duration)
    if explicit_tracks and explicit_ratio >= 0.05:
        track_source = "explicit_speaker_track"
        tracks = explicit_tracks
    else:
        stewie_tracks = detect_stewie_tracks(args.original, args.stewie_template)
        peter_tracks = detect_peter_tracks(args.original, args.peter_template)
        raw_tracks = sorted(stewie_tracks + peter_tracks, key=lambda item: (item.start, item.name))
        track_source = "template_match" if raw_tracks else ("negative_profile_labels" if profile_tracks else "visual_speaker_fallback")
        tracks = speaker_layout_tracks(raw_tracks, width, height, duration, character_layout) if raw_tracks else profile_tracks

    raw_coverage_ratio = track_coverage_ratio(tracks, duration)
    fallback_reason = ""

    if raw_coverage_ratio < min_expected_ratio:
        fallback_reason = f"{track_source}_low_coverage:{raw_coverage_ratio:.3f}"
        fallback_speaker = dominant_track_speaker(tracks or raw_tracks or profile_tracks)
        subtitle_tracks = subtitle_fallback_tracks(args.subtitle_track, width, height, duration, fallback_speaker, character_layout)
        subtitle_ratio = track_coverage_ratio(subtitle_tracks, duration)
        if subtitle_tracks and subtitle_ratio > raw_coverage_ratio and (
            has_two_speaker_coverage(subtitle_tracks, duration) or not has_two_speaker_coverage(tracks, duration)
        ):
            tracks = subtitle_tracks
            track_source = "subtitle_dialog_fallback"
            raw_coverage_ratio = subtitle_ratio

    if raw_coverage_ratio < min_expected_ratio:
        visual_tracks = detect_visual_speaker_tracks(
            args.original,
            width,
            height,
            duration,
            args.peter_template,
            args.stewie_template,
            character_layout,
        )
        visual_ratio = track_coverage_ratio(visual_tracks, duration)
        if visual_tracks and visual_ratio > raw_coverage_ratio:
            tracks = visual_tracks
            track_source = "visual_speaker_fallback"
            raw_coverage_ratio = visual_ratio

    if not tracks:
        track_source = "none"
        raise RuntimeError("No character speaker tracks resolved; refusing to render a video without Peter/Stewie.")

    if duration >= 20.0 and track_coverage_ratio(tracks, duration) < 0.05:
        raise RuntimeError("Character speaker tracks cover too little of the video; refusing to render a mostly characterless result.")

    override_rows: list[dict[str, object]] = []
    if args.overrides:
        override_payload = json.loads(Path(args.overrides).read_text(encoding="utf-8"))
        override_rows = sorted(override_payload.get("overrides", []), key=lambda item: float(item["start_sec"]))

    source_cap = cv2.VideoCapture(
        args.original if plan_rows is not None or standalone_assets is not None else args.case_only
    )
    bg_cap = cv2.VideoCapture(bg_clip)
    if not source_cap.isOpened() or not bg_cap.isOpened():
        raise RuntimeError("Failed to open source/background video")

    stewie_asset = cv2.imread(args.stewie_asset, cv2.IMREAD_UNCHANGED)
    peter_asset = cv2.imread(args.peter_asset, cv2.IMREAD_UNCHANGED)
    if stewie_asset is None or peter_asset is None:
        raise RuntimeError("Failed to load character asset(s)")
    stewie_asset = ensure_character_rgba(stewie_asset)
    peter_asset = ensure_character_rgba(peter_asset)
    stewie_asset = trim_character_alpha(stewie_asset)
    peter_asset = trim_character_alpha(peter_asset)

    fd, silent_path = tempfile.mkstemp(suffix="_compose.mp4")
    os.close(fd)
    Path(silent_path).unlink(missing_ok=True)
    writer = cv2.VideoWriter(silent_path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
    if not writer.isOpened():
        raise RuntimeError("Failed to create output writer")

    frame_index = 0
    accepted_plan_frames = 0
    hold_state: dict[str, object] = {"rect": None, "frames_left": 0}
    raw_keep_check_state: dict[str, object] = {}
    transition_snap_state: dict[str, object] = {}
    region_tracker = TemporalRegionTracker() if plan_rows is not None else None
    max_hold_frames = min(3, max(1, int(round(fps * 0.1))))
    last_time_sec = -1.0
    last_bg_frame: np.ndarray | None = None
    hard_ad_character_frames = 0
    peter_allow_horizontal_flip = peter_asset_allows_horizontal_flip(args.peter_asset)
    hard_ad_character_scale_multiplier = (
        standalone_assets.hard_ad_character_scale_multiplier
        if standalone_assets is not None
        else 1.0
    )
    while True:
        t = read_frame_time_sec(source_cap, frame_index, fps, last_time_sec)
        ok_source, source_frame = source_cap.read()
        if not ok_source or source_frame is None:
            break
        last_time_sec = t
        ok_bg, bg_frame = bg_cap.read()
        if ok_bg and bg_frame is not None:
            bg_frame = grade_bgr(
                bg_frame,
                brightness=visual_variation.background_brightness,
                contrast=visual_variation.background_contrast,
                saturation=visual_variation.background_saturation,
                hue_deg=visual_variation.background_hue_deg,
            )
            last_bg_frame = bg_frame
        elif last_bg_frame is not None:
            # Hold the last background frame instead of truncating the output
            # when the background clip runs out before the source does.
            bg_frame = last_bg_frame
            _debug_increment(compose_debug_stats, "held_background_frames")
        else:
            break

        if standalone_assets is not None:
            frame, accepted = standalone_assets.composite(
                bg_frame,
                source_frame,
                t,
                visual_variation,
            )
            if accepted:
                accepted_plan_frames += 1
        elif plan_rows is not None:
            frame, accepted = composite_from_plan(
                bg_frame,
                source_frame,
                plan_rows,
                t,
                negative_profile=negative_profile,
                override_rows=override_rows,
                variation=visual_variation,
                hold_state=hold_state,
                max_hold_frames=max_hold_frames,
                raw_keep_check_state=raw_keep_check_state,
                transition_state=transition_snap_state,
                debug_stats=compose_debug_stats,
                mask_provider=mask_provider,
                region_tracker=region_tracker,
                frame_index=frame_index,
            )
            if accepted:
                accepted_plan_frames += 1
                if subtitle_blur_windows:
                    frame = apply_subtitle_blur_windows(frame, subtitle_blur_windows, t)
        else:
            frame = composite_case_only(bg_frame, source_frame)
        frame_tracks = active_tracks(tracks, t)
        in_hard_ad_timeline = bool(
            standalone_assets is not None
            and standalone_assets.protected_start_sec is not None
            and t >= float(standalone_assets.protected_start_sec)
        )
        if in_hard_ad_timeline and frame_tracks:
            hard_ad_character_frames += 1
        for track in frame_tracks:
            asset = stewie_asset if track.name == "stewie" else peter_asset
            frame = apply_character(
                frame,
                t,
                track,
                asset,
                character_layout=character_layout,
                character_scale=(
                    character_scale * hard_ad_character_scale_multiplier
                    if in_hard_ad_timeline
                    else character_scale
                ),
                stewie_scale=stewie_scale,
                peter_scale=peter_scale,
                peter_allow_horizontal_flip=peter_allow_horizontal_flip,
                peter_x_offset_px=visual_variation.peter_x_offset_px,
                stewie_x_offset_px=visual_variation.stewie_x_offset_px,
                character_y_offset_px=visual_variation.character_y_offset_px,
                visual_variation=visual_variation,
            )
        writer.write(frame)
        frame_index += 1

    source_cap.release()
    bg_cap.release()
    if standalone_assets is not None:
        standalone_assets.close()
    writer.release()

    if (standalone_assets is not None or (plan_rows is not None and plan_has_keep_rows(plan_rows))) and accepted_plan_frames <= 0:
        raise RuntimeError("Scene plan did not composite any b-roll/source regions; refusing to render a background-only video.")

    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    mux_audio(args.original, silent_path, args.output)

    if args.debug_json:
        payload = {
            "background_start_sec": start,
            "duration_sec": duration,
            "tracks": [track.__dict__ for track in tracks],
            "track_source": track_source,
            "track_coverage_sec": track_coverage_sec(tracks, duration),
            "track_coverage_ratio": track_coverage_ratio(tracks, duration),
            "speaker_duration_sec": speaker_duration_totals(tracks),
            "raw_template_track_count": len(raw_tracks),
            "raw_template_coverage_ratio": track_coverage_ratio(speaker_layout_tracks(raw_tracks, width, height, duration, character_layout), duration),
            "profile_track_count": len(profile_tracks),
            "explicit_speaker_track_count": len(explicit_tracks),
            "fallback_reason": fallback_reason,
            "speaker_track": args.speaker_track,
            "subtitle_track": args.subtitle_track,
            "plan_row_count": len(plan_rows or []),
            "accepted_plan_frames": accepted_plan_frames,
            "broll_render_strategy": (
                "standalone_image_video_assets_no_chroma_key"
                if standalone_assets is not None
                else ("direct_source_plan" if plan_rows is not None else "legacy_green_key")
            ),
            "standalone_body_asset_frames": (
                standalone_assets.body_asset_frames if standalone_assets is not None else 0
            ),
            "standalone_hard_ad_frames": (
                standalone_assets.hard_ad_frames if standalone_assets is not None else 0
            ),
            "hard_ad_manifest": (
                standalone_assets.hard_ad_manifest_path if standalone_assets is not None else ""
            ),
            "hard_ad_render_strategy": (
                standalone_assets.hard_ad_render_strategy if standalone_assets is not None else "none"
            ),
            "hard_ad_character_frames": hard_ad_character_frames,
            "hard_ad_expected_frames": (
                standalone_assets.hard_ad_expected_frames if standalone_assets is not None else 0
            ),
            "source_mask_manifest": args.mask_manifest,
            "masked_source_region_frames": int(
                compose_debug_stats.get("masked_source_region_frames", 0) or 0
            ),
            "safe_fallback_source_card_frames": int(
                compose_debug_stats.get("safe_fallback_source_cards", 0) or 0
            ),
            "source_card_geometry_policy": "original_pixels_no_scale_or_offset",
            "temporal_region_tracking": {
                "enabled": bool(region_tracker and region_tracker.enabled),
                "mode": region_tracker.mode if region_tracker is not None else "off",
                "analysis_max_dimension": (
                    region_tracker.analysis_max_dimension
                    if region_tracker is not None
                    else None
                ),
                "min_confidence": (
                    region_tracker.min_confidence if region_tracker is not None else None
                ),
                "max_inset_ratio": (
                    region_tracker.max_inset_ratio if region_tracker is not None else None
                ),
                "applied_frames": int(
                    compose_debug_stats.get("temporal_region_applied_frames", 0) or 0
                ),
                "plan_fallback_frames": int(
                    compose_debug_stats.get("temporal_region_plan_fallback_frames", 0) or 0
                ),
                "negative_clamps": int(
                    compose_debug_stats.get("temporal_region_negative_clamps", 0) or 0
                ),
                "samples": compose_debug_stats.get("temporal_region_samples", []),
                "shadow_candidates": int(
                    compose_debug_stats.get("temporal_region_shadow_candidates", 0) or 0
                ),
                "shadow_negative_clamps": int(
                    compose_debug_stats.get("temporal_region_shadow_negative_clamps", 0) or 0
                ),
                "shadow_samples": compose_debug_stats.get(
                    "temporal_region_shadow_samples", []
                ),
            },
            "max_source_hold_frames": max_hold_frames if plan_rows is not None else 0,
            "short_full_green_gap_count": int(compose_debug_stats.get("short_full_green_gap_count", 0) or 0),
            "short_full_green_gaps": compose_debug_stats.get("short_full_green_gaps", []),
            "smoothed_short_full_green_gap_count": int(compose_debug_stats.get("smoothed_short_full_green_gap_count", 0) or 0),
            "smoothed_short_full_green_gaps": compose_debug_stats.get("smoothed_short_full_green_gaps", []),
            "remaining_short_full_green_gaps": short_full_green_row_gaps(plan_rows or []),
            "bridged_single_row_dropouts": int(compose_debug_stats.get("bridged_single_row_dropouts", 0) or 0),
            "rect_locked_runs": int(compose_debug_stats.get("rect_locked_runs", 0) or 0),
            "rect_locked_rows": int(compose_debug_stats.get("rect_locked_rows", 0) or 0),
            "small_rect_hold_frames": int(compose_debug_stats.get("small_rect_hold_frames", 0) or 0),
            "small_rect_hold_samples": compose_debug_stats.get("small_rect_hold_samples", []),
            "keep_request_failures": int(compose_debug_stats.get("keep_request_failures", 0) or 0),
            "held_source_frames": int(compose_debug_stats.get("held_source_frames", 0) or 0),
            "held_source_frame_samples": compose_debug_stats.get("held_source_frame_samples", []),
            "rejected_keep_frames": int(compose_debug_stats.get("rejected_keep_frames", 0) or 0),
            "dropped_keep_frame_samples": compose_debug_stats.get("dropped_keep_frame_samples", []),
            "dropped_background_keep_rects": int(compose_debug_stats.get("dropped_background_keep_rects", 0) or 0),
            "dropped_background_keep_rect_samples": compose_debug_stats.get("dropped_background_keep_rect_samples", []),
            "held_background_frames": int(compose_debug_stats.get("held_background_frames", 0) or 0),
            "background_clip": bg_clip_saved_path,
            "negative_profile": args.negative_profile,
            "character_layout": character_layout,
            "character_scale": character_scale,
            "hard_ad_character_scale_multiplier": hard_ad_character_scale_multiplier,
            "stewie_scale": stewie_scale,
            "peter_scale": peter_scale,
            "peter_horizontal_flip_allowed": peter_allow_horizontal_flip,
            "source_transform": {
                "scale": visual_variation.source_scale,
                "xOffsetPx": visual_variation.source_x_offset_px,
                "yOffsetPx": visual_variation.source_y_offset_px,
                "brightness": visual_variation.source_brightness,
                "contrast": visual_variation.source_contrast,
                "saturation": visual_variation.source_saturation,
                "border": visual_variation.source_border_style,
            },
            "background_grade": {
                "brightness": visual_variation.background_brightness,
                "contrast": visual_variation.background_contrast,
                "saturation": visual_variation.background_saturation,
                # Key only present under PARKOURFORGE_DIVERSIFY_OPENING so
                # flag-off debug artifacts stay byte-identical.
                **(
                    {"hueDeg": visual_variation.background_hue_deg}
                    if abs(visual_variation.background_hue_deg) >= 0.01
                    else {}
                ),
            },
            "character_offset": {
                "peterXOffsetPx": visual_variation.peter_x_offset_px,
                "stewieXOffsetPx": visual_variation.stewie_x_offset_px,
                "yOffsetPx": visual_variation.character_y_offset_px,
            },
            "character_motion": {
                "peterDriftXPx": visual_variation.peter_drift_x_px,
                "peterDriftYPx": visual_variation.peter_drift_y_px,
                "stewieDriftXPx": visual_variation.stewie_drift_x_px,
                "stewieDriftYPx": visual_variation.stewie_drift_y_px,
                "periodSec": visual_variation.character_drift_period_sec,
                "phase": visual_variation.character_drift_phase,
            },
            "frame_count": frame_index,
            "fps": fps,
            "original_width": width,
            "original_height": height,
        }
        Path(args.debug_json).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    os.unlink(silent_path)
    if os.path.exists(bg_clip) and bg_clip != bg_clip_saved_path:
        os.unlink(bg_clip)
    elif not args.background_output and os.path.exists(bg_clip):
        os.unlink(bg_clip)
    print(args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
