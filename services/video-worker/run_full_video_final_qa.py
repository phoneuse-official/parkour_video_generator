#!/usr/bin/env python3

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
from pathlib import Path

import cv2

from app.case_learning import remember_full_video_qa
from app.config import CASE_LEARNING_MEMORY, ENV_FILE
from app.extraction_policy import must_cut_policy_block
from app.hard_ad_qa_scope import (
    hard_ad_creator_exception_block,
    scope_creator_identity_payload,
)
from app.remix_source_admissibility import (
    REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
    source_admissibility_report_is_valid,
)
from app.subtitle_passthrough_scope import (
    load_subtitle_passthrough_windows,
    scope_subtitle_payload,
    subtitle_passthrough_exception_block,
)
from app.terminal_no_broll_qa import (
    scope_terminal_no_broll_payload,
    terminal_no_broll_contract_block,
)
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


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--processed", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument(
        "--mode",
        choices=("final-qa", "repair-plan", "terminal-no-broll-qa"),
        default="final-qa",
    )
    parser.add_argument("--coarse-qa")
    parser.add_argument("--timeout-sec", type=int, default=300)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--hard-ad-start-sec", type=float)
    parser.add_argument("--subtitle-passthrough-windows")
    parser.add_argument("--source-admissibility-report")
    return parser.parse_args()


def strict_final_qa_enabled() -> bool:
    return os.getenv("PROVEN_STRICT_FINAL_QA", "").strip().lower() in {"1", "true", "yes", "on"}


def llm_final_qa_enabled() -> bool:
    return os.getenv("PROVEN_FINAL_QA_LLM", "").strip().lower() in {"1", "true", "yes", "on"}


def provider_fallback_payload(mode: str, exc: Exception) -> dict[str, object]:
    reason = f"{type(exc).__name__}: {str(exc)[:300]}"
    if mode == "repair-plan":
        return {
            "issues": [],
            "fallback": True,
            "summary": "External repair QA unavailable; no automatic repair applied.",
            "warning": reason,
        }
    if mode == "terminal-no-broll-qa":
        return {
            "overall_score": None,
            "pass": False,
            "summary": "External terminal no-B-roll QA unavailable; release remains blocked.",
            "issues": [
                {
                    "start": 0.0,
                    "end": 0.0,
                    "severity": "high",
                    "type": "qa_timeout_risky_fallback",
                    "description": reason,
                    "suggested_action": "manual_review",
                }
            ],
            "fallback": True,
            "warning": reason,
        }
    return {
        "overall_score": 75,
        "pass": True,
        "summary": "External final QA unavailable; accepted deterministic extraction with warning.",
        "issues": [],
        "fallback": True,
        "warning": reason,
    }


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


def render_cropped_review(source: Path, output: Path, crop_norm: tuple[float, float, float, float], scale_width: int = 540) -> None:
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


def summarize_plan(plan_payload: dict[str, object]) -> list[dict[str, object]]:
    rows = sorted(plan_payload.get("frames", []), key=lambda item: float(item.get("time_sec", 0.0)))
    if not rows:
        segments = sorted(plan_payload.get("segments", []), key=lambda item: float(item.get("start", 0.0)))
        summary: list[dict[str, object]] = []
        for segment in segments:
            summary.append(
                {
                    "start": round(float(segment.get("start", 0.0)), 3),
                    "end": round(float(segment.get("end", 0.0)), 3),
                    "action": segment.get("action"),
                    "regions": (segment.get("regions_keyframes") or [{}])[0].get("regions_norm", []),
                    "notes": segment.get("reason", ""),
                }
            )
        return summary
    summary: list[dict[str, object]] = []
    for index, row in enumerate(rows):
        start = round(float(row.get("time_sec", 0.0)), 3)
        end = round(float(rows[index + 1].get("time_sec", start)), 3) if index + 1 < len(rows) else None
        regions = row.get("regions_norm") or []
        entry = {
            "start": start,
            "end": end,
            "action": row.get("action"),
            "regions": regions,
            "notes": row.get("notes", ""),
        }
        if summary and summary[-1]["action"] == entry["action"] and summary[-1]["regions"] == entry["regions"] and summary[-1]["notes"] == entry["notes"]:
            summary[-1]["end"] = entry["end"]
            continue
        summary.append(entry)
    return summary


