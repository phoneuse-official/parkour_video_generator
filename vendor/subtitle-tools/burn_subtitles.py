#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import tempfile
import os
from pathlib import Path

import cv2
import numpy as np

def _resolve_karaoke_font() -> str:
    """Cross-platform font resolution for the karaoke subtitle face.

    Order: SUBTITLE_KARAOKE_FONT env override -> repo-bundled fonts ->
    macOS system Impact/Arial Black -> common Linux bold condensed faces.
    Raises at import only if literally nothing is found.
    """
    candidates = []
    env_font = os.getenv("SUBTITLE_KARAOKE_FONT", "").strip()
    if env_font:
        candidates.append(Path(env_font))
    repo_fonts = Path(__file__).resolve().parents[2] / "vendor" / "fonts"
    candidates += sorted(repo_fonts.glob("*.ttf")) if repo_fonts.exists() else []
    candidates += [
        Path("/System/Library/Fonts/Supplemental/Impact.ttf"),
        Path("/System/Library/Fonts/Supplemental/Arial Black.ttf"),
        Path("/usr/share/fonts/truetype/msttcorefonts/Impact.ttf"),
        Path("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
    ]
    for candidate in candidates:
        if candidate.exists():
            return str(candidate)
    raise FileNotFoundError(
        "No karaoke subtitle font found. Set SUBTITLE_KARAOKE_FONT or install "
        "Impact/Liberation fonts (apt install fonts-liberation)."
    )


KARAOKE_FONT_PATH = _resolve_karaoke_font()

# Karaoke template IDs (rendered with PIL, word-by-word highlight)
# mode: "group" = show whole line with active word highlighted
#        "solo"  = show only the active word (one word at a time)
KARAOKE_TEMPLATES = {
    "karaoke-yellow": {
        "active_fill": (0, 230, 255),    # bright yellow (BGR)
        "inactive_fill": (220, 220, 220),
        "outline_color": (0, 0, 0),
        "outline_width": 7,
        "font_size_ratio": 0.072,
        "uppercase": True,
        "y_ratio": 0.30,
        "max_words_per_line": 3,
        "mode": "group",
    },
    "karaoke-white": {
        "active_fill": (255, 255, 255),
        "inactive_fill": (160, 160, 160),
        "outline_color": (0, 0, 0),
        "outline_width": 7,
        "font_size_ratio": 0.072,
        "uppercase": True,
        "y_ratio": 0.30,
        "max_words_per_line": 3,
        "mode": "group",
    },
    "karaoke-green": {
        "active_fill": (50, 220, 50),
        "inactive_fill": (200, 200, 200),
        "outline_color": (0, 0, 0),
        "outline_width": 7,
        "font_size_ratio": 0.072,
        "uppercase": True,
        "y_ratio": 0.30,
        "max_words_per_line": 3,
        "mode": "group",
    },
    "karaoke-solo-yellow": {
        "active_fill": (0, 230, 255),
        "inactive_fill": (0, 230, 255),
        "outline_color": (0, 0, 0),
        "outline_width": 8,
        "font_size_ratio": 0.090,
        "uppercase": True,
        "y_ratio": 0.30,
        "max_words_per_line": 1,
        "mode": "solo",
    },
    "karaoke-solo-yellow-medium": {
        "active_fill": (0, 230, 255),
        "inactive_fill": (0, 230, 255),
        "outline_color": (0, 0, 0),
        "outline_width": 6,
        "font_size_ratio": 0.068,
        "uppercase": True,
        "y_ratio": 0.30,
        "max_words_per_line": 1,
        "mode": "solo",
    },
    "karaoke-solo-yellow-small": {
        "active_fill": (0, 230, 255),
        "inactive_fill": (0, 230, 255),
        "outline_color": (0, 0, 0),
        "outline_width": 5,
        "font_size_ratio": 0.050,
        "uppercase": True,
        "y_ratio": 0.30,
        "max_words_per_line": 1,
        "mode": "solo",
    },
    "karaoke-solo-white": {
        "active_fill": (255, 255, 255),
        "inactive_fill": (255, 255, 255),
        "outline_color": (0, 0, 0),
        "outline_width": 8,
        "font_size_ratio": 0.090,
        "uppercase": True,
        "y_ratio": 0.30,
        "max_words_per_line": 1,
        "mode": "solo",
    },
    "karaoke-solo-green": {
        "active_fill": (50, 220, 50),
        "inactive_fill": (50, 220, 50),
        "outline_color": (0, 0, 0),
        "outline_width": 8,
        "font_size_ratio": 0.090,
        "uppercase": True,
        "y_ratio": 0.30,
        "max_words_per_line": 1,
        "mode": "solo",
    },
    "karaoke-solo-green-medium": {
        "active_fill": (50, 220, 50),
        "inactive_fill": (50, 220, 50),
        "outline_color": (0, 0, 0),
        "outline_width": 6,
        "font_size_ratio": 0.068,
        "uppercase": True,
        "y_ratio": 0.30,
        "max_words_per_line": 1,
        "mode": "solo",
    },
    "karaoke-solo-green-small": {
        "active_fill": (50, 220, 50),
        "inactive_fill": (50, 220, 50),
        "outline_color": (0, 0, 0),
        "outline_width": 5,
        "font_size_ratio": 0.050,
        "uppercase": True,
        "y_ratio": 0.30,
        "max_words_per_line": 1,
        "mode": "solo",
    },
}

TEMPLATES = {
    "signal-yellow": {
        "font_face": cv2.FONT_HERSHEY_DUPLEX,
        "base_scale": 1.46,
        "fill": (74, 216, 255),
        "outline": (17, 17, 17),
        "alpha_in": 0.10,
        "alpha_out": 0.08,
        "entry_offset_y": 18,
        "entry_offset_x": 0,
        "pop": 0.18,
        "y_ratio": 0.84,
        "line_gap": 30,
    },
    "studio-white": {
        "font_face": cv2.FONT_HERSHEY_COMPLEX,
        "base_scale": 1.24,
        "fill": (255, 255, 255),
        "outline": (35, 37, 42),
        "alpha_in": 0.16,
        "alpha_out": 0.10,
        "entry_offset_y": 28,
        "entry_offset_x": 0,
        "pop": 0.05,
        "y_ratio": 0.84,
        "line_gap": 28,
    },
    "arc-blue": {
        "font_face": cv2.FONT_HERSHEY_COMPLEX,
        "base_scale": 1.22,
        "fill": (255, 237, 185),
        "outline": (69, 36, 16),
        "alpha_in": 0.16,
        "alpha_out": 0.10,
        "entry_offset_y": 10,
        "entry_offset_x": 20,
        "pop": 0.07,
        "y_ratio": 0.84,
        "line_gap": 28,
    },
    "signal-yellow-boxed": {
        "font_face": cv2.FONT_HERSHEY_DUPLEX,
        "base_scale": 1.32,
        "fill": (74, 216, 255),
        "outline": (17, 17, 17),
        "alpha_in": 0.10,
        "alpha_out": 0.08,
        "entry_offset_y": 18,
        "entry_offset_x": 0,
        "pop": 0.12,
        "y_ratio": 0.84,
        "line_gap": 30,
        "background_box": {"color": (12, 14, 18), "opacity": 0.42, "padding_x": 26, "padding_y": 12},
    },
    "studio-white-boxed": {
        "font_face": cv2.FONT_HERSHEY_COMPLEX,
        "base_scale": 1.16,
        "fill": (255, 255, 255),
        "outline": (35, 37, 42),
        "alpha_in": 0.16,
        "alpha_out": 0.10,
        "entry_offset_y": 26,
        "entry_offset_x": 0,
        "pop": 0.04,
        "y_ratio": 0.84,
        "line_gap": 28,
        "background_box": {"color": (10, 12, 16), "opacity": 0.38, "padding_x": 24, "padding_y": 11},
    },
    "arc-blue-boxed": {
        "font_face": cv2.FONT_HERSHEY_COMPLEX,
        "base_scale": 1.16,
        "fill": (255, 237, 185),
        "outline": (69, 36, 16),
        "alpha_in": 0.16,
        "alpha_out": 0.10,
        "entry_offset_y": 10,
        "entry_offset_x": 16,
        "pop": 0.05,
        "y_ratio": 0.84,
        "line_gap": 28,
        "background_box": {"color": (35, 20, 8), "opacity": 0.40, "padding_x": 24, "padding_y": 11},
    },
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--track", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--template", default="signal-yellow")
    parser.add_argument("--position", default="bottom", choices=["bottom", "center", "safe", "none"])
    parser.add_argument("--temp-video")
    parser.add_argument("--suppress-windows", help="Path to JSON file of [{'start': s, 'end': e}, ...] windows during which subtitles are suppressed")
    return parser.parse_args()


def _load_suppress_windows(path_value: str | None) -> list[dict[str, float]]:
    """Load suppression windows [{"start": s, "end": e}, ...] from a JSON file.

    Tolerates a missing/unreadable file, malformed JSON, or malformed entries
    by treating them as no suppression.
    """
    if not path_value:
        return []
    try:
        payload = json.loads(Path(path_value).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if not isinstance(payload, list):
        return []
    windows: list[dict[str, float]] = []
    for raw in payload:
        try:
            start = float(raw["start"])
            end = float(raw["end"])
        except (KeyError, TypeError, ValueError):
            continue
        if end >= start:
            windows.append({"start": start, "end": end})
    return windows


def _midpoint_suppressed(start: float, end: float, windows: list[dict[str, float]]) -> bool:
    """True when the midpoint of [start, end] falls inside any suppression window."""
    mid = (start + end) / 2.0
    return any(w["start"] <= mid <= w["end"] for w in windows)


# ---------------------------------------------------------------------------
# Karaoke word-by-word rendering (PIL-based, TTF fonts)
# ---------------------------------------------------------------------------

def _load_word_segments(track_path: Path) -> list[dict]:
    """Load word-level segments from subtitle_track.json."""
    payload = json.loads(track_path.read_text(encoding="utf-8"))
    words = []
    for seg in payload.get("segments", []):
        text = normalize_text(seg.get("text", ""))
        if not text:
            continue
        start = max(0.0, float(seg.get("start", 0.0)))
        end = max(start + 0.05, float(seg.get("end", start + 0.4)))
        words.append({"text": text, "start": start, "end": end})
    return words


def _group_words_into_lines(words: list[dict], max_per_line: int) -> list[list[dict]]:
    """Group words into lines of max_per_line words each."""
    lines = []
    for i in range(0, len(words), max_per_line):
        lines.append(words[i:i + max_per_line])
    return lines


def _render_subtitle_overlay(
    width: int,
    height: int,
    active_word_idx: int,
    line_words: list[dict],
    style: dict,
    position: str,
) -> np.ndarray:
    """Pre-render a subtitle overlay as BGRA numpy array (alpha channel for blending)."""
    from PIL import Image, ImageDraw, ImageFont

    mode = style.get("mode", "group")

    # In solo mode, only render the active word
    if mode == "solo":
        if active_word_idx < 0 or active_word_idx >= len(line_words):
            return np.zeros((height, width, 4), dtype=np.uint8)
        render_words = [line_words[active_word_idx]]
        render_active = 0
    else:
        render_words = line_words
        render_active = active_word_idx

    # Auto-scale font to fit the center corridor between left/right characters.
    max_width = int(width * subtitle_max_width_ratio(position))
    font_size = max(24, int(height * style["font_size_ratio"]))
    if position == "safe":
        font_size = max(20, int(round(font_size * 0.88)))

    def try_font(size: int):
        try:
            return ImageFont.truetype(KARAOKE_FONT_PATH, size)
        except Exception:
            return ImageFont.load_default()

    font = try_font(font_size)
    dummy_img = Image.new("RGBA", (1, 1))
    dummy_draw = ImageDraw.Draw(dummy_img)

    texts = [w["text"].upper() if style["uppercase"] else w["text"] for w in render_words]
    space_w = dummy_draw.textlength(" ", font=font)
    word_widths = [dummy_draw.textlength(t, font=font) for t in texts]
    total_w = sum(word_widths) + space_w * max(0, len(texts) - 1)

    # Shrink font if line overflows
    while total_w > max_width and font_size > 20:
        font_size -= 4
        font = try_font(font_size)
        space_w = dummy_draw.textlength(" ", font=font)
        word_widths = [dummy_draw.textlength(t, font=font) for t in texts]
        total_w = sum(word_widths) + space_w * max(0, len(texts) - 1)

    x_start = int((width - total_w) / 2)

    if position == "center":
        y = int(height * subtitle_y_ratio(position))
    else:
        # Respect the user's requested subtitle position for karaoke templates too.
        y = int(height * subtitle_y_ratio(position))

    overlay_pil = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay_pil)

    outline_w = style["outline_width"]
    x = x_start
    for i, (text, word_w) in enumerate(zip(texts, word_widths)):
        fill_bgr = style["active_fill"] if i == render_active else style["inactive_fill"]
        fill_rgba = (fill_bgr[2], fill_bgr[1], fill_bgr[0], 255)
        outline_rgba = (
            style["outline_color"][2],
            style["outline_color"][1],
            style["outline_color"][0],
            255,
        )
        draw.text((x, y), text, font=font, fill=fill_rgba, stroke_width=outline_w, stroke_fill=outline_rgba)
        x += int(word_w + space_w)

    arr = np.array(overlay_pil)  # RGBA
    bgra = arr[:, :, [2, 1, 0, 3]]
    return bgra


def _blend_overlay(frame: np.ndarray, overlay_bgra: np.ndarray) -> np.ndarray:
    """Alpha-blend a BGRA overlay onto a BGR frame."""
    alpha = overlay_bgra[:, :, 3:4].astype(np.float32) / 255.0
    overlay_bgr = overlay_bgra[:, :, :3].astype(np.float32)
    frame_f = frame.astype(np.float32)
    blended = frame_f * (1.0 - alpha) + overlay_bgr * alpha
    return np.clip(blended, 0, 255).astype(np.uint8)


def _draw_karaoke_frame(
    frame: np.ndarray,
    active_word_idx: int,
    line_words: list[dict],
    style: dict,
    position: str,
) -> np.ndarray:
    """Draw a karaoke subtitle line onto frame using PIL."""
    height, width = frame.shape[:2]
    overlay = _render_subtitle_overlay(width, height, active_word_idx, line_words, style, position)
    return _blend_overlay(frame, overlay)


def frame_time_sec(cap: cv2.VideoCapture, frame_index: int, fps: float, last_time_sec: float) -> float:
    """Timestamp (seconds) of the frame about to be read; call before cap.read().

    Uses CAP_PROP_POS_MSEC so VFR sources keep their real timestamps, stepping
    from the last good timestamp when OpenCV reports 0 mid-stream or a
    non-monotonic value.
    """
    pos_msec = float(cap.get(cv2.CAP_PROP_POS_MSEC) or 0.0)
    time_sec = pos_msec / 1000.0
    if (pos_msec <= 0.0 and frame_index > 0) or time_sec <= last_time_sec:
        step = 1.0 / fps if fps > 0.0 else 0.0
        return last_time_sec + step if last_time_sec >= 0.0 else frame_index * step
    return time_sec


def render_karaoke_video(
    input_path: Path,
    track_path: Path,
    temp_video_path: Path,
    template_id: str,
    position: str,
    suppress_windows: list[dict[str, float]] | None = None,
) -> None:
    style = KARAOKE_TEMPLATES[template_id]
    words = _load_word_segments(track_path)
    if not words:
        import shutil
        shutil.copy2(str(input_path), str(temp_video_path))
        return

    max_per_line = style["max_words_per_line"]
    lines = _group_words_into_lines(words, max_per_line)
    if suppress_windows:
        lines = [
            line for line in lines
            if not _midpoint_suppressed(line[0]["start"], line[-1]["end"], suppress_windows)
        ]
        words = [word for line in lines for word in line]
        if not words:
            import shutil
            shutil.copy2(str(input_path), str(temp_video_path))
            return
    word_to_line: dict[int, tuple[int, int]] = {}
    for li, line in enumerate(lines):
        for wi, word in enumerate(line):
            word_to_line[sum(len(l) for l in lines[:li]) + wi] = (li, wi)

    cap = cv2.VideoCapture(str(input_path))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open input video: {input_path}")

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 720)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 1280)
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)

    writer = cv2.VideoWriter(
        str(temp_video_path),
        cv2.VideoWriter_fourcc(*"mp4v"),
        fps,
        (width, height),
    )

    # Pre-render all overlay combinations: (line_idx, active_word_idx) -> BGRA array
    overlay_cache: dict[tuple[int, int], np.ndarray] = {}

    def get_overlay(line_idx: int, active_idx: int) -> np.ndarray:
        key = (line_idx, active_idx)
        if key not in overlay_cache:
            overlay_cache[key] = _render_subtitle_overlay(
                width, height, active_idx, lines[line_idx], style, position
            )
        return overlay_cache[key]

    frame_index = 0
    last_time_sec = -1.0
    while True:
        t = frame_time_sec(cap, frame_index, fps, last_time_sec)
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        last_time_sec = t

        active_word_idx: int = -1
        active_line_idx: int | None = None
        for wi, w in enumerate(words):
            if w["start"] <= t <= w["end"]:
                line_idx, pos_in_line = word_to_line[wi]
                active_word_idx = pos_in_line
                active_line_idx = line_idx
                break
            if t < w["start"] and (wi == 0 or words[wi - 1]["end"] < t):
                line_idx, _ = word_to_line[wi]
                active_word_idx = -1
                active_line_idx = line_idx
                break

        if active_line_idx is not None:
            overlay = get_overlay(active_line_idx, active_word_idx)
            frame = _blend_overlay(frame, overlay)

        writer.write(frame)
        frame_index += 1
        if total_frames and frame_index >= total_frames:
            break

    writer.release()
    cap.release()


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def normalize_text(text: str) -> str:
    return " ".join(str(text).strip().split())


