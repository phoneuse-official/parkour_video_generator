"""Deterministic admission for the standard top-panel Remix layout.

The supported source family places mostly-static source cards in the upper
part of a moving vertical template.  This detector admits only those cards;
it never treats the lower gameplay, dialogue captions, or characters as
source material.  Ambiguous sources still escalate to the provider review.
"""

from __future__ import annotations

import json
import math
import uuid
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from .remix_source_admissibility import normalize_source_admissibility


LOCAL_SOURCE_ADMISSION_VERSION = 1
SAMPLE_STEP_SEC = 0.5
TEMPORAL_RADIUS_SEC = 0.3
ANALYSIS_WIDTH = 360
TOP_LIMIT_RATIO = 0.43
# This template's large dialogue captions begin at roughly the first third of
# the frame.  Even when temporal morphology connects the caption background to
# a legitimate upper card, deterministic admission must stop before that band.
SAFE_PANEL_BOTTOM_RATIO = 0.29


def _sha256(path: Path) -> str:
    import hashlib

    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _frame_at(cap: cv2.VideoCapture, timestamp: float, width: int) -> np.ndarray | None:
    cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, timestamp) * 1000.0)
    ok, frame = cap.read()
    if not ok or frame is None or not frame.size:
        return None
    height = max(2, int(round(frame.shape[0] * width / frame.shape[1])))
    return cv2.resize(frame, (width, height), interpolation=cv2.INTER_AREA)


def _box_iou(left: tuple[int, int, int, int], right: tuple[int, int, int, int]) -> float:
    lx, ly, lw, lh = left
    rx, ry, rw, rh = right
    x0, y0 = max(lx, rx), max(ly, ry)
    x1, y1 = min(lx + lw, rx + rw), min(ly + lh, ry + rh)
    intersection = max(0, x1 - x0) * max(0, y1 - y0)
    union = lw * lh + rw * rh - intersection
    return intersection / union if union > 0 else 0.0


def _candidate_at(
    before: np.ndarray,
    current: np.ndarray,
    after: np.ndarray,
) -> dict[str, Any] | None:
    height, width = current.shape[:2]
    top_limit = max(16, int(round(height * TOP_LIMIT_RATIO)))
    gray = [cv2.cvtColor(frame[:top_limit], cv2.COLOR_BGR2GRAY) for frame in (before, current, after)]
    motion = np.maximum(
        cv2.absdiff(gray[0], gray[1]),
        cv2.absdiff(gray[1], gray[2]),
    )
    static = (motion <= 11).astype(np.uint8) * 255
    static = cv2.morphologyEx(
        static,
        cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)),
    )
    static = cv2.morphologyEx(
        static,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_RECT, (19, 13)),
        iterations=2,
    )
    static = cv2.dilate(
        static,
        cv2.getStructuringElement(cv2.MORPH_RECT, (9, 7)),
        iterations=1,
    )
    count, _labels, stats, _centroids = cv2.connectedComponentsWithStats(static)
    edge_map = cv2.Canny(gray[1], 60, 160)
    candidates: list[dict[str, Any]] = []
    for index in range(1, count):
        x, y, box_width, box_height, _area = [int(value) for value in stats[index]]
        area_ratio = box_width * box_height / float(width * height)
        if (
            box_width < width * 0.22
            or box_height < height * 0.065
            or area_ratio < 0.018
            or area_ratio > 0.38
            or y + box_height > height * TOP_LIMIT_RATIO + 2
        ):
            continue
        center_x = (x + box_width / 2.0) / width
        if not 0.18 <= center_x <= 0.82:
            continue
        # Dialogue captions are short horizontal glyph bands around the first
        # third of these reels. A useful source card has materially more height.
        if y >= height * 0.22 and box_height <= height * 0.105:
            continue
        raw_static = float((motion[y : y + box_height, x : x + box_width] <= 11).mean())
        edge_density = float((edge_map[y : y + box_height, x : x + box_width] > 0).mean())
        if raw_static < 0.42 or edge_density < 0.012:
            continue
        inside_motion = float(motion[y : y + box_height, x : x + box_width].mean())
        ring = np.ones(motion.shape, dtype=bool)
        ring[y : y + box_height, x : x + box_width] = False
        ring[int(height * TOP_LIMIT_RATIO) :] = False
        outside_motion = float(motion[ring].mean()) if ring.any() else 0.0

        pad_x = max(2, int(round(box_width * 0.018)))
        pad_y = max(2, int(round(box_height * 0.025)))
        x = max(0, x - pad_x)
        y = max(0, y - pad_y)
        box_width = min(width - x, box_width + 2 * pad_x)
        box_height = min(top_limit - y, box_height + 2 * pad_y)
        score = (
            area_ratio * 5.0
            + raw_static * 1.5
            + min(0.5, edge_density * 4.0)
            + max(0.0, outside_motion - inside_motion) * 0.03
            - abs(center_x - 0.5) * 0.8
        )
        candidates.append(
            {
                "box": (x, y, box_width, box_height),
                "score": score,
                "staticRatio": round(raw_static, 4),
                "edgeDensity": round(edge_density, 4),
                "insideMotion": round(inside_motion, 3),
                "outsideMotion": round(outside_motion, 3),
            }
        )
    return max(candidates, key=lambda item: float(item["score"]), default=None)


