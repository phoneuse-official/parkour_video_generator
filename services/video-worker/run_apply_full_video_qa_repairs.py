#!/usr/bin/env python3

from __future__ import annotations

import argparse
import copy
import json
import math
from pathlib import Path

from app.negative_profile import load_negative_profile, require_negative_profile
from app.hard_ad_qa_scope import is_creator_identity_issue, scope_creator_identity_payload
from app.subtitle_passthrough_scope import load_subtitle_passthrough_windows, scope_subtitle_payload


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--full-plan", required=True)
    parser.add_argument("--qa", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--original")
    parser.add_argument("--negative-profile")
    parser.add_argument("--hard-ad-start-sec", type=float)
    parser.add_argument("--subtitle-passthrough-windows")
    return parser.parse_args()


def interval_overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def x_interval(region: dict[str, object]) -> tuple[float, float]:
    if region.get("shape") == "circle":
        cx = float(region["cx"])
        r = float(region["r"])
        return cx - r, cx + r
    x = float(region["x"])
    return x, x + float(region["w"])


def y_interval(region: dict[str, object]) -> tuple[float, float]:
    if region.get("shape") == "circle":
        cy = float(region["cy"])
        r = float(region["r"])
        return cy - r, cy + r
    y = float(region["y"])
    return y, y + float(region["h"])


def rect_with_clamped_bottom(region: dict[str, object], new_bottom: float) -> dict[str, object] | None:
    if region.get("shape") != "rect":
        return region
    x = float(region["x"])
    y = float(region["y"])
    right = x + float(region["w"])
    bottom = min(y + float(region["h"]), new_bottom)
    h = bottom - y
    if h <= 0.02:
        return None
    return {
        "shape": "rect",
        "x": round(x, 6),
        "y": round(y, 6),
        "w": round(max(0.0, right - x), 6),
        "h": round(max(0.0, h), 6),
    }


def clamp_regions_with_negative_profile(
    regions: list[dict[str, object]],
    *,
    issue_start: float,
    issue_end: float,
    subtitle_tracks: list[dict[str, object]],
    character_tracks: list[dict[str, object]],
    pad: float = 0.008,
) -> list[dict[str, object]]:
    if not regions:
        return regions
    clamped: list[dict[str, object]] = []
    for region in regions:
        updated = dict(region)
        rx0, rx1 = x_interval(updated)
        ry0, ry1 = y_interval(updated)
        max_bottom = ry1

        for track in subtitle_tracks:
            if interval_overlap(issue_start, issue_end, float(track.get("start", 0.0)), float(track.get("end", 0.0))) <= 0.0:
                continue
            band = track.get("band_norm") or {}
            bx0 = float(band.get("x", 0.0))
            bx1 = bx0 + float(band.get("w", 0.0))
            by0 = float(band.get("y", 0.0))
            if interval_overlap(rx0, rx1, bx0, bx1) <= 0.05:
                continue
            if ry1 <= by0:
                continue
            max_bottom = min(max_bottom, by0 - pad)

        for track in character_tracks:
            if interval_overlap(issue_start, issue_end, float(track.get("start", 0.0)), float(track.get("end", 0.0))) <= 0.0:
                continue
            for character_region in track.get("regions_norm") or []:
                cx0, cx1 = x_interval(character_region)
                cy0, _cy1 = y_interval(character_region)
                if interval_overlap(rx0, rx1, cx0, cx1) <= 0.08:
                    continue
                if ry1 <= cy0:
                    continue
                max_bottom = min(max_bottom, cy0 - pad)

        if updated.get("shape") == "rect":
            maybe = rect_with_clamped_bottom(updated, max_bottom)
            if maybe:
                clamped.append(maybe)
        else:
            clamped.append(updated)
    return clamped


def overlap_ratio(a0: float, a1: float, b0: float, b1: float) -> float:
    inter = max(0.0, min(a1, b1) - max(a0, b0))
    denom = max(1e-6, min(a1 - a0, b1 - b0))
    return inter / denom


def regions_area(regions: list[dict[str, object]]) -> float:
    area = 0.0
    for region in regions:
        if region.get("shape") == "circle":
            r = float(region.get("r", 0.0))
            area += math.pi * r * r
        else:
            area += max(0.0, float(region.get("w", 0.0))) * max(0.0, float(region.get("h", 0.0)))
    return area


def segment_reference_area(segment: dict[str, object]) -> float:
    keyframes = segment.get("regions_keyframes") or []
    if not keyframes:
        return 0.0
    first_regions = keyframes[0].get("regions_norm") or []
    last_regions = keyframes[-1].get("regions_norm") or first_regions
    return max(regions_area(first_regions), regions_area(last_regions))


def neighbor_reference_area(segments: list[dict[str, object]], index: int) -> float:
    areas: list[float] = []
    for neighbor_index in (index - 1, index + 1):
        if 0 <= neighbor_index < len(segments):
            neighbor = segments[neighbor_index]
            if str(neighbor.get("action") or "") == "keep_regions":
                area = segment_reference_area(neighbor)
                if area > 0.0:
                    areas.append(area)
    return max(areas) if areas else 0.0


def normalize_keyframes_for_interval(
    suggested_keyframes: list[dict[str, object]],
    start: float,
    end: float,
) -> list[dict[str, object]]:
    if end - start <= 1e-6:
        return []
    keyed: list[dict[str, object]] = []
    for keyframe in suggested_keyframes:
        keyed.append(
            {
                "t": float(keyframe.get("t", start)),
                "regions_norm": keyframe.get("regions_norm") or [],
            }
        )
    keyed.sort(key=lambda item: item["t"])
    if not keyed:
        return []
    in_range = [item for item in keyed if start - 1e-6 <= item["t"] <= end + 1e-6]
    if not in_range:
        regions = keyed[0]["regions_norm"]
        return [
            {"t": round(start, 3), "regions_norm": regions},
            {"t": round(end, 3), "regions_norm": regions},
        ]
    if in_range[0]["t"] > start + 1e-6:
        in_range.insert(0, {"t": start, "regions_norm": in_range[0]["regions_norm"]})
    else:
        in_range[0]["t"] = start
    if in_range[-1]["t"] < end - 1e-6:
        in_range.append({"t": end, "regions_norm": in_range[-1]["regions_norm"]})
    else:
        in_range[-1]["t"] = end
    if len(in_range) == 1:
        in_range.append({"t": end, "regions_norm": in_range[0]["regions_norm"]})
    return [{"t": round(float(item["t"]), 3), "regions_norm": item["regions_norm"]} for item in in_range]


def clone_segment(
    segment: dict[str, object],
    start: float,
    end: float,
    *,
    action: str | None = None,
    keyframes: list[dict[str, object]] | None = None,
    reason_suffix: str = "",
) -> dict[str, object] | None:
    if end - start <= 1e-6:
        return None
    cloned = dict(segment)
    cloned["start"] = round(start, 3)
    cloned["end"] = round(end, 3)
    if action is not None:
        cloned["action"] = action
    action_now = str(cloned.get("action") or "full_green")
    if action_now == "full_green":
        cloned["regions_keyframes"] = []
        if action == "full_green" and "qa repair" in reason_suffix.casefold():
            cloned["source_admissibility_seed_blocked"] = True
            cloned["source_admissibility_seed_block_reason"] = (
                "subtractive full-video QA repair"
            )
    else:
        if keyframes is not None:
            cloned["regions_keyframes"] = keyframes
        else:
            existing = list(segment.get("regions_keyframes") or [])
            if existing:
                first_regions = (existing[0] or {}).get("regions_norm") or []
                last_regions = (existing[-1] or {}).get("regions_norm") or first_regions
                cloned["regions_keyframes"] = [
                    {"t": round(start, 3), "regions_norm": first_regions},
                    {"t": round(end, 3), "regions_norm": last_regions},
                ]
            else:
                cloned["regions_keyframes"] = []
    if reason_suffix:
        cloned["reason"] = f"{segment.get('reason', '')} | {reason_suffix}".strip(" |")
    return cloned


def merge_adjacent_segments(segments: list[dict[str, object]]) -> list[dict[str, object]]:
    if not segments:
        return []
    ordered = sorted(segments, key=lambda item: float(item.get("start", 0.0)))
    merged = [ordered[0]]
    for segment in ordered[1:]:
        prev = merged[-1]
        if (
            abs(float(prev.get("end", 0.0)) - float(segment.get("start", 0.0))) <= 1e-6
            and prev.get("action") == segment.get("action")
            and prev.get("regions_keyframes") == segment.get("regions_keyframes")
            and prev.get("reason") == segment.get("reason")
        ):
            prev["end"] = segment.get("end")
            continue
        merged.append(segment)
    return merged


def issue_bool(issue: dict[str, object], key: str, default: bool | None = None) -> bool | None:
    value = issue.get(key, default)
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    text = str(value).strip().lower()
    if text in {"true", "yes", "1"}:
        return True
    if text in {"false", "no", "0"}:
        return False
    return default


def issue_score(issue: dict[str, object], key: str, default: float) -> float:
    try:
        return float(issue.get(key, default))
    except (TypeError, ValueError):
        return default


def reviewer_has_final_regions(issue: dict[str, object]) -> bool:
    suggested_action = str(issue.get("suggested_action") or "").strip().lower()
    suggested_keyframes = issue.get("suggested_regions_keyframes") or []
    return suggested_action in {"adjust_regions", "keep_regions"} and bool(suggested_keyframes)


def frame_bbox_from_regions(regions: list[dict[str, object]]) -> dict[str, float] | None:
    if not regions:
        return None
    left = min(
        float(region["cx"]) - float(region["r"])
        if region.get("shape") == "circle"
        else float(region["x"])
        for region in regions
    )
    top = min(
        float(region["cy"]) - float(region["r"])
        if region.get("shape") == "circle"
        else float(region["y"])
        for region in regions
    )
    right = max(
        float(region["cx"]) + float(region["r"])
        if region.get("shape") == "circle"
        else float(region["x"]) + float(region["w"])
        for region in regions
    )
    bottom = max(
        float(region["cy"]) + float(region["r"])
        if region.get("shape") == "circle"
        else float(region["y"]) + float(region["h"])
        for region in regions
    )
    x = max(0.0, min(1.0, left))
    y = max(0.0, min(1.0, top))
    return {
        "x": round(x, 6),
        "y": round(y, 6),
        "w": round(max(0.0, min(1.0, right) - x), 6),
        "h": round(max(0.0, min(1.0, bottom) - y), 6),
    }


def nearest_frame_row(frames: list[dict[str, object]], target_time: float) -> dict[str, object]:
    if not frames:
        return {
            "time_sec": round(target_time, 3),
            "action": "full_green",
            "regions_norm": [],
            "bbox_norm": None,
        }
    return copy.deepcopy(
        min(
            frames,
            key=lambda row: (
                abs(float(row.get("time_sec", 0.0)) - target_time),
                float(row.get("time_sec", 0.0)),
            ),
        )
    )


def suggested_regions_at(issue: dict[str, object], target_time: float) -> list[dict[str, object]]:
    keyframes = [
        keyframe
        for keyframe in list(issue.get("suggested_regions_keyframes") or [])
        if isinstance(keyframe, dict) and isinstance(keyframe.get("regions_norm"), list)
    ]
    if keyframes:
        nearest = min(
            keyframes,
            key=lambda keyframe: abs(float(keyframe.get("t", target_time)) - target_time),
        )
        return [copy.deepcopy(region) for region in nearest.get("regions_norm") or [] if isinstance(region, dict)]
    direct = issue.get("suggested_regions_norm") or issue.get("regions_norm")
    if isinstance(direct, list):
        return [copy.deepcopy(region) for region in direct if isinstance(region, dict)]
    return []


def repaired_frame_row(
    base: dict[str, object],
    issue: dict[str, object],
    target_time: float,
) -> dict[str, object] | None:
    action = str(issue.get("suggested_action") or "").strip().lower()
    repaired = copy.deepcopy(base)
    repaired["time_sec"] = round(target_time, 3)
    if action == "full_green":
        repaired["action"] = "full_green"
        repaired["regions_norm"] = []
        repaired["bbox_norm"] = None
        repaired["source_admissibility_seed_blocked"] = True
        repaired["source_admissibility_seed_block_reason"] = (
            "subtractive full-video QA repair"
        )
    elif action in {"adjust_regions", "keep_regions"}:
        regions = suggested_regions_at(issue, target_time)
        if not regions:
            return None
        repaired["action"] = "keep_regions"
        repaired["regions_norm"] = regions
        repaired["bbox_norm"] = frame_bbox_from_regions(regions)
    else:
        return None
    note = str(repaired.get("notes") or repaired.get("reason") or "").strip()
    description = str(issue.get("description") or "manual crop repair").strip()
    repaired["notes"] = f"{note} | qa repair: {description}".strip(" |")
    return repaired


def apply_repairs_to_frames(
    frames: list[dict[str, object]],
    issues: list[dict[str, object]],
) -> tuple[list[dict[str, object]], int]:
    rows_by_time = {
        round(float(row.get("time_sec", 0.0)), 3): copy.deepcopy(row)
        for row in frames
        if isinstance(row, dict)
    }
    changed = 0
    for issue in issues:
        start = round(float(issue.get("start", 0.0)), 3)
        end = round(float(issue.get("end", start)), 3)
        if end < start:
            start, end = end, start
        issue_changed = False
        current_rows = [rows_by_time[key] for key in sorted(rows_by_time)]
        # Provider audit windows are inclusive: an issue reported through
        # 5.499s includes the frame at 5.499s.  Restoring the old plan exactly
        # at ``end`` used to undo the repair on that final reviewed frame and
        # caused the next full-video audit to report a one-frame failure at
        # every repaired boundary.  Keep the repaired geometry at ``end`` and
        # restore one serialized-plan tick later instead.
        restore_time = round(end + 0.001, 3)
        restore = nearest_frame_row(current_rows, restore_time)
        restore["time_sec"] = restore_time
        patch_times = {
            time_sec
            for time_sec in rows_by_time
            if start - 1e-6 <= time_sec <= end + 1e-6
        }
        patch_times.add(start)
        patch_times.add(end)
        for time_sec in sorted(patch_times):
            base = rows_by_time.get(time_sec) or nearest_frame_row(current_rows, time_sec)
            repaired = repaired_frame_row(base, issue, time_sec)
            if repaired is None:
                continue
            if rows_by_time.get(time_sec) != repaired:
                rows_by_time[time_sec] = repaired
                changed += 1
                issue_changed = True
        if issue_changed and end > start and rows_by_time.get(restore_time) != restore:
            rows_by_time[restore_time] = restore
            changed += 1
    return [rows_by_time[key] for key in sorted(rows_by_time)], changed


def main() -> int:
    args = parse_args()
    full_plan_path = Path(args.full_plan)
    qa_path = Path(args.qa)
    output_path = Path(args.output)
    negative_profile_path = Path(args.negative_profile) if args.negative_profile else None
    original_path = Path(args.original) if getattr(args, "original", None) else None

    full_plan = json.loads(full_plan_path.read_text(encoding="utf-8"))
    qa_payload = scope_creator_identity_payload(
        json.loads(qa_path.read_text(encoding="utf-8")),
        args.hard_ad_start_sec,
    )
    subtitle_passthrough_windows = load_subtitle_passthrough_windows(
        getattr(args, "subtitle_passthrough_windows", None)
    )
    if subtitle_passthrough_windows:
        # Repairs must never green out a declared passthrough window: drop
        # subtitle issues inside the windows before any repair is applied.
        qa_payload = scope_subtitle_payload(qa_payload, subtitle_passthrough_windows)
    issues = sorted(
        list(qa_payload.get("issues") or []),
        key=lambda issue: (
            1
            if is_creator_identity_issue(issue)
            and str(issue.get("suggested_action") or "").strip() == "full_green"
            else 0,
            float(issue.get("start", 0.0)),
        ),
    )
    if negative_profile_path is not None:
        if original_path is None:
            raise RuntimeError(
                "--original is required when --negative-profile is supplied; "
                "refusing an unbound destructive profile repair."
            )
        negative_profile = require_negative_profile(
            negative_profile_path,
            source_path=original_path,
            purpose="full-video QA repair",
        )
    else:
        negative_profile = load_negative_profile(None)
    subtitle_tracks = list(negative_profile.get("subtitle_tracks") or [])
    character_tracks = list(negative_profile.get("character_tracks") or [])
    frame_rows = [row for row in list(full_plan.get("frames") or []) if isinstance(row, dict)]
    if frame_rows:
        # Frame-based plans used to bypass the negative-profile clamp that the
        # legacy segment path applies below.  That made a precise repair-plan
        # crop capable of restoring the source video's baked subtitles or
        # template characters.  Clamp every executable keyframe before it can
        # touch the plan; the subsequent fresh QA remains the release proof.
        guarded_issues: list[dict[str, object]] = []
        for issue in issues:
            guarded = copy.deepcopy(issue)
            keyframes = []
            issue_start = float(guarded.get("start", 0.0))
            issue_end = float(guarded.get("end", issue_start))
            manual_operator_annotation = guarded.get("manual_operator_annotation") is True
            for keyframe in list(guarded.get("suggested_regions_keyframes") or []):
                if not isinstance(keyframe, dict):
                    continue
                proposed_regions = [
                    dict(region)
                    for region in list(keyframe.get("regions_norm") or [])
                    if isinstance(region, dict)
                ]
                keyframes.append(
                    {
                        **keyframe,
                        # Exact operator boxes are the escape hatch for a
                        # false-positive subtitle/character/gameplay profile.
                        # Re-clamping them with that same profile would erase
                        # the correction. Bounds, hard-ad scoping, source/plan
                        # hashes, fresh render, and fresh full QA still apply.
                        "regions_norm": proposed_regions
                        if manual_operator_annotation
                        else clamp_regions_with_negative_profile(
                            proposed_regions,
                            issue_start=issue_start,
                            issue_end=issue_end,
                            subtitle_tracks=subtitle_tracks,
                            character_tracks=character_tracks,
                        ),
                    }
                )
            if "suggested_regions_keyframes" in guarded:
                guarded["suggested_regions_keyframes"] = keyframes
            guarded_issues.append(guarded)
        repaired_frames, changed_frames = apply_repairs_to_frames(
            frame_rows,
            guarded_issues,
        )
        repaired = dict(full_plan)
        repaired["frames"] = repaired_frames
        repaired["repair_source_qa"] = str(qa_path)
        repaired["repair_changed_frames"] = changed_frames
        repaired["repair_changed_segments"] = changed_frames
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(repaired, ensure_ascii=False, indent=2), encoding="utf-8")
        print(
            json.dumps(
                {
                    "output": str(output_path),
                    "changed_segments": changed_frames,
                    "changed_frames": changed_frames,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0
    segments = list(full_plan.get("segments") or [])
    changed = 0
    for issue in issues:
        issue_start = float(issue.get("start", 0.0))
        issue_end = float(issue.get("end", issue_start))
        issue_type = str(issue.get("type") or "").strip().lower()
        hard_negative_leak = issue_type in {"subtitle_leak", "character_leak"} or is_creator_identity_issue(issue)
        reviewer_authoritative = reviewer_has_final_regions(issue)
        suggested_action = str(issue.get("suggested_action") or "").strip()
        suggested_keyframes = issue.get("suggested_regions_keyframes") or []
        material_present = issue_bool(issue, "material_present", False if suggested_action == "full_green" else True if suggested_action == "adjust_regions" else None)
        background_present = issue_bool(
            issue,
            "background_present",
            True if suggested_action in {"adjust_regions", "full_green"} else None,
        )
        safe_to_apply = issue_bool(issue, "safe_to_apply", None)
        if safe_to_apply is None:
            safe_to_apply = suggested_action in {"full_green", "adjust_regions", "keep_regions"}
        material_integrity_score = issue_score(issue, "material_integrity_score", 100.0)
        background_leak_score = issue_score(issue, "background_leak_score", 100.0)
        if safe_to_apply is False and not hard_negative_leak and not reviewer_authoritative:
            continue
        if suggested_action == "full_green" and background_present is False and not hard_negative_leak:
            continue
        if suggested_action == "adjust_regions" and background_present is False and material_present is not True:
            continue
        if suggested_action == "full_green" and material_present is True and not hard_negative_leak:
            continue
        if suggested_action == "adjust_regions" and background_present is not False and material_integrity_score < 55.0:
            continue
        if suggested_action in {"full_green", "adjust_regions", "keep_regions"}:
            rebuilt: list[dict[str, object]] = []
            changed_here = 0
            for idx, segment in enumerate(segments):
                seg_start = float(segment.get("start", 0.0))
                seg_end = float(segment.get("end", seg_start))
                ov_start = max(seg_start, issue_start)
                ov_end = min(seg_end, issue_end)
                if ov_end - ov_start <= 1e-6:
                    rebuilt.append(segment)
                    continue

                if seg_start < ov_start:
                    before = clone_segment(segment, seg_start, ov_start)
                    if before:
                        rebuilt.append(before)

                if suggested_action == "full_green":
                    middle = clone_segment(
                        segment,
                        ov_start,
                        ov_end,
                        action="full_green",
                        keyframes=[],
                        reason_suffix=f"qa repair: {issue.get('description', '')}",
                    )
                else:
                    middle_keyframes = normalize_keyframes_for_interval(suggested_keyframes, ov_start, ov_end)
                    if hard_negative_leak and not middle_keyframes:
                        middle_keyframes = normalize_keyframes_for_interval(
                            list(segment.get("regions_keyframes") or []),
                            ov_start,
                            ov_end,
                        )
                    if middle_keyframes and not reviewer_authoritative:
                        guarded_keyframes: list[dict[str, object]] = []
                        for keyframe in middle_keyframes:
                            guarded_regions = clamp_regions_with_negative_profile(
                                list(keyframe.get("regions_norm") or []),
                                issue_start=ov_start,
                                issue_end=ov_end,
                                subtitle_tracks=subtitle_tracks,
                                character_tracks=character_tracks,
                            )
                            guarded_keyframes.append(
                                {
                                    "t": float(keyframe.get("t", ov_start)),
                                    "regions_norm": guarded_regions,
                                }
                            )
                        middle_keyframes = guarded_keyframes
                    original_area = segment_reference_area(segment)
                    neighbor_area = neighbor_reference_area(segments, idx)
                    reference_area = max(original_area, neighbor_area)
                    new_area = 0.0
                    if middle_keyframes:
                        new_area = max(
                            regions_area(middle_keyframes[0].get("regions_norm") or []),
                            regions_area(middle_keyframes[-1].get("regions_norm") or []),
                        )
                    if reference_area > 0.0 and new_area > 0.0 and not reviewer_authoritative:
                        area_ratio = new_area / reference_area
                        if material_present is True and area_ratio < 0.42:
                            if hard_negative_leak:
                                area_ratio = 1.0
                            else:
                                if ov_end - ov_start < 1.2:
                                    continue
                                middle_keyframes = None
                    middle = clone_segment(
                        segment,
                        ov_start,
                        ov_end,
                        action="keep_regions",
                        keyframes=middle_keyframes,
                        reason_suffix=f"qa repair: {issue.get('description', '')}",
                    )
                if middle:
                    rebuilt.append(middle)

                if ov_end < seg_end:
                    after = clone_segment(segment, ov_end, seg_end)
                    if after:
                        rebuilt.append(after)
                changed_here += 1

            if changed_here > 0:
                segments = merge_adjacent_segments(rebuilt)
                changed += changed_here
                continue

        best_idx = None
        best_score = 0.0
        for idx, segment in enumerate(segments):
            seg_start = float(segment.get("start", 0.0))
            seg_end = float(segment.get("end", seg_start))
            score = overlap_ratio(seg_start, seg_end, issue_start, issue_end)
            if score > best_score:
                best_score = score
                best_idx = idx
        if best_idx is None or best_score < 0.8:
            continue

        target = dict(segments[best_idx])
        if suggested_action in {"keep_regions", "full_green"}:
            target["action"] = suggested_action
        if target["action"] == "full_green":
            target["regions_keyframes"] = []
            target["source_admissibility_seed_blocked"] = True
            target["source_admissibility_seed_block_reason"] = (
                "subtractive full-video QA repair"
            )
        elif suggested_keyframes:
            target["regions_keyframes"] = suggested_keyframes
        target["reason"] = f"{target.get('reason', '')} | qa repair: {issue.get('description', '')}".strip(" |")
        segments[best_idx] = target
        changed += 1

    repaired = dict(full_plan)
    repaired["segments"] = segments
    repaired["repair_source_qa"] = str(qa_path)
    repaired["repair_changed_segments"] = changed
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(repaired, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(output_path), "changed_segments": changed}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
