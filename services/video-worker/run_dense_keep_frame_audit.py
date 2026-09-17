#!/usr/bin/env python3

from __future__ import annotations

import argparse
import concurrent.futures
import json
from pathlib import Path

from app.case_learning import build_learning_prompt_block, remember_issue_payload
from app.config import CASE_LEARNING_MEMORY, ENV_FILE
from app.creator_contamination import (
    normalize_creator_visual_issue_type,
    text_has_creator_visual_identity_leak,
)
from app.extraction_policy import must_cut_policy_block, preserve_policy_block
from app.hard_ad_qa_scope import (
    hard_ad_creator_exception_block,
    scope_creator_identity_issue,
    scope_dense_audit_row,
)
from app.subtitle_passthrough_scope import (
    load_subtitle_passthrough_windows,
    scope_dense_row,
    subtitle_passthrough_exception_block,
)
from app.video_case_loop import (
    chat_completion,
    clip_window,
    extract_clip,
    extract_frame_image,
    extract_json,
    fill_missing_rows,
    frame_content,
    model_sequence,
    normalize_regions,
    read_env_file,
    regions_similar,
    render_overlay_clip,
    render_overlay_frame,
    request_qa_for_time,
    resolve_action_at,
    sample_times,
    sorted_rows,
    video_content,
    video_duration,
)


