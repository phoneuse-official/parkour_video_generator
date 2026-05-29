from __future__ import annotations

import json
import subprocess
import uuid
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from .vectorengine_client import VectorEngineError, detect_material_regions, detect_source_box


class ReferenceContentExtractError(RuntimeError):
    pass


def _run(command: list[str]) -> None:
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0:
        raise ReferenceContentExtractError((completed.stderr or completed.stdout or "process failed").strip())


def _video_duration(path: Path) -> float:
    completed = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        capture_output=True,
        text=True,
    )
    try:
        return float((completed.stdout or "0").strip())
    except ValueError:
        return 0.0


def _mux_audio(source_video: Path, silent_video: Path, output_video: Path) -> None:
    _run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(silent_video),
            "-i",
            str(source_video),
            "-map",
            "0:v:0",
            "-map",
            "1:a:0?",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-shortest",
            str(output_video),
        ]
    )


def _clamp_unit(value: float) -> float:
    return max(0.0, min(1.0, float(value)))


def _clamp_bbox(region: dict[str, Any]) -> dict[str, float] | None:
    try:
        x = _clamp_unit(float(region["x"]))
        y = _clamp_unit(float(region["y"]))
        w = max(0.0, min(1.0 - x, float(region["w"])))
        h = max(0.0, min(1.0 - y, float(region["h"])))
    except Exception:
        return None
    if w <= 0.0 or h <= 0.0:
        return None
    return {"shape": "rect", "x": round(x, 6), "y": round(y, 6), "w": round(w, 6), "h": round(h, 6)}


def _clamp_circle(region: dict[str, Any]) -> dict[str, float] | None:
    try:
        cx = _clamp_unit(float(region["cx"]))
        cy = _clamp_unit(float(region["cy"]))
        max_r = max(0.0, min(cx, 1.0 - cx, cy, 1.0 - cy))
        r = max(0.0, min(max_r, float(region["r"])))
    except Exception:
        return None
    if r <= 0.0:
        return None
    return {"shape": "circle", "cx": round(cx, 6), "cy": round(cy, 6), "r": round(r, 6)}


def normalize_regions(payload: object) -> list[dict[str, Any]]:
    if payload is None:
        return []
    if isinstance(payload, dict):
        payload = [payload]
    if not isinstance(payload, list):
        return []
    normalized: list[dict[str, Any]] = []
    for item in payload:
        if not isinstance(item, dict):
            continue
        shape = str(item.get("shape") or "").strip().lower()
        if not shape and all(k in item for k in ("x", "y", "w", "h")):
            shape = "rect"
        if not shape and all(k in item for k in ("cx", "cy", "r")):
            shape = "circle"
        region = _clamp_circle(item) if shape == "circle" else _clamp_bbox(item)
        if region:
            normalized.append(region)
    return normalized


def _bbox_to_pixels(region: dict[str, Any], width: int, height: int) -> tuple[int, int, int, int]:
    x = int(round(float(region["x"]) * width))
    y = int(round(float(region["y"]) * height))
    w = int(round(float(region["w"]) * width))
    h = int(round(float(region["h"]) * height))
    x = max(0, min(width - 1, x))
    y = max(0, min(height - 1, y))
    w = max(1, min(width - x, w))
    h = max(1, min(height - y, h))
    return x, y, w, h


def _circle_to_pixels(region: dict[str, Any], width: int, height: int) -> tuple[int, int, int]:
    cx = int(round(float(region["cx"]) * width))
    cy = int(round(float(region["cy"]) * height))
    r = int(round(float(region["r"]) * min(width, height)))
    return cx, cy, max(1, r)


def _render_regions(mask: np.ndarray, regions: list[dict[str, Any]], width: int, height: int) -> None:
    for region in regions:
        if str(region.get("shape")) == "circle":
            cx, cy, radius = _circle_to_pixels(region, width, height)
            cv2.circle(mask, (cx, cy), radius, 255, -1)
        else:
            x, y, w, h = _bbox_to_pixels(region, width, height)
            cv2.rectangle(mask, (x, y), (x + w, y + h), 255, -1)


