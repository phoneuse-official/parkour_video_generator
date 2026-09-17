#!/usr/bin/env python3

from __future__ import annotations

import argparse
import base64
import json
import math
import re
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Dict

import cv2
import numpy as np

from case_only_memory import summarize_memory_for_prompt
from gemini_video_api import reserve_llm_request
from material_window_refiner import EDGE_THRESHOLD, bbox_to_pixels
from plan_action_utils import bbox_for_action, is_keep_action, merged_keep_action


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--processed", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--overrides")
    parser.add_argument("--output", required=True)
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--api-base", required=True)
    parser.add_argument("--api-key", required=True)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--max-targets", type=int, default=8)
    parser.add_argument("--focus-times", default="")
    parser.add_argument("--memory-file")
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


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def interpolate_bbox(a: dict[str, float], b: dict[str, float], ratio: float) -> dict[str, float]:
    return {
        "x": lerp(float(a["x"]), float(b["x"]), ratio),
        "y": lerp(float(a["y"]), float(b["y"]), ratio),
        "w": lerp(float(a["w"]), float(b["w"]), ratio),
        "h": lerp(float(a["h"]), float(b["h"]), ratio),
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


def parse_focus_times(raw: str) -> list[float]:
    values: list[float] = []
    for part in raw.split(","):
        part = part.strip()
        if not part:
            continue
        try:
            values.append(round(float(part), 3))
        except ValueError:
            continue
    return sorted(set(values))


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


def resize_to_height(frame: np.ndarray, target_height: int = 320) -> np.ndarray:
    h, w = frame.shape[:2]
    if h == target_height:
        return frame
    scale = target_height / float(h)
    return cv2.resize(frame, (max(1, int(round(w * scale))), target_height), interpolation=cv2.INTER_AREA)


def put_label(frame: np.ndarray, text: str) -> np.ndarray:
    out = frame.copy()
    cv2.rectangle(out, (0, 0), (out.shape[1], 42), (12, 12, 12), -1)
    cv2.putText(out, text, (14, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2, cv2.LINE_AA)
    return out


def norm_diff(a: dict[str, float], b: dict[str, float]) -> tuple[float, float]:
    area_ratio = min(bbox_area(a), bbox_area(b)) / max(1e-6, max(bbox_area(a), bbox_area(b)))
    center_ax = float(a["x"]) + float(a["w"]) / 2.0
    center_ay = float(a["y"]) + float(a["h"]) / 2.0
    center_bx = float(b["x"]) + float(b["w"]) / 2.0
    center_by = float(b["y"]) + float(b["h"]) / 2.0
    center_shift = max(abs(center_ax - center_bx), abs(center_ay - center_by))
    return area_ratio, center_shift


def strip_score(a: np.ndarray, b: np.ndarray, vertical: bool) -> float:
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


def edge_scores(frame: np.ndarray, x: int, y: int, w: int, h: int) -> list[float]:
    scores: list[float] = []
    sx = max(4, min(22, w // 10))
    sy = max(4, min(22, h // 10))
    if y >= sy:
        scores.append(strip_score(frame[y : y + sy, x : x + w], frame[y - sy : y, x : x + w], vertical=False))
    if y + h + sy <= frame.shape[0]:
        scores.append(strip_score(frame[y + h - sy : y + h, x : x + w], frame[y + h : y + h + sy, x : x + w], vertical=False))
    if x >= sx:
        scores.append(strip_score(frame[y : y + h, x : x + sx], frame[y : y + h, x - sx : x], vertical=True))
    if x + w + sx <= frame.shape[1]:
        scores.append(strip_score(frame[y : y + h, x + w - sx : x + w], frame[y : y + h, x + w : x + w + sx], vertical=True))
    return scores


def current_action_at(rows: list[dict[str, object]], t: float) -> tuple[str, dict[str, float] | None]:
    if not rows:
        return "full_green", None
    if len(rows) == 1:
        row = rows[0]
        return str(row["action"]), row.get("bbox_norm")
    if t <= float(rows[0]["time_sec"]):
        row = rows[0]
        return str(row["action"]), row.get("bbox_norm")
    if t >= float(rows[-1]["time_sec"]):
        row = rows[-1]
        return str(row["action"]), row.get("bbox_norm")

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
                return (merged_keep_action(left_action), left_bbox) if t <= mid else (merged_keep_action(right_action), right_bbox)
            ratio = 0.0 if t1 == t0 else (t - t0) / (t1 - t0)
            return merged_keep_action(left_action, right_action), interpolate_bbox(left_bbox, right_bbox, ratio)

        if left_action == right_action:
            return left_action, bbox_for_action(left_action, left_bbox)
        return (left_action, bbox_for_action(left_action, left_bbox)) if t < mid else (
            right_action,
            bbox_for_action(right_action, right_bbox),
        )

    row = rows[-1]
    return str(row["action"]), row.get("bbox_norm")


def resolve_override(
    rows: list[dict[str, object]],
    t: float,
) -> tuple[str, dict[str, float] | None] | None:
    matched: tuple[str, dict[str, float] | None] | None = None
    for row in rows:
        start = float(row["start_sec"])
        end = float(row["end_sec"])
        if start <= t <= end:
            action = str(row["action"])
            bbox = row.get("bbox_norm")
            if is_keep_action(action):
                action = "keep_bbox"
            matched = (action, bbox)
    return matched


def effective_action_at(
    plan_rows: list[dict[str, object]],
    override_rows: list[dict[str, object]],
    t: float,
) -> tuple[str, dict[str, float] | None]:
    override = resolve_override(override_rows, t)
    if override is not None:
        return override
    return current_action_at(plan_rows, t)


def governing_interval(rows: list[dict[str, object]], idx: int, duration: float) -> tuple[float, float]:
    t = float(rows[idx]["time_sec"])
    prev_t = float(rows[idx - 1]["time_sec"]) if idx > 0 else 0.0
    next_t = float(rows[idx + 1]["time_sec"]) if idx + 1 < len(rows) else duration
    start = (prev_t + t) / 2.0 if idx > 0 else 0.0
    end = (t + next_t) / 2.0 if idx + 1 < len(rows) else duration
    return round(start, 3), round(end, 3)


def local_interval(t: float, segment_start: float, segment_end: float) -> tuple[float, float]:
    pad = min(0.28, max(0.12, (segment_end - segment_start) / 4.0))
    return round(max(segment_start, t - pad), 3), round(min(segment_end, t + pad), 3)


def build_targets(
    rows: list[dict[str, object]],
    override_rows: list[dict[str, object]],
    original_path: Path,
    processed_path: Path,
    max_targets: int,
    focus_times: list[float],
) -> list[dict[str, object]]:
    original_cap = cv2.VideoCapture(str(original_path))
    processed_cap = cv2.VideoCapture(str(processed_path))
    if not original_cap.isOpened() or not processed_cap.isOpened():
        raise RuntimeError("Unable to open videos for final audit")
    fps = original_cap.get(cv2.CAP_PROP_FPS) or 30.0
    duration = float(original_cap.get(cv2.CAP_PROP_FRAME_COUNT) / fps)
    width = int(original_cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(original_cap.get(cv2.CAP_PROP_FRAME_HEIGHT))

    candidates: list[dict[str, object]] = []

    for idx, row in enumerate(rows):
        action = str(row["action"])
        bbox = row.get("bbox_norm")
        t = float(row["time_sec"])
        segment_start, segment_end = governing_interval(rows, idx, duration)
        if is_keep_action(action) and bbox:
            frame = read_frame_at(original_cap, t)
            x, y, w, h = bbox_to_pixels(bbox, width, height)
            scores = edge_scores(frame, x, y, w, h)
            low_edges = sum(score < EDGE_THRESHOLD + 6.0 for score in scores)
            prev_row = rows[idx - 1] if idx > 0 else None
            next_row = rows[idx + 1] if idx + 1 < len(rows) else None
            jump = False
            if prev_row and is_keep_action(str(prev_row.get("action"))) and prev_row.get("bbox_norm") and not should_interpolate_bbox(prev_row["bbox_norm"], bbox):
                jump = True
            if next_row and is_keep_action(str(next_row.get("action"))) and next_row.get("bbox_norm") and not should_interpolate_bbox(bbox, next_row["bbox_norm"]):
                jump = True

            if low_edges >= 1 or jump:
                priority = 3 + low_edges + (2 if jump else 0)
                candidates.append(
                    {
                        "kind": "keyframe",
                        "priority": priority,
                        "time_sec": round(t, 3),
                        "segment_start": segment_start,
                        "segment_end": segment_end,
                        "interval_start": segment_start,
                        "interval_end": segment_end,
                        "current_action": effective_action_at(rows, override_rows, t)[0],
                        "current_bbox_norm": effective_action_at(rows, override_rows, t)[1],
                        "candidate_bbox_norm": bbox,
                        "notes": "suspicious keyframe",
                    }
                )

        if idx + 1 >= len(rows):
            continue

        left = rows[idx]
        right = rows[idx + 1]
        t0 = float(left["time_sec"])
        t1 = float(right["time_sec"])
        if t1 <= t0:
            continue
        mid = round((t0 + t1) / 2.0, 3)
        segment_start = round(t0, 3)
        segment_end = round(t1, 3)
        left_action = str(left["action"])
        right_action = str(right["action"])

        if left_action != right_action:
            interval_start, interval_end = local_interval(mid, segment_start, segment_end)
            current_action, current_bbox = current_action_at(rows, mid)
            effective_action, effective_bbox = effective_action_at(rows, override_rows, mid)
            candidates.append(
                {
                    "kind": "transition",
                    "priority": 8,
                    "time_sec": mid,
                    "segment_start": segment_start,
                    "segment_end": segment_end,
                    "interval_start": interval_start,
                    "interval_end": interval_end,
                    "current_action": effective_action,
                    "current_bbox_norm": effective_bbox,
                    "candidate_bbox_norm": current_bbox,
                    "notes": f"transition {left_action}->{right_action}",
                }
            )
            continue

        if is_keep_action(left_action) and is_keep_action(right_action) and left.get("bbox_norm") and right.get("bbox_norm"):
            area_ratio, center_shift = norm_diff(left["bbox_norm"], right["bbox_norm"])
            if center_shift >= 0.04 or area_ratio <= 0.84 or not should_interpolate_bbox(left["bbox_norm"], right["bbox_norm"]):
                interval_start, interval_end = local_interval(mid, segment_start, segment_end)
                current_action, current_bbox = current_action_at(rows, mid)
                effective_action, effective_bbox = effective_action_at(rows, override_rows, mid)
                candidates.append(
                    {
                        "kind": "midpoint",
                        "priority": 6 if not should_interpolate_bbox(left["bbox_norm"], right["bbox_norm"]) else 5,
                        "time_sec": mid,
                        "segment_start": segment_start,
                        "segment_end": segment_end,
                        "interval_start": interval_start,
                        "interval_end": interval_end,
                        "current_action": effective_action,
                        "current_bbox_norm": effective_bbox,
                        "candidate_bbox_norm": current_bbox,
                        "notes": "risky midpoint",
                    }
                )

    for focus_time in focus_times:
        base_action, base_bbox = current_action_at(rows, focus_time)
        effective_action, effective_bbox = effective_action_at(rows, override_rows, focus_time)
        segment_start = max(0.0, round(focus_time - 0.4, 3))
        segment_end = min(duration, round(focus_time + 0.4, 3))
        interval_start, interval_end = local_interval(focus_time, segment_start, segment_end)
        candidates.append(
            {
                "kind": "score_focus",
                "priority": 12,
                "time_sec": round(focus_time, 3),
                "segment_start": segment_start,
                "segment_end": segment_end,
                "interval_start": interval_start,
                "interval_end": interval_end,
                "current_action": effective_action,
                "current_bbox_norm": effective_bbox,
                "candidate_bbox_norm": base_bbox,
                "notes": "score-flagged low-quality time",
            }
        )

    original_cap.release()
    processed_cap.release()

    dedup: dict[float, dict[str, object]] = {}
    for candidate in sorted(candidates, key=lambda item: (-int(item["priority"]), float(item["time_sec"]))):
        key = round(float(candidate["time_sec"]), 2)
        if key in dedup:
            continue
        dedup[key] = candidate
        if len(dedup) >= max_targets:
            break

    return sorted(dedup.values(), key=lambda item: float(item["time_sec"]))


def build_audit_image(
    original: np.ndarray,
    processed: np.ndarray,
    current_action: str,
    current_bbox: dict[str, float] | None,
    candidate_bbox: dict[str, float] | None,
    time_sec: float,
    notes: str,
) -> np.ndarray:
    original_panel = original.copy()
    crop_panel = np.full((240, 240, 3), (0, 255, 0), dtype=np.uint8)

    display_bbox = candidate_bbox or current_bbox
    if display_bbox:
        x, y, w, h = bbox_to_pixels(display_bbox, original.shape[1], original.shape[0])
        cv2.rectangle(original_panel, (x, y), (x + w, y + h), (255, 255, 0), 4, cv2.LINE_AA)
        crop = original[y : y + h, x : x + w]
        if crop.size:
            crop_panel = crop

    left = put_label(resize_to_height(original_panel), f"Original {time_sec:05.2f}s")
    center = put_label(resize_to_height(processed), f"Current output {current_action}")
    right = put_label(resize_to_height(crop_panel), "Current kept region")
    spacer = np.full((left.shape[0], 14, 3), 24, dtype=np.uint8)
    canvas = np.concatenate([left, spacer, center, spacer.copy(), right], axis=1)
    footer = np.full((80, canvas.shape[1], 3), 18, dtype=np.uint8)
    lines = [
        "Decide whether this exact time needs a local repair override. Fix both leaks and over-trim if visibly wrong.",
        f"Risk hint: {notes}. Allowed actions: full_green | keep_bbox | keep_bbox_raw.",
    ]
    for idx, line in enumerate(lines):
        cv2.putText(footer, line, (16, 28 + idx * 26), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (225, 225, 225), 2, cv2.LINE_AA)
    return np.concatenate([canvas, footer], axis=0)


def create_audit_frames(
    original_path: Path,
    processed_path: Path,
    rows: list[dict[str, object]],
    override_rows: list[dict[str, object]],
    frames_dir: Path,
    max_targets: int,
    focus_times: list[float],
) -> list[dict[str, object]]:
    targets = build_targets(rows, override_rows, original_path, processed_path, max_targets, focus_times)
    original_cap = cv2.VideoCapture(str(original_path))
    processed_cap = cv2.VideoCapture(str(processed_path))
    if not original_cap.isOpened() or not processed_cap.isOpened():
        raise RuntimeError("Unable to open videos for audit frame export")

    exported: list[dict[str, object]] = []
    for idx, target in enumerate(targets, start=1):
        time_sec = float(target["time_sec"])
        original = read_frame_at(original_cap, time_sec)
        processed = read_frame_at(processed_cap, time_sec)
        panel = build_audit_image(
            original,
            processed,
            str(target["current_action"]),
            target.get("current_bbox_norm"),
            target.get("candidate_bbox_norm"),
            time_sec,
            str(target["notes"]),
        )
        path = frames_dir / f"audit_{idx:03d}_{time_sec:05.2f}s.jpg"
        cv2.imwrite(str(path), panel, [int(cv2.IMWRITE_JPEG_QUALITY), 82])
        target["frame"] = path.name
        target["path"] = str(path)
        exported.append(target)

    original_cap.release()
    processed_cap.release()
    return exported


def image_content(path: Path) -> Dict[str, object]:
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    return {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{encoded}"}}


def extract_json(text: str) -> Dict[str, object]:
    stripped = text.strip()
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", stripped, re.DOTALL)
        if not match:
            raise ValueError(f"Model did not return JSON: {text}")
        return json.loads(re.sub(r",\s*([}\]])", r"\1", match.group(0)))


def build_prompt(batch_frames: list[dict[str, object]], memory_text: str = "") -> list[dict[str, object]]:
    intro = (
        "You are doing the FINAL repair-plan audit for a case-only short-video output. "
        "Each image has 3 panels: LEFT original frame with the current candidate bbox if any, CENTER current processed output, RIGHT the candidate material region from the original frame. "
        "Goal: the processed output should keep only the real material window and make all other areas pure green #00FF00. "
        "Do not keep any source-template Minecraft/gameplay background, source subtitles, meme captions, CTA stickers, highlight bars, yellow words, cartoon characters, or stray boxes. "
        "Hard-negative leakage examples include stone strips, sky, leaves, rails, lava, cliffs, ice walls, cave textures, or any thin gameplay strip still visible beside a real white card or dark panel. "
        "Those textures are forbidden only when they are clearly part of the template background layer; if they truly belong inside the source material itself, keep them. "
        "Do not accept tiny unreadable fragments or partial subtitle strips as valid material windows. "
        "If the lower edge contains only subtitle or cartoon contamination, prefer trimming that edge over preserving the contamination. "
        "If the current processed output cuts off any meaningful part of the real material window, that is also a mistake and must be repaired. "
        "Return strict JSON only with this schema: "
        '{"frames":[{"frame":"audit_001_00.00s.jpg","time_sec":0.0,"needs_change":false,"coverage":"local|segment","corrected_action":"full_green|keep_bbox|keep_bbox_raw","corrected_bbox_norm":{"x":0.0,"y":0.0,"w":0.0,"h":0.0},"reason":"short"}]}. '
        "When needs_change=false, corrected_action and corrected_bbox_norm must be null. "
        "Use coverage=local for short transition leaks or brief stray boxes. "
        "Use coverage=segment only if the whole governing interval at this time should change. "
        "Use keep_bbox_raw only when the current content is over-trimmed and the raw candidate bbox should be preserved instead of the stricter refiner."
    )
    if memory_text:
        intro += "\nTemplate memory from previous runs:\n" + memory_text

    content: list[dict[str, object]] = [{"type": "text", "text": intro}]
    for frame in batch_frames:
        content.append(
            {
                "type": "text",
                "text": (
                    f'Frame {frame["frame"]}, time_sec={float(frame["time_sec"]):.2f}, '
                    f'interval={float(frame["interval_start"]):.2f}-{float(frame["interval_end"]):.2f}, '
                    f'kind={frame["kind"]}'
                ),
            }
        )
        content.append(image_content(Path(str(frame["path"]))))
    return content


def chat_completion(content: list[dict[str, object]], api_base: str, api_key: str, models: list[str]) -> str:
    errors: list[str] = []
    for model in models:
        last_error: Exception | None = None
        for attempt in range(2):
            reserve_llm_request(stage="legacy_final_repair", provider="legacy_provider", model=model)
            payload = {"model": model, "messages": [{"role": "user", "content": content}]}
            request = urllib.request.Request(
                f"{api_base.rstrip('/')}/chat/completions",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
                method="POST",
            )
            try:
                with urllib.request.urlopen(request, timeout=240) as response:
                    data = json.loads(response.read().decode("utf-8"))
                return data["choices"][0]["message"]["content"]
            except urllib.error.HTTPError as exc:
                body = exc.read().decode("utf-8", errors="ignore")[:500]
                last_error = RuntimeError(f"{model} HTTP {exc.code}: {body or exc.reason}")
                if exc.code in (400, 401, 403, 404, 422):
                    break
            except urllib.error.URLError as exc:
                last_error = exc
            if attempt + 1 < 2:
                time.sleep(min(6, 2 * (2**attempt)))
        if last_error:
            errors.append(str(last_error))
    raise RuntimeError("chat_completion failed across models: " + " | ".join(errors))


def clamp_bbox(bbox: dict[str, float] | None) -> dict[str, float] | None:
    if bbox is None:
        return None
    x = max(0.0, min(1.0, float(bbox["x"])))
    y = max(0.0, min(1.0, float(bbox["y"])))
    w = max(0.0, min(1.0 - x, float(bbox["w"])))
    h = max(0.0, min(1.0 - y, float(bbox["h"])))
    return {"x": round(x, 6), "y": round(y, 6), "w": round(w, 6), "h": round(h, 6)}


def build_override(target: dict[str, object], update: dict[str, object]) -> dict[str, object] | None:
    action = str(update.get("corrected_action") or "")
    if action not in {"full_green", "keep_bbox", "keep_bbox_raw"}:
        return None
    coverage = str(update.get("coverage") or "local")
    if coverage == "segment":
        start_sec = float(target["segment_start"])
        end_sec = float(target["segment_end"])
    else:
        start_sec = float(target["interval_start"])
        end_sec = float(target["interval_end"])
    bbox = clamp_bbox(update.get("corrected_bbox_norm"))
    if action == "full_green":
        bbox = None
    elif bbox is None:
        return None
    return {
        "start_sec": round(start_sec, 3),
        "end_sec": round(end_sec, 3),
        "action": action,
        **({"bbox_norm": bbox} if bbox else {}),
        "notes": f'final audit: {str(update.get("reason") or "").strip()}',
    }


def bbox_close(a: dict[str, float], b: dict[str, float], tol: float = 0.01) -> bool:
    return all(abs(float(a[key]) - float(b[key])) <= tol for key in ("x", "y", "w", "h"))


def merge_overrides(overrides: list[dict[str, object]]) -> list[dict[str, object]]:
    if not overrides:
        return []
    rows = sorted(overrides, key=lambda item: (float(item["start_sec"]), float(item["end_sec"])))
    merged = [rows[0]]
    for row in rows[1:]:
        prev = merged[-1]
        same_action = str(prev["action"]) == str(row["action"])
        touching = float(row["start_sec"]) <= float(prev["end_sec"]) + 0.05
        same_bbox = True
        if prev.get("bbox_norm") or row.get("bbox_norm"):
            same_bbox = bool(prev.get("bbox_norm") and row.get("bbox_norm") and bbox_close(prev["bbox_norm"], row["bbox_norm"]))
        if same_action and touching and same_bbox:
            prev["end_sec"] = round(max(float(prev["end_sec"]), float(row["end_sec"])), 3)
            prev["notes"] = f'{prev.get("notes", "")} | {row.get("notes", "")}'.strip(" |")
            continue
        merged.append(row)
    return stabilize_overrides(merged)


def interval_overlap(a: dict[str, object], b: dict[str, object]) -> float:
    start = max(float(a["start_sec"]), float(b["start_sec"]))
    end = min(float(a["end_sec"]), float(b["end_sec"]))
    return max(0.0, end - start)


def interval_duration(row: dict[str, object]) -> float:
    return max(0.0, float(row["end_sec"]) - float(row["start_sec"]))


def bbox_area_norm(row: dict[str, object]) -> float:
    bbox = row.get("bbox_norm")
    if not bbox:
        return 0.0
    return max(0.0, float(bbox["w"])) * max(0.0, float(bbox["h"]))


def is_keep_override(row: dict[str, object]) -> bool:
    return is_keep_action(str(row.get("action", "")))


def stabilize_overrides(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    if not rows:
        return []
    kept = [dict(row) for row in sorted(rows, key=lambda item: (float(item["start_sec"]), float(item["end_sec"])))]
    changed = True
    while changed:
        changed = False
        drop: set[int] = set()
        for i, row in enumerate(kept):
            if i in drop:
                continue
            row_keep = is_keep_override(row)
            row_duration = interval_duration(row)
            row_area = bbox_area_norm(row)
            for j, other in enumerate(kept):
                if i == j or j in drop:
                    continue
                overlap = interval_overlap(row, other)
                if overlap <= 0.0:
                    continue
                other_keep = is_keep_override(other)
                other_duration = interval_duration(other)
                other_area = bbox_area_norm(other)

                # Prefer broader keep intervals over overlapping full_green fragments.
                if row_keep and not other_keep:
                    if overlap >= min(interval_duration(other), 0.35) and row_duration >= other_duration * 0.75:
                        drop.add(j)
                        changed = True
                        continue
                if not row_keep and other_keep:
                    if overlap >= min(row_duration, 0.35) and other_duration >= row_duration * 0.75:
                        drop.add(i)
                        changed = True
                        break

                # Remove narrow keep overrides nested inside a larger keep override.
                if row_keep and other_keep:
                    if (
                        float(row["start_sec"]) <= float(other["start_sec"]) + 0.05
                        and float(row["end_sec"]) >= float(other["end_sec"]) - 0.05
                        and row_area >= max(1e-6, other_area) * 1.45
                    ):
                        drop.add(j)
                        changed = True
                    elif (
                        float(other["start_sec"]) <= float(row["start_sec"]) + 0.05
                        and float(other["end_sec"]) >= float(row["end_sec"]) - 0.05
                        and other_area >= max(1e-6, row_area) * 1.45
                    ):
                        drop.add(i)
                        changed = True
                        break
        if changed:
            kept = [row for idx, row in enumerate(kept) if idx not in drop]
    # Remove full_green fragments that still conflict with any overlapping keep override.
    keep_rows = [row for row in kept if is_keep_override(row)]
    filtered: list[dict[str, object]] = []
    for row in kept:
        if str(row.get("action")) == "full_green":
            overlap_total = sum(interval_overlap(row, keep_row) for keep_row in keep_rows)
            if overlap_total >= min(0.25, interval_duration(row) * 0.5):
                continue
        filtered.append(row)

    # Smooth contiguous keep clusters to one stable bbox when they represent the same central material window.
    clusters: list[list[dict[str, object]]] = []
    current: list[dict[str, object]] = []
    for row in filtered:
        if not is_keep_override(row):
            if current:
                clusters.append(current)
                current = []
            continue
        if not current:
            current = [row]
            continue
        prev = current[-1]
        if float(row["start_sec"]) <= float(prev["end_sec"]) + 0.12:
            current.append(row)
        else:
            clusters.append(current)
            current = [row]
    if current:
        clusters.append(current)

    for cluster in clusters:
        if len(cluster) < 2:
            continue
        bboxes = [row.get("bbox_norm") for row in cluster if row.get("bbox_norm")]
        if len(bboxes) < 2:
            continue
        centers = [
            (
                float(bbox["x"]) + float(bbox["w"]) / 2.0,
                float(bbox["y"]) + float(bbox["h"]) / 2.0,
            )
            for bbox in bboxes
        ]
        center_shift = max(
            max(abs(ax - bx), abs(ay - by))
            for ax, ay in centers
            for bx, by in centers
        )
        if center_shift > 0.16:
            continue
        anchor = max(cluster, key=bbox_area_norm)
        anchor_bbox = anchor.get("bbox_norm")
        if not anchor_bbox:
            continue
        cluster_action = "keep_bbox_raw" if any(str(row.get("action")) == "keep_bbox_raw" for row in cluster) else "keep_bbox"
        for row in cluster:
            row["action"] = cluster_action
            row["bbox_norm"] = anchor_bbox

    compact: list[dict[str, object]] = []
    for row in filtered:
        if not compact:
            compact.append(row)
            continue
        prev = compact[-1]
        same_action = str(prev["action"]) == str(row["action"])
        touching = float(row["start_sec"]) <= float(prev["end_sec"]) + 0.05
        same_bbox = True
        if prev.get("bbox_norm") or row.get("bbox_norm"):
            same_bbox = bool(prev.get("bbox_norm") and row.get("bbox_norm") and bbox_close(prev["bbox_norm"], row["bbox_norm"]))
        if same_action and touching and same_bbox:
            prev["end_sec"] = round(max(float(prev["end_sec"]), float(row["end_sec"])), 3)
            prev["notes"] = f'{prev.get("notes", "")} | {row.get("notes", "")}'.strip(" |")
            continue
        compact.append(row)
    return compact


def main() -> int:
    args = parse_args()
    plan_rows = sorted(json.loads(Path(args.plan).read_text(encoding="utf-8")).get("frames", []), key=lambda item: float(item["time_sec"]))
    override_rows = []
    if args.overrides and Path(args.overrides).exists():
        override_rows = sorted(
            json.loads(Path(args.overrides).read_text(encoding="utf-8")).get("overrides", []),
            key=lambda item: float(item["start_sec"]),
        )
    frames_dir = Path(args.frames_dir)
    frames_dir.mkdir(parents=True, exist_ok=True)
    audit_frames = create_audit_frames(
        Path(args.original),
        Path(args.processed),
        plan_rows,
        override_rows,
        frames_dir,
        args.max_targets,
        parse_focus_times(args.focus_times),
    )
    raw_dir = Path(args.output).with_suffix("")
    raw_dir.mkdir(parents=True, exist_ok=True)
    memory_text = summarize_memory_for_prompt(args.memory_file) if args.memory_file else ""
    models = model_sequence(args.model, args.fallback_models)

    updates_by_time: dict[float, dict[str, object]] = {}
    for batch_index in range(0, len(audit_frames), args.batch_size):
        batch = audit_frames[batch_index : batch_index + args.batch_size]
        raw = chat_completion(build_prompt(batch, memory_text), args.api_base, args.api_key, models)
        (raw_dir / f"batch_{(batch_index // args.batch_size) + 1:02d}_raw.txt").write_text(raw, encoding="utf-8")
        parsed = extract_json(raw)
        for row in parsed.get("frames", []):
            if not row.get("needs_change"):
                continue
            updates_by_time[round(float(row["time_sec"]), 3)] = row

    overrides: list[dict[str, object]] = list(override_rows)
    for target in audit_frames:
        t = round(float(target["time_sec"]), 3)
        if t not in updates_by_time:
            continue
        override = build_override(target, updates_by_time[t])
        if override is not None:
            overrides.append(override)

    payload = {
        "overrides": merge_overrides(overrides),
        "audited_frames": [
            {
                "frame": row["frame"],
                "time_sec": row["time_sec"],
                "kind": row["kind"],
                "interval_start": row["interval_start"],
                "interval_end": row["interval_end"],
            }
            for row in audit_frames
        ],
    }
    Path(args.output).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(args.output)
    print(f"audited_frames={len(audit_frames)}")
    print(f"updated_overrides={len(payload['overrides'])}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
