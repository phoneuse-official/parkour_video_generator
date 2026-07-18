from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

# Max fraction of a keep rect's height a SUBTITLE band may shave off. Deeper
# overlaps keep the rect whole and become passthrough windows instead.
SUBTITLE_TRIM_SLIVER_MAX = 0.18


def load_negative_profile(path: Path | None) -> dict[str, Any]:
    if path is None or not path.exists():
        return {"subtitle_tracks": [], "character_tracks": []}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {"subtitle_tracks": [], "character_tracks": []}
    if not isinstance(payload, dict):
        return {"subtitle_tracks": [], "character_tracks": []}
    payload.setdefault("subtitle_tracks", [])
    payload.setdefault("character_tracks", [])
    return payload


def _float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _confidence(track: dict[str, Any]) -> float:
    return _float(track.get("confidence"), 0.0)


def interval_overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def _rect_bounds(region: dict[str, Any]) -> tuple[float, float, float, float] | None:
    shape = str(region.get("shape") or "rect")
    if shape == "circle":
        cx = _float(region.get("cx"))
        cy = _float(region.get("cy"))
        radius = _float(region.get("r"))
        return cx - radius, cy - radius, cx + radius, cy + radius
    x = _float(region.get("x"))
    y = _float(region.get("y"))
    w = _float(region.get("w"))
    h = _float(region.get("h"))
    if w <= 0.0 or h <= 0.0:
        return None
    return x, y, x + w, y + h


def _normalize_rect_region(
    region: dict[str, Any],
    *,
    frame_width: float,
    frame_height: float,
) -> tuple[dict[str, Any] | None, str | None]:
    shape = str(region.get("shape") or "rect")
    if shape == "circle":
        keys = ("cx", "cy", "r")
        values = {key: _float(region.get(key), -1.0) for key in keys}
        if any(value < 0.0 for value in values.values()):
            return None, "invalid circle geometry"
        over = [key for key, value in values.items() if value > 1.0]
        if over and len(over) < 2:
            return None, f"mixed-unit circle geometry: {region}"
        if over:
            values["cx"] /= max(frame_width, 1.0)
            values["cy"] /= max(frame_height, 1.0)
            values["r"] /= max(frame_width, frame_height, 1.0)
        if not (0.0 <= values["cx"] <= 1.0 and 0.0 <= values["cy"] <= 1.0 and 0.0 < values["r"] <= 1.0):
            return None, f"out-of-range circle geometry: {region}"
        return {
            "shape": "circle",
            "cx": round(values["cx"], 6),
            "cy": round(values["cy"], 6),
            "r": round(values["r"], 6),
        }, None

    values = {key: _float(region.get(key), -1.0) for key in ("x", "y", "w", "h")}
    if any(value < 0.0 for value in values.values()):
        return None, f"invalid rect geometry: {region}"
    over = [key for key, value in values.items() if value > 1.0]
    if over and len(over) < 2:
        return None, f"mixed-unit rect geometry: {region}"
    if over:
        values["x"] /= max(frame_width, 1.0)
        values["w"] /= max(frame_width, 1.0)
        values["y"] /= max(frame_height, 1.0)
        values["h"] /= max(frame_height, 1.0)
    x = values["x"]
    y = values["y"]
    w = values["w"]
    h = values["h"]
    if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0 and 0.0 < w <= 1.0 and 0.0 < h <= 1.0):
        return None, f"out-of-range rect geometry: {region}"
    if x + w <= 0.0 or y + h <= 0.0 or x >= 1.0 or y >= 1.0:
        return None, f"off-canvas rect geometry: {region}"
    x1 = min(1.0, x + w)
    y1 = min(1.0, y + h)
    return {
        "shape": "rect",
        "x": round(max(0.0, x), 6),
        "y": round(max(0.0, y), 6),
        "w": round(max(0.0, x1 - max(0.0, x)), 6),
        "h": round(max(0.0, y1 - max(0.0, y)), 6),
    }, None


