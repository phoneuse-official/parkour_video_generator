from __future__ import annotations

import math
import os
from pathlib import Path

import cv2
import numpy as np


SAFE_END_PADDING_SEC = 0.12


def adaptive_scene_sampling_enabled() -> bool:
    raw = os.getenv("PROVEN_ADAPTIVE_SCENE_SAMPLING", "1").strip().lower()
    return raw not in {"0", "false", "no", "off"}


def augment_times_near_scene_cuts(
    base_times: list[float],
    scene_cut_times: list[float],
    *,
    duration: float,
    dense_step_sec: float = 0.25,
    radius_sec: float = 0.5,
) -> list[float]:
    safe_end = max(0.0, float(duration) - SAFE_END_PADDING_SEC)
    step = max(0.1, min(0.5, float(dense_step_sec)))
    radius = max(step, min(1.0, float(radius_sec)))
    times = {
        round(max(0.0, min(safe_end, float(value))), 3)
        for value in base_times
        if math.isfinite(float(value))
    }
    offset_count = max(1, int(math.ceil(radius / step)))
    offsets = [index * step for index in range(-offset_count, offset_count + 1)]
    for cut_time in scene_cut_times:
        cut = float(cut_time)
        if not math.isfinite(cut):
            continue
        for offset in offsets:
            times.add(round(max(0.0, min(safe_end, cut + offset)), 3))
    return sorted(times)


def _frame_signature(frame: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    height, width = frame.shape[:2]
    if width <= 0 or height <= 0:
        raise ValueError("empty frame")
    target_width = 128
    target_height = max(72, int(round(height * target_width / float(width))))
    small = cv2.resize(frame, (target_width, target_height), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1], None, [24, 16], [0, 180, 0, 256])
    cv2.normalize(hist, hist, alpha=1.0, norm_type=cv2.NORM_L1)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    gray = cv2.GaussianBlur(gray, (5, 5), 0)
    return hist, gray


def _cut_score(
    previous: tuple[np.ndarray, np.ndarray],
    current: tuple[np.ndarray, np.ndarray],
) -> float:
    previous_hist, previous_gray = previous
    current_hist, current_gray = current
    hist_distance = float(
        cv2.compareHist(previous_hist, current_hist, cv2.HISTCMP_BHATTACHARYYA)
    )
    gray_delta = float(
        np.mean(
            np.abs(
                previous_gray.astype(np.float32)
                - current_gray.astype(np.float32)
            )
        )
    )
    gray_score = min(1.0, gray_delta / 72.0)
    return 0.78 * hist_distance + 0.22 * gray_score


def _robust_cut_threshold(scores: list[float], minimum: float) -> float:
    if not scores:
        return float(minimum)
    values = np.asarray(scores, dtype=np.float32)
    median = float(np.median(values))
    mad = float(np.median(np.abs(values - median)))
    return max(float(minimum), median + max(0.12, 5.0 * mad))


def detect_scene_cut_times(
    video_path: Path | str,
    *,
    duration: float,
    scan_step_sec: float = 0.2,
    min_score: float = 0.42,
    min_gap_sec: float = 0.4,
) -> list[float]:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return []
    safe_end = max(0.0, float(duration) - SAFE_END_PADDING_SEC)
    scan_step = max(0.1, min(0.5, float(scan_step_sec)))
    observations: list[tuple[float, float]] = []
    previous_signature: tuple[np.ndarray, np.ndarray] | None = None
    try:
        sample_time = 0.0
        while sample_time <= safe_end + 1e-6:
            cap.set(cv2.CAP_PROP_POS_MSEC, sample_time * 1000.0)
            ok, frame = cap.read()
            if not ok or frame is None:
                sample_time += scan_step
                continue
            signature = _frame_signature(frame)
            if previous_signature is not None:
                observations.append(
                    (round(sample_time, 3), _cut_score(previous_signature, signature))
                )
            previous_signature = signature
            sample_time += scan_step
    finally:
        cap.release()
    if not observations:
        return []
    threshold = _robust_cut_threshold(
        [score for _time_sec, score in observations],
        min_score,
    )
    candidates = [
        (time_sec, score)
        for time_sec, score in observations
        if score >= threshold
    ]
    if not candidates:
        return []
    selected: list[tuple[float, float]] = []
    for time_sec, score in sorted(candidates, key=lambda item: item[1], reverse=True):
        if any(abs(time_sec - existing_time) < min_gap_sec for existing_time, _ in selected):
            continue
        selected.append((time_sec, score))
    return sorted(round(time_sec, 3) for time_sec, _score in selected)


__all__ = [
    "adaptive_scene_sampling_enabled",
    "augment_times_near_scene_cuts",
    "detect_scene_cut_times",
]
