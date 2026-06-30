from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

from .asset_search import AssetSearchError, search_asset_ideas
from .scene_intelligence import build_retrieval_attempts, rank_candidates_for_scene


@dataclass(frozen=True)
class ExecutionPlanDependencies:
    tool_ready_query: Callable[[dict[str, Any], dict[str, Any]], str]
    is_ai_mode: Callable[[str], bool]
    is_http_url: Callable[[str], bool]
    scene_product_root: Callable[[str, dict[str, Any], dict[str, Any]], str]
    should_try_ai_image: Callable[[dict[str, Any], dict[str, Any]], bool]
    product_demo_search_query: Callable[[str, dict[str, Any], dict[str, Any]], str]
    semantic_media_fallback_strategy: Callable[..., str]
    url_looks_like_site_root: Callable[[str], bool]
    sanitize_query_for_strategy: Callable[[str, str, dict[str, Any], str], str]
    web_asset_allowed_for_scene: Callable[..., bool]
    fast_mode_defaults_for_strategy: Callable[[str, dict[str, Any]], tuple[str, str, str]]


def normalize_execution_fallbacks(directive: dict[str, Any]) -> list[dict[str, Any]]:
    fallbacks: list[dict[str, Any]] = []
    strategy = str(directive.get("fallbackStrategy") or "").lower().strip()
    query = str(directive.get("fallbackQuery") or "").strip()
    if strategy and query:
        item: dict[str, Any] = {"strategy": strategy, "query": query}
        for key in ("officialCaptureFallback", "importMode", "searchMode"):
            if key in directive:
                item[key] = directive.get(key)
        fallbacks.append(item)
    return fallbacks


