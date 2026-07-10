#!/usr/bin/env python3
"""Create verified online backups of ParkourForge's four authoritative SQLite databases."""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import sqlite3
import sys
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterable
from urllib.parse import quote


SNAPSHOT_RE = re.compile(r"^\d{8}T\d{6}Z-[a-f0-9]{8}$")
SOURCE_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
DEFAULT_BACKUP_ROOT = Path("/var/backups/parkourforge/sqlite")


@dataclass(frozen=True)
class Source:
    name: str
    path: Path


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        parsed = int(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, parsed))


def _default_sources() -> list[Source]:
    repo_root = Path(__file__).resolve().parents[1]
    generated_dir = Path(
        os.getenv("GENERATED_DIR", str(Path.home() / "Movies" / "InterviewPeterTool"))
    ).expanduser()
    history_dir = generated_dir / "history"
    worker_db = os.getenv("VIDEO_WORKER_DB_PATH")
    if worker_db:
        worker_path = Path(worker_db).expanduser()
    else:
        worker_runtime = Path(
            os.getenv(
                "VIDEO_WORKER_RUNTIME_DIR",
                str(repo_root / "services" / "video-worker" / ".runtime"),
            )
        ).expanduser()
        worker_path = worker_runtime / "codex_video.sqlite"
    return [
        Source(
            "render-artifacts",
            Path(os.getenv("RENDER_ARTIFACT_DB_PATH", str(history_dir / "render-artifacts.sqlite"))).expanduser(),
        ),
        Source(
            "production",
            Path(os.getenv("PRODUCTION_DB_PATH", str(history_dir / "production.sqlite"))).expanduser(),
        ),
        Source(
            "publishing",
            Path(os.getenv("PUBLISHING_DB_PATH", str(history_dir / "publishing.sqlite"))).expanduser(),
        ),
        Source("video-worker", worker_path),
    ]


def _parse_sources(values: list[str] | None) -> list[Source]:
    if not values:
        return _default_sources()
    sources: list[Source] = []
    names: set[str] = set()
    paths: set[Path] = set()
    for value in values:
        name, separator, raw_path = value.partition("=")
        if not separator or not SOURCE_NAME_RE.fullmatch(name):
            raise ValueError(f"Invalid --source {value!r}; expected safe-name=/absolute/path.sqlite")
        path = Path(raw_path).expanduser()
        if not path.is_absolute():
            raise ValueError(f"SQLite source must be absolute: {path}")
        resolved = path.resolve(strict=False)
        if name in names:
            raise ValueError(f"Duplicate SQLite source name: {name}")
        if resolved in paths:
            raise ValueError(f"Duplicate SQLite source path: {resolved}")
        names.add(name)
        paths.add(resolved)
        sources.append(Source(name, resolved))
    return sources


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
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            ).fetchone()[0]
        )
    return rows, user_version, table_count


def _backup_one(source: Source, destination: Path) -> dict[str, object]:
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(destination.suffix + ".partial")
    temporary.unlink(missing_ok=True)
    try:
        with sqlite3.connect(_sqlite_uri(source.path), uri=True, timeout=30.0) as source_db:
            source_db.execute("PRAGMA query_only=ON")
            source_db.execute("PRAGMA busy_timeout=30000")
            with sqlite3.connect(temporary, timeout=30.0) as backup_db:
                source_db.backup(backup_db, pages=512, sleep=0.05)
                backup_db.commit()
                # A backup inherits the source's WAL flag. Convert the snapshot
                # to a portable single-file database before checksum/transfer.
                journal_mode = str(backup_db.execute("PRAGMA journal_mode=DELETE").fetchone()[0])
                if journal_mode.lower() != "delete":
                    raise RuntimeError(
                        f"Unable to normalize backup journal mode for {source.name}: {journal_mode}"
                    )
        integrity, user_version, table_count = _integrity(temporary)
        if integrity != ["ok"]:
            raise RuntimeError(f"integrity_check failed for {source.name}: {integrity}")
        os.chmod(temporary, 0o600)
        os.replace(temporary, destination)
        return {
            "name": source.name,
            "source": str(source.path),
            "file": destination.name,
            "sizeBytes": destination.stat().st_size,
            "sha256": _sha256(destination),
            "userVersion": user_version,
            "tableCount": table_count,
            "integrity": integrity,
        }
    finally:
        temporary.unlink(missing_ok=True)


