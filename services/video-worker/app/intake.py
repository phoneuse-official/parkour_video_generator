from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from .config import PREVIEWS_DIR


INSTAGRAM_APP_ID = "936619743392459"
INSTAGRAM_USER_AGENT = "Mozilla/5.0"
INSTAGRAM_VIDEO_PATH_RE = re.compile(r"/(?:reel|p|tv)/([^/?#]+)/?")


def parse_instagram_input(value: str) -> dict[str, str | None]:
    trimmed = str(value or "").strip()
    if not trimmed:
        return {"type": None, "trimmed": trimmed}
    try:
        parsed = urlparse(trimmed)
    except Exception:
        return {"type": None, "trimmed": trimmed}
    if "instagram.com" not in parsed.netloc:
        return {"type": None, "trimmed": trimmed}
    if INSTAGRAM_VIDEO_PATH_RE.search(parsed.path):
        return {"type": "video", "trimmed": trimmed}
    return {"type": "profile", "trimmed": trimmed}


def shortcode_from_url(url: str) -> str:
    parsed = urlparse(url)
    match = INSTAGRAM_VIDEO_PATH_RE.search(parsed.path)
    if not match:
        raise ValueError(f"Could not extract Instagram video shortcode from URL: {url}")
    return match.group(1)


def username_from_profile_url(url: str) -> str:
    parsed = urlparse(url)
    parts = [part for part in parsed.path.split("/") if part]
    if not parts:
        raise ValueError("Unable to extract username from Instagram profile URL.")
    return parts[0]


def duration_label_from_seconds(seconds: float | int | None) -> str:
    total = max(0, round(float(seconds or 0)))
    mins = str(total // 60).zfill(2)
    secs = str(total % 60).zfill(2)
    return f"{mins}:{secs}"


def normalize_title(text: str, fallback: str) -> str:
    cleaned = " ".join(str(text or "").split())
    return (cleaned or fallback)[:64]


def format_date_from_timestamp(timestamp: int | None) -> str:
    if not timestamp:
        return "Unknown"
    return datetime.fromtimestamp(int(timestamp)).strftime("%Y-%m-%d")


def fetch_instagram_profile_videos(profile_url: str) -> list[dict[str, object]]:
    username = username_from_profile_url(profile_url)
    reels: list[dict[str, object]] = []
    seen_shortcodes: set[str] = set()
    next_max_id: str | None = None

    while len(reels) < 60:
        page = fetch_profile_feed_page(username, count=24, max_id=next_max_id)
        items = page.get("items") or []
        if not items:
            break
        for item in items:
            reel = profile_feed_item_to_source_video(item, username, len(reels) + 1)
            if reel is None:
                continue
            shortcode = str(reel["posterSeed"])
            if shortcode in seen_shortcodes:
                continue
            seen_shortcodes.add(shortcode)
            reels.append(reel)
            if len(reels) >= 60:
                break
        if not page.get("more_available"):
            break
        next_max_id = page.get("next_max_id")
        if not next_max_id:
            break

    if not reels:
        raise RuntimeError("No public reel videos were found for this Instagram profile.")
    return reels[:60]


def single_video_from_url(reel_url: str) -> list[dict[str, object]]:
    shortcode = shortcode_from_url(reel_url)
    return [
        {
            "id": f"reel_{shortcode}",
            "title": f"Instagram video {shortcode}",
            "durationLabel": "Duration pending",
            "publishedAt": datetime.now().strftime("%Y-%m-%d"),
            "sourceType": "video",
            "sourceLabel": "Instagram video",
            "posterSeed": shortcode,
            "posterUrl": None,
            "previewUrl": f"/api/instagram-preview/{shortcode}",
            "sourceRef": reel_url,
            "selected": True,
        }
    ]


def extract_video_url_from_embed(embed_html: str) -> str:
    patterns = [
        r'video_url\\":\\"(.*?)\\"',
        r'"video_url":"(.*?)"',
        r'contentUrl\\":\\"(https:[^"]+?\.mp4[^"]*?)\\"',
    ]
    raw = None
    for pattern in patterns:
        match = re.search(pattern, embed_html)
        if match:
            raw = match.group(1)
            break
    if raw is None:
        raise RuntimeError("Unable to resolve Instagram preview video.")
    return json.loads(f'"{raw}"').replace("\\/", "/")


def resolve_instagram_preview_url(shortcode: str) -> str:
    last_error: Exception | None = None
    for media_type in ("reel", "p", "tv"):
        embed_url = f"https://www.instagram.com/{media_type}/{shortcode}/embed/captioned/"
        request = Request(embed_url, headers={"user-agent": "Mozilla/5.0"})
        try:
            with urlopen(request, timeout=20) as response:
                html = response.read().decode("utf-8", errors="ignore")
            return extract_video_url_from_embed(html)
        except Exception as exc:
            last_error = exc
    raise RuntimeError("Unable to resolve Instagram preview video.") from last_error


def ensure_instagram_preview_file(shortcode: str) -> Path:
    PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)
    target = PREVIEWS_DIR / f"{shortcode}.mp4"
    if target.exists() and target.stat().st_size > 0:
        return target

    video_url = resolve_instagram_preview_url(shortcode)
    request = Request(video_url, headers={"user-agent": "Mozilla/5.0"})
    with urlopen(request, timeout=60) as response, target.open("wb") as output:
        output.write(response.read())
    return target


def fetch_profile_feed_page(username: str, count: int, max_id: str | None = None) -> dict[str, object]:
    url = f"https://www.instagram.com/api/v1/feed/user/{username}/username/?count={count}"
    if max_id:
        url += f"&max_id={max_id}"
    request = Request(
        url,
        headers={
            "x-ig-app-id": INSTAGRAM_APP_ID,
            "user-agent": INSTAGRAM_USER_AGENT,
        },
    )
    with urlopen(request, timeout=20) as response:
        return json.load(response)


def profile_feed_item_to_source_video(item: dict[str, object], username: str, index: int) -> dict[str, object] | None:
    if not is_video_feed_item(item):
        return None
    shortcode = str(item.get("code") or "")
    if not shortcode:
        return None
    caption_text = ((item.get("caption") or {}).get("text") if isinstance(item.get("caption"), dict) else "") or ""
    image_candidates = (((item.get("image_versions2") or {}).get("candidates")) if isinstance(item.get("image_versions2"), dict) else []) or []
    poster_url = None
    if image_candidates:
        candidate = image_candidates[0] or {}
        poster_url = candidate.get("url")
    return {
        "id": f"profile_{item.get('pk') or shortcode}",
        "title": normalize_title(caption_text, f"Instagram reel {index}"),
        "durationLabel": "Duration pending",
        "publishedAt": format_date_from_timestamp(item.get("taken_at")),
        "sourceType": "profile",
        "sourceLabel": f"@{username}",
        "posterSeed": shortcode,
        "posterUrl": poster_url,
        "previewUrl": f"/api/instagram-preview/{shortcode}",
        "sourceRef": f"https://www.instagram.com/reel/{shortcode}/",
        "selected": True,
    }


def is_video_feed_item(item: dict[str, object]) -> bool:
    if item.get("product_type") == "clips":
        return True
    if item.get("media_type") == 2:
        return True
    if item.get("video_versions"):
        return True
    for child in item.get("carousel_media", []) or []:
        if not isinstance(child, dict):
            continue
        if child.get("media_type") == 2 or child.get("video_versions"):
            return True
    return False
