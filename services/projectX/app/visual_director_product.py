from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from typing import Any, Callable
from urllib.parse import urlparse

from .asset_search import AssetSearchError, search_asset_ideas
from .product_resolver import resolve_product_root
from .visual_director_reasoning import _execution_json
from .visual_director_text import clean_product_candidate_term as _clean_product_candidate_term


log = logging.getLogger("projectX.visual_director")


@dataclass(frozen=True)
class ProductRootDependencies:
    is_http_url: Callable[[str], bool]
    scene_intent_dict: Callable[[dict[str, Any]], dict[str, Any]]
    scene_product_match: Callable[[str, dict[str, Any], dict[str, Any]], dict[str, Any] | None]
    scene_needs_real_product_ui: Callable[[str], bool]
    source_host: Callable[[str], str]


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


_OFFICIAL_ROOT_SEARCH_CACHE: dict[str, str] = {}


def scene_product_root(
    topic: str,
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    deps: ProductRootDependencies,
) -> str:
    explicit_root = str(directive.get("officialProductRoot") or "").strip()
    if deps.is_http_url(explicit_root):
        return explicit_root
    for source in (directive, deps.scene_intent_dict(scene)):
        for key in ("url", "officialUrl", "productUrl", "sourceUrl"):
            value = str(source.get(key) or "").strip() if isinstance(source, dict) else ""
            if deps.is_http_url(value):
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


def candidate_product_name_for_official_search(
    topic: str,
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    deps: ProductRootDependencies,
) -> str:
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
    product_match = deps.scene_product_match("", scene, directive)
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
            *list((deps.scene_intent_dict(scene).get("entities") or [])),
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

def product_key_for_host_match(product_name: str) -> str:
    key = str(product_name or "").lower()
    key = re.sub(r"\b(ai|app|studio|labs|official|website)\b", " ", key)
    key = key.replace(" dot ", ".")
    key = re.sub(r"[^a-z0-9]+", "", key)
    return key


def product_name_tokens(product_name: str) -> list[str]:
    return [
        token
        for token in re.split(r"[^a-z0-9]+", str(product_name or "").lower())
        if len(token) >= 3 and token not in {"the", "official", "website", "site", "app", "tool", "tools", "free"}
    ]


def looks_like_docs_or_support_url(value: str) -> bool:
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


def normalize_official_homepage_url(
    value: str,
    product_name: str = "",
    *,
    deps: ProductRootDependencies,
) -> str:
    if not deps.is_http_url(value):
        return ""
    if looks_like_docs_or_support_url(value):
        return ""
    parsed = urlparse(str(value or "").strip())
    host = parsed.netloc
    if not host:
        return ""
    path = (parsed.path or "").rstrip("/")
    path_parts = [part for part in path.split("/") if part]
    host_key = re.sub(r"[^a-z0-9]+", "", host.lower())
    product_tokens = product_name_tokens(product_name)
    product_key = product_key_for_host_match(product_name)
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


def resolve_official_product_root_by_search(
    topic: str,
    scene: dict[str, Any],
    directive: dict[str, Any],
    *,
    deps: ProductRootDependencies,
) -> str:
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
    if not deps.scene_needs_real_product_ui(scene_blob):
        return ""
    product_name = candidate_product_name_for_official_search(topic, scene, directive, deps=deps)
    product_key = product_key_for_host_match(product_name)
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
        normalized = normalize_official_homepage_url(official_url, product_name, deps=deps)
        if normalized and confidence in {"high", "medium"}:
            host = deps.source_host(normalized)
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
    product_tokens = product_name_tokens(product_name)
    product_blob_key = re.sub(r"[^a-z0-9]+", "", product_name.lower())
    for item in list((payload.get("payload") or {}).get("results") or []):
        url = str(item.get("url") or "").strip()
        if not deps.is_http_url(url):
            continue
        if looks_like_docs_or_support_url(url):
            continue
        host = deps.source_host(url)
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
        normalized_candidate = normalize_official_homepage_url(candidate_root, product_name, deps=deps)
        if normalized_candidate and (best is None or score > best[0]):
            best = (score, normalized_candidate)
    if best:
        _OFFICIAL_ROOT_SEARCH_CACHE[cache_key] = best[1]
        return best[1]
    _OFFICIAL_ROOT_SEARCH_CACHE[cache_key] = ""
    return ""
