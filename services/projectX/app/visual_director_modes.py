from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, Callable

from .product_resolver import resolve_product_mention
from .visual_director_reasoning import VisualDirectorError, _execution_json


@dataclass(frozen=True)
class ModeStrategyDependencies:
    composition_type_from_scene_blob: Callable[[str], str]
    evidence_type_from_scene_blob: Callable[[str, str], str]
    intent_structure_for_scene: Callable[[dict[str, Any], dict[str, Any]], dict[str, Any]]
    intent_subtype_from_scene_blob: Callable[[str, str], str]
    is_explicit_cta_scene_blob: Callable[[str], bool]
    is_mechanism_explainer_scene_blob: Callable[[str], bool]
    is_product_bridge_scene_blob: Callable[[str], bool]
    page_state_from_scene_blob: Callable[[str, str], str]
    scene_mentions_product: Callable[[dict[str, Any], str], bool]
    scene_needs_real_product_ui: Callable[[str], bool]
    scene_product_root: Callable[[str, dict[str, Any], dict[str, Any]], str]
    scene_requires_real_evidence: Callable[[dict[str, Any], dict[str, Any]], bool]
    web_asset_allowed_for_scene: Callable[..., bool]
    product_demo_search_query: Callable[[str, dict[str, Any], dict[str, Any]], str]
    semantic_media_fallback_strategy: Callable[..., str]
    core_idea_query: Callable[[dict[str, Any], str], str]
    is_http_url: Callable[[str], bool]
    query_looks_like_generation_prompt: Callable[[str], bool]
    compress_query_for_stock: Callable[..., str]
    reaction_media_query: Callable[..., str]
    tool_supports_long_prompt: Callable[[str], bool]
    fallback_visual_intent: Callable[[dict[str, Any]], str]
    sanitize_query_for_strategy: Callable[[str, str, dict[str, Any], str], str]
    tool_ready_query: Callable[..., str]
    quoted_terms: Callable[..., list[str]]
    is_hook_zone: Callable[[int], bool]
    resolve_official_product_root_by_search: Callable[[str, dict[str, Any], dict[str, Any]], str]


def derive_fast_scene_contract(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic_product_root: str,
    deps: ModeStrategyDependencies,
) -> dict[str, Any]:
    current = dict(directive)
    scene_blob = " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            current.get("sceneMeaning"),
            current.get("visualIntent"),
            current.get("targetVisual"),
            current.get("query"),
        )
    ).lower()

    scene_type = str(current.get("sceneType") or "").lower().strip()
    visual_form = str(current.get("visualForm") or "").lower().strip()
    subtype = str(current.get("intentSubtype") or "").lower().strip()
    explicit_cta = deps.is_explicit_cta_scene_blob(scene_blob)
    mechanism_explainer = deps.is_mechanism_explainer_scene_blob(scene_blob)
    product_bridge = deps.is_product_bridge_scene_blob(scene_blob)
    needs_real_product_ui = deps.scene_needs_real_product_ui(scene_blob)

    if scene_type in {"brand_focus", "brand_compare"}:
        scene_type = "proof" if deps.scene_requires_real_evidence(scene, current) else "concept"

    if not subtype:
        subtype = deps.intent_subtype_from_scene_blob(scene_blob, scene_type)

    if visual_form == "cta_page":
        if explicit_cta:
            scene_type = "cta"
            subtype = "cta"
        elif needs_real_product_ui:
            scene_type = "product_demo"
            subtype = "product_demo"
            visual_form = "product_ui"
        else:
            scene_type = "concept"
            subtype = "concept"
            visual_form = "concept_visual"
    elif visual_form == "product_ui":
        if needs_real_product_ui:
            scene_type = "product_demo"
            subtype = "product_demo"
        else:
            scene_type = "concept"
            subtype = "concept"
            visual_form = "concept_visual"
    elif visual_form == "page":
        if scene_type not in {"cta", "product_demo"}:
            scene_type = "proof"
        subtype = subtype or "page_evidence"
    elif visual_form == "reaction":
        scene_type = "reaction"
        subtype = "reaction"
    elif visual_form == "developer_workflow":
        scene_type = "concept"
        subtype = "builder_workflow"
    elif visual_form == "scale_visual":
        scene_type = "proof"
        subtype = "scale_visual_proof"
    elif scene_type == "cta":
        visual_form = "cta_page"
        subtype = "cta"
    elif scene_type == "product_demo":
        visual_form = "product_ui"
        subtype = "product_demo"
    elif scene_type == "reaction":
        visual_form = "reaction"
        subtype = "reaction"
    elif scene_type == "proof":
        visual_form = "scale_visual" if subtype == "scale_visual_proof" else "page"
        subtype = subtype or "page_evidence"
    else:
        scene_type = "concept"
        if subtype == "builder_workflow":
            visual_form = "developer_workflow"
        elif subtype == "mechanism_explainer":
            visual_form = "concept_visual"
        else:
            subtype = "concept"
            visual_form = visual_form or "concept_visual"

    if mechanism_explainer and not needs_real_product_ui:
        scene_type = "concept"
        subtype = "mechanism_explainer"
        visual_form = "concept_visual"
    elif product_bridge and not deps.scene_mentions_product(current, topic_product_root):
        scene_type = "concept"
        subtype = "builder_workflow"
        visual_form = "developer_workflow"
    elif scene_type == "cta" and not explicit_cta:
        scene_type = "concept"
        subtype = "concept"
        visual_form = "concept_visual"
    elif scene_type == "product_demo" and not needs_real_product_ui:
        scene_type = "concept"
        subtype = "concept"
        visual_form = "concept_visual"
    elif scene_type == "proof" and not deps.scene_requires_real_evidence(scene, current):
        scene_type = "concept"
        if subtype == "scale_visual_proof":
            subtype = "concept"
        visual_form = "concept_visual"

    current["sceneType"] = scene_type
    current["intentSubtype"] = subtype
    current["visualForm"] = visual_form
    page_state = str(current.get("pageState") or "").strip() or deps.page_state_from_scene_blob(scene_blob, scene_type)
    composition_type = str(current.get("compositionType") or "").strip() or deps.composition_type_from_scene_blob(scene_blob)
    evidence_type = str(current.get("evidenceType") or "").strip() or deps.evidence_type_from_scene_blob(scene_blob, page_state)
    current["pageState"] = page_state
    current["compositionType"] = composition_type
    current["evidenceType"] = evidence_type

    scene_product_root = deps.scene_product_root("", scene, current) or topic_product_root
    if scene_type in {"cta", "product_demo"} and scene_product_root:
        current["officialProductRoot"] = scene_product_root
    else:
        current.pop("officialProductRoot", None)

    defaults = deps.intent_structure_for_scene(scene, current)
    current.setdefault("targetVisual", str(defaults.get("targetVisual") or ""))
    if not list(current.get("mustHaveElements") or []):
        current["mustHaveElements"] = list(defaults.get("mustHaveElements") or [])
    if not list(current.get("mustNotHaveElements") or []):
        current["mustNotHaveElements"] = list(defaults.get("mustNotHaveElements") or [])
    if not str(current.get("visualForm") or "").strip():
        current["visualForm"] = str(defaults.get("visualForm") or "concept_visual")
    return current


