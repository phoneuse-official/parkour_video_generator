from __future__ import annotations

import json
import math
import os
import threading
from pathlib import Path
from typing import Any
from urllib import error as urllib_error
from urllib import request as urllib_request
from urllib.parse import urlparse

from .db import get_job_row, row_to_job
from .storage_cleanup import cleanup_after_job_completed


_EXTRACTION_ISSUE_TYPES = frozenset(
    {
        "background_leak",
        "subtitle_leak",
        "character_leak",
        "creator_identity_leak",
        "wrong_region",
        "overtrimmed",
        "undertrimmed",
        "missing_material",
    }
)


def _row_value(row: Any, key: str, default: Any = None) -> Any:
    try:
        if key in row.keys():
            return row[key]
    except Exception:
        pass
    if isinstance(row, dict):
        return row.get(key, default)
    return default


def _finite_float(value: object, default: float = 0.0) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return parsed if math.isfinite(parsed) else default


def _canonical_extraction_issue_type(value: object) -> str:
    issue_type = str(value or "").strip().casefold().replace("-", "_").replace(" ", "_")
    if issue_type == "creator_identity":
        issue_type = "creator_identity_leak"
    return issue_type if issue_type in _EXTRACTION_ISSUE_TYPES else ""


def _normalize_extraction_issue(
    issue: object,
    *,
    source: str,
) -> dict[str, object] | None:
    if not isinstance(issue, dict):
        return None
    issue_type = _canonical_extraction_issue_type(
        issue.get("type") or issue.get("issue_type") or issue.get("flag")
    )
    if not issue_type:
        return None
    start = max(
        0.0,
        _finite_float(
            issue.get("startSec", issue.get("start", issue.get("time_sec", 0.0)))
        ),
    )
    end = max(
        start,
        _finite_float(issue.get("endSec", issue.get("end", start)), start),
    )
    severity = str(issue.get("severity") or "medium").strip().casefold()
    if severity not in {"low", "medium", "high"}:
        severity = "high" if severity == "critical" else "medium"
    evidence = str(
        issue.get("evidence")
        or issue.get("description")
        or issue.get("reason")
        or f"Historical extraction QA issue from {source}."
    ).strip()[:800]
    suggested_action = (
        "adjust_captions"
        if issue_type == "subtitle_leak"
        else "replace_broll"
        if issue_type in {"wrong_region", "missing_material", "overtrimmed"}
        else "manual_review"
    )
    return {
        "startSec": round(start, 3),
        "endSec": round(end, 3),
        "type": issue_type,
        "severity": severity,
        "evidence": evidence,
        "suggestedAction": suggested_action,
        "source": source,
    }


def _broll_qa_snapshot(row: Any) -> dict[str, object] | None:
    work_dir_value = str(_row_value(row, "work_dir", "") or "").strip()
    if not work_dir_value:
        return None
    work_dir = Path(work_dir_value)
    if not work_dir.is_dir():
        return None
    reports = sorted(
        work_dir.glob("**/*_v1_precise_report.json"),
        key=lambda item: item.stat().st_mtime,
        reverse=True,
    )
    if not reports:
        return None
    report_path = reports[0]
    try:
        report = json.loads(report_path.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return None
    if not isinstance(report, dict):
        return None
    issue_sources = (
        "final_qa_summary",
        "final_qa_v4_summary",
        "final_qa_v5_summary",
        "dense_keep_v4_summary",
        "dense_keep_v5_summary",
    )
    issues: list[dict[str, object]] = []
    for source in issue_sources:
        payload = report.get(source)
        if not isinstance(payload, dict):
            continue
        for raw_issue in payload.get("issues") or []:
            normalized = _normalize_extraction_issue(raw_issue, source=source)
            if normalized is not None:
                issues.append(normalized)
    safe_fallback = report.get("safe_fallback")
    if isinstance(safe_fallback, dict):
        for event in safe_fallback.get("events") or []:
            normalized = _normalize_extraction_issue(event, source="safe_fallback")
            if normalized is not None:
                issues.append(normalized)
    deduplicated: list[dict[str, object]] = []
    seen: set[tuple[object, ...]] = set()
    for issue in issues:
        key = (
            issue["type"],
            issue["startSec"],
            issue["endSec"],
            issue["evidence"],
        )
        if key in seen:
            continue
        seen.add(key)
        deduplicated.append(issue)
        if len(deduplicated) >= 64:
            break
    gate_result = report.get("gate_result")
    return {
        "version": 1,
        "reportPath": str(report_path.resolve()),
        "releaseReady": bool(
            gate_result.get("release_ready")
            if isinstance(gate_result, dict)
            else False
        ),
        "issues": deduplicated,
    }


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
        job = row_to_job(row)
        broll_qa = _broll_qa_snapshot(row)
        if broll_qa is not None:
            job["brollQa"] = broll_qa
        payload = json.dumps({"job": job}, ensure_ascii=False).encode("utf-8")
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

    cleanup = cleanup_after_job_completed(job_id)
    artifact_index = _start_render_artifact_sync(row)
    return {"ok": True, "artifactIndex": artifact_index, "cleanup": cleanup}
