"""Green-screen contamination gate for the remix case video.

The proven pipeline emits a "case" video: kept source panels pasted onto pure
green (0,255,0); compose then replaces green with the gameplay background.
Operator-reported failure classes this detects deterministically:

1. LEAK — non-green content where the plan expects green (outside the kept
   rects, or anywhere during a full_green row). Catches render-level leaks:
   whole source frames left un-greened, smear between keyframed windows,
   template layers hanging outside the planned rect.
2. SUBTITLE BAND — a kept rect that reaches into the source's burned-caption
   zone (bottom of the frame) while that zone shows caption-like bright text.
   Catches the "source's own subtitles ride into the panel" nesting failure.
3. GIANT KEEP (advisory) — sustained keep coverage over most of the frame,
   i.e. "the whole source background became a panel".
4. CAPTION KEEP (rect removal) — a SMALL, SHORT-LIVED keep rect whose content
   is text-like: the planner kept the source's floating word-captions
   ("START", "WINGET.") as if they were panels. Mid-frame, so the band check
   never sees them (operator screenshots 2026-07-06). Long-lived small keeps
   (icons, brand pills) are exempt via the lifetime filter.
5. GIANT MOTION (rect removal) — a giant keep whose content MOVES between
   samples: full-bleed source gameplay carried as a panel. Static fullscreen
   slides stay legitimate.

Detection runs on the case video against its plan; enforcement happens at the
plan level. Classes 1-2 feed the dense-audit span repairer (time windows →
full_green). Classes 4-5 are surgical RECT removals (the span pipe would
green legitimate panels sharing the window) — see
apply_green_qa_rect_removals_to_plan in pipeline.py.

CLI (scanner):
    python -m app.green_screen_qa <case_video> <plan.json> [--samples 80]
"""

from __future__ import annotations

import json
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import cv2
import numpy as np

# Pure green as written by the case renderers (vendor GREEN = (0, 255, 0)).
# Compression wobbles values by a few counts; measured median on a real
# full_green frame is (0, 254, 0) BGR.
GREEN_BGR = np.array([0, 255, 0], dtype=np.int16)
GREEN_TOLERANCE = 48  # per-channel L1 slack for codec noise / edge feather

# A frame is contaminated when non-green-outside-allowed exceeds this share.
LEAK_FRAME_RATIO = 0.010
# Consecutive contaminated samples (>= this many) become an enforced span.
LEAK_MIN_CONSECUTIVE = 2
# Rect margin (fraction of frame dim) tolerated around planned rects —
# pastes are hard-edged but plans/rects get keyframe-interpolated.
RECT_MARGIN = 0.015

# Source burned-caption zone: bottom band of the source frame.
SUBTITLE_BAND_TOP = 0.80
# Kept rect must dip below this to be suspected of carrying captions.
SUBTITLE_RECT_BOTTOM = 0.82
# Bright-text density inside the band that reads as caption content.
SUBTITLE_TEXT_DENSITY = 0.045
# Conservative whole-panel scan for large centered subtitles above the bottom
# band. UI text is protected by requiring several glyph-like components in
# one horizontally centered strip across consecutive samples.
MIDDLE_SUBTITLE_TOP = 0.12
MIDDLE_SUBTITLE_BOTTOM = 0.80
MIDDLE_SUBTITLE_TEXT_DENSITY = 0.012
MIDDLE_SUBTITLE_EDGE_DENSITY = 0.035
MIDDLE_SUBTITLE_MIN_COMPONENTS = 3

GIANT_KEEP_AREA = 0.62
GIANT_MIN_CONSECUTIVE = 3

# Caption keeps: floating word-caption rects the planner mistook for panels.
CAPTION_KEEP_MAX_AREA = 0.10
# Word captions turn over every 1-3s; panels get >=3.5s comfort holds, and
# persistent icon/logo keeps (cluely toolbar circles) live for whole sections.
CAPTION_KEEP_MAX_LIFETIME_SEC = 3.6
# Edge (stroke) density inside the rect — text is edge-dense.
CAPTION_EDGE_DENSITY_MIN = 0.06
# Bright-glyph (or gold-glyph) pixel share inside the rect.
CAPTION_BRIGHT_RATIO_MIN = 0.015
# Rect tracks match across plan rows at this IoU.
CAPTION_TRACK_IOU = 0.4