def enforce_tool_contract(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic: str,
    deps: ModeStrategyDependencies,
) -> dict[str, Any]:
    strategy = str(directive.get("strategy") or "").lower()
    scene_type = str(directive.get("sceneType") or "").lower()
    intent_subtype = str(directive.get("intentSubtype") or "").lower()
    visual_form = str(directive.get("visualForm") or "").lower()
    page_state = str(directive.get("pageState") or "").lower()
    scene_engine_mode = str(directive.get("sceneEngineMode") or "").lower()
    query = " ".join(str(directive.get("query") or "").split()).strip()
    target_visual = str(directive.get("targetVisual") or directive.get("visualIntent") or "").strip()

    if scene_type in {"product_demo", "cta"}:
        product_root = deps.scene_product_root(topic, scene, directive)
        if product_root:
            directive["officialProductRoot"] = product_root

    if strategy in {"webpage_capture", "webpage_clip"} and not deps.web_asset_allowed_for_scene(scene, directive, topic=topic):
        if scene_type == "product_demo":
            if is_ai_mode(scene_engine_mode):
                directive["strategy"] = "skip"
                directive["query"] = deps.product_demo_search_query(topic, scene, directive)
                directive["importMode"] = "image"
                directive["searchMode"] = "none"
                directive["motionTreatment"] = "static"
                directive["executionRewriteReason"] = "AI mode product demo has no resolved official URL; blocked image-search fallback."
                directive["executionToolFit"] = "Product demos in AI mode require a ScreenshotAPI capture of the official homepage."
                return directive
            directive["strategy"] = "gpt_search"
            directive["query"] = deps.product_demo_search_query(topic, scene, directive)
            directive["importMode"] = "image"
            directive["searchMode"] = "web-first"
            directive["motionTreatment"] = "static"
            directive["executionRewriteReason"] = "Product demo has no captureable official URL yet; searching for a real product UI screenshot before any fallback."
            directive["executionToolFit"] = "gpt_search can find real demos/screenshots without turning a reaction or concept into a webpage capture."
        else:
            semantic_strategy = deps.semantic_media_fallback_strategy(scene, directive, topic=topic)
            directive["strategy"] = semantic_strategy
            directive["query"] = target_visual or deps.core_idea_query(scene, topic)
            directive["importMode"] = "clip" if semantic_strategy in {"gif_search", "pexels_video"} else "image"
            directive["searchMode"] = "none" if semantic_strategy == "generated_ai_image" else "image-first"
            directive["motionTreatment"] = "graphic-motion" if semantic_strategy == "gif_search" else ("static" if semantic_strategy == "pexels_video" else "gentle-push")
            if scene_type not in {"proof", "brand_compare", "brand_focus"}:
                directive["sceneType"] = "reaction" if intent_subtype == "reaction" or visual_form == "reaction" else "concept"
                directive["visualForm"] = "reaction" if directive["sceneType"] == "reaction" else "concept_visual"
            directive["executionRewriteReason"] = "Webpage capture is reserved for real web/product/evidence scenes; semantic beats use media or generated visuals."
            directive["executionToolFit"] = f"{semantic_strategy} fits this non-web scene better than webpage capture."
        strategy = str(directive.get("strategy") or "").lower()
        query = str(directive.get("query") or "").strip()

    if strategy in {"webpage_capture", "webpage_clip"} and not deps.is_http_url(query):
        product_root = str(directive.get("officialProductRoot") or "").strip()
        can_use_root = (
            deps.is_http_url(product_root)
            and scene_type in {"cta", "product_demo"}
            and (
                scene_type == "product_demo"
                or visual_form == "cta_page"
                or page_state in {"", "none", "homepage", "landing_page", "cta_page"}
            )
            )
        if can_use_root:
            directive["query"] = str(directive.get("officialProductRoot") or "")
        else:
            if is_ai_mode(scene_engine_mode) and scene_type == "product_demo":
                directive["strategy"] = "skip"
                directive["query"] = deps.product_demo_search_query(topic, scene, directive)
                directive["importMode"] = "image"
                directive["searchMode"] = "none"
                directive["motionTreatment"] = "static"
                directive["executionRewriteReason"] = "AI mode product demo needs a real URL before capture; blocked non-URL fallback."
                directive["executionToolFit"] = "No official homepage URL was available for ScreenshotAPI capture."
                return directive
            if scene_type in {"cta", "product_demo"} and page_state in {"answer_result_page", "editor_workspace", "generation_progress", "dashboard_view", "product_ui"}:
                directive["strategy"] = "serpapi_bing_images"
                directive["query"] = deps.product_demo_search_query(topic, scene, directive)
            elif scene_type == "cta":
                directive["sceneType"] = "concept"
                directive["strategy"] = deps.semantic_media_fallback_strategy(scene, directive, topic=topic)
                directive["query"] = target_visual or deps.core_idea_query(scene, topic)
            else:
                directive["strategy"] = deps.semantic_media_fallback_strategy(scene, directive, topic=topic)
                directive["query"] = target_visual or deps.core_idea_query(scene, topic)
            directive["executionRewriteReason"] = "Webpage tools require a real URL. Switched to a semantic visual tool."
            directive["executionToolFit"] = f"{directive['strategy']} fits this non-URL scene better than webpage capture."
            strategy = str(directive.get("strategy") or "").lower()
            query = str(directive.get("query") or "").strip()

    if strategy in {"pexels_photo", "pexels_video"}:
        if deps.query_looks_like_generation_prompt(query):
            if any(token in query.lower() for token in ("surreal", "metaphor", "impossible", "3d render", "cyberpunk", "illustration", "holographic")):
                directive["strategy"] = "generated_ai_image"
                directive["query"] = target_visual or query
                directive["executionRewriteReason"] = "Detailed concept prompt is better suited for image generation than stock search."
                directive["executionToolFit"] = "generated_ai_image fits this stylized or conceptual scene better than Pexels."
            else:
                directive["query"] = deps.compress_query_for_stock(query, limit=6) or deps.core_idea_query(scene, topic)
                directive["executionRewriteReason"] = "Compressed a long concept prompt into a short stock-media search query."
                directive["executionToolFit"] = f"{strategy} needs short natural-language stock queries."
        else:
            directive["query"] = deps.compress_query_for_stock(query, limit=6) or query

    if strategy == "gif_search":
        directive["query"] = deps.reaction_media_query(scene, directive, topic=topic)
        if scene_type not in {"reaction"} and intent_subtype not in {"reaction"}:
            directive["strategy"] = deps.semantic_media_fallback_strategy(scene, directive, topic=topic)
            directive["query"] = target_visual or deps.fallback_visual_intent(scene)
            directive["executionRewriteReason"] = "GIF search is reserved for reactions; switched to a stronger semantic media tool."
            directive["executionToolFit"] = f"{directive['strategy']} fits this non-reaction scene better than gif_search."

    if strategy in {"generated_ai_image", "generated_data_visual"} and not deps.tool_supports_long_prompt(strategy):
        directive["query"] = target_visual or query

    if scene_type == "proof" and str(directive.get("strategy") or "").lower() == "generated_ai_image":
        directive["sceneType"] = "concept"
        directive["visualForm"] = "concept_visual"
        directive["executionRewriteReason"] = (
            str(directive.get("executionRewriteReason") or "").strip()
            or "Generated AI images are metaphor visuals, not real proof; downgraded proof to concept."
        )

    return directive


