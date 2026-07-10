#!/usr/bin/env python3
"""Restore a verified ``backup_sqlite.py`` snapshot while database writers are stopped.

This helper deliberately does not stop services itself.  Its caller must stop every
writer before invoking :func:`restore_snapshot` and keep them stopped until it
returns.  The restore is staged on the same filesystem as each destination.  If
any replacement or post-restore verification fails, the original database files,
SQLite sidecars, and marker contents are restored on a best-effort basis.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import sys
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable, Literal
from urllib.parse import quote


SOURCE_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
SIDECAR_SUFFIXES = ("-wal", "-shm")
MarkerState = Literal["present", "absent"]
ReplaceFile = Callable[[Path, Path], object]


@dataclass(frozen=True)
class Target:
    name: str
    path: Path


@dataclass(frozen=True)
class SnapshotDatabase:
    name: str
    path: Path
    size_bytes: int
    sha256: str
    user_version: int
    table_count: int


@dataclass
class _SavedPath:
    path: Path
    existed: bool
    backup: Path | None
    size_bytes: int | None
    sha256: str | None
    uid: int | None = None
    gid: int | None = None
    mode: int | None = None


@dataclass
class _PreparedTarget:
    target: Target
    snapshot: SnapshotDatabase
    staged: Path
    original: _SavedPath
    sidecars: list[_SavedPath]


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _sqlite_uri(path: Path) -> str:
    return f"file:{quote(str(path), safe='/')}?mode=ro"


def _integrity(path: Path) -> tuple[list[str], int, int]:
    with sqlite3.connect(_sqlite_uri(path), uri=True, timeout=30.0) as connection:
        connection.execute("PRAGMA query_only=ON")
        connection.execute("PRAGMA busy_timeout=30000")
        rows = [str(row[0]) for row in connection.execute("PRAGMA integrity_check").fetchall()]
        user_version = int(connection.execute("PRAGMA user_version").fetchone()[0])
        table_count = int(
            connection.execute(
                "SELECT COUNT(*) FROM sqlite_master "
                "WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            ).fetchone()[0]
        )
    return rows, user_version, table_count


def _require_plain_file(path: Path, description: str) -> None:
    if path.is_symlink() or not path.is_file():
        raise RuntimeError(f"{description} must be an existing regular file: {path}")


def _resolve_destination_leaf(path: Path, description: str) -> Path:
    """Resolve the parent directory without following the destination leaf."""

    expanded = path.expanduser()
    if not expanded.is_absolute():
        raise ValueError(f"{description} must be absolute: {expanded}")
    if expanded.is_symlink():
        raise RuntimeError(f"{description} must not be a symlink: {expanded}")
    try:
        parent = expanded.parent.resolve(strict=True)
    except FileNotFoundError as error:
        raise RuntimeError(f"{description} parent directory is missing: {expanded.parent}") from error
    resolved = parent / expanded.name
    if resolved.is_symlink():
        raise RuntimeError(f"{description} must not be a symlink: {resolved}")
    return resolved


def _manifest_int(row: dict[str, object], key: str, *, minimum: int = 0) -> int:
    value = row.get(key)
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise RuntimeError(f"Invalid backup manifest {key}: {value!r}")
    return value


def verify_snapshot(snapshot: Path) -> tuple[dict[str, object], dict[str, SnapshotDatabase]]:
    """Validate a complete format-1 snapshot without changing any destination."""

    snapshot_path = snapshot.expanduser().resolve(strict=True)
    if not snapshot_path.is_dir():
        raise RuntimeError(f"Backup snapshot is not a directory: {snapshot_path}")
    manifest_path = snapshot_path / "manifest.json"
    _require_plain_file(manifest_path, "Backup manifest")
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RuntimeError(f"Unable to read backup manifest: {manifest_path}: {error}") from error
    if not isinstance(manifest, dict):
        raise RuntimeError(f"Backup manifest must be an object: {manifest_path}")
    if manifest.get("formatVersion") != 1:
        raise RuntimeError(
            f"Unsupported backup formatVersion: {manifest.get('formatVersion')!r}; expected 1"
        )
    snapshot_id = manifest.get("snapshotId")
    if not isinstance(snapshot_id, str) or not snapshot_id:
        raise RuntimeError(f"Invalid backup snapshotId: {snapshot_id!r}")
    if manifest.get("complete") is not True or manifest.get("missing") != []:
        raise RuntimeError("Refusing to restore an incomplete SQLite snapshot")
    rows = manifest.get("databases")
    if not isinstance(rows, list) or not rows:
        raise RuntimeError(f"Backup manifest has no databases: {manifest_path}")

    databases: dict[str, SnapshotDatabase] = {}
    files_seen: set[str] = set()
    for raw_row in rows:
        if not isinstance(raw_row, dict):
            raise RuntimeError(f"Invalid backup manifest row: {raw_row!r}")
        row: dict[str, object] = raw_row
        name = row.get("name")
        filename = row.get("file")
        checksum = row.get("sha256")
        if not isinstance(name, str) or not SOURCE_NAME_RE.fullmatch(name):
            raise RuntimeError(f"Invalid backup database name: {name!r}")
        if name in databases:
            raise RuntimeError(f"Duplicate backup database name: {name}")
        if (
            not isinstance(filename, str)
            or not filename
            or Path(filename).name != filename
            or filename in {".", ".."}
        ):
            raise RuntimeError(f"Invalid backup database filename: {filename!r}")
        if filename in files_seen:
            raise RuntimeError(f"Duplicate backup database filename: {filename}")
        if not isinstance(checksum, str) or not SHA256_RE.fullmatch(checksum):
            raise RuntimeError(f"Invalid backup sha256 for {name}: {checksum!r}")
        if row.get("integrity") != ["ok"]:
            raise RuntimeError(f"Manifest integrity is not ok for {name}: {row.get('integrity')!r}")

        size_bytes = _manifest_int(row, "sizeBytes", minimum=1)
        user_version = _manifest_int(row, "userVersion")
        table_count = _manifest_int(row, "tableCount")
        database_path = snapshot_path / filename
        _require_plain_file(database_path, f"Backup database {name}")
        if database_path.stat().st_size != size_bytes:
            raise RuntimeError(f"Backup size mismatch for {name}: {database_path}")
        if _sha256(database_path) != checksum:
            raise RuntimeError(f"Backup checksum mismatch for {name}: {database_path}")
        try:
            integrity, actual_user_version, actual_table_count = _integrity(database_path)
        except sqlite3.Error as error:
            raise RuntimeError(f"Unable to verify backup database {name}: {error}") from error
        if integrity != ["ok"]:
            raise RuntimeError(f"Backup integrity failed for {name}: {integrity}")
        if actual_user_version != user_version:
            raise RuntimeError(f"Backup user_version mismatch for {name}")
        if actual_table_count != table_count:
            raise RuntimeError(f"Backup table count mismatch for {name}")

        databases[name] = SnapshotDatabase(
            name=name,
            path=database_path,
            size_bytes=size_bytes,
            sha256=checksum,
            user_version=user_version,
            table_count=table_count,
        )
        files_seen.add(filename)
    return manifest, databases


def _parse_targets(values: list[str]) -> list[Target]:
    targets: list[Target] = []
    names: set[str] = set()
    paths: set[Path] = set()
    for value in values:
        name, separator, raw_path = value.partition("=")
        if not separator or not SOURCE_NAME_RE.fullmatch(name):
            raise ValueError(f"Invalid --target {value!r}; expected safe-name=/absolute/path.sqlite")
        path = Path(raw_path)
        resolved = _resolve_destination_leaf(path, "SQLite target")
        if name in names:
            raise ValueError(f"Duplicate SQLite target name: {name}")
        if resolved in paths:
            raise ValueError(f"Duplicate SQLite target path: {resolved}")
        names.add(name)
        paths.add(resolved)
        targets.append(Target(name, resolved))
    if not targets:
        raise ValueError("At least one --target is required")
    return targets


def _temporary_path(parent: Path, basename: str, transaction_id: str, purpose: str) -> Path:
    descriptor, raw_path = tempfile.mkstemp(
        prefix=f".{basename}.restore-{transaction_id}-{purpose}-",
        dir=parent,
    )
    os.close(descriptor)
    return Path(raw_path)


def _copy_and_sync(source: Path, destination: Path) -> None:
    shutil.copy2(source, destination, follow_symlinks=False)
    with destination.open("rb") as handle:
        os.fsync(handle.fileno())


def _sync_directory(path: Path) -> None:
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _save_path(path: Path, transaction_id: str, purpose: str) -> _SavedPath:
    if path.is_symlink():
        raise RuntimeError(f"Refusing to restore over a symlink: {path}")
    existed = path.exists()
    if not existed:
        return _SavedPath(path, False, None, None, None)
    _require_plain_file(path, "Restore destination")
    original_stat = os.stat(path, follow_symlinks=False)
    backup = _temporary_path(path.parent, path.name, transaction_id, purpose)
    _copy_and_sync(path, backup)
    os.chmod(backup, 0o600)
    return _SavedPath(
        path,
        True,
        backup,
        original_stat.st_size,
        _sha256(path),
        original_stat.st_uid,
        original_stat.st_gid,
        stat.S_IMODE(original_stat.st_mode),
    )


def _apply_saved_metadata(path: Path, saved: _SavedPath) -> None:
    if not saved.existed or saved.uid is None or saved.gid is None or saved.mode is None:
        raise RuntimeError(f"Missing original ownership metadata for {saved.path}")
    current = os.stat(path, follow_symlinks=False)
    if current.st_uid != saved.uid or current.st_gid != saved.gid:
        os.chown(path, saved.uid, saved.gid)
    # chown can clear set-id bits, so mode must be applied afterwards.
    os.chmod(path, saved.mode)
    with path.open("rb") as handle:
        os.fsync(handle.fileno())


def _verify_saved_path(saved: _SavedPath) -> None:
    if saved.existed:
        if saved.path.is_symlink() or not saved.path.is_file():
            raise RuntimeError(f"Rollback did not restore file: {saved.path}")
        if saved.path.stat().st_size != saved.size_bytes or _sha256(saved.path) != saved.sha256:
            raise RuntimeError(f"Rollback content mismatch: {saved.path}")
        restored_stat = os.stat(saved.path, follow_symlinks=False)
        if (
            restored_stat.st_uid != saved.uid
            or restored_stat.st_gid != saved.gid
            or stat.S_IMODE(restored_stat.st_mode) != saved.mode
        ):
            raise RuntimeError(f"Rollback ownership or mode mismatch: {saved.path}")
    elif saved.path.exists() or saved.path.is_symlink():
        raise RuntimeError(f"Rollback did not restore absence: {saved.path}")


def _restore_saved_path(
    saved: _SavedPath,
    *,
    transaction_id: str,
    replace_file: ReplaceFile,
) -> None:
    if saved.existed:
        if saved.backup is None:
            raise RuntimeError(f"Missing rollback backup for {saved.path}")
        rollback_stage = _temporary_path(
            saved.path.parent, saved.path.name, transaction_id, "rollback"
        )
        try:
            _copy_and_sync(saved.backup, rollback_stage)
            _apply_saved_metadata(rollback_stage, saved)
            replace_file(rollback_stage, saved.path)
        finally:
            rollback_stage.unlink(missing_ok=True)
    else:
        saved.path.unlink(missing_ok=True)


def _verify_restored_database(path: Path, expected: SnapshotDatabase) -> None:
    _require_plain_file(path, f"Restored database {expected.name}")
    if path.stat().st_size != expected.size_bytes or _sha256(path) != expected.sha256:
        raise RuntimeError(f"Restored database checksum mismatch: {expected.name}")
    try:
        integrity, user_version, table_count = _integrity(path)
    except sqlite3.Error as error:
        raise RuntimeError(f"Unable to verify restored database {expected.name}: {error}") from error
    if integrity != ["ok"]:
        raise RuntimeError(f"Restored database integrity failed: {expected.name}: {integrity}")
    if user_version != expected.user_version:
        raise RuntimeError(f"Restored database user_version mismatch: {expected.name}")
    if table_count != expected.table_count:
        raise RuntimeError(f"Restored database table count mismatch: {expected.name}")


def restore_snapshot(
    *,
    snapshot: Path,
    targets: Iterable[Target],
    marker_path: Path,
    marker_state: MarkerState,
    replace_file: ReplaceFile = os.replace,
) -> dict[str, object]:
    """Restore all named databases, rolling every destination back on failure.

    ``replace_file`` is injectable so tests can exercise failures immediately
    after a real ``os.replace``.  Production callers should use the default.
    """

    if marker_state not in ("present", "absent"):
        raise ValueError(f"Invalid marker state: {marker_state!r}")
    marker = _resolve_destination_leaf(marker_path, "Marker path")

    manifest, snapshot_databases = verify_snapshot(snapshot)
    target_list = list(targets)
    if not target_list:
        raise ValueError("At least one SQLite target is required")
    target_names = [target.name for target in target_list]
    if len(target_names) != len(set(target_names)):
        raise ValueError("SQLite target names must be unique")
    if set(target_names) != set(snapshot_databases):
        raise RuntimeError(
            "SQLite target names must exactly match snapshot names: "
            f"targets={sorted(target_names)} snapshot={sorted(snapshot_databases)}"
        )

    normalized_targets: list[Target] = []
    target_paths: set[Path] = set()
    for target in target_list:
        if not SOURCE_NAME_RE.fullmatch(target.name):
            raise ValueError(f"Invalid SQLite target name: {target.name!r}")
        path = _resolve_destination_leaf(target.path, f"SQLite target {target.name}")
        if path in target_paths:
            raise ValueError(f"Duplicate SQLite target path: {path}")
        _require_plain_file(path, f"SQLite target {target.name}")
        if not path.parent.is_dir():
            raise RuntimeError(f"SQLite target directory is missing: {path.parent}")
        target_paths.add(path)
        normalized_targets.append(Target(target.name, path))
    if marker in target_paths or any(marker == Path(f"{path}{suffix}") for path in target_paths for suffix in SIDECAR_SUFFIXES):
        raise ValueError("Marker path must not overlap a SQLite database or sidecar")
    if not marker.parent.is_dir():
        raise RuntimeError(f"Marker directory is missing: {marker.parent}")
    if marker.is_symlink() or (marker.exists() and not marker.is_file()):
        raise RuntimeError(f"Marker must be absent or a regular file: {marker}")

    transaction_id = uuid.uuid4().hex
    prepared: list[_PreparedTarget] = []
    marker_original: _SavedPath | None = None
    marker_stage: Path | None = None
    commit_started = False
    preserve_recovery_files = False
    cleanup_paths: list[Path] = []

    try:
        # Stage and independently verify every replacement before preserving or
        # changing any live path.
        for target in normalized_targets:
            expected = snapshot_databases[target.name]
            staged = _temporary_path(target.path.parent, target.path.name, transaction_id, "stage")
            cleanup_paths.append(staged)
            _copy_and_sync(expected.path, staged)
            os.chmod(staged, 0o600)
            _verify_restored_database(staged, expected)
            prepared.append(
                _PreparedTarget(
                    target=target,
                    snapshot=expected,
                    staged=staged,
                    original=_SavedPath(target.path, False, None, None, None),
                    sidecars=[],
                )
            )

        # Preserve all live bytes before the first live replacement.
        for item in prepared:
            item.original = _save_path(
                item.target.path, transaction_id, f"original-{item.target.name}"
            )
            if item.original.backup is not None:
                cleanup_paths.append(item.original.backup)
            item.sidecars = []
            for suffix in SIDECAR_SUFFIXES:
                saved = _save_path(
                    Path(f"{item.target.path}{suffix}"),
                    transaction_id,
                    f"original-{item.target.name}{suffix}",
                )
                item.sidecars.append(saved)
                if saved.backup is not None:
                    cleanup_paths.append(saved.backup)
        marker_original = _save_path(marker, transaction_id, "original-marker")
        if marker_original.backup is not None:
            cleanup_paths.append(marker_original.backup)

        if marker_state == "present" and not marker.exists():
            marker_stage = _temporary_path(marker.parent, marker.name, transaction_id, "marker")
            cleanup_paths.append(marker_stage)
            marker_stage.write_text(
                f"sqlite snapshot restored: {manifest.get('snapshotId', 'unknown')}\n",
                encoding="utf-8",
            )
            os.chmod(marker_stage, 0o600)
            with marker_stage.open("rb") as handle:
                os.fsync(handle.fileno())

        # The replacement must retain the ownership and access mode of each
        # live database, not the metadata of the backup snapshot.
        for item in prepared:
            _apply_saved_metadata(item.staged, item.original)

        commit_started = True
        for item in prepared:
            # A restored backup is a portable single-file database.  Old WAL/SHM
            # files must not be allowed to attach to it.
            for sidecar in item.sidecars:
                if sidecar.path.exists():
                    if sidecar.backup is None:
                        raise RuntimeError(f"Unexpected SQLite sidecar appeared: {sidecar.path}")
                    replace_file(sidecar.path, sidecar.backup)
            replace_file(item.staged, item.target.path)

        for item in prepared:
            _verify_restored_database(item.target.path, item.snapshot)
            for sidecar in item.sidecars:
                if sidecar.path.exists() or sidecar.path.is_symlink():
                    raise RuntimeError(f"SQLite sidecar survived restore: {sidecar.path}")

        # Change marker existence last, after every database has passed its
        # post-restore integrity check.
        if marker_state == "present":
            if not marker.exists():
                if marker_stage is None:
                    raise RuntimeError("Marker staging file is missing")
                replace_file(marker_stage, marker)
        elif marker.exists():
            marker_removed = _temporary_path(marker.parent, marker.name, transaction_id, "removed")
            cleanup_paths.append(marker_removed)
            replace_file(marker, marker_removed)

        if marker_state == "present" and not marker.is_file():
            raise RuntimeError(f"Restore marker was not created: {marker}")
        if marker_state == "absent" and (marker.exists() or marker.is_symlink()):
            raise RuntimeError(f"Restore marker was not removed: {marker}")
        for directory in {item.target.path.parent for item in prepared} | {marker.parent}:
            _sync_directory(directory)
    except Exception as restore_error:
        if commit_started:
            rollback_errors: list[str] = []
            for item in prepared:
                try:
                    _restore_saved_path(
                        item.original,
                        transaction_id=transaction_id,
                        replace_file=replace_file,
                    )
                except Exception as error:  # pragma: no cover - exercised by real I/O failures
                    rollback_errors.append(f"{item.original.path}: {error}")
                for sidecar in item.sidecars:
                    try:
                        _restore_saved_path(
                            sidecar,
                            transaction_id=transaction_id,
                            replace_file=replace_file,
                        )
                    except Exception as error:  # pragma: no cover - exercised by real I/O failures
                        rollback_errors.append(f"{sidecar.path}: {error}")
            if marker_original is not None:
                try:
                    _restore_saved_path(
                        marker_original,
                        transaction_id=transaction_id,
                        replace_file=replace_file,
                    )
                except Exception as error:  # pragma: no cover - exercised by real I/O failures
                    rollback_errors.append(f"{marker}: {error}")
            for item in prepared:
                try:
                    _verify_saved_path(item.original)
                    for sidecar in item.sidecars:
                        _verify_saved_path(sidecar)
                except Exception as error:
                    rollback_errors.append(str(error))
            if marker_original is not None:
                try:
                    _verify_saved_path(marker_original)
                except Exception as error:
                    rollback_errors.append(str(error))
            if rollback_errors:
                preserve_recovery_files = True
                recovery_paths = sorted(
                    str(path) for path in cleanup_paths if path.exists() or path.is_symlink()
                )
                details = "; ".join(rollback_errors)
                raise RuntimeError(
                    f"SQLite restore failed ({restore_error}); rollback incomplete: {details}; "
                    f"recovery files preserved: {recovery_paths}"
                ) from restore_error
        raise
    finally:
        if not preserve_recovery_files:
            for path in cleanup_paths:
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    # Cleanup must never mask the restore result or turn a verified
                    # rollback into a second failure.  Transaction paths are unique,
                    # mode 0600, and can be removed by the caller during recovery.
                    pass

    return {
        "ok": True,
        "snapshot": str(snapshot.expanduser().resolve(strict=True)),
        "snapshotId": manifest.get("snapshotId"),
        "databaseCount": len(prepared),
        "databases": sorted(item.target.name for item in prepared),
        "marker": str(marker),
        "markerState": marker_state,
    }


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Restore a complete verified ParkourForge SQLite snapshot. Stop writers first."
    )
    parser.add_argument("--snapshot", required=True, type=Path)
    parser.add_argument(
        "--target",
        action="append",
        required=True,
        help="safe-name=/absolute/path.sqlite; names must exactly match the snapshot manifest",
    )
    parser.add_argument("--marker-path", required=True, type=Path)
    parser.add_argument("--marker-state", required=True, choices=("present", "absent"))
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        result = restore_snapshot(
            snapshot=args.snapshot,
            targets=_parse_targets(args.target),
            marker_path=args.marker_path,
            marker_state=args.marker_state,
        )
        print(json.dumps(result, ensure_ascii=False, sort_keys=True))
        return 0
    except Exception as error:
        print(
            json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False, sort_keys=True),
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