def _write_json_atomically(path: Path, payload: object) -> None:
    temporary = path.with_suffix(path.suffix + ".partial")
    with temporary.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2, sort_keys=True)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(temporary, 0o600)
    os.replace(temporary, path)


def _verify_snapshot(snapshot: Path) -> dict[str, object]:
    manifest_path = snapshot / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    files = manifest.get("databases")
    if not isinstance(files, list) or not files:
        raise RuntimeError(f"Backup manifest has no databases: {manifest_path}")
    for item in files:
        if not isinstance(item, dict) or not isinstance(item.get("file"), str):
            raise RuntimeError(f"Invalid backup manifest row: {item!r}")
        target = snapshot / item["file"]
        if not target.is_file():
            raise RuntimeError(f"Backup file is missing: {target}")
        if target.stat().st_size != int(item.get("sizeBytes", -1)):
            raise RuntimeError(f"Backup size mismatch: {target}")
        if _sha256(target) != item.get("sha256"):
            raise RuntimeError(f"Backup checksum mismatch: {target}")
        integrity, user_version, table_count = _integrity(target)
        if integrity != ["ok"]:
            raise RuntimeError(f"Backup integrity failed: {target}: {integrity}")
        if user_version != int(item.get("userVersion", -1)):
            raise RuntimeError(f"Backup user_version mismatch: {target}")
        if table_count != int(item.get("tableCount", -1)):
            raise RuntimeError(f"Backup table count mismatch: {target}")
    return manifest


def _snapshot_dirs(root: Path) -> list[Path]:
    if not root.exists():
        return []
    return sorted(
        (entry for entry in root.iterdir() if entry.is_dir() and SNAPSHOT_RE.fullmatch(entry.name)),
        key=lambda entry: entry.stat().st_mtime,
        reverse=True,
    )


def _prune(root: Path, *, keep_snapshot: str, retention_days: int, retention_count: int) -> list[str]:
    removed: list[str] = []
    cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
    for index, snapshot in enumerate(_snapshot_dirs(root)):
        if snapshot.name == keep_snapshot or index < retention_count:
            continue
        modified = datetime.fromtimestamp(snapshot.stat().st_mtime, timezone.utc)
        if modified >= cutoff:
            continue
        shutil.rmtree(snapshot)
        removed.append(snapshot.name)
    return removed


def _copy_to_mirror(snapshot: Path, mirror_root: Path) -> Path:
    if not mirror_root.is_dir():
        raise RuntimeError(f"Configured backup mirror is not mounted or is not a directory: {mirror_root}")
    marker = mirror_root / ".parkourforge-backup-target"
    if not marker.is_file():
        raise RuntimeError(
            f"Backup mirror marker is missing: {marker}. Refusing to create a local lookalike mirror."
        )
    destination = mirror_root / snapshot.name
    partial = mirror_root / f".{snapshot.name}.partial"
    if destination.exists():
        _verify_snapshot(destination)
        return destination
    shutil.rmtree(partial, ignore_errors=True)
    try:
        shutil.copytree(snapshot, partial)
        _verify_snapshot(partial)
        os.replace(partial, destination)
        return destination
    finally:
        shutil.rmtree(partial, ignore_errors=True)


