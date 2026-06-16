#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any


ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app.neural_virality import score_video_neural_virality  # noqa: E402


def _read_json_arg(value: str) -> dict[str, Any]:
    if not value:
        return {}
    candidate = Path(value)
    if candidate.exists():
        return json.loads(candidate.read_text(encoding="utf-8"))
    parsed = json.loads(value)
    return parsed if isinstance(parsed, dict) else {}


def main() -> int:
    parser = argparse.ArgumentParser(description="Score a rendered short-form video with the neural virality scorer.")
    parser.add_argument("--video", required=True, help="Path to the rendered video file.")
    parser.add_argument("--script", default="", help="Script or transcript text for hook/reaction features.")
    parser.add_argument("--script-file", default="", help="Optional path to a script text file.")
    parser.add_argument("--plan-json", default="", help="Optional plan JSON string or file path.")
    parser.add_argument("--metadata-json", default="", help="Optional metadata JSON string or file path.")
    parser.add_argument("--output-dir", default="", help="Optional output directory for the report JSON.")
    parser.add_argument("--no-write-report", action="store_true", help="Print the report without writing a report file.")
    args = parser.parse_args()

    script = args.script
    if args.script_file:
        script = Path(args.script_file).read_text(encoding="utf-8", errors="ignore")

    plan = _read_json_arg(args.plan_json) if args.plan_json else None
    metadata = _read_json_arg(args.metadata_json) if args.metadata_json else {}
    report = score_video_neural_virality(
        args.video,
        script=script,
        plan=plan,
        metadata=metadata,
        output_dir=Path(args.output_dir) if args.output_dir else None,
        write_report=not args.no_write_report,
    )
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
