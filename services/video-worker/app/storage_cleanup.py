from __future__ import annotations

import os
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .config import JOBS_DIR, RUNTIME_DIR
from .db import connect, get_job_row


REMOTE_WORKER_UPLOADS_DIR = RUNTIME_DIR / "remote_worker_uploads"
ROOT_JOB_CLEANUP_GRACE_SEC = 600
PRESERVED_COMPLETED_METADATA_SUFFIXES = (
    "_variant_uniqueness_report.json",
)
PRESERVED_BATCH_MASTER_NAMES = (
    "subtitle_track.json",
    "subtitle_track.creator_source.json",
    "subtitle_track.creator_sanitized.json",
    "creator_contamination_manifest.json",
    "creator_contamination_commit.json",
    "speaker_track.json",
    "speaker_track.confirmed.json",
    "hard_ad_master_remix.json",
    "remix_master_quality_proof.json",
    "broll_asset_ledger.json",
)
PRESERVED_BATCH_MASTER_SUFFIXES = (
    "_source_with_hard_ad.mp4",
    "_v1_precise_report.json",
    "_negative_profile.json",
    "_full_video_plan.json",
    "_hard_ad_master_remix.mp4",
)
PRESERVED_BATCH_MASTER_GLOBS = (
    "*_admission_geometry_case.mp4",
    "*_full_video_case_v*.mp4",
    "*_full_video_plan_v*.json",
    "*.plan.json",
)
PRESERVED_BATCH_MASTER_DIRS = ("subtitle_frames", "broll_assets")
AUTO_COMPLETED_CLEANUP_ENV = "CODEX_AUTO_CLEAN_COMPLETED_CACHE"
JOB_CACHE_RECLAIM_MIN_FREE_PERCENT = 30.0
JOB_CACHE_RECLAIM_MAX_CANDIDATES = 200
JOB_CACHE_RECLAIM_MAX_DETAILS = 40
FAILED_JOB_CACHE_RETENTION_DAYS = 14


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


def _row_value(row: Any, key: str, default: Any = None) -> Any:
    try:
        if key in row.keys():
            return row[key]
    except Exception:
        pass
    if isinstance(row, dict):
        return row.get(key, default)
    return default


def _path_size(path: Path) -> int:
    if not path.exists():
        return 0
    if path.is_file() or path.is_symlink():
        try:
            return path.stat().st_size
        except OSError:
            return 0
    total = 0
    for item in path.rglob("*"):
        if not item.is_file() and not item.is_symlink():
            continue
        try:
            total += item.stat().st_size
        except OSError:
            continue
    return total


