from __future__ import annotations

import re
from typing import Any


def candidate_text_blob(candidate: dict[str, Any]) -> str:
    return " ".join(
        [
            str(candidate.get("title") or ""),
            str(candidate.get("rationale") or ""),
            str(candidate.get("url") or ""),
            str(candidate.get("page_url") or ""),
            str(candidate.get("source_type") or ""),
            str(candidate.get("asset_type") or ""),
        ]
    ).lower()


def tokenize_relevance_text(*parts: str) -> set[str]:
    tokens = set()
    for part in parts:
        for token in re.findall(r"[a-z0-9.+-]{3,}", str(part or "").lower()):
            if token not in {"with", "from", "that", "this", "they", "them", "their", "about"}:
                tokens.add(token)
    return tokens


def required_term_hits(candidate: dict[str, Any], required_terms: list[str]) -> tuple[int, int]:
    if not required_terms:
        return 0, 0
    blob = candidate_text_blob(candidate)
    matched = 0
    for term in required_terms:
        normalized = str(term or "").strip().lower()
        if normalized and normalized in blob:
            matched += 1
    return matched, len(required_terms)


def needs_comp_signal(directive: dict[str, Any], scene: dict[str, Any]) -> bool:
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
        or any(token in blob for token in ("chart", "graph", "ranking", "report", "data", "statistics", "comparison"))
    )


def has_comp_signal(candidate: dict[str, Any]) -> bool:
    """Check if candidate contains quantitative/evidence content."""
    blob = candidate_text_blob(candidate)
    return bool(
        "$" in blob
        or re.search(r"\b\d+(?:\.\d+)?[kKmMbB%]\b", blob)
        or any(token in blob for token in ("chart", "graph", "ranking", "report", "data", "statistics", "table", "dashboard"))
    )


def _base_score(scene: dict[str, Any], directive: dict[str, Any], candidate: dict[str, Any]) -> tuple[int, list[str]]:
    line = str(scene.get("line") or "")
    visual = str(scene.get("visual") or "")
    purpose = str(scene.get("purpose") or "")
    query = str(directive.get("query") or "")
    score = 0
    reasons: list[str] = []
    required_terms = [str(item).lower() for item in (directive.get("requiredTerms") or []) if str(item).strip()]
    excluded_terms = [str(item).lower() for item in (directive.get("excludedTerms") or []) if str(item).strip()]
    blob = candidate_text_blob(candidate)

    if any(term and term in blob for term in required_terms):
        score += 6
        reasons.append("matched required entity")
    if any(term and term in blob for term in excluded_terms):
        score -= 8
        reasons.append("contains excluded entity")

    scene_tokens = tokenize_relevance_text(line, visual, purpose, query)
    candidate_tokens = tokenize_relevance_text(blob)
    overlap = sorted(scene_tokens & candidate_tokens)
    if overlap:
        score += min(5, len(overlap))
        reasons.append("shared terms: " + ", ".join(overlap[:3]))

    source_type = str(candidate.get("source_type") or "").lower()
    asset_type = str(candidate.get("asset_type") or "").lower()
    if source_type in {"brand", "documentation"}:
        score += 2
        reasons.append("credible source")
    if asset_type in {"screenshot", "image", "photo"}:
        score += 1
    if asset_type == "video":
        score -= 1
    if str(candidate.get("url") or "").lower().endswith(".svg"):
        score -= 4
        reasons.append("svg asset")
    return score, reasons


def score_candidate_for_scene_type(scene: dict[str, Any], directive: dict[str, Any], candidate: dict[str, Any]) -> tuple[int, str]:
    score, reasons = _base_score(scene, directive, candidate)
    scene_type = str(directive.get("sceneType") or "concept")
    blob = candidate_text_blob(candidate)
    matched_required, total_required = required_term_hits(candidate, list(directive.get("requiredTerms") or []))
    asset_type = str(candidate.get("asset_type") or "").lower()
    source_type = str(candidate.get("source_type") or "").lower()

    if scene_type == "proof":
        if needs_comp_signal(directive, scene) and has_comp_signal(candidate):
            score += 6
            reasons.append("matched evidence signal")
        if source_type in {"documentation", "brand", "webpage"}:
            score += 3
            reasons.append("evidence source")
        if source_type == "webpage" and any(token in blob for token in ("chart", "ranking", "report", "data", "compare")):
            score += 5
            reasons.append("page evidence")
    elif scene_type == "product_demo":
        if any(token in blob for token in ("dashboard", "interface", "homepage", "product", "platform", "website", "app")):
            score += 6
            reasons.append("product ui signal")
        if asset_type in {"screenshot", "image", "photo"}:
            score += 2
        if source_type in {"brand", "documentation", "webpage"}:
            score += 2
    elif scene_type == "cta":
        if any(token in blob for token in ("data explorer", "dashboard", "interface", "platform", "product page")):
            score += 7
            reasons.append("product cta signal")
        if source_type in {"brand", "webpage", "documentation"}:
            score += 2
    elif scene_type == "brand_compare":
        score += matched_required * 4
        if total_required >= 2 and matched_required >= 2:
            score += 6
            reasons.append("multi-brand match")
    elif scene_type == "brand_focus":
        if matched_required >= 1:
            score += 5
            reasons.append("brand focus match")
    elif scene_type == "reaction":
        if asset_type in {"video", "gif"} or str(candidate.get("url") or "").lower().endswith((".gif", ".mp4", ".webm")):
            score += 5
            reasons.append("motion reaction fit")
    elif scene_type == "concept":
        if source_type == "image":
            score += 2
        if asset_type in {"photo", "image"}:
            score += 2
            reasons.append("clean concept visual")

    return score, "; ".join(reasons) or "type-specific default"


def passes_candidate_quality_gate(
    *,
    candidate: dict[str, Any],
    directive: dict[str, Any],
    scene: dict[str, Any],
    pick_reason: str,
) -> tuple[bool, str]:
    required_terms = [str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip()]
    matched_required, total_required = required_term_hits(candidate, required_terms)
    scene_type = str(directive.get("sceneType") or "concept")

    if total_required >= 2:
        minimum_required_hits = 2 if scene_type in {"proof", "brand_compare", "cta"} else 1
        if matched_required < min(total_required, minimum_required_hits):
            return False, f"Rejected weak entity match ({matched_required}/{total_required})."
    elif total_required == 1 and matched_required < 1:
        return False, "Rejected candidate missing required entity."

    if scene_type in {"proof", "cta"} and needs_comp_signal(directive, scene) and not has_comp_signal(candidate):
        return False, "Rejected candidate missing evidence signal."

    reason_lower = str(pick_reason or "").lower()
    vision_match = re.search(r"\[vision:(\d+)/10\]", reason_lower)
    if vision_match and int(vision_match.group(1)) < 6:
        return False, f"Rejected low vision score ({vision_match.group(1)}/10)."

    heuristic_match = re.search(r"\[heuristic:(-?\d+)\]", reason_lower)
    if heuristic_match and int(heuristic_match.group(1)) < 7 and total_required and scene_type in {"proof", "brand_compare", "cta"}:
        return False, f"Rejected low heuristic score ({heuristic_match.group(1)})."

    return True, ""


def order_candidates(scene: dict[str, Any], directive: dict[str, Any], candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ranked: list[dict[str, Any]] = []
    for index, candidate in enumerate(list(candidates or [])[:5]):
        score, reason = score_candidate_for_scene_type(scene, directive, candidate)
        ranked.append({"index": index, "score": score, "reason": reason})
    ranked.sort(key=lambda item: item["score"], reverse=True)
    return ranked