def ass_time_to_seconds(value: str) -> float:
    hours, minutes, seconds = value.split(":")
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def clean_ass_text(text: str) -> str:
    text = re.sub(r"\{.*?\}", "", text)
    text = text.replace("\\N", " ")
    return normalize_text(text)


def similar_text(a: str, b: str) -> bool:
    na = normalize_text(a).lower()
    nb = normalize_text(b).lower()
    if not na or not nb:
        return False
    return na == nb or na in nb or nb in na


def collapse_segments(segments: list[dict[str, float | str]]) -> list[dict[str, float | str]]:
    if not segments:
        return []

    merged = [segments[0].copy()]
    for segment in segments[1:]:
        current = merged[-1]
        gap = float(segment["start"]) - float(current["end"])
        if similar_text(str(current["text"]), str(segment["text"])) and gap <= 0.38:
            current["end"] = max(float(current["end"]), float(segment["end"]))
            if len(normalize_text(str(segment["text"]))) > len(normalize_text(str(current["text"]))):
                current["text"] = normalize_text(str(segment["text"]))
            continue
        merged.append(segment.copy())
    return merged


def load_segments_from_json(track_path: Path) -> list[dict[str, float | str]]:
    payload = json.loads(track_path.read_text(encoding="utf-8"))
    segments: list[dict[str, float | str]] = []
    for raw in payload.get("segments", []):
        text = normalize_text(raw.get("text", ""))
        if not text:
            continue
        start = max(0.0, float(raw.get("start", 0.0)))
        end = max(start + 0.05, float(raw.get("end", start + 0.4)))
        segments.append({"start": start, "end": end, "text": text})
    return collapse_segments(segments)


