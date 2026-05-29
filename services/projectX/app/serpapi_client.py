from __future__ import annotations

import json
import urllib.parse
import urllib.request
from typing import Any

from .config import SERPAPI_API_KEY_FILE

SERPAPI_SEARCH_URL = "https://serpapi.com/search.json"


class SerpApiError(RuntimeError):
    pass


def _api_key() -> str:
    if SERPAPI_API_KEY_FILE.exists():
        key = SERPAPI_API_KEY_FILE.read_text(encoding="utf-8").strip()
        if key:
            return key
    raise SerpApiError("SerpApi key not found. Add it to runtime/serpapi_api_key.txt")


def _request(params: dict[str, Any]) -> dict[str, Any]:
    query = urllib.parse.urlencode(params)
    req = urllib.request.Request(
        f"{SERPAPI_SEARCH_URL}?{query}",
        headers={"User-Agent": "ProjectX/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="ignore")
        raise SerpApiError(f"SerpApi error {exc.code}: {exc.reason} — {body[:200]}") from exc
    except urllib.error.URLError as exc:
        raise SerpApiError(f"SerpApi request failed: {exc.reason}") from exc


def search_bing_images(query: str, *, count: int = 5) -> list[dict[str, Any]]:
    data = _request(
        {
            "engine": "bing_images",
            "q": query,
            "count": min(count, 10),
            "api_key": _api_key(),
        }
    )
    if data.get("error"):
        raise SerpApiError(str(data.get("error")))
    results: list[dict[str, Any]] = []
    for item in data.get("images_results") or []:
        title = str(item.get("title") or query).strip() or query
        direct_url = str(item.get("original") or item.get("image") or item.get("thumbnail") or "").strip()
        page_url = str(item.get("link") or item.get("source") or "").strip()
        source = str(item.get("source") or item.get("displayed_link") or "SerpApi").strip()
        final_url = direct_url or page_url
        if not final_url:
            continue
        results.append(
            {
                "title": title,
                "asset_type": "photo",
                "source_type": "image" if direct_url else "webpage",
                "url": final_url,
                "page_url": page_url,
                "rationale": f"SerpApi Bing Images result from {source}",
                "suggested_scene": query,
                "provider": "serpapi",
            }
        )
    return results