# Giant keeps whose content moves = source gameplay riding as a panel.
# Mean |gray diff| (0-255) between consecutive giant samples; static slides
# measure ~0-3 even with codec noise, gameplay measures 20+ at ~1s spacing.
GIANT_MOTION_MEAN = 9.0
GIANT_MOTION_MIN_CONSECUTIVE = 2


@dataclass
class GreenQaReport:
    ok: bool
    note: str
    leak_spans: list[dict[str, float]] = field(default_factory=list)
    subtitle_spans: list[dict[str, Any]] = field(default_factory=list)
    middle_subtitle_spans: list[dict[str, Any]] = field(default_factory=list)
    giant_keep_spans: list[dict[str, float]] = field(default_factory=list)
    caption_keep_rects: list[dict[str, Any]] = field(default_factory=list)
    giant_motion_spans: list[dict[str, float]] = field(default_factory=list)
    samples: list[dict[str, Any]] = field(default_factory=list)

    def payload(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "note": self.note,
            "leak_spans": self.leak_spans,
            "subtitle_spans": self.subtitle_spans,
            "middle_subtitle_spans": self.middle_subtitle_spans,
            "giant_keep_spans": self.giant_keep_spans,
            "caption_keep_rects": self.caption_keep_rects,
            "giant_motion_spans": self.giant_motion_spans,
            "sample_count": len(self.samples),
        }


def _plan_rows(plan: dict[str, Any]) -> list[dict[str, Any]]:
    rows = plan.get("frames") or plan.get("segments") or []
    usable = []
    for row in rows:
        t = row.get("time_sec", row.get("start_sec"))
        if t is None:
            continue
        usable.append(row)
    usable.sort(key=lambda r: float(r.get("time_sec", r.get("start_sec", 0.0))))
    return usable


# The compositor smooths full_green gaps up to this long between two keeps
# (vendor SHORT_FULL_GREEN_GAP_MAX_SEC) by carrying interpolated rects across
# them, so content there is legitimate — mirror that or we false-positive.
SHORT_GAP_SMOOTHED_SEC = 0.65


def _row_time(row: dict[str, Any]) -> float:
    return float(row.get("time_sec", row.get("start_sec", 0.0)))


def _rects_of(row: dict[str, Any] | None) -> list[tuple[float, float, float, float]]:
    if not row or str(row.get("action") or "full_green") != "keep_regions":
        return []
    rects = []
    for region in row.get("regions_norm") or []:
        try:
            shape = str(region.get("shape") or "rect").lower()
            if shape == "circle" and {"cx", "cy", "r"} <= set(region):
                # Mirror the compositor: circles rasterize with radius
                # normalized against min(frame dims); bounding box in
                # normalized coords is cx±r / cy±r (compose lines 192-199).
                cx, cy = float(region["cx"]), float(region["cy"])
                r = max(0.0, float(region["r"]))
                x, y, w, h = cx - r, cy - r, r * 2.0, r * 2.0
            else:
                x, y = float(region.get("x", 0)), float(region.get("y", 0))
                w, h = float(region.get("w", 0)), float(region.get("h", 0))
        except (TypeError, ValueError):
            continue
        if w > 0 and h > 0:
            rects.append((x, y, w, h))
    return rects