def _tighten_rect_region_to_signal(frame: np.ndarray, region: dict[str, Any]) -> dict[str, Any]:
    if frame is None or frame.size == 0:
        return region
    height, width = frame.shape[:2]
    x, y, w, h = _bbox_to_pixels(region, width, height)
    roi = frame[y : y + h, x : x + w]
    if roi.size == 0 or roi.shape[0] < 40 or roi.shape[1] < 40:
        return region
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
    row_diff = np.mean(np.abs(np.diff(gray.astype(np.float32), axis=0)), axis=1)
    col_diff = np.mean(np.abs(np.diff(gray.astype(np.float32), axis=1)), axis=0)
    row_brightness = np.mean(gray, axis=1)
    col_brightness = np.mean(gray, axis=0)

    def _top_cut() -> int:
        limit = max(8, int(len(row_diff) * 0.45))
        if limit <= 8:
            return 0
        focus = row_diff[:limit]
        threshold = float(focus.mean() + focus.std() * 1.1)
        candidates = [idx for idx, value in enumerate(focus) if value >= threshold]
        for idx in candidates:
            before = float(np.mean(row_brightness[: max(1, idx)])) if idx > 0 else float(row_brightness[0])
            after = float(np.mean(row_brightness[idx + 1 : min(len(row_brightness), idx + 18)]))
            if abs(after - before) >= 18.0:
                return max(0, idx)
        return 0

    def _bottom_cut() -> int:
        start = max(0, int(len(row_diff) * 0.45))
        focus = row_diff[start:]
        if len(focus) <= 8:
            return len(row_brightness)
        threshold = float(focus.mean() + focus.std() * 1.1)
        candidates = [start + idx for idx, value in enumerate(focus) if value >= threshold]
        for idx in reversed(candidates):
            before = float(np.mean(row_brightness[max(0, idx - 18) : idx]))
            after = float(np.mean(row_brightness[idx + 1 :])) if idx + 1 < len(row_brightness) else float(row_brightness[-1])
            if abs(after - before) >= 18.0:
                return min(len(row_brightness), idx + 1)
        return len(row_brightness)

    def _left_cut() -> int:
        limit = max(8, int(len(col_diff) * 0.30))
        if limit <= 8:
            return 0
        focus = col_diff[:limit]
        threshold = float(focus.mean() + focus.std() * 1.15)
        candidates = [idx for idx, value in enumerate(focus) if value >= threshold]
        for idx in candidates:
            before = float(np.mean(col_brightness[: max(1, idx)])) if idx > 0 else float(col_brightness[0])
            after = float(np.mean(col_brightness[idx + 1 : min(len(col_brightness), idx + 18)]))
            if abs(after - before) >= 14.0:
                return max(0, idx)
        return 0

    def _right_cut() -> int:
        start = max(0, int(len(col_diff) * 0.70))
        focus = col_diff[start:]
        if len(focus) <= 8:
            return len(col_brightness)
        threshold = float(focus.mean() + focus.std() * 1.15)
        candidates = [start + idx for idx, value in enumerate(focus) if value >= threshold]
        for idx in reversed(candidates):
            before = float(np.mean(col_brightness[max(0, idx - 18) : idx]))
            after = float(np.mean(col_brightness[idx + 1 :])) if idx + 1 < len(col_brightness) else float(col_brightness[-1])
            if abs(after - before) >= 14.0:
                return min(len(col_brightness), idx + 1)
        return len(col_brightness)

    top = _top_cut()
    bottom = _bottom_cut()
    left = _left_cut()
    right = _right_cut()
    if bottom - top < roi.shape[0] * 0.35 or right - left < roi.shape[1] * 0.35:
        return region
    new_region = _clamp_bbox(
        {
            "x": (x + left) / float(width),
            "y": (y + top) / float(height),
            "w": (right - left) / float(width),
            "h": (bottom - top) / float(height),
        }
    )
    return new_region or region


def _inset_rect_region(region: dict[str, Any], *, pad_x: float = 0.008, pad_top: float = 0.01, pad_bottom: float = 0.008) -> dict[str, Any]:
    if str(region.get("shape")) != "rect":
        return region
    x = float(region.get("x", 0.0))
    y = float(region.get("y", 0.0))
    w = float(region.get("w", 0.0))
    h = float(region.get("h", 0.0))
    inset_x = min(pad_x, max(0.0, w * 0.06))
    inset_top = min(pad_top, max(0.0, h * 0.08))
    inset_bottom = min(pad_bottom, max(0.0, h * 0.06))
    tightened = _clamp_bbox(
        {
            "x": x + inset_x,
            "y": y + inset_top,
            "w": max(0.0, w - inset_x * 2.0),
            "h": max(0.0, h - inset_top - inset_bottom),
        }
    )
    return tightened or region


