from __future__ import annotations

import gzip
import json
import urllib.parse
import urllib.request
from typing import Any

from .config import BRAVE_SEARCH_API_KEY_FILE

BRAVE_IMAGE_SEARCH_URL = "https://api.search.brave.com/res/v1/images/search"


class BraveSearchError(RuntimeError):
    pass


def _api_key() -> str:
    if BRAVE_SEARCH_API_KEY_FILE.exists():
        key = BRAVE_SEARCH_API_KEY_FILE.read_text(encoding="utf-8").strip()
        if key:
            return key
    raise BraveSearchError("Brave Search API key not found. Add it to runtime/brave_search_api_key.txt")


def _request(url: str) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "Accept-Encoding": "gzip",
            "User-Agent": "ProjectX/1.0",
            "X-Subscription-Token": _api_key(),
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            body = resp.read()
            content_encoding = str(resp.headers.get("Content-Encoding") or "").lower()
            if content_encoding == "gzip" or body[:2] == b"\x1f\x8b":
                body = gzip.decompress(body)
            return json.loads(body.decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="ignore")
        raise BraveSearchError(f"Brave API error {exc.code}: {exc.reason} — {body[:200]}") from exc
    except urllib.error.URLError as exc:
        raise BraveSearchError(f"Brave request failed: {exc.reason}") from exc


def search_images(query: str, *, count: int = 5) -> list[dict[str, Any]]:
    params = urllib.parse.urlencode(
        {
            "q": query,
            "count": min(count, 10),
            "country": "us",
            "search_lang": "en",
            "spellcheck": "1",
        }
    )
    data = _request(f"{BRAVE_IMAGE_SEARCH_URL}?{params}")
    results: list[dict[str, Any]] = []
    for item in data.get("results") or []:
        title = str(item.get("title") or query).strip() or query
        direct_url = str((item.get("properties") or {}).get("url") or "").strip()
        page_url = str(item.get("url") or "").strip()
        thumbnail = str(((item.get("thumbnail") or {}).get("src")) or "").strip()
        meta_url = item.get("meta_url") or {}
        source = str(item.get("source") or meta_url.get("hostname") or meta_url.get("netloc") or "Brave").strip()
        final_url = direct_url or page_url or thumbnail
        if not final_url:
            continue
        results.append(
            {
                "title": title,
                "asset_type": "photo",
                "source_type": "image" if direct_url else "webpage",
                "url": final_url,
                "page_url": page_url,
                "thumbnail_url": thumbnail,
                "rationale": f"Brave image result from {source}",
                "suggested_scene": query,
                "provider": "brave",
            }
        )
    return results