def execute_fast_directive(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic: str,
    topic_product_root: str,
    deps: ModeStrategyDependencies,
) -> dict[str, Any]:
    allowed_strategies = {
        "gif_search",
        "pexels_photo",
        "pexels_video",
        "webpage_capture",
        "webpage_clip",
        "brave_image_search",
        "serpapi_bing_images",
        "gpt_search",
        "generated_ai_image",
        "generated_data_visual",
        "skip",
    }
    scene_type = str(directive.get("sceneType") or "").lower()
    visual_form = str(directive.get("visualForm") or "").lower()
    composition_type = str(directive.get("compositionType") or "").lower()
    page_state = str(directive.get("pageState") or "").lower()
    current_strategy = str(directive.get("strategy") or "").lower()
    product_root = str(topic_product_root or "").strip()
    prompt = json.dumps(
        {
            "topic": topic,
            "officialProductRoot": product_root or None,
            "scene": {
                "line": str(scene.get("line") or ""),
                "visual": str(scene.get("visual") or ""),
                "purpose": str(scene.get("purpose") or ""),
            },
            "visualDirectorIntent": {
                "sceneMeaning": directive.get("sceneMeaning"),
                "visualIntent": directive.get("visualIntent"),
                "targetVisual": directive.get("targetVisual"),
                "mustHaveElements": directive.get("mustHaveElements") or [],
                "mustNotHaveElements": directive.get("mustNotHaveElements") or [],
                "visualForm": visual_form,
                "pageState": directive.get("pageState"),
                "evidenceType": directive.get("evidenceType"),
                "compositionType": directive.get("compositionType"),
                "intentSubtype": directive.get("intentSubtype"),
                "acceptance": directive.get("acceptance"),
                "requiredTerms": directive.get("requiredTerms") or [],
                "excludedTerms": directive.get("excludedTerms") or [],
                "fallbackSceneType": scene_type,
                "suggestedTool": directive.get("visualDirectorSuggestedTool") or "",
                "suggestedToolWhy": directive.get("visualDirectorToolWhy") or "",
            },
        },
        ensure_ascii=False,
        indent=2,
    )
    try:
        parsed = _execution_json(
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You are the execution director for a short-form video. "
                        "The visual director already decided what the scene should look like. "
                        "Your job is to choose the best tool to realize that exact picture, then write the query in the language that tool understands. "
                        "You understand tool fit deeply. "
                        "Rules: "
                        "generated_ai_image gets a detailed visual prompt; "
                        "pexels_photo and pexels_video get short natural stock-media search queries; "
                        "gif_search gets short emotion/action phrases; "
                        "webpage_capture and webpage_clip require a real URL and should only be used when the real page is the visual; "
                        "homepage URLs are only good for homepage/CTA scenes. If the contract needs an answer result, citations, editor workspace, generation progress, or dashboard state, do not use a generic homepage unless that exact state is visible. "
                        "split-screen or multi-source visuals cannot be satisfied by one webpage capture; use generated_ai_image or search unless a real composite tool is available. "
                        "generated_data_visual is only for true data proof/comparison. "
                        "Do not force the product website into conceptual, bridge, mechanism, or reaction scenes. "
                        "You are the single source of truth for final tool choice. Later layers should not reinterpret the scene. "
                        "Skip is valid when forcing weak media would make the cut worse. "
                        "Return strict JSON only."
                    ),
                },
                {
                    "role": "user",
                    "content": prompt
                    + '\n\nReturn {"strategy":"one allowed strategy","query":"tool-ready query","fallbackStrategy":"optional","fallbackQuery":"optional","why":"short","toolFit":"short"}',
                },
            ],
            timeout=22,
            deadline_seconds=28,
            retries=0,
            log_label="fast_execution_director",
        )
        strategy = str(parsed.get("strategy") or "").lower().strip()
        if strategy in allowed_strategies:
            directive["strategy"] = strategy
        else:
            strategy = current_strategy
        new_query = str(parsed.get("query") or "").strip()
        if new_query:
            directive["query"] = deps.sanitize_query_for_strategy(strategy, new_query, scene, topic)
        fallback_strategy = str(parsed.get("fallbackStrategy") or "").lower().strip()
        fallback_query = str(parsed.get("fallbackQuery") or "").strip()
        if fallback_strategy in allowed_strategies and fallback_strategy != "skip" and fallback_query:
            directive["fallbackStrategy"] = fallback_strategy
            directive["fallbackQuery"] = deps.sanitize_query_for_strategy(fallback_strategy, fallback_query, scene, topic)
        directive["executionToolFit"] = str(parsed.get("toolFit") or "")
        directive["executionRewriteReason"] = str(parsed.get("why") or "")
    except VisualDirectorError:
        pass

    strategy = str(directive.get("strategy") or "").lower()
    tool_query = deps.tool_ready_query(scene, directive, strategy=strategy, topic=topic)
    if tool_query:
        directive["query"] = deps.sanitize_query_for_strategy(strategy, tool_query, scene, topic)
        if not str(directive.get("executionRewriteReason") or "").strip():
            directive["executionRewriteReason"] = "Execution director translated the visual intent into a tool-specific query."
        if not str(directive.get("executionToolFit") or "").strip():
            directive["executionToolFit"] = f"{strategy} selected with a query format tailored to that tool."

    if strategy in {"webpage_capture", "webpage_clip"}:
        query = str(directive.get("query") or "").strip()
        can_use_product_root = (
            deps.is_http_url(product_root)
            and scene_type == "cta"
            and page_state in {"", "none", "homepage", "landing_page", "cta_page"}
        )
        if not deps.is_http_url(query) and can_use_product_root:
            directive["query"] = product_root
        elif not deps.is_http_url(query):
            if scene_type in {"product_demo", "cta"} and page_state in {"answer_result_page", "editor_workspace", "generation_progress", "dashboard_view", "product_ui"}:
                directive["strategy"] = "serpapi_bing_images"
            else:
                if scene_type == "cta":
                    directive["sceneType"] = "concept"
                directive["strategy"] = "generated_ai_image" if visual_form in {"concept_visual", "scale_visual"} else "brave_image_search"
            directive["query"] = deps.sanitize_query_for_strategy(str(directive.get("strategy") or ""), str(directive.get("targetVisual") or directive.get("visualIntent") or query), scene, topic)
    return directive


