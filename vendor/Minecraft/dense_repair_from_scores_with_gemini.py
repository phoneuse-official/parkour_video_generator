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
from material_window_refiner import bbox_to_pixels
from plan_action_utils import bbox_for_action, is_keep_action, merged_keep_action


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--processed", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--score", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--api-base", required=True)
    parser.add_argument("--api-key", required=True)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--sample-every-sec", type=float, default=0.12)
    parser.add_argument("--window-sec", type=float, default=0.8)
    parser.add_argument("--frame-threshold", type=float, default=92.0)
    parser.add_argument("--max-windows", type=int, default=8)
    parser.add_argument("--memory-file")
    parser.add_argument("--base-overrides")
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


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def interpolate_bbox(a: dict[str, float], b: dict[str, float], ratio: float) -> dict[str, float]:
    return {
        "x": lerp(float(a["x"]), float(b["x"]), ratio),
        "y": lerp(float(a["y"]), float(b["y"]), ratio),
        "w": lerp(float(a["w"]), float(b["w"]), ratio),
        "h": lerp(float(a["h"]), float(b["h"]), ratio),
    }


def clamp_bbox(bbox: dict[str, float] | None) -> dict[str, float] | None:
    if bbox is None:
        return None
    x = max(0.0, min(1.0, float(bbox["x"])))
    y = max(0.0, min(1.0, float(bbox["y"])))
    w = max(0.0, min(1.0 - x, float(bbox["w"])))
    h = max(0.0, min(1.0 - y, float(bbox["h"])))
    return {"x": round(x, 6), "y": round(y, 6), "w": round(w, 6), "h": round(h, 6)}


def bbox_union(boxes: list[dict[str, float]]) -> dict[str, float] | None:
    if not boxes:
        return None
    left = min(float(box["x"]) for box in boxes)
    top = min(float(box["y"]) for box in boxes)
    right = max(float(box["x"]) + float(box["w"]) for box in boxes)
    bottom = max(float(box["y"]) + float(box["h"]) for box in boxes)
    return clamp_bbox({"x": left, "y": top, "w": right - left, "h": bottom - top})


def bbox_center_shift(a: dict[str, float], b: dict[str, float]) -> float:
    center_ax = float(a["x"]) + float(a["w"]) / 2.0
    center_ay = float(a["y"]) + float(a["h"]) / 2.0
    center_bx = float(b["x"]) + float(b["w"]) / 2.0
    center_by = float(b["y"]) + float(b["h"]) / 2.0
    return max(abs(center_ax - center_bx), abs(center_ay - center_by))


def anchor_bbox_for_window(plan_rows: list[dict[str, object]], start: float, end: float) -> dict[str, float] | None:
    candidates: list[dict[str, float]] = []
    for row in plan_rows:
        if str(row.get("action")) != "keep_bbox" or not row.get("bbox_norm"):
            continue
        t = float(row["time_sec"])
        if start - 2.2 <= t <= end + 2.2:
            candidates.append(row["bbox_norm"])
    return bbox_union(candidates)


def sanitize_dense_bbox(
    action: str,
    bbox: dict[str, float] | None,
    anchor_bbox: dict[str, float] | None,
) -> dict[str, float] | None:
    if bbox is None or anchor_bbox is None:
        return bbox
    if action == "keep_bbox_raw":
        if bbox_center_shift(anchor_bbox, bbox) > 0.28 or bbox_iou(anchor_bbox, bbox) < 0.08:
            return anchor_bbox
        if bbox_area(bbox) < bbox_area(anchor_bbox) * 0.45:
            return anchor_bbox
    return bbox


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


def load_rows(path: Path) -> list[dict[str, object]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    return sorted(payload.get("frames", []), key=lambda item: float(item["time_sec"]))


def resolve_override(rows: list[dict[str, object]], t: float) -> tuple[str, dict[str, float] | None] | None:
    matched: tuple[str, dict[str, float] | None] | None = None
    for row in rows:
        start = float(row["start_sec"])
        end = float(row["end_sec"])
        if start <= t <= end:
            action = str(row["action"])
            bbox = row.get("bbox_norm")
            matched = (action, bbox)
    return matched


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

        if t < mid:
            return left_action, bbox_for_action(left_action, left_bbox)
        return right_action, bbox_for_action(right_action, right_bbox)

    row = rows[-1]
    return str(row["action"]), row.get("bbox_norm")


def ff_duration(video_path: Path) -> float:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open {video_path}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    duration = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) / fps)
    cap.release()
    return duration


