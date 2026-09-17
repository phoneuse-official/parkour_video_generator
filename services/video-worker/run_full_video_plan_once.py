#!/usr/bin/env python3

from __future__ import annotations

import argparse
import concurrent.futures
import copy
import json
import os
import time
from pathlib import Path

from app.case_learning import build_learning_prompt_block
from app.adaptive_sampling import (
    adaptive_scene_sampling_enabled,
    augment_times_near_scene_cuts,
    detect_scene_cut_times,
)
from app.config import CASE_LEARNING_MEMORY, ENV_FILE
from app.extraction_policy import must_cut_policy_block, preserve_policy_block
from app.hard_ad_qa_scope import hard_ad_creator_exception_block
from app.negative_profile import (
    build_negative_profile_prompt_block,
    load_negative_profile,
    normalized_negative_profile,
    require_negative_profile,
)
from app.video_case_loop import (
    clamp_bbox,
    clamp_circle,
    chat_completion,
    clip_window,
    extract_clip,
    extract_frame_image,
    extract_json,
    fill_missing_rows,
    model_sequence,
    read_env_file,
    render_overlay_clip,
    render_overlay_frame,
    request_audit_for_time,
    request_plan_for_time,
    sample_times,
    sorted_rows,
    stabilize_top_ui_rows,
    video_content,
    video_duration,
)

PLANNER_TIMEOUT_SEC = 30
PLANNER_MAX_ATTEMPTS = 1
REVIEWER_TIMEOUT_SEC = 70
REVIEWER_MAX_ATTEMPTS = 2


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--negative-profile")
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--planner-temperature", type=float, default=0.3)
    parser.add_argument("--reviewer-temperature", type=float, default=0.0)
    parser.add_argument("--director-mode", choices=("dual", "single"), default="dual")
    parser.add_argument("--planning-mode", choices=("segmented", "full"), default="segmented")
    parser.add_argument("--sample-every-sec", type=float, default=2.0)
    parser.add_argument(
        "--max-planner-samples",
        type=int,
        default=int(os.getenv("PROVEN_MAX_PLANNER_SAMPLES", "64")),
    )
    parser.add_argument("--clip-radius-sec", type=float, default=0.9)
    parser.add_argument("--max-workers", type=int, default=3)
    parser.add_argument("--reviewer-max-points", type=int, default=0)
    parser.add_argument("--timeline-chunk-sec", type=float, default=0.0)
    parser.add_argument("--hard-ad-start-sec", type=float)
    return parser.parse_args()


def build_full_video_plan_prompt(
    duration: float,
    learning_notes: str,
    negative_profile_notes: str,
    hard_ad_start_sec: float | None = None,
) -> list[dict[str, object]]:
    must_cut_policy = must_cut_policy_block()
    preserve_policy = preserve_policy_block()
    hard_ad_scope = hard_ad_creator_exception_block(hard_ad_start_sec)
    prompt = (
        "You are Director 1, the planning director for a full vertical short video. "
        "Watch the FULL original mp4 before answering. "
        f"The video duration is about {duration:.2f} seconds. "
        "Your job is to produce the WHOLE extraction plan for the entire video timeline, not just a sample frame. "
        "This is a candidate plan, not the final authority. A second review director will verify your boundaries with lower temperature. "
        "Goal: keep ONLY the true source material window(s) from the original template. "
        f"{must_cut_policy} "
        "Important rules: "
        "Always decide whether real source material is present before deciding how aggressively to cut. "
        f"{preserve_policy} "
        f"{hard_ad_scope} "
        "A circle region is allowed ONLY when the source material itself is truly circularly masked. "
        "Do NOT keep a circle just because it is visually salient. "
        "Recurring template reaction/facecam circles outside the depicted source content are not source material. A person or circular video naturally inside the depicted documentary, interview, news, product-demo, or app/video panel is source material. "
        "Never crop to a subpanel inside the real material window. Keep the whole real material content. "
        "If template background video is visible between panels, split into multiple rect regions so the gaps stay excluded. "
        "Do NOT keep even thin strips or corner patches of template background video around a real source panel. "
        "A white or black area alone does NOT automatically mean source material; only keep it when it is clearly part of a real source UI/card/panel/content area. "
        "If the material disappears, use full_green for that segment. "
        "If a moment is only template background motion or scenery flash with no meaningful source content, use full_green rather than guessing a keep region. "
        "Use as few segments as needed, but cover the whole video timeline from 0 to the end with no gaps and no overlaps. "
        "For each keep_regions segment, provide 1 to 3 keyframes that describe how the geometry changes through the segment. "
        "Do NOT lazily reuse one default rectangle across unrelated segments. The geometry must match the actual source panel extents in that interval. "
        "If two neighboring intervals truly have the same geometry that is fine, but if the panel size or placement changes, the regions must change too. "
        "For every segment, briefly explain what the real source material is, what must be cut away, and whether the boundaries need extra review. "
        "Use must_cut_layers as an array chosen only from background_video, subtitle, and character_overlay. "
        "Use source_material_kind as one short label such as ui_panel, terminal, webpage, screenshot, photo, video, or none. "
        "Use boundary_confidence to express how sure you are about the exact start/end and edge placement. "
        "When a segment is borderline or hard to see, lower boundary_confidence and write a concrete review_hint such as check top edge, check left leak, or verify transition boundary. "
        "All coordinates must be normalized 0..1 relative to the FULL ORIGINAL frame. Never return pixel coordinates. "
        "Return strict JSON only with this schema: "
        '{"segments":[{"start":0.0,"end":1.0,"action":"keep_regions|full_green","confidence":100,"boundary_confidence":100,"source_material_kind":"ui_panel|terminal|webpage|screenshot|photo|video|none","reason":"short","must_keep_reason":"short","must_cut_reason":"short","must_cut_layers":["background_video","subtitle","character_overlay"],"review_hint":"short","regions_keyframes":[{"t":0.0,"regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}]}]}]}. '
        "If action is full_green, regions_keyframes must be an empty array."
    )
    if learning_notes:
        prompt += "\n\n" + learning_notes
    if negative_profile_notes:
        prompt += "\n\n" + negative_profile_notes
    return [{"type": "text", "text": prompt}]