def _rects_at(rows: list[dict[str, Any]], t: float) -> list[tuple[float, float, float, float]]:
    """Allowed rects at time t, matching the renderer's behavior: rects
    interpolate between keyframed rows, and short full_green gaps between two
    keeps are smoothed over (content legitimately persists there). Union of
    the surrounding keeps' rects is a safe over-approximation of both."""
    if not rows:
        return []
    prev = None
    nxt = None
    for row in rows:
        if _row_time(row) <= t + 1e-6:
            prev = row
        else:
            nxt = row
            break
    rects: list[tuple[float, float, float, float]] = []
    rects.extend(_rects_of(prev))
    if prev is not None and str(prev.get("action") or "") != "keep_regions":
        # Inside a full_green row: tolerate the compositor's short-gap
        # smoothing by allowing the neighboring keeps' rects when the gap
        # around t is short.
        prev_keep = None
        for row in rows:
            if _row_time(row) > t:
                break
            if str(row.get("action") or "") == "keep_regions":
                prev_keep = row
        if nxt is not None and str(nxt.get("action") or "") == "keep_regions":
            gap_start = _row_time(prev)
            gap_end = _row_time(nxt)
            if gap_end - gap_start <= SHORT_GAP_SMOOTHED_SEC:
                rects.extend(_rects_of(prev_keep))
                rects.extend(_rects_of(nxt))
    elif nxt is not None and str(nxt.get("action") or "") == "keep_regions":
        # Between two keep keyframes rect positions interpolate — allow the
        # next row's rects too (union over-approximates the interpolation).
        rects.extend(_rects_of(nxt))
    return rects


def _allowed_mask(shape: tuple[int, int], rects: list[tuple[float, float, float, float]]) -> np.ndarray:
    height, width = shape
    mask = np.zeros((height, width), dtype=bool)
    mx, my = int(width * RECT_MARGIN), int(height * RECT_MARGIN)
    for x, y, w, h in rects:
        x0 = max(0, int(x * width) - mx)
        y0 = max(0, int(y * height) - my)
        x1 = min(width, int((x + w) * width) + mx)
        y1 = min(height, int((y + h) * height) + my)
        mask[y0:y1, x0:x1] = True
    return mask


def _nongreen_mask(frame: np.ndarray) -> np.ndarray:
    delta = np.abs(frame.astype(np.int16) - GREEN_BGR[None, None, :]).sum(axis=2)
    return delta > GREEN_TOLERANCE * 3


def _caption_like_density(frame: np.ndarray, rect: tuple[float, float, float, float]) -> float:
    """Bright, high-contrast pixel density inside the rect's slice of the
    source caption band — burned captions are large white/yellow glyphs."""
    height, width = frame.shape[:2]
    x, y, w, h = rect
    band_top = max(int(SUBTITLE_BAND_TOP * height), int(y * height))
    y1 = min(height, int((y + h) * height))
    x0, x1 = max(0, int(x * width)), min(width, int((x + w) * width))
    if y1 - band_top < 8 or x1 - x0 < 8:
        return 0.0
    band = frame[band_top:y1, x0:x1]
    gray = cv2.cvtColor(band, cv2.COLOR_BGR2GRAY)
    bright = gray > 215
    if not bright.any():
        return 0.0
    # Glyphs are compact strokes: erode single-pixel noise away first.
    cleaned = cv2.erode(bright.astype(np.uint8), np.ones((2, 2), np.uint8))
    return float(cleaned.mean())