def choose_windows(
    score_rows: list[dict[str, object]],
    duration: float,
    frame_threshold: float,
    window_sec: float,
    max_windows: int,
) -> list[dict[str, object]]:
    failures = [row for row in score_rows if float(row.get("score", 100)) < frame_threshold]
    failures.sort(key=lambda row: (float(row.get("score", 100)), float(row.get("time_sec", 0.0))))
    selected = failures[:max_windows]

    windows: list[dict[str, object]] = []
    for row in selected:
        t = float(row["time_sec"])
        start = max(0.0, t - window_sec)
        end = min(duration, t + window_sec)
        windows.append(
            {
                "start": round(start, 3),
                "end": round(end, 3),
                "time_sec": round(t, 3),
                "score": float(row.get("score", 0)),
                "issues": [str(issue) for issue in row.get("issues", [])],
            }
        )

    merged: list[dict[str, object]] = []
    for window in sorted(windows, key=lambda item: float(item["start"])):
        if not merged or float(window["start"]) > float(merged[-1]["end"]) + 0.12:
            merged.append(window.copy())
            continue
        merged[-1]["end"] = round(max(float(merged[-1]["end"]), float(window["end"])), 3)
        merged[-1]["issues"] = list(dict.fromkeys([*merged[-1].get("issues", []), *window.get("issues", [])]))
        merged[-1]["score"] = min(float(merged[-1]["score"]), float(window["score"]))

    return merged[:max_windows]


def sample_times(start: float, end: float, step: float) -> list[float]:
    if end <= start:
        return [round(start, 3)]
    count = max(1, int(math.floor((end - start) / step)) + 1)
    values = [round(start + i * step, 3) for i in range(count)]
    if values[-1] < end - min(0.03, step * 0.25):
        values.append(round(end, 3))
    return values


