from __future__ import annotations

import re
from typing import Any


def _tokenize_relevance_text(*parts: str) -> set[str]:
    tokens = set()
    for part in parts:
        for token in re.findall(r"[a-z0-9.+-]{3,}", str(part or "").lower()):
            if token not in {"with", "from", "that", "this", "they", "them", "their", "about"}:
                tokens.add(token)
    return tokens


def _heuristic_candidate_score(scene: dict[str, Any], directive: dict[str, Any], candidate: dict[str, Any]) -> tuple[int, str]:
    line = str(scene.get("line") or "")
    visual = str(scene.get("visual") or "")
    purpose = str(scene.get("purpose") or "")
    candidate_title = str(candidate.get("title") or "")
    candidate_rationale = str(candidate.get("rationale") or "")
    candidate_url = str(candidate.get("url") or "")
    candidate_blob = " ".join([candidate_title, candidate_rationale, candidate_url]).lower()
    query = str(directive.get("query") or "")

    score = 0
    reasons: list[str] = []
    required_terms = [str(item).lower() for item in (directive.get("requiredTerms") or []) if str(item).strip()]
    excluded_terms = [str(item).lower() for item in (directive.get("excludedTerms") or []) if str(item).strip()]
    must_have = [str(item).lower() for item in (directive.get("mustHaveElements") or []) if str(item).strip()]
    must_not = [str(item).lower() for item in (directive.get("mustNotHaveElements") or []) if str(item).strip()]
    target_visual = str(directive.get("targetVisual") or directive.get("visualIntent") or "").lower()
    visual_form = str(directive.get("visualForm") or "").lower()
    intent_subtype = str(directive.get("intentSubtype") or "").lower()

    if any(term and term in candidate_blob for term in required_terms):
        score += 6
        reasons.append("matched required entity")
    candidate_tokens = _tokenize_relevance_text(candidate_title, candidate_rationale, candidate_url)
    if any(term and term in candidate_blob for term in excluded_terms):
        score -= 8
        reasons.append("contains excluded entity")
    must_have_hits = [term for term in must_have if term and term in candidate_blob]
    if must_have_hits:
        score += min(8, len(must_have_hits) * 2)
        reasons.append("matched execution cues: " + ", ".join(must_have_hits[:3]))
    elif must_have:
        score -= min(6, len(must_have))
        reasons.append("missing execution cues")
    if any(term and term in candidate_blob for term in must_not):
        score -= 10
        reasons.append("contains forbidden execution cues")
    if target_visual:
        target_tokens = _tokenize_relevance_text(target_visual)
        target_overlap = sorted(target_tokens & candidate_tokens)
        if target_overlap:
            score += min(6, len(target_overlap))
            reasons.append("target visual overlap: " + ", ".join(target_overlap[:3]))
    scene_tokens = _tokenize_relevance_text(line, visual, purpose, query)
    overlap = sorted(scene_tokens & candidate_tokens)
    if overlap:
        score += min(5, len(overlap))
        reasons.append("shared terms: " + ", ".join(overlap[:3]))

    source_type = str(candidate.get("source_type") or "").lower()
    asset_type = str(candidate.get("asset_type") or "").lower()
    scene_type = str(directive.get("sceneType") or "").lower()
    preferred_strategies = {str(item or "").lower() for item in list(directive.get("preferredStrategies") or []) if str(item or "").strip()}
    avoid_strategies = {str(item or "").lower() for item in list(directive.get("avoidStrategies") or []) if str(item or "").strip()}
    if source_type in {"brand", "documentation"}:
        score += 2
        reasons.append("credible source")
    if asset_type in {"screenshot", "image", "photo"}:
        score += 1
    if asset_type == "video":
        score -= 1
    if candidate_url.lower().endswith(".svg"):
        score -= 4
        reasons.append("svg asset")

    candidate_strategy_hint = ""
    if source_type == "gif" or asset_type == "gif" or "tenor.com" in candidate_url or "giphy.com" in candidate_url:
        candidate_strategy_hint = "gif_search"
    elif asset_type == "video":
        candidate_strategy_hint = "pexels_video"
    elif source_type in {"webpage", "documentation", "screenshot"}:
        candidate_strategy_hint = "webpage_capture"
    elif source_type in {"brand", "image"}:
        candidate_strategy_hint = "brave_image_search"
    if candidate_strategy_hint in preferred_strategies:
        score += 4
        reasons.append(f"preferred for hook zone: {candidate_strategy_hint}")
    if candidate_strategy_hint in avoid_strategies:
        score -= 5
        reasons.append(f"deprioritized for hook zone: {candidate_strategy_hint}")

    has_ui_signal = _has_product_ui_signal(candidate_blob)
    if scene_type in {"product_demo", "cta"}:
        if has_ui_signal:
            score += 6
            reasons.append("product ui signal")
        if _looks_generic_product_context(candidate_blob) and not has_ui_signal:
            score -= 10
            reasons.append("generic office context")
    if scene_type in {"proof", "product_demo", "cta", "brand_compare", "brand_focus"} and _looks_academic_or_template_junk(candidate_blob):
        score -= 14
        reasons.append("academic/template junk")
    if intent_subtype == "builder_workflow" and any(token in candidate_blob for token in ("landing page", "pricing", "homepage", "hero section")):
        score -= 10
        reasons.append("builder workflow drifted to marketing page")
    if intent_subtype == "scale_visual_proof" and source_type in {"webpage", "documentation", "screenshot"}:
        score -= 8
        reasons.append("scale proof drifted to webpage")
    if intent_subtype == "mechanism_explainer" and source_type in {"webpage", "documentation", "screenshot"}:
        score -= 8
        reasons.append("mechanism explainer drifted to webpage")
    if visual_form == "developer_workflow" and not any(token in candidate_blob for token in ("developer", "coding", "code", "terminal", "editor", "screen")):
        score -= 6
        reasons.append("missing developer workflow cues")

    return score, "; ".join(reasons) or "Heuristic default."


