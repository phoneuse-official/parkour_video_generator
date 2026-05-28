#!/usr/bin/env python3

from __future__ import annotations

import argparse
import subprocess
from pathlib import Path

import cv2
import numpy as np


GREEN = np.array([0, 255, 0], dtype=np.uint8)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--base", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--temp-video", required=True)
    return parser.parse_args()


def material_only(base_rgb: np.ndarray) -> np.ndarray:
    diff = np.max(np.abs(base_rgb.astype(np.int16) - GREEN.astype(np.int16)), axis=2)
    mask = (diff > 35).astype(np.uint8) * 255
    num, labels, stats, centroids = cv2.connectedComponentsWithStats(mask, connectivity=8)
    if num <= 1:
        return np.zeros_like(mask)

    height, width = mask.shape
    largest_area = 0
    for idx in range(1, num):
        area = int(stats[idx, cv2.CC_STAT_AREA])
        x, y, w, h = stats[idx, :4]
        _, cy = centroids[idx]
        if area < 800:
            continue
        if cy > height * 0.9 and w < width * 0.5:
            continue
        largest_area = max(largest_area, area)

    if largest_area == 0:
        return np.zeros_like(mask)

    selected = np.zeros_like(mask)
    for idx in range(1, num):
        area = int(stats[idx, cv2.CC_STAT_AREA])
        cx, cy = centroids[idx]
        if area < max(1200, largest_area * 0.05):
            continue
        if not (width * 0.15 <= cx <= width * 0.85 or area >= largest_area * 0.2):
            continue
        selected[labels == idx] = 255

    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    return cv2.morphologyEx(selected, cv2.MORPH_CLOSE, kernel, iterations=1)


def subtitle_mask(orig_rgb: np.ndarray) -> np.ndarray:
    hsv = cv2.cvtColor(orig_rgb, cv2.COLOR_RGB2HSV)
    yellow = cv2.inRange(hsv, np.array([10, 95, 140]), np.array([45, 255, 255]))
    height, width = yellow.shape
    yellow[: int(height * 0.34), :] = 0
    yellow[int(height * 0.76) :, :] = 0

    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    yellow = cv2.morphologyEx(yellow, cv2.MORPH_OPEN, kernel, iterations=1)

    num, labels, stats, centroids = cv2.connectedComponentsWithStats(yellow, connectivity=8)
    selected = np.zeros_like(yellow)
    for idx in range(1, num):
        x, y, w, h, area = stats[idx]
        cx, cy = centroids[idx]
        if area < 30:
            continue
        if w > width * 0.45 or h > height * 0.10:
            continue
        if not (width * 0.15 <= cx <= width * 0.85):
            continue
        selected[labels == idx] = 255

    core = cv2.dilate(selected, kernel, iterations=1)
    outer = cv2.dilate(selected, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)), iterations=1)
    ring = cv2.subtract(outer, core)
    gray = cv2.cvtColor(orig_rgb, cv2.COLOR_RGB2GRAY)
    outline = cv2.bitwise_and(ring, (gray < 60).astype(np.uint8) * 255)
    return cv2.bitwise_or(core, outline)


def mux_audio(source_video: Path, silent_video: Path, final_output: Path) -> None:
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(silent_video),
        "-i",
        str(source_video),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-shortest",
        str(final_output),
    ]
    subprocess.run(cmd, check=True)


def main() -> int:
    args = parse_args()
    original = Path(args.original)
    base = Path(args.base)
    output = Path(args.output)
    temp_video = Path(args.temp_video)

    orig_cap = cv2.VideoCapture(str(original))
    base_cap = cv2.VideoCapture(str(base))
    if not orig_cap.isOpened():
        raise SystemExit(f"Unable to open original video: {original}")
    if not base_cap.isOpened():
        raise SystemExit(f"Unable to open base video: {base}")

    width = int(orig_cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(orig_cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = float(orig_cap.get(cv2.CAP_PROP_FPS) or 30.0)
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    writer = cv2.VideoWriter(str(temp_video), fourcc, fps, (width, height))

    frame_index = 0
    while True:
        ok_orig, orig_frame = orig_cap.read()
        ok_base, base_frame = base_cap.read()
        if not ok_orig or not ok_base:
            break

        orig_rgb = cv2.cvtColor(orig_frame, cv2.COLOR_BGR2RGB)
        base_rgb = cv2.cvtColor(base_frame, cv2.COLOR_BGR2RGB)

        out_rgb = np.zeros_like(orig_rgb)
        out_rgb[:, :] = GREEN

        mat_mask = material_only(base_rgb)
        sub_mask = subtitle_mask(orig_rgb)

        out_rgb[mat_mask > 0] = base_rgb[mat_mask > 0]
        out_rgb[sub_mask > 0] = orig_rgb[sub_mask > 0]

        writer.write(cv2.cvtColor(out_rgb, cv2.COLOR_RGB2BGR))

        frame_index += 1
        if frame_index == 1 or frame_index % 100 == 0:
            print(f"Processed {frame_index}")

    orig_cap.release()
    base_cap.release()
    writer.release()

    mux_audio(original, temp_video, output)
    print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
