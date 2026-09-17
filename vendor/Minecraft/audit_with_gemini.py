#!/usr/bin/env python3

from __future__ import annotations

import argparse
import base64
import json
import math
import re
import socket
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
    parser.add_argument("--audit-dir", required=True)
    parser.add_argument("--api-base", default="https://ai.comfly.chat/v1")
    parser.add_argument("--api-key", required=True)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--sample-every-sec", type=float, default=1.0)
    parser.add_argument("--times", help="Comma-separated explicit times in seconds to audit")
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument(
        "--mode",
        choices=("case_only_green", "material_plus_subtitles_green"),
        default="case_only_green",
    )
    return parser.parse_args()


def resize_for_audit(frame: np.ndarray, target_height: int = 720) -> np.ndarray:
    height, width = frame.shape[:2]
    if height == target_height:
        return frame
    scale = target_height / float(height)
    target_width = int(round(width * scale))
    return cv2.resize(frame, (target_width, target_height), interpolation=cv2.INTER_AREA)


def draw_label(frame: np.ndarray, text: str) -> np.ndarray:
    labeled = frame.copy()
    cv2.rectangle(labeled, (0, 0), (labeled.shape[1], 42), (12, 12, 12), -1)
    cv2.putText(
        labeled,
        text,
        (14, 28),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.8,
        (255, 255, 255),
        2,
        cv2.LINE_AA,
    )
    return labeled


def build_pair_image(original: np.ndarray, processed: np.ndarray, time_sec: float) -> np.ndarray:
    left = draw_label(resize_for_audit(original), f"Original {time_sec:05.2f}s")
    right = draw_label(resize_for_audit(processed), f"Processed {time_sec:05.2f}s")
    spacer = np.full((left.shape[0], 16, 3), 32, dtype=np.uint8)
    pair = np.concatenate([left, spacer, right], axis=1)
    footer = np.full((56, pair.shape[1], 3), 24, dtype=np.uint8)
    instructions = "Audit the processed side only. Left side is reference."
    cv2.putText(
        footer,
        instructions,
        (16, 36),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.75,
        (220, 220, 220),
        2,
        cv2.LINE_AA,
    )
    return np.concatenate([pair, footer], axis=0)


def sample_times(duration: float, step: float) -> List[float]:
    if step <= 0:
        raise ValueError("sample step must be > 0")
    count = max(1, int(math.floor(duration / step)) + 1)
    times = [round(i * step, 3) for i in range(count)]
    if duration - times[-1] > max(0.2, step * 0.5):
        times.append(round(duration, 3))
    return times


def read_frame_at(cap: cv2.VideoCapture, time_sec: float) -> np.ndarray:
    cap.set(cv2.CAP_PROP_POS_MSEC, time_sec * 1000.0)
    ok, frame = cap.read()
    if not ok or frame is None:
        raise RuntimeError(f"Failed to read frame at {time_sec:.3f}s")
    return frame


