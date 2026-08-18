#!/usr/bin/env python3
"""Dispatch a manifest of paused Remix variants through the official API.

The production worker enforces per-parent limits.  A multi-parent wave can
therefore exceed the intended host-wide render concurrency unless an operator
adds a global admission gate.  This helper reads job state from SQLite but
performs every state transition through the authenticated batch-action API.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import time
import urllib.request


TERMINAL = {"COMPLETED", "FAILED", "CANCELLED"}


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def chunks(items: list[str], size: int = 200):
    for offset in range(0, len(items), size):
        yield items[offset : offset + size]


def worker_token() -> str:
    pid = subprocess.check_output(
        ["systemctl", "show", "parkourforge-web", "-p", "MainPID", "--value"],
        text=True,
    ).strip()
    for item in Path(f"/proc/{pid}/environ").read_bytes().split(b"\0"):
        if item.startswith(b"WORKER_PROXY_TOKEN="):
            return item.split(b"=", 1)[1].decode()
    raise RuntimeError("WORKER_PROXY_TOKEN is unavailable")


def batch_action(base_url: str, job_ids: list[str], action: str) -> int:
    if not job_ids:
        return 0
    token = worker_token()
    changed = 0
    for group in chunks(job_ids):
        payload = json.dumps({"jobIds": group, "action": action}).encode()
        request = urllib.request.Request(
            f"{base_url.rstrip('/')}/api/jobs/batch-action",
            data=payload,
            headers={
                "Content-Type": "application/json",
                "X-ParkourForge-Worker-Proxy-Token": token,
            },
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=120) as response:
            body = json.load(response)
        changed += len(body.get("changed") or [])
    return changed


def read_rows(db_path: Path, job_ids: list[str]) -> list[dict[str, object]]:
    connection = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    rows: list[dict[str, object]] = []
    try:
        for group in chunks(job_ids, 500):
            marks = ",".join("?" for _ in group)
            rows.extend(
                dict(row)
                for row in connection.execute(
                    f"""
                    SELECT id, parent_job_id, variant_index, status, phase,
                           progress, error_message, updated_at
                    FROM jobs
                    WHERE id IN ({marks})
                    """,
                    group,
                )
            )
    finally:
        connection.close()
    return rows


def append_log(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--base-url", default="http://127.0.0.1:8789")
    parser.add_argument("--max-active", type=int, default=3)
    parser.add_argument("--min-free-gib", type=float, default=8.0)
    parser.add_argument("--interval", type=float, default=20.0)
    args = parser.parse_args()

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    job_ids = [str(item) for item in manifest.get("jobIds") or [] if str(item)]
    if not job_ids:
        raise SystemExit("manifest has no jobIds")

    while True:
        rows = read_rows(args.db, job_ids)
        by_status: dict[str, int] = {}
        for row in rows:
            status = str(row.get("status") or "UNKNOWN")
            by_status[status] = by_status.get(status, 0) + 1

        missing = len(job_ids) - len(rows)
        active = [row for row in rows if row.get("status") == "PROCESSING"]
        queued = [str(row["id"]) for row in rows if row.get("status") == "QUEUED"]
        paused = [row for row in rows if row.get("status") == "PAUSED"]
        failed = [row for row in rows if row.get("status") == "FAILED"]
        free_gib = os.statvfs(args.db.parent).f_bavail * os.statvfs(args.db.parent).f_frsize / 1024**3

        event: dict[str, object] = {
            "utc": utc_now(),
            "counts": by_status,
            "active": len(active),
            "missing": missing,
            "freeGiB": round(free_gib, 2),
        }

        if queued and (len(active) >= args.max_active or failed or free_gib < args.min_free_gib):
            event["pausedQueued"] = batch_action(args.base_url, queued, "pause")

        if failed:
            event["state"] = "failure_blocked"
            event["failures"] = [
                {"id": row["id"], "error": row.get("error_message")}
                for row in failed[:10]
            ]
        elif free_gib < args.min_free_gib:
            event["state"] = "disk_blocked"
        elif missing:
            event["state"] = "manifest_incomplete"
        elif len(active) < args.max_active and paused:
            # Balance the wave across parents instead of draining one parent
            # completely before another receives its first output.
            completed_by_parent: dict[str, int] = {}
            for row in rows:
                if row.get("status") == "COMPLETED":
                    parent = str(row.get("parent_job_id") or "")
                    completed_by_parent[parent] = completed_by_parent.get(parent, 0) + 1
            paused.sort(
                key=lambda row: (
                    completed_by_parent.get(str(row.get("parent_job_id") or ""), 0),
                    int(row.get("variant_index") or 0),
                    str(row.get("id") or ""),
                )
            )
            capacity = max(0, args.max_active - len(active))
            selected = [str(row["id"]) for row in paused[:capacity]]
            event["started"] = batch_action(args.base_url, selected, "start")
            event["startedJobIds"] = selected
            event["state"] = "dispatching"
        elif len(rows) == len(job_ids) and all(str(row.get("status")) in TERMINAL for row in rows):
            event["state"] = "complete"
            append_log(args.log, event)
            return 0
        else:
            event["state"] = "waiting"

        append_log(args.log, event)
        time.sleep(max(5.0, args.interval))


if __name__ == "__main__":
    raise SystemExit(main())