def apply_fast_mode_strategy_consistency(
    directive: dict[str, Any],
    *,
    topic_product_root: str,
    deps: ModeStrategyDependencies,
) -> dict[str, Any]:
    scene_type = str(directive.get("sceneType") or "").lower()
    strategy = str(directive.get("strategy") or "").lower()
    query = str(directive.get("query") or "").strip()
    query_lower = query.lower()
    visual_intent = str(directive.get("visualIntent") or "").lower()
    scene_meaning = str(directive.get("sceneMeaning") or "").lower()
    scene_blob = " ".join(
        [
            str(directive.get("line") or ""),
            str(directive.get("visual") or ""),
            str(directive.get("purpose") or ""),
            scene_meaning,
            visual_intent,
            query_lower,
        ]
    ).lower()
    product_root = str(topic_product_root or "").strip()
    explicit_cta = deps.is_explicit_cta_scene_blob(scene_blob)
    mechanism_explainer = deps.is_mechanism_explainer_scene_blob(scene_blob)
    product_bridge = deps.is_product_bridge_scene_blob(scene_blob)
    needs_real_product_ui = deps.scene_needs_real_product_ui(scene_blob)

    if scene_type in {"cta", "product_demo"} and mechanism_explainer:
        directive["sceneType"] = "concept"
        directive["intentSubtype"] = "mechanism_explainer"
        directive["visualForm"] = "concept_visual"
        directive["strategy"] = "generated_ai_image"
        directive["importMode"] = "image"
        directive["motionTreatment"] = "gentle-push"
        directive["reason"] = "Mechanism-explainer scene should visualize the model behavior, not jump to the product website."
        directive.pop("officialProductRoot", None)
        return directive

    if scene_type in {"cta", "product_demo"} and product_bridge and not deps.scene_mentions_product(directive, product_root):
        directive["sceneType"] = "concept"
        directive["intentSubtype"] = "builder_workflow"
        directive["visualForm"] = "developer_workflow"
        if strategy in {"webpage_capture", "webpage_clip"}:
            directive["strategy"] = "generated_ai_image"
            directive["importMode"] = "image"
            directive["motionTreatment"] = "gentle-push"
        directive["reason"] = "Product-bridge scene should show builders/workflow first; defer the official website until the true demo or CTA."
        directive.pop("officialProductRoot", None)
        return directive

    if scene_type == "product_demo" and not needs_real_product_ui and not deps.scene_mentions_product(directive, product_root):
        directive["sceneType"] = "concept"
        directive["intentSubtype"] = "concept"
        directive["visualForm"] = "concept_visual"
        if strategy in {"webpage_capture", "webpage_clip"}:
            directive["strategy"] = "generated_ai_image"
            directive["importMode"] = "image"
            directive["motionTreatment"] = "gentle-push"
        directive["reason"] = "Non-product concept beat should not be forced into a product demo just because the video has a sponsor."
        directive.pop("officialProductRoot", None)
        return directive

    if scene_type == "cta" and not explicit_cta:
        directive["sceneType"] = "concept"
        directive["intentSubtype"] = "concept"
        directive["visualForm"] = "concept_visual"
        if strategy in {"webpage_capture", "webpage_clip"}:
            directive["strategy"] = "generated_ai_image"
            directive["importMode"] = "image"
            directive["motionTreatment"] = "gentle-push"
        directive["reason"] = "Only explicit conversion beats should become CTA scenes."
        directive.pop("officialProductRoot", None)
        return directive

    if scene_type == "cta" and product_root and explicit_cta and strategy not in {"webpage_capture", "webpage_clip"}:
        directive["strategy"] = "webpage_clip"
        directive["query"] = product_root
        directive["importMode"] = "clip"
        directive["motionTreatment"] = "screen-flow"
        directive["officialProductRoot"] = product_root
        directive["reason"] = str(directive.get("reason") or "Fast mode semantic routing decision.")
        return directive

    if scene_type == "product_demo":
        if product_root:
            directive["officialProductRoot"] = product_root
        if product_root and (needs_real_product_ui or query.startswith(("http://", "https://"))):
            if strategy not in {"webpage_capture", "webpage_clip"}:
                directive["strategy"] = "webpage_clip"
                directive["query"] = product_root if not query.startswith(("http://", "https://")) else query
                directive["importMode"] = "clip"
                directive["motionTreatment"] = "screen-flow"
                directive["reason"] = str(directive.get("reason") or "Fast mode semantic routing decision.")
                return directive
        elif not needs_real_product_ui and strategy in {"webpage_capture", "webpage_clip"}:
            directive["sceneType"] = "concept"
            directive["strategy"] = "generated_ai_image"
            directive["importMode"] = "image"
            directive["motionTreatment"] = "gentle-push"
            directive["reason"] = "Product-related scene kept semantic instead of forcing an unrelated website clip."
            directive.pop("officialProductRoot", None)
        elif strategy in {"generated_ai_image", "generated_data_visual", "gif_search", "pexels_photo", "pexels_video"}:
            directive["sceneType"] = "concept"

    if scene_type == "reaction" and strategy in {"gpt_search", "brave_image_search", "serpapi_bing_images"} and not query.startswith(("http://", "https://")):
        directive["strategy"] = "gif_search"
        directive["importMode"] = "clip"
        directive["motionTreatment"] = "graphic-motion"
        return directive

    if scene_type == "concept" and strategy in {"gpt_search", "webpage_capture", "webpage_clip"} and not query.startswith(("http://", "https://")):
        directive["strategy"] = "generated_ai_image"
        directive["importMode"] = "image"
        directive["motionTreatment"] = "gentle-push"
        return directive

    if scene_type == "proof" and strategy == "generated_ai_image":
        numbers_blob = " ".join(
            [
                str(directive.get("line") or ""),
                str(directive.get("visual") or ""),
                str(directive.get("purpose") or ""),
                query,
            ]
        ).lower()
        if any(token in numbers_blob for token in ("$", "%", "compare", "versus", "median", "price", "cost", "per call", "api calls")):
            directive["strategy"] = "generated_data_visual"
            directive["importMode"] = "image"
            directive["motionTreatment"] = "static"
    return directive


