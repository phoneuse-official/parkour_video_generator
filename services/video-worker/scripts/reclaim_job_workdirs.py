from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.db import init_db  # noqa: E402
from app.storage_cleanup import (  # noqa: E402
    JOB_CACHE_RECLAIM_MIN_FREE_PERCENT,
    reclaim_job_workdirs_under_pressure,
)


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
    args = parser.parse_args()

    init_db()
    result = reclaim_job_workdirs_under_pressure(
        dry_run=bool(args.dry_run),
        min_free_percent=float(args.min_free_percent),
    )
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