def load_segments_from_ass(track_path: Path) -> list[dict[str, float | str]]:
    segments: list[dict[str, float | str]] = []
    for line in track_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        if not line.startswith("Dialogue:"):
            continue
        parts = line.split(",", 9)
        if len(parts) < 10:
            continue
        start = ass_time_to_seconds(parts[1])
        end = ass_time_to_seconds(parts[2])
        text = clean_ass_text(parts[9])
        if not text:
            continue
        segments.append({"start": start, "end": end, "text": text})
    return collapse_segments(segments)


def load_segments(track_path: Path) -> list[dict[str, float | str]]:
    if track_path.suffix.lower() == ".ass":
        return load_segments_from_ass(track_path)
    return load_segments_from_json(track_path)


def text_size(text: str, font_face: int, font_scale: float, thickness: int) -> tuple[int, int]:
    (width, height), baseline = cv2.getTextSize(text, font_face, font_scale, thickness)
    return width, height + baseline


def wrap_lines(text: str, font_face: int, font_scale: float, thickness: int, max_width: int) -> list[str]:
    words = text.split()
    if not words:
        return []
    lines = [words[0]]
    for word in words[1:]:
        candidate = f"{lines[-1]} {word}"
        width, _ = text_size(candidate, font_face, font_scale, thickness)
        if width <= max_width or len(lines) >= 2:
            lines[-1] = candidate
        else:
            lines.append(word)
    return lines


