from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.db import init_db  # noqa: E402
from app.storage_cleanup import cleanup_runtime_storage  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Clean video-worker runtime caches while preserving downloadable final MP4 files.")
    parser.add_argument("--dry-run", action="store_true", help="Report what would be removed without deleting files.")
    parser.add_argument("--skip-completed", action="store_true", help="Do not clean completed job caches.")
    parser.add_argument("--skip-orphans", action="store_true", help="Do not remove orphan job directories.")
    parser.add_argument(
        "--respect-root-grace",
        action="store_true",
        help="Keep recently completed root jobs so batch variants can still be created.",
    )
    args = parser.parse_args()

    init_db()
    result = cleanup_runtime_storage(
        dry_run=bool(args.dry_run),
        clean_completed=not bool(args.skip_completed),
        clean_orphans=not bool(args.skip_orphans),
        ignore_root_grace=not bool(args.respect_root_grace),
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
