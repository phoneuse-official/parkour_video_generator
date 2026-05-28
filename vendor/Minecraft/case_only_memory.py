#!/usr/bin/env python3

from __future__ import annotations

import json
import re
from pathlib import Path


ISSUE_TAG_PATTERNS: dict[str, list[str]] = {
    "top_edge_leak": [
        r"top edge",
        r"above the material window",
        r"top strip",
        r"top of .* visible",
    ],
    "bottom_edge_leak": [
        r"bottom edge",
        r"below the window",
        r"retained below",
        r"visible at the bottom",
        r"remains below the window",
        r"lower edge",
    ],
    "character_leak": [
        r"cartoon character",
        r"character's head",
        r"character visible",
    ],
    "subtitle_leak": [
        r"subtitle",
        r"yellow word",
        r"yellow words",
    ],
    "background_leak": [
        r"minecraft background",
        r"background visible",
        r"gameplay",
    ],
    "material_crop": [
        r"cut off",
        r"cropped",
        r"partially cut off",
        r"material.*cropped",
    ],
    "mislocalized": [
        r"misaligned",
        r"wrong half",
        r"severely misaligned",
    ],
}


def _default_memory() -> dict:
    return {
        "version": 1,
        "template": "instagram_case_only_green",
        "runs": [],
        "critical_failures": [],
        "issue_counts": {},
        "adjustment_counts": {},
        "hint_counts": {},
    }


def load_memory(path: str | Path) -> dict:
    memory_path = Path(path)
    if not memory_path.exists():
        return _default_memory()
    try:
        data = json.loads(memory_path.read_text(encoding="utf-8"))
    except Exception:
        return _default_memory()
    merged = _default_memory()
    merged.update(data)
    return merged


def save_memory(path: str | Path, data: dict) -> None:
    memory_path = Path(path)
    memory_path.parent.mkdir(parents=True, exist_ok=True)
    memory_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def classify_issue(issue_text: str) -> list[str]:
    lowered = issue_text.lower()
    tags: list[str] = []
    for tag, patterns in ISSUE_TAG_PATTERNS.items():
        if any(re.search(pattern, lowered) for pattern in patterns):
            tags.append(tag)
    if not tags and issue_text.strip():
        tags.append("other")
    return tags


def summarize_memory_for_prompt(path: str | Path, max_lines: int = 6) -> str:
    memory = load_memory(path)
    lines: list[str] = []
    critical_failures = memory.get("critical_failures", [])

    if critical_failures:
        lines.append("Release-blocking failures seen before:")
        for failure in critical_failures[-2:]:
            tags = ", ".join(list(failure.get("issue_tags", []))[:4])
            notes = str(failure.get("notes", "")).strip()
            if notes:
                lines.append(f"- {tags}: {notes}")
            elif tags:
                lines.append(f"- {tags}")

    issue_counts = sorted(
        memory.get("issue_counts", {}).items(),
        key=lambda item: (-int(item[1]), item[0]),
    )
    adjustment_counts = sorted(
        memory.get("adjustment_counts", {}).items(),
        key=lambda item: (-int(item[1]), item[0]),
    )

    if issue_counts:
        lines.append("Common failure modes from earlier same-template runs:")
        for tag, count in issue_counts[:3]:
            lines.append(f"- {tag}: {count}")

    if adjustment_counts:
        lines.append("Successful correction patterns seen before:")
        for tag, count in adjustment_counts[:3]:
            lines.append(f"- {tag}: {count}")

    hint_counts = memory.get("hint_counts", {})
    ranked_hints = sorted(hint_counts.items(), key=lambda item: (-int(item[1]), item[0]))
    for hint, _ in ranked_hints[: max(0, max_lines - len(lines))]:
        lines.append(f"- {hint}")

    return "\n".join(lines[:max_lines]).strip()


