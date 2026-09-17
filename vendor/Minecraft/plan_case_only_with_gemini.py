#!/usr/bin/env python3

from __future__ import annotations

import argparse
import base64
import concurrent.futures
import json
import math
import re
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Dict, List

import cv2
import numpy as np

from case_only_memory import summarize_memory_for_prompt
from gemini_video_api import reserve_llm_request
from videocoding2_plan import enrich_rows_videocoding2, normalize_plan_row_videocoding2


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--api-base", required=True)
    parser.add_argument("--api-key", required=True)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--sample-every-sec", type=float, default=1.0)
    parser.add_argument("--analysis-sample-every-sec", type=float, default=2.0)
    parser.add_argument("--batch-size", type=int, default=6)
    parser.add_argument("--target-height", type=int, default=540)
    parser.add_argument("--request-timeout-sec", type=int, default=90)
    parser.add_argument("--max-retries", type=int, default=2)
    parser.add_argument("--retry-backoff-sec", type=float, default=4.0)
    parser.add_argument("--temperature", type=float, default=0.0)
    parser.add_argument("--top-p", type=float, default=0.0)
    parser.add_argument("--batch-workers", type=int, default=3)
    parser.add_argument("--chunk-window-sec", type=float, default=0.0)
    parser.add_argument("--chunk-overlap-sec", type=float, default=0.5)
    parser.add_argument("--resume", action="store_true", default=True)
    parser.add_argument("--memory-file")
    parser.add_argument("--video-context-file")
    return parser.parse_args()


def model_sequence(primary_model: str, fallback_models: str) -> list[str]:
    names = [primary_model, *[part.strip() for part in fallback_models.split(",") if part.strip()]]
    seen: set[str] = set()
    ordered: list[str] = []
    for name in names:
        if name in seen:
            continue
        seen.add(name)
        ordered.append(name)
    return ordered


def resize_frame(frame: np.ndarray, target_height: int = 720) -> np.ndarray:
    h, w = frame.shape[:2]
    if h == target_height:
        return frame
    scale = target_height / float(h)
    return cv2.resize(frame, (int(round(w * scale)), target_height), interpolation=cv2.INTER_AREA)


def draw_label(frame: np.ndarray, text: str) -> np.ndarray:
    out = frame.copy()
    cv2.rectangle(out, (0, 0), (out.shape[1], 42), (12, 12, 12), -1)
    cv2.putText(
        out,
        text,
        (14, 28),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.8,
        (255, 255, 255),
        2,
        cv2.LINE_AA,
    )
    return out


def sample_times(duration: float, step: float) -> List[float]:
    count = max(1, int(math.floor(duration / step)) + 1)
    times = [round(i * step, 3) for i in range(count)]
    safe_end = max(0.0, duration - 0.12)
    if safe_end - times[-1] > max(0.2, step * 0.5):
        times.append(round(safe_end, 3))
    return [min(t, safe_end) for t in times]


def merge_times(*groups: list[float]) -> list[float]:
    merged: set[float] = set()
    for group in groups:
        for value in group:
            merged.add(round(float(value), 3))
    return sorted(merged)


def read_frame_at(cap: cv2.VideoCapture, time_sec: float) -> np.ndarray:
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


