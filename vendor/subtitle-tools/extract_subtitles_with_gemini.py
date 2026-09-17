#!/usr/bin/env python3

from __future__ import annotations

import argparse
import base64
import difflib
import http.client
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Dict, List

import cv2
import numpy as np

WORKER_ROOT = Path(
    os.getenv(
        "VIDEO_WORKER_ROOT_DIR",
        str(Path(__file__).resolve().parents[2] / "services" / "video-worker"),
    )
)
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from app.llm_usage import record_llm_attempt, reserve_llm_request


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--api-base", required=True)
    parser.add_argument("--api-key", required=True)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--sample-every-sec", type=float, default=0.12)
    parser.add_argument("--batch-size", type=int, default=8)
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


def sample_times(duration: float, step: float) -> List[float]:
    count = max(1, int(math.floor(duration / step)) + 1)
    times = [round(i * step, 3) for i in range(count)]
    safe_end = max(0.0, duration - 0.12)
    if safe_end - times[-1] > max(0.2, step * 0.5):
        times.append(round(safe_end, 3))
    return [min(t, safe_end) for t in times]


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


def subtitle_focus_mask(crop: np.ndarray) -> np.ndarray:
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    yellow = cv2.inRange(hsv, np.array([10, 70, 90]), np.array([45, 255, 255]))
    warm = cv2.inRange(hsv, np.array([0, 90, 120]), np.array([10, 255, 255]))
    mask = cv2.bitwise_or(yellow, warm)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel, iterations=2)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel, iterations=1)

    filtered = np.zeros_like(mask)
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    h, w = mask.shape[:2]
    min_area = max(40, int(h * w * 0.00018))
    max_area = int(h * w * 0.12)
    for contour in contours:
        x, y, cw, ch = cv2.boundingRect(contour)
        area = cv2.contourArea(contour)
        center_y = y + ch / 2.0
        if area < min_area or area > max_area:
            continue
        if center_y > h * 0.72:
            continue
        if ch > h * 0.34:
            continue
        cv2.drawContours(filtered, [contour], -1, 255, thickness=-1)
    return filtered


