#!/usr/bin/env python3

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import cv2

from app.config import CASE_LEARNING_MEMORY, ENV_FILE
from app.case_learning import build_learning_prompt_block
from app.extraction_policy import must_cut_policy_block, preserve_policy_block
from app.negative_profile import build_negative_profile_prompt_block
from app.video_case_loop import (
    chat_completion,
    draw_regions_on_frame,
    extract_clip,
    extract_json,
    model_sequence,
    read_env_file,
    resolve_action_at,
    video_content,
    video_duration,
)


TARGETED_AUDIT_CONTRACT_VERSION = 1
TARGETED_AUDIT_DURATION_TOLERANCE_SEC = 0.15
TARGETED_AUDIT_TAIL_DECODE_WINDOW_SEC = 1.0


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _decode_video_through(
    path: Path,
    *,
    duration_sec: float,
    fps: float,
    required_through_sec: float,
    continuous_from_start: bool,
    label: str,
) -> None:
    """Prove successful continuous decoding through the required timestamp."""

    tolerance = max(TARGETED_AUDIT_DURATION_TOLERANCE_SEC, 3.0 / max(fps, 1.0))
    decode_start = (
        0.0
        if continuous_from_start
        else max(0.0, required_through_sec - TARGETED_AUDIT_TAIL_DECODE_WINDOW_SEC)
    )

    def decode(start_sec: float) -> float:
        cap = cv2.VideoCapture(str(path))
        try:
            if not cap.isOpened():
                return 0.0
            if start_sec > 0.0 and not cap.set(cv2.CAP_PROP_POS_MSEC, start_sec * 1000.0):
                return 0.0
            decoded_frames = 0
            decoded_through = 0.0
            while True:
                ok, frame = cap.read()
                if not ok or frame is None or getattr(frame, "size", 0) <= 0:
                    break
                decoded_frames += 1
                by_frame = float(cap.get(cv2.CAP_PROP_POS_FRAMES) or 0.0) / fps
                by_time = float(cap.get(cv2.CAP_PROP_POS_MSEC) or 0.0) / 1000.0
                decoded_through = max(decoded_through, by_frame, by_time)
            return decoded_through if decoded_frames else 0.0
        finally:
            cap.release()

    decoded_through = decode(decode_start)
    # Some valid codecs do not support timestamp seeks. Fall back to a true
    # start-to-tail scan rather than accepting or rejecting on seek behavior.
    if decoded_through + tolerance < required_through_sec and decode_start > 0.0:
        decoded_through = decode(0.0)
    if decoded_through + tolerance < required_through_sec:
        raise RuntimeError(
            f"Targeted audit {label} decodes only through {decoded_through:.3f}s, "
            f"short of required {required_through_sec:.3f}s (metadata {duration_sec:.3f}s)."
        )


def _validated_media_duration(
    path: Path,
    *,
    label: str,
    required_through_sec: float | None = None,
    continuous_from_start: bool = False,
) -> float:
    """Return duration only after decoding through the required media tail."""

    try:
        duration, width, height, fps = video_duration(path)
    except Exception as exc:
        raise RuntimeError(
            f"Targeted audit {label} is not a decodable video: {path}"
        ) from exc
    if (
        not isinstance(duration, (int, float))
        or not isinstance(fps, (int, float))
        or not (float(duration) > 0.0)
        or not (float(fps) > 0.0)
        or int(width) <= 0
        or int(height) <= 0
    ):
        raise RuntimeError(
            f"Targeted audit {label} has invalid video metadata: {path}"
        )
    duration_sec = round(float(duration), 3)
    required_through = (
        duration_sec
        if required_through_sec is None
        else max(0.0, float(required_through_sec))
    )
    if required_through > duration_sec + TARGETED_AUDIT_DURATION_TOLERANCE_SEC:
        raise RuntimeError(
            f"Targeted audit {label} metadata duration {duration_sec:.3f}s is shorter "
            f"than required {required_through:.3f}s."
        )
    _decode_video_through(
        path,
        duration_sec=duration_sec,
        fps=float(fps),
        required_through_sec=required_through,
        continuous_from_start=continuous_from_start,
        label=label,
    )
    return duration_sec


