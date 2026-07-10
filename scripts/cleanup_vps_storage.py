#!/usr/bin/env python3
"""Prune only explicitly allowlisted ephemeral ParkourForge storage."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from time import time


PROTECTED_GENERATED_NAMES = {"history", "renders", "broll", "backgrounds"}
PROTECTED_FILE_SUFFIXES = (
    ".sqlite",
    ".sqlite-wal",
    ".sqlite-shm",
    ".sqlite3",
    ".db",
    ".db-wal",
    ".db-shm",
    ".ndjson",
)
TEMP_PREFIXES = (
    "cli-render-batch-",
    "dapital-repair-",
    "twelvelabs-qa-",
    "parkour-voice-",
)


@dataclass(frozen=True)
class CleanupRoot:
    label: str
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


def _safe_base(path: Path, label: str) -> Path:
    expanded = path.expanduser()
    if not expanded.is_absolute():
        raise ValueError(f"{label} must be an absolute path: {expanded}")
    resolved = expanded.resolve(strict=False)
    if resolved == Path(resolved.anchor) or len(resolved.parts) < 3:
        raise ValueError(f"Refusing dangerously broad {label}: {resolved}")
    return resolved


def _cleanup_roots(generated_dir: Path, worker_runtime: Path) -> list[CleanupRoot]:
    generated = _safe_base(generated_dir, "generated directory")
    runtime = _safe_base(worker_runtime, "video-worker runtime directory")
    return [
        CleanupRoot("generated-audio", generated / "audio"),
        CleanupRoot("generated-props", generated / "props"),
        CleanupRoot("worker-previews", runtime / "previews"),
        CleanupRoot("worker-page-captures", runtime / "page_captures"),
        CleanupRoot("worker-page-clips", runtime / "page_clips"),
    ]


def _is_protected_file(path: Path) -> bool:
    lowered = path.name.lower()
    return lowered.endswith(PROTECTED_FILE_SUFFIXES)


def _path_inside(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def _remove_old_files(root: CleanupRoot, cutoff: float, dry_run: bool) -> dict[str, int]:
    result = {"files": 0, "directories": 0, "bytes": 0, "protectedSkipped": 0}
    target = root.path
    if not target.exists():
        return result
    if target.is_symlink() or not target.is_dir():
        raise RuntimeError(f"Allowlisted cleanup root must be a real directory: {target}")
    resolved_root = target.resolve()
    for current, directory_names, file_names in os.walk(target, topdown=True, followlinks=False):
        current_path = Path(current)
        directory_names[:] = [
            name for name in directory_names if not (current_path / name).is_symlink()
        ]
        for name in file_names:
            candidate = current_path / name
            if _is_protected_file(candidate):
                result["protectedSkipped"] += 1
                continue
            try:
                info = candidate.lstat()
            except OSError:
                continue
            if info.st_mtime >= cutoff:
                continue
            # lstat + non-following walk means a symlink is only unlinked; its target is untouched.
            if not _path_inside(candidate.parent.resolve(), resolved_root):
                raise RuntimeError(f"Cleanup candidate escaped allowlisted root: {candidate}")
            result["files"] += 1
            result["bytes"] += int(info.st_size)
            if not dry_run:
                candidate.unlink(missing_ok=True)
    for current, directory_names, file_names in os.walk(target, topdown=False, followlinks=False):
        directory = Path(current)
        if directory == target or directory.is_symlink():
            continue
        try:
            empty = not any(directory.iterdir())
        except OSError:
            continue
        if not empty:
            continue
        result["directories"] += 1
        if not dry_run:
            try:
                directory.rmdir()
            except OSError:
                pass
    return result


def _newest_tree_mtime(path: Path) -> float:
    try:
        newest = path.lstat().st_mtime
    except OSError:
        return time()
    if path.is_symlink() or not path.is_dir():
        return newest
    for current, directory_names, file_names in os.walk(path, followlinks=False):
        current_path = Path(current)
        directory_names[:] = [
            name for name in directory_names if not (current_path / name).is_symlink()
        ]
        for name in [*directory_names, *file_names]:
            try:
                newest = max(newest, (current_path / name).lstat().st_mtime)
            except OSError:
                continue
    return newest


def _cleanup_temp(cutoff: float, dry_run: bool) -> dict[str, int]:
    result = {"files": 0, "directories": 0, "bytes": 0, "protectedSkipped": 0}
    temp_root = Path(tempfile.gettempdir()).resolve()
    for entry in temp_root.iterdir():
        if not any(entry.name.startswith(prefix) for prefix in TEMP_PREFIXES):
            continue
        if entry.parent.resolve() != temp_root or _newest_tree_mtime(entry) >= cutoff:
            continue
        if entry.is_symlink() or entry.is_file():
            try:
                size = entry.lstat().st_size
            except OSError:
                size = 0
            result["files"] += 1
            result["bytes"] += int(size)
            if not dry_run:
                entry.unlink(missing_ok=True)
            continue
        for current, _, files in os.walk(entry, followlinks=False):
            for name in files:
                candidate = Path(current) / name
                if _is_protected_file(candidate):
                    result["protectedSkipped"] += 1
                    raise RuntimeError(f"Protected database-like file found in temp cleanup tree: {candidate}")
                try:
                    result["bytes"] += candidate.lstat().st_size
                    result["files"] += 1
                except OSError:
                    continue
        result["directories"] += 1
        if not dry_run:
            shutil.rmtree(entry)
    return result


def cleanup(
    *,
    generated_dir: Path,
    worker_runtime: Path,
    max_age_hours: int,
    dry_run: bool,
    include_temp: bool,
) -> dict[str, object]:
    generated = _safe_base(generated_dir, "generated directory")
    runtime = _safe_base(worker_runtime, "video-worker runtime directory")
    protected = [generated / name for name in sorted(PROTECTED_GENERATED_NAMES)]
    protected.extend(
        [
            runtime / "codex_video.sqlite",
            runtime / "codex_video.sqlite-wal",
            runtime / "codex_video.sqlite-shm",
        ]
    )
    roots = _cleanup_roots(generated, runtime)
    for root in roots:
        if any(root.path == item or _path_inside(item, root.path) for item in protected):
            raise RuntimeError(f"Cleanup allowlist overlaps a protected authoritative path: {root.path}")
    cutoff = time() - max(1, max_age_hours) * 60 * 60
    results = {
        root.label: _remove_old_files(root, cutoff, dry_run) for root in roots
    }
    if include_temp:
        results["temporary-workdirs"] = _cleanup_temp(cutoff, dry_run)
    totals = {
        key: sum(int(item[key]) for item in results.values())
        for key in ("files", "directories", "bytes", "protectedSkipped")
    }
    return {
        "ok": True,
        "dryRun": dry_run,
        "maxAgeHours": max_age_hours,
        "allowlistedRoots": [str(root.path) for root in roots],
        "protectedPaths": [str(path) for path in protected],
        "results": results,
        "totals": totals,
    }


def _parser() -> argparse.ArgumentParser:
    repo_root = Path(__file__).resolve().parents[1]
    default_generated = Path(
        os.getenv("GENERATED_DIR", str(Path.home() / "Movies" / "InterviewPeterTool"))
    )
    default_runtime = Path(
        os.getenv(
            "VIDEO_WORKER_RUNTIME_DIR",
            str(repo_root / "services" / "video-worker" / ".runtime"),
        )
    )
    parser = argparse.ArgumentParser(
        description="Delete aged ephemeral files from a fixed allowlist; never traverse history or renders."
    )
    parser.add_argument("--generated-dir", type=Path, default=default_generated)
    parser.add_argument("--worker-runtime-dir", type=Path, default=default_runtime)
    parser.add_argument(
        "--max-age-hours",
        type=int,
        default=_env_int("PARKOURFORGE_CLEANUP_MAX_AGE_HOURS", 24 * 14, 1, 24 * 365),
    )
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--skip-temp", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        result = cleanup(
            generated_dir=args.generated_dir,
            worker_runtime=args.worker_runtime_dir,
            max_age_hours=max(1, int(args.max_age_hours)),
            dry_run=bool(args.dry_run),
            include_temp=not bool(args.skip_temp),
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