def _track_candidates(
    detections: list[dict[str, Any]],
    *,
    width: int,
    height: int,
    content_end_sec: float,
) -> list[dict[str, Any]]:
    tracks: list[list[dict[str, Any]]] = []
    for detection in detections:
        if not tracks:
            tracks.append([detection])
            continue
        previous = tracks[-1][-1]
        gap = float(detection["t"]) - float(previous["t"])
        left, right = previous["box"], detection["box"]
        center_distance = (
            abs((left[0] + left[2] / 2) - (right[0] + right[2] / 2)) / width
            + abs((left[1] + left[3] / 2) - (right[1] + right[3] / 2)) / height
        )
        if gap <= SAMPLE_STEP_SEC * 1.6 and (
            _box_iou(left, right) >= 0.25 or center_distance <= 0.12
        ):
            tracks[-1].append(detection)
        else:
            tracks.append([detection])

    segments: list[dict[str, Any]] = []
    for track in tracks:
        # Two half-second hits are too easy for a static Minecraft wall or one
        # dialogue-caption hold to impersonate a panel. Require three
        # consecutive observations before admitting any pixels.
        if len(track) < 3:
            continue
        start = max(0.0, float(track[0]["t"]) - SAMPLE_STEP_SEC / 2.0)
        end = min(content_end_sec, float(track[-1]["t"]) + SAMPLE_STEP_SEC / 2.0)
        if end - start < 0.75:
            continue
        xs = [row["box"][0] for row in track]
        ys = [row["box"][1] for row in track]
        rights = [row["box"][0] + row["box"][2] for row in track]
        bottoms = [row["box"][1] + row["box"][3] for row in track]
        # The temporal intersection is safer than a union: it cannot expand a
        # crop into the moving Minecraft/template layer when a detector jitters.
        x0, y0 = max(xs), max(ys)
        x1 = min(rights)
        y1 = min(min(bottoms), int(math.floor(height * SAFE_PANEL_BOTTOM_RATIO)))
        if x1 - x0 < width * 0.20 or y1 - y0 < height * 0.06:
            continue
        region = {
            "shape": "rect",
            "x": round(x0 / width, 6),
            "y": round(y0 / height, 6),
            "w": round((x1 - x0) / width, 6),
            "h": round((y1 - y0) / height, 6),
        }
        boundary = (
            "temporally stable upper source card; crop is the intersection of "
            f"{len(track)} consecutive half-second detections"
        )
        segments.append(
            {
                "start": round(start, 3),
                "end": round(end, 3),
                "content": "stable upper source-content card",
                "intrinsicContent": "all pixels inside the tracked card boundary are source content",
                "excludedTemplateLayers": [
                    "moving Minecraft background",
                    "dialogue subtitle band",
                    "Peter/Stewie character layer",
                ],
                "watermarkCheck": "no persistent overlay outside the tracked card boundary was admitted",
                "geometryConfidence": 86,
                "geometrySource": "deterministic_static_panel_v1",
                "regionsKeyframes": [
                    {
                        "t": round(start, 3),
                        "regionsNorm": [region],
                        "contentBoundaryEvidence": boundary,
                    },
                    {
                        "t": round(end - 0.001, 3),
                        "regionsNorm": [region],
                        "contentBoundaryEvidence": boundary,
                    },
                ],
                "detectorEvidence": {
                    "samples": len(track),
                    "meanStaticRatio": round(
                        sum(float(row["staticRatio"]) for row in track) / len(track),
                        4,
                    ),
                    "meanEdgeDensity": round(
                        sum(float(row["edgeDensity"]) for row in track) / len(track),
                        4,
                    ),
                },
            }
        )
    return segments


