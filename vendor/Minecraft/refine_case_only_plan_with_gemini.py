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

from case_only_memory import summarize_memory_for_prompt
from gemini_video_api import reserve_llm_request
from plan_action_utils import is_keep_action


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--processed", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--api-base", required=True)
    parser.add_argument("--api-key", required=True)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--max-targets", type=int, default=10)
    parser.add_argument("--low-confidence-threshold", type=float, default=0.78)
    parser.add_argument("--min-area-ratio", type=float, default=0.68)
    parser.add_argument("--min-iou", type=float, default=0.42)
    parser.add_argument("--max-center-shift", type=float, default=0.12)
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


def build_pair_image(original: np.ndarray, processed: np.ndarray, time_sec: float) -> np.ndarray:
    left = draw_label(resize_frame(original), f"Original {time_sec:05.2f}s")
    right = draw_label(resize_frame(processed), f"Processed {time_sec:05.2f}s")
    spacer = np.full((left.shape[0], 16, 3), 32, dtype=np.uint8)
    pair = np.concatenate([left, spacer, right], axis=1)
    footer = np.full((56, pair.shape[1], 3), 24, dtype=np.uint8)
    text = "Correct only if processed leaks background/overlays or crops the material window."
    cv2.putText(footer, text, (16, 36), cv2.FONT_HERSHEY_SIMPLEX, 0.64, (220, 220, 220), 2, cv2.LINE_AA)
    return np.concatenate([pair, footer], axis=0)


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


def select_suspicious_rows(
    rows: list[dict[str, object]],
    low_confidence_threshold: float,
    min_area_ratio: float,
    min_iou: float,
    max_center_shift: float,
    max_targets: int,
) -> list[dict[str, object]]:
    keep_rows = [row for row in rows if is_keep_action(str(row.get("action")))]
    if len(keep_rows) <= max_targets:
        return keep_rows

    indexed = list(enumerate(keep_rows))
    suspicious: dict[float, dict[str, object]] = {}
    scored: list[tuple[float, int, dict[str, object]]] = []
    total = len(keep_rows)

    for idx, row in indexed:
        score = 0.0
        conf = float(row.get("confidence", 0.0))
        bbox = row.get("bbox_norm")
        if conf < low_confidence_threshold:
            score += (low_confidence_threshold - conf) * 5.0
        if bbox:
            area = bbox_area(bbox)
            if area < 0.06:
                score += (0.06 - area) * 20.0

        for neighbor_idx in (idx - 1, idx + 1):
            if neighbor_idx < 0 or neighbor_idx >= total:
                continue
            neighbor = keep_rows[neighbor_idx]
            if str(neighbor.get("action")) != str(row.get("action")):
                score += 2.0
            nbbox = neighbor.get("bbox_norm")
            if bbox and nbbox:
                area_ratio = min(bbox_area(bbox), bbox_area(nbbox)) / max(1e-6, max(bbox_area(bbox), bbox_area(nbbox)))
                iou = bbox_iou(bbox, nbbox)
                shift = bbox_center_shift(bbox, nbbox)
                if area_ratio < min_area_ratio:
                    score += (min_area_ratio - area_ratio) * 4.0
                if iou < min_iou:
                    score += (min_iou - iou) * 4.0
                if shift > max_center_shift:
                    score += (shift - max_center_shift) * 8.0
            else:
                score += 1.5

        if idx == 0 or idx == total - 1:
            score += 0.4
        scored.append((score, idx, row))

    scored.sort(key=lambda item: item[0], reverse=True)
    for _, _, row in scored[:max_targets]:
        suspicious[round(float(row["time_sec"]), 3)] = row

    selected = sorted(suspicious.values(), key=lambda item: float(item["time_sec"]))
    return selected


