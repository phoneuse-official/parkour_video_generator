"""Conservatively refine semantic B-roll boxes to visible pixel cards.

The semantic planner is useful for finding *what* matters, but its rectangles
are not reliable crop boundaries.  In particular, a lower-third screenshot can
be partially overlapped by a broad model box that also includes the template
character and gameplay.  This module only changes geometry when a long,
axis-aligned card can be proved from the source pixels.  Broad top panels use a
separate content-presence proof that accepts dark UI, light pages, and colorful
video cards while rejecting blank gameplay transitions.  It never invents
material when proof is absent.
"""

from __future__ import annotations

import copy
import json
import math
import uuid
from pathlib import Path
from typing import Any

import cv2
import numpy as np


PIXEL_REGION_REFINEMENT_VERSION = 1


def _finite(value: object, default: float = 0.0) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return parsed if math.isfinite(parsed) else default


def _rect(region: dict[str, Any]) -> tuple[float, float, float, float] | None:
    if str(region.get("shape") or "rect").strip().lower() != "rect":
        return None
    x = _finite(region.get("x"), -1.0)
    y = _finite(region.get("y"), -1.0)
    width = _finite(region.get("w"), -1.0)
    height = _finite(region.get("h"), -1.0)
    if x < 0.0 or y < 0.0 or width <= 0.0 or height <= 0.0:
        return None
    right = min(1.0, x + width)
    bottom = min(1.0, y + height)
    if right <= x or bottom <= y:
        return None
    return x, y, right, bottom


def _intersection_area(
    left: tuple[float, float, float, float],
    right: tuple[float, float, float, float],
) -> float:
    return max(0.0, min(left[2], right[2]) - max(left[0], right[0])) * max(
        0.0, min(left[3], right[3]) - max(left[1], right[1])
    )


def _eligible_visual_card(region: dict[str, Any]) -> bool:
    bounds = _rect(region)
    if bounds is None:
        return False
    x0, y0, x1, y1 = bounds
    width, height = x1 - x0, y1 - y0
    return (
        0.10 <= width <= 0.75
        and 0.025 <= height <= 0.40
        and (y0 + y1) / 2.0 >= 0.45
        and width * height >= 0.006
    )


def _full_width_panel_presence(frame: np.ndarray, region: dict[str, Any]) -> dict[str, Any] | None:
    bounds = _rect(region)
    if bounds is None:
        return None
    x0, y0, x1, y1 = bounds
    if x1 - x0 < 0.75 or y0 > 0.20 or y1 - y0 > 0.55:
        return None
    height, width = frame.shape[:2]
    px0 = max(0, min(width - 1, int(round(x0 * width))))
    py0 = max(0, min(height - 1, int(round(y0 * height))))
    px1 = max(px0 + 1, min(width, int(round(x1 * width))))
    py1 = max(py0 + 1, min(height, int(round(y1 * height))))
    roi = frame[py0:py1, px0:px1]
    if not roi.size:
        return None
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    value = hsv[:, :, 2]
    saturation = hsv[:, :, 1]
    dark_fraction = float(np.mean(value <= 58))
    light_canvas_fraction = float(np.mean((value >= 185) & (saturation <= 105)))
    authored_canvas_fraction = max(dark_fraction, light_canvas_fraction)
    frame_gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    gray = frame_gray[py0:py1, px0:px1]
    edge_fraction = float(np.mean(cv2.Canny(gray, 60, 160) > 0))
    structure_variance = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    boundary_contrast = _boundary_contrast(frame_gray, bounds)
    strongest_boundary = max(boundary_contrast.values(), default=0.0)
    has_authored_structure = edge_fraction >= 0.012 or structure_variance >= 12.0
    # Wide authored panels in this pipeline normally have either a dark UI
    # canvas or a light page/slide canvas. Requiring one of those neutral
    # canvases avoids hard-coding the Videotto sample's dark theme and keeps
    # white web pages/data slides eligible. A colorful gameplay-only region
    # has neither. A canvas must also contain enough authored structure (text,
    # cards, icons, or illustration edges), which rejects a bright blank game
    # sky that would otherwise look like a white page by color alone.
    return {
        "present": has_authored_structure
        and (authored_canvas_fraction >= 0.45 or strongest_boundary >= 15.0),
        "darkFraction": round(dark_fraction, 6),
        "lightCanvasFraction": round(light_canvas_fraction, 6),
        "authoredCanvasFraction": round(authored_canvas_fraction, 6),
        "edgeFraction": round(edge_fraction, 6),
        "structureVariance": round(structure_variance, 6),
        "boundaryContrast": boundary_contrast,
        "strongestBoundary": round(strongest_boundary, 6),
        "method": "full_width_neutral_canvas_presence_v2",
    }