def _inside(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        return False
    return True


def _safe_job_work_dir(path: Path | None) -> Path | None:
    if path is None:
        return None
    resolved = path.resolve()
    if not _inside(resolved, JOBS_DIR):
        return None
    if not resolved.name.startswith("job_"):
        return None
    return resolved


def _safe_remote_job_dir(job_id: str) -> Path:
    return (REMOTE_WORKER_UPLOADS_DIR / job_id).resolve()


def _remove_empty_dirs(root: Path, *, dry_run: bool) -> int:
    removed = 0
    for directory in sorted((item for item in root.rglob("*") if item.is_dir()), key=lambda p: len(p.parts), reverse=True):
        try:
            if any(directory.iterdir()):
                continue
        except OSError:
            continue
        removed += 1
        if not dry_run:
            try:
                directory.rmdir()
            except OSError:
                pass
    return removed


def _variant_master_preservation_enabled() -> bool:
    return str(os.getenv("CODEX_PRESERVE_BATCH_MASTER_ARTIFACTS", "1")).strip().lower() not in {"0", "false", "no", "off"}


def _auto_completed_cleanup_enabled() -> bool:
    return False


def _completed_row_should_preserve_batch_master(row: Any) -> bool:
    if not _variant_master_preservation_enabled():
        return False
    if str(_row_value(row, "status") or "") != "COMPLETED":
        return False
    if str(_row_value(row, "project_mode") or "growth") != "growth":
        return False
    return not str(_row_value(row, "parent_job_id") or "").strip()


def _preserved_batch_master_paths(row: Any, work_dir: Path, final_path: Path) -> tuple[set[Path], set[Path]]:
    preserve_files: set[Path] = {final_path.resolve()}
    preserve_dirs: set[Path] = set()

    original_path = Path(str(_row_value(row, "original_path") or "")).resolve()
    if original_path.exists() and _inside(original_path, work_dir):
        preserve_files.add(original_path)

    for name in PRESERVED_BATCH_MASTER_NAMES:
        candidate = (work_dir / name).resolve()
        if candidate.exists() and candidate.is_file():
            preserve_files.add(candidate)

    for item in work_dir.rglob("*"):
        try:
            resolved = item.resolve()
        except OSError:
            continue
        if item.is_dir():
            if item.name in PRESERVED_BATCH_MASTER_DIRS:
                preserve_dirs.add(resolved)
            continue
        if any(item.name.endswith(suffix) for suffix in PRESERVED_COMPLETED_METADATA_SUFFIXES):
            preserve_files.add(resolved)
            continue
        if any(item.name.endswith(suffix) for suffix in PRESERVED_BATCH_MASTER_SUFFIXES):
            preserve_files.add(resolved)
            continue
        if any(item.match(pattern) for pattern in PRESERVED_BATCH_MASTER_GLOBS):
            preserve_files.add(resolved)

    return preserve_files, preserve_dirs


def job_dir_reclaim_verdict(row: Any) -> dict[str, Any]:
    """Whether a job's work dir may be reclaimed, and why.

    This is the predicate any disk reclaimer must use — including operator-side
    ones outside this repo. "Does the row have children yet" is NOT that
    predicate: it is a lagging signal. A growth master that has just completed
    and has not been fanned has zero children, so a children-based rule reads
    exactly the class of directory the fanner is about to need as disposable.
    On 2026-07-29 and 2026-08-01 that mistake made completed masters unfannable
    forever, because a master with no children can never acquire any.

    "Does it have children" is not the only lagging signal here. Neither
    ``fanout_state`` nor "some child row exists" means the work dir is free:
    ``main._mark_fanout`` records ``FANOUT_STATE_COMPLETE`` the instant the
    variant rows are inserted, before a single variant has rendered, and
    ``pipeline.render_batch_variant_job`` reads the parent work dir for every
    one of them. A reclaimer acting on that mark deletes the inputs out from
    under its own in-flight variants.

    A completed growth root is reclaimable only when the work dir is no longer
    an active input: no PROCESSING variant may hold paths inside it, and either
    a complete master snapshot can rebuild queued work or every variant has
    already completed.
    """

    job_id = str(_row_value(row, "id") or "").strip()
    status = str(_row_value(row, "status") or "")
    parent_job_id = str(_row_value(row, "parent_job_id") or "").strip()
    verdict: dict[str, Any] = {"jobId": job_id, "reclaimable": False, "reason": ""}

    if status in {"QUEUED", "PROCESSING", "PAUSED"}:
        verdict["reason"] = "job is still active"
        return verdict
    if parent_job_id:
        verdict.update({"reclaimable": True, "reason": "row is a variant"})
        return verdict
    if str(_row_value(row, "project_mode") or "growth") != "growth":
        verdict.update({"reclaimable": True, "reason": "not a growth master"})
        return verdict
    if status != "COMPLETED":
        verdict.update({"reclaimable": True, "reason": "growth root did not complete"})
        return verdict

    # A snapshot can restore queued variants before they start, but it cannot
    # protect a PROCESSING variant that already holds paths inside this work
    # dir. Never delete those paths from underneath an active render.
    child_counts = _child_status_counts(job_id)
    if int(child_counts.get("PROCESSING", 0)) > 0:
        verdict["reason"] = "variants are still rendering actively from this work dir"
        return verdict

    # Deferred import: batch_master_snapshot imports this module at load time.
    try:
        from .batch_master_snapshot import batch_master_snapshot_available

        snapshotted = batch_master_snapshot_available(job_id)
    except Exception:
        snapshotted = False
    if snapshotted:
        verdict.update(
            {"reclaimable": True, "reason": "fan-out inputs are snapshotted"}
        )
        return verdict

    if not child_counts:
        verdict["reason"] = "completed growth master has not been fanned yet"
        return verdict
    if sum(child_counts.values()) != int(child_counts.get("COMPLETED", 0)):
        verdict["reason"] = "variants are still rendering from this work dir"
        return verdict
    verdict.update({"reclaimable": True, "reason": "every variant completed"})
    return verdict


def row_is_batch_master_candidate(row: Any) -> bool:
    """Public alias: whether this row's fan-out inputs must be preserved."""

    return _completed_row_should_preserve_batch_master(row)


def preserved_batch_master_paths(
    row: Any,
    work_dir: Path,
    final_path: Path,
) -> tuple[set[Path], set[Path]]:
    """Public alias for the fan-out input set a growth master must keep."""

    return _preserved_batch_master_paths(row, work_dir, final_path)


def safe_job_work_dir(path: Path | None) -> Path | None:
    """Public alias: a work dir path that is safely inside JOBS_DIR."""

    return _safe_job_work_dir(path)


def _is_preserved_path(item: Path, preserve_files: set[Path], preserve_dirs: set[Path]) -> bool:
    try:
        resolved = item.resolve()
    except OSError:
        return False
    if resolved in preserve_files:
        return True
    return any(_inside(resolved, preserved_dir) for preserved_dir in preserve_dirs)


def _cleanup_directory_preserving_final(
    path: Path,
    final_path: Path,
    *,
    preserve_files: set[Path] | None = None,
    preserve_dirs: set[Path] | None = None,
    dry_run: bool,
) -> dict[str, int]:
    result = {"bytesRemoved": 0, "filesRemoved": 0, "dirsRemoved": 0}
    if not path.exists():
        return result
    preserve_files = preserve_files or set()
    preserve_dirs = preserve_dirs or set()

    final_inside_path = _inside(final_path, path)
    if not final_inside_path and not preserve_files and not preserve_dirs:
        result["bytesRemoved"] += _path_size(path)
        result["dirsRemoved"] += 1
        if not dry_run:
            shutil.rmtree(path, ignore_errors=True)
        return result

    for item in sorted(path.rglob("*"), key=lambda p: len(p.parts), reverse=True):
        if item.is_dir():
            continue
        if _is_preserved_path(item, preserve_files, preserve_dirs):
            continue
        result["bytesRemoved"] += _path_size(item)
        result["filesRemoved"] += 1
        if not dry_run:
            try:
                item.unlink(missing_ok=True)
            except OSError:
                pass
    result["dirsRemoved"] += _remove_empty_dirs(path, dry_run=dry_run)
    return result


def _parse_iso(value: str) -> datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    except ValueError:
        return None


def _root_grace_elapsed(row: Any) -> bool:
    grace_sec = _env_int("CODEX_COMPLETED_ROOT_CLEANUP_GRACE_SEC", ROOT_JOB_CLEANUP_GRACE_SEC, 0, 86_400)
    if grace_sec <= 0:
        return True
    completed_at = _parse_iso(str(_row_value(row, "updated_at") or ""))
    if completed_at is None:
        return True
    return (datetime.now(timezone.utc) - completed_at).total_seconds() >= grace_sec


def _child_status_counts(parent_job_id: str) -> dict[str, int]:
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT status, COUNT(*) AS count
            FROM jobs
            WHERE parent_job_id = ?
            GROUP BY status
            """,
            (parent_job_id,),
        ).fetchall()
    return {str(row["status"]): int(row["count"] or 0) for row in rows}


def _completed_parent_ready_for_cache_cleanup(parent_job_id: str) -> bool:
    counts = _child_status_counts(parent_job_id)
    if not counts:
        return False
    return sum(counts.values()) == int(counts.get("COMPLETED", 0))


def parent_fanout_fully_completed(parent_job_id: str) -> bool:
    """Public alias: every variant of this master has finished successfully."""

    return _completed_parent_ready_for_cache_cleanup(parent_job_id)


def _completed_row_can_cleanup(row: Any, *, ignore_root_grace: bool) -> tuple[bool, str]:
    if str(_row_value(row, "status") or "") != "COMPLETED":
        return False, "job is not completed"
    if not str(_row_value(row, "final_path") or "").strip():
        return False, "job has no final_path"
    parent_job_id = str(_row_value(row, "parent_job_id") or "").strip()
    if parent_job_id:
        return True, ""
    job_id = str(_row_value(row, "id") or "").strip()
    child_counts = _child_status_counts(job_id)
    if child_counts:
        if sum(child_counts.values()) != int(child_counts.get("COMPLETED", 0)):
            return False, "child jobs are not all completed"
        return True, ""
    if not ignore_root_grace and not _root_grace_elapsed(row):
        return False, "root job cleanup grace has not elapsed"
    return True, ""


def cleanup_completed_job_cache(
    row: Any,
    *,
    dry_run: bool = False,
    ignore_root_grace: bool = False,
) -> dict[str, Any]:
    job_id = str(_row_value(row, "id") or "").strip()
    ok, reason = _completed_row_can_cleanup(row, ignore_root_grace=ignore_root_grace)
    result: dict[str, Any] = {
        "jobId": job_id,
        "action": "cleanup_completed_cache",
        "ok": ok,
        "skipped": not ok,
        "reason": reason,
        "bytesRemoved": 0,
        "filesRemoved": 0,
        "dirsRemoved": 0,
    }
    if not ok:
        return result

    final_path = Path(str(_row_value(row, "final_path"))).resolve()
    if not final_path.exists() or not final_path.is_file():
        result.update({"ok": False, "skipped": True, "reason": "final_path is missing"})
        return result

    work_dir_value = str(_row_value(row, "work_dir") or "").strip()
    work_dir = _safe_job_work_dir(Path(work_dir_value)) if work_dir_value else None
    cleanup_roots: list[Path] = []
    if work_dir is not None and work_dir.exists():
        cleanup_roots.append(work_dir)
    remote_dir = _safe_remote_job_dir(job_id)
    if _inside(remote_dir, REMOTE_WORKER_UPLOADS_DIR) and remote_dir.exists():
        cleanup_roots.append(remote_dir)

    for cleanup_root in cleanup_roots:
        if not cleanup_root.exists():
            continue
        preserve_files: set[Path] = {final_path}
        preserve_dirs: set[Path] = set()
        if cleanup_root == work_dir:
            publish_qa_report = work_dir / "remix_publish_qa.json"
            if publish_qa_report.is_file() and not publish_qa_report.is_symlink():
                preserve_files.add(publish_qa_report.resolve())
        if cleanup_root == work_dir and _completed_row_should_preserve_batch_master(row):
            master_files, preserve_dirs = _preserved_batch_master_paths(row, work_dir, final_path)
            preserve_files.update(master_files)
        removed = _cleanup_directory_preserving_final(
            cleanup_root,
            final_path,
            preserve_files=preserve_files,
            preserve_dirs=preserve_dirs,
            dry_run=dry_run,
        )
        result["bytesRemoved"] += removed["bytesRemoved"]
        result["filesRemoved"] += removed["filesRemoved"]
        result["dirsRemoved"] += removed["dirsRemoved"]
    return result


def cleanup_expired_failed_job_cache(
    row: Any,
    *,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Remove scratch data for an already-terminal failed attempt.

    The database row and any master snapshot stay intact for diagnosis and
    history. Only paths validated beneath the two worker scratch roots are
    eligible.
    """

    job_id = str(_row_value(row, "id") or "").strip()
    status = str(_row_value(row, "status") or "")
    result: dict[str, Any] = {
        "jobId": job_id,
        "action": "cleanup_expired_failed_cache",
        "ok": status == "FAILED",
        "skipped": status != "FAILED",
        "reason": "" if status == "FAILED" else "job is not failed",
        "bytesRemoved": 0,
        "filesRemoved": 0,
        "dirsRemoved": 0,
    }
    if status != "FAILED":
        return result

    work_dir_value = str(_row_value(row, "work_dir") or "").strip()
    work_dir = _safe_job_work_dir(Path(work_dir_value)) if work_dir_value else None
    cleanup_roots: list[Path] = []
    if work_dir is not None and work_dir.exists():
        cleanup_roots.append(work_dir)
    remote_dir = _safe_remote_job_dir(job_id)
    if _inside(remote_dir, REMOTE_WORKER_UPLOADS_DIR) and remote_dir.exists():
        cleanup_roots.append(remote_dir)

    for cleanup_root in cleanup_roots:
        result["bytesRemoved"] += _path_size(cleanup_root)
        result["dirsRemoved"] += 1
        if not dry_run:
            shutil.rmtree(cleanup_root, ignore_errors=True)
    return result


def cleanup_after_job_completed(
    job_id: str,
    *,
    dry_run: bool = False,
    ignore_root_grace: bool = False,
) -> list[dict[str, Any]]:
    if not _auto_completed_cleanup_enabled():
        return []
    row = get_job_row(job_id)
    if row is None:
        return []
    results = [cleanup_completed_job_cache(row, dry_run=dry_run, ignore_root_grace=ignore_root_grace)]
    parent_job_id = str(_row_value(row, "parent_job_id") or "").strip()
    if parent_job_id and _completed_parent_ready_for_cache_cleanup(parent_job_id):
        parent_row = get_job_row(parent_job_id)
        if parent_row is not None:
            results.append(cleanup_completed_job_cache(parent_row, dry_run=dry_run, ignore_root_grace=True))
    return results


def remove_job_storage(row: Any, *, dry_run: bool = False) -> dict[str, Any]:
    job_id = str(_row_value(row, "id") or "").strip()
    result: dict[str, Any] = {
        "jobId": job_id,
        "action": "remove_job_storage",
        "bytesRemoved": 0,
        "dirsRemoved": 0,
    }
    work_dir_value = str(_row_value(row, "work_dir") or "").strip()
    work_dir = _safe_job_work_dir(Path(work_dir_value)) if work_dir_value else None
    if work_dir is not None and work_dir.exists():
        result["bytesRemoved"] += _path_size(work_dir)
        result["dirsRemoved"] += 1
        if not dry_run:
            shutil.rmtree(work_dir, ignore_errors=True)

    remote_dir = _safe_remote_job_dir(job_id)
    if _inside(remote_dir, REMOTE_WORKER_UPLOADS_DIR) and remote_dir.exists():
        result["bytesRemoved"] += _path_size(remote_dir)
        result["dirsRemoved"] += 1
        if not dry_run:
            shutil.rmtree(remote_dir, ignore_errors=True)

    # The master snapshot exists to outlive the work dir, so it must only be
    # dropped when the job itself is being deleted — never by a cache sweep.
    if job_id:
        try:
            from .batch_master_snapshot import prune_batch_master_snapshot

            result["snapshot"] = prune_batch_master_snapshot(job_id, dry_run=dry_run)
        except Exception as exc:
            result["snapshot"] = {"removed": False, "reason": str(exc)}
    return result


def cleanup_orphan_job_dirs(*, dry_run: bool = False) -> dict[str, Any]:
    with connect() as conn:
        known_ids = {str(row["id"]) for row in conn.execute("SELECT id FROM jobs").fetchall()}

    result: dict[str, Any] = {
        "action": "cleanup_orphan_job_dirs",
        "bytesRemoved": 0,
        "dirsRemoved": 0,
        "jobDirsRemoved": 0,
        "remoteDirsRemoved": 0,
    }
    for root, counter in ((JOBS_DIR, "jobDirsRemoved"), (REMOTE_WORKER_UPLOADS_DIR, "remoteDirsRemoved")):
        if not root.exists():
            continue
        for item in root.iterdir():
            if not item.is_dir() or not item.name.startswith("job_") or item.name in known_ids:
                continue
            result["bytesRemoved"] += _path_size(item)
            result["dirsRemoved"] += 1
            result[counter] += 1
            if not dry_run:
                shutil.rmtree(item, ignore_errors=True)
    return result


def cleanup_completed_job_caches(
    *,
    dry_run: bool = False,
    ignore_root_grace: bool = False,
) -> dict[str, Any]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM jobs WHERE status = 'COMPLETED' ORDER BY rowid ASC").fetchall()

    details = [
        cleanup_completed_job_cache(row, dry_run=dry_run, ignore_root_grace=ignore_root_grace)
        for row in rows
    ]
    cleaned = [
        item
        for item in details
        if item.get("ok")
        and not item.get("skipped")
        and (
            int(item.get("bytesRemoved") or 0) > 0
            or int(item.get("filesRemoved") or 0) > 0
            or int(item.get("dirsRemoved") or 0) > 0
        )
    ]
    return {
        "action": "cleanup_completed_job_caches",
        "checked": len(details),
        "cleaned": len(cleaned),
        "bytesRemoved": sum(int(item.get("bytesRemoved") or 0) for item in cleaned),
        "filesRemoved": sum(int(item.get("filesRemoved") or 0) for item in cleaned),
        "dirsRemoved": sum(int(item.get("dirsRemoved") or 0) for item in cleaned),
        "details": details,
    }


def reclaim_job_workdirs_under_pressure(
    *,
    dry_run: bool = False,
    min_free_percent: float = JOB_CACHE_RECLAIM_MIN_FREE_PERCENT,
    after_rowid: int = 0,
    max_candidates: int = JOB_CACHE_RECLAIM_MAX_CANDIDATES,
    max_details: int = JOB_CACHE_RECLAIM_MAX_DETAILS,
) -> dict[str, Any]:
    """Reclaim terminal job caches without guessing whether inputs are live.

    This is the repository-owned replacement for the operator-side janitor
    that deleted completed growth masters based on lagging child/fanout state.
    Every candidate is checked through ``job_dir_reclaim_verdict`` immediately
    before cleanup. Completed cleanup stays conservative: downloadable finals
    and the complete batch-master input set remain preserved. Failed scratch
    is eligible only after its retention window expires.
    """

    threshold = float(min_free_percent)
    if not 0.0 < threshold < 100.0:
        raise ValueError("min_free_percent must be between 0 and 100")
    cursor = max(0, int(after_rowid))
    candidate_limit = int(max_candidates)
    detail_limit = int(max_details)
    if candidate_limit <= 0:
        raise ValueError("max_candidates must be positive")
    if detail_limit < 0:
        raise ValueError("max_details must be non-negative")

    def disk_snapshot() -> tuple[int, int, float]:
        usage = shutil.disk_usage(JOBS_DIR)
        total = int(usage.total)
        free = int(usage.free)
        percent = (free / total * 100.0) if total > 0 else 0.0
        return total, free, percent

    total_bytes, initial_free_bytes, initial_free_percent = disk_snapshot()
    result: dict[str, Any] = {
        "action": "reclaim_job_workdirs_under_pressure",
        "ok": True,
        "dryRun": bool(dry_run),
        "thresholdFreePercent": threshold,
        "initialFreeBytes": initial_free_bytes,
        "initialFreePercent": round(initial_free_percent, 3),
        "finalFreeBytes": initial_free_bytes,
        "finalFreePercent": round(initial_free_percent, 3),
        "checked": 0,
        "protected": 0,
        "reclaimed": 0,
        "bytesRemoved": 0,
        "stoppedAtThreshold": initial_free_percent >= threshold,
        "afterRowId": cursor,
        "lastRowId": cursor,
        "wrapped": False,
        "maxCandidates": candidate_limit,
        "detailsOmitted": 0,
        "details": [],
    }
    if total_bytes <= 0 or initial_free_percent >= threshold:
        return result

    failed_retention_days = _env_int(
        "CODEX_FAILED_JOB_CACHE_RETENTION_DAYS",
        FAILED_JOB_CACHE_RETENTION_DAYS,
        1,
        365,
    )
    failed_cutoff = (
        datetime.now(timezone.utc) - timedelta(days=failed_retention_days)
    ).replace(microsecond=0).isoformat().replace("+00:00", "Z")

    def candidate_rows(start_after: int) -> list[Any]:
        with connect() as conn:
            return conn.execute(
                """
                SELECT rowid AS _reclaim_rowid, *
                  FROM jobs
                 WHERE (status = 'COMPLETED'
                        OR (status = 'FAILED' AND updated_at < ?))
                   AND rowid > ?
                 ORDER BY rowid ASC
                 LIMIT ?
                """,
                (failed_cutoff, start_after, candidate_limit),
            ).fetchall()

    rows = candidate_rows(cursor)
    if not rows and cursor > 0:
        result["wrapped"] = True
        rows = candidate_rows(0)

    for row in rows:
        if not dry_run:
            _, current_free_bytes, current_free_percent = disk_snapshot()
            if current_free_percent >= threshold:
                result["stoppedAtThreshold"] = True
                result["finalFreeBytes"] = current_free_bytes
                result["finalFreePercent"] = round(current_free_percent, 3)
                break

        result["checked"] += 1
        result["lastRowId"] = int(_row_value(row, "_reclaim_rowid", cursor) or cursor)
        verdict = job_dir_reclaim_verdict(row)
        if not bool(verdict.get("reclaimable")):
            result["protected"] += 1
            if len(result["details"]) < detail_limit:
                result["details"].append(
                    {
                        "jobId": str(verdict.get("jobId") or ""),
                        "reclaimed": False,
                        "reason": str(verdict.get("reason") or "protected"),
                    }
                )
            else:
                result["detailsOmitted"] += 1
            continue

        if str(_row_value(row, "status") or "") == "FAILED":
            cleanup = cleanup_expired_failed_job_cache(row, dry_run=dry_run)
        else:
            cleanup = cleanup_completed_job_cache(
                row,
                dry_run=dry_run,
                ignore_root_grace=True,
            )
        removed = int(cleanup.get("bytesRemoved") or 0)
        reclaimed = bool(cleanup.get("ok")) and not bool(cleanup.get("skipped"))
        if reclaimed:
            result["reclaimed"] += 1
            result["bytesRemoved"] += removed
        if len(result["details"]) < detail_limit:
            result["details"].append(
                {
                    "jobId": str(verdict.get("jobId") or ""),
                    "reclaimed": reclaimed,
                    "reason": str(cleanup.get("reason") or verdict.get("reason") or ""),
                    "bytesRemoved": removed,
                }
            )
        else:
            result["detailsOmitted"] += 1

    _, final_free_bytes, final_free_percent = disk_snapshot()
    result["finalFreeBytes"] = final_free_bytes
    result["finalFreePercent"] = round(final_free_percent, 3)
    if final_free_percent >= threshold:
        result["stoppedAtThreshold"] = True
    return result


def cleanup_runtime_storage(
    *,
    dry_run: bool = False,
    clean_completed: bool = True,
    clean_orphans: bool = True,
    ignore_root_grace: bool = False,
) -> dict[str, Any]:
    sections: list[dict[str, Any]] = []
    if clean_completed:
        sections.append(cleanup_completed_job_caches(dry_run=dry_run, ignore_root_grace=ignore_root_grace))
    if clean_orphans:
        sections.append(cleanup_orphan_job_dirs(dry_run=dry_run))
        # Master snapshots hard-link the artifacts they protect, so a work dir
        # deleted while its snapshot survives frees close to nothing. Sweeping
        # them is part of reclaiming, not an afterthought.
        try:
            from .batch_master_snapshot import sweep_batch_master_snapshots

            sections.append(sweep_batch_master_snapshots(dry_run=dry_run))
        except Exception as exc:
            sections.append(
                {
                    "action": "sweep_batch_master_snapshots",
                    "ok": False,
                    "reason": str(exc),
                    "bytesRemoved": 0,
                }
            )
    return {
        "ok": True,
        "dryRun": dry_run,
        "bytesRemoved": sum(int(item.get("bytesRemoved") or 0) for item in sections),
        "sections": sections,
    }
