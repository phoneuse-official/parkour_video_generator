from __future__ import annotations

import re
from urllib.parse import urlparse
from typing import Any

from .product_resolver import product_search_query, resolve_product_mention, resolve_product_root


_PROOF_TOKENS = (
    "$",
    "salary",
    "salaries",
    "comp",
    "compensation",
    "median",
    "percent",
    "spread",
    "ranking",
    "rankings",
    "data",
    "chart",
    "graph",
    "report",
    "study",
    "according to",
)

_PRODUCT_TOKENS = (
    "product",
    "tool",
    "platform",
    "data explorer",
    "dashboard",
    "interface",
    "ui",
    "website",
    "homepage",
    "page",
    "screen",
    "workflow",
    "feature",
    "demo",
)

_REACTION_TOKENS = (
    "wait",
    "really",
    "what",
    "how",
    "why",
    "surprised",
    "shocked",
    "different universe",
    "that should not be true",
    "okay",
)

_CTA_TOKENS = (
    "comment",
    "comment link",
    "link in bio",
    "try it",
    "try this",
    "try now",
    "send you",
    "learn more",
    "cta",
    "sign up",
    "start free",
    "visit",
    "go to",
)

_CONCEPT_TOKENS = (
    "trade-off",
    "decision",
    "choice",
    "category",
    "market",
    "landscape",
    "pressure",
    "stakes",
    "tension",
)

# ---------------------------------------------------------------------------
# Visual Palette system — enforces global visual consistency within a video
# ---------------------------------------------------------------------------

VISUAL_PALETTES: dict[str, dict[str, Any]] = {
    "data_heavy": {
        "allowed_strategies": {
            "webpage_capture", "webpage_clip", "generated_data_visual",
            "serpapi_bing_images", "brave_image_search", "gpt_search",
            "gif_search", "pexels_video", "existing_asset", "skip",
        },
        "fallback_strategy": "generated_data_visual",
        "description": "Data-centric: real pages, charts, data visuals. Hook/reaction beats may still use GIFs or motion.",
    },
    "realism": {
        "allowed_strategies": {
            "pexels_photo", "pexels_video", "webpage_capture", "webpage_clip",
            "generated_data_visual",
            "brave_image_search", "serpapi_bing_images", "gpt_search",
            "gif_search", "existing_asset", "skip",
        },
        "fallback_strategy": "pexels_photo",
        "description": "Real-world footage: Pexels, web captures, data visuals. Hook/reaction beats may use clean GIFs.",
    },
    "energy": {
        "allowed_strategies": {
            "gif_search", "pexels_video", "pexels_photo",
            "brave_image_search", "gpt_search",
            "existing_asset", "skip",
        },
        "fallback_strategy": "gif_search",
        "description": "High energy: GIFs, motion clips, reaction media. Minimal static screenshots.",
    },
}


def select_palette(scenes: list[dict[str, Any]], topic: str = "", project_mode: str = "growth") -> str:
    """Auto-select the best visual palette based on scene composition."""
    if not scenes:
        return "realism"

    proof_count = 0
    reaction_count = 0
    product_count = 0
    for scene in scenes:
        intent = ""
        si = scene.get("sceneIntent")
        if isinstance(si, dict):
            intent = str(si.get("intent") or "").upper()
        line = str(scene.get("line") or "").lower()
        purpose = str(scene.get("purpose") or "").lower()
        blob = f"{line} {purpose}"

        if intent == "PROOF" or _contains_any(blob, _PROOF_TOKENS):
            proof_count += 1
        if intent == "REACTION" or _contains_any(blob, _REACTION_TOKENS):
            reaction_count += 1
        if intent in {"PRODUCT_DEMO", "CTA"} or _contains_any(blob, _PRODUCT_TOKENS):
            product_count += 1

    total = len(scenes)
    if project_mode == "ad" and product_count >= 3:
        return "data_heavy"
    if proof_count >= total * 0.5 or product_count >= total * 0.4:
        return "data_heavy"
    if reaction_count >= total * 0.4:
        return "energy"
    return "realism"


def filter_strategy_by_palette(strategy: str, palette: str) -> str:
    """If strategy is not allowed by the palette, return the palette's fallback."""
    palette_def = VISUAL_PALETTES.get(palette)
    if palette_def is None:
        return strategy
    if strategy in palette_def["allowed_strategies"]:
        return strategy
    return str(palette_def["fallback_strategy"])


def _proof_signal_count(blob: str) -> int:
    signals = (
        "salary",
        "salaries",
        "comp",
        "compensation",
        "median",
        "ranking",
        "chart",
        "graph",
        "report",
        "data",
        "spread",
        "$",
    )
    return sum(1 for signal in signals if _contains_phrase(blob, signal))


def _is_range_proof_scene(scene: dict[str, Any]) -> bool:
    local_blob = _scene_blob(scene, "")
    if not re.search(r"[$]?\d[\d.,]*(k|m|b|%)?", local_blob):
        return False
    if local_blob.count("$") >= 2:
        return True
    return _contains_any(
        local_blob,
        (
            "ranges from",
            "down to",
            "spread",
            "gap",
            "difference",
            "descending bar chart",
            "salary bars",
            "towering bars",
            "arrow spanning",
        ),
    )


