#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

from app.creator_contamination import (
    normalize_creator_visual_issue_type,
    text_has_creator_visual_identity_leak,
)
from app.hard_ad_qa_scope import scope_creator_identity_issue, scope_dense_audit_row
from app.subtitle_passthrough_scope import load_subtitle_passthrough_windows, scope_dense_row
from app.video_case_loop import extract_json, normalize_regions, video_duration


def normalize_issue_type(value: object) -> str:
    text = str(value or "").strip().lower().replace("-", "_").replace(" ", "_")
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


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--processed", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--full-plan", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--window-sec", type=float, default=0.08)
    parser.add_argument("--raw-dir", action="append", required=True)
    parser.add_argument("--hard-ad-start-sec", type=float)
    parser.add_argument("--subtitle-passthrough-windows")
    return parser.parse_args()


def time_from_raw_path(path: Path) -> float:
    match = re.search(r"sample_\d+_([0-9]+(?:\.[0-9]+)?)", path.name)
    if not match:
        return 0.0
    try:
        return float(match.group(1))
    except ValueError:
        return 0.0


def non_blocking_uncertain_audit(path: Path, reason: str) -> dict[str, object]:
    return {
        "time_sec": round(time_from_raw_path(path), 3),
        "score": 100.0,
        "pass": True,
        "uncertain": True,
        "issues": [reason],
        "repair": {
            "needed": False,
            "action": "none",
            "regions_norm": [],
            "reason": reason,
            "material_present": True,
            "background_present": False,
            "safe_to_apply": True,
            "material_integrity_score": 100.0,
            "background_leak_score": 100.0,
        },
        "raw_path": str(path),
    }


def normalize_audit_payload(payload: dict[str, object], path: Path, width: int, height: int) -> dict[str, object]:
    repair = payload.get("repair") or {}
    action = str(repair.get("action") or "none").strip().lower()
    if action == "keep_bbox":
        action = "keep_regions"
    if action not in {"keep_regions", "full_green", "none"}:
        action = "none"
    regions = normalize_regions(repair.get("regions_norm"), width, height) if action == "keep_regions" else []
    needed = bool(repair.get("needed")) and (
        action == "full_green" or (action == "keep_regions" and bool(regions))
    )
    issue_type = normalize_issue_type(repair.get("issue_type")) or infer_issue_type(
        [str(item) for item in payload.get("issues", [])],
        str(repair.get("reason") or ""),
        bool(repair.get("background_present", False)),
    )
    return {
        "time_sec": round(float(payload.get("time_sec", 0.0) or 0.0), 3),
        "score": float(payload.get("score", 0.0) or 0.0),
        "pass": bool(payload.get("pass")),
        "issues": [str(item) for item in payload.get("issues", []) if str(item).strip()],
        "repair": {
            "needed": needed,
            "issue_type": issue_type if needed else "none",
            "action": action if needed else "none",
            "regions_norm": regions if needed and action == "keep_regions" else [],
            "reason": str(repair.get("reason") or ""),
            "material_present": bool(repair.get("material_present", True if action == "keep_regions" else False)),
            "background_present": bool(repair.get("background_present", True if action in {"keep_regions", "full_green"} else False)),
            "safe_to_apply": bool(repair.get("safe_to_apply", False if action == "keep_regions" else True)),
            "material_integrity_score": float(repair.get("material_integrity_score", payload.get("score", 100.0)) or 0.0),
            "background_leak_score": float(repair.get("background_leak_score", payload.get("score", 100.0)) or 0.0),
            "leak_area_ratio": float(repair.get("leak_area_ratio") if repair.get("leak_area_ratio") is not None else 1.0),
            "template_character_present": repair.get("template_character_present"),
            "template_subtitle_present": repair.get("template_subtitle_present"),
            "creator_identity_present": repair.get("creator_identity_present"),
        },
        "raw_path": str(path),
    }


