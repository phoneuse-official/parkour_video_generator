#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

from app.config import ENV_FILE, ORIGINAL_PETER_TEMPLATE, ORIGINAL_STEWIE_TEMPLATE, PIPELINE_ROOT
from app.extraction_policy import must_cut_policy_block
from app.video_case_loop import (
    chat_completion,
    extract_clip,
    extract_json,
    model_sequence,
    read_env_file,
    video_content,
    video_duration,
)

sys.path.insert(0, str(PIPELINE_ROOT))
from compose_case_only_with_minecraft import detect_peter_tracks, detect_stewie_tracks  # type: ignore  # noqa: E402


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--model", default="gemini-3.1-pro-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3-flash-preview")
    return parser.parse_args()


def build_negative_profile_prompt(duration: float) -> list[dict[str, object]]:
    must_cut_policy = must_cut_policy_block()
    prompt = (
        "You are profiling recurring non-material overlay layers in a vertical short-video template. "
        "Watch the FULL original mp4 before answering. "
        f"The video duration is about {duration:.2f} seconds. "
        f"{must_cut_policy} "
        "Your job in this pass is to identify the recurring template subtitle layer and the recurring template character/floating-head layer. "
        "Do NOT try to solve the full background video boundary here; later planning/review passes handle the generic background layer. "
        "Do NOT identify source-material-internal text or source-material-internal people. "
        "Only identify overlays that belong to the template around the source material window. "
        "For subtitle tracks, capture the recurring animated subtitle band/location, not the exact words. "
        "For character tracks, capture cartoon cutouts, floating heads, and reaction overlays when they belong to the template layer. "
        "If the recurring character is Peter Griffin/Peter-like, label it exactly \"peter\". "
        "If the recurring character is Stewie/Stewie-like, label it exactly \"stewie\". "
        "If Peter and Stewie alternate as speakers, return separate time ranges for each visible speaker; do not merge them into one generic character track. "
        "Use label \"character\" only when the character identity is genuinely unknown. "
        "Return normalized coordinates relative to the full frame. "
        f"band_norm MUST be the actual bounding band of the recurring subtitle layer with non-zero w and h — never zeros. All start/end values MUST be timestamps in SECONDS between 0 and {duration:.2f} — never fractions of the duration. "
        "Return strict JSON only with this schema: "
        '{"subtitle_tracks":[{"start":0.0,"end":12.5,"confidence":100,"style":"short","band_norm":{"x":0.14,"y":0.42,"w":0.72,"h":0.16}}],"character_tracks":[{"start":3.0,"end":27.5,"confidence":100,"label":"peter|stewie|character","regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}]}]}. '
        "If a layer is absent, return an empty array for it."
    )
    return [{"type": "text", "text": prompt}]


def _correct_fraction_times(parsed: dict[str, object], duration: float) -> dict[str, object]:
    """Disambiguate model time units defensively.

    The reviewer sometimes returns start/end as FRACTIONS of the duration
    (following the schema example) instead of seconds, which silently breaks
    every downstream time-overlap consumer. If every track of a video longer
    than 5s ends within the first ~1s, the profile is fraction-scaled —
    rescale to seconds and mark it.
    """
    if not isinstance(parsed, dict) or duration <= 5.0:
        return parsed
    tracks = [
        t
        for key in ("subtitle_tracks", "character_tracks")
        for t in (parsed.get(key) or [])
        if isinstance(t, dict)
    ]
    if not tracks:
        return parsed
    try:
        ends = [float(t.get("end") or 0.0) for t in tracks]
    except (TypeError, ValueError):
        return parsed
    if max(ends) > 1.01:
        return parsed
    for t in tracks:
        try:
            t["start"] = round(float(t.get("start") or 0.0) * duration, 3)
            t["end"] = round(float(t.get("end") or 0.0) * duration, 3)
        except (TypeError, ValueError):
            continue
    parsed["time_unit_corrected"] = True
    return parsed


# The fixed caption crop the subtitle extractor samples (y 0.41-0.60,
# x 0.14-0.86) — the genre-standard band for this template family.
GENRE_STANDARD_SUBTITLE_BAND = {"x": 0.14, "y": 0.41, "w": 0.72, "h": 0.19}


def _repair_degenerate_bands(parsed: dict[str, object]) -> dict[str, object]:
    """A subtitle track with a zero-area band silently disables the whole
    passthrough/suppression chain (every consumer filters w/h > 0). The
    model occasionally echoes degenerate example geometry — substitute the
    genre-standard caption band and mark the repair."""
    if not isinstance(parsed, dict):
        return parsed
    for track in parsed.get("subtitle_tracks") or []:
        if not isinstance(track, dict):
            continue
        band = track.get("band_norm") if isinstance(track.get("band_norm"), dict) else {}
        try:
            w = float(band.get("w") or 0.0)
            h = float(band.get("h") or 0.0)
        except (TypeError, ValueError):
            w = h = 0.0
        if w <= 0.01 or h <= 0.01:
            track["band_norm"] = dict(GENRE_STANDARD_SUBTITLE_BAND)
            track["band_defaulted"] = True
            parsed["band_defaulted"] = True
    return parsed