def _longest_run(row: np.ndarray) -> tuple[int, int, int] | None:
    indexes = np.flatnonzero(row)
    if not indexes.size:
        return None
    breaks = np.where(np.diff(indexes) > 1)[0]
    starts = np.r_[0, breaks + 1]
    ends = np.r_[breaks, indexes.size - 1]
    lengths = indexes[ends] - indexes[starts] + 1
    selected = int(np.argmax(lengths))
    return (
        int(indexes[starts[selected]]),
        int(indexes[ends[selected]]) + 1,
        int(lengths[selected]),
    )


def _merge_row_runs(
    rows: list[tuple[int, int, int]],
    *,
    max_gap: int,
    x_tolerance: int,
) -> list[list[tuple[int, int, int]]]:
    groups: list[list[tuple[int, int, int]]] = []
    for row in rows:
        compatible: list[tuple[int, int]] = []
        for index, previous in enumerate(groups):
            prev_y, prev_x0, prev_x1 = previous[-1]
            gap = row[0] - prev_y
            if (
                0 <= gap <= max_gap
                and abs(row[1] - prev_x0) <= x_tolerance
                and abs(row[2] - prev_x1) <= x_tolerance
            ):
                compatible.append((gap, index))
        if not compatible:
            groups.append([row])
            continue
        _gap, selected = min(compatible)
        groups[selected].append(row)
    return groups


def _boundary_contrast(
    gray: np.ndarray,
    candidate: tuple[float, float, float, float],
) -> dict[str, float]:
    height, width = gray.shape[:2]
    x0 = max(0, min(width - 1, int(round(candidate[0] * width))))
    y0 = max(0, min(height - 1, int(round(candidate[1] * height))))
    x1 = max(x0 + 1, min(width, int(round(candidate[2] * width))))
    y1 = max(y0 + 1, min(height, int(round(candidate[3] * height))))
    pad = max(2, min(6, int(round(min(width, height) * 0.004))))
    inner_x0 = x0 + int(round((x1 - x0) * 0.10))
    inner_x1 = x1 - int(round((x1 - x0) * 0.10))
    inner_y0 = y0 + int(round((y1 - y0) * 0.15))
    inner_y1 = y1 - int(round((y1 - y0) * 0.15))
    result: dict[str, float] = {}
    if y0 >= pad and inner_x1 > inner_x0:
        result["top"] = abs(
            float(gray[y0 : y0 + pad, inner_x0:inner_x1].mean())
            - float(gray[y0 - pad : y0, inner_x0:inner_x1].mean())
        )
    if y1 + pad <= height and inner_x1 > inner_x0:
        result["bottom"] = abs(
            float(gray[y1 - pad : y1, inner_x0:inner_x1].mean())
            - float(gray[y1 : y1 + pad, inner_x0:inner_x1].mean())
        )
    if x0 >= pad and inner_y1 > inner_y0:
        result["left"] = abs(
            float(gray[inner_y0:inner_y1, x0 : x0 + pad].mean())
            - float(gray[inner_y0:inner_y1, x0 - pad : x0].mean())
        )
    if x1 + pad <= width and inner_y1 > inner_y0:
        result["right"] = abs(
            float(gray[inner_y0:inner_y1, x1 - pad : x1].mean())
            - float(gray[inner_y0:inner_y1, x1 : x1 + pad].mean())
        )
    return result


