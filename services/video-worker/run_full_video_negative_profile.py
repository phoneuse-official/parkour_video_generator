#!/usr/bin/env python3

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
import time
from pathlib import Path

import cv2
import numpy as np

from app.config import ENV_FILE, ORIGINAL_PETER_TEMPLATE, ORIGINAL_STEWIE_TEMPLATE, PIPELINE_ROOT
from app.extraction_policy import must_cut_policy_block
from app.negative_profile import (
    NEGATIVE_PROFILE_CONTRACT_VERSION,
    NEGATIVE_PROFILE_EVIDENCE_POLICY_VERSION,
    file_sha256,
    track_has_structural_template_evidence,
)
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
        "Your job in this pass is to identify ONLY the recurring OUTER-template subtitle layer and recurring OUTER-template character/floating-head layer. "
        "Do NOT try to solve the full background video boundary here; later planning/review passes handle the generic background layer. "
        "Layer membership, not object category, controls the decision. Do NOT identify source-material-internal text, people, cartoons, gameplay, HUDs, UI, product words, brand/domain names, labels, or captions. "
        "Pokemon names such as Pikachu or Caterpie, faint/light text, subtitles inside a depicted clip, people shown by the source, and gameplay/HUD that is itself the depicted subject are source-intrinsic and MUST stay. "
        "A single frame, a familiar category, a corner/bottom position, faint text, or a brand-like word is NEVER proof of an outer template layer. "
        "Only identify an overlay after observing it on at least THREE DIFFERENT depicted-content frames at different timestamps, at the same full-frame geometry, and with either the same pixels recurring across those different contents or motion demonstrably independent from the depicted source window. "
        "The evidence must also explain why the layer is outside and independent from the depicted source window. If that cannot be proven, omit the track and let later QA preserve/review it. "
        "For subtitle tracks, capture the recurring animated subtitle band/location, not the exact words. "
        "For character tracks, capture cartoon cutouts, floating heads, and reaction overlays when they belong to the template layer. "
        "If the recurring character is Peter Griffin/Peter-like, label it exactly \"peter\". "
        "If the recurring character is Stewie/Stewie-like, label it exactly \"stewie\". "
        "If Peter and Stewie alternate as speakers, return separate time ranges for each visible speaker; do not merge them into one generic character track. "
        "Use label \"character\" only when the character identity is genuinely unknown. "
        "Return normalized coordinates relative to the full frame. "
        f"band_norm MUST be the actual bounding band of the recurring subtitle layer with non-zero w and h — never zeros. All start/end values MUST be timestamps in SECONDS between 0 and {duration:.2f} — never fractions of the duration. "
        "Return strict JSON only with this schema (all evidence fields are mandatory for every returned track): "
        '{"timeUnit":"seconds","subtitle_tracks":[{"start":0.0,"end":12.5,"confidence":100,"style":"short","band_norm":{"x":0.14,"y":0.42,"w":0.72,"h":0.16},"templateEvidence":{"method":"cross_content_temporal","layerMembership":"outer_recurring_template","categoryOnlyBasis":false,"sourceIntrinsicRuledOut":true,"sourceIntrinsicReason":"outside the depicted source window and persists while depicted content changes","independentFromDepictedSourceWindow":true,"sameFullFrameGeometry":true,"samePixelsAcrossContentFrames":false,"independentMotionFromSource":true,"observations":[{"timeSec":1.0,"contentSignature":"distinct depicted content A","geometryObserved":true},{"timeSec":5.0,"contentSignature":"distinct depicted content B","geometryObserved":true},{"timeSec":10.0,"contentSignature":"distinct depicted content C","geometryObserved":true}]}}],"character_tracks":[{"start":3.0,"end":27.5,"confidence":100,"label":"peter|stewie|character","regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0}],"templateEvidence":{"method":"cross_content_temporal","layerMembership":"outer_recurring_template","categoryOnlyBasis":false,"sourceIntrinsicRuledOut":true,"sourceIntrinsicReason":"registered-looking character is outside and independent from changing depicted source content","independentFromDepictedSourceWindow":true,"sameFullFrameGeometry":true,"samePixelsAcrossContentFrames":true,"independentMotionFromSource":false,"observations":[{"timeSec":3.0,"contentSignature":"distinct depicted content A","geometryObserved":true},{"timeSec":9.0,"contentSignature":"distinct depicted content B","geometryObserved":true},{"timeSec":18.0,"contentSignature":"distinct depicted content C","geometryObserved":true}]}}]}. '
        "If a layer is absent, return an empty array for it."
    )
    return [{"type": "text", "text": prompt}]