def detect_local_source_admission(
    *,
    source: Path,
    content_end_sec: float,
    proof_path: Path | None = None,
) -> dict[str, Any] | None:
    """Return a normalized exact-source report, or ``None`` when uncertain."""

    if not source.is_file() or content_end_sec <= 0.5:
        return None
    cap = cv2.VideoCapture(str(source))
    if not cap.isOpened():
        return None
    source_width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    source_height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    if source_width <= 0 or source_height <= source_width:
        cap.release()
        return None
    analysis_height = max(2, int(round(source_height * ANALYSIS_WIDTH / source_width)))
    detections: list[dict[str, Any]] = []
    timestamp = max(0.5, TEMPORAL_RADIUS_SEC)
    try:
        while timestamp <= content_end_sec - TEMPORAL_RADIUS_SEC:
            before = _frame_at(cap, timestamp - TEMPORAL_RADIUS_SEC, ANALYSIS_WIDTH)
            current = _frame_at(cap, timestamp, ANALYSIS_WIDTH)
            after = _frame_at(cap, timestamp + TEMPORAL_RADIUS_SEC, ANALYSIS_WIDTH)
            if before is not None and current is not None and after is not None:
                candidate = _candidate_at(before, current, after)
                if candidate is not None:
                    detections.append({"t": round(timestamp, 3), **candidate})
            timestamp += SAMPLE_STEP_SEC
    finally:
        cap.release()
    segments = _track_candidates(
        detections,
        width=ANALYSIS_WIDTH,
        height=analysis_height,
        content_end_sec=content_end_sec,
    )
    normalized = normalize_source_admissibility(
        {
            "admissible": bool(segments),
            "confidence": 86 if segments else 0,
            "cleanExtractableBrollSecEstimate": sum(
                float(item["end"]) - float(item["start"]) for item in segments
            ),
            "cleanSegments": segments,
            "blockingReasons": [],
            "summary": "Deterministic upper-card detector found stable source panels.",
        },
        content_duration_sec=content_end_sec,
    )
    if normalized.get("admissible") is not True:
        return None
    normalized.update(
        {
            "sourceSha256": _sha256(source),
            "sourceBytes": source.stat().st_size,
            "contentEndSec": round(content_end_sec, 3),
            "reviewMethod": "deterministic_static_panel_v1",
            "detectorVersion": LOCAL_SOURCE_ADMISSION_VERSION,
        }
    )
    proof = {
        "version": LOCAL_SOURCE_ADMISSION_VERSION,
        "source": str(source),
        "sourceSha256": normalized["sourceSha256"],
        "sourceBytes": normalized["sourceBytes"],
        "contentEndSec": normalized["contentEndSec"],
        "analysisWidth": ANALYSIS_WIDTH,
        "analysisHeight": analysis_height,
        "sampleStepSec": SAMPLE_STEP_SEC,
        "detections": detections,
        "segments": segments,
    }
    if proof_path is not None:
        proof_path.parent.mkdir(parents=True, exist_ok=True)
        staged = proof_path.with_name(f".{proof_path.name}.{uuid.uuid4().hex}.tmp")
        staged.write_text(json.dumps(proof, ensure_ascii=False, indent=2), encoding="utf-8")
        staged.replace(proof_path)
        normalized["detectorProof"] = str(proof_path)
    return normalized


__all__ = ["LOCAL_SOURCE_ADMISSION_VERSION", "detect_local_source_admission"]