def crop_subtitle_region(frame: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    h, w = frame.shape[:2]
    top = int(h * 0.41)
    bottom = int(h * 0.60)
    left = int(w * 0.14)
    right = int(w * 0.86)
    crop = frame[top:bottom, left:right]
    crop = cv2.resize(crop, None, fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC)
    mask = subtitle_focus_mask(crop)
    focus = np.full_like(crop, 8)
    outline = cv2.dilate(mask, np.ones((5, 5), np.uint8), iterations=1)
    focus[outline > 0] = (80, 80, 80)
    focus[mask > 0] = (255, 255, 255)
    divider = np.full((12, crop.shape[1], 3), 16, dtype=np.uint8)
    label_a = np.full((38, crop.shape[1], 3), 12, dtype=np.uint8)
    label_b = np.full((38, crop.shape[1], 3), 12, dtype=np.uint8)
    cv2.putText(label_a, "Original subtitle band", (14, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (255, 255, 255), 2, cv2.LINE_AA)
    cv2.putText(label_b, "Yellow subtitle focus", (14, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (255, 255, 255), 2, cv2.LINE_AA)
    panel = np.concatenate([label_a, crop, divider, label_b, focus], axis=0)
    return panel, mask


def draw_label(frame: np.ndarray, text: str) -> np.ndarray:
    out = frame.copy()
    cv2.putText(out, text, (14, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2, cv2.LINE_AA)
    return out


def create_frames(original_path: Path, frames_dir: Path, sample_every_sec: float) -> list[dict[str, object]]:
    cap = cv2.VideoCapture(str(original_path))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open video: {original_path}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    duration = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) / fps)
    times = sample_times(duration, sample_every_sec)
    rows: list[dict[str, object]] = []
    previous_mask: np.ndarray | None = None
    previous_visible = False
    last_kept_time = -999.0
    visible_gap = max(0.18, sample_every_sec * 1.8)
    hidden_gap = max(0.36, sample_every_sec * 4.0)

    for time_sec in times:
        frame = read_frame_at(cap, time_sec)
        panel, mask = crop_subtitle_region(frame)
        density = float(np.count_nonzero(mask)) / float(mask.size or 1)
        visible = density >= 0.0025
        if previous_mask is None:
            changed = True
        else:
            diff = float(np.mean(cv2.absdiff(mask, previous_mask))) / 255.0
            changed = diff >= 0.02 or visible != previous_visible

        gap_limit = visible_gap if visible else hidden_gap
        should_keep = changed or (time_sec - last_kept_time) >= gap_limit
        previous_mask = mask
        previous_visible = visible
        if not should_keep:
            continue

        idx = len(rows) + 1
        crop = draw_label(panel, f"Subtitle crop {time_sec:05.2f}s")
        path = frames_dir / f"subtitle_{idx:03d}_{time_sec:05.2f}s.jpg"
        cv2.imwrite(str(path), crop, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
        rows.append({"frame": path.name, "time_sec": round(time_sec, 3), "path": str(path)})
        last_kept_time = time_sec
    cap.release()
    return rows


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
        "You are extracting ONLY the overlaid spoken subtitles from short-video frames. "
        "Each image contains the original subtitle band on top and a yellow-text focus pass on the bottom. "
        "Read the overlaid spoken subtitle only. Ignore app UI, web page text, logos, timestamps, cartoon characters, Minecraft background, and any text inside the case-study material window. "
        "Return strict JSON only with this schema: "
        '{"frames":[{"frame":"subtitle_001_00.00s.jpg","time_sec":0.0,"visible":true,"text":"Exact subtitle words"}]}. '
        "If no overlaid subtitle is visible, use visible=false and text=\"\". "
        "Keep the visible subtitle wording as accurately as possible. Do not paraphrase. "
        "These subtitles often change word-by-word very quickly, so only report the words visible in this exact frame."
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
            reserve_llm_request(
                stage="subtitle_vision_fallback",
                provider="subtitle_provider",
                model=model,
            )
            payload = {"model": model, "messages": [{"role": "user", "content": content}]}
            request = urllib.request.Request(
                f"{api_base.rstrip('/')}/chat/completions",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
                method="POST",
            )
            started = time.perf_counter()
            try:
                with urllib.request.urlopen(request, timeout=240) as response:
                    data = json.loads(response.read().decode("utf-8"))
                    status_code = getattr(response, "status", 200)
                record_llm_attempt(
                    stage="subtitle_vision_fallback",
                    provider="subtitle_provider",
                    model=model,
                    outcome="success",
                    status_code=status_code,
                    duration_ms=round((time.perf_counter() - started) * 1000),
                    usage=data.get("usage"),
                )
                return data["choices"][0]["message"]["content"]
            except urllib.error.HTTPError as exc:
                body = exc.read().decode("utf-8", errors="ignore")[:500]
                last_error = RuntimeError(f"{model} HTTP {exc.code}: {body or exc.reason}")
                record_llm_attempt(
                    stage="subtitle_vision_fallback",
                    provider="subtitle_provider",
                    model=model,
                    outcome="http_error",
                    status_code=exc.code,
                    error_kind="http_error",
                    duration_ms=round((time.perf_counter() - started) * 1000),
                )
                if exc.code in (400, 401, 403, 404, 422) or any(
                    marker in body.lower() for marker in ("insufficient", "quota", "credit")
                ):
                    break
            except (urllib.error.URLError, http.client.RemoteDisconnected, ConnectionResetError, TimeoutError) as exc:
                last_error = exc
                record_llm_attempt(
                    stage="subtitle_vision_fallback",
                    provider="subtitle_provider",
                    model=model,
                    outcome="network_error",
                    error_kind=type(exc).__name__,
                    duration_ms=round((time.perf_counter() - started) * 1000),
                )
            if attempt + 1 < 2:
                time.sleep(min(6, 2 * (2**attempt)))
        if last_error:
            errors.append(str(last_error))
    raise RuntimeError("chat_completion failed across models: " + " | ".join(errors))


def normalize_text(text: str) -> str:
    text = text.strip()
    text = re.sub(r"\s+", " ", text)
    text = text.replace("’", "'").replace("“", '"').replace("”", '"')
    text = re.sub(r"^[^A-Za-z0-9]+|[^A-Za-z0-9]+$", "", text)
    return text


def are_similar(a: str, b: str) -> bool:
    na = normalize_text(a).lower()
    nb = normalize_text(b).lower()
    if not na or not nb:
      return False
    if na == nb:
        return True
    return difflib.SequenceMatcher(None, na, nb).ratio() >= 0.84


def choose_better_text(a: str, b: str) -> str:
    return a if len(normalize_text(a)) >= len(normalize_text(b)) else b


def collapse_segments(segments: list[dict[str, object]], step: float) -> list[dict[str, object]]:
    if not segments:
        return []

    merged = [segments[0].copy()]
    max_gap = max(0.28, step * 3.2)

    for segment in segments[1:]:
        current = merged[-1]
        current_text = str(current["text"])
        next_text = str(segment["text"])
        gap = float(segment["start"]) - float(current["end"])

        current_norm = normalize_text(current_text).lower()
        next_norm = normalize_text(next_text).lower()
        same_family = (
            are_similar(current_text, next_text)
            or current_norm in next_norm
            or next_norm in current_norm
        )

        if same_family and gap <= max_gap:
            current["end"] = max(float(current["end"]), float(segment["end"]))
            current["text"] = choose_better_text(current_text, next_text)
            continue

        merged.append(segment.copy())

    return merged


def merge_rows(rows: list[dict[str, object]], step: float) -> list[dict[str, object]]:
    visible_rows = [row for row in rows if row.get("visible") and normalize_text(str(row.get("text", "")))]
    if not visible_rows:
        return []

    segments: list[dict[str, object]] = []
    current = {
        "start": max(0.0, float(visible_rows[0]["time_sec"]) - step / 2),
        "end": float(visible_rows[0]["time_sec"]) + step / 2,
        "text": str(visible_rows[0]["text"]),
    }
    prev_time = float(visible_rows[0]["time_sec"])

    for row in visible_rows[1:]:
        time_sec = float(row["time_sec"])
        text = str(row["text"])
        if time_sec - prev_time <= step * 1.6 and are_similar(current["text"], text):
            current["end"] = time_sec + step / 2
            current["text"] = choose_better_text(current["text"], text)
        else:
            segments.append(current)
            current = {
                "start": max(0.0, time_sec - step / 2),
                "end": time_sec + step / 2,
                "text": text,
            }
        prev_time = time_sec

    segments.append(current)
    return collapse_segments(segments, step)


def main() -> int:
    args = parse_args()
    frames_dir = Path(args.frames_dir)
    frames_dir.mkdir(parents=True, exist_ok=True)
    rows = create_frames(Path(args.original), frames_dir, args.sample_every_sec)

    raw_dir = Path(args.output).with_suffix("")
    raw_dir.mkdir(parents=True, exist_ok=True)
    all_rows: list[dict[str, object]] = []
    models = model_sequence(args.model, args.fallback_models)

    for batch_index in range(0, len(rows), args.batch_size):
        batch = rows[batch_index : batch_index + args.batch_size]
        raw = chat_completion(build_prompt(batch), args.api_base, args.api_key, models)
        (raw_dir / f"batch_{(batch_index // args.batch_size) + 1:02d}_raw.txt").write_text(raw, encoding="utf-8")
        parsed = extract_json(raw)
        for row in parsed.get("frames", []):
            all_rows.append(
                {
                    "frame": row["frame"],
                    "time_sec": float(row["time_sec"]),
                    "visible": bool(row.get("visible", False)),
                    "text": normalize_text(str(row.get("text", ""))),
                }
            )

    all_rows.sort(key=lambda item: item["time_sec"])
    segments = merge_rows(all_rows, args.sample_every_sec)
    payload = {
        "extractor_version": 3,
        "sample_every_sec": args.sample_every_sec,
        "frames": all_rows,
        "segments": segments,
    }
    Path(args.output).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(args.output)
    print(f"segments={len(segments)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
