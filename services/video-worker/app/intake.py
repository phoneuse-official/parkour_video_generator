from __future__ import annotations

import json
import os
import random
import re
import shutil
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlparse
from urllib.request import Request

from .config import PREVIEWS_DIR
from .url_safety import open_public_url, validate_public_http_url


INSTAGRAM_APP_ID = "936619743392459"
INSTAGRAM_USER_AGENT = "Mozilla/5.0"
INSTAGRAM_VIDEO_PATH_RE = re.compile(r"/(?:reels?|p|tv)/([^/?#]+)/?")
INSTAGRAM_SHORTCODE_RE = re.compile(r"^[A-Za-z0-9_-]{5,32}$")
INSTAGRAM_NON_PROFILE_SEGMENTS = {"reel", "reels", "p", "tv", "share", "stories", "explore"}


def _bounded_env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(str(os.getenv(name, default)).strip())
    except (TypeError, ValueError):
        value = default
    return min(maximum, max(minimum, value))


INSTAGRAM_RESPONSE_MAX_BYTES = _bounded_env_int(
    "INSTAGRAM_RESPONSE_MAX_BYTES",
    16 * 1024 * 1024,
    1024 * 1024,
    64 * 1024 * 1024,
)
INSTAGRAM_PREVIEW_MAX_BYTES = _bounded_env_int(
    "INSTAGRAM_PREVIEW_MAX_BYTES",
    250 * 1024 * 1024,
    10 * 1024 * 1024,
    1000 * 1024 * 1024,
)
INSTAGRAM_PREVIEW_DAILY_FILL_BYTES = _bounded_env_int(
    "INSTAGRAM_PREVIEW_DAILY_FILL_BYTES",
    5 * 1024 * 1024 * 1024,
    250 * 1024 * 1024,
    100 * 1024 * 1024 * 1024,
)
INSTAGRAM_PREVIEW_MIN_FREE_BYTES = _bounded_env_int(
    "INSTAGRAM_PREVIEW_MIN_FREE_BYTES",
    10 * 1024 * 1024 * 1024,
    0,
    100 * 1024 * 1024 * 1024,
)
INSTAGRAM_PREVIEW_DOWNLOAD_TIMEOUT_SEC = _bounded_env_int(
    "INSTAGRAM_PREVIEW_DOWNLOAD_TIMEOUT_SEC",
    300,
    30,
    900,
)
INSTAGRAM_PREVIEW_DOWNLOAD_CONCURRENCY = _bounded_env_int(
    "INSTAGRAM_PREVIEW_DOWNLOAD_CONCURRENCY",
    2,
    1,
    4,
)
_PREVIEW_DOWNLOAD_SLOTS = threading.BoundedSemaphore(INSTAGRAM_PREVIEW_DOWNLOAD_CONCURRENCY)
_PREVIEW_CACHE_LOCKS = tuple(threading.Lock() for _ in range(64))
_PREVIEW_BUDGET_LOCK = threading.Lock()
_PREVIEW_PENDING_BYTES = 0


class InstagramPreviewError(RuntimeError):
    pass


class InstagramPreviewBusyError(InstagramPreviewError):
    pass


def _is_instagram_host(host: str | None) -> bool:
    normalized = str(host or "").strip().lower().rstrip(".")
    return normalized == "instagram.com" or normalized.endswith(".instagram.com")


def validate_instagram_shortcode(value: str) -> str:
    shortcode = str(value or "").strip()
    if not INSTAGRAM_SHORTCODE_RE.fullmatch(shortcode):
        raise InstagramPreviewError("Instagram preview shortcode is invalid.")
    return shortcode


def _instagram_preview_lock(shortcode: str) -> threading.Lock:
    return _PREVIEW_CACHE_LOCKS[hash(shortcode) % len(_PREVIEW_CACHE_LOCKS)]


