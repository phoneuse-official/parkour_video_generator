from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

from .brave_client import BraveSearchError, search_images as brave_search_images
from .comfly_client import ComflyError, chat_completion, extract_text
from .config import SEARCH_RESULTS_DIR
from .pexels_client import PexelsError, search_photos, search_videos
from .serpapi_client import SerpApiError, search_bing_images
from .tenor_client import search_gifs


class AssetSearchError(RuntimeError):
    pass


_BAD_RESULT_MARKERS = (
    "domain is for sale",
    "buy this domain",
    "this domain is for sale",
    "domain for sale",
    "start payment plan",
    "afternic",
    "dan.com",
    "sedo",
    "hugedomains",
    "parkingcrew",
    "bodis",
    "undeveloped.com",
    "parked free",
    "website coming soon",
    "launching soon",
    "under construction",
    "template preview",
)


def _write_search_results(query: str, provider: str, model: str, parsed: dict[str, Any]) -> dict[str, Any]:
    SEARCH_RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    result_id = f"search_{uuid.uuid4().hex[:8]}"
    output_path = SEARCH_RESULTS_DIR / f"{result_id}.json"
    output_path.write_text(json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "id": result_id,
        "provider": provider,
        "model": model,
        "path": str(output_path),
        "payload": parsed,
    }


def _filter_results(
    results: list[dict[str, Any]],
    *,
    count: int,
    required_terms: list[str],
    excluded_terms: list[str],
) -> list[dict[str, Any]]:
    filtered: list[dict[str, Any]] = []
    for item in results:
        blob = " ".join(
            [
                str(item.get("title") or ""),
                str(item.get("url") or ""),
                str(item.get("page_url") or ""),
                str(item.get("rationale") or ""),
                str(item.get("suggested_scene") or ""),
            ]
        ).lower()
        if any(marker in blob for marker in _BAD_RESULT_MARKERS):
            continue
        filtered.append(item)
    results = filtered
    if excluded_terms:
        filtered = []
        for item in results:
            blob = " ".join(
                [
                    str(item.get("title") or ""),
                    str(item.get("url") or ""),
                    str(item.get("page_url") or ""),
                    str(item.get("rationale") or ""),
                ]
            ).lower()
            if any(term.lower() in blob for term in excluded_terms):
                continue
            filtered.append(item)
        results = filtered
    if required_terms:
        filtered = []
        for item in results:
            blob = " ".join(
                [
                    str(item.get("title") or ""),
                    str(item.get("url") or ""),
                    str(item.get("page_url") or ""),
                    str(item.get("rationale") or ""),
                ]
            ).lower()
            if any(term.lower() in blob for term in required_terms):
                filtered.append(item)
        if filtered:
            results = filtered
    return results[:count]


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