def create_pair_frames(
    original_path: Path,
    processed_path: Path,
    audit_dir: Path,
    sample_every_sec: float,
    explicit_times: List[float] | None,
) -> List[Dict[str, object]]:
    original_cap = cv2.VideoCapture(str(original_path))
    processed_cap = cv2.VideoCapture(str(processed_path))
    if not original_cap.isOpened():
        raise RuntimeError(f"Unable to open {original_path}")
    if not processed_cap.isOpened():
        raise RuntimeError(f"Unable to open {processed_path}")

    duration = float(original_cap.get(cv2.CAP_PROP_FRAME_COUNT) / (original_cap.get(cv2.CAP_PROP_FPS) or 30.0))
    times = explicit_times if explicit_times else sample_times(duration, sample_every_sec)
    frames = []

    for index, time_sec in enumerate(times, start=1):
        orig_frame = read_frame_at(original_cap, time_sec)
        proc_frame = read_frame_at(processed_cap, time_sec)
        pair = build_pair_image(orig_frame, proc_frame, time_sec)
        filename = f"pair_{index:03d}_{time_sec:05.2f}s.jpg"
        path = audit_dir / filename
        cv2.imwrite(str(path), pair, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
        frames.append(
            {
                "frame": filename,
                "time_sec": round(time_sec, 3),
                "path": str(path),
            }
        )

    original_cap.release()
    processed_cap.release()
    return frames


def extract_json(text: str) -> Dict[str, object]:
    stripped = text.strip()
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", stripped, re.DOTALL)
        if not match:
            raise ValueError(f"Model did not return JSON: {text}")
        candidate = match.group(0)
        candidate = re.sub(
            r'"bbox_norm"\s*:\s*\{\s*"x"\s*:\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\}',
            r'"bbox_norm":{"x":\1,"y":\2,"w":\3,"h":\4}',
            candidate,
        )
        candidate = re.sub(
            r'"bbox_norm"\s*:\s*\{\s*"x"\s*:\s*([0-9.]+)\s*,\s*\{\s*"x"\s*:\s*([0-9.]+)\s*,\s*"y"\s*:\s*([0-9.]+)\s*,\s*"w"\s*:\s*([0-9.]+)\s*,\s*"h"\s*:\s*([0-9.]+)\s*\}\s*\}',
            r'"bbox_norm":{"x":\2,"y":\3,"w":\4,"h":\5}',
            candidate,
        )
        def _repair_bbox(match: re.Match[str]) -> str:
            inner = match.group(1)
            nums = [float(value) for value in re.findall(r"[0-9]+(?:\.[0-9]+)?", inner)]
            keys = re.findall(r'"?([xywh])"?\s*:', inner)
            if len(nums) < 4:
                return match.group(0)
            if keys[:4] == ["x", "y", "x", "y"]:
                x1, y1, x2, y2 = nums[:4]
                payload = {
                    "x": x1,
                    "y": y1,
                    "w": max(0.0, x2 - x1),
                    "h": max(0.0, y2 - y1),
                }
            else:
                x, y, w, h = nums[:4]
                payload = {"x": x, "y": y, "w": w, "h": h}
            return '"bbox_norm":' + json.dumps(payload, separators=(",", ":"))

        candidate = re.sub(r'"bbox_norm"\s*:\s*\{([^{}]*)\}', _repair_bbox, candidate)
        candidate = re.sub(r",\s*([}\]])", r"\1", candidate)
        return json.loads(candidate)


def image_content(frame_path: Path) -> Dict[str, object]:
    encoded = base64.b64encode(frame_path.read_bytes()).decode("ascii")
    return {
        "type": "image_url",
        "image_url": {
            "url": f"data:image/jpeg;base64,{encoded}",
        },
    }


def build_prompt(mode: str, batch_frames: List[Dict[str, object]]) -> List[Dict[str, object]]:
    if mode == "case_only_green":
        task = (
            "The processed frame on the right should keep ONLY the case-study material window from the original frame. "
            "Everywhere else on the processed side should be flat chroma green. The processed side must not keep Minecraft "
            "background, subtitles, cartoon characters, or stray artifacts. The material window itself may legitimately "
            "contain dark or gray UI backgrounds, preview panels, and 3D viewer content; those are allowed if they belong "
            "to the material window. If the original frame has no material window, the processed side should be fully green."
        )
        issue_types = (
            "leftover_minecraft, leftover_subtitle, leftover_character, leftover_artifact, "
            "material_missing, material_cropped, material_mislocalized, should_be_full_green, other"
        )
    else:
        task = (
            "The processed frame on the right should keep the case-study material window plus subtitles from the original frame. "
            "Everywhere else on the processed side should be flat chroma green. The processed side must not keep Minecraft "
            "background or cartoon characters."
        )
        issue_types = (
            "leftover_minecraft, leftover_character, leftover_artifact, subtitle_missing, subtitle_dirty, "
            "material_missing, material_cropped, material_mislocalized, other"
        )

    intro = (
        "You are a strict video QA auditor. Each image is a side-by-side pair: LEFT is the original reference frame, "
        "RIGHT is the processed output frame to audit. "
        + task
        + " Audit only the processed side, using the original side as reference for what content should remain. "
        "Be strict. Report every visible defect. "
        f"Allowed issue types: {issue_types}. "
        "Return strict JSON only with this schema: "
        '{"mode":"...",'
        '"frames":[{"frame":"pair_001_00.00s.jpg","time_sec":0.0,"status":"ok|has_issues","issues":[{"type":"...",'
        '"severity":"low|medium|high","details":"short text","bbox_norm":{"x":0.0,"y":0.0,"w":0.0,"h":0.0}}]}],'
        '"summary":{"high":0,"medium":0,"low":0}}. '
        "bbox_norm coordinates must be normalized to the PROCESSED side only, where x/y/w/h are between 0 and 1. "
        "Use an empty issues array when a frame is clean. Only return the frames included in this batch."
    )

    content: List[Dict[str, object]] = [{"type": "text", "text": intro}]
    for frame in batch_frames:
        content.append(
            {
                "type": "text",
                "text": f'Frame {frame["frame"]}, time_sec={frame["time_sec"]:.2f}',
            }
        )
        content.append(image_content(Path(str(frame["path"]))))
    return content


def chat_completion(content: List[Dict[str, object]], api_base: str, api_key: str, model: str) -> str:
    payload = {
        "model": model,
        "messages": [
            {
                "role": "user",
                "content": content,
            }
        ],
    }
    request = urllib.request.Request(
        f"{api_base.rstrip('/')}/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )

    last_error = None
    for attempt in range(1, 3):
        reserve_llm_request(stage="legacy_case_audit", provider="legacy_provider", model=args.model)
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                raw = response.read().decode("utf-8")
            break
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            last_error = f"request failed: {detail}"
            if exc.code in {429, 500, 502, 503, 504} and attempt < 3:
                time.sleep(attempt * 3)
                continue
            raise RuntimeError(last_error) from exc
        except (urllib.error.URLError, TimeoutError, socket.timeout, OSError) as exc:
            last_error = f"request failed: {exc}"
            if attempt < 3:
                time.sleep(attempt * 3)
                continue
            raise RuntimeError(last_error) from exc
    else:
        raise RuntimeError(last_error or "request failed")

    decoded = json.loads(raw)
    choices = decoded.get("choices") or []
    if not choices:
        raise RuntimeError(f"missing choices in response: {raw}")
    message = choices[0].get("message") or {}
    return str(message.get("content") or "")


def chunked(items: List[Dict[str, object]], size: int) -> List[List[Dict[str, object]]]:
    return [items[i : i + size] for i in range(0, len(items), size)]


def normalize_report(report: Dict[str, object], batch_frames: List[Dict[str, object]]) -> Dict[str, object]:
    known = {str(frame["frame"]): frame for frame in batch_frames}
    frames = []
    for item in report.get("frames", []):
        frame_name = str(item.get("frame") or "")
        if frame_name not in known:
            continue
        frames.append(
            {
                "frame": frame_name,
                "time_sec": float(item.get("time_sec", known[frame_name]["time_sec"])),
                "status": "has_issues" if item.get("issues") else "ok",
                "issues": item.get("issues") or [],
            }
        )

    unique_frames = {}
    for frame in frames:
        unique_frames[frame["frame"]] = frame

    returned_names = set(unique_frames)
    for frame in batch_frames:
        if frame["frame"] not in returned_names:
            unique_frames[frame["frame"]] = {
                "frame": frame["frame"],
                "time_sec": frame["time_sec"],
                "status": "ok",
                "issues": [],
            }

    frames = sorted(unique_frames.values(), key=lambda item: item["time_sec"])
    summary = {"high": 0, "medium": 0, "low": 0}
    for frame in frames:
        for issue in frame["issues"]:
            severity = str(issue.get("severity") or "").lower()
            if severity in summary:
                summary[severity] += 1
    return {"frames": frames, "summary": summary}


def main() -> int:
    args = parse_args()
    original = Path(args.original)
    processed = Path(args.processed)
    output = Path(args.output)
    audit_dir = Path(args.audit_dir)
    audit_dir.mkdir(parents=True, exist_ok=True)

    explicit_times = None
    if args.times:
        explicit_times = [round(float(value.strip()), 3) for value in args.times.split(",") if value.strip()]

    frames = create_pair_frames(original, processed, audit_dir, args.sample_every_sec, explicit_times)

    merged_frames = []
    merged_summary = {"high": 0, "medium": 0, "low": 0}
    batch_reports = []

    for batch_index, batch_frames in enumerate(chunked(frames, args.batch_size), start=1):
        print(f"Submitting batch {batch_index} with {len(batch_frames)} frames")
        raw_path = audit_dir / f"batch_{batch_index:02d}_raw.txt"
        if args.resume and raw_path.exists():
            raw_text = raw_path.read_text(encoding="utf-8")
        else:
            content = build_prompt(args.mode, batch_frames)
            raw_text = chat_completion(content, args.api_base, args.api_key, args.model)
            raw_path.write_text(raw_text, encoding="utf-8")
        parsed = extract_json(raw_text)
        normalized = normalize_report(parsed, batch_frames)
        batch_reports.append(
            {
                "batch_index": batch_index,
                "frames": [frame["frame"] for frame in batch_frames],
                "report": normalized,
            }
        )
        merged_frames.extend(normalized["frames"])
        for severity, count in normalized["summary"].items():
            merged_summary[severity] += count
        partial_report = {
            "mode": args.mode,
            "original": str(original),
            "processed": str(processed),
            "sample_every_sec": args.sample_every_sec,
            "frame_count": len(merged_frames),
            "frames": sorted(merged_frames, key=lambda item: item["time_sec"]),
            "summary": merged_summary,
            "batch_reports": batch_reports,
        }
        output.write_text(json.dumps(partial_report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"Completed batch {batch_index}")

    merged_frames.sort(key=lambda item: item["time_sec"])
    final_report = {
        "mode": args.mode,
        "original": str(original),
        "processed": str(processed),
        "sample_every_sec": args.sample_every_sec,
        "frame_count": len(merged_frames),
        "frames": merged_frames,
        "summary": merged_summary,
        "batch_reports": batch_reports,
    }
    output.write_text(json.dumps(final_report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