def fit_layout(text: str, style: dict[str, object], width: int, height: int, position: str) -> tuple[list[str], float, int, int]:
    max_width = int(width * subtitle_max_width_ratio(position))
    scale = float(style["base_scale"]) * (height / 1280.0)
    for _ in range(16):
        thickness = max(2, int(round(scale * 2.4)))
        lines = wrap_lines(text, int(style["font_face"]), scale, thickness, max_width)
        too_wide = any(text_size(line, int(style["font_face"]), scale, thickness)[0] > max_width for line in lines)
        if not too_wide:
            line_height = text_size("Ag", int(style["font_face"]), scale, thickness)[1] + int(style["line_gap"] * (height / 1280.0))
            return lines, scale, thickness, line_height
        scale -= 0.05
        if scale <= 0.45:
            break
    thickness = max(2, int(round(scale * 2.4)))
    line_height = text_size("Ag", int(style["font_face"]), scale, thickness)[1] + int(style["line_gap"] * (height / 1280.0))
    return wrap_lines(text, int(style["font_face"]), scale, thickness, max_width), scale, thickness, line_height


def entry_exit_alpha(style: dict[str, object], segment: dict[str, float | str], time_sec: float) -> float:
    start = float(segment["start"])
    end = float(segment["end"])
    duration = max(0.05, end - start)
    fade_in = min(float(style["alpha_in"]), max(0.02, duration * 0.32))
    fade_out = min(float(style["alpha_out"]), max(0.02, duration * 0.28))
    alpha_in = clamp((time_sec - start) / fade_in, 0.0, 1.0)
    alpha_out = clamp((end - time_sec) / fade_out, 0.0, 1.0)
    return min(alpha_in, alpha_out, 1.0)


