from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

from .page_capture import PageCaptureError, capture_page_clip, capture_page_screenshot, render_page_clip
from .remote_asset import RemoteAssetError, discover_remote_image_url, download_remote_asset

# Page capture already rejects blocked, sparse, and blank renders. Keep this
# threshold low so legitimate minimal landing pages are not thrown away.
_MIN_SCREENSHOT_BYTES = 12_000


def import_url_asset(
    *,
    url: str,
    mode: str = "image",
    device: str = "desktop",
    force_browser: bool = False,
    screenshot_api_only: bool = False,
) -> dict[str, Any]:
    cleaned = url.strip()
    if not cleaned.startswith(("http://", "https://")):
        raise ValueError("Provide a full http(s) URL.")

    device_name = "iPhone 13" if device == "mobile" else "Desktop Chrome"
    if mode in {"image", "clip"} and not force_browser and not screenshot_api_only:
        try:
            remote = download_remote_asset(url=cleaned, timeout=12)
            return {
                "ok": True,
                "id": f"asset_{uuid.uuid4().hex[:8]}",
                **remote,
                "sourceUrl": cleaned,
            }
        except RemoteAssetError:
            if mode == "clip":
                pass
            else:
                try:
                    discovered_image = discover_remote_image_url(url=cleaned, timeout=8)
                    remote = download_remote_asset(url=discovered_image, timeout=12)
                    return {
                        "ok": True,
                        "id": f"asset_{uuid.uuid4().hex[:8]}",
                        **remote,
                        "sourceUrl": cleaned,
                    }
                except RemoteAssetError:
                    pass
    elif mode == "image" and not force_browser and not screenshot_api_only:
        try:
            remote = download_remote_asset(url=cleaned, timeout=12)
            return {
                "ok": True,
                "id": f"asset_{uuid.uuid4().hex[:8]}",
                **remote,
                "sourceUrl": cleaned,
            }
        except RemoteAssetError:
            try:
                discovered_image = discover_remote_image_url(url=cleaned, timeout=8)
                remote = download_remote_asset(url=discovered_image, timeout=12)
                return {
                    "ok": True,
                    "id": f"asset_{uuid.uuid4().hex[:8]}",
                    **remote,
                    "sourceUrl": cleaned,
                }
            except RemoteAssetError:
                pass

    if mode == "clip":
        clip_capture_path, clip_path = capture_page_clip(url=cleaned, device=device_name)
        return {
            "ok": True,
            "id": f"clip_{uuid.uuid4().hex[:8]}",
            "filename": clip_path.name,
            "mediaType": "video/mp4",
            "url": f"/api/page/clips/{clip_path.name}",
            "previewImageUrl": f"/api/page/captures/{clip_capture_path.name}",
            "size": clip_path.stat().st_size,
            "sourceUrl": cleaned,
            "device": device,
        }
    capture_path = capture_page_screenshot(
        url=cleaned,
        device=device_name,
        screenshot_api_first=screenshot_api_only,
        screenshot_api_only=screenshot_api_only,
    )
    capture_size = capture_path.stat().st_size
    if capture_size < _MIN_SCREENSHOT_BYTES:
        capture_path.unlink(missing_ok=True)
        raise PageCaptureError(
            f"Page screenshot too small ({capture_size} bytes) — likely a login wall or blocked page: {cleaned}"
        )
    return {
        "ok": True,
        "id": f"capture_{uuid.uuid4().hex[:8]}",
        "filename": capture_path.name,
        "mediaType": "image/png",
        "url": f"/api/page/captures/{capture_path.name}",
        "previewImageUrl": f"/api/page/captures/{capture_path.name}",
        "size": capture_size,
        "sourceUrl": cleaned,
        "device": device,
    }


__all__ = ["PageCaptureError", "RemoteAssetError", "import_url_asset"]