def merge_segment_plan(segments: list[dict[str, object]]) -> list[dict[str, object]]:
    if not segments:
        return []
    merged = [dict(segments[0])]
    for segment in segments[1:]:
        prev = merged[-1]
        contiguous = abs(float(prev.get("end", 0.0)) - float(segment.get("start", 0.0))) <= 1e-6
        same_action = prev.get("action") == segment.get("action")
        same_reason = prev.get("reason") == segment.get("reason")
        if not (contiguous and same_action and same_reason):
            merged.append(dict(segment))
            continue
        if prev.get("action") == "full_green":
            prev["end"] = segment["end"]
            continue
        prev_keyframes = list(prev.get("regions_keyframes") or [])
        next_keyframes = list(segment.get("regions_keyframes") or [])
        if not prev_keyframes or not next_keyframes:
            merged.append(dict(segment))
            continue
        if prev_keyframes[-1].get("regions_norm") != next_keyframes[0].get("regions_norm"):
            merged.append(dict(segment))
            continue
        prev["end"] = segment["end"]
        prev["regions_keyframes"] = [prev_keyframes[0], next_keyframes[-1]]
    return merged


def frames_to_segments_payload(frame_plan: dict[str, object], duration_sec: float) -> dict[str, object]:
    rows = sorted(frame_plan.get("frames") or [], key=lambda item: float(item.get("time_sec", 0.0)))
    segments: list[dict[str, object]] = []
    for index, row in enumerate(rows):
        start = round(float(row.get("time_sec", 0.0)), 3)
        if index + 1 < len(rows):
            end = round(float(rows[index + 1].get("time_sec", start)), 3)
        else:
            end = round(max(start, duration_sec), 3)
        if end - start <= 1e-6:
            continue

        action = str(row.get("action") or "full_green")
        confidence = float(row.get("confidence") or 0.0)
        reason = str(row.get("reason") or row.get("notes") or "")
        regions = list(row.get("regions_norm") or [])
        if action != "keep_regions" or not regions:
            segments.append(
                {
                    "start": start,
                    "end": end,
                    "action": "full_green",
                    "confidence": confidence,
                    "reason": reason,
                    "regions_keyframes": [],
                }
            )
            continue

        next_row = rows[index + 1] if index + 1 < len(rows) else None
        next_regions = list(next_row.get("regions_norm") or []) if next_row and str(next_row.get("action")) == "keep_regions" else regions
        if not next_regions:
            next_regions = regions
        segments.append(
            {
                "start": start,
                "end": end,
                "action": "keep_regions",
                "confidence": confidence,
                "reason": reason,
                "regions_keyframes": [
                    {"t": start, "regions_norm": regions},
                    {"t": end, "regions_norm": next_regions},
                ],
            }
        )
    return {
        "segments": merge_segment_plan(segments),
        "frame_size": frame_plan.get("frame_size") or [720, 1280],
        "source_plan_format": "frames",
    }


def choose_effective_sample_every(duration: float, requested_sample_every_sec: float) -> float:
    del duration
    sample_every_sec = max(0.5, float(requested_sample_every_sec))
    return round(min(sample_every_sec, 4.0), 3)


def limit_sample_times(times: list[float], max_samples: int) -> list[float]:
    """Uniformly cap paid planner samples while preserving both endpoints."""

    ordered = sorted(set(round(float(value), 3) for value in times))
    limit = max(2, int(max_samples or 0))
    if len(ordered) <= limit:
        return ordered
    indices = {
        round(index * (len(ordered) - 1) / (limit - 1))
        for index in range(limit)
    }
    return [ordered[index] for index in sorted(indices)]


def chunk_sample_times(times: list[float], chunk_sec: float) -> list[list[float]]:
    if chunk_sec <= 0.0 or len(times) <= 1:
        return [list(times)]
    batches: list[list[float]] = []
    current: list[float] = []
    batch_start: float | None = None
    for target_time in times:
        if batch_start is None:
            current = [target_time]
            batch_start = target_time
            continue
        if target_time - batch_start < chunk_sec:
            current.append(target_time)
            continue
        batches.append(current)
        current = [target_time]
        batch_start = target_time
    if current:
        batches.append(current)
    return batches


def fallback_plan_row(target_time: float, note: str) -> dict[str, object]:
    return {
        "time_sec": round(float(target_time), 3),
        "action": "full_green",
        "confidence": 0.0,
        "regions_norm": [],
        "bbox_norm": None,
        "notes": note,
    }


def fallback_review_row(current_row: dict[str, object], note: str) -> dict[str, object]:
    row = dict(current_row)
    row["confidence"] = min(float(row.get("confidence", 0.0)), 60.0)
    row["notes"] = f"{str(row.get('notes') or '').strip()} {note}".strip()
    return row