def motion_offsets(style: dict[str, object], segment: dict[str, float | str], time_sec: float) -> tuple[float, int, int]:
    start = float(segment["start"])
    end = float(segment["end"])
    duration = max(0.05, end - start)
    motion_window = min(0.16, max(0.03, duration * 0.55))
    progress = clamp((time_sec - start) / motion_window, 0.0, 1.0)
    pop = 1.0 + float(style["pop"]) * (1.0 - progress)
    offset_y = int(round(float(style["entry_offset_y"]) * (1.0 - progress)))
    offset_x = int(round(float(style["entry_offset_x"]) * (1.0 - progress)))
    return pop, offset_x, offset_y


def subtitle_y_ratio(position: str) -> float:
    if position == "center":
        return 0.30
    if position == "safe":
        return 0.48
    return 0.80


def subtitle_max_width_ratio(position: str) -> float:
    if position == "bottom":
        return 0.38
    if position == "safe":
        return 0.54
    if position == "center":
        return 0.62
    return 0.38


def draw_background_boxes(
    overlay: np.ndarray,
    lines: list[str],
    line_sizes: list[tuple[int, int]],
    style: dict[str, object],
    font_scale: float,
    thickness: int,
    line_height: int,
    baseline_y: int,
    offset_x: int,
) -> np.ndarray:
    box = style.get("background_box")
    if not isinstance(box, dict):
        return overlay
    height, width = overlay.shape[:2]
    color = tuple(int(part) for part in box.get("color", (12, 14, 18)))
    opacity = clamp(float(box.get("opacity", 0.40)), 0.0, 1.0)
    pad_x = max(4, int(round(float(box.get("padding_x", 24)) * (height / 1280.0))))
    pad_y = max(3, int(round(float(box.get("padding_y", 10)) * (height / 1280.0))))
    if opacity <= 0.0:
        return overlay

    boxed = overlay.copy()
    for index, line in enumerate(lines):
        line_width, line_height_actual = line_sizes[index]
        x = int((width - line_width) / 2 + offset_x)
        y = baseline_y + index * line_height + line_height_actual
        x0 = max(0, x - pad_x)
        y0 = max(0, y - line_height_actual - pad_y)
        x1 = min(width, x + line_width + pad_x)
        y1 = min(height, y + pad_y)
        if x0 < x1 and y0 < y1:
            cv2.rectangle(boxed, (x0, y0), (x1, y1), color, -1, cv2.LINE_AA)
    return cv2.addWeighted(boxed, opacity, overlay, 1.0 - opacity, 0.0)