def _correct_fraction_times(parsed: dict[str, object], duration: float) -> dict[str, object]:
    """Never guess ambiguous time units for a destructive negative mask.

    Older code silently multiplied 0..1 values by duration.  That could turn a
    genuine first-second observation into a whole-video cutting track.  The v2
    contract requires explicit seconds and lets malformed output fail closed.
    """
    if isinstance(parsed, dict) and parsed.get("timeUnit") != "seconds":
        parsed["time_unit_rejected"] = True
    return parsed


def _repair_degenerate_bands(parsed: dict[str, object]) -> dict[str, object]:
    """Mark degenerate subtitle geometry; never invent a destructive band.

    A genre-default crop can cut valid UI/text from the depicted source.  The
    v2 finalizer rejects these tracks instead of repairing them.
    """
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
            track["band_rejected"] = True
            parsed["degenerate_band_rejected"] = True
    return parsed


def _finite_number(value: object) -> float | None:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _normalized_rect(payload: object) -> dict[str, object] | None:
    if not isinstance(payload, dict):
        return None
    values = {key: _finite_number(payload.get(key)) for key in ("x", "y", "w", "h")}
    if any(value is None for value in values.values()):
        return None
    x = float(values["x"])
    y = float(values["y"])
    w = float(values["w"])
    h = float(values["h"])
    if not (0.0 <= x < 1.0 and 0.0 <= y < 1.0 and 0.01 < w <= 1.0 and 0.01 < h <= 1.0):
        return None
    if x + w > 1.001 or y + h > 1.001:
        return None
    return {"x": round(x, 6), "y": round(y, 6), "w": round(w, 6), "h": round(h, 6)}


def _normalized_character_region(payload: object) -> dict[str, object] | None:
    if not isinstance(payload, dict):
        return None
    shape = str(payload.get("shape") or "rect")
    if shape == "rect":
        rect = _normalized_rect(payload)
        return {"shape": "rect", **rect} if rect else None
    if shape != "circle":
        return None
    values = {key: _finite_number(payload.get(key)) for key in ("cx", "cy", "r")}
    if any(value is None for value in values.values()):
        return None
    cx = float(values["cx"])
    cy = float(values["cy"])
    radius = float(values["r"])
    if not (0.0 <= cx <= 1.0 and 0.0 <= cy <= 1.0 and 0.01 < radius <= 1.0):
        return None
    if cx - radius < -0.001 or cy - radius < -0.001 or cx + radius > 1.001 or cy + radius > 1.001:
        return None
    return {"shape": "circle", "cx": round(cx, 6), "cy": round(cy, 6), "r": round(radius, 6)}


def _track_window(track: dict[str, object], duration: float) -> tuple[float, float] | None:
    start = _finite_number(track.get("start"))
    end = _finite_number(track.get("end"))
    confidence = _finite_number(track.get("confidence"))
    if start is None or end is None or confidence is None:
        return None
    if start < 0.0 or end <= start or end > duration + 0.05 or confidence < 85.0:
        return None
    evidence = track.get("templateEvidence")
    if not isinstance(evidence, dict) or not track_has_structural_template_evidence(track):
        return None
    for observation in evidence.get("observations") or []:
        timestamp = _finite_number(observation.get("timeSec")) if isinstance(observation, dict) else None
        if timestamp is None or timestamp < start - 0.05 or timestamp > end + 0.05:
            return None
    return round(start, 3), round(min(duration, end), 3)


def build_source_binding(original: Path, duration: float, width: int, height: int) -> dict[str, object]:
    return {
        "sha256": file_sha256(original),
        "bytes": original.stat().st_size,
        "durationSec": round(duration, 3),
        "width": int(width),
        "height": int(height),
    }