def is_ai_mode(scene_engine_mode: str) -> bool:
    return str(scene_engine_mode or "").lower().strip() in {"ai", "viral-ai", "max"}


def is_screen_punchline_scene_blob(scene_blob: str) -> bool:
    blob = str(scene_blob or "").lower()
    screen_signal = any(
        token in blob
        for token in (
            "search bar",
            "search box",
            "browser",
            "google-style",
            "google style",
            "chatgpt prompt",
            "prompt box",
            "prompt that says",
            "typed query",
            "typed text",
            "text message",
            "dm",
            "message bubble",
            "fake search",
            "fake ui",
            "screenshot",
            "search page",
            "browser page",
            "app screenshot",
            "chat screenshot",
        )
    )
    punchline_signal = any(
        token in blob
        for token in (
            "absurd",
            "funny",
            "ironic",
            "joke",
            "punchline",
            "ridiculous",
            "what replaces",
            "$20 bill",
            "twenty bucks",
            "fake search bar",
        )
    )
    return screen_signal and punchline_signal


def ai_mode_quoted_text(scene_blob: str, *, deps: ModeStrategyDependencies) -> str:
    explicit_patterns = (
        r"prompt that says ['\"]([^'\"]{3,120})['\"]",
        r"typed query says ['\"]([^'\"]{3,120})['\"]",
        r"typed text says ['\"]([^'\"]{3,120})['\"]",
        r"main visible message says ['\"]([^'\"]{3,120})['\"]",
        r"query says ['\"]([^'\"]{3,120})['\"]",
    )
    for pattern in explicit_patterns:
        match = re.search(pattern, str(scene_blob or ""), flags=re.IGNORECASE)
        if match:
            return " ".join(str(match.group(1) or "").split()).strip(" .,!?\"'")
    quoted = deps.quoted_terms(scene_blob)
    if quoted:
        return str(quoted[0]).strip()
    match = re.search(
        r"(?:typed query|typed text|query says|search bar .*? says|prompt .*? says)\s+([a-z0-9$? !,'\".-]{6,100})",
        str(scene_blob or ""),
        flags=re.IGNORECASE,
    )
    return " ".join(str(match.group(1) or "").split()).strip() if match else ""