def _candidate_text_blob(candidate: dict[str, Any]) -> str:
    return " ".join(
        [
            str(candidate.get("title") or ""),
            str(candidate.get("rationale") or ""),
            str(candidate.get("url") or ""),
            str(candidate.get("page_url") or ""),
            str(candidate.get("sourceUrl") or ""),
        ]
    ).lower()


def _candidate_host_url(candidate: dict[str, Any]) -> str:
    source_url = str(candidate.get("sourceUrl") or "").strip()
    if source_url.startswith(("http://", "https://")):
        return source_url
    return str(candidate.get("url") or "").strip()


def _required_term_hits(candidate: dict[str, Any], required_terms: list[str]) -> tuple[int, int]:
    if not required_terms:
        return 0, 0
    blob = _candidate_text_blob(candidate)
    matched = 0
    for term in required_terms:
        normalized = str(term or "").strip().lower()
        if normalized and normalized in blob:
            matched += 1
    return matched, len(required_terms)


def _needs_evidence_signal(directive: dict[str, Any], scene: dict[str, Any]) -> bool:
    """Check if scene requires quantitative/evidence-based content."""
    blob = " ".join(
        [
            str(directive.get("query") or ""),
            str(directive.get("acceptance") or ""),
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
        ]
    ).lower()
    return bool(
        "$" in blob
        or re.search(r"\b\d+(?:\.\d+)?[kKmMbB%]\b", blob)
        or re.search(r"\b(chart|graph|ranking|report|data|statistics|comparison|versus)\b", blob)
    )


def _has_evidence_signal(candidate: dict[str, Any]) -> bool:
    """Check if candidate contains quantitative/evidence content."""
    blob = _candidate_text_blob(candidate)
    return bool(
        "$" in blob
        or re.search(r"\b\d+(?:\.\d+)?[kKmMbB%]\b", blob)
        or re.search(r"\b(chart|graph|ranking|report|data|statistics|table|dashboard)\b", blob)
    )


def _has_product_ui_signal(value: str) -> bool:
    blob = str(value or "").lower()
    return any(
        token in blob
        for token in (
            "dashboard",
            "pricing",
            "interface",
            "ui",
            "screen",
            "screenshot",
            "platform",
            "product page",
            "homepage",
            "app",
            "workspace",
            "console",
            "analytics",
            "usage",
            "api",
            "tokens",
        )
    )


def _looks_generic_product_context(value: str) -> bool:
    blob = str(value or "").lower()
    return any(
        token in blob
        for token in (
            "office",
            "meeting",
            "teamwork",
            "coworker",
            "coworking",
            "conference room",
            "business people",
            "startup team",
            "laptop on desk",
            "workspace photo",
            "collaboration",
            "brainstorming",
            "corporate",
            "generic",
            "stock photo",
            "stock image",
            "person working",
        )
    )


def _looks_academic_or_template_junk(value: str) -> bool:
    blob = str(value or "").lower()
    return any(
        token in blob
        for token in (
            "worksheet",
            "teacher",
            "classroom",
            "mystery picture",
            "lesson plan",
            "printable",
            "math activity",
            "tes resources",
            "twinkl",
            "teachers pay teachers",
        )
    )