def _interval_overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def _max_bottom_from_negative_profile(
    *,
    start: float,
    end: float,
    subtitle_tracks: list[dict[str, Any]] | None,
    character_tracks: list[dict[str, Any]] | None,
    default_bottom: float = 0.62,
    pad: float = 0.008,
) -> float:
    max_bottom = float(default_bottom)
    for track in subtitle_tracks or []:
        if _interval_overlap(start, end, float(track.get("start", 0.0)), float(track.get("end", 0.0))) <= 0.0:
            continue
        band = track.get("band_norm") or {}
        by0 = float(band.get("y", 1.0))
        max_bottom = min(max_bottom, by0 - pad)
    for track in character_tracks or []:
        if _interval_overlap(start, end, float(track.get("start", 0.0)), float(track.get("end", 0.0))) <= 0.0:
            continue
        for region in track.get("regions_norm") or []:
            if str(region.get("shape") or "") != "rect":
                continue
            cy0 = float(region.get("y", 1.0))
            max_bottom = min(max_bottom, cy0 - pad)
    return max(0.18, min(0.95, max_bottom))


def _local_detect_material_box(frame: np.ndarray, *, max_bottom_ratio: float) -> dict[str, Any] | None:
    if frame is None or frame.size == 0:
        return None
    h, w = frame.shape[:2]
    search_bottom = max(32, min(h, int(round(h * max_bottom_ratio))))
    roi = frame[:search_bottom, :]
    if roi.size == 0:
        return None
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blur, 60, 160)
    edges = cv2.dilate(edges, np.ones((5, 5), dtype=np.uint8), iterations=2)
    contours, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    best_score = -1.0
    best_box: tuple[int, int, int, int] | None = None
    for contour in contours:
        x, y, bw, bh = cv2.boundingRect(contour)
        area = float(bw * bh) / float(max(1, w * h))
        if area < 0.05 or area > 0.72:
            continue
        if y > h * 0.36:
            continue
        bottom = y + bh
        if bottom > search_bottom:
            continue
        aspect = float(bw) / float(max(1, bh))
        if aspect < 0.6 or aspect > 8.0:
            continue
        center_x = x + bw / 2.0
        center_bias = 1.0 - min(1.0, abs(center_x - w / 2.0) / float(w / 2.0))
        width_ratio = float(bw) / float(w)
        height_ratio = float(bh) / float(h)
        rectness = cv2.contourArea(contour) / float(max(1.0, bw * bh))
        roi_box = roi[y : y + bh, x : x + bw]
        if roi_box.size == 0:
            continue
        roi_gray = cv2.cvtColor(roi_box, cv2.COLOR_BGR2GRAY)
        gx = cv2.Sobel(roi_gray, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(roi_gray, cv2.CV_32F, 0, 1, ksize=3)
        mag = cv2.magnitude(gx, gy)
        strong = mag > 40.0
        hv_ratio = 0.0
        if np.count_nonzero(strong):
            axis_aligned = (np.abs(gx) > (np.abs(gy) * 1.6)) | (np.abs(gy) > (np.abs(gx) * 1.6))
            hv_ratio = float(np.count_nonzero(axis_aligned & strong)) / float(np.count_nonzero(strong))
        bright_ratio = float(np.count_nonzero(roi_gray > 180)) / float(roi_gray.size or 1)
        dark_ratio = float(np.count_nonzero(roi_gray < 60)) / float(roi_gray.size or 1)
        # Reject gameplay-like rocky regions that have weak UI characteristics.
        if bright_ratio < 0.08 and hv_ratio < 0.58 and dark_ratio > 0.18:
            continue
        score = area * 260.0 + center_bias * 28.0 + width_ratio * 20.0 + height_ratio * 12.0 + rectness * 8.0 + hv_ratio * 24.0 + bright_ratio * 18.0
        if score > best_score:
            best_score = score
            best_box = (x, y, bw, bh)
    if best_box is None:
        return None
    x, y, bw, bh = best_box
    return _clamp_bbox(
        {
            "x": x / float(w),
            "y": y / float(h),
            "w": bw / float(w),
            "h": bh / float(h),
        }
    )


def _row_primary_rect(row: dict[str, Any]) -> dict[str, Any] | None:
    regions = list(row.get("regions_norm") or [])
    rects = [region for region in regions if str(region.get("shape") or "") == "rect"]
    if not rects:
        return None
    left = min(float(region.get("x", 0.0)) for region in rects)
    top = min(float(region.get("y", 0.0)) for region in rects)
    right = max(float(region.get("x", 0.0)) + float(region.get("w", 0.0)) for region in rects)
    bottom = max(float(region.get("y", 0.0)) + float(region.get("h", 0.0)) for region in rects)
    return _clamp_bbox({"x": left, "y": top, "w": right - left, "h": bottom - top})


def _reason_is_suspiciously_generic(row: dict[str, Any]) -> bool:
    text = str(row.get("reason") or "").strip().lower()
    if not text:
        return True
    generic = {
        "short",
        "source material panel",
        "source panel",
        "source material is visible",
        "local-contour-fallback",
        "source-box-detected",
    }
    return text in generic or len(text) <= 24


def _conservative_prune_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if len(rows) < 3:
        return [dict(row) for row in rows]
    pruned = [dict(row) for row in rows]
    for index in range(1, len(rows) - 1):
        left = rows[index - 1]
        current = rows[index]
        right = rows[index + 1]
        if str(current.get("action") or "") != "keep_regions":
            continue
        left_action = str(left.get("action") or "full_green")
        right_action = str(right.get("action") or "full_green")
        if left_action != "full_green" and right_action != "full_green":
            continue
        rect = _row_primary_rect(current)
        if rect is None:
            continue
        width = float(rect.get("w", 0.0))
        height = float(rect.get("h", 0.0))
        isolated = left_action == "full_green" and right_action == "full_green"
        weak_transition_keep = _reason_is_suspiciously_generic(current) and (
            isolated or left_action == "full_green" or right_action == "full_green"
        )
        transition_large_keep = width >= 0.8 and height >= 0.34 and (isolated or _reason_is_suspiciously_generic(current))
        if not (weak_transition_keep or transition_large_keep):
            continue
        replacement = dict(pruned[index])
        replacement["action"] = "full_green"
        replacement["regions_norm"] = []
        replacement["reason"] = f"{str(replacement.get('reason') or '').strip()} conservative-full-green".strip()
        pruned[index] = replacement
    return pruned


def _interpolate_bbox(left: dict[str, Any], right: dict[str, Any], ratio: float) -> dict[str, Any]:
    return {
        "shape": "rect",
        "x": round(float(left["x"]) + (float(right["x"]) - float(left["x"])) * ratio, 6),
        "y": round(float(left["y"]) + (float(right["y"]) - float(left["y"])) * ratio, 6),
        "w": round(float(left["w"]) + (float(right["w"]) - float(left["w"])) * ratio, 6),
        "h": round(float(left["h"]) + (float(right["h"]) - float(left["h"])) * ratio, 6),
    }


def _interpolate_circle(left: dict[str, Any], right: dict[str, Any], ratio: float) -> dict[str, Any]:
    return {
        "shape": "circle",
        "cx": round(float(left["cx"]) + (float(right["cx"]) - float(left["cx"])) * ratio, 6),
        "cy": round(float(left["cy"]) + (float(right["cy"]) - float(left["cy"])) * ratio, 6),
        "r": round(float(left["r"]) + (float(right["r"]) - float(left["r"])) * ratio, 6),
    }


def _should_interpolate(left_regions: list[dict[str, Any]], right_regions: list[dict[str, Any]]) -> bool:
    if len(left_regions) != len(right_regions):
        return False
    for left, right in zip(left_regions, right_regions):
        if str(left.get("shape")) != str(right.get("shape")):
            return False
    return True


def _interpolate_regions(left_regions: list[dict[str, Any]], right_regions: list[dict[str, Any]], ratio: float) -> list[dict[str, Any]]:
    output: list[dict[str, Any]] = []
    for left, right in zip(left_regions, right_regions):
        if str(left.get("shape")) == "circle":
            output.append(_interpolate_circle(left, right, ratio))
        else:
            output.append(_interpolate_bbox(left, right, ratio))
    return output


def resolve_action_at(rows: list[dict[str, Any]], t: float) -> tuple[str, list[dict[str, Any]]]:
    if not rows:
        return "full_green", []
    if len(rows) == 1:
        row = rows[0]
        return str(row["action"]), list(row.get("regions_norm") or [])
    if t <= float(rows[0]["time_sec"]):
        row = rows[0]
        return str(row["action"]), list(row.get("regions_norm") or [])
    if t >= float(rows[-1]["time_sec"]):
        row = rows[-1]
        return str(row["action"]), list(row.get("regions_norm") or [])
    for index in range(len(rows) - 1):
        left = rows[index]
        right = rows[index + 1]
        t0 = float(left["time_sec"])
        t1 = float(right["time_sec"])
        if not (t0 <= t <= t1):
            continue
        left_action = str(left["action"])
        right_action = str(right["action"])
        left_regions = list(left.get("regions_norm") or [])
        right_regions = list(right.get("regions_norm") or [])
        if left_action == "keep_regions" and right_action == "keep_regions" and left_regions and right_regions:
            if _should_interpolate(left_regions, right_regions):
                ratio = 0.0 if t1 == t0 else (t - t0) / (t1 - t0)
                return "keep_regions", _interpolate_regions(left_regions, right_regions, ratio)
            return ("keep_regions", left_regions) if t < t1 else ("keep_regions", right_regions)
        return (left_action, left_regions if left_action == "keep_regions" else []) if t < t1 else (
            right_action,
            right_regions if right_action == "keep_regions" else [],
        )
    row = rows[-1]
    return str(row["action"]), list(row.get("regions_norm") or [])


def sample_reference_material_rows(
    *,
    video_path: Path,
    start: float,
    end: float,
    sample_times: list[float],
    work_dir: Path,
    subtitle_tracks: list[dict[str, Any]] | None = None,
    character_tracks: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise ReferenceContentExtractError(f"Unable to open video: {video_path}")
    rows: list[dict[str, Any]] = []
    frame_paths: list[Path] = []
    for index, t in enumerate(sample_times):
        cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, t) * 1000.0)
        ok, frame = cap.read()
        if not ok or frame is None:
            continue
        frame_path = work_dir / f"sample_{index:02d}_{t:05.2f}.jpg"
        cv2.imwrite(str(frame_path), frame)
        frame_paths.append(frame_path)
    cap.release()
    for index, frame_path in enumerate(frame_paths):
        max_bottom_ratio = _max_bottom_from_negative_profile(
            start=start + float(sample_times[index]),
            end=min(end, start + float(sample_times[index]) + 0.9),
            subtitle_tracks=subtitle_tracks,
            character_tracks=character_tracks,
            default_bottom=0.62,
        )
        frame = cv2.imread(str(frame_path))
        local_box = _local_detect_material_box(frame, max_bottom_ratio=max_bottom_ratio) if frame is not None else None
        if local_box:
            payload = {
                "time_sec": sample_times[index],
                "action": "keep_regions",
                "confidence": 55.0,
                "regions_norm": [{"shape": "rect", **local_box}],
                "reason": "local-contour-fallback",
            }
        else:
            try:
                payload = detect_material_regions(
                    image_paths=[frame_path],
                    target_time=sample_times[index],
                    clip_start=start,
                    clip_end=end,
                    timeout=2,
                )
            except VectorEngineError:
                try:
                    source_box = detect_source_box(frame_path, timeout=2)
                except VectorEngineError:
                    source_box = {
                        "hasSourceBox": False,
                        "bbox": None,
                        "confidence": 0.0,
                        "reason": "all-detectors-timeout",
                    }
                bbox = source_box.get("bbox") if bool(source_box.get("hasSourceBox")) else None
                payload = {
                    "time_sec": sample_times[index],
                    "action": "keep_regions" if bbox else "full_green",
                    "confidence": float(source_box.get("confidence") or 0.0) * 100.0,
                    "regions_norm": [{"shape": "rect", **bbox}] if bbox else [],
                    "reason": str(source_box.get("reason") or ""),
                }
        action = str(payload.get("action") or "full_green").strip().lower()
        if action != "keep_regions":
            rows.append(
                {
                    "time_sec": round(float(sample_times[index]), 3),
                    "action": "full_green",
                    "confidence": float(payload.get("confidence") or 0.0),
                    "regions_norm": [],
                    "reason": str(payload.get("reason") or ""),
                }
            )
            continue
        regions = normalize_regions(payload.get("regions_norm"))
        if len(regions) == 1 and str(regions[0].get("shape")) == "rect":
            frame = cv2.imread(str(frame_path))
            if frame is not None:
                tightened = _tighten_rect_region_to_signal(frame, regions[0])
                clamped = dict(tightened)
                bottom = float(clamped["y"]) + float(clamped["h"])
                if bottom > max_bottom_ratio:
                    clamped = _clamp_bbox(
                        {
                            "x": float(clamped["x"]),
                            "y": float(clamped["y"]),
                            "w": float(clamped["w"]),
                            "h": max(0.02, max_bottom_ratio - float(clamped["y"])),
                        }
                    ) or tightened
                regions = [_inset_rect_region(clamped)]
        rows.append(
            {
                "time_sec": round(float(sample_times[index]), 3),
                "action": "keep_regions",
                "confidence": float(payload.get("confidence") or 0.0),
                "regions_norm": regions,
                "reason": str(payload.get("reason") or ""),
            }
        )
    local_keep_rows = [
        row
        for row in rows
        if str(row.get("action") or "") == "keep_regions" and str(row.get("reason") or "") == "local-contour-fallback"
    ]
    if local_keep_rows and len(local_keep_rows) == 1:
        for row in rows:
            row["action"] = "full_green"
            row["regions_norm"] = []
            if str(row.get("reason") or "") == "local-contour-fallback":
                row["reason"] = "single-local-fallback-rejected"
    return _conservative_prune_rows(rows)