def draw_segment(frame: np.ndarray, segment: dict[str, float | str], style: dict[str, object], time_sec: float, position: str) -> np.ndarray:
    alpha = entry_exit_alpha(style, segment, time_sec)
    if alpha <= 0.0:
        return frame

    height, width = frame.shape[:2]
    lines, font_scale, thickness, line_height = fit_layout(str(segment["text"]), style, width, height, position)
    if not lines:
        return frame

    if position == "center":
        font_scale *= 1.2
        thickness = max(3, int(round(thickness * 1.22)))
        line_height = int(round(line_height * 1.14))
    elif position == "safe":
        font_scale *= 0.92
        thickness = max(2, int(round(thickness * 0.95)))
        line_height = int(round(line_height * 0.92))

    pop, offset_x, offset_y = motion_offsets(style, segment, time_sec)
    font_scale *= pop
    thickness = max(2, int(round(thickness * pop)))
    outline = max(thickness + 2, int(round(thickness * 1.8)))
    overlay = frame.copy()

    line_sizes = [text_size(line, int(style["font_face"]), font_scale, thickness) for line in lines]
    block_height = len(lines) * line_height
    center_y = int(height * subtitle_y_ratio(position))
    if position == "center":
        pass  # y_ratio already adjusted
    baseline_y = center_y - block_height // 2 + offset_y
    overlay = draw_background_boxes(
        overlay,
        lines,
        line_sizes,
        style,
        font_scale,
        thickness,
        line_height,
        baseline_y,
        offset_x,
    )

    for index, line in enumerate(lines):
        line_width, line_height_actual = line_sizes[index]
        x = int((width - line_width) / 2 + offset_x)
        y = baseline_y + index * line_height + line_height_actual
        for dx in range(-outline, outline + 1):
            for dy in range(-outline, outline + 1):
                if dx * dx + dy * dy > outline * outline:
                    continue
                cv2.putText(
                    overlay,
                    line,
                    (x + dx, y + dy),
                    int(style["font_face"]),
                    font_scale,
                    style["outline"],
                    thickness,
                    cv2.LINE_AA,
                )
        cv2.putText(
            overlay,
            line,
            (x, y),
            int(style["font_face"]),
            font_scale,
            style["fill"],
            thickness,
            cv2.LINE_AA,
        )

    return cv2.addWeighted(overlay, alpha, frame, 1.0 - alpha, 0.0)