def normalized_negative_profile(
    profile: dict[str, Any],
    *,
    frame_width: float = 1080.0,
    frame_height: float = 1920.0,
    subtitle_min_conf: float = 50.0,
    character_min_conf: float = 70.0,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Return trusted normalized subtitle/character negative-profile tracks.

    LLM profile output occasionally mixes normalized and pixel units. Pure pixel
    geometry can be normalized safely; mixed-unit geometry is discarded because
    it can put a character top far above its real position and over-crop panels.
    """
    warnings: list[dict[str, Any]] = []
    clean_subtitles: list[dict[str, Any]] = []
    clean_characters: list[dict[str, Any]] = []

    for index, track in enumerate(profile.get("subtitle_tracks") or []):
        if not isinstance(track, dict) or _confidence(track) < subtitle_min_conf:
            continue
        band = track.get("band_norm") if isinstance(track.get("band_norm"), dict) else None
        if not band:
            continue
        normalized, warning = _normalize_rect_region({**band, "shape": "rect"}, frame_width=frame_width, frame_height=frame_height)
        if warning:
            warnings.append({"kind": "subtitle_track", "index": index, "warning": warning})
            continue
        if normalized:
            clean_subtitles.append({
                **track,
                "band_norm": normalized,
            })

    for index, track in enumerate(profile.get("character_tracks") or []):
        if not isinstance(track, dict) or _confidence(track) < character_min_conf:
            continue
        regions: list[dict[str, Any]] = []
        for region_index, region in enumerate(track.get("regions_norm") or []):
            if not isinstance(region, dict):
                continue
            normalized, warning = _normalize_rect_region(region, frame_width=frame_width, frame_height=frame_height)
            if warning:
                warnings.append({
                    "kind": "character_track",
                    "index": index,
                    "regionIndex": region_index,
                    "warning": warning,
                })
                continue
            if normalized:
                regions.append(normalized)
        if regions:
            clean_characters.append({
                **track,
                "regions_norm": regions,
            })

    return {"subtitle_tracks": clean_subtitles, "character_tracks": clean_characters}, warnings


def row_bbox(regions: list[dict[str, Any]]) -> dict[str, float] | None:
    rects = [_rect_bounds(region) for region in regions if isinstance(region, dict)]
    rects = [rect for rect in rects if rect is not None]
    if not rects:
        return None
    x0 = min(rect[0] for rect in rects)
    y0 = min(rect[1] for rect in rects)
    x1 = max(rect[2] for rect in rects)
    y1 = max(rect[3] for rect in rects)
    return {
        "x": round(max(0.0, x0), 6),
        "y": round(max(0.0, y0), 6),
        "w": round(max(0.0, min(1.0, x1) - max(0.0, x0)), 6),
        "h": round(max(0.0, min(1.0, y1) - max(0.0, y0)), 6),
    }


def clamp_regions_with_negative_profile(
    regions: list[dict[str, Any]],
    *,
    start: float,
    end: float,
    subtitle_tracks: list[dict[str, Any]],
    character_tracks: list[dict[str, Any]],
    pad: float = 0.008,
    min_keep_h: float = 0.06,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], bool]:
    """Clamp keep rect bottoms above source-template subtitle/character layers.

    Returns (regions, events, forced_full_green). It only shrinks rects; it
    never expands a keep region.
    """
    if not regions:
        return [], [], False
    clamped: list[dict[str, Any]] = []
    events: list[dict[str, Any]] = []
    forced_full_green = False

    for region_index, region in enumerate(regions):
        if not isinstance(region, dict) or str(region.get("shape") or "rect") != "rect":
            clamped.append(copy.deepcopy(region))
            continue
        bounds = _rect_bounds(region)
        if bounds is None:
            continue
        rx0, ry0, rx1, ry1 = bounds
        max_bottom = ry1
        sub_bottom = ry1
        sources: list[str] = []

        for track in subtitle_tracks:
            if interval_overlap(start, end, _float(track.get("start")), _float(track.get("end"), start)) <= 0.0:
                continue
            band = track.get("band_norm") if isinstance(track.get("band_norm"), dict) else {}
            b = _rect_bounds(band)
            if b is None:
                continue
            bx0, by0, bx1, _by1 = b
            if interval_overlap(rx0, rx1, bx0, bx1) <= 0.05 or ry1 <= by0:
                continue
            sub_bottom = min(sub_bottom, by0 - pad)

        for track in character_tracks:
            if interval_overlap(start, end, _float(track.get("start")), _float(track.get("end"), start)) <= 0.0:
                continue
            for character_region in track.get("regions_norm") or []:
                b = _rect_bounds(character_region) if isinstance(character_region, dict) else None
                if b is None:
                    continue
                cx0, cy0, cx1, _cy1 = b
                if interval_overlap(rx0, rx1, cx0, cx1) <= 0.08 or ry1 <= cy0:
                    continue
                max_bottom = min(max_bottom, cy0 - pad)
                sources.append("character")

        # Subtitle-band trims are only allowed to shave an edge sliver. A trim
        # that would cut deep into the panel destroys content (tables lose
        # rows, cards lose their lower half) — in that case keep the rect
        # whole; the overlap surfaces as a residual and becomes a declared
        # subtitle passthrough window (operator policy: 面板整取 + 局部放行).
        # Character layers (the source's mascot stickers) always trim: they
        # must never ship, whatever the cost.
        if sub_bottom < ry1:
            subtitle_trim = ry1 - sub_bottom
            if subtitle_trim <= SUBTITLE_TRIM_SLIVER_MAX * max(0.001, ry1 - ry0):
                max_bottom = min(max_bottom, sub_bottom)
                sources.append("subtitle")

        if max_bottom >= ry1 - 0.005:
            clamped.append(copy.deepcopy(region))
            continue

        new_h = max_bottom - ry0
        event = {
            "rule": "negative_profile_final_clamp",
            "regionIndex": region_index,
            "start": round(start, 3),
            "end": round(end, 3),
            "sources": sorted(set(sources)),
            "old_rect": {"x": round(rx0, 4), "y": round(ry0, 4), "w": round(rx1 - rx0, 4), "h": round(ry1 - ry0, 4)},
        }
        if new_h < min_keep_h:
            event["action"] = "drop_region"
            events.append(event)
            forced_full_green = True
            continue
        updated = {
            **region,
            "shape": "rect",
            "x": round(rx0, 6),
            "y": round(ry0, 6),
            "w": round(max(0.0, rx1 - rx0), 6),
            "h": round(max(0.0, new_h), 6),
        }
        event["action"] = "clamp_bottom"
        event["new_rect"] = {"x": round(rx0, 4), "y": round(ry0, 4), "w": round(rx1 - rx0, 4), "h": round(new_h, 4)}
        events.append(event)
        clamped.append(updated)

    if forced_full_green and not clamped:
        return [], events, True
    return clamped, events, False


def residual_template_overlaps(
    regions: list[dict[str, Any]],
    *,
    start: float,
    end: float,
    subtitle_tracks: list[dict[str, Any]],
    character_tracks: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    residuals: list[dict[str, Any]] = []
    for region_index, region in enumerate(regions):
        b = _rect_bounds(region) if isinstance(region, dict) else None
        if b is None:
            continue
        rx0, ry0, rx1, ry1 = b
        for track in subtitle_tracks:
            if interval_overlap(start, end, _float(track.get("start")), _float(track.get("end"), start)) <= 0.0:
                continue
            band = track.get("band_norm") if isinstance(track.get("band_norm"), dict) else {}
            tb = _rect_bounds(band)
            if tb is None:
                continue
            tx0, ty0, tx1, ty1 = tb
            if interval_overlap(rx0, rx1, tx0, tx1) > 0.05 and interval_overlap(ry0, ry1, ty0, ty1) > 0.01:
                residuals.append({
                    "type": "subtitle",
                    "start": round(start, 3),
                    "end": round(end, 3),
                    "regionIndex": region_index,
                    # Geometry (normalized 0-1) so downstream passthrough/QA
                    # scoping can act on the window without re-deriving overlaps.
                    "region": {"x": round(rx0, 6), "y": round(ry0, 6), "w": round(rx1 - rx0, 6), "h": round(ry1 - ry0, 6)},
                    "layerBox": {"x": round(tx0, 6), "y": round(ty0, 6), "w": round(tx1 - tx0, 6), "h": round(ty1 - ty0, 6)},
                })
        for track in character_tracks:
            if interval_overlap(start, end, _float(track.get("start")), _float(track.get("end"), start)) <= 0.0:
                continue
            for character_region in track.get("regions_norm") or []:
                tb = _rect_bounds(character_region) if isinstance(character_region, dict) else None
                if tb is None:
                    continue
                tx0, ty0, tx1, ty1 = tb
                if interval_overlap(rx0, rx1, tx0, tx1) > 0.08 and interval_overlap(ry0, ry1, ty0, ty1) > 0.01:
                    residuals.append({
                        "type": "character",
                        "start": round(start, 3),
                        "end": round(end, 3),
                        "regionIndex": region_index,
                        "region": {"x": round(rx0, 6), "y": round(ry0, 6), "w": round(rx1 - rx0, 6), "h": round(ry1 - ry0, 6)},
                        "layerBox": {"x": round(tx0, 6), "y": round(ty0, 6), "w": round(tx1 - tx0, 6), "h": round(ty1 - ty0, 6)},
                    })
    return residuals


def clamp_case_plan_with_negative_profile(
    plan: dict[str, Any],
    profile: dict[str, Any],
    *,
    frame_width: float = 1080.0,
    frame_height: float = 1920.0,
    pad: float = 0.008,
    min_keep_h: float = 0.06,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Apply a final negative-profile clamp pass to a mutable case plan."""
    cleaned_profile, warnings = normalized_negative_profile(
        profile,
        frame_width=frame_width,
        frame_height=frame_height,
    )
    subtitle_tracks = list(cleaned_profile.get("subtitle_tracks") or [])
    character_tracks = list(cleaned_profile.get("character_tracks") or [])
    if not subtitle_tracks and not character_tracks:
        return plan, [], [], warnings

    updated = copy.deepcopy(plan)
    events: list[dict[str, Any]] = []
    residuals: list[dict[str, Any]] = []

    frames = updated.get("frames")
    if isinstance(frames, list) and frames:
        ordered = sorted((frame for frame in frames if isinstance(frame, dict)), key=lambda frame: _float(frame.get("time_sec")))
        for index, frame in enumerate(ordered):
            if "keep" not in str(frame.get("action") or ""):
                continue
            start = _float(frame.get("time_sec"))
            end = _float(ordered[index + 1].get("time_sec"), start + 1.0) if index + 1 < len(ordered) else start + 1.0
            regions = [region for region in (frame.get("regions_norm") or []) if isinstance(region, dict)]
            clamped, row_events, full_green = clamp_regions_with_negative_profile(
                regions,
                start=start,
                end=end,
                subtitle_tracks=subtitle_tracks,
                character_tracks=character_tracks,
                pad=pad,
                min_keep_h=min_keep_h,
            )
            if row_events:
                events.extend(row_events)
                note_key = "notes" if "notes" in frame else "reason"
                frame[note_key] = f"{str(frame.get(note_key) or '').strip()} negative-profile-final-clamp".strip()
            if full_green:
                frame["action"] = "full_green"
                frame["regions_norm"] = []
                frame["bbox_norm"] = None
                continue
            if row_events:
                frame["regions_norm"] = clamped
                frame["bbox_norm"] = row_bbox(clamped)
            residuals.extend(residual_template_overlaps(
                frame.get("regions_norm") or [],
                start=start,
                end=end,
                subtitle_tracks=subtitle_tracks,
                character_tracks=character_tracks,
            ))
        updated["frames"] = frames
        return updated, events, residuals, warnings

    for segment in updated.get("segments") or []:
        if not isinstance(segment, dict) or "keep" not in str(segment.get("action") or ""):
            continue
        start = _float(segment.get("start"))
        end = _float(segment.get("end"), start)
        keyframes = segment.get("regions_keyframes")
        touched = False
        if isinstance(keyframes, list) and keyframes:
            for keyframe in keyframes:
                if not isinstance(keyframe, dict):
                    continue
                regions = [region for region in (keyframe.get("regions_norm") or []) if isinstance(region, dict)]
                clamped, row_events, full_green = clamp_regions_with_negative_profile(
                    regions,
                    start=start,
                    end=end,
                    subtitle_tracks=subtitle_tracks,
                    character_tracks=character_tracks,
                    pad=pad,
                    min_keep_h=min_keep_h,
                )
                if row_events:
                    events.extend(row_events)
                    touched = True
                if full_green:
                    segment["action"] = "full_green"
                    segment.pop("regions_keyframes", None)
                    segment.pop("regions_norm", None)
                    segment.pop("bbox_norm", None)
                    touched = True
                    break
                if row_events:
                    keyframe["regions_norm"] = clamped
                residuals.extend(residual_template_overlaps(
                    clamped if row_events else regions,
                    start=start,
                    end=end,
                    subtitle_tracks=subtitle_tracks,
                    character_tracks=character_tracks,
                ))
        else:
            regions = [region for region in (segment.get("regions_norm") or []) if isinstance(region, dict)]
            clamped, row_events, full_green = clamp_regions_with_negative_profile(
                regions,
                start=start,
                end=end,
                subtitle_tracks=subtitle_tracks,
                character_tracks=character_tracks,
                pad=pad,
                min_keep_h=min_keep_h,
            )
            if row_events:
                events.extend(row_events)
                touched = True
            if full_green:
                segment["action"] = "full_green"
                segment.pop("regions_keyframes", None)
                segment.pop("regions_norm", None)
                segment.pop("bbox_norm", None)
                continue
            if row_events:
                segment["regions_norm"] = clamped
                segment["bbox_norm"] = row_bbox(clamped)
            residuals.extend(residual_template_overlaps(
                clamped if row_events else regions,
                start=start,
                end=end,
                subtitle_tracks=subtitle_tracks,
                character_tracks=character_tracks,
            ))
        if touched:
            note_key = "notes" if "notes" in segment else "reason"
            segment[note_key] = f"{str(segment.get(note_key) or '').strip()} negative-profile-final-clamp".strip()
    return updated, events, residuals, warnings


def build_negative_profile_prompt_block(path: Path | None) -> str:
    profile = load_negative_profile(path)
    subtitle_tracks = list(profile.get("subtitle_tracks") or [])
    character_tracks = list(profile.get("character_tracks") or [])
    if not subtitle_tracks and not character_tracks:
        return ""

    lines = [
        "Template-specific negative profile for this source video:",
    ]
    if subtitle_tracks:
        lines.append("- Template subtitle tracks that must be excluded unless they are clearly inside the real source material:")
        for track in subtitle_tracks[:8]:
            start = float(track.get("start", 0.0))
            end = float(track.get("end", start))
            band = track.get("band_norm") or {}
            lines.append(
                f"  subtitle {start:.2f}-{end:.2f}s band="
                f"({band.get('x', 0.0):.3f},{band.get('y', 0.0):.3f},{band.get('w', 0.0):.3f},{band.get('h', 0.0):.3f}) "
                f"style={track.get('style', '')}"
            )
    if character_tracks:
        lines.append("- Template character/floating-head tracks that must be excluded unless they are clearly inside the real source material:")
        for track in character_tracks[:8]:
            start = float(track.get("start", 0.0))
            end = float(track.get("end", start))
            label = str(track.get("label", "character"))
            regions = track.get("regions_norm") or []
            if regions:
                region = regions[0]
                if region.get("shape") == "circle":
                    geometry = f"circle({region.get('cx', 0.0):.3f},{region.get('cy', 0.0):.3f},r={region.get('r', 0.0):.3f})"
                else:
                    geometry = f"rect({region.get('x', 0.0):.3f},{region.get('y', 0.0):.3f},{region.get('w', 0.0):.3f},{region.get('h', 0.0):.3f})"
            else:
                geometry = "unknown"
            lines.append(f"  {label} {start:.2f}-{end:.2f}s {geometry}")
    lines.append("- Use this profile as a negative layer only. If similar text or visuals are genuinely inside the source material, keep them.")
    return "\n".join(lines)