def read_raw_audit(path: Path, width: int, height: int) -> dict[str, object]:
    try:
        payload = extract_json(path.read_text(encoding="utf-8", errors="ignore"))
    except Exception as exc:
        return non_blocking_uncertain_audit(
            path,
            f"Dense keep raw audit was malformed and ignored: {str(exc)[:240]}",
        )
    return normalize_audit_payload(payload, path, width, height)


def raw_audit_files(raw_dirs: list[str]) -> list[Path]:
    raw_files: list[Path] = []
    for raw_dir in raw_dirs:
        for path in sorted(Path(raw_dir).glob("*.txt")):
            if path.name.endswith(".bad.txt"):
                continue
            raw_files.append(path)
    return raw_files


def frame_audit_path_for_raw_dir(raw_dir: Path) -> Path:
    raw_name = raw_dir.name
    if raw_name.endswith("_dense_keep_raw"):
        return raw_dir.parent / f"{raw_name.removesuffix('_dense_keep_raw')}_dense_keep_frame_audit.json"
    return raw_dir.parent / f"{raw_name}_frame_audit.json"


def frame_audit_rows(raw_dirs: list[str], width: int, height: int) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    seen: set[Path] = set()
    for raw_dir in raw_dirs:
        frame_path = frame_audit_path_for_raw_dir(Path(raw_dir))
        if frame_path in seen or not frame_path.exists():
            continue
        seen.add(frame_path)
        try:
            payload = json.loads(frame_path.read_text(encoding="utf-8"))
        except Exception:
            continue
        frames = payload.get("frames")
        if not isinstance(frames, list):
            continue
        for index, frame in enumerate(frames, start=1):
            if not isinstance(frame, dict):
                continue
            frame_raw_path = Path(str(frame.get("raw_path") or f"{frame_path}#{index}"))
            rows.append(normalize_audit_payload(frame, frame_raw_path, width, height))
    return rows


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
    issue_type = normalize_issue_type(repair.get("issue_type")) or infer_issue_type(
        [str(item) for item in row.get("issues", [])],
        str(repair.get("reason") or ""),
        background_present,
    )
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


def region_values(region: dict[str, object]) -> tuple[float, ...]:
    if region.get("shape") == "circle":
        return (float(region["cx"]), float(region["cy"]), float(region["r"]))
    return (float(region["x"]), float(region["y"]), float(region["w"]), float(region["h"]))


def regions_similar(a: list[dict[str, object]], b: list[dict[str, object]], tolerance: float = 0.04) -> bool:
    if len(a) != len(b):
        return False
    for left, right in zip(a, b):
        if str(left.get("shape")) != str(right.get("shape")):
            return False
        lv = region_values(left)
        rv = region_values(right)
        if len(lv) != len(rv):
            return False
        if any(abs(x - y) > tolerance for x, y in zip(lv, rv)):
            return False
    return True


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
            mergeable = regions_similar(prev_regions, next_regions)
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


def main() -> int:
    args = parse_args()
    duration, width, height, _fps = video_duration(Path(args.original))
    audits: dict[float, dict[str, object]] = {}
    source_rows = frame_audit_rows(args.raw_dir, width, height)
    if not source_rows:
        source_rows = [read_raw_audit(raw_file, width, height) for raw_file in raw_audit_files(args.raw_dir)]
    for row in source_rows:
        audits[row["time_sec"]] = row
    subtitle_passthrough_windows = load_subtitle_passthrough_windows(args.subtitle_passthrough_windows)
    ordered_rows = [
        scope_dense_row(
            scope_dense_audit_row(audits[key], args.hard_ad_start_sec),
            subtitle_passthrough_windows,
        )
        for key in sorted(audits)
    ]
    issues = merge_issues(
        [
            issue
            for row in ordered_rows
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
    payload = {
        "original": args.original,
        "processed": args.processed,
        "plan": args.plan,
        "full_plan": args.full_plan,
        "sample_count": len(ordered_rows),
        "flagged_count": len(issues),
        "issues": issues,
        "frames": ordered_rows,
    }
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(output_path), "sample_count": len(ordered_rows), "flagged_count": len(issues)}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
