from __future__ import annotations

import logging
import struct
import subprocess
import zlib
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .config import (
    CODEX_VIDEO_ROOT,
    GENERATED_VISUALS_DIR,
    PAGE_CAPTURES_DIR,
    PAGE_CLIPS_DIR,
    REFERENCE_CLIPS_DIR,
    REFERENCE_PRECISE_DIR,
    REFERENCE_VIDEOS_DIR,
    RUNTIME_DIR,
    UPLOADS_DIR,
)

log = logging.getLogger("projectX.media_plan")
MEDIA_ASSET_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".mp4", ".mov", ".m4v", ".webm"}
MEDIA_ASSET_ROOTS = (
    UPLOADS_DIR,
    PAGE_CAPTURES_DIR,
    PAGE_CLIPS_DIR,
    GENERATED_VISUALS_DIR,
    REFERENCE_CLIPS_DIR,
    REFERENCE_VIDEOS_DIR,
    REFERENCE_PRECISE_DIR,
    RUNTIME_DIR,
    CODEX_VIDEO_ROOT,
)


def _is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except (OSError, ValueError):
        return False


def _safe_media_asset_path(path: Path) -> Path | None:
    resolved = path.expanduser().resolve()
    if resolved.suffix.lower() not in MEDIA_ASSET_SUFFIXES:
        return None
    if not resolved.exists() or not resolved.is_file():
        return None
    if not any(_is_relative_to(resolved, root) for root in MEDIA_ASSET_ROOTS):
        log.warning("Ignoring media asset path outside project media roots: %s", resolved)
        return None
    return resolved


def _image_dimensions(path: Path) -> tuple[int, int] | None:
    """Return (width, height) for common image formats without Pillow."""
    try:
        data = path.read_bytes()
    except OSError:
        return None
    # JPEG: scan for SOF markers
    if data[:2] == b"\xff\xd8":
        i = 2
        while i < len(data) - 8:
            if data[i] != 0xFF:
                break
            marker = data[i + 1]
            length = struct.unpack(">H", data[i + 2:i + 4])[0]
            if marker in (0xC0, 0xC1, 0xC2):
                h = struct.unpack(">H", data[i + 5:i + 7])[0]
                w = struct.unpack(">H", data[i + 7:i + 9])[0]
                return w, h
            i += 2 + length
        return None
    # PNG
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        w = struct.unpack(">I", data[16:20])[0]
        h = struct.unpack(">I", data[20:24])[0]
        return w, h
    # WEBP
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        if data[12:16] == b"VP8 " and len(data) > 30:
            w = struct.unpack("<H", data[26:28])[0] & 0x3FFF
            h = struct.unpack("<H", data[28:30])[0] & 0x3FFF
            return w, h
        if data[12:16] == b"VP8L" and len(data) > 25:
            bits = struct.unpack("<I", data[21:25])[0]
            w = (bits & 0x3FFF) + 1
            h = ((bits >> 14) & 0x3FFF) + 1
            return w, h
    return None


def _video_dimensions(path: Path) -> tuple[int, int] | None:
    """Return (width, height) for video using ffprobe."""
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=width,height",
             "-of", "csv=p=0:s=x", str(path)],
            capture_output=True, text=True, timeout=5,
        )
        parts = result.stdout.strip().split("x")
        if len(parts) == 2:
            return int(parts[0]), int(parts[1])
    except Exception:
        pass
    return None


def resolve_asset_path(asset: dict[str, Any]) -> Path | None:
    direct_path = str(asset.get("path") or "").strip()
    if direct_path:
        path = _safe_media_asset_path(Path(direct_path))
        if path:
            return path
    url = str(asset.get("url") or "")
    if url.startswith("http://") or url.startswith("https://"):
        parsed = urlparse(url)
        if parsed.hostname in {"127.0.0.1", "localhost", "0.0.0.0"}:
            url = parsed.path
    if url.startswith("/api/uploads/"):
        return _safe_media_asset_path(UPLOADS_DIR / Path(url).name)
    if url.startswith("/api/page/captures/"):
        return _safe_media_asset_path(PAGE_CAPTURES_DIR / Path(url).name)
    if url.startswith("/api/page/clips/"):
        return _safe_media_asset_path(PAGE_CLIPS_DIR / Path(url).name)
    if url.startswith("/api/generated-assets/"):
        return _safe_media_asset_path(GENERATED_VISUALS_DIR / Path(url).name)
    if url.startswith("/api/reference/clips/"):
        return _safe_media_asset_path(REFERENCE_CLIPS_DIR / Path(url).name)
    return None