def build_audit_image(
    original: np.ndarray,
    processed: np.ndarray,
    current_action: str,
    current_bbox: dict[str, float] | None,
    candidate_bbox: dict[str, float] | None,
    time_sec: float,
    issues: list[str],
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
    footer = np.full((96, canvas.shape[1], 3), 18, dtype=np.uint8)
    lines = [
        "Dense repair audit around previously bad times. Decide the correct output for THIS exact frame only.",
        "Fix both leaks and over-trim. Do not drop a clear material window just to be conservative.",
        f"Prior issues nearby: {', '.join(issues[:3]) if issues else 'none'}",
    ]
    for idx, line in enumerate(lines):
        cv2.putText(footer, line, (16, 28 + idx * 24), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (225, 225, 225), 2, cv2.LINE_AA)
    return np.concatenate([canvas, footer], axis=0)


def create_audit_frames(
    original_path: Path,
    processed_path: Path,
    plan_rows: list[dict[str, object]],
    override_rows: list[dict[str, object]],
    windows: list[dict[str, object]],
    frames_dir: Path,
    step: float,
) -> list[dict[str, object]]:
    original_cap = cv2.VideoCapture(str(original_path))
    processed_cap = cv2.VideoCapture(str(processed_path))
    if not original_cap.isOpened() or not processed_cap.isOpened():
        raise RuntimeError("Unable to open videos for dense repair audit")

    exported: list[dict[str, object]] = []
    idx = 1
    for window in windows:
        start = float(window["start"])
        end = float(window["end"])
        issues = [str(issue) for issue in window.get("issues", [])]
        anchor_bbox = anchor_bbox_for_window(plan_rows, start, end)
        times = sample_times(start, end, step)
        for time_sec in times:
            original = read_frame_at(original_cap, time_sec)
            processed = read_frame_at(processed_cap, time_sec)
            override = resolve_override(override_rows, time_sec)
            plan_action, plan_bbox = current_action_at(plan_rows, time_sec)
            if override is not None:
                current_action, current_bbox = override
            else:
                current_action, current_bbox = plan_action, plan_bbox
            candidate_bbox = anchor_bbox or plan_bbox
            panel = build_audit_image(original, processed, current_action, current_bbox, candidate_bbox, time_sec, issues)
            path = frames_dir / f"dense_{idx:03d}_{time_sec:05.2f}s.jpg"
            cv2.imwrite(str(path), panel, [int(cv2.IMWRITE_JPEG_QUALITY), 84])
            interval_start = max(start, time_sec - step / 2.0)
            interval_end = min(end, time_sec + step / 2.0)
            exported.append(
                {
                    "frame": path.name,
                    "path": str(path),
                    "time_sec": round(time_sec, 3),
                    "interval_start": round(interval_start, 3),
                    "interval_end": round(interval_end, 3),
                    "current_action": current_action,
                    "current_bbox_norm": current_bbox,
                    "candidate_bbox_norm": candidate_bbox,
                    "anchor_bbox_norm": anchor_bbox,
                    "issues": issues,
                }
            )
            idx += 1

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
        "You are doing a dense frame-by-frame repair audit for a case-only short-video output. "
        "Each image has 3 panels: LEFT original frame with the candidate bbox if any, CENTER current processed output, RIGHT the candidate material region from the original frame. "
        "Decide the correct output for THIS exact frame only. "
        "Goal: keep only the real material window and make all other areas pure green #00FF00. "
        "Never keep original-template Minecraft/gameplay background, source subtitles, meme captions, CTA stickers, highlight bars, yellow words, cartoon characters, stray boxes, or shadowy non-material outer area. "
        "Do not accept tiny unreadable crops or partial subtitle strips as valid material windows. "
        "If the only leaked area is a lower-edge subtitle or cartoon overlap, prefer trimming that lower edge rather than keeping the contamination. "
        "If the current result trimmed away real material, use corrected_action=keep_bbox_raw with the correct bbox on the FULL original frame. "
        "If the frame should show no material window, use corrected_action=full_green. "
        "Do not choose full_green when the original frame clearly contains a real material window. "
        "The right panel is provided specifically to help recover over-trimmed frames. "
        "Return strict JSON only with this schema: "
        '{"frames":[{"frame":"dense_001_00.00s.jpg","time_sec":0.0,"needs_change":false,"corrected_action":"full_green|keep_bbox|keep_bbox_raw","corrected_bbox_norm":{"x":0.0,"y":0.0,"w":0.0,"h":0.0},"reason":"short"}]}. '
        "When needs_change=false, corrected_action and corrected_bbox_norm must be null."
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
                    f'current_action={frame["current_action"]}, issues={",".join(frame["issues"][:3]) if frame["issues"] else "none"}'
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
            reserve_llm_request(stage="legacy_dense_repair", provider="legacy_provider", model=model)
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


def similar_override(a: dict[str, object], b: dict[str, object]) -> bool:
    if str(a["action"]) != str(b["action"]):
        return False
    if str(a["action"]) == "full_green":
        return True
    bbox_a = a.get("bbox_norm")
    bbox_b = b.get("bbox_norm")
    if not bbox_a or not bbox_b:
        return False
    return should_interpolate_bbox(bbox_a, bbox_b)


def average_bbox(a: dict[str, float], b: dict[str, float]) -> dict[str, float]:
    return {
        "x": round((float(a["x"]) + float(b["x"])) / 2.0, 6),
        "y": round((float(a["y"]) + float(b["y"])) / 2.0, 6),
        "w": round((float(a["w"]) + float(b["w"])) / 2.0, 6),
        "h": round((float(a["h"]) + float(b["h"])) / 2.0, 6),
    }


def merge_new_overrides(overrides: list[dict[str, object]]) -> list[dict[str, object]]:
    if not overrides:
        return []
    merged = [overrides[0].copy()]
    for row in overrides[1:]:
        current = merged[-1]
        if float(row["start_sec"]) <= float(current["end_sec"]) + 0.02 and similar_override(current, row):
            current["end_sec"] = round(max(float(current["end_sec"]), float(row["end_sec"])), 3)
            if current.get("bbox_norm") and row.get("bbox_norm"):
                current["bbox_norm"] = average_bbox(current["bbox_norm"], row["bbox_norm"])
            current["notes"] = "; ".join(
                part for part in [str(current.get("notes", "")).strip(), str(row.get("notes", "")).strip()] if part
            )[:240]
            continue
        merged.append(row.copy())
    return merged


def merge_with_base_overrides(
    base_rows: list[dict[str, object]],
    new_rows: list[dict[str, object]],
) -> list[dict[str, object]]:
    if not new_rows:
        return base_rows

    merged_base: list[dict[str, object]] = []
    for base in base_rows:
        base_start = float(base["start_sec"])
        base_end = float(base["end_sec"])
        overlaps = any(not (base_end <= float(new["start_sec"]) or base_start >= float(new["end_sec"])) for new in new_rows)
        if not overlaps:
            merged_base.append(base)
    return sorted([*merged_base, *new_rows], key=lambda item: (float(item["start_sec"]), float(item["end_sec"])))


def main() -> int:
    args = parse_args()
    frames_dir = Path(args.frames_dir)
    frames_dir.mkdir(parents=True, exist_ok=True)
    plan_rows = load_rows(Path(args.plan))
    score_payload = json.loads(Path(args.score).read_text(encoding="utf-8"))
    score_rows = score_payload.get("frames", [])
    duration = ff_duration(Path(args.original))
    windows = choose_windows(score_rows, duration, args.frame_threshold, args.window_sec, args.max_windows)
    base_override_rows: list[dict[str, object]] = []
    if args.base_overrides and Path(args.base_overrides).exists():
        base_override_rows = sorted(
            json.loads(Path(args.base_overrides).read_text(encoding="utf-8")).get("overrides", []),
            key=lambda item: float(item["start_sec"]),
        )

    if not windows:
        payload = {"overrides": base_override_rows}
        Path(args.output).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        print(args.output)
        print("updated_overrides=0")
        return 0

    audit_frames = create_audit_frames(
        Path(args.original),
        Path(args.processed),
        plan_rows,
        base_override_rows,
        windows,
        frames_dir,
        args.sample_every_sec,
    )
    raw_dir = Path(args.output).with_suffix("")
    raw_dir.mkdir(parents=True, exist_ok=True)
    memory_text = summarize_memory_for_prompt(args.memory_file) if args.memory_file else ""
    models = model_sequence(args.model, args.fallback_models)

    new_overrides: list[dict[str, object]] = []
    for batch_index in range(0, len(audit_frames), args.batch_size):
        batch = audit_frames[batch_index : batch_index + args.batch_size]
        raw = chat_completion(build_prompt(batch, memory_text), args.api_base, args.api_key, models)
        (raw_dir / f"batch_{(batch_index // args.batch_size) + 1:02d}_raw.txt").write_text(raw, encoding="utf-8")
        parsed = extract_json(raw)
        frame_map = {round(float(frame["time_sec"]), 3): frame for frame in batch}
        for row in parsed.get("frames", []):
            if not row.get("needs_change"):
                continue
            time_key = round(float(row["time_sec"]), 3)
            frame_info = frame_map.get(time_key)
            if frame_info is None:
                continue
            action = str(row.get("corrected_action") or "")
            if action not in {"full_green", "keep_bbox", "keep_bbox_raw"}:
                continue
            bbox = clamp_bbox(row.get("corrected_bbox_norm"))
            if action == "full_green":
                bbox = None
            elif bbox is None:
                continue
            bbox = sanitize_dense_bbox(action, bbox, frame_info.get("anchor_bbox_norm"))
            new_overrides.append(
                {
                    "start_sec": float(frame_info["interval_start"]),
                    "end_sec": float(frame_info["interval_end"]),
                    "action": action,
                    "bbox_norm": bbox,
                    "notes": str(row.get("reason", ""))[:200],
                }
            )

    new_overrides = merge_new_overrides(sorted(new_overrides, key=lambda item: (float(item["start_sec"]), float(item["end_sec"]))))
    merged_payload = {"overrides": merge_with_base_overrides(base_override_rows, new_overrides)}
    Path(args.output).write_text(json.dumps(merged_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(args.output)
    print(f"updated_overrides={len(new_overrides)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
