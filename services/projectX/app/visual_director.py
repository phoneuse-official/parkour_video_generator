from __future__ import annotations

import json
import logging
import re
import threading
import time
import uuid
from urllib.parse import parse_qs, urlparse
from pathlib import Path
from typing import Any, Callable

from .asset_ingest import PageCaptureError, RemoteAssetError, import_url_asset
from .asset_search import AssetSearchError, search_asset_ideas
from .comfly_client import ComflyError, chat_completion, extract_text
from .config import (
    VISUAL_DIRECTOR_DIR,
)
from .generated_visuals import GeneratedVisualError, generate_ai_scene_image, generate_data_visual_image, generate_evidence_composite_image, generate_motion_concept_clip, generate_veo_scene_clip
from .pexels_client import PexelsError, download_pexels_asset, search_photos, search_videos
from .tenor_client import TenorError, download_tenor_asset, search_gifs
from .vectorengine_client import VectorEngineError, _encode_image_data_uri
from .vectorengine_client import chat_completion as ve_chat_completion
from .config import COMFLY_TEXT_MODELS, UPLOADS_DIR, VECTORENGINE_TEXT_MODEL, VECTORENGINE_TEXT_MODELS, VECTORENGINE_VISION_MODEL
from .media_plan import suggest_placement
from .product_resolver import PRODUCT_CATALOG, product_search_query, resolve_product_mention, resolve_product_root
from .scene_intelligence import apply_product_scene_adapter, _is_range_proof_scene, _prefers_generated_data_visual, _scene_prefers_compare_capture, build_retrieval_attempts, plan_sequence, policy_for_scene, rank_candidates_for_scene, sequence_priority, select_palette, filter_strategy_by_palette
from .page_capture import capture_page_screenshot


log = logging.getLogger("projectX.visual_director")
DIRECTOR_REASONING_MODEL = "gemini-3.1-pro-preview"


class VisualDirectorError(RuntimeError):
    pass


_IMAGE_DETAIL_PAGE_HOSTS = {
    "unsplash.com",
    "pexels.com",
    "pixabay.com",
    "freepik.com",
    "shutterstock.com",
    "istockphoto.com",
    "gettyimages.com",
    "alamy.com",
    "storyblocks.com",
    "motionarray.com",
    "iconscout.com",
    "photos-public-domain.com",
    "lightstock.com",
    "pakutaso.com",
}


KNOWN_BRANDS = {
    "adobe": "Adobe",
    "amazon": "Amazon",
    "anthropic": "Anthropic",
    "apple": "Apple",
    "chatgpt": "ChatGPT",
    "claude": "Claude",
    "cursor": "Cursor",
    "figma": "Figma",
    "gemini": "Gemini",
    "github": "GitHub",
    "google": "Google",
    "google docs": "Google Docs",
    "heygen": "HeyGen",
    "notebooklm": "NotebookLM",
    "intuit": "Intuit",
    "interviewcoder": "InterviewCoder",
    "levels.fyi": "Levels.fyi",
    "linkedin": "LinkedIn",
    "lovable": "Lovable",
    "meta": "Meta",
    "microsoft": "Microsoft",
    "midjourney": "Midjourney",
    "openai": "OpenAI",
    "oracle": "Oracle",
    "perplexity": "Perplexity",
    "runway": "Runway",
    "salesforce": "Salesforce",
    "sap": "SAP",
    "servicenow": "ServiceNow",
    "shopify": "Shopify",
    "suno": "Suno",
    "synthesia": "Synthesia",
    "twitter": "Twitter",
    "youtube": "YouTube",
}

for _product in PRODUCT_CATALOG:
    for _alias in list(_product.get("aliases") or []):
        KNOWN_BRANDS.setdefault(str(_alias).lower(), str(_product.get("name") or _alias))

VISUAL_INTENT_HINTS = {
    "pdf": ["pdf", "document", "paper", "file preview"],
    "document": ["document", "report", "paper", "screenshot"],
    "slides": ["slides", "presentation", "deck"],
    "website": ["website", "homepage", "landing page", "product page"],
    "dashboard": ["dashboard", "ui", "interface", "app screen"],
    "chart": ["chart", "graph", "analytics"],
    "code": ["code editor", "terminal", "developer screen"],
    "video": ["video player", "timeline", "clip preview"],
    "podcast": ["podcast player", "audio waveform", "conversation card"],
}

_NON_ENTITY_TERMS = {
    "link",
    "comment",
    "comment link",
    "plain english",
    "official company pages",
    "official page",
    "official pages",
    "data explorer",
}


def _matched_brand_terms(*parts: str) -> list[str]:
    blob = " ".join(str(part or "") for part in parts).lower()
    matched: list[str] = []
    for key, label in KNOWN_BRANDS.items():
        normalized_key = str(key or "").lower().strip()
        if not normalized_key:
            continue
        if any(ch in normalized_key for ch in ".:/"):
            start = blob.find(normalized_key)
            hit = start >= 0
        else:
            match = re.search(rf"\b{re.escape(normalized_key)}\b", blob)
            start = match.start() if match else -1
            hit = bool(match)
        if hit and not re.search(
            r"\b(don['’]?t|dont|do\s+not|never|not|no)\s+"
            r"(?:say|use|using|choose|pick|show|recommend|mention|open|capture)?\s*$",
            blob[max(0, start - 36) : start],
        ):
            matched.append(label)
    return list(dict.fromkeys(matched))


def _clean_entity_term(value: str) -> str:
    text = " ".join(str(value or "").split()).strip(" ,.:;!?-")
    if not text:
        return ""
    lowered = text.lower()
    if lowered in _NON_ENTITY_TERMS:
        return ""
    if re.search(r"[<>/=]", text):
        return ""
    if len(text) > 48:
        return ""
    if len(text.split()) > 3 and "." not in text:
        return ""
    if not re.search(r"[a-z0-9]", lowered):
        return ""
    return text


def _clean_product_candidate_term(value: str) -> str:
    text = _clean_entity_term(value)
    if not text:
        return ""
    filler_suffixes = {
        "instead",
        "official",
        "website",
        "homepage",
        "home",
        "page",
        "product",
        "interface",
        "screenshot",
        "demo",
        "today",
        "now",
    }
    parts = text.split()
    while len(parts) > 1 and parts[-1].lower().strip(" ,.:;!?-") in filler_suffixes:
        parts.pop()
    return _clean_entity_term(" ".join(parts))


def _ve_extract_text(payload: dict[str, Any]) -> str:
    choices = payload.get("choices") or []
    if not choices:
        return ""
    message = choices[0].get("message") or {}
    return str(message.get("content") or "").strip()


def _run_with_deadline(fn: Callable[[], Any], *, deadline_seconds: float) -> Any:
    result: dict[str, Any] = {}
    error: dict[str, BaseException] = {}

    def _runner() -> None:
        try:
            result["value"] = fn()
        except BaseException as exc:  # pragma: no cover - worker exception forwarding
            error["exc"] = exc

    worker = threading.Thread(target=_runner, daemon=True)
    worker.start()
    worker.join(max(0.1, float(deadline_seconds or 0)))
    if worker.is_alive():
        raise TimeoutError(f"Director reasoning exceeded {deadline_seconds:.1f}s deadline.")
    if "exc" in error:
        raise error["exc"]
    return result.get("value")


def _sub2api_is_disabled() -> bool:
    return True


def _disable_sub2api_temporarily(reason: str, *, seconds: float = 180.0) -> None:
    return None


def _is_sub2api_capacity_error(exc: BaseException) -> bool:
    text = str(exc).lower()
    return any(
        token in text
        for token in (
            "no available gemini accounts",
            "sub2api http 503",
            "resource_exhausted",
            "quota",
            "rate limit",
        )
    )


def _looks_like_comfly_unavailable(exc: BaseException) -> bool:
    text = str(exc or "").lower()
    return any(
        token in text
        for token in (
            "timed out",
            "timeout",
            "request failed",
            "connection reset",
            "connection aborted",
            "temporarily",
            "http 500",
            "http 502",
            "http 503",
            "http 504",
        )
    )


def _director_reasoning_json(
    *,
    messages: list[dict[str, str]],
    temperature: float,
    request_timeout: int,
    deadline_seconds: float,
    retries: int = 1,
    model: str = DIRECTOR_REASONING_MODEL,
    log_label: str = "director_reasoning",
) -> dict[str, Any]:
    last_exc: BaseException | None = None
    comfly_unavailable = False
    comfly_chain: list[str] = []
    for candidate_model in [model] + list(COMFLY_TEXT_MODELS or ()):
        cleaned = str(candidate_model or "").strip()
        if cleaned and cleaned not in comfly_chain:
            comfly_chain.append(cleaned)
    for candidate_model in comfly_chain:
        for attempt_index in range(max(1, retries + 1)):
            try:
                payload = _run_with_deadline(
                    lambda: chat_completion(
                        model=candidate_model,
                        messages=messages,
                        temperature=temperature,
                        timeout=request_timeout,
                    ),
                    deadline_seconds=deadline_seconds,
                )
                return json.loads(_extract_json_object(extract_text(payload)))
            except (TimeoutError, ComflyError, json.JSONDecodeError, ValueError, TypeError) as exc:
                last_exc = exc
                log.warning(
                    "%s comfly model %s attempt %d/%d failed: %s",
                    log_label,
                    candidate_model,
                    attempt_index + 1,
                    max(1, retries + 1),
                    exc,
                )
                if _looks_like_comfly_unavailable(exc):
                    comfly_unavailable = True
                    break
        if comfly_unavailable:
            break
    vector_chain: list[str] = []
    for candidate_model in list(VECTORENGINE_TEXT_MODELS or ()) + [VECTORENGINE_TEXT_MODEL, model]:
        cleaned = str(candidate_model or "").strip()
        if cleaned and cleaned not in vector_chain:
            vector_chain.append(cleaned)
    if comfly_unavailable or last_exc:
        for vector_model in vector_chain:
            try:
                payload = _run_with_deadline(
                    lambda: ve_chat_completion(
                        model=vector_model,
                        messages=messages,
                        temperature=temperature,
                        timeout=request_timeout,
                    ),
                    deadline_seconds=deadline_seconds,
                )
                return json.loads(_extract_json_object(extract_text(payload)))
            except (TimeoutError, VectorEngineError, json.JSONDecodeError, ValueError, TypeError) as exc:
                last_exc = exc
                log.warning("%s vectorengine model %s failed: %s", log_label, vector_model, exc)
    raise VisualDirectorError(str(last_exc or "Director reasoning failed."))


def _execution_json(
    *,
    messages: list[dict[str, str]],
    timeout: int = 20,
    deadline_seconds: float = 24,
    retries: int = 0,
    log_label: str = "execution_reasoning",
) -> dict[str, Any]:
    last_exc: BaseException | None = None
    comfly_unavailable = False
    comfly_chain: list[str] = []
    for candidate_model in [DIRECTOR_REASONING_MODEL] + list(COMFLY_TEXT_MODELS or ()):
        cleaned = str(candidate_model or "").strip()
        if cleaned and cleaned not in comfly_chain:
            comfly_chain.append(cleaned)
    for candidate_model in comfly_chain:
        for attempt_index in range(max(1, retries + 1)):
            try:
                payload = _run_with_deadline(
                    lambda: chat_completion(
                        model=candidate_model,
                        messages=messages,
                        temperature=0,
                        timeout=timeout,
                    ),
                    deadline_seconds=deadline_seconds,
                )
                return json.loads(_extract_json_object(extract_text(payload)))
            except (TimeoutError, ComflyError, json.JSONDecodeError, ValueError, TypeError) as exc:
                last_exc = exc
                log.warning(
                    "%s comfly model %s attempt %d/%d failed: %s",
                    log_label,
                    candidate_model,
                    attempt_index + 1,
                    max(1, retries + 1),
                    exc,
                )
                if _looks_like_comfly_unavailable(exc):
                    comfly_unavailable = True
                    break
        if comfly_unavailable:
            break
    vector_chain: list[str] = []
    for candidate_model in list(VECTORENGINE_TEXT_MODELS or ()) + [VECTORENGINE_TEXT_MODEL, DIRECTOR_REASONING_MODEL]:
        cleaned = str(candidate_model or "").strip()
        if cleaned and cleaned not in vector_chain:
            vector_chain.append(cleaned)
    if comfly_unavailable or last_exc:
        for vector_model in vector_chain:
            try:
                payload = _run_with_deadline(
                    lambda: ve_chat_completion(
                        model=vector_model,
                        messages=messages,
                        temperature=0,
                        timeout=timeout,
                    ),
                    deadline_seconds=deadline_seconds,
                )
                return json.loads(_extract_json_object(extract_text(payload)))
            except (TimeoutError, VectorEngineError, json.JSONDecodeError, ValueError, TypeError) as exc:
                last_exc = exc
                log.warning("%s vectorengine model %s failed: %s", log_label, vector_model, exc)
    raise VisualDirectorError(str(last_exc or "Execution reasoning failed."))


def _extract_sub2api_text(payload: dict[str, Any]) -> str:
    candidates = payload.get("candidates") or []
    if not candidates:
        return ""
    content = (candidates[0] or {}).get("content") or {}
    for part in list(content.get("parts") or []):
        text = str((part or {}).get("text") or "").strip()
        if text:
            return text
    return ""


def _messages_to_sub2api_contents(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    parts: list[dict[str, str]] = []
    for message in messages:
        role = str(message.get("role") or "user").upper()
        content = message.get("content")
        if isinstance(content, list):
            text_chunks: list[str] = []
            for item in content:
                if isinstance(item, dict) and item.get("type") == "text":
                    text_chunks.append(str(item.get("text") or ""))
            text = "\n".join(chunk for chunk in text_chunks if chunk).strip()
        else:
            text = str(content or "").strip()
        if text:
            parts.append({"text": f"[{role}]\n{text}"})
    return [{"role": "user", "parts": parts or [{"text": ""}]}]


def _sub2api_chat_completion(
    *,
    model: str,
    messages: list[dict[str, Any]],
    temperature: float,
    timeout: float,
) -> dict[str, Any]:
    raise VectorEngineError("Sub2API/local Gemini path is temporarily disabled.")


def _quoted_terms(*parts: str) -> list[str]:
    blob = " ".join(str(part or "") for part in parts)
    matches = re.findall(r'"([^"]{3,80})"|\'([^\']{3,80})\'', blob)
    values = []
    for left, right in matches:
        text = _clean_entity_term(left or right or "")
        if text:
            values.append(text)
    return list(dict.fromkeys(values))


def _is_hook_zone(scene_index: int) -> bool:
    return scene_index <= 1


def _is_high_value_scene_type(scene_type: str) -> bool:
    return str(scene_type or "").lower() in {"proof", "brand_compare", "cta", "product_demo"}


def _is_high_value_scene(scene: dict[str, Any], directive: dict[str, Any], scene_index: int) -> bool:
    scene_type = str(directive.get("sceneType") or "").lower()
    if scene_type in {"proof", "brand_compare", "brand_focus", "product_demo", "cta"}:
        return True
    if _is_hook_zone(scene_index):
        return True
    blob = " ".join(
        [
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
            str(directive.get("sceneMeaning") or ""),
            str(directive.get("visualIntent") or ""),
        ]
    ).lower()
    return _is_product_bridge_scene_blob(blob)


def _scene_mentions_product(scene: dict[str, Any], product_root: str) -> bool:
    product_root = str(product_root or "").strip()
    if not product_root:
        return False
    blob = " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
        )
    ).lower()
    host = urlparse(product_root).netloc.lower()
    host_tokens = {
        token
        for token in re.split(r"[^a-z0-9]+", host)
        if len(token) >= 3 and token not in {"www", "com", "net", "org", "app", "ai"}
    }
    return bool(host and host in blob) or any(token in blob for token in host_tokens)


def _looks_like_image_detail_page(value: str) -> bool:
    blob = str(value or "").lower()
    host = _source_host(blob)
    if host in _IMAGE_DETAIL_PAGE_HOSTS:
        return True
    return any(
        token in blob
        for token in (
            "stock photo",
            "free stock photo",
            "free stock image",
            "about this photo",
            "image size",
            "published date",
            "copy title and url",
            "photo from",
            "moment of surprise",
        )
    )


def _url_looks_like_site_root(url: str) -> bool:
    try:
        parsed = urlparse(str(url or ""))
    except Exception:
        return False
    path = (parsed.path or "").strip("/")
    return bool(parsed.netloc) and path in {"", "app", "home"}


def _scene_blob_for_intent(value: dict[str, Any]) -> str:
    return " ".join(
        str(item or "")
        for item in (
            value.get("line"),
            value.get("visual"),
            value.get("purpose"),
            value.get("sceneMeaning"),
            value.get("visualIntent"),
            value.get("query"),
            value.get("acceptance"),
        )
    ).lower()


def _is_explicit_cta_scene_blob(scene_blob: str) -> bool:
    blob = str(scene_blob or "").lower()
    return bool(
        re.search(
            r"\b("
            r"comment(?:\s+\w+){0,4}\s+link|"
            r"link\s+in\s+(?:bio|comments?)|"
            r"cta|"
            r"sign\s*up|signup|"
            r"start\s+free|"
            r"try\s+(?:it|this|now)|"
            r"check\s+it\s+out|"
            r"visit|go\s+to|"
            r"send\s+you\s+the\s+link|"
            r"i'?ll\s+send\s+you\s+the\s+link|"
            r"here'?s\s+the\s+site"
            r")\b",
            blob,
        )
    )


def _is_mechanism_explainer_scene_blob(scene_blob: str) -> bool:
    blob = str(scene_blob or "").lower()
    return any(
        token in blob
        for token in (
            "what word comes next",
            "next word",
            "predict the next",
            "predicts the next",
            "predicting the next",
            "next token",
            "token prediction",
            "autocomplete",
            "auto complete",
            "completing one word",
            "reads your prompt and asks",
            "finishes your sentence",
        )
    )


def _is_product_bridge_scene_blob(scene_blob: str) -> bool:
    blob = str(scene_blob or "").lower()
    return any(
        token in blob
        for token in (
            "building entire products",
            "build entire products",
            "building products on top of it",
            "products on top of it",
            "developers are building",
            "developer screen",
            "code editor",
            "api calls",
            "terminal",
            "workflow",
            "product bridge",
            "builder",
        )
    ) and not _is_explicit_cta_scene_blob(blob)


def _scene_needs_real_product_ui(scene_blob: str) -> bool:
    blob = str(scene_blob or "").lower()
    return any(
        token in blob
        for token in (
            "real product",
            "real website",
            "real interface",
            "real dashboard",
            "real thing",
            "homepage",
            "landing page",
            "site on screen",
            "dashboard",
            "interface",
            "product page",
            "website",
            "open the site",
            "show the website",
            "show the product",
            "product demo",
            "walkthrough",
            "click through",
            "type into",
            "enter prompt",
            "screen recording",
            "on your screen",
            "right on your screen",
            "overlay",
            "translucent overlay",
            "video call window",
            "highlighting a block of code",
            "highlighting code",
            "reads the problem",
            "tells you what to say",
            "text-box",
            "textbox",
            "generating a text-box",
            "copilot",
        )
    )


def _page_state_from_scene_blob(scene_blob: str, scene_type: str) -> str:
    blob = str(scene_blob or "").lower()
    if any(token in blob for token in ("citation", "citations", "cites", "sources", "footnote", "live web", "answer with")):
        return "answer_result_page"
    if any(token in blob for token in ("editor", "workspace", "canvas", "slides", "presentation", "document", "code editor")):
        return "editor_workspace"
    if any(token in blob for token in ("generating", "generation", "progress", "timeline", "video player", "music", "song")):
        return "generation_progress"
    if any(token in blob for token in ("dashboard", "analytics", "table", "settings", "calculator")):
        return "dashboard_view"
    if str(scene_type or "").lower() == "cta" or _is_explicit_cta_scene_blob(blob):
        return "homepage_brand"
    if _scene_needs_real_product_ui(blob):
        return "product_ui"
    return "none"


def _composition_type_from_scene_blob(scene_blob: str) -> str:
    blob = str(scene_blob or "").lower()
    if any(token in blob for token in ("split screen", "split-screen", "side by side", "left and right", "two products", "both tools")):
        return "split_screen"
    if any(token in blob for token in ("before and after", "before/after", "before-after")):
        return "before_after"
    return "single"


def _evidence_type_from_scene_blob(scene_blob: str, page_state: str) -> str:
    blob = str(scene_blob or "").lower()
    if page_state == "answer_result_page":
        return "real_ui_with_citations"
    if page_state in {"editor_workspace", "generation_progress", "dashboard_view", "product_ui", "homepage_brand"}:
        return "real_product_ui"
    if any(token in blob for token in ("proof", "evidence", "claim", "ranking", "report", "study", "sources")):
        return "external_proof"
    return "semantic_visual"


def _intent_subtype_from_scene_blob(scene_blob: str, scene_type: str) -> str:
    blob = str(scene_blob or "").lower()
    normalized_type = str(scene_type or "").lower()
    if _is_explicit_cta_scene_blob(blob):
        return "cta"
    if _is_mechanism_explainer_scene_blob(blob):
        return "mechanism_explainer"
    if _is_product_bridge_scene_blob(blob):
        return "builder_workflow"
    if normalized_type == "proof":
        if any(token in blob for token in ("175 billion", "billion parameters", "parameters", "entire internet", "data streams", "massive scale", "network", "nodes")):
            return "scale_visual_proof"
        return "page_evidence"
    if normalized_type == "product_demo":
        return "product_demo"
    if normalized_type == "reaction":
        return "reaction"
    return "concept"


def _intent_structure_for_scene(scene: dict[str, Any], directive: dict[str, Any]) -> dict[str, Any]:
    scene_blob = _scene_blob_for_intent(
        {
            "line": scene.get("line"),
            "visual": scene.get("visual"),
            "purpose": scene.get("purpose"),
            "sceneMeaning": directive.get("sceneMeaning"),
            "visualIntent": directive.get("visualIntent"),
            "query": directive.get("query"),
            "acceptance": directive.get("acceptance"),
        }
    )
    scene_type = str(directive.get("sceneType") or "").lower()
    subtype = _intent_subtype_from_scene_blob(scene_blob, scene_type)
    target_visual = str(directive.get("visualIntent") or scene.get("visual") or scene.get("line") or "").strip()
    must_have: list[str] = []
    must_not: list[str] = []
    visual_form = "image"
    if subtype == "mechanism_explainer":
        must_have = ["text generation", "typing", "word prediction"]
        must_not = ["product homepage", "pricing", "landing page"]
        visual_form = "concept_visual"
    elif subtype == "builder_workflow":
        must_have = ["developer", "code editor", "workflow"]
        must_not = ["marketing landing page", "pricing page", "homepage hero"]
        visual_form = "developer_workflow"
    elif subtype == "scale_visual_proof":
        must_have = ["massive scale", "network", "data", "servers"]
        must_not = ["generic webpage", "landing page", "pricing page"]
        visual_form = "scale_visual"
    elif subtype == "page_evidence":
        must_have = ["real page", "evidence", "screenshot"]
        visual_form = "page"
    elif subtype == "product_demo":
        must_have = ["real product ui"]
        must_not = ["generic office stock", "marketing unrelated page"]
        visual_form = "product_ui"
    elif subtype == "cta":
        must_have = ["official product site"]
        visual_form = "cta_page"
    elif subtype == "reaction":
        must_have = ["emotion", "reaction"]
        visual_form = "reaction"
    return {
        "intentSubtype": subtype,
        "targetVisual": target_visual,
        "mustHaveElements": must_have,
        "mustNotHaveElements": must_not,
        "visualForm": visual_form,
    }


def _derive_fast_scene_contract(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic_product_root: str,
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
    explicit_cta = _is_explicit_cta_scene_blob(scene_blob)
    mechanism_explainer = _is_mechanism_explainer_scene_blob(scene_blob)
    product_bridge = _is_product_bridge_scene_blob(scene_blob)
    needs_real_product_ui = _scene_needs_real_product_ui(scene_blob)

    if scene_type in {"brand_focus", "brand_compare"}:
        scene_type = "proof" if _scene_requires_real_evidence(scene, current) else "concept"

    if not subtype:
        subtype = _intent_subtype_from_scene_blob(scene_blob, scene_type)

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
    elif product_bridge and not _scene_mentions_product(current, topic_product_root):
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
    elif scene_type == "proof" and not _scene_requires_real_evidence(scene, current):
        scene_type = "concept"
        if subtype == "scale_visual_proof":
            subtype = "concept"
        visual_form = "concept_visual"

    current["sceneType"] = scene_type
    current["intentSubtype"] = subtype
    current["visualForm"] = visual_form
    page_state = str(current.get("pageState") or "").strip() or _page_state_from_scene_blob(scene_blob, scene_type)
    composition_type = str(current.get("compositionType") or "").strip() or _composition_type_from_scene_blob(scene_blob)
    evidence_type = str(current.get("evidenceType") or "").strip() or _evidence_type_from_scene_blob(scene_blob, page_state)
    current["pageState"] = page_state
    current["compositionType"] = composition_type
    current["evidenceType"] = evidence_type

    scene_product_root = _scene_product_root("", scene, current) or topic_product_root
    if scene_type in {"cta", "product_demo"} and scene_product_root:
        current["officialProductRoot"] = scene_product_root
    else:
        current.pop("officialProductRoot", None)

    defaults = _intent_structure_for_scene(scene, current)
    current.setdefault("targetVisual", str(defaults.get("targetVisual") or ""))
    if not list(current.get("mustHaveElements") or []):
        current["mustHaveElements"] = list(defaults.get("mustHaveElements") or [])
    if not list(current.get("mustNotHaveElements") or []):
        current["mustNotHaveElements"] = list(defaults.get("mustNotHaveElements") or [])
    if not str(current.get("visualForm") or "").strip():
        current["visualForm"] = str(defaults.get("visualForm") or "concept_visual")
    return current


def _enforce_strategy_fit(scene: dict[str, Any], directive: dict[str, Any]) -> dict[str, Any]:
    # Keep this hook as a soft future extension point, but do not let it
    # override the director's chosen strategy. The 80-point baseline was more
    # stable when execution could refine queries without silently re-routing
    # the entire scene into another tool family.
    return directive


def _normalize_skip_contract(directive: dict[str, Any]) -> dict[str, Any]:
    strategy = str(directive.get("strategy") or "").lower()
    should_overlay = bool(directive.get("shouldOverlay", True))
    if strategy == "skip":
        directive["shouldOverlay"] = False
        directive["importMode"] = "image"
        directive["motionTreatment"] = "static"
        directive["searchMode"] = "none"
        directive.setdefault("placement", "top-card")
        return directive
    if not should_overlay:
        directive["strategy"] = "skip"
        directive["importMode"] = "image"
        directive["motionTreatment"] = "static"
        directive["searchMode"] = "none"
        directive.setdefault("placement", "top-card")
    return directive


def _scene_requires_real_evidence(scene: dict[str, Any], directive: dict[str, Any]) -> bool:
    scene_type = str(directive.get("sceneType") or "").lower()
    blob = " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            directive.get("query"),
            directive.get("acceptance"),
            directive.get("visualIntent"),
            directive.get("sceneMeaning"),
        )
    ).lower()
    if scene_type == "cta":
        return True
    if scene_type == "product_demo":
        return _scene_needs_real_product_ui(blob) or _scene_mentions_product(scene, str(directive.get("officialProductRoot") or ""))
    required_terms = [str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip()]
    has_precise_number = bool(re.search(r"\$\s?\d|\b\d+(?:k|m|%)\b", blob))
    references_real_ui = any(token in blob for token in ("website", "dashboard", "interface", "homepage", "landing page", "job board", "screenshot"))
    if scene_type == "proof":
        return has_precise_number or references_real_ui or bool(required_terms)
    if scene_type in {"brand_compare", "brand_focus"}:
        return has_precise_number or references_real_ui or len(required_terms) >= 2
    return False


def _is_direct_image_url(value: str) -> bool:
    url = str(value or "").lower()
    if re.search(r"\.(?:png|jpe?g|webp|gif)(?:\?|$)", url):
        return True
    if any(host in url for host in ("images.unsplash.com", "plus.unsplash.com", "images.pexels.com", "media.giphy.com")):
        return True
    if re.search(r"[?&](?:fm|format)=jpe?g\b|[?&](?:fm|format)=png\b|[?&](?:fm|format)=webp\b", url):
        return True
    return False


def _is_http_url(value: str) -> bool:
    return str(value or "").strip().startswith(("http://", "https://"))


def _scene_product_match(topic: str, scene: dict[str, Any], directive: dict[str, Any]) -> dict[str, Any] | None:
    required_terms = " ".join(str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip())
    return resolve_product_mention(
        required_terms,
        scene.get("line"),
        scene.get("visual"),
        scene.get("purpose"),
        directive.get("line"),
        directive.get("visual"),
        directive.get("purpose"),
        directive.get("query"),
        directive.get("sceneMeaning"),
        directive.get("visualIntent"),
        directive.get("targetVisual"),
        topic,
    )


_ORDINAL_WORDS = {
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "first",
    "second",
    "third",
    "fourth",
    "fifth",
    "sixth",
    "seventh",
    "eighth",
    "ninth",
    "tenth",
}


def _scene_intent_dict(scene: dict[str, Any]) -> dict[str, Any]:
    raw = scene.get("sceneIntent") if isinstance(scene, dict) else {}
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        return {"intent": raw.strip()}
    return {}


def _scene_product_root(topic: str, scene: dict[str, Any], directive: dict[str, Any]) -> str:
    explicit_root = str(directive.get("officialProductRoot") or "").strip()
    if _is_http_url(explicit_root):
        return explicit_root
    for source in (directive, _scene_intent_dict(scene)):
        for key in ("url", "officialUrl", "productUrl", "sourceUrl"):
            value = str(source.get(key) or "").strip() if isinstance(source, dict) else ""
            if _is_http_url(value):
                return value
    return resolve_product_root(
        " ".join(str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip()),
        scene.get("line"),
        scene.get("visual"),
        scene.get("purpose"),
        directive.get("line"),
        directive.get("visual"),
        directive.get("purpose"),
        directive.get("query"),
        directive.get("sceneMeaning"),
        directive.get("visualIntent"),
        directive.get("targetVisual"),
        topic,
    )


_OFFICIAL_ROOT_SEARCH_CACHE: dict[str, str] = {}


def _candidate_product_name_for_official_search(topic: str, scene: dict[str, Any], directive: dict[str, Any]) -> str:
    generic_terms = {
        "ai",
        "free ai",
        "free tools",
        "tool",
        "tools",
        "website",
        "websites",
        "app",
        "apps",
        "chatbot",
        "dashboard",
        "interface",
        "screenshot",
        "screen recording",
        "future",
        "peter",
        "stewie",
        "use",
        "try",
        "stop",
        "wait",
        "what",
        "why",
        "how",
        "screen",
        "recording",
        *_ORDINAL_WORDS,
    }
    product_match = _scene_product_match("", scene, directive)
    if product_match:
        name = _clean_product_candidate_term(str(product_match.get("searchName") or product_match.get("name") or ""))
        if name:
            return name
    for term in list(directive.get("requiredTerms") or []):
        cleaned = _clean_product_candidate_term(term)
        if cleaned and cleaned.lower() not in generic_terms:
            return cleaned
    text = " ".join(
        str(value or "")
        for value in (
            *list((_scene_intent_dict(scene).get("entities") or [])),
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            directive.get("targetVisual"),
            directive.get("visualIntent"),
            directive.get("query"),
            topic,
        )
    )
    skip_singletons = {
        "A",
        "AI",
        "And",
        "Can",
        "Did",
        "Exactly",
        "Here",
        "People",
        "So",
        "The",
        "What",
        "Why",
        "Welcome",
        "One",
        "Two",
        "Three",
        "Four",
        "Five",
        "Six",
        "Seven",
        "Eight",
        "Nine",
        "Ten",
        "First",
        "Second",
        "Third",
        "Fourth",
        "Fifth",
        "Use",
        "Try",
        "Stop",
        "Wait",
        "Screen",
        "Recording",
    }
    action_match = re.search(
        r"\b(?i:use|try|open|show|visit|go\s+to|check\s+out)\s+([A-Za-z][A-Za-z0-9.-]{2,}(?:\s+(?:AI|[A-Z][A-Za-z0-9.-]{2,})){0,2})\b",
        text,
    )
    if action_match:
        name = _clean_product_candidate_term(str(action_match.group(1) or ""))
        if name and name.lower() not in generic_terms:
            return name
    subject_match = re.search(
        r"\b([A-Z][A-Za-z0-9.-]{2,}(?:\s+(?:AI|[A-Z][A-Za-z0-9.-]{2,})){0,2})\s+(?:has|is|gives|lets|runs|replaces|costs|generates|creates)\b",
        text,
    )
    if subject_match:
        name = _clean_product_candidate_term(str(subject_match.group(1) or ""))
        if name and name not in skip_singletons and name.lower() not in generic_terms:
            return name
    suffix_match = re.search(r"\b([A-Z][A-Za-z0-9.-]{2,})\s+(AI|App|Studio|Labs)\b", text)
    if suffix_match:
        name = _clean_product_candidate_term(f"{suffix_match.group(1)} {suffix_match.group(2)}")
        if name and name.lower() not in generic_terms:
            return name
    for match in re.finditer(r"\b([A-Z][A-Za-z0-9.-]{2,})\b", text):
        name = str(match.group(1) or "").strip()
        if name in skip_singletons:
            continue
        cleaned = _clean_product_candidate_term(name)
        if cleaned and cleaned.lower() not in generic_terms:
            return cleaned
    return ""


def _product_key_for_host_match(product_name: str) -> str:
    key = str(product_name or "").lower()
    key = re.sub(r"\b(ai|app|studio|labs|official|website)\b", " ", key)
    key = key.replace(" dot ", ".")
    key = re.sub(r"[^a-z0-9]+", "", key)
    return key


def _product_name_tokens(product_name: str) -> list[str]:
    return [
        token
        for token in re.split(r"[^a-z0-9]+", str(product_name or "").lower())
        if len(token) >= 3 and token not in {"the", "official", "website", "site", "app", "tool", "tools", "free"}
    ]


def _looks_like_docs_or_support_url(value: str) -> bool:
    try:
        parsed = urlparse(str(value or ""))
    except Exception:
        return False
    host = (parsed.netloc or "").lower()
    if host.startswith("www."):
        host = host[4:]
    blocked_host_prefixes = ("docs.", "doc.", "developer.", "developers.", "learn.", "help.", "support.")
    if host.startswith(blocked_host_prefixes):
        return True
    path_parts = [part.lower() for part in (parsed.path or "").split("/") if part]
    blocked_path_terms = {
        "docs",
        "doc",
        "documentation",
        "api",
        "apis",
        "reference",
        "developer",
        "developers",
        "learn",
        "quickstart",
        "guide",
        "guides",
        "manual",
        "help",
        "support",
        "blog",
        "articles",
        "article",
        "community",
        "forum",
        "changelog",
        "release-notes",
        "tutorial",
        "tutorials",
    }
    return any(part in blocked_path_terms or "quickstart" in part or part.endswith("-guide") for part in path_parts)


