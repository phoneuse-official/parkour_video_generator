"""Durable fan-out inputs for growth masters.

A growth master that has just completed and has not been fanned yet has zero
children, so every "does it have children" predicate — the worker's own, and
any operator-side janitor's — reads it as disposable. On 2026-07-29 and again
on 2026-08-01 that window was lost to a disk reclaimer: two masters completed,
their work dirs were removed within ~90 seconds, and the fan-out could never
run. The masters became unfannable forever, because a master with no children
can never acquire any.

The fix is not another predicate. It is to stop letting the work dir be the
only copy. At completion every growth master's fan-out inputs are hard-linked
into a snapshot outside the jobs tree. Hard links cost no extra bytes and share
the inode, so the reclaimer may delete the work dir at any moment: the blocks
survive under the snapshot and the work dir can be rebuilt on demand.
"""

from __future__ import annotations

import json
import hashlib
import os
import shutil
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import JOBS_DIR, RUNTIME_DIR
from .db import connect, get_job_row
from .storage_cleanup import (
    preserved_batch_master_paths,
    row_is_batch_master_candidate,
    safe_job_work_dir,
)


BATCH_MASTER_SNAPSHOT_DIR = RUNTIME_DIR / "batch_masters"
SNAPSHOT_FILES_DIRNAME = "files"
SNAPSHOT_MANIFEST_NAME = "manifest.json"
SNAPSHOT_VERSION = 2

# A snapshot hard-links every preserved artifact — the v1..v7 case renders, the
# hard-ad source, subtitle_frames. Those inodes stay referenced after the work
# dir is deleted, so an unreleased snapshot makes `rm -rf` on a master free
# close to zero bytes. On a host with an 82% disk gate that turns a pressure
# event into a loop that can never clear, so every snapshot needs a path to
# release.
TERMINAL_CHILD_STATUSES = frozenset({"COMPLETED", "FAILED", "CANCELLED", "CANCELED"})
# Kept after the last variant reaches a terminal state, so a retry or a second
# fan wave within the window can still rebuild the work dir.
SNAPSHOT_FANOUT_GRACE_SEC = 6 * 3600
# Kept for a master that was never fanned at all. This is the window in which
# the fan-out must happen; past it the master is treated as abandoned.
SNAPSHOT_UNFANNED_TTL_SEC = 7 * 86_400


def _row_value(row: Any, key: str, default: Any = None) -> Any:
    try:
        if key in row.keys():
            return row[key]
    except Exception:
        pass
    if isinstance(row, dict):
        return row.get(key, default)
    return default


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        return default
    return min(maximum, max(minimum, value))


def _parse_iso(value: object) -> datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _age_sec(value: object) -> float | None:
    parsed = _parse_iso(value)
    if parsed is None:
        return None
    return (datetime.now(timezone.utc) - parsed).total_seconds()


def _child_rows(job_id: str) -> list[tuple[str, str]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT status, updated_at FROM jobs WHERE parent_job_id = ?",
            (job_id,),
        ).fetchall()
    return [(str(row["status"] or ""), str(row["updated_at"] or "")) for row in rows]


def snapshot_dir_for(job_id: str) -> Path:
    """Snapshot root for a job, constrained to the snapshot tree."""

    identifier = str(job_id or "").strip()
    if not identifier or "/" in identifier or identifier in {".", ".."}:
        raise ValueError(f"Unsafe job id for snapshot: {job_id!r}")
    return BATCH_MASTER_SNAPSHOT_DIR / identifier


def _manifest_path(job_id: str) -> Path:
    return snapshot_dir_for(job_id) / SNAPSHOT_MANIFEST_NAME


def read_snapshot_manifest(job_id: str) -> dict[str, Any] | None:
    try:
        path = _manifest_path(job_id)
    except ValueError:
        return None
    if not path.is_file():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return payload if isinstance(payload, dict) else None


def batch_master_snapshot_available(job_id: str) -> bool:
    """Whether a usable snapshot exists for this master."""

    manifest = read_snapshot_manifest(job_id)
    if not manifest:
        return False
    try:
        version = int(manifest.get("version") or 0)
    except (TypeError, ValueError):
        return False
    if version != SNAPSHOT_VERSION:
        return False
    files_root = snapshot_dir_for(job_id) / SNAPSHOT_FILES_DIRNAME
    entries = [item for item in list(manifest.get("files") or []) if isinstance(item, dict)]
    if not entries:
        return False
    return all(_file_matches_entry(files_root, entry) for entry in entries)