def build_execution_plan(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic: str,
    deps: ExecutionPlanDependencies,
) -> dict[str, Any]:
    primary_strategy = str(directive.get("strategy") or "").lower().strip()
    primary_query = deps.tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)
    scene_type = str(directive.get("sceneType") or "").lower()
    visual_form = str(directive.get("visualForm") or "").lower()
    composition_type = str(directive.get("compositionType") or "").lower()
    page_state = str(directive.get("pageState") or "").lower()
    scene_engine_mode = str(directive.get("sceneEngineMode") or "").lower()
    official_root = str(directive.get("officialProductRoot") or deps.scene_product_root(topic, scene, directive) or "").strip()
    fallbacks = normalize_execution_fallbacks(directive)
    allowed = [primary_strategy] if primary_strategy else []
    for item in fallbacks:
        strategy = str(item.get("strategy") or "").lower().strip()
        if strategy and strategy not in allowed:
            allowed.append(strategy)

    if scene_type in {"reaction"}:
        allowed = [item for item in allowed if item in {"gif_search", "pexels_video", "veo_clip"}] or ["gif_search"]
        if scene_engine_mode == "max" and primary_strategy == "veo_clip":
            primary_strategy = "veo_clip"
            primary_query = deps.tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)
        else:
            if "pexels_video" not in allowed:
                allowed.append("pexels_video")
            primary_strategy = "gif_search"
            primary_query = deps.tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)
        if not any(str(item.get("strategy") or "").lower().strip() == "pexels_video" for item in fallbacks):
            fallbacks.append(
                {
                    "strategy": "pexels_video",
                    "query": deps.tool_ready_query(scene, directive, strategy="pexels_video", topic=topic),
                    "importMode": "clip",
                    "searchMode": "video-first",
                }
            )
    elif scene_type in {"concept"} and visual_form in {"concept_visual", "scale_visual", "developer_workflow"}:
        if scene_engine_mode == "ai":
            allowed = ["generated_ai_image"]
            primary_strategy = "generated_ai_image"
            primary_query = deps.tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)
        else:
            allowed = [item for item in allowed if item in {"generated_ai_image", "veo_clip", "pexels_photo", "pexels_video", "brave_image_search", "serpapi_bing_images", "skip"}] or ["generated_ai_image"]
            if deps.should_try_ai_image(scene, directive) and "generated_ai_image" not in allowed:
                allowed.append("generated_ai_image")
    elif scene_type in {"product_demo"}:
        if deps.is_ai_mode(scene_engine_mode) and deps.is_http_url(official_root):
            allowed = ["webpage_capture"]
            fallbacks = []
            primary_strategy = "webpage_capture"
            primary_query = official_root
            directive["officialProductRoot"] = official_root
            directive["executionRewriteReason"] = (
                str(directive.get("executionRewriteReason") or "").strip()
                or "AI mode product demo uses only the resolved official homepage URL."
            )
            directive["executionToolFit"] = (
                str(directive.get("executionToolFit") or "").strip()
                or "webpage_capture is executed through ScreenshotAPI only; image-search fallbacks are disabled."
            )
        elif deps.is_ai_mode(scene_engine_mode):
            allowed = ["skip"]
            fallbacks = []
            primary_strategy = "skip"
            primary_query = deps.product_demo_search_query(topic, scene, directive)
            directive["executionRewriteReason"] = (
                str(directive.get("executionRewriteReason") or "").strip()
                or "AI mode product demo could not resolve an official homepage URL, so it remains pending instead of using search fallback."
            )
            directive["executionToolFit"] = (
                str(directive.get("executionToolFit") or "").strip()
                or "No official homepage URL was available for ScreenshotAPI capture."
            )
        else:
            allowed = [item for item in allowed if item in {"webpage_capture", "webpage_clip", "brave_image_search", "serpapi_bing_images", "gpt_search", "existing_asset"}] or ["webpage_clip", "webpage_capture"]
        if page_state in {"answer_result_page", "editor_workspace", "generation_progress", "dashboard_view"} and not deps.is_ai_mode(scene_engine_mode):
            allowed = list(dict.fromkeys([*allowed, "gpt_search", "brave_image_search", "serpapi_bing_images"]))
    elif scene_type in {"cta"}:
        allowed = [item for item in allowed if item in {"webpage_clip", "existing_asset"}] or ["webpage_clip"]
    elif scene_type in {"proof"}:
        allowed = [item for item in allowed if item in {"generated_data_visual", "webpage_capture", "webpage_clip", "brave_image_search", "serpapi_bing_images", "gpt_search", "skip"}] or [primary_strategy or "generated_data_visual"]

    if (
        composition_type in {"split_screen", "before_after"}
        and primary_strategy in {"webpage_capture", "webpage_clip"}
        and not (deps.is_ai_mode(scene_engine_mode) and scene_type == "product_demo")
    ):
        composite_allowed = [item for item in allowed if item in {"generated_ai_image", "brave_image_search", "serpapi_bing_images", "gpt_search"}]
        if composite_allowed:
            primary_strategy = composite_allowed[0]
        elif scene_type == "product_demo":
            primary_strategy = "gpt_search"
            allowed = list(dict.fromkeys([primary_strategy, *allowed]))
        else:
            primary_strategy = "generated_ai_image"
            allowed = list(dict.fromkeys([primary_strategy, *allowed]))
        directive["executionRewriteReason"] = (
            str(directive.get("executionRewriteReason") or "").strip()
            or "Execution plan changed from a single webpage to a composable visual because the contract asks for a split/before-after scene."
        )
        directive["executionToolFit"] = (
            str(directive.get("executionToolFit") or "").strip()
            or f"{primary_strategy} can represent the requested multi-part composition better than one webpage capture."
        )
        primary_query = deps.tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)

    if (
        page_state in {"answer_result_page", "editor_workspace", "generation_progress", "dashboard_view"}
        and primary_strategy in {"webpage_capture", "webpage_clip"}
        and deps.url_looks_like_site_root(primary_query)
        and not (deps.is_ai_mode(scene_engine_mode) and scene_type == "product_demo" and deps.is_http_url(official_root))
    ):
        state_allowed = [item for item in allowed if item in {"gpt_search", "brave_image_search", "serpapi_bing_images"}]
        if state_allowed:
            primary_strategy = state_allowed[0]
            directive["executionRewriteReason"] = (
                str(directive.get("executionRewriteReason") or "").strip()
                or "Execution plan rejected a generic homepage because the contract needs a specific product state."
            )
            directive["executionToolFit"] = (
                str(directive.get("executionToolFit") or "").strip()
                or f"{primary_strategy} can find a real screenshot/demo of the required page state."
            )
            primary_query = deps.tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)

    if allowed and primary_strategy not in allowed:
        primary_strategy = allowed[0]
        directive["executionRewriteReason"] = (
            str(directive.get("executionRewriteReason") or "").strip()
            or "Execution plan corrected the tool family to match the scene contract."
        )
        directive["executionToolFit"] = (
            str(directive.get("executionToolFit") or "").strip()
            or f"{primary_strategy} is the first allowed strategy for this scene type."
        )
        primary_query = deps.tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)

    if (
        page_state in {"answer_result_page", "editor_workspace", "generation_progress", "dashboard_view"}
        and primary_strategy in {"webpage_capture", "webpage_clip"}
        and deps.url_looks_like_site_root(primary_query)
        and not (deps.is_ai_mode(scene_engine_mode) and scene_type == "product_demo" and deps.is_http_url(official_root))
    ):
        state_allowed = [item for item in allowed if item in {"gpt_search", "brave_image_search", "serpapi_bing_images"}]
        if state_allowed:
            primary_strategy = state_allowed[0]
            directive["executionRewriteReason"] = (
                str(directive.get("executionRewriteReason") or "").strip()
                or "Execution plan searches for a real product state before falling back to the homepage."
            )
            directive["executionToolFit"] = (
                str(directive.get("executionToolFit") or "").strip()
                or f"{primary_strategy} can find a real screenshot/demo of the required page state."
            )
            primary_query = deps.tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)

    if primary_strategy in {"webpage_capture", "webpage_clip"} and not deps.is_http_url(primary_query):
        fallback_web = str(directive.get("officialProductRoot") or "").strip()
        can_use_fallback_web = (
            deps.is_http_url(fallback_web)
            and scene_type == "cta"
            and page_state in {"", "none", "homepage", "landing_page", "cta_page"}
        )
        if can_use_fallback_web:
            primary_query = fallback_web
        elif deps.is_ai_mode(scene_engine_mode) and scene_type == "product_demo":
            primary_strategy = "skip"
            primary_query = deps.product_demo_search_query(topic, scene, directive)
            allowed = ["skip"]
            fallbacks = []
            directive["executionRewriteReason"] = (
                str(directive.get("executionRewriteReason") or "").strip()
                or "AI mode product demo has no official homepage URL for ScreenshotAPI."
            )
            directive["executionToolFit"] = (
                str(directive.get("executionToolFit") or "").strip()
                or "Blocked non-URL webpage capture fallback."
            )
        else:
            if scene_type == "cta":
                directive["sceneType"] = "concept"
                scene_type = "concept"
            if page_state in {"answer_result_page", "editor_workspace", "generation_progress", "dashboard_view", "product_ui"}:
                preferred_non_web = "serpapi_bing_images"
            else:
                preferred_non_web = deps.semantic_media_fallback_strategy(scene, directive, topic=topic)
            non_web_allowed = [item for item in allowed if item not in {"webpage_capture", "webpage_clip"}]
            if preferred_non_web not in non_web_allowed:
                non_web_allowed.insert(0, preferred_non_web)
            primary_strategy = non_web_allowed[0]
            allowed = list(dict.fromkeys([primary_strategy, *non_web_allowed, *[item for item in allowed if item not in {"webpage_capture", "webpage_clip"}]]))
            primary_query = deps.tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)
            directive["executionRewriteReason"] = (
                str(directive.get("executionRewriteReason") or "").strip()
                or "Execution plan removed webpage tools because the scene does not have a real URL."
            )
            directive["executionToolFit"] = (
                str(directive.get("executionToolFit") or "").strip()
                or f"{primary_strategy} fits this scene better than a non-URL webpage tool."
            )

    normalized_fallbacks = [item for item in fallbacks if str(item.get("strategy") or "").lower().strip() in allowed]
    plan = {
        "primaryStrategy": primary_strategy,
        "primaryQuery": deps.sanitize_query_for_strategy(primary_strategy, primary_query, scene, topic),
        "fallbacks": normalized_fallbacks,
        "allowedStrategies": allowed,
    }
    directive["executionPlan"] = plan
    directive["resolvedStrategy"] = primary_strategy
    directive["strategy"] = primary_strategy
    directive["query"] = str(plan.get("primaryQuery") or directive.get("query") or "")
    return directive