def _normalize_official_homepage_url(value: str, product_name: str = "") -> str:
    if not _is_http_url(value):
        return ""
    if _looks_like_docs_or_support_url(value):
        return ""
    parsed = urlparse(str(value or "").strip())
    host = parsed.netloc
    if not host:
        return ""
    path = (parsed.path or "").rstrip("/")
    path_parts = [part for part in path.split("/") if part]
    host_key = re.sub(r"[^a-z0-9]+", "", host.lower())
    product_tokens = _product_name_tokens(product_name)
    product_key = _product_key_for_host_match(product_name)
    host_matches_product = bool(
        product_name
        and (
            (product_key and product_key in host_key)
            or any(token in host_key for token in product_tokens)
        )
    )
    non_homepage_terms = {
        "pricing",
        "enterprise",
        "use-cases",
        "use-case",
        "lp",
        "resource-library",
        "videos",
        "video",
        "customers",
        "customer-stories",
        "case-studies",
        "solutions",
    }
    if path_parts and any(part.lower() in non_homepage_terms for part in path_parts):
        path = "" if host_matches_product else path
        path_parts = [part for part in path.split("/") if part]
    if path_parts and host_matches_product:
        path_key = re.sub(r"[^a-z0-9]+", "", path.lower())
        path_mentions_product = bool(
            any(token in path_key for token in product_tokens)
            or (product_key and product_key in path_key)
        )
        if not path_mentions_product:
            path = ""
            path_parts = []
    if len(path_parts) > 2:
        path_key = re.sub(r"[^a-z0-9]+", "", path.lower())
        has_product_path = bool(
            len(path_parts) <= 4
            and (
                any(token in path_key for token in product_tokens)
                or (product_key and product_key in path_key)
            )
        )
        if not has_product_path:
            path = ""
    normalized = f"{parsed.scheme or 'https'}://{host}{path}"
    return normalized.rstrip("/")


def _resolve_official_product_root_by_search(topic: str, scene: dict[str, Any], directive: dict[str, Any]) -> str:
    if str(directive.get("sceneEngineMode") or "").lower() != "ai":
        return ""
    scene_blob = " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            directive.get("targetVisual"),
            directive.get("visualIntent"),
            directive.get("query"),
        )
    ).lower()
    if not _scene_needs_real_product_ui(scene_blob):
        return ""
    product_name = _candidate_product_name_for_official_search(topic, scene, directive)
    product_key = _product_key_for_host_match(product_name)
    if len(product_key) < 3:
        return ""
    cache_key = product_key.lower()
    if cache_key in _OFFICIAL_ROOT_SEARCH_CACHE:
        return _OFFICIAL_ROOT_SEARCH_CACHE[cache_key]
    bad_hosts = {
        "wikipedia.org",
        "youtube.com",
        "youtu.be",
        "reddit.com",
        "medium.com",
        "linkedin.com",
        "x.com",
        "twitter.com",
        "facebook.com",
        "instagram.com",
        "producthunt.com",
        "crunchbase.com",
        "dribbble.com",
        "behance.net",
        "saasui.design",
        "tutsplus.com",
    }
    directory_hosts = {
        "apextools.site",
        "aitoolsdirectory.com",
        "futurepedia.io",
        "theresanaiforthat.com",
        "topai.tools",
        "tap4.ai",
    }
    try:
        parsed = _execution_json(
            messages=[
                {
                    "role": "system",
                    "content": "You resolve public official product homepages. Return exact JSON only.",
                },
                {
                    "role": "user",
                    "content": (
                        f"Product name: {product_name}\n"
                        "Return JSON: {\"officialUrl\":\"https://...\",\"confidence\":\"high|medium|low\"}.\n"
                        "Use the public user-facing official homepage or product app page that should be screenshot in an ad/recommendation video. "
                        "Do not return documentation, API docs, quickstarts, learn pages, help pages, blogs, reviews, social media, directories, or marketplace listings. "
                        "If the product lives on a parent company's domain, return the short official product page. If uncertain, return an empty officialUrl."
                    ),
                },
            ],
            timeout=14,
            deadline_seconds=18,
            retries=0,
            log_label="official_homepage_resolver",
        )
        official_url = str(parsed.get("officialUrl") or "").strip()
        confidence = str(parsed.get("confidence") or "").lower().strip()
        normalized = _normalize_official_homepage_url(official_url, product_name)
        if normalized and confidence in {"high", "medium"}:
            host = _source_host(normalized)
            if host and not any(host == bad or host.endswith(f".{bad}") for bad in bad_hosts | directory_hosts):
                _OFFICIAL_ROOT_SEARCH_CACHE[cache_key] = normalized
                return normalized
    except Exception as exc:
        log.info("official_homepage_resolver failed for %s: %s", product_name, exc)
    try:
        payload = search_asset_ideas(
            query=f"{product_name} official website homepage",
            provider="gpt_search",
            count=5,
            search_mode="web-first",
            required_terms=[product_name],
            excluded_terms=[],
        )
    except AssetSearchError:
        payload = {"payload": {"results": []}}
    best: tuple[int, str] | None = None
    product_tokens = _product_name_tokens(product_name)
    product_blob_key = re.sub(r"[^a-z0-9]+", "", product_name.lower())
    for item in list((payload.get("payload") or {}).get("results") or []):
        url = str(item.get("url") or "").strip()
        if not _is_http_url(url):
            continue
        if _looks_like_docs_or_support_url(url):
            continue
        host = _source_host(url)
        if not host or any(host == bad or host.endswith(f".{bad}") for bad in bad_hosts):
            continue
        if any(host == bad or host.endswith(f".{bad}") for bad in directory_hosts):
            continue
        host_key = re.sub(r"[^a-z0-9]+", "", host.lower())
        blob = " ".join(
            str(value or "")
            for value in (
                item.get("title"),
                item.get("url"),
                item.get("rationale"),
                item.get("suggested_scene"),
            )
        ).lower()
        blob_key = re.sub(r"[^a-z0-9]+", "", blob)
        host_token_hits = sum(1 for token in product_tokens if token in host_key)
        blob_token_hits = sum(1 for token in product_tokens if token in blob)
        score = 0
        if product_key and product_key in host_key:
            score += 8
        if product_tokens and host_token_hits:
            score += 4 + host_token_hits
        if product_blob_key and product_blob_key in blob_key:
            score += 4
        if product_tokens and blob_token_hits:
            score += blob_token_hits
        if "official" in blob:
            score += 2
        if not (parsed := urlparse(url)).path.strip("/"):
            score += 2
        if not product_tokens and product_key not in host_key:
            continue
        if product_tokens and not host_token_hits and not blob_token_hits and product_blob_key not in blob_key:
            continue
        if score < 3:
            continue
        path = (parsed.path or "").strip("/")
        keep_path = False
        if path:
            path_parts = [part for part in path.split("/") if part]
            path_key = re.sub(r"[^a-z0-9]+", "", path.lower())
            keep_path = len(path_parts) <= 4 and (
                any(token in path_key for token in product_tokens)
                or product_blob_key in blob_key
                or any(token in blob for token in product_tokens)
            )
        root = f"{parsed.scheme or 'https'}://{parsed.netloc}"
        candidate_root = f"{root}/{path}" if keep_path else root
        normalized_candidate = _normalize_official_homepage_url(candidate_root, product_name)
        if normalized_candidate and (best is None or score > best[0]):
            best = (score, normalized_candidate)
    if best:
        _OFFICIAL_ROOT_SEARCH_CACHE[cache_key] = best[1]
        return best[1]
    _OFFICIAL_ROOT_SEARCH_CACHE[cache_key] = ""
    return ""


def _explicit_web_visual_signal(blob: str) -> bool:
    blob = str(blob or "").lower()
    return any(
        token in blob
        for token in (
            "official site",
            "official website",
            "website",
            "webpage",
            "homepage",
            "landing page",
            "product page",
            "dashboard",
            "interface",
            "app screen",
            "ui",
            "screenshot",
            "screen recording",
            "browser",
            "click through",
            "walkthrough",
        )
    )


def _web_asset_allowed_for_scene(scene: dict[str, Any], directive: dict[str, Any], *, topic: str) -> bool:
    scene_type = str(directive.get("sceneType") or "").lower()
    intent_subtype = str(directive.get("intentSubtype") or "").lower()
    visual_form = str(directive.get("visualForm") or "").lower()
    query = str(directive.get("query") or "").strip()
    blob = " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            directive.get("line"),
            directive.get("visual"),
            directive.get("purpose"),
            directive.get("query"),
            directive.get("sceneMeaning"),
            directive.get("visualIntent"),
            directive.get("targetVisual"),
            directive.get("acceptance"),
        )
    ).lower()

    if scene_type == "reaction" or intent_subtype == "reaction" or visual_form == "reaction":
        return False
    if scene_type == "cta":
        return bool(_is_http_url(query) or _scene_product_root(topic, scene, directive))
    if scene_type == "product_demo":
        return bool(_scene_needs_real_product_ui(blob) and (_is_http_url(query) or _scene_product_root(topic, scene, directive)))
    if scene_type in {"proof", "brand_compare", "brand_focus"}:
        return bool(_is_http_url(query) or _scene_requires_real_evidence(scene, directive))
    return bool(_is_http_url(query) and _explicit_web_visual_signal(blob))


def _product_demo_search_query(topic: str, scene: dict[str, Any], directive: dict[str, Any]) -> str:
    product = _scene_product_match(topic, scene, directive)
    query = product_search_query(product, str(directive.get("pageState") or ""), list(directive.get("requiredTerms") or []))
    if query:
        return query
    required = " ".join(str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip())
    page_state = str(directive.get("pageState") or "").replace("_", " ").strip()
    if required and page_state:
        return f"{required} {page_state} screenshot"
    if required:
        return f"{required} interface screenshot"
    return _core_idea_query(scene, topic)


def _hook_zone_preferences(scene: dict[str, Any], directive: dict[str, Any], scene_index: int, project_mode: str) -> dict[str, Any]:
    if not _is_hook_zone(scene_index):
        return {}
    scene_type = str(directive.get("sceneType") or "").lower()
    scene_intent = _scene_intent_dict(scene)
    evidence_need = str(scene_intent.get("evidence_need") or "medium").lower()
    if evidence_need == "high":
        return {}
    preferences: dict[str, Any] = {
        "hookZone": True,
        "preferMotion": scene_type in {"reaction", "concept"},
        "preferredStrategies": [],
        "avoidStrategies": [],
    }
    if scene_type in {"reaction", "concept"}:
        preferences["preferredStrategies"] = ["gif_search", "pexels_video", "generated_ai_image", "brave_image_search"]
        preferences["avoidStrategies"] = ["generated_data_visual", "skip"]
    elif scene_type == "brand_compare":
        preferences["preferredStrategies"] = ["generated_ai_image", "brave_image_search", "gpt_search"]
        preferences["avoidStrategies"] = ["generated_data_visual", "skip", "webpage_capture"]
    if project_mode == "ad":
        preferences["avoidStrategies"] = list(dict.fromkeys(list(preferences["avoidStrategies"]) + ["webpage_clip"]))
    return preferences


def _strip_character_names(value: str) -> str:
    cleaned = re.sub(r"\b(stewie|peter|griffin|family guy|familyguy)\b", " ", str(value or ""), flags=re.IGNORECASE)
    return " ".join(cleaned.split()).strip()


def _neutralize_character_names(value: str) -> str:
    text = str(value or "")
    replacements = (
        (r"\bstewie\b", "a skeptical cartoon character"),
        (r"\bpeter\b", "a cartoon man"),
        (r"\bgriffin\b", "cartoon"),
        (r"\bfamily\s*girl?\b", "cartoon"),
        (r"\bfamily\s*guy\b", "cartoon"),
        (r"\bfamilyguy\b", "cartoon"),
    )
    for pattern, replacement in replacements:
        text = re.sub(pattern, replacement, text, flags=re.IGNORECASE)
    return " ".join(text.split()).strip()


def _sanitize_query_for_strategy(strategy: str, query: str, scene: dict[str, Any], topic: str) -> str:
    strategy = str(strategy or "").lower()
    if strategy in {"generated_ai_image", "generated_data_visual"}:
        sanitized = _neutralize_character_names(query)
    else:
        sanitized = _strip_character_names(query)
    if strategy == "gif_search" and not sanitized:
        sanitized = _core_idea_query(scene, topic)
    return sanitized or _core_idea_query(scene, topic)


def _sanitize_fast_mode_query(strategy: str, query: str, scene: dict[str, Any], topic: str) -> str:
    return _sanitize_query_for_strategy(strategy, query, scene, topic)


def _tool_supports_long_prompt(strategy: str) -> bool:
    return str(strategy or "").lower() in {"generated_ai_image", "generated_data_visual"}


def _query_looks_like_generation_prompt(query: str) -> bool:
    text = " ".join(str(query or "").split()).strip().lower()
    if not text:
        return False
    if text.startswith(("http://", "https://")):
        return False
    long_word_count = len(text.split()) >= 12
    style_signals = (
        "cinematic lighting",
        "highly detailed",
        "3d render",
        "conceptual",
        "minimalist background",
        "illustration",
        "ui/ux",
        "8k",
        "no text",
        "no humans",
        "surreal",
        "glowing",
    )
    return long_word_count or any(signal in text for signal in style_signals)


def _compress_query_for_stock(query: str, *, limit: int) -> str:
    tokens = [
        token
            for token in re.findall(r"[a-z0-9.+-]+", str(query or "").lower())
        if token
        not in {
            "a",
            "an",
            "the",
            "of",
            "for",
            "to",
            "from",
            "into",
            "being",
            "with",
            "that",
            "this",
            "their",
            "there",
            "about",
            "stock",
            "video",
            "clip",
            "photo",
            "image",
            "highly",
            "detailed",
            "cinematic",
            "lighting",
            "minimalist",
            "background",
            "illustration",
            "ui",
            "ux",
            "style",
            "render",
        }
    ]
    if not tokens:
        return ""
    return " ".join(tokens[:limit]).strip()


def _reaction_needs_screen_search(value: str) -> bool:
    blob = str(value or "").lower()
    return any(
        token in blob
        for token in (
            "screenshot",
            "screen recording",
            "browser",
            "chatgpt prompt",
            "prompt that says",
            "prompt box",
            "search bar",
            "interface",
            "ui",
            "dashboard",
            "homepage",
            "website",
            "app screen",
            "screen showing",
        )
    )


def _reaction_media_query(scene: dict[str, Any], directive: dict[str, Any], *, topic: str) -> str:
    target_visual = " ".join(str(directive.get("targetVisual") or directive.get("visualIntent") or scene.get("visual") or "").split()).strip()
    scene_line = " ".join(str(scene.get("line") or "").split()).strip()
    blob = " ".join(
        [
            target_visual,
            scene_line,
            str(scene.get("purpose") or ""),
            str(directive.get("sceneMeaning") or ""),
        ]
    ).lower()

    if any(token in blob for token in ("sunglasses", "microphone", "paparazzi", "pop star", "rock star", "celebrity")):
        return "funny pop star paparazzi"
    if any(token in blob for token in ("shrug", "looking around confused", "nobody talking", "confused")):
        return "confused shrug reaction"
    if any(token in blob for token in ("skeptical", "crossing his arms", "raising eyebrow", "suspicious", "doubt")):
        return "skeptical reaction computer"
    if any(token in blob for token in ("typing aggressively", "keyboard", "essay", "robotic")):
        return "frustrated typing computer"
    if any(token in blob for token in ("massive pdf", "lazy", "overwhelmed", "stack of pdf")):
        return "overwhelmed by paperwork"
    if any(token in blob for token in ("chatgpt", "twenty bucks", "$20", "paying", "subscription")):
        return "frustrated paying subscription reaction"
    if any(token in blob for token in ("laptop being tossed", "laptop tossed", "throwing my chromebook", "trash can", "body of water")):
        return "laptop thrown into water funny"

    compressed = _compress_query_for_stock(target_visual or scene_line, limit=6)
    if compressed:
        return compressed
    return _core_idea_query(scene, topic)


def _semantic_media_fallback_strategy(scene: dict[str, Any], directive: dict[str, Any], *, topic: str) -> str:
    intent_subtype = str(directive.get("intentSubtype") or "").lower()
    visual_form = str(directive.get("visualForm") or "").lower()
    blob = " ".join(
        [
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
            str(directive.get("targetVisual") or directive.get("visualIntent") or ""),
            str(directive.get("query") or ""),
        ]
    ).lower()
    if intent_subtype == "reaction" or visual_form == "reaction":
        return "gif_search"
    if intent_subtype == "builder_workflow" or visual_form == "developer_workflow":
        return "pexels_video"
    if any(token in blob for token in ("time-lapse", "time lapse", "clock spinning", "whispering", "leaning in", "webcam", "typing", "coding", "programmer", "coffee", "laptop", "monitor")):
        return "pexels_video"
    if any(token in blob for token in ("split screen", "split-screen", "side by side", "left and right", "two products", "both tools")):
        return "generated_ai_image"
    if any(token in blob for token in ("close-up", "close up", "sweaty forehead", "jaw dropping", "eyebrow", "staring at a screen")):
        return "brave_image_search"
    if any(token in blob for token in ("surreal", "metaphor", "impossible", "glowing", "holographic", "floating", "abstract", "3d render", "illustration", "cyberpunk")):
        return "generated_ai_image"
    return "brave_image_search"


def _tool_ready_query(scene: dict[str, Any], directive: dict[str, Any], *, strategy: str, topic: str) -> str:
    strategy = str(strategy or "").lower()
    target_visual = " ".join(str(directive.get("targetVisual") or directive.get("visualIntent") or "").split()).strip()
    scene_line = " ".join(str(scene.get("line") or "").split()).strip()
    current_query = " ".join(str(directive.get("query") or "").split()).strip()
    intent_subtype = str(directive.get("intentSubtype") or "").lower()
    page_state = str(directive.get("pageState") or "").lower()

    if strategy in {"webpage_capture", "webpage_clip"}:
        if current_query.startswith(("http://", "https://")):
            return current_query
        return _scene_product_root(topic, scene, directive)
    if strategy == "generated_ai_image":
        return target_visual or current_query or _fallback_visual_intent(scene)
    if strategy == "veo_clip":
        return target_visual or current_query or _fallback_visual_intent(scene) or scene_line
    if strategy == "generated_data_visual":
        return current_query or target_visual or scene_line
    if strategy in {"pexels_photo", "pexels_video"}:
        base = current_query
        if _query_looks_like_generation_prompt(base):
            base = target_visual or scene_line
        if intent_subtype == "builder_workflow":
            base = "developer coding screen"
        elif intent_subtype == "mechanism_explainer":
            base = "typing on computer"
        elif intent_subtype == "reaction":
            base = "surprised person computer"
        return _compress_query_for_stock(base, limit=6) or _compress_query_for_stock(scene_line, limit=6) or _core_idea_query(scene, topic)
    if strategy == "gif_search":
        base = target_visual or current_query or scene_line
        if intent_subtype == "reaction":
            return _reaction_media_query(scene, directive, topic=topic)
        return _compress_query_for_stock(base, limit=6) or "reaction"
    if strategy in {"brave_image_search", "serpapi_bing_images", "gpt_search"}:
        base = target_visual or current_query
        required = " ".join(str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip())
        product_query = _product_demo_search_query(topic, scene, directive) if str(directive.get("sceneType") or "").lower() == "product_demo" else ""
        if product_query:
            base = product_query
        elif str(directive.get("sceneType") or "").lower() == "reaction" and _reaction_needs_screen_search(target_visual or current_query):
            reaction_screen_blob = target_visual or current_query or scene_line
            quoted_text = _ai_mode_quoted_text(reaction_screen_blob)
            if "chatgpt" in reaction_screen_blob.lower() or "prompt" in reaction_screen_blob.lower():
                readable_text = f" {quoted_text}" if quoted_text else ""
                base = f"chatgpt prompt screenshot{readable_text}"
            else:
                base = f"{_compress_query_for_stock(reaction_screen_blob, limit=7) or _core_idea_query(scene, topic)} screenshot"
        elif page_state == "answer_result_page" and required:
            base = f"{required} answer citations screenshot"
        elif page_state in {"editor_workspace", "generation_progress", "dashboard_view"} and required:
            base = f"{required} {page_state.replace('_', ' ')} screenshot"
        if _query_looks_like_generation_prompt(base):
            base = target_visual or scene_line
        return _compress_query_for_stock(base, limit=8) or _compress_query_for_stock(scene_line, limit=8) or _core_idea_query(scene, topic)
    return current_query or target_visual or scene_line


def _enforce_tool_contract(scene: dict[str, Any], directive: dict[str, Any], *, topic: str) -> dict[str, Any]:
    strategy = str(directive.get("strategy") or "").lower()
    scene_type = str(directive.get("sceneType") or "").lower()
    intent_subtype = str(directive.get("intentSubtype") or "").lower()
    visual_form = str(directive.get("visualForm") or "").lower()
    page_state = str(directive.get("pageState") or "").lower()
    scene_engine_mode = str(directive.get("sceneEngineMode") or "").lower()
    query = " ".join(str(directive.get("query") or "").split()).strip()
    target_visual = str(directive.get("targetVisual") or directive.get("visualIntent") or "").strip()

    if scene_type in {"product_demo", "cta"}:
        product_root = _scene_product_root(topic, scene, directive)
        if product_root:
            directive["officialProductRoot"] = product_root

    if strategy in {"webpage_capture", "webpage_clip"} and not _web_asset_allowed_for_scene(scene, directive, topic=topic):
        if scene_type == "product_demo":
            if _is_ai_mode(scene_engine_mode):
                directive["strategy"] = "skip"
                directive["query"] = _product_demo_search_query(topic, scene, directive)
                directive["importMode"] = "image"
                directive["searchMode"] = "none"
                directive["motionTreatment"] = "static"
                directive["executionRewriteReason"] = "AI mode product demo has no resolved official URL; blocked image-search fallback."
                directive["executionToolFit"] = "Product demos in AI mode require a ScreenshotAPI capture of the official homepage."
                return directive
            directive["strategy"] = "gpt_search"
            directive["query"] = _product_demo_search_query(topic, scene, directive)
            directive["importMode"] = "image"
            directive["searchMode"] = "web-first"
            directive["motionTreatment"] = "static"
            directive["executionRewriteReason"] = "Product demo has no captureable official URL yet; searching for a real product UI screenshot before any fallback."
            directive["executionToolFit"] = "gpt_search can find real demos/screenshots without turning a reaction or concept into a webpage capture."
        else:
            semantic_strategy = _semantic_media_fallback_strategy(scene, directive, topic=topic)
            directive["strategy"] = semantic_strategy
            directive["query"] = target_visual or _core_idea_query(scene, topic)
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

    if strategy in {"webpage_capture", "webpage_clip"} and not _is_http_url(query):
        product_root = str(directive.get("officialProductRoot") or "").strip()
        can_use_root = (
            _is_http_url(product_root)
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
            if _is_ai_mode(scene_engine_mode) and scene_type == "product_demo":
                directive["strategy"] = "skip"
                directive["query"] = _product_demo_search_query(topic, scene, directive)
                directive["importMode"] = "image"
                directive["searchMode"] = "none"
                directive["motionTreatment"] = "static"
                directive["executionRewriteReason"] = "AI mode product demo needs a real URL before capture; blocked non-URL fallback."
                directive["executionToolFit"] = "No official homepage URL was available for ScreenshotAPI capture."
                return directive
            if scene_type in {"cta", "product_demo"} and page_state in {"answer_result_page", "editor_workspace", "generation_progress", "dashboard_view", "product_ui"}:
                directive["strategy"] = "serpapi_bing_images"
                directive["query"] = _product_demo_search_query(topic, scene, directive)
            elif scene_type == "cta":
                directive["sceneType"] = "concept"
                directive["strategy"] = _semantic_media_fallback_strategy(scene, directive, topic=topic)
                directive["query"] = target_visual or _core_idea_query(scene, topic)
            else:
                directive["strategy"] = _semantic_media_fallback_strategy(scene, directive, topic=topic)
                directive["query"] = target_visual or _core_idea_query(scene, topic)
            directive["executionRewriteReason"] = "Webpage tools require a real URL. Switched to a semantic visual tool."
            directive["executionToolFit"] = f"{directive['strategy']} fits this non-URL scene better than webpage capture."
            strategy = str(directive.get("strategy") or "").lower()
            query = str(directive.get("query") or "").strip()

    if strategy in {"pexels_photo", "pexels_video"}:
        if _query_looks_like_generation_prompt(query):
            if any(token in query.lower() for token in ("surreal", "metaphor", "impossible", "3d render", "cyberpunk", "illustration", "holographic")):
                directive["strategy"] = "generated_ai_image"
                directive["query"] = target_visual or query
                directive["executionRewriteReason"] = "Detailed concept prompt is better suited for image generation than stock search."
                directive["executionToolFit"] = "generated_ai_image fits this stylized or conceptual scene better than Pexels."
            else:
                directive["query"] = _compress_query_for_stock(query, limit=6) or _core_idea_query(scene, topic)
                directive["executionRewriteReason"] = "Compressed a long concept prompt into a short stock-media search query."
                directive["executionToolFit"] = f"{strategy} needs short natural-language stock queries."
        else:
            directive["query"] = _compress_query_for_stock(query, limit=6) or query

    if strategy == "gif_search":
        directive["query"] = _reaction_media_query(scene, directive, topic=topic)
        if scene_type not in {"reaction"} and intent_subtype not in {"reaction"}:
            directive["strategy"] = _semantic_media_fallback_strategy(scene, directive, topic=topic)
            directive["query"] = target_visual or _fallback_visual_intent(scene)
            directive["executionRewriteReason"] = "GIF search is reserved for reactions; switched to a stronger semantic media tool."
            directive["executionToolFit"] = f"{directive['strategy']} fits this non-reaction scene better than gif_search."

    if strategy in {"generated_ai_image", "generated_data_visual"} and not _tool_supports_long_prompt(strategy):
        directive["query"] = target_visual or query

    if scene_type == "proof" and str(directive.get("strategy") or "").lower() == "generated_ai_image":
        directive["sceneType"] = "concept"
        directive["visualForm"] = "concept_visual"
        directive["executionRewriteReason"] = (
            str(directive.get("executionRewriteReason") or "").strip()
            or "Generated AI images are metaphor visuals, not real proof; downgraded proof to concept."
        )

    return directive


def _fallback_scene_meaning(scene: dict[str, Any]) -> str:
    line = " ".join(str(scene.get("line") or "").split()).strip()
    purpose = " ".join(str(scene.get("purpose") or "").split()).strip()
    if line and purpose:
        return f"{purpose}: {line}"
    return line or purpose or "Support the spoken beat with a relevant visual."


def _fallback_visual_intent(scene: dict[str, Any]) -> str:
    visual = " ".join(str(scene.get("visual") or "").split()).strip()
    line = " ".join(str(scene.get("line") or "").split()).strip()
    purpose = " ".join(str(scene.get("purpose") or "").split()).strip()
    if visual:
        return visual
    if line and purpose:
        return f"A visual that supports this beat: {line}"
    return line or purpose or "A relevant supporting visual."


def _refine_fast_scene_type(scene: dict[str, Any], directive: dict[str, Any]) -> dict[str, Any]:
    scene_blob = " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            directive.get("sceneMeaning"),
            directive.get("visualIntent"),
            directive.get("targetVisual"),
        )
    ).lower()
    subtype = _intent_subtype_from_scene_blob(scene_blob, str(directive.get("sceneType") or ""))
    visual_form = str(directive.get("visualForm") or "").lower()
    if subtype == "cta":
        directive["sceneType"] = "cta"
        directive["visualForm"] = "cta_page"
    elif subtype == "product_demo":
        directive["sceneType"] = "product_demo"
        directive["visualForm"] = "product_ui"
    elif subtype == "builder_workflow":
        directive["sceneType"] = "concept"
        directive["visualForm"] = "developer_workflow"
    elif subtype == "reaction":
        directive["sceneType"] = "reaction"
        directive["visualForm"] = "reaction"
    elif subtype == "mechanism_explainer":
        directive["sceneType"] = "concept"
        directive["visualForm"] = "concept_visual"
    elif subtype == "scale_visual_proof":
        directive["sceneType"] = "proof"
        directive["visualForm"] = "scale_visual"
    elif visual_form in {"cta_page", "product_ui", "page"}:
        if not _scene_needs_real_product_ui(scene_blob) and not _is_explicit_cta_scene_blob(scene_blob):
            directive["sceneType"] = "concept"
            directive["visualForm"] = "concept_visual"
    return directive


def _entity_constraints(topic: str, scene: dict[str, Any]) -> tuple[list[str], list[str]]:
    # Prefer LLM-provided entities from sceneIntent
    scene_intent = _scene_intent_dict(scene)
    intent_entities = [str(e).strip() for e in (scene_intent.get("entities") or []) if str(e).strip()]
    if intent_entities:
        required = list(dict.fromkeys(intent_entities))
    else:
        # Fallback to rule-based extraction
        line = str(scene.get("line") or "")
        visual = str(scene.get("visual") or "")
        purpose = str(scene.get("purpose") or "")
        line_required = _matched_brand_terms(line)
        line_required.extend(_quoted_terms(line))
        if line_required:
            required = line_required
        else:
            required = _matched_brand_terms(visual, purpose)
            required.extend(_quoted_terms(visual, purpose))
        required = list(dict.fromkeys(required))
    excluded: list[str] = []
    if required:
        required_lower = {item.lower() for item in required}
        for label in KNOWN_BRANDS.values():
            if label.lower() not in required_lower:
                excluded.append(label)
    return required, excluded


def _visual_intent_terms(scene: dict[str, Any]) -> list[str]:
    line = str(scene.get("line") or "").lower()
    visual = _clean_visual_hint(str(scene.get("visual") or "")).lower()
    purpose = str(scene.get("purpose") or "").lower()
    blob = f"{line} {visual} {purpose}"
    terms: list[str] = []
    for key, hints in VISUAL_INTENT_HINTS.items():
        if key in blob:
            terms.extend(hints)
    if any(token in blob for token in ("pdf", ".pdf", "paper", "research note", "research notes", "doc", "document")):
        terms.extend(["pdf", "document", "file preview", "paper"])
    if any(token in blob for token in ("screen", "interface", "ui", "app", "website", "homepage", "platform")):
        terms.extend(["interface", "screenshot"])
    if any(token in blob for token in ("audio", "podcast", "conversation", "listen")):
        terms.extend(["audio", "podcast", "waveform"])
    return list(dict.fromkeys(terms))


def _execution_rewrite_directive(scene: dict[str, Any], directive: dict[str, Any]) -> dict[str, Any]:
    strategy = str(directive.get("strategy") or "").lower()
    if strategy in {"skip", "webpage_capture", "webpage_clip"}:
        return directive
    prompt = json.dumps(
        {
            "scene": {
                "line": str(scene.get("line") or ""),
                "visual": str(scene.get("visual") or ""),
                "purpose": str(scene.get("purpose") or ""),
            },
            "directive": {
                "sceneType": directive.get("sceneType"),
                "strategy": directive.get("strategy"),
                "query": directive.get("query"),
                "targetVisual": directive.get("targetVisual"),
                "mustHaveElements": directive.get("mustHaveElements") or [],
                "mustNotHaveElements": directive.get("mustNotHaveElements") or [],
                "visualForm": directive.get("visualForm"),
                "intentSubtype": directive.get("intentSubtype"),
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
                        "You are an execution layer. Do not invent a new scene and do not change the tool family. "
                        "Only rewrite the query so the current strategy can execute the director intent more literally. "
                        "Return strict JSON only."
                    ),
                },
                {
                    "role": "user",
                    "content": prompt + '\n\nReturn {"query":"better executable query","why":"short"} . Preserve the original strategy.',
                },
            ],
            timeout=18,
            deadline_seconds=22,
            retries=0,
            log_label="execution_query_rewriter",
        )
        new_query = str(parsed.get("query") or "").strip()
        if new_query:
            directive["query"] = _sanitize_query_for_strategy(strategy, new_query, scene, "")
            directive["executionRewriteReason"] = str(parsed.get("why") or "")
    except VisualDirectorError:
        pass
    return directive


