from __future__ import annotations

import mimetypes
import re
import socket
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from .config import UPLOADS_DIR
from .url_safety import PublicUrlError, open_public_url, validate_public_http_url

MAX_REMOTE_ASSET_BYTES = 50_000_000
REMOTE_ASSET_CHUNK_BYTES = 1024 * 1024


class RemoteAssetError(RuntimeError):
    pass


def _fetch_text(url: str, timeout: int = 30) -> str:
    safe_url = validate_public_http_url(url)
    req = urllib.request.Request(
        safe_url,
        headers={
            "User-Agent": "Mozilla/5.0 ProjectX/1.0",
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        },
    )
    try:
        with open_public_url(req, timeout=timeout) as resp:
            charset = resp.headers.get_content_charset() or "utf-8"
            return resp.read().decode(charset, errors="ignore")
    except PublicUrlError:
        raise
    except urllib.error.URLError as exc:
        raise RemoteAssetError(f"Remote page fetch failed: {exc.reason}") from exc
    except (TimeoutError, socket.timeout) as exc:
        raise RemoteAssetError("Remote page fetch timed out.") from exc


def discover_remote_image_url(*, url: str, timeout: int = 30) -> str:
    html = _fetch_text(url, timeout=timeout)
    patterns = [
        r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']',
        r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image["\']',
        r'<meta[^>]+name=["\']twitter:image["\'][^>]+content=["\']([^"\']+)["\']',
        r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+name=["\']twitter:image["\']',
        r'<link[^>]+rel=["\']image_src["\'][^>]+href=["\']([^"\']+)["\']',
        r'<img[^>]+src=["\']([^"\']+)["\']',
    ]
    for pattern in patterns:
        match = re.search(pattern, html, flags=re.IGNORECASE)
        if not match:
            continue
        candidate = match.group(1).strip()
        if not candidate or candidate.startswith("data:"):
            continue
        resolved = urllib.parse.urljoin(url, candidate)
        try:
            return validate_public_http_url(resolved)
        except PublicUrlError:
            continue
    raise RemoteAssetError("Could not find a usable image on the page.")


def _suffix_from_response(url: str, content_type: str) -> str:
    guessed = mimetypes.guess_extension((content_type or "").split(";")[0].strip()) or ""
    if guessed:
        return guessed
    path_suffix = Path(urllib.parse.urlparse(url).path).suffix
    return path_suffix or ".bin"


def _declared_content_length(resp) -> int | None:
    raw = str(resp.headers.get("Content-Length") or "").strip()
    if not raw:
        return None
    try:
        value = int(raw)
    except ValueError:
        return None
    return value if value >= 0 else None


def _write_response_body_with_limit(resp, target_path: Path) -> int:
    declared = _declared_content_length(resp)
    if declared is not None and declared > MAX_REMOTE_ASSET_BYTES:
        raise RemoteAssetError("Remote asset is too large.")
    total = 0
    try:
        with target_path.open("wb") as output:
            while True:
                chunk = resp.read(REMOTE_ASSET_CHUNK_BYTES)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_REMOTE_ASSET_BYTES:
                    raise RemoteAssetError("Remote asset is too large.")
                output.write(chunk)
    except Exception:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise
    if total <= 0:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise RemoteAssetError("Remote asset is empty.")
    return total


def download_remote_asset(*, url: str, timeout: int = 45) -> dict[str, str | int]:
    safe_url = validate_public_http_url(url)
    req = urllib.request.Request(
        safe_url,
        headers={
            "User-Agent": "Mozilla/5.0 ProjectX/1.0",
            "Accept": "image/*,video/*,application/octet-stream;q=0.8,*/*;q=0.5",
        },
    )
    try:
        with open_public_url(req, timeout=timeout) as resp:
            final_url = validate_public_http_url(str(resp.geturl() or safe_url))
            content_type = str(resp.headers.get("Content-Type") or "").lower()
            if not (content_type.startswith("image/") or content_type.startswith("video/")):
                raise RemoteAssetError(f"Remote URL is not a direct image/video asset: {content_type or 'unknown content type'}")
            UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
            suffix = _suffix_from_response(final_url, content_type)
            target_name = f"remote_{uuid.uuid4().hex[:8]}{suffix}"
            target_path = UPLOADS_DIR / target_name
            size = _write_response_body_with_limit(resp, target_path)
    except PublicUrlError:
        raise
    except urllib.error.URLError as exc:
        raise RemoteAssetError(f"Remote asset download failed: {exc.reason}") from exc
    except (TimeoutError, socket.timeout) as exc:
        raise RemoteAssetError("Remote asset download timed out.") from exc

    return {
        "filename": target_path.name,
        "mediaType": content_type.split(";")[0].strip(),
        "url": f"/api/uploads/{target_path.name}",
        "previewImageUrl": f"/api/uploads/{target_path.name}" if content_type.startswith("image/") else "",
        "size": size,
    }
