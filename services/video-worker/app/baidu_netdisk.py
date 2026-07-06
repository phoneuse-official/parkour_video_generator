from __future__ import annotations

import hashlib
import json
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import quote

import requests

from .config import ENV_FILE, RUNTIME_DIR, _env_int


TOKEN_API = "https://openapi.baidu.com/oauth/2.0/token"
XPAN_FILE_API = "https://pan.baidu.com/rest/2.0/xpan/file"
SUPERFILE_API = "https://d.pcs.baidu.com/rest/2.0/pcs/superfile2"
TOKEN_CACHE_PATH = RUNTIME_DIR / "baidu_netdisk_token.json"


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


def baidu_netdisk_upload_enabled() -> bool:
    return _truthy(_env("BAIDU_NETDISK_UPLOAD_ENABLED"))


def _load_token_cache() -> dict[str, Any]:
    try:
        return json.loads(TOKEN_CACHE_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _save_token_cache(payload: dict[str, Any]) -> None:
    TOKEN_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    TOKEN_CACHE_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _get_access_token() -> str:
    env_access_token = _env("BAIDU_NETDISK_ACCESS_TOKEN")
    env_refresh_token = _env("BAIDU_NETDISK_REFRESH_TOKEN")
    app_key = _env("BAIDU_NETDISK_APP_KEY")
    app_secret = _env("BAIDU_NETDISK_APP_SECRET")

    cache = _load_token_cache()
    cached_access_token = str(cache.get("access_token") or "").strip()
    expires_at = float(cache.get("expires_at") or 0)
    if cached_access_token and expires_at > time.time() + 3600:
        return cached_access_token

    refresh_token = env_refresh_token or str(cache.get("refresh_token") or "").strip()
    if refresh_token and app_key and app_secret:
        response = requests.post(
            TOKEN_API,
            data={
                "grant_type": "refresh_token",
                "refresh_token": refresh_token,
                "client_id": app_key,
                "client_secret": app_secret,
            },
            timeout=30,
        )
        response.raise_for_status()
        payload = response.json()
        access_token = str(payload.get("access_token") or "").strip()
        if not access_token:
            raise RuntimeError(f"Baidu Netdisk token refresh did not return access_token: {payload}")
        _save_token_cache(
            {
                "access_token": access_token,
                "refresh_token": str(payload.get("refresh_token") or refresh_token),
                "expires_at": time.time() + int(payload.get("expires_in") or 0),
                "updated_at": _now_iso(),
            }
        )
        return access_token

    if env_access_token:
        return env_access_token
    raise RuntimeError(
        "Baidu Netdisk upload is enabled, but no usable token is configured. "
        "Set BAIDU_NETDISK_ACCESS_TOKEN or BAIDU_NETDISK_REFRESH_TOKEN with app credentials."
    )


def _chunk_size_bytes() -> int:
    return _env_int("BAIDU_NETDISK_CHUNK_SIZE_MB", 16, 1, 64) * 1024 * 1024


def _iter_part_paths(path: Path, chunk_size: int) -> list[tuple[int, int, int, str]]:
    parts: list[tuple[int, int, int, str]] = []
    offset = 0
    index = 0
    with path.open("rb") as handle:
        while True:
            data = handle.read(chunk_size)
            if not data:
                break
            md5 = hashlib.md5(data).hexdigest()
            parts.append((index, offset, len(data), md5))
            offset += len(data)
            index += 1
    return parts


def _sanitize_remote_dir(value: str) -> str:
    remote_dir = (value or "/apps/ParkourForge/renders").strip()
    if not remote_dir.startswith("/"):
        remote_dir = "/" + remote_dir
    return remote_dir.rstrip("/") or "/apps/ParkourForge/renders"


def _safe_segment(value: Any, fallback: str = "untitled") -> str:
    text = str(value or "").strip()
    if not text:
        text = fallback
    text = re.sub(r"[\\/:*?\"<>|\x00-\x1f]+", "-", text)
    text = re.sub(r"\s+", "-", text)
    text = re.sub(r"-{2,}", "-", text).strip("-. ")
    return text[:120] or fallback


def _remote_template_context(local_path: Path, metadata: dict[str, Any] | None) -> dict[str, str]:
    metadata = metadata or {}
    now = datetime.now()
    title = str(metadata.get("title") or local_path.stem)
    parent_job_id = str(metadata.get("parent_job_id") or "").strip()
    return {
        "remote_dir": _sanitize_remote_dir(_env("BAIDU_NETDISK_REMOTE_DIR", "/apps/ParkourForge/renders")),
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
        "parent_job_id": parent_job_id,
        "variant_index": str(metadata.get("variant_index") or ""),
    }


def _format_remote_path_template(template: str, context: dict[str, str]) -> str:
    class SafeDict(dict):
        def __missing__(self, key: str) -> str:
            return ""

    rendered = template.format_map(SafeDict(context)).strip()
    if not rendered.startswith("/"):
        rendered = "/" + rendered
    rendered = re.sub(r"/{2,}", "/", rendered)
    if rendered.endswith("/"):
        rendered = f"{rendered}{context['filename']}"
    return rendered


def _remote_path_for(local_path: Path, metadata: dict[str, Any] | None = None) -> str:
    context = _remote_template_context(local_path, metadata)
    template = _env("BAIDU_NETDISK_REMOTE_PATH_TEMPLATE")
    if template:
        return _format_remote_path_template(template, context)

    remote_dir = _sanitize_remote_dir(_env("BAIDU_NETDISK_REMOTE_DIR", "/apps/ParkourForge/renders"))
    date_folder_enabled = _truthy(_env("BAIDU_NETDISK_DATE_FOLDERS", "true"))
    if date_folder_enabled:
        remote_dir = f"{remote_dir}/{datetime.now().strftime('%Y-%m-%d')}"
    return f"{remote_dir}/{local_path.name}"


def _sidecar_path(local_path: Path) -> Path:
    return local_path.with_name(f"{local_path.stem}_baidu_netdisk_upload.json")


def _already_uploaded(sidecar: Path, local_path: Path) -> dict[str, Any] | None:
    try:
        payload = json.loads(sidecar.read_text(encoding="utf-8"))
    except Exception:
        return None
    stat = local_path.stat()
    if (
        payload.get("ok") is True
        and payload.get("sourcePath") == str(local_path)
        and int(payload.get("sourceSize") or -1) == int(stat.st_size)
        and float(payload.get("sourceMtime") or -1) == float(stat.st_mtime)
    ):
        return payload
    return None


def _write_sidecar(sidecar: Path, payload: dict[str, Any]) -> None:
    sidecar.parent.mkdir(parents=True, exist_ok=True)
    sidecar.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def upload_file_to_baidu_netdisk(local_path: Path, metadata: dict[str, Any] | None = None) -> dict[str, Any]:
    local_path = local_path.resolve()
    sidecar = _sidecar_path(local_path)
    if not baidu_netdisk_upload_enabled():
        return {"ok": False, "skipped": True, "reason": "Baidu Netdisk upload disabled."}
    if not local_path.exists() or not local_path.is_file():
        raise RuntimeError(f"Final video is missing: {local_path}")

    cached = _already_uploaded(sidecar, local_path)
    if cached is not None:
        return {**cached, "skipped": True, "reason": "Already uploaded."}

    access_token = _get_access_token()
    chunk_size = _chunk_size_bytes()
    parts = _iter_part_paths(local_path, chunk_size)
    block_list = [part[3] for part in parts]
    remote_path = _remote_path_for(local_path, metadata)
    stat = local_path.stat()
    base_record = {
        "sourcePath": str(local_path),
        "sourceSize": stat.st_size,
        "sourceMtime": stat.st_mtime,
        "remotePath": remote_path,
        "updatedAt": _now_iso(),
    }

    precreate = requests.post(
        XPAN_FILE_API,
        params={"method": "precreate", "access_token": access_token},
        data={
            "path": remote_path,
            "size": str(stat.st_size),
            "isdir": "0",
            "autoinit": "1",
            "rtype": "3",
            "block_list": json.dumps(block_list),
        },
        timeout=60,
    )
    precreate.raise_for_status()
    precreate_payload = precreate.json()
    if int(precreate_payload.get("errno") or 0) != 0:
        raise RuntimeError(f"Baidu Netdisk precreate failed: {precreate_payload}")
    upload_id = str(precreate_payload.get("uploadid") or "").strip()
    if not upload_id:
        raise RuntimeError(f"Baidu Netdisk precreate did not return uploadid: {precreate_payload}")

    part_md5s: list[str] = []
    with local_path.open("rb") as handle:
        for part_index, offset, size, _md5 in parts:
            handle.seek(offset)
            data = handle.read(size)
            upload = requests.post(
                SUPERFILE_API,
                params={
                    "method": "upload",
                    "type": "tmpfile",
                    "access_token": access_token,
                    "path": remote_path,
                    "uploadid": upload_id,
                    "partseq": str(part_index),
                },
                files={"file": (local_path.name, data, "application/octet-stream")},
                timeout=300,
            )
            upload.raise_for_status()
            upload_payload = upload.json()
            if "md5" not in upload_payload:
                raise RuntimeError(f"Baidu Netdisk part upload failed: {upload_payload}")
            part_md5s.append(str(upload_payload["md5"]))

    created = requests.post(
        XPAN_FILE_API,
        params={"method": "create", "access_token": access_token},
        data={
            "path": remote_path,
            "size": str(stat.st_size),
            "isdir": "0",
            "rtype": "3",
            "uploadid": upload_id,
            "block_list": json.dumps(block_list),
        },
        timeout=60,
    )
    created.raise_for_status()
    created_payload = created.json()
    if int(created_payload.get("errno") or 0) != 0:
        raise RuntimeError(f"Baidu Netdisk create failed: {created_payload}")

    result = {
        **base_record,
        "ok": True,
        "skipped": False,
        "uploadId": upload_id,
        "fsId": created_payload.get("fs_id"),
        "md5": created_payload.get("md5"),
        "partCount": len(part_md5s),
        "panUrl": f"https://pan.baidu.com/disk/main#/index?path={quote(str(PurePosixPath(remote_path).parent))}",
    }
    _write_sidecar(sidecar, result)
    return result


def upload_final_video_to_baidu_netdisk(local_path: Path, metadata: dict[str, Any] | None = None) -> dict[str, Any]:
    sidecar = _sidecar_path(local_path)
    try:
        return upload_file_to_baidu_netdisk(local_path, metadata)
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
