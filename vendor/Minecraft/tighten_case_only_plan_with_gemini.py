#!/usr/bin/env python3

from __future__ import annotations

import argparse
import base64
import json
import re
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Dict

import cv2
import numpy as np

from gemini_video_api import reserve_llm_request
from material_window_refiner import bbox_to_pixels, pixels_to_bbox_norm
from plan_action_utils import is_keep_action


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--api-base", required=True)
    parser.add_argument("--api-key", required=True)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--batch-size", type=int, default=1)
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


def resize_to_height(frame: np.ndarray, target_height: int = 440) -> np.ndarray:
    h, w = frame.shape[:2]
    if h == target_height:
        return frame
    scale = target_height / float(h)
    return cv2.resize(frame, (int(round(w * scale)), target_height), interpolation=cv2.INTER_AREA)


def draw_label(frame: np.ndarray, text: str) -> np.ndarray:
    out = frame.copy()
    cv2.rectangle(out, (0, 0), (out.shape[1], 42), (12, 12, 12), -1)
    cv2.putText(out, text, (14, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2, cv2.LINE_AA)
    return out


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


def build_audit_image(frame: np.ndarray, bbox: tuple[int, int, int, int], time_sec: float) -> np.ndarray:
    x, y, w, h = bbox
    overview = frame.copy()
    cv2.rectangle(overview, (x, y), (x + w, y + h), (255, 255, 0), 4, cv2.LINE_AA)
    overview = draw_label(resize_to_height(overview), f"Original frame {time_sec:05.2f}s with CURRENT bbox")

    crop = frame[y : y + h, x : x + w].copy()
    crop = draw_label(resize_to_height(crop), "Current kept region")

    spacer = np.full((overview.shape[0], 16, 3), 28, dtype=np.uint8)
    panel = np.concatenate([overview, spacer, crop], axis=1)
    footer = np.full((72, panel.shape[1], 3), 20, dtype=np.uint8)
    lines = [
        "Check whether the CURRENT bbox includes any original-template Minecraft/gameplay background,",
        "source subtitles, cartoon characters, highlight bars, or non-material outer area. Only tighten if clearly needed.",
    ]
    for idx, line in enumerate(lines):
        cv2.putText(footer, line, (16, 24 + idx * 24), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (225, 225, 225), 2, cv2.LINE_AA)
    return np.concatenate([panel, footer], axis=0)


def create_frames(original_path: Path, plan_path: Path, frames_dir: Path) -> list[dict[str, object]]:
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    keep_rows = [row for row in plan.get("frames", []) if is_keep_action(str(row.get("action"))) and row.get("bbox_norm")]
    cap = cv2.VideoCapture(str(original_path))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open video: {original_path}")

    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    frames: list[dict[str, object]] = []
    for idx, row in enumerate(keep_rows, start=1):
        time_sec = float(row["time_sec"])
        frame = read_frame_at(cap, time_sec)
        bbox = bbox_to_pixels(row["bbox_norm"], width, height)
        panel = build_audit_image(frame, bbox, time_sec)
        path = frames_dir / f"tighten_{idx:03d}_{time_sec:05.2f}s.jpg"
        cv2.imwrite(str(path), panel, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
        frames.append({"frame": path.name, "time_sec": time_sec, "path": str(path), "bbox_norm": row["bbox_norm"]})
    cap.release()
    return frames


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


def build_prompt(batch_frames: list[dict[str, object]]) -> list[dict[str, object]]:
    intro = (
        "You are doing a final bbox-tightening audit for a short-video material window. "
        "Each image shows the ORIGINAL frame with the CURRENT bbox drawn on the left, and the CURRENT kept region on the right. "
        "Goal: keep only the case-study material window. "
        "Do not tighten away app UI, screenshots, white cards, or text that belongs inside that real material window. "
        "Do NOT keep original-template Minecraft/gameplay background, source subtitles, meme captions, CTA stickers, highlight bars, yellow words, cartoon characters, or surrounding non-material area. "
        "If tightening would leave only a thin strip, partial subtitle, or unreadable fragment, do not tighten. "
        "If the current bbox is already clean, set needs_tighten=false. "
        "If it contains leaked non-material content, return a tighter corrected_bbox_norm on the FULL original frame. "
        "Only tighten. Never expand beyond the current bbox. "
        "Return strict JSON only with this schema: "
        '{"frames":[{"frame":"tighten_001_00.00s.jpg","time_sec":0.0,"needs_tighten":false,"corrected_bbox_norm":{"x":0.0,"y":0.0,"w":0.0,"h":0.0},"reason":"short"}]}. '
        "When needs_tighten=false, corrected_bbox_norm must be null."
    )
    content: list[dict[str, object]] = [{"type": "text", "text": intro}]
    for frame in batch_frames:
        content.append({"type": "text", "text": f'Frame {frame["frame"]}, time_sec={frame["time_sec"]:.2f}'})
        content.append(image_content(Path(str(frame["path"]))))
    return content


def chat_completion(content: list[dict[str, object]], api_base: str, api_key: str, models: list[str]) -> str:
    errors: list[str] = []
    for model in models:
        last_error: Exception | None = None
        for attempt in range(2):
            reserve_llm_request(stage="legacy_case_tighten", provider="legacy_provider", model=model)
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


def tighten_inside(base_bbox: dict[str, float], corrected_bbox: dict[str, float]) -> dict[str, float] | None:
    base_left = float(base_bbox["x"])
    base_top = float(base_bbox["y"])
    base_width = float(base_bbox["w"])
    base_height = float(base_bbox["h"])
    base_right = base_left + base_width
    base_bottom = base_top + base_height

    max_left_shrink = min(0.08, base_width * 0.12)
    max_right_shrink = min(0.08, base_width * 0.12)
    max_top_shrink = min(0.12, base_height * 0.18)
    max_bottom_shrink = min(0.12, base_height * 0.18)

    requested_left = max(base_left, float(corrected_bbox["x"]))
    requested_top = max(base_top, float(corrected_bbox["y"]))
    requested_right = min(base_right, float(corrected_bbox["x"]) + float(corrected_bbox["w"]))
    requested_bottom = min(base_bottom, float(corrected_bbox["y"]) + float(corrected_bbox["h"]))

    new_left = min(requested_left, base_left + max_left_shrink)
    new_top = min(requested_top, base_top + max_top_shrink)
    new_right = max(requested_right, base_right - max_right_shrink)
    new_bottom = max(requested_bottom, base_bottom - max_bottom_shrink)

    if new_right - new_left < max(0.10, base_width * 0.58) or new_bottom - new_top < max(0.08, base_height * 0.58):
        return None
    return {
        "x": round(new_left, 6),
        "y": round(new_top, 6),
        "w": round(new_right - new_left, 6),
        "h": round(new_bottom - new_top, 6),
    }


def bbox_changed(before: dict[str, float], after: dict[str, float] | None) -> bool:
    if after is None:
        return False
    return any(abs(float(before[key]) - float(after[key])) >= 0.006 for key in ("x", "y", "w", "h"))


def apply_updates(plan_path: Path, output_path: Path, updates: dict[float, dict[str, object]]) -> int:
    payload = json.loads(plan_path.read_text(encoding="utf-8"))
    changed = 0
    for row in payload.get("frames", []):
        t = round(float(row["time_sec"]), 3)
        if t not in updates or not row.get("bbox_norm"):
            continue
        tightened = tighten_inside(row["bbox_norm"], updates[t]["corrected_bbox_norm"])
        if not bbox_changed(row["bbox_norm"], tightened):
            continue
        row["bbox_norm"] = tightened
        row["notes"] = f"tightened: {updates[t].get('reason', '')}"
        changed += 1
    output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return changed


def main() -> int:
    args = parse_args()
    frames_dir = Path(args.frames_dir)
    frames_dir.mkdir(parents=True, exist_ok=True)
    frames = create_frames(Path(args.original), Path(args.plan), frames_dir)
    raw_dir = Path(args.output).with_suffix("")
    raw_dir.mkdir(parents=True, exist_ok=True)

    updates: dict[float, dict[str, object]] = {}
    models = model_sequence(args.model, args.fallback_models)
    for batch_index in range(0, len(frames), args.batch_size):
        batch = frames[batch_index : batch_index + args.batch_size]
        raw = chat_completion(build_prompt(batch), args.api_base, args.api_key, models)
        (raw_dir / f"batch_{(batch_index // args.batch_size) + 1:02d}_raw.txt").write_text(raw, encoding="utf-8")
        parsed = extract_json(raw)
        for row in parsed.get("frames", []):
            if not row.get("needs_tighten") or not row.get("corrected_bbox_norm"):
                continue
            updates[round(float(row["time_sec"]), 3)] = {
                "corrected_bbox_norm": clamp_bbox(row["corrected_bbox_norm"]),
                "reason": row.get("reason", ""),
            }

    changed = apply_updates(Path(args.plan), Path(args.output), updates)
    print(args.output)
    print(f"updated_frames={changed}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
