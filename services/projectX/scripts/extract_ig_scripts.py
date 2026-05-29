#!/usr/bin/env python3
"""
Extract scripts from Instagram reel URLs.

Usage:
    # From a text file (one URL per line):
    python3 scripts/extract_ig_scripts.py --urls-file reel_urls.txt

    # Or pass URLs directly:
    python3 scripts/extract_ig_scripts.py URL1 URL2 URL3 ...

What it does:
1. Downloads each reel video with yt-dlp
2. Transcribes audio with faster_whisper (small.en model)
3. Claude structures the transcript into scene JSON
4. Saves to runtime/script_examples/<video_id>.json
5. Deletes the downloaded video

The resulting JSON files become few-shot examples in script generation.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(ROOT))

from app.comfly_client import chat_completion, extract_text, ComflyError
from app.config import CODEX_ASR_PYTHON, RUNTIME_DIR

SCRIPT_EXAMPLES_DIR = RUNTIME_DIR / "script_examples"
ASR_PYTHON = CODEX_ASR_PYTHON

_ASR_SNIPPET = """
import sys
from faster_whisper import WhisperModel
video_path = sys.argv[1]
model = WhisperModel("small.en", device="auto", compute_type="int8")
segments, _ = model.transcribe(video_path, beam_size=1, language="en", word_timestamps=False)
print(" ".join(seg.text.strip() for seg in segments))
"""


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("urls", nargs="*", help="Reel URLs to process")
    parser.add_argument("--urls-file", help="Text file with one URL per line")
    parser.add_argument("--keep-videos", action="store_true")
    return parser.parse_args()


def _download_reel(url: str, output_dir: Path) -> Path | None:
    """Download a single reel. Returns video path or None on failure."""
    cmd = [
        "yt-dlp",
        "--output", str(output_dir / "%(id)s.%(ext)s"),
        "--format", "mp4/best[ext=mp4]/best",
        "--no-warnings",
        "--quiet",
        "--no-write-description",
        "--no-write-info-json",
        url,
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode not in (0, 1):
        print(f"  [yt-dlp] Failed ({result.returncode}): {result.stderr[:200]}")
        return None

    videos = list(output_dir.glob("*.mp4")) + list(output_dir.glob("*.webm")) + list(output_dir.glob("*.mkv"))
    return videos[0] if videos else None


def _transcribe(video_path: Path) -> str:
    result = subprocess.run(
        [str(ASR_PYTHON), "-c", _ASR_SNIPPET, str(video_path)],
        capture_output=True, text=True, timeout=120,
    )
    if result.returncode != 0:
        print(f"  [asr] Error: {result.stderr[:200]}")
        return ""
    return result.stdout.strip()


def _structure(transcript: str, video_id: str) -> dict | None:
    if not transcript or len(transcript) < 30:
        return None

    system = (
        "You analyze viral short-form video transcripts (TikTok/Instagram Reels style) "
        "and extract structured scripts. Return ONLY valid JSON — no markdown fences, no explanation.\n"
        'Schema:\n{\n  "source_id": "<video_id>",\n  "topic_summary": "<one sentence>",\n'
        '  "hook": "<opening hook line>",\n  "scenes": [\n'
        '    {\n      "scene_number": 1,\n      "speaker": "stewie|peter|both",\n'
        '      "line": "<line>",\n      "purpose": "<curiosity hook|deepen curiosity|ask the real question'
        '|explain the shift|deliver the insight|natural bridge reaction|close with CTA>",\n'
        '      "beat": "<emotional beat>"\n    }\n  ],\n'
        '  "cta": "<cta or null>",\n  "total_scenes": 0,\n'
        '  "style_notes": "<what makes it work — hook type, pacing, structure>"\n}'
    )

    messages = [
        {"role": "user", "content": (
            f"Raw transcript from a viral Instagram Reel (id: {video_id}):\n\n---\n{transcript}\n---\n\n"
            "Structure this into the scene JSON format. Infer speaker as stewie or peter based on "
            "natural dialogue structure (questions → stewie, answers/payoffs → peter)."
        )},
    ]

    try:
        response = chat_completion(model="claude-sonnet-4-6", messages=messages, temperature=0.0)
        raw = extract_text(response).strip()
        if raw.startswith("```"):
            parts = raw.split("```")
            raw = parts[1] if len(parts) > 1 else raw
            if raw.startswith("json"):
                raw = raw[4:]
        data = json.loads(raw.strip())
        # Claude sometimes returns a single-item array
        if isinstance(data, list):
            data = data[0] if data else {}
        data["source_id"] = video_id
        return data
    except (ComflyError, json.JSONDecodeError, KeyError) as exc:
        print(f"  [claude] Failed: {exc}")
        return None


def main() -> None:
    args = parse_args()

    urls: list[str] = list(args.urls)
    if args.urls_file:
        file_path = Path(args.urls_file)
        urls += [line.strip() for line in file_path.read_text().splitlines() if line.strip() and not line.startswith("#")]

    if not urls:
        print("No URLs provided. Pass reel URLs as arguments or use --urls-file.")
        sys.exit(1)

    if not ASR_PYTHON.exists():
        print(f"ERROR: ASR python not found at {ASR_PYTHON}")
        sys.exit(1)

    SCRIPT_EXAMPLES_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Processing {len(urls)} reel(s) → {SCRIPT_EXAMPLES_DIR}/\n")

    success = 0
    for i, url in enumerate(urls, 1):
        print(f"[{i}/{len(urls)}] {url}")

        with tempfile.TemporaryDirectory(prefix="ig_reel_") as tmp_str:
            tmp_dir = Path(tmp_str)

            # Download
            video_path = _download_reel(url, tmp_dir)
            if not video_path:
                print("  Skipped — download failed.\n")
                continue

            video_id = video_path.stem
            out_path = SCRIPT_EXAMPLES_DIR / f"{video_id}.json"

            if out_path.exists():
                print(f"  Already extracted ({video_id}), skipping.\n")
                success += 1
                continue

            # Transcribe
            transcript = _transcribe(video_path)
            if not transcript:
                print("  Skipped — empty transcript.\n")
                continue

            print(f"  Transcript: {transcript[:120]}…")

            # Structure
            structured = _structure(transcript, video_id)
            if structured:
                structured["raw_transcript"] = transcript
                out_path.write_text(json.dumps(structured, indent=2, ensure_ascii=False))
                print(f"  Saved → {out_path.name} ({structured.get('total_scenes', '?')} scenes)")
                success += 1
            else:
                # Save raw only
                out_path.write_text(json.dumps({"source_id": video_id, "raw_transcript": transcript}, indent=2))
                print(f"  Saved raw transcript → {out_path.name}")
                success += 1

        print()
        time.sleep(0.3)

    examples = sorted(SCRIPT_EXAMPLES_DIR.glob("*.json"))
    print(f"Done. {success}/{len(urls)} processed. Library: {len(examples)} total examples.")


if __name__ == "__main__":
    main()
