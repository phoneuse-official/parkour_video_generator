from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any


SCRIPT_VARIANT_VERSION = 1


HOOK_FAMILIES = [
    "before_action",
    "problem",
    "demo",
    "mistake",
    "tool",
    "urgency",
]


def _row_value(row: Any, key: str, default: str = "") -> str:
    if row is None:
        return default
    try:
        value = row[key]
    except Exception:
        if isinstance(row, dict):
            value = row.get(key, default)
        else:
            value = getattr(row, key, default)
    if value is None:
        return default
    return str(value)


def _clean_text(value: str) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _all_segment_text(payload: dict[str, Any]) -> str:
    return _clean_text(" ".join(str(segment.get("text") or "") for segment in payload.get("segments") or []))


def _detect_topic(parent_text: str, row: Any | None) -> str:
    blob = " ".join(
        [
            parent_text,
            _row_value(row, "product_name"),
            _row_value(row, "product_summary"),
            _row_value(row, "cta_text"),
        ]
    ).lower()
    if any(term in blob for term in ["stock", "trade", "ticker", "portfolio", "risk"]):
        return "stock_ai"
    if any(term in blob for term in ["copilot", "microsoft", "windows", "pc"]):
        return "copilot"
    if any(term in blob for term in ["free", "app", "ai", "tool"]):
        return "ai_tool"
    return "generic"


def _product_label(row: Any | None, fallback: str) -> str:
    name = _clean_text(_row_value(row, "product_name"))
    if name:
        return name
    return fallback


def _cta(row: Any | None, fallback: str) -> str:
    value = _clean_text(_row_value(row, "cta_text"))
    if value:
        return value
    return fallback


def _summary(row: Any | None) -> str:
    return _clean_text(_row_value(row, "product_summary"))


def _stock_ai_lines(row: Any | None, family: str) -> list[str]:
    product = _product_label(row, "this free AI stock app")
    cta = _cta(row, "Comment trade to get it")
    hooks = {
        "before_action": f"Before you buy another stock, ask {product} one question.",
        "problem": "Most people guess the trade and check the risk after.",
        "demo": f"I typed a stock question into {product} and got the risk first.",
        "mistake": "The expensive mistake is buying before you understand what can go wrong.",
        "tool": f"{product} is like a sanity check before the trade.",
        "urgency": "Do not buy blindly when AI can check the risk in seconds.",
    }
    return [
        hooks.get(family, hooks["before_action"]),
        "Type the ticker or the question you are stuck on.",
        "It explains the upside, the downside, and the risk in plain English.",
        "You still make the decision, but you are not guessing from a chart.",
        cta,
    ]


def _copilot_lines(row: Any | None, family: str) -> list[str]:
    summary = _summary(row)
    cta = _cta(row, "Watch the next part")
    hooks = {
        "before_action": "Before you ignore that new Windows pop-up, look what it installed.",
        "problem": "My PC added Copilot without asking, and that is the weird part.",
        "demo": "I opened the computer and this Microsoft assistant was already there.",
        "mistake": "Most people click past this, but the install is the whole story.",
        "tool": "This is not just another icon on the taskbar.",
        "urgency": "If your PC suddenly changed, check what Windows added first.",
    }
    body = [
        hooks.get(family, hooks["problem"]),
        summary or "The point is not the button. It is how quietly the feature appears.",
        "That is why this clip hits fast.",
        "It feels like the computer made the decision before you did.",
        cta,
    ]
    return body


def _ai_tool_lines(row: Any | None, family: str) -> list[str]:
    product = _product_label(row, "this AI tool")
    summary = _summary(row)
    cta = _cta(row, "Try it from the link")
    hooks = {
        "before_action": f"Before you do this manually again, ask {product}.",
        "problem": "The slow part is not the work. It is guessing where to start.",
        "demo": f"I gave {product} one prompt and it turned the messy part into steps.",
        "mistake": "Most people waste time fixing the wrong thing first.",
        "tool": f"{product} is built for the part you keep repeating.",
        "urgency": "If you are still doing this by hand, this saves the next hour.",
    }
    return [
        hooks.get(family, hooks["tool"]),
        summary or "It turns the question into a clear next move.",
        "The value is speed, but the real win is fewer bad guesses.",
        "Use it when the task needs a second brain.",
        cta,
    ]


