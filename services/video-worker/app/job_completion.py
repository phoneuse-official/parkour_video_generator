from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any
from urllib import error as urllib_error
from urllib import request as urllib_request
from urllib.parse import urlparse

from .baidu_netdisk import upload_final_video_to_baidu_netdisk
from .baidu_netdisk_sync import sync_final_video_to_baidu_netdisk_safe
from .db import get_job_row, row_to_job
from .storage_cleanup import cleanup_after_job_completed


def _row_value(row: Any, key: str, default: Any = None) -> Any:
    try:
        if key in row.keys():
            return row[key]
    except Exception:
        pass
    if isinstance(row, dict):
        return row.get(key, default)
    return default


def _sync_render_artifact_index(row: Any) -> dict[str, Any]:
    try:
        callback_url = os.getenv("RENDER_ARTIFACT_CALLBACK_URL", "").strip()
        if not callback_url:
            return {"ok": False, "skipped": True, "reason": "callback not configured"}
        parsed = urlparse(callback_url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            return {"ok": False, "skipped": True, "reason": "invalid callback URL"}
        token = os.getenv("WORKER_PROXY_TOKEN", "").strip()
        headers = {"Content-Type": "application/json"}
        if token:
            headers["X-ParkourForge-Worker-Proxy-Token"] = token
        payload = json.dumps({"job": row_to_job(row)}, ensure_ascii=False).encode("utf-8")
        request = urllib_request.Request(callback_url, data=payload, headers=headers, method="POST")
        with urllib_request.urlopen(request, timeout=3) as response:
            body = json.loads(response.read().decode("utf-8") or "{}")
            return {"ok": 200 <= response.status < 300, "status": response.status, "response": body}
    except urllib_error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:1000]
        return {"ok": False, "status": exc.code, "reason": detail or str(exc)}
    except Exception as exc:
        return {"ok": False, "reason": str(exc)}


def _start_render_artifact_sync(row: Any) -> dict[str, Any]:
    try:
        thread = threading.Thread(
            target=_sync_render_artifact_index,
            args=(row,),
            name=f"artifact-sync-{_row_value(row, 'id', 'unknown')}",
            daemon=True,
        )
        thread.start()
        return {"ok": True, "scheduled": True}
    except Exception as exc:
        return {"ok": False, "scheduled": False, "reason": str(exc)}


def handle_job_completed(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        return {"ok": False, "reason": "job not found"}

    uploads: dict[str, Any] = {}
    final_path_value = str(_row_value(row, "final_path") or "").strip()
    if final_path_value:
        metadata = {
            "job_id": _row_value(row, "id"),
            "title": _row_value(row, "title"),
            "project_mode": _row_value(row, "project_mode"),
            "video_style_id": _row_value(row, "video_style_id"),
            "parent_job_id": _row_value(row, "parent_job_id"),
            "variant_index": _row_value(row, "variant_index"),
        }
        uploads["baiduNetdiskSync"] = sync_final_video_to_baidu_netdisk_safe(
            Path(final_path_value),
            metadata,
        )
        uploads["baiduNetdisk"] = upload_final_video_to_baidu_netdisk(
            Path(final_path_value),
            metadata,
        )

    cleanup = cleanup_after_job_completed(job_id)
    artifact_index = _start_render_artifact_sync(row)
    return {"ok": True, "uploads": uploads, "artifactIndex": artifact_index, "cleanup": cleanup}
