#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import re
import subprocess
from pathlib import Path
from typing import Any

from faster_whisper import WhisperModel


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--api-base", default="")
    parser.add_argument("--api-key", default="")
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="")
    parser.add_argument("--asr-model", default="small.en")
    parser.add_argument("--language", default="en")
    parser.add_argument("--device", default="auto")
    parser.add_argument("--compute-type", default="int8")
    parser.add_argument("--beam-size", type=int, default=1)
    parser.add_argument("--segment-mode", choices=["word", "phrase"], default="word")
    parser.add_argument("--max-words", type=int, default=4)
    parser.add_argument("--max-chars", type=int, default=26)
    parser.add_argument("--pause-threshold", type=float, default=0.22)
    parser.add_argument("--max-duration", type=float, default=0.95)
    parser.add_argument("--min-word-duration", type=float, default=0.18)
    parser.add_argument("--uppercase", action="store_true", default=True)
    return parser.parse_args()


def ffprobe_duration(path: Path) -> float:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    try:
        return float(result.stdout.strip())
    except ValueError:
        return 0.0


def extract_audio(original_path: Path, audio_path: Path) -> None:
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(original_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(audio_path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )


def clean_token(text: str) -> str:
    token = text.replace("\n", " ").replace("’", "'").replace("“", '"').replace("”", '"')
    token = re.sub(r"\s+", " ", token).strip()
    return token


def join_tokens(tokens: list[str], uppercase: bool) -> str:
    text = " ".join(token for token in tokens if token)
    text = re.sub(r"\s+([,.;:!?])", r"\1", text)
    text = re.sub(r"([(\[{])\s+", r"\1", text)
    text = re.sub(r"\s+([)\]}])", r"\1", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text.upper() if uppercase else text


def build_segments(
    words: list[dict[str, float | str]],
    *,
    max_words: int,
    max_chars: int,
    pause_threshold: float,
    max_duration: float,
    uppercase: bool,
) -> list[dict[str, Any]]:
    segments: list[dict[str, Any]] = []
    current_tokens: list[str] = []
    current_start = 0.0
    current_end = 0.0

    def flush() -> None:
        nonlocal current_tokens, current_start, current_end
        text = join_tokens(current_tokens, uppercase)
        if text:
            segments.append(
                {
                    "start": round(current_start, 3),
                    "end": round(max(current_start + 0.05, current_end), 3),
                    "text": text,
                }
            )
        current_tokens = []
        current_start = 0.0
        current_end = 0.0

    for item in words:
        token = clean_token(str(item["text"]))
        if not token:
            continue
        start = float(item["start"])
        end = max(start + 0.02, float(item["end"]))

        if not current_tokens:
            current_tokens = [token]
            current_start = start
            current_end = end
            continue

        gap = start - current_end
        candidate_tokens = [*current_tokens, token]
        candidate_text = join_tokens(candidate_tokens, uppercase)
        current_duration = end - current_start
        should_break = (
            gap > pause_threshold
            or len(candidate_tokens) > max_words
            or len(candidate_text) > max_chars
            or current_duration > max_duration
        )

        if should_break:
            flush()
            current_tokens = [token]
            current_start = start
            current_end = end
            continue

        current_tokens.append(token)
        current_end = end

    flush()
    return merge_adjacent_segments(segments)


def build_word_segments(
    words: list[dict[str, float | str]],
    *,
    min_word_duration: float,
    uppercase: bool,
) -> list[dict[str, Any]]:
    filtered: list[dict[str, float | str]] = []
    for item in words:
        token = clean_token(str(item["text"]))
        if not token:
            continue
        filtered.append(
            {
                "start": float(item["start"]),
                "end": max(float(item["start"]) + 0.02, float(item["end"])),
                "text": token,
            }
        )

    segments: list[dict[str, Any]] = []
    for index, item in enumerate(filtered):
        start = float(item["start"])
        natural_end = float(item["end"])
        next_start = float(filtered[index + 1]["start"]) if index + 1 < len(filtered) else None
        target_end = max(natural_end, start + min_word_duration)
        if next_start is not None:
            target_end = min(target_end, max(start + 0.05, next_start - 0.01))
        text = join_tokens([str(item["text"])], uppercase)
        if not text:
            continue
        segments.append(
            {
                "start": round(start, 3),
                "end": round(max(start + 0.05, target_end), 3),
                "text": text,
            }
        )
    return merge_adjacent_segments(segments)


def merge_adjacent_segments(segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not segments:
        return []
    merged = [segments[0].copy()]
    for segment in segments[1:]:
        current = merged[-1]
        gap = float(segment["start"]) - float(current["end"])
        if gap <= 0.08 and str(segment["text"]) == str(current["text"]):
            current["end"] = max(float(current["end"]), float(segment["end"]))
            continue
        merged.append(segment.copy())
    return merged


def transcribe_words(audio_path: Path, args: argparse.Namespace) -> tuple[list[dict[str, float | str]], dict[str, Any]]:
    model = WhisperModel(args.asr_model, device=args.device, compute_type=args.compute_type)
    segments, info = model.transcribe(
        str(audio_path),
        language=None if args.language == "auto" else args.language,
        beam_size=args.beam_size,
        vad_filter=True,
        word_timestamps=True,
        condition_on_previous_text=False,
        temperature=0.0,
    )

    words: list[dict[str, float | str]] = []
    raw_segments: list[dict[str, Any]] = []
    for segment in segments:
        raw_segments.append(
            {
                "start": round(float(segment.start), 3),
                "end": round(float(segment.end), 3),
                "text": clean_token(segment.text),
            }
        )
        if segment.words:
            for word in segment.words:
                if word.start is None or word.end is None:
                    continue
                token = clean_token(word.word)
                if not token:
                    continue
                words.append(
                    {
                        "start": round(float(word.start), 3),
                        "end": round(float(word.end), 3),
                        "text": token,
                    }
                )
        else:
            token = clean_token(segment.text)
            if token:
                words.append(
                    {
                        "start": round(float(segment.start), 3),
                        "end": round(float(segment.end), 3),
                        "text": token,
                    }
                )

    metadata = {
        "language": getattr(info, "language", None),
        "language_probability": getattr(info, "language_probability", None),
        "raw_segments": raw_segments,
        "word_count": len(words),
    }
    return words, metadata


def main() -> None:
    args = parse_args()
    original_path = Path(args.original)
    output_path = Path(args.output)
    frames_dir = Path(args.frames_dir)
    frames_dir.mkdir(parents=True, exist_ok=True)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    audio_path = frames_dir.parent / "subtitle_audio_16k.wav"
    debug_path = output_path.with_suffix(".asr_debug.json")

    extract_audio(original_path, audio_path)
    words, metadata = transcribe_words(audio_path, args)
    if args.segment_mode == "word":
        segments = build_word_segments(
            words,
            min_word_duration=args.min_word_duration,
            uppercase=args.uppercase,
        )
    else:
        segments = build_segments(
            words,
            max_words=args.max_words,
            max_chars=args.max_chars,
            pause_threshold=args.pause_threshold,
            max_duration=args.max_duration,
            uppercase=args.uppercase,
        )

    payload = {
        "extractor_version": "asr_faster_whisper_v1",
        "sample_every_sec": None,
        "frames": [],
        "segments": segments,
        "meta": {
            "duration_sec": round(ffprobe_duration(original_path), 3),
            "audio_path": str(audio_path),
            "asr_model": args.asr_model,
            "segment_mode": args.segment_mode,
            "language": metadata.get("language"),
            "language_probability": metadata.get("language_probability"),
            "word_count": metadata.get("word_count"),
        },
    }
    output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    debug_path.write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