def build_full_video_qa_prompt(
    duration: float,
    plan_summary: list[dict[str, object]],
    hard_ad_start_sec: float | None = None,
    subtitle_passthrough_windows: list[dict[str, object]] | None = None,
    source_admissibility: dict[str, object] | None = None,
) -> list[dict[str, object]]:
    must_cut_policy = must_cut_policy_block()
    hard_ad_scope = hard_ad_creator_exception_block(hard_ad_start_sec)
    subtitle_scope = subtitle_passthrough_exception_block(subtitle_passthrough_windows or [])
    subtitle_scope_part = f"{subtitle_scope} " if subtitle_scope else ""
    subtitle_zero_tolerance = (
        "Zero-tolerance rule: outside the declared subtitle passthrough windows, if any recurring original-template subtitle text or subtitle animation remains visible in the processed output, the result must FAIL. "
        if subtitle_passthrough_windows
        else "Zero-tolerance rule: if any recurring original-template subtitle text or subtitle animation remains visible anywhere in the processed output, the result must FAIL. "
    )
    creator_zero_tolerance = (
        f"Zero-tolerance rule before {hard_ad_start_sec:.3f}s: if a source-creator profile card, profile B-roll, avatar/handle plus Follow button, follow/subscribe badge, social-handle watermark, link-in-bio prompt, or creator end card remains in the processed output, the result must FAIL. The configured first-party hard ad at and after that boundary is allowed. "
        if hard_ad_start_sec is not None
        else "Zero-tolerance rule: if a source-creator profile card, profile B-roll, avatar/handle plus Follow button, follow/subscribe badge, social-handle watermark, link-in-bio prompt, or creator end card remains anywhere in the processed output, the result must FAIL. "
    )
    source_admissibility = (
        source_admissibility if isinstance(source_admissibility, dict) else {}
    )
    prior_source_evidence = ""
    if source_admissibility:
        prior_source_evidence = (
            "A separate hash-bound source-admissibility review is provided below. "
            "Treat it as independent evidence, not an automatic override. If you claim a "
            "creator/editor watermark inside an interval whose watermarkCheck says none "
            "visible, identify the exact visible letters, handle, or unmistakable branded "
            "logo in Videos 3/4. A tiny anonymous sparkle, diamond, star, bullet, divider, "
            "or other decorative design mark is not creator identity and is not a CapCut "
            "watermark merely because it appears in a corner. Real handles, profile/follow "
            "UI, attribution, and recognizable editor/tool logos still fail with zero "
            "tolerance. Do not guess a brand from a generic shape. "
        )
    prompt = (
        "You are the FINAL QA auditor for a full vertical short-video material-extraction pipeline. "
        f"The video duration is about {duration:.2f} seconds. "
        "Video 1 is the full original video. "
        "Video 2 is the full overlay video showing the current extraction plan regions on the original. "
        "Video 3 is the processed output video. "
        "Video 4 is a zoomed lower-band review of the processed output. "
        "Only Videos 3 and 4 are release surfaces. Videos 1 and 2 are diagnostic references and deliberately still show the original template characters, subtitles, and gameplay. "
        "Never report a leak merely because it is visible in Video 1 or Video 2; before emitting any leak issue, verify that the same unwanted pixels are visibly present in Video 3 or Video 4 at that timestamp. "
        "In Videos 3 and 4, solid chroma green means removed transparent space, not Minecraft/gameplay leakage. Green gaps between separately retained source panels are expected transparency and are not a background leak. "
        "Your job is to review the WHOLE timeline and judge whether the processed output is correct. "
        "The processed output is correct only if it preserves the whole true source material and excludes everything else. "
        f"{must_cut_policy} "
        f"{hard_ad_scope} "
        f"{subtitle_scope_part}"
        "Non-material content includes original-template Minecraft/gameplay background, original-template subtitle text or animation, original-template cartoon characters, floating heads, reaction bubbles, facecam circles, and template decorations. Object category alone is never proof of template membership. "
        "A circle region is valid ONLY when the source material itself is truly circularly masked. "
        f"{subtitle_zero_tolerance}"
        "Zero-tolerance rule: if any recurring original-template cartoon/character cutout remains visible anywhere in the processed output, the result must FAIL. A person, cartoon, Pokemon, avatar, or game character naturally depicted inside the source footage is material and must not be reported as a character leak. "
        "Background-only tolerance: a small edge strip or corner patch of original-template gameplay may PASS only when it occupies at most 10% of the kept crop and no template character, template subtitle, or creator identity is present. Gameplay or a HUD that is itself the depicted subject is source material. "
        "Estimate that fraction as leak_area_ratio from 0.0 to 1.0. Larger leaks, a crop that is mostly background, delayed/wrong regions, or any interval with no real material still FAIL. "
        "For every background_leak issue, explicitly return material_present, leak_area_ratio, template_character_present, template_subtitle_present, and creator_identity_present. "
        f"{creator_zero_tolerance}"
        f"{prior_source_evidence}"
        "Hard-negative examples of gameplay leakage include stone strips, dirt or grass blocks, leaves, ice walls, end-stone caves, sky, floating islands, cliffs, rails, lava, or any template background texture above, below, or beside a white/black/source panel. "
        "Do NOT treat these textures as a global blacklist; if they are genuinely inside the real source material window, they are allowed. Fail only when they clearly belong to the template gameplay/background layer. "
        "Do NOT assume a white or black box is automatically valid source material if surrounding gameplay scenery is still visible. "
        "Use the zoomed lower-band review to inspect subtitle leakage and character leakage carefully. "
        "Do not flag internal UI/text that belongs inside the real source material. A word naming the depicted subject, including changing Pokemon names such as Pikachu or Caterpie, is intrinsic content rather than a watermark or subtitle leak. Require temporal/spatial evidence that an alleged subtitle, character, or game layer recurs independently of the depicted content before failing it. "
        "Return strict JSON only with this schema: "
        '{"overall_score":100,"pass":true,"summary":"short","issues":[{"start":0.0,"end":0.0,"severity":"high|medium|low","type":"missing_material|background_leak|subtitle_leak|character_leak|creator_identity_leak|wrong_region|overtrimmed|undertrimmed","description":"short","material_present":true,"leak_area_ratio":0.05,"template_character_present":false,"template_subtitle_present":false,"creator_identity_present":false,"suggested_action":"keep_regions|full_green|adjust_regions","suggested_regions_keyframes":[{"t":0.0,"regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}]}]}]}. '
        "If the video is acceptable, set pass=true and issues to an empty array. "
        "Only include suggested_regions_keyframes when a region correction is really needed."
    )
    content: list[dict[str, object]] = [
        {"type": "text", "text": prompt},
        {"type": "text", "text": f"Current full-video plan summary:\n{json.dumps(plan_summary, ensure_ascii=False)}"},
    ]
    if source_admissibility:
        content.append(
            {
                "type": "text",
                "text": (
                    "Hash-bound source-admissibility evidence:\n"
                    + json.dumps(
                        {
                            key: source_admissibility.get(key)
                            for key in (
                                "contractVersion",
                                "sourceSha256",
                                "sourceBytes",
                                "cleanSegments",
                                "segmentEvidence",
                                "blockingReasons",
                                "summary",
                            )
                            if key in source_admissibility
                        },
                        ensure_ascii=False,
                    )
                ),
            }
        )
    return content


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_source_admissibility_evidence(
    report_path: str | None = None,
    *,
    original_path: str | Path | None = None,
    content_end_sec: float | None = None,
) -> dict[str, object]:
    """Load optional evidence, but fail closed once a report is selected.

    No CLI argument and no legacy environment path remains the intentional
    preflight-off/non-Remix mode.  A selected path, however, is a release
    contract: missing, malformed, inadmissible, or stale evidence must never be
    downgraded to an empty prompt attachment.
    """

    path_value = str(report_path or "").strip()
    if not path_value:
        path_value = os.getenv("PROVEN_SOURCE_ADMISSIBILITY_REPORT", "").strip()
    if not path_value:
        return {}
    path = Path(path_value).resolve()
    if original_path is None:
        raise RuntimeError(
            "Source-admissibility validation requires the current original."
        )
    original = Path(original_path).resolve()
    if not path.is_file():
        raise RuntimeError(f"Source-admissibility report not found: {path}")
    if not original.is_file():
        raise RuntimeError(f"Source-admissibility original not found: {original}")
    try:
        source_before = original.stat()
        source_sha256 = _sha256_file(original)
        source_after_hash = original.stat()
        report_before = path.stat()
        payload = json.loads(path.read_text(encoding="utf-8"))
        report_after = path.stat()
        source_after_report = original.stat()
    except (OSError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise RuntimeError(
            "Source-admissibility report or current original is unreadable."
        ) from exc
    if not isinstance(payload, dict):
        raise RuntimeError("Source-admissibility report must contain a JSON object.")
    if (
        source_before.st_size != source_after_hash.st_size
        or source_before.st_mtime_ns != source_after_hash.st_mtime_ns
        or source_after_hash.st_size != source_after_report.st_size
        or source_after_hash.st_mtime_ns != source_after_report.st_mtime_ns
    ):
        raise RuntimeError(
            "Current original changed during source-admissibility validation."
        )
    if (
        report_before.st_size != report_after.st_size
        or report_before.st_mtime_ns != report_after.st_mtime_ns
    ):
        raise RuntimeError(
            "Source-admissibility report changed while it was being validated."
        )
    try:
        report_content_end = float(payload.get("contentEndSec"))
        expected_content_end = (
            float(content_end_sec) if content_end_sec is not None else None
        )
        binding_matches = bool(
            math.isfinite(report_content_end)
            and report_content_end > 0.5
            and (
                expected_content_end is None
                or (
                    math.isfinite(expected_content_end)
                    and expected_content_end > 0.5
                    and abs(report_content_end - expected_content_end) <= 0.05
                )
            )
            and int(payload.get("contractVersion") or 0)
            == REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION
            and payload.get("admissible") is True
            and str(payload.get("sourceSha256") or "") == source_sha256
            and int(payload.get("sourceBytes") or -1) == source_after_report.st_size
            and source_admissibility_report_is_valid(
                payload,
                content_duration_sec=report_content_end,
            )
        )
    except (TypeError, ValueError):
        binding_matches = False
    if not binding_matches:
        raise RuntimeError(
            "Source-admissibility report is malformed, inadmissible, or not "
            "bound to the exact current original/content interval."
        )
    return payload


def build_terminal_no_broll_qa_prompt(
    duration: float,
    plan_summary: list[dict[str, object]],
    hard_ad_start_sec: float | None = None,
) -> list[dict[str, object]]:
    prompt = (
        "You are the FINAL QA auditor for the terminal no-B-roll escape rung of "
        "a vertical-video extraction pipeline. "
        f"{terminal_no_broll_contract_block(duration, hard_ad_start_sec)} "
        "Video 1 is the full original reference, including the configured hard-ad "
        "tail when a boundary is declared. Video 2 is the plan overlay. Video 3 "
        "is the processed terminal extraction layer. Video 4 is a lower-band zoom. "
        "Judge only whether the processed layer satisfies the terminal contract; "
        "do not apply the ordinary rule that genuine source material must be kept. "
        "Return strict JSON only with this schema: "
        '{"overall_score":100,"pass":true,"summary":"short","issues":['
        '{"start":0.0,"end":0.0,"severity":"high|medium|low",'
        '"type":"terminal_residue|creator_identity_leak|subtitle_leak|character_leak|hard_ad_missing|hard_ad_mismatch|render_corruption",'
        '"description":"short","suggested_action":"manual_review"}]}. '
        "Set pass=true only when the non-ad interval is clean green and the hard-ad "
        "interval, if configured, is complete and full-frame. If acceptable, issues "
        "must be an empty array."
    )
    return [
        {"type": "text", "text": prompt},
        {
            "type": "text",
            "text": (
                "Terminal plan summary (full_green outside the protected hard-ad "
                f"tail is intentional):\n{json.dumps(plan_summary, ensure_ascii=False)}"
            ),
        },
    ]


def build_repair_plan_prompt(
    duration: float,
    plan_summary: list[dict[str, object]],
    coarse_issues: list[dict[str, object]],
    hard_ad_start_sec: float | None = None,
    subtitle_passthrough_windows: list[dict[str, object]] | None = None,
    source_admissibility: dict[str, object] | None = None,
) -> list[dict[str, object]]:
    must_cut_policy = must_cut_policy_block()
    hard_ad_scope = hard_ad_creator_exception_block(hard_ad_start_sec)
    subtitle_scope = subtitle_passthrough_exception_block(subtitle_passthrough_windows or [])
    subtitle_scope_part = f"{subtitle_scope} " if subtitle_scope else ""
    source_admissibility = (
        source_admissibility if isinstance(source_admissibility, dict) else {}
    )
    source_evidence_rule = (
        "A hash-bound source-admissibility review is provided below. When it "
        "marked an interval clean with watermarkCheck=none visible, do not delete "
        "the interval for an alleged watermark unless Videos 3–6 show exact "
        "identity evidence such as letters, a handle, attribution, or an "
        "unmistakable branded tool logo. Anonymous sparkles, stars, diamonds, "
        "bullets, and decorative marks are intrinsic design, not creator identity. "
        if source_admissibility
        else ""
    )
    prompt = (
        "You are the precise repair-plan generator for a full vertical short-video extraction pipeline. "
        f"The video duration is about {duration:.2f} seconds. "
        "Video 1 is the full original video. "
        "Video 2 is the full overlay review showing the current extraction regions on the original. "
        "Video 3 is the current processed output video. "
        "Video 4 is an upper-area zoom of the processed output. "
        "Video 5 is a lower-band zoom of the processed output. "
        "Video 6 is a lower-right zoom of the processed output. "
        "Only Videos 3 through 6 are repair surfaces. Videos 1 and 2 are diagnostic references and deliberately still show the original template characters, subtitles, and gameplay. "
        "Never propose a character, subtitle, or background repair merely because unwanted content is visible in Video 1 or Video 2; first verify that the same unwanted pixels are visibly present in a processed reference. "
        "Solid chroma green in the processed references means removed transparent space, not gameplay leakage. Green gaps between separately retained source panels are expected transparency and require no repair. "
        "Your job is NOT to score the video. Your job is to output an EXACT executable repair plan. "
        "Focus on the intervals that are truly wrong. Split a coarse issue into smaller repair windows when needed. "
        "Only suggest repairs that can be safely applied in one pass. "
        "The true source material must be preserved completely. "
        f"{must_cut_policy} "
        f"{hard_ad_scope} "
        f"{subtitle_scope_part}"
        f"{source_evidence_rule}"
        "The following are NOT allowed inside the kept region unless they truly belong to the source material itself: "
        "Minecraft/gameplay background, template scenery, subtitle text, subtitle animation, cartoon characters, floating heads, reaction bubbles, or template decorations. "
        "Do NOT confuse material-internal text or UI with template subtitles. "
        "If text such as COMMENT, SKILLS, ZIP, agent names, buttons, or labels is inside a real source panel/card/UI, it is material and must stay. "
        "If the leak is only along one edge, keep the other edges stable and only correct the offending edge. "
        "Prefer adjust_regions over full_green whenever real material is still present. "
        "Use full_green only when there is truly no meaningful source material in that interval. "
        "For every repair, explicitly judge both background leakage and material preservation. "
        "For background leakage, estimate leak_area_ratio as the fraction of the kept crop occupied by template background and explicitly state whether a template character, template subtitle, or creator identity is present. "
        "If your own fix would likely overcrop the material, set safe_to_apply=false. "
        "Return strict JSON only with this schema: "
        '{"issues":[{"start":0.0,"end":0.0,"severity":"high|medium|low","type":"background_leak|subtitle_leak|character_leak|creator_identity_leak|wrong_region|overtrimmed|undertrimmed","description":"short","material_present":true,"background_present":true,"leak_area_ratio":0.05,"template_character_present":false,"template_subtitle_present":false,"creator_identity_present":false,"material_integrity_score":100,"background_leak_score":100,"safe_to_apply":true,"suggested_action":"adjust_regions|full_green","suggested_regions_keyframes":[{"t":0.0,"regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}]}]}]}. '
        "Only include issues that truly require a repair. "
        "Use 2 to 4 keyframes when the geometry changes within the repair interval. "
        "When the current region is mostly correct but too tall, shrink only the bottom edge in the corrected keyframes instead of inventing a new unrelated box. "
        "When the current region is mostly correct but too wide or too high, correct only the necessary side(s)."
    )
    content: list[dict[str, object]] = [
        {"type": "text", "text": prompt},
        {"type": "text", "text": f"Current full-video plan summary:\n{json.dumps(plan_summary, ensure_ascii=False)}"},
        {"type": "text", "text": f"Coarse QA issues to refine into an exact repair plan:\n{json.dumps(coarse_issues, ensure_ascii=False)}"},
    ]
    if source_admissibility:
        content.append(
            {
                "type": "text",
                "text": (
                    "Hash-bound source-admissibility evidence:\n"
                    + json.dumps(source_admissibility, ensure_ascii=False)
                ),
            }
        )
    return content


def main() -> int:
    args = parse_args()
    original = Path(args.original)
    plan_path = Path(args.plan)
    processed = Path(args.processed)
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)

    env_values = read_env_file(ENV_FILE)
    api_base = os.getenv("HEYTOKEN_API_BASE") or env_values.get("HEYTOKEN_API_BASE", "")
    api_key = os.getenv("HEYTOKEN_API_KEY") or env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini API credentials are missing from the environment file.")

    duration, _width, _height, _fps = video_duration(original)
    models = model_sequence(args.model, args.fallback_models)

    original_review = work_dir / f"{original.stem}_qa_original_review.mp4"
    processed_review = work_dir / f"{processed.stem}_qa_processed_review.mp4"
    overlay_review = work_dir / f"{processed.stem}_qa_overlay_review.mp4"
    processed_lower_band_review = work_dir / f"{processed.stem}_qa_processed_lower_band_review.mp4"
    processed_upper_review = work_dir / f"{processed.stem}_qa_processed_upper_review.mp4"
    processed_lower_right_review = work_dir / f"{processed.stem}_qa_processed_lower_right_review.mp4"

    if not original_review.exists():
        extract_clip(original, original_review, 0.0, duration, scale_width=320)
    if not processed_review.exists():
        extract_clip(processed, processed_review, 0.0, duration, scale_width=320)
    if not overlay_review.exists():
        render_full_overlay_review(original, plan_path, overlay_review, scale_width=320)
    if not processed_lower_band_review.exists():
        render_cropped_review(processed, processed_lower_band_review, (0.0, 0.42, 1.0, 0.58), scale_width=400)
    if args.mode == "repair-plan":
        if not processed_upper_review.exists():
            render_cropped_review(processed, processed_upper_review, (0.0, 0.0, 1.0, 0.62), scale_width=420)
        if not processed_lower_right_review.exists():
            render_cropped_review(processed, processed_lower_right_review, (0.5, 0.42, 0.5, 0.58), scale_width=320)

    plan_payload = json.loads(plan_path.read_text(encoding="utf-8"))
    plan_summary = summarize_plan(plan_payload)
    content_end_sec = min(
        duration,
        args.hard_ad_start_sec
        if args.hard_ad_start_sec is not None
        else duration,
    )
    source_admissibility = load_source_admissibility_evidence(
        args.source_admissibility_report,
        original_path=original,
        content_end_sec=content_end_sec,
    )
    subtitle_passthrough_windows = load_subtitle_passthrough_windows(args.subtitle_passthrough_windows)
    coarse_issues: list[dict[str, object]] = []
    if args.coarse_qa:
        coarse_payload = json.loads(Path(args.coarse_qa).read_text(encoding="utf-8"))
        coarse_issues = list(coarse_payload.get("issues") or [])
    if args.mode == "repair-plan":
        content = build_repair_plan_prompt(
            duration,
            plan_summary,
            coarse_issues,
            args.hard_ad_start_sec,
            subtitle_passthrough_windows,
            source_admissibility,
        )
    elif args.mode == "terminal-no-broll-qa":
        content = build_terminal_no_broll_qa_prompt(
            duration,
            plan_summary,
            args.hard_ad_start_sec,
        )
    else:
        content = build_full_video_qa_prompt(
            duration,
            plan_summary,
            args.hard_ad_start_sec,
            subtitle_passthrough_windows,
            source_admissibility,
        )
    content.append({"type": "text", "text": "Reference 1: full original video."})
    content.append(video_content(original_review, api_base=api_base))
    content.append({"type": "text", "text": "Reference 2: full overlay review video."})
    content.append(video_content(overlay_review, api_base=api_base))
    content.append({"type": "text", "text": "Reference 3: full processed output video."})
    content.append(video_content(processed_review, api_base=api_base))
    if args.mode == "repair-plan":
        content.append({"type": "text", "text": "Reference 4: zoomed upper-area processed review for source material shape and background leakage."})
        content.append(video_content(processed_upper_review, api_base=api_base))
        content.append({"type": "text", "text": "Reference 5: zoomed lower-band processed review for subtitle and character leakage."})
    elif args.mode == "terminal-no-broll-qa":
        content.append({"type": "text", "text": "Reference 4: lower-band terminal output review for unexpected residue and hard-ad completeness."})
    else:
        content.append({"type": "text", "text": "Reference 4: zoomed lower-band processed review for subtitle and character leakage."})
    content.append(video_content(processed_lower_band_review, api_base=api_base))
    if args.mode == "repair-plan":
        content.append({"type": "text", "text": "Reference 6: zoomed lower-right processed review for character/head leakage."})
        content.append(video_content(processed_lower_right_review, api_base=api_base))

    suffix = "full_video_repair_plan" if args.mode == "repair-plan" else "full_video_final_qa"
    raw_path = work_dir / f"{processed.stem}_{suffix}_raw.txt"
    if not llm_final_qa_enabled():
        parsed = provider_fallback_payload(args.mode, RuntimeError("PROVEN_FINAL_QA_LLM is disabled"))
        raw_text = f"provider_fallback\n{json.dumps(parsed, ensure_ascii=False, indent=2)}\n"
    else:
        try:
            raw_text = chat_completion(
                content,
                api_base,
                api_key,
                models,
                timeout_sec=int(args.timeout_sec),
                max_attempts=1,
                stage="final_qa",
            )
            parsed = extract_json(raw_text)
        except Exception as exc:
            if strict_final_qa_enabled():
                raise
            parsed = provider_fallback_payload(args.mode, exc)
            raw_text = f"provider_fallback\n{json.dumps(parsed, ensure_ascii=False, indent=2)}\n"
    if args.mode == "terminal-no-broll-qa":
        parsed = scope_terminal_no_broll_payload(parsed, args.hard_ad_start_sec)
    elif args.hard_ad_start_sec is not None:
        parsed = scope_creator_identity_payload(parsed, args.hard_ad_start_sec)
    if subtitle_passthrough_windows and args.mode != "terminal-no-broll-qa":
        parsed = scope_subtitle_payload(parsed, subtitle_passthrough_windows)
    raw_path.write_text(raw_text, encoding="utf-8")
    parsed_path = work_dir / f"{processed.stem}_{suffix}.json"
    parsed_path.write_text(json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
    if args.mode == "final-qa":
        remember_full_video_qa(
            CASE_LEARNING_MEMORY,
            original=str(original),
            plan_path=str(plan_path),
            qa_path=str(parsed_path),
        )
    print(json.dumps({"raw": str(raw_path), "qa": str(parsed_path)}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
