from __future__ import annotations

import json
from pathlib import Path
from typing import Any


VIRAL_PATTERNS_PATH = Path(__file__).resolve().parent / "viral_patterns.json"


def load_viral_patterns() -> dict[str, Any]:
    try:
        payload = json.loads(VIRAL_PATTERNS_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}
    return payload if isinstance(payload, dict) else {}


def build_viral_strategy_prompt() -> str:
    patterns = load_viral_patterns()
    if not patterns:
        return ""

    lanes = patterns.get("lanes") or []
    lane_lines: list[str] = []
    for lane in lanes:
        if not isinstance(lane, dict):
            continue
        examples = lane.get("examples") or []
        example_text = "; ".join(
            f"{item.get('account', 'unknown')} {item.get('plays', '')} plays: {item.get('hook', '')}"
            for item in examples[:2]
            if isinstance(item, dict)
        )
        rules = "; ".join(str(rule) for rule in (lane.get("rules") or [])[:4])
        lane_lines.append(
            f"- {lane.get('name', 'unnamed lane')}: {lane.get('description', '')} "
            f"Rules: {rules}. Examples: {example_text}"
        )

    critic_rules = "\n".join(f"- {rule}" for rule in (patterns.get("scriptCriticRules") or []))
    visual_rules = "\n".join(f"- {rule}" for rule in (patterns.get("visualDirectorRules") or []))
    return f"""
--- PERSISTENT VIRAL INTELLIGENCE ---
This project has learned from the user's competitor research set. Use only the high-performing patterns below; do not imitate low-performing generic posts.

Winning lanes:
{chr(10).join(lane_lines)}

Script critic rules:
{critic_rules}

Visual director rules:
{visual_rules}

Before writing the final script, implicitly choose the most suitable lane for the topic. The first line must carry a hidden threat, free opportunity, technical mystery, or concrete workflow pain. Do not start with a flat definition or generic setup.
--- END PERSISTENT VIRAL INTELLIGENCE ---
""".strip()

