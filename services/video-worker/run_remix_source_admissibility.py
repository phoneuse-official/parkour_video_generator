#!/usr/bin/env python3

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path

from app.config import ENV_FILE
from app.remix_source_admissibility import normalize_source_admissibility, required_clean_broll_sec
from app.video_case_loop import (
    chat_completion,
    extract_clip,
    extract_json,
    model_sequence,
    read_env_file,
    video_content,
    video_duration,
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--content-end-sec", type=float)
    parser.add_argument("--model", default="gemini-3.1-pro-preview")
    parser.add_argument(
        "--fallback-models",
        default="gemini-3.1-flash-lite-preview,gemini-3-flash-preview",
    )
    return parser.parse_args()


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def build_prompt(content_duration_sec: float) -> list[dict[str, object]]:
    required_sec = required_clean_broll_sec(content_duration_sec)
    prompt = (
        "You are the admission reviewer for a vertical-video Remix pipeline. "
        "Review the entire supplied source-content clip. The later compositor can preserve only "
        "meaningful source B-roll that can be isolated with one or more axis-aligned rectangles "
        "or circles, then place those clean crops over a new Minecraft background with new Peter "
        "and Stewie character assets. It may omit dirty or difficult intervals entirely. "
        "Do not count the source video's template gameplay, source subtitles, source Peter/Stewie, "
        "faces, reaction overlays, creator handles, creator watermarks, or decorative background "
        "as usable B-roll. Text and people genuinely inside a product screenshot may count only "
        "when they are the actual informational material and carry no source-creator identity. "
        "Perspective/skewed panels, panels that continuously scale/slide/rotate, nested gameplay, "
        "and multi-layer collages are usable only for stable intervals where a clean static crop "
        "really exists. A source may still PASS when some intervals are unusable, provided the "
        "remaining clean isolated material is sufficient. "
        f"The content duration is {content_duration_sec:.3f}s and at least {required_sec:.3f}s of "
        "clean extractable source B-roll is required. Estimate usable duration conservatively. "
        "List every clean usable interval in cleanSegments. The sum of those exact intervals is "
        "the authoritative clean-duration claim; do not hide unusable gaps inside a broad span. "
        "Return strict JSON only: "
        '{"admissible":true,"confidence":95,"cleanExtractableBrollSecEstimate":12.5,'
        '"cleanSegments":[{"start":2.0,"end":6.5}],"summary":"short",'
        '"blockingReasons":[{"type":"embedded_watermark|embedded_subtitles|'
        'perspective_or_animated_panel|nested_gameplay|character_or_face|insufficient_clean_broll|other",'
        '"start":0.0,"end":1.0,"description":"short"}]}. '
        "Set admissible=false if the clean estimate is below the required duration."
    )
    return [{"type": "text", "text": prompt}]


def main() -> int:
    args = parse_args()
    source = Path(args.source)
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    duration, _width, _height, _fps = video_duration(source)
    content_end = min(duration, max(0.0, float(args.content_end_sec or duration)))
    if content_end <= 0.5:
        raise RuntimeError("Source content duration is too short for Remix admission.")

    review = work_dir / "source_admissibility_review.mp4"
    # This script is invoked only when the hash-bound decision cache missed.
    # Always rebuild the review clip as well; reusing a same-path clip after
    # creator sanitization or source replacement would review stale pixels and
    # then bind that verdict to the new source hash.
    extract_clip(source, review, 0.0, content_end, scale_width=320)

    env_values = read_env_file(ENV_FILE)
    api_base = os.getenv("HEYTOKEN_API_BASE") or env_values.get("HEYTOKEN_API_BASE", "")
    api_key = os.getenv("HEYTOKEN_API_KEY") or env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini API credentials are missing for source suitability preflight.")
    content = build_prompt(content_end)
    content.append({"type": "text", "text": "Reference: complete source-content clip (hard ad excluded)."})
    content.append(video_content(review, api_base=api_base))
    raw = chat_completion(
        content,
        api_base,
        api_key,
        model_sequence(args.model, args.fallback_models),
        timeout_sec=90,
        max_attempts=3,
        temperature=0.0,
    )
    (work_dir / "source_admissibility_raw.txt").write_text(raw, encoding="utf-8")
    normalized = normalize_source_admissibility(
        extract_json(raw),
        content_duration_sec=content_end,
    )
    normalized.update(
        {
            "sourceSha256": _sha256(source),
            "sourceBytes": source.stat().st_size,
            "contentEndSec": round(content_end, 3),
        }
    )
    output = work_dir / "source_admissibility.json"
    output.write_text(json.dumps(normalized, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"report": str(output), "decision": normalized}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
