#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
from pathlib import Path

from gemini_video_api import chat_completion, extract_json, model_sequence, prepare_video_for_upload, upload_file


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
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
    parser.add_argument("--temperature", type=float, default=0.0)
    parser.add_argument("--top-p", type=float, default=0.0)
    return parser.parse_args()


def build_prompt(video_url: str) -> list[dict[str, object]]:
    intro = (
        "You are the video-understanding engine for a reel repackaging system. "
        "Analyze the FULL video temporally, not as isolated frames. "
        "The target system needs to separate these visual layers: "
        "1) the real material/content window, 2) Minecraft background, 3) source subtitles/stickers/highlight bars, 4) cartoon characters/hosts. "
        "Return strict JSON only with this schema: "
        '{"summary":"short overall summary",'
        '"global_findings":{"material_present":true,"minecraft_present":true,"source_subtitles_present":true,'
        '"characters_present":true,"shape_variety":"low|medium|high","primary_failure_risks":["short"]},'
        '"segments":[{"start_sec":0.0,"end_sec":1.0,"material_present":true,'
        '"material_shape":"rectangle|rounded|irregular|none|unknown","material_region":"center|top|bottom|left|right|full|mixed|unknown",'
        '"minecraft_visible":"none|partial|dominant|unknown","source_subtitle_pollution":"none|light|heavy|unknown",'
        '"character_pollution":"none|light|heavy|unknown","readability":"high|medium|low|none",'
        '"recommended_action":"keep_bbox|keep_bbox_raw|full_green|safe_card","risk":"low|medium|high","notes":"short"}],'
        '"anchor_hints":[{"time_sec":0.0,"material_present":true,"material_shape":"rectangle|rounded|irregular|none|unknown",'
        '"material_region":"center|top|bottom|left|right|full|mixed|unknown","recommended_action":"keep_bbox|keep_bbox_raw|full_green|safe_card",'
        '"notes":"short"}],'
        '"reviewer_notes":["short"]}. '
        "Rules: prefer fewer, meaningful segments over noisy micro-segments; use full_green when no real material should remain; "
        "call out sections where subtitles or characters contaminate the material edges; "
        "call out sections where the material changes shape or disappears."
    )
    return [
        {"type": "text", "text": intro},
        {"type": "text", "text": "Video to analyze:"},
        {"type": "image_url", "image_url": {"url": video_url}},
    ]


def main() -> int:
    args = parse_args()
    original = Path(args.original)
    output = Path(args.output)
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)

    print(f"[video-understanding] prepare {original}", flush=True)
    prep = prepare_video_for_upload(original, work_dir, args.max_upload_mb)
    print(
        f"[video-understanding] upload {prep['prepared']} size_mb={float(prep['size_bytes']) / (1024 * 1024):.2f}",
        flush=True,
    )
    upload = upload_file(Path(prep["prepared"]), args.api_base, args.api_key, timeout_sec=args.request_timeout_sec)
    print(f"[video-understanding] uploaded url={upload['url']}", flush=True)
    models = model_sequence(args.model, args.fallback_models)

    print(f"[video-understanding] request models={','.join(models)}", flush=True)
    raw_text = chat_completion(
        build_prompt(upload["url"]),
        args.api_base,
        args.api_key,
        models,
        temperature=args.temperature,
        top_p=args.top_p,
        request_timeout_sec=args.request_timeout_sec,
        max_retries=args.max_retries,
        retry_backoff_sec=args.retry_backoff_sec,
    )
    raw_path = output.with_suffix(".raw.txt")
    raw_path.write_text(raw_text, encoding="utf-8")
    print(f"[video-understanding] wrote raw {raw_path}", flush=True)
    parsed = extract_json(raw_text)
    parsed["source_video"] = str(original)
    parsed["analysis_video"] = prep
    parsed["uploaded_video"] = upload
    output.write_text(json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
    print(output)
    print(upload["url"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