def refine_axis_aligned_light_card_region(
    frame: np.ndarray,
    region: dict[str, Any],
) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """Return a pixel-proved card rect and audit evidence, or ``None``.

    This detector intentionally targets a narrow class: light, axis-aligned
    screenshot/search-result cards.  It uses long per-row runs rather than a
    single connected component so a nearby white character cannot merge into
    the card and enlarge the crop.
    """

    bounds = _rect(region)
    if bounds is None or frame is None or not frame.size or not _eligible_visual_card(region):
        return None, {"accepted": False, "reason": "ineligible_region"}
    frame_height, frame_width = frame.shape[:2]
    x0, y0, x1, y1 = bounds
    width, height = x1 - x0, y1 - y0

    search_x0 = max(0, int(math.floor((x0 - width * 0.25) * frame_width)))
    search_x1 = min(frame_width, int(math.ceil((x1 + width * 0.25) * frame_width)))
    search_y0 = max(0, int(math.floor((y0 - height * 0.50) * frame_height)))
    search_y1 = min(frame_height, int(math.ceil((y1 + height * 0.50) * frame_height)))
    if search_x1 - search_x0 < 8 or search_y1 - search_y0 < 8:
        return None, {"accepted": False, "reason": "empty_search_window"}

    roi = frame[search_y0:search_y1, search_x0:search_x1]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    # Low-saturation, high-value pixels describe white/light UI cards while
    # excluding the colorful Minecraft plate.  Horizontal closing reconnects
    # text-shaped holes without joining a separate character across the card.
    light = ((hsv[:, :, 2] >= 185) & (hsv[:, :, 1] <= 105)).astype(np.uint8)
    dark = (hsv[:, :, 2] <= 58).astype(np.uint8)
    # Keep the bridge narrower than the typical visible gap between a template
    # hand and the card; large text holes are handled by vertical row grouping.
    kernel_width = max(5, min(15, int(round(frame_width * 0.010)) | 1))
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (kernel_width, 3))
    masks = {
        "light": cv2.morphologyEx(light, cv2.MORPH_CLOSE, kernel),
        "dark": cv2.morphologyEx(dark, cv2.MORPH_CLOSE, kernel),
    }
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)

    min_run_px = max(24, int(round(max(0.28, width * 0.58) * frame_width)))
    candidates: list[tuple[float, dict[str, Any], dict[str, Any]]] = []
    original_area = max(1e-9, width * height)
    for polarity, mask in masks.items():
        row_runs: list[tuple[int, int, int]] = []
        for local_y in range(mask.shape[0]):
            run = _longest_run(mask[local_y])
            if run is None or run[2] < min_run_px:
                continue
            row_runs.append((local_y + search_y0, run[0] + search_x0, run[1] + search_x0))
        groups = _merge_row_runs(
            row_runs,
            # A title can occupy several complete scanlines.  Treat that bounded
            # opposite-polarity band as an interior hole in one card.
            max_gap=max(5, int(round(frame_height * 0.050))),
            x_tolerance=max(8, int(round(frame_width * 0.10))),
        )
        for group in groups:
            if len(group) < max(8, int(round(frame_height * 0.018))):
                continue
            left = float(np.median([item[1] for item in group])) / frame_width
            right = float(np.median([item[2] for item in group])) / frame_width
            top = float(group[0][0]) / frame_height
            bottom = float(group[-1][0] + 1) / frame_height
            candidate = (
                max(0.0, left),
                max(0.0, top),
                min(1.0, right),
                min(1.0, bottom),
            )
            candidate_width = candidate[2] - candidate[0]
            candidate_height = candidate[3] - candidate[1]
            candidate_area = candidate_width * candidate_height
            if candidate_width < 0.12 or candidate_height < 0.025 or candidate_area < 0.006:
                continue
            intersection = _intersection_area(bounds, candidate)
            if intersection / max(candidate_area, 1e-9) < 0.12:
                continue
            if intersection / original_area < 0.06:
                continue
            aspect = candidate_width / max(candidate_height, 1e-9)
            if not 1.15 <= aspect <= 14.0:
                continue
            boundary = _boundary_contrast(gray, candidate)
            contrasts = sorted(boundary.values(), reverse=True)
            # A patch of sky/floor can form long runs, but it does not have the
            # two hard, axis-aligned boundaries of an authored card.
            if len(contrasts) < 2 or contrasts[0] < 60.0 or contrasts[1] < 15.0:
                continue
            center_distance = abs((candidate[0] + candidate[2] - x0 - x1) / 2.0) + abs(
                (candidate[1] + candidate[3] - y0 - y1) / 2.0
            )
            score = (
                candidate_area * 5.0
                + intersection / original_area
                + intersection / candidate_area
                - center_distance * 0.2
            )
            result = {
                **copy.deepcopy(region),
                "shape": "rect",
                "x": round(candidate[0], 6),
                "y": round(candidate[1], 6),
                "w": round(candidate_width, 6),
                "h": round(candidate_height, 6),
                "pixel_refined": True,
                "pixel_refinement_method": f"axis_aligned_{polarity}_card_runs_v1",
            }
            evidence = {
                "accepted": True,
                "polarity": polarity,
                "score": round(score, 6),
                "rowCount": len(group),
                "boundaryContrast": boundary,
                "original": {"x": x0, "y": y0, "w": width, "h": height},
                "refined": {
                    "x": result["x"],
                    "y": result["y"],
                    "w": result["w"],
                    "h": result["h"],
                },
            }
            candidates.append((score, result, evidence))
    if not candidates:
        return None, {"accepted": False, "reason": "no_confident_card"}
    _score, selected, evidence = max(candidates, key=lambda item: item[0])
    return selected, evidence


