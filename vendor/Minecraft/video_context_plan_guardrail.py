#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
from pathlib import Path

from plan_action_utils import is_keep_action
from videocoding2_plan import enrich_rows_videocoding2


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--plan", required=True)
    parser.add_argument("--video-context", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--report", required=True)
    parser.add_argument("--top-max-bottom", type=float, default=0.58)
    parser.add_argument("--polluted-top-max-bottom", type=float, default=0.50)
    parser.add_argument("--center-max-bottom", type=float, default=0.56)
    parser.add_argument("--polluted-center-max-bottom", type=float, default=0.46)
    parser.add_argument("--mixed-max-bottom", type=float, default=0.68)
    parser.add_argument("--polluted-mixed-max-bottom", type=float, default=0.54)
    parser.add_argument("--min-width", type=float, default=0.18)
    parser.add_argument("--min-height", type=float, default=0.14)
    parser.add_argument("--min-area", type=float, default=0.055)
    parser.add_argument("--bridge-row-gap-max-sec", type=float, default=1.25)
    parser.add_argument("--segment-expand-min-ratio", type=float, default=0.88)
    return parser.parse_args()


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


def bbox_is_fragment(bbox: dict[str, float] | None, *, min_width: float, min_height: float, min_area: float) -> bool:
    if not bbox:
        return True
    width = max(0.0, float(bbox.get("w", 0.0)))
    height = max(0.0, float(bbox.get("h", 0.0)))
    area = width * height
    if width < min_width or height < min_height or area < min_area:
        return True
    return False


def bbox_center(bbox: dict[str, float] | None) -> tuple[float, float]:
    if not bbox:
        return (0.0, 0.0)
    return (float(bbox["x"]) + float(bbox["w"]) / 2.0, float(bbox["y"]) + float(bbox["h"]) / 2.0)


def bbox_iou(a: dict[str, float] | None, b: dict[str, float] | None) -> float:
    if not a or not b:
        return 0.0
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


def bbox_center_shift(a: dict[str, float] | None, b: dict[str, float] | None) -> float:
    ax, ay = bbox_center(a)
    bx, by = bbox_center(b)
    return max(abs(ax - bx), abs(ay - by))


def bbox_area_ratio(a: dict[str, float] | None, b: dict[str, float] | None) -> float:
    area_a = bbox_area(a)
    area_b = bbox_area(b)
    if area_a <= 0.0 or area_b <= 0.0:
        return 0.0
    return min(area_a, area_b) / max(area_a, area_b)


def bbox_is_stably_continuous(a: dict[str, float] | None, b: dict[str, float] | None) -> bool:
    return bbox_area_ratio(a, b) >= 0.9 and bbox_iou(a, b) >= 0.72 and bbox_center_shift(a, b) <= 0.04


def normalize_level(value: object) -> str:
    text = str(value or "").strip().lower()
    if text in {"none", "light", "medium", "heavy"}:
        return text
    return "unknown"


def segment_for_time(segments: list[dict[str, object]], time_sec: float) -> dict[str, object] | None:
    for segment in segments:
        start = float(segment.get("start_sec", 0.0))
        end = float(segment.get("end_sec", start))
        if start <= time_sec <= end:
            return segment
    return None


def safe_bbox_for_segment(segment: dict[str, object]) -> dict[str, float] | None:
    region = str(segment.get("material_region", "unknown")).strip().lower()
    shape = str(segment.get("material_shape", "unknown")).strip().lower()
    subtitle_pollution = normalize_level(segment.get("source_subtitle_pollution"))
    character_pollution = normalize_level(segment.get("character_pollution"))
    polluted = subtitle_pollution in {"medium", "heavy"} or character_pollution in {"light", "medium", "heavy"}

    if region == "top":
        base = {"x": 0.075, "y": 0.078, "w": 0.85, "h": 0.34 if polluted else 0.36}
        if shape in {"rounded", "circle", "circular"}:
            base["x"] = 0.07
            base["w"] = 0.86
        return clamp_bbox(base)
    if region == "mixed":
        return clamp_bbox({"x": 0.09, "y": 0.08, "w": 0.82, "h": 0.40 if not polluted else 0.34})
    if region in {"center", "middle"}:
        return clamp_bbox({"x": 0.1, "y": 0.08, "w": 0.8, "h": 0.46 if not polluted else 0.36})
    return None


def note_text(row: dict[str, object]) -> str:
    return str(row.get("notes") or "").strip().lower()


def is_center_viewer_row(row: dict[str, object], segment: dict[str, object]) -> bool:
    if not is_keep_action(str(row.get("action") or "")):
        return False
    bbox = clamp_bbox(row.get("bbox_norm"))
    if not bbox:
        return False
    region = str(segment.get("material_region", "unknown")).strip().lower()
    if region not in {"center", "middle", "mixed"}:
        return False
    text = note_text(row)
    return any(
        keyword in text
        for keyword in (
            "material window",
            "viewer",
            "mesh",
            "interface",
            "download",
            "preview",
            "software",
            "3d",
        )
    )


def note_says_no_material(note: object) -> bool:
    text = str(note or "").strip().lower()
    return any(
        phrase in text
        for phrase in (
            "no material window",
            "no material present",
            "only minecraft background",
            "minecraft gameplay only",
            "only background",
            "just minecraft",
        )
    )


def note_says_material_present(note: object) -> bool:
    text = str(note or "").strip().lower()
    return any(
        phrase in text
        for phrase in (
            "material_present=true",
            "material window",
            "keeping the material window",
            "central material window",
            "window showing",
        )
    )


def note_recommends_full_green(note: object) -> bool:
    text = str(note or "").strip().lower()
    return "recommended=full_green" in text or "high risk recommended full_green" in text


def note_was_sanitized_full_green(note: object) -> bool:
    return "[sanitized_full_green]" in str(note or "").strip().lower()


def keep_rows_for_segment(
    rows: list[dict[str, object]],
    start: float,
    end: float,
) -> list[dict[str, object]]:
    return [
        row
        for row in rows
        if isinstance(row, dict)
        and start <= float(row.get("time_sec", 0.0)) <= end
        and is_keep_action(str(row.get("action") or ""))
        and clamp_bbox(row.get("bbox_norm"))
    ]


def is_template_top_segment(segment: dict[str, object], all_segments: list[dict[str, object]]) -> bool:
    if not bool(segment.get("material_present", False)):
        return False
    if str(segment.get("material_region", "")).strip().lower() != "top":
        return False
    if str(segment.get("material_shape", "")).strip().lower() not in {"rectangle", "rounded", "square"}:
        return False
    total_duration = 0.0
    for item in all_segments:
        total_duration += max(0.0, float(item.get("end_sec", 0.0)) - float(item.get("start_sec", 0.0)))
    seg_duration = max(0.0, float(segment.get("end_sec", 0.0)) - float(segment.get("start_sec", 0.0)))
    if total_duration <= 0.0:
        return seg_duration >= 8.0
    return seg_duration / total_duration >= 0.8


def is_template_center_segment(segment: dict[str, object], all_segments: list[dict[str, object]]) -> bool:
    if not bool(segment.get("material_present", False)):
        return False
    region = str(segment.get("material_region", "")).strip().lower()
    shape = str(segment.get("material_shape", "")).strip().lower()
    if region not in {"center", "middle", "mixed"}:
        return False
    if shape not in {"mixed", "rectangle", "square"}:
        return False
    total_duration = 0.0
    for item in all_segments:
        total_duration += max(0.0, float(item.get("end_sec", 0.0)) - float(item.get("start_sec", 0.0)))
    seg_duration = max(0.0, float(segment.get("end_sec", 0.0)) - float(segment.get("start_sec", 0.0)))
    if total_duration <= 0.0:
        return seg_duration >= 8.0
    return seg_duration / total_duration >= 0.6


def safe_bbox_from_rows(rows: list[dict[str, object]]) -> dict[str, float] | None:
    if not rows:
        return None
    bboxes = [clamp_bbox(row.get("bbox_norm")) for row in rows]
    bboxes = [bbox for bbox in bboxes if bbox]
    if not bboxes:
        return None
    x = min(float(bbox["x"]) for bbox in bboxes)
    y = min(float(bbox["y"]) for bbox in bboxes)
    x2 = max(float(bbox["x"]) + float(bbox["w"]) for bbox in bboxes)
    y2 = max(float(bbox["y"]) + float(bbox["h"]) for bbox in bboxes)
    return clamp_bbox({"x": x, "y": y, "w": x2 - x, "h": y2 - y})


def bridge_bbox_for_short_absent_segment(
    rows: list[dict[str, object]],
    segment: dict[str, object],
    all_segments: list[dict[str, object]],
) -> dict[str, float] | None:
    start = float(segment.get("start_sec", 0.0))
    end = float(segment.get("end_sec", start))
    if (end - start) > 2.25:
        return None
    try:
        idx = all_segments.index(segment)
    except ValueError:
        return None
    if idx <= 0 or idx + 1 >= len(all_segments):
        return None
    prev_seg = all_segments[idx - 1]
    next_seg = all_segments[idx + 1]
    if not bool(prev_seg.get("material_present", False)) or not bool(next_seg.get("material_present", False)):
        return None
    prev_region = str(prev_seg.get("material_region", "")).strip().lower()
    next_region = str(next_seg.get("material_region", "")).strip().lower()
    if prev_region != next_region and "mixed" not in {prev_region, next_region}:
        return None
    prev_shape = str(prev_seg.get("material_shape", "")).strip().lower()
    next_shape = str(next_seg.get("material_shape", "")).strip().lower()
    if prev_shape != next_shape and "mixed" not in {prev_shape, next_shape}:
        return None
    neighbor_rows = keep_rows_for_segment(rows, float(prev_seg.get("start_sec", 0.0)), float(prev_seg.get("end_sec", 0.0)))
    neighbor_rows.extend(
        keep_rows_for_segment(rows, float(next_seg.get("start_sec", 0.0)), float(next_seg.get("end_sec", 0.0)))
    )
    bbox = safe_bbox_from_rows(neighbor_rows)
    if bbox:
        return bbox
    return safe_bbox_for_segment(prev_seg) or safe_bbox_for_segment(next_seg)


def constrain_bbox(
    bbox: dict[str, float],
    *,
    max_bottom: float,
    min_width: float,
    min_height: float,
    min_area: float,
) -> tuple[dict[str, float] | None, bool]:
    y = float(bbox["y"])
    bottom = y + float(bbox["h"])
    changed = False
    constrained = dict(bbox)
    if bottom > max_bottom:
        constrained["h"] = max(0.0, max_bottom - y)
        changed = True
    constrained = clamp_bbox(constrained)
    if not constrained:
        return None, changed
    if float(constrained["w"]) < min_width or float(constrained["h"]) < min_height or bbox_area(constrained) < min_area:
        return None, True
    return constrained, changed


def reset_row_bboxes(row: dict[str, object], bbox: dict[str, float] | None) -> None:
    row["bbox_norm"] = bbox
    row["outer_bbox_norm"] = bbox
    row["content_bbox_norm"] = None if bbox is not None else None
    row["exclude_zones_norm"] = []


def main() -> int:
    args = parse_args()
    plan_path = Path(args.plan)
    context_path = Path(args.video_context)
    output_path = Path(args.output)
    report_path = Path(args.report)

    payload = json.loads(plan_path.read_text(encoding="utf-8"))
    context = json.loads(context_path.read_text(encoding="utf-8"))
    rows = payload.get("frames", [])
    segments = [segment for segment in context.get("segments", []) if isinstance(segment, dict)]

    report = {
        "rows_examined": 0,
        "rows_constrained": 0,
        "rows_converted_to_full_green": 0,
        "missing_material_segments_forced_green": 0,
        "segment_reference_expansions": 0,
        "synthetic_keep_rows_added": 0,
        "late_start_forced_green": 0,
        "bridged_absent_segments": 0,
        "bridged_material_rows": 0,
        "template_keep_promotions": 0,
        "late_end_hold_promotions": 0,
        "sanitized_full_green_recoveries": 0,
    }

    for row in rows:
        if not isinstance(row, dict):
            continue
        report["rows_examined"] += 1
        action = str(row.get("action") or "full_green")
        time_sec = float(row.get("time_sec", 0.0))
        segment = segment_for_time(segments, time_sec)
        if not segment:
            continue

        material_present = bool(segment.get("material_present", True))
        region = str(segment.get("material_region", "unknown")).strip().lower()
        subtitle_pollution = normalize_level(segment.get("source_subtitle_pollution"))
        character_pollution = normalize_level(segment.get("character_pollution"))
        polluted = subtitle_pollution in {"medium", "heavy"} or character_pollution in {"light", "medium", "heavy"}
        template_top = is_template_top_segment(segment, segments)
        template_center = is_template_center_segment(segment, segments)

        if not material_present:
            bridge_bbox = None
            if is_keep_action(action) and not note_says_no_material(row.get("notes")):
                bridge_bbox = bridge_bbox_for_short_absent_segment(rows, segment, segments)
            if bridge_bbox:
                row["action"] = "keep_bbox_raw"
                reset_row_bboxes(row, bridge_bbox)
                row["notes"] = (
                    str(row.get("notes") or "")
                    + " | video-context absent-segment bridge: preserve short keep run"
                ).strip(" |")
                report["bridged_absent_segments"] += 1
                continue
            if is_keep_action(action) and note_says_material_present(row.get("notes")) and not note_says_no_material(row.get("notes")):
                continue
            if is_keep_action(action):
                row["action"] = "full_green"
                row["bbox_norm"] = None
                row["notes"] = (str(row.get("notes") or "") + " | video-context guardrail: no material in segment").strip(" |")
                report["rows_converted_to_full_green"] += 1
                report["missing_material_segments_forced_green"] += 1
            continue

        if not is_keep_action(action):
            recommended = str(segment.get("recommended_action", "keep_bbox")).strip().lower()
            if (
                recommended not in {"full_green", "none"}
                and not note_says_no_material(row.get("notes"))
                and not note_recommends_full_green(row.get("notes"))
                and (note_was_sanitized_full_green(row.get("notes")) or note_says_material_present(row.get("notes")))
            ):
                recovery_bbox = safe_bbox_from_rows(keep_rows_for_segment(rows, float(segment.get("start_sec", 0.0)), float(segment.get("end_sec", 0.0))))
                if not recovery_bbox:
                    recovery_bbox = safe_bbox_for_segment(segment)
                if recovery_bbox:
                    row["action"] = "keep_bbox_raw" if recommended == "keep_bbox_raw" else "keep_bbox"
                    reset_row_bboxes(row, recovery_bbox)
                    row["notes"] = (
                        str(row.get("notes") or "")
                        + " | video-context recovery: sanitized keep restored from segment evidence"
                    ).strip(" |")
                    report["sanitized_full_green_recoveries"] += 1
                    action = row["action"]

            if (template_top or template_center) and not note_says_no_material(row.get("notes")):
                safe_bbox = safe_bbox_for_segment(segment)
                if safe_bbox:
                    row["action"] = "keep_bbox_raw"
                    reset_row_bboxes(row, safe_bbox)
                    row["notes"] = (
                        str(row.get("notes") or "")
                        + " | video-context template-window fallback"
                    ).strip(" |")
                    report["template_keep_promotions"] += 1
                    action = row["action"]
                else:
                    continue
            else:
                continue
        bbox = clamp_bbox(row.get("bbox_norm"))
        if not bbox:
            row["action"] = "full_green"
            reset_row_bboxes(row, None)
            report["rows_converted_to_full_green"] += 1
            continue

        # A keep row with a degenerate bbox is worse than a clean full_green:
        # it survives into apply, then collapses into false crops or missing windows.
        # When the segment-level context still says material is present, recover a
        # conservative safe box instead of propagating the broken keep.
        if bbox_is_fragment(
            bbox,
            min_width=args.min_width,
            min_height=args.min_height,
            min_area=args.min_area,
        ):
            recovery_bbox = safe_bbox_for_segment(segment)
            if bbox_is_fragment(
                recovery_bbox,
                min_width=args.min_width,
                min_height=args.min_height,
                min_area=args.min_area,
            ):
                recovery_bbox = safe_bbox_from_rows(
                    keep_rows_for_segment(rows, float(segment.get("start_sec", 0.0)), float(segment.get("end_sec", 0.0)))
                )
            if recovery_bbox:
                row["action"] = "keep_bbox_raw"
                reset_row_bboxes(row, recovery_bbox)
                row["notes"] = (
                    str(row.get("notes") or "")
                    + " | video-context recovery: degenerate keep replaced with safe segment bbox"
                ).strip(" |")
                bbox = clamp_bbox(recovery_bbox)
                report["rows_constrained"] += 1
            else:
                row["action"] = "full_green"
                reset_row_bboxes(row, None)
                row["notes"] = (
                    str(row.get("notes") or "")
                    + " | video-context guardrail: degenerate keep without safe recovery"
                ).strip(" |")
                report["rows_converted_to_full_green"] += 1
                report["rows_constrained"] += 1
                continue

        if template_center:
            template_bbox = safe_bbox_for_segment(segment)
            if template_bbox:
                bbox = template_bbox
                reset_row_bboxes(row, template_bbox)
                row["notes"] = (
                    str(row.get("notes") or "")
                    + " | video-context template center-window clamp"
                ).strip(" |")

        max_bottom = None
        if region == "top":
            max_bottom = args.polluted_top_max_bottom if polluted else args.top_max_bottom
        elif region in {"center", "middle"}:
            max_bottom = args.polluted_center_max_bottom if polluted else args.center_max_bottom
        elif region == "mixed":
            max_bottom = args.polluted_mixed_max_bottom if polluted else args.mixed_max_bottom

        if max_bottom is None:
            continue

        constrained, changed = constrain_bbox(
            bbox,
            max_bottom=max_bottom,
            min_width=args.min_width,
            min_height=args.min_height,
            min_area=args.min_area,
        )
        if constrained is None:
            fallback_bbox = None
            if is_center_viewer_row(row, segment):
                fallback_bbox = bbox
            else:
                fallback_bbox = safe_bbox_for_segment(segment)
            if fallback_bbox:
                reset_row_bboxes(row, fallback_bbox)
                row["notes"] = (
                    str(row.get("notes") or "")
                    + f" | video-context guardrail: region={region} polluted={polluted} preserve_material"
                ).strip(" |")
                report["rows_constrained"] += 1
                continue
            row["action"] = "full_green"
            reset_row_bboxes(row, None)
            row["notes"] = (str(row.get("notes") or "") + f" | video-context guardrail: region={region} polluted={polluted} forced full_green").strip(" |")
            report["rows_converted_to_full_green"] += 1
            report["rows_constrained"] += 1
            continue
        if changed:
            if is_center_viewer_row(row, segment):
                original_bottom = float(bbox["y"]) + float(bbox["h"])
                constrained_bottom = float(constrained["y"]) + float(constrained["h"])
                if constrained_bottom < original_bottom - 0.08:
                    reset_row_bboxes(row, bbox)
                    row["notes"] = (
                        str(row.get("notes") or "")
                        + f" | video-context guardrail: region={region} polluted={polluted} keep_original_bottom"
                    ).strip(" |")
                    report["rows_constrained"] += 1
                    continue
            reset_row_bboxes(row, constrained)
            row["notes"] = (str(row.get("notes") or "") + f" | video-context guardrail: region={region} polluted={polluted} max_bottom={max_bottom:.2f}").strip(" |")
            report["rows_constrained"] += 1

    extra_rows: list[dict[str, object]] = []
    for segment in segments:
        start = float(segment.get("start_sec", 0.0))
        end = float(segment.get("end_sec", start))
        material_present = bool(segment.get("material_present", True))
        if not material_present:
            continue

        segment_rows = [
            row for row in rows
            if isinstance(row, dict) and start <= float(row.get("time_sec", 0.0)) <= end
        ]
        keep_rows = [row for row in segment_rows if is_keep_action(str(row.get("action") or "")) and clamp_bbox(row.get("bbox_norm"))]

        if not keep_rows:
            safe_bbox = safe_bbox_for_segment(segment)
            if not safe_bbox:
                idx = segments.index(segment)
                neighbor_rows: list[dict[str, object]] = []
                if idx > 0:
                    prev_seg = segments[idx - 1]
                    neighbor_rows.extend(
                        keep_rows_for_segment(
                            rows,
                            float(prev_seg.get("start_sec", 0.0)),
                            float(prev_seg.get("end_sec", 0.0)),
                        )
                    )
                if idx + 1 < len(segments):
                    next_seg = segments[idx + 1]
                    neighbor_rows.extend(
                        keep_rows_for_segment(
                            rows,
                            float(next_seg.get("start_sec", 0.0)),
                            float(next_seg.get("end_sec", 0.0)),
                        )
                    )
                safe_bbox = safe_bbox_from_rows(neighbor_rows)
            recommended = str(segment.get("recommended_action", "keep_bbox")).strip().lower()
            if safe_bbox and recommended not in {"full_green", "none"}:
                midpoint = round((start + end) / 2.0, 3)
                extra_rows.append(
                    {
                        "frame": f"video_context_anchor_{midpoint:.2f}s.jpg",
                        "time_sec": midpoint,
                        "action": "keep_bbox_raw" if recommended == "keep_bbox_raw" else "keep_bbox",
                        "confidence": 0.6,
                        "bbox_norm": safe_bbox,
                        "notes": f"video-context synthetic anchor: region={segment.get('material_region')} shape={segment.get('material_shape')}",
                    }
                )
                report["synthetic_keep_rows_added"] += 1
            continue

        ref_row = max(keep_rows, key=lambda row: bbox_area(clamp_bbox(row.get("bbox_norm"))), default=None)
        ref_bbox = clamp_bbox(row.get("bbox_norm")) if (row := ref_row) else None
        template_bbox = safe_bbox_for_segment(segment) if (template_top or template_center) else None
        if template_bbox:
            ref_bbox = template_bbox
        ref_area = bbox_area(ref_bbox)
        ref_cx, ref_cy = bbox_center(ref_bbox)

        if len(keep_rows) >= 2 and ref_bbox and ref_area > 0.0:
            for row in keep_rows:
                bbox = clamp_bbox(row.get("bbox_norm"))
                if not bbox or row is ref_row:
                    continue
                area = bbox_area(bbox)
                cx, cy = bbox_center(bbox)
                center_shift = abs(cx - ref_cx) + abs(cy - ref_cy)
                bottom_exceeds = (float(bbox["y"]) + float(bbox["h"])) > (float(ref_bbox["y"]) + float(ref_bbox["h"]) + 0.02)
                if bottom_exceeds or (area < ref_area * args.segment_expand_min_ratio and center_shift < 0.18):
                    row["bbox_norm"] = ref_bbox
                    row["notes"] = (str(row.get("notes") or "") + f" | video-context segment reference bbox from {ref_row.get('time_sec')}s").strip(" |")
                    report["segment_reference_expansions"] += 1

        segment_rows_sorted = sorted(segment_rows, key=lambda row: float(row.get("time_sec", 0.0)))
        global_keep_rows_sorted = sorted(
            [
                row
                for row in rows
                if isinstance(row, dict)
                and is_keep_action(str(row.get("action") or ""))
                and clamp_bbox(row.get("bbox_norm"))
            ],
            key=lambda row: float(row.get("time_sec", 0.0)),
        )
        for row in segment_rows_sorted:
            if is_keep_action(str(row.get("action") or "")):
                continue
            if note_says_no_material(row.get("notes")):
                continue
            if note_recommends_full_green(row.get("notes")):
                continue
            time_sec = float(row.get("time_sec", 0.0))
            prev_keep = max(
                (keep for keep in global_keep_rows_sorted if float(keep.get("time_sec", 0.0)) < time_sec),
                key=lambda keep: float(keep.get("time_sec", 0.0)),
                default=None,
            )
            next_keep = min(
                (keep for keep in global_keep_rows_sorted if float(keep.get("time_sec", 0.0)) > time_sec),
                key=lambda keep: float(keep.get("time_sec", 0.0)),
                default=None,
            )
            if not prev_keep or not next_keep:
                continue
            if not ref_bbox:
                ref_bbox = safe_bbox_from_rows([prev_keep, next_keep])
                if not ref_bbox:
                    continue
            prev_gap = time_sec - float(prev_keep.get("time_sec", 0.0))
            next_gap = float(next_keep.get("time_sec", 0.0)) - time_sec
            if prev_gap > args.bridge_row_gap_max_sec or next_gap > args.bridge_row_gap_max_sec:
                continue
            row["action"] = "keep_bbox_raw"
            row["bbox_norm"] = ref_bbox
            row["notes"] = (
                str(row.get("notes") or "")
                + f" | video-context row bridge from {prev_keep.get('time_sec')}s and {next_keep.get('time_sec')}s"
            ).strip(" |")
            report["bridged_material_rows"] += 1

        if len(keep_rows) >= 2:
            first_keep = min(keep_rows, key=lambda row: float(row.get("time_sec", 0.0)))
            next_keep = min(
                (row for row in keep_rows if float(row.get("time_sec", 0.0)) > float(first_keep.get("time_sec", 0.0))),
                key=lambda row: float(row.get("time_sec", 0.0)),
                default=None,
            )
            prev_row = max(
                (
                    row for row in rows
                    if isinstance(row, dict) and float(row.get("time_sec", 0.0)) < float(first_keep.get("time_sec", 0.0))
                ),
                key=lambda row: float(row.get("time_sec", 0.0)),
                default=None,
            )
            if next_keep and prev_row:
                first_time = float(first_keep.get("time_sec", 0.0))
                next_time = float(next_keep.get("time_sec", 0.0))
                prev_action = str(prev_row.get("action") or "full_green")
                first_frame = str(first_keep.get("frame") or "")
                first_bbox = clamp_bbox(first_keep.get("bbox_norm"))
                next_bbox = clamp_bbox(next_keep.get("bbox_norm"))
                if (
                    not is_keep_action(prev_action)
                    and first_frame.startswith("transition_")
                    and (first_time - start) <= 0.55
                    and (next_time - first_time) <= 0.75
                    and not bbox_is_stably_continuous(first_bbox, next_bbox)
                ):
                    first_keep["action"] = "full_green"
                    first_keep["bbox_norm"] = None
                    first_keep["notes"] = (
                        str(first_keep.get("notes") or "")
                        + " | video-context late-start guardrail: hold full_green until material is fully established"
                    ).strip(" |")
                    report["late_start_forced_green"] += 1

        if len(keep_rows) >= 2:
            last_keep = max(keep_rows, key=lambda row: float(row.get("time_sec", 0.0)))
            prev_keep = max(
                (row for row in keep_rows if float(row.get("time_sec", 0.0)) < float(last_keep.get("time_sec", 0.0))),
                key=lambda row: float(row.get("time_sec", 0.0)),
                default=None,
            )
            next_row = min(
                (
                    row
                    for row in rows
                    if isinstance(row, dict) and float(row.get("time_sec", 0.0)) > float(last_keep.get("time_sec", 0.0))
                ),
                key=lambda row: float(row.get("time_sec", 0.0)),
                default=None,
            )
            if prev_keep and next_row and not is_keep_action(str(next_row.get("action") or "")):
                last_time = float(last_keep.get("time_sec", 0.0))
                next_time = float(next_row.get("time_sec", 0.0))
                last_bbox = clamp_bbox(last_keep.get("bbox_norm"))
                prev_bbox = clamp_bbox(prev_keep.get("bbox_norm"))
                if (
                    last_bbox
                    and bbox_is_stably_continuous(prev_bbox, last_bbox)
                    and (end - last_time) <= 0.35
                    and 0.0 < (next_time - end) <= 0.18
                ):
                    next_row["action"] = "keep_bbox_raw"
                    reset_row_bboxes(next_row, last_bbox)
                    next_row["confidence"] = min(float(next_row.get("confidence", 0.0)), 0.86)
                    next_row["notes"] = (
                        str(next_row.get("notes") or "")
                        + f" | video-context segment end hold from {last_time:.2f}s"
                    ).strip(" |")
                    report["late_end_hold_promotions"] += 1

    if extra_rows:
        rows.extend(extra_rows)
        rows.sort(key=lambda row: float(row.get("time_sec", 0.0)))

    payload["videocoding_version"] = "2.0"
    payload["frames"] = enrich_rows_videocoding2(rows)
    output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(output_path)
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