def finalize_negative_profile(
    parsed: dict[str, object],
    *,
    duration: float,
    source_binding: dict[str, object],
    producer: str,
) -> dict[str, object]:
    """Normalize provider output into the fail-closed v2 cutting contract."""
    rejected: list[dict[str, object]] = []
    clean_subtitles: list[dict[str, object]] = []
    clean_characters: list[dict[str, object]] = []
    time_unit_ok = parsed.get("timeUnit") == "seconds"

    for index, candidate in enumerate(parsed.get("subtitle_tracks") or []):
        reason = "invalid_track"
        if isinstance(candidate, dict) and time_unit_ok:
            window = _track_window(candidate, duration)
            band = _normalized_rect(candidate.get("band_norm"))
            if window is not None and band is not None and candidate.get("band_rejected") is not True:
                clean_subtitles.append(
                    {
                        **candidate,
                        "start": window[0],
                        "end": window[1],
                        "band_norm": band,
                    }
                )
                continue
            reason = "missing_cross_content_evidence_or_invalid_geometry"
        elif not time_unit_ok:
            reason = "time_unit_not_explicit_seconds"
        rejected.append({"kind": "subtitle", "index": index, "reason": reason})

    for index, candidate in enumerate(parsed.get("character_tracks") or []):
        reason = "invalid_track"
        if isinstance(candidate, dict) and time_unit_ok:
            window = _track_window(candidate, duration)
            label = str(candidate.get("label") or "character").lower()
            regions = [
                normalized
                for region in candidate.get("regions_norm") or []
                if (normalized := _normalized_character_region(region)) is not None
            ]
            if window is not None and label in {"peter", "stewie", "character"} and regions:
                clean_characters.append(
                    {
                        **candidate,
                        "start": window[0],
                        "end": window[1],
                        "label": label,
                        "regions_norm": regions,
                    }
                )
                continue
            reason = "missing_cross_content_evidence_or_invalid_geometry"
        elif not time_unit_ok:
            reason = "time_unit_not_explicit_seconds"
        rejected.append({"kind": "character", "index": index, "reason": reason})

    return {
        "contractVersion": NEGATIVE_PROFILE_CONTRACT_VERSION,
        "evidencePolicyVersion": NEGATIVE_PROFILE_EVIDENCE_POLICY_VERSION,
        "producer": producer,
        "timeUnit": "seconds",
        "sourceBinding": source_binding,
        "subtitle_tracks": clean_subtitles,
        "character_tracks": clean_characters,
        "rejectedTracks": rejected,
        "failSafeRetainedCount": len(rejected),
    }


def registered_track_context_observations(
    original: Path,
    track: object,
    *,
    width: int,
    height: int,
) -> list[dict[str, object]]:
    """Prove a registered asset recurs across genuinely different content.

    The registered character rectangle is masked before hashing/comparing, so
    the difference must come from the surrounding depicted video rather than
    from the character asset that caused the match.
    """
    start = float(getattr(track, "start"))
    end = float(getattr(track, "end"))
    first = int(math.ceil(start + 0.05))
    last = int(math.floor(end - 0.05))
    sample_times = [float(value) for value in range(first, last + 1)]
    if len(sample_times) > 12:
        indexes = np.linspace(0, len(sample_times) - 1, num=12, dtype=int)
        sample_times = [sample_times[int(index)] for index in indexes]
    if len(sample_times) < 3:
        return []

    x0 = max(0, min(width - 1, int(getattr(track, "x"))))
    y0 = max(0, min(height - 1, int(getattr(track, "y"))))
    x1 = max(x0 + 1, min(width, x0 + int(getattr(track, "w"))))
    y1 = max(y0 + 1, min(height, y0 + int(getattr(track, "h"))))
    cap = cv2.VideoCapture(str(original))
    representatives: list[np.ndarray] = []
    observations: list[dict[str, object]] = []
    try:
        for timestamp in sample_times:
            cap.set(cv2.CAP_PROP_POS_MSEC, timestamp * 1000.0)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            gray[y0:y1, x0:x1] = 127
            context = cv2.resize(gray, (48, 48), interpolation=cv2.INTER_AREA)
            if representatives:
                differences = [float(np.mean(cv2.absdiff(context, prior))) for prior in representatives]
                min_change = min(differences)
                if min_change < 4.0:
                    continue
            else:
                min_change = 0.0
            representatives.append(context)
            observations.append(
                {
                    "timeSec": round(timestamp, 3),
                    "contentSignature": hashlib.sha256(context.tobytes()).hexdigest(),
                    "contextChangeScore": round(min_change, 3),
                    "characterRegionMasked": True,
                }
            )
            if len(observations) >= 3:
                break
    finally:
        cap.release()
    return observations if len(observations) >= 3 else []


