#!/usr/bin/env python3
import argparse
import os
import subprocess
import tempfile
from pathlib import Path

import cv2
import numpy as np


GREEN = (0, 255, 0)
SCRIPT_DIR = Path(__file__).resolve().parent


def mux_audio(source_video: str, silent_video: str, output_video: str) -> None:
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            silent_video,
            "-i",
            source_video,
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-shortest",
            output_video,
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def clamp_box(box, width, height):
    x, y, w, h = box
    x = max(0, min(x, width - 1))
    y = max(0, min(y, height - 1))
    w = max(1, min(w, width - x))
    h = max(1, min(h, height - y))
    return x, y, w, h


def smooth_box(prev, cur, alpha=0.35):
    if prev is None:
        return cur
    px, py, pw, ph = prev
    cx, cy, cw, ch = cur
    return (
        int(round(px * (1 - alpha) + cx * alpha)),
        int(round(py * (1 - alpha) + cy * alpha)),
        int(round(pw * (1 - alpha) + cw * alpha)),
        int(round(ph * (1 - alpha) + ch * alpha)),
    )


def score_candidate(x, y, w, h, frame_w, frame_h):
    area = w * h
    area_ratio = area / float(frame_w * frame_h)
    if area_ratio < 0.08 or area_ratio > 0.70:
        return None

    aspect = w / float(h)
    if aspect < 0.7 or aspect > 2.4:
        return None

    cx = x + w / 2.0
    cy = y + h / 2.0
    center_dx = abs(cx - frame_w / 2.0) / frame_w
    center_dy = abs(cy - frame_h * 0.34) / frame_h

    top_bias = 1.0 - min(1.0, y / float(frame_h) * 1.4)
    shape_bias = 1.0 - min(1.0, abs(aspect - 1.25) / 1.55)

    return area_ratio * 4.0 + top_bias * 0.8 + shape_bias * 0.7 - center_dx * 1.2 - center_dy * 0.7


def detect_central_window(frame, prev_box=None):
    frame_h, frame_w = frame.shape[:2]
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)

    # Dark panels dominate this template. Threshold for low-value regions and
    # then keep the largest central-ish rectangular blob.
    _, mask = cv2.threshold(blur, 78, 255, cv2.THRESH_BINARY_INV)
    mask[: int(frame_h * 0.03), :] = 0
    mask[int(frame_h * 0.90) :, :] = 0

    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (19, 19))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel, iterations=2)
    mask = cv2.dilate(mask, kernel, iterations=1)

    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    best = None
    best_score = None
    for contour in contours:
        x, y, w, h = cv2.boundingRect(contour)
        if w < frame_w * 0.30 or h < frame_h * 0.14:
            continue
        if w > frame_w * 0.98 or h > frame_h * 0.84:
            continue

        score = score_candidate(x, y, w, h, frame_w, frame_h)
        if score is None:
            continue

        if prev_box is not None:
            px, py, pw, ph = prev_box
            dist = abs((x + w / 2.0) - (px + pw / 2.0)) / frame_w + abs((y + h / 2.0) - (py + ph / 2.0)) / frame_h
            score -= dist * 0.9

        if best_score is None or score > best_score:
            best_score = score
            best = (x, y, w, h)

    if best is None:
        if prev_box is not None:
            px, py, pw, ph = prev_box
            expand_x = int(round(pw * 0.05))
            expand_y = int(round(ph * 0.05))
            return clamp_box(
                (px - expand_x, py - expand_y, pw + expand_x * 2, ph + expand_y * 2),
                frame_w,
                frame_h,
            )
        return None

    x, y, w, h = best
    pad_x = int(round(w * 0.04))
    pad_y = int(round(h * 0.04))
    return clamp_box((x - pad_x, y - pad_y, w + pad_x * 2, h + pad_y * 2), frame_w, frame_h)


def sample_reference_box(cap, total_frames, fps):
    sample_times = [0.5, 2.5, 5.0, 8.0, 11.0, 14.0, 17.0, 20.0, 23.0, 26.0]
    sample_frames = []
    for t in sample_times:
        frame_number = int(round(t * fps)) + 1
        if frame_number <= total_frames:
            sample_frames.append(frame_number)
    sample_frames = sorted(set(sample_frames))

    boxes = []
    prev = None
    for frame_number in sample_frames:
        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, frame_number - 1))
        ok, frame = cap.read()
        if not ok or frame is None:
            continue
        box = detect_central_window(frame, prev)
        if box is not None:
            boxes.append(box)
            prev = box

    if not boxes:
        return None

    xs = [b[0] for b in boxes]
    ys = [b[1] for b in boxes]
    ws = [b[2] for b in boxes]
    hs = [b[3] for b in boxes]
    return (
        int(round(float(np.median(xs)))),
        int(round(float(np.median(ys)))),
        int(round(float(np.median(ws)))),
        int(round(float(np.median(hs)))),
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--input",
        default=str(SCRIPT_DIR / "DVYijVZjBDI_original.mp4"),
    )
    parser.add_argument(
        "--output",
        default=str(SCRIPT_DIR / "DVYijVZjBDI_case_only_green_local_baseline.mp4"),
    )
    args = parser.parse_args()

    cap = cv2.VideoCapture(args.input)
    if not cap.isOpened():
        raise RuntimeError(f"Failed to open input video: {args.input}")

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))

    reference_box = sample_reference_box(cap, frame_count, fps)
    if reference_box is None:
        raise RuntimeError("Unable to detect a reference central window")

    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    fd, temp_video = tempfile.mkstemp(suffix=".mp4")
    os.close(fd)

    writer = cv2.VideoWriter(
        temp_video,
        cv2.VideoWriter_fourcc(*"mp4v"),
        fps,
        (width, height),
    )
    if not writer.isOpened():
        raise RuntimeError("Failed to create output writer")

    green_frame = np.full((height, width, 3), GREEN, dtype=np.uint8)

    prev_box = reference_box
    frame_index = 0
    cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
    while True:
        ok, frame = cap.read()
        if not ok or frame is None:
            break

        box = detect_central_window(frame, prev_box)
        if box is None:
            box = prev_box
        else:
            box = smooth_box(prev_box, box)

        prev_box = box
        x, y, w, h = clamp_box(box, width, height)
        out = green_frame.copy()
        out[y : y + h, x : x + w] = frame[y : y + h, x : x + w]
        writer.write(out)
        frame_index += 1

    cap.release()
    writer.release()

    mux_audio(args.input, temp_video, args.output)
    os.unlink(temp_video)
    print(args.output)
    print(f"frames={frame_index}/{frame_count}")
    print(f"reference_box={reference_box}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