def _prefers_generated_data_visual(scene: dict[str, Any], scene_type: str | None = None) -> bool:
    local_blob = _scene_blob(scene, "")
    scene_type = str(scene_type or "").lower()
    if scene_type == "cta":
        return False
    if scene_type in {"product_demo", "reaction", "transition"}:
        return False
    if _contains_any(local_blob, ("data explorer", "dashboard", "website", "webpage", "product page", "homepage")):
        return False
    has_money_or_number = bool(re.search(r"[$]\s*\d|\b\d+(?:\.\d+)?\s*[kKmMbB%]\b", local_blob))
    chart_blob = local_blob
    for non_chart_phrase in (
        "search bar",
        "address bar",
        "browser bar",
        "progress bar",
        "loading bar",
        "toolbar",
        "tool bar",
        "sidebar",
        "side bar",
        "navigation bar",
        "nav bar",
    ):
        chart_blob = chart_blob.replace(non_chart_phrase, " ")
    visual_wants_chart = bool(
        re.search(
            r"\b(bar chart|bars?|chart|graph|range|spread|gap|arrow|tax bracket|dollar signs)\b",
            chart_blob,
        )
    ) or "category < company" in chart_blob
    if scene_type in {"proof", "brand_compare", "brand_focus"} and (has_money_or_number or visual_wants_chart):
        return True
    if scene_type == "concept" and visual_wants_chart:
        return True
    return False


def _scene_prefers_compare_capture(scene: dict[str, Any], required_terms: list[str] | None = None) -> bool:
    local_blob = _scene_blob(scene, "")
    required_terms = [str(item).strip() for item in list(required_terms or []) if str(item).strip()]
    if len(required_terms) < 2:
        return False
    if _contains_any(local_blob, ("compare", "comparison", "vs", "versus", "same as", "side by side", "split screen")):
        return True
    if _is_range_proof_scene(scene):
        return False
    return _proof_signal_count(local_blob) >= 2


def _detect_product_adapter(topic: str, scene: dict[str, Any], required_terms: list[str] | None = None) -> str:
    from app.adapters.registry import resolve_adapter
    required_terms = [str(item).strip().lower() for item in list(required_terms or []) if str(item).strip()]
    directive_stub = {"requiredTerms": required_terms}
    adapter = resolve_adapter(topic, scene, directive_stub)
    if adapter is not None:
        return adapter.identifier
    domain = _extract_product_domain(topic, scene, required_terms)
    if domain:
        return f"official_domain:{domain}"
    product_root = resolve_product_root(
        " ".join(required_terms),
        scene.get("line"),
        scene.get("visual"),
        scene.get("purpose"),
    )
    if product_root:
        return f"official_domain:{urlparse(product_root).netloc}"
    return ""


def _extract_product_domain(topic: str, scene: dict[str, Any], required_terms: list[str] | None = None) -> str:
    required_terms = [str(item).strip().lower() for item in list(required_terms or []) if str(item).strip()]
    blob = " ".join(
        [
            str(topic or ""),
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
            " ".join(required_terms),
        ]
    ).lower()
    matches = re.findall(r"\b(?:https?://)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:/[^\s]*)?\b", blob)
    for match in matches:
        domain = str(match or "").strip().lower().strip(".")
        if not domain:
            continue
        if any(domain.endswith(suffix) for suffix in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".mp4", ".webm")):
            continue
        return domain
    return ""


def _official_domain_root(adapter: str) -> str:
    adapter = str(adapter or "").strip().lower()
    if adapter.startswith("official_domain:"):
        domain = adapter.split(":", 1)[1].strip()
        if domain:
            return f"https://{domain}"
    return ""


def _official_domain_host(adapter: str) -> str:
    root = _official_domain_root(adapter)
    if not root:
        return ""
    try:
        return str(urlparse(root).netloc or "").lower()
    except Exception:
        return ""


def _contains_phrase(blob: str, phrase: str) -> bool:
    normalized = str(phrase or "").strip().lower()
    if not normalized:
        return False
    if " " in normalized or any(ch in normalized for ch in ".:/$"):
        return normalized in blob
    return bool(re.search(rf"\b{re.escape(normalized)}\b", blob))


def _contains_any(blob: str, phrases: tuple[str, ...]) -> bool:
    return any(_contains_phrase(blob, phrase) for phrase in phrases)


def _scene_blob(scene: dict[str, Any], topic: str = "") -> str:
    return " ".join(
        [
            str(topic or ""),
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
        ]
    ).lower()