def batch_master_snapshot_work_dir(job_id: str) -> Path | None:
    """Return the stable work-dir mirror held outside the jobs tree.

    A variant must not keep reading the live parent directory after it starts:
    an operator-side janitor can prune individual media files while leaving the
    directory itself in place. The snapshot ``files`` tree mirrors the parent
    layout and is retained while children run, so it is the variant's durable
    input lease.
    """

    manifest = read_snapshot_manifest(job_id)
    if not manifest:
        return None
    try:
        version = int(manifest.get("version") or 0)
    except (TypeError, ValueError):
        return None
    entries = [item for item in list(manifest.get("files") or []) if isinstance(item, dict)]
    if version != SNAPSHOT_VERSION or not entries:
        return None
    files_root = snapshot_dir_for(job_id) / SNAPSHOT_FILES_DIRNAME
    # The snapshot was hash-verified before its atomic publish and is outside
    # every jobs-tree reclaimer. Per-variant full SHA verification of several
    # case renders would multiply I/O by the fan-out size; existence + recorded
    # size is enough to acquire the immutable lease here.
    for entry in entries:
        relative = _safe_relative_path(entry.get("path"))
        try:
            expected_size = int(entry.get("size"))
        except (TypeError, ValueError):
            return None
        if relative is None or expected_size < 0:
            return None
        candidate = files_root / relative
        try:
            if not candidate.is_file() or candidate.stat().st_size != expected_size:
                return None
        except OSError:
            return None
    return files_root


def _safe_relative_path(value: object) -> Path | None:
    relative = Path(str(value or "").strip())
    if not str(relative) or relative.is_absolute() or ".." in relative.parts:
        return None
    return relative


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _manifest_entry(relative: str, path: Path) -> dict[str, object]:
    stat = path.stat()
    return {
        "path": relative,
        "size": int(stat.st_size),
        "sha256": _sha256(path),
    }


def _file_matches_entry(files_root: Path, entry: dict[str, object]) -> bool:
    relative = _safe_relative_path(entry.get("path"))
    expected_hash = str(entry.get("sha256") or "").strip().casefold()
    try:
        expected_size = int(entry.get("size"))
    except (TypeError, ValueError):
        return False
    if relative is None or len(expected_hash) != 64 or expected_size < 0:
        return False
    path = files_root / relative
    try:
        return (
            path.is_file()
            and path.stat().st_size == expected_size
            and _sha256(path) == expected_hash
        )
    except OSError:
        return False


def _link_or_copy(src: Path, dst: Path) -> str:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        return "present"
    try:
        os.link(src, dst)
        return "linked"
    except OSError:
        try:
            shutil.copy2(src, dst)
        except OSError:
            return "failed"
        return "copied"