def _instagram_media_url(url: str) -> str:
    safe_url = validate_public_http_url(url)
    host = (urlparse(safe_url).hostname or "").lower()
    if not (
        host == "instagram.com"
        or host.endswith(".instagram.com")
        or host.endswith(".cdninstagram.com")
        or host.endswith(".fbcdn.net")
    ):
        raise InstagramPreviewError("Instagram returned an untrusted media host.")
    return safe_url


def _preview_bytes_created_today() -> int:
    today = datetime.now(timezone.utc).date()
    total = 0
    for candidate in PREVIEWS_DIR.glob("*.mp4"):
        try:
            info = candidate.stat()
        except OSError:
            continue
        if datetime.fromtimestamp(info.st_mtime, timezone.utc).date() == today:
            total += max(0, int(info.st_size))
    return total


def _reserve_preview_budget(expected_bytes: int) -> int:
    global _PREVIEW_PENDING_BYTES
    reservation = max(1, min(INSTAGRAM_PREVIEW_MAX_BYTES, int(expected_bytes)))
    with _PREVIEW_BUDGET_LOCK:
        used = _preview_bytes_created_today()
        if used + _PREVIEW_PENDING_BYTES + reservation > INSTAGRAM_PREVIEW_DAILY_FILL_BYTES:
            raise InstagramPreviewError("Daily Instagram preview cache budget is exhausted.")
        _PREVIEW_PENDING_BYTES += reservation
    return reservation


def _release_preview_budget(reservation: int) -> None:
    global _PREVIEW_PENDING_BYTES
    with _PREVIEW_BUDGET_LOCK:
        _PREVIEW_PENDING_BYTES = max(0, _PREVIEW_PENDING_BYTES - max(0, reservation))


def _ensure_preview_disk_space(expected_bytes: int) -> None:
    free_bytes = shutil.disk_usage(PREVIEWS_DIR).free
    if free_bytes - max(0, expected_bytes) < INSTAGRAM_PREVIEW_MIN_FREE_BYTES:
        raise InstagramPreviewError("Not enough reserved disk space for Instagram preview cache.")


def _cached_preview_is_valid(path: Path) -> bool:
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size < 1024:
            return False
        with path.open("rb") as source:
            return b"ftyp" in source.read(64)
    except OSError:
        return False


def parse_instagram_input(value: str) -> dict[str, str | None]:
    trimmed = str(value or "").strip()
    if not trimmed:
        return {"type": None, "trimmed": trimmed}
    try:
        parsed = urlparse(trimmed)
    except Exception:
        return {"type": None, "trimmed": trimmed}
    if parsed.scheme not in {"http", "https"} or not _is_instagram_host(parsed.hostname):
        return {"type": None, "trimmed": trimmed}
    path_parts = [part for part in parsed.path.split("/") if part]
    if path_parts and path_parts[0].lower() == "share":
        return {"type": "video", "trimmed": resolve_instagram_share_url(trimmed)}
    if INSTAGRAM_VIDEO_PATH_RE.search(parsed.path):
        return {"type": "video", "trimmed": trimmed}
    if path_parts and path_parts[0].lower() in INSTAGRAM_NON_PROFILE_SEGMENTS:
        return {"type": None, "trimmed": trimmed}
    return {"type": "profile", "trimmed": trimmed}


def resolve_instagram_share_url(url: str) -> str:
    request = Request(url, headers=_instagram_request_headers(url))
    try:
        with open_public_url(request, timeout=10) as response:
            resolved = str(response.geturl() or "")
    except Exception as exc:
        raise RuntimeError(
            "Unable to resolve Instagram share link. Open it in a browser and paste the direct reel URL instead."
        ) from exc
    parsed = urlparse(resolved)
    if _is_instagram_host(parsed.hostname) and INSTAGRAM_VIDEO_PATH_RE.search(parsed.path):
        return resolved
    match = INSTAGRAM_VIDEO_PATH_RE.search(unquote(parsed.query or ""))
    if match:
        shortcode = validate_instagram_shortcode(match.group(1))
        return f"https://www.instagram.com/reel/{shortcode}/"
    raise RuntimeError(
        "Instagram share link did not resolve to a reel URL. Open it in a browser and paste the direct reel URL instead."
    )