def _middle_caption_like_density(
    frame: np.ndarray,
    rect: tuple[float, float, float, float],
) -> float:
    """Detect a large horizontal subtitle row outside the legacy bottom band."""

    height, width = frame.shape[:2]
    x, y, w, h = rect
    x0 = max(0, int(x * width))
    x1 = min(width, int((x + w) * width))
    y0 = max(int(MIDDLE_SUBTITLE_TOP * height), int(y * height))
    y1 = min(int(MIDDLE_SUBTITLE_BOTTOM * height), int((y + h) * height))
    if x1 - x0 < 40 or y1 - y0 < 20:
        return 0.0
    patch = frame[y0:y1, x0:x1]
    gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
    white = gray >= 210
    yellow = (
        (hsv[:, :, 0] >= 15)
        & (hsv[:, :, 0] <= 40)
        & (hsv[:, :, 1] >= 80)
        & (hsv[:, :, 2] >= 180)
    )
    glyphs = (white | yellow).astype(np.uint8)
    band_height = max(12, min(glyphs.shape[0], int(round(height * 0.09))))
    band_step = max(4, band_height // 3)
    best_density = 0.0
    for top in range(0, max(1, glyphs.shape[0] - band_height + 1), band_step):
        band = glyphs[top : top + band_height]
        if band.shape[0] < 8:
            continue
        count, labels, stats, _centroids = cv2.connectedComponentsWithStats(
            band,
            connectivity=8,
        )
        accepted_labels: list[int] = []
        for label in range(1, count):
            component_x, _component_y, component_w, component_h, area = stats[label]
            if (
                area >= 8
                and component_w >= 3
                and component_h >= 3
                and component_w <= int(band.shape[1] * 0.30)
                and component_h <= int(band.shape[0] * 0.90)
            ):
                accepted_labels.append(label)
        if len(accepted_labels) < MIDDLE_SUBTITLE_MIN_COMPONENTS:
            continue
        accepted = np.isin(labels, accepted_labels)
        ys, xs = np.where(accepted)
        if xs.size == 0:
            continue
        horizontal_coverage = (int(xs.max()) - int(xs.min()) + 1) / max(
            1, band.shape[1]
        )
        center = (float(xs.min()) + float(xs.max())) / (2.0 * band.shape[1])
        density = float(accepted.mean())
        edges = cv2.Canny(
            gray[top : top + band_height],
            80,
            180,
        )
        edge_density = float((edges > 0).mean())
        if (
            horizontal_coverage >= 0.16
            and 0.20 <= center <= 0.80
            and density >= MIDDLE_SUBTITLE_TEXT_DENSITY
            and edge_density >= MIDDLE_SUBTITLE_EDGE_DENSITY
        ):
            best_density = max(best_density, density)
    return best_density


def _rect_iou(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ax0, ay0, ax1, ay1 = a[0], a[1], a[0] + a[2], a[1] + a[3]
    bx0, by0, bx1, by1 = b[0], b[1], b[0] + b[2], b[1] + b[3]
    ix = max(0.0, min(ax1, bx1) - max(ax0, bx0))
    iy = max(0.0, min(ay1, by1) - max(ay0, by0))
    inter = ix * iy
    union = a[2] * a[3] + b[2] * b[3] - inter
    return inter / union if union > 0 else 0.0


def _small_rect_tracks(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Track small keep rects across plan rows (IoU-matched) and report each
    track's lifetime. Circle regions are exempt — they are icon keeps."""
    tracks: list[dict[str, Any]] = []
    active: list[dict[str, Any]] = []
    for row in rows:
        if str(row.get("action") or "") != "keep_regions":
            continue
        t = _row_time(row)
        rects = []
        for region in row.get("regions_norm") or []:
            if str(region.get("shape") or "rect").lower() == "circle":
                continue
            try:
                rect = (float(region.get("x", 0)), float(region.get("y", 0)),
                        float(region.get("w", 0)), float(region.get("h", 0)))
            except (TypeError, ValueError):
                continue
            if 0 < rect[2] * rect[3] <= CAPTION_KEEP_MAX_AREA:
                rects.append(rect)
        still_active: list[dict[str, Any]] = []
        for track in active:
            # A track survives if this row still has a matching rect OR the
            # row simply has no small rects yet stays within a short gap.
            matched = None
            for rect in rects:
                if _rect_iou(track["rect"], rect) >= CAPTION_TRACK_IOU:
                    matched = rect
                    break
            if matched is not None:
                track["last_t"] = t
                track["rect"] = matched
                rects.remove(matched)
                still_active.append(track)
            elif t - track["last_t"] <= SHORT_GAP_SMOOTHED_SEC:
                still_active.append(track)
            else:
                tracks.append(track)
        active = still_active
        for rect in rects:
            active.append({"rect": rect, "first_t": t, "last_t": t})
    tracks.extend(active)
    return tracks


def _rect_textiness(frame: np.ndarray, rect: tuple[float, float, float, float]) -> tuple[float, float]:
    """(edge_density, bright_ratio) inside the rect — word captions are
    edge-dense bright glyphs; photographic panel content is neither."""
    height, width = frame.shape[:2]
    x0 = max(0, int(rect[0] * width))
    y0 = max(0, int(rect[1] * height))
    x1 = min(width, int((rect[0] + rect[2]) * width))
    y1 = min(height, int((rect[1] + rect[3]) * height))
    if x1 - x0 < 8 or y1 - y0 < 8:
        return 0.0, 0.0
    patch = frame[y0:y1, x0:x1]
    gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(gray, 80, 180)
    edge_density = float((edges > 0).mean())
    bright = float((gray > 205).mean())
    return edge_density, bright


def _spans_from_flags(times: list[float], flags: list[bool], min_consecutive: int, pad: float) -> list[tuple[float, float]]:
    spans: list[tuple[float, float]] = []
    run_start: float | None = None
    run_len = 0
    for t, flagged in zip(times, flags):
        if flagged:
            if run_start is None:
                run_start = t
            run_len += 1
        else:
            if run_start is not None and run_len >= min_consecutive:
                spans.append((max(0.0, run_start - pad), t + pad))
            run_start, run_len = None, 0
    if run_start is not None and run_len >= min_consecutive:
        spans.append((max(0.0, run_start - pad), times[-1] + pad))
    return spans


def detect_green_contamination(
    case_video: Path,
    plan_path: Path,
    *,
    samples: int = 80,
) -> GreenQaReport:
    try:
        plan = json.loads(Path(plan_path).read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        return GreenQaReport(ok=True, note=f"green-qa skipped: unreadable plan ({exc})")
    rows = _plan_rows(plan)
    if not rows:
        return GreenQaReport(ok=True, note="green-qa skipped: empty plan")

    cap = cv2.VideoCapture(str(case_video))
    if not cap.isOpened():
        return GreenQaReport(ok=True, note="green-qa skipped: case video unreadable")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    frame_count = cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0
    duration = frame_count / fps if fps > 0 else 0.0
    if duration <= 0:
        cap.release()
        return GreenQaReport(ok=True, note="green-qa skipped: zero duration")

    sample_count = max(12, min(int(samples), 240))
    step = duration / sample_count
    times = [round(step * i + step / 2.0, 3) for i in range(sample_count)]

    # Caption-keep candidates from the plan alone: small rects with short
    # lifetimes. Textiness is verified on the sampled frames below.
    caption_candidates = [
        {**track, "edge": 0.0, "bright": 0.0, "checked": 0}
        for track in _small_rect_tracks(rows)
        if track["last_t"] - track["first_t"] <= CAPTION_KEEP_MAX_LIFETIME_SEC
    ]

    leak_flags: list[bool] = []
    giant_flags: list[bool] = []
    giant_thumbs: list[np.ndarray | None] = []
    subtitle_hits: list[dict[str, Any]] = []
    middle_subtitle_hits: list[dict[str, Any]] = []
    sample_log: list[dict[str, Any]] = []

    for t in times:
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
        ok, frame = cap.read()
        if not ok or frame is None:
            leak_flags.append(False)
            giant_flags.append(False)
            giant_thumbs.append(None)
            continue
        row = None
        for candidate in rows:
            if _row_time(candidate) <= t + 1e-6:
                row = candidate
            else:
                break
        rects = _rects_at(rows, t)
        nongreen = _nongreen_mask(frame)
        allowed = _allowed_mask(frame.shape[:2], rects)
        leak_ratio = float((nongreen & ~allowed).mean())
        # Area from the CURRENT row only — the interpolation union above
        # double-counts overlapping neighbor rects and would inflate this.
        keep_area = float(sum(w * h for _, _, w, h in _rects_of(row)))
        leak = leak_ratio > LEAK_FRAME_RATIO
        giant = keep_area > GIANT_KEEP_AREA
        leak_flags.append(leak)
        giant_flags.append(giant)
        # Motion evidence for giant keeps: static fullscreen slides are legal,
        # moving fullscreen content is source gameplay riding as a panel.
        giant_thumbs.append(
            cv2.cvtColor(cv2.resize(frame, (96, 54)), cv2.COLOR_BGR2GRAY).astype(np.int16)
            if giant
            else None
        )
        entry: dict[str, Any] = {
            "t": t,
            "leak_ratio": round(leak_ratio, 4),
            "keep_area": round(keep_area, 3),
            "action": (row or {}).get("action"),
        }
        # Subtitle-band check: kept rect dips into the caption zone AND that
        # zone carries caption-like bright glyphs in the case frame itself.
        for rect in rects:
            if rect[1] + rect[3] < SUBTITLE_RECT_BOTTOM:
                continue
            density = _caption_like_density(frame, rect)
            if density > SUBTITLE_TEXT_DENSITY:
                subtitle_hits.append({
                    "t": t,
                    "rect": {"x": rect[0], "y": rect[1], "w": rect[2], "h": rect[3]},
                    "density": round(density, 4),
                })
                entry["subtitle_density"] = round(density, 4)
                break
        for rect in rects:
            density = _middle_caption_like_density(frame, rect)
            if density > 0.0:
                middle_subtitle_hits.append(
                    {
                        "t": t,
                        "rect": {
                            "x": rect[0],
                            "y": rect[1],
                            "w": rect[2],
                            "h": rect[3],
                        },
                        "density": round(density, 4),
                    }
                )
                entry["middle_subtitle_density"] = round(density, 4)
                break
        # Verify caption-keep candidates whose window covers this sample.
        for candidate in caption_candidates:
            if candidate["first_t"] - step <= t <= candidate["last_t"] + step:
                edge, bright = _rect_textiness(frame, candidate["rect"])
                candidate["edge"] = max(candidate["edge"], edge)
                candidate["bright"] = max(candidate["bright"], bright)
                candidate["checked"] += 1
        sample_log.append(entry)
    cap.release()

    caption_keep_rects = [
        {
            "start": round(max(0.0, c["first_t"] - 0.2), 3),
            "end": round(c["last_t"] + 0.2, 3),
            "rect": {"x": c["rect"][0], "y": c["rect"][1], "w": c["rect"][2], "h": c["rect"][3]},
            "edge_density": round(c["edge"], 4),
            "bright_ratio": round(c["bright"], 4),
        }
        for c in caption_candidates
        if c["checked"] > 0
        and c["edge"] >= CAPTION_EDGE_DENSITY_MIN
        and c["bright"] >= CAPTION_BRIGHT_RATIO_MIN
    ]

    # Giant keeps with inter-sample motion = fullscreen source gameplay.
    motion_flags = [False] * len(times)
    for i in range(1, len(times)):
        prev_thumb, this_thumb = giant_thumbs[i - 1], giant_thumbs[i]
        if prev_thumb is None or this_thumb is None:
            continue
        if float(np.abs(this_thumb - prev_thumb).mean()) > GIANT_MOTION_MEAN:
            motion_flags[i - 1] = True
            motion_flags[i] = True

    pad = step / 2.0
    leak_spans = [
        {"start": s, "end": e}
        for s, e in _spans_from_flags(times, leak_flags, LEAK_MIN_CONSECUTIVE, pad)
    ]
    giant_spans = [
        {"start": s, "end": e}
        for s, e in _spans_from_flags(times, giant_flags, GIANT_MIN_CONSECUTIVE, pad)
    ]
    giant_motion_spans = [
        {"start": s, "end": e}
        for s, e in _spans_from_flags(times, motion_flags, GIANT_MOTION_MIN_CONSECUTIVE, pad)
    ]
    # Subtitle spans: cluster hits within one sample step of each other.
    subtitle_spans: list[dict[str, Any]] = []
    for hit in subtitle_hits:
        if subtitle_spans and hit["t"] - subtitle_spans[-1]["end"] <= step * 1.5:
            subtitle_spans[-1]["end"] = hit["t"] + pad
            subtitle_spans[-1]["hits"] += 1
        else:
            subtitle_spans.append({
                "start": max(0.0, hit["t"] - pad),
                "end": hit["t"] + pad,
                "hits": 1,
            })
    subtitle_spans = [s for s in subtitle_spans if s["hits"] >= 2]
    middle_subtitle_spans: list[dict[str, Any]] = []
    for hit in middle_subtitle_hits:
        if (
            middle_subtitle_spans
            and hit["t"] - middle_subtitle_spans[-1]["end"] <= step * 1.5
        ):
            middle_subtitle_spans[-1]["end"] = hit["t"] + pad
            middle_subtitle_spans[-1]["hits"] += 1
        else:
            middle_subtitle_spans.append(
                {
                    "start": max(0.0, hit["t"] - pad),
                    "end": hit["t"] + pad,
                    "hits": 1,
                }
            )
    middle_subtitle_spans = [
        span for span in middle_subtitle_spans if span["hits"] >= 2
    ]

    contaminated = bool(
        leak_spans
        or subtitle_spans
        or middle_subtitle_spans
        or caption_keep_rects
        or giant_motion_spans
    )
    parts = []
    if leak_spans:
        parts.append(f"{len(leak_spans)} leak span(s)")
    if subtitle_spans:
        parts.append(f"{len(subtitle_spans)} subtitle-band span(s)")
    if middle_subtitle_spans:
        parts.append(f"{len(middle_subtitle_spans)} middle-subtitle span(s)")
    if caption_keep_rects:
        parts.append(f"{len(caption_keep_rects)} caption-keep rect(s)")
    if giant_motion_spans:
        parts.append(f"{len(giant_motion_spans)} giant-motion span(s)")
    if giant_spans:
        parts.append(f"{len(giant_spans)} giant-keep span(s) [advisory]")
    note = "green-qa: " + (", ".join(parts) if parts else f"clean ({sample_count} samples)")
    return GreenQaReport(
        ok=not contaminated,
        note=note,
        leak_spans=leak_spans,
        subtitle_spans=subtitle_spans,
        middle_subtitle_spans=middle_subtitle_spans,
        giant_keep_spans=giant_spans,
        caption_keep_rects=caption_keep_rects,
        giant_motion_spans=giant_motion_spans,
        samples=sample_log,
    )


def repair_spans(
    report: GreenQaReport,
    *,
    include_middle_subtitles: bool = True,
) -> list[tuple[float, float]]:
    """Spans the dense-audit repair applier should green out (enforced).

    Middle-frame text is inherently ambiguous: a real burned subtitle and the
    useful text inside a product screenshot have the same deterministic edge
    signature.  Callers may therefore keep those findings advisory when two
    independent semantic checks (source admission and final visual QA) already
    attest that the selected panels are clean.  Bottom-band subtitles and
    pixels outside the authored keep geometry remain unconditionally enforced.
    """
    spans = [(s["start"], s["end"]) for s in report.leak_spans]
    spans += [(s["start"], s["end"]) for s in report.subtitle_spans]
    if include_middle_subtitles:
        spans += [(s["start"], s["end"]) for s in report.middle_subtitle_spans]
    return spans


def rect_removals(report: GreenQaReport) -> list[dict[str, Any]]:
    """Surgical plan edits: caption-keep rects are removed individually;
    giant-motion windows drop ALL their rects (the giant rect IS the row).
    Consumed by apply_green_qa_rect_removals_to_plan in pipeline.py."""
    removals: list[dict[str, Any]] = [
        {"start": c["start"], "end": c["end"], "rect": c["rect"]}
        for c in report.caption_keep_rects
    ]
    removals += [
        {"start": s["start"], "end": s["end"], "rect": None}
        for s in report.giant_motion_spans
    ]
    return removals


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print(__doc__)
        return 2
    case_video, plan_path = Path(argv[1]), Path(argv[2])
    samples = 80
    if "--samples" in argv:
        samples = int(argv[argv.index("--samples") + 1])
    report = detect_green_contamination(case_video, plan_path, samples=samples)
    print(json.dumps(report.payload(), indent=1))
    return 0 if report.ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
