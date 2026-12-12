from __future__ import annotations

import urllib.parse
import urllib.request
import json
import os
import uuid
from typing import Any

from .config import RUNTIME_DIR, UPLOADS_DIR

TENOR_API_KEY_FILE = RUNTIME_DIR / "tenor_api_key.txt"
GIPHY_API_KEY_FILE = RUNTIME_DIR / "giphy_api_key.txt"

GIPHY_SEARCH_URL = "https://api.giphy.com/v1/gifs/search"
TENOR_SEARCH_URL = "https://tenor.googleapis.com/v2/search"


class TenorError(RuntimeError):
    pass


def _giphy_key() -> str | None:
    key = os.getenv("GIPHY_API_KEY", "").strip()
    if key:
        return key
    if GIPHY_API_KEY_FILE.exists():
        key = GIPHY_API_KEY_FILE.read_text(encoding="utf-8").strip()
        if key:
            return key
    return None


def _tenor_key() -> str | None:
    if TENOR_API_KEY_FILE.exists():
        key = TENOR_API_KEY_FILE.read_text(encoding="utf-8").strip()
        if key:
            return key
    return None


def _search_giphy(query: str, *, count: int = 5) -> list[dict[str, Any]]:
    """Search Giphy. Returns asset-lead dicts with direct mp4 URLs."""
    key = _giphy_key()
    if not key:
        raise TenorError("No Giphy API key configured.")
    params = urllib.parse.urlencode({
        "q": query,
        "api_key": key,
        "limit": min(count, 10),
        "rating": "pg-13",
        "lang": "en",
    })
    req = urllib.request.Request(
        f"{GIPHY_SEARCH_URL}?{params}",
        headers={"User-Agent": "ProjectX/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="ignore")
        raise TenorError(f"Giphy API error {exc.code}: {exc.reason} — {body[:200]}") from exc
    except urllib.error.URLError as exc:
        raise TenorError(f"Giphy request failed: {exc.reason}") from exc

    results = []
    for item in (data.get("data") or []):
        images = item.get("images") or {}
        # Prefer mp4 (smaller), fall back to gif url
        mp4_url = ((images.get("original_mp4") or {}).get("mp4")
                   or (images.get("downsized_medium") or {}).get("mp4")
                   or "")
        gif_url = ((images.get("original") or {}).get("url") or "")
        url = mp4_url or gif_url
        if not url:
            continue
        title = item.get("title") or query
        results.append({
            "title": title,
            "asset_type": "video" if mp4_url else "gif",
            "source_type": "gif",
            "url": url,
            "rationale": f"Giphy GIF — {title}",
            "suggested_scene": query,
            "giphy_id": item.get("id"),
            "provider": "tenor",  # keep "tenor" so the judge/download path works unchanged
        })
    return results


def _search_tenor(query: str, *, count: int = 5) -> list[dict[str, Any]]:
    """Search Tenor (requires API key in runtime/tenor_api_key.txt)."""
    key = _tenor_key()
    if not key:
        raise TenorError("No Tenor API key found.")
    params = urllib.parse.urlencode({
        "q": query,
        "key": key,
        "limit": min(count, 10),
        "media_filter": "gif,mp4",
        "contentfilter": "medium",
    })
    req = urllib.request.Request(
        f"{TENOR_SEARCH_URL}?{params}",
        headers={"User-Agent": "ProjectX/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="ignore")
        raise TenorError(f"Tenor API error {exc.code}: {exc.reason} — {body[:200]}") from exc
    except urllib.error.URLError as exc:
        raise TenorError(f"Tenor request failed: {exc.reason}") from exc

    results = []
    for item in data.get("results") or []:
        media_formats = item.get("media_formats") or {}
        mp4 = (media_formats.get("mp4") or {}).get("url") or ""
        gif = (media_formats.get("gif") or {}).get("url") or ""
        url = mp4 or gif
        if not url:
            continue
        results.append({
            "title": item.get("content_description") or query,
            "asset_type": "video" if mp4 else "gif",
            "source_type": "gif",
            "url": url,
            "rationale": f"Tenor GIF — {item.get('content_description') or query}",
            "suggested_scene": query,
            "tenor_id": item.get("id"),
            "provider": "tenor",
        })
    return results


def search_gifs(query: str, *, count: int = 5) -> list[dict[str, Any]]:
    """Search for animated GIFs. Uses Giphy first, falls back to Tenor if key available."""
    try:
        return _search_giphy(query, count=count)
    except TenorError:
        pass
    # Tenor fallback
    tenor_key = _tenor_key()
    if tenor_key:
        try:
            return _search_tenor(query, count=count)
        except TenorError:
            pass
    return []


def download_tenor_asset(url: str, *, tenor_id: str = "", giphy_id: str = "") -> dict[str, Any]:
    """Download a GIF or mp4 (from Giphy or Tenor) to UPLOADS_DIR."""
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    is_mp4 = ".mp4" in url.lower() or url.lower().endswith("mp4")
    suffix = ".mp4" if is_mp4 else ".gif"
    uid = uuid.uuid4().hex[:8]
    target_name = f"gif_{uid}{suffix}"
    target_path = UPLOADS_DIR / target_name

    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 ProjectX/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            content_type = str(resp.headers.get("Content-Type") or "").lower().split(";")[0].strip()
            target_path.write_bytes(resp.read())
    except urllib.error.URLError as exc:
        raise TenorError(f"GIF download failed: {exc.reason}") from exc

    # Correct suffix from actual content-type
    if content_type.startswith("video/") and not target_name.endswith(".mp4"):
        new_path = target_path.with_suffix(".mp4")
        target_path.rename(new_path)
        target_path = new_path
        target_name = target_path.name

    is_video = content_type.startswith("video/") or target_name.endswith(".mp4")
    effective_type = content_type or ("video/mp4" if is_video else "image/gif")

    return {
        "id": f"gif_{uid}",
        "filename": target_name,
        "mediaType": effective_type,
        "url": f"/api/uploads/{target_name}",
        "previewImageUrl": "" if is_video else f"/api/uploads/{target_name}",
        "size": target_path.stat().st_size,
        "sourceUrl": url,
        "provider": "tenor",
    }