def ai_mode_screen_punchline_prompt(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    deps: ModeStrategyDependencies,
) -> str:
    scene_blob = " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            directive.get("sceneMeaning"),
            directive.get("visualIntent"),
            directive.get("targetVisual"),
            directive.get("query"),
        )
    )
    quoted_text = _ai_mode_quoted_text(scene_blob, deps=deps)
    blob = scene_blob.lower()
    if "chatgpt" in blob and (quoted_text or "$20" in blob or "twenty bucks" in blob or "pay" in blob):
        prompt_line = quoted_text or str(scene.get("line") or directive.get("targetVisual") or scene.get("visual") or "Why pay for ChatGPT?").strip()
        return (
            "A clean ultra-realistic mobile ChatGPT-style chat screenshot, crisp readable UI text, "
            f"the user prompt says '{prompt_line}', a single $20 bill flying away as the comedic visual payoff, "
            "minimal authentic interface spacing, white app background, believable chat layout, vertical-video safe framing."
        )
    if any(token in blob for token in ("google", "search bar", "search box", "search page")):
        query_text = quoted_text or str(scene.get("line") or directive.get("targetVisual") or scene.get("visual") or "what should I search next?").strip()
        return (
            "A clean realistic browser search page with a Google-style search bar, "
            f'the typed query says "{query_text}", minimal white interface, centered composition, '
            "mobile-friendly framing, no extra clutter, no watermarks, screenshot realism."
        )
    if any(token in blob for token in ("text message", "dm", "message bubble", "chat screenshot")):
        message_text = quoted_text or str(directive.get("targetVisual") or scene.get("visual") or scene.get("line") or "").strip()
        return (
            "An ultra-realistic smartphone messaging app screenshot, crisp readable text, "
            f'the main visible message says "{message_text}", believable UI spacing, minimal modern interface, '
            "clean lighting, vertical-safe composition."
        )
    return (
        "An ultra-realistic app or browser screenshot with crisp readable interface text, believable spacing, "
        f"showing this exact payoff: {str(directive.get('targetVisual') or directive.get('visualIntent') or scene.get('visual') or scene.get('line') or '').strip()}, "
        "minimal clutter, authentic UI composition, vertical-video safe framing."
    )


def ai_mode_concept_prompt(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    deps: ModeStrategyDependencies,
) -> str:
    visual = " ".join(
        str(
            directive.get("targetVisual")
            or directive.get("visualIntent")
            or scene.get("visual")
            or scene.get("line")
            or ""
        ).split()
    ).strip()
    purpose = " ".join(str(scene.get("purpose") or "").split()).strip()
    if not visual:
        visual = deps.fallback_visual_intent(scene)
    parts = [
        visual,
        "ultra-realistic",
        "strong single-scene composition",
        "9:16-safe framing",
        "clean subject separation",
    ]
    if purpose:
        parts.append(f"supporting the beat: {purpose}")
    return ", ".join(parts)


def scene_has_named_product_ui(scene_blob: str, *, deps: ModeStrategyDependencies) -> bool:
    blob = str(scene_blob or "").lower()
    if not deps.scene_needs_real_product_ui(blob):
        return False
    return bool(resolve_product_mention(blob))


def is_ai_mode_comedy_hook_blob(scene_blob: str, scene_index: int, *, deps: ModeStrategyDependencies) -> bool:
    if not deps.is_hook_zone(scene_index):
        return False
    blob = str(scene_blob or "").lower()
    hook_signal = any(
        token in blob
        for token in (
            "why pay",
            "stop paying",
            "tired of paying",
            "better tools are free",
            "best ai tools are completely free",
            "free ai tools",
            "free tools",
            "$20/month",
            "twenty bucks",
            "paying for ai",
            "pay for chatgpt",
        )
    )
    if not hook_signal:
        return False
    # Hook beats may mention a product as the joke target. That mention should not
    # promote the scene into product_demo unless the line is actually teaching a UI action.
    true_demo_signal = any(
        token in blob
        for token in (
            "screen recording of",
            "click the",
            "open the",
            "showing citations",
            "generating an answer",
            "prompt box generating",
            "dashboard interface",
        )
    )
    return not true_demo_signal


def is_ai_mode_synthetic_concept_blob(scene_blob: str, scene_index: int, *, deps: ModeStrategyDependencies) -> bool:
    blob = str(scene_blob or "").lower()
    if deps.is_explicit_cta_scene_blob(blob):
        return False
    if is_screen_punchline_scene_blob(blob):
        return True
    concept_signals = (
        "quick montage",
        "montage flashing",
        "flashing the logos",
        "split screen",
        "split-screen",
        "blank screen",
        "skeptical",
        "meme-style",
        "meme style",
        "joke",
        "comically",
        "angry man",
        "dinner table",
        "thanksgiving",
        "blogger's life story",
        "endless text and ads",
        "generic clickbait",
        "fake blogs",
        "sponsored tags",
        "copying from stack overflow",
        "highlighting and copying code",
    )
    if any(signal in blob for signal in concept_signals):
        return True
    if deps.is_hook_zone(scene_index) and any(signal in blob for signal in ("google is dead", "search is just ads", "ads and fake")):
        return True
    return False


def is_ai_mode_product_recommendation_blob(scene_blob: str) -> bool:
    blob = str(scene_blob or "").lower()
    if any(
        token in blob
        for token in (
            "costs a fortune",
            "invoice",
            "not paying",
            "expensive",
            "what about",
            "can't fake",
            "can\u2019t fake",
        )
    ):
        return False
    return any(
        token in blob
        for token in (
            "use ",
            "try ",
            " is free",
            "completely free",
            "built in",
            "replace paid",
            "replaces paid",
            "free ai website",
            "free ai tool",
            "top-tier ai models",
        )
    )