def create_frames(
    original_path: Path,
    frames_dir: Path,
    sample_every_sec: float,
    target_height: int,
) -> tuple[list[dict[str, object]], int, int]:
    cap = cv2.VideoCapture(str(original_path))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open {original_path}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    duration = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) / fps)
    times = sample_times(duration, sample_every_sec)
    frames: list[dict[str, object]] = []
    for idx, time_sec in enumerate(times, start=1):
        frame = read_frame_at(cap, time_sec)
        image = draw_label(resize_frame(frame, target_height=target_height), f"Original {time_sec:05.2f}s")
        path = frames_dir / f"frame_{idx:03d}_{time_sec:05.2f}s.jpg"
        cv2.imwrite(str(path), image, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
        frames.append({"frame": path.name, "time_sec": round(time_sec, 3), "path": str(path)})
    cap.release()
    return frames, width, height


def create_frames_at_times(
    original_path: Path,
    frames_dir: Path,
    times: list[float],
    target_height: int,
    prefix: str,
) -> tuple[list[dict[str, object]], int, int]:
    cap = cv2.VideoCapture(str(original_path))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open {original_path}")
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    frames: list[dict[str, object]] = []
    for idx, time_sec in enumerate(sorted(times), start=1):
        frame = read_frame_at(cap, time_sec)
        image = draw_label(resize_frame(frame, target_height=target_height), f"Original {time_sec:05.2f}s")
        path = frames_dir / f"{prefix}_{idx:03d}_{time_sec:05.2f}s.jpg"
        cv2.imwrite(str(path), image, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
        frames.append({"frame": path.name, "time_sec": round(time_sec, 3), "path": str(path)})
    cap.release()
    return frames, width, height


def image_content(path: Path) -> Dict[str, object]:
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    return {
        "type": "image_url",
        "image_url": {
            "url": f"data:image/jpeg;base64,{encoded}",
        },
    }


def extract_json(text: str) -> Dict[str, object]:
    stripped = text.strip()
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", stripped, re.DOTALL)
        if not match:
            raise ValueError(f"Model did not return JSON: {text}")
        candidate = match.group(0)
        candidate = re.sub(r",\s*([}\]])", r"\1", candidate)
        return json.loads(candidate)


def summarize_video_context(video_context_file: str | None) -> str:
    if not video_context_file:
        return ""
    path = Path(video_context_file)
    if not path.exists():
        return ""
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return ""

    lines: list[str] = []
    summary = str(payload.get("summary") or "").strip()
    if summary:
        lines.append(f"Full-video understanding summary: {summary}")

    global_findings = payload.get("global_findings")
    if isinstance(global_findings, dict):
        compact = ", ".join(
            f"{key}={value}"
            for key, value in global_findings.items()
            if key in {"material_present", "minecraft_present", "source_subtitles_present", "characters_present", "shape_variety"}
        )
        if compact:
            lines.append("Global findings: " + compact)

    segments = payload.get("segments")
    if isinstance(segments, list) and segments:
        lines.append("Video-level segment guidance:")
        for segment in segments[:14]:
            if not isinstance(segment, dict):
                continue
            lines.append(
                "- "
                f'{float(segment.get("start_sec", 0.0)):.2f}-{float(segment.get("end_sec", 0.0)):.2f}s '
                f'material_present={segment.get("material_present")} '
                f'shape={segment.get("material_shape", "unknown")} '
                f'region={segment.get("material_region", "unknown")} '
                f'minecraft={segment.get("minecraft_visible", "unknown")} '
                f'subtitles={segment.get("source_subtitle_pollution", "unknown")} '
                f'characters={segment.get("character_pollution", "unknown")} '
                f'risk={segment.get("risk", "unknown")} '
                f'recommended={segment.get("recommended_action", "unknown")}'
            )

    anchors = payload.get("anchor_hints")
    if isinstance(anchors, list) and anchors:
        lines.append("Anchor hints:")
        for anchor in anchors[:10]:
            if not isinstance(anchor, dict):
                continue
            lines.append(
                "- "
                f'{float(anchor.get("time_sec", 0.0)):.2f}s '
                f'material_present={anchor.get("material_present")} '
                f'shape={anchor.get("material_shape", "unknown")} '
                f'region={anchor.get("material_region", "unknown")} '
                f'recommended={anchor.get("recommended_action", "unknown")}'
            )
    return "\n".join(lines)


def build_prompt(
    batch_frames: list[dict[str, object]],
    memory_text: str = "",
    video_context_text: str = "",
    chunk_hint: str = "",
) -> list[dict[str, object]]:
    intro = (
        "You are generating an executable repair plan for a vertical reel. "
        "Each image is one ORIGINAL frame from the reel. "
        "The output video goal is case_only_green: keep ONLY the case-study material window from the original frame, "
        "and replace everything else with pure chroma green #00FF00. "
        "The bbox must tightly contain only the material window. "
        "Anything inside the real material window, including app UI, screenshots, cards, white panels, and text inside that window, must remain. "
        "Do NOT include Minecraft background, cartoon characters, source subtitles, meme captions, CTA stickers, highlight bars, yellow words, overlays, or shadows. "
        "Hard-negative leakage examples include stone strips, dirt or grass blocks, leaves, ice walls, end-stone caves, sky, cliffs, rails, lava, or any thin gameplay strip along the edge of a white card or black panel. "
        "Those textures are forbidden only when they belong to the template background layer; if they are genuinely inside the source material itself, keep them. "
        "Do not return tiny fragments, partial subtitle strips, or unreadable slivers as the material window. "
        "When a real material window exists, prefer the whole readable window over a smaller fragment. "
        "If source subtitles, stickers, or cartoon heads overlap the lower edge, crop slightly tighter on that edge to exclude them while keeping the real UI or card readable. "
        "If no material window should remain in that frame, choose full_green. "
        "Return strict JSON only with this schema: "
        '{"frames":[{"frame":"frame_001_00.00s.jpg","time_sec":0.0,"action":"keep_bbox|full_green","confidence":0.0,'
        '"bbox_norm":{"x":0.0,"y":0.0,"w":0.0,"h":0.0},'
        '"outer_bbox_norm":{"x":0.0,"y":0.0,"w":0.0,"h":0.0},'
        '"content_bbox_norm":{"x":0.0,"y":0.0,"w":0.0,"h":0.0},'
        '"exclude_zones_norm":[{"x":0.0,"y":0.0,"w":0.0,"h":0.0}],'
        '"layout_type":"top_window|center_window|mixed_panel|full_frame|transition|no_material|unknown",'
        '"transition_risk":"low|medium|high","notes":"short"}]}. '
        "When action is full_green, set bbox_norm to null. "
        "bbox_norm and outer_bbox_norm are normalized to the FULL ORIGINAL frame. "
        "content_bbox_norm is the tighter true content area inside the outer bbox. "
        "exclude_zones_norm contains normalized areas inside the outer bbox that must be forced green, such as subtitle strips or original-background residue. "
        "Only return items for the frames in this batch."
    )
    if memory_text:
        intro += "\nTemplate memory from previous same-template runs:\n" + memory_text
    if video_context_text:
        intro += "\nFull-video Gemini understanding:\n" + video_context_text
    if chunk_hint:
        intro += "\nLocal time-window focus:\n" + chunk_hint
    content: list[dict[str, object]] = [{"type": "text", "text": intro}]
    for frame in batch_frames:
        content.append({"type": "text", "text": f'Frame {frame["frame"]}, time_sec={frame["time_sec"]:.2f}'})
        content.append(image_content(Path(str(frame["path"]))))
    return content


def chat_completion(
    content: list[dict[str, object]],
    api_base: str,
    api_key: str,
    models: list[str],
    request_timeout_sec: int,
    max_retries: int,
    retry_backoff_sec: float,
    temperature: float | None,
    top_p: float | None,
) -> str:
    errors: list[str] = []
    for model in models:
        last_error: Exception | None = None
        for attempt in range(max_retries):
            reserve_llm_request(stage="legacy_case_plan", provider="legacy_provider", model=model)
            payload = {
                "model": model,
                "messages": [{"role": "user", "content": content}],
            }
            if temperature is not None:
                payload["temperature"] = float(temperature)
            if top_p is not None:
                payload["top_p"] = float(top_p)
            request = urllib.request.Request(
                f"{api_base.rstrip('/')}/chat/completions",
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {api_key}",
                },
                method="POST",
            )
            try:
                with urllib.request.urlopen(request, timeout=request_timeout_sec) as response:
                    data = json.loads(response.read().decode("utf-8"))
                return data["choices"][0]["message"]["content"]
            except urllib.error.HTTPError as exc:
                body = exc.read().decode("utf-8", errors="ignore")[:500]
                last_error = RuntimeError(f"{model} HTTP {exc.code}: {body or exc.reason}")
                if exc.code in (400, 401, 403, 404, 422):
                    break
            except urllib.error.URLError as exc:
                last_error = exc
            if attempt < max_retries - 1:
                time.sleep(min(20.0, retry_backoff_sec * (2**attempt)))
        if last_error:
            errors.append(str(last_error))
    raise RuntimeError("chat_completion failed across models: " + " | ".join(errors))


def normalize_rows(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    normalized: list[dict[str, object]] = []
    for row in rows:
        normalized_row = normalize_plan_row_videocoding2(
            {
                "frame": row["frame"],
                "time_sec": float(row["time_sec"]),
                "action": row["action"],
                "confidence": float(row.get("confidence", 0.0)),
                "bbox_norm": clamp_bbox(row.get("bbox_norm")),
                "outer_bbox_norm": clamp_bbox(row.get("outer_bbox_norm")),
                "content_bbox_norm": clamp_bbox(row.get("content_bbox_norm")),
                "exclude_zones_norm": row.get("exclude_zones_norm") if isinstance(row.get("exclude_zones_norm"), list) else [],
                "layout_type": row.get("layout_type", "unknown"),
                "transition_risk": row.get("transition_risk", "unknown"),
                "notes": row.get("notes", ""),
            }
        )
        normalized.append(normalized_row)
    return normalized


def is_tiny_bbox(bbox: dict[str, float] | None) -> bool:
    if not bbox:
        return False
    width = float(bbox.get("w", 0.0))
    height = float(bbox.get("h", 0.0))
    area = width * height
    return width <= 0.12 or height <= 0.12 or area <= 0.045


def note_text(row: dict[str, object]) -> str:
    return str(row.get("notes") or "").strip().lower()


def median_value(values: list[float]) -> float:
    if not values:
        return 0.0
    return float(np.median(np.asarray(values, dtype=float)))


def append_unique_tag(note: object, tag: str) -> str:
    text = str(note or "").strip()
    if tag in text:
        return text
    return (text + " " + tag).strip()


def is_panel_like_row(row: dict[str, object]) -> bool:
    if str(row.get("action")) != "keep_bbox":
        return False
    bbox = row.get("bbox_norm")
    if not isinstance(bbox, dict):
        return False
    x = float(bbox.get("x", 0.0))
    y = float(bbox.get("y", 0.0))
    w = float(bbox.get("w", 0.0))
    h = float(bbox.get("h", 0.0))
    text = note_text(row)
    panel_keywords = (
        "material window",
        "3d",
        "viewer",
        "interface",
        "download",
        "software",
        "logo card",
        "mesh",
        "helmet",
        "model preview",
        "asset preview",
    )
    return (
        x <= 0.09
        and 0.06 <= y <= 0.13
        and w >= 0.82
        and h >= 0.26
        and any(keyword in text for keyword in panel_keywords)
    )


def is_stabilizable_panel_row(row: dict[str, object]) -> bool:
    if str(row.get("action")) != "keep_bbox":
        return False
    bbox = row.get("bbox_norm")
    if not isinstance(bbox, dict):
        return False
    x = float(bbox.get("x", 0.0))
    y = float(bbox.get("y", 0.0))
    w = float(bbox.get("w", 0.0))
    h = float(bbox.get("h", 0.0))
    text = note_text(row)
    panel_keywords = (
        "material window",
        "case study",
        "case-study",
        "workflow",
        "window",
        "viewer",
        "interface",
        "software",
        "panel",
        "card",
        "logo",
        "preview",
        "download",
        "terminal",
        "code",
        "3d",
        "model",
        "ui",
    )
    if "no material" in text or "only minecraft" in text or "gameplay only" in text:
        return False
    return (
        x <= 0.14
        and 0.04 <= y <= 0.16
        and w >= 0.72
        and 0.22 <= h <= 0.62
        and any(keyword in text for keyword in panel_keywords)
    )


def panel_bottom_floor(row: dict[str, object]) -> float:
    text = note_text(row)
    if "logo card" in text:
        return 0.50
    if "download" in text or "interface" in text or "viewer" in text or "mesh" in text:
        return 0.52
    return 0.50


def protect_panel_bottom_edges(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    if not rows:
        return rows
    ordered = sorted(rows, key=lambda item: float(item["time_sec"]))
    for index, row in enumerate(ordered):
        if not is_panel_like_row(row):
            continue
        bbox = row.get("bbox_norm")
        assert isinstance(bbox, dict)
        current_bottom = float(bbox["y"]) + float(bbox["h"])
        min_bottom = panel_bottom_floor(row)
        neighbor_bottoms: list[float] = []
        for delta in (1, 2):
            for neighbor_index in (index - delta, index + delta):
                if neighbor_index < 0 or neighbor_index >= len(ordered):
                    continue
                neighbor = ordered[neighbor_index]
                if not is_panel_like_row(neighbor):
                    continue
                neighbor_bbox = neighbor.get("bbox_norm")
                if not isinstance(neighbor_bbox, dict):
                    continue
                neighbor_bottoms.append(float(neighbor_bbox["y"]) + float(neighbor_bbox["h"]))
        if neighbor_bottoms:
            min_bottom = max(min_bottom, min(max(neighbor_bottoms), 0.54))
        target_bottom = min(0.54, max(current_bottom, min_bottom))
        if target_bottom <= current_bottom + 0.015:
            continue
        expanded = clamp_bbox(
            {
                "x": float(bbox["x"]),
                "y": float(bbox["y"]),
                "w": float(bbox["w"]),
                "h": target_bottom - float(bbox["y"]),
            }
        )
        if not expanded:
            continue
        row["bbox_norm"] = expanded
        row["notes"] = append_unique_tag(row.get("notes"), "[bottom_edge_protected]")
        row["confidence"] = min(float(row.get("confidence", 0.0)), 0.92)
    return ordered


def bbox_edges(bbox: dict[str, float]) -> tuple[float, float, float, float]:
    left = float(bbox["x"])
    top = float(bbox["y"])
    right = left + float(bbox["w"])
    bottom = top + float(bbox["h"])
    return left, top, right, bottom


def bbox_from_edges(left: float, top: float, right: float, bottom: float) -> dict[str, float] | None:
    return clamp_bbox({"x": left, "y": top, "w": right - left, "h": bottom - top})


def blend_edge(current: float, target: float, *, threshold: float, weight: float) -> float:
    if abs(current - target) <= threshold:
        return current
    return current + (target - current) * weight


def belongs_to_same_panel_run(prev_row: dict[str, object], row: dict[str, object]) -> bool:
    prev_bbox = prev_row.get("bbox_norm")
    bbox = row.get("bbox_norm")
    if not isinstance(prev_bbox, dict) or not isinstance(bbox, dict):
        return False
    prev_time = float(prev_row.get("time_sec", 0.0))
    time_sec = float(row.get("time_sec", 0.0))
    if time_sec - prev_time > 2.6:
        return False
    prev_left, prev_top, prev_right, prev_bottom = bbox_edges(prev_bbox)
    left, top, right, bottom = bbox_edges(bbox)
    prev_width = max(1e-6, prev_right - prev_left)
    width = max(1e-6, right - left)
    prev_height = max(1e-6, prev_bottom - prev_top)
    height = max(1e-6, bottom - top)
    iou = bbox_iou(prev_bbox, bbox)
    shift = bbox_center_shift(prev_bbox, bbox)
    width_ratio = min(prev_width, width) / max(prev_width, width)
    height_ratio = min(prev_height, height) / max(prev_height, height)
    return (
        abs(top - prev_top) <= 0.07
        and shift <= 0.12
        and width_ratio >= 0.72
        and height_ratio >= 0.68
        and (iou >= 0.18 or abs(bottom - prev_bottom) <= 0.08)
    )


def stabilize_panel_runs(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    if not rows:
        return rows
    ordered = sorted(rows, key=lambda item: float(item["time_sec"]))
    run_groups: list[list[int]] = []
    current_group: list[int] = []
    prev_index: int | None = None
    for index, row in enumerate(ordered):
        if not is_stabilizable_panel_row(row):
            if current_group:
                run_groups.append(current_group)
                current_group = []
            prev_index = None
            continue
        if prev_index is None:
            current_group = [index]
            prev_index = index
            continue
        if belongs_to_same_panel_run(ordered[prev_index], row):
            current_group.append(index)
        else:
            if current_group:
                run_groups.append(current_group)
            current_group = [index]
        prev_index = index
    if current_group:
        run_groups.append(current_group)

    for group in run_groups:
        if len(group) < 3:
            continue
        bboxes = [ordered[index].get("bbox_norm") for index in group]
        bboxes = [bbox for bbox in bboxes if isinstance(bbox, dict)]
        if len(bboxes) < 3:
            continue
        lefts: list[float] = []
        tops: list[float] = []
        rights: list[float] = []
        bottoms: list[float] = []
        for bbox in bboxes:
            left, top, right, bottom = bbox_edges(bbox)
            lefts.append(left)
            tops.append(top)
            rights.append(right)
            bottoms.append(bottom)
        target_left = median_value(lefts)
        target_top = median_value(tops)
        target_right = median_value(rights)
        target_bottom = median_value(bottoms)
        for index in group:
            row = ordered[index]
            bbox = row.get("bbox_norm")
            if not isinstance(bbox, dict):
                continue
            left, top, right, bottom = bbox_edges(bbox)
            new_left = blend_edge(left, target_left, threshold=0.025, weight=0.7)
            new_top = blend_edge(top, target_top, threshold=0.02, weight=0.6)
            new_right = blend_edge(right, target_right, threshold=0.03, weight=0.7)
            new_bottom = blend_edge(bottom, target_bottom, threshold=0.03, weight=0.65)
            min_width = max(0.18, target_right - target_left - 0.08)
            min_height = max(0.18, target_bottom - target_top - 0.10)
            if (new_right - new_left) < min_width:
                center = (new_left + new_right) / 2.0
                half_width = min_width / 2.0
                new_left = center - half_width
                new_right = center + half_width
            if (new_bottom - new_top) < min_height:
                center = (new_top + new_bottom) / 2.0
                half_height = min_height / 2.0
                new_top = center - half_height
                new_bottom = center + half_height
            updated = bbox_from_edges(new_left, new_top, new_right, new_bottom)
            if not updated:
                continue
            if bbox_iou(bbox, updated) >= 0.96:
                continue
            row["bbox_norm"] = updated
            row["notes"] = append_unique_tag(row.get("notes"), "[panel_run_stabilized]")
            row["confidence"] = min(float(row.get("confidence", 0.0)), 0.9)
    return ordered


def sanitize_tiny_bboxes(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    if not rows:
        return rows
    ordered = sorted(rows, key=lambda item: float(item["time_sec"]))
    for index, row in enumerate(ordered):
        if str(row.get("action")) != "keep_bbox":
            continue
        bbox = row.get("bbox_norm")
        if not isinstance(bbox, dict) or not is_tiny_bbox(bbox):
            continue
        replacement: dict[str, float] | None = None
        for delta in (1, 2):
            for neighbor_index in (index - delta, index + delta):
                if neighbor_index < 0 or neighbor_index >= len(ordered):
                    continue
                neighbor = ordered[neighbor_index]
                if str(neighbor.get("action")) != "keep_bbox":
                    continue
                neighbor_bbox = neighbor.get("bbox_norm")
                if isinstance(neighbor_bbox, dict) and not is_tiny_bbox(neighbor_bbox):
                    replacement = dict(neighbor_bbox)
                    break
            if replacement is not None:
                break
        if replacement is not None:
            row["bbox_norm"] = clamp_bbox(replacement)
            row["notes"] = append_unique_tag(row.get("notes"), "[sanitized_from_neighbor]")
            row["confidence"] = min(float(row.get("confidence", 0.0)), 0.9)
        else:
            row["action"] = "full_green"
            row["bbox_norm"] = None
            row["notes"] = append_unique_tag(row.get("notes"), "[sanitized_full_green]")
            row["confidence"] = min(float(row.get("confidence", 0.0)), 0.85)
    return ordered


def write_payload(output_path: Path, all_rows: list[dict[str, object]]) -> dict[str, object]:
    all_rows = protect_panel_bottom_edges(all_rows)
    all_rows = stabilize_panel_runs(all_rows)
    all_rows = protect_panel_bottom_edges(all_rows)
    all_rows = sanitize_tiny_bboxes(all_rows)
    all_rows = enrich_rows_videocoding2(all_rows)
    all_rows.sort(key=lambda item: item["time_sec"])
    payload = {"videocoding_version": "2.0", "frames": all_rows}
    output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return payload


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


def bbox_center_shift(a: dict[str, float], b: dict[str, float]) -> float:
    center_ax = float(a["x"]) + float(a["w"]) / 2.0
    center_ay = float(a["y"]) + float(a["h"]) / 2.0
    center_bx = float(b["x"]) + float(b["w"]) / 2.0
    center_by = float(b["y"]) + float(b["h"]) / 2.0
    return max(abs(center_ax - center_bx), abs(center_ay - center_by))


def needs_transition_refine(
    left: dict[str, object],
    right: dict[str, object],
    step_sec: float,
) -> list[float]:
    t0 = float(left["time_sec"])
    t1 = float(right["time_sec"])
    if t1 <= t0:
        return []
    window = t1 - t0
    mid = round((t0 + t1) / 2.0, 3)
    quarter = max(0.15, min(step_sec * 0.25, window * 0.25))
    times: list[float] = []
    left_action = str(left.get("action"))
    right_action = str(right.get("action"))
    left_bbox = left.get("bbox_norm")
    right_bbox = right.get("bbox_norm")
    left_conf = float(left.get("confidence", 0.0))
    right_conf = float(right.get("confidence", 0.0))
    left_layout = str(left.get("layout_type") or "unknown")
    right_layout = str(right.get("layout_type") or "unknown")
    left_risk = str(left.get("transition_risk") or "unknown")
    right_risk = str(right.get("transition_risk") or "unknown")

    if left_action != right_action:
        times.extend([mid, round(max(t0, mid - quarter), 3), round(min(t1, mid + quarter), 3)])
        return sorted(set(times))

    if left_action == "keep_bbox" and left_bbox and right_bbox:
        area_ratio = min(bbox_area(left_bbox), bbox_area(right_bbox)) / max(1e-6, max(bbox_area(left_bbox), bbox_area(right_bbox)))
        iou = bbox_iou(left_bbox, right_bbox)
        shift = bbox_center_shift(left_bbox, right_bbox)
        if (
            iou < 0.45
            or area_ratio < 0.68
            or shift > 0.12
            or min(left_conf, right_conf) < 0.72
            or left_layout != right_layout
            or "high" in {left_risk, right_risk}
        ):
            times.extend([mid])
            if window >= step_sec * 0.75:
                times.extend([round(max(t0, mid - quarter), 3), round(min(t1, mid + quarter), 3)])

    if min(left_conf, right_conf) < 0.58 and not times:
        times.append(mid)
    return sorted(set(times))


def build_chunk_hint(batch: list[dict[str, object]], chunk_window_sec: float) -> str:
    if not batch or chunk_window_sec <= 0.0:
        return ""
    start_sec = min(float(frame["time_sec"]) for frame in batch)
    end_sec = max(float(frame["time_sec"]) for frame in batch)
    return (
        f"These frames all belong to one local chunk around {start_sec:.2f}-{end_sec:.2f}s. "
        "Make decisions from this local interval only. "
        "Prefer temporal consistency within this chunk and ignore distant parts of the video."
    )


def build_batch_specs(
    frames: list[dict[str, object]],
    batch_size: int,
    raw_prefix: str,
    raw_dir: Path,
    chunk_window_sec: float,
    chunk_overlap_sec: float,
) -> list[tuple[int, list[dict[str, object]], Path, str]]:
    if chunk_window_sec <= 0.0:
        specs: list[tuple[int, list[dict[str, object]], Path, str]] = []
        for batch_index in range(0, len(frames), batch_size):
            batch_number = (batch_index // batch_size) + 1
            batch = frames[batch_index : batch_index + batch_size]
            raw_path = raw_dir / f"{raw_prefix}_{batch_number:02d}_raw.txt"
            specs.append((batch_number, batch, raw_path, ""))
        return specs

    sorted_frames = sorted(frames, key=lambda item: float(item["time_sec"]))
    groups: list[list[dict[str, object]]] = []
    current_group: list[dict[str, object]] = []
    current_start: float | None = None
    effective_window = max(chunk_window_sec, 0.25)
    effective_overlap = max(0.0, min(chunk_overlap_sec, effective_window * 0.5))
    boundary = effective_window

    for frame in sorted_frames:
        time_sec = float(frame["time_sec"])
        if current_start is None:
            current_start = time_sec
            boundary = current_start + effective_window
        if current_group and time_sec > boundary:
            groups.append(current_group)
            anchor = max(time_sec - effective_overlap, current_start + effective_window - effective_overlap)
            current_group = []
            current_start = anchor
            boundary = current_start + effective_window
        current_group.append(frame)
    if current_group:
        groups.append(current_group)

    specs = []
    batch_number = 1
    for group in groups:
        for offset in range(0, len(group), batch_size):
            batch = group[offset : offset + batch_size]
            raw_path = raw_dir / f"{raw_prefix}_{batch_number:02d}_raw.txt"
            chunk_hint = build_chunk_hint(batch, chunk_window_sec)
            specs.append((batch_number, batch, raw_path, chunk_hint))
            batch_number += 1
    return specs


def merge_batches(
    frames: list[dict[str, object]],
    api_base: str,
    api_key: str,
    models: list[str],
    batch_size: int,
    output_path: Path,
    memory_text: str,
    request_timeout_sec: int,
    max_retries: int,
    retry_backoff_sec: float,
    temperature: float | None,
    top_p: float | None,
    batch_workers: int,
    chunk_window_sec: float,
    chunk_overlap_sec: float,
    resume: bool,
    raw_prefix: str,
    video_context_text: str,
    initial_rows: list[dict[str, object]] | None = None,
) -> dict[str, object]:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    all_rows: list[dict[str, object]] = list(initial_rows or [])
    raw_dir = output_path.with_suffix("")
    raw_dir.mkdir(parents=True, exist_ok=True)

    batches = build_batch_specs(frames, batch_size, raw_prefix, raw_dir, chunk_window_sec, chunk_overlap_sec)
    pending: list[tuple[int, list[dict[str, object]], Path, str]] = []
    for batch_number, batch, raw_path, chunk_hint in batches:
        if resume and raw_path.exists():
            print(f"[plan] reusing cached batch {batch_number:02d}", flush=True)
        else:
            pending.append((batch_number, batch, raw_path, chunk_hint))

    def request_batch(batch_number: int, batch: list[dict[str, object]], raw_path: Path, chunk_hint: str) -> tuple[int, str]:
        print(
            f"[plan] requesting batch {batch_number:02d} "
            f"frames={len(batch)} timeout={request_timeout_sec}s workers={batch_workers} models={','.join(models)}",
            flush=True,
        )
        content = build_prompt(batch, memory_text, video_context_text, chunk_hint)
        raw_text = chat_completion(
            content,
            api_base,
            api_key,
            models,
            request_timeout_sec,
            max_retries,
            retry_backoff_sec,
            temperature,
            top_p,
        )
        raw_path.write_text(raw_text, encoding="utf-8")
        return batch_number, raw_text

    if pending:
        max_workers = max(1, min(batch_workers, len(pending)))
        with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures = [
                executor.submit(request_batch, batch_number, batch, raw_path, chunk_hint)
                for batch_number, batch, raw_path, chunk_hint in pending
            ]
            for future in concurrent.futures.as_completed(futures):
                future.result()

    for batch_number, _batch, raw_path, _chunk_hint in batches:
        raw_text = raw_path.read_text(encoding="utf-8")
        parsed = extract_json(raw_text)
        all_rows.extend(normalize_rows(parsed.get("frames", [])))
        write_payload(output_path, all_rows)
        print(f"[plan] merged rows={len(all_rows)}", flush=True)
    return write_payload(output_path, all_rows)


def main() -> int:
    args = parse_args()
    original = Path(args.original)
    frames_dir = Path(args.frames_dir)
    frames_dir.mkdir(parents=True, exist_ok=True)
    coarse_step = max(args.analysis_sample_every_sec, args.sample_every_sec)
    coarse_frames, width, height = create_frames(original, frames_dir, coarse_step, args.target_height)
    memory_text = summarize_memory_for_prompt(args.memory_file) if args.memory_file else ""
    video_context_text = summarize_video_context(args.video_context_file)
    models = model_sequence(args.model, args.fallback_models)
    payload = merge_batches(
        coarse_frames,
        args.api_base,
        args.api_key,
        models,
        args.batch_size,
        Path(args.output),
        memory_text,
        args.request_timeout_sec,
        args.max_retries,
        args.retry_backoff_sec,
        args.temperature,
        args.top_p,
        args.batch_workers,
        args.chunk_window_sec,
        args.chunk_overlap_sec,
        args.resume,
        "coarse_batch",
        video_context_text,
    )
    coarse_rows = sorted(payload.get("frames", []), key=lambda item: float(item["time_sec"]))
    refine_times: list[float] = []
    for idx in range(len(coarse_rows) - 1):
        refine_times.extend(needs_transition_refine(coarse_rows[idx], coarse_rows[idx + 1], coarse_step))
    coarse_times = {round(float(row["time_sec"]), 3) for row in coarse_rows}
    refine_times = [t for t in merge_times(refine_times) if t not in coarse_times]
    if refine_times:
        refine_frames, _, _ = create_frames_at_times(original, frames_dir, refine_times, args.target_height, "transition")
        payload = merge_batches(
            refine_frames,
            args.api_base,
            args.api_key,
            models,
            args.batch_size,
            Path(args.output),
            memory_text,
            args.request_timeout_sec,
            args.max_retries,
            args.retry_backoff_sec,
            args.temperature,
            args.top_p,
            args.batch_workers,
            args.chunk_window_sec,
            args.chunk_overlap_sec,
            args.resume,
            "refine_batch",
            video_context_text,
            initial_rows=coarse_rows,
        )
    payload["frame_size"] = {"width": width, "height": height}
    Path(args.output).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(args.output)
    print(f"frames={len(payload['frames'])}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