def snapshot_batch_master(row: Any, *, force: bool = False) -> dict[str, Any]:
    """Hard-link a completed growth master's fan-out inputs out of the jobs tree.

    Called on the completion path. Never raises: a snapshot failure must not
    fail an otherwise finished render — it only costs the master its ability to
    survive a reclaim, which is what the poller backstop is for.
    """

    job_id = str(_row_value(row, "id") or "").strip()
    result: dict[str, Any] = {
        "jobId": job_id,
        "action": "snapshot_batch_master",
        "ok": False,
        "skipped": True,
        "reason": "",
        "linked": 0,
        "copied": 0,
        "present": 0,
        "failed": 0,
    }
    if not job_id:
        result["reason"] = "job has no id"
        return result
    if not force and not row_is_batch_master_candidate(row):
        result["reason"] = "row is not a completed growth master"
        return result

    work_dir_value = str(_row_value(row, "work_dir") or "").strip()
    work_dir = safe_job_work_dir(Path(work_dir_value)) if work_dir_value else None
    if work_dir is None or not work_dir.is_dir():
        result["reason"] = "work dir is missing"
        return result

    final_path_value = str(_row_value(row, "final_path") or "").strip()
    final_path = Path(final_path_value).resolve() if final_path_value else work_dir

    try:
        preserve_files, preserve_dirs = preserved_batch_master_paths(row, work_dir, final_path)
    except OSError as exc:
        result["reason"] = f"could not enumerate master artifacts: {exc}"
        return result

    sources: set[Path] = set()
    for candidate in preserve_files:
        if candidate.is_file():
            sources.add(candidate)
    for directory in preserve_dirs:
        if not directory.is_dir():
            continue
        for item in directory.rglob("*"):
            if item.is_file():
                sources.add(item.resolve())

    relative_sources: list[tuple[str, Path]] = []
    for source in sorted(sources):
        try:
            relative = source.relative_to(work_dir)
        except ValueError:
            # Lives outside the work dir, so the jobs-tree reclaimer cannot
            # take it and it needs no snapshot.
            continue
        relative_sources.append((relative.as_posix(), source))

    if not relative_sources:
        result["reason"] = "no fan-out inputs found in work dir"
        return result

    try:
        root = snapshot_dir_for(job_id)
    except ValueError as exc:
        result["reason"] = str(exc)
        return result

    try:
        root.parent.mkdir(parents=True, exist_ok=True)
        staging = Path(
            tempfile.mkdtemp(prefix=f".{job_id}.snapshot-", dir=str(root.parent))
        )
    except OSError as exc:
        result["reason"] = f"could not create snapshot staging directory: {exc}"
        return result
    files_root = staging / SNAPSHOT_FILES_DIRNAME
    stored: list[dict[str, object]] = []
    try:
        for relative, source in relative_sources:
            outcome = _link_or_copy(source, files_root / relative)
            if outcome == "failed":
                result["failed"] += 1
                continue
            result[outcome if outcome in {"linked", "copied", "present"} else "linked"] += 1
            stored.append(_manifest_entry(relative, files_root / relative))

        # A partial snapshot is worse than no snapshot: the reclaimer would
        # delete the only complete copy after seeing it as "available".
        if result["failed"] or len(stored) != len(relative_sources):
            result["reason"] = (
                f"snapshot incomplete: stored {len(stored)} of "
                f"{len(relative_sources)} required file(s)"
            )
            return result

        manifest = {
            "version": SNAPSHOT_VERSION,
            "jobId": job_id,
            "workDir": str(work_dir),
            "originalPath": str(_row_value(row, "original_path") or ""),
            "finalPath": final_path_value,
            "createdAt": _now_iso(),
            "files": stored,
        }
        (staging / SNAPSHOT_MANIFEST_NAME).write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        if not all(_file_matches_entry(files_root, entry) for entry in stored):
            result["reason"] = "snapshot verification failed before publish"
            return result

        backup = root.with_name(f".{root.name}.replaced-{uuid.uuid4().hex}")
        if root.exists():
            os.replace(root, backup)
        try:
            os.replace(staging, root)
        except OSError:
            if backup.exists() and not root.exists():
                os.replace(backup, root)
            raise
        shutil.rmtree(backup, ignore_errors=True)
    except OSError as exc:
        result["reason"] = f"could not publish complete snapshot: {exc}"
        return result
    finally:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)

    result.update({"ok": True, "skipped": False, "files": len(stored), "reason": ""})
    return result


def restore_batch_master_work_dir(row: Any) -> Path | None:
    """Rebuild a master's work dir from its snapshot.

    Returns the work dir when every manifest entry is usable afterwards,
    otherwise ``None``. Existing directories are verified and repaired too;
    their presence alone does not prove that a reclaimer left every input.
    """

    job_id = str(_row_value(row, "id") or "").strip()
    if not job_id:
        return None
    work_dir_value = str(_row_value(row, "work_dir") or "").strip()
    work_dir = safe_job_work_dir(Path(work_dir_value)) if work_dir_value else None

    manifest = read_snapshot_manifest(job_id)
    if not manifest:
        return None

    target = work_dir
    if target is None:
        manifest_work_dir = str(manifest.get("workDir") or "").strip()
        target = (
            safe_job_work_dir(Path(manifest_work_dir))
            if manifest_work_dir
            else None
        )
    if target is None:
        target = (JOBS_DIR / job_id).resolve()
    if safe_job_work_dir(target) is None:
        return None

    if not batch_master_snapshot_available(job_id):
        return None
    files_root = snapshot_dir_for(job_id) / SNAPSHOT_FILES_DIRNAME
    entries = [item for item in list(manifest.get("files") or []) if isinstance(item, dict)]
    target.mkdir(parents=True, exist_ok=True)
    for entry in entries:
        relative = _safe_relative_path(entry.get("path"))
        if relative is None:
            return None
        source = files_root / relative
        destination = target / relative
        try:
            destination.resolve().relative_to(target)
        except ValueError:
            return None
        if _file_matches_entry(target, entry):
            continue
        try:
            destination.unlink(missing_ok=True)
        except OSError:
            return None
        if _link_or_copy(source, destination) == "failed":
            return None

    if not all(_file_matches_entry(target, entry) for entry in entries):
        return None
    return target


