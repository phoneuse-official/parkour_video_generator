#!/usr/bin/env python3

import argparse
from pathlib import Path

import cv2
import numpy as np


def parse_hex_color(value: str) -> tuple[int, int, int]:
    value = value.strip().lstrip("#")
    if len(value) != 6:
        raise ValueError("background color must be RRGGBB")
    r = int(value[0:2], 16)
    g = int(value[2:4], 16)
    b = int(value[4:6], 16)
    return r, g, b


def build_background_mask(image_rgb: np.ndarray, bg_rgb: tuple[int, int, int], threshold: int) -> np.ndarray:
    target = np.array(bg_rgb, dtype=np.int16)
    diff = np.linalg.norm(image_rgb.astype(np.int16) - target, axis=2)
    close = (diff <= threshold).astype(np.uint8)

    h, w = close.shape
    flood = np.zeros((h + 2, w + 2), np.uint8)
    mask = close.copy()
    for seed_x, seed_y in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
        if mask[seed_y, seed_x]:
            cv2.floodFill(mask, flood, (seed_x, seed_y), 2)
    return mask == 2


def remove_small_components(foreground_mask: np.ndarray, min_area: int) -> np.ndarray:
    if min_area <= 0:
        return foreground_mask
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(foreground_mask.astype(np.uint8), 8)
    cleaned = np.zeros_like(foreground_mask, dtype=np.uint8)
    for label in range(1, num_labels):
        area = stats[label, cv2.CC_STAT_AREA]
        if area >= min_area:
            cleaned[labels == label] = 1
    return cleaned


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, help="Input image path")
    parser.add_argument("--output", required=True, help="Output image path")
    parser.add_argument("--background-color", default="FF00FF", help="Background color as RRGGBB")
    parser.add_argument("--threshold", type=int, default=80, help="Color distance threshold")
    parser.add_argument("--remove-small-components", type=int, default=0, help="Drop isolated foreground regions smaller than this area")
    parser.add_argument("--transparent", action="store_true", help="Write transparent background instead of solid color")
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    input_path = Path(args.input)
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    image = cv2.imread(str(input_path), cv2.IMREAD_UNCHANGED)
    if image is None:
        raise SystemExit(f"Failed to read {input_path}")

    if image.shape[2] == 4:
        image_rgb = cv2.cvtColor(image, cv2.COLOR_BGRA2RGB)
    else:
        image_rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)

    bg_rgb = parse_hex_color(args.background_color)
    background_mask = build_background_mask(image_rgb, bg_rgb, args.threshold)
    foreground_mask = (~background_mask).astype(np.uint8)
    foreground_mask = remove_small_components(foreground_mask, args.remove_small_components)

    if args.transparent:
        rgba = cv2.cvtColor(image_rgb, cv2.COLOR_RGB2RGBA)
        rgba[:, :, 3] = (foreground_mask * 255).astype(np.uint8)
        rgba[:, :, :3][foreground_mask == 0] = 0
        cv2.imwrite(str(output_path), cv2.cvtColor(rgba, cv2.COLOR_RGBA2BGRA))
    else:
        result = image_rgb.copy()
        result[foreground_mask == 0] = np.array(bg_rgb, dtype=np.uint8)
        cv2.imwrite(str(output_path), cv2.cvtColor(result, cv2.COLOR_RGB2BGR))

    print(output_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
