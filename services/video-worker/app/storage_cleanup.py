from __future__ import annotations

import os
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import JOBS_DIR, RUNTIME_DIR
from .db import connect, get_job_row


REMOTE_WORKER_UPLOADS_DIR = RUNTIME_DIR / "remote_worker_uploads"
ROOT_JOB_CLEANUP_GRACE_SEC = 600
PRESERVED_COMPLETED_METADATA_SUFFIXES = (
    "_variant_uniqueness_report.json",
    "_baidu_netdisk_upload.json",
    "_baidu_netdisk_sync.json",
)
PRESERVED_BATCH_MASTER_NAMES = (
    "subtitle_track.json",
    "subtitle_track.creator_source.json",
    "subtitle_track.creator_sanitized.json",
    "creator_contamination_manifest.json",
    "creator_contamination_commit.json",
    "speaker_track.json",
    "speaker_track.confirmed.json",
)
PRESERVED_BATCH_MASTER_SUFFIXES = (
    "_source_with_hard_ad.mp4",
    "_v1_precise_report.json",
    "_negative_profile.json",
    "_full_video_plan.json",
)
PRESERVED_BATCH_MASTER_GLOBS = (
    "*_full_video_case_v*.mp4",
    "*_full_video_plan_v*.json",
    "*.plan.json",
)
PRESERVED_BATCH_MASTER_DIRS = ("subtitle_frames",)
AUTO_COMPLETED_CLEANUP_ENV = "CODEX_AUTO_CLEAN_COMPLETED_CACHE"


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
        if cleanup_root == work_dir and _completed_row_should_preserve_batch_master(row):
            preserve_files, preserve_dirs = _preserved_batch_master_paths(row, work_dir, final_path)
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
    return {
        "ok": True,
        "dryRun": dry_run,
        "bytesRemoved": sum(int(item.get("bytesRemoved") or 0) for item in sections),
        "sections": sections,
    }