def snapshot_release_verdict(job_id: str) -> dict[str, Any]:
    """Whether a master's snapshot may be dropped, and why.

    Before 2026-08-01 the only release paths were job deletion and "every
    variant COMPLETED". Both miss the common cases: a master that is never
    fanned (the default — ``BATCH_AUTO_FANOUT_COUNT`` is 0) kept its snapshot
    forever, and a single FAILED or CANCELLED variant pinned it forever. Since
    the snapshot holds the master's blocks alive, that made reclaiming exactly
    the class of job the janitor was armed against free almost nothing.
    """

    identifier = str(job_id or "").strip()
    verdict: dict[str, Any] = {
        "jobId": identifier,
        "release": False,
        "reason": "",
    }
    try:
        root = snapshot_dir_for(identifier)
    except ValueError as exc:
        verdict["reason"] = str(exc)
        return verdict
    if not root.exists():
        verdict["reason"] = "no snapshot"
        return verdict

    row = get_job_row(identifier)
    if row is None:
        verdict.update({"release": True, "reason": "job row is gone"})
        return verdict
    status = str(_row_value(row, "status") or "")
    if status in {"QUEUED", "PROCESSING", "PAUSED"}:
        verdict["reason"] = "master is still active"
        return verdict

    children = _child_rows(identifier)
    if children:
        if any(status not in TERMINAL_CHILD_STATUSES for status, _ in children):
            verdict["reason"] = "variants are still running"
            return verdict
        grace = _env_int(
            "CODEX_BATCH_MASTER_SNAPSHOT_GRACE_SEC",
            SNAPSHOT_FANOUT_GRACE_SEC,
            0,
            30 * 86_400,
        )
        ages = [age for age in (_age_sec(updated) for _, updated in children) if age is not None]
        newest = min(ages) if ages else None
        if grace > 0 and newest is not None and newest < grace:
            verdict["reason"] = "fan-out grace has not elapsed"
            return verdict
        verdict.update(
            {"release": True, "reason": "every variant reached a terminal state"}
        )
        return verdict

    manifest = read_snapshot_manifest(identifier)
    ttl = _env_int(
        "CODEX_BATCH_MASTER_SNAPSHOT_TTL_SEC",
        SNAPSHOT_UNFANNED_TTL_SEC,
        0,
        365 * 86_400,
    )
    age = _age_sec((manifest or {}).get("createdAt"))
    if ttl <= 0:
        verdict["reason"] = "unfanned master is retained indefinitely"
        return verdict
    if age is not None and age < ttl:
        verdict["reason"] = "master has not been fanned yet"
        return verdict
    verdict.update(
        {"release": True, "reason": "unfanned master exceeded the snapshot TTL"}
    )
    return verdict


def sweep_batch_master_snapshots(*, dry_run: bool = False) -> dict[str, Any]:
    """Drop every snapshot that can no longer be needed.

    Nothing else collects this tree: ``cleanup_runtime_storage`` covers
    completed caches and orphan *job* dirs only, and the operator-side reclaim
    scripts do not know it exists. Orphan snapshots whose job row is gone would
    otherwise survive forever.
    """

    result: dict[str, Any] = {
        "action": "sweep_batch_master_snapshots",
        "checked": 0,
        "released": 0,
        "bytesRemoved": 0,
        "details": [],
    }
    root = BATCH_MASTER_SNAPSHOT_DIR
    if not root.is_dir():
        return result
    for item in sorted(root.iterdir()):
        if not item.is_dir():
            continue
        result["checked"] += 1
        try:
            verdict = snapshot_release_verdict(item.name)
        except Exception as exc:
            result["details"].append({"jobId": item.name, "release": False, "reason": str(exc)})
            continue
        if not verdict.get("release"):
            result["details"].append(verdict)
            continue
        size = 0
        for entry in item.rglob("*"):
            if not entry.is_file() and not entry.is_symlink():
                continue
            try:
                size += entry.stat().st_size
            except OSError:
                continue
        pruned = prune_batch_master_snapshot(item.name, dry_run=dry_run)
        result["released"] += 1
        result["bytesRemoved"] += size
        result["details"].append({**verdict, **pruned, "bytesRemoved": size})
    return result


def prune_batch_master_snapshot(job_id: str, *, dry_run: bool = False) -> dict[str, Any]:
    """Drop a master's snapshot once it can no longer be needed."""

    result: dict[str, Any] = {
        "jobId": str(job_id or ""),
        "action": "prune_batch_master_snapshot",
        "removed": False,
    }
    try:
        root = snapshot_dir_for(job_id)
    except ValueError:
        return result
    if not root.exists():
        return result
    result["removed"] = True
    if not dry_run:
        shutil.rmtree(root, ignore_errors=True)
    return result


__all__ = [
    "BATCH_MASTER_SNAPSHOT_DIR",
    "batch_master_snapshot_available",
    "batch_master_snapshot_work_dir",
    "prune_batch_master_snapshot",
    "read_snapshot_manifest",
    "restore_batch_master_work_dir",
    "snapshot_batch_master",
    "snapshot_dir_for",
    "snapshot_release_verdict",
    "sweep_batch_master_snapshots",
]
