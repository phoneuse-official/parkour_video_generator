#!/usr/bin/env python3

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path

from app.config import ENV_FILE
from app.extraction_policy import must_cut_policy_block, preserve_policy_block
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


SOURCE_ADMISSION_REVIEW_WIDTH = 540
SOURCE_ADMISSION_SEMANTIC_ATTEMPTS = 2


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--content-end-sec", type=float)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument(
        "--fallback-models",
        default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview",
    )
    return parser.parse_args()


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def _source_binding(path: Path) -> dict[str, object]:
    if not path.is_file() or path.stat().st_size <= 0:
        raise RuntimeError("Remix source-admission input is missing or empty.")
    before = path.stat()
    digest = _sha256(path)
    after = path.stat()
    if before.st_size != after.st_size or before.st_mtime_ns != after.st_mtime_ns:
        raise RuntimeError("Remix source changed while its admission binding was captured.")
    return {"sourceSha256": digest, "sourceBytes": after.st_size}


def _assert_source_unchanged(
    source: Path,
    expected: dict[str, object],
    *,
    stage: str,
) -> None:
    if _source_binding(source) != expected:
        raise RuntimeError(
            f"Remix source changed {stage}; refusing to bind an admission verdict "
            "to pixels the provider did not review."
        )


def build_prompt(content_duration_sec: float) -> list[dict[str, object]]:
    required_sec = required_clean_broll_sec(content_duration_sec)
    must_cut_policy = must_cut_policy_block()
    preserve_policy = preserve_policy_block()
    prompt = (
        "You are the admission reviewer for a vertical-video Remix pipeline. "
        "Review the entire supplied source-content clip. The later compositor can preserve only "
        "meaningful source B-roll that can be isolated with one or more axis-aligned rectangles "
        "or circles, then place those clean crops over a new Minecraft background with new Peter "
        "and Stewie character assets. It may omit dirty or difficult intervals entirely. "
        f"{must_cut_policy} "
        f"{preserve_policy} "
        "Judge layer membership, not object category. Text, labels, charts, UI, captions, people, "
        "animals, cartoon characters, and game-like imagery naturally inside the subject footage "
        "are valid B-roll content. A person appearing inside a news clip, product demo, street scene, "
        "or documentary shot is not a face/reaction leak merely because a face is visible. Gameplay "
        "or a HUD that is itself the topic is not template gameplay. Text that belongs inside a slide, "
        "screenshot, chart, app, webpage, or sign is not a template subtitle. Reject those things only "
        "when temporal and spatial evidence shows they belong to the recurring template layer or source "
        "creator self-promotion outside the true content panel. "
        "Inspect every proposed clean interval for source-creator and source-editor/tool watermarks, "
        "including faint marks burned into a content panel. A watermark is a stable overlay that remains "
        "unchanged in the same screen position across different content frames and is unrelated to the "
        "depicted subject. A word that names, labels, or describes the depicted object is content, not a "
        "watermark. For example, Pikachu shown with Pikachu footage and Caterpie shown with Caterpie footage "
        "are intrinsic subject labels; their changing with the depicted Pokemon proves they are not one "
        "persistent watermark. Text that moves or changes with the subject/panel is also intrinsic. Exclude "
        "a dirty portion only when the overlay-layer evidence is affirmative; never infer a watermark merely "
        "from faint text, a corner position, an @-like glyph, or a word resembling a brand/tool name. "
        "Perspective/skewed panels, panels that continuously scale/slide/rotate, nested gameplay, "
        "and multi-layer collages are usable only for stable intervals where a clean static crop "
        "really exists. A source may still PASS when some intervals are unusable, provided the "
        "remaining clean isolated material is sufficient. "
        f"The content duration is {content_duration_sec:.3f}s and at least {required_sec:.3f}s of "
        "clean extractable source B-roll is required. Estimate usable duration conservatively. "
        "For every proposed clean segment, explicitly record what the source content is, whether "
        "text/people/game-like imagery is intrinsic to that content, which recurring template layers "
        "were excluded, and the result of a dedicated creator/editor watermark check. Also provide "
        "the precise usable crop geometry for that segment. regionsKeyframes must contain the "
        "tight axis-aligned source-content rectangles/circles at the exact segment start, at every "
        "meaningful geometry change, and again at end-0.001 seconds. Every keyframe must include "
        "non-empty contentBoundaryEvidence describing the visible boundary used for that crop. "
        "A stable crop therefore still needs at least two anchored keyframes; a single sample or "
        "a first sample after the segment start is never auto-applicable. "
        "Coordinates are normalized 0..1 against the full source frame. A region must include the "
        "complete depicted source content, including intrinsic UI, labels, people, Pokemon names, "
        "or game HUD, while excluding only proven recurring template layers. Do not return a crop "
        "merely around one word, button, face, or subpanel when the full B-roll panel is visible. "
        "Set geometryConfidence below 80 if the boundary is not stable enough to apply without human "
        "review, and explain the visible content boundary in contentBoundaryEvidence. "
        "For every blocking reason of type embedded_watermark, embedded_subtitles, "
        "template_character_or_face, template_gameplay, or template_only, include layerEvidence with observedPixels, "
        "screenPosition, temporalBehavior, intrinsicToDepictedSubject (boolean), recurringTemplateLayer "
        "(boolean), and sameOverlayAcrossDifferentContentFrames (boolean). A semantic template reason is "
        "valid only when intrinsicToDepictedSubject=false and recurringTemplateLayer=true; a watermark also "
        "requires sameOverlayAcrossDifferentContentFrames=true. If those facts cannot be proven, preserve "
        "the interval as possible source material instead of listing that blocking reason. "
        "List every clean usable interval in cleanSegments. The sum of those exact intervals is "
        "the authoritative clean-duration claim; do not hide unusable gaps inside a broad span. "
        "Return strict JSON only: "
        '{"admissible":true,"confidence":95,"cleanExtractableBrollSecEstimate":12.5,'
        '"cleanSegments":[{"start":2.0,"end":6.5,"content":"product demo with a person",'
        '"intrinsicContent":"person and UI text belong to the demo",'
        '"excludedTemplateLayers":["subtitle band","gameplay","Peter"],'
        '"watermarkCheck":"none visible","geometryConfidence":94,'
        '"regionsKeyframes":[{"t":2.0,"regionsNorm":[{"shape":"rect","x":0.08,"y":0.06,"w":0.84,"h":0.52}],'
        '"contentBoundaryEvidence":"complete product-demo window; template begins below it"},'
        '{"t":6.499,"regionsNorm":[{"shape":"rect","x":0.08,"y":0.06,"w":0.84,"h":0.52}],'
        '"contentBoundaryEvidence":"same complete window at the final frame"}]}],"summary":"short",'
        '"blockingReasons":[{"type":"embedded_watermark|embedded_subtitles|'
        'perspective_or_animated_panel|template_only|template_gameplay|template_character_or_face|insufficient_clean_broll|other",'
        '"start":0.0,"end":1.0,"description":"short","layerEvidence":{"observedPixels":"exact visible content",'
        '"screenPosition":"where it appears","temporalBehavior":"how it behaves across frames",'
        '"intrinsicToDepictedSubject":false,"recurringTemplateLayer":true,'
        '"sameOverlayAcrossDifferentContentFrames":true}}]}. '
        "Set admissible=false if the clean estimate is below the required duration."
    )
    return [{"type": "text", "text": prompt}]


