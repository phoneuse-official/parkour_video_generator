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

from .batch_master_snapshot import (
    prune_batch_master_snapshot,
    snapshot_batch_master,
    snapshot_release_verdict,
    sweep_batch_master_snapshots,
)
from .db import (
    FANOUT_STATE_BLOCKED,
    FANOUT_STATE_CANARY,
    FANOUT_STATE_COMPLETE,
    FANOUT_STATE_FANOUT,
    get_job_row,
    list_batch_variant_status_rows,
    row_to_job,
    update_job_fanout,
)
from .storage_cleanup import (
    cleanup_after_job_completed,
    row_is_batch_master_candidate,
)
from .remix_master_quality import interviewcoder_master_quality_verdict
from .remix_failure import remix_failure_record
from .remix_publish_qa import remix_publish_qa_snapshot
from .remix_lineage_contract import (
    daily_remix_child_contract_mismatch,
    row_is_daily_remix_namespace_owned,
)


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
    terminal_summary = report.get("final_qa_summary")
    terminal_issues: list[dict[str, object]] = []
    if isinstance(terminal_summary, dict):
        for raw_issue in terminal_summary.get("issues") or []:
            normalized = _normalize_extraction_issue(raw_issue, source="final_qa_summary")
            if normalized is not None:
                terminal_issues.append(normalized)
    historical_sources = (
        "final_qa_v4_summary",
        "final_qa_v5_summary",
        "dense_keep_v4_summary",
        "dense_keep_v5_summary",
    )
    historical_issues: list[dict[str, object]] = []
    for source in historical_sources:
        payload = report.get(source)
        if not isinstance(payload, dict):
            continue
        for raw_issue in payload.get("issues") or []:
            normalized = _normalize_extraction_issue(raw_issue, source=source)
            if normalized is not None:
                historical_issues.append(normalized)
    safe_fallback = report.get("safe_fallback")
    if isinstance(safe_fallback, dict):
        for event in safe_fallback.get("events") or []:
            normalized = _normalize_extraction_issue(event, source="safe_fallback")
            if normalized is not None:
                historical_issues.append(normalized)
    deduplicated_history: list[dict[str, object]] = []
    seen: set[tuple[object, ...]] = set()
    for issue in historical_issues:
        key = (
            issue["type"],
            issue["startSec"],
            issue["endSec"],
            issue["evidence"],
        )
        if key in seen:
            continue
        seen.add(key)
        deduplicated_history.append(issue)
        if len(deduplicated_history) >= 64:
            break
    gate_result = report.get("gate_result")
    terminal_clean = (
        isinstance(terminal_summary, dict)
        and terminal_summary.get("pass") is True
        and not terminal_issues
    )
    return {
        "version": 1,
        "reportPath": str(report_path.resolve()),
        "releaseReady": bool(
            gate_result.get("release_ready")
            if isinstance(gate_result, dict)
            else False
        ) and terminal_clean,
        "issues": terminal_issues,
        "historicalIssues": deduplicated_history,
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
        publish_qa = remix_publish_qa_snapshot(row)
        if publish_qa is not None:
            job["publishQa"] = publish_qa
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


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        return default
    return min(maximum, max(minimum, value))


def _declared_variant_target(row: Any) -> int:
    """How many variants this growth master has declared.

    Per-row declaration wins; ``BATCH_AUTO_FANOUT_COUNT`` is the fleet-wide
    default and stays at 0 (off) unless the operator sets it.
    """

    declared = _row_value(row, "batch_variant_target")
    if declared is not None:
        try:
            return max(0, min(100, int(declared)))
        except (TypeError, ValueError):
            pass
    return _env_int("BATCH_AUTO_FANOUT_COUNT", 0, 0, 100)


def _declared_canary_target(row: Any, target: int) -> int:
    raw = _row_value(row, "batch_variant_canary")
    try:
        value = int(raw or 0)
    except (TypeError, ValueError):
        value = 0
    return max(0, min(int(target), value))


def _variant_status(row: Any) -> str:
    return str(_row_value(row, "status", "") or "").strip().upper()


def _canary_gate(parent: Any, canary_target: int) -> dict[str, Any]:
    job_id = str(_row_value(parent, "id", "") or "").strip()
    rows = list_batch_variant_status_rows(job_id, through_index=canary_target)
    if row_is_daily_remix_namespace_owned(parent):
        contract_mismatches = [
            (row, mismatch)
            for row in rows
            if (mismatch := daily_remix_child_contract_mismatch(parent, row)) is not None
        ]
        if contract_mismatches:
            child, mismatch = contract_mismatches[0]
            child_id = str(_row_value(child, "id", "") or "unknown")
            invalid_ids = {
                str(_row_value(candidate, "id", "") or "unknown")
                for candidate, _ in contract_mismatches
            }
            valid_completed = sum(
                _variant_status(candidate) == "COMPLETED"
                for candidate in rows
                if str(_row_value(candidate, "id", "") or "unknown")
                not in invalid_ids
            )
            reason = f"lineage_contract_mismatch:{child_id}:{mismatch}"
            update_job_fanout(
                job_id,
                state=FANOUT_STATE_BLOCKED,
                blocked_reason=reason,
            )
            return {
                "state": FANOUT_STATE_BLOCKED,
                "ready": False,
                "failedJobIds": [],
                "contractMismatchJobIds": [
                    str(_row_value(row, "id", "") or "unknown")
                    for row, _ in contract_mismatches
                ],
                "completed": valid_completed,
                "observed": len(rows),
                "target": canary_target,
                "reason": reason,
            }
    failures = [row for row in rows if _variant_status(row) in {"FAILED", "CANCELLED"}]
    if failures:
        failed_ids = [str(_row_value(row, "id", "")) for row in failures]
        # A lineage block must describe the failure class, not the ephemeral
        # child id.  This lets operators group repeated failures across a
        # replacement attempt without treating every UUID as a new incident.
        failure_fingerprints = sorted(
            {
                str(
                    remix_failure_record(
                        _row_value(row, "error_message", ""),
                        is_variant=True,
                        phase=_row_value(row, "phase", ""),
                    )["fingerprint"]
                )
                for row in failures
            }
        )
        fingerprint = "canary_variant_failed:" + ",".join(failure_fingerprints[:3])
        update_job_fanout(
            job_id,
            state=FANOUT_STATE_BLOCKED,
            blocked_reason=fingerprint,
        )
        return {
            "state": FANOUT_STATE_BLOCKED,
            "ready": False,
            "failedJobIds": failed_ids,
            "completed": sum(_variant_status(row) == "COMPLETED" for row in rows),
            "observed": len(rows),
            "target": canary_target,
            "reason": fingerprint,
        }
    completed = sum(_variant_status(row) == "COMPLETED" for row in rows)
    return {
        "state": FANOUT_STATE_CANARY,
        "ready": len(rows) >= canary_target and completed >= canary_target,
        "completed": completed,
        "observed": len(rows),
        "target": canary_target,
    }


def _fan_out_declared_variants(row: Any) -> dict[str, Any]:
    """Create a growth master's variants the moment it completes.

    Completion closes the unfanned window immediately; a poller may still call
    the same reconciliation as a backstop. The database transaction fills only
    the gap to the declared target, so concurrent or repeated calls cannot
    duplicate a wave and an old partial wave cannot strand the master short.
    """

    job_id = str(_row_value(row, "id") or "").strip()
    if not job_id:
        return {"ok": False, "skipped": True, "reason": "job has no id"}
    if not row_is_batch_master_candidate(row):
        return {"ok": False, "skipped": True, "reason": "not a completed growth master"}
    quality = interviewcoder_master_quality_verdict(row)
    if not quality.get("ok"):
        return {
            "ok": False,
            "skipped": True,
            "reason": str(
                quality.get("reason")
                or "master failed the InterviewCoder publish contract"
            ),
            "quality": quality,
        }
    target = _declared_variant_target(row)
    if target <= 0:
        return {"ok": False, "skipped": True, "reason": "no declared variant target"}
    canary_target = _declared_canary_target(row, target)
    stage_target = target
    completed_fanout_state = FANOUT_STATE_COMPLETE
    replacement_reconcile = False
    canary: dict[str, Any] | None = None
    if canary_target > 0:
        canary = _canary_gate(row, canary_target)
        if canary["state"] == FANOUT_STATE_BLOCKED:
            return {
                "ok": False,
                "skipped": True,
                "stage": FANOUT_STATE_BLOCKED,
                "reason": canary["reason"],
                "canary": canary,
                "finalTarget": target,
            }
        if int(canary["observed"]) >= canary_target and not bool(canary["ready"]):
            # Every observed canary must be a successful terminal render. A
            # queued/processing/paused child holds the gate without creating
            # any of the remaining variants.
            update_job_fanout(
                job_id,
                state=FANOUT_STATE_CANARY,
                blocked_reason="",
            )
            return {
                "ok": True,
                "skipped": True,
                "stage": "canary_waiting",
                "canary": canary,
                "finalTarget": target,
            }
        if not bool(canary["ready"]):
            stage_target = canary_target
            completed_fanout_state = FANOUT_STATE_CANARY
        else:
            all_children = list_batch_variant_status_rows(job_id)
            completed_fanout_state = FANOUT_STATE_FANOUT
            replacement_reconcile = len(all_children) >= target
    try:
        # Deferred import: app.main imports this module at load time, so the
        # fan-out entry point can only be reached lazily.
        from .main import (
            BatchVariantsRequest,
            create_declared_batch_variants,
            reconcile_declared_batch_replacements,
        )

        raw_character_ids = _row_value(row, "selected_character_ids", "[]")
        try:
            parsed_character_ids = json.loads(str(raw_character_ids or "[]"))
        except (TypeError, ValueError):
            parsed_character_ids = []
        character_ids = (
            [str(value).strip() for value in parsed_character_ids if str(value).strip()]
            if isinstance(parsed_character_ids, list)
            else []
        )
        request = BatchVariantsRequest(
                count=stage_target,
                subtitleTemplateId=str(_row_value(row, "subtitle_template_id", "") or ""),
                subtitlePosition=str(_row_value(row, "subtitle_position", "") or ""),
                selectedCharacterIds=character_ids,
                hardAdId=str(_row_value(row, "hard_ad_id", "") or ""),
            )
        if replacement_reconcile:
            result = reconcile_declared_batch_replacements(
                job_id,
                request,
                success_target=target,
                max_attempts=target * 2,
            )
        elif canary_target > 0:
            result = create_declared_batch_variants(
                job_id,
                request,
                target_total=stage_target,
                completed_fanout_state=completed_fanout_state,
            )
        else:
            # Preserve the exact legacy call shape for interactive and
            # historical masters that never declared a canary contract.
            result = create_declared_batch_variants(job_id, request)
    except Exception as exc:
        return {"ok": False, "skipped": False, "reason": str(exc)}
    created = int(result.get("count") or 0) if isinstance(result, dict) else 0
    target_satisfied = bool(result.get("targetSatisfied")) if isinstance(result, dict) else False
    budget_exhausted = bool(result.get("budgetExhausted")) if isinstance(result, dict) else False
    result_state = (
        str(result.get("fanoutState") or completed_fanout_state)
        if isinstance(result, dict)
        else completed_fanout_state
    )
    return {
        "ok": not budget_exhausted if replacement_reconcile else target_satisfied,
        "skipped": False,
        "count": created,
        "totalCount": int(result.get("totalCount") or 0) if isinstance(result, dict) else 0,
        "targetSatisfied": target_satisfied,
        "stage": result_state,
        "canary": canary,
        "finalTarget": target,
        "completedCount": result.get("completedCount") if isinstance(result, dict) else None,
        "viableCount": result.get("viableCount") if isinstance(result, dict) else None,
        "budgetExhausted": budget_exhausted,
        "reason": result.get("blockedReason") if isinstance(result, dict) else None,
    }


def reconcile_declared_fanout(job_id: str) -> dict[str, Any]:
    """Idempotent operator/scheduler backstop for a staged master."""

    row = get_job_row(job_id)
    if row is None:
        return {"ok": False, "skipped": True, "reason": "job not found"}
    return _fan_out_declared_variants(row)


def _reconcile_parent_fanout_after_variant(row: Any) -> dict[str, Any]:
    parent_job_id = str(_row_value(row, "parent_job_id") or "").strip()
    if not parent_job_id:
        return {"ok": False, "skipped": True, "reason": "row is not a variant"}
    return reconcile_declared_fanout(parent_job_id)


def _release_master_snapshot_if_fanout_finished(row: Any) -> dict[str, Any]:
    """Drop a master's snapshot once its fan-out can no longer need it.

    The snapshot hard-links the master's artifacts, so it holds their blocks
    alive against any reclaimer. That is the point while the master is still
    fannable, and pure disk cost afterwards — and disk pressure is what put the
    reclaimer in an armed state to begin with.

    The release predicate is deliberately NOT "every variant COMPLETED": one
    FAILED or CANCELLED variant would pin the snapshot forever. It is "every
    variant reached a terminal state, and a grace window has passed since"
    (see ``snapshot_release_verdict``), so a retry or a second fan wave inside
    the window can still rebuild the work dir.
    """

    parent_job_id = str(_row_value(row, "parent_job_id") or "").strip()
    if not parent_job_id:
        return {"ok": False, "skipped": True, "reason": "row is not a variant"}
    try:
        verdict = snapshot_release_verdict(parent_job_id)
        if not verdict.get("release"):
            return {"ok": False, "skipped": True, **verdict}
        return {"ok": True, "skipped": False, **verdict, **prune_batch_master_snapshot(parent_job_id)}
    except Exception as exc:
        return {"ok": False, "skipped": False, "reason": str(exc)}


def _sweep_master_snapshots() -> dict[str, Any]:
    """Collect snapshots nothing else will.

    Job deletion and the variant-completion path only ever reach snapshots
    whose master is still in the DB and whose fan-out ran. Masters that were
    never fanned — the default, since ``BATCH_AUTO_FANOUT_COUNT`` is 0 — and
    orphans whose job row is gone need a sweep, and completion is the only
    thing that runs continuously in production.
    """

    try:
        return sweep_batch_master_snapshots()
    except Exception as exc:
        return {"ok": False, "reason": str(exc)}


def handle_job_completed(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        return {"ok": False, "reason": "job not found"}

    # Snapshot before anything else touches storage: this is the window where a
    # reclaimer can take the work dir out from under an unfanned master.
    snapshot: dict[str, Any] = {"ok": False, "skipped": True, "reason": "not attempted"}
    try:
        snapshot = snapshot_batch_master(row)
    except Exception as exc:
        snapshot = {"ok": False, "skipped": False, "reason": str(exc)}

    fanout = _fan_out_declared_variants(row)
    parent_fanout = _reconcile_parent_fanout_after_variant(row)
    snapshot_release = _release_master_snapshot_if_fanout_finished(row)
    snapshot_sweep = _sweep_master_snapshots()
    cleanup = cleanup_after_job_completed(job_id)
    artifact_index = _start_render_artifact_sync(row)
    return {
        "ok": True,
        "artifactIndex": artifact_index,
        "cleanup": cleanup,
        "masterSnapshot": snapshot,
        "snapshotRelease": snapshot_release,
        "snapshotSweep": snapshot_sweep,
        "fanout": fanout,
        "parentFanout": parent_fanout,
    }