def apply_region_rows_to_video(
    *,
    source_video: Path,
    rows: list[dict[str, Any]],
    output_video: Path,
) -> None:
    cap = cv2.VideoCapture(str(source_video))
    if not cap.isOpened():
        raise ReferenceContentExtractError(f"Unable to open source video: {source_video}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    green_frame = np.full((height, width, 3), (0, 255, 0), dtype=np.uint8)
    silent_video = output_video.with_suffix(".silent.mp4")
    writer = cv2.VideoWriter(str(silent_video), cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
    if not writer.isOpened():
        cap.release()
        raise ReferenceContentExtractError("Unable to create output writer.")
    frame_index = 0
    while True:
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        t = frame_index / fps
        action, regions = resolve_action_at(rows, t)
        out = green_frame.copy()
        if action == "keep_regions" and regions:
            mask = np.zeros((height, width), dtype=np.uint8)
            _render_regions(mask, regions, width, height)
            mask_3 = cv2.merge([mask, mask, mask])
            out = np.where(mask_3 > 0, frame, out)
        writer.write(out)
        frame_index += 1
    writer.release()
    cap.release()
    _mux_audio(source_video, silent_video, output_video)
    if silent_video.exists():
        silent_video.unlink()


def extract_content_layer_sample(
    *,
    video_path: Path,
    start: float,
    end: float,
    output_video: Path,
    work_dir: Path,
    subtitle_tracks: list[dict[str, Any]] | None = None,
    character_tracks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    work_dir.mkdir(parents=True, exist_ok=True)
    for stale in work_dir.glob("sample_*.jpg"):
        try:
            stale.unlink()
        except OSError:
            pass
    clip_start = max(0.0, float(start))
    clip_end = max(clip_start + 0.45, float(end))
    clip_duration = max(0.45, clip_end - clip_start)
    token = uuid.uuid4().hex[:8]
    scene_source = work_dir / f"scene_source_{token}.mp4"
    _run(
        [
            "ffmpeg",
            "-y",
            "-ss",
            f"{clip_start:.3f}",
            "-t",
            f"{clip_duration:.3f}",
            "-i",
            str(video_path),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-c:a",
            "aac",
            str(scene_source),
        ]
    )
    sample_count = 5 if clip_duration >= 1.4 else 4
    sample_times = [
        round(value, 3)
        for value in np.linspace(0.0, max(0.01, clip_duration - 0.02), sample_count, endpoint=True).tolist()
    ]
    rows = sample_reference_material_rows(
        video_path=scene_source,
        start=0.0,
        end=clip_duration,
        sample_times=sample_times,
        work_dir=work_dir,
        subtitle_tracks=subtitle_tracks,
        character_tracks=character_tracks,
    )
    apply_region_rows_to_video(source_video=scene_source, rows=rows, output_video=output_video)
    return {
        "video": str(output_video),
        "rows": rows,
        "clipStart": clip_start,
        "clipDuration": clip_duration,
    }
