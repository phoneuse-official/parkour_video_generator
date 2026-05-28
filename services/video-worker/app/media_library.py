from __future__ import annotations

import json
import shutil
import uuid
from pathlib import Path
from typing import Any

from .config import MEDIA_LIBRARY_DIR, MEDIA_LIBRARY_INDEX


def ensure_media_library() -> None:
    MEDIA_LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
    if not MEDIA_LIBRARY_INDEX.exists():
        MEDIA_LIBRARY_INDEX.write_text("[]", encoding="utf-8")


def _load_index() -> list[dict[str, Any]]:
    ensure_media_library()
    try:
        payload = json.loads(MEDIA_LIBRARY_INDEX.read_text(encoding="utf-8"))
    except Exception:
        payload = []
    return payload if isinstance(payload, list) else []


def _save_index(items: list[dict[str, Any]]) -> None:
    ensure_media_library()
    MEDIA_LIBRARY_INDEX.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


def list_media_library_assets() -> list[dict[str, Any]]:
    return _load_index()


def media_library_asset_from_file(source_path: Path, *, original_name: str | None = None) -> dict[str, Any]:
    ensure_media_library()
    suffix = source_path.suffix or Path(original_name or "upload.bin").suffix or ".bin"
    target_name = f"library_{uuid.uuid4().hex[:8]}{suffix}"
    target_path = MEDIA_LIBRARY_DIR / target_name
    shutil.copy2(source_path, target_path)
    return register_media_library_file(target_path, original_name=original_name)


def register_media_library_file(target_path: Path, *, original_name: str | None = None) -> dict[str, Any]:
    ensure_media_library()
    ext = target_path.suffix.lower()
    is_video = ext in {".mp4", ".mov", ".webm", ".m4v"}
    is_image = ext in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"}
    asset = {
        "id": f"library_{target_path.stem}",
        "label": Path(original_name or target_path.name).stem.replace("_", " "),
        "filename": target_path.name,
        "url": f"/api/media-library/files/{target_path.name}",
        "previewImageUrl": f"/api/media-library/files/{target_path.name}" if is_image else "",
        "type": "video/mp4" if is_video else ("image/upload" if is_image else "file/upload"),
        "mediaType": "video" if is_video else ("image" if is_image else "file"),
        "source": "media-library",
        "directorPlacement": "top-card" if is_video or is_image else "center-card",
    }
    items = [item for item in _load_index() if str(item.get("id") or "") != asset["id"]]
    items.insert(0, asset)
    _save_index(items)
    return asset