def suggest_placement(asset: dict[str, Any], *, ad_enabled: bool, scene: dict[str, Any] | None = None) -> str:
    media_type = str(asset.get("mediaType") or "")
    path_str = str(asset.get("path") or "")
    asset_id = str(asset.get("id") or "")
    url = str(asset.get("url") or "")
    director_strategy = str(asset.get("directorStrategy") or "").lower()
    composite_variant = str(asset.get("compositeVariant") or "").lower()
    purpose = str((scene or {}).get("purpose") or "").lower()
    scene_blob = " ".join(
        str((scene or {}).get(key) or "")
        for key in ("line", "visual", "purpose")
    ).lower()
    is_video = media_type.startswith("video/") or path_str.lower().endswith((".mp4", ".gif"))

    if director_strategy == "webpage_clip":
        return "top-card"
    if director_strategy == "reference-precise-full-video":
        return "feature-full"
    if director_strategy == "evidence_composite":
        return "top-card"
    if director_strategy == "webpage_capture":
        return "top-card"

    # Try to get actual dimensions and decide based on aspect ratio
    dims: tuple[int, int] | None = None
    if path_str:
        p = Path(path_str)
        if p.exists():
            dims = _video_dimensions(p) if is_video else _image_dimensions(p)

    if dims:
        w, h = dims
        if w > 0 and h > 0:
            return "top-card"

    # Fallback: no dimensions available — use content-based heuristics
    is_capture = asset_id.startswith("capture_") or "/page/captures/" in url or "/page/clips/" in url
    if is_capture:
        return "top-card"
    if is_video:
        return "top-card"
    if ad_enabled:
        return "top-card"
    return "top-card"


def _auto_scene_placement(asset: dict[str, Any], raw: dict[str, Any], *, ad_enabled: bool, scene: dict[str, Any] | None = None) -> str:
    merged = dict(asset)
    merged.update({k: v for k, v in raw.items() if v not in (None, "")})
    return suggest_placement(merged, ad_enabled=ad_enabled, scene=scene)


