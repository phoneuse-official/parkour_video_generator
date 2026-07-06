from __future__ import annotations

import json
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import ENV_FILE


def _truthy(value: str | None) -> bool:
    return str(value or "").strip().lower() in {"1", "true", "yes", "y", "on"}


def _read_env_file(path: Path = ENV_FILE) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        values[key.strip()] = value.strip().strip("'\"")
    return values


def _env(name: str, default: str = "") -> str:
    env_values = _read_env_file()
    return str(os.getenv(name) or env_values.get(name) or default).strip()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _safe_segment(value: Any, fallback: str = "untitled") -> str:
    text = str(value or "").strip() or fallback
    text = re.sub(r"[\\/:*?\"<>|\x00-\x1f]+", "-", text)
    text = re.sub(r"\s+", "-", text)
    text = re.sub(r"-{2,}", "-", text).strip("-. ")
    return text[:120] or fallback


def baidu_netdisk_sync_enabled() -> bool:
    return _truthy(_env("BAIDU_NETDISK_SYNC_UPLOAD_ENABLED"))


def _sync_root() -> Path:
    raw = _env("BAIDU_NETDISK_SYNC_DIR")
    if not raw:
        raise RuntimeError("BAIDU_NETDISK_SYNC_UPLOAD_ENABLED=true but BAIDU_NETDISK_SYNC_DIR is empty.")
    return Path(os.path.expandvars(os.path.expanduser(raw))).resolve()


def _template_context(local_path: Path, metadata: dict[str, Any] | None) -> dict[str, str]:
    metadata = metadata or {}
    now = datetime.now()
    title = str(metadata.get("title") or local_path.stem)
    return {
        "date": now.strftime("%Y-%m-%d"),
        "year": now.strftime("%Y"),
        "month": now.strftime("%m"),
        "day": now.strftime("%d"),
        "filename": local_path.name,
        "stem": local_path.stem,
        "ext": local_path.suffix,
        "safe_stem": _safe_segment(local_path.stem),
        "title": title,
        "safe_title": _safe_segment(title),
        "job_id": str(metadata.get("job_id") or ""),
        "project_mode": _safe_segment(metadata.get("project_mode") or "growth"),
        "video_style_id": _safe_segment(metadata.get("video_style_id") or "default"),
        "parent_job_id": str(metadata.get("parent_job_id") or ""),
        "variant_index": str(metadata.get("variant_index") or ""),
    }


def _relative_sync_path(local_path: Path, metadata: dict[str, Any] | None) -> Path:
    template = _env("BAIDU_NETDISK_SYNC_PATH_TEMPLATE", "{date}/{filename}")

    class SafeDict(dict):
        def __missing__(self, key: str) -> str:
            return ""

    rendered = template.format_map(SafeDict(_template_context(local_path, metadata))).strip().lstrip("/\\")
    rendered = re.sub(r"[\\]+", "/", rendered)
    if not rendered or rendered.endswith("/"):
        rendered = f"{rendered}{local_path.name}"
    return Path(rendered)


def _inside(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _sidecar_path(local_path: Path) -> Path:
    return local_path.with_name(f"{local_path.stem}_baidu_netdisk_sync.json")


def _already_synced(sidecar: Path, local_path: Path) -> dict[str, Any] | None:
    try:
        payload = json.loads(sidecar.read_text(encoding="utf-8"))
    except Exception:
        return None
    stat = local_path.stat()
    destination = Path(str(payload.get("destinationPath") or ""))
    if (
        payload.get("ok") is True
        and payload.get("sourcePath") == str(local_path)
        and int(payload.get("sourceSize") or -1) == int(stat.st_size)
        and float(payload.get("sourceMtime") or -1) == float(stat.st_mtime)
        and destination.exists()
        and destination.is_file()
        and int(destination.stat().st_size) == int(stat.st_size)
    ):
        return payload
    return None


def _write_sidecar(sidecar: Path, payload: dict[str, Any]) -> None:
    sidecar.parent.mkdir(parents=True, exist_ok=True)
    sidecar.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def sync_final_video_to_baidu_netdisk(local_path: Path, metadata: dict[str, Any] | None = None) -> dict[str, Any]:
    local_path = local_path.resolve()
    sidecar = _sidecar_path(local_path)
    if not baidu_netdisk_sync_enabled():
        return {"ok": False, "skipped": True, "reason": "Baidu Netdisk sync upload disabled."}
    if not local_path.exists() or not local_path.is_file():
        raise RuntimeError(f"Final video is missing: {local_path}")

    cached = _already_synced(sidecar, local_path)
    if cached is not None:
        return {**cached, "skipped": True, "reason": "Already copied to sync directory."}

    root = _sync_root()
    root.mkdir(parents=True, exist_ok=True)
    destination = (root / _relative_sync_path(local_path, metadata)).resolve()
    if not _inside(destination, root):
        raise RuntimeError(f"Resolved sync destination escapes BAIDU_NETDISK_SYNC_DIR: {destination}")

    destination.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = destination.with_name(f".{destination.name}.tmp")
    shutil.copy2(local_path, tmp_path)
    tmp_path.replace(destination)

    stat = local_path.stat()
    result = {
        "ok": True,
        "skipped": False,
        "sourcePath": str(local_path),
        "sourceSize": stat.st_size,
        "sourceMtime": stat.st_mtime,
        "destinationPath": str(destination),
        "updatedAt": _now_iso(),
    }
    _write_sidecar(sidecar, result)
    return result


def sync_final_video_to_baidu_netdisk_safe(
    local_path: Path,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    sidecar = _sidecar_path(local_path)
    try:
        return sync_final_video_to_baidu_netdisk(local_path, metadata)
    except Exception as exc:
        payload = {
            "ok": False,
            "skipped": False,
            "sourcePath": str(local_path),
            "error": str(exc),
            "updatedAt": _now_iso(),
        }
        _write_sidecar(sidecar, payload)
        return payload
