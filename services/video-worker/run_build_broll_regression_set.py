from __future__ import annotations

import argparse
import json
from pathlib import Path

from app.broll_regression_set import build_broll_regression_manifest


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build a deterministic, stratified B-roll regression manifest."
    )
    parser.add_argument("--db", required=True, help="Path to render-artifacts.sqlite")
    parser.add_argument(
        "--worker-db",
        help="Optional video-worker.sqlite used to attach source and work-dir paths",
    )
    parser.add_argument("--output", required=True, help="Output manifest JSON")
    parser.add_argument("--target", type=int, default=30)
    parser.add_argument(
        "--artifact-root",
        action="append",
        default=[],
        help="Local generated root used to remap /data/.../generated paths",
    )
    parser.add_argument(
        "--require-replay-ready",
        action="store_true",
        help="Exclude artifacts whose MP4 is unavailable on this host",
    )
    parser.add_argument(
        "--require-source-replay-ready",
        action="store_true",
        help="Exclude artifacts whose worker source video is unavailable on this host",
    )
    parser.add_argument("--preferred-pipeline", default="remix")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    manifest = build_broll_regression_manifest(
        args.db,
        target_count=args.target,
        artifact_roots=args.artifact_root,
        worker_database_path=args.worker_db,
        require_replay_ready=args.require_replay_ready,
        require_source_replay_ready=args.require_source_replay_ready,
        preferred_pipeline=args.preferred_pipeline,
    )
    output = Path(args.output).expanduser()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(json.dumps({"output": str(output.resolve()), **manifest["summary"]}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