def diff_plan_actions(plan_v1: dict, plan_v2: dict) -> list[str]:
    rows_v1 = {
        round(float(row["time_sec"]), 3): row
        for row in plan_v1.get("frames", [])
    }
    rows_v2 = {
        round(float(row["time_sec"]), 3): row
        for row in plan_v2.get("frames", [])
    }
    actions: list[str] = []

    for time_sec, row_v2 in rows_v2.items():
        row_v1 = rows_v1.get(time_sec)
        if row_v1 is None:
            continue
        action1 = row_v1.get("action")
        action2 = row_v2.get("action")
        bbox1 = row_v1.get("bbox_norm")
        bbox2 = row_v2.get("bbox_norm")

        if action1 != action2:
            actions.append(f"switch_{action1}_to_{action2}")
            continue
        if action2 != "keep_bbox" or not bbox1 or not bbox2:
            continue

        left1 = float(bbox1["x"])
        top1 = float(bbox1["y"])
        right1 = left1 + float(bbox1["w"])
        bottom1 = top1 + float(bbox1["h"])

        left2 = float(bbox2["x"])
        top2 = float(bbox2["y"])
        right2 = left2 + float(bbox2["w"])
        bottom2 = top2 + float(bbox2["h"])

        if top2 - top1 > 0.008:
            actions.append("shrink_top")
        if bottom1 - bottom2 > 0.008:
            actions.append("shrink_bottom")
        if left2 - left1 > 0.008:
            actions.append("shrink_left")
        if right1 - right2 > 0.008:
            actions.append("shrink_right")
        if left1 - left2 > 0.008:
            actions.append("expand_left")
        if top1 - top2 > 0.008:
            actions.append("expand_top")

    return actions


def _derived_hints(issue_tags: list[str], adjustments: list[str]) -> list[str]:
    hints: list[str] = []
    tag_set = set(issue_tags)
    action_set = set(adjustments)

    if "top_edge_leak" in tag_set or "shrink_top" in action_set:
        hints.append("Avoid thin Minecraft strips above wide dark panels; prefer a slightly lower top crop.")
    if "bottom_edge_leak" in tag_set or "character_leak" in tag_set or "shrink_bottom" in action_set:
        hints.append("Bottom edge often leaks gameplay or character heads; tighten the lower edge before keeping a card.")
    if "subtitle_leak" in tag_set:
        hints.append("Subtitle or yellow-word leaks are usually near the lower edge; do not include text outside the material window.")
    if "mislocalized" in tag_set or "material_crop" in tag_set:
        hints.append("If the detected box shifts to one side or cuts the main window, recentre on the dominant central card instead of a side fragment.")
    if "switch_keep_bbox_to_full_green" in action_set:
        hints.append("If the frame has no clean material window, prefer full_green over keeping ambiguous dark gameplay regions.")
    return hints


def record_run(
    memory_path: str | Path,
    *,
    shortcode: str,
    average_score: float,
    sampled_frames: int,
    score_rows: list[dict],
    plan_v1: dict,
    plan_v2: dict,
) -> dict:
    memory = load_memory(memory_path)

    issue_tags: list[str] = []
    for row in score_rows:
        for issue in row.get("issues", []):
            issue_tags.extend(classify_issue(str(issue)))
    for tag in issue_tags:
        memory["issue_counts"][tag] = int(memory["issue_counts"].get(tag, 0)) + 1

    adjustments = diff_plan_actions(plan_v1, plan_v2)
    for action in adjustments:
        memory["adjustment_counts"][action] = int(memory["adjustment_counts"].get(action, 0)) + 1

    hints = _derived_hints(issue_tags, adjustments)
    for hint in hints:
        memory["hint_counts"][hint] = int(memory["hint_counts"].get(hint, 0)) + 1

    memory["runs"].append(
        {
            "shortcode": shortcode,
            "average_score": average_score,
            "sampled_frames": sampled_frames,
            "issue_tags": sorted(set(issue_tags)),
            "adjustments": adjustments,
        }
    )
    memory["runs"] = memory["runs"][-12:]
    save_memory(memory_path, memory)
    return memory


def record_critical_failure(
    memory_path: str | Path,
    *,
    shortcode: str,
    processed_video: str,
    issue_tags: list[str],
    time_ranges: list[dict],
    notes: str,
    reviewer_result: dict | None = None,
) -> dict:
    memory = load_memory(memory_path)
    failure = {
        "shortcode": shortcode,
        "processed_video": processed_video,
        "issue_tags": sorted(set(issue_tags)),
        "time_ranges": time_ranges,
        "notes": notes,
        "reviewer_result": reviewer_result or {},
    }
    memory["critical_failures"].append(failure)
    memory["critical_failures"] = memory["critical_failures"][-20:]
    for tag in issue_tags:
        memory["issue_counts"][tag] = int(memory["issue_counts"].get(tag, 0)) + 3
    for hint in [
        "Never trust a single video-review pass when human screenshots show leaks or missing material.",
        "If humans catch subtitle, character, or Minecraft leaks, mark the run as a critical failure and block release.",
        "Tiny fragments or partial slivers are release-blocking failures, not acceptable keeps.",
    ]:
        memory["hint_counts"][hint] = int(memory["hint_counts"].get(hint, 0)) + 1
    save_memory(memory_path, memory)
    return memory
