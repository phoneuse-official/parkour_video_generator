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

# Time windows derived from the Gemini audit plus manual frame inspection.
RESTORE_SEGMENTS = [
    {"start": 14.95, "end": 16.35, "bbox": (80, 80, 576, 560)},
    {"start": 18.95, "end": 21.45, "bbox": (64, 80, 592, 560)},
    {"start": 23.25, "end": 25.75, "bbox": (64, 64, 592, 560)},
    {"start": 25.75, "end": 27.25, "bbox": (44, 24, 632, 560)},
]

FULL_GREEN_SEGMENTS = [
    (16.35, 18.95),
    (21.45, 23.25),
    (27.25, 28.60),
]


def time_in_range(t, start, end):
    return start <= t < end


def active_restore_segment(t):
    for segment in RESTORE_SEGMENTS:
        if time_in_range(t, segment["start"], segment["end"]):
            return segment
    return None


def should_full_green(t):
    return any(time_in_range(t, start, end) for start, end in FULL_GREEN_SEGMENTS)


def clean_bottom_subtitles(crop):
    h, w = crop.shape[:2]
    y0 = int(h * 0.55)
    y1 = int(h * 0.95)
    x0 = int(w * 0.12)
    x1 = int(w * 0.88)

    roi = crop[y0:y1, x0:x1]
    if roi.size == 0:
        return crop

    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    yellow = cv2.inRange(hsv, (10, 100, 120), (42, 255, 255))
    connect_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (23, 5))
    connected = cv2.morphologyEx(yellow, cv2.MORPH_CLOSE, connect_kernel)

    num_labels, _, stats, _ = cv2.connectedComponentsWithStats(connected, 8)
    candidates = []
    min_width = int(roi.shape[1] * 0.16)
    max_height = int(roi.shape[0] * 0.32)
    center_x = roi.shape[1] / 2
    for label in range(1, num_labels):
        x, y, ww, hh, area = stats[label]
        cx = x + (ww / 2)
        if area < 220 or ww < min_width or hh > max_height:
            continue
        if abs(cx - center_x) > roi.shape[1] * 0.28:
            continue
        candidates.append((x, y, ww, hh))

    if not candidates:
        return crop

    x_min = min(x for x, _, _, _ in candidates)
    y_min = min(y for _, y, _, _ in candidates)
    x_max = max(x + ww for x, _, ww, _ in candidates)
    y_max = max(y + hh for _, y, _, hh in candidates)

    keep = np.zeros_like(yellow)
    pad_x = max(10, int((x_max - x_min) * 0.08))
    pad_y = max(8, int((y_max - y_min) * 0.5))
    cv2.rectangle(
        keep,
        (max(0, x_min - pad_x), max(0, y_min - pad_y)),
        (min(keep.shape[1], x_max + pad_x), min(keep.shape[0], y_max + pad_y)),
        255,
        -1,
    )

    mask = np.zeros((h, w), dtype=np.uint8)
    mask[y0:y1, x0:x1] = keep
    cleaned = cv2.inpaint(crop, mask, 7, cv2.INPAINT_TELEA)
    return cleaned


def mux_audio(source_video, silent_video, output_video):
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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--original",
        default=str(SCRIPT_DIR / "DUfzpZIjFhe_original.mp4"),
    )
    parser.add_argument(
        "--base",
        default=str(SCRIPT_DIR / "DUfzpZIjFhe_case_only_green.mp4"),
    )
    parser.add_argument(
        "--output",
        default=str(SCRIPT_DIR / "DUfzpZIjFhe_case_only_green_repaired.mp4"),
    )
    args = parser.parse_args()

    orig_cap = cv2.VideoCapture(args.original)
    base_cap = cv2.VideoCapture(args.base)
    if not orig_cap.isOpened() or not base_cap.isOpened():
        raise RuntimeError("Failed to open input videos")

    fps = orig_cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(orig_cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(orig_cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    frame_count = int(orig_cap.get(cv2.CAP_PROP_FRAME_COUNT))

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

    frame_index = 0
    while True:
        ok_orig, orig_frame = orig_cap.read()
        ok_base, base_frame = base_cap.read()
        if not ok_orig or not ok_base:
            break

        t = frame_index / fps
        restore = active_restore_segment(t)

        if restore is not None:
            x, y, w, h = restore["bbox"]
            out = green_frame.copy()
            crop = orig_frame[y : y + h, x : x + w].copy()
            crop = clean_bottom_subtitles(crop)
            out[y : y + h, x : x + w] = crop
        elif should_full_green(t):
            out = green_frame
        else:
            out = base_frame

        writer.write(out)
        frame_index += 1

    orig_cap.release()
    base_cap.release()
    writer.release()

    mux_audio(args.original, temp_video, args.output)
    os.unlink(temp_video)
    print(args.output)
    print(f"frames={frame_index}/{frame_count}")


if __name__ == "__main__":
    main()
