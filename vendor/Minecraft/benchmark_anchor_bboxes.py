#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--env-file", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--models", required=True, help="Comma-separated primary models to benchmark")
    parser.add_argument("--fallback-models", default="")
    parser.add_argument("--sample-every-sec", type=float, default=2.0)
    parser.add_argument("--analysis-sample-every-sec", type=float, default=2.0)
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--batch-workers", type=int, default=3)
    parser.add_argument("--chunk-window-sec", type=float, default=0.0)
    parser.add_argument("--chunk-overlap-sec", type=float, default=0.5)
    parser.add_argument("--target-height", type=int, default=540)
    parser.add_argument("--request-timeout-sec", type=int, default=75)
    parser.add_argument("--max-retries", type=int, default=2)
    parser.add_argument("--retry-backoff-sec", type=float, default=4.0)
    parser.add_argument("--temperature", type=float, default=0.0)
    parser.add_argument("--top-p", type=float, default=0.0)
    return parser.parse_args()


def run(cmd: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, check=True, text=True, capture_output=True)


def compact_error(exc: Exception) -> str:
    if isinstance(exc, subprocess.CalledProcessError):
        parts = [str(exc)]
        stderr = (exc.stderr or "").strip()
        stdout = (exc.stdout or "").strip()
        if stderr:
            parts.append(stderr[-1500:])
        elif stdout:
            parts.append(stdout[-1500:])
        return "\n".join(parts)
    return str(exc)


def env_value(env_file: Path, key: str) -> str:
    result = run(
        [
            "/bin/zsh",
            "-lc",
            f'set -a; source "{env_file}"; set +a; printf "%s" "${key}"',
        ]
    )
    return result.stdout


def parse_plan_metrics(path: Path) -> dict[str, object]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    rows = payload.get("frames", [])
    keep_rows = [row for row in rows if str(row.get("action")) == "keep_bbox" and isinstance(row.get("bbox_norm"), dict)]
    full_green_rows = [row for row in rows if str(row.get("action")) == "full_green"]
    confidences = [float(row.get("confidence", 0.0)) for row in rows]
    widths = [float(row["bbox_norm"]["w"]) for row in keep_rows]
    heights = [float(row["bbox_norm"]["h"]) for row in keep_rows]
    invalid_bbox_rows = [
        row
        for row in keep_rows
        if float(row["bbox_norm"].get("w", 0.0)) <= 0.01 or float(row["bbox_norm"].get("h", 0.0)) <= 0.01
    ]
    return {
        "frames": len(rows),
        "keep_bbox_frames": len(keep_rows),
        "full_green_frames": len(full_green_rows),
        "invalid_bbox_frames": len(invalid_bbox_rows),
        "avg_confidence": round(sum(confidences) / len(confidences), 3) if confidences else 0.0,
        "avg_bbox_width": round(sum(widths) / len(widths), 4) if widths else 0.0,
        "avg_bbox_height": round(sum(heights) / len(heights), 4) if heights else 0.0,
    }


def main() -> int:
    args = parse_args()
    original = Path(args.original)
    env_file = Path(args.env_file)
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    api_base = env_value(env_file, "HEYTOKEN_API_BASE")
    api_key = env_value(env_file, "HEYTOKEN_API_KEY")
    if not api_base or not api_key:
        raise RuntimeError("Missing HEYTOKEN_API_BASE or HEYTOKEN_API_KEY in env file.")

    summary: dict[str, object] = {
        "original": str(original),
        "temperature": args.temperature,
        "top_p": args.top_p,
        "chunk_window_sec": args.chunk_window_sec,
        "chunk_overlap_sec": args.chunk_overlap_sec,
        "models": [],
    }
    for raw_model in [part.strip() for part in args.models.split(",") if part.strip()]:
        safe_name = raw_model.replace("/", "__").replace("*", "_")
        plan_path = output_dir / f"{safe_name}_plan.json"
        frames_dir = output_dir / f"{safe_name}_frames"
        cmd = [
            str(Path(sys.executable).resolve()),
            str(SCRIPT_DIR / "plan_case_only_with_gemini.py"),
            "--original",
            str(original),
            "--output",
            str(plan_path),
            "--frames-dir",
            str(frames_dir),
            "--api-base",
            api_base,
            "--api-key",
            api_key,
            "--model",
            raw_model,
            "--fallback-models",
            args.fallback_models,
            "--sample-every-sec",
            str(args.sample_every_sec),
            "--analysis-sample-every-sec",
            str(args.analysis_sample_every_sec),
            "--batch-size",
            str(args.batch_size),
            "--batch-workers",
            str(args.batch_workers),
            "--chunk-window-sec",
            str(args.chunk_window_sec),
            "--chunk-overlap-sec",
            str(args.chunk_overlap_sec),
            "--target-height",
            str(args.target_height),
            "--request-timeout-sec",
            str(args.request_timeout_sec),
            "--max-retries",
            str(args.max_retries),
            "--retry-backoff-sec",
            str(args.retry_backoff_sec),
            "--temperature",
            str(args.temperature),
            "--top-p",
            str(args.top_p),
        ]
        started = time.time()
        result: dict[str, object] = {"model": raw_model, "output": str(plan_path)}
        try:
            run(cmd)
            result["elapsed_sec"] = round(time.time() - started, 2)
            result["metrics"] = parse_plan_metrics(plan_path)
            result["status"] = "ok"
        except Exception as exc:
            result["elapsed_sec"] = round(time.time() - started, 2)
            result["status"] = "error"
            result["error"] = compact_error(exc)
        summary["models"].append(result)

    summary_path = output_dir / "benchmark_summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(summary_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
