#!/usr/bin/env python3

from __future__ import annotations


VALID_LAYOUT_TYPES = {
    "top_window",
    "center_window",
    "mixed_panel",
    "full_frame",
    "transition",
    "no_material",
    "unknown",
}
VALID_TRANSITION_RISKS = {"low", "medium", "high", "unknown"}


def clamp_bbox(bbox: dict[str, float] | None) -> dict[str, float] | None:
    if bbox is None:
        return None
    x = max(0.0, min(1.0, float(bbox["x"])))
    y = max(0.0, min(1.0, float(bbox["y"])))
    w = max(0.0, min(1.0 - x, float(bbox["w"])))
    h = max(0.0, min(1.0 - y, float(bbox["h"])))
    return {"x": round(x, 6), "y": round(y, 6), "w": round(w, 6), "h": round(h, 6)}


def bbox_area(bbox: dict[str, float] | None) -> float:
    if not bbox:
        return 0.0
    return max(0.0, float(bbox["w"])) * max(0.0, float(bbox["h"]))


def bbox_edges(bbox: dict[str, float]) -> tuple[float, float, float, float]:
    left = float(bbox["x"])
    top = float(bbox["y"])
    right = left + float(bbox["w"])
    bottom = top + float(bbox["h"])
    return left, top, right, bottom


def bbox_from_edges(left: float, top: float, right: float, bottom: float) -> dict[str, float] | None:
    return clamp_bbox({"x": left, "y": top, "w": right - left, "h": bottom - top})


def normalize_layout_type(value: object) -> str:
    text = str(value or "").strip().lower()
    return text if text in VALID_LAYOUT_TYPES else "unknown"


def normalize_transition_risk(value: object) -> str:
    text = str(value or "").strip().lower()
    return text if text in VALID_TRANSITION_RISKS else "unknown"


def note_text(value: object) -> str:
    return str(value or "").strip().lower()


def polluted_note(note: str) -> bool:
    return any(
        token in note
        for token in (
            "subtitle",
            "captions",
            "caption",
            "polluted",
            "character",
            "peter",
            "stewie",
            "overlay",
            "keep_original_bottom",
            "bottom edge",
            "yellow",
        )
    )


def infer_layout_type(action: str, bbox: dict[str, float] | None, note: str) -> str:
    if action == "full_green" or not bbox:
        return "no_material"
    x = float(bbox["x"])
    y = float(bbox["y"])
    w = float(bbox["w"])
    h = float(bbox["h"])
    if any(token in note for token in ("transition", "fade", "established", "bridge")):
        return "transition"
    if y <= 0.18 and w >= 0.72:
        return "top_window"
    if x <= 0.14 and w >= 0.72 and 0.20 <= h <= 0.68:
        return "center_window"
    if w >= 0.78 and h >= 0.62:
        return "full_frame"
    if w >= 0.56 and h >= 0.18:
        return "mixed_panel"
    return "unknown"


def infer_transition_risk(action: str, note: str, confidence: float) -> str:
    if action == "full_green":
        return "high"
    if any(
        token in note
        for token in (
            "transition",
            "late-start",
            "late end",
            "gap",
            "bridge",
            "sanitized",
            "fragment",
            "neighbor",
            "reference bbox",
            "forced full_green",
        )
    ):
        return "high"
    if confidence < 0.75 or any(token in note for token in ("guardrail", "polluted", "subtitle", "character")):
        return "medium"
    return "low"


def clamp_inner_bbox(
    inner_bbox: dict[str, float] | None,
    outer_bbox: dict[str, float] | None,
) -> dict[str, float] | None:
    inner = clamp_bbox(inner_bbox)
    outer = clamp_bbox(outer_bbox)
    if not inner or not outer:
        return inner
    outer_left, outer_top, outer_right, outer_bottom = bbox_edges(outer)
    left, top, right, bottom = bbox_edges(inner)
    left = max(outer_left, left)
    top = max(outer_top, top)
    right = min(outer_right, right)
    bottom = min(outer_bottom, bottom)
    if right - left <= 0.01 or bottom - top <= 0.01:
        return outer
    return bbox_from_edges(left, top, right, bottom) or outer


def derive_content_bbox_norm(
    outer_bbox: dict[str, float] | None,
    layout_type: str,
    note: str,
    transition_risk: str,
    explicit_content_bbox: dict[str, float] | None = None,
) -> dict[str, float] | None:
    outer = clamp_bbox(outer_bbox)
    if not outer:
        return None
    explicit = clamp_inner_bbox(explicit_content_bbox, outer)
    if explicit and bbox_area(explicit) >= bbox_area(outer) * 0.48:
        return explicit

    polluted = polluted_note(note)
    left, top, right, bottom = bbox_edges(outer)
    width = max(1e-6, right - left)
    height = max(1e-6, bottom - top)

    side_trim = 0.0
    top_trim = 0.0
    bottom_trim = 0.0

    if layout_type == "top_window":
        side_trim = 0.0
        top_trim = 0.0
        bottom_trim = height * (0.07 + (0.04 if polluted else 0.0) + (0.015 if transition_risk == "high" else 0.0))
    elif layout_type == "center_window":
        side_trim = width * 0.008
        bottom_trim = height * (0.026 + (0.03 if polluted else 0.0))
    elif layout_type == "mixed_panel":
        side_trim = width * 0.01
        bottom_trim = height * (0.03 + (0.022 if polluted else 0.0))
    elif layout_type == "full_frame":
        side_trim = width * 0.004
        bottom_trim = height * 0.018

    if transition_risk == "high" and layout_type != "top_window":
        side_trim *= 0.85
        bottom_trim *= 0.8

    content = bbox_from_edges(
        left + side_trim,
        top + top_trim,
        right - side_trim,
        bottom - bottom_trim,
    )
    content = clamp_inner_bbox(content, outer)
    if not content:
        return outer

    min_width_ratio = 0.74 if layout_type == "top_window" else 0.7
    min_height_ratio = 0.70 if layout_type == "top_window" else 0.64
    if float(content["w"]) < float(outer["w"]) * min_width_ratio:
        content["x"] = round(float(outer["x"]) + (float(outer["w"]) - float(outer["w"]) * min_width_ratio) / 2.0, 6)
        content["w"] = round(float(outer["w"]) * min_width_ratio, 6)
    if float(content["h"]) < float(outer["h"]) * min_height_ratio:
        content["h"] = round(float(outer["h"]) * min_height_ratio, 6)
        content["y"] = round(float(outer["y"]) + float(outer["h"]) - float(content["h"]), 6)
    return clamp_inner_bbox(content, outer) or outer