def active_segment_index(segments: list[dict[str, float | str]], time_sec: float, start_index: int) -> int:
    index = start_index
    while index < len(segments) and float(segments[index]["end"]) < time_sec:
        index += 1
    return index


def render_video(
    input_path: Path,
    track_path: Path,
    temp_video_path: Path,
    template_id: str,
    position: str,
    suppress_windows: list[dict[str, float]] | None = None,
) -> None:
    style = TEMPLATES.get(template_id, TEMPLATES["signal-yellow"])
    segments = load_segments(track_path)
    if suppress_windows:
        segments = [
            seg for seg in segments
            if not _midpoint_suppressed(float(seg["start"]), float(seg["end"]), suppress_windows)
        ]

    cap = cv2.VideoCapture(str(input_path))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open input video: {input_path}")

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 720)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 1280)
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)

    writer = cv2.VideoWriter(
        str(temp_video_path),
        cv2.VideoWriter_fourcc(*"mp4v"),
        fps,
        (width, height),
    )
    if not writer.isOpened():
        cap.release()
        raise RuntimeError(f"Unable to open temp video for writing: {temp_video_path}")

    segment_index = 0
    frame_index = 0
    last_time_sec = -1.0
    while True:
        time_sec = frame_time_sec(cap, frame_index, fps, last_time_sec)
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        last_time_sec = time_sec

        segment_index = active_segment_index(segments, time_sec, segment_index)
        if segment_index < len(segments):
            segment = segments[segment_index]
            if float(segment["start"]) <= time_sec <= float(segment["end"]):
                frame = draw_segment(frame, segment, style, time_sec, position)

        writer.write(frame)
        frame_index += 1
        if total_frames and frame_index >= total_frames:
            break

    writer.release()
    cap.release()


