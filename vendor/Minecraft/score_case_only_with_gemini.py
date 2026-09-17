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

from gemini_video_api import reserve_llm_request


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--processed", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--api-base", required=True)
    parser.add_argument("--api-key", required=True)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--sample-every-sec", type=float, default=1.0)
    parser.add_argument("--batch-size", type=int, default=6)
    parser.add_argument("--batch-workers", type=int, default=1)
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


def resize_frame(frame: np.ndarray, target_height: int = 540) -> np.ndarray:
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


def build_pair_image(original: np.ndarray, processed: np.ndarray, time_sec: float) -> np.ndarray:
    left = draw_label(resize_frame(original), f"Original {time_sec:05.2f}s")
    right = draw_label(resize_frame(processed), f"Processed {time_sec:05.2f}s")
    spacer = np.full((left.shape[0], 16, 3), 32, dtype=np.uint8)
    pair = np.concatenate([left, spacer, right], axis=1)
    footer = np.full((56, pair.shape[1], 3), 24, dtype=np.uint8)
    text = "Score the processed side only. Goal: keep only material window, all else pure green."
    cv2.putText(footer, text, (16, 36), cv2.FONT_HERSHEY_SIMPLEX, 0.68, (220, 220, 220), 2, cv2.LINE_AA)
    return np.concatenate([pair, footer], axis=0)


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


def create_pair_frames(original_path: Path, processed_path: Path, frames_dir: Path, sample_every_sec: float) -> list[dict[str, object]]:
    original_cap = cv2.VideoCapture(str(original_path))
    processed_cap = cv2.VideoCapture(str(processed_path))
    if not original_cap.isOpened() or not processed_cap.isOpened():
        raise RuntimeError("Unable to open videos")
    fps = original_cap.get(cv2.CAP_PROP_FPS) or 30.0
    duration = float(original_cap.get(cv2.CAP_PROP_FRAME_COUNT) / fps)
    times = sample_times(duration, sample_every_sec)
    frames: list[dict[str, object]] = []
    for idx, time_sec in enumerate(times, start=1):
        original = read_frame_at(original_cap, time_sec)
        processed = read_frame_at(processed_cap, time_sec)
        pair = build_pair_image(original, processed, time_sec)
        path = frames_dir / f"pair_{idx:03d}_{time_sec:05.2f}s.jpg"
        cv2.imwrite(str(path), pair, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
        frames.append({"frame": path.name, "time_sec": round(time_sec, 3), "path": str(path)})
    original_cap.release()
    processed_cap.release()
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
        "You are grading processed reel frames. Each image is a side-by-side pair: LEFT original, RIGHT processed. "
        "Goal for the processed side: keep ONLY the case-study material window, and make everything else pure chroma green #00FF00. "
        "The processed side must not contain Minecraft background, source subtitles, meme captions, CTA stickers, highlight bars, yellow words, cartoon characters, partial text fragments, or artifacts. "
        "Heavily penalize tiny unreadable crops, abrupt layout jumps, and cases where the material window disappears even though the original still contains real content. "
        "Score each frame from 0 to 100. 100 means perfect. "
        "Return strict JSON only with this schema: "
        '{"frames":[{"frame":"pair_001_00.00s.jpg","time_sec":0.0,"score":0,"pass":true,"issues":["short issue"]}],"summary":"short"}'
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
            reserve_llm_request(stage="legacy_case_score", provider="legacy_provider", model=model)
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


def main() -> int:
    args = parse_args()
    frames_dir = Path(args.frames_dir)
    frames_dir.mkdir(parents=True, exist_ok=True)
    frames = create_pair_frames(Path(args.original), Path(args.processed), frames_dir, args.sample_every_sec)
    raw_dir = Path(args.output).with_suffix("")
    raw_dir.mkdir(parents=True, exist_ok=True)
    all_rows: list[dict[str, object]] = []
    models = model_sequence(args.model, args.fallback_models)
    batches = [
        (batch_index // args.batch_size + 1, frames[batch_index : batch_index + args.batch_size])
        for batch_index in range(0, len(frames), args.batch_size)
    ]

    def request_batch(batch_number: int, batch: list[dict[str, object]]) -> tuple[int, str]:
        raw = chat_completion(build_prompt(batch), args.api_base, args.api_key, models)
        return batch_number, raw

    pending = batches
    if pending:
        max_workers = max(1, min(args.batch_workers, len(pending)))
        if max_workers == 1:
            for batch_number, batch in pending:
                _, raw = request_batch(batch_number, batch)
                (raw_dir / f"batch_{batch_number:02d}_raw.txt").write_text(raw, encoding="utf-8")
        else:
            with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
                futures = [executor.submit(request_batch, batch_number, batch) for batch_number, batch in pending]
                for future in concurrent.futures.as_completed(futures):
                    batch_number, raw = future.result()
                    (raw_dir / f"batch_{batch_number:02d}_raw.txt").write_text(raw, encoding="utf-8")

    for batch_number, _batch in batches:
        raw = (raw_dir / f"batch_{batch_number:02d}_raw.txt").read_text(encoding="utf-8")
        parsed = extract_json(raw)
        for row in parsed.get("frames", []):
            all_rows.append(
                {
                    "frame": row["frame"],
                    "time_sec": float(row["time_sec"]),
                    "score": int(row["score"]),
                    "pass": bool(row.get("pass", False)),
                    "issues": row.get("issues", []),
                }
            )
    all_rows.sort(key=lambda item: item["time_sec"])
    overall_score = round(sum(row["score"] for row in all_rows) / max(1, len(all_rows)), 1)
    payload = {
        "overall_score": overall_score,
        "pass": overall_score >= 80.0,
        "frames": all_rows,
    }
    Path(args.output).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(args.output)
    print(f"frames={len(all_rows)}")
    print(f"overall_score={overall_score}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