def _generic_lines(row: Any | None, family: str, parent_text: str) -> list[str]:
    product = _product_label(row, "this clip")
    cta = _cta(row, "Watch the ending")
    hooks = {
        "before_action": f"Before you scroll, watch what happens in {product}.",
        "problem": "The first second looks normal, but the detail is the point.",
        "demo": "Here is the part most people miss on the first watch.",
        "mistake": "If you only watch the background, you miss the real move.",
        "tool": f"{product} works because the setup is simple and fast.",
        "urgency": "Do not blink. The important part happens fast.",
    }
    parent_hint = " ".join(parent_text.split()[:18]).strip()
    return [
        hooks.get(family, hooks["demo"]),
        parent_hint or "The setup changes the whole read.",
        "That is why the clip keeps moving.",
        "Every second needs to make the next second easier to watch.",
        cta,
    ]


def build_variant_script_lines(parent_payload: dict[str, Any], row: Any | None, variant_index: int) -> list[str]:
    parent_text = _all_segment_text(parent_payload)
    family = HOOK_FAMILIES[(max(1, int(variant_index or 1)) - 1) % len(HOOK_FAMILIES)]
    topic = _detect_topic(parent_text, row)
    if topic == "stock_ai":
        return _stock_ai_lines(row, family)
    if topic == "copilot":
        return _copilot_lines(row, family)
    if topic == "ai_tool":
        return _ai_tool_lines(row, family)
    return _generic_lines(row, family, parent_text)


def _tokenize_script(lines: list[str]) -> list[str]:
    text = " ".join(_clean_text(line) for line in lines if _clean_text(line))
    tokens = re.findall(r"[A-Za-z0-9#@$%&+.'-]+|[^\sA-Za-z0-9]", text)
    words = [token for token in tokens if token.strip()]
    return words or ["Watch", "this", "part"]


def _rewrite_segments(parent_segments: list[dict[str, Any]], script_tokens: list[str]) -> list[dict[str, Any]]:
    rewritten: list[dict[str, Any]] = []
    token_count = len(script_tokens)
    for index, segment in enumerate(parent_segments):
        if not isinstance(segment, dict):
            continue
        next_segment = dict(segment)
        next_segment["text"] = script_tokens[index % token_count]
        rewritten.append(next_segment)
    return rewritten


def rewrite_subtitle_track_for_variant(
    source_track: Path,
    output_track: Path,
    *,
    row: Any | None = None,
    parent_row: Any | None = None,
    variant_index: int = 1,
) -> Path:
    payload = json.loads(source_track.read_text(encoding="utf-8") or "{}")
    existing_variant = payload.get("script_variant")
    if (
        isinstance(existing_variant, dict)
        and int(existing_variant.get("version") or 0) == SCRIPT_VARIANT_VERSION
        and int(existing_variant.get("variantIndex") or 0) == max(1, int(variant_index or 1))
    ):
        if source_track != output_track:
            output_track.parent.mkdir(parents=True, exist_ok=True)
            output_track.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return output_track
    segments = list(payload.get("segments") or [])
    if not segments:
        output_track.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return output_track

    context_row = row or parent_row
    script_lines = build_variant_script_lines(payload, context_row, variant_index)
    script_tokens = _tokenize_script(script_lines)
    next_payload = dict(payload)
    next_payload["segments"] = _rewrite_segments(segments, script_tokens)
    next_payload["script_variant"] = {
        "version": SCRIPT_VARIANT_VERSION,
        "variantIndex": max(1, int(variant_index or 1)),
        "lines": script_lines,
        "sourceTrack": str(source_track),
        "mode": "deterministic_hook_family",
    }
    output_track.parent.mkdir(parents=True, exist_ok=True)
    output_track.write_text(json.dumps(next_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return output_track
