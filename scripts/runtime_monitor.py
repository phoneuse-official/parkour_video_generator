#!/usr/bin/env python3
"""Append bounded production queue snapshots to a JSONL operations log."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import sqlite3
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path


STOP = False


def stop(_signum: int, _frame: object) -> None:
    global STOP
    STOP = True


def process_count(pattern: str) -> int:
    result = subprocess.run(
        ["pgrep", "-fc", pattern],
        check=False,
        capture_output=True,
        text=True,
    )
    try:
        return int(result.stdout.strip() or "0")
    except ValueError:
        return 0


def rows(connection: sqlite3.Connection, sql: str, params: tuple[object, ...] = ()) -> list[dict[str, object]]:
    return [dict(row) for row in connection.execute(sql, params).fetchall()]


def snapshot(db_path: Path, release_link: Path, job_id: str | None) -> dict[str, object]:
    connection = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=10)
    connection.row_factory = sqlite3.Row
    try:
        live = rows(
            connection,
            """
            SELECT id, status, phase, progress, updated_at, parent_job_id,
                   variant_index, pipeline, company_id, request_key
              FROM jobs
             WHERE status IN ('QUEUED', 'PROCESSING')
             ORDER BY created_at
            """,
        )
        target = []
        children: list[dict[str, object]] = []
        if job_id:
            target = rows(
                connection,
                """
                SELECT id, status, phase, progress, updated_at, final_path,
                       error_message, fanout_state, fanout_blocked_reason
                  FROM jobs WHERE id = ?
                """,
                (job_id,),
            )
            children = rows(
                connection,
                """
                SELECT status, COUNT(*) AS count
                  FROM jobs WHERE parent_job_id = ? GROUP BY status ORDER BY status
                """,
                (job_id,),
            )
        goals = rows(
            connection,
            """
            SELECT request_key, company_id, goal_target, goal_status,
                   SUM(CASE WHEN status='COMPLETED' THEN 1 ELSE 0 END) AS completed,
                   SUM(CASE WHEN status='FAILED' THEN 1 ELSE 0 END) AS failed,
                   SUM(CASE WHEN status='PAUSED' THEN 1 ELSE 0 END) AS paused,
                   SUM(CASE WHEN status IN ('QUEUED','PROCESSING') THEN 1 ELSE 0 END) AS live
              FROM jobs
             WHERE goal_target IS NOT NULL
             GROUP BY request_key, company_id, goal_target, goal_status
             ORDER BY request_key
            """,
        )
    finally:
        connection.close()

    usage = shutil.disk_usage(db_path.parent)
    return {
        "utc": datetime.now(timezone.utc).isoformat(),
        "release": os.path.basename(os.path.realpath(release_link)),
        "target": target,
        "children": children,
        "live": live,
        "goals": goals,
        "ffmpeg": process_count("[f]fmpeg"),
        "disk_free_bytes": usage.free,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--release-link", type=Path, default=Path("/opt/parkourforge-current"))
    parser.add_argument("--job-id")
    parser.add_argument("--interval", type=float, default=30.0)
    args = parser.parse_args()
    args.log.parent.mkdir(parents=True, exist_ok=True)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    while not STOP:
        try:
            item = snapshot(args.db, args.release_link, args.job_id)
        except Exception as exc:  # Monitoring must survive transient database/deploy races.
            item = {
                "utc": datetime.now(timezone.utc).isoformat(),
                "monitor_error": f"{type(exc).__name__}: {exc}",
            }
        line = json.dumps(item, ensure_ascii=False, separators=(",", ":"))
        with args.log.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")
            handle.flush()
        print(line, flush=True)
        deadline = time.monotonic() + max(args.interval, 1.0)
        while not STOP and time.monotonic() < deadline:
            time.sleep(min(1.0, deadline - time.monotonic()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