def clamp_exclude_zones_norm(
    zones: list[dict[str, float]] | None,
    outer_bbox: dict[str, float] | None,
) -> list[dict[str, float]]:
    outer = clamp_bbox(outer_bbox)
    if not outer or not zones:
        return []
    normalized: list[dict[str, float]] = []
    outer_left, outer_top, outer_right, outer_bottom = bbox_edges(outer)
    for zone in zones:
        raw = clamp_bbox(zone)
        if not raw:
            continue
        left, top, right, bottom = bbox_edges(raw)
        left = max(outer_left, left)
        top = max(outer_top, top)
        right = min(outer_right, right)
        bottom = min(outer_bottom, bottom)
        if right - left <= 0.004 or bottom - top <= 0.004:
            continue
        clamped = bbox_from_edges(left, top, right, bottom)
        if not clamped or bbox_area(clamped) < 0.0012:
            continue
        if clamped not in normalized:
            normalized.append(clamped)
    return normalized


def derive_exclude_zones_norm(
    outer_bbox: dict[str, float] | None,
    content_bbox: dict[str, float] | None,
    layout_type: str,
    note: str,
    explicit_zones: list[dict[str, float]] | None = None,
) -> list[dict[str, float]]:
    outer = clamp_bbox(outer_bbox)
    content = clamp_inner_bbox(content_bbox, outer)
    zones = clamp_exclude_zones_norm(explicit_zones or [], outer)
    if not outer or not content:
        return zones
    outer_left, outer_top, outer_right, outer_bottom = bbox_edges(outer)
    content_left, content_top, content_right, content_bottom = bbox_edges(content)

    def add_zone(left: float, top: float, right: float, bottom: float) -> None:
        zone = bbox_from_edges(left, top, right, bottom)
        if not zone or bbox_area(zone) < 0.0012:
            return
        if zone not in zones:
            zones.append(zone)

    threshold = 0.008
    if content_bottom < outer_bottom - threshold:
        add_zone(outer_left, content_bottom, outer_right, outer_bottom)
    if layout_type in {"top_window", "mixed_panel"}:
        if content_left > outer_left + threshold:
            add_zone(outer_left, outer_top, content_left, outer_bottom)
        if content_right < outer_right - threshold:
            add_zone(content_right, outer_top, outer_right, outer_bottom)
    if content_top > outer_top + max(0.01, threshold) and "header" in note:
        add_zone(outer_left, outer_top, outer_right, content_top)

    return clamp_exclude_zones_norm(zones, outer)


def normalize_plan_row_videocoding2(row: dict[str, object]) -> dict[str, object]:
    action = str(row.get("action") or "full_green")
    confidence = float(row.get("confidence", 0.0) or 0.0)
    notes = str(row.get("notes") or "")
    bbox_norm = clamp_bbox(row.get("bbox_norm"))
    outer_bbox_norm = clamp_bbox(row.get("outer_bbox_norm") or bbox_norm)
    note = note_text(notes)

    if action == "full_green":
        return {
            **row,
            "action": action,
            "confidence": confidence,
            "bbox_norm": None,
            "outer_bbox_norm": None,
            "content_bbox_norm": None,
            "exclude_zones_norm": [],
            "layout_type": "no_material",
            "transition_risk": normalize_transition_risk(row.get("transition_risk")) if normalize_transition_risk(row.get("transition_risk")) != "unknown" else "high",
            "notes": notes,
        }

    layout_type = normalize_layout_type(row.get("layout_type"))
    if layout_type == "unknown":
        layout_type = infer_layout_type(action, outer_bbox_norm, note)
    transition_risk = normalize_transition_risk(row.get("transition_risk"))
    if transition_risk == "unknown":
        transition_risk = infer_transition_risk(action, note, confidence)

    content_bbox_norm = derive_content_bbox_norm(
        outer_bbox_norm,
        layout_type,
        note,
        transition_risk,
        explicit_content_bbox=clamp_bbox(row.get("content_bbox_norm")),
    )
    exclude_zones_norm = derive_exclude_zones_norm(
        outer_bbox_norm,
        content_bbox_norm,
        layout_type,
        note,
        explicit_zones=row.get("exclude_zones_norm") if isinstance(row.get("exclude_zones_norm"), list) else None,
    )

    return {
        **row,
        "action": action,
        "confidence": confidence,
        "bbox_norm": outer_bbox_norm,
        "outer_bbox_norm": outer_bbox_norm,
        "content_bbox_norm": content_bbox_norm,
        "exclude_zones_norm": exclude_zones_norm,
        "layout_type": layout_type,
        "transition_risk": transition_risk,
        "notes": notes,
    }


def enrich_rows_videocoding2(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    return [normalize_plan_row_videocoding2(row) for row in rows]