def median3(a: float, b: float, c: float) -> float:
    return sorted([float(a), float(b), float(c)])[1]


def row_bbox(regions: list[dict[str, object]]) -> dict[str, float] | None:
    rects = [region for region in regions if str(region.get("shape") or "") == "rect"]
    if not rects:
        return None
    left = min(float(region["x"]) for region in rects)
    top = min(float(region["y"]) for region in rects)
    right = max(float(region["x"]) + float(region["w"]) for region in rects)
    bottom = max(float(region["y"]) + float(region["h"]) for region in rects)
    return clamp_bbox({"x": left, "y": top, "w": right - left, "h": bottom - top})


def can_smooth_rect_triplet(prev: dict[str, object], curr: dict[str, object], next_row: dict[str, object]) -> bool:
    xs = [float(prev["x"]), float(curr["x"]), float(next_row["x"])]
    ys = [float(prev["y"]), float(curr["y"]), float(next_row["y"])]
    ws = [float(prev["w"]), float(curr["w"]), float(next_row["w"])]
    hs = [float(prev["h"]), float(curr["h"]), float(next_row["h"])]
    return (
        max(xs) - min(xs) <= 0.06
        and max(ys) - min(ys) <= 0.06
        and max(ws) - min(ws) <= 0.12
        and max(hs) - min(hs) <= 0.12
    )


def can_smooth_circle_triplet(prev: dict[str, object], curr: dict[str, object], next_row: dict[str, object]) -> bool:
    cxs = [float(prev["cx"]), float(curr["cx"]), float(next_row["cx"])]
    cys = [float(prev["cy"]), float(curr["cy"]), float(next_row["cy"])]
    rs = [float(prev["r"]), float(curr["r"]), float(next_row["r"])]
    return (
        max(cxs) - min(cxs) <= 0.05
        and max(cys) - min(cys) <= 0.05
        and max(rs) - min(rs) <= 0.08
    )


def smooth_region_triplet(prev: dict[str, object], curr: dict[str, object], next_row: dict[str, object]) -> dict[str, object] | None:
    shape = str(curr.get("shape") or "")
    if shape != str(prev.get("shape") or "") or shape != str(next_row.get("shape") or ""):
        return copy.deepcopy(curr)
    if shape == "rect":
        if not can_smooth_rect_triplet(prev, curr, next_row):
            return copy.deepcopy(curr)
        return {
            "shape": "rect",
            **(
                clamp_bbox(
                    {
                        "x": median3(prev["x"], curr["x"], next_row["x"]),
                        "y": median3(prev["y"], curr["y"], next_row["y"]),
                        "w": median3(prev["w"], curr["w"], next_row["w"]),
                        "h": median3(prev["h"], curr["h"], next_row["h"]),
                    }
                )
                or {
                    "x": float(curr["x"]),
                    "y": float(curr["y"]),
                    "w": float(curr["w"]),
                    "h": float(curr["h"]),
                }
            ),
        }
    if shape == "circle":
        if not can_smooth_circle_triplet(prev, curr, next_row):
            return copy.deepcopy(curr)
        return {
            "shape": "circle",
            **(
                clamp_circle(
                    {
                        "cx": median3(prev["cx"], curr["cx"], next_row["cx"]),
                        "cy": median3(prev["cy"], curr["cy"], next_row["cy"]),
                        "r": median3(prev["r"], curr["r"], next_row["r"]),
                    }
                )
                or {
                    "cx": float(curr["cx"]),
                    "cy": float(curr["cy"]),
                    "r": float(curr["r"]),
                }
            ),
        }
    return copy.deepcopy(curr)