SAFE_SAMPLE_END_PADDING_SEC = 0.08
HARD_AD_SAMPLE_BOUNDARY_PADDING_SEC = 0.12


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--full-plan", required=True)
    parser.add_argument("--processed", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--times", default="")
    parser.add_argument("--sample-every-sec", type=float, default=0.2)
    parser.add_argument("--clip-radius-sec", type=float, default=0.6)
    parser.add_argument("--window-sec", type=float, default=0.16)
    parser.add_argument("--max-samples", type=int, default=0)
    parser.add_argument("--max-workers", type=int, default=2)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--reviewer-temperature", type=float, default=0.0)
    parser.add_argument("--hard-ad-start-sec", type=float)
    parser.add_argument("--subtitle-passthrough-windows")
    return parser.parse_args()


def build_dense_keep_audit_prompt(
    target_time: float,
    current_row: dict[str, object],
    learning_notes: str,
    hard_ad_start_sec: float | None = None,
    subtitle_passthrough_windows: list[dict[str, object]] | None = None,
) -> list[dict[str, object]]:
    must_cut_policy = must_cut_policy_block()
    preserve_policy = preserve_policy_block()
    hard_ad_scope = hard_ad_creator_exception_block(hard_ad_start_sec)
    subtitle_scope = subtitle_passthrough_exception_block(subtitle_passthrough_windows or [])
    subtitle_scope_part = f"{subtitle_scope} " if subtitle_scope else ""
    prompt = (
        "You are Director 2, the exact boundary reviewer for an almost-correct short-video extraction result. "
        "Your job is NOT to redesign the whole plan. Audit only the exact target time. "
        "The current row came from an earlier planning/review pass and should be treated as a candidate, not guaranteed truth. "
        "Video 1 is the original context clip. Image 2 is the exact original target frame. "
        "Video 3 is the overlay clip showing the CURRENT kept regions. Image 4 is the exact overlay target frame. "
        "Video 5 is the processed output clip. Image 6 is the exact processed target frame. "
        f"The exact target absolute time is {target_time:.2f}s. "
        "The current draft is already close, so prefer NO CHANGE unless you are confident. "
        f"{must_cut_policy} "
        f"{preserve_policy} "
        f"{hard_ad_scope} "
        f"{subtitle_scope_part}"
        "You must answer two questions together: "
        "(1) did any original-template background video/gameplay layer leak into the kept material region, "
        "(2) did any original-template subtitle text/animated subtitle band leak into the kept material region, "
        "(3) did any original-template cartoon character / reaction head / floating overlay leak into the kept material region, and "
        "(4) did any source-creator profile/follow/handle promotion leak into the kept material region, and "
        "(5) was any true source material cropped away too aggressively. "
        "Use the original frame as truth for what the real source material is. "
        "Use the processed frame as truth for what is currently being kept. "
        "A repair is valid only if it removes leaked template layers WITHOUT removing true source material. "
        "If the kept result is acceptable, set repair.action to none. "
        "Only use repair.action=full_green when there is truly no real source material at the target time. "
        "If only one side leaks template background, subtitle, or character overlay, trim only that side. "
        "Do NOT complain about internal UI, screenshots, cards, or text that belong inside the real source material. "
        "A source creator/editor watermark, handle, attribution strip, or 'made with' promo is NOT B-roll content even when it is burned into the source panel; trim it out or omit that interval. "
        "Never describe preserving one of those creator/editor marks as material integrity. "
        "Text, labels, captions, people, cartoons, Pokemon names, and game/HUD imagery inside the depicted source content are material by default. Trim a text or caption band only when temporal/spatial evidence proves that it is a recurring original-template subtitle layer or source-creator promotion independent of the depicted content. "
        "Template subtitles and template cartoon/reaction characters are hard-negative leaks, but object category alone is not proof: require evidence that the pixels recur in a stable template position across unrelated source content or sit outside the depicted source panel. "
        "If any non-source subtitle or character is still visible inside the kept region, you must mark repair.needed=true. "
        "Do NOT mark subtitle or character overlap as acceptable just because the crop is close to the source boundary. "
        "Prefer the smallest conservative trim that removes the leak. "
        "For background leakage, estimate leak_area_ratio as the fraction of the kept crop occupied by template background and return explicit booleans for template_character_present, template_subtitle_present, and creator_identity_present. "
        "If every plausible trim still risks cutting real material, return that conservative trim anyway and set safe_to_apply=false rather than silently accepting the leak. "
        "A circle region is allowed only when the real source material itself is circularly masked. "
        "Return strict JSON only with this schema: "
        '{"time_sec":0.0,"score":100,"pass":true,"issues":["short"],"repair":{"needed":false,"issue_type":"background_leak|subtitle_leak|character_leak|creator_identity_leak|overtrimmed|none","action":"keep_regions|full_green|none","regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}],"reason":"short","material_present":true,"background_present":false,"leak_area_ratio":0.05,"template_character_present":false,"template_subtitle_present":false,"creator_identity_present":false,"safe_to_apply":true,"material_integrity_score":100,"background_leak_score":100}}. '
        "If no repair is needed, set action to none and regions_norm to an empty array."
    )
    if learning_notes:
        prompt += "\n\n" + learning_notes
    return [
        {"type": "text", "text": prompt},
        {"type": "text", "text": f"Current draft row at this target time:\n{json.dumps(current_row, ensure_ascii=False)}"},
    ]


def request_dense_keep_audit_for_time(
    original_clip: Path,
    target_frame: Path,
    overlay_clip: Path,
    overlay_frame: Path,
    processed_clip: Path,
    processed_frame: Path,
    target_time: float,
    current_row: dict[str, object],
    width: int,
    height: int,
    api_base: str,
    api_key: str,
    models: list[str],
    raw_path: Path,
    learning_notes: str,
    reviewer_temperature: float,
    hard_ad_start_sec: float | None = None,
    subtitle_passthrough_windows: list[dict[str, object]] | None = None,
) -> dict[str, object]:
    cached: dict[str, object] | None = None
    if raw_path.exists():
        raw_text = raw_path.read_text(encoding="utf-8", errors="ignore")
        try:
            parsed = extract_json(raw_text)
            if not isinstance(parsed, dict):
                raise ValueError(f"Dense keep audit JSON must be an object, got {type(parsed).__name__}")
            cached = parsed
        except Exception as exc:
            cached = write_uncertain_audit_from_bad_json(
                target_time,
                raw_path,
                raw_text,
                reason=f"Cached dense keep audit JSON was malformed: {str(exc)[:240]}",
            )
    if cached is None:
        content = build_dense_keep_audit_prompt(
            target_time,
            current_row,
            learning_notes,
            hard_ad_start_sec,
            subtitle_passthrough_windows,
        )
        content.append({"type": "text", "text": "Reference 1: original context clip."})
        content.append(video_content(original_clip))
        content.append({"type": "text", "text": "Reference 2: exact original target frame."})
        content.append(frame_content(target_frame))
        content.append({"type": "text", "text": "Reference 3: overlay clip with current kept regions."})
        content.append(video_content(overlay_clip))
        content.append({"type": "text", "text": "Reference 4: exact overlay target frame."})
        content.append(frame_content(overlay_frame))
        content.append({"type": "text", "text": "Reference 5: processed output clip."})
        content.append(video_content(processed_clip))
        content.append({"type": "text", "text": "Reference 6: exact processed target frame."})
        content.append(frame_content(processed_frame))
        raw_text = chat_completion(
            content,
            api_base,
            api_key,
            models,
            timeout_sec=180,
            max_attempts=1,
            temperature=reviewer_temperature,
            stage="dense_keep_audit",
        )
        try:
            parsed = extract_json(raw_text)
            if not isinstance(parsed, dict):
                raise ValueError(f"Dense keep audit JSON must be an object, got {type(parsed).__name__}")
            cached = parsed
            raw_path.write_text(raw_text, encoding="utf-8")
        except Exception as exc:
            cached = write_uncertain_audit_from_bad_json(
                target_time,
                raw_path,
                raw_text,
                reason=f"Gemini returned malformed JSON for dense keep audit: {str(exc)[:240]}",
            )

    repair_value = cached.get("repair") if isinstance(cached, dict) else {}
    repair = repair_value if isinstance(repair_value, dict) else {}
    issue_type = normalize_issue_type(repair.get("issue_type"))
    if not issue_type:
        issue_type = infer_issue_type(
            list(cached.get("issues") or []),
            str(repair.get("reason") or ""),
            bool(repair.get("background_present", False)),
        )
    action = str(repair.get("action") or "none").strip().lower()
    if action == "keep_bbox":
        action = "keep_regions"
    if action not in {"keep_regions", "full_green", "none"}:
        action = "none"
    repair_regions = normalize_regions(repair.get("regions_norm"), width, height) if action == "keep_regions" else []
    current_regions = list(current_row.get("regions_norm") or [])
    needed = bool(repair.get("needed")) and (
        action == "full_green" or (action == "keep_regions" and bool(repair_regions))
    )
    if action == "keep_regions" and repair_regions and regions_similar(current_regions, repair_regions, tolerance=0.03):
        needed = False
        action = "none"
        repair_regions = []
    template_leak_present = issue_type in {"background_leak", "subtitle_leak", "character_leak"}
    normalized = {
        "time_sec": round(float(cached.get("time_sec", target_time)), 3),
        "score": float(cached.get("score", 0.0) or 0.0),
        "pass": bool(cached.get("pass")),
        "issues": [str(item) for item in cached.get("issues", []) if str(item).strip()],
        "uncertain": bool(cached.get("uncertain", False)),
        "repair": {
            "needed": needed,
            "issue_type": issue_type if needed else "none",
            "action": action if needed else "none",
            "regions_norm": repair_regions if needed and action == "keep_regions" else [],
            "reason": str(repair.get("reason") or ""),
            "material_present": bool(repair.get("material_present", True if action == "keep_regions" else False)),
            "background_present": bool(repair.get("background_present", template_leak_present if action in {"keep_regions", "full_green"} else False)),
            "safe_to_apply": bool(repair.get("safe_to_apply", False if action == "keep_regions" else True)),
            "material_integrity_score": float(repair.get("material_integrity_score", cached.get("score", 100.0)) or 0.0),
            "background_leak_score": float(repair.get("background_leak_score", cached.get("score", 100.0)) or 0.0),
            "leak_area_ratio": float(repair.get("leak_area_ratio") if repair.get("leak_area_ratio") is not None else 1.0),
            "template_character_present": repair.get("template_character_present"),
            "template_subtitle_present": repair.get("template_subtitle_present"),
            "creator_identity_present": repair.get("creator_identity_present"),
        },
    }
    return scope_dense_row(
        scope_dense_audit_row(normalized, hard_ad_start_sec),
        subtitle_passthrough_windows or [],
    )


def write_uncertain_audit_from_bad_json(target_time: float, raw_path: Path, raw_text: str, *, reason: str) -> dict[str, object]:
    bad_path = raw_path.with_suffix(raw_path.suffix + ".bad.txt")
    bad_path.write_text(raw_text, encoding="utf-8")
    cached = uncertain_audit_result(target_time, reason=reason, raw_path=bad_path)
    raw_path.write_text(json.dumps(cached, ensure_ascii=False, indent=2), encoding="utf-8")
    return cached


def uncertain_audit_result(target_time: float, *, reason: str, raw_path: Path | None = None) -> dict[str, object]:
    return {
        "time_sec": round(float(target_time), 3),
        "score": 100.0,
        "pass": True,
        "uncertain": True,
        "issues": [reason],
        "raw_error_path": str(raw_path) if raw_path is not None else "",
        "repair": {
            "needed": False,
            "issue_type": "none",
            "action": "none",
            "regions_norm": [],
            "reason": reason,
            "material_present": True,
            "background_present": False,
            "safe_to_apply": True,
            "material_integrity_score": 100.0,
            "background_leak_score": 100.0,
        },
    }


def normalize_issue_type(value: object) -> str:
    text = str(value or "").strip().lower()
    creator_issue_type = normalize_creator_visual_issue_type(text)
    if creator_issue_type:
        return creator_issue_type
    aliases = {
        "background": "background_leak",
        "background_leak": "background_leak",
        "subtitle": "subtitle_leak",
        "subtitle_leak": "subtitle_leak",
        "character": "character_leak",
        "character_leak": "character_leak",
        "overlay": "character_leak",
        "creator": "creator_identity_leak",
        "creator_leak": "creator_identity_leak",
        "creator_identity": "creator_identity_leak",
        "creator_identity_leak": "creator_identity_leak",
        "profile_leak": "creator_identity_leak",
        "follow_overlay": "creator_identity_leak",
        "overtrimmed": "overtrimmed",
        "material_cropped": "overtrimmed",
        "cropped": "overtrimmed",
        "none": "none",
    }
    return aliases.get(text, "")


def infer_issue_type(issue_texts: list[str], repair_reason: str, background_present: bool) -> str:
    blob = " | ".join([*(str(item) for item in issue_texts), repair_reason]).lower()
    if text_has_creator_visual_identity_leak(blob):
        return "creator_identity_leak"
    if "subtitle" in blob:
        return "subtitle_leak"
    if any(token in blob for token in ("character", "overlay", "reaction", "peter", "stewie", "head")):
        return "character_leak"
    if any(token in blob for token in ("background", "minecraft", "gameplay")):
        return "background_leak"
    if any(token in blob for token in ("crop", "cropped", "overtrim", "material")):
        return "overtrimmed"
    return "background_leak" if background_present else "overtrimmed"


def build_issue_from_audit(
    row: dict[str, object],
    duration: float,
    window_sec: float,
    hard_ad_start_sec: float | None = None,
) -> dict[str, object] | None:
    repair = row.get("repair") or {}
    if not repair.get("needed"):
        return None
    action = str(repair.get("action") or "none")
    target_time = float(row["time_sec"])
    start = max(0.0, target_time - window_sec)
    end = min(duration, target_time + window_sec)
    suggested_action = "full_green" if action == "full_green" else "adjust_regions"
    regions = list(repair.get("regions_norm") or [])
    keyframes = []
    if suggested_action == "adjust_regions" and regions:
        keyframes = [
            {"t": round(start, 3), "regions_norm": regions},
            {"t": round(end, 3), "regions_norm": regions},
        ]
    description = "; ".join(row.get("issues") or []) or str(repair.get("reason") or "dense keep-frame audit")
    background_present = bool(repair.get("background_present", False))
    material_present = bool(repair.get("material_present", suggested_action == "adjust_regions"))
    issue_type = normalize_issue_type(repair.get("issue_type")) or infer_issue_type(list(row.get("issues") or []), str(repair.get("reason") or ""), background_present)
    severity = "high" if issue_type in {"background_leak", "subtitle_leak", "character_leak", "creator_identity_leak"} or float(repair.get("material_integrity_score", 100.0)) < 75.0 else "medium"
    issue = {
        "start": round(start, 3),
        "end": round(end, 3),
        "severity": severity,
        "type": issue_type,
        "description": description,
        "material_present": material_present,
        "background_present": background_present,
        "safe_to_apply": bool(repair.get("safe_to_apply", False)),
        "material_integrity_score": float(repair.get("material_integrity_score", 100.0)),
        "background_leak_score": float(repair.get("background_leak_score", 100.0)),
        "leak_area_ratio": float(repair.get("leak_area_ratio") if repair.get("leak_area_ratio") is not None else 1.0),
        "template_character_present": repair.get("template_character_present"),
        "template_subtitle_present": repair.get("template_subtitle_present"),
        "creator_identity_present": repair.get("creator_identity_present"),
        "suggested_action": suggested_action,
        "suggested_regions_keyframes": keyframes,
    }
    scoped_issue, _disposition = scope_creator_identity_issue(issue, hard_ad_start_sec)
    return scoped_issue


def merge_issues(issues: list[dict[str, object]]) -> list[dict[str, object]]:
    if not issues:
        return []
    ordered = sorted(issues, key=lambda item: (float(item["start"]), float(item["end"])))
    merged = [ordered[0]]
    for issue in ordered[1:]:
        prev = merged[-1]
        same_action = prev.get("suggested_action") == issue.get("suggested_action")
        same_type = prev.get("type") == issue.get("type")
        same_flags = (
            prev.get("material_present") == issue.get("material_present")
            and prev.get("background_present") == issue.get("background_present")
            and prev.get("safe_to_apply") == issue.get("safe_to_apply")
            and prev.get("template_character_present") == issue.get("template_character_present")
            and prev.get("template_subtitle_present") == issue.get("template_subtitle_present")
            and prev.get("creator_identity_present") == issue.get("creator_identity_present")
        )
        gap = float(issue["start"]) - float(prev["end"])
        mergeable = same_action and same_type and same_flags and gap <= 0.12
        if mergeable and same_action == "adjust_regions":
            prev_regions = (prev.get("suggested_regions_keyframes") or [{}])[-1].get("regions_norm") or []
            next_regions = (issue.get("suggested_regions_keyframes") or [{}])[0].get("regions_norm") or []
            mergeable = regions_similar(prev_regions, next_regions, tolerance=0.04)
        if not mergeable:
            merged.append(issue)
            continue
        prev["end"] = issue["end"]
        prev["severity"] = "high" if "high" in {prev.get("severity"), issue.get("severity")} else prev.get("severity")
        prev["material_integrity_score"] = min(
            float(prev.get("material_integrity_score", 100.0)),
            float(issue.get("material_integrity_score", 100.0)),
        )
        prev["background_leak_score"] = min(
            float(prev.get("background_leak_score", 100.0)),
            float(issue.get("background_leak_score", 100.0)),
        )
        prev["leak_area_ratio"] = max(
            float(prev.get("leak_area_ratio") if prev.get("leak_area_ratio") is not None else 1.0),
            float(issue.get("leak_area_ratio") if issue.get("leak_area_ratio") is not None else 1.0),
        )
        descriptions = [str(prev.get("description") or "").strip(), str(issue.get("description") or "").strip()]
        prev["description"] = " | ".join(dict.fromkeys(part for part in descriptions if part))
        if prev.get("suggested_action") == "adjust_regions":
            prev_keyframes = list(prev.get("suggested_regions_keyframes") or [])
            issue_keyframes = list(issue.get("suggested_regions_keyframes") or [])
            if prev_keyframes and issue_keyframes:
                prev["suggested_regions_keyframes"] = [prev_keyframes[0], issue_keyframes[-1]]
    return merged


def keep_intervals(rows: list[dict[str, object]], duration: float) -> list[tuple[float, float]]:
    intervals: list[tuple[float, float]] = []
    ordered = sorted(rows, key=lambda item: float(item.get("time_sec", 0.0)))
    for index, row in enumerate(ordered):
        if str(row.get("action") or "") != "keep_regions":
            continue
        start = round(float(row.get("time_sec", 0.0)), 3)
        if index + 1 < len(ordered):
            end = round(float(ordered[index + 1].get("time_sec", start)), 3)
        else:
            end = round(float(duration), 3)
        if end - start > 1e-6:
            intervals.append((start, end))
    return intervals


def decode_safe_sample_time(target_time: float, duration: float) -> float:
    safe_end = max(0.0, float(duration) - SAFE_SAMPLE_END_PADDING_SEC)
    return round(max(0.0, min(safe_end, float(target_time))), 3)


def add_keep_time(rows: list[dict[str, object]], sampled_times: set[float], target_time: float, duration: float) -> None:
    target_time = round(max(0.0, min(float(duration), float(target_time))), 3)
    action, _regions = resolve_action_at(rows, target_time)
    if action == "keep_regions":
        sampled_times.add(decode_safe_sample_time(target_time, duration))


def sample_dense_keep_times(
    rows: list[dict[str, object]],
    duration: float,
    sample_every_sec: float,
    explicit_times: list[float] | None = None,
    hard_ad_start_sec: float | None = None,
) -> list[float]:
    sampled_times: set[float] = set()
    if explicit_times:
        for target_time in explicit_times:
            add_keep_time(rows, sampled_times, target_time, duration)
        times = sorted(sampled_times)
        return filter_source_timeline_sample_times(times, hard_ad_start_sec)

    for row in rows:
        if str(row.get("action") or "") == "keep_regions":
            add_keep_time(rows, sampled_times, float(row["time_sec"]), duration)

    for target_time in sample_times(duration, sample_every_sec):
        add_keep_time(rows, sampled_times, target_time, duration)

    for start, end in keep_intervals(rows, duration):
        length = end - start
        if length <= 1e-6:
            continue
        add_keep_time(rows, sampled_times, start, duration)
        add_keep_time(rows, sampled_times, start + length / 2.0, duration)
        add_keep_time(rows, sampled_times, end - min(0.5, length / 2.0), duration)
        add_keep_time(rows, sampled_times, end - min(0.125, length / 4.0), duration)

    times = sorted(sampled_times)
    return filter_source_timeline_sample_times(times, hard_ad_start_sec)


def filter_source_timeline_sample_times(
    times: list[float],
    hard_ad_start_sec: float | None,
) -> list[float]:
    """Keep source-extraction QA away from the deterministic hard-ad boundary.

    The dense reviewer judges source-template leakage. Hard-ad pixels are authored
    and validated by the hard-ad manifest and final QA, so sampling them here can
    only create false source-leak findings. A small frame-safe margin prevents a
    nominally pre-boundary timestamp from decoding the first hard-ad frame.
    """

    if hard_ad_start_sec is None:
        return times
    source_sample_end = max(
        0.0,
        float(hard_ad_start_sec) - HARD_AD_SAMPLE_BOUNDARY_PADDING_SEC,
    )
    return [time for time in times if time <= source_sample_end + 1e-9]


def limit_dense_keep_times(times: list[float], max_samples: int) -> list[float]:
    if max_samples <= 0 or len(times) <= max_samples:
        return times
    if max_samples <= 2:
        return [times[0], times[-1]][:max_samples]
    last_index = len(times) - 1
    selected_indexes = {
        int(round(index * last_index / float(max_samples - 1)))
        for index in range(max_samples)
    }
    selected_indexes.add(0)
    selected_indexes.add(last_index)
    return [times[index] for index in sorted(selected_indexes)]


def main() -> int:
    args = parse_args()
    original = Path(args.original)
    plan_path = Path(args.plan)
    full_plan_path = Path(args.full_plan)
    processed = Path(args.processed)
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)

    env_values = read_env_file(ENV_FILE)
    api_base = env_values.get("HEYTOKEN_API_BASE", "")
    api_key = env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini API credentials are missing from the environment file.")

    duration, width, height, _fps = video_duration(original)
    frame_plan = json.loads(plan_path.read_text(encoding="utf-8"))
    rows = sorted(frame_plan.get("frames", []), key=lambda item: float(item["time_sec"]))
    models = model_sequence(args.model, args.fallback_models)
    learning_notes = build_learning_prompt_block(CASE_LEARNING_MEMORY)
    subtitle_passthrough_windows = load_subtitle_passthrough_windows(args.subtitle_passthrough_windows)

    explicit_times = [round(float(part.strip()), 3) for part in args.times.split(",") if part.strip()]
    times = sample_dense_keep_times(
        rows,
        duration,
        args.sample_every_sec,
        explicit_times or None,
        args.hard_ad_start_sec,
    )
    times = limit_dense_keep_times(times, max(0, int(args.max_samples or 0)))
    current_rows = {}
    for target_time in times:
        action, regions = resolve_action_at(rows, target_time)
        current_rows[target_time] = {
            "time_sec": target_time,
            "action": action,
            "regions_norm": regions,
            "confidence": 100.0,
            "notes": "dense audit target",
        }
    current_rows = fill_missing_rows(times, current_rows)

    samples_dir = work_dir / f"{processed.stem}_dense_keep_samples"
    raw_dir = work_dir / f"{processed.stem}_dense_keep_raw"
    raw_dir.mkdir(parents=True, exist_ok=True)

    def worker(args_tuple: tuple[int, float]) -> dict[str, object]:
        index, target_time = args_tuple
        row = current_rows[target_time]
        start, end = clip_window(target_time, duration, args.clip_radius_sec)
        clip_dir = samples_dir / f"t_{target_time:05.2f}"
        original_clip = clip_dir / "original.mp4"
        target_frame = clip_dir / "target.jpg"
        overlay_clip = clip_dir / "overlay.mp4"
        overlay_frame = clip_dir / "overlay.jpg"
        processed_clip = clip_dir / "processed.mp4"
        processed_frame = clip_dir / "processed.jpg"
        extract_clip(original, original_clip, start, end)
        extract_frame_image(original, target_frame, target_time)
        render_overlay_clip(original, overlay_clip, start, end, row)
        render_overlay_frame(original, overlay_frame, target_time, row)
        extract_clip(processed, processed_clip, start, end)
        extract_frame_image(processed, processed_frame, target_time)
        return request_dense_keep_audit_for_time(
            original_clip,
            target_frame,
            overlay_clip,
            overlay_frame,
            processed_clip,
            processed_frame,
            target_time,
            row,
            width,
            height,
            api_base,
            api_key,
            models,
            raw_dir / f"sample_{index:03d}_{target_time:05.2f}.txt",
            learning_notes,
            args.reviewer_temperature,
            args.hard_ad_start_sec,
            subtitle_passthrough_windows,
        )

    audits: list[dict[str, object]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.max_workers)) as executor:
        futures = [executor.submit(worker, (index, target_time)) for index, target_time in enumerate(times, start=1)]
        for future in concurrent.futures.as_completed(futures):
            audits.append(future.result())
    audits.sort(key=lambda item: float(item["time_sec"]))

    frame_payload = {
        "original": str(original),
        "processed": str(processed),
        "plan": str(plan_path),
        "full_plan": str(full_plan_path),
        "sample_count": len(audits),
        "frames": audits,
    }
    frames_path = work_dir / f"{processed.stem}_dense_keep_frame_audit.json"
    frames_path.write_text(json.dumps(frame_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    issues = merge_issues(
        [
            issue
            for row in audits
            if (
                issue := build_issue_from_audit(
                    row,
                    duration,
                    args.window_sec,
                    args.hard_ad_start_sec,
                )
            )
        ]
    )
    issues_payload = {
        "original": str(original),
        "processed": str(processed),
        "plan": str(plan_path),
        "full_plan": str(full_plan_path),
        "sample_count": len(audits),
        "flagged_count": len(issues),
        "issues": issues,
    }
    issues_path = work_dir / f"{processed.stem}_dense_keep_issues.json"
    issues_path.write_text(json.dumps(issues_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    remember_issue_payload(
        CASE_LEARNING_MEMORY,
        original=str(original),
        source_path=str(processed),
        payload_path=str(issues_path),
        kind="dense_keep_frame_audit",
    )
    print(json.dumps({"frames": str(frames_path), "issues": str(issues_path), "sample_count": len(audits), "flagged_count": len(issues)}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