def build_template_match_negative_profile(original: Path, width: int, height: int) -> dict[str, object]:
    tracks: list[dict[str, object]] = []
    assets = {
        "peter": Path(ORIGINAL_PETER_TEMPLATE),
        "stewie": Path(ORIGINAL_STEWIE_TEMPLATE),
    }

    def template_evidence(label: str, track: object) -> dict[str, object] | None:
        asset = assets[label]
        track_duration = float(getattr(track, "end")) - float(getattr(track, "start"))
        # The detector samples once per second. Short tracks can be backed by a
        # single frame and are intentionally discarded. Three different
        # surrounding-content observations are required as a second proof.
        matched_samples = max(1, int(math.floor(max(0.0, track_duration - 0.95))) + 1)
        observations = registered_track_context_observations(
            original,
            track,
            width=width,
            height=height,
        )
        if matched_samples < 3 or len(observations) < 3:
            return None
        return {
            "method": "registered_template_asset_match",
            "layerMembership": "outer_recurring_template",
            "categoryOnlyBasis": False,
            "sourceIntrinsicRuledOut": True,
            "sourceIntrinsicReason": "multi-frame pixel/edge match against a registered outer-template asset",
            "independentFromDepictedSourceWindow": True,
            "sameFullFrameGeometry": True,
            "samePixelsAcrossContentFrames": True,
            "independentMotionFromSource": False,
            "registeredAssetSha256": file_sha256(asset),
            "detector": "one_hz_multiscale_registered_asset_match",
            "matchedSampleCount": matched_samples,
            "differentContentFrameCount": len(observations),
            "contextObservations": observations,
        }

    try:
        for track in detect_peter_tracks(str(original), str(ORIGINAL_PETER_TEMPLATE)):
            evidence = template_evidence("peter", track)
            if evidence is None:
                continue
            tracks.append(
                {
                    "start": round(float(track.start), 3),
                    "end": round(float(track.end), 3),
                    "confidence": 85,
                    "label": "peter",
                    "templateEvidence": evidence,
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
            evidence = template_evidence("stewie", track)
            if evidence is None:
                continue
            tracks.append(
                {
                    "start": round(float(track.start), 3),
                    "end": round(float(track.end), 3),
                    "confidence": 85,
                    "label": "stewie",
                    "templateEvidence": evidence,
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
        "timeUnit": "seconds",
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
    source_binding = build_source_binding(original, duration, _width, _height)

    raw_path = work_dir / f"{original.stem}_negative_profile_raw.txt"
    parsed_path = work_dir / f"{original.stem}_negative_profile.json"

    if not _use_llm_negative_profile():
        raw_profile = build_template_match_negative_profile(original, _width, _height)
        parsed = finalize_negative_profile(
            raw_profile,
            duration=duration,
            source_binding=source_binding,
            producer="registered_template_match_fallback",
        )
        parsed["fallback_reason"] = "negative_profile_llm_disabled"
        parsed["template_match_fallback"] = True
        if original.stat().st_size != int(source_binding["bytes"]) or file_sha256(original) != source_binding["sha256"]:
            raise RuntimeError("Original source changed while building the negative profile; refusing stale evidence")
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

    # A source-bound cache key prevents a same-named replacement source from
    # inheriting stale review pixels and therefore stale cutting evidence.
    review_video = work_dir / f"{original.stem}_negative_profile_review_{str(source_binding['sha256'])[:16]}.mp4"
    if not review_video.exists() or review_video.stat().st_size < 1024:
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
        if not isinstance(parsed, dict):
            raise RuntimeError("negative profile response must be a JSON object")
        parsed = _correct_fraction_times(parsed, duration)
        parsed = _repair_degenerate_bands(parsed)
        parsed = finalize_negative_profile(
            parsed,
            duration=duration,
            source_binding=source_binding,
            producer="llm_cross_content_temporal_review",
        )
    except Exception as exc:
        raw_path.write_text(f"negative_profile_fallback\n{exc}\n", encoding="utf-8")
        fallback = build_template_match_negative_profile(original, _width, _height)
        parsed = finalize_negative_profile(
            fallback,
            duration=duration,
            source_binding=source_binding,
            producer="registered_template_match_fallback",
        )
        parsed["fallback_reason"] = f"negative_profile_failed_open: {exc}"
        parsed["template_match_fallback"] = bool(parsed.get("character_tracks"))
    if original.stat().st_size != int(source_binding["bytes"]) or file_sha256(original) != source_binding["sha256"]:
        raise RuntimeError("Original source changed while building the negative profile; refusing stale evidence")
    parsed_path.write_text(json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"raw": str(raw_path), "profile": str(parsed_path)}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
