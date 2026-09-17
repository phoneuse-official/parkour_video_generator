#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
from pathlib import Path

from gemini_video_api import chat_completion, extract_json, model_sequence, prepare_video_for_upload, upload_file


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--processed", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--api-base", required=True)
    parser.add_argument("--api-key", required=True)
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--request-timeout-sec", type=int, default=240)
    parser.add_argument("--max-retries", type=int, default=3)
    parser.add_argument("--retry-backoff-sec", type=float, default=4.0)
    parser.add_argument("--max-upload-mb", type=float, default=19.0)
    parser.add_argument("--force-prepare", action="store_true")
    parser.add_argument("--prepared-height", type=int, default=540)
    parser.add_argument("--prepared-fps", type=int, default=12)
    return parser.parse_args()


def build_prompt(original_url: str, processed_url: str) -> list[dict[str, object]]:
    intro = (
        "You are the final video QA gate for a reel repackaging system. "
        "You will receive two FULL videos: the original source reel and the processed case_only_green output. "
        "Judge the processed video against this goal: keep only the real material/content window from the original; "
        "everything else should be pure chroma green; the processed video must not leak Minecraft background, source subtitles, stickers, highlight bars, or cartoon characters. "
        "Important: only call something material_missing if the original truly contains a distinct material/content window in that time range. "
        "If the original only shows Minecraft gameplay, cartoon characters, source subtitles, or transition noise with no real content window, then a full-green processed result is correct and must not be penalized. "
        "Conversely, any tiny isolated gameplay patch, fragment, or sliver retained in the processed output is a failure, not a valid keep. "
        "Use temporal reasoning across the whole videos. Do not act like these are isolated frames. "
        "Return strict JSON only with this schema: "
        '{"pass":true,"score":0,"summary":"short","issues":[{"type":"material_missing|over_crop|source_subtitle_leak|character_leak|layout_jump|background_leak|material_unreadable|wrong_full_green|other",'
        '"severity":"low|medium|high","start_sec":0.0,"end_sec":1.0,"details":"short","recommended_fix":"short"}],'
        '"strengths":["short"],"gate_reasons":["short"]}. '
        "Be strict: if main material disappears, becomes unreadable, or if subtitle/character contamination remains for any meaningful stretch, fail the video."
    )
    return [
        {"type": "text", "text": intro},
        {"type": "text", "text": "Original reference video:"},
        {"type": "image_url", "image_url": {"url": original_url}},
        {"type": "text", "text": "Processed output video to judge:"},
        {"type": "image_url", "image_url": {"url": processed_url}},
    ]


def main() -> int:
    args = parse_args()
    original = Path(args.original)
    processed = Path(args.processed)
    output = Path(args.output)
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)

    print(f"[video-review] prepare original {original}", flush=True)
    original_prep = prepare_video_for_upload(
        original,
        work_dir / "original",
        args.max_upload_mb,
        force_prepare=args.force_prepare,
        prepared_height=args.prepared_height,
        prepared_fps=args.prepared_fps,
    )
    print(f"[video-review] prepare processed {processed}", flush=True)
    processed_prep = prepare_video_for_upload(
        processed,
        work_dir / "processed",
        args.max_upload_mb,
        force_prepare=args.force_prepare,
        prepared_height=args.prepared_height,
        prepared_fps=args.prepared_fps,
    )
    print(
        f"[video-review] upload original {original_prep['prepared']} size_mb={float(original_prep['size_bytes']) / (1024 * 1024):.2f}",
        flush=True,
    )
    original_upload = upload_file(Path(original_prep["prepared"]), args.api_base, args.api_key, timeout_sec=args.request_timeout_sec)
    print(f"[video-review] original url={original_upload['url']}", flush=True)
    print(
        f"[video-review] upload processed {processed_prep['prepared']} size_mb={float(processed_prep['size_bytes']) / (1024 * 1024):.2f}",
        flush=True,
    )
    processed_upload = upload_file(Path(processed_prep["prepared"]), args.api_base, args.api_key, timeout_sec=args.request_timeout_sec)
    print(f"[video-review] processed url={processed_upload['url']}", flush=True)
    models = model_sequence(args.model, args.fallback_models)

    print(f"[video-review] request models={','.join(models)}", flush=True)
    raw_text = chat_completion(
        build_prompt(original_upload["url"], processed_upload["url"]),
        args.api_base,
        args.api_key,
        models,
        request_timeout_sec=args.request_timeout_sec,
        max_retries=args.max_retries,
        retry_backoff_sec=args.retry_backoff_sec,
    )
    raw_path = output.with_suffix(".raw.txt")
    raw_path.write_text(raw_text, encoding="utf-8")
    print(f"[video-review] wrote raw {raw_path}", flush=True)
    parsed = extract_json(raw_text)
    parsed["source_video"] = str(original)
    parsed["processed_video"] = str(processed)
    parsed["original_analysis_video"] = original_prep
    parsed["processed_analysis_video"] = processed_prep
    parsed["original_upload"] = original_upload
    parsed["processed_upload"] = processed_upload
    output.write_text(json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
    print(output)
    print(parsed.get("score", 0))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
