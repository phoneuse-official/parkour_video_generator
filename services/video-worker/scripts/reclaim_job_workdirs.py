from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.db import init_db  # noqa: E402
from app.config import RUNTIME_DIR  # noqa: E402
from app.storage_cleanup import (  # noqa: E402
    JOB_CACHE_RECLAIM_MAX_CANDIDATES,
    JOB_CACHE_RECLAIM_MAX_DETAILS,
    JOB_CACHE_RECLAIM_MIN_FREE_PERCENT,
    reclaim_job_workdirs_under_pressure,
)


STATE_PATH = RUNTIME_DIR / "job-cache-reclaimer-state.json"


def _read_cursor() -> int:
    try:
        payload = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        return max(0, int(payload.get("lastRowId") or 0))
    except (OSError, TypeError, ValueError, json.JSONDecodeError):
        return 0


def _write_cursor(value: int) -> None:
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    staged = STATE_PATH.with_name(f".{STATE_PATH.name}.{os.getpid()}.tmp")
    staged.write_text(
        json.dumps({"lastRowId": max(0, int(value))}, separators=(",", ":")),
        encoding="utf-8",
    )
    staged.replace(STATE_PATH)


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Reclaim completed video-worker caches under disk pressure while "
            "honoring the authoritative job-dir reclaim verdict."
        )
    )
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--min-free-percent",
        type=float,
        default=JOB_CACHE_RECLAIM_MIN_FREE_PERCENT,
    )
    parser.add_argument("--max-candidates", type=int, default=JOB_CACHE_RECLAIM_MAX_CANDIDATES)
    parser.add_argument("--max-details", type=int, default=JOB_CACHE_RECLAIM_MAX_DETAILS)
    args = parser.parse_args()

    init_db()
    result = reclaim_job_workdirs_under_pressure(
        dry_run=bool(args.dry_run),
        min_free_percent=float(args.min_free_percent),
        after_rowid=_read_cursor(),
        max_candidates=int(args.max_candidates),
        max_details=int(args.max_details),
    )
    if not bool(args.dry_run):
        _write_cursor(int(result.get("lastRowId") or 0))
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