def shortcode_from_url(url: str) -> str:
    parsed = urlparse(url)
    match = INSTAGRAM_VIDEO_PATH_RE.search(parsed.path)
    if not match:
        raise ValueError(f"Could not extract Instagram video shortcode from URL: {url}")
    return validate_instagram_shortcode(match.group(1))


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


def _instagram_request_headers(url: str, extra: dict[str, str] | None = None) -> dict[str, str]:
    headers = {"user-agent": INSTAGRAM_USER_AGENT}
    if extra:
        headers.update(extra)
    session_id = str(os.getenv("IG_SESSIONID") or "").strip()
    host = urlparse(url).hostname
    if session_id and _is_instagram_host(host):
        headers["cookie"] = f"sessionid={session_id}"
    return headers


def _instagram_failure_message(url: str, error: Exception | None) -> str:
    status = getattr(error, "code", None)
    host = (urlparse(url).hostname or "Instagram").lower()
    if status in (401, 403):
        return (
            f"Instagram login wall blocked the request ({status}) — "
            f"set IG_SESSIONID to a valid Instagram session cookie on the worker. Host: {host}"
        )
    if status == 429:
        return f"Instagram rate limit hit (429) — wait a few minutes and retry. Host: {host}"
    return f"Instagram request failed for {host}: {type(error).__name__ if error else 'unknown error'}."


def fetch_instagram_bytes(
    url: str,
    extra_headers: dict[str, str] | None = None,
    timeout: float = 20.0,
    max_bytes: int = INSTAGRAM_RESPONSE_MAX_BYTES,
) -> bytes:
    request = Request(url, headers=_instagram_request_headers(url, extra_headers))
    backoffs = (1.0, 3.0)
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            with open_public_url(request, timeout=timeout) as response:
                content_length = int(str(response.headers.get("Content-Length") or "0"))
                if content_length > max_bytes:
                    raise InstagramPreviewError("Instagram response exceeded the configured size limit.")
                payload = bytearray()
                while True:
                    chunk = response.read(min(1024 * 1024, max_bytes + 1 - len(payload)))
                    if not chunk:
                        return bytes(payload)
                    payload.extend(chunk)
                    if len(payload) > max_bytes:
                        raise InstagramPreviewError("Instagram response exceeded the configured size limit.")
        except (InstagramPreviewError, ValueError):
            raise
        except (HTTPError, URLError, OSError) as exc:
            last_error = exc
            if getattr(exc, "code", None) == 404:
                break
            if attempt < len(backoffs):
                time.sleep(backoffs[attempt] + random.uniform(0.0, 0.5))
    raise RuntimeError(_instagram_failure_message(url, last_error)) from last_error


def resolve_instagram_preview_url(shortcode: str) -> str:
    last_error: Exception | None = None
    for media_type in ("reel", "p", "tv"):
        embed_url = f"https://www.instagram.com/{media_type}/{shortcode}/embed/captioned/"
        try:
            html = fetch_instagram_bytes(embed_url, timeout=20).decode("utf-8", errors="ignore")
            return extract_video_url_from_embed(html)
        except Exception as exc:
            last_error = exc
    raise RuntimeError(f"Unable to resolve Instagram preview video. {last_error}") from last_error