def refine_broll_plan_regions(
    *,
    source: Path,
    plan_path: Path,
    protected_start_sec: float | None,
) -> dict[str, Any]:
    """Refine eligible frame-plan regions in place with an atomic write."""

    payload = json.loads(plan_path.read_text(encoding="utf-8"))
    frames = [row for row in list(payload.get("frames") or []) if isinstance(row, dict)]
    if not frames or not source.is_file():
        return {"version": PIXEL_REGION_REFINEMENT_VERSION, "changed": 0, "attempted": 0, "events": []}
    cap = cv2.VideoCapture(str(source))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open source for pixel-region refinement: {source}")
    changed = 0
    attempted = 0
    events: list[dict[str, Any]] = []
    protected = _finite(protected_start_sec, float("inf"))
    try:
        for row_index, row in enumerate(frames):
            timestamp = _finite(row.get("time_sec"))
            if timestamp >= protected - 1e-6:
                continue
            regions = [item for item in list(row.get("regions_norm") or []) if isinstance(item, dict)]
            if not regions:
                continue
            cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, timestamp) * 1000.0)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            updated: list[dict[str, Any]] = []
            row_changed = False
            for region_index, region in enumerate(regions):
                presence = _full_width_panel_presence(frame, region)
                if presence is not None:
                    event = {
                        "timeSec": round(timestamp, 3),
                        "rowIndex": row_index,
                        "regionIndex": region_index,
                        "accepted": bool(presence["present"]),
                        **presence,
                    }
                    events.append(event)
                    if presence["present"] or not (
                        region.get("safe_fallback_id") or region.get("presentation") == "source_card"
                    ):
                        updated.append(region)
                    else:
                        changed += 1
                        row_changed = True
                        event["omitted"] = True
                    attempted += 1
                    continue
                if not _eligible_visual_card(region):
                    updated.append(region)
                    continue
                attempted += 1
                refined, evidence = refine_axis_aligned_light_card_region(frame, region)
                events.append(
                    {
                        "timeSec": round(timestamp, 3),
                        "rowIndex": row_index,
                        "regionIndex": region_index,
                        **evidence,
                    }
                )
                if refined is None:
                    # Recovery/source-admission rectangles are model-generated
                    # guesses.  Once selected for pixel verification they must
                    # prove an authored card; otherwise retaining the guess is
                    # exactly how gameplay/character fragments leak.  Ordinary
                    # authored regions remain untouched when proof is absent.
                    if region.get("safe_fallback_id") or region.get("presentation") == "source_card":
                        changed += 1
                        row_changed = True
                        events[-1]["omitted"] = True
                    else:
                        updated.append(region)
                    continue
                updated.append(refined)
                row_changed = row_changed or refined != region
                changed += int(refined != region)
            if row_changed:
                row["regions_norm"] = updated
                if not updated:
                    row["action"] = "full_green"
                    row["bbox_norm"] = None
                rects = [_rect(item) for item in updated]
                rects = [item for item in rects if item is not None]
                if rects:
                    left = min(item[0] for item in rects)
                    top = min(item[1] for item in rects)
                    right = max(item[2] for item in rects)
                    bottom = max(item[3] for item in rects)
                    row["bbox_norm"] = {
                        "x": round(left, 6),
                        "y": round(top, 6),
                        "w": round(right - left, 6),
                        "h": round(bottom - top, 6),
                    }
                note = str(row.get("notes") or "").strip()
                row["notes"] = f"{note} | pixel-boundary-refined-v1".strip(" |")
    finally:
        cap.release()
    result = {
        "version": PIXEL_REGION_REFINEMENT_VERSION,
        "changed": changed,
        "attempted": attempted,
        "events": events,
    }
    if changed:
        payload["frames"] = frames
        payload["pixel_region_refinement"] = result
        staged = plan_path.with_name(f".{plan_path.name}.{uuid.uuid4().hex}.pixel-refine.tmp")
        staged.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        staged.replace(plan_path)
    return result


__all__ = [
    "PIXEL_REGION_REFINEMENT_VERSION",
    "refine_axis_aligned_light_card_region",
    "refine_broll_plan_regions",
]