def create_pair_frames(
    original_path: Path,
    processed_path: Path,
    plan_path: Path,
    frames_dir: Path,
    low_confidence_threshold: float,
    min_area_ratio: float,
    min_iou: float,
    max_center_shift: float,
    max_targets: int,
) -> list[dict[str, object]]:
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    keep_rows = select_suspicious_rows(
        plan.get("frames", []),
        low_confidence_threshold,
        min_area_ratio,
        min_iou,
        max_center_shift,
        max_targets,
    )
    original_cap = cv2.VideoCapture(str(original_path))
    processed_cap = cv2.VideoCapture(str(processed_path))
    if not original_cap.isOpened() or not processed_cap.isOpened():
        raise RuntimeError("Unable to open videos")

    frames: list[dict[str, object]] = []
    for idx, row in enumerate(keep_rows, start=1):
        time_sec = float(row["time_sec"])
        original = read_frame_at(original_cap, time_sec)
        processed = read_frame_at(processed_cap, time_sec)
        pair = build_pair_image(original, processed, time_sec)
        path = frames_dir / f"pair_{idx:03d}_{time_sec:05.2f}s.jpg"
        cv2.imwrite(str(path), pair, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        frames.append({"frame": path.name, "time_sec": time_sec, "path": str(path)})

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


def build_prompt(batch_frames: list[dict[str, object]], memory_text: str = "") -> list[dict[str, object]]:
    intro = (
        "You are refining an existing case_only_green video plan. "
        "Each image is a side-by-side pair: LEFT original frame, RIGHT processed frame. "
        "Goal for the processed side: keep ONLY the case-study material window, with everything else pure green #00FF00. "
        "Do not remove app UI, screenshots, cards, white panels, or text that belongs inside the real material window. "
        "The processed side must not show Minecraft background, source subtitles, meme captions, CTA stickers, highlight bars, cartoon characters, or yellow words. "
        "Do not preserve partial subtitle strips or tiny text fragments just because they are inside the current crop. "
        "When a real material window exists, prefer keeping the whole material window over returning a tiny fragment. "
        "If source subtitles, stickers, or cartoon heads overlap only the lower edge, it is correct to crop a bit tighter on that edge instead of keeping the contamination. "
        "If the processed frame is already acceptable, set needs_change=false. "
        "If it leaks extra content, return a corrected tighter bbox on the FULL ORIGINAL frame. "
        "If it should be full green, set corrected_action=full_green. "
        "Return strict JSON only with this schema: "
        '{"frames":[{"frame":"pair_001_00.00s.jpg","time_sec":0.0,"needs_change":false,"corrected_action":"keep_bbox|full_green",'
        '"corrected_bbox_norm":{"x":0.0,"y":0.0,"w":0.0,"h":0.0},"reason":"short"}]}. '
        "When corrected_action is full_green, corrected_bbox_norm must be null. "
        "Only mark needs_change=true when the current processed frame is visibly wrong."
    )
    if memory_text:
        intro += "\nTemplate memory from previous same-template runs:\n" + memory_text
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
            reserve_llm_request(stage="legacy_case_refine", provider="legacy_provider", model=model)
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


def apply_refinements(plan_path: Path, output_path: Path, updates: dict[float, dict[str, object]]) -> None:
    payload = json.loads(plan_path.read_text(encoding="utf-8"))
    for row in payload.get("frames", []):
        t = round(float(row["time_sec"]), 3)
        if t not in updates:
            continue
        update = updates[t]
        row["action"] = update["corrected_action"]
        row["bbox_norm"] = update["corrected_bbox_norm"]
        row["notes"] = f'refined: {update.get("reason", "")}'
    output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> int:
    args = parse_args()
    frames_dir = Path(args.frames_dir)
    frames_dir.mkdir(parents=True, exist_ok=True)
    frames = create_pair_frames(
        Path(args.original),
        Path(args.processed),
        Path(args.plan),
        frames_dir,
        args.low_confidence_threshold,
        args.min_area_ratio,
        args.min_iou,
        args.max_center_shift,
        args.max_targets,
    )
    raw_dir = Path(args.output).with_suffix("")
    raw_dir.mkdir(parents=True, exist_ok=True)
    updates: dict[float, dict[str, object]] = {}
    memory_text = summarize_memory_for_prompt(args.memory_file) if args.memory_file else ""
    models = model_sequence(args.model, args.fallback_models)
    for batch_index in range(0, len(frames), args.batch_size):
        batch = frames[batch_index : batch_index + args.batch_size]
        raw = chat_completion(build_prompt(batch, memory_text), args.api_base, args.api_key, models)
        (raw_dir / f"batch_{(batch_index // args.batch_size) + 1:02d}_raw.txt").write_text(raw, encoding="utf-8")
        parsed = extract_json(raw)
        for row in parsed.get("frames", []):
            if not row.get("needs_change"):
                continue
            updates[round(float(row["time_sec"]), 3)] = {
                "corrected_action": row["corrected_action"],
                "corrected_bbox_norm": clamp_bbox(row.get("corrected_bbox_norm")),
                "reason": row.get("reason", ""),
            }

    apply_refinements(Path(args.plan), Path(args.output), updates)
    print(args.output)
    print(f"updated_frames={len(updates)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