def scene_slots(scene_count: int, *, ad_enabled: bool) -> list[int]:
    if scene_count <= 0:
        return []
    if ad_enabled:
        start = max(0, scene_count - min(4, scene_count))
        return list(range(start, scene_count))
    candidates = [1 if scene_count > 2 else 0, scene_count // 2, max(0, scene_count - 2)]
    slots: list[int] = []
    for index in candidates:
        if 0 <= index < scene_count and index not in slots:
            slots.append(index)
    return slots


def build_media_plan(
    *,
    plan: dict[str, Any],
    assets: list[dict[str, Any]],
    ad_brief: dict[str, Any] | None = None,
    scene_media_overrides: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    scenes = list(plan.get("scenes") or [])
    bridge = plan.get("bridge") or {}
    log.info("build_media_plan: scenes=%d assets=%d overrides=%d", len(scenes), len(assets), len(scene_media_overrides or []))
    ad_enabled = bool(bridge.get("enabled"))
    resolved_assets: list[dict[str, Any]] = []
    for asset in assets:
        path = resolve_asset_path(asset)
        if path and path.exists():
            resolved_assets.append(
                {
                    "id": asset.get("id") or path.stem,
                    "filename": asset.get("filename") or path.name,
                    "mediaType": asset.get("mediaType") or "",
                    "path": str(path),
                    "url": asset.get("url") or "",
                    "thumbUrl": asset.get("previewImageUrl") or asset.get("url") or "",
                    "directorPlacement": asset.get("directorPlacement") or "",
                    "motionTreatment": asset.get("motionTreatment") or "gentle-push",
                    "directorStrategy": asset.get("directorStrategy") or "",
                    "compositeVariant": asset.get("compositeVariant") or "",
                    "directorReason": asset.get("directorReason") or "",
                    "directorJudge": asset.get("directorJudge") or "",
                    "greenScreen": bool(asset.get("greenScreen")),
                    "useSourceWindow": bool(asset.get("useSourceWindow")),
                    "sourceStart": asset.get("sourceStart"),
                    "sourceEnd": asset.get("sourceEnd"),
                }
            )

    scene_media: list[dict[str, Any]] = []
    if not scenes or not resolved_assets:
        return {"sceneMedia": scene_media, "resolvedAssets": resolved_assets}

    asset_by_id = {str(asset["id"]): asset for asset in resolved_assets}
    explicitly_cleared: set[int] = set()
    manually_assigned_scene_indexes: set[int] = set()
    manually_used_asset_ids: set[str] = set()
    if scene_media_overrides:
        for override in scene_media_overrides:
            asset_id = str(override.get("assetId") or "").strip()
            scene_index = int(override.get("sceneIndex", -1))
            if scene_index < 0 or scene_index >= len(scenes):
                continue
            if not asset_id:
                log.info("  override scene %d: CLEARED", scene_index)
                explicitly_cleared.add(scene_index)
                continue
            if asset_id not in asset_by_id:
                log.warning("  override scene %d: assetId=%s NOT in resolved assets (resolved ids: %s)", scene_index, asset_id, list(asset_by_id.keys()))
                continue
            log.info("  override scene %d: assetId=%s placement=%s", scene_index, asset_id, override.get("placement"))
            asset = asset_by_id[asset_id]
            scene_media.append(
                {
                    "sceneIndex": scene_index,
                    "assetId": asset["id"],
                    "path": asset["path"],
                    "mediaType": asset["mediaType"],
                    "placement": str(override.get("placement") or "center-card"),
                    "label": asset["filename"],
                    "mode": "manual",
                    "thumbUrl": asset.get("thumbUrl") or asset.get("url") or "",
                    "motionTreatment": asset.get("motionTreatment") or "gentle-push",
                    "directorStrategy": asset.get("directorStrategy") or "",
                    "compositeVariant": asset.get("compositeVariant") or "",
                    "directorReason": asset.get("directorReason") or "",
                    "directorJudge": asset.get("directorJudge") or "",
                    "greenScreen": bool(asset.get("greenScreen")),
                    "useSourceWindow": bool(asset.get("useSourceWindow")),
                    "sourceStart": asset.get("sourceStart"),
                    "sourceEnd": asset.get("sourceEnd"),
                }
            )
            manually_assigned_scene_indexes.add(scene_index)
            manually_used_asset_ids.add(str(asset["id"]))
        # Manual overrides should pin only the edited scenes. Keep planning the
        # remaining scenes from director suggestions instead of returning a
        # one-scene plan, which makes the rest of Step 4 appear to disappear.

    used_asset_ids: set[str] = set(manually_used_asset_ids)
    assets_with_suggestions = [
        asset for asset in resolved_assets
        if isinstance(next((raw.get("suggestedSceneIndex") for raw in assets if str(raw.get("id") or "") == str(asset["id"])), None), int)
    ]
    raw_by_id = {str(raw.get("id") or ""): raw for raw in assets}
    for asset in assets_with_suggestions:
        raw = raw_by_id.get(str(asset["id"]), {})
        scene_index = raw.get("suggestedSceneIndex")
        if not isinstance(scene_index, int) or not (0 <= scene_index < len(scenes)):
            continue
        if scene_index in manually_assigned_scene_indexes:
            continue
        if scene_index in explicitly_cleared:
            continue
        scene_media.append(
                {
                    "sceneIndex": scene_index,
                    "assetId": asset["id"],
                    "path": asset["path"],
                    "mediaType": asset["mediaType"],
                    "placement": _auto_scene_placement(asset, raw, ad_enabled=ad_enabled, scene=scenes[scene_index]),
                    "label": asset["filename"],
                    "mode": "auto",
                    "thumbUrl": asset.get("thumbUrl") or asset.get("url") or "",
                    "motionTreatment": asset.get("motionTreatment") or "gentle-push",
                    "directorStrategy": asset.get("directorStrategy") or "",
                    "compositeVariant": asset.get("compositeVariant") or "",
                    "directorReason": asset.get("directorReason") or "",
                    "directorJudge": asset.get("directorJudge") or "",
                    "greenScreen": bool(asset.get("greenScreen")),
                    "useSourceWindow": bool(asset.get("useSourceWindow")),
                    "sourceStart": asset.get("sourceStart"),
                    "sourceEnd": asset.get("sourceEnd"),
                }
            )
        used_asset_ids.add(str(asset["id"]))

    target_scene_indexes = scene_slots(len(scenes), ad_enabled=ad_enabled)
    if target_scene_indexes:
        remaining_scene_indexes = [index for index in target_scene_indexes if index not in {int(item["sceneIndex"]) for item in scene_media} and index not in explicitly_cleared]
        remaining_assets = [asset for asset in resolved_assets if str(asset["id"]) not in used_asset_ids]
        selected_assets = [remaining_assets[index % len(remaining_assets)] for index in range(len(remaining_scene_indexes))] if remaining_assets else []
        for scene_index, asset in zip(remaining_scene_indexes, selected_assets):
            scene_media.append(
                {
                    "sceneIndex": scene_index,
                    "assetId": asset["id"],
                    "path": asset["path"],
                    "mediaType": asset["mediaType"],
                    "placement": _auto_scene_placement(asset, raw_by_id.get(str(asset["id"]), {}), ad_enabled=ad_enabled, scene=scenes[scene_index]),
                    "label": ((ad_brief or {}).get("productName") or asset["filename"]) if ad_enabled else asset["filename"],
                    "mode": "auto",
                    "thumbUrl": asset.get("thumbUrl") or asset.get("url") or "",
                    "motionTreatment": asset.get("motionTreatment") or "gentle-push",
                    "directorStrategy": asset.get("directorStrategy") or "",
                    "compositeVariant": asset.get("compositeVariant") or "",
                    "directorReason": asset.get("directorReason") or "",
                    "directorJudge": asset.get("directorJudge") or "",
                    "greenScreen": bool(asset.get("greenScreen")),
                    "useSourceWindow": bool(asset.get("useSourceWindow")),
                    "sourceStart": asset.get("sourceStart"),
                    "sourceEnd": asset.get("sourceEnd"),
                }
            )

    return {"sceneMedia": scene_media, "resolvedAssets": resolved_assets}
