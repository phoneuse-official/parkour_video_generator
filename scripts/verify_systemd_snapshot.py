#!/usr/bin/env python3
"""Capture and verify exact /etc systemd definition rollback snapshots."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import stat
from pathlib import Path


MANIFEST = "definitions-manifest.json"
GUARD = "90-parkourforge-deploy-guard.conf"


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _describe(path: Path, relative: str) -> dict[str, object]:
    info = path.lstat()
    mode = stat.S_IMODE(info.st_mode)
    if path.is_symlink():
        return {"path": relative, "type": "symlink", "target": os.readlink(path), "mode": mode}
    if path.is_dir():
        return {"path": relative, "type": "directory", "mode": mode}
    if path.is_file():
        return {
            "path": relative,
            "type": "file",
            "mode": mode,
            "size": info.st_size,
            "sha256": _sha256(path),
        }
    raise RuntimeError(f"Unsupported snapshot entry: {path}")


def _unit_names(backup: Path) -> list[str]:
    states = backup / "unit-states.tsv"
    names: list[str] = []
    for line in states.read_text(encoding="utf-8").splitlines():
        name = line.split("\t", 1)[0]
        if not (
            name.startswith("parkourforge-")
            and (name.endswith(".service") or name.endswith(".timer"))
            and "/" not in name
        ):
            raise RuntimeError(f"Unsafe unit name in snapshot: {name!r}")
        names.append(name)
    if len(names) != len(set(names)) or not names:
        raise RuntimeError("Unit state snapshot is empty or contains duplicates")
    return names


def _walk_selected(root: Path, units: list[str], *, ignore_guard: bool) -> list[dict[str, object]]:
    entries: list[dict[str, object]] = []
    for unit in sorted(units):
        candidates = [root / unit, root / f"{unit}.d"]
        for candidate in candidates:
            if not (candidate.exists() or candidate.is_symlink()):
                continue
            paths = [candidate]
            if candidate.is_dir() and not candidate.is_symlink():
                descendants = sorted(candidate.rglob("*"))
                if ignore_guard:
                    descendants = [
                        path for path in descendants
                        if path.relative_to(root).as_posix() != f"{unit}.d/{GUARD}"
                    ]
                    if not descendants:
                        continue
                paths.extend(descendants)
            for path in paths:
                relative = path.relative_to(root).as_posix()
                if ignore_guard and relative == f"{unit}.d/{GUARD}":
                    continue
                entries.append(_describe(path, relative))
    return sorted(entries, key=lambda entry: str(entry["path"]))


def capture(backup: Path) -> None:
    backup = backup.resolve(strict=True)
    units = _unit_names(backup)
    # The permanent deploy guard is deliberately re-applied from the tracked
    # release during rollback.  A second deployment's backup can already
    # contain that drop-in, so it must not become part of the old-definition
    # snapshot or verification would compare an included guard with an ignored
    # live guard.
    entries = _walk_selected(backup, units, ignore_guard=True)
    payload = {"formatVersion": 1, "units": sorted(units), "entries": entries}
    target = backup / MANIFEST
    temporary = backup / f".{MANIFEST}.partial"
    with temporary.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, sort_keys=True)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(temporary, 0o600)
    os.replace(temporary, target)


def verify(backup: Path, systemd_root: Path, guard_source: Path) -> None:
    backup = backup.resolve(strict=True)
    systemd_root = systemd_root.resolve(strict=True)
    manifest = json.loads((backup / MANIFEST).read_text(encoding="utf-8"))
    if manifest.get("formatVersion") != 1:
        raise RuntimeError("Unsupported systemd snapshot manifest")
    units = _unit_names(backup)
    if manifest.get("units") != sorted(units):
        raise RuntimeError("Systemd snapshot unit list changed after capture")
    expected = manifest.get("entries")
    if not isinstance(expected, list):
        raise RuntimeError("Invalid systemd snapshot entries")
    backup_entries = _walk_selected(backup, units, ignore_guard=True)
    if backup_entries != expected:
        raise RuntimeError("Systemd rollback backup content/hash changed after capture")
    actual = _walk_selected(systemd_root, units, ignore_guard=True)
    if actual != expected:
        expected_by_path = {str(entry["path"]): entry for entry in expected}
        actual_by_path = {str(entry["path"]): entry for entry in actual}
        missing = sorted(set(expected_by_path) - set(actual_by_path))
        extra = sorted(set(actual_by_path) - set(expected_by_path))
        changed = sorted(
            path for path in set(expected_by_path) & set(actual_by_path)
            if expected_by_path[path] != actual_by_path[path]
        )
        raise RuntimeError(
            f"Restored systemd definitions differ: missing={missing}, extra={extra}, changed={changed}"
        )
    guard_source = guard_source.resolve(strict=True)
    if guard_source.is_symlink() or not guard_source.is_file():
        raise RuntimeError(f"Trusted deploy guard source is not a regular file: {guard_source}")
    trusted_guard_hash = _sha256(guard_source)
    # systemd applies parkourforge-.service.d to every service whose name has
    # the parkourforge- prefix, including dynamically discovered scale-out
    # workers. Keeping this as one prefix drop-in makes the reboot barrier an
    # atomic definition instead of an N-file bootstrap transaction.
    guard = systemd_root / "parkourforge-.service.d" / GUARD
    if guard.is_symlink() or not guard.is_file():
        raise RuntimeError(f"Persistent deploy guard missing after restore: {guard}")
    if _sha256(guard) != trusted_guard_hash:
        raise RuntimeError(f"Persistent deploy guard differs from tracked source: {guard}")
    for unit in units:
        if not unit.endswith(".service"):
            continue
        legacy_guard = systemd_root / f"{unit}.d" / GUARD
        if legacy_guard.exists() or legacy_guard.is_symlink():
            if legacy_guard.is_symlink() or not legacy_guard.is_file():
                raise RuntimeError(f"Unsafe legacy per-unit deploy guard: {legacy_guard}")
            if _sha256(legacy_guard) != trusted_guard_hash:
                raise RuntimeError(f"Legacy per-unit deploy guard differs from tracked source: {legacy_guard}")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("capture", "verify"))
    parser.add_argument("--backup", required=True, type=Path)
    parser.add_argument("--systemd-root", type=Path, default=Path("/etc/systemd/system"))
    parser.add_argument("--guard-source", type=Path)
    args = parser.parse_args()
    if args.mode == "capture":
        capture(args.backup)
    else:
        if args.guard_source is None:
            parser.error("verify requires --guard-source")
        verify(args.backup, args.systemd_root, args.guard_source)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
