from __future__ import annotations

import math
import os
from dataclasses import dataclass

import cv2
import numpy as np


Rect = tuple[int, int, int, int]


@dataclass(frozen=True)
class RegionTrackRequest:
    key: str
    rect: Rect
    allow_refine: bool = True


@dataclass(frozen=True)
class RegionTrackResult:
    rect: Rect
    confidence: float
    applied: bool
    would_apply: bool
    edge_confidence: float
    flow_confidence: float
    reset: bool = False
    negative_clamped: bool = False
    candidate_rect: Rect | None = None


@dataclass
class _TrackState:
    rect: Rect
    planned_rect: Rect


def temporal_region_tracking_mode() -> str:
    # New tracking logic is intentionally observation-only until replay/canary
    # acceptance criteria are met. Operators can promote it without a deploy.
    value = os.getenv("PROVEN_TEMPORAL_REGION_TRACKING", "shadow").strip().lower()
    if value in {"0", "false", "no", "off"}:
        return "off"
    if value in {"shadow", "observe", "metrics"}:
        return "shadow"
    return "apply"


def temporal_region_tracking_enabled() -> bool:
    return temporal_region_tracking_mode() != "off"


def _env_float(name: str, default: float, minimum: float, maximum: float) -> float:
    try:
        value = float(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        value = default
    if not math.isfinite(value):
        value = default
    return max(minimum, min(maximum, value))


def rect_iou(left: Rect, right: Rect) -> float:
    lx, ly, lw, lh = left
    rx, ry, rw, rh = right
    ix0 = max(lx, rx)
    iy0 = max(ly, ry)
    ix1 = min(lx + lw, rx + rw)
    iy1 = min(ly + lh, ry + rh)
    intersection = max(0, ix1 - ix0) * max(0, iy1 - iy0)
    union = max(1, lw * lh + rw * rh - intersection)
    return intersection / float(union)


def _clamp_rect(rect: Rect, frame_width: int, frame_height: int) -> Rect:
    x, y, w, h = rect
    x = max(0, min(frame_width - 2, int(round(x))))
    y = max(0, min(frame_height - 2, int(round(y))))
    w = max(2, min(frame_width - x, int(round(w))))
    h = max(2, min(frame_height - y, int(round(h))))
    return x, y, w, h


def _scale_rect(
    rect: Rect,
    scale: float,
    frame_width: int,
    frame_height: int,
) -> Rect:
    x, y, w, h = rect
    return _clamp_rect(
        (
            int(round(x * scale)),
            int(round(y * scale)),
            int(round(w * scale)),
            int(round(h * scale)),
        ),
        frame_width,
        frame_height,
    )


def _line_score(values: np.ndarray, distance: int) -> tuple[float, float]:
    if values.size == 0:
        return 0.0, 0.0
    line = values.astype(np.float32).reshape(-1)
    strength = float(np.mean(np.clip(line, 0.0, 160.0)))
    continuity = float((line >= 28.0).mean())
    score = strength + 44.0 * continuity - 0.45 * float(distance)
    confidence = min(1.0, max(0.0, (score - 18.0) / 48.0))
    return score, confidence


def snap_rect_to_ui_edges(
    frame: np.ndarray,
    rect: Rect,
    *,
    max_inset_ratio: float = 0.08,
) -> tuple[Rect, float]:
    """Conservatively move rectangle edges inward onto strong UI boundaries."""

    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    gray = cv2.GaussianBlur(gray, (3, 3), 0)
    grad_x = cv2.convertScaleAbs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3))
    grad_y = cv2.convertScaleAbs(cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3))
    return _snap_rect_with_gradients(
        grad_x,
        grad_y,
        rect,
        max_inset_ratio=max_inset_ratio,
    )


