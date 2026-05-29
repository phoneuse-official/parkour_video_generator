from __future__ import annotations

import urllib.parse
import urllib.request
import json
import uuid
from pathlib import Path
from typing import Any

from .config import UPLOADS_DIR, RUNTIME_DIR

PEXELS_API_KEY_FILE = RUNTIME_DIR / "pexels_api_key.txt"
PEXELS_PHOTO_URL = "https://api.pexels.com/v1/search"
PEXELS_VIDEO_URL = "https://api.pexels.com/videos/search"


class PexelsError(RuntimeError):
    pass


def _api_key() -> str:
    if PEXELS_API_KEY_FILE.exists():
        key = PEXELS_API_KEY_FILE.read_text(encoding="utf-8").strip()
        if key:
            return key
    raise PexelsError("Pexels API key not found. Add it to runtime/pexels_api_key.txt")


def _request(url: str) -> dict[str, Any]:
    key = _api_key()
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": key,
            "User-Agent": "ProjectX/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="ignore")
        raise PexelsError(f"Pexels API error {exc.code}: {exc.reason} — {body[:200]}") from exc
    except urllib.error.URLError as exc:
        raise PexelsError(f"Pexels request failed: {exc.reason}") from exc


def search_photos(query: str, *, count: int = 5, orientation: str = "portrait") -> list[dict[str, Any]]:
    """Search Pexels photos. Returns list of asset-lead dicts."""
    params = urllib.parse.urlencode({
        "query": query,
        "per_page": min(count, 15),
        "orientation": orientation,  # portrait works best for vertical video
    })
    data = _request(f"{PEXELS_PHOTO_URL}?{params}")
    results = []
    for photo in data.get("photos") or []:
        src = photo.get("src") or {}
        url = src.get("large2x") or src.get("large") or src.get("original") or ""
        if not url:
            continue
        results.append({
            "title": photo.get("alt") or query,
            "asset_type": "photo",
            "source_type": "image",
            "url": url,
            "rationale": f"Pexels photo by {photo.get('photographer', 'unknown')}",
            "suggested_scene": query,
            "pexels_id": photo.get("id"),
            "provider": "pexels",
        })
    return results


def search_videos(query: str, *, count: int = 5, orientation: str = "portrait") -> list[dict[str, Any]]:
    """Search Pexels videos. Returns list of asset-lead dicts with direct mp4 URLs."""
    params = urllib.parse.urlencode({
        "query": query,
        "per_page": min(count, 10),
        "orientation": orientation,
    })
    data = _request(f"{PEXELS_VIDEO_URL}?{params}")
    results = []
    for video in data.get("videos") or []:
        # Pick best quality video file — prefer HD portrait
        files = sorted(
            video.get("video_files") or [],
            key=lambda f: (
                1 if str(f.get("quality") or "") == "hd" else 0,
                int(f.get("height") or 0),
            ),
            reverse=True,
        )
        best = next((f for f in files if str(f.get("file_type") or "").startswith("video/")), None)
        if not best:
            continue
        url = str(best.get("link") or "")
        if not url:
            continue
        results.append({
            "title": f"Pexels video — {query}",
            "asset_type": "video",
            "source_type": "video",
            "url": url,
            "rationale": f"Pexels video, {best.get('width')}x{best.get('height')}, {best.get('quality')}",
            "suggested_scene": query,
            "pexels_id": video.get("id"),
            "provider": "pexels",
        })
    return results


def download_pexels_asset(url: str) -> dict[str, Any]:
    """Download a Pexels photo or video URL directly (no auth needed for direct CDN links)."""
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    suffix = ".mp4" if ".mp4" in url.lower() or "video" in url.lower() else ".jpg"
    target_name = f"pexels_{uuid.uuid4().hex[:8]}{suffix}"
    target_path = UPLOADS_DIR / target_name

    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 ProjectX/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            content_type = str(resp.headers.get("Content-Type") or "").lower().split(";")[0].strip()
            target_path.write_bytes(resp.read())
    except urllib.error.URLError as exc:
        raise PexelsError(f"Pexels download failed: {exc.reason}") from exc

    # Fix suffix from actual content type
    if content_type.startswith("video/") and not target_name.endswith(".mp4"):
        new_path = target_path.with_suffix(".mp4")
        target_path.rename(new_path)
        target_path = new_path
        target_name = target_path.name

    is_video = content_type.startswith("video/") or target_name.endswith(".mp4")
    return {
        "id": f"pexels_{uuid.uuid4().hex[:8]}",
        "filename": target_name,
        "mediaType": content_type or ("video/mp4" if is_video else "image/jpeg"),
        "url": f"/api/uploads/{target_name}",
        "previewImageUrl": "" if is_video else f"/api/uploads/{target_name}",
        "size": target_path.stat().st_size,
        "sourceUrl": url,
        "provider": "pexels",
    }
