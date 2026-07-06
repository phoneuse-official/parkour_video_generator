from __future__ import annotations

from pathlib import Path
from typing import Any

from .baidu_netdisk import upload_final_video_to_baidu_netdisk
from .baidu_netdisk_sync import sync_final_video_to_baidu_netdisk_safe
from .db import get_job_row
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
    return {"ok": True, "uploads": uploads, "cleanup": cleanup}
