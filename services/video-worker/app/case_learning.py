from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any


def load_memory(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {"cases": [], "patterns": {}}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {"cases": [], "patterns": {}}
    if not isinstance(payload, dict):
        return {"cases": [], "patterns": {}}
    payload.setdefault("cases", [])
    payload.setdefault("patterns", {})
    return payload


def save_memory(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _normalize_description(text: str) -> str:
    lowered = text.lower()
    lowered = re.sub(r"\s+", " ", lowered).strip()
    return lowered


def remember_full_video_qa(
    memory_path: Path,
    *,
    original: str,
    plan_path: str,
    qa_path: str,
) -> dict[str, Any]:
    memory = load_memory(memory_path)
    qa_payload = json.loads(Path(qa_path).read_text(encoding="utf-8"))
    issues = qa_payload.get("issues") or []
    case_row = {
        "original": original,
        "plan_path": plan_path,
        "qa_path": qa_path,
        "overall_score": qa_payload.get("overall_score", 0),
        "pass": bool(qa_payload.get("pass")),
        "issue_count": len(issues),
        "issues": issues,
    }
    memory["cases"].append(case_row)
    if len(memory["cases"]) > 200:
        memory["cases"] = memory["cases"][-200:]

    patterns: dict[str, Any] = memory.setdefault("patterns", {})
    for issue in issues:
        key = f"{issue.get('type', 'unknown')}|{_normalize_description(str(issue.get('description', '')))}"
        entry = patterns.setdefault(
            key,
            {
                "type": issue.get("type", "unknown"),
                "description": str(issue.get("description", "")),
                "count": 0,
                "examples": [],
            },
        )
        entry["count"] += 1
        if len(entry["examples"]) < 10:
            entry["examples"].append(
                {
                    "original": original,
                    "start": issue.get("start"),
                    "end": issue.get("end"),
                    "severity": issue.get("severity"),
                }
            )
    save_memory(memory_path, memory)
    return memory


def remember_issue_payload(
    memory_path: Path,
    *,
    original: str,
    source_path: str,
    payload_path: str,
    kind: str,
) -> dict[str, Any]:
    memory = load_memory(memory_path)
    payload = json.loads(Path(payload_path).read_text(encoding="utf-8"))
    issues = payload.get("issues") or []
    case_row = {
        "kind": kind,
        "original": original,
        "source_path": source_path,
        "payload_path": payload_path,
        "issue_count": len(issues),
        "issues": issues,
    }
    memory["cases"].append(case_row)
    if len(memory["cases"]) > 200:
        memory["cases"] = memory["cases"][-200:]

    patterns: dict[str, Any] = memory.setdefault("patterns", {})
    for issue in issues:
        key = f"{issue.get('type', 'unknown')}|{_normalize_description(str(issue.get('description', '')))}"
        entry = patterns.setdefault(
            key,
            {
                "type": issue.get("type", "unknown"),
                "description": str(issue.get("description", "")),
                "count": 0,
                "examples": [],
            },
        )
        entry["count"] += 1
        if len(entry["examples"]) < 10:
            entry["examples"].append(
                {
                    "original": original,
                    "source_path": source_path,
                    "severity": issue.get("severity"),
                    "start": issue.get("start"),
                    "end": issue.get("end"),
                }
            )
    save_memory(memory_path, memory)
    return memory


def build_learning_prompt_block(memory_path: Path, limit: int = 5) -> str:
    memory = load_memory(memory_path)
    raw_patterns = list(memory.get("patterns", {}).values())
    patterns = [item for item in raw_patterns if isinstance(item, dict)]
    patterns.sort(key=lambda item: int(item.get("count", 0)), reverse=True)
    lines = [
        "Stable template reminders from this library:",
        "- Never keep template-only gameplay scenery. Hard negatives include stone walls, dirt, grass blocks, leaves, ice walls, end-stone caves, floating islands, sky, cliffs, rails, lava, wooden planks, and other Minecraft/background textures.",
        "- If a white card, black panel, Google/Opal screen, logo screen, or other source UI is present but any thin strip of gameplay scenery leaks above, below, left, or right of it, that leaked strip is still background and must be excluded.",
        "- If the frame shows only gameplay/background scenery with no meaningful source UI/content, use full_green.",
        "- If uncertain between a tiny gameplay-only crop and real source material, prefer full_green for that interval and let later frames restore the real material.",
        "Historical failure reminders from this template library:",
    ]
    used = 0
    for item in patterns:
        description = str(item.get("description", "")).strip()
        count = int(item.get("count", 0))
        if not description or count <= 0:
            continue
        lines.append(f"- repeated {count}x: {description}")
        used += 1
        if used >= limit:
            break
    return "\n".join(lines)