def validate_provider_review_clip(
    path: Path,
    *,
    expected_duration_sec: float,
    label: str,
) -> None:
    """Require the exact provider-facing clip to decode across its full window."""

    _validated_media_duration(
        path,
        label=label,
        required_through_sec=expected_duration_sec,
        continuous_from_start=True,
    )


def assert_media_covers_focus(
    binding: dict[str, object],
    *,
    focus_start: float,
    focus_end: float,
) -> None:
    """Reject a verdict whose requested window is outside reviewed media."""

    start = max(0.0, float(focus_start))
    end = max(0.0, float(focus_end))
    original_duration = float(binding.get("originalDurationSec") or 0.0)
    processed_duration = float(binding.get("processedDurationSec") or 0.0)
    if end <= start or end > original_duration + TARGETED_AUDIT_DURATION_TOLERANCE_SEC:
        raise RuntimeError(
            "Targeted audit focus is not covered by the original video duration."
        )
    if end > processed_duration + TARGETED_AUDIT_DURATION_TOLERANCE_SEC:
        raise RuntimeError(
            "Targeted audit processed video is shorter than the reviewed focus window."
        )


def capture_artifact_binding(
    *,
    original: Path,
    plan: Path,
    processed: Path,
    negative_profile: Path | None = None,
    manual_region_evidence: Path | None = None,
) -> dict[str, object]:
    """Hash the exact provider inputs and reject a file changing mid-read."""

    binding: dict[str, object] = {}
    inputs: list[tuple[str, str, Path]] = [
        ("original", "original", original),
        ("plan", "plan", plan),
        ("processed", "processed", processed),
    ]
    if negative_profile is not None:
        inputs.append(("negative profile", "negativeProfile", negative_profile))
    if manual_region_evidence is not None:
        inputs.append(("manual region evidence", "manualEvidence", manual_region_evidence))
    for label, prefix, path in inputs:
        if not path.is_file() or path.stat().st_size <= 0:
            raise RuntimeError(f"Targeted audit {label} input is missing or empty: {path}")
        before = path.stat()
        media_duration = (
            _validated_media_duration(path, label=label)
            if prefix in {"original", "processed"}
            else None
        )
        digest = _sha256(path)
        after = path.stat()
        if (
            before.st_size != after.st_size
            or before.st_mtime_ns != after.st_mtime_ns
        ):
            raise RuntimeError(
                f"Targeted audit {label} input changed while it was being hashed."
            )
        binding[f"{prefix}Sha256"] = digest
        binding[f"{prefix}Bytes"] = after.st_size
        if media_duration is not None:
            binding[f"{prefix}DurationSec"] = media_duration
    return binding


def assert_artifact_binding_unchanged(
    expected: dict[str, object],
    *,
    original: Path,
    plan: Path,
    processed: Path,
    negative_profile: Path | None = None,
    manual_region_evidence: Path | None = None,
    stage: str,
) -> None:
    actual = capture_artifact_binding(
        original=original,
        plan=plan,
        processed=processed,
        negative_profile=negative_profile,
        manual_region_evidence=manual_region_evidence,
    )
    if actual != expected:
        raise RuntimeError(
            "Targeted audit inputs changed "
            f"{stage}; refusing to bind the provider verdict to unreviewed artifacts."
        )


def review_artifact_key(
    artifact_binding: dict[str, object],
    *,
    focus_start: float,
    focus_end: float,
) -> str:
    payload = {
        "artifactBinding": artifact_binding,
        "focusStartSec": round(max(0.0, float(focus_start)), 3),
        "focusEndSec": round(max(0.0, float(focus_end)), 3),
    }
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def guarded_provider_review(
    content: list[dict[str, object]],
    api_base: str,
    api_key: str,
    models: list[str],
    *,
    expected_binding: dict[str, object],
    original: Path,
    plan: Path,
    processed: Path,
    negative_profile: Path | None = None,
    manual_region_evidence: Path | None = None,
    timeout_sec: int,
    temperature: float,
) -> str:
    """Run one provider review only while all reviewed inputs stay immutable."""

    assert_artifact_binding_unchanged(
        expected_binding,
        original=original,
        plan=plan,
        processed=processed,
        negative_profile=negative_profile,
        manual_region_evidence=manual_region_evidence,
        stage="before the provider call",
    )
    raw_text = chat_completion(
        content,
        api_base,
        api_key,
        models,
        timeout_sec=timeout_sec,
        max_attempts=1,
        temperature=temperature,
        stage="targeted_audit",
    )
    assert_artifact_binding_unchanged(
        expected_binding,
        original=original,
        plan=plan,
        processed=processed,
        negative_profile=negative_profile,
        manual_region_evidence=manual_region_evidence,
        stage="during the provider call",
    )
    return raw_text