def deterministic_smooth_rows(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    if len(rows) < 3:
        return [copy.deepcopy(row) for row in rows]
    source_rows = [copy.deepcopy(row) for row in rows]
    smoothed_rows = [copy.deepcopy(row) for row in rows]
    for index in range(1, len(source_rows) - 1):
        left = source_rows[index - 1]
        current = source_rows[index]
        right = source_rows[index + 1]
        if not all(str(item.get("action") or "") == "keep_regions" for item in (left, current, right)):
            continue
        left_regions = list(left.get("regions_norm") or [])
        current_regions = list(current.get("regions_norm") or [])
        right_regions = list(right.get("regions_norm") or [])
        if not current_regions or len(left_regions) != len(current_regions) or len(current_regions) != len(right_regions):
            continue
        updated_regions: list[dict[str, object]] = []
        changed = False
        for region_index in range(len(current_regions)):
            candidate = smooth_region_triplet(left_regions[region_index], current_regions[region_index], right_regions[region_index])
            if candidate is None:
                updated_regions = []
                break
            if candidate != current_regions[region_index]:
                changed = True
            updated_regions.append(candidate)
        if not updated_regions or not changed:
            continue
        smoothed_rows[index]["regions_norm"] = updated_regions
        smoothed_rows[index]["bbox_norm"] = row_bbox(updated_regions)
        notes = str(smoothed_rows[index].get("notes") or "").strip()
        smoothed_rows[index]["notes"] = f"{notes} deterministic-smoothed".strip()
    return smoothed_rows


def row_primary_rect(row: dict[str, object]) -> dict[str, object] | None:
    regions = list(row.get("regions_norm") or [])
    if len(regions) != 1:
        return None
    region = regions[0]
    if str(region.get("shape") or "") != "rect":
        return None
    return region


def interval_overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def rect_with_clamped_bottom(region: dict[str, object], new_bottom: float) -> dict[str, object] | None:
    if str(region.get("shape") or "") != "rect":
        return None
    x = float(region.get("x", 0.0))
    y = float(region.get("y", 0.0))
    right = x + float(region.get("w", 0.0))
    bottom = min(y + float(region.get("h", 0.0)), new_bottom)
    if bottom - y <= 0.02:
        return None
    return {
        "shape": "rect",
        "x": round(x, 6),
        "y": round(y, 6),
        "w": round(max(0.0, right - x), 6),
        "h": round(max(0.0, bottom - y), 6),
    }


def clamp_row_with_negative_profile(
    row: dict[str, object],
    *,
    start: float,
    end: float,
    subtitle_tracks: list[dict[str, object]],
    character_tracks: list[dict[str, object]],
    pad: float = 0.008,
) -> tuple[dict[str, object], dict[str, object] | None]:
    if str(row.get("action") or "") != "keep_regions":
        return copy.deepcopy(row), None
    rect = row_primary_rect(row)
    if rect is None:
        return copy.deepcopy(row), None
    x = float(rect.get("x", 0.0))
    y = float(rect.get("y", 0.0))
    w = float(rect.get("w", 0.0))
    h = float(rect.get("h", 0.0))
    if y > 0.22 or h < 0.24:
        return copy.deepcopy(row), None
    rx0 = x
    rx1 = x + w
    ry1 = y + h
    max_bottom = ry1
    sources: list[str] = []

    for track in subtitle_tracks:
        if interval_overlap(start, end, float(track.get("start", 0.0)), float(track.get("end", start))) <= 0.0:
            continue
        band = track.get("band_norm") or {}
        bx0 = float(band.get("x", 0.0))
        bx1 = bx0 + float(band.get("w", 0.0))
        by0 = float(band.get("y", 0.0))
        if interval_overlap(rx0, rx1, bx0, bx1) <= 0.05 or ry1 <= by0:
            continue
        max_bottom = min(max_bottom, by0 - pad)
        sources.append("subtitle")

    for track in character_tracks:
        if interval_overlap(start, end, float(track.get("start", 0.0)), float(track.get("end", start))) <= 0.0:
            continue
        for character_region in track.get("regions_norm") or []:
            if str(character_region.get("shape") or "") != "rect":
                continue
            cx0 = float(character_region.get("x", 0.0))
            cx1 = cx0 + float(character_region.get("w", 0.0))
            cy0 = float(character_region.get("y", 0.0))
            if interval_overlap(rx0, rx1, cx0, cx1) <= 0.08 or ry1 <= cy0:
                continue
            max_bottom = min(max_bottom, cy0 - pad)
            sources.append("character")

    if max_bottom >= ry1 - 0.005:
        return copy.deepcopy(row), None
    maybe = rect_with_clamped_bottom(rect, max_bottom)
    if maybe is None:
        clone = copy.deepcopy(row)
        clone["action"] = "full_green"
        clone["regions_norm"] = []
        clone["bbox_norm"] = None
        clone["notes"] = f"{str(clone.get('notes') or '').strip()} negative-profile-full-green".strip()
        return clone, {
            "time_sec": round(float(row.get("time_sec", 0.0)), 3),
            "rule": "negative_profile_full_green",
            "sources": sorted(set(sources)),
            "old_rect": {"x": round(x, 4), "y": round(y, 4), "w": round(w, 4), "h": round(h, 4)},
        }
    clone = copy.deepcopy(row)
    clone["regions_norm"] = [maybe]
    clone["bbox_norm"] = row_bbox([maybe])
    clone["notes"] = f"{str(clone.get('notes') or '').strip()} negative-profile-clamped".strip()
    return clone, {
        "time_sec": round(float(row.get("time_sec", 0.0)), 3),
        "rule": "negative_profile_clamp_bottom",
        "sources": sorted(set(sources)),
        "old_rect": {"x": round(x, 4), "y": round(y, 4), "w": round(w, 4), "h": round(h, 4)},
        "new_rect": {
            "x": round(float(maybe.get("x", 0.0)), 4),
            "y": round(float(maybe.get("y", 0.0)), 4),
            "w": round(float(maybe.get("w", 0.0)), 4),
            "h": round(float(maybe.get("h", 0.0)), 4),
        },
    }


def apply_negative_profile_clamps(
    rows: list[dict[str, object]],
    *,
    duration: float,
    subtitle_tracks: list[dict[str, object]],
    character_tracks: list[dict[str, object]],
) -> tuple[list[dict[str, object]], list[dict[str, object]]]:
    if not rows or (not subtitle_tracks and not character_tracks):
        return [copy.deepcopy(row) for row in rows], []
    updated: list[dict[str, object]] = []
    events: list[dict[str, object]] = []
    for index, row in enumerate(rows):
        start = float(row.get("time_sec", 0.0))
        if index + 1 < len(rows):
            end = float(rows[index + 1].get("time_sec", start))
        else:
            end = float(duration)
        clamped, event = clamp_row_with_negative_profile(
            row,
            start=start,
            end=end,
            subtitle_tracks=subtitle_tracks,
            character_tracks=character_tracks,
        )
        updated.append(clamped)
        if event:
            events.append(event)
    return updated, events


def take_negative_profile_prune_events(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    events: list[dict[str, object]] = []
    for row in rows:
        row_events = row.pop("_negative_profile_prune_events", [])
        if isinstance(row_events, list):
            events.extend(event for event in row_events if isinstance(event, dict))
    return events


def reason_is_suspiciously_generic(row: dict[str, object]) -> bool:
    text = str(row.get("reason") or row.get("notes") or "").strip().lower()
    if not text:
        return True
    generic_phrases = (
        "short",
        "source material panel",
        "source panel",
        "source material is visible",
        "source panel with",
        "source material panel",
    )
    if text in generic_phrases:
        return True
    if len(text) <= 24:
        return True
    return False


def row_has_reviewer_fallback(row: dict[str, object]) -> bool:
    text = str(row.get("reason") or row.get("notes") or "").strip().lower()
    return "reviewer fallback" in text


def row_has_source_evidence(row: dict[str, object]) -> bool:
    text = str(row.get("reason") or row.get("notes") or "").strip().lower()
    evidence_phrases = (
        "reviewer confirmed",
        "correctly isolates",
        "correctly identifies",
        "source material panel at the top",
        "source material panel is visible",
        "source ui panel",
        "real source material",
    )
    return any(phrase in text for phrase in evidence_phrases)


def row_transition_risk(left: dict[str, object] | None, current: dict[str, object], right: dict[str, object] | None) -> float:
    score = 0.0
    current_action = str(current.get("action") or "full_green")
    left_action = str(left.get("action") or current_action) if left else current_action
    right_action = str(right.get("action") or current_action) if right else current_action
    if current_action != left_action:
        score += 3.0
    if current_action != right_action:
        score += 3.0
    if current_action == "full_green" and (left_action == "keep_regions" or right_action == "keep_regions"):
        score += 2.0
    rect = row_primary_rect(current)
    if rect is not None:
        width = float(rect.get("w", 0.0))
        height = float(rect.get("h", 0.0))
        bottom = float(rect.get("y", 0.0)) + height
        if width >= 0.9 and height >= 0.82:
            score += 5.0
        if height >= 0.5:
            score += 2.0
        if bottom >= 0.58:
            score += 2.0
    if reason_is_suspiciously_generic(current):
        score += 1.5
    confidence = float(current.get("confidence") or 0.0)
    if confidence < 85.0:
        score += 2.0
    return score


def select_reviewer_target_times(
    rows: list[dict[str, object]],
    *,
    max_points: int,
    subtitle_tracks: list[dict[str, object]],
    character_tracks: list[dict[str, object]],
) -> list[float]:
    if max_points <= 0 or len(rows) <= max_points:
        return [round(float(row.get("time_sec", 0.0)), 3) for row in rows]

    scored: list[tuple[float, float]] = []
    for index, current in enumerate(rows):
        left = rows[index - 1] if index > 0 else None
        right = rows[index + 1] if index + 1 < len(rows) else None
        score = row_transition_risk(left, current, right)
        rect = row_primary_rect(current)
        if rect is not None:
            start = float(current.get("time_sec", 0.0))
            end = float(right.get("time_sec", start)) if right else start + 1.0
            probe_row, event = clamp_row_with_negative_profile(
                current,
                start=start,
                end=end,
                subtitle_tracks=subtitle_tracks,
                character_tracks=character_tracks,
            )
            if event:
                score += 4.0
            if str(probe_row.get("action") or "") == "full_green":
                score += 1.0
        scored.append((score, round(float(current.get("time_sec", 0.0)), 3)))

    selected = sorted(scored, key=lambda item: (-item[0], item[1]))[:max_points]
    selected_times = sorted({time_sec for _score, time_sec in selected})
    return selected_times


def conservative_prune_rows(rows: list[dict[str, object]]) -> tuple[list[dict[str, object]], list[dict[str, object]]]:
    if len(rows) < 3:
        return [copy.deepcopy(row) for row in rows], []
    pruned = [copy.deepcopy(row) for row in rows]
    events: list[dict[str, object]] = []
    for index in range(1, len(rows) - 1):
        left = rows[index - 1]
        current = rows[index]
        right = rows[index + 1]
        if str(current.get("action") or "") != "keep_regions":
            continue
        left_action = str(left.get("action") or "full_green")
        right_action = str(right.get("action") or "full_green")
        if left_action != "full_green" and right_action != "full_green":
            continue
        rect = row_primary_rect(current)
        if rect is None:
            continue
        width = float(rect.get("w", 0.0))
        height = float(rect.get("h", 0.0))
        area = width * height
        generic_reason = reason_is_suspiciously_generic(current)
        reviewer_fallback = row_has_reviewer_fallback(current)
        source_evidence = row_has_source_evidence(current)
        isolated = left_action == "full_green" and right_action == "full_green"
        isolated_tiny_keep = isolated and height <= 0.08
        weak_transition_keep = generic_reason and isolated and not source_evidence and area < 0.10
        reviewer_fallback_keep = reviewer_fallback and width >= 0.8 and height >= 0.34
        if not (isolated_tiny_keep or weak_transition_keep or reviewer_fallback_keep):
            continue
        replacement = copy.deepcopy(pruned[index])
        replacement["action"] = "full_green"
        replacement["regions_norm"] = []
        replacement["bbox_norm"] = None
        replacement["notes"] = f"{str(replacement.get('notes') or '').strip()} conservative-full-green".strip()
        pruned[index] = replacement
        events.append(
            {
                "time_sec": round(float(current.get("time_sec", 0.0)), 3),
                "reason": str(current.get("reason") or current.get("notes") or ""),
                "left_action": left_action,
                "right_action": right_action,
                "rect": {
                    "x": round(float(rect.get("x", 0.0)), 4),
                    "y": round(float(rect.get("y", 0.0)), 4),
                    "w": round(width, 4),
                    "h": round(height, 4),
                    "area": round(area, 4),
                },
                "rule": (
                    "isolated_tiny_keep"
                    if isolated_tiny_keep
                    else "reviewer_fallback_keep"
                    if reviewer_fallback_keep
                    else "generic_transition_keep"
                ),
            }
        )
    return pruned, events


def run_full_video_plan_single_pass(
    *,
    original: Path,
    work_dir: Path,
    api_base: str,
    api_key: str,
    models: list[str],
    duration: float,
    learning_notes: str,
    negative_profile_notes: str,
    planner_temperature: float,
    hard_ad_start_sec: float | None = None,
) -> tuple[Path, Path]:
    review_video = work_dir / f"{original.stem}_full_review.mp4"
    if not review_video.exists():
        extract_clip(original, review_video, 0.0, duration, scale_width=360)

    content = build_full_video_plan_prompt(
        duration,
        learning_notes,
        negative_profile_notes,
        hard_ad_start_sec,
    )
    content.append({"type": "text", "text": "Reference 1: full original review video."})
    content.append(video_content(review_video, api_base=api_base))

    raw_text = chat_completion(
        content,
        api_base,
        api_key,
        models,
        timeout_sec=90,
        max_attempts=1,
        temperature=planner_temperature,
        stage="full_video_plan",
    )
    raw_path = work_dir / f"{original.stem}_full_video_plan_raw.txt"
    raw_path.write_text(raw_text, encoding="utf-8")
    parsed = extract_json(raw_text)
    plan_path = work_dir / f"{original.stem}_full_video_plan.json"
    plan_path.write_text(json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
    return raw_path, plan_path


def run_full_video_plan_segmented(
    *,
    original: Path,
    work_dir: Path,
    api_base: str,
    api_key: str,
    models: list[str],
    duration: float,
    width: int,
    height: int,
    negative_profile_path: Path | None,
    negative_profile_notes: str,
    planner_temperature: float,
    reviewer_temperature: float,
    director_mode: str,
    sample_every_sec: float,
    clip_radius_sec: float,
    max_workers: int,
    reviewer_max_points: int,
    timeline_chunk_sec: float,
    hard_ad_start_sec: float | None = None,
    max_planner_samples: int = 64,
) -> tuple[Path, Path]:
    effective_sample_every_sec = choose_effective_sample_every(duration, sample_every_sec)
    base_times = sample_times(duration, effective_sample_every_sec)
    scene_cut_times: list[float] = []
    if adaptive_scene_sampling_enabled():
        try:
            scene_cut_times = detect_scene_cut_times(
                original,
                duration=duration,
            )
        except Exception as exc:
            print(f"[planner] adaptive scene sampling unavailable: {exc}", flush=True)
    times = augment_times_near_scene_cuts(
        base_times,
        scene_cut_times,
        duration=duration,
    )
    times = limit_sample_times(times, max_planner_samples)
    time_batches = chunk_sample_times(times, timeline_chunk_sec)
    samples_dir = work_dir / "segmented_plan_samples"
    planner_raw_dir = work_dir / "segmented_plan_planner_raw"
    planner_raw_dir.mkdir(parents=True, exist_ok=True)
    reviewer_raw_dir = work_dir / "segmented_plan_reviewer_raw"
    reviewer_enabled = director_mode == "dual"
    if reviewer_enabled:
        reviewer_raw_dir.mkdir(parents=True, exist_ok=True)

    extra_text_blocks = [negative_profile_notes] if negative_profile_notes else []
    hard_ad_scope = hard_ad_creator_exception_block(hard_ad_start_sec)
    if hard_ad_scope:
        extra_text_blocks.append(hard_ad_scope)
    negative_profile = (
        require_negative_profile(
            negative_profile_path,
            source_path=original,
            purpose="full-video planner clamp",
        )
        if negative_profile_path is not None
        else load_negative_profile(None)
    )
    subtitle_tracks = list(negative_profile.get("subtitle_tracks") or [])
    character_tracks = list(negative_profile.get("character_tracks") or [])
    trusted_negative_profile, _negative_profile_warnings = normalized_negative_profile(
        negative_profile,
        frame_width=width,
        frame_height=height,
    )
    template_prune_subtitle_tracks = list(trusted_negative_profile.get("subtitle_tracks") or [])
    template_prune_character_tracks = list(trusted_negative_profile.get("character_tracks") or [])
    planner_rows: dict[float, dict[str, object]] = {}

    def is_timeout_like(exc: Exception) -> bool:
        text = str(exc or "").lower()
        return (
            "timed out" in text
            or "timeout" in text
            or "read operation timed out" in text
            or "write operation timed out" in text
        )

    def planner_worker(args: tuple[int, float]) -> tuple[float, dict[str, object]]:
        index, target_time = args
        target_time = round(float(target_time), 3)
        start, end = clip_window(target_time, duration, clip_radius_sec)
        clip_dir = samples_dir / f"t_{target_time:05.2f}"
        original_clip = clip_dir / "original.mp4"
        target_frame = clip_dir / "target.jpg"
        extract_clip(original, original_clip, start, end)
        extract_frame_image(original, target_frame, target_time)
        raw_path = planner_raw_dir / f"sample_{index:03d}_{target_time:05.2f}.txt"
        attempts = 1
        last_exc: Exception | None = None
        for attempt in range(1, attempts + 1):
            try:
                row = request_plan_for_time(
                    original_clip,
                    target_frame,
                    target_time,
                    start,
                    end,
                    width,
                    height,
                    api_base,
                    api_key,
                    models,
                    raw_path,
                    timeout_sec=PLANNER_TIMEOUT_SEC,
                    max_attempts=PLANNER_MAX_ATTEMPTS,
                    final_authority=not reviewer_enabled,
                    temperature=planner_temperature,
                    extra_text_blocks=extra_text_blocks,
                    subtitle_tracks=template_prune_subtitle_tracks,
                    character_tracks=template_prune_character_tracks,
                )
                return target_time, row
            except Exception as exc:
                last_exc = exc
                if attempt >= attempts or not is_timeout_like(exc):
                    break
                if raw_path.exists():
                    raw_path.unlink()
                time.sleep(1.0)
        assert last_exc is not None
        exc = last_exc
        try:
            raw_path.write_text(
                json.dumps(
                    {
                        "fallback": True,
                        "stage": "planner",
                        "time_sec": target_time,
                        "attempts": attempts,
                        "error": str(exc),
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )
        except Exception:
            pass
        raise RuntimeError(f"planner failed at {target_time:.3f}s: {exc}") from exc

    planner_index_by_time = {round(float(target_time), 3): index for index, target_time in enumerate(times, start=1)}
    for batch_times in time_batches:
        planner_executor = concurrent.futures.ThreadPoolExecutor(max_workers=max_workers)
        planner_futures: list[concurrent.futures.Future[tuple[float, dict[str, object]]]] = []
        try:
            planner_futures = [
                planner_executor.submit(planner_worker, (planner_index_by_time[round(float(target_time), 3)], target_time))
                for target_time in batch_times
            ]
            for future in concurrent.futures.as_completed(planner_futures):
                target_time, row = future.result()
                planner_rows[target_time] = row
        except Exception:
            for future in planner_futures:
                future.cancel()
            planner_executor.shutdown(wait=False, cancel_futures=True)
            raise
        else:
            planner_executor.shutdown(wait=True)

    planner_rows = fill_missing_rows(times, planner_rows)
    reviewed_rows: dict[float, dict[str, object]]
    if reviewer_enabled:
        reviewer_input_rows = {key: dict(value) for key, value in planner_rows.items()}
        planner_row_list = sorted_rows(planner_rows)
        reviewer_target_times = set(
            select_reviewer_target_times(
                planner_row_list,
                max_points=reviewer_max_points,
                subtitle_tracks=subtitle_tracks,
                character_tracks=character_tracks,
            )
        )

        def reviewer_worker(args: tuple[int, float]) -> tuple[float, dict[str, object]]:
            index, target_time = args
            target_time = round(float(target_time), 3)
            row = reviewer_input_rows[target_time]
            start, end = clip_window(target_time, duration, clip_radius_sec)
            clip_dir = samples_dir / f"t_{target_time:05.2f}"
            original_clip = clip_dir / "original.mp4"
            target_frame = clip_dir / "target.jpg"
            overlay_clip = clip_dir / "overlay_v1.mp4"
            overlay_frame = clip_dir / "overlay_v1.jpg"
            render_overlay_clip(original, overlay_clip, start, end, row)
            render_overlay_frame(original, overlay_frame, target_time, row)
            raw_path = reviewer_raw_dir / f"sample_{index:03d}_{target_time:05.2f}.txt"
            try:
                audited = request_audit_for_time(
                    original_clip,
                    target_frame,
                    overlay_clip,
                    overlay_frame,
                    target_time,
                    row,
                    width,
                    height,
                    api_base,
                    api_key,
                    models,
                    raw_path,
                    timeout_sec=REVIEWER_TIMEOUT_SEC,
                    max_attempts=REVIEWER_MAX_ATTEMPTS,
                    temperature=reviewer_temperature,
                    extra_text_blocks=extra_text_blocks,
                    subtitle_tracks=template_prune_subtitle_tracks,
                    character_tracks=template_prune_character_tracks,
                )
            except Exception as exc:
                raw_path.write_text(
                    json.dumps(
                        {
                            "fallback": True,
                            "stage": "reviewer",
                            "time_sec": target_time,
                            "error": str(exc),
                        },
                        ensure_ascii=False,
                        indent=2,
                    ),
                    encoding="utf-8",
                )
                audited = fallback_review_row(row, f"reviewer fallback: {exc}")
            return target_time, audited

        reviewed_rows = {}
        reviewer_batches = chunk_sample_times(sorted(reviewer_target_times), timeline_chunk_sec)
        for batch_times in reviewer_batches:
            with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
                futures = [
                    executor.submit(reviewer_worker, (planner_index_by_time[round(float(target_time), 3)], target_time))
                    for target_time in batch_times
                ]
                for future in concurrent.futures.as_completed(futures):
                    target_time, row = future.result()
                    reviewed_rows[target_time] = row
        for target_time, row in reviewer_input_rows.items():
            if round(float(target_time), 3) not in reviewer_target_times:
                reviewed_rows[target_time] = dict(row)
        reviewed_rows = fill_missing_rows(times, reviewed_rows)
    else:
        reviewed_rows = {key: dict(value) for key, value in planner_rows.items()}
        reviewer_target_times = set()
    reviewed_frame_rows = deterministic_smooth_rows(sorted_rows(reviewed_rows))
    template_prune_events = take_negative_profile_prune_events(reviewed_frame_rows)
    reviewed_frame_rows, negative_profile_clamp_events = apply_negative_profile_clamps(
        reviewed_frame_rows,
        duration=duration,
        subtitle_tracks=subtitle_tracks,
        character_tracks=character_tracks,
    )
    negative_profile_clamp_events = [*template_prune_events, *negative_profile_clamp_events]
    reviewed_frame_rows, conservative_prune_events = conservative_prune_rows(reviewed_frame_rows)
    reviewed_frame_rows = stabilize_top_ui_rows(reviewed_frame_rows)
    frame_plan_payload = {
        "frames": reviewed_frame_rows,
        "frame_size": [width, height],
        "duration_sec": round(duration, 3),
        "planner_mode": "segmented_parallel",
        "director_mode": director_mode,
        "deterministic_smoothing": True,
        "negative_profile_clamping": True,
        "conservative_pruning": True,
        "sample_every_sec": effective_sample_every_sec,
        "requested_sample_every_sec": sample_every_sec,
        "adaptive_scene_sampling": adaptive_scene_sampling_enabled(),
        "scene_cut_times": scene_cut_times,
        "base_sample_count": len(base_times),
        "adaptive_sample_count": len(times),
        "clip_radius_sec": clip_radius_sec,
        "timeline_chunk_sec": timeline_chunk_sec,
    }

    frame_plan_path = work_dir / f"{original.stem}_full_video_plan_frames.json"
    frame_plan_path.write_text(json.dumps(frame_plan_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    segments_payload = frames_to_segments_payload(frame_plan_payload, duration)
    plan_path = work_dir / f"{original.stem}_full_video_plan.json"
    plan_path.write_text(json.dumps(segments_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    raw_payload = {
        "planning_mode": "segmented_parallel",
        "director_mode": director_mode,
        "reviewer_enabled": reviewer_enabled,
        "reviewer_sample_count": len(reviewer_target_times) if reviewer_enabled else 0,
        "reviewer_target_times": sorted(reviewer_target_times),
        "deterministic_smoothing": True,
        "negative_profile_clamping": True,
        "negative_profile_clamp_count": len(negative_profile_clamp_events),
        "negative_profile_clamp_events": negative_profile_clamp_events,
        "conservative_pruning": True,
        "conservative_prune_count": len(conservative_prune_events),
        "conservative_prune_events": conservative_prune_events,
        "sample_count": len(times),
        "base_sample_count": len(base_times),
        "adaptive_scene_sampling": adaptive_scene_sampling_enabled(),
        "scene_cut_count": len(scene_cut_times),
        "scene_cut_times": scene_cut_times,
        "planner_batch_count": len(time_batches),
        "planner_batch_sizes": [len(batch) for batch in time_batches],
        "sample_every_sec": effective_sample_every_sec,
        "requested_sample_every_sec": sample_every_sec,
        "clip_radius_sec": clip_radius_sec,
        "timeline_chunk_sec": timeline_chunk_sec,
        "planner_temperature": planner_temperature,
        "reviewer_temperature": reviewer_temperature,
        "planner_raw_dir": str(planner_raw_dir),
        "reviewer_raw_dir": str(reviewer_raw_dir) if reviewer_enabled else "",
        "frame_plan": str(frame_plan_path),
        "segment_plan": str(plan_path),
    }
    raw_path = work_dir / f"{original.stem}_full_video_plan_raw.txt"
    raw_path.write_text(json.dumps(raw_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return raw_path, plan_path


def main() -> int:
    args = parse_args()
    original = Path(args.original)
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)

    env_values = read_env_file(ENV_FILE)
    api_base = os.getenv("HEYTOKEN_API_BASE") or env_values.get("HEYTOKEN_API_BASE", "")
    api_key = os.getenv("HEYTOKEN_API_KEY") or env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini API credentials are missing from the environment file.")

    duration, width, height, _fps = video_duration(original)
    models = model_sequence(args.model, args.fallback_models)
    learning_notes = build_learning_prompt_block(CASE_LEARNING_MEMORY)
    negative_profile_notes = (
        build_negative_profile_prompt_block(
            Path(args.negative_profile),
            source_path=original,
        )
        if args.negative_profile
        else ""
    )

    if args.planning_mode == "full":
        raw_path, plan_path = run_full_video_plan_single_pass(
            original=original,
            work_dir=work_dir,
            api_base=api_base,
            api_key=api_key,
            models=models,
            duration=duration,
            learning_notes=learning_notes,
            negative_profile_notes=negative_profile_notes,
            planner_temperature=args.planner_temperature,
            hard_ad_start_sec=args.hard_ad_start_sec,
        )
    else:
        raw_path, plan_path = run_full_video_plan_segmented(
            original=original,
            work_dir=work_dir,
            api_base=api_base,
            api_key=api_key,
            models=models,
            duration=duration,
            width=width,
            height=height,
            negative_profile_path=Path(args.negative_profile) if args.negative_profile else None,
            negative_profile_notes=negative_profile_notes,
            planner_temperature=args.planner_temperature,
            reviewer_temperature=args.reviewer_temperature,
            director_mode=args.director_mode,
            sample_every_sec=args.sample_every_sec,
            clip_radius_sec=args.clip_radius_sec,
            max_workers=max(1, args.max_workers),
            reviewer_max_points=max(0, args.reviewer_max_points),
            timeline_chunk_sec=max(0.0, args.timeline_chunk_sec),
            hard_ad_start_sec=args.hard_ad_start_sec,
            max_planner_samples=max(2, args.max_planner_samples),
        )

    print(json.dumps({"raw": str(raw_path), "plan": str(plan_path)}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