def _execute_fast_directive(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic: str,
    topic_product_root: str,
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
            directive["query"] = _sanitize_query_for_strategy(strategy, new_query, scene, topic)
        fallback_strategy = str(parsed.get("fallbackStrategy") or "").lower().strip()
        fallback_query = str(parsed.get("fallbackQuery") or "").strip()
        if fallback_strategy in allowed_strategies and fallback_strategy != "skip" and fallback_query:
            directive["fallbackStrategy"] = fallback_strategy
            directive["fallbackQuery"] = _sanitize_query_for_strategy(fallback_strategy, fallback_query, scene, topic)
        directive["executionToolFit"] = str(parsed.get("toolFit") or "")
        directive["executionRewriteReason"] = str(parsed.get("why") or "")
    except VisualDirectorError:
        pass

    strategy = str(directive.get("strategy") or "").lower()
    tool_query = _tool_ready_query(scene, directive, strategy=strategy, topic=topic)
    if tool_query:
        directive["query"] = _sanitize_query_for_strategy(strategy, tool_query, scene, topic)
        if not str(directive.get("executionRewriteReason") or "").strip():
            directive["executionRewriteReason"] = "Execution director translated the visual intent into a tool-specific query."
        if not str(directive.get("executionToolFit") or "").strip():
            directive["executionToolFit"] = f"{strategy} selected with a query format tailored to that tool."

    if strategy in {"webpage_capture", "webpage_clip"}:
        query = str(directive.get("query") or "").strip()
        can_use_product_root = (
            _is_http_url(product_root)
            and scene_type == "cta"
            and page_state in {"", "none", "homepage", "landing_page", "cta_page"}
        )
        if not _is_http_url(query) and can_use_product_root:
            directive["query"] = product_root
        elif not _is_http_url(query):
            if scene_type in {"product_demo", "cta"} and page_state in {"answer_result_page", "editor_workspace", "generation_progress", "dashboard_view", "product_ui"}:
                directive["strategy"] = "serpapi_bing_images"
            else:
                if scene_type == "cta":
                    directive["sceneType"] = "concept"
                directive["strategy"] = "generated_ai_image" if visual_form in {"concept_visual", "scale_visual"} else "brave_image_search"
            directive["query"] = _sanitize_query_for_strategy(str(directive.get("strategy") or ""), str(directive.get("targetVisual") or directive.get("visualIntent") or query), scene, topic)
    return directive


def _normalize_execution_fallbacks(directive: dict[str, Any]) -> list[dict[str, Any]]:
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


def _build_execution_plan(scene: dict[str, Any], directive: dict[str, Any], *, topic: str) -> dict[str, Any]:
    primary_strategy = str(directive.get("strategy") or "").lower().strip()
    primary_query = _tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)
    scene_type = str(directive.get("sceneType") or "").lower()
    visual_form = str(directive.get("visualForm") or "").lower()
    composition_type = str(directive.get("compositionType") or "").lower()
    page_state = str(directive.get("pageState") or "").lower()
    scene_engine_mode = str(directive.get("sceneEngineMode") or "").lower()
    official_root = str(directive.get("officialProductRoot") or _scene_product_root(topic, scene, directive) or "").strip()
    fallbacks = _normalize_execution_fallbacks(directive)
    allowed = [primary_strategy] if primary_strategy else []
    for item in fallbacks:
        strategy = str(item.get("strategy") or "").lower().strip()
        if strategy and strategy not in allowed:
            allowed.append(strategy)

    # Execution director is the single source of truth. Guardrails may narrow tools,
    # but they should not silently expand them back into unrelated tool families.
    if scene_type in {"reaction"}:
        allowed = [item for item in allowed if item in {"gif_search", "pexels_video", "veo_clip"}] or ["gif_search"]
        if scene_engine_mode == "max" and primary_strategy == "veo_clip":
            primary_strategy = "veo_clip"
            primary_query = _tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)
        else:
            if "pexels_video" not in allowed:
                allowed.append("pexels_video")
            primary_strategy = "gif_search"
            primary_query = _tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)
        if not any(str(item.get("strategy") or "").lower().strip() == "pexels_video" for item in fallbacks):
            fallbacks.append(
                {
                    "strategy": "pexels_video",
                    "query": _tool_ready_query(scene, directive, strategy="pexels_video", topic=topic),
                    "importMode": "clip",
                    "searchMode": "video-first",
                }
            )
    elif scene_type in {"concept"} and visual_form in {"concept_visual", "scale_visual", "developer_workflow"}:
        if scene_engine_mode == "ai":
            allowed = ["generated_ai_image"]
            primary_strategy = "generated_ai_image"
            primary_query = _tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)
        else:
            allowed = [item for item in allowed if item in {"generated_ai_image", "veo_clip", "pexels_photo", "pexels_video", "brave_image_search", "serpapi_bing_images", "skip"}] or ["generated_ai_image"]
            if _should_try_ai_image(scene, directive) and "generated_ai_image" not in allowed:
                allowed.append("generated_ai_image")
    elif scene_type in {"product_demo"}:
        if _is_ai_mode(scene_engine_mode) and _is_http_url(official_root):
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
        elif _is_ai_mode(scene_engine_mode):
            allowed = ["skip"]
            fallbacks = []
            primary_strategy = "skip"
            primary_query = _product_demo_search_query(topic, scene, directive)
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
        if page_state in {"answer_result_page", "editor_workspace", "generation_progress", "dashboard_view"} and not _is_ai_mode(scene_engine_mode):
            allowed = list(dict.fromkeys([*allowed, "gpt_search", "brave_image_search", "serpapi_bing_images"]))
    elif scene_type in {"cta"}:
        allowed = [item for item in allowed if item in {"webpage_clip", "existing_asset"}] or ["webpage_clip"]
    elif scene_type in {"proof"}:
        allowed = [item for item in allowed if item in {"generated_data_visual", "webpage_capture", "webpage_clip", "brave_image_search", "serpapi_bing_images", "gpt_search", "skip"}] or [primary_strategy or "generated_data_visual"]

    if (
        composition_type in {"split_screen", "before_after"}
        and primary_strategy in {"webpage_capture", "webpage_clip"}
        and not (_is_ai_mode(scene_engine_mode) and scene_type == "product_demo")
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
        primary_query = _tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)

    if (
        page_state in {"answer_result_page", "editor_workspace", "generation_progress", "dashboard_view"}
        and primary_strategy in {"webpage_capture", "webpage_clip"}
        and _url_looks_like_site_root(primary_query)
        and not (_is_ai_mode(scene_engine_mode) and scene_type == "product_demo" and _is_http_url(official_root))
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
            primary_query = _tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)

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
        primary_query = _tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)

    if (
        page_state in {"answer_result_page", "editor_workspace", "generation_progress", "dashboard_view"}
        and primary_strategy in {"webpage_capture", "webpage_clip"}
        and _url_looks_like_site_root(primary_query)
        and not (_is_ai_mode(scene_engine_mode) and scene_type == "product_demo" and _is_http_url(official_root))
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
            primary_query = _tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)

    if primary_strategy in {"webpage_capture", "webpage_clip"} and not _is_http_url(primary_query):
        fallback_web = str(directive.get("officialProductRoot") or "").strip()
        can_use_fallback_web = (
            _is_http_url(fallback_web)
            and scene_type == "cta"
            and page_state in {"", "none", "homepage", "landing_page", "cta_page"}
        )
        if can_use_fallback_web:
            primary_query = fallback_web
        elif _is_ai_mode(scene_engine_mode) and scene_type == "product_demo":
            primary_strategy = "skip"
            primary_query = _product_demo_search_query(topic, scene, directive)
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
                preferred_non_web = _semantic_media_fallback_strategy(scene, directive, topic=topic)
            non_web_allowed = [item for item in allowed if item not in {"webpage_capture", "webpage_clip"}]
            if preferred_non_web not in non_web_allowed:
                non_web_allowed.insert(0, preferred_non_web)
            primary_strategy = non_web_allowed[0]
            allowed = list(dict.fromkeys([primary_strategy, *non_web_allowed, *[item for item in allowed if item not in {"webpage_capture", "webpage_clip"}]]))
            primary_query = _tool_ready_query(scene, directive, strategy=primary_strategy, topic=topic)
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
        "primaryQuery": _sanitize_query_for_strategy(primary_strategy, primary_query, scene, topic),
        "fallbacks": normalized_fallbacks,
        "allowedStrategies": allowed,
    }
    directive["executionPlan"] = plan
    directive["resolvedStrategy"] = primary_strategy
    directive["strategy"] = primary_strategy
    directive["query"] = str(plan.get("primaryQuery") or directive.get("query") or "")
    return directive


def _strategy_allowed_by_execution_plan(directive: dict[str, Any], strategy: str) -> bool:
    execution_plan = dict(directive.get("executionPlan") or {})
    allowed = [str(item).lower().strip() for item in list(execution_plan.get("allowedStrategies") or []) if str(item).strip()]
    if not allowed:
        return True
    return str(strategy or "").lower().strip() in allowed