def _download_instagram_preview_file(video_url: str, target: Path) -> None:
    safe_url = _instagram_media_url(video_url)
    request = Request(safe_url, headers=_instagram_request_headers(safe_url))
    started_at = time.monotonic()
    temp_path = target.with_name(
        f".{target.name}.{os.getpid()}.{threading.get_ident()}.part"
    )
    reservation = 0
    try:
        temp_path.unlink(missing_ok=True)
        with open_public_url(request, timeout=30.0) as response:
            _instagram_media_url(str(response.geturl() or safe_url))
            raw_length = str(response.headers.get("Content-Length") or "").strip()
            try:
                content_length = int(raw_length) if raw_length else 0
            except ValueError as exc:
                raise InstagramPreviewError("Instagram preview returned an invalid size.") from exc
            if content_length < 0 or content_length > INSTAGRAM_PREVIEW_MAX_BYTES:
                raise InstagramPreviewError("Instagram preview exceeds the configured size limit.")
            expected_bytes = content_length or INSTAGRAM_PREVIEW_MAX_BYTES
            _ensure_preview_disk_space(expected_bytes)
            reservation = _reserve_preview_budget(expected_bytes)

            total = 0
            signature = bytearray()
            with temp_path.open("xb") as output:
                while True:
                    if time.monotonic() - started_at > INSTAGRAM_PREVIEW_DOWNLOAD_TIMEOUT_SEC:
                        raise InstagramPreviewError("Instagram preview download timed out.")
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > INSTAGRAM_PREVIEW_MAX_BYTES:
                        raise InstagramPreviewError("Instagram preview exceeds the configured size limit.")
                    if len(signature) < 64:
                        signature.extend(chunk[: 64 - len(signature)])
                    if total % (16 * 1024 * 1024) < len(chunk):
                        _ensure_preview_disk_space(0)
                    output.write(chunk)
                if total < 1024 or b"ftyp" not in bytes(signature):
                    raise InstagramPreviewError("Instagram preview did not return a valid MP4 file.")
                if content_length and total != content_length:
                    raise InstagramPreviewError("Instagram preview download was incomplete.")
                output.flush()
                os.fsync(output.fileno())
            os.replace(temp_path, target)
            _release_preview_budget(reservation)
            reservation = 0
            try:
                directory_fd = os.open(target.parent, os.O_RDONLY)
                try:
                    os.fsync(directory_fd)
                finally:
                    os.close(directory_fd)
            except OSError:
                pass
    finally:
        temp_path.unlink(missing_ok=True)
        if reservation:
            _release_preview_budget(reservation)


def ensure_instagram_preview_file(shortcode: str, *, wait_for_cache: bool = True) -> Path:
    shortcode = validate_instagram_shortcode(shortcode)
    PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)
    target = PREVIEWS_DIR / f"{shortcode}.mp4"
    if _cached_preview_is_valid(target):
        return target

    preview_lock = _instagram_preview_lock(shortcode)
    lock_acquired = (
        preview_lock.acquire()
        if wait_for_cache
        else preview_lock.acquire(blocking=False)
    )
    if not lock_acquired:
        if _cached_preview_is_valid(target):
            return target
        raise InstagramPreviewBusyError("Instagram preview is already being cached. Try again shortly.")
    try:
        if _cached_preview_is_valid(target):
            return target
        target.unlink(missing_ok=True)
        acquired = (
            _PREVIEW_DOWNLOAD_SLOTS.acquire()
            if wait_for_cache
            else _PREVIEW_DOWNLOAD_SLOTS.acquire(blocking=False)
        )
        if not acquired:
            raise InstagramPreviewBusyError("Instagram preview cache is busy. Try again shortly.")
        try:
            if _cached_preview_is_valid(target):
                return target
            video_url = resolve_instagram_preview_url(shortcode)
            _download_instagram_preview_file(video_url, target)
            return target
        finally:
            _PREVIEW_DOWNLOAD_SLOTS.release()
    finally:
        preview_lock.release()


def fetch_profile_feed_page(username: str, count: int, max_id: str | None = None) -> dict[str, object]:
    url = f"https://www.instagram.com/api/v1/feed/user/{username}/username/?count={count}"
    if max_id:
        url += f"&max_id={max_id}"
    payload = fetch_instagram_bytes(url, extra_headers={"x-ig-app-id": INSTAGRAM_APP_ID}, timeout=20)
    return json.loads(payload)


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