def strategy_allowed_by_execution_plan(directive: dict[str, Any], strategy: str) -> bool:
    execution_plan = dict(directive.get("executionPlan") or {})
    allowed = [str(item).lower().strip() for item in list(execution_plan.get("allowedStrategies") or []) if str(item).strip()]
    if not allowed:
        return True
    return str(strategy or "").lower().strip() in allowed


def build_execution_retrieval_attempts(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic: str,
    default_provider: str,
    default_search_mode: str,
    deps: ExecutionPlanDependencies,
) -> list[dict[str, Any]]:
    execution_plan = dict(directive.get("executionPlan") or {})
    primary_strategy = str(execution_plan.get("primaryStrategy") or directive.get("strategy") or "").lower().strip()
    primary_query = str(execution_plan.get("primaryQuery") or directive.get("query") or "").strip()
    fallbacks = list(execution_plan.get("fallbacks") or [])
    allowed = {
        str(item).lower().strip()
        for item in list(execution_plan.get("allowedStrategies") or [])
        if str(item).strip()
    }

    attempts: list[dict[str, Any]] = []

    def add_attempt(strategy: str, query: str, extra: dict[str, Any] | None = None) -> None:
        extra = dict(extra or {})
        normalized_strategy = str(strategy or "").lower().strip()
        normalized_query = " ".join(str(query or "").split()).strip()
        if not normalized_strategy or not normalized_query:
            return
        if normalized_strategy in {"webpage_capture", "webpage_clip"} and not deps.is_http_url(normalized_query):
            return
        if normalized_strategy in {"webpage_capture", "webpage_clip"} and not deps.web_asset_allowed_for_scene(scene, directive, topic=topic):
            return
        if allowed and normalized_strategy not in allowed:
            return
        import_mode, _, _ = deps.fast_mode_defaults_for_strategy(normalized_strategy, directive)
        search_mode = "none" if normalized_strategy in {"generated_ai_image", "generated_data_visual", "veo_clip", "skip"} else ("web-first" if normalized_strategy in {"webpage_capture", "webpage_clip", "gpt_search"} else "image-first")
        attempt = {
            "strategy": normalized_strategy,
            "query": normalized_query,
            "importMode": str(extra.get("importMode") or import_mode),
            "searchMode": str(extra.get("searchMode") or search_mode),
            "requiredTerms": list(extra.get("requiredTerms") if "requiredTerms" in extra else (directive.get("requiredTerms") or [])),
            "excludedTerms": list(extra.get("excludedTerms") if "excludedTerms" in extra else (directive.get("excludedTerms") or [])),
        }
        for key in ("officialCaptureFallback",):
            if key in extra:
                attempt[key] = bool(extra.get(key))
        attempts.append(attempt)

    add_attempt(primary_strategy, primary_query)
    for item in fallbacks:
        add_attempt(str(item.get("strategy") or ""), str(item.get("query") or ""), extra=dict(item))

    generic_attempts = build_retrieval_attempts(
        scene,
        directive,
        topic=topic,
        default_provider=default_provider,
        default_search_mode=default_search_mode,
    )
    seen = {(str(item.get("strategy") or "").lower().strip(), str(item.get("query") or "").strip().lower()) for item in attempts}
    for attempt in generic_attempts:
        key = (str(attempt.get("strategy") or "").lower().strip(), str(attempt.get("query") or "").strip().lower())
        if key in seen:
            continue
        if key[0] in {"webpage_capture", "webpage_clip"} and not deps.is_http_url(str(attempt.get("query") or "")):
            continue
        if key[0] in {"webpage_capture", "webpage_clip"} and not deps.web_asset_allowed_for_scene(scene, directive, topic=topic):
            continue
        if allowed and key[0] not in allowed:
            continue
        attempts.append(attempt)
        seen.add(key)
    return attempts