def build_template_match_negative_profile(original: Path, width: int, height: int) -> dict[str, object]:
    tracks: list[dict[str, object]] = []
    try:
        for track in detect_peter_tracks(str(original), str(ORIGINAL_PETER_TEMPLATE)):
            tracks.append(
                {
                    "start": round(float(track.start), 3),
                    "end": round(float(track.end), 3),
                    "confidence": 85,
                    "label": "peter",
                    "regions_norm": [
                        {
                            "shape": "rect",
                            "x": round(max(0.0, min(1.0, float(track.x) / float(width))), 6),
                            "y": round(max(0.0, min(1.0, float(track.y) / float(height))), 6),
                            "w": round(max(0.0, min(1.0, float(track.w) / float(width))), 6),
                            "h": round(max(0.0, min(1.0, float(track.h) / float(height))), 6),
                        }
                    ],
                }
            )
    except Exception:
        pass
    try:
        for track in detect_stewie_tracks(str(original), str(ORIGINAL_STEWIE_TEMPLATE)):
            tracks.append(
                {
                    "start": round(float(track.start), 3),
                    "end": round(float(track.end), 3),
                    "confidence": 85,
                    "label": "stewie",
                    "regions_norm": [
                        {
                            "shape": "rect",
                            "x": round(max(0.0, min(1.0, float(track.x) / float(width))), 6),
                            "y": round(max(0.0, min(1.0, float(track.y) / float(height))), 6),
                            "w": round(max(0.0, min(1.0, float(track.w) / float(width))), 6),
                            "h": round(max(0.0, min(1.0, float(track.h) / float(height))), 6),
                        }
                    ],
                }
            )
    except Exception:
        pass
    tracks.sort(key=lambda item: (float(item.get("start", 0.0)), str(item.get("label", ""))))
    return {
        "subtitle_tracks": [],
        "character_tracks": tracks,
    }


def _is_timeout_like_error(exc: Exception) -> bool:
    text = str(exc).lower()
    return "timed out" in text or "timeout" in text or "read operation timed out" in text


def _use_llm_negative_profile() -> bool:
    return os.getenv("PROVEN_NEGATIVE_PROFILE_LLM", "").strip().lower() in {"1", "true", "yes", "on"}


def main() -> int:
    args = parse_args()
    original = Path(args.original)
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)

    duration, _width, _height, _fps = video_duration(original)

    raw_path = work_dir / f"{original.stem}_negative_profile_raw.txt"
    parsed_path = work_dir / f"{original.stem}_negative_profile.json"

    if not _use_llm_negative_profile():
        parsed = build_template_match_negative_profile(original, _width, _height)
        parsed["fallback_reason"] = "negative_profile_llm_disabled"
        parsed["template_match_fallback"] = True
        raw_path.write_text("negative_profile_llm_disabled\n", encoding="utf-8")
        parsed_path.write_text(json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps({"raw": str(raw_path), "profile": str(parsed_path)}, ensure_ascii=False, indent=2))
        return 0

    env_values = read_env_file(ENV_FILE)
    api_base = os.getenv("HEYTOKEN_API_BASE") or env_values.get("HEYTOKEN_API_BASE", "")
    api_key = os.getenv("HEYTOKEN_API_KEY") or env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini API credentials are missing from the environment file.")

    models = model_sequence(args.model, args.fallback_models)

    review_video = work_dir / f"{original.stem}_negative_profile_review.mp4"
    if not review_video.exists():
        extract_clip(original, review_video, 0.0, duration, scale_width=320)

    content = build_negative_profile_prompt(duration)
    content.append({"type": "text", "text": "Reference 1: full original review video."})
    content.append(video_content(review_video, api_base=api_base))

    try:
        try:
            raw_text = chat_completion(
                content,
                api_base,
                api_key,
                models,
                timeout_sec=30,
                max_attempts=2,
                temperature=0.0,
            )
        except Exception as exc:
            if not _is_timeout_like_error(exc):
                raise
            time.sleep(2.0)
            raw_text = chat_completion(
                content,
                api_base,
                api_key,
                models,
                timeout_sec=45,
                max_attempts=3,
                temperature=0.0,
            )
        raw_path.write_text(raw_text, encoding="utf-8")
        parsed = extract_json(raw_text)
    except Exception as exc:
        raw_path.write_text(f"negative_profile_fallback\n{exc}\n", encoding="utf-8")
        parsed = build_template_match_negative_profile(original, _width, _height)
        parsed["fallback_reason"] = f"negative_profile_failed_open: {exc}"
        parsed["template_match_fallback"] = bool(parsed.get("character_tracks"))
    parsed = _correct_fraction_times(parsed, duration)
    parsed = _repair_degenerate_bands(parsed)
    parsed_path.write_text(json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"raw": str(raw_path), "profile": str(parsed_path)}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