def classify_scene(scene: dict[str, Any], *, topic: str = "", required_terms: list[str] | None = None) -> dict[str, Any]:
    local_blob = _scene_blob(scene, "")
    blob = _scene_blob(scene, topic)
    line = str(scene.get("line") or "").strip()
    purpose = str(scene.get("purpose") or "").strip().lower()
    required_terms = [str(item).strip() for item in list(required_terms or []) if str(item).strip()]
    brand_count = len(required_terms)
    has_number = bool(re.search(r"[$]?\d[\d.,]*(k|m|b|%)?", local_blob))
    has_product_surface = _contains_any(local_blob, _PRODUCT_TOKENS)
    has_product_context = has_product_surface or any(
        token in purpose for token in ("product", "tool", "demo", "feature", "cta")
    )
    comedic_beat = any(token in purpose for token in ("comedic", "comedy", "punchline", "joke", "absurd"))
    explicit_brand_compare = brand_count >= 2 and (
        _contains_any(local_blob, ("vs", "versus", "same as", "compare", "comparison", "side by side", "split screen"))
        or _contains_any(local_blob, ("logo", "logos", "brand"))
    )

    # --- LLM SceneIntent: use if available ---
    llm_intent = ""
    scene_intent = scene.get("sceneIntent")
    if isinstance(scene_intent, dict):
        llm_intent = str(scene_intent.get("intent") or "").strip().upper()

    _INTENT_MAP = {
        "PROOF": "proof",
        "REACTION": "reaction",
        "PRODUCT_DEMO": "product_demo",
        "DEMONSTRATE_PRODUCT": "product_demo",
        "CONCEPT": "concept",
        "BRAND_FOCUS": "brand_focus",
        "BRAND_COMPARE": "brand_compare",
        "COMPARE_ENTITIES": "brand_compare",
        "TRANSITION": "transition",
        "CTA": "cta",
    }

    scene_type = _INTENT_MAP.get(llm_intent, "")

    if not scene_type:
        # Fallback: rule-based classification
        scene_type = "concept"
        if _contains_any(local_blob, _CTA_TOKENS) or any(token in purpose for token in ("cta", "product bridge", "soft product", "close with cta")):
            scene_type = "cta"
        elif explicit_brand_compare:
            scene_type = "brand_compare"
        elif has_product_context and (
            brand_count > 0
            or _contains_any(local_blob, ("page", "website", "dashboard", "interface", "ui", "tool", "platform", "screen", "homepage"))
            or any(token in purpose for token in ("product", "tool", "demo"))
        ):
            scene_type = "product_demo"
        elif comedic_beat:
            scene_type = "reaction"
        elif has_number or _contains_any(local_blob, _PROOF_TOKENS):
            scene_type = "proof"
        elif brand_count >= 2:
            scene_type = "brand_compare"
        elif brand_count == 1:
            scene_type = "brand_focus"
        elif line.endswith("?") or _contains_any(local_blob, _REACTION_TOKENS) or "reaction" in purpose:
            scene_type = "reaction"
        elif _contains_any(local_blob, _CONCEPT_TOKENS):
            scene_type = "concept"
        elif len(line.split()) <= 6 and not str(scene.get("visual") or "").strip():
            scene_type = "transition"
    else:
        # Post-LLM guardrails: override if LLM clearly wrong
        if scene_type == "transition" and has_number:
            scene_type = "proof"
        elif scene_type == "concept" and brand_count >= 2 and explicit_brand_compare:
            scene_type = "brand_compare"
        elif scene_type == "transition" and _contains_any(local_blob, _CTA_TOKENS):
            scene_type = "cta"

    overlay_importance = "high"
    if scene_type in {"reaction", "transition"}:
        overlay_importance = "low"
    elif scene_type in {"concept", "brand_focus"}:
        overlay_importance = "medium"

    return {
        "sceneType": scene_type,
        "overlayImportance": overlay_importance,
        "brandCount": brand_count,
        "hasNumber": has_number,
        "needsEvidence": scene_type in {"proof", "product_demo", "cta"},
        "preferRealPage": scene_type in {"proof", "product_demo", "cta"} and _contains_any(
            local_blob if scene_type != "cta" else blob,
            ("page", "dashboard", "website", "interface", "tool", "data explorer"),
        ),
        "preferMotion": scene_type in {"product_demo", "cta", "reaction"},
        "allowGenerated": scene_type == "concept" and not required_terms,
    }


def sequence_priority(scene_profile: dict[str, Any], *, scene_index: int, total_scenes: int) -> int:
    scene_type = str(scene_profile.get("sceneType") or "")
    has_number = bool(scene_profile.get("hasNumber"))
    base = {
        "proof": 100,
        "product_demo": 95,
        "cta": 92,
        "brand_compare": 84,
        "brand_focus": 74,
        "concept": 58,
        "reaction": 38,
        "transition": 24,
    }.get(scene_type, 50)
    if scene_index == 0:
        base += 6
    if total_scenes and scene_index == total_scenes - 1:
        base += 4
    if scene_type == "brand_compare" and has_number:
        base += 8
    return base


def _scene_visual_form(scene_type: str) -> str:
    return {
        "proof": "evidence",
        "product_demo": "screen",
        "cta": "screen",
        "brand_compare": "brand",
        "brand_focus": "brand",
        "reaction": "motion",
        "concept": "illustration",
        "transition": "clean",
    }.get(scene_type, "generic")


