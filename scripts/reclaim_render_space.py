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
  3. (stop)      — everything else is refused; the script exits with what it freed
                   and reports the shortfall rather than touching live work

Nothing outside RENDER_DIR is considered, symlinks are never followed, and the
registry row is marked `missing` (never deleted) so history and attribution
survive the file going away.

Usage:
  reclaim_render_space.py --target-free-gb 40 [--dry-run] [--delivered-min-age-days 7]
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import sys
from pathlib import Path

DEFAULT_RENDER_DIR = Path("/data/parkourforge/generated/renders")
DEFAULT_DB = Path("/data/parkourforge/generated/history/render-artifacts.sqlite")
DEFAULT_DELIVERED_MIN_AGE_DAYS = 7


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--render-dir", type=Path, default=DEFAULT_RENDER_DIR)
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--target-free-gb", type=float, required=True,
                        help="Stop as soon as this much free space exists on the render filesystem.")
    parser.add_argument("--delivered-min-age-days", type=int, default=DEFAULT_DELIVERED_MIN_AGE_DAYS,
                        help="A delivered render must be at least this old before it is reclaimable.")
    parser.add_argument("--dry-run", action="store_true")
    return parser.parse_args()


def free_bytes(path: Path) -> int:
    usage = shutil.disk_usage(path)
    return usage.free


def candidates(conn: sqlite3.Connection, render_dir: Path, delivered_min_age_days: int) -> list[dict]:
    """Tier 1 then tier 2, each oldest-first. Live undelivered rows are never returned."""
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
    return rows


def reclaim(args: argparse.Namespace) -> dict:
    render_dir = args.render_dir.resolve(strict=False)
    if not render_dir.is_dir():
        raise RuntimeError(f"render dir is not a directory: {render_dir}")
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
    if summary["freeBytesBefore"] >= target_free:
        summary["freeBytesAfter"] = summary["freeBytesBefore"]
        summary["note"] = "already at or above the free-space target; nothing reclaimed"
        return summary

    conn = sqlite3.connect(str(args.db), timeout=30)
    conn.execute("PRAGMA busy_timeout=30000")
    try:
        for row in candidates(conn, render_dir, args.delivered_min_age_days):
            if free_bytes(render_dir) >= target_free:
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
            if not args.dry_run:
                try:
                    candidate.unlink()
                except OSError:
                    summary["skipped"]["alreadyGone"] += 1
                    continue
                # The row stays: history, attribution, and the delivery ledger
                # must outlive the bytes. The availability watcher would mark
                # this anyway; doing it here keeps the library honest instantly.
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
    finally:
        conn.close()

    summary["freeBytesAfter"] = free_bytes(render_dir)
    if summary["freeBytesAfter"] < target_free:
        summary["shortfallBytes"] = target_free - summary["freeBytesAfter"]
        summary["note"] = (
            "target not reached; every remaining render is live and undelivered. "
            "Deliver or archive them before more space can be reclaimed."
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