def search_asset_ideas(
    *,
    query: str,
    provider: str = "gpt_search",
    count: int = 6,
    search_mode: str = "mixed",
    required_terms: list[str] | None = None,
    excluded_terms: list[str] | None = None,
) -> dict[str, Any]:
    required_terms = [str(term or "").strip() for term in (required_terms or []) if str(term or "").strip()]
    excluded_terms = [str(term or "").strip() for term in (excluded_terms or []) if str(term or "").strip()]

    # ── Pexels provider (photos or videos) ──
    if provider in ("pexels_photo", "pexels_video", "pexels"):
        try:
            if provider == "pexels_video":
                results = search_videos(query, count=count)
            else:
                results = search_photos(query, count=count)
        except PexelsError as exc:
            raise AssetSearchError(str(exc)) from exc
        parsed = {"query": query, "results": _filter_results(results, count=count, required_terms=required_terms, excluded_terms=excluded_terms)}
        return _write_search_results(query, provider, "pexels-api", parsed)

    if provider in ("gif_search", "gif"):
        results = search_gifs(query, count=count)
        parsed = {"query": query, "results": _filter_results(results, count=count, required_terms=required_terms, excluded_terms=excluded_terms)}
        return _write_search_results(query, "gif_search", "giphy-tenor", parsed)

    if provider == "brave_image_search":
        try:
            results = brave_search_images(query, count=count)
        except BraveSearchError as exc:
            raise AssetSearchError(str(exc)) from exc
        parsed = {"query": query, "results": _filter_results(results, count=count, required_terms=required_terms, excluded_terms=excluded_terms)}
        return _write_search_results(query, provider, "brave-image-api", parsed)

    if provider == "serpapi_bing_images":
        try:
            results = search_bing_images(query, count=count)
        except SerpApiError as exc:
            raise AssetSearchError(str(exc)) from exc
        parsed = {"query": query, "results": _filter_results(results, count=count, required_terms=required_terms, excluded_terms=excluded_terms)}
        return _write_search_results(query, provider, "serpapi-bing-images", parsed)

    model = "gpt-5-search-api-2025-10-14"
    if provider == "doubao_search":
        model = "doubao-lite-4k"

    mode_rules = {
        "image-first": (
            "Prioritize direct image URLs, CDN-hosted screenshots, blog hero images, press images, Wikimedia images, logos, and pages with obvious og:image assets. "
            "Avoid stock listing pages, search result pages, Pinterest boards, and thin pages unless no better option exists. "
            "If the page has a strong og:image or twitter:image, return that page only if the image can likely be extracted."
        ),
        "web-first": (
            "Prioritize official product pages, documentation pages, dashboards, and webpages that should be screenshot or clipped. "
            "Use source_type=webpage or documentation unless a direct image is clearly better."
        ),
        "mixed": (
            "Return a balanced mix of direct image assets and official webpages that are worth screenshotting."
        ),
    }
    intent_hint = ""
    lower_query = query.lower()
    if any(token in lower_query for token in ("pdf", "document", "paper", "file preview", "slides", "presentation")):
        intent_hint = (
            "This scene needs a document-style visual. Prefer PDF previews, document screenshots, research-paper pages, "
            "slide thumbnails, or file-viewer screenshots. Avoid unrelated product homepages unless the document is shown on that homepage."
        )
    elif any(token in lower_query for token in ("dashboard", "ui", "interface", "app screen", "website", "homepage", "landing page")):
        intent_hint = (
            "This scene needs a real interface or website view. Prefer screenshots or official product pages that clearly show the UI."
        )

    prompt = f"""
You are helping plan short-form video assets.

Return strict JSON with keys:
- query: string
- results: array of objects with keys title, asset_type, source_type, url, rationale, suggested_scene

Rules:
- Query: {query}
- Return up to {count} relevant visual asset leads.
- Prefer official sites, documentation pages, product homepages, feature pages, demo pages, pricing pages, or highly recognizable public references.
- Search mode: {search_mode}
- {mode_rules.get(search_mode, mode_rules['mixed'])}
- Required terms that must appear in the result title, URL, or rationale when possible: {required_terms or ['']}
- Excluded terms that must not appear in the result title, URL, or rationale: {excluded_terms or ['']}
- Never return parked domains, domain-sale pages, coming-soon placeholders, template previews, or made-up product sites.
- Visual intent hint: {intent_hint or 'Match the scene visually, not just semantically.'}
- Use source_type values from: webpage, image, screenshot, concept, brand, documentation.
- You have web search available. Every result must include a real working http(s) URL.
- Never leave url empty.
- If you do not have a direct image URL, return the official webpage URL that should be captured.
- Prefer URLs that are easy to screenshot and visually useful.
- Keep rationale and suggested_scene short.
- Do not substitute adjacent or competitor products. If the scene is about a specific tool or platform, results must stay on that exact entity.
""".strip()

    try:
        payload = chat_completion(
            model=model,
            messages=[
                {"role": "system", "content": "You produce concise JSON asset leads for video editors."},
                {"role": "user", "content": prompt},
            ],
            temperature=0.4,
        )
    except ComflyError as exc:
        raise AssetSearchError(str(exc)) from exc

    raw = extract_text(payload).strip()
    cleaned = _extract_json_object(raw)

    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise AssetSearchError(f"Search model did not return valid JSON: {raw[:400]}") from exc

    parsed["results"] = _filter_results(list(parsed.get("results") or []), count=count, required_terms=required_terms, excluded_terms=excluded_terms)
    return _write_search_results(query, provider, model, parsed)