def plan_sequence(scene_profiles: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not scene_profiles:
        return []

    total = len(scene_profiles)
    target_overlays = max(4, min(total, round(total * 0.72)))
    result: list[dict[str, Any]] = []
    overlay_count = 0
    last_scene_type = ""
    last_visual_form = ""
    consecutive_overlays = 0
    consecutive_visual_form = 0

    for index, profile in enumerate(scene_profiles):
        item = dict(profile)
        scene_type = str(item.get("sceneType") or "")
        visual_form = _scene_visual_form(scene_type)
        priority = int(item.get("sequencePriority") or 50)
        wants_overlay = scene_type not in {"transition"} and priority >= 40

        if scene_type == "reaction" and consecutive_overlays >= 2:
            wants_overlay = last_visual_form in {"evidence", "brand", "screen"}
        if scene_type == last_scene_type and scene_type in {"proof", "brand_compare", "brand_focus"} and consecutive_overlays >= 1 and priority < 90:
            wants_overlay = False
        if visual_form == last_visual_form and visual_form in {"evidence", "brand"} and consecutive_visual_form >= 1 and priority < 90:
            wants_overlay = False
        if visual_form == "screen" and consecutive_visual_form >= 2 and scene_type != "cta":
            wants_overlay = False
        if overlay_count >= target_overlays and scene_type not in {"cta", "product_demo", "reaction", "concept"} and priority < 92:
            wants_overlay = False
        if index == total - 1 and scene_type == "cta":
            wants_overlay = True
        if index == 0 and scene_type in {"proof", "brand_compare", "product_demo"}:
            wants_overlay = True

        item["shouldOverlay"] = wants_overlay
        item["sequenceNote"] = "overlay" if wants_overlay else "leave-clean"
        result.append(item)

        if wants_overlay:
            overlay_count += 1
            consecutive_overlays += 1
            consecutive_visual_form = consecutive_visual_form + 1 if visual_form == last_visual_form else 1
        else:
            consecutive_overlays = 0
            consecutive_visual_form = 0
        last_scene_type = scene_type
        last_visual_form = visual_form

    return result


def policy_for_scene(
    scene: dict[str, Any],
    *,
    topic: str,
    required_terms: list[str] | None = None,
    project_mode: str = "growth",
    uploaded_assets: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    profile = classify_scene(scene, topic=topic, required_terms=required_terms)
    scene_type = str(profile["sceneType"])
    line = str(scene.get("line") or "").strip()
    compare_capture = _scene_prefers_compare_capture(scene, required_terms)
    data_visual = _prefers_generated_data_visual(scene, scene_type)

    strategy = "brave_image_search"
    import_mode = "image"
    placement = "top-card"
    motion_treatment = "gentle-push"
    search_mode = "image-first"
    acceptance = "Use a highly specific visual that genuinely advances the scene."
    fallback_mode = "none"
    adapter = _detect_product_adapter(topic, scene, required_terms)

    if data_visual:
        strategy = "generated_data_visual"
        import_mode = "image"
        placement = "top-card"
        motion_treatment = "static"
        search_mode = "none"
        acceptance = "Generate a clean, deterministic data visual that matches the spoken line exactly."
        fallback_mode = "none"
    elif scene_type == "product_demo":
        strategy = "webpage_clip" if profile["preferMotion"] else "webpage_capture"
        import_mode = "clip" if strategy == "webpage_clip" else "image"
        placement = "top-card"
        motion_treatment = "screen-flow" if strategy == "webpage_clip" else "static"
        search_mode = "web-first"
        acceptance = "Use the real product page or UI. Avoid generic brand imagery."
        fallback_mode = "none"
    elif scene_type == "proof":
        strategy = "webpage_capture" if (profile["preferRealPage"] or compare_capture) else "serpapi_bing_images"
        import_mode = "image"
        placement = "top-card"
        motion_treatment = "static"
        search_mode = "web-first" if strategy == "webpage_capture" else "image-first"
        acceptance = "Use real evidence: a page, chart, ranking, or screenshot that supports the claim."
        fallback_mode = "none"
    elif scene_type == "cta":
        if project_mode == "ad" and uploaded_assets:
            strategy = "existing_asset"
            acceptance = "Use the user's real product asset."
        elif adapter or _contains_any(_scene_blob(scene, topic), ("data explorer", "website", "webpage", "product page", "homepage", "dashboard", "tool")):
            strategy = "webpage_clip"
            import_mode = "clip"
            placement = "top-card"
            motion_treatment = "screen-flow"
            search_mode = "web-first"
            acceptance = "Use the real product website or product page. Do not generate a fake UI card."
        else:
            strategy = "generated_ai_image"
            import_mode = "image"
            placement = "top-card"
            motion_treatment = "gentle-push"
            search_mode = "none"
            acceptance = "Generate a premium product CTA visual; avoid code-drawn UI cards."
        fallback_mode = "ai-image-first"
    elif scene_type == "brand_compare":
        strategy = "webpage_capture" if compare_capture else "brave_image_search"
        search_mode = "web-first" if strategy == "webpage_capture" else "image-first"
        motion_treatment = "static" if strategy == "webpage_capture" else "gentle-push"
        acceptance = (
            "Use a real comparison page or grouped evidence that preserves the named entities."
            if compare_capture
            else "Use side-by-side or grouped real brand visuals that preserve the named entities."
        )
        fallback_mode = "none"
    elif scene_type == "brand_focus":
        strategy = "brave_image_search"
        acceptance = "Use real brand or company visuals, not generic stock."
        fallback_mode = "none"
    elif scene_type == "reaction":
        strategy = "gif_search" if len(line.split()) > 3 else "skip"
        import_mode = "clip"
        placement = "top-card"
        motion_treatment = "graphic-motion" if strategy == "gif_search" else "static"
        acceptance = "Use a clean emotional beat only if it adds punctuation."
        fallback_mode = "motion-first"
    elif scene_type == "transition":
        strategy = "skip"
        acceptance = "Leave clean when media would distract."
        fallback_mode = "skip"
    elif scene_type == "concept":
        strategy = "pexels_photo"
        acceptance = "Use a tasteful real-world visual metaphor. Generated cards are the last resort."
        fallback_mode = "ai-image-first"

    return {
        **profile,
        "strategy": strategy,
        "importMode": import_mode,
        "placement": placement,
        "motionTreatment": motion_treatment,
        "searchMode": search_mode,
        "acceptance": acceptance,
        "fallbackMode": fallback_mode,
        "productAdapter": adapter,
    }


def _candidate_blob(candidate: dict[str, Any]) -> str:
    return " ".join(
        [
            str(candidate.get("title") or ""),
            str(candidate.get("rationale") or ""),
            str(candidate.get("url") or ""),
            str(candidate.get("page_url") or ""),
            str(candidate.get("source_type") or ""),
            str(candidate.get("asset_type") or ""),
            str(candidate.get("provider") or ""),
        ]
    ).lower()


def _candidate_has_terms(candidate: dict[str, Any], terms: list[str]) -> int:
    if not terms:
        return 0
    blob = _candidate_blob(candidate)
    hits = 0
    for term in terms:
        normalized = str(term or "").strip().lower()
        if normalized and normalized in blob:
            hits += 1
    return hits


def _candidate_has_any(candidate: dict[str, Any], terms: tuple[str, ...]) -> bool:
    blob = _candidate_blob(candidate)
    return any(term.lower() in blob for term in terms if term)


def _score_candidate_by_scene_type(
    scene_profile: dict[str, Any],
    directive: dict[str, Any],
    candidate: dict[str, Any],
    *,
    topic: str = "",
    project_mode: str = "growth",
    uploaded_assets: list[dict[str, Any]] | None = None,
) -> tuple[int, list[str]]:
    scene_type = str(scene_profile.get("sceneType") or "concept")
    asset_type = str(candidate.get("asset_type") or "").lower()
    source_type = str(candidate.get("source_type") or "").lower()
    provider = str(candidate.get("provider") or "").lower()
    candidate_blob = _candidate_blob(candidate)

    # --- Hard Constraints: instant rejection ---
    hard_reject_reasons: list[str] = []
    if any(token in candidate_blob for token in ("svg", ".svg")):
        hard_reject_reasons.append("svg asset")
    if any(domain in candidate_blob for domain in ("pinterest.com", "shutterstock.com", "gettyimages.com", "alamy.com")):
        hard_reject_reasons.append("watermarked/stock source")
    if any(token in candidate_blob for token in ("family guy", "stewie", "peter griffin", "cartoon network")):
        hard_reject_reasons.append("cartoon/family guy content")
    required_terms_check = [str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip()]
    if scene_type == "brand_compare" and len(required_terms_check) >= 2 and _candidate_has_terms(candidate, required_terms_check) == 0:
        hard_reject_reasons.append("brand_compare missing all required terms")
    if hard_reject_reasons:
        return 0, hard_reject_reasons

    required_terms = [str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip()]
    excluded_terms = [str(item).strip() for item in list(directive.get("excludedTerms") or []) if str(item).strip()]
    official_host = _official_domain_host(str(directive.get("productAdapter") or ""))
    query = " ".join(
        [
            str(directive.get("query") or ""),
            str(directive.get("acceptance") or ""),
            str(directive.get("reason") or ""),
            str(topic or ""),
        ]
    ).lower()

    score = {
        "proof": 80,
        "product_demo": 78,
        "cta": 86,
        "brand_compare": 76,
        "brand_focus": 72,
        "reaction": 58,
        "concept": 50,
        "transition": 18,
    }.get(scene_type, 50)
    reasons: list[str] = [f"type:{scene_type}"]

    matched_required = _candidate_has_terms(candidate, required_terms)
    total_required = len(required_terms)
    if total_required:
        score += matched_required * 8
        if matched_required:
            reasons.append(f"required:{matched_required}/{total_required}")
        else:
            score -= 18
            reasons.append("missing required terms")

    if excluded_terms and any(term.lower() in candidate_blob for term in excluded_terms if term):
        score -= 20
        reasons.append("excluded entity hit")

    if official_host:
        if official_host in candidate_blob:
            score += 22
            reasons.append("official host")
        elif scene_type in {"product_demo", "cta", "brand_focus"}:
            score -= 16
            reasons.append("missing official host")

    if scene_type == "proof":
        if any(token in candidate_blob for token in ("page", "screenshot", "chart", "graph", "ranking", "report", "table")):
            score += 18
            reasons.append("evidence form")
        if any(token in candidate_blob for token in ("$", "salary", "comp", "compensation", "percent", "median", "ranking")):
            score += 10
            reasons.append("proof signal")
        if asset_type in {"image", "screenshot"} or "capture" in provider:
            score += 6
        if asset_type in {"video"}:
            score -= 10
        if source_type in {"brand", "documentation", "webpage"}:
            score += 4
        if any(token in candidate_blob for token in ("stock", "pexels")) and not _candidate_has_any(candidate, ("chart", "salary", "ranking", "page", "report")):
            score -= 14
            reasons.append("generic stock")
    elif scene_type == "product_demo":
        if asset_type == "video":
            score += 16
            reasons.append("motion preferred")
        if any(token in candidate_blob for token in ("interface", "ui", "dashboard", "app", "website", "homepage", "screen", "product")):
            score += 14
            reasons.append("product ui")
        if "webpage" in candidate_blob or "capture" in provider:
            score += 10
        if any(token in candidate_blob for token in ("demo", "walkthrough", "recording", "scroll")):
            score += 8
        if any(token in candidate_blob for token in ("stock", "office", "person", "lifestyle")) and not _candidate_has_any(candidate, ("interface", "dashboard", "screen")):
            score -= 12
    elif scene_type == "cta":
        if project_mode == "ad" and uploaded_assets:
            if str(candidate.get("id") or "") in {str(asset.get("id") or "") for asset in uploaded_assets}:
                score += 20
                reasons.append("existing asset")
        if any(token in candidate_blob for token in ("product", "website", "page", "tool", "data explorer", "dashboard", "interface", "screen")):
            score += 14
        if asset_type == "video":
            score += 8
        if "webpage" in candidate_blob or "capture" in provider:
            score += 8
        if any(token in candidate_blob for token in ("motion card", "generated", "graphic")):
            score -= 18
        if any(token in candidate_blob for token in ("stock", "lifestyle", "generic")) and not _candidate_has_any(candidate, ("product", "page", "dashboard", "interface")):
            score -= 10
    elif scene_type == "brand_compare":
        if matched_required >= 2:
            score += 22
            reasons.append("multi-brand match")
        elif matched_required == 1:
            score -= 8
            reasons.append("single-brand partial")
        else:
            score -= 24
            reasons.append("missing multi-brand match")
        if any(token in candidate_blob for token in ("comparison", "versus", "side-by-side", "collage", "group", "grid", "logos", "brand")):
            score += 12
        if asset_type in {"image", "screenshot"}:
            score += 4
        if any(token in candidate_blob for token in ("generic", "stock", "person", "office")) and matched_required < 2:
            score -= 15
    elif scene_type == "brand_focus":
        if matched_required >= 1:
            score += 18
            reasons.append("brand hit")
        if any(token in candidate_blob for token in ("logo", "company", "product", "homepage", "page", "brand")):
            score += 10
        if any(token in candidate_blob for token in ("generic", "stock", "lifestyle")) and matched_required < 1:
            score -= 14
    elif scene_type == "reaction":
        if asset_type == "video":
            score += 14
        if source_type in {"gif", "reaction", "video"} or provider in {"tenor", "giphy"}:
            score += 16
            reasons.append("reaction media")
        if any(token in candidate_blob for token in ("shocked", "surprised", "confused", "laugh", "shock", "reaction", "emotion")):
            score += 10
        if any(token in candidate_blob for token in ("page", "dashboard", "report", "brand", "logo", "salary", "chart")):
            score -= 10
    elif scene_type == "concept":
        if any(token in candidate_blob for token in ("metaphor", "abstract", "visual", "concept", "graphic", "illustration")):
            score += 10
        if asset_type in {"image", "photo"}:
            score += 6
        if asset_type == "video":
            score += 4
        if any(token in candidate_blob for token in ("generated", "motion card")):
            score += 2
        if any(token in candidate_blob for token in ("webpage", "page", "dashboard", "brand", "logo", "screenshot")):
            score -= 8
    elif scene_type == "transition":
        score -= 18

    if scene_type in {"proof", "product_demo", "cta", "brand_compare", "brand_focus"}:
        if total_required >= 2 and matched_required == 0:
            score -= 26
            reasons.append("missing required match")
        elif total_required >= 2 and matched_required == 1:
            score -= 14
            reasons.append("partial required match")
        elif total_required == 1 and matched_required == 0:
            score -= 20
            reasons.append("missing required match")

    if scene_type == "proof" and any(token in query for token in ("chart", "graph", "ranking", "report", "data")) and not _candidate_has_any(candidate, ("chart", "graph", "ranking", "report", "data", "page", "screenshot")):
        score -= 8
        reasons.append("missing proof signal")
    if any(token in query for token in ("product", "tool", "dashboard", "interface")) and not _candidate_has_any(candidate, ("product", "tool", "dashboard", "interface", "page", "screen")):
        score -= 6
    if asset_type == "video" and scene_type in {"proof", "brand_focus"}:
        score -= 2

    return score, reasons


def _scene_candidate_threshold(scene_type: str) -> int:
    return {
        "proof": 62,
        "product_demo": 58,
        "cta": 60,
        "brand_compare": 64,
        "brand_focus": 50,
        "reaction": 34,
        "concept": 28,
        "transition": 0,
    }.get(scene_type, 48)


def rank_candidates_for_scene(
    scene: dict[str, Any],
    directive: dict[str, Any],
    candidates: list[dict[str, Any]],
    *,
    topic: str = "",
    project_mode: str = "growth",
    uploaded_assets: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    if not candidates:
        return []
    profile = classify_scene(
        scene,
        topic=topic,
        required_terms=list(directive.get("requiredTerms") or []),
    )
    ranked: list[dict[str, Any]] = []
    for index, candidate in enumerate(list(candidates)[:5]):
        score, reasons = _score_candidate_by_scene_type(
            profile,
            directive,
            candidate,
            topic=topic,
            project_mode=project_mode,
            uploaded_assets=uploaded_assets,
        )
        ranked.append(
            {
                "index": index,
                "score": score,
                "sceneType": profile["sceneType"],
                "reasons": reasons,
                "candidate": candidate,
                "threshold": _scene_candidate_threshold(str(profile["sceneType"] or "")),
            }
        )
    ranked.sort(key=lambda item: item["score"], reverse=True)
    for item in ranked:
        item["keep"] = int(item["score"]) >= int(item.get("threshold") or 0)
    return ranked


def _dedupe_queries(values: list[str]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for value in values:
        normalized = " ".join(str(value or "").split()).strip()
        if not normalized:
            continue
        key = normalized.lower()
        if key in seen:
            continue
        seen.add(key)
        result.append(normalized)
    return result


def build_retrieval_attempts(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic: str = "",
    default_provider: str = "gpt_search",
    default_search_mode: str = "mixed",
) -> list[dict[str, Any]]:
    scene_type = str(directive.get("sceneType") or classify_scene(scene, topic=topic, required_terms=list(directive.get("requiredTerms") or [])).get("sceneType") or "concept")
    required_terms = [str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip()]
    excluded_terms = [str(item).strip() for item in list(directive.get("excludedTerms") or []) if str(item).strip()]
    query = str(directive.get("query") or "").strip()
    line = str(scene.get("line") or "").strip()
    visual = str(scene.get("visual") or "").strip()
    purpose = str(scene.get("purpose") or "").strip()
    search_mode = str(directive.get("searchMode") or default_search_mode or "mixed")
    attempts: list[dict[str, Any]] = []
    compare_capture = _scene_prefers_compare_capture(scene, required_terms)
    direct_url = query if query.startswith(("http://", "https://")) else ""
    adapter = str(directive.get("productAdapter") or _detect_product_adapter(topic, scene, required_terms))
    product_match = resolve_product_mention(
        " ".join(required_terms),
        line,
        visual,
        purpose,
        query,
        topic,
    )
    product_root = str(product_match.get("officialUrl") or "").strip() if product_match else ""
    official_root = str(directive.get("officialProductRoot") or "").strip() or _official_domain_root(adapter) or product_root

    def add_attempt(
        *,
        strategy: str,
        query_text: str,
        import_mode: str | None = None,
        search_mode_override: str | None = None,
        required_override: list[str] | None = None,
        excluded_override: list[str] | None = None,
    ) -> None:
        cleaned_query = " ".join(str(query_text or "").split()).strip()
        if not cleaned_query:
            return
        attempts.append(
            {
                "strategy": strategy,
                "query": cleaned_query,
                "importMode": import_mode or str(directive.get("importMode") or "image"),
                "searchMode": search_mode_override or search_mode,
                "requiredTerms": list(required_override if required_override is not None else required_terms),
                "excludedTerms": list(excluded_override if excluded_override is not None else excluded_terms),
            }
        )

    if direct_url:
        direct_strategy = str(directive.get("strategy") or "webpage_capture")
        if scene_type in {"cta", "product_demo"} and str(directive.get("importMode") or "") == "clip":
            direct_strategy = "webpage_clip"
        elif scene_type in {"proof", "brand_compare", "brand_focus"}:
            direct_strategy = "webpage_capture"
        add_attempt(
            strategy=direct_strategy,
            query_text=direct_url,
            import_mode=str(directive.get("importMode") or "image"),
            search_mode_override="web-first",
        )

    joined_required = " ".join(required_terms)
    range_proof_scene = _is_range_proof_scene(scene)
    proof_queries = _dedupe_queries(
        [
            "" if direct_url else query,
            f"{joined_required} comparison data" if len(required_terms) >= 2 and not range_proof_scene else "",
            f"{line} {visual} {purpose}",
            f"{line} {visual} bar chart" if range_proof_scene else "",
            f"{line} {purpose} chart spread" if range_proof_scene else "",
        ]
    )

    # Let adapter inject extra retrieval queries
    from app.adapters.registry import resolve_adapter
    adapter_instance = resolve_adapter(topic, scene, directive)
    adapter_extra_attempts: list[dict[str, Any]] = []
    if adapter_instance is not None:
        adapter_extra_attempts = adapter_instance.build_extra_retrieval_queries(
            scene, directive, topic=topic, required_terms=required_terms,
        )

    if scene_type == "proof":
        for value in proof_queries[:3]:
            add_attempt(strategy="gpt_search", query_text=value, search_mode_override="web-first")
        for value in proof_queries[:3]:
            add_attempt(strategy="serpapi_bing_images", query_text=value, search_mode_override="image-first")
        if required_terms and not range_proof_scene:
            add_attempt(
                strategy="brave_image_search",
                query_text=f"{joined_required} chart screenshot data",
                search_mode_override="image-first",
            )
    elif scene_type == "brand_compare":
        compare_queries = _dedupe_queries(
            [
                "" if direct_url else query,
                f"{joined_required} comparison page official" if compare_capture and required_terms else "",
                f"{joined_required} logos side by side official" if required_terms else "",
                f"{joined_required} versus comparison graphic" if required_terms else "",
            ]
        )
        for value in compare_queries[:2]:
            add_attempt(strategy="gpt_search", query_text=value, search_mode_override="web-first")
        for value in compare_queries[:2]:
            add_attempt(strategy="brave_image_search", query_text=value, search_mode_override="image-first")
            add_attempt(strategy="serpapi_bing_images", query_text=value, search_mode_override="image-first")
        if required_terms:
            add_attempt(
                strategy="gpt_search",
                query_text=f"{joined_required} official company pages",
                search_mode_override="web-first",
                required_override=[],
                excluded_override=[],
            )
    elif scene_type == "cta":
        cta_queries = _dedupe_queries(
            [
                "" if direct_url else query,
                f"{joined_required} data explorer dashboard" if required_terms else "",
                f"{topic} official product page data explorer",
                f"{line} {visual}",
            ]
        )
        if official_root:
            add_attempt(strategy="webpage_clip", query_text=official_root, import_mode="clip", search_mode_override="web-first")
        for value in cta_queries[:2]:
            add_attempt(strategy="gpt_search", query_text=value, search_mode_override="web-first")
        for value in cta_queries[:2]:
            add_attempt(strategy="brave_image_search", query_text=value, search_mode_override="image-first")
    elif scene_type == "product_demo":
        product_query = product_search_query(product_match, str(directive.get("pageState") or ""), required_terms)
        demo_queries = _dedupe_queries([
            product_query,
            "" if direct_url else query,
            f"{joined_required} dashboard interface screenshot" if required_terms else "",
            f"{line} product page",
        ])
        for value in demo_queries[:2]:
            add_attempt(strategy="gpt_search", query_text=value, search_mode_override="web-first")
            add_attempt(strategy="brave_image_search", query_text=value, search_mode_override="image-first")
        if official_root:
            add_attempt(strategy="webpage_clip", query_text=official_root, import_mode="clip", search_mode_override="web-first")
            add_attempt(strategy="webpage_capture", query_text=official_root, import_mode="image", search_mode_override="web-first")
    elif scene_type == "reaction":
        reaction_queries = _dedupe_queries(["" if direct_url else query, line, visual, f"{line} reaction gif"])
        if str(directive.get("strategy") or "") == "pexels_video":
            for value in reaction_queries[:2]:
                add_attempt(strategy="pexels_video", query_text=f"{value} confused skeptical reaction", import_mode="clip", search_mode_override="image-first")
            for value in reaction_queries[:1]:
                add_attempt(strategy="pexels_photo", query_text=f"{value} confused skeptical person", search_mode_override="image-first")
            for value in reaction_queries[:1]:
                add_attempt(strategy="gif_search", query_text=value, import_mode="clip", search_mode_override="image-first")
        else:
            for value in reaction_queries[:2]:
                add_attempt(strategy="gif_search", query_text=value, import_mode="clip", search_mode_override="image-first")
            for value in reaction_queries[:1]:
                add_attempt(strategy="pexels_video", query_text=f"{value} confused skeptical reaction", import_mode="clip", search_mode_override="image-first")
    elif scene_type == "concept":
        concept_queries = _dedupe_queries(["" if direct_url else query, f"{line} {visual}", f"{purpose} editorial illustration"])
        for value in concept_queries[:2]:
            add_attempt(strategy="pexels_photo", query_text=value, search_mode_override="image-first")
        for value in concept_queries[:2]:
            add_attempt(strategy="brave_image_search", query_text=value, search_mode_override="image-first")
    else:
        add_attempt(strategy=str(directive.get("strategy") or default_provider), query_text=query or line or topic)
        add_attempt(strategy=default_provider, query_text=f"{line} {visual} {purpose}", search_mode_override=search_mode)

    # Inject adapter-specific retrieval attempts
    for extra in adapter_extra_attempts:
        add_attempt(
            strategy=str(extra.get("strategy") or "gpt_search"),
            query_text=str(extra.get("query") or ""),
            import_mode=str(extra.get("importMode") or None) or None,
            search_mode_override=str(extra.get("searchMode") or None) or None,
        )

    final_attempts: list[dict[str, Any]] = []
    seen_attempts: set[tuple[str, str]] = set()
    for attempt in attempts:
        key = (str(attempt.get("strategy") or ""), str(attempt.get("query") or "").lower())
        if key in seen_attempts:
            continue
        seen_attempts.add(key)
        final_attempts.append(attempt)
    return final_attempts


def apply_product_scene_adapter(
    directive: dict[str, Any],
    *,
    scene: dict[str, Any],
    topic: str = "",
) -> dict[str, Any]:
    from app.adapters.registry import resolve_adapter

    # Try adapter registry first
    adapter_instance = resolve_adapter(topic, scene, directive)
    if adapter_instance is not None:
        return adapter_instance.adapt_directive(directive, scene, topic)

    # Fallback: generic official domain logic
    scene_type = str(directive.get("sceneType") or "").lower()
    adapter_str = str(directive.get("productAdapter") or _detect_product_adapter(topic, scene, list(directive.get("requiredTerms") or [])))
    official_root = _official_domain_root(adapter_str) or resolve_product_root(
        " ".join(str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip()),
        scene.get("line"),
        scene.get("visual"),
        scene.get("purpose"),
        directive.get("query"),
    )
    if not official_root:
        return directive

    next_directive = dict(directive)
    scene_blob = " ".join(
        [
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
            str(topic or ""),
        ]
    ).lower()
    if scene_type == "cta":
        next_directive["strategy"] = "webpage_clip"
        next_directive["importMode"] = "clip"
        next_directive["placement"] = "top-card"
        next_directive["motionTreatment"] = "screen-flow"
        next_directive["query"] = official_root
        next_directive["reason"] = "CTA upgraded to the real official product page."
    elif scene_type == "product_demo":
        next_directive["strategy"] = "webpage_clip"
        next_directive["importMode"] = "clip"
        next_directive["placement"] = "top-card"
        next_directive["motionTreatment"] = "screen-flow"
        next_directive["query"] = official_root
        next_directive["reason"] = "Product demo upgraded to the official product site."
    elif scene_type == "brand_focus" and _contains_any(scene_blob, ("logo", "homepage", "website", "url", "product", "tool", "platform")):
        next_directive["strategy"] = "webpage_capture"
        next_directive["importMode"] = "image"
        next_directive["placement"] = "top-card"
        next_directive["motionTreatment"] = "static"
        next_directive["query"] = official_root
        next_directive["reason"] = "Brand focus upgraded to the official product site."
    return next_directive