def ai_mode_hook_prompt(scene: dict[str, Any], directive: dict[str, Any]) -> str:
    scene_blob = " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            directive.get("sceneMeaning"),
            directive.get("visualIntent"),
            directive.get("targetVisual"),
            directive.get("query"),
        )
    )
    blob = scene_blob.lower()
    if "chatgpt" in blob and any(token in blob for token in ("pay", "$20", "twenty bucks", "free")):
        return (
            "A funny ultra-realistic comedy hook image: a laptop shows a ChatGPT-style payment screen with clear '$20/month' text, "
            "while a giant green 'FREE' stamp crashes through the screen and dollar bills fly away, dramatic close-up, "
            "high-retention vertical-video composition, crisp readable UI text, no real logos, no website screenshot."
        )
    return (
        "A funny ultra-realistic comedy hook image for a short-form video: the idea of paid AI being beaten by free tools, "
        "big readable 'FREE' visual payoff, cash flying away, energetic composition, 9:16-safe framing, no website screenshot."
    )


def apply_ai_mode_strategy_consistency(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic: str,
    topic_product_root: str,
    scene_index: int = -1,
    deps: ModeStrategyDependencies,
) -> dict[str, Any]:
    updated = dict(directive)
    scene_blob = " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            updated.get("sceneMeaning"),
            updated.get("visualIntent"),
            updated.get("targetVisual"),
            updated.get("query"),
            updated.get("acceptance"),
        )
    )
    blob = scene_blob.lower()
    scene_type = str(updated.get("sceneType") or "").lower().strip()
    visual_form = str(updated.get("visualForm") or "").lower().strip()
    intent_subtype = str(updated.get("intentSubtype") or "").lower().strip()
    explicit_cta = deps.is_explicit_cta_scene_blob(blob)
    needs_real_ui = deps.scene_needs_real_product_ui(blob)
    product_recommendation = is_ai_mode_product_recommendation_blob(blob)
    comedy_hook = _is_ai_mode_comedy_hook_blob(blob, scene_index, deps=deps)
    screen_punchline = is_screen_punchline_scene_blob(blob) or visual_form == "screen_punchline"
    synthetic_concept = _is_ai_mode_synthetic_concept_blob(blob, scene_index, deps=deps)
    scene_product_root = (
        deps.scene_product_root(topic, scene, updated)
        or (deps.resolve_official_product_root_by_search(topic, scene, updated) if (needs_real_ui or product_recommendation or scene_type == "product_demo") else "")
    )
    topic_root = str(topic_product_root or "").strip()
    can_use_topic_root = bool(
        topic_root
        and (
            scene_type in {"cta", "product_demo"}
            or intent_subtype in {"cta", "product_demo"}
            or deps.scene_mentions_product(scene, topic_root)
        )
    )
    product_root = scene_product_root or (topic_root if can_use_topic_root else "")

    if (
        product_root
        and scene_type not in {"cta", "proof"}
        and (needs_real_ui or product_recommendation or scene_type == "product_demo" or intent_subtype == "product_demo")
    ):
        updated["sceneType"] = "product_demo"
        updated["intentSubtype"] = "product_demo"
        updated["visualForm"] = "product_ui"
        updated["strategy"] = "webpage_capture"
        updated["query"] = product_root
        updated["officialProductRoot"] = product_root
        updated["importMode"] = "image"
        updated["searchMode"] = "none"
        updated["motionTreatment"] = "screen-flow"
        updated["shouldOverlay"] = True
        updated["reason"] = "AI mode detected a product recommendation/demo and locked it to the official homepage screenshot."
        return updated

    if comedy_hook:
        prompt = ai_mode_hook_prompt(scene, updated)
        updated["sceneType"] = "concept"
        updated["intentSubtype"] = "hook_visual"
        updated["visualForm"] = "concept_visual"
        updated["strategy"] = "generated_ai_image"
        updated["query"] = prompt
        updated["targetVisual"] = prompt
        updated["visualIntent"] = prompt
        updated["importMode"] = "image"
        updated["searchMode"] = "none"
        updated["motionTreatment"] = "gentle-push"
        updated["mustHaveElements"] = list(
            dict.fromkeys(list(updated.get("mustHaveElements") or []) + ["comedy hook", "free payoff", "high-retention visual"])
        )
        updated["mustNotHaveElements"] = list(
            dict.fromkeys(list(updated.get("mustNotHaveElements") or []) + ["real website capture", "generic product homepage", "third-party screenshot"])
        )
        updated["reason"] = "AI mode treats paid-vs-free opener lines as comedy hooks; product mentions are joke targets, not demo requests."
        updated.pop("officialProductRoot", None)
        return updated

    if screen_punchline:
        prompt = _ai_mode_screen_punchline_prompt(scene, updated, deps=deps)
        updated["sceneType"] = "concept"
        updated["intentSubtype"] = "screen_punchline"
        updated["visualForm"] = "screen_punchline"
        updated["strategy"] = "generated_ai_image"
        updated["query"] = prompt
        updated["targetVisual"] = prompt
        updated["visualIntent"] = prompt
        updated["importMode"] = "image"
        updated["searchMode"] = "none"
        updated["motionTreatment"] = "gentle-push"
        updated["mustHaveElements"] = list(
            dict.fromkeys(list(updated.get("mustHaveElements") or []) + ["readable interface text", "realistic screenshot"])
        )
        updated["mustNotHaveElements"] = list(
            dict.fromkeys(list(updated.get("mustNotHaveElements") or []) + ["gif", "meme collage", "homepage screenshot"])
        )
        updated["reason"] = "AI mode turned the joke into a precise realistic fake-UI screenshot instead of brittle web search."
        updated.pop("officialProductRoot", None)
        return updated

    if synthetic_concept:
        prompt = _ai_mode_concept_prompt(scene, updated, deps=deps)
        updated["sceneType"] = "concept"
        updated["intentSubtype"] = "concept"
        updated["visualForm"] = "concept_visual"
        updated["strategy"] = "generated_ai_image"
        updated["query"] = prompt
        updated["targetVisual"] = prompt
        updated["visualIntent"] = prompt
        updated["importMode"] = "image"
        updated["searchMode"] = "none"
        updated["motionTreatment"] = "gentle-push"
        updated["mustNotHaveElements"] = list(
            dict.fromkeys(list(updated.get("mustNotHaveElements") or []) + ["real website capture", "unrelated official homepage"])
        )
        updated["reason"] = "AI mode treats this as a controllable generated concept/screenshot beat, not a real product capture."
        updated.pop("officialProductRoot", None)
        return updated

    if product_root and needs_real_ui and scene_type not in {"cta", "proof"}:
        updated["sceneType"] = "product_demo"
        updated["intentSubtype"] = "product_demo"
        updated["visualForm"] = "product_ui"
        updated["strategy"] = "webpage_capture"
        updated["query"] = product_root
        updated["officialProductRoot"] = product_root
        updated["importMode"] = "image"
        updated["searchMode"] = "none"
        updated["motionTreatment"] = "screen-flow"
        updated["reason"] = "AI mode detected a named product UI scene and locked it to the official product URL first."
        return updated

    if scene_type == "cta":
        if product_root and explicit_cta:
            updated["strategy"] = "webpage_clip"
            updated["query"] = product_root
            updated["officialProductRoot"] = product_root
            updated["visualForm"] = "cta_page"
            updated["importMode"] = "clip"
            updated["searchMode"] = "none"
            updated["motionTreatment"] = "screen-flow"
            updated["reason"] = "AI mode keeps CTA as a real official site clip."
        else:
            prompt = _ai_mode_concept_prompt(scene, updated, deps=deps)
            updated["sceneType"] = "concept"
            updated["intentSubtype"] = "concept"
            updated["visualForm"] = "concept_visual"
            updated["strategy"] = "generated_ai_image"
            updated["query"] = prompt
            updated["targetVisual"] = prompt
            updated["visualIntent"] = prompt
            updated["importMode"] = "image"
            updated["searchMode"] = "none"
            updated["motionTreatment"] = "gentle-push"
            updated.pop("officialProductRoot", None)
            updated["reason"] = "Only explicit CTA beats stay as real webpage clips in AI mode."
        return updated

    if scene_type == "product_demo":
        if product_root and needs_real_ui:
            updated["strategy"] = "webpage_capture"
            updated["query"] = product_root
            updated["officialProductRoot"] = product_root
            updated["visualForm"] = "product_ui"
            updated["importMode"] = "image"
            updated["searchMode"] = "none"
            updated["motionTreatment"] = "screen-flow"
            updated["reason"] = "AI mode keeps product demos URL-first on the official product host."
        elif needs_real_ui:
            updated["strategy"] = "skip"
            updated["query"] = deps.product_demo_search_query(topic, scene, updated)
            updated["importMode"] = "image"
            updated["searchMode"] = "none"
            updated["motionTreatment"] = "static"
            updated["reason"] = "AI mode could not resolve an official host, so the product demo stays pending instead of using image-search fallback."
        else:
            prompt = _ai_mode_concept_prompt(scene, updated, deps=deps)
            updated["sceneType"] = "concept"
            updated["intentSubtype"] = "concept"
            updated["visualForm"] = "concept_visual"
            updated["strategy"] = "generated_ai_image"
            updated["query"] = prompt
            updated["targetVisual"] = prompt
            updated["visualIntent"] = prompt
            updated["importMode"] = "image"
            updated["searchMode"] = "none"
            updated["motionTreatment"] = "gentle-push"
            updated.pop("officialProductRoot", None)
            updated["reason"] = "Product-adjacent concept beat stays generated instead of forcing an unrelated website screen."
        return updated

    if scene_type == "proof":
        updated["visualForm"] = "scale_visual" if intent_subtype == "scale_visual_proof" else "page"
        if product_root and deps.scene_mentions_product(scene, product_root):
            updated["query"] = product_root if not deps.is_http_url(str(updated.get("query") or "")) else str(updated.get("query") or "")
            updated["officialProductRoot"] = product_root
            updated["strategy"] = "webpage_capture"
            updated["importMode"] = "image"
            updated["searchMode"] = "none"
            updated["motionTreatment"] = "static"
            updated["reason"] = "AI mode keeps proof scenes on real URL capture when a product page is resolvable."
        elif not deps.is_http_url(str(updated.get("query") or "")):
            updated["strategy"] = "gpt_search"
            updated["query"] = deps.tool_ready_query(scene, updated, strategy="gpt_search", topic=topic)
            updated["importMode"] = "image"
            updated["searchMode"] = "web-first"
            updated["motionTreatment"] = "static"
            updated["reason"] = "AI mode keeps proof scenes real and searchable instead of allowing synthetic proof."
        return updated

    if scene_type == "reaction" and not screen_punchline:
        updated["strategy"] = "gif_search"
        updated["importMode"] = "clip"
        updated["searchMode"] = "image-first"
        updated["motionTreatment"] = "graphic-motion"
        updated["query"] = deps.reaction_media_query(scene, updated, topic=topic)
        updated["reason"] = "AI mode keeps true animated reactions dynamic, but only for actual reaction beats."
        return updated

    prompt = _ai_mode_concept_prompt(scene, updated, deps=deps)
    updated["sceneType"] = "concept"
    updated["intentSubtype"] = "concept" if intent_subtype not in {"builder_workflow", "mechanism_explainer"} else intent_subtype
    updated["visualForm"] = "developer_workflow" if intent_subtype == "builder_workflow" else ("concept_visual" if visual_form not in {"developer_workflow", "screen_punchline"} else visual_form)
    updated["strategy"] = "generated_ai_image"
    updated["query"] = prompt
    updated["targetVisual"] = prompt
    updated["visualIntent"] = prompt
    updated["importMode"] = "image"
    updated["searchMode"] = "none"
    updated["motionTreatment"] = "gentle-push"
    updated.pop("officialProductRoot", None)
    updated["reason"] = "AI mode prefers precise generated visuals for concept beats."
    return updated
