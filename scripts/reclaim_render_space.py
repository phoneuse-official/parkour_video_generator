#!/usr/bin/env python3
"""Reclaim render disk space in delivery-safety order.

OPERATOR RULE (2026-08-01): cleanup must take ALREADY-ARCHIVED and
ALREADY-DELIVERED renders first. A render nobody has downloaded is unreplaceable
work — on 2026-07-22 an ad-hoc reclaim removed 154 dapital renders that were
still live and undelivered, and the library reported the batch as complete
because it counts rows, not bytes.

Tiers, always consumed in order, never skipping ahead:

  1. superseded  — a newer version already owns the variant (safe by definition)
  2. delivered   — has a download receipt AND is older than --delivered-min-age-days
  3. undelivered-exclusive — disabled by default; requires the exact explicit opt-in
                              --include-undelivered-pipeline exclusive
  4. legacy unregistered exclusive — disabled by default; accepts only the immutable
                                      evidence manifest named below
  5. (stop)      — everything else is refused; the script exits with what it freed
                   and reports the shortfall rather than touching live work

Nothing outside RENDER_DIR is considered, symlinks are never followed, and the
registry row is marked `missing` (never deleted) so history and attribution
survive the file going away.

Usage:
  reclaim_render_space.py --target-free-gb 40 [--dry-run] [--delivered-min-age-days 7]
                          [--include-undelivered-pipeline exclusive]
                          [--include-unregistered-exclusive-manifest /absolute/evidence.json
                           --unregistered-exclusive-manifest-sha256 450dfc...]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sqlite3
import stat
import sys
from pathlib import Path

DEFAULT_RENDER_DIR = Path("/data/parkourforge/generated/renders")
DEFAULT_DB = Path("/data/parkourforge/generated/history/render-artifacts.sqlite")
DEFAULT_DELIVERED_MIN_AGE_DAYS = 7
UNDELIVERED_PIPELINE_OPT_INS = frozenset({"exclusive"})
KNOWN_LEGACY_UNREGISTERED_EXCLUSIVE_MANIFEST_SHA256 = (
    "450dfc9f8d925b24111f8845b81d5d72459ce937a099a6e759ba65559aa92d7f"
)
KNOWN_LEGACY_UNREGISTERED_EXCLUSIVE_PATHS = frozenset(
    {
        "dapital-xlsx-321-v3fresh-81-a21-house-money-brain.mp4.vetoed.mp4",
        "dapital-xlsx-324-v3fresh-84-a24-order-book-theater-spoof.mp4.vetoed.mp4",
        "pre-hookfix-45band/dapital-xlsx-072-a12-chop-market-leaderboard.mp4.vetoed.mp4",
        "pre-hookfix-45band/dapital-xlsx-111-a51-sandwich-bots-front-run-and-back-run.mp4.vetoed.mp4",
        "pre-parity-cluely-20260718/cluely-xlsx-001-interview-cheat-the-whole-thing-f2.mp4",
        "pre-parity-cluely-20260718/cluely-xlsx-001-interview-cheat-the-whole-thing.mp4",
    }
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--render-dir", type=Path, default=DEFAULT_RENDER_DIR)
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--target-free-gb", type=float, required=True,
                        help="Stop as soon as this much free space exists on the render filesystem.")
    parser.add_argument("--delivered-min-age-days", type=int, default=DEFAULT_DELIVERED_MIN_AGE_DAYS,
                        help="A delivered render must be at least this old before it is reclaimable.")
    parser.add_argument(
        "--include-undelivered-pipeline",
        choices=sorted(UNDELIVERED_PIPELINE_OPT_INS),
        default=None,
        help=(
            "Explicitly allow undelivered renders from this pipeline after the normal safe tiers. "
            "Only 'exclusive' is accepted; the default refuses every undelivered render."
        ),
    )
    parser.add_argument(
        "--include-unregistered-exclusive-manifest",
        type=Path,
        default=None,
        help=(
            "Explicitly include the six known legacy unregistered Exclusive files from the "
            "immutable, SHA-256-pinned evidence manifest. No directory scan is performed."
        ),
    )
    parser.add_argument(
        "--unregistered-exclusive-manifest-sha256",
        default=None,
        help=(
            "Required with --include-unregistered-exclusive-manifest. Must equal the pinned "
            "lowercase SHA-256 of that exact evidence document."
        ),
    )
    parser.add_argument("--dry-run", action="store_true")
    return parser.parse_args()


def free_bytes(path: Path) -> int:
    usage = shutil.disk_usage(path)
    return usage.free


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def _legacy_manifest_candidates(
    manifest_path: Path,
    expected_manifest_sha256: str,
    render_dir: Path,
) -> list[dict]:
    """Validate and return the one pinned legacy-unregistered Exclusive set.

    This intentionally is not a generic orphan scanner. The manifest bytes,
    relative paths, file bytes, hashes, devices, and inodes must all match the
    read-only evidence captured for the six known files.
    """
    manifest_path = Path(manifest_path)
    if expected_manifest_sha256 != KNOWN_LEGACY_UNREGISTERED_EXCLUSIVE_MANIFEST_SHA256:
        raise ValueError(
            "--unregistered-exclusive-manifest-sha256 does not equal the pinned evidence digest"
        )
    if not manifest_path.is_absolute():
        raise ValueError("--include-unregistered-exclusive-manifest must be an absolute path")
    if manifest_path.is_symlink():
        raise RuntimeError("legacy unregistered Exclusive manifest must not be a symlink")
    try:
        manifest_stat = manifest_path.lstat()
    except OSError as error:
        raise RuntimeError(f"cannot stat legacy unregistered Exclusive manifest: {error}") from error
    if not stat.S_ISREG(manifest_stat.st_mode):
        raise RuntimeError("legacy unregistered Exclusive manifest must be a regular file")
    manifest_digest = sha256_file(manifest_path)
    if manifest_digest != expected_manifest_sha256:
        raise RuntimeError(
            "legacy unregistered Exclusive manifest SHA-256 mismatch: "
            f"expected {expected_manifest_sha256}, got {manifest_digest}"
        )

    try:
        document = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise RuntimeError(f"invalid legacy unregistered Exclusive manifest: {error}") from error
    if not isinstance(document, dict) or document.get("schemaVersion") != 1:
        raise RuntimeError("legacy unregistered Exclusive manifest must have schemaVersion=1")
    raw_entries = document.get("legacyUnregisteredExclusive")
    if not isinstance(raw_entries, list):
        raise RuntimeError("legacy unregistered Exclusive manifest is missing its evidence list")

    candidates_by_relative_path: dict[str, dict] = {}
    for index, entry in enumerate(raw_entries):
        label = f"legacy unregistered Exclusive manifest entry {index}"
        if not isinstance(entry, dict):
            raise RuntimeError(f"{label} must be an object")
        if entry.get("kind") != "legacy_unregistered_exclusive":
            raise RuntimeError(f"{label} has the wrong kind")
        raw_path = entry.get("path")
        declared_bytes = entry.get("bytes")
        declared_sha256 = entry.get("sha256")
        declared_device = entry.get("device")
        declared_inode = entry.get("inode")
        if not isinstance(raw_path, str) or not raw_path:
            raise RuntimeError(f"{label} must have a non-empty path")
        if isinstance(declared_bytes, bool) or not isinstance(declared_bytes, int) or declared_bytes < 0:
            raise RuntimeError(f"{label} must have a non-negative integer bytes value")
        if (
            not isinstance(declared_sha256, str)
            or len(declared_sha256) != 64
            or any(character not in "0123456789abcdef" for character in declared_sha256)
        ):
            raise RuntimeError(f"{label} must have a lowercase SHA-256 digest")
        if (
            isinstance(declared_device, bool)
            or not isinstance(declared_device, int)
            or declared_device < 0
            or isinstance(declared_inode, bool)
            or not isinstance(declared_inode, int)
            or declared_inode <= 0
        ):
            raise RuntimeError(f"{label} must have valid device and inode evidence")

        candidate = Path(raw_path)
        if not candidate.is_absolute():
            raise RuntimeError(f"{label} path must be absolute")
        if candidate.is_symlink():
            raise RuntimeError(f"{label} path must not be a symlink")
        try:
            candidate_stat = candidate.lstat()
            resolved_candidate = candidate.resolve(strict=True)
        except OSError as error:
            raise RuntimeError(f"{label} cannot be resolved: {error}") from error
        if not stat.S_ISREG(candidate_stat.st_mode):
            raise RuntimeError(f"{label} path must be a regular file")
        # Equality rejects lexical '..' components and every symlink in the
        # path, including symlinked directories that happen to resolve inside.
        if candidate != resolved_candidate:
            raise RuntimeError(f"{label} path must be canonical and contain no symlinks")
        try:
            relative_path = resolved_candidate.relative_to(render_dir).as_posix()
        except ValueError as error:
            raise RuntimeError(f"{label} is outside the render directory") from error
        if relative_path not in KNOWN_LEGACY_UNREGISTERED_EXCLUSIVE_PATHS:
            raise RuntimeError(f"{label} is not an allowlisted legacy Exclusive path")
        if relative_path in candidates_by_relative_path:
            raise RuntimeError(f"{label} duplicates {relative_path}")
        if candidate_stat.st_size != declared_bytes:
            raise RuntimeError(
                f"{label} byte-size mismatch: expected {declared_bytes}, got {candidate_stat.st_size}"
            )
        if candidate_stat.st_dev != declared_device or candidate_stat.st_ino != declared_inode:
            raise RuntimeError(f"{label} device/inode evidence mismatch")
        actual_sha256 = sha256_file(candidate)
        if actual_sha256 != declared_sha256:
            raise RuntimeError(
                f"{label} SHA-256 mismatch: expected {declared_sha256}, got {actual_sha256}"
            )
        candidates_by_relative_path[relative_path] = {
            "tier": "unregisteredExclusive",
            "id": None,
            "file_path": str(candidate),
            "size_bytes": declared_bytes,
            "updated_at": document.get("capturedAt", ""),
            "registered": False,
            "sha256": declared_sha256,
            "device": declared_device,
            "inode": declared_inode,
        }

    actual_paths = frozenset(candidates_by_relative_path)
    if actual_paths != KNOWN_LEGACY_UNREGISTERED_EXCLUSIVE_PATHS:
        missing = sorted(KNOWN_LEGACY_UNREGISTERED_EXCLUSIVE_PATHS - actual_paths)
        unexpected = sorted(actual_paths - KNOWN_LEGACY_UNREGISTERED_EXCLUSIVE_PATHS)
        raise RuntimeError(
            "legacy unregistered Exclusive manifest path set mismatch: "
            f"missing={missing}, unexpected={unexpected}"
        )
    return [candidates_by_relative_path[path] for path in sorted(candidates_by_relative_path)]


def _revalidate_legacy_candidate(row: dict) -> None:
    candidate = Path(str(row["file_path"]))
    if candidate.is_symlink():
        raise RuntimeError(f"legacy unregistered Exclusive candidate became a symlink: {candidate}")
    try:
        candidate_stat = candidate.lstat()
    except OSError as error:
        raise RuntimeError(f"legacy unregistered Exclusive candidate changed: {candidate}: {error}") from error
    if not stat.S_ISREG(candidate_stat.st_mode):
        raise RuntimeError(f"legacy unregistered Exclusive candidate is no longer regular: {candidate}")
    if (
        candidate_stat.st_size != row["size_bytes"]
        or candidate_stat.st_dev != row["device"]
        or candidate_stat.st_ino != row["inode"]
        or sha256_file(candidate) != row["sha256"]
    ):
        raise RuntimeError(f"legacy unregistered Exclusive candidate changed after manifest validation: {candidate}")


def candidates(
    conn: sqlite3.Connection,
    render_dir: Path,
    delivered_min_age_days: int,
    include_undelivered_pipeline: str | None = None,
) -> list[dict]:
    """Return enabled reclaim tiers in safety order, each oldest-first."""
    del render_dir  # Kept in the signature for compatibility with existing callers.
    conn.row_factory = sqlite3.Row
    rows: list[dict] = []

    superseded = conn.execute(
        """
        SELECT id, file_path, size_bytes, updated_at
        FROM render_artifacts
        WHERE availability = 'available'
          AND (qa_status = 'superseded' OR (superseded_by IS NOT NULL AND trim(superseded_by) != ''))
        ORDER BY updated_at ASC
        """
    ).fetchall()
    rows.extend({"tier": "superseded", **dict(row)} for row in superseded)

    delivered = conn.execute(
        """
        SELECT a.id, a.file_path, a.size_bytes, a.updated_at,
               MAX(r.downloaded_at) AS last_downloaded_at
        FROM render_artifacts a
        JOIN render_artifact_download_receipts r ON r.artifact_id = a.id
        WHERE a.availability = 'available'
          AND a.qa_status != 'superseded'
          AND (a.superseded_by IS NULL OR trim(a.superseded_by) = '')
        GROUP BY a.id
        HAVING julianday('now') - julianday(MAX(r.downloaded_at)) >= ?
        ORDER BY last_downloaded_at ASC
        """,
        (delivered_min_age_days,),
    ).fetchall()
    rows.extend({"tier": "delivered", **dict(row)} for row in delivered)

    if include_undelivered_pipeline == "exclusive":
        undelivered_exclusive = conn.execute(
            """
            SELECT a.id, a.file_path, a.size_bytes, a.updated_at
            FROM render_artifacts a
            WHERE a.availability = 'available'
              AND a.pipeline = 'exclusive'
              AND a.qa_status != 'superseded'
              AND (a.superseded_by IS NULL OR trim(a.superseded_by) = '')
              AND NOT EXISTS (
                  SELECT 1
                  FROM render_artifact_download_receipts r
                  WHERE r.artifact_id = a.id
              )
            ORDER BY a.updated_at ASC
            """
        ).fetchall()
        rows.extend(
            {"tier": "undeliveredExclusive", **dict(row)}
            for row in undelivered_exclusive
        )
    return rows


def reclaim(args: argparse.Namespace) -> dict:
    include_undelivered_pipeline = getattr(args, "include_undelivered_pipeline", None)
    if (
        include_undelivered_pipeline is not None
        and include_undelivered_pipeline not in UNDELIVERED_PIPELINE_OPT_INS
    ):
        raise ValueError(
            "--include-undelivered-pipeline only accepts 'exclusive'; "
            f"got {include_undelivered_pipeline!r}"
        )

    render_dir = args.render_dir.resolve(strict=False)
    if not render_dir.is_dir():
        raise RuntimeError(f"render dir is not a directory: {render_dir}")
    legacy_manifest_path = getattr(args, "include_unregistered_exclusive_manifest", None)
    legacy_manifest_sha256 = getattr(args, "unregistered_exclusive_manifest_sha256", None)
    if (legacy_manifest_path is None) != (legacy_manifest_sha256 is None):
        raise ValueError(
            "--include-unregistered-exclusive-manifest and "
            "--unregistered-exclusive-manifest-sha256 must be provided together"
        )
    legacy_candidates = (
        _legacy_manifest_candidates(legacy_manifest_path, legacy_manifest_sha256, render_dir)
        if legacy_manifest_path is not None
        else []
    )
    target_free = int(args.target_free_gb * 1024 ** 3)

    summary = {
        "ok": True,
        "dryRun": bool(args.dry_run),
        "targetFreeBytes": target_free,
        "freeBytesBefore": free_bytes(render_dir),
        "removed": {"superseded": 0, "delivered": 0},
        "bytesFreed": 0,
        "skipped": {"outsideRenderDir": 0, "symlink": 0, "alreadyGone": 0},
        "refusedLiveUndelivered": True,
        "shortfallBytes": 0,
    }
    if include_undelivered_pipeline is not None:
        summary["includedUndeliveredPipeline"] = include_undelivered_pipeline
        summary["removed"]["undeliveredExclusive"] = 0
        summary["refusedLiveUndelivered"] = False
    if legacy_manifest_path is not None:
        summary["includedUnregisteredExclusiveManifest"] = str(legacy_manifest_path)
        summary["removed"]["unregisteredExclusive"] = 0
    if summary["freeBytesBefore"] >= target_free:
        summary["freeBytesAfter"] = summary["freeBytesBefore"]
        summary["note"] = "already at or above the free-space target; nothing reclaimed"
        return summary

    conn = sqlite3.connect(str(args.db), timeout=30)
    conn.execute("PRAGMA busy_timeout=30000")
    try:
        projected_free_bytes = summary["freeBytesBefore"]
        registered_candidates = candidates(
            conn,
            render_dir,
            args.delivered_min_age_days,
            include_undelivered_pipeline,
        )
        for row in legacy_candidates:
            registered_row = conn.execute(
                "SELECT id FROM render_artifacts WHERE file_path = ? LIMIT 1",
                (row["file_path"],),
            ).fetchone()
            if registered_row is not None:
                raise RuntimeError(
                    "legacy unregistered Exclusive manifest references a registered artifact: "
                    f"{row['file_path']}"
                )

        for row in [*registered_candidates, *legacy_candidates]:
            # Dry-run and apply must select the same ordered rows. Use the
            # candidate byte ledger for both modes instead of observing a
            # changing filesystem only in apply mode.
            if projected_free_bytes >= target_free:
                break
            candidate = Path(str(row["file_path"] or ""))
            if not candidate.is_absolute():
                continue
            try:
                resolved_parent = candidate.parent.resolve(strict=True)
            except OSError:
                summary["skipped"]["alreadyGone"] += 1
                continue
            # Containment is checked on the resolved parent so a symlinked
            # directory cannot walk the deletion outside the render root.
            if render_dir != resolved_parent and render_dir not in resolved_parent.parents:
                summary["skipped"]["outsideRenderDir"] += 1
                continue
            if candidate.is_symlink():
                summary["skipped"]["symlink"] += 1
                continue
            try:
                size = candidate.lstat().st_size
            except OSError:
                summary["skipped"]["alreadyGone"] += 1
                continue
            if row.get("registered", True) is False:
                _revalidate_legacy_candidate(row)
            if not args.dry_run:
                try:
                    candidate.unlink()
                except OSError:
                    summary["skipped"]["alreadyGone"] += 1
                    continue
                # The row stays: history, attribution, and the delivery ledger
                # must outlive the bytes. The availability watcher would mark
                # this anyway; doing it here keeps the library honest instantly.
                if row.get("registered", True):
                    conn.execute(
                        """
                        UPDATE render_artifacts
                        SET availability = 'missing',
                            missing_since = COALESCE(missing_since, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                            ready_to_post = 0
                        WHERE id = ?
                        """,
                        (row["id"],),
                    )
                    conn.commit()
            summary["removed"][row["tier"]] += 1
            summary["bytesFreed"] += size
            projected_free_bytes += size
    finally:
        conn.close()

    summary["freeBytesAfter"] = free_bytes(render_dir)
    effective_free_bytes = (
        summary["freeBytesBefore"] + summary["bytesFreed"]
        if args.dry_run
        else summary["freeBytesAfter"]
    )
    if args.dry_run:
        summary["projectedFreeBytesAfter"] = effective_free_bytes
    if effective_free_bytes < target_free:
        summary["shortfallBytes"] = target_free - effective_free_bytes
        if include_undelivered_pipeline is None:
            summary["note"] = (
                "target not reached; every remaining render is live and undelivered. "
                "Deliver or archive them before more space can be reclaimed."
            )
        else:
            summary["note"] = (
                "target not reached; every remaining render is outside the enabled reclaim tiers."
            )
    return summary


def main() -> int:
    args = parse_args()
    try:
        print(json.dumps(reclaim(args), ensure_ascii=False, sort_keys=True))
    except Exception as error:  # noqa: BLE001 - operator-facing tool
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False, sort_keys=True), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