def finalize_audit_payload(
    payload: object,
    *,
    mode: str,
    original: Path,
    plan: Path,
    processed: Path,
    negative_profile: Path | None = None,
    manual_region_evidence: Path | None = None,
    focus_start: float,
    focus_end: float,
    expected_binding: dict[str, object] | None = None,
    review_key: str = "",
) -> dict[str, object]:
    """Turn one real provider response into hash-bound verification evidence.

    Missing or malformed ``issues`` must never be interpreted as a clean
    review.  The explicit pass bit is written only by this local wrapper after
    the provider call returned a structurally valid audit.
    """

    if not isinstance(payload, dict):
        raise RuntimeError("Targeted audit response must be a JSON object.")
    issues = payload.get("issues")
    if not isinstance(issues, list) or any(not isinstance(item, dict) for item in issues):
        raise RuntimeError("Targeted audit response is missing a valid issues array.")
    binding = capture_artifact_binding(
        original=original,
        plan=plan,
        processed=processed,
        negative_profile=negative_profile,
        manual_region_evidence=manual_region_evidence,
    )
    if expected_binding is not None and binding != expected_binding:
        raise RuntimeError(
            "Targeted audit inputs changed before the verdict was finalized."
        )
    bound_review_key = review_artifact_key(
        binding,
        focus_start=focus_start,
        focus_end=focus_end,
    )
    assert_media_covers_focus(
        binding,
        focus_start=focus_start,
        focus_end=focus_end,
    )
    if review_key and str(review_key) != bound_review_key:
        raise RuntimeError(
            "Targeted audit review key does not match the reviewed artifacts and focus."
        )
    normalized_mode = str(mode or "").strip()
    finalized: dict[str, object] = json.loads(json.dumps(payload))
    finalized.update(
        {
            "auditContractVersion": TARGETED_AUDIT_CONTRACT_VERSION,
            "reviewMode": normalized_mode,
            "providerReview": True,
            "fallback": False,
            "pass": normalized_mode == "targeted-audit" and not issues,
            "focusStartSec": round(max(0.0, float(focus_start)), 3),
            "focusEndSec": round(max(0.0, float(focus_end)), 3),
            "reviewArtifactKey": bound_review_key,
            "artifactBinding": binding,
        }
    )
    return finalized


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--processed", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--start", type=float)
    parser.add_argument("--end", type=float)
    parser.add_argument("--mode", choices=("targeted-audit", "repair-plan"), default="targeted-audit")
    parser.add_argument("--issue-description", default="")
    parser.add_argument("--negative-profile")
    parser.add_argument("--manual-region-evidence")
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--reviewer-temperature", type=float, default=0.0)
    return parser.parse_args()