def _build_execution_retrieval_attempts(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic: str,
    default_provider: str,
    default_search_mode: str,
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
        if normalized_strategy in {"webpage_capture", "webpage_clip"} and not _is_http_url(normalized_query):
            return
        if normalized_strategy in {"webpage_capture", "webpage_clip"} and not _web_asset_allowed_for_scene(scene, directive, topic=topic):
            return
        if allowed and normalized_strategy not in allowed:
            return
        import_mode, _, _ = _fast_mode_defaults_for_strategy(normalized_strategy, directive)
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
        if key[0] in {"webpage_capture", "webpage_clip"} and not _is_http_url(str(attempt.get("query") or "")):
            continue
        if key[0] in {"webpage_capture", "webpage_clip"} and not _web_asset_allowed_for_scene(scene, directive, topic=topic):
            continue
        if allowed and key[0] not in allowed:
            continue
        attempts.append(attempt)
        seen.add(key)
    return attempts


def _fetch_candidates_for_attempt(
    *,
    attempt: dict[str, Any],
    directive: dict[str, Any],
    scene: dict[str, Any],
    scene_index: int,
    total_scenes: int,
    project_mode: str,
) -> list[dict[str, Any]]:
    candidates, _ = _search_candidates_for_attempt(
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


def _materialize_candidate_asset(picked_metadata: dict[str, Any], *, import_mode: str = "image", strategy: str = "") -> dict[str, Any] | None:
    provider = str(picked_metadata.get("provider") or "")
    candidate_url = str(picked_metadata.get("url") or "")
    if not candidate_url:
        return None
    if provider == "pexels":
        return download_pexels_asset(candidate_url)
    direct_image = _is_direct_image_url(candidate_url)
    force_browser = False if direct_image else _should_force_browser_capture(
        picked_metadata,
        scene_type="",
        strategy=strategy,
        import_mode=import_mode,
    )
    return import_url_asset(
        url=candidate_url,
        mode="image" if direct_image else import_mode,
        device="desktop",
        force_browser=force_browser,
    )


def _extract_json_object(raw: str) -> str:
    text = raw.strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:].strip()
    start = text.find("{")
    if start == -1:
        return text
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return text[start : index + 1]
    return text[start:]


def _scene_blob(scene: dict[str, Any], index: int) -> str:
    return (
        f"Scene index {index}\n"
        f"speaker: {scene.get('speaker')}\n"
        f"purpose: {scene.get('purpose')}\n"
        f"line: {scene.get('line')}\n"
        f"visual: {scene.get('visual')}\n"
    )


_CHARACTER_ACTION_PATTERNS = [
    r"\bstewie\b",
    r"\bpeter\b",
    r"\bgriffin\b",
    r"\bfamily guy\b",
    r"\bsquinting\b",
    r"\beyebrow raised\b",
    r"\beyebrows raised\b",
    r"\bleaning in\b",
    r"\bstaring at\b",
    r"\blooking at\b",
    r"\blooking skeptical\b",
    r"\bpoints? at\b",
    r"\bpointing\b",
    r"\bgesturing\b",
    r"\bshrugging\b",
    r"\bnodding\b",
    r"\bsmirking\b",
    r"\bmock-horrified\b",
    r"\bcurious expression\b",
    r"\bskeptical expression\b",
    r"\barms crossed\b",
    r"\beyebrow\b",
    r"\bexpression\b",
    r"\bside-eye(?:ing)?\b",
]

_VISUAL_SIGNAL_PATTERNS = [
    r"\bchart\b",
    r"\bbar chart\b",
    r"\bgraph\b",
    r"\bdashboard\b",
    r"\binterface\b",
    r"\bui\b",
    r"\bwebsite\b",
    r"\bhomepage\b",
    r"\bproduct page\b",
    r"\btext overlay\b",
    r"\bcallout\b",
    r"\bcomparison\b",
    r"\bsplit screen\b",
    r"\blogo\b",
    r"\bheadline\b",
    r"\bdocument\b",
    r"\barticle\b",
    r"\btable\b",
    r"\branking\b",
    r"\bmap\b",
]


def _clean_visual_hint(visual: str) -> str:
    text = str(visual or "").strip()
    if not text:
        return ""
    lowered = text.lower()
    for pattern in _CHARACTER_ACTION_PATTERNS:
        lowered = re.sub(pattern, " ", lowered, flags=re.IGNORECASE)
    lowered = re.sub(r"[^a-z0-9$%+.\- ]+", " ", lowered)
    lowered = " ".join(lowered.split())
    if not lowered:
        return ""
    has_signal = any(re.search(pattern, lowered, flags=re.IGNORECASE) for pattern in _VISUAL_SIGNAL_PATTERNS)
    if not has_signal:
        return ""
    return lowered


def _core_idea_query(scene: dict[str, Any], topic: str = "") -> str:
    line = str(scene.get("line") or "").strip()
    purpose = str(scene.get("purpose") or "").strip()
    visual_hint = _clean_visual_hint(str(scene.get("visual") or ""))
    required_terms, _ = _entity_constraints(topic, scene)
    question_like = line.endswith("?")
    text = line
    text = re.sub(r"^[A-Z][A-Za-z0-9_-]{1,20}\.\s*", "", text)
    text = re.sub(r"\b(is|are|was|were|do|does|did|can|could|should|would|will)\b", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"\b(actually|really|just|like|wait|okay|so|then)\b", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"[^A-Za-z0-9$%+.\- ]+", " ", text)
    text = " ".join(text.split())
    for term in required_terms:
        text = re.sub(rf"\b{re.escape(term)}\b", " ", text, flags=re.IGNORECASE)
    text = " ".join(text.split())
    parts: list[str] = []
    if required_terms and not _is_range_proof_scene(scene):
        parts.extend(required_terms)
    if text:
        parts.append(text)
    if purpose and not question_like:
        parts.append(purpose)
    if visual_hint:
        parts.append(visual_hint)
    deduped: list[str] = []
    seen: set[str] = set()
    for part in parts:
        normalized = " ".join(str(part or "").split()).strip()
        if not normalized:
            continue
        key = normalized.lower()
        if key in seen:
            continue
        seen.add(key)
        deduped.append(normalized)
    query = " ".join(deduped).strip()
    return query or " ".join(part for part in [line, purpose] if part).strip()


def _topic_product_root(topic: str) -> str:
    matches = re.findall(r"\b(?:https?://)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:/[^\s]*)?\b", str(topic or "").lower())
    for match in matches:
        domain = str(match or "").strip().lower().strip(".")
        if domain:
            return f"https://{domain}"
    return ""


def _supporting_visual_query(scene: dict[str, Any]) -> str:
    return _core_idea_query(scene)


def _fallback_directive(
    scene: dict[str, Any],
    index: int,
    *,
    topic: str,
    total_scenes: int,
    project_mode: str,
    search_mode: str,
    uploaded_assets: list[dict[str, Any]],
) -> dict[str, Any]:
    line = str(scene.get("line") or "")
    visual = str(scene.get("visual") or "")
    purpose = str(scene.get("purpose") or "")
    cleaned_visual = _clean_visual_hint(visual)
    blob = f"{line} {purpose} {cleaned_visual}".lower()
    required_terms, excluded_terms = _entity_constraints(topic, scene)
    intent_terms = _visual_intent_terms(scene)
    profile = policy_for_scene(
        scene,
        topic=topic,
        required_terms=required_terms,
        project_mode=project_mode,
        uploaded_assets=uploaded_assets,
    )
    strategy = str(profile.get("strategy") or "brave_image_search")
    import_mode = str(profile.get("importMode") or "image")
    placement = str(profile.get("placement") or "top-card")
    motion = str(profile.get("motionTreatment") or "gentle-push")
    preferred_search_mode = str(profile.get("searchMode") or search_mode or "image-first")
    query = _core_idea_query(scene, topic)
    if intent_terms:
        query = " ".join([query, *intent_terms]).strip()
    if required_terms and not _is_range_proof_scene(scene):
        query = " ".join([*required_terms, query]).strip()
    if strategy in ("webpage_capture", "webpage_clip") and not query.startswith(("http://", "https://")):
        # No URL available — downgrade to image search
        strategy = "serpapi_bing_images" if profile.get("needsEvidence") else "brave_image_search"
        import_mode = "image"
        placement = "top-card"
        motion = "static" if profile.get("needsEvidence") else motion
    return {
        "sceneIndex": index,
        "line": line,
        "visual": visual,
        "purpose": purpose,
        "strategy": strategy,
        "importMode": import_mode,
        "placement": placement,
        "searchMode": preferred_search_mode,
        "motionTreatment": motion,
        "query": query,
        "requiredTerms": required_terms,
        "excludedTerms": excluded_terms,
        "intentTerms": intent_terms,
        "sceneType": str(profile.get("sceneType") or "concept"),
        "overlayImportance": str(profile.get("overlayImportance") or "medium"),
        "sequencePriority": sequence_priority(profile, scene_index=index, total_scenes=max(1, total_scenes)),
        "acceptance": str(profile.get("acceptance") or "Use a scene asset that directly matches the line and visual note."),
        "reason": f"Scene intelligence fallback: {profile.get('sceneType') or 'concept'}",
        **_intent_structure_for_scene(
            scene,
            {
                "sceneType": str(profile.get("sceneType") or "concept"),
                "query": query,
                "acceptance": str(profile.get("acceptance") or ""),
            },
        ),
    }


def _fast_mode_defaults_for_strategy(strategy: str, fallback: dict[str, Any]) -> tuple[str, str, str]:
    normalized = str(strategy or "").lower()
    if normalized in {"gif_search", "pexels_video", "webpage_clip", "generated_motion_card", "veo_clip"}:
        import_mode = "clip"
    else:
        import_mode = "image"
    if normalized == "gif_search":
        motion = "graphic-motion"
    elif normalized == "veo_clip":
        motion = "cinematic-motion"
    elif normalized == "webpage_clip":
        motion = "screen-flow"
    elif normalized in {"webpage_capture", "generated_data_visual", "skip"}:
        motion = "static"
    else:
        motion = str(fallback.get("motionTreatment") or "gentle-push")
    placement = "top-card"
    return import_mode, placement, motion


def _apply_fast_mode_strategy_consistency(
    directive: dict[str, Any],
    *,
    topic_product_root: str,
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
    explicit_cta = _is_explicit_cta_scene_blob(scene_blob)
    mechanism_explainer = _is_mechanism_explainer_scene_blob(scene_blob)
    product_bridge = _is_product_bridge_scene_blob(scene_blob)
    needs_real_product_ui = _scene_needs_real_product_ui(scene_blob)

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

    if scene_type in {"cta", "product_demo"} and product_bridge and not _scene_mentions_product(directive, product_root):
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

    if scene_type == "product_demo" and not needs_real_product_ui and not _scene_mentions_product(directive, product_root):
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


def _is_ai_mode(scene_engine_mode: str) -> bool:
    return str(scene_engine_mode or "").lower().strip() in {"ai", "viral-ai", "max"}


def _is_screen_punchline_scene_blob(scene_blob: str) -> bool:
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


def _ai_mode_quoted_text(scene_blob: str) -> str:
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
    quoted = _quoted_terms(scene_blob)
    if quoted:
        return str(quoted[0]).strip()
    match = re.search(
        r"(?:typed query|typed text|query says|search bar .*? says|prompt .*? says)\s+([a-z0-9$? !,'\".-]{6,100})",
        str(scene_blob or ""),
        flags=re.IGNORECASE,
    )
    return " ".join(str(match.group(1) or "").split()).strip() if match else ""


def _ai_mode_screen_punchline_prompt(scene: dict[str, Any], directive: dict[str, Any]) -> str:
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
    quoted_text = _ai_mode_quoted_text(scene_blob)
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


def _ai_mode_concept_prompt(scene: dict[str, Any], directive: dict[str, Any]) -> str:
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
        visual = _fallback_visual_intent(scene)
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


def _scene_has_named_product_ui(scene_blob: str) -> bool:
    blob = str(scene_blob or "").lower()
    if not _scene_needs_real_product_ui(blob):
        return False
    return bool(resolve_product_mention(blob))


def _is_ai_mode_comedy_hook_blob(scene_blob: str, scene_index: int) -> bool:
    if not _is_hook_zone(scene_index):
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


def _is_ai_mode_synthetic_concept_blob(scene_blob: str, scene_index: int) -> bool:
    blob = str(scene_blob or "").lower()
    if _is_explicit_cta_scene_blob(blob):
        return False
    if _is_screen_punchline_scene_blob(blob):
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
    if _is_hook_zone(scene_index) and any(signal in blob for signal in ("google is dead", "search is just ads", "ads and fake")):
        return True
    return False


def _is_ai_mode_product_recommendation_blob(scene_blob: str) -> bool:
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
            "can’t fake",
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


def _ai_mode_hook_prompt(scene: dict[str, Any], directive: dict[str, Any]) -> str:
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


def _apply_ai_mode_strategy_consistency(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic: str,
    topic_product_root: str,
    scene_index: int = -1,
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
    explicit_cta = _is_explicit_cta_scene_blob(blob)
    needs_real_ui = _scene_needs_real_product_ui(blob)
    product_recommendation = _is_ai_mode_product_recommendation_blob(blob)
    comedy_hook = _is_ai_mode_comedy_hook_blob(blob, scene_index)
    screen_punchline = _is_screen_punchline_scene_blob(blob) or visual_form == "screen_punchline"
    synthetic_concept = _is_ai_mode_synthetic_concept_blob(blob, scene_index)
    scene_product_root = (
        _scene_product_root(topic, scene, updated)
        or (_resolve_official_product_root_by_search(topic, scene, updated) if (needs_real_ui or product_recommendation or scene_type == "product_demo") else "")
    )
    topic_root = str(topic_product_root or "").strip()
    can_use_topic_root = bool(
        topic_root
        and (
            scene_type in {"cta", "product_demo"}
            or intent_subtype in {"cta", "product_demo"}
            or _scene_mentions_product(scene, topic_root)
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
        prompt = _ai_mode_hook_prompt(scene, updated)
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
        prompt = _ai_mode_screen_punchline_prompt(scene, updated)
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
        prompt = _ai_mode_concept_prompt(scene, updated)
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
            prompt = _ai_mode_concept_prompt(scene, updated)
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
            updated["query"] = _product_demo_search_query(topic, scene, updated)
            updated["importMode"] = "image"
            updated["searchMode"] = "none"
            updated["motionTreatment"] = "static"
            updated["reason"] = "AI mode could not resolve an official host, so the product demo stays pending instead of using image-search fallback."
        else:
            prompt = _ai_mode_concept_prompt(scene, updated)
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
        if product_root and _scene_mentions_product(scene, product_root):
            updated["query"] = product_root if not _is_http_url(str(updated.get("query") or "")) else str(updated.get("query") or "")
            updated["officialProductRoot"] = product_root
            updated["strategy"] = "webpage_capture"
            updated["importMode"] = "image"
            updated["searchMode"] = "none"
            updated["motionTreatment"] = "static"
            updated["reason"] = "AI mode keeps proof scenes on real URL capture when a product page is resolvable."
        elif not _is_http_url(str(updated.get("query") or "")):
            updated["strategy"] = "gpt_search"
            updated["query"] = _tool_ready_query(scene, updated, strategy="gpt_search", topic=topic)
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
        updated["query"] = _reaction_media_query(scene, updated, topic=topic)
        updated["reason"] = "AI mode keeps true animated reactions dynamic, but only for actual reaction beats."
        return updated

    prompt = _ai_mode_concept_prompt(scene, updated)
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


def _plan_directives_ai(
    *,
    topic: str,
    plan: dict[str, Any],
    project_mode: str,
    search_mode: str,
    uploaded_assets: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    directives = _plan_directives_fast_semantic(
        topic=topic,
        plan=plan,
        project_mode=project_mode,
        search_mode=search_mode,
        uploaded_assets=uploaded_assets,
    )
    scenes = list(plan.get("scenes") or [])
    topic_product_root = _topic_product_root(topic)
    final_directives: list[dict[str, Any]] = []
    for index, directive in enumerate(directives):
        scene = scenes[index] if index < len(scenes) else {}
        updated = dict(directive)
        updated["sceneEngineMode"] = "ai"
        updated = _apply_ai_mode_strategy_consistency(
            scene,
            updated,
            topic=topic,
            topic_product_root=topic_product_root,
            scene_index=index,
        )
        updated = _enforce_tool_contract(scene, updated, topic=topic)
        updated = _normalize_skip_contract(updated)
        updated = _build_execution_plan(scene, updated, topic=topic)
        final_directives.append(updated)
    return _rebalance_gif_sequence(
        _normalize_directive_sequence(final_directives),
        scenes,
        topic=topic,
        project_mode=project_mode,
    )


def _viral_query_for_strategy(scene: dict[str, Any], strategy: str) -> str:
    queries = scene.get("directorQueries") if isinstance(scene.get("directorQueries"), dict) else {}
    strategy_key = {
        "generated_ai_image": "ai_image",
        "generated_data_visual": "ai_image",
        "gif_search": "gif_search",
        "pexels_photo": "pexels_photo",
        "pexels_video": "pexels_video",
        "brave_image_search": "brave_image_search",
        "serpapi_bing_images": "serpapi_bing_images",
        "gpt_search": "gpt_search",
        "webpage_capture": "page_capture",
        "webpage_clip": "page_capture",
    }.get(str(strategy or "").lower())
    return str(queries.get(strategy_key or "") or "").strip()


def _plan_directives_viral_ai(
    *,
    topic: str,
    plan: dict[str, Any],
    project_mode: str,
    search_mode: str,
    uploaded_assets: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    directives = _plan_directives_ai(
        topic=topic,
        plan=plan,
        project_mode=project_mode,
        search_mode=search_mode,
        uploaded_assets=uploaded_assets,
    )
    scenes = list(plan.get("scenes") or [])
    updated_directives: list[dict[str, Any]] = []
    for index, directive in enumerate(directives):
        scene = scenes[index] if index < len(scenes) else {}
        updated = dict(directive)
        updated["sceneEngineMode"] = "viral-ai"
        lane = str(scene.get("viralLane") or "").strip()
        purpose = str(scene.get("scenePurpose") or "").strip()
        if lane:
            updated["viralLane"] = lane
        if purpose:
            updated["viralScenePurpose"] = purpose
        query = _viral_query_for_strategy(scene, str(updated.get("strategy") or ""))
        if query:
            updated["query"] = query
            updated["targetVisual"] = query
            updated["visualIntent"] = query
            updated["reason"] = f"Viral AI used script critic query for {lane or purpose or 'this scene'}."
        updated_directives.append(updated)
    return _rebalance_gif_sequence(
        _normalize_directive_sequence(updated_directives),
        scenes,
        topic=topic,
        project_mode=project_mode,
    )


def _max_mode_capability_map() -> list[dict[str, Any]]:
    return [
        {
            "id": "veo",
            "name": "Veo",
            "role": "realistic_generated_video",
            "bestFor": "cinematic B-roll, human action, product-world scenes, image-to-video keyframes, impossible-to-capture moments",
            "avoidFor": "hard proof, fake evidence, exact product UI that should come from a real URL",
            "outputs": ["video_clip"],
        },
        {
            "id": "hyperframes_html",
            "name": "HyperFrames / HTML composition",
            "role": "agentic_html_video_composition",
            "bestFor": "animated UI layouts, website flythroughs, CTA screens, list cards, brand frames, explainers with precise text",
            "avoidFor": "verbatim proof unless backed by a real captured source",
            "outputs": ["html_motion", "video_clip", "transparent_overlay"],
        },
        {
            "id": "gsap",
            "name": "GSAP",
            "role": "timeline_web_animation",
            "bestFor": "text reveals, card motion, SVG/UI timelines, scroll/zoom/cursor choreography, website callouts",
            "avoidFor": "standalone evidence generation",
            "outputs": ["html_motion", "overlay_animation"],
        },
        {
            "id": "animotion_mcp",
            "name": "Animotion MCP",
            "role": "css_animation_assistant",
            "bestFor": "quick HTML/CSS motion, icon transitions, microinteractions, kinetic text",
            "avoidFor": "complex long-form character animation",
            "outputs": ["html_motion", "css_animation"],
        },
        {
            "id": "remotion",
            "name": "Remotion",
            "role": "react_video_template_engine",
            "bestFor": "deterministic branded templates, reusable scene systems, data cards, CTA scenes, layered edit timelines",
            "avoidFor": "photorealistic footage generation",
            "outputs": ["video_clip", "composition"],
        },
        {
            "id": "manim",
            "name": "Manim",
            "role": "precise_explainer_animation",
            "bestFor": "math, algorithms, diagrams, mechanism explainers, structured reasoning visuals",
            "avoidFor": "comedy reaction or product homepage capture",
            "outputs": ["video_clip", "diagram_animation"],
        },
        {
            "id": "revideo_motion_canvas",
            "name": "Revideo / Motion Canvas",
            "role": "programmatic_motion_design",
            "bestFor": "code-driven motion graphics, split-screen explainers, animated UI systems, complex TypeScript timelines",
            "avoidFor": "real-world photographic proof",
            "outputs": ["video_clip", "motion_graphics"],
        },
        {
            "id": "threejs",
            "name": "Three.js",
            "role": "webgl_3d_scene",
            "bestFor": "3D hooks, AI networks, product spaces, data worlds, dramatic transitions",
            "avoidFor": "simple screenshots or factual proof",
            "outputs": ["video_clip", "interactive_scene_capture"],
        },
        {
            "id": "lottie",
            "name": "Lottie",
            "role": "lightweight_vector_motion",
            "bestFor": "icons, loading states, logo reveals, small abstract motion accents",
            "avoidFor": "main scene footage by itself",
            "outputs": ["overlay_animation", "transparent_motion"],
        },
        {
            "id": "rive",
            "name": "Rive",
            "role": "stateful_vector_character_motion",
            "bestFor": "expressive vector characters, state-machine UI, reusable mascot reactions",
            "avoidFor": "realistic photographic scenes",
            "outputs": ["overlay_animation", "character_motion"],
        },
        {
            "id": "real_web_capture",
            "name": "URL screenshot capture",
            "role": "truthful_web_screenshot",
            "bestFor": "official product homepages, real dashboards, proof pages, evidence screenshots",
            "avoidFor": "jokes, fake screenshots, abstract concepts, reaction beats",
            "outputs": ["image_asset"],
        },
        {
            "id": "webpage_clip",
            "name": "URL webpage clip",
            "role": "truthful_web_recording",
            "bestFor": "CTA scenes, short product flythroughs, landing page motion, real website proof",
            "avoidFor": "unresolved product names or non-web concepts",
            "outputs": ["video_clip"],
        },
        {
            "id": "gpt_image_2",
            "name": "GPT Image 2",
            "role": "precise_realistic_image_generation",
            "bestFor": "concepts, comedy hooks, realistic fake screenshots, search bars, UI punchlines, thumbnails, keyframes for Veo",
            "avoidFor": "hard proof or pretending to be a real product page",
            "outputs": ["image_asset", "keyframe"],
        },
        {
            "id": "nano_banana",
            "name": "Nano Banana",
            "role": "image_generation_or_editing_backup",
            "bestFor": "image variants, edits, fallback keyframes, realistic concept visuals when GPT Image is unavailable",
            "avoidFor": "hard proof fabrication",
            "outputs": ["image_asset", "keyframe"],
        },
        {
            "id": "gif_reaction",
            "name": "GIF reaction",
            "role": "short_retention_motion",
            "bestFor": "true emotional reaction beats, especially hook/front-half moments that need energy",
            "avoidFor": "product demos, proof, fake screenshots, real UI scenes",
            "outputs": ["gif_or_short_clip"],
        },
        {
            "id": "overlay_compositor",
            "name": "Overlay compositor",
            "role": "editorial_layering",
            "bestFor": "arrows, highlights, cursor paths, zooms, callouts, captions, freeze frames, SFX-synced hits",
            "avoidFor": "replacing the required primary visual",
            "outputs": ["render_instructions", "overlay_animation"],
        },
    ]


def _max_capability_ids() -> list[str]:
    return [str(item.get("id") or "") for item in _max_mode_capability_map()]


def _max_mode_scene_blob(scene: dict[str, Any], directive: dict[str, Any]) -> str:
    return " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            directive.get("sceneMeaning"),
            directive.get("visualIntent"),
            directive.get("targetVisual"),
            directive.get("query"),
            directive.get("acceptance"),
        )
    ).strip()


def _infer_max_video_category(
    topic: str,
    plan: dict[str, Any],
    *,
    project_mode: str,
    production_context: dict[str, Any],
) -> str:
    scenes = list((plan or {}).get("scenes") or [])
    blob = " ".join(
        str(value or "")
        for value in (
            topic,
            project_mode,
            production_context.get("inputMode"),
            production_context.get("styleId"),
            production_context.get("backgroundName"),
            production_context.get("characterId"),
            production_context.get("characterName"),
            " ".join(str(scene.get("line") or "") for scene in scenes[:4]),
            " ".join(str(scene.get("visual") or "") for scene in scenes[:4]),
        )
    ).lower()
    if "minecraft" in blob or "gameplay" in blob:
        return "minecraft_character_explainer"
    if "avatar" in blob or "talking head" in blob or "ugc" in blob:
        return "avatar_or_talking_head"
    if str(production_context.get("inputMode") or "").lower() == "reference":
        return "reference_remix"
    if project_mode == "ad":
        return "soft_ad_product_story"
    if any(token in blob for token in ("website", "app", "software", "dashboard", "saas", "ai tool", "tool")):
        return "software_or_tool_explainer"
    return "character_explainer"


def _build_max_production_context(
    *,
    topic: str,
    plan: dict[str, Any],
    project_mode: str,
    production_context: dict[str, Any] | None,
) -> dict[str, Any]:
    context = dict(production_context or {})
    context.setdefault("projectMode", project_mode)
    context.setdefault("inputMode", "topic")
    context.setdefault("styleId", "educational")
    context.setdefault("durationId", "30")
    context.setdefault("durationSeconds", 30)
    context.setdefault("backgroundIndex", 0)
    context.setdefault("backgroundName", "")
    context.setdefault("characterId", "peter")
    context.setdefault("characterName", str(context.get("characterId") or "peter"))
    context.setdefault("referenceAudioMode", "paced")
    context.setdefault("soundEffectsEnabled", True)
    context["videoCategory"] = _infer_max_video_category(
        topic,
        plan,
        project_mode=project_mode,
        production_context=context,
    )
    context["formatInstruction"] = (
        "Use the selected project mode, input mode, duration target, background, and character setup when choosing tools. "
        "Minecraft/background-character videos should favor clear overlays and in-world energy; avatar/talking-head videos should keep B-roll supportive; "
        "software/product ads should prioritize real UI, product state, CTA clarity, and motion callouts."
    )
    return context


def _max_mode_candidates_for_scene(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic: str,
) -> list[dict[str, Any]]:
    scene_type = str(directive.get("sceneType") or "").lower()
    visual_form = str(directive.get("visualForm") or "").lower()
    strategy = str(directive.get("strategy") or "").lower()
    official_root = str(directive.get("officialProductRoot") or _scene_product_root(topic, scene, directive) or "").strip()
    scene_blob = _max_mode_scene_blob(scene, directive).lower()
    candidates: list[dict[str, Any]] = []

    if scene_type == "cta":
        candidates.append(
            {
                "rank": 1,
                "tool": "webpage_clip",
                "input": official_root or str(directive.get("query") or ""),
                "purpose": "record the real CTA page and add cursor/zoom/callout motion",
                "requires": ["real_url"],
            }
        )
        candidates.append(
            {
                "rank": 2,
                "tool": "hyperframes_html",
                "input": "official capture plus CTA overlay composition",
                "purpose": "turn the real page into a polished ad end-card without inventing product claims",
                "requires": ["real_capture"],
            }
        )
    elif scene_type == "product_demo":
        candidates.append(
            {
                "rank": 1,
                "tool": "real_web_capture",
                "input": official_root or str(directive.get("query") or ""),
                "purpose": "capture the official product page or UI state first",
                "requires": ["official_url"],
            }
        )
        candidates.append(
            {
                "rank": 2,
                "tool": "webpage_clip",
                "input": official_root or str(directive.get("query") or ""),
                "purpose": "use a short real screen recording when the scene benefits from product motion",
                "requires": ["official_url"],
            }
        )
        candidates.append(
            {
                "rank": 3,
                "tool": "overlay_compositor",
                "input": "real capture asset",
                "purpose": "add highlights, arrows, zoom, and readable callouts over the capture",
                "requires": ["real_capture"],
            }
        )
    elif scene_type == "proof":
        candidates.append(
            {
                "rank": 1,
                "tool": "real_web_capture",
                "input": str(directive.get("query") or official_root or ""),
                "purpose": "use only real URL-backed evidence for hard proof",
                "requires": ["real_url"],
            }
        )
        candidates.append(
            {
                "rank": 2,
                "tool": "overlay_compositor",
                "input": "real proof asset",
                "purpose": "highlight the exact claim area; do not generate replacement proof",
                "requires": ["real_capture"],
            }
        )
    elif scene_type == "reaction" or visual_form == "reaction":
        candidates.append(
            {
                "rank": 1,
                "tool": "gif_reaction",
                "input": str(directive.get("query") or _reaction_media_query(scene, directive, topic=topic)),
                "purpose": "add one of the limited high-energy reaction beats",
                "requires": ["true_reaction_intent"],
            }
        )
        candidates.append(
            {
                "rank": 2,
                "tool": "veo",
                "input": str(directive.get("visualIntent") or directive.get("targetVisual") or scene.get("visual") or scene.get("line") or ""),
                "purpose": "generate a custom realistic reaction clip if GIF search cannot match the exact emotion",
                "requires": ["generated_video_allowed"],
            }
        )
    elif visual_form == "screen_punchline" or _is_screen_punchline_scene_blob(scene_blob):
        candidates.append(
            {
                "rank": 1,
                "tool": "gpt_image_2",
                "input": str(directive.get("query") or directive.get("visualIntent") or scene.get("visual") or ""),
                "purpose": "make a realistic fake screenshot with exact readable text",
                "requires": ["synthetic_label", "no_real_logo_if_unneeded"],
            }
        )
        candidates.append(
            {
                "rank": 2,
                "tool": "hyperframes_html",
                "input": "generated screenshot plus kinetic annotation",
                "purpose": "animate the fake UI moment while keeping the message readable",
                "requires": ["generated_keyframe"],
            }
        )
    elif any(token in scene_blob for token in ("algorithm", "math", "diagram", "pipeline", "workflow", "mechanism", "how it works")):
        candidates.append(
            {
                "rank": 1,
                "tool": "manim",
                "input": str(directive.get("visualIntent") or scene.get("visual") or scene.get("line") or ""),
                "purpose": "explain the mechanism with precise diagram animation",
                "requires": ["structured_explainer"],
            }
        )
        candidates.append(
            {
                "rank": 2,
                "tool": "revideo_motion_canvas",
                "input": "diagram storyboard",
                "purpose": "turn the explanation into a polished motion-design sequence",
                "requires": ["scripted_timeline"],
            }
        )
    else:
        candidates.append(
            {
                "rank": 1,
                "tool": "gpt_image_2",
                "input": str(directive.get("query") or directive.get("visualIntent") or scene.get("visual") or scene.get("line") or ""),
                "purpose": "create an exact controllable concept/keyframe visual",
                "requires": ["synthetic_visual_allowed"],
            }
        )
        candidates.append(
            {
                "rank": 2,
                "tool": "veo",
                "input": str(directive.get("visualIntent") or directive.get("targetVisual") or scene.get("visual") or scene.get("line") or ""),
                "purpose": "turn the best keyframe or prompt into a short cinematic clip when motion would improve retention",
                "requires": ["generated_video_allowed"],
            }
        )
        candidates.append(
            {
                "rank": 3,
                "tool": "hyperframes_html",
                "input": "scene copy plus visual key elements",
                "purpose": "build kinetic text/cards/UI animation if the idea needs precise layout instead of footage",
                "requires": ["layout_or_text_precision"],
            }
        )

    if strategy == "generated_ai_image" and not any(item.get("tool") == "gpt_image_2" for item in candidates):
        candidates.append(
            {
                "rank": len(candidates) + 1,
                "tool": "gpt_image_2",
                "input": str(directive.get("query") or directive.get("visualIntent") or ""),
                "purpose": "respect the current AI-mode decision when generation is already the safest primary visual",
                "requires": ["synthetic_visual_allowed"],
            }
        )
    if strategy == "veo_clip":
        if not any(item.get("tool") == "veo" for item in candidates):
            candidates.insert(
                0,
                {
                    "rank": 1,
                    "tool": "veo",
                    "input": str(directive.get("query") or directive.get("visualIntent") or scene.get("visual") or scene.get("line") or ""),
                    "purpose": "generate the primary high-retention motion clip selected by Max mode",
                    "requires": ["generated_video_allowed"],
                },
            )
        candidates = sorted(candidates, key=lambda item: 0 if item.get("tool") == "veo" else int(item.get("rank") or 99))
        for rank, item in enumerate(candidates, start=1):
            item["rank"] = rank
    return candidates


def _build_max_visual_recipe(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    index: int,
    topic: str,
    max_context: dict[str, Any],
) -> dict[str, Any]:
    scene_type = str(directive.get("sceneType") or "concept").lower()
    strategy = str(directive.get("strategy") or "").lower()
    motion_treatment = str(directive.get("motionTreatment") or "static")
    candidate_plan = _max_mode_candidates_for_scene(scene, directive, topic=topic)
    return {
        "mode": "max",
        "sceneIndex": index,
        "videoCategory": str(max_context.get("videoCategory") or ""),
        "sceneType": scene_type,
        "baselineStrategy": strategy,
        "creativeGoal": str(directive.get("visualIntent") or directive.get("targetVisual") or scene.get("visual") or scene.get("line") or ""),
        "availableCapabilities": _max_mode_capability_map(),
        "candidatePlan": candidate_plan,
        "layerPlan": {
            "baseLayer": candidate_plan[0] if candidate_plan else {"tool": strategy or "skip"},
            "motionLayer": {
                "preferredTreatment": motion_treatment,
                "allowedTools": ["gsap", "remotion", "hyperframes_html", "revideo_motion_canvas", "lottie", "overlay_compositor"],
                "instruction": "Add motion when it clarifies or raises retention; keep text readable and scene intent obvious.",
            },
            "overlayLayer": {
                "allowedTools": ["overlay_compositor", "gsap", "lottie"],
                "instruction": "Use callouts, arrows, zooms, cursor paths, SFX hits, and character timing when they improve comprehension.",
            },
        },
        "truthPolicy": (
            "Product demos, CTA pages, and hard proof must be backed by real URL capture/clip. "
            "GPT Image, Nano Banana, Veo, GSAP, Remotion, Manim, Revideo, Three.js, Lottie, and Rive are allowed for concepts, fake UI jokes, explainers, and motion, "
            "but they must not fabricate factual proof or pretend to be a real captured product page."
        ),
        "categoryInstruction": str(max_context.get("formatInstruction") or ""),
        "judgeCriteria": [
            "Does the visual serve the scene purpose, not just contain a matching keyword?",
            "Is the chosen tool family appropriate for product/proof/concept/reaction?",
            "If text is visible, is it readable in 9:16?",
            "Does motion improve clarity or retention without covering the character/subtitle?",
            "For product/proof, is the source real and official enough?",
        ],
    }


def _max_mode_prefers_veo(scene: dict[str, Any], directive: dict[str, Any], *, index: int) -> bool:
    scene_type = str(directive.get("sceneType") or "").lower().strip()
    visual_form = str(directive.get("visualForm") or "").lower().strip()
    strategy = str(directive.get("strategy") or "").lower().strip()
    if scene_type in {"product_demo", "cta", "proof", "brand_compare", "brand_focus"}:
        return False
    if visual_form in {"screen_punchline", "product_ui", "cta_page", "developer_workflow"}:
        return False
    scene_blob = _max_mode_scene_blob(scene, directive).lower()
    if _is_screen_punchline_scene_blob(scene_blob) or _scene_needs_real_product_ui(scene_blob) or _is_explicit_cta_scene_blob(scene_blob):
        return False
    if scene_type == "reaction" or visual_form == "reaction":
        return False
    if scene_type == "transition":
        return True
    if scene_type == "concept" and strategy in {"generated_ai_image", "pexels_video", "brave_image_search", "serpapi_bing_images", "skip"}:
        return True
    return _is_hook_zone(index) and strategy not in {"webpage_capture", "webpage_clip", "generated_data_visual"}


def _apply_max_veo_strategy_if_useful(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    index: int,
    topic: str,
) -> dict[str, Any]:
    if not _max_mode_prefers_veo(scene, directive, index=index):
        return directive
    updated = dict(directive)
    query = str(updated.get("targetVisual") or updated.get("visualIntent") or updated.get("query") or scene.get("visual") or scene.get("line") or "").strip()
    updated["strategy"] = "veo_clip"
    updated["query"] = query
    updated["importMode"] = "clip"
    updated["searchMode"] = "none"
    updated["placement"] = "top-card"
    updated["motionTreatment"] = "cinematic-motion"
    updated["fallbackStrategy"] = "gif_search" if str(updated.get("sceneType") or "").lower() == "reaction" else "generated_ai_image"
    updated["fallbackQuery"] = query
    updated["reason"] = (
        "Max mode promoted this eligible concept/reaction beat to Comfly Veo 3.1 video because motion should outperform still/search media."
    )
    updated["executionToolFit"] = "veo_clip uses Comfly Veo 3.1 for high-retention generated motion; real proof/product scenes remain URL-bound."
    updated["executionRewriteReason"] = "Max mode selected Veo 3.1 as the primary motion generator for this non-proof scene."
    return _build_execution_plan(scene, updated, topic=topic)


def _apply_max_mode_directive(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    index: int,
    topic: str,
    max_context: dict[str, Any],
) -> dict[str, Any]:
    updated = dict(directive)
    updated["sceneEngineMode"] = "max"
    updated["maxMode"] = True
    updated = _apply_max_veo_strategy_if_useful(scene, updated, index=index, topic=topic)
    updated["productionContext"] = dict(max_context)
    updated["availableCapabilityIds"] = _max_capability_ids()
    updated["visualRecipe"] = _build_max_visual_recipe(
        scene,
        updated,
        index=index,
        topic=topic,
        max_context=max_context,
    )
    updated["executionRewriteReason"] = (
        str(updated.get("executionRewriteReason") or "").strip()
        or "Max mode exposes the full production tool map while preserving AI-mode truth and URL rules."
    )
    updated["directorInstruction"] = (
        "This scene is being planned in Max mode. Pick the best visual stack for the detected video category, "
        "including generated video, HTML/GSAP/Remotion motion, real web capture, AI image keyframes, GIF reactions, overlays, and SFX when appropriate."
    )
    return updated


def _plan_directives_max(
    *,
    topic: str,
    plan: dict[str, Any],
    project_mode: str,
    search_mode: str,
    uploaded_assets: list[dict[str, Any]],
    production_context: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    base_directives = _plan_directives_ai(
        topic=topic,
        plan=plan,
        project_mode=project_mode,
        search_mode=search_mode,
        uploaded_assets=uploaded_assets,
    )
    scenes = list(plan.get("scenes") or [])
    max_context = _build_max_production_context(
        topic=topic,
        plan=plan,
        project_mode=project_mode,
        production_context=production_context,
    )
    max_directives: list[dict[str, Any]] = []
    for index, directive in enumerate(base_directives):
        scene = scenes[index] if index < len(scenes) else {}
        max_directives.append(
            _apply_max_mode_directive(
                scene,
                directive,
                index=index,
                topic=topic,
                max_context=max_context,
            )
        )
    return max_directives


def _resolved_strategy_from_asset(
    directive: dict[str, Any],
    asset: dict[str, Any],
    *,
    decision_source: str,
) -> str:
    original = str(directive.get("strategy") or "").lower()
    filename = str(asset.get("filename") or "").lower()
    media_type = str(asset.get("mediaType") or "").lower()
    provider = str(asset.get("provider") or "").lower()
    source = str(decision_source or asset.get("sourceUrl") or "").lower()
    if source.startswith("generated:ai_data_visual") or filename.startswith("data_visual_"):
        return "generated_data_visual"
    if source.startswith("generated:deterministic_fallback"):
        return "generated_data_visual"
    if source.startswith("comfly:veo") or filename.startswith("veo_"):
        return "veo_clip"
    if source.startswith("generated:ai_image") or source.startswith("vectorengine:") or filename.startswith("generated_"):
        return "generated_ai_image"
    if filename.endswith("_clip.mp4") or filename.endswith("_clip.webm"):
        return "webpage_clip"
    if filename.startswith("capture_") and media_type.startswith("image/"):
        return "webpage_capture"
    if provider == "tenor":
        return "gif_search"
    if provider == "pexels" and media_type.startswith("video/"):
        return "pexels_video"
    if provider == "pexels" and media_type.startswith("image/"):
        return "pexels_photo"
    if original:
        return original
    return "webpage_clip" if media_type.startswith("video/") else "webpage_capture"


def _plan_directives_fast_semantic(
    *,
    topic: str,
    plan: dict[str, Any],
    project_mode: str,
    search_mode: str,
    uploaded_assets: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    scenes = list(plan.get("scenes") or [])
    if not scenes:
        return []

    fallback_profiles = [
        _fallback_directive(
            scene,
            index,
            topic=topic,
            total_scenes=len(scenes),
            project_mode=project_mode,
            search_mode=search_mode,
            uploaded_assets=uploaded_assets,
        )
        for index, scene in enumerate(scenes)
    ]
    topic_product_root = _topic_product_root(topic)
    scene_blocks = "\n\n".join(
        [
            "\n".join(
                [
                    f"Scene index {index}",
                    f"Line: {str(scene.get('line') or '').strip()}",
                    f"Visual note: {str(scene.get('visual') or '').strip()}",
                    f"Purpose: {str(scene.get('purpose') or '').strip()}",
                ]
            )
            for index, scene in enumerate(scenes)
        ]
    )
    prompt = f"""
You are the visual director for a short-form vertical video (9:16, Minecraft parkour background, Family Guy characters Peter and Stewie are already on screen as speakers).

Your job is NOT to execute tools. Your job is to understand the line in context and describe the right visual as clearly as possible.

For each scene, think in two steps:

STEP 1 — INTENT: Read the line in the full context of the script. Ask yourself: what does the speaker want the audience to FEEL or UNDERSTAND at this moment?
- Is this line narrating an experience or emotion? → The audience needs an empathetic, visceral image.
- Is this line proving a fact, comparing numbers, or presenting evidence? → The audience needs to see the proof.
- Is this line showcasing a specific product, website, or interface? → The audience needs to see the real thing.
- Is this line a call to action? → The audience needs to see where to go.
- If this line is explaining HOW the model works, visualise the mechanism. Do NOT jump to the product website.
- If this line is about developers building on top of AI, visualise builder workflow, code, API calls, or shipping product. This is a bridge scene, not automatically a CTA.

STEP 2 — PICTURE: Based on that intent, what single image or clip should appear on screen? Describe it concretely. Do not describe the characters — they are already there.

Important:
- Do not keyword-match. Understand the meaning, metaphor, and emotional beat.
- Numbers and dollar amounts do NOT automatically mean charts. "$4,000 on API tokens" in a story can still be a reaction moment.
- A product website should appear only when the line truly needs the real UI or a true CTA destination.
- Do not force a visual onto every line. A clean no-overlay beat is often better than weak media.
- Peter and Stewie are already on screen. Never put their names in any visual description.
- You may recommend a tool, but the execution director will make the final tool decision.

Return strict JSON:
{{
  "scenes": [
    {{
      "sceneIndex": 0,
      "sceneMeaning": "one short sentence describing the true visual meaning",
      "visualIntent": "what should be shown on screen",
      "targetVisual": "the exact visual to execute",
      "mustHaveElements": ["what must be visible"],
      "mustNotHaveElements": ["what would make the result wrong"],
      "visualForm": "concept_visual|developer_workflow|scale_visual|page|product_ui|cta_page|reaction",
      "pageState": "none|homepage_brand|answer_result_page|editor_workspace|generation_progress|dashboard_view|product_ui",
      "evidenceType": "semantic_visual|real_product_ui|real_ui_with_citations|external_proof",
      "compositionType": "single|split_screen|before_after",
      "preferredTool": "optional rough suggestion only",
      "toolWhy": "optional one line about what kind of tool would fit",
      "requiredTerms": ["optional exact entities"],
      "excludedTerms": ["optional exclusions"],
      "acceptance": "what counts as a good result",
      "reason": "why this scene should look like this"
    }}
  ]
}}

Topic: {topic}
Project mode: {project_mode}
Official product root: {topic_product_root or "none"}

Scenes:
{scene_blocks}
""".strip()

    planned: dict[int, dict[str, Any]] = {}
    try:
        parsed = _director_reasoning_json(
            messages=[
                {
                    "role": "system",
                    "content": "You are a visual director. Understand the scene and describe the exact picture. Do not execute tools. Return exact JSON only.",
                },
                {"role": "user", "content": prompt},
            ],
            temperature=0.8,
            request_timeout=180,
            deadline_seconds=195,
            retries=0,
            log_label="fast_semantic_director",
        )
        planned = {
            int(item.get("sceneIndex")): dict(item)
            for item in list(parsed.get("scenes") or [])
            if isinstance(item, dict) and isinstance(item.get("sceneIndex"), int)
        }
        log.info("fast_semantic_director planned=%d/%d scenes via LLM", len(planned), len(scenes))
    except VisualDirectorError as exc:
        log.warning("fast_semantic_director LLM failed, using fallback: %s", exc)
        planned = {}

    final_directives: list[dict[str, Any]] = []
    for index, scene in enumerate(scenes):
        fallback = dict(fallback_profiles[index])
        llm = dict(planned.get(index) or {})
        directive = dict(fallback)
        directive["line"] = str(scene.get("line") or fallback.get("line") or "")
        directive["visual"] = str(scene.get("visual") or fallback.get("visual") or "")
        directive["purpose"] = str(scene.get("purpose") or fallback.get("purpose") or "")

        visual_director_suggested_tool = str(llm.get("preferredTool") or "").lower().strip()
        raw_strategy = str(fallback.get("strategy") or "skip").lower()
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
            "generated_motion_card",
            "skip",
        }
        if raw_strategy not in allowed_strategies:
            raw_strategy = str(fallback.get("strategy") or "skip")
        import_mode, placement, motion = _fast_mode_defaults_for_strategy(raw_strategy, fallback)

        directive["strategy"] = raw_strategy
        directive["importMode"] = import_mode
        directive["placement"] = placement
        directive["motionTreatment"] = motion
        directive["shouldOverlay"] = raw_strategy != "skip"
        if raw_strategy == "skip":
            directive["overlayImportance"] = "none"
            directive["sequenceNote"] = "clean beat"
        directive["query"] = _sanitize_fast_mode_query(
            raw_strategy,
            str(fallback.get("query") or _core_idea_query(scene, topic)).strip(),
            scene,
            topic,
        )
        directive["requiredTerms"] = [str(item).strip() for item in list(llm.get("requiredTerms") or fallback.get("requiredTerms") or []) if str(item).strip()]
        directive["excludedTerms"] = [str(item).strip() for item in list(llm.get("excludedTerms") or fallback.get("excludedTerms") or []) if str(item).strip()]
        directive["acceptance"] = str(llm.get("acceptance") or fallback.get("acceptance") or "Directly match the line meaning.")
        # LLM-provided fallback: if the primary strategy fails, try this instead
        directive["reason"] = str(llm.get("reason") or "Fast mode visual-director intent.")
        directive["visualDirectorSuggestedTool"] = (
            visual_director_suggested_tool if visual_director_suggested_tool in allowed_strategies else ""
        )
        directive["visualDirectorToolWhy"] = str(llm.get("toolWhy") or "").strip()
        directive["sceneMeaning"] = _neutralize_character_names(str(llm.get("sceneMeaning") or _fallback_scene_meaning(scene)))
        directive["visualIntent"] = _neutralize_character_names(str(llm.get("visualIntent") or _fallback_visual_intent(scene)))
        directive["targetVisual"] = _neutralize_character_names(
            str(
                llm.get("targetVisual")
                or directive.get("visualIntent")
                or _fallback_visual_intent(scene)
                or scene.get("visual")
                or ""
            )
        )
        directive["mustHaveElements"] = [str(item).strip() for item in list(llm.get("mustHaveElements") or []) if str(item).strip()]
        directive["mustNotHaveElements"] = [str(item).strip() for item in list(llm.get("mustNotHaveElements") or []) if str(item).strip()]
        directive["visualForm"] = str(llm.get("visualForm") or fallback.get("visualForm") or "")
        directive["pageState"] = str(llm.get("pageState") or "").strip()
        directive["evidenceType"] = str(llm.get("evidenceType") or "").strip()
        directive["compositionType"] = str(llm.get("compositionType") or "").strip()
        directive["searchMode"] = "none" if raw_strategy in {"generated_ai_image", "generated_data_visual", "veo_clip", "skip"} else ("web-first" if raw_strategy in {"webpage_capture", "webpage_clip", "gpt_search"} else "image-first")
        directive = _derive_fast_scene_contract(
            scene,
            directive,
            topic_product_root=topic_product_root,
        )
        directive["executionRewriteReason"] = (
            str(directive.get("executionRewriteReason") or "").strip()
            or "Fast mode used deterministic scene contract routing instead of waiting for per-scene execution LLM."
        )
        directive["executionToolFit"] = (
            str(directive.get("executionToolFit") or "").strip()
            or f"{str(directive.get('strategy') or 'skip')} selected by deterministic scene contract routing."
        )
        directive = _enforce_tool_contract(scene, directive, topic=topic)
        directive = _normalize_skip_contract(directive)
        directive = _build_execution_plan(scene, directive, topic=topic)
        strategy_after = str(directive.get("strategy") or "").lower()
        if not str(directive.get("executionRewriteReason") or "").strip():
            directive["executionRewriteReason"] = "Execution director kept the original tool/query because it already looked usable."
        if not str(directive.get("executionToolFit") or "").strip():
            directive["executionToolFit"] = f"{strategy_after or 'skip'} chosen as the current best tool family for this scene."
        import_mode, placement, motion = _fast_mode_defaults_for_strategy(strategy_after, fallback)
        directive["importMode"] = import_mode
        directive["placement"] = placement
        directive["motionTreatment"] = motion
        directive["searchMode"] = "none" if strategy_after in {"generated_ai_image", "generated_data_visual", "veo_clip", "skip"} else ("web-first" if strategy_after in {"webpage_capture", "webpage_clip", "gpt_search"} else "image-first")

        final_directives.append(directive)
    return _rebalance_gif_sequence(
        _normalize_directive_sequence(final_directives),
        scenes,
        topic=topic,
        project_mode=project_mode,
    )


def _plan_directives_fast(
    *,
    topic: str,
    plan: dict[str, Any],
    project_mode: str,
    search_mode: str,
    uploaded_assets: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    return _plan_directives_fast_semantic(
        topic=topic,
        plan=plan,
        project_mode=project_mode,
        search_mode=search_mode,
        uploaded_assets=uploaded_assets,
    )


def _plan_directives(
    *,
    topic: str,
    plan: dict[str, Any],
    project_mode: str,
    search_mode: str,
    uploaded_assets: list[dict[str, Any]],
    scene_engine_mode: str = "pro",
    production_context: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    normalized_scene_engine_mode = str(scene_engine_mode or "pro").lower()
    if normalized_scene_engine_mode == "fast":
        return _plan_directives_fast(
            topic=topic,
            plan=plan,
            project_mode=project_mode,
            search_mode=search_mode,
            uploaded_assets=uploaded_assets,
        )
    if normalized_scene_engine_mode == "ai":
        return _plan_directives_ai(
            topic=topic,
            plan=plan,
            project_mode=project_mode,
            search_mode=search_mode,
            uploaded_assets=uploaded_assets,
        )
    if normalized_scene_engine_mode == "viral-ai":
        return _plan_directives_viral_ai(
            topic=topic,
            plan=plan,
            project_mode=project_mode,
            search_mode=search_mode,
            uploaded_assets=uploaded_assets,
        )
    if normalized_scene_engine_mode == "max":
        return _plan_directives_max(
            topic=topic,
            plan=plan,
            project_mode=project_mode,
            search_mode=search_mode,
            uploaded_assets=uploaded_assets,
            production_context=production_context,
        )
    scenes = list(plan.get("scenes") or [])
    if not scenes:
        return []
    _active_palette = select_palette(scenes, topic=topic, project_mode=project_mode)
    fallback_profiles = [
        _fallback_directive(
            scene,
            index,
            topic=topic,
            total_scenes=len(scenes),
            project_mode=project_mode,
            search_mode=search_mode,
            uploaded_assets=uploaded_assets,
        )
        for index, scene in enumerate(scenes)
    ]
    sequenced_profiles = plan_sequence(fallback_profiles)
    narrative = "\n\n".join(_scene_blob(scene, index) for index, scene in enumerate(scenes))
    prompt = f"""
You are the visual director for a vertical short-form video pipeline (9:16, Minecraft background, Family Guy characters Stewie and Peter already on screen).

Your job: read every scene and decide EXACTLY which sourcing tool to call, what query to use, or whether the scene is stronger with no overlay. Pick the most specific, highest-signal option available. Do not default to generic strategies and do not force clutter into clean dialogue beats.

═══════════════════════════════════════════
AVAILABLE TOOLS — you must know all of these
═══════════════════════════════════════════

1. pexels_photo
   What: High-quality stock photos.
   Best at: Real people, emotion, offices, cities, newsy atmosphere, broad topic illustration, lifestyle context.
   Less good at: Exact brand visuals, exact dashboards, precise charts, exact named pages, fine-print evidence.
   importMode: image
   placement: top-card

2. pexels_video
   What: High-quality stock video clips.
   Best at: Motion, atmosphere, activity, momentum, working scenes, city movement, energy.
   Less good at: Precise product UI, precise brand proof, exact statistics.
   importMode: clip
   placement: top-card

3. webpage_capture
   What: Takes a browser screenshot of a specific URL.
   Best at: Real websites, app UI, dashboards, product pages, articles, rankings, exact visual evidence.
   Less good at: Pure emotion beats or generic concepts where no page matters.
   importMode: image
   placement: top-card
   NOTE: The query must be a real URL.

4. webpage_clip
   What: Records a scrolling browser clip of a specific URL.
   Best at: Product walkthroughs, page tours, long pages, article scrolls, showing interaction or exploration.
   Less good at: Static comparison moments where one clean frame is enough.
   importMode: clip
   placement: top-card
   NOTE: The query must be a real URL.

5. brave_image_search
   What: Brave image search across the open web.
   Best at: Brand images, public media images, entity-specific visuals, screenshots found on the web, exact company or product references.
   Less good at: Curated cinematic stock atmosphere.
   importMode: image
   placement: top-card

6. serpapi_bing_images
   What: Bing Images via SerpApi.
   Best at: Brand/entity image discovery, public company visuals, product-related imagery, alternate web image sourcing when other search feels thin.
   Less good at: Curated stock feel and exact webpage proof.
   importMode: image
   placement: top-card

7. gif_search
   What: Reaction-style moving media for emotional beats.
   Best at: Shock, confusion, celebration, laughter, chaos, emphasis.
   Less good at: Explaining facts, charts, pages, or exact brands.
   importMode: clip
   placement: top-card
   NOTE: Query the emotion or action visually, not the Family Guy character name.

8. generated_data_visual
   What: Deterministic generated data visual rendered by code, not a generic AI card.
   Best at: Exact dollar figures, named-company bar charts, range/spread arrows, simple category-vs-company concept graphics.
   Less good at: Real product UI, live proof pages, emotional reaction beats.
   importMode: image
   placement: top-card

9. generated_motion_card
   What: AI-generated animated text card.
   Best at: Last-resort abstract concepts only.
   Less good at: Nearly everything else.
   ⚠️  CRITICAL: Avoid this unless the scene is genuinely impossible to illustrate with a real page, real image, real product UI, real chart, real brand, or a clean empty beat.
       If the alternative is a weak or ugly generated card, prefer skip.
   importMode: clip
   placement: top-card

10. skip
   What: Leave this scene with no overlay media.
   Best at: Short dialogue beats, reaction moments where the characters already carry the scene, or places where extra media would add clutter.

═══════════════════════════════════════════
DECISION RULES
═══════════════════════════════════════════

- READ the scene line + visual note carefully. The visual note is the brief.
- MATCH the visual form, not just the topic.
- Prefer the tool whose strengths best match the scene. Use exact pages when the scene wants a page; use open-web image discovery when the scene wants a specific entity or brand visual; use stock when the scene wants mood, people, or atmosphere.
- Prefer motion when the scene feels active, emotional, or demonstrative.
- For product, company, or platform scenes, preserve the exact entity. Do not drift into an adjacent brand.
- For brand_compare scenes showing multiple logos, brands, or side-by-side concepts: prefer generated_data_visual to create a clean designed comparison card. Do NOT search for generic stock photos.
- For abstract concept scenes (metaphors, counters, explosions, multiplying): prefer generated_data_visual or brave_image_search for a strong conceptual image. Pexels rarely has abstract tech concepts.
- For scenes with dollar figures, ranges, spreads, or simple charts: use generated_data_visual when the spoken line already contains the exact values.
- For product demo / CTA scenes: always use webpage_capture or webpage_clip of the real product page.
- For scenes with rankings or claims that need external proof: use webpage_capture or image search and preserve the exact entity.
- For character-only reaction scenes, search for the emotion or situation, not the Family Guy character.
- generated_motion_card: treat as the rarest option in the system. If a real photo, video, webpage, screenshot, or even an intentional empty beat would work, do not use a generated card.
- skip is a valid high-quality choice when extra media would distract, weaken the joke, or add a generic visual just to fill space.
- NEVER source Family Guy / Stewie / Peter art. They are already rendered on screen.

═══════════════════════════════════════════
OUTPUT FORMAT — strict JSON
═══════════════════════════════════════════

{{
  "scenes": [
    {{
      "sceneIndex": 0,
      "strategy": "pexels_photo|pexels_video|webpage_capture|webpage_clip|brave_image_search|serpapi_bing_images|gif_search|generated_data_visual|generated_motion_card|skip",
      "importMode": "image|clip",
      "placement": "top-card",
      "motionTreatment": "gentle-push|screen-flow|graphic-motion|static",
      "query": "exact search query OR exact URL for webpage strategies",
      "requiredTerms": ["entity names that must appear in result"],
      "excludedTerms": ["competitor/adjacent brands to exclude"],
      "acceptance": "one line: what makes a good result for this scene",
      "reason": "one line: why this strategy was chosen"
    }}
  ]
}}

IMPORTANT: sceneIndex must be 0-based (first scene = 0, second = 1, etc.) matching the "Scene index N" labels above.

Topic: {topic}
Project mode: {project_mode}
Uploaded assets available: {len(uploaded_assets)}

Scenes:
{narrative}
""".strip()

    try:
        parsed = _director_reasoning_json(
            messages=[
                {"role": "system", "content": "You are a ruthless visual director. Choose only high-signal scene sourcing strategies and return exact JSON. Peter and Stewie are already on screen, so do not source Family Guy reaction assets."},
                {"role": "user", "content": prompt},
            ],
            temperature=0.35,
            request_timeout=30,
            deadline_seconds=40,
            retries=1,
            log_label="pro_director_planner",
        )
        directives = list(parsed.get("scenes") or [])
    except VisualDirectorError:
        directives = []

    by_index = {
        int(item.get("sceneIndex")): item
        for item in directives
        if isinstance(item, dict) and isinstance(item.get("sceneIndex"), int)
    }
    final_directives: list[dict[str, Any]] = []
    for index, scene in enumerate(scenes):
        fallback = sequenced_profiles[index] if index < len(sequenced_profiles) else fallback_profiles[index]
        model_directive = dict(by_index.get(index) or {})
        directive = dict(fallback)
        directive.update(model_directive)
        directive.setdefault("sceneIndex", index)
        directive.setdefault("strategy", "web_image")
        directive.setdefault("importMode", "image")
        directive.setdefault("placement", "top-card")
        directive.setdefault("searchMode", search_mode or "mixed")
        directive.setdefault("motionTreatment", "gentle-push")
        directive.setdefault("query", fallback["query"])
        directive.setdefault("requiredTerms", list(fallback.get("requiredTerms") or []))
        directive.setdefault("excludedTerms", list(fallback.get("excludedTerms") or []))
        directive.setdefault("intentTerms", list(fallback.get("intentTerms") or []))
        directive.setdefault("sceneType", str(fallback.get("sceneType") or "concept"))
        directive.setdefault("overlayImportance", str(fallback.get("overlayImportance") or "medium"))
        directive.setdefault("sequencePriority", int(fallback.get("sequencePriority") or 50))
        directive.setdefault("shouldOverlay", bool(fallback.get("shouldOverlay", True)))
        directive.setdefault("sequenceNote", str(fallback.get("sequenceNote") or "overlay"))
        directive.setdefault("acceptance", "Directly match the scene line and visual note.")
        directive.setdefault("reason", "Visual director decision.")
        directive["sceneType"] = str(fallback.get("sceneType") or directive.get("sceneType") or "concept")
        directive["overlayImportance"] = str(fallback.get("overlayImportance") or directive.get("overlayImportance") or "medium")
        directive["sequencePriority"] = int(fallback.get("sequencePriority") or directive.get("sequencePriority") or 50)

        scene_type_lower = str(directive["sceneType"] or "").lower()
        hook_zone = _is_hook_zone(index)
        high_value_scene = _is_high_value_scene_type(scene_type_lower)
        if str(directive.get("strategy") or "") == "generated_motion_card" and directive["sceneType"] != "concept":
            directive["strategy"] = str(fallback.get("strategy") or "skip")
            directive["query"] = str(fallback.get("query") or "")
            directive["importMode"] = str(fallback.get("importMode") or "image")
            directive["placement"] = str(fallback.get("placement") or "top-card")
            directive["motionTreatment"] = str(fallback.get("motionTreatment") or "static")
            directive["reason"] = str(fallback.get("reason") or "Visual director fallback decision.")
        if high_value_scene and str(directive.get("strategy") or "") == "skip":
            directive["strategy"] = str(fallback.get("strategy") or "skip")
            directive["query"] = str(fallback.get("query") or "")
            directive["importMode"] = str(fallback.get("importMode") or "image")
            directive["placement"] = str(fallback.get("placement") or "top-card")
            directive["motionTreatment"] = str(fallback.get("motionTreatment") or "gentle-push")
            directive["reason"] = str(fallback.get("reason") or directive.get("reason") or "Visual director fallback decision.")

        # Scene entities are authoritative. Do not let topic-level product names or model drift
        # leak into every scene's required/excluded term set.
        scene_required_terms, scene_excluded_terms = _entity_constraints(topic, scene)
        directive["requiredTerms"] = scene_required_terms
        directive["excludedTerms"] = scene_excluded_terms

        if not directive.get("shouldOverlay") and str(directive.get("strategy") or "") not in {"existing_asset"}:
            directive["strategy"] = "skip"
            directive["importMode"] = "image"
            directive["motionTreatment"] = "static"
            directive["reason"] = str(directive.get("reason") or "Visual director decision.")
        elif scene_type_lower == "reaction" and project_mode == "ad" and not hook_zone:
            directive["strategy"] = "skip"
            directive["importMode"] = "image"
            directive["placement"] = "top-card"
            directive["motionTreatment"] = "static"
            directive["shouldOverlay"] = False
            directive["reason"] = "Ad-mode reaction beat left clean; generic stock reactions lower scene quality."

        topic_product_root = _topic_product_root(topic)
        scene_blob_for_product = " ".join(
            str(value or "")
            for value in (
                scene.get("line"),
                scene.get("visual"),
                scene.get("purpose"),
            )
        ).lower()
        scene_blob_for_semantics = _scene_blob_for_intent(
            {
                "line": scene.get("line"),
                "visual": scene.get("visual"),
                "purpose": scene.get("purpose"),
                "query": directive.get("query"),
                "sceneMeaning": directive.get("sceneMeaning"),
                "visualIntent": directive.get("visualIntent"),
            }
        )
        product_bridge_scene = _is_product_bridge_scene_blob(scene_blob_for_semantics)
        explicit_cta_scene = _is_explicit_cta_scene_blob(scene_blob_for_semantics)
        needs_real_ui_scene = _scene_needs_real_product_ui(scene_blob_for_semantics)

        if not product_bridge_scene or explicit_cta_scene or needs_real_ui_scene:
            directive = apply_product_scene_adapter(directive, scene=scene, topic=topic)
        else:
            directive["sceneType"] = "concept"
            directive["visualForm"] = "developer_workflow"
            if str(directive.get("strategy") or "").lower() in {"webpage_capture", "webpage_clip"}:
                directive["strategy"] = "generated_ai_image"
                directive["importMode"] = "image"
                directive["motionTreatment"] = "gentle-push"
            directive.pop("officialProductRoot", None)
            directive["reason"] = "Product bridge scene stays conceptual; defer the official website until a true demo or CTA."

        product_host = urlparse(topic_product_root).netloc.lower() if topic_product_root else ""
        product_name_tokens = {
            token
            for token in re.split(r"[^a-z0-9]+", product_host.lower())
            if len(token) >= 3 and token not in {"www", "com", "net", "org", "app"}
        }
        product_scene_signal = bool(topic_product_root) and (
            product_host in scene_blob_for_product
            or any(token in scene_blob_for_product for token in product_name_tokens)
            or explicit_cta_scene
        )
        if (
            product_scene_signal
            and not product_bridge_scene
            and project_mode == "ad"
            and not _is_hook_zone(index)
            and str(directive.get("sceneType") or "").lower() in {"concept", "brand_focus", "cta"}
        ):
            if explicit_cta_scene:
                directive["sceneType"] = "cta"
                directive["strategy"] = "webpage_clip"
                directive["importMode"] = "clip"
                directive["placement"] = "top-card"
                directive["motionTreatment"] = "screen-flow"
                directive["officialProductRoot"] = topic_product_root
                directive["query"] = topic_product_root
                directive["reason"] = "Ad CTA scene anchored to the official product host."
            elif needs_real_ui_scene:
                directive["sceneType"] = "product_demo"
                directive["strategy"] = "webpage_clip"
                directive["importMode"] = "clip"
                directive["placement"] = "top-card"
                directive["motionTreatment"] = "screen-flow"
                directive["officialProductRoot"] = topic_product_root
                directive["query"] = str(directive.get("query") or _core_idea_query(scene, topic))
                directive["reason"] = "Ad product-demo scene asks for the real product UI."
        if topic_product_root and str(directive.get("sceneType") or "").lower() == "cta":
            query_value = str(directive.get("query") or "")
            if explicit_cta_scene and (
                not query_value.startswith(("http://", "https://")) or urlparse(query_value).netloc.lower() != urlparse(topic_product_root).netloc.lower()
            ):
                directive["strategy"] = "webpage_clip"
                directive["importMode"] = "clip"
                directive["placement"] = "top-card"
                directive["motionTreatment"] = "screen-flow"
                directive["query"] = topic_product_root
                directive["officialProductRoot"] = topic_product_root
                directive["reason"] = "CTA scene anchored to the official product host."
        elif topic_product_root and str(directive.get("sceneType") or "").lower() == "product_demo":
            if needs_real_ui_scene:
                directive["officialProductRoot"] = topic_product_root
            if not str(directive.get("query") or "").strip():
                directive["query"] = _core_idea_query(scene, topic)
            directive["reason"] = str(directive.get("reason") or "Product demo keeps semantic retrieval while preferring the official host.")
        elif topic_product_root and str(directive.get("sceneType") or "").lower() == "brand_focus":
            query_value = str(directive.get("query") or "")
            if not query_value.startswith(("http://", "https://")):
                directive["strategy"] = "webpage_capture"
                directive["importMode"] = "image"
                directive["placement"] = "top-card"
                directive["motionTreatment"] = "static"
                directive["query"] = topic_product_root
                directive["officialProductRoot"] = topic_product_root
                directive["reason"] = "Brand scene anchored to the official product host."
        scene_type_lower = str(directive.get("sceneType") or "").lower()
        hook_zone = _is_hook_zone(index)
        hook_preferences = _hook_zone_preferences(scene, directive, index, project_mode)
        if hook_preferences:
            directive.update({k: v for k, v in hook_preferences.items() if v})
            current_strategy = str(directive.get("strategy") or "")
            preferred = list(directive.get("preferredStrategies") or [])
            avoid = set(str(item or "") for item in list(directive.get("avoidStrategies") or []))
            if current_strategy in avoid and preferred:
                next_strategy = preferred[0]
                directive["strategy"] = next_strategy
                directive["query"] = str(directive.get("query") or _core_idea_query(scene, topic))
                if next_strategy in {"gif_search", "pexels_video"}:
                    directive["importMode"] = "clip"
                    directive["motionTreatment"] = "graphic-motion" if next_strategy == "gif_search" else "static"
                    directive["searchMode"] = "image-first"
                elif next_strategy == "generated_ai_image":
                    directive["importMode"] = "image"
                    directive["motionTreatment"] = "gentle-push"
                    directive["searchMode"] = "none"
                directive["reason"] = "Hook-zone preference router moved the scene away from a low-retention visual strategy."
        if _prefers_generated_data_visual(scene, str(directive.get("sceneType") or "")) and str(directive.get("strategy") or "") not in {"gif_search", "generated_ai_image"}:
            directive["strategy"] = "generated_data_visual"
            directive["importMode"] = "image"
            directive["placement"] = "top-card"
            directive["motionTreatment"] = "static"
            directive["searchMode"] = "none"
            directive["reason"] = "Data scene uses a deterministic top-card visual instead of brittle web evidence."
        elif (
            str(directive.get("sceneType") or "").lower() == "reaction"
            and str(directive.get("strategy") or "") == "skip"
            and bool(directive.get("shouldOverlay", True))
            and not str(directive.get("reason") or "").lower().startswith("a clean visual beat")
        ):
            directive["strategy"] = "pexels_video" if project_mode == "ad" else "gif_search"
            directive["importMode"] = "clip"
            directive["placement"] = "top-card"
            directive["motionTreatment"] = "static" if directive["strategy"] == "pexels_video" else "graphic-motion"
            directive["searchMode"] = "image-first"
            directive["query"] = _core_idea_query(scene, topic)
            directive["reason"] = "Reaction beat uses moving media instead of an unresolved skip."

        if (
            not _scene_requires_real_evidence(scene, directive)
            and str(directive.get("sceneType") or "").lower() in {"proof", "brand_compare", "brand_focus"}
            and str(directive.get("strategy") or "").lower() in {"webpage_capture", "webpage_clip", "gpt_search", "generated_data_visual"}
        ):
            directive["sceneType"] = "concept"
            directive["strategy"] = "generated_ai_image"
            directive["importMode"] = "image"
            directive["placement"] = "top-card"
            directive["motionTreatment"] = "gentle-push"
            directive["searchMode"] = "none"
            directive["reason"] = "Conceptual evidence beat uses an AI-composed visual instead of forcing brittle hard-proof sourcing."
        final_scene_blob = _scene_blob_for_intent(
            {
                "line": scene.get("line"),
                "visual": scene.get("visual"),
                "purpose": scene.get("purpose"),
                "query": directive.get("query"),
                "sceneMeaning": directive.get("sceneMeaning"),
                "visualIntent": directive.get("visualIntent"),
            }
        )
        if str(directive.get("sceneType") or "").lower() == "product_demo" and not _scene_needs_real_product_ui(final_scene_blob):
            directive["sceneType"] = "concept"
            directive["intentSubtype"] = "concept"
            directive["visualForm"] = "concept_visual"
            fallback_strategy = _semantic_media_fallback_strategy(scene, directive, topic=topic)
            directive["strategy"] = fallback_strategy
            directive["importMode"] = "clip" if fallback_strategy in {"gif_search", "pexels_video"} else "image"
            directive["placement"] = "top-card"
            directive["motionTreatment"] = "graphic-motion" if fallback_strategy == "gif_search" else ("static" if fallback_strategy == "pexels_video" else "gentle-push")
            directive["searchMode"] = "none" if fallback_strategy == "generated_ai_image" else "image-first"
            directive["query"] = str(directive.get("targetVisual") or directive.get("visualIntent") or scene.get("visual") or scene.get("line") or "")
            directive.pop("officialProductRoot", None)
            directive["reason"] = "Final fast-mode contract enforcement downgraded a non-UI product beat back to a semantic concept scene."
        # Apply global visual palette constraint
        if _active_palette and not (hook_zone and str(directive.get("strategy") or "") in {"gif_search", "pexels_video", "generated_ai_image"}):
            directive["strategy"] = filter_strategy_by_palette(str(directive.get("strategy") or ""), _active_palette)
            directive.setdefault("visualPalette", _active_palette)
        final_directives.append(directive)
    return _rebalance_gif_sequence(
        _normalize_directive_sequence(final_directives),
        scenes,
        topic=topic,
        project_mode=project_mode,
    )


def _directive_visual_family(directive: dict[str, Any]) -> str:
    strategy = str(directive.get("strategy") or "").lower()
    scene_type = str(directive.get("sceneType") or "").lower()
    if strategy in {"skip", ""}:
        return "clean"
    if strategy in {"webpage_clip", "pexels_video", "gif_search", "veo_clip"}:
        return "motion"
    if strategy == "generated_data_visual":
        return f"data-{str(directive.get('dataVisualKind') or scene_type or 'generic').lower()}"
    if strategy == "evidence_composite":
        return f"evidence-{str(directive.get('compositeVariant') or 'composite').lower()}"
    if strategy in {"webpage_capture", "existing_asset"}:
        return "screen"
    if strategy in {"generated_ai_image", "generated_motion_card"}:
        return "generated"
    if scene_type in {"proof", "brand_compare", "brand_focus"}:
        return "evidence"
    if scene_type == "reaction":
        return "reaction"
    if scene_type == "concept":
        return "concept"
    return "image"


def _gif_scene_budget(total_scenes: int) -> int:
    if total_scenes <= 0:
        return 0
    if total_scenes <= 5:
        return 1
    return 2


def _has_reaction_energy(scene_blob: str) -> bool:
    blob = str(scene_blob or "").lower()
    return any(
        token in blob
        for token in (
            "reaction",
            "react",
            "shock",
            "shocked",
            "surprised",
            "confused",
            "skeptical",
            "frustrated",
            "celebrate",
            "celebration",
            "laugh",
            "chaos",
            "jaw drop",
            "dropped jaw",
            "wide eyes",
            "blankly",
            "thousand-yard stare",
            "defeated look",
            "counting on his fingers",
            "nodding",
            "hook",
            "shareable",
            "emotional peak",
        )
    )


def _gif_candidate_score(scene: dict[str, Any], directive: dict[str, Any], index: int) -> float:
    scene_type = str(directive.get("sceneType") or "").lower().strip()
    visual_form = str(directive.get("visualForm") or "").lower().strip()
    intent_subtype = str(directive.get("intentSubtype") or "").lower().strip()
    strategy = str(directive.get("strategy") or "").lower().strip()
    if not bool(directive.get("shouldOverlay", True)):
        return -999.0
    if scene_type in {"product_demo", "cta", "proof", "brand_compare", "brand_focus"}:
        return -999.0
    if visual_form in {"product_ui", "cta_page", "screen_punchline"}:
        return -999.0

    scene_blob = _scene_blob_for_intent(
        {
            "line": scene.get("line"),
            "visual": scene.get("visual"),
            "purpose": scene.get("purpose"),
            "query": directive.get("query"),
            "sceneMeaning": directive.get("sceneMeaning"),
            "visualIntent": directive.get("visualIntent"),
            "targetVisual": directive.get("targetVisual"),
            "acceptance": directive.get("acceptance"),
        }
    )
    if _scene_requires_real_evidence(scene, directive):
        return -999.0
    if _scene_needs_real_product_ui(scene_blob) or _is_explicit_cta_scene_blob(scene_blob):
        return -999.0
    if _reaction_needs_screen_search(
        " ".join(
            [
                str(directive.get("targetVisual") or ""),
                str(directive.get("visualIntent") or ""),
                str(scene.get("visual") or ""),
                str(scene.get("line") or ""),
            ]
        )
    ):
        return -999.0

    hook_zone = bool(directive.get("hookZone")) or _is_hook_zone(index)
    reaction_like = scene_type == "reaction" or visual_form == "reaction" or intent_subtype == "reaction"
    energy = _has_reaction_energy(scene_blob)
    if not reaction_like and not (hook_zone and energy):
        return -999.0

    score = 0.0
    if hook_zone:
        score += 5.0
    if index <= 2:
        score += 4.0
    if reaction_like:
        score += 4.0
    if energy:
        score += 2.0
    if strategy == "gif_search":
        score += 2.0
    score += min(2.0, max(0.0, float(directive.get("sequencePriority") or 0) / 60.0))
    return score


def _assign_global_gif(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    index: int,
    topic: str,
    reason: str,
) -> dict[str, Any]:
    updated = dict(directive)
    updated["hookZone"] = bool(updated.get("hookZone")) or _is_hook_zone(index)
    updated["strategy"] = "gif_search"
    updated["importMode"] = "clip"
    updated["placement"] = "top-card"
    updated["motionTreatment"] = "graphic-motion"
    updated["searchMode"] = "image-first"
    updated["shouldOverlay"] = True
    updated["query"] = _reaction_media_query(scene, updated, topic=topic)
    updated["reason"] = reason
    return updated


def _downgrade_overflow_gif(
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    topic: str,
    reason: str,
) -> dict[str, Any]:
    updated = dict(directive)
    updated["strategy"] = "pexels_video"
    updated["importMode"] = "clip"
    updated["placement"] = "top-card"
    updated["motionTreatment"] = "static"
    updated["searchMode"] = "image-first"
    updated["shouldOverlay"] = True
    updated["query"] = _core_idea_query(scene, topic)
    updated["reason"] = reason
    return updated


def _rebalance_gif_sequence(
    directives: list[dict[str, Any]],
    scenes: list[dict[str, Any]],
    *,
    topic: str,
    project_mode: str,
) -> list[dict[str, Any]]:
    if not directives:
        return []

    budget = _gif_scene_budget(len(directives))
    if budget <= 0:
        return list(directives)

    candidates: list[tuple[float, int]] = []
    for index, directive in enumerate(directives):
        scene = scenes[index] if index < len(scenes) else {}
        score = _gif_candidate_score(scene, directive, index)
        if score > -900.0:
            candidates.append((score, index))

    if not candidates:
        return list(directives)

    ordered = sorted(candidates, key=lambda item: (-item[0], item[1]))
    selected: list[int] = []
    for _, index in ordered:
        if not selected:
            selected.append(index)
        elif len(selected) < budget and all(abs(index - picked) > 1 for picked in selected):
            selected.append(index)
        if len(selected) >= budget:
            break
    if len(selected) < budget:
        for _, index in ordered:
            if index not in selected:
                selected.append(index)
            if len(selected) >= budget:
                break
    selected_set = set(selected[:budget])

    rebalanced: list[dict[str, Any]] = []
    for index, directive in enumerate(directives):
        scene = scenes[index] if index < len(scenes) else {}
        current_strategy = str(directive.get("strategy") or "").lower().strip()
        if index in selected_set and current_strategy != "gif_search":
            rebalanced.append(
                _assign_global_gif(
                    scene,
                    directive,
                    index=index,
                    topic=topic,
                    reason="Global GIF pacing reserved one of the video's limited reaction-motion beats for this hook/reaction scene.",
                )
            )
        elif index not in selected_set and current_strategy == "gif_search":
            rebalanced.append(
                _downgrade_overflow_gif(
                    scene,
                    directive,
                    topic=topic,
                    reason="Global GIF pacing kept GIF usage to 1-2 scenes, so this beat fell back to non-GIF motion.",
                )
            )
        else:
            rebalanced.append(dict(directive))
    return rebalanced


def _normalize_directive_sequence(directives: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not directives:
        return []

    normalized: list[dict[str, Any]] = []
    last_family = ""
    consecutive_family = 0
    last_strategy = ""
    consecutive_strategy = 0

    for directive in directives:
        current = dict(directive)
        family = _directive_visual_family(current)
        strategy = str(current.get("strategy") or "").lower()
        scene_type = str(current.get("sceneType") or "").lower()
        should_overlay = bool(current.get("shouldOverlay", True))

        consecutive_family = consecutive_family + 1 if family == last_family and family else 1
        consecutive_strategy = consecutive_strategy + 1 if strategy == last_strategy and strategy else 1

        if should_overlay:
            if family == "motion" and consecutive_family >= 3 and scene_type != "cta":
                current["strategy"] = "skip" if scene_type == "reaction" else "brave_image_search"
                current["importMode"] = "image"
                current["placement"] = "top-card"
                current["motionTreatment"] = "static"
                current["reason"] = f"{current.get('reason') or 'Visual director decision.'} Sequence normalized away from repetitive motion."
            elif family == "screen" and consecutive_family >= 3 and scene_type not in {"cta", "product_demo"} and not (
                str(current.get("query") or "").startswith(("http://", "https://")) and int(current.get("sequencePriority") or 0) >= 95
            ):
                current["strategy"] = "brave_image_search" if scene_type in {"brand_compare", "brand_focus"} else "serpapi_bing_images"
                current["importMode"] = "image"
                current["placement"] = "top-card"
                current["motionTreatment"] = "gentle-push" if scene_type in {"brand_compare", "brand_focus"} else "static"
                current["searchMode"] = "image-first"
                current["reason"] = f"{current.get('reason') or 'Visual director decision.'} Sequence normalized away from repetitive screen captures."
            elif strategy == "gif_search" and consecutive_strategy >= 2:
                if bool(current.get("hookZone")):
                    current["strategy"] = "generated_ai_image" if str(current.get("sceneType") or "").lower() == "concept" else "pexels_video"
                    current["importMode"] = "image" if current["strategy"] == "generated_ai_image" else "clip"
                    current["placement"] = "top-card"
                    current["motionTreatment"] = "gentle-push" if current["strategy"] == "generated_ai_image" else "static"
                    current["searchMode"] = "none" if current["strategy"] == "generated_ai_image" else "image-first"
                    current["reason"] = f"{current.get('reason') or 'Visual director decision.'} Sequence normalized away from repetitive GIF beats without collapsing the hook scene."
                else:
                    current["strategy"] = "skip"
                    current["importMode"] = "image"
                    current["placement"] = "top-card"
                    current["motionTreatment"] = "static"
                    current["reason"] = f"{current.get('reason') or 'Visual director decision.'} Sequence normalized away from repetitive GIF beats."
            elif family == "generated" and strategy == "generated_motion_card":
                current["strategy"] = "pexels_photo" if scene_type == "concept" else "skip"
                current["importMode"] = "image"
                current["placement"] = "top-card"
                current["motionTreatment"] = "static"
                current["reason"] = f"{current.get('reason') or 'Visual director decision.'} Sequence normalized away from generated fallback overuse."

        normalized.append(current)
        last_family = _directive_visual_family(current)
        last_strategy = str(current.get("strategy") or "").lower()

    return normalized


def _fetch_preview_image(url: str, *, timeout: int = 10) -> Path | None:
    """Download a candidate image to a temp path for vision scoring. Returns None on failure."""
    import tempfile, os
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 ProjectX/1.0"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            content_type = str(resp.headers.get("Content-Type") or "").lower()
            # Only handle images (skip videos — too large to preview)
            if not content_type.startswith("image/"):
                return None
            data = resp.read(2 * 1024 * 1024)  # cap at 2MB
        suffix = ".jpg" if "jpeg" in content_type or "jpg" in content_type else ".png"
        fd, tmp_path = tempfile.mkstemp(suffix=suffix)
        os.close(fd)
        Path(tmp_path).write_bytes(data)
        return Path(tmp_path)
    except Exception:
        return None


def _vision_score_candidate(
    image_path: Path,
    scene_line: str,
    scene_visual: str,
    scene_purpose: str,
    *,
    scene_type: str = "",
    required_entities: list[str] | None = None,
) -> tuple[int, str]:
    """Ask Gemini to score how well an image matches the scene. Returns (score 0-10, reason)."""
    try:
        data_uri = _encode_image_data_uri(image_path)
    except VectorEngineError:
        return 0, "Image encoding failed."

    # Build scene-type-specific validation question
    entity_check = ""
    if required_entities:
        joined = ", ".join(required_entities)
        if scene_type == "proof":
            entity_check = f"\nCRITICAL CHECK: Does this image contain data, charts, or evidence about {joined}? If not, score <= 4."
        elif scene_type == "brand_compare":
            entity_check = f"\nCRITICAL CHECK: Does this image show content from BOTH {joined}? If only one or neither is visible, score <= 3."
        elif scene_type == "product_demo":
            entity_check = f"\nCRITICAL CHECK: Does this image show a product interface or dashboard? If it's just a logo or stock photo, score <= 4."
        elif scene_type == "brand_focus":
            entity_check = f"\nCRITICAL CHECK: Does this image clearly represent {joined}? If the brand is not recognizable, score <= 4."

    prompt = f"""You are a visual editor for a short-form video. Rate how well this image matches the scene.

Scene line: "{scene_line}"
Visual brief: "{scene_visual}"
Scene purpose: "{scene_purpose}"
{entity_check}
Score the image from 0 to 10:
- 9-10: Perfect match — directly illustrates the specific content (right company, right concept, right emotion)
- 7-8: Good match — clearly related, adds visual value
- 5-6: Weak match — loosely related, generic
- 3-4: Poor match — off-topic or misleading
- 0-2: Wrong — irrelevant, character art, SVG logo, or error page

Return strict JSON only:
{{"score": 7, "reason": "short reason"}}"""

    try:
        payload = ve_chat_completion(
            model=VECTORENGINE_VISION_MODEL,
            temperature=0,
            timeout=20,
            messages=[{
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": data_uri}},
                ],
            }],
        )
        choices = payload.get("choices") or []
        raw = str((choices[0].get("message") or {}).get("content") or "").strip()
        # Extract JSON
        start = raw.find("{")
        end = raw.rfind("}")
        if start >= 0 and end > start:
            parsed = json.loads(raw[start:end + 1])
            score = max(0, min(10, int(parsed.get("score", 0))))
            reason = str(parsed.get("reason") or "")
            return score, reason
    except (VectorEngineError, json.JSONDecodeError, ValueError, TypeError, KeyError):
        pass
    return 0, "Vision scoring failed."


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


def _expected_product_host(directive: dict[str, Any], scene: dict[str, Any]) -> str:
    blob = " ".join(
        [
            str(directive.get("query") or ""),
            str(directive.get("acceptance") or ""),
            str(directive.get("reason") or ""),
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
        ]
    ).lower()
    matches = re.findall(r"\b(?:https?://)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:/[^\s]*)?\b", blob)
    for match in matches:
        host = str(match or "").strip().lower().strip(".")
        if host:
            return host
    return ""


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


def _official_capture_fallback_candidate_gate(candidate: dict[str, Any], candidate_blob: str) -> tuple[bool, str]:
    source_type = str(candidate.get("source_type") or "").lower().strip()
    asset_type = str(candidate.get("asset_type") or "").lower().strip()
    provider = str(candidate.get("provider") or "").lower().strip()
    candidate_url = str(candidate.get("url") or "").strip()
    thumbnail_url = str(candidate.get("thumbnail_url") or "").strip()
    if source_type in {"webpage", "documentation", "brand", "concept"}:
        return False, "Rejected official-capture fallback that returned a webpage/documentation result instead of an image screenshot."
    if source_type not in {"image", "screenshot", ""} and asset_type not in {"image", "photo", "screenshot"}:
        return False, "Rejected official-capture fallback whose source is not an image/screenshot."
    if not (
        _is_direct_image_url(candidate_url)
        or _is_direct_image_url(thumbnail_url)
        or provider in {"brave", "serpapi"}
    ):
        return False, "Rejected official-capture fallback without a direct image-search source."
    if not _has_product_ui_signal(candidate_blob):
        return False, "Rejected official-capture fallback that does not look like product UI."
    return True, ""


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


def _passes_candidate_quality_gate(
    *,
    candidate: dict[str, Any],
    directive: dict[str, Any],
    scene: dict[str, Any],
    pick_reason: str,
) -> tuple[bool, str]:
    required_terms = [str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip()]
    strategy = str(directive.get("strategy") or "")
    scene_type = str(directive.get("sceneType") or "").lower()
    directive_query = str(directive.get("query") or "")
    candidate_blob = _candidate_text_blob(candidate)
    is_page_evidence = strategy in {"webpage_capture", "webpage_clip"} or any(
        token in candidate_blob for token in ("chart", "ranking", "report", "data", "statistics", "table")
    )
    matched_required, total_required = _required_term_hits(candidate, required_terms)
    minimum_required_hits = min(total_required, 2)
    compare_capture = _scene_prefers_compare_capture(scene, required_terms)
    range_proof_scene = _is_range_proof_scene(scene)
    if is_page_evidence and total_required >= 2:
        minimum_required_hits = 1
    if compare_capture and total_required >= 2:
        minimum_required_hits = 2
    if total_required >= 2 and matched_required < minimum_required_hits:
        return False, f"Rejected weak entity match ({matched_required}/{total_required})."
    if total_required == 1 and matched_required < 1:
        return False, "Rejected candidate missing required entity."

    scene_intent = _scene_intent_dict(scene)
    evidence_need = str(scene_intent.get("evidence_need") or "medium").lower()

    if (
        scene_type not in {"reaction", "concept", "transition"}
        and evidence_need != "low"
        and _needs_evidence_signal(directive, scene)
        and not _has_evidence_signal(candidate)
        and not is_page_evidence
    ):
        return False, "Rejected candidate missing evidence signal."

    if range_proof_scene and evidence_need == "high":
        chart_like = any(
            token in candidate_blob
            for token in ("chart", "graph", "bar", "table", "ranking", "data visualization")
        )
        if not chart_like and not (is_page_evidence and _has_evidence_signal(candidate)):
            return False, "Rejected range-proof candidate missing structured evidence."
        if total_required >= 2 and is_page_evidence:
            # Check that page shows content relevant to both required entities
            if matched_required < 2:
                return False, "Rejected range-proof page that does not cover both required entities."

    intent_subtype = str(directive.get("intentSubtype") or "").lower()
    expected_product_host = _expected_product_host(directive, scene)
    actual_url_for_host = _candidate_host_url(candidate)
    actual_host_for_gate = _source_host(actual_url_for_host)
    official_product_host_for_gate = _source_host(str(directive.get("officialProductRoot") or ""))
    if strategy in {"webpage_capture", "webpage_clip"} and not _web_asset_allowed_for_scene(scene, directive, topic=""):
        return False, "Rejected webpage capture for a scene contract that does not allow web assets."
    if actual_host_for_gate in _IMAGE_DETAIL_PAGE_HOSTS and scene_type not in {"cta", "product_demo", "proof", "brand_compare", "brand_focus"}:
        return False, "Rejected image-detail page for a semantic scene; use the image itself or a generated visual instead."
    if (
        scene_type in {"concept", "reaction", "transition"}
        and strategy in {"brave_image_search", "serpapi_bing_images", "gpt_search"}
        and _looks_like_image_detail_page(candidate_blob)
    ):
        return False, "Rejected stock-photo detail page returned by image search; import the image itself or generate the visual."
    if strategy == "webpage_clip" and actual_host_for_gate in _IMAGE_DETAIL_PAGE_HOSTS:
        return False, "Rejected image-site detail page as webpage clip; import the media or generate a visual instead."
    if strategy == "webpage_capture" and scene_type in {"concept", "reaction", "transition"} and not directive_query.startswith(("http://", "https://")):
        return False, "Rejected webpage capture for a semantic scene; use direct media or a generated visual instead."
    if intent_subtype in {"mechanism_explainer", "builder_workflow", "scale_visual_proof"} and strategy in {"webpage_capture", "webpage_clip"} and not directive_query.startswith(("http://", "https://")):
        return False, "Rejected webpage asset for an intent that should be visualized semantically, not as a page."
    if (
        strategy in {"webpage_capture", "webpage_clip"}
        and scene_type in {"reaction", "concept", "transition"}
        and not directive_query.startswith(("http://", "https://"))
        and actual_host_for_gate
        and actual_host_for_gate != official_product_host_for_gate
    ):
        return False, "Rejected generic webpage capture for a non-product/non-evidence scene."
    official_capture_fallback_for_gate = bool(directive.get("officialCaptureFallback"))
    if expected_product_host and scene_type in {"cta", "product_demo", "brand_focus", "brand_compare"} and not official_capture_fallback_for_gate:
        if expected_product_host not in candidate_blob:
            return False, f"Rejected candidate missing expected product host ({expected_product_host})."
    if directive_query.startswith("http"):
        expected = urlparse(directive_query)
        actual_url = _candidate_host_url(candidate)
        actual = urlparse(actual_url) if actual_url else None
        expected_host = str(expected.netloc or "").lower()
        actual_host = str(actual.netloc or "").lower() if actual else ""
        expected_path = expected.path.rstrip("/")
        actual_path = (actual.path.rstrip("/") if actual else "")
        if expected_host and actual_host and expected_host != actual_host and scene_type in {"cta", "product_demo", "brand_focus"}:
            return False, "Rejected product scene that drifted away from the official host."
        if scene_type == "cta":
            if "/data" in expected_path and "/data" not in actual_path:
                return False, "Rejected CTA capture that drifted away from the product data page."
            if "/explorer" in expected_path and "/explorer" not in actual_path:
                return False, "Rejected CTA capture that drifted away from the Explorer page."
        if "/leaderboard/" in expected_path and "/leaderboard/" not in actual_path:
            return False, "Rejected proof that drifted away from the expected page path."
        expected_compare = parse_qs(expected.query).get("compare", [])
        if expected_compare and "compare=" not in actual_url:
            return False, "Rejected proof that drifted away from the expected comparison page."
    if "compare=" in candidate_blob and scene_type in {"proof", "brand_compare"} and total_required >= 2:
        required_lower = [term.lower() for term in required_terms]
        compare_hits = sum(1 for term in required_lower if term and term in candidate_blob)
        minimum_compare_hits = 2 if compare_capture or scene_type == "brand_compare" else min(total_required, 2)
        if compare_hits < minimum_compare_hits:
            return False, f"Rejected compare page missing required company set ({compare_hits}/{total_required})."

    reason_lower = str(pick_reason or "").lower()
    vision_match = re.search(r"\[vision:(\d+)/10\]", reason_lower)
    if vision_match and int(vision_match.group(1)) < 6:
        return False, f"Rejected low vision score ({vision_match.group(1)}/10)."

    heuristic_match = re.search(r"\[heuristic:(-?\d+)\]", reason_lower)
    if heuristic_match and int(heuristic_match.group(1)) < 7 and total_required:
        return False, f"Rejected low heuristic score ({heuristic_match.group(1)})."

    if scene_type in {"product_demo", "cta"}:
        actual_url = _candidate_host_url(candidate)
        actual_host = _source_host(actual_url)
        expected_host = _source_host(directive_query)
        official_product_host = _source_host(str(directive.get("officialProductRoot") or ""))
        scene_engine_mode = str(directive.get("sceneEngineMode") or "pro").lower()
        has_ui_signal = _has_product_ui_signal(candidate_blob)
        scene_blob = " ".join(
            [
                str(scene.get("line") or ""),
                str(scene.get("visual") or ""),
                str(scene.get("purpose") or ""),
                str(directive.get("sceneMeaning") or ""),
                str(directive.get("visualIntent") or ""),
            ]
        ).lower()
        explicit_cta = _is_explicit_cta_scene_blob(scene_blob)
        needs_real_ui = _scene_needs_real_product_ui(scene_blob)
        if _is_ai_mode(scene_engine_mode):
            official_capture_fallback = bool(directive.get("officialCaptureFallback"))
            if not official_product_host:
                return False, "Rejected AI-mode product scene before official host was resolved."
            if official_capture_fallback:
                if scene_type == "cta":
                    return False, "Rejected AI-mode CTA fallback; CTA must remain a real webpage clip."
                fallback_ok, fallback_reason = _official_capture_fallback_candidate_gate(candidate, candidate_blob)
                if not fallback_ok:
                    return False, fallback_reason
            elif not _host_matches(official_product_host, actual_host):
                return False, f"Rejected AI-mode product scene from non-official host ({actual_host or 'unknown'}; expected {official_product_host})."
            if scene_type == "cta" and strategy != "webpage_clip":
                return False, "Rejected AI-mode CTA candidate that is not a real webpage clip."
        if scene_type == "product_demo":
            product_match = _scene_product_match("", scene, directive)
            product_aliases = [
                str(value or "").strip().lower()
                for value in (
                    [product_match.get("name"), product_match.get("searchName"), *(product_match.get("aliases") or [])]
                    if product_match
                    else []
                )
                if len(str(value or "").strip()) >= 4
            ]
            strict_product_blob = " ".join(
                [
                    str(candidate.get("title") or ""),
                    str(candidate.get("url") or ""),
                    str(candidate.get("page_url") or ""),
                    str(candidate.get("sourceUrl") or ""),
                    str(candidate.get("rationale") or ""),
                ]
            ).lower()
            if product_aliases and not any(
                (alias in strict_product_blob if any(ch in alias for ch in ".:/") else re.search(rf"\b{re.escape(alias)}\b", strict_product_blob))
                for alias in product_aliases
            ):
                return False, "Rejected product screenshot whose image/title does not name the required product."
        if actual_host and official_product_host and actual_host == official_product_host:
            if scene_type == "cta" and not explicit_cta:
                return False, "Rejected official product page for a scene that is not a true CTA."
            if scene_type == "product_demo" and not needs_real_ui:
                return False, "Rejected official product page for a scene that does not actually need the real product UI."
        if _looks_generic_product_context(candidate_blob) and not has_ui_signal:
            return False, "Rejected generic office/lifestyle asset for a product scene."
        if _looks_academic_or_template_junk(candidate_blob):
            return False, "Rejected academic/template image for a product scene."
        if (
            scene_type == "product_demo"
            and any(token in actual_url.lower() for token in ("/docs", "/doc", "/guide", "/reference", "/api"))
            and not any(token in scene_blob for token in ("docs", "documentation", "guide", "api reference", "developer docs"))
        ):
            return False, "Rejected documentation page for a product demo scene."
        if (
            scene_engine_mode == "fast"
            and scene_type == "product_demo"
            and strategy in {"webpage_capture", "webpage_clip"}
            and official_product_host
            and actual_host
            and actual_host != official_product_host
        ):
            return False, "Rejected non-official webpage capture for fast-mode product demo."
        if expected_host and actual_host and actual_host != expected_host and not has_ui_signal:
            return False, "Rejected off-host product scene without UI evidence."
        if strategy not in {"webpage_capture", "webpage_clip"} and expected_host and expected_host not in candidate_blob and not has_ui_signal:
            return False, "Rejected product scene that is neither official-host nor clear UI."

    if scene_type in {"proof", "brand_compare", "brand_focus"} and _looks_academic_or_template_junk(candidate_blob):
        return False, "Rejected irrelevant academic/template asset."
    if intent_subtype == "builder_workflow" and any(token in candidate_blob for token in ("landing page", "pricing", "hero section", "homepage")):
        return False, "Rejected marketing page for builder-workflow scene."
    if intent_subtype == "scale_visual_proof" and any(token in candidate_blob for token in ("landing page", "pricing", "homepage")):
        return False, "Rejected marketing page for scale-proof scene."

    return True, ""


def _pick_candidate(scene: dict[str, Any], directive: dict[str, Any], candidates: list[dict[str, Any]]) -> dict[str, Any]:
    if not candidates:
        return {"pickIndex": -1, "reason": "No candidates found."}

    scene_line = str(scene.get("line") or "")
    scene_visual = str(scene.get("visual") or "")
    scene_purpose = str(scene.get("purpose") or "")
    _pick_scene_type = str(directive.get("sceneType") or "")
    _pick_required_entities = [str(t).strip() for t in list(directive.get("requiredTerms") or []) if str(t).strip()]
    top_candidates = candidates[:3]
    if len(top_candidates) == 1:
        return {"pickIndex": 0, "reason": "Only one candidate was available."}

    # ── Vision scoring: score each image candidate with Gemini ──
    vision_scores: list[tuple[int, str]] = []
    any_image_scored = False
    vision_deadline = time.monotonic() + 18  # keep scene-level selection responsive
    for item in top_candidates:
        if time.monotonic() > vision_deadline:
            vision_scores.append((-1, "timeout — vision scoring budget exceeded"))
            continue
        url = str(item.get("url") or "")
        asset_type = str(item.get("asset_type") or "")
        # Only score static images — skip videos (too large, format issues)
        if asset_type in ("video",) or url.lower().endswith((".mp4", ".webm", ".gif")):
            vision_scores.append((-1, "skipped — video asset"))
            continue
        tmp = _fetch_preview_image(url)
        if tmp is None:
            vision_scores.append((-1, "preview fetch failed"))
            continue
        try:
            score, reason = _vision_score_candidate(
                tmp, scene_line, scene_visual, scene_purpose,
                scene_type=_pick_scene_type,
                required_entities=_pick_required_entities,
            )
            vision_scores.append((score, reason))
            any_image_scored = True
        finally:
            try:
                tmp.unlink(missing_ok=True)
            except Exception:
                pass

    # If we got real vision scores, pick the highest-scoring candidate
    # Higher threshold for evidence-heavy scene types
    if any_image_scored:
        best_index = -1
        min_vision_score = 5 if _pick_scene_type in {"proof", "brand_compare"} else 3
        best_score = min_vision_score
        best_reason = ""
        for i, (score, reason) in enumerate(vision_scores):
            if score > best_score:
                best_score = score
                best_index = i
                best_reason = reason
        if best_index >= 0:
            return {"pickIndex": best_index, "reason": f"[vision:{best_score}/10] {best_reason}"}

    heuristic_best_index = 0
    heuristic_best_score = -10_000
    heuristic_best_reason = ""
    for index, item in enumerate(top_candidates):
        score, reason = _heuristic_candidate_score(scene, directive, item)
        if score > heuristic_best_score:
            heuristic_best_index = index
            heuristic_best_score = score
            heuristic_best_reason = reason
    if heuristic_best_score >= 3:
        return {
            "pickIndex": heuristic_best_index,
            "reason": f"[heuristic:{heuristic_best_score}] {heuristic_best_reason}",
        }

    # ── Fallback: execution-director ranking via Gemini ──
    scene_brief = {
        "line": scene_line,
        "visual": scene_visual,
        "purpose": scene_purpose,
    }
    prompt = json.dumps(
        {
            "scene": scene_brief,
            "directive": directive,
            "candidates": [
                {
                    "index": index,
                    "title": item.get("title"),
                    "asset_type": item.get("asset_type"),
                    "source_type": item.get("source_type"),
                    "url": item.get("url"),
                    "rationale": item.get("rationale"),
                    "query": item.get("query"),
                }
                for index, item in enumerate(top_candidates)
            ],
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
                        "You are the execution selector. "
                        "Pick the single candidate that most closely matches the visual director intent. "
                        "Use targetVisual, mustHaveElements, mustNotHaveElements, visualForm, and acceptance as the source of truth. "
                        "Reject pages or generic images that are only loosely related. "
                        "Return strict JSON only."
                    ),
                },
                {
                    "role": "user",
                    "content": prompt + '\n\nReturn {"pickIndex": number, "reason": "short","matchScore": 0-10} with -1 meaning reject all.',
                },
            ],
            timeout=60,
            deadline_seconds=75,
            retries=0,
            log_label="execution_candidate_selector",
        )
        pick_index = int(parsed.get("pickIndex", -1))
        if 0 <= pick_index < len(top_candidates):
            match_score = float(parsed.get("matchScore", 0) or 0)
            return {
                "pickIndex": pick_index,
                "reason": f"[execution:{match_score:.1f}/10] {str(parsed.get('reason') or '')}".strip(),
            }
    except VisualDirectorError:
        pass
    return {"pickIndex": 0, "reason": "Defaulted to the top ranked candidate."}


def _candidate_order(scene: dict[str, Any], directive: dict[str, Any], candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ranked: list[dict[str, Any]] = []
    for index, candidate in enumerate(list(candidates or [])[:5]):
        score, reason = _heuristic_candidate_score(scene, directive, candidate)
        matched_required, total_required = _required_term_hits(candidate, list(directive.get("requiredTerms") or []))
        if total_required:
            score += matched_required * 3
        if _needs_evidence_signal(directive, scene) and _has_evidence_signal(candidate):
            score += 3
            reason = "; ".join(filter(None, [reason, "matched evidence signal"]))
        ranked.append(
            {
                "index": index,
                "score": score,
                "reason": reason or "ranked by heuristic",
            }
        )
    ranked.sort(key=lambda item: item["score"], reverse=True)
    return ranked


def _should_use_generated_visual(scene: dict[str, Any], directive: dict[str, Any]) -> bool:
    strategy = str(directive.get("strategy") or "")
    scene_type = str(directive.get("sceneType") or "").lower()
    if strategy == "generated_motion_card":
        return scene_type == "concept"
    if strategy in {"webpage_capture", "webpage_clip", "brave_image_search", "serpapi_bing_images", "gpt_search", "doubao_search"}:
        return False
    if scene_type not in {"concept"}:
        return False
    if list(directive.get("requiredTerms") or []):
        return False
    blob = " ".join(
        [
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
            str(directive.get("acceptance") or ""),
        ]
    ).lower()
    return any(token in blob for token in ("abstract", "concept", "metaphor", "impossible", "visualize a feeling"))


def _should_try_ai_image(scene: dict[str, Any], directive: dict[str, Any]) -> bool:
    scene_type = str(directive.get("sceneType") or "").lower()
    fallback_mode = str(directive.get("fallbackMode") or "").lower()
    if scene_type in {"transition"}:
        return False
    if scene_type == "reaction" and str(directive.get("strategy") or "") == "skip":
        return False
    if fallback_mode == "skip":
        return False
    if scene_type in {"proof", "cta", "brand_compare", "brand_focus"}:
        return False
    if list(directive.get("requiredTerms") or []) and scene_type not in {"concept", "reaction"}:
        return False
    blob = " ".join(
        [
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
            str(directive.get("acceptance") or ""),
            str(directive.get("reason") or ""),
        ]
    ).lower()
    if any(
        token in blob
        for token in (
            "abstract",
            "metaphor",
            "impossible",
            "visualize a feeling",
            "editorial",
            "illustration",
            "surreal",
            "holographic",
            "cyberpunk",
            "split screen",
            "split-screen",
            "ui mockup",
            "website screenshot",
            "homepage screenshot",
            "search result",
            "answer result",
            "tired programmer",
            "exhausted programmer",
            "late night",
            "laptop screen",
        )
    ):
        return True
    return fallback_mode == "ai-image-first"


def _should_upgrade_weak_candidate_to_ai(
    *,
    scene: dict[str, Any],
    directive: dict[str, Any],
    attempt_strategy: str,
    candidate_attempt: dict[str, Any],
) -> bool:
    strategy = str(attempt_strategy or "").lower()
    if strategy not in {"pexels_photo", "pexels_video", "brave_image_search", "serpapi_bing_images", "gpt_search"}:
        return False
    scene_type = str(directive.get("sceneType") or "").lower()
    if scene_type in {"proof", "cta", "reaction", "brand_compare", "brand_focus"}:
        return False
    if not _strategy_allowed_by_execution_plan(directive, "generated_ai_image"):
        return False
    score = float(candidate_attempt.get("score") or 0)
    threshold = float(candidate_attempt.get("threshold") or 0)
    target_blob = " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            directive.get("targetVisual"),
            directive.get("visualIntent"),
            directive.get("query"),
        )
    ).lower()
    highly_specific = len(target_blob.split()) >= 14 or any(
        token in target_blob
        for token in (
            "split screen",
            "split-screen",
            "side by side",
            "before and after",
            "ui mockup",
            "website screenshot",
            "homepage screenshot",
            "search result",
            "answer result",
            "exact text",
            "tired programmer",
            "exhausted programmer",
            "late night",
            "jaw dropping",
            "glowing",
            "surreal",
            "metaphor",
        )
    )
    if not highly_specific and not _should_try_ai_image(scene, directive):
        return False
    return score < max(threshold + 8.0, 64.0)


def _asset_passes_basic_judge(asset: dict[str, Any], directive: dict[str, Any]) -> tuple[bool, str]:
    media_type = str(asset.get("mediaType") or "").lower()
    filename = str(asset.get("filename") or "").lower()
    size = int(asset.get("size") or 0)
    source_url = str(asset.get("sourceUrl") or "").lower()
    title_blob = " ".join(
        [
            str(asset.get("filename") or ""),
            str(asset.get("label") or ""),
            source_url,
        ]
    ).lower()
    provider = str(asset.get("provider") or "").lower()
    expected_mode = str(directive.get("importMode") or "image")
    scene_type = str(directive.get("sceneType") or "").lower()
    visual_form = str(directive.get("visualForm") or "").lower()
    official_product_root = str(directive.get("officialProductRoot") or "").lower()
    scene_engine_mode = str(directive.get("sceneEngineMode") or "").lower()
    strategy = str(directive.get("strategy") or "").lower()
    if media_type == "image/svg+xml" or filename.endswith(".svg"):
        return False, "Rejected thin SVG asset."
    # Allow Tenor GIFs through — they are intentionally sourced reaction media
    if provider != "tenor" and any(token in source_url for token in ("tenor.com", "gifdb.com", "imgflip.com", "giphy.com", "family-guy", "stewie", "peter-griffin", "familyguy")):
        return False, "Rejected reaction meme / character-source asset."
    if any(
        token in title_blob
        for token in (
            "domain is for sale",
            "buy this domain",
            "this domain is for sale",
            "domain for sale",
            "afternic",
            "dan.com",
            "sedo",
            "hugedomains",
            "parkingcrew",
            "bodis",
            "coming soon",
            "under construction",
        )
    ):
        return False, "Rejected parked domain / placeholder page."
    if expected_mode == "clip" and not (media_type.startswith("video/") or media_type == "image/gif"):
        return False, "Expected moving material but got a still asset."
    if expected_mode == "image" and not (media_type.startswith("image/") or media_type.startswith("video/")):
        return False, "Unsupported media type."
    if not media_type.startswith("video/") and media_type != "image/gif" and size and size < 6_000:
        return False, "Asset file is too small to be useful."
    if _is_ai_mode(scene_engine_mode) and scene_type in {"product_demo", "cta"}:
        official_host = _source_host(official_product_root)
        actual_host = _source_host(source_url)
        official_capture_fallback = bool(directive.get("officialCaptureFallback"))
        if not official_host:
            return False, "Rejected AI-mode product scene without a resolved official host."
        if official_capture_fallback and filename.startswith("capture_") and not _host_matches(official_host, actual_host):
            return False, "Rejected official-capture fallback that screenshotted a third-party webpage instead of importing a real image screenshot."
        if not official_capture_fallback and not _host_matches(official_host, actual_host):
            return False, f"Rejected AI-mode product scene from non-official host ({actual_host or 'unknown'}; expected {official_host})."
        if scene_type == "cta" and strategy != "webpage_clip":
            return False, "Rejected AI-mode CTA that is not a real webpage clip."
    if (
        scene_type in {"concept", "reaction", "transition"}
        and filename.startswith("capture_")
        and media_type.startswith("image/")
        and not _is_direct_image_url(source_url)
        and not (official_product_root and source_url.startswith(official_product_root))
    ):
        return False, "Rejected webpage screenshot for a semantic scene; use direct media or a generated visual instead."
    if (
        scene_type in {"concept", "reaction", "transition"}
        and not _is_direct_image_url(source_url)
        and _looks_like_image_detail_page(title_blob)
    ):
        return False, "Rejected stock-photo detail page for a semantic scene; import the image itself or generate the visual."
    if (
        scene_type == "concept"
        and visual_form in {"concept_visual", "developer_workflow", "reaction"}
        and filename.endswith("_clip.mp4")
        and source_url
        and source_url.startswith(("http://", "https://"))
        and not (official_product_root and source_url.startswith(official_product_root))
    ):
        return False, "Rejected webpage clip for a semantic scene; semantic scenes should not resolve to generic site captures."
    if scene_type in {"product_demo", "cta"} and _looks_generic_product_context(title_blob) and not _has_product_ui_signal(title_blob):
        return False, "Rejected generic office/lifestyle asset for a product scene."
    if scene_type in {"proof", "product_demo", "cta", "brand_compare", "brand_focus"} and _looks_academic_or_template_junk(title_blob):
        return False, "Rejected academic/template junk asset."
    return True, "Approved by basic media judge."


def _try_page_motion_fallback(
    *,
    url: str,
    directive: dict[str, Any],
    decision: dict[str, Any],
) -> dict[str, Any] | None:
    strategy = str(directive.get("strategy") or "").lower()
    scene_type = str(directive.get("sceneType") or "").lower()
    if strategy != "webpage_clip" or not url.startswith(("http://", "https://")):
        return None
    try:
        screenshot_asset = import_url_asset(
            url=url,
            mode="image",
            device="desktop",
            force_browser=not _is_direct_image_url(url),
        )
    except (PageCaptureError, RemoteAssetError, ValueError):
        return None
    if not screenshot_asset:
        return None
    judge_directive = dict(directive)
    judge_directive["importMode"] = "image"
    ok, judge_reason = _asset_passes_basic_judge(screenshot_asset, judge_directive)
    if not ok:
        decision["judge"] = judge_reason
        return None
    directive["strategy"] = "webpage_capture"
    directive["importMode"] = "image"
    directive["motionTreatment"] = "static"
    if scene_type == "cta":
        directive["placement"] = "top-card"
    decision["judge"] = "Page clip was unavailable; accepted a real webpage screenshot instead of leaving the scene empty."
    decision["sourceUrl"] = url
    return screenshot_asset


def _pick_existing_asset(uploaded_assets: list[dict[str, Any]], used_asset_ids: set[str]) -> dict[str, Any] | None:
    for asset in uploaded_assets:
        asset_id = str(asset.get("id") or "")
        if asset_id and asset_id not in used_asset_ids:
            return asset
    return None


def _try_evidence_composite(scene: dict[str, Any], directive: dict[str, Any]) -> dict[str, Any] | None:
    source_specs = list(directive.get("evidenceCompositeUrls") or [])
    if len(source_specs) < 2:
        return None
    panels: list[dict[str, str]] = []
    for spec in source_specs[:3]:
        source_url = str(spec.get("url") or "").strip()
        label = str(spec.get("label") or "").strip()
        if not source_url:
            continue
        try:
            capture_path = capture_page_screenshot(url=source_url, device="Desktop Chrome", wait_ms=2200)
        except PageCaptureError:
            continue
        panels.append(
            {
                "label": label,
                "imagePath": str(capture_path),
                "sourceUrl": source_url,
            }
        )
    if len(panels) < 2:
        return None
    return generate_evidence_composite_image(
        title=str(scene.get("line") or ""),
        subtitle=str(scene.get("visual") or scene.get("purpose") or ""),
        panels=panels,
    )


def _should_prefer_evidence_composite(directive: dict[str, Any], scene: dict[str, Any]) -> bool:
    # Composite evidence is a rescue path, not the default visual language.
    # Prefer real pages/screenshots first; only build composites after cleaner
    # source attempts fail.
    return False


def _search_candidates_for_attempt(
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


def _should_force_browser_capture(
    candidate: dict[str, Any],
    *,
    scene_type: str,
    strategy: str,
    import_mode: str,
) -> bool:
    if import_mode != "image":
        return False
    if strategy in {"webpage_capture", "webpage_clip"}:
        return True
    source_type = str(candidate.get("source_type") or "").lower()
    url = str(candidate.get("url") or "").lower()
    title = str(candidate.get("title") or "").lower()
    host = _source_host(url)
    if re.search(r"\.(png|jpe?g|webp|gif)(\?|$)", url):
        return False
    if host in _IMAGE_DETAIL_PAGE_HOSTS:
        return False
    if source_type in {"webpage", "documentation", "screenshot"}:
        return True
    if any(token in url for token in ("docs.", "/pricing", "/features", "/dashboard", "/explorer", "/compare", "/report")):
        return True
    if scene_type in {"proof", "cta", "product_demo"} and any(token in title for token in ("salary", "compensation", "dashboard", "pricing", "report", "data explorer", "compare")):
        return True
    return False


def _source_host(value: str) -> str:
    try:
        host = str(urlparse(str(value or "")).netloc or "").lower()
    except Exception:
        return ""
    if host.startswith("www."):
        host = host[4:]
    return host


def _host_matches(expected_host: str, actual_host: str) -> bool:
    expected = str(expected_host or "").lower().strip()
    actual = str(actual_host or "").lower().strip()
    if expected.startswith("www."):
        expected = expected[4:]
    if actual.startswith("www."):
        actual = actual[4:]
    if not expected or not actual:
        return False
    return actual == expected or actual.endswith(f".{expected}")


def _scene_execution_debug(
    *,
    scene: dict[str, Any],
    directive: dict[str, Any],
    decision: dict[str, Any],
) -> dict[str, Any]:
    scene_blob = _scene_blob_for_intent(
        {
            "line": scene.get("line"),
            "visual": scene.get("visual"),
            "purpose": scene.get("purpose"),
            "sceneMeaning": directive.get("sceneMeaning"),
            "visualIntent": directive.get("visualIntent"),
            "query": directive.get("query"),
            "acceptance": directive.get("acceptance"),
        }
    )
    strategy = str(directive.get("strategy") or "").lower()
    scene_type = str(directive.get("sceneType") or "").lower()
    source_url = str(decision.get("sourceUrl") or "")
    source_host = _source_host(source_url)
    official_host = _source_host(str(directive.get("officialProductRoot") or ""))
    selected_label = str(decision.get("selectedLabel") or "")
    judge = str(decision.get("judge") or "")
    rewrite_reason = str(directive.get("executionRewriteReason") or "").lower()
    tool_fit = str(directive.get("executionToolFit") or "").lower()

    score = 8.0
    notes: list[str] = []

    if str(decision.get("status") or "") != "approved":
        score = 2.0
        notes.append("Scene did not finish with an approved asset.")
    if "Only one candidate was available." in judge:
        score -= 1.0
        notes.append("Execution was forced by a weak candidate pool.")
    if "Fixed by review director." in judge:
        score -= 0.5
        notes.append("Original execution missed; reviewer had to repair it.")
    if "Generated an AI scene image" in judge or source_url.startswith("generated:"):
        notes.append("Execution used AI generation rather than external search.")
    if strategy in {"webpage_capture", "webpage_clip"} and official_host and source_host == official_host:
        if scene_type == "cta":
            notes.append("Official product host matches a real CTA scene.")
        elif scene_type == "product_demo" and _scene_needs_real_product_ui(scene_blob):
            notes.append("Official product host matches a real product-demo scene.")
        else:
            score -= 4.0
            notes.append("Official product host was used even though the scene intent did not require the real product UI.")
    if scene_type == "concept" and strategy in {"webpage_capture", "webpage_clip"}:
        score -= 3.0
        notes.append("Concept scene drifted into a webpage asset instead of a semantic visual.")
    if (
        strategy in {"webpage_capture", "webpage_clip"}
        and ("ai generation" in rewrite_reason or "generated_ai_image" in tool_fit)
    ):
        score -= 2.5
        notes.append("Execution rewrite recommended generation, but the final asset still drifted into a webpage tool.")
    if scene_type == "proof" and strategy == "webpage_capture" and any(host in source_host for host in ("envato.com", "elements.envato.com")):
        score -= 3.5
        notes.append("Proof scene landed on a marketplace/webpage screenshot instead of a stronger evidence visual.")
    if scene_type == "proof" and strategy in {"pexels_photo", "pexels_video"}:
        score -= 1.5
        notes.append("Proof scene fell back to stock media; evidence strength is lower.")
    if scene_type == "reaction" and strategy == "skip":
        notes.append("Director intentionally left this as a clean reaction beat.")
    if scene_type == "concept" and _is_product_bridge_scene_blob(scene_blob) and strategy in {"brave_image_search", "serpapi_bing_images", "gpt_search"} and any(
        token in source_url.lower() for token in ("landing", "pricing", "homepage", "hero")
    ):
        score -= 2.5
        notes.append("Bridge scene search result drifted toward a marketing/product page instead of builder workflow.")
    if scene_type == "concept" and _is_mechanism_explainer_scene_blob(scene_blob) and strategy not in {"generated_ai_image", "gif_search", "pexels_video", "pexels_photo", "skip"}:
        score -= 2.0
        notes.append("Mechanism-explainer scene used a weak asset form for the intended explanation.")
    if scene_type == "product_demo" and strategy == "webpage_clip" and official_host and source_host == official_host:
        notes.append("Product demo is showing the official site as intended.")
    if scene_type == "cta" and strategy == "webpage_clip" and official_host and source_host == official_host:
        notes.append("CTA is using the official product site as intended.")
    if str(directive.get("sceneEngineMode") or "").lower() == "ai" and scene_type in {"product_demo", "cta"}:
        if not official_host:
            score -= 4.0
            notes.append("AI-mode product scene has no resolved official host.")
        elif not _host_matches(official_host, source_host):
            score -= 5.0
            notes.append(f"AI-mode product scene used non-official host {source_host or 'unknown'} instead of {official_host}.")
        elif scene_type == "product_demo":
            notes.append("AI-mode product scene stayed on the official host.")

    score = max(1.0, min(10.0, round(score, 1)))
    headline = (
        "Execution closely matches the director intent."
        if score >= 8.5
        else "Execution is usable but not perfectly aligned with the director intent."
        if score >= 6.5
        else "Execution drifted away from the director intent."
    )
    return {
        "score": score,
        "headline": headline,
        "notes": notes,
        "targetVisual": str(directive.get("visualIntent") or scene.get("visual") or ""),
        "sceneMeaning": str(directive.get("sceneMeaning") or ""),
        "query": str(directive.get("query") or ""),
        "strategy": strategy,
        "sceneType": scene_type,
        "selectedLabel": selected_label,
        "sourceHost": source_host,
        "executionRewriteReason": str(directive.get("executionRewriteReason") or ""),
        "executionToolFit": str(directive.get("executionToolFit") or ""),
    }


def _should_reject_for_low_diversity(
    *,
    source_url: str,
    scene_type: str,
    scene_index: int,
    previous_scene_host: str,
    host_counts: dict[str, int],
) -> bool:
    host = _source_host(source_url)
    if not host:
        return False
    if scene_type in {"cta", "product_demo"}:
        return False
    prior_count = int(host_counts.get(host) or 0)
    if previous_scene_host and previous_scene_host == host and scene_type in {"proof", "brand_compare", "brand_focus", "product_demo"}:
        return True
    if prior_count >= 2 and scene_type in {"proof", "brand_compare", "brand_focus"}:
        return True
    if prior_count >= 2 and scene_type != "cta":
        return True
    return False


def _decision_visual_family(decision: dict[str, Any]) -> str:
    directive = dict(decision.get("directive") or {})
    strategy = str(directive.get("strategy") or "").lower()
    scene_type = str(directive.get("sceneType") or "").lower()
    if strategy in {"skip", ""}:
        return "clean"
    if strategy in {"webpage_clip", "pexels_video", "gif_search", "veo_clip"}:
        return "motion"
    if strategy == "generated_data_visual":
        return f"data-{str(directive.get('dataVisualKind') or scene_type or 'generic').lower()}"
    if strategy == "evidence_composite":
        return f"evidence-{str(directive.get('compositeVariant') or 'composite').lower()}"
    if strategy in {"webpage_capture", "existing_asset"}:
        return "screen"
    if strategy in {"generated_ai_image", "generated_motion_card"}:
        return "generated"
    if scene_type in {"proof", "brand_compare", "brand_focus"}:
        return "evidence"
    if scene_type == "reaction":
        return "reaction"
    if scene_type == "concept":
        return "concept"
    return "image"


def _scene_directive_blob(scene: dict[str, Any], directive: dict[str, Any]) -> str:
    return " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            directive.get("query"),
            directive.get("reason"),
            directive.get("acceptance"),
        )
    ).lower()


def _requires_visual_asset(scene: dict[str, Any], directive: dict[str, Any]) -> bool:
    scene_type = str(directive.get("sceneType") or "").lower()
    strategy = str(directive.get("strategy") or "").lower()
    if scene_type in {"proof", "brand_compare", "brand_focus", "product_demo", "cta"}:
        return True
    if strategy in {
        "generated_data_visual",
        "generated_ai_image",
        "webpage_capture",
        "webpage_clip",
        "evidence_composite",
        "existing_asset",
        "veo_clip",
    }:
        return True
    blob = _scene_directive_blob(scene, directive)
    if "$" in blob or "%" in blob or re.search(r"\b\d+(?:k|m|%)\b", blob):
        return True
    return bool(
        re.search(
            r"\b(chart|graph|bar|table|screenshot|screen|website|dashboard|demo|pricing|logo|product|data|report|visualize|show)\b",
            blob,
        )
    )


def _review_director(
    *,
    scene_decisions: list[dict[str, Any]],
    scenes: list[dict[str, Any]],
    topic: str,
    project_mode: str,
) -> list[dict[str, Any]]:
    """Claude reviews the full cut, Gemini vision-checks approved images, returns fixes for weak scenes."""
    # ── Step 1: Gemini vision check on approved image assets ──
    vision_failures: dict[int, str] = {}
    for item in scene_decisions:
        if str(item.get("status") or "") != "approved":
            continue
        idx = int(item.get("sceneIndex", -1))
        filename = str(item.get("selectedLabel") or "")
        if not filename or not filename.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
            continue
        asset_path = UPLOADS_DIR / filename
        if not asset_path.exists():
            continue
        scene = scenes[idx] if 0 <= idx < len(scenes) else {}
        line = str(scene.get("line") or "")
        visual = str(scene.get("visual") or "")
        try:
            data_uri = _encode_image_data_uri(asset_path)
        except VectorEngineError:
            continue
        vision_prompt = f"""Look at this image. It is supposed to be the visual for this line in a short video:

Line: "{line}"
Visual brief: "{visual}"

Answer these questions:
1. Does this image clearly relate to what the line is saying? (yes/no)
2. Is the image readable and clear, not blurry, blank, or showing an error page? (yes/no)
3. If it's a webpage screenshot, does it show the main content (not a cookie popup, login wall, or footer)? (yes/no/not-a-webpage)

Return JSON: {{"pass": true/false, "reason": "short reason"}}"""
        try:
            payload = ve_chat_completion(
                model="gemini-3.1-flash-preview",
                temperature=0,
                timeout=15,
                messages=[{
                    "role": "user",
                    "content": [
                        {"type": "text", "text": vision_prompt},
                        {"type": "image_url", "image_url": {"url": data_uri}},
                    ],
                }],
            )
            choices = payload.get("choices") or []
            raw = str((choices[0].get("message") or {}).get("content") or "").strip()
            start = raw.find("{")
            end = raw.rfind("}")
            if start >= 0 and end > start:
                parsed = json.loads(raw[start:end + 1])
                if not parsed.get("pass", True):
                    vision_failures[idx] = str(parsed.get("reason") or "Vision check failed")
                    log.info("review_director vision_fail: index=%d reason=%s", idx, vision_failures[idx])
        except (VectorEngineError, json.JSONDecodeError, ValueError, TypeError, KeyError):
            pass

    # ── Step 2: Build summary for Claude review ──
    scene_summaries: list[str] = []
    has_problems = False
    for item in scene_decisions:
        idx = int(item.get("sceneIndex", -1))
        status = item.get("status", "?")
        dr = item.get("directive") or {}
        strategy = dr.get("strategy", "?")
        source = str(item.get("sourceUrl") or "")[:60]
        meaning = dr.get("sceneMeaning", "")
        line = scenes[idx].get("line", "") if 0 <= idx < len(scenes) else ""
        judge = item.get("judge", "")
        debug = _scene_execution_debug(
            scene=scenes[idx] if 0 <= idx < len(scenes) else {},
            directive=dr,
            decision=item,
        ) if 0 <= idx < len(scenes) else {}

        summary = f"Scene {idx}: status={status}, strategy={strategy}, line={str(line)[:60]}"
        if meaning:
            summary += f", meaning={meaning}"
        if source:
            summary += f", source={source}"
        if judge:
            summary += f", judge={str(judge)[:60]}"
        if debug:
            summary += f", executionScore={debug.get('score')}, target={str(debug.get('targetVisual') or '')[:60]}"
            notes = list(debug.get("notes") or [])
            if notes:
                summary += f", executionNotes={'; '.join(str(n) for n in notes[:2])}"
        if idx in vision_failures:
            summary += f", VISION_FAILED={vision_failures[idx]}"
            has_problems = True
        scene_summaries.append(summary)

        if status != "approved" or "deterministic_fallback" in source:
            has_problems = True
        # Approved but no actual asset = empty white screen
        if status == "approved" and not item.get("selectedAssetId") and not item.get("cleanBeat"):
            has_problems = True
        if status == "approved" and item.get("budgetDeferred") and not item.get("selectedAssetId"):
            summary += ", EMPTY_SCENE=approved but no visual asset, screen is blank"
            has_problems = True
        high_value = _is_high_value_scene(scenes[idx] if 0 <= idx < len(scenes) else {}, dr, idx) if 0 <= idx < len(scenes) else False
        if debug and float(debug.get("score") or 0) < (8.0 if high_value else 7.0):
            has_problems = True

    if not has_problems:
        return []

    prompt = f"""You are the review director. You are judging whether the final chosen media actually matches the visual director's intent.

Your job: look at every scene below. Fix scenes that are:
- pending, empty, or failed
- using a deterministic fallback
- marked VISION_FAILED (Gemini looked at the image and said it doesn't match)
- marked EMPTY_SCENE (approved but has no visual asset — the audience sees a blank screen)
- marked with a low executionScore because the final asset drifted from the target visual

Think about what the LINE means in context, not what keywords it contains.
The visual director intent is the source of truth. The real page should only appear when the scene actually needs a real page, product UI, or CTA.

Available strategies: gif_search, pexels_photo, pexels_video, webpage_capture, webpage_clip, brave_image_search, serpapi_bing_images, gpt_search, generated_ai_image

Topic: {topic}
Project mode: {project_mode}

Current cut:
{chr(10).join(scene_summaries)}

Return JSON with ONLY the scenes that need fixing:
{{
  "fixes": [
    {{
      "sceneIndex": 1,
      "fixType": "wrong_tool|wrong_query|wrong_asset|missing_required_element|contains_forbidden_element|weak_semantic_match",
      "reason": "why the current result is wrong",
      "recommendedAction": "switch_tool|rewrite_query|repick_asset",
      "strategy": "optional strategy when switch_tool is needed",
      "query": "optional query when rewrite_query or switch_tool is needed",
      "mustKeep": ["optional key elements that must stay"],
      "mustAvoid": ["optional elements that must not appear"]
    }}
  ]
}}

If all scenes are fine, return {{"fixes": []}}.
Do NOT fix scenes that are already approved with good assets and passed vision check.

Hard rules:
- CTA scenes must use webpage_clip of the real destination page. Do not propose generated_ai_image, gif_search, or webpage_capture for CTA.
- Product demo scenes must prefer real product UI (webpage_clip or webpage_capture). Do not propose generated_ai_image for product_demo.
- Proof scenes that need real evidence must not be fixed with generated_ai_image.
- Hook scenes and product-bridge scenes need stronger-than-average visuals. If executionScore is low, fix them aggressively instead of letting them pass.
- Brand-focus scenes should not stay as weak generic generated art when a more specific scene can be found."""

    try:
        parsed = _director_reasoning_json(
            messages=[
                {"role": "system", "content": "You are a review director. Compare the final result to the director intent, then fix weak scenes with better strategies. Return exact JSON only."},
                {"role": "user", "content": prompt},
            ],
            temperature=0,
            request_timeout=60,
            deadline_seconds=70,
            retries=0,
            model=DIRECTOR_REASONING_MODEL,
            log_label="review_director",
        )
        fixes = list(parsed.get("fixes") or [])
        normalized_fixes: list[dict[str, Any]] = []
        for fix in fixes:
            if not isinstance(fix, dict) or "sceneIndex" not in fix:
                continue
            item = dict(fix)
            item["fixType"] = str(item.get("fixType") or "").strip().lower()
            item["recommendedAction"] = str(item.get("recommendedAction") or "").strip().lower()
            item["strategy"] = str(item.get("strategy") or "").strip().lower()
            item["query"] = str(item.get("query") or "").strip()
            item["mustKeep"] = [str(v).strip() for v in list(item.get("mustKeep") or []) if str(v).strip()]
            item["mustAvoid"] = [str(v).strip() for v in list(item.get("mustAvoid") or []) if str(v).strip()]
            normalized_fixes.append(item)
        log.info("review_director: %d fix(es) suggested, %d vision failures", len(normalized_fixes), len(vision_failures))
        return normalized_fixes
    except (VisualDirectorError, json.JSONDecodeError, ValueError, TypeError) as exc:
        log.warning("review_director LLM failed: %s", exc)
        return []


def _video_level_qa(
    *,
    scene_decisions: list[dict[str, Any]],
    imported_assets: list[dict[str, Any]],
    total_scenes: int,
    scenes: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    approved = [item for item in scene_decisions if str(item.get("status") or "") == "approved"]
    pending = [item for item in scene_decisions if str(item.get("status") or "") == "pending"]
    unresolved = [item for item in scene_decisions if str(item.get("status") or "") == "unresolved"]
    empty = [item for item in scene_decisions if str(item.get("status") or "") == "empty"]

    issues: list[str] = []
    blocking_issues: list[dict[str, Any]] = []
    strengths: list[str] = []
    flagged_scenes: list[int] = []
    scene_list = list(scenes or [])

    def _scene_for(index: int) -> dict[str, Any]:
        return scene_list[index] if 0 <= index < len(scene_list) else {}

    def _scene_qa_blob(scene: dict[str, Any], directive: dict[str, Any]) -> str:
        scene_values = [
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            scene.get("scenePurpose"),
            scene.get("sceneType"),
            scene.get("delivery"),
            scene.get("viralLane"),
            scene.get("cta"),
            scene.get("bridge"),
        ]
        if isinstance(scene.get("tags"), list):
            scene_values.extend(scene.get("tags") or [])
        directive_values = [
            directive.get("line"),
            directive.get("visual"),
            directive.get("purpose"),
            directive.get("sceneMeaning"),
            directive.get("visualIntent"),
            directive.get("sceneType"),
            directive.get("targetVisual"),
            directive.get("acceptance"),
            directive.get("query"),
        ]
        return " ".join(str(value or "") for value in [*scene_values, *directive_values]).lower()

    def _is_ad_or_product_scene(scene: dict[str, Any], directive: dict[str, Any]) -> bool:
        scene_type = str(directive.get("sceneType") or scene.get("sceneType") or "").lower()
        if scene_type in {"cta", "product_demo"}:
            return True
        blob = _scene_qa_blob(scene, directive)
        return any(
            token in blob
            for token in (
                "soft product",
                "ad scene",
                "soft ad",
                "advertis",
                "videocoding",
                "comment vc",
                "dm you the link",
                "product-led",
            )
        )

    approved_ratio = (len(approved) / float(max(1, total_scenes))) if total_scenes else 0.0
    if approved_ratio >= 0.85:
        strengths.append("Most scenes were approved with media.")
    elif approved_ratio >= 0.65:
        strengths.append("A majority of scenes were approved, but some gaps remain.")
    else:
        issues.append("Too many scenes were left unresolved or unfilled.")

    if empty or unresolved:
        indexes = [int(item.get("sceneIndex") or 0) for item in [*empty, *unresolved]]
        flagged_scenes.extend(indexes)
        issues.append(f"Scenes without a strong final asset: {indexes}.")

    if pending:
        indexes = [int(item.get("sceneIndex") or 0) for item in pending]
        flagged_scenes.extend(indexes)
        issues.append(f"Scenes still pending manual or secondary review: {indexes}.")

    families = [_decision_visual_family(item) for item in approved]
    longest_family_run = 0
    current_run = 0
    previous_family = ""
    for family in families:
        current_run = current_run + 1 if family == previous_family else 1
        longest_family_run = max(longest_family_run, current_run)
        previous_family = family
    if longest_family_run >= 3:
        issues.append("The cut still has a repetitive visual rhythm in consecutive approved scenes.")
    elif longest_family_run <= 2 and approved:
        strengths.append("Approved scenes show at least some visual-form variation.")

    generated_count = sum(1 for item in approved if _decision_visual_family(item).startswith(("generated", "data-")))
    longest_generated_run = 0
    current_generated_run = 0
    for item in approved:
        family = _decision_visual_family(item)
        if family.startswith(("generated", "data-")):
            current_generated_run += 1
            longest_generated_run = max(longest_generated_run, current_generated_run)
        else:
            current_generated_run = 0
    justified_generated_indexes: list[int] = []
    weak_generated_indexes: list[int] = []
    weak_high_value_indexes: list[int] = []
    for item in approved:
        directive = dict(item.get("directive") or {})
        strategy = str(directive.get("strategy") or "").lower()
        scene_type = str(directive.get("sceneType") or "").lower()
        visual_form = str(directive.get("visualForm") or "").lower()
        source_url = str(item.get("sourceUrl") or "")
        scene_index = int(item.get("sceneIndex") or 0)
        high_value = _is_high_value_scene({}, directive, scene_index)
        if strategy != "generated_ai_image":
            continue
        if source_url.startswith("generated:deterministic_fallback"):
            weak_generated_indexes.append(scene_index)
            if high_value:
                weak_high_value_indexes.append(scene_index)
            continue
        if scene_type in {"concept", "reaction"} and visual_form in {"concept_visual", "reaction", "developer_workflow", "scale_visual"}:
            justified_generated_indexes.append(scene_index)
            continue
        if any(
            token in " ".join(
                str(value or "")
                for value in (
                    directive.get("visual"),
                    directive.get("acceptance"),
                    directive.get("sceneMeaning"),
                    directive.get("visualIntent"),
                    directive.get("query"),
                )
            ).lower()
            for token in (
                "whiteboard",
                "written",
                "crossed out",
                "highlighted",
                "job listing",
                "bullet points",
                "handwritten",
                "equation",
                "split-screen",
            )
        ):
            justified_generated_indexes.append(scene_index)
        else:
            weak_generated_indexes.append(scene_index)
            if high_value:
                weak_high_value_indexes.append(scene_index)
    fallback_count = sum(
        1 for item in approved
        if str((item.get("directive") or {}).get("strategy") or "").lower() == "generated_data_visual"
        and str(item.get("sourceUrl") or "").startswith("generated:")
    )
    if fallback_count >= 2:
        issues.append(f"Too many scenes ({fallback_count}) rely on deterministic generated fallback visuals.")
    if weak_generated_indexes:
        issues.append(f"Some generated scenes still look like weak fallback instead of justified custom visuals: {sorted(set(weak_generated_indexes))}.")
    if longest_generated_run >= 3:
        issues.append(f"Too many generated scenes appear back-to-back (max generated run: {longest_generated_run}).")
    if weak_high_value_indexes:
        flagged_scenes.extend(weak_high_value_indexes)
        issues.append(f"High-value scenes still rely on weak generated visuals: {sorted(set(weak_high_value_indexes))}.")
    elif justified_generated_indexes:
        strengths.append("Custom concept scenes correctly used AI generation instead of drifting into unrelated stock or webpage captures.")
    elif generated_count == 0 and approved:
        strengths.append("No generated fallback was needed in the approved scenes.")

    source_hosts: dict[str, int] = {}
    host_urls: dict[str, set[str]] = {}
    for item in approved:
        source_url = str(item.get("sourceUrl") or "")
        host = _source_host(source_url)
        if host:
            source_hosts[host] = int(source_hosts.get(host) or 0) + 1
            host_urls.setdefault(host, set()).add(source_url)
    dominant_host = ""
    dominant_count = 0
    if source_hosts:
        dominant_host, dominant_count = max(source_hosts.items(), key=lambda pair: pair[1])
        dominant_unique_urls = len(host_urls.get(dominant_host) or set())
        if dominant_count >= max(3, round(len(approved) * 0.6)) and dominant_unique_urls <= 2:
            issues.append(f"One source still dominates too much of the final cut: {dominant_host}.")
        elif dominant_count >= max(3, round(len(approved) * 0.6)):
            strengths.append("A trusted source provides multiple distinct proof pages without repeating the exact same asset.")
        else:
            strengths.append("Approved scenes draw from a reasonably diverse set of sources.")

    weak_evidence_indexes: list[int] = []
    weak_cta_indexes: list[int] = []
    non_official_product_indexes: list[int] = []
    capture_query_indexes: list[int] = []
    motion_card_indexes: list[int] = []
    weak_ad_tail_indexes: list[int] = []
    for item in approved:
        directive = dict(item.get("directive") or {})
        scene_type = str(directive.get("sceneType") or "").lower()
        strategy = str(directive.get("strategy") or "").lower()
        scene_engine_mode = str(directive.get("sceneEngineMode") or "").lower()
        scene_index = int(item.get("sceneIndex") or 0)
        scene = _scene_for(scene_index)
        source_host = _source_host(str(item.get("sourceUrl") or ""))
        official_host = _source_host(str(directive.get("officialProductRoot") or ""))
        query_value = str(directive.get("query") or "").strip()
        evidence_blob = " ".join(
            str(value or "")
            for value in (
                directive.get("line"),
                directive.get("visual"),
                directive.get("purpose"),
                directive.get("query"),
                directive.get("acceptance"),
                directive.get("sceneMeaning"),
                directive.get("visualIntent"),
            )
        ).lower()
        combined_blob = f"{evidence_blob} {_scene_qa_blob(scene, directive)}"
        real_ui_required = _scene_needs_real_product_ui(evidence_blob) or _is_explicit_cta_scene_blob(evidence_blob)
        requires_real_evidence = (
            ((scene_type in {"cta", "product_demo"}) and real_ui_required)
            or (
                scene_type in {"proof", "brand_compare", "brand_focus"}
                and (
                    bool(list(directive.get("requiredTerms") or []))
                    or bool(re.search(r"\$\s?\d|\b\d+(?:k|m|%)\b", " ".join(
                        str(value or "")
                        for value in (
                            directive.get("line"),
                            directive.get("visual"),
                            directive.get("purpose"),
                            directive.get("query"),
                            directive.get("acceptance"),
                        )
                    ).lower()))
                    or any(token in " ".join(
                        str(value or "")
                        for value in (
                            directive.get("visual"),
                            directive.get("acceptance"),
                            directive.get("sceneMeaning"),
                            directive.get("visualIntent"),
                        )
                    ).lower() for token in ("website", "dashboard", "interface", "homepage", "job board", "screenshot"))
                )
            )
        )
        is_motion_card = strategy == "generated_motion_card" or "generated:motion_card" in str(item.get("sourceUrl") or "").lower()
        if is_motion_card:
            motion_card_indexes.append(scene_index)
        if _is_ad_or_product_scene(scene, directive) and strategy in {"generated_motion_card", "generated_data_visual", "skip"}:
            weak_ad_tail_indexes.append(scene_index)
        elif _is_ad_or_product_scene(scene, directive) and is_motion_card:
            weak_ad_tail_indexes.append(scene_index)
        if requires_real_evidence and strategy in {"generated_ai_image", "generated_motion_card", "generated_data_visual", "veo_clip", "skip"}:
            weak_evidence_indexes.append(scene_index)
        if scene_type == "cta" and strategy != "webpage_clip":
            weak_cta_indexes.append(scene_index)
        if strategy in {"webpage_capture", "webpage_clip"} and not _is_http_url(query_value):
            capture_query_indexes.append(scene_index)
        if _is_ai_mode(scene_engine_mode) and scene_type in {"product_demo", "cta"}:
            official_capture_fallback = bool(directive.get("officialCaptureFallback"))
            if not official_host:
                non_official_product_indexes.append(scene_index)
            elif official_capture_fallback:
                if strategy in {"webpage_capture", "webpage_clip"} and not _host_matches(official_host, source_host):
                    non_official_product_indexes.append(scene_index)
            elif not _host_matches(official_host, source_host):
                non_official_product_indexes.append(scene_index)
        if _is_ad_or_product_scene(scene, directive) and any(
            token in combined_blob
            for token in ("website", "dashboard", "demo", "product", "tool", "app", "link", "cta")
        ) and strategy in {"generated_motion_card", "generated_data_visual", "skip"}:
            weak_evidence_indexes.append(scene_index)
    if weak_evidence_indexes:
        flagged_scenes.extend(weak_evidence_indexes)
        issues.append(f"High-value scenes are still using weak visual forms: {sorted(set(weak_evidence_indexes))}.")
    if weak_cta_indexes:
        flagged_scenes.extend(weak_cta_indexes)
        issues.append(f"CTA scenes must be real webpage clips, but these were not: {sorted(set(weak_cta_indexes))}.")
    if capture_query_indexes:
        flagged_scenes.extend(capture_query_indexes)
        issues.append(f"Webpage capture/clip scenes had non-URL queries: {sorted(set(capture_query_indexes))}.")
    if non_official_product_indexes:
        flagged_scenes.extend(non_official_product_indexes)
        issues.append(f"AI-mode product scenes used non-official or unresolved hosts: {sorted(set(non_official_product_indexes))}.")
    if motion_card_indexes:
        flagged_scenes.extend(motion_card_indexes)
        if len(motion_card_indexes) >= 2:
            issues.append(f"Too many scenes are still motion cards instead of real visual material: {sorted(set(motion_card_indexes))}.")
    if weak_ad_tail_indexes:
        weak_ad_tail_indexes = sorted(set(weak_ad_tail_indexes))
        flagged_scenes.extend(weak_ad_tail_indexes)
        issues.append(f"Ad/product scenes still use placeholder visual forms: {weak_ad_tail_indexes}.")
        blocking_issues.append({
            "code": "weak_ad_product_visuals",
            "message": "Ad/product scenes must use real broll, product UI, webpage clips, GIFs, or selected assets instead of motion cards/data placeholders.",
            "sceneIndexes": weak_ad_tail_indexes,
        })
    if weak_cta_indexes:
        blocking_issues.append({
            "code": "cta_not_real_webpage_clip",
            "message": "CTA scenes must resolve to a real webpage clip before the cut is considered publish-ready.",
            "sceneIndexes": sorted(set(weak_cta_indexes)),
        })
    if non_official_product_indexes:
        blocking_issues.append({
            "code": "product_scene_not_official",
            "message": "Product scenes should use official product pages or approved uploaded product assets.",
            "sceneIndexes": sorted(set(non_official_product_indexes)),
        })

    cta_real = any(
        str((item.get("directive") or {}).get("sceneType") or "").lower() == "cta"
        and str((item.get("directive") or {}).get("strategy") or "").lower() in {"webpage_clip"}
        for item in approved
    )
    if cta_real:
        strengths.append("CTA scenes are using real product-facing material instead of synthetic fallback.")

    score = 100
    score -= len(empty) * 12
    score -= len(unresolved) * 14
    score -= len(pending) * 6
    score -= max(0, longest_family_run - 2) * 8
    score -= len(weak_generated_indexes) * 6
    score -= max(0, longest_generated_run - 2) * 10
    score -= fallback_count * 8
    dominant_unique_urls = len(host_urls.get(dominant_host) or set()) if dominant_host else 0
    if dominant_count >= max(3, round(len(approved) * 0.6)) and dominant_unique_urls <= 2:
        score -= 10
    if weak_evidence_indexes:
        score -= min(18, len(weak_evidence_indexes) * 6)
    if weak_cta_indexes:
        score -= min(20, len(weak_cta_indexes) * 10)
    if motion_card_indexes:
        score -= min(20, max(0, len(set(motion_card_indexes)) - 1) * 6)
    if weak_ad_tail_indexes:
        score -= min(28, len(set(weak_ad_tail_indexes)) * 10)
    if weak_high_value_indexes:
        score -= min(20, len(set(weak_high_value_indexes)) * 8)
    if capture_query_indexes:
        score -= min(20, len(set(capture_query_indexes)) * 8)
    if non_official_product_indexes:
        score -= min(35, len(set(non_official_product_indexes)) * 12)
    if blocking_issues:
        score = min(score, 64 if len(blocking_issues) >= 2 else 72)
    score = max(0, min(100, score))

    readiness = "strong" if score >= 78 else ("mixed" if score >= 55 else "weak")
    summary = (
        "High-confidence cut with healthy visual coverage."
        if readiness == "strong"
        else "Mixed-quality cut: some scenes are strong, but key weaknesses remain."
        if readiness == "mixed"
        else "Weak cut: too many unresolved or repetitive scenes remain."
    )

    return {
        "score": score,
        "readiness": readiness,
        "summary": summary,
        "approvedCount": len(approved),
        "pendingCount": len(pending),
        "emptyCount": len(empty),
        "unresolvedCount": len(unresolved),
        "generatedCount": generated_count,
        "generatedRunMax": longest_generated_run,
        "fallbackCount": fallback_count,
        "dominantHost": dominant_host,
        "flaggedScenes": sorted(set(flagged_scenes)),
        "issues": issues,
        "blockingIssues": blocking_issues,
        "needsManualReview": bool(blocking_issues or score < 55),
        "strengths": strengths,
    }


def _apply_review_fix(
    *,
    directive: dict[str, Any],
    fix: dict[str, Any],
    scene: dict[str, Any],
    topic: str,
) -> tuple[dict[str, Any], bool]:
    updated = dict(directive)
    fix_type = str(fix.get("fixType") or "").lower().strip()
    action = str(fix.get("recommendedAction") or "").lower().strip()
    new_strategy = str(fix.get("strategy") or "").lower().strip()
    new_query = str(fix.get("query") or "").strip()
    must_keep = [str(v).strip() for v in list(fix.get("mustKeep") or []) if str(v).strip()]
    must_avoid = [str(v).strip() for v in list(fix.get("mustAvoid") or []) if str(v).strip()]
    allowed = {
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
    changed = False

    if must_keep:
        current = [str(v).strip() for v in list(updated.get("mustHaveElements") or []) if str(v).strip()]
        updated["mustHaveElements"] = list(dict.fromkeys(current + must_keep))
        changed = True
    if must_avoid:
        current = [str(v).strip() for v in list(updated.get("mustNotHaveElements") or []) if str(v).strip()]
        updated["mustNotHaveElements"] = list(dict.fromkeys(current + must_avoid))
        changed = True

    if action == "switch_tool" and new_strategy in allowed:
        updated["strategy"] = new_strategy
        updated["query"] = _sanitize_fast_mode_query(new_strategy, new_query or str(updated.get("query") or ""), scene, topic)
        updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer switched the tool to better match the director intent.")
        updated["executionToolFit"] = f"{new_strategy} selected after reviewer rejection."
        changed = True
    elif action == "rewrite_query":
        strategy = str(updated.get("strategy") or "").lower().strip()
        if strategy and new_query:
            updated["query"] = _sanitize_fast_mode_query(strategy, new_query, scene, topic)
            updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer rewrote the query while keeping the tool fixed.")
            changed = True
    elif action == "repick_asset":
        updated["reviewRepickOnly"] = True
        updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer requested a better candidate from the same tool family.")
        changed = True
    else:
        if fix_type == "wrong_tool" and new_strategy in allowed:
            updated["strategy"] = new_strategy
            updated["query"] = _sanitize_fast_mode_query(new_strategy, new_query or str(updated.get("query") or ""), scene, topic)
            updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer corrected the tool choice.")
            updated["executionToolFit"] = f"{new_strategy} selected after reviewer correction."
            changed = True
        elif fix_type in {"wrong_query", "missing_required_element", "contains_forbidden_element", "weak_semantic_match"} and new_query:
            strategy = str(updated.get("strategy") or "").lower().strip()
            if strategy:
                updated["query"] = _sanitize_fast_mode_query(strategy, new_query, scene, topic)
                updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer tightened the query to improve semantic match.")
                changed = True
        elif fix_type == "wrong_asset":
            updated["reviewRepickOnly"] = True
            updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer requested a better asset from the same tool family.")
            changed = True

    updated = _normalize_skip_contract(updated)
    updated = _build_execution_plan(scene, updated, topic=topic)
    return updated, changed


def _scene_tool_queries(*, scene: dict[str, Any], directive: dict[str, Any], topic: str) -> dict[str, str]:
    director_queries = scene.get("directorQueries") if isinstance(scene.get("directorQueries"), dict) else {}
    base_directive = dict(directive or {})
    target = str(
        base_directive.get("targetVisual")
        or base_directive.get("visualIntent")
        or base_directive.get("query")
        or scene.get("visual")
        or scene.get("line")
        or topic
    ).strip()
    page_query = str(base_directive.get("officialProductRoot") or base_directive.get("query") or "").strip()
    if not _is_http_url(page_query):
        page_query = _product_demo_search_query(topic, scene, base_directive) or page_query

    tool_specs = {
        "gpt_search": "gpt_search",
        "pexels_photo": "pexels_photo",
        "pexels_video": "pexels_video",
        "brave_image_search": "brave_image_search",
        "serpapi_bing_images": "serpapi_bing_images",
        "gif_search": "gif_search",
    }
    queries: dict[str, str] = {}
    for provider, strategy in tool_specs.items():
        query_directive = {**base_directive, "strategy": strategy, "query": target}
        if strategy == "gif_search":
            queries[provider] = _reaction_media_query(scene, query_directive, topic=topic) or _compress_query_for_stock(target, limit=6) or target
        elif strategy == "pexels_video":
            queries[provider] = _compress_query_for_stock(target, limit=6) or _core_idea_query(scene, topic)
        elif strategy == "pexels_photo":
            queries[provider] = _compress_query_for_stock(target, limit=6) or _core_idea_query(scene, topic)
        else:
            queries[provider] = _tool_ready_query(scene, query_directive, strategy=strategy, topic=topic) or target
    queries["page_capture"] = page_query or queries.get("gpt_search") or target
    for key, value in director_queries.items():
        if key in queries or key in {"ai_image", "page_capture"}:
            cleaned_value = " ".join(str(value or "").split()).strip()
            if cleaned_value:
                queries[key] = cleaned_value
    return {key: " ".join(str(value or "").split()).strip() for key, value in queries.items() if str(value or "").strip()}


def _directive_requests_clean_beat(scene: dict[str, Any], directive: dict[str, Any]) -> bool:
    blob = " ".join(
        str(value or "")
        for value in (
            directive.get("visualIntent"),
            directive.get("targetVisual"),
            directive.get("reason"),
            scene.get("visual"),
            scene.get("purpose"),
        )
    ).lower()
    return any(
        token in blob
        for token in (
            "no overlay",
            "clean beat",
            "let the delivery breathe",
            "nothing should compete",
            "silence is the punchline",
            "flat delivery is the entire joke",
            "no visual overlay",
        )
    )


def _guard_invalid_product_demo_directive(
    *,
    scene: dict[str, Any],
    directive: dict[str, Any],
    topic: str,
    project_mode: str,
) -> dict[str, Any]:
    updated = dict(directive or {})
    scene_type = str(updated.get("sceneType") or "").lower()
    if _directive_requests_clean_beat(scene, updated):
        updated["strategy"] = "skip"
        updated["sceneType"] = "clean_beat"
        updated["intentSubtype"] = "clean_beat"
        updated["shouldOverlay"] = False
        updated["query"] = ""
        updated["reason"] = "Director requested a clean/no-overlay beat; execution must not invent a website capture."
        return updated
    if scene_type != "product_demo" or project_mode == "ad":
        return updated
    blob = " ".join(
        str(value or "")
        for value in (
            topic,
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            updated.get("visualIntent"),
            updated.get("targetVisual"),
        )
    ).lower()
    product_root = str(updated.get("officialProductRoot") or "").strip()
    has_real_product_signal = bool(_scene_needs_real_product_ui(blob) or _matched_brand_terms(blob) or _is_http_url(product_root))
    if has_real_product_signal:
        return updated
    fallback_strategy = _semantic_media_fallback_strategy(scene, updated, topic=topic)
    updated["sceneType"] = "concept"
    updated["intentSubtype"] = "concept"
    updated["visualForm"] = "concept_visual"
    updated["strategy"] = fallback_strategy
    updated["resolvedStrategy"] = fallback_strategy
    updated["importMode"] = "clip" if fallback_strategy in {"gif_search", "pexels_video"} else "image"
    updated["query"] = str(updated.get("targetVisual") or updated.get("visualIntent") or scene.get("visual") or scene.get("line") or topic)
    updated["reason"] = "Rejected hallucinated product-demo capture; the scene has no real product or webpage requirement."
    updated.pop("officialProductRoot", None)
    return updated


def run_visual_director(
    *,
    topic: str,
    plan: dict[str, Any],
    project_mode: str = "growth",
    scene_engine_mode: str = "pro",
    search_provider: str = "gpt_search",
    search_mode: str = "image-first",
    uploaded_assets: list[dict[str, Any]] | None = None,
    max_imports: int | None = None,
    production_context: dict[str, Any] | None = None,
    progress_callback: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    scenes = list((plan or {}).get("scenes") or [])
    if not scenes:
        return {"sceneDecisions": [], "importedAssets": [], "reportPath": ""}

    uploaded_assets = list(uploaded_assets or [])
    directives = _plan_directives(
        topic=topic,
        plan=plan,
        project_mode=project_mode,
        scene_engine_mode=scene_engine_mode,
        search_mode=search_mode,
        uploaded_assets=uploaded_assets,
        production_context=production_context,
    )
    for directive in directives:
        if isinstance(directive, dict):
            directive["sceneEngineMode"] = scene_engine_mode
    directives = [
        _guard_invalid_product_demo_directive(
            scene=scenes[index] if index < len(scenes) else {},
            directive=directive if isinstance(directive, dict) else {},
            topic=topic,
            project_mode=project_mode,
        )
        for index, directive in enumerate(directives)
    ]
    imported_assets: list[dict[str, Any]] = []
    scene_decisions: list[dict[str, Any]] = []
    search_leads: list[dict[str, Any]] = []
    used_asset_ids: set[str] = set()
    accepted_host_counts: dict[str, int] = {}
    previous_scene_host = ""
    max_imports = int(max_imports or 0)
    active_scene_indices: set[int] | None = None
    if max_imports > 0 and len(scenes) > max_imports:
        product_root = _topic_product_root(topic)
        product_host = urlparse(product_root).netloc.lower() if product_root else ""
        product_tokens = {
            token.lower()
            for token in re.split(r"[^a-zA-Z0-9]+", product_host)
            if len(token) >= 3 and token not in {"www", "com", "net", "org", "app", "ai"}
        }
        conversion_tokens = {
            "api",
            "cheap",
            "cheaper",
            "cost",
            "pricing",
            "comment",
            "link",
            "send",
            "cta",
            "try",
            "start",
        }
        scored_indices: list[tuple[int, int]] = []
        forced_indices: set[int] = set()
        for index, directive in enumerate(directives[: len(scenes)]):
            if not bool(directive.get("shouldOverlay", True)):
                scene_blob = " ".join(
                    str(value or "")
                    for value in (
                        scenes[index].get("line"),
                        scenes[index].get("visual"),
                        scenes[index].get("purpose"),
                    )
                ).lower()
                scene_type = str(directive.get("sceneType") or "").lower()
                if scene_type not in {"cta", "product_demo"} and not any(token in scene_blob for token in conversion_tokens):
                    continue
            scene = scenes[index] if index < len(scenes) else {}
            scene_blob = " ".join(
                str(value or "")
                for value in (
                    scene.get("line"),
                    scene.get("visual"),
                    scene.get("purpose"),
                    directive.get("query"),
                    directive.get("reason"),
                )
            ).lower()
            scene_type = str(directive.get("sceneType") or "").lower()
            strategy = str(directive.get("strategy") or "").lower()
            if strategy == "skip" and scene_type not in {"cta", "product_demo"} and not any(token in scene_blob for token in conversion_tokens):
                continue
            priority = int(directive.get("sequencePriority") or 0)
            score = priority
            if scene_type == "cta":
                score += 1000
                forced_indices.add(index)
            elif scene_type == "product_demo":
                score += 900
                forced_indices.add(index)
            elif scene_type in {"proof", "brand_compare", "brand_focus"}:
                score += 180
            elif scene_type == "concept":
                score += 60
            if strategy == "generated_data_visual":
                score += 520
                forced_indices.add(index)
            if product_host and product_host in scene_blob:
                score += 450
                forced_indices.add(index)
            if any(token in scene_blob for token in product_tokens):
                score += 220
            if any(token in scene_blob for token in conversion_tokens):
                score += 240
                if index >= max(0, len(scenes) - 3):
                    forced_indices.add(index)
            if project_mode == "ad" and index >= max(0, len(scenes) - 2):
                score += 180
            scored_indices.append((score, index))
        scored_indices.sort(key=lambda item: (-item[0], item[1]))
        active_scene_indices = set(forced_indices)
        for _, index in scored_indices:
            if len(active_scene_indices) >= max_imports:
                break
            active_scene_indices.add(index)
        if project_mode == "ad" and not any(
            str(directives[index].get("sceneType") or "").lower() == "cta"
            for index in active_scene_indices
        ):
            cta_indices = [
                index
                for index, directive in enumerate(directives[: len(scenes)])
                if str(directive.get("sceneType") or "").lower() == "cta"
            ]
            if cta_indices and active_scene_indices:
                lowest_active = sorted(
                    active_scene_indices,
                    key=lambda item: next((score for score, idx in scored_indices if idx == item), 0),
                )[0]
                active_scene_indices.discard(lowest_active)
                active_scene_indices.add(cta_indices[-1])
        log.info(
            "visual_director budget: topic=%r scenes=%d max_imports=%d active=%s",
            topic[:120],
            len(scenes),
            max_imports,
            sorted(active_scene_indices),
        )

    if progress_callback:
        try:
            progress_callback({
                "stage": "sourcing",
                "message": "Visual director is sourcing scene candidates.",
                "current": 0,
                "total": len(scenes),
            })
        except Exception:
            pass

    for scene_index, scene in enumerate(scenes):
        if progress_callback:
            try:
                progress_callback({
                    "stage": "scene",
                    "message": f"Sourcing scene {scene_index + 1} of {len(scenes)}.",
                    "current": scene_index + 1,
                    "total": len(scenes),
                    "sceneIndex": scene_index,
                })
            except Exception:
                pass
        directive = directives[scene_index] if scene_index < len(directives) else _fallback_directive(
            scene,
            scene_index,
            topic=topic,
            total_scenes=len(scenes),
            project_mode=project_mode,
            search_mode=search_mode,
            uploaded_assets=uploaded_assets,
        )
        if progress_callback:
            try:
                progress_callback({
                    "stage": "director_note",
                    "message": (
                        f"Scene {scene_index + 1}: {directive.get('strategy') or 'unknown'} "
                        f"query={str(directive.get('query') or '')[:120]}"
                    ),
                    "current": scene_index + 1,
                    "total": len(scenes),
                    "sceneIndex": scene_index,
                    "detail": {
                        "strategy": directive.get("strategy"),
                        "sceneType": directive.get("sceneType"),
                        "query": directive.get("query"),
                        "reason": directive.get("reason"),
                        "toolQueries": _scene_tool_queries(scene=scene, directive=directive, topic=topic),
                    },
                })
            except Exception:
                pass
        decision = {
            "sceneIndex": scene_index,
            "directive": directive,
            "status": "pending",
            "selectedAssetId": "",
            "selectedLabel": "",
            "judge": "",
            "reason": directive.get("reason") or "",
            "sourceUrl": "",
        }
        log.info(
            "visual_director scene_start: index=%d type=%s strategy=%s query=%r",
            scene_index,
            str(directive.get("sceneType") or ""),
            str(directive.get("strategy") or ""),
            str(directive.get("query") or "")[:160],
        )
        if str(directive.get("strategy") or "") == "skip" and not bool(directive.get("shouldOverlay", True)):
            if _is_ai_mode(scene_engine_mode) and str(directive.get("sceneType") or "").lower() == "product_demo":
                decision["status"] = "pending"
                decision["judge"] = "AI-mode product demo has no official URL capture; skip is not an acceptable clean beat."
                decision["qualityFlags"] = ["product_demo_requires_official_url_capture"]
                decision["weakApproved"] = True
            else:
                decision["status"] = "approved"
                decision["judge"] = "Intentional clean beat with no overlay."
                decision["cleanBeat"] = True
            scene_decisions.append(decision)
            log.info(
                "visual_director scene_done: index=%d status=%s asset=%s judge=%r",
                scene_index,
                decision["status"],
                "",
                decision.get("judge") or "",
            )
            continue
        if active_scene_indices is not None and scene_index not in active_scene_indices:
            if _requires_visual_asset(scene, directive) or (
                scene_engine_mode == "fast" and bool(directive.get("shouldOverlay", True))
            ):
                decision["status"] = "pending"
                decision["judge"] = f"Deferred by auto-source budget; this scene still needs a visual pass beyond the top {max_imports} scenes."
            else:
                decision["status"] = "approved"
                decision["judge"] = f"Budget kept this optional overlay clean; reserved deep sourcing for top {max_imports} scenes."
                decision["cleanBeat"] = True
                decision["budgetDeferred"] = True
            scene_decisions.append(decision)
            log.info("visual_director scene_skip_budget: index=%d status=%s", scene_index, decision["status"])
            continue

        picked_asset: dict[str, Any] | None = None
        if directive.get("strategy") == "existing_asset":
            picked_asset = _pick_existing_asset(uploaded_assets, used_asset_ids)
            if picked_asset:
                decision["status"] = "approved"
                decision["judge"] = "Reused an uploaded asset."
        elif directive.get("strategy") == "generated_data_visual":
            try:
                picked_asset = generate_data_visual_image(
                    title=str(scene.get("line") or ""),
                    subtitle=str(scene.get("visual") or ""),
                    accent=str(scene.get("purpose") or "DATA VISUAL"),
                    scene_type=str(directive.get("sceneType") or "proof"),
                )
                directive["placement"] = "top-card"
                directive["motionTreatment"] = "static"
                directive["dataVisualKind"] = str(picked_asset.get("visualKind") or "")
                gen_mode = str(picked_asset.get("generationMode") or "deterministic")
                if "ai_full" in gen_mode:
                    decision["sourceUrl"] = "generated:ai_data_visual"
                    picked_asset["sourceUrl"] = "generated:ai_data_visual"
                    decision["judge"] = f"Generated AI data visual ({gen_mode})."
                else:
                    decision["sourceUrl"] = "generated:deterministic_fallback"
                    picked_asset["sourceUrl"] = "generated:deterministic_fallback"
                    decision["judge"] = f"Deterministic fallback data visual ({gen_mode})."
                    scene_type = str(directive.get("sceneType") or "").lower()
                    if scene_engine_mode == "fast" or _is_hook_zone(scene_index) or _is_high_value_scene_type(scene_type):
                        decision["status"] = "pending"
                        decision["weakApproved"] = True
                        decision["qualityFlags"] = ["deterministic_fallback_rejected"]
                        decision["retryReason"] = "Deterministic fallback is not acceptable for fast mode, hook, or high-value scenes."
                        picked_asset = None
            except GeneratedVisualError as exc:
                decision["judge"] = f"Data visual generation failed: {exc}"
        elif directive.get("strategy") == "generated_ai_image":
            if str(directive.get("sceneType") or "").lower() == "product_demo":
                decision["judge"] = "Blocked generated product UI; product demo must use real UI capture."
                official_root = str(directive.get("officialProductRoot") or _scene_product_root(topic, scene, directive) or "").strip()
                if _is_ai_mode(scene_engine_mode) and _is_http_url(official_root):
                    directive["strategy"] = "webpage_capture"
                    directive["query"] = official_root
                    directive["officialProductRoot"] = official_root
                    directive["importMode"] = "image"
                    directive["searchMode"] = "none"
                    directive["motionTreatment"] = "static"
                elif _is_ai_mode(scene_engine_mode):
                    directive["strategy"] = "skip"
                    directive["query"] = _product_demo_search_query(topic, scene, directive)
                    directive["importMode"] = "image"
                    directive["searchMode"] = "none"
                    directive["motionTreatment"] = "static"
                else:
                    directive["strategy"] = "gpt_search"
                    directive["query"] = _product_demo_search_query(topic, scene, directive)
                    directive["searchMode"] = "web-first"
                directive = _build_execution_plan(scene, directive, topic=topic)
            else:
                try:
                    picked_asset = generate_ai_scene_image(
                        title=str(scene.get("line") or ""),
                        subtitle=str(directive.get("targetVisual") or directive.get("visualIntent") or scene.get("visual") or ""),
                        accent=str(scene.get("purpose") or "VISUAL"),
                        scene_type=str(directive.get("sceneType") or "concept"),
                        visual_form=str(directive.get("visualForm") or ""),
                    )
                    directive["placement"] = "top-card"
                    directive["motionTreatment"] = "gentle-push"
                    decision["sourceUrl"] = str(picked_asset.get("sourceUrl") or "generated:ai_image")
                    decision["judge"] = "Generated an AI scene image from the director prompt."
                except GeneratedVisualError as exc:
                    decision["judge"] = f"AI image generation failed: {exc}"
        elif directive.get("strategy") == "veo_clip":
            try:
                picked_asset = generate_veo_scene_clip(
                    title=str(scene.get("line") or ""),
                    subtitle=str(directive.get("targetVisual") or directive.get("visualIntent") or scene.get("visual") or directive.get("query") or ""),
                    accent=str(scene.get("purpose") or "VISUAL"),
                    scene_type=str(directive.get("sceneType") or "concept"),
                    visual_form=str(directive.get("visualForm") or ""),
                )
                directive["placement"] = "top-card"
                directive["motionTreatment"] = "cinematic-motion"
                decision["sourceUrl"] = str(picked_asset.get("sourceUrl") or "comfly:veo-3.1")
                decision["judge"] = "Generated a Comfly Veo 3.1 video clip from the Max mode director prompt."
            except GeneratedVisualError as exc:
                decision["judge"] = f"Veo clip generation failed: {exc}"
        elif directive.get("strategy") == "gif_search":
            # ── gif_search: Tenor (if key available) → Pexels video fallback ──
            gif_query = str(directive.get("query") or "")
            try:
                gif_results = search_gifs(gif_query, count=5)
                search_leads.extend(gif_results)
                decision["judge"] = f"GIF search returned {len(gif_results)} candidates."
            except TenorError as exc:
                gif_results = []
                decision["judge"] = f"GIF search failed: {exc}"
            # If Tenor/Giphy returned nothing, fall back to Pexels video for the same query
            if not gif_results:
                try:
                    gif_results = search_videos(gif_query, count=5)
                    search_leads.extend(gif_results)
                    decision["judge"] = f"gif_search fallback to Pexels video: {len(gif_results)} candidates."
                except PexelsError:
                    gif_results = []
            if gif_results:
                try:
                    pick = _pick_candidate(scene, directive, gif_results)
                except Exception:
                    pick = {"pickIndex": 0, "reason": "Fell back to the top GIF candidate after picker error."}
                pick_index = int(pick.get("pickIndex", -1))
                if 0 <= pick_index < len(gif_results):
                    picked_metadata = gif_results[pick_index]
                    decision["reason"] = str(pick.get("reason") or decision["reason"])
                    provider = str(picked_metadata.get("provider") or "")
                    try:
                        if provider == "tenor":
                            picked_asset = download_tenor_asset(str(picked_metadata.get("url") or ""))
                        else:
                            picked_asset = download_pexels_asset(str(picked_metadata.get("url") or ""))
                        if picked_asset:
                            ok, judge_reason = _asset_passes_basic_judge(picked_asset, directive)
                            decision["judge"] = judge_reason
                            if not ok:
                                picked_asset = None
                            else:
                                decision["sourceUrl"] = str(picked_metadata.get("url") or "")
                    except (TenorError, PexelsError) as exc:
                        decision["judge"] = f"GIF download failed: {exc}"
            if picked_asset is None and not str(decision.get("judge") or "").strip():
                decision["judge"] = "No GIF or video reaction candidate passed."
        if picked_asset is None and directive.get("strategy") != "skip":
            if picked_asset is None and _should_prefer_evidence_composite(directive, scene):
                try:
                    picked_asset = _try_evidence_composite(scene, directive)
                    if picked_asset:
                        directive["strategy"] = "evidence_composite"
                        directive["compositeVariant"] = str(picked_asset.get("compositeVariant") or "composite")
                        directive["placement"] = "top-card"
                        directive["motionTreatment"] = "static"
                        decision["judge"] = "Preferred a composite built from multiple real proof pages."
                        decision["sourceUrl"] = str(picked_asset.get("sourceUrl") or "")
                except GeneratedVisualError as exc:
                    decision["judge"] = f"Evidence composite failed: {exc}"

            attempts = _build_execution_retrieval_attempts(
                scene,
                directive,
                topic=topic,
                default_provider=search_provider,
                default_search_mode=search_mode,
            )
            for attempt in attempts:
                if picked_asset:
                    break
                attempt_strategy = str(attempt.get("strategy") or "")
                attempt_query = str(attempt.get("query") or "")
                attempt_import_mode = str(attempt.get("importMode") or directive.get("importMode") or "image")
                if not _strategy_allowed_by_execution_plan(directive, attempt_strategy):
                    continue

                if attempt_strategy in {"webpage_capture", "webpage_clip"} and attempt_query.startswith(("http://", "https://")):
                    try:
                        direct_image = _is_direct_image_url(attempt_query)
                        attempt_scene_type = str(directive.get("sceneType") or "").lower()
                        attempt_engine_mode = str(directive.get("sceneEngineMode") or "").lower()
                        screenshot_api_only = (
                            attempt_engine_mode == "ai"
                            and attempt_scene_type == "product_demo"
                            and attempt_strategy == "webpage_capture"
                            and not direct_image
                        )
                        picked_asset = import_url_asset(
                            url=attempt_query,
                            mode="image" if direct_image else ("clip" if attempt_strategy == "webpage_clip" else "image"),
                            device="desktop",
                            force_browser=not direct_image,
                            screenshot_api_only=screenshot_api_only,
                        )
                        if picked_asset:
                            ok, judge_reason = _asset_passes_basic_judge(picked_asset, directive)
                            decision["judge"] = judge_reason
                            if ok:
                                decision["sourceUrl"] = attempt_query
                                decision["reason"] = str(decision.get("reason") or directive.get("reason") or "")
                                break
                            if judge_reason == "Expected moving material but got a still asset.":
                                fallback_asset = _try_page_motion_fallback(
                                    url=attempt_query,
                                    directive=directive,
                                    decision=decision,
                                )
                                if fallback_asset:
                                    picked_asset = fallback_asset
                                    decision["reason"] = str(decision.get("reason") or directive.get("reason") or "")
                                    break
                            picked_asset = None
                    except (PageCaptureError, RemoteAssetError, ValueError) as exc:
                        picked_asset = None
                        detail = str(exc).strip()
                        decision["judge"] = detail or f"Page capture failed for {attempt_query[:80]}"
                    continue

                candidates, judge_note = _search_candidates_for_attempt(
                    attempt=attempt,
                    default_provider=search_provider,
                    default_search_mode=search_mode,
                )
                if judge_note:
                    decision["judge"] = judge_note
                if not candidates:
                    continue
                search_leads.extend(candidates)
                ranked_candidates = rank_candidates_for_scene(
                    scene,
                    {**directive, **attempt},
                    candidates,
                    topic=topic,
                    project_mode=project_mode,
                    uploaded_assets=uploaded_assets,
                )
                max_candidate_attempts = 3 if scene_engine_mode == "fast" and str(directive.get("sceneType") or "").lower() == "product_demo" else (2 if scene_engine_mode == "fast" else 4)
                candidate_attempts = ranked_candidates[:max_candidate_attempts] or [{"index": 0, "score": 0, "reasons": ["default candidate order"], "candidate": candidates[0]}]
                for candidate_attempt in candidate_attempts:
                    candidate_index = int(candidate_attempt.get("index", 0))
                    if not (0 <= candidate_index < len(candidates)):
                        continue
                    if not bool(candidate_attempt.get("keep", True)):
                        decision["judge"] = f"Rejected by scene-type ranking threshold ({int(candidate_attempt.get('score') or 0)}/{int(candidate_attempt.get('threshold') or 0)})."
                        continue
                    if _should_upgrade_weak_candidate_to_ai(
                        scene=scene,
                        directive={**directive, **attempt},
                        attempt_strategy=attempt_strategy,
                        candidate_attempt=candidate_attempt,
                    ):
                        decision["judge"] = (
                            "Rejected weak semantic candidate; upgrading this specific visual to AI generation instead of using a loose stock/search match."
                        )
                        continue
                    picked_metadata = candidates[candidate_index]
                    try:
                        pick = _pick_candidate(scene, {**directive, **attempt}, [picked_metadata])
                    except Exception:
                        pick = {"pickIndex": 0, "reason": "Fell back to ranked candidate."}
                    ranked_reason = "; ".join(candidate_attempt.get("reasons") or []) or "ranked candidate"
                    pick_reason = str(pick.get("reason") or ranked_reason or decision["reason"])
                    allowed, gate_reason = _passes_candidate_quality_gate(
                        candidate=picked_metadata,
                        directive={**directive, **attempt},
                        scene=scene,
                        pick_reason=pick_reason,
                    )
                    if not allowed:
                        decision["judge"] = gate_reason
                        continue
                    candidate_source_url = str(picked_metadata.get("url") or "")
                    scene_type = str(directive.get("sceneType") or "")
                    if _should_reject_for_low_diversity(
                        source_url=candidate_source_url,
                        scene_type=scene_type,
                        scene_index=scene_index,
                        previous_scene_host=previous_scene_host,
                        host_counts=accepted_host_counts,
                    ):
                        decision["judge"] = "Rejected repetitive source; looking for a more diverse scene."
                        continue
                    provider = str(picked_metadata.get("provider") or "")
                    try:
                        if provider == "pexels":
                            picked_asset = download_pexels_asset(str(picked_metadata.get("url") or ""))
                        else:
                            candidate_url = str(picked_metadata.get("url") or "")
                            direct_image = _is_direct_image_url(candidate_url)
                            force_browser = False if direct_image else _should_force_browser_capture(
                                picked_metadata,
                                scene_type=scene_type,
                                strategy=attempt_strategy,
                                import_mode=attempt_import_mode,
                            )
                            picked_asset = import_url_asset(
                                url=candidate_url,
                                mode="image" if direct_image else attempt_import_mode,
                                device="desktop",
                                force_browser=force_browser,
                            )
                    except (ValueError, PageCaptureError, RemoteAssetError, PexelsError):
                        picked_asset = None
                    if not picked_asset:
                        continue
                    ok, judge_reason = _asset_passes_basic_judge(picked_asset, {**directive, **attempt})
                    decision["judge"] = judge_reason
                    if not ok:
                        if judge_reason == "Expected moving material but got a still asset.":
                            motion_directive = {**directive, **attempt}
                            fallback_asset = _try_page_motion_fallback(
                                url=str(picked_metadata.get("url") or ""),
                                directive=motion_directive,
                                decision=decision,
                            )
                            if fallback_asset:
                                picked_asset = fallback_asset
                                directive["strategy"] = str(motion_directive.get("strategy") or directive.get("strategy") or "")
                                directive["importMode"] = str(motion_directive.get("importMode") or directive.get("importMode") or "image")
                                directive["motionTreatment"] = str(motion_directive.get("motionTreatment") or directive.get("motionTreatment") or "static")
                                decision["reason"] = pick_reason
                                decision["sourceUrl"] = str(picked_metadata.get("url") or "")
                                directive["query"] = attempt_query
                                break
                        picked_asset = None
                        continue
                    decision["reason"] = pick_reason
                    decision["sourceUrl"] = candidate_source_url
                    directive["strategy"] = attempt_strategy or str(directive.get("strategy") or "")
                    directive["query"] = attempt_query
                    if bool(attempt.get("officialCaptureFallback")):
                        directive["officialCaptureFallback"] = True
                        flags = list(decision.get("qualityFlags") or [])
                        if "official_capture_fallback_screenshot" not in flags:
                            flags.append("official_capture_fallback_screenshot")
                        decision["qualityFlags"] = flags
                        if not str(decision.get("judge") or "").strip():
                            decision["judge"] = "Approved real product screenshot fallback after official URL capture failed."
                    break

            if picked_asset is None and _strategy_allowed_by_execution_plan(directive, "evidence_composite"):
                try:
                    picked_asset = _try_evidence_composite(scene, directive)
                    if picked_asset:
                        directive["strategy"] = "evidence_composite"
                        directive["compositeVariant"] = str(picked_asset.get("compositeVariant") or "composite")
                        directive["placement"] = "top-card"
                        directive["motionTreatment"] = "static"
                        decision["judge"] = "Built a composite from multiple real proof pages."
                        decision["sourceUrl"] = str(picked_asset.get("sourceUrl") or "")
                except GeneratedVisualError as exc:
                    decision["judge"] = f"Evidence composite failed: {exc}"

            if picked_asset is None:
                scene_type_for_fallback = str(directive.get("sceneType") or "").lower()
                official_root_for_fallback = str(directive.get("officialProductRoot") or "").strip()
                if not official_root_for_fallback:
                    query_root = str(directive.get("query") or "").strip()
                    if query_root.startswith(("http://", "https://")):
                        official_root_for_fallback = query_root
                if picked_asset is None and scene_type_for_fallback == "cta":
                    decision["status"] = "pending"
                    decision["weakApproved"] = True
                    decision["qualityFlags"] = ["cta_requires_real_webpage_clip"]
                    decision["retryReason"] = "CTA requires a real webpage clip and cannot fall back to a screenshot or synthetic visual."
                if picked_asset is None and scene_type_for_fallback == "product_demo":
                    decision["status"] = "pending"
                    decision["weakApproved"] = True
                    decision["qualityFlags"] = ["product_demo_requires_real_product_ui"]
                    decision["retryReason"] = "Product demo requires real product UI capture; synthetic mockup and image-search fallback are blocked by policy."
                if picked_asset is None and scene_type_for_fallback not in {"cta", "product_demo", "proof"} and _strategy_allowed_by_execution_plan(directive, "generated_ai_image") and _should_try_ai_image(scene, directive):
                    try:
                        picked_asset = generate_ai_scene_image(
                            title=str(scene.get("line") or ""),
                            subtitle=str(directive.get("targetVisual") or directive.get("visualIntent") or scene.get("visual") or ""),
                            accent=str(scene.get("purpose") or "VISUAL"),
                            scene_type=str(directive.get("sceneType") or "concept"),
                            visual_form=str(directive.get("visualForm") or ""),
                        )
                        directive["strategy"] = "generated_ai_image"
                        directive["placement"] = "top-card"
                        directive["motionTreatment"] = "gentle-push"
                        decision["judge"] = "Generated an AI fallback image."
                    except GeneratedVisualError as exc:
                        decision["judge"] = f"AI image fallback failed: {exc}"
                if picked_asset is None and _strategy_allowed_by_execution_plan(directive, "generated_motion_card") and _should_use_generated_visual(scene, directive):
                    try:
                        picked_asset = generate_motion_concept_clip(
                            title=str(scene.get("line") or ""),
                            subtitle=str(scene.get("visual") or ""),
                            accent=str(scene.get("purpose") or "VISUAL"),
                        )
                        directive["placement"] = "top-card"
                        directive["motionTreatment"] = "graphic-motion"
                        decision["judge"] = "Generated a fallback motion concept clip."
                    except GeneratedVisualError as exc:
                        decision["status"] = "unresolved"
                        decision["judge"] = str(exc)
                if picked_asset is None and str(decision.get("status") or "") not in {"pending", "unresolved"}:
                    decision["status"] = "empty"
                    if not decision.get("judge"):
                        decision["judge"] = "No strong asset found; left scene without overlay."

        if picked_asset:
            asset_id = str(picked_asset.get("id") or "")
            if asset_id:
                used_asset_ids.add(asset_id)
            decision_source = str(decision.get("sourceUrl") or picked_asset.get("sourceUrl") or "")
            resolved_strategy = _resolved_strategy_from_asset(
                directive,
                picked_asset,
                decision_source=decision_source,
            )
            directive["resolvedStrategy"] = resolved_strategy
            if resolved_strategy and resolved_strategy != str(directive.get("strategy") or "").lower():
                directive["strategy"] = resolved_strategy
                import_mode, placement_hint, motion_hint = _fast_mode_defaults_for_strategy(resolved_strategy, directive)
                directive["importMode"] = import_mode
                directive["motionTreatment"] = motion_hint
                if not str(directive.get("placement") or "").strip():
                    directive["placement"] = placement_hint
            decision["resolvedStrategy"] = resolved_strategy
            host = _source_host(decision_source)
            if host:
                accepted_host_counts[host] = int(accepted_host_counts.get(host) or 0) + 1
                previous_scene_host = host

            final_scene_blob = _scene_blob_for_intent(
                {
                    "line": scene.get("line"),
                    "visual": scene.get("visual"),
                    "purpose": scene.get("purpose"),
                    "query": directive.get("query"),
                    "sceneMeaning": directive.get("sceneMeaning"),
                    "visualIntent": directive.get("visualIntent"),
                }
            )
            rewrite_reason = str(directive.get("executionRewriteReason") or "").lower()
            non_ui_product_drift = (
                scene_engine_mode == "fast"
                and str(directive.get("sceneType") or "").lower() == "product_demo"
                and not _scene_needs_real_product_ui(final_scene_blob)
                and resolved_strategy in {"webpage_capture", "webpage_clip"}
            )
            rewrite_generation_drift = (
                scene_engine_mode == "fast"
                and resolved_strategy in {"webpage_capture", "webpage_clip"}
                and ("best achieved through ai image generation" in rewrite_reason or "best achieved with ai generation" in rewrite_reason)
            )
            if non_ui_product_drift or rewrite_generation_drift:
                semantic_strategy = _semantic_media_fallback_strategy(scene, directive, topic=topic)
                directive["sceneType"] = "concept"
                directive["intentSubtype"] = "concept"
                directive["visualForm"] = "concept_visual"
                directive["strategy"] = semantic_strategy
                directive["resolvedStrategy"] = semantic_strategy
                directive["importMode"] = "clip" if semantic_strategy in {"gif_search", "pexels_video"} else "image"
                directive["placement"] = "top-card"
                directive["motionTreatment"] = "graphic-motion" if semantic_strategy == "gif_search" else ("static" if semantic_strategy == "pexels_video" else "gentle-push")
                directive["query"] = str(directive.get("targetVisual") or directive.get("visualIntent") or scene.get("visual") or scene.get("line") or "")
                directive.pop("officialProductRoot", None)
                decision["status"] = "pending"
                decision["qualityFlags"] = ["semantic_repair_retry"]
                decision["retryReason"] = "Scene drifted into an invalid webpage product asset and must retry with a semantic media tool."
                picked_asset = None

        if picked_asset:
            picked_asset["suggestedSceneIndex"] = scene_index
            strategy = str(directive.get("strategy") or "")
            placement = str(directive.get("placement") or "top-card")
            # Override placement based on actual file dimensions
            placement = suggest_placement(picked_asset, ad_enabled=bool((plan.get("bridge") or {}).get("enabled")), scene=scenes[scene_index] if scene_index < len(scenes) else None)
            picked_asset["directorPlacement"] = placement
            picked_asset["motionTreatment"] = str(directive.get("motionTreatment") or "gentle-push")
            picked_asset["directorStrategy"] = strategy
            picked_asset["directorReason"] = str(decision.get("reason") or "")
            picked_asset["directorJudge"] = str(decision.get("judge") or "")
            imported_assets.append(picked_asset)
            decision["status"] = "approved"
            decision["selectedAssetId"] = asset_id
            decision["selectedLabel"] = str(picked_asset.get("filename") or "")

        scene_decisions.append(decision)
        log.info(
            "visual_director scene_done: index=%d status=%s asset=%s judge=%r",
            scene_index,
            str(decision.get("status") or ""),
            str(decision.get("selectedAssetId") or ""),
            str(decision.get("judge") or "")[:180],
        )

    qa_summary = _video_level_qa(
        scene_decisions=scene_decisions,
        imported_assets=imported_assets,
        total_scenes=len(scenes),
        scenes=scenes,
    )

    # ── Review Director: Claude reviews the full cut and fixes weak scenes ──
    if scene_engine_mode == "fast":
        if progress_callback:
            try:
                progress_callback({
                    "stage": "qa",
                    "message": "Visual director is reviewing scene matches.",
                    "current": len(scenes),
                    "total": len(scenes),
                })
            except Exception:
                pass
        fixes = _review_director(
            scene_decisions=scene_decisions,
            scenes=scenes,
            topic=topic,
            project_mode=project_mode,
        )
        if fixes:
            log.info("review_director returned %d fix(es), re-executing", len(fixes))
            fix_indices = {int(f.get("sceneIndex", -1)) for f in fixes}
            fix_map = {int(f.get("sceneIndex", -1)): f for f in fixes}
            repick_only_indices: set[int] = set()
            original_decision_map: dict[int, dict[str, Any]] = {}
            # Update directives for fixed scenes
            for fix_index, fix in fix_map.items():
                if fix_index < 0 or fix_index >= len(directives):
                    continue
                original_decision = next((d for d in scene_decisions if d.get("sceneIndex") == fix_index), None)
                if not original_decision:
                    continue
                original_decision_map[fix_index] = original_decision
                status = str(original_decision.get("status") or "")
                has_asset = bool(original_decision.get("selectedAssetId"))
                is_fallback = "deterministic_fallback" in str(original_decision.get("sourceUrl") or "")
                d = directives[fix_index]
                scene_type = str((d.get("sceneType") or original_decision.get("directive", {}).get("sceneType") or "")).lower()
                updated_directive, changed = _apply_review_fix(
                    directive=d,
                    fix=fix,
                    scene=scenes[fix_index],
                    topic=topic,
                )
                if not changed:
                    fix_indices.discard(fix_index)
                    continue
                if scene_type == "cta":
                    updated_directive["strategy"] = "webpage_clip"
                    updated_directive["query"] = str(updated_directive.get("officialProductRoot") or updated_directive.get("query") or "")
                elif scene_type == "product_demo" and str(updated_directive.get("strategy") or "") == "generated_ai_image":
                    updated_directive["strategy"] = "webpage_clip" if str(updated_directive.get("officialProductRoot") or "").strip() else "webpage_capture"
                    updated_directive["query"] = str(updated_directive.get("officialProductRoot") or updated_directive.get("query") or "")
                elif scene_type == "proof" and str(updated_directive.get("strategy") or "") == "generated_ai_image":
                    fix_indices.discard(fix_index)
                    continue
                directives[fix_index] = updated_directive
                if bool(updated_directive.get("reviewRepickOnly")):
                    repick_only_indices.add(fix_index)

            # Second pass: re-execute only the fixed scenes through the same loop
            if fix_indices:
                for scene_index, scene in enumerate(scenes):
                    if scene_index not in fix_indices:
                        continue
                    directive = directives[scene_index]
                    decision = {
                        "sceneIndex": scene_index,
                        "directive": directive,
                        "status": "pending",
                        "selectedAssetId": "",
                        "selectedLabel": "",
                        "judge": "",
                        "reason": "Review director retry",
                        "sourceUrl": "",
                    }
                    log.info(
                        "review_director re-execute: index=%d strategy=%s query=%r",
                        scene_index, directive.get("strategy"), str(directive.get("query") or "")[:80],
                    )
                    picked_asset = None
                    if scene_index in repick_only_indices:
                        original_decision = dict(original_decision_map.get(scene_index) or {})
                        attempts = _build_execution_retrieval_attempts(
                            scene,
                            directive,
                            topic=topic,
                            default_provider=search_provider,
                            default_search_mode=search_mode,
                        )
                        search_leads: list[dict[str, Any]] = []
                        for attempt in attempts:
                            try:
                                search_leads.extend(
                                    _fetch_candidates_for_attempt(
                                        attempt={**attempt, "topic": topic},
                                        directive=directive,
                                        scene=scene,
                                        scene_index=scene_index,
                                        total_scenes=len(scenes),
                                        project_mode=project_mode,
                                    )
                                )
                            except Exception:
                                continue
                        candidates = [c for c in search_leads if str(c.get("assetId") or c.get("id") or "")]
                        if candidates:
                            previous_label = str(original_decision.get("selectedLabel") or "")
                            filtered = [c for c in candidates if str(c.get("filename") or "") != previous_label]
                            candidate_pool = filtered or candidates
                            try:
                                pick = _pick_candidate(scene, directive, candidate_pool)
                            except Exception:
                                pick = {"pickIndex": 0, "reason": "Reviewer fallback repick."}
                            pick_index = int(pick.get("pickIndex", -1))
                            if 0 <= pick_index < len(candidate_pool):
                                picked_metadata = candidate_pool[pick_index]
                                try:
                                    picked_asset = _materialize_candidate_asset(picked_metadata)
                                    if picked_asset:
                                        ok, judge_reason = _asset_passes_basic_judge(picked_asset, directive)
                                        decision["judge"] = judge_reason
                                        if not ok:
                                            picked_asset = None
                                        else:
                                            decision["sourceUrl"] = str(picked_metadata.get("url") or picked_metadata.get("sourceUrl") or "")
                                except Exception:
                                    picked_asset = None
                    # ── Execute the strategy (same logic as main loop) ──
                    if picked_asset is None and directive.get("strategy") == "gif_search":
                        gif_query = str(directive.get("query") or "")
                        try:
                            gif_results = search_gifs(gif_query, count=5)
                        except TenorError:
                            gif_results = []
                        if not gif_results:
                            try:
                                gif_results = search_videos(gif_query, count=5)
                            except PexelsError:
                                gif_results = []
                        if gif_results:
                            try:
                                pick = _pick_candidate(scene, directive, gif_results)
                            except Exception:
                                pick = {"pickIndex": 0, "reason": "Fallback to top candidate."}
                            pick_index = int(pick.get("pickIndex", -1))
                            if 0 <= pick_index < len(gif_results):
                                picked_metadata = gif_results[pick_index]
                                provider = str(picked_metadata.get("provider") or "")
                                try:
                                    if provider == "tenor":
                                        picked_asset = download_tenor_asset(str(picked_metadata.get("url") or ""))
                                    else:
                                        picked_asset = download_pexels_asset(str(picked_metadata.get("url") or ""))
                                    if picked_asset:
                                        ok, judge_reason = _asset_passes_basic_judge(picked_asset, directive)
                                        decision["judge"] = judge_reason
                                        if not ok:
                                            picked_asset = None
                                        else:
                                            decision["sourceUrl"] = str(picked_metadata.get("url") or "")
                                except (TenorError, PexelsError):
                                    pass
                    elif picked_asset is None and directive.get("strategy") in {"pexels_photo", "pexels_video"}:
                        query = str(directive.get("query") or "")
                        try:
                            if directive["strategy"] == "pexels_photo":
                                results = search_photos(query, count=5)
                            else:
                                results = search_videos(query, count=5)
                            if results:
                                picked_asset = download_pexels_asset(str(results[0].get("url") or ""))
                                decision["sourceUrl"] = str(results[0].get("url") or "")
                                decision["judge"] = "Review director pexels result."
                        except PexelsError:
                            pass
                    elif directive.get("strategy") == "generated_ai_image":
                        try:
                            picked_asset = generate_ai_scene_image(
                                title=str(scene.get("line") or ""),
                                subtitle=str(directive.get("query") or scene.get("visual") or ""),
                                accent=str(scene.get("purpose") or "VISUAL"),
                                scene_type=str(directive.get("sceneType") or "concept"),
                                visual_form=str(directive.get("visualForm") or ""),
                            )
                            decision["sourceUrl"] = "generated:ai_image"
                            decision["judge"] = "Review director generated AI image."
                        except GeneratedVisualError:
                            pass
                    elif directive.get("strategy") in {"brave_image_search", "serpapi_bing_images", "gpt_search"}:
                        try:
                            results = _search_candidates_for_attempt(
                                attempt={"provider": directive["strategy"], "query": str(directive.get("query") or ""), "searchMode": str(directive.get("searchMode") or "image-first")},
                                default_provider=str(directive.get("strategy") or "gpt_search"),
                                default_search_mode="image-first",
                            )
                            if results:
                                try:
                                    pick = _pick_candidate(scene, directive, results)
                                except Exception:
                                    pick = {"pickIndex": 0, "reason": "Fallback."}
                                pick_index = int(pick.get("pickIndex", -1))
                                if 0 <= pick_index < len(results):
                                    picked_metadata = results[pick_index]
                                    picked_asset = download_pexels_asset(str(picked_metadata.get("url") or ""))
                                    if picked_asset:
                                        decision["sourceUrl"] = str(picked_metadata.get("url") or "")
                                        decision["judge"] = "Review director search result."
                        except Exception:
                            pass

                    if picked_asset:
                        asset_id = str(picked_asset.get("assetId") or f"fix_{uuid.uuid4().hex[:8]}")
                        used_asset_ids.add(asset_id)
                        picked_asset["suggestedSceneIndex"] = scene_index
                        picked_asset["directorPlacement"] = str(directive.get("placement") or "top-card")
                        picked_asset["motionTreatment"] = str(directive.get("motionTreatment") or "gentle-push")
                        picked_asset["directorStrategy"] = str(directive.get("strategy") or "")
                        picked_asset["directorJudge"] = "Fixed by review director."
                        imported_assets.append(picked_asset)
                        decision["status"] = "approved"
                        decision["selectedAssetId"] = asset_id
                        decision["selectedLabel"] = str(picked_asset.get("filename") or "")
                        decision["judge"] = "Fixed by review director."
                        # Replace old decision
                        for i, d in enumerate(scene_decisions):
                            if d.get("sceneIndex") == scene_index:
                                scene_decisions[i] = decision
                                break
                        log.info("review_director fixed: index=%d asset=%s", scene_index, asset_id)
                    else:
                        log.info("review_director fix failed: index=%d", scene_index)

                # Re-run QA after fixes
                qa_summary = _video_level_qa(
                    scene_decisions=scene_decisions,
                    imported_assets=imported_assets,
                    total_scenes=len(scenes),
                    scenes=scenes,
                )

        for item in scene_decisions:
            scene_index = int(item.get("sceneIndex") or -1)
            scene = scenes[scene_index] if 0 <= scene_index < len(scenes) else {}
            directive = dict(item.get("directive") or {})
            item["toolQueries"] = _scene_tool_queries(scene=scene, directive=directive, topic=topic)
            item["executionDebug"] = _scene_execution_debug(
                scene=scene,
                directive=directive,
                decision=item,
            )

    if progress_callback:
        try:
            progress_callback({
                "stage": "qa",
                "message": "Visual director is running final QA and review.",
                "current": len(scenes),
                "total": len(scenes),
            })
        except Exception:
            pass

    # Flag weak scenes with suggested retry strategies for the frontend
    retry_suggestions: list[dict[str, Any]] = []
    for decision in scene_decisions:
        status = str(decision.get("status") or "")
        directive = dict(decision.get("directive") or {})
        old_strategy = str(directive.get("strategy") or "")
        source_url = str(decision.get("sourceUrl") or "")
        scene_index = int(decision.get("sceneIndex") or 0)
        scene = scenes[scene_index] if 0 <= scene_index < len(scenes) else {}
        scene_type = str(directive.get("sceneType") or "").lower()
        scene_blob = " ".join(
            str(value or "")
            for value in (
                scene.get("line"),
                scene.get("visual"),
                scene.get("purpose"),
                scene.get("scenePurpose"),
                directive.get("line"),
                directive.get("visual"),
                directive.get("purpose"),
                directive.get("sceneMeaning"),
                directive.get("visualIntent"),
                directive.get("query"),
            )
        ).lower()
        ad_or_product_scene = (
            scene_type in {"cta", "product_demo"}
            or any(token in scene_blob for token in ("soft product", "soft ad", "ad scene", "videocoding", "comment vc", "dm you the link", "product-led"))
        )

        needs_retry = False
        reason = ""
        if status in {"pending", "empty", "unresolved"}:
            needs_retry = True
            reason = f"Scene is {status}"
        elif status == "approved" and "deterministic_fallback" in source_url:
            needs_retry = True
            reason = "Approved but using deterministic fallback visual"
        elif status == "approved" and old_strategy == "generated_data_visual" and "ai_full" not in str(decision.get("judge") or ""):
            needs_retry = True
            reason = "Approved but AI generation may have failed silently"
        elif (
            status == "approved"
            and ad_or_product_scene
            and old_strategy in {"generated_motion_card", "generated_data_visual", "skip"}
        ):
            needs_retry = True
            reason = "Ad/product scene still uses placeholder visual form"

        if not needs_retry:
            continue

        # Prefer LLM-provided fallback over hardcoded rules
        directive = dict(decision.get("directive") or {})
        suggested = str(directive.get("fallbackStrategy") or "").lower()
        suggested_query = str(directive.get("fallbackQuery") or "")
        if not suggested or suggested == old_strategy:
            official_root = str(directive.get("officialProductRoot") or "").strip()
            if scene_type == "cta" and _is_http_url(official_root):
                suggested = "webpage_clip"
                suggested_query = official_root
            elif scene_type == "product_demo":
                if _is_http_url(official_root):
                    suggested = "webpage_capture"
                    suggested_query = official_root
                elif _is_ai_mode(scene_engine_mode):
                    suggested = "skip"
                    suggested_query = _product_demo_search_query(topic, scene, directive)
                else:
                    suggested = "gpt_search"
                    suggested_query = _product_demo_search_query(topic, scene, directive)
            elif scene_type == "reaction":
                suggested = "gif_search"
                suggested_query = suggested_query or _reaction_media_query(scene, directive, topic=topic)
            elif scene_type in {"concept", "transition"}:
                suggested = "generated_ai_image" if _should_try_ai_image(scene, directive) else _semantic_media_fallback_strategy(scene, directive, topic=topic)
                suggested_query = suggested_query or str(directive.get("targetVisual") or directive.get("visualIntent") or scene.get("visual") or scene.get("line") or "")
            else:
                suggested = "gpt_search"
                suggested_query = suggested_query or _tool_ready_query(scene, directive, strategy="gpt_search", topic=topic)
        retry_suggestions.append({
            "sceneIndex": int(decision.get("sceneIndex") or 0),
            "currentStrategy": old_strategy,
            "suggestedRetryStrategy": suggested,
            "suggestedRetryQuery": suggested_query,
            "status": status,
            "reason": reason,
        })
    if retry_suggestions:
        qa_summary["retrySuggestions"] = retry_suggestions
        qa_summary["issues"].append(f"{len(retry_suggestions)} scene(s) could benefit from retry with alternative strategy.")

    VISUAL_DIRECTOR_DIR.mkdir(parents=True, exist_ok=True)
    report_path = VISUAL_DIRECTOR_DIR / f"director_{uuid.uuid4().hex[:8]}.json"
    report_path.write_text(
        json.dumps(
            {
                "topic": topic,
                "projectMode": project_mode,
                "sceneEngineMode": scene_engine_mode,
                "productionContext": production_context or {},
                "sceneDecisions": scene_decisions,
                "importedAssets": imported_assets,
                "qaSummary": qa_summary,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    log.info(
        "visual_director complete: report=%s approved=%d imported=%d qa=%s",
        report_path,
        sum(1 for item in scene_decisions if item.get("status") == "approved"),
        len(imported_assets),
        qa_summary.get("score"),
    )
    return {
        "sceneDecisions": scene_decisions,
        "importedAssets": imported_assets,
        "reportPath": str(report_path),
        "searchLeads": search_leads,
        "qaSummary": qa_summary,
        "sceneEngineMode": scene_engine_mode,
        "productionContext": production_context or {},
    }