def mux_audio(temp_video_path: Path, input_path: Path, output_path: Path) -> None:
    output_path.unlink(missing_ok=True)
    ffmpeg_bin = os.getenv("FFMPEG_BINARY", "").strip() or shutil.which("ffmpeg") or "ffmpeg"
    command = [
        ffmpeg_bin,
        "-y",
        "-i",
        str(temp_video_path),
        "-i",
        str(input_path),
        "-map",
        "0:v:0",
        "-map",
        "1:a?",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-shortest",
        str(output_path),
    ]
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0:
        raise RuntimeError(completed.stderr.strip() or completed.stdout.strip() or "ffmpeg mux failed")


def main() -> int:
    args = parse_args()
    input_path = Path(args.input)
    track_path = Path(args.track)
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    if args.temp_video:
        temp_video_path = Path(args.temp_video)
    else:
        fd, temp_path = tempfile.mkstemp(prefix="subtitle_silent_", suffix=".mp4", dir=str(output_path.parent))
        temp_video_path = Path(temp_path)
        Path(temp_path).unlink(missing_ok=True)
        try:
            import os
            os.close(fd)
        except OSError:
            pass

    suppress_windows = _load_suppress_windows(args.suppress_windows)

    try:
        if args.template in KARAOKE_TEMPLATES:
            render_karaoke_video(input_path, track_path, temp_video_path, args.template, args.position, suppress_windows)
        else:
            render_video(input_path, track_path, temp_video_path, args.template, args.position, suppress_windows)
        mux_audio(temp_video_path, input_path, output_path)
    finally:
        if temp_video_path.exists():
            temp_video_path.unlink()

    print(output_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