def create_snapshot(
    *,
    sources: Iterable[Source],
    backup_root: Path,
    mirror_dir: Path | None,
    allow_missing: bool,
    require_mirror: bool,
    retention_days: int,
    retention_count: int,
) -> dict[str, object]:
    source_list = list(sources)
    if not source_list:
        raise RuntimeError("No SQLite sources were configured.")
    missing = [source for source in source_list if not source.path.is_file()]
    if missing and not allow_missing:
        details = ", ".join(f"{source.name}={source.path}" for source in missing)
        raise FileNotFoundError(f"Required SQLite database(s) missing: {details}")
    available = [source for source in source_list if source.path.is_file()]
    if not available:
        raise FileNotFoundError("No configured SQLite database exists.")
    if require_mirror and mirror_dir is None:
        raise RuntimeError("An off-host mirror is required but --mirror-dir is not configured.")

    root = backup_root.expanduser().resolve(strict=False)
    mirror = mirror_dir.expanduser().resolve(strict=False) if mirror_dir else None
    if mirror is not None and mirror == root:
        raise ValueError("Mirror directory must differ from the local backup root.")
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(root, 0o700)
    snapshot_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + f"-{uuid.uuid4().hex[:8]}"
    partial = root / f".{snapshot_id}.partial"
    final = root / snapshot_id
    partial.mkdir(mode=0o700)
    try:
        database_rows = [
            _backup_one(source, partial / f"{source.name}.sqlite") for source in available
        ]
        manifest: dict[str, object] = {
            "formatVersion": 1,
            "snapshotId": snapshot_id,
            "createdAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "complete": len(available) == len(source_list),
            "missing": [source.name for source in missing],
            "databases": database_rows,
        }
        _write_json_atomically(partial / "manifest.json", manifest)
        _verify_snapshot(partial)
        os.replace(partial, final)
        _verify_snapshot(final)
    except Exception:
        shutil.rmtree(partial, ignore_errors=True)
        raise

    mirrored_to: str | None = None
    if mirror is not None:
        mirrored_to = str(_copy_to_mirror(final, mirror))
    local_removed = _prune(
        root,
        keep_snapshot=snapshot_id,
        retention_days=retention_days,
        retention_count=retention_count,
    )
    mirror_removed = (
        _prune(
            mirror,
            keep_snapshot=snapshot_id,
            retention_days=retention_days,
            retention_count=retention_count,
        )
        if mirror is not None
        else []
    )
    return {
        "ok": True,
        "snapshotId": snapshot_id,
        "snapshot": str(final),
        "manifest": str(final / "manifest.json"),
        "databaseCount": len(available),
        "missing": [source.name for source in missing],
        "mirroredTo": mirrored_to,
        "pruned": {"local": local_removed, "mirror": mirror_removed},
    }


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Online-backup and verify ParkourForge SQLite databases without stopping services."
    )
    parser.add_argument(
        "--source",
        action="append",
        help="Override defaults with safe-name=/absolute/path.sqlite; repeat for each database.",
    )
    parser.add_argument(
        "--backup-root",
        type=Path,
        default=Path(os.getenv("PARKOURFORGE_SQLITE_BACKUP_DIR", str(DEFAULT_BACKUP_ROOT))),
    )
    parser.add_argument(
        "--mirror-dir",
        type=Path,
        default=Path(os.environ["PARKOURFORGE_SQLITE_BACKUP_MIRROR_DIR"])
        if os.getenv("PARKOURFORGE_SQLITE_BACKUP_MIRROR_DIR")
        else None,
        help="Optional mounted off-host directory; copied backups are independently verified.",
    )
    parser.add_argument(
        "--require-mirror",
        action="store_true",
        default=os.getenv("PARKOURFORGE_SQLITE_BACKUP_REQUIRE_MIRROR", "0") == "1",
    )
    parser.add_argument(
        "--allow-missing",
        action="store_true",
        help="Back up available databases but mark the snapshot incomplete. Production should not use this.",
    )
    parser.add_argument(
        "--retention-days",
        type=int,
        default=_env_int("PARKOURFORGE_SQLITE_BACKUP_RETENTION_DAYS", 30, 1, 3650),
    )
    parser.add_argument(
        "--retention-count",
        type=int,
        default=_env_int("PARKOURFORGE_SQLITE_BACKUP_RETENTION_COUNT", 30, 1, 10000),
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        sources = _parse_sources(args.source)
        lock_root = args.backup_root.expanduser().resolve(strict=False)
        lock_root.mkdir(parents=True, exist_ok=True, mode=0o700)
        lock_path = lock_root / ".backup.lock"
        with lock_path.open("a+", encoding="utf-8") as lock:
            try:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise RuntimeError("Another SQLite backup is already running.") from error
            result = create_snapshot(
                sources=sources,
                backup_root=args.backup_root,
                mirror_dir=args.mirror_dir,
                allow_missing=bool(args.allow_missing),
                require_mirror=bool(args.require_mirror),
                retention_days=max(1, int(args.retention_days)),
                retention_count=max(1, int(args.retention_count)),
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