def _snap_rect_with_gradients(
    grad_x: np.ndarray,
    grad_y: np.ndarray,
    rect: Rect,
    *,
    max_inset_ratio: float,
) -> tuple[Rect, float]:
    frame_height, frame_width = grad_x.shape[:2]
    x, y, w, h = _clamp_rect(rect, frame_width, frame_height)
    if w < 24 or h < 24:
        return (x, y, w, h), 0.0
    pad_y = max(2, min(h // 8, 18))
    pad_x = max(2, min(w // 8, 18))
    y0 = min(frame_height - 1, y + pad_y)
    y1 = max(y0 + 1, min(frame_height, y + h - pad_y))
    x0 = min(frame_width - 1, x + pad_x)
    x1 = max(x0 + 1, min(frame_width, x + w - pad_x))
    max_x_inset = max(1, min(int(round(w * max_inset_ratio)), 48))
    max_y_inset = max(1, min(int(round(h * max_inset_ratio)), 48))

    def choose_vertical(start: int, direction: int) -> tuple[int, float]:
        baseline_score, _ = _line_score(grad_x[y0:y1, start], 0)
        best_position = start
        best_score = baseline_score
        best_confidence = 0.0
        for distance in range(1, max_x_inset + 1):
            position = start + direction * distance
            if position <= 0 or position >= frame_width - 1:
                break
            score, confidence = _line_score(grad_x[y0:y1, position], distance)
            if score > best_score:
                best_position = position
                best_score = score
                best_confidence = confidence
        improvement = best_score - baseline_score
        if best_position == start or improvement < 5.0 or best_confidence < 0.48:
            return start, 0.0
        return best_position, best_confidence

    def choose_horizontal(start: int, direction: int) -> tuple[int, float]:
        baseline_score, _ = _line_score(grad_y[start, x0:x1], 0)
        best_position = start
        best_score = baseline_score
        best_confidence = 0.0
        for distance in range(1, max_y_inset + 1):
            position = start + direction * distance
            if position <= 0 or position >= frame_height - 1:
                break
            score, confidence = _line_score(grad_y[position, x0:x1], distance)
            if score > best_score:
                best_position = position
                best_score = score
                best_confidence = confidence
        improvement = best_score - baseline_score
        if best_position == start or improvement < 5.0 or best_confidence < 0.48:
            return start, 0.0
        return best_position, best_confidence

    left, left_confidence = choose_vertical(x, 1)
    right_seed = x + w - 1
    right, right_confidence = choose_vertical(right_seed, -1)
    top, top_confidence = choose_horizontal(y, 1)
    bottom_seed = y + h - 1
    bottom, bottom_confidence = choose_horizontal(bottom_seed, -1)

    min_width = max(16, int(round(w * 0.74)))
    min_height = max(16, int(round(h * 0.72)))
    if right - left + 1 < min_width:
        left, right = x, right_seed
        left_confidence = right_confidence = 0.0
    if bottom - top + 1 < min_height:
        top, bottom = y, bottom_seed
        top_confidence = bottom_confidence = 0.0
    confidences = [
        confidence
        for confidence in (
            left_confidence,
            right_confidence,
            top_confidence,
            bottom_confidence,
        )
        if confidence > 0.0
    ]
    if not confidences:
        return (x, y, w, h), 0.0
    changed_sides = len(confidences)
    confidence = float(np.mean(confidences)) * min(1.0, 0.55 + 0.15 * changed_sides)
    return (
        left,
        top,
        right - left + 1,
        bottom - top + 1,
    ), min(1.0, confidence)


def _estimate_flow_translation(
    previous_gray: np.ndarray,
    current_gray: np.ndarray,
    rect: Rect,
) -> tuple[float, float, float]:
    frame_height, frame_width = previous_gray.shape[:2]
    x, y, w, h = _clamp_rect(rect, frame_width, frame_height)
    inset_x = max(2, int(round(w * 0.05)))
    inset_y = max(2, int(round(h * 0.05)))
    mask = np.zeros_like(previous_gray)
    mask[
        min(frame_height, y + inset_y) : max(y + inset_y + 1, min(frame_height, y + h - inset_y)),
        min(frame_width, x + inset_x) : max(x + inset_x + 1, min(frame_width, x + w - inset_x)),
    ] = 255
    points = cv2.goodFeaturesToTrack(
        previous_gray,
        mask=mask,
        maxCorners=80,
        qualityLevel=0.012,
        minDistance=5,
        blockSize=5,
    )
    if points is None or len(points) < 8:
        return 0.0, 0.0, 0.0
    next_points, status, errors = cv2.calcOpticalFlowPyrLK(
        previous_gray,
        current_gray,
        points,
        None,
        winSize=(21, 21),
        maxLevel=3,
        criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 24, 0.01),
    )
    if next_points is None or status is None:
        return 0.0, 0.0, 0.0
    back_points, back_status, _ = cv2.calcOpticalFlowPyrLK(
        current_gray,
        previous_gray,
        next_points,
        None,
        winSize=(21, 21),
        maxLevel=3,
        criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 24, 0.01),
    )
    if back_points is None or back_status is None:
        return 0.0, 0.0, 0.0
    valid = status.reshape(-1).astype(bool) & back_status.reshape(-1).astype(bool)
    forward_backward = np.linalg.norm(
        points.reshape(-1, 2) - back_points.reshape(-1, 2),
        axis=1,
    )
    valid &= forward_backward <= 1.8
    if errors is not None:
        valid &= errors.reshape(-1) <= 24.0
    if int(valid.sum()) < 6:
        return 0.0, 0.0, 0.0
    deltas = (
        next_points.reshape(-1, 2)[valid]
        - points.reshape(-1, 2)[valid]
    )
    median_delta = np.median(deltas, axis=0)
    residuals = np.linalg.norm(deltas - median_delta, axis=1)
    stable = residuals <= max(1.5, float(np.median(residuals)) * 2.5)
    if int(stable.sum()) < 5:
        return 0.0, 0.0, 0.0
    median_delta = np.median(deltas[stable], axis=0)
    feature_score = min(1.0, float(stable.sum()) / 24.0)
    residual_score = max(0.0, 1.0 - float(np.median(residuals[stable])) / 4.0)
    confidence = feature_score * residual_score
    return float(median_delta[0]), float(median_delta[1]), confidence


def _frame_cut_score(previous_gray: np.ndarray, current_gray: np.ndarray) -> float:
    previous = cv2.resize(previous_gray, (64, 96), interpolation=cv2.INTER_AREA)
    current = cv2.resize(current_gray, (64, 96), interpolation=cv2.INTER_AREA)
    return float(np.mean(np.abs(previous.astype(np.float32) - current.astype(np.float32))))


def _blend_rect(primary: Rect, secondary: Rect, secondary_weight: float) -> Rect:
    weight = max(0.0, min(1.0, float(secondary_weight)))
    return tuple(
        int(round((1.0 - weight) * first + weight * second))
        for first, second in zip(primary, secondary)
    )  # type: ignore[return-value]


def _intersect_with_plan(candidate: Rect, planned: Rect) -> Rect:
    cx, cy, cw, ch = candidate
    px, py, pw, ph = planned
    left = max(cx, px)
    top = max(cy, py)
    right = min(cx + cw, px + pw)
    bottom = min(cy + ch, py + ph)
    if right - left < 2 or bottom - top < 2:
        return planned
    return left, top, right - left, bottom - top


def _negative_clamp(
    rect: Rect,
    negative_rects: list[Rect],
    *,
    min_area_ratio: float = 0.58,
) -> tuple[Rect, bool]:
    current = rect
    changed = False
    for negative in negative_rects:
        x, y, w, h = current
        nx, ny, nw, nh = negative
        overlap_x0 = max(x, nx)
        overlap_y0 = max(y, ny)
        overlap_x1 = min(x + w, nx + nw)
        overlap_y1 = min(y + h, ny + nh)
        if overlap_x1 <= overlap_x0 or overlap_y1 <= overlap_y0:
            continue
        original_area = max(1, w * h)
        candidates: list[Rect] = []
        pad = 2
        if ny > y:
            candidates.append((x, y, w, max(2, ny - pad - y)))
        if ny + nh < y + h:
            new_y = ny + nh + pad
            candidates.append((x, new_y, w, max(2, y + h - new_y)))
        if nx > x:
            candidates.append((x, y, max(2, nx - pad - x), h))
        if nx + nw < x + w:
            new_x = nx + nw + pad
            candidates.append((new_x, y, max(2, x + w - new_x), h))
        candidates = [
            candidate
            for candidate in candidates
            if candidate[2] * candidate[3] >= original_area * min_area_ratio
        ]
        if not candidates:
            continue
        current = max(candidates, key=lambda candidate: candidate[2] * candidate[3])
        changed = True
    return current, changed


class TemporalRegionTracker:
    def __init__(
        self,
        *,
        enabled: bool | None = None,
        mode: str | None = None,
        min_confidence: float | None = None,
        max_inset_ratio: float | None = None,
        analysis_max_dimension: int | None = None,
    ):
        if mode is not None:
            normalized_mode = str(mode).strip().lower()
            self.mode = normalized_mode if normalized_mode in {"off", "shadow", "apply"} else "off"
        elif enabled is not None:
            self.mode = "apply" if bool(enabled) else "off"
        else:
            self.mode = temporal_region_tracking_mode()
        self.enabled = self.mode != "off"
        self.apply_changes = self.mode == "apply"
        self.min_confidence = (
            _env_float(
                "PROVEN_TEMPORAL_REGION_MIN_CONFIDENCE",
                0.60,
                0.45,
                0.90,
            )
            if min_confidence is None
            else max(0.0, min(1.0, float(min_confidence)))
        )
        self.max_inset_ratio = (
            _env_float(
                "PROVEN_TEMPORAL_REGION_MAX_INSET_RATIO",
                0.08,
                0.02,
                0.14,
            )
            if max_inset_ratio is None
            else max(0.01, min(0.2, float(max_inset_ratio)))
        )
        self.analysis_max_dimension = (
            int(
                round(
                    _env_float(
                        "PROVEN_TEMPORAL_REGION_ANALYSIS_MAX_DIMENSION",
                        720.0,
                        360.0,
                        1280.0,
                    )
                )
            )
            if analysis_max_dimension is None
            else max(240, min(2160, int(analysis_max_dimension)))
        )
        self.previous_gray: np.ndarray | None = None
        self.states: dict[str, _TrackState] = {}

    def reset(self) -> None:
        self.previous_gray = None
        self.states.clear()

    def update(
        self,
        frame: np.ndarray,
        requests: list[RegionTrackRequest],
        *,
        negative_rects: list[Rect] | None = None,
    ) -> dict[str, RegionTrackResult]:
        source_height, source_width = frame.shape[:2]
        if not requests:
            self.reset()
            return {}
        if not self.enabled or not any(request.allow_refine for request in requests):
            results: dict[str, RegionTrackResult] = {}
            for request in requests:
                output_plan = _clamp_rect(
                    request.rect,
                    source_width,
                    source_height,
                )
                results[request.key] = RegionTrackResult(
                    output_plan,
                    1.0 if not request.allow_refine else 0.0,
                    False,
                    False,
                    0.0,
                    0.0,
                    False,
                    False,
                    output_plan,
                )
            self.reset()
            return results
        analysis_scale = min(
            1.0,
            self.analysis_max_dimension / float(max(source_width, source_height)),
        )
        if analysis_scale < 0.999:
            analysis_width = max(2, int(round(source_width * analysis_scale)))
            analysis_height = max(2, int(round(source_height * analysis_scale)))
            analysis_frame = cv2.resize(
                frame,
                (analysis_width, analysis_height),
                interpolation=cv2.INTER_AREA,
            )
        else:
            analysis_frame = frame
            analysis_height, analysis_width = source_height, source_width
        current_gray = cv2.cvtColor(analysis_frame, cv2.COLOR_BGR2GRAY)
        current_gray = cv2.GaussianBlur(current_gray, (3, 3), 0)
        grad_x: np.ndarray | None = None
        grad_y: np.ndarray | None = None
        if self.enabled and any(request.allow_refine for request in requests):
            grad_x = cv2.convertScaleAbs(
                cv2.Sobel(current_gray, cv2.CV_32F, 1, 0, ksize=3)
            )
            grad_y = cv2.convertScaleAbs(
                cv2.Sobel(current_gray, cv2.CV_32F, 0, 1, ksize=3)
            )
        analysis_negative_rects = [
            _scale_rect(
                _clamp_rect(rect, source_width, source_height),
                analysis_scale,
                analysis_width,
                analysis_height,
            )
            for rect in (negative_rects or [])
        ]
        cut_detected = bool(
            self.previous_gray is not None
            and (
                self.previous_gray.shape != current_gray.shape
                or _frame_cut_score(self.previous_gray, current_gray) >= 46.0
            )
        )
        if cut_detected:
            self.states.clear()
        active_keys = {request.key for request in requests}
        self.states = {
            key: state for key, state in self.states.items() if key in active_keys
        }
        results: dict[str, RegionTrackResult] = {}
        for request in requests:
            output_plan = _clamp_rect(request.rect, source_width, source_height)
            planned = _scale_rect(
                output_plan,
                analysis_scale,
                analysis_width,
                analysis_height,
            )
            state = self.states.get(request.key)
            reset = cut_detected
            if state is not None and rect_iou(state.planned_rect, planned) < 0.42:
                state = None
                reset = True
            if not request.allow_refine:
                results[request.key] = RegionTrackResult(
                    output_plan,
                    1.0 if not request.allow_refine else 0.0,
                    False,
                    False,
                    0.0,
                    0.0,
                    reset,
                    False,
                    output_plan,
                )
                self.states[request.key] = _TrackState(planned, planned)
                continue

            assert grad_x is not None and grad_y is not None
            edge_rect, edge_confidence = _snap_rect_with_gradients(
                grad_x,
                grad_y,
                planned,
                max_inset_ratio=self.max_inset_ratio,
            )
            flow_rect = planned
            flow_confidence = 0.0
            if state is not None and self.previous_gray is not None and not cut_detected:
                dx, dy, flow_confidence = _estimate_flow_translation(
                    self.previous_gray,
                    current_gray,
                    state.rect,
                )
                max_dx = max(4.0, analysis_width * 0.035)
                max_dy = max(4.0, analysis_height * 0.035)
                if abs(dx) <= max_dx and abs(dy) <= max_dy:
                    sx, sy, sw, sh = state.rect
                    flow_rect = _clamp_rect(
                        (
                            int(round(sx + dx)),
                            int(round(sy + dy)),
                            sw,
                            sh,
                        ),
                        analysis_width,
                        analysis_height,
                    )
                    if rect_iou(flow_rect, planned) < 0.55:
                        flow_confidence = 0.0
                        flow_rect = planned
                else:
                    flow_confidence = 0.0

            candidate = edge_rect if edge_confidence > 0.0 else planned
            if flow_confidence >= 0.45 and rect_iou(flow_rect, candidate) >= 0.58:
                candidate = _blend_rect(candidate, flow_rect, min(0.38, flow_confidence * 0.4))
            evidence_confidence = max(
                edge_confidence,
                min(edge_confidence, flow_confidence) + 0.18 * flow_confidence,
            )
            if state is not None and rect_iou(state.rect, planned) >= 0.60:
                candidate = _blend_rect(candidate, state.rect, 0.28)
            # Flow and smoothing may translate by a few pixels, but this layer
            # is only authorized to remove overhang, never to expand the plan.
            candidate = _intersect_with_plan(candidate, planned)
            candidate, negative_clamped = _negative_clamp(
                candidate,
                analysis_negative_rects,
            )
            if negative_clamped:
                evidence_confidence = max(evidence_confidence, 0.72)
            would_apply = (
                evidence_confidence >= self.min_confidence
                and rect_iou(candidate, planned) >= 0.52
                and candidate != planned
            )
            applied = would_apply and self.apply_changes
            candidate_output = _scale_rect(
                candidate,
                1.0 / analysis_scale,
                source_width,
                source_height,
            )
            output = candidate_output if applied else output_plan
            confidence = evidence_confidence if would_apply else min(evidence_confidence, 0.49)
            results[request.key] = RegionTrackResult(
                output,
                round(float(confidence), 4),
                applied,
                would_apply,
                round(float(edge_confidence), 4),
                round(float(flow_confidence), 4),
                reset,
                negative_clamped if would_apply else False,
                candidate_output,
            )
            tracked_state_rect = candidate if would_apply else planned
            self.states[request.key] = _TrackState(tracked_state_rect, planned)
        self.previous_gray = current_gray
        return results


__all__ = [
    "Rect",
    "RegionTrackRequest",
    "RegionTrackResult",
    "TemporalRegionTracker",
    "rect_iou",
    "snap_rect_to_ui_edges",
    "temporal_region_tracking_enabled",
    "temporal_region_tracking_mode",
]