def render_full_overlay_review(original: Path, plan_path: Path, output: Path, scale_width: int = 360) -> None:
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    rows = sorted(plan.get("frames", []), key=lambda item: float(item["time_sec"]))
    cap = cv2.VideoCapture(str(original))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open video: {original}")

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    scale = scale_width / float(width or 1)
    out_width = scale_width
    out_height = max(2, int(round(height * scale)))
    output.parent.mkdir(parents=True, exist_ok=True)
    writer = cv2.VideoWriter(str(output), cv2.VideoWriter_fourcc(*"mp4v"), fps, (out_width, out_height))
    if not writer.isOpened():
        raise RuntimeError("Unable to open overlay review writer")

    frame_index = 0
    while True:
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        t = frame_index / fps
        action, regions = resolve_action_at(rows, t)
        canvas = cv2.resize(frame, (out_width, out_height), interpolation=cv2.INTER_AREA)
        if action == "keep_regions" and regions:
            draw_regions_on_frame(canvas, regions, (0, 255, 255), 3)
        label = f"{t:05.2f}s {action}"
        cv2.rectangle(canvas, (0, 0), (out_width, 36), (12, 12, 12), -1)
        cv2.putText(canvas, label, (10, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (255, 255, 255), 2, cv2.LINE_AA)
        writer.write(canvas)
        frame_index += 1
    writer.release()
    cap.release()


def render_cropped_review(source: Path, output: Path, crop_norm: tuple[float, float, float, float], scale_width: int = 420) -> None:
    cap = cv2.VideoCapture(str(source))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open video: {source}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    x0 = max(0, min(width - 1, int(round(crop_norm[0] * width))))
    y0 = max(0, min(height - 1, int(round(crop_norm[1] * height))))
    x1 = max(x0 + 1, min(width, int(round((crop_norm[0] + crop_norm[2]) * width))))
    y1 = max(y0 + 1, min(height, int(round((crop_norm[1] + crop_norm[3]) * height))))
    crop_w = x1 - x0
    crop_h = y1 - y0
    scale = scale_width / float(crop_w or 1)
    out_width = scale_width
    out_height = max(2, int(round(crop_h * scale)))
    output.parent.mkdir(parents=True, exist_ok=True)
    writer = cv2.VideoWriter(str(output), cv2.VideoWriter_fourcc(*"mp4v"), fps, (out_width, out_height))
    if not writer.isOpened():
        raise RuntimeError("Unable to open cropped review writer")
    while True:
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        crop = frame[y0:y1, x0:x1]
        canvas = cv2.resize(crop, (out_width, out_height), interpolation=cv2.INTER_AREA)
        writer.write(canvas)
    writer.release()
    cap.release()


def build_targeted_audit_prompt(duration: float, plan_payload: dict[str, object], learning_notes: str, negative_profile_notes: str) -> list[dict[str, object]]:
    must_cut_policy = must_cut_policy_block()
    preserve_policy = preserve_policy_block()
    prompt = (
        "You are Director 2, the review director for a full vertical short-video extraction pipeline. "
        f"The video duration is about {duration:.2f} seconds. "
        "The incoming plan is only a candidate plan from a separate planning director. Do NOT trust its boundaries blindly. "
        "Video 1 is the full original video. "
        "Video 2 is the full overlay review showing the current extraction regions. "
        "Video 3 is the processed output video. "
        "Video 4 is an upper-area zoom of the processed output. "
        f"{must_cut_policy} "
        f"{preserve_policy} "
        "Your task is ONLY to find these four problem types across the whole timeline: "
        "(1) Template background video/gameplay from the original template was mistakenly included inside the kept material region. "
        "(2) Template subtitle text or subtitle animation leaked into the kept material region. "
        "(3) Template cartoon characters, floating heads, or reaction overlays leaked into the kept material region. "
        "(4) A source-creator profile card/B-roll, avatar/handle plus Follow button, follow badge, social-handle watermark, link-in-bio prompt, or creator end card leaked into the kept material region. "
        "(5) The true source material was overtrimmed or cropped too tightly, especially white screens/cards/panels with text. "
        "For problem type (1), use a reverse test: ask whether any kept pixels still belong to the same template background video layer that exists outside the extraction region in the original template. "
        "If the kept region visually continues the original template background layer from outside the box, that is a leak and must be flagged. "
        "Typical leakage signs include any recurring background video textures or motion that clearly belong to the template layer rather than the source material. "
        "Template subtitle text, animated subtitle bands, Peter/Stewie cutouts, reaction heads, and template decorations are hard-negative leakage only when temporal/spatial evidence places them in the recurring original-template layer rather than inside the depicted source content. "
        "Do NOT confuse internal UI/text that belongs inside the real source material with template subtitle leakage. "
        "Text, captions, people, cartoons, Pokemon names, and game/HUD imagery inside the depicted source content must be preserved. Trim a band only when it is proven to be a recurring template subtitle or source-creator promotion independent of the depicted content. "
        "Your default stance is conservative review: keep genuine source material, reject only the template layer, and do not invent fixes when the current boundary is acceptable. "
        "Treat the planner's segment metadata such as boundary_confidence, source_material_kind, must_keep_reason, must_cut_reason, must_cut_layers, and review_hint as hints only; verify everything against the actual video evidence. "
        "When leakage exists, prefer shrinking the offending side(s) of the region rather than replacing the whole segment with full_green, unless there is no real material at all. "
        "If the kept region contains only template background scenery/video and no meaningful source panel/UI/content, mark material_present=false and use suggested_action=full_green. "
        "You must make a dual judgment for every proposed repair: "
        "(A) whether background leakage is truly present, and "
        "(B) whether real source material is still present and must be preserved. "
        "Set material_present=true whenever any meaningful source material remains visible in that interval, even if the region needs shrinking. "
        "Set safe_to_apply=false if your own suggested repair would likely overcrop the source material. "
        "For every background_leak, estimate leak_area_ratio as the fraction of the kept crop occupied by template background and explicitly state whether a template character, template subtitle, or creator identity is visible in that kept crop. "
        "Only use suggested_action=full_green when there is truly no real material in that interval. "
        "Prefer concrete repair suggestions over commentary. "
        "Return strict JSON only with this schema: "
        '{"issues":[{"start":0.0,"end":0.0,"severity":"high|medium|low","type":"background_leak|subtitle_leak|character_leak|creator_identity_leak|overtrimmed","description":"short","material_present":true,"background_present":true,"leak_area_ratio":0.05,"template_character_present":false,"template_subtitle_present":false,"creator_identity_present":false,"material_integrity_score":100,"background_leak_score":100,"safe_to_apply":true,"suggested_action":"adjust_regions|full_green","suggested_regions_keyframes":[{"t":0.0,"regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}]}]}]}. '
        "If no such problems exist, return issues as an empty array."
    )
    if learning_notes:
        prompt += "\n\n" + learning_notes
    if negative_profile_notes:
        prompt += "\n\n" + negative_profile_notes
    return [
        {"type": "text", "text": prompt},
        {"type": "text", "text": f"Current full-video plan JSON:\n{json.dumps(plan_payload, ensure_ascii=False)}"},
    ]


def build_repair_plan_prompt(
    duration: float,
    plan_payload: dict[str, object],
    learning_notes: str,
    negative_profile_notes: str,
    issue_description: str,
) -> list[dict[str, object]]:
    must_cut_policy = must_cut_policy_block()
    preserve_policy = preserve_policy_block()
    prompt = (
        "You are Director 2, generating an EXACT repair plan for one focused interval of a full vertical short-video extraction pipeline. "
        f"The focused clip duration is about {duration:.2f} seconds. "
        "The provided segment is still only a candidate plan from a separate planner. "
        "Video 1 is the original clip for this interval. "
        "Video 2 is the overlay clip showing the current extraction regions. "
        "Video 3 is the current processed clip. "
        "Video 4 is an upper-area zoom of the processed clip. "
        "Your job is to convert a coarse problem report into an executable repair. "
        f"{must_cut_policy} "
        f"{preserve_policy} "
        "You are the FINAL boundary authority for the entire focused interval, not a spot-fix annotator. "
        "If a repair is needed, output the final coordinates that should govern the whole focused interval. "
        "Do NOT return a sparse single-moment patch when the same leak persists through the interval. "
        "When suggested_action=adjust_regions, include at least two keyframes: one at the interval start and one at the interval end. "
        "Add interior keyframes only when the correct boundary truly changes within the interval. "
        "If the same corrected region should hold for the whole interval, repeat that same region at both start and end. "
        "Do NOT confuse material-internal text/UI with template subtitles. If words like COMMENT, SKILLS, ZIP, agent names, buttons, or labels are inside a real source panel/card/UI, they are material and must stay. "
        "Text or caption bands inside the depicted source panel must stay unless temporal/spatial evidence proves they are recurring template subtitles or source-creator promotion independent of the depicted content. "
        "If the current extraction is acceptable, return no issues rather than making a cosmetic change. "
        "If the problem is only along one edge, keep the other edges stable and correct only the offending side. "
        "Prefer adjust_regions over full_green whenever any real source material remains visible. "
        "Use full_green only when there is truly no meaningful source material anywhere in this focused interval. "
        "Set safe_to_apply=false if your proposed fix would likely overcrop the material. "
        "For background_leak repairs, return leak_area_ratio and explicit booleans for template_character_present, template_subtitle_present, and creator_identity_present. "
        "Return strict JSON only with this schema: "
        '{"issues":[{"start":0.0,"end":0.0,"severity":"high|medium|low","type":"background_leak|subtitle_leak|character_leak|creator_identity_leak|wrong_region|overtrimmed|undertrimmed","description":"short","material_present":true,"background_present":true,"leak_area_ratio":0.05,"template_character_present":false,"template_subtitle_present":false,"creator_identity_present":false,"material_integrity_score":100,"background_leak_score":100,"safe_to_apply":true,"suggested_action":"adjust_regions|full_green","suggested_regions_keyframes":[{"t":0.0,"regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}]}]}]}. '
        "Only include repairs that are truly needed inside this focused interval."
    )
    content = [
        {"type": "text", "text": prompt},
        {"type": "text", "text": f"Current full-video plan JSON:\n{json.dumps(plan_payload, ensure_ascii=False)}"},
    ]
    if issue_description:
        content.append({"type": "text", "text": f"Coarse issue to refine: {issue_description}"})
    if learning_notes:
        content.append({"type": "text", "text": learning_notes})
    if negative_profile_notes:
        content.append({"type": "text", "text": negative_profile_notes})
    return content


def main() -> int:
    args = parse_args()
    original = Path(args.original)
    plan_path = Path(args.plan)
    processed = Path(args.processed)
    negative_profile = Path(args.negative_profile) if args.negative_profile else None
    manual_region_evidence = (
        Path(args.manual_region_evidence) if args.manual_region_evidence else None
    )
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    input_binding = capture_artifact_binding(
        original=original,
        plan=plan_path,
        processed=processed,
        negative_profile=negative_profile,
        manual_region_evidence=manual_region_evidence,
    )

    env_values = read_env_file(ENV_FILE)
    api_base = env_values.get("HEYTOKEN_API_BASE", "")
    api_key = env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini API credentials are missing from the environment file.")

    full_duration = float(input_binding["originalDurationSec"])
    focus_start = max(0.0, float(args.start if args.start is not None else 0.0))
    focus_end = float(args.end if args.end is not None else full_duration)
    focus_end = min(full_duration, max(focus_start + 0.2, focus_end))
    assert_media_covers_focus(
        input_binding,
        focus_start=focus_start,
        focus_end=focus_end,
    )
    focus_duration = max(0.2, focus_end - focus_start)
    models = model_sequence(args.model, args.fallback_models)
    learning_notes = build_learning_prompt_block(CASE_LEARNING_MEMORY)
    negative_profile_notes = (
        build_negative_profile_prompt_block(
            negative_profile,
            source_path=original,
        )
        if negative_profile is not None
        else ""
    )

    review_key = review_artifact_key(
        input_binding,
        focus_start=focus_start,
        focus_end=focus_end,
    )
    review_dir = work_dir / "review_inputs" / review_key
    review_dir.mkdir(parents=True, exist_ok=True)
    original_review = review_dir / "original_review.mp4"
    overlay_review = review_dir / "overlay_review.mp4"
    processed_review = review_dir / "processed_review.mp4"
    processed_upper_review = review_dir / "processed_upper_review.mp4"
    overlay_full = review_dir / "overlay_review_full.mp4"
    processed_upper_full = review_dir / "processed_upper_review_full.mp4"

    # Rebuild all provider-facing media even for an identical hash key. An
    # interrupted prior invocation may have left a same-name partial file, and
    # existence alone is never evidence that the current pixels were reviewed.
    extract_clip(original, original_review, focus_start, focus_end, scale_width=360)
    render_full_overlay_review(original, plan_path, overlay_full, scale_width=360)
    extract_clip(overlay_full, overlay_review, focus_start, focus_end, scale_width=360)
    extract_clip(processed, processed_review, focus_start, focus_end, scale_width=360)
    render_cropped_review(
        processed,
        processed_upper_full,
        (0.0, 0.0, 1.0, 0.62),
        scale_width=420,
    )
    extract_clip(
        processed_upper_full,
        processed_upper_review,
        focus_start,
        focus_end,
        scale_width=420,
    )
    for label, review_path in (
        ("original provider review clip", original_review),
        ("overlay provider review clip", overlay_review),
        ("processed provider review clip", processed_review),
        ("processed upper provider review clip", processed_upper_review),
    ):
        validate_provider_review_clip(
            review_path,
            expected_duration_sec=focus_duration,
            label=label,
        )

    plan_payload = json.loads(plan_path.read_text(encoding="utf-8"))
    if args.mode == "repair-plan":
        content = build_repair_plan_prompt(focus_duration, plan_payload, learning_notes, negative_profile_notes, args.issue_description)
    else:
        content = build_targeted_audit_prompt(focus_duration, plan_payload, learning_notes, negative_profile_notes)
    if manual_region_evidence is not None:
        evidence_path = manual_region_evidence
        if not evidence_path.is_file():
            raise RuntimeError("Manual B-roll region evidence is missing.")
        manual_evidence = json.loads(evidence_path.read_text(encoding="utf-8") or "{}")
        content.append(
            {
                "type": "text",
                "text": (
                    "HUMAN B-ROLL REGION AUTHORITY: the operator explicitly marked the rectangles in the "
                    "following hash-bound evidence as the intended source B-roll for those exact intervals. "
                    "Text, people, icons, game imagery, screenshots, and UI that are INSIDE those rectangles "
                    "are intrinsic B-roll content and must not be labeled subtitle_leak, character_leak, or "
                    "background_leak merely because of their semantic appearance. Still report any template "
                    "character, template subtitle, or gameplay pixels OUTSIDE the rectangles, any dirty crop "
                    "edge, any missing intended content caused by over-cropping, and any original creator "
                    "handle, Follow prompt, profile overlay, or watermark even when it is inside a rectangle. "
                    "Do not expand an operator rectangle. Return no issues when the rectangles are clean and "
                    "complete. Evidence JSON:\n"
                    + json.dumps(manual_evidence, ensure_ascii=False)
                ),
            }
        )
    if args.start is not None or args.end is not None:
        content.append({"type": "text", "text": f"Focus only on the interval {focus_start:.2f}s to {focus_end:.2f}s from the full video timeline."})
    content.append({"type": "text", "text": "Reference 1: full original video."})
    content.append(video_content(original_review))
    content.append({"type": "text", "text": "Reference 2: full overlay review video."})
    content.append(video_content(overlay_review))
    content.append({"type": "text", "text": "Reference 3: full processed output video."})
    content.append(video_content(processed_review))
    content.append({"type": "text", "text": "Reference 4: upper-area zoom of processed output."})
    content.append(video_content(processed_upper_review))

    raw_text = guarded_provider_review(
        content,
        api_base,
        api_key,
        models,
        expected_binding=input_binding,
        original=original,
        plan=plan_path,
        processed=processed,
        negative_profile=negative_profile,
        manual_region_evidence=manual_region_evidence,
        timeout_sec=180,
        temperature=args.reviewer_temperature,
    )
    suffix = "repair_plan" if args.mode == "repair-plan" else "targeted_audit"
    raw_path = work_dir / f"{processed.stem}_{suffix}_raw.txt"
    raw_path.write_text(raw_text, encoding="utf-8")
    parsed = finalize_audit_payload(
        extract_json(raw_text),
        mode=args.mode,
        original=original,
        plan=plan_path,
        processed=processed,
        negative_profile=negative_profile,
        manual_region_evidence=manual_region_evidence,
        focus_start=focus_start,
        focus_end=focus_end,
        expected_binding=input_binding,
        review_key=review_key,
    )
    parsed_path = work_dir / f"{processed.stem}_{suffix}.json"
    parsed_path.write_text(json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"raw": str(raw_path), "audit": str(parsed_path)}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