def search_candidates_for_attempt(
    *,
    attempt: dict[str, Any],
    default_provider: str,
    default_search_mode: str,
) -> tuple[list[dict[str, Any]], str]:
    strategy = str(attempt.get("strategy") or "").strip()
    query = str(attempt.get("query") or "").strip()
    if strategy in {"generated_ai_image", "generated_data_visual", "generated_motion_card", "veo_clip", "skip"}:
        return [], ""
    if not query:
        return [], ""
    provider_attempts: list[str] = []
    override = {
        "brave_image_search": "brave_image_search",
        "serpapi_bing_images": "serpapi_bing_images",
        "gpt_search": "gpt_search",
        "doubao_search": "doubao_search",
        "pexels_photo": "pexels_photo",
        "pexels_video": "pexels_video",
    }.get(strategy, "")
    for provider_name in (override, default_provider, "brave_image_search", "gpt_search"):
        provider_name = str(provider_name or "").strip()
        if provider_name and provider_name not in provider_attempts:
            provider_attempts.append(provider_name)
    last_label = ""
    for provider_name in provider_attempts:
        try:
            search_payload = search_asset_ideas(
                query=query,
                provider=provider_name,
                count=8,
                search_mode=str(attempt.get("searchMode") or default_search_mode or "mixed"),
                required_terms=list(attempt.get("requiredTerms") or []),
                excluded_terms=list(attempt.get("excludedTerms") or []),
            )
            candidates = list((search_payload.get("payload") or {}).get("results") or [])
            last_label = f"{provider_name} returned {len(candidates)} candidates."
            if candidates:
                return candidates, last_label
        except AssetSearchError:
            continue
    return [], last_label


def fetch_candidates_for_attempt(
    *,
    attempt: dict[str, Any],
    directive: dict[str, Any],
    scene: dict[str, Any],
    scene_index: int,
    total_scenes: int,
    project_mode: str,
) -> list[dict[str, Any]]:
    candidates, _ = search_candidates_for_attempt(
        attempt=attempt,
        default_provider=str(attempt.get("provider") or "gpt_search"),
        default_search_mode=str(attempt.get("searchMode") or "image-first"),
    )
    if not candidates:
        return []
    ranked_candidates = rank_candidates_for_scene(
        scene,
        {**directive, **attempt},
        candidates,
        topic=str(attempt.get("topic") or ""),
        project_mode=project_mode,
        uploaded_assets=[],
    )
    ordered: list[dict[str, Any]] = []
    for candidate_attempt in ranked_candidates[:4] or [{"index": 0, "keep": True, "candidate": candidates[0]}]:
        candidate_index = int(candidate_attempt.get("index", 0))
        if not (0 <= candidate_index < len(candidates)):
            continue
        if not bool(candidate_attempt.get("keep", True)):
            continue
        ordered.append(candidates[candidate_index])
    return ordered