def main() -> int:
    args = parse_args()
    source = Path(args.source)
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    source_binding = _source_binding(source)
    duration, _width, _height, _fps = video_duration(source)
    _assert_source_unchanged(source, source_binding, stage="while duration was probed")
    content_end = min(duration, max(0.0, float(args.content_end_sec or duration)))
    if content_end <= 0.5:
        raise RuntimeError("Source content duration is too short for Remix admission.")

    review = work_dir / (
        "source_admissibility_review_"
        f"{str(source_binding['sourceSha256'])[:16]}.mp4"
    )
    # This script is invoked only when the hash-bound decision cache missed.
    # Always rebuild the review clip as well; reusing a same-path clip after
    # creator sanitization or source replacement would review stale pixels and
    # then bind that verdict to the new source hash.
    extract_clip(
        source,
        review,
        0.0,
        content_end,
        scale_width=SOURCE_ADMISSION_REVIEW_WIDTH,
    )
    _assert_source_unchanged(source, source_binding, stage="while the review clip was built")

    env_values = read_env_file(ENV_FILE)
    api_base = os.getenv("HEYTOKEN_API_BASE") or env_values.get("HEYTOKEN_API_BASE", "")
    api_key = os.getenv("HEYTOKEN_API_KEY") or env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini API credentials are missing for source suitability preflight.")
    raw = ""
    normalized: dict[str, object] = {}
    evidence_feedback = ""
    for semantic_attempt in range(1, SOURCE_ADMISSION_SEMANTIC_ATTEMPTS + 1):
        content = build_prompt(content_end)
        if evidence_feedback:
            content.append(
                {
                    "type": "text",
                    "text": (
                        "The previous answer was rejected because its semantic exclusion evidence "
                        f"was incomplete or contradictory: {evidence_feedback}. Re-review the pixels "
                        "from scratch. Do not preserve the prior classification merely to stay consistent."
                    ),
                }
            )
        content.append(
            {"type": "text", "text": "Reference: complete source-content clip (hard ad excluded)."}
        )
        content.append(video_content(review, api_base=api_base))
        _assert_source_unchanged(
            source,
            source_binding,
            stage="before the provider admission call",
        )
        raw = chat_completion(
            content,
            api_base,
            api_key,
            model_sequence(args.model, args.fallback_models),
            timeout_sec=90,
            max_attempts=1,
            temperature=0.0,
            stage="source_admissibility",
        )
        _assert_source_unchanged(
            source,
            source_binding,
            stage="during the provider admission call",
        )
        (work_dir / f"source_admissibility_raw_attempt_{semantic_attempt}.txt").write_text(
            raw,
            encoding="utf-8",
        )
        normalized = normalize_source_admissibility(
            extract_json(raw),
            content_duration_sec=content_end,
        )
        evidence_errors = [str(item) for item in list(normalized.get("evidenceErrors") or [])]
        if not evidence_errors:
            break
        evidence_feedback = "; ".join(evidence_errors)[:1600]
    (work_dir / "source_admissibility_raw.txt").write_text(raw, encoding="utf-8")
    _assert_source_unchanged(
        source,
        source_binding,
        stage="before the admission verdict was persisted",
    )
    normalized.update(
        {
            **source_binding,
            "contentEndSec": round(content_end, 3),
        }
    )
    output = work_dir / "source_admissibility.json"
    output.write_text(json.dumps(normalized, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"report": str(output), "decision": normalized}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
