from __future__ import annotations

import json
import hashlib
import logging
import math
import os
import re
import shlex
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Any

from .config import (
    BACKGROUND_VIDEOS,
    CHARACTER_LAYOUT,
    CHARACTERS,
    CODEX_ASR_PYTHON,
    DEFAULT_SFX_MAP,
    LOCAL_BURN_SUBTITLES,
    PLANS_DIR,
    RENDERS_DIR,
    VOICE_PROFILES,
)
from .fish_audio import synthesize_preview

log = logging.getLogger("projectX.render")
from .media_plan import _safe_media_asset_path, build_media_plan
from .neural_virality import neural_scoring_enabled, score_video_neural_virality
from .sfx import SfxError, mix_sfx_with_dialogue


def _checkpoint_fingerprint(payload: Any) -> str:
    encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _write_checkpoint(path: Path, payload: dict[str, Any]) -> None:
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temporary, path)


def _read_checkpoint(path: Path, fingerprint: str, required_path_key: str) -> dict[str, Any] | None:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        artifact = Path(str(payload.get(required_path_key) or ""))
        if payload.get("fingerprint") != fingerprint or not artifact.is_file() or artifact.stat().st_size <= 0:
            return None
        return payload
    except (OSError, ValueError, TypeError, json.JSONDecodeError):
        return None


def _normalize_tts_text(text: str) -> str:
    """Convert symbols and abbreviations to spoken form before sending to TTS."""
    t = str(text or "")

    # Currency + amount: $278K → "278 thousand dollars", $1.2M → "1.2 million dollars"
    def _money(m: re.Match) -> str:
        amount = m.group(1)
        suffix = (m.group(2) or "").upper()
        unit = {"K": "thousand", "M": "million", "B": "billion"}.get(suffix, "")
        spoken = f"{amount} {unit}".strip() if unit else amount
        return f"{spoken} dollars"

    t = re.sub(r"\$([0-9,]+(?:\.[0-9]+)?)([KMBkmb]?)\b", _money, t)

    # Percentage: 12% → "12 percent"
    t = re.sub(r"([0-9]+(?:\.[0-9]+)?)\s*%", r"\1 percent", t)

    # Ordinals: 1st, 2nd, 3rd, 4th
    t = re.sub(r"\b(\d+)(st|nd|rd|th)\b", r"\1\2", t)

    # Plain numbers with K/M/B suffix not preceded by $: 278K → "278 thousand"
    def _plain_suffix(m: re.Match) -> str:
        amount = m.group(1)
        suffix = m.group(2).upper()
        unit = {"K": "thousand", "M": "million", "B": "billion"}.get(suffix, "")
        return f"{amount} {unit}".strip() if unit else m.group(0)

    t = re.sub(r"(?<!\$)\b([0-9]+(?:\.[0-9]+)?)([KMBkmb])\b", _plain_suffix, t)

    # Remove leftover $ signs
    t = t.replace("$", "")

    # Clean up multiple spaces
    t = re.sub(r" {2,}", " ", t).strip()
    return t


def _run(command: list[str], *, cwd: Path | None = None) -> None:
    if command and Path(command[0]).name == "ffmpeg":
        if "-nostdin" not in command:
            command = [command[0], "-nostdin", *command[1:]]
        if "-threads" not in command:
            threads = str(os.getenv("RENDER_FFMPEG_THREADS", "2")).strip() or "2"
            command = [command[0], "-threads", threads, *command[1:]]
    completed = subprocess.run(command, capture_output=True, text=False, cwd=str(cwd) if cwd else None)
    if completed.returncode != 0:
        stderr = (completed.stderr or b"").decode("utf-8", errors="replace")
        stdout = (completed.stdout or b"").decode("utf-8", errors="replace")
        detail = stderr or stdout or "unknown ffmpeg error"
        raise RuntimeError(detail.strip())


def _subtitle_burner_python() -> str:
    return os.getenv("SUBTITLE_BURNER_PYTHON", sys.executable)


def _ffprobe_duration(path: Path) -> float:
    completed = subprocess.run(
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
    )
    try:
        return float((completed.stdout or "0").strip())
    except ValueError:
        return 0.0


def _script_text_from_plan(plan: dict[str, Any]) -> str:
    lines: list[str] = []
    for scene in list((plan or {}).get("scenes") or []):
        if not isinstance(scene, dict):
            continue
        line = str(scene.get("line") or scene.get("text") or "").strip()
        if not line:
            continue
        speaker = str(scene.get("speaker") or "").strip()
        lines.append(f"{speaker}: {line}" if speaker else line)
    return "\n".join(lines)


def _failed_neural_report(render_id: str, output_path: Path, error: Exception) -> dict[str, Any]:
    return {
        "id": render_id,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "ok": False,
        "status": "failed",
        "backend": "unavailable",
        "modelId": "",
        "score": None,
        "threshold": float(os.getenv("NEURAL_VIRALITY_THRESHOLD", "78") or 78),
        "viralBand": "unknown",
        "viralCandidate": None,
        "confidence": 0.0,
        "components": {},
        "signals": {},
        "timeline": [],
        "recommendations": [],
        "limitations": [f"Neural virality scoring failed: {error}"],
        "source": {"videoPath": str(output_path)},
    }


def _ensure_background_video(
    background_path: Path | str,
    work_dir: Path,
    duration: float,
    *,
    background_start_sec: float = 0.0,
    scene_count: int = 1,
) -> Path:
    candidate = Path(str(background_path))
    if candidate.exists() and candidate.is_file() and _ffprobe_duration(candidate) > 0.0:
        return candidate

    work_dir.mkdir(parents=True, exist_ok=True)
    fallback_path = work_dir / "generated_fallback_background.mp4"
    required_duration = max(
        3.0,
        float(background_start_sec or 0.0) + max(0.0, float(duration or 0.0)) + 10.0,
        5.0 + max(1, int(scene_count or 1)) * 18.0 + 30.0,
    )
    if fallback_path.exists() and _ffprobe_duration(fallback_path) >= required_duration - 0.25:
        return fallback_path

    log.warning("Background video missing or invalid at %s; generating fallback background.", candidate)
    _run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"color=c=0x10141f:s=720x1280:r=30:d={required_duration:.3f}",
            "-vf",
            "noise=alls=7:allf=t+u,eq=brightness=-0.015:contrast=1.08",
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(fallback_path),
        ],
        cwd=work_dir,
    )
    if _ffprobe_duration(fallback_path) <= 0.0:
        raise RuntimeError(f"Generated fallback background is not a valid video: {fallback_path}")
    return fallback_path


def _normalize_still_media_input(source_path: Path, work_dir: Path, scene_index: int) -> Path:
    suffix = source_path.suffix.lower()
    if suffix in {".png", ".jpg", ".jpeg"}:
        return source_path
    normalized_path = work_dir / f"scene_{scene_index:02d}_still_input.png"
    if suffix == ".svg":
        thumb_dir = work_dir / f"scene_{scene_index:02d}_svg_thumb"
        thumb_dir.mkdir(parents=True, exist_ok=True)
        _run(
            [
                "/usr/bin/qlmanage",
                "-t",
                "-s",
                "1200",
                "-o",
                str(thumb_dir),
                str(source_path),
            ]
        )
        generated_thumb = thumb_dir / f"{source_path.name}.png"
        if not generated_thumb.exists():
            raise RuntimeError(f"QuickLook thumbnail conversion failed for {source_path}")
        normalized_path.write_bytes(generated_thumb.read_bytes())
        return normalized_path
    _run(["ffmpeg", "-y", "-i", str(source_path), str(normalized_path)])
    return normalized_path


def _atempo_chain(rate: float) -> str:
    remaining = max(0.1, float(rate))
    parts: list[str] = []
    while remaining > 2.0:
        parts.append("atempo=2.0")
        remaining /= 2.0
    while remaining < 0.5:
        parts.append("atempo=0.5")
        remaining /= 0.5
    parts.append(f"atempo={remaining:.4f}")
    return ",".join(parts)


def _normalize_audio_duration(source_path: Path, target_duration: float, output_path: Path) -> None:
    actual_duration = _ffprobe_duration(source_path)
    target_duration = max(0.35, float(target_duration))
    if actual_duration <= 0:
        _run(["ffmpeg", "-y", "-i", str(source_path), "-t", f"{target_duration:.3f}", str(output_path)])
        return
    if abs(actual_duration - target_duration) <= 0.03:
        output_path.write_bytes(source_path.read_bytes())
        return
    if actual_duration < target_duration:
        _run(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(source_path),
                "-af",
                f"apad=pad_dur={target_duration:.3f},atrim=0:{target_duration:.3f}",
                str(output_path),
            ]
        )
        return
    speed = actual_duration / target_duration
    _run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(source_path),
            "-af",
            f"{_atempo_chain(speed)},atrim=0:{target_duration:.3f}",
            str(output_path),
        ]
    )


def _render_audio_filter(source_path: Path, output_path: Path, filter_expr: str) -> None:
    _run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(source_path),
            "-af",
            filter_expr,
            "-ac",
            "1",
            "-ar",
            "44100",
            str(output_path),
        ]
    )


def _soft_ad_voice_gain_db(speaker: str) -> float:
    normalized = str(speaker or "").strip().lower()
    if normalized == "peter":
        return 1.2
    if normalized == "stewie":
        return 0.6
    return 0.9


def _normalize_soft_ad_tts_clip(*, source_path: Path, output_path: Path, speaker: str) -> None:
    gain_db = _soft_ad_voice_gain_db(speaker)
    filter_expr = f"loudnorm=I=-16:TP=-1.5:LRA=7,volume={gain_db:.2f}dB"
    _render_audio_filter(source_path, output_path, filter_expr)


def _normalize_soft_ad_dialogue_mix(*, source_path: Path, output_path: Path) -> None:
    _render_audio_filter(source_path, output_path, "loudnorm=I=-15:TP=-1.5:LRA=7")


def _estimate_scene_duration(line: str) -> float:
    words = [token for token in str(line or "").split() if token]
    word_count = max(1, len(words))
    text = str(line or "")
    number_count = len(re.findall(r"\b\d+(?:\.\d+)?(?:[KMBkmb]|%)?\b", text))
    currency_count = len(re.findall(r"\$\s*\d+(?:\.\d+)?(?:[KMBkmb])?\b", text))
    company_count = len(re.findall(r"\b[A-Z][A-Za-z0-9&.+-]{1,}\b", text))
    pause_count = text.count(".") + text.count(",") + text.count(":") + text.count(";") + text.count("?") + text.count("—")

    # Start from a slower natural reading pace and add explicit time for dense data beats.
    duration = word_count / 2.15
    duration += number_count * 0.42
    duration += currency_count * 0.18
    duration += max(0, company_count - 1) * 0.07
    duration += pause_count * 0.08
    if number_count >= 3:
        duration += 0.55
    if word_count <= 5:
        duration += 0.2
    return max(1.8, min(8.5, duration))


def estimate_broll_duration(
    scene_duration: float,
    *,
    asset_type: str = "image",
    scene_type: str = "",
    strategy: str = "",
) -> tuple[float, float]:
    """Estimate how long a B-roll asset should display within a scene.

    Returns:
        (broll_duration, broll_offset) — duration in seconds and offset from scene start.
        B-roll can be shorter than the scene (early exit) or start with a delay.
    """
    # Default: fill the scene
    broll_duration = scene_duration
    broll_offset = 0.0

    if scene_type == "reaction" or strategy == "gif_search":
        # Reaction GIFs should be punchy, but short-form scene overlays still
        # need to carry most of the spoken beat.
        broll_duration = max(min(scene_duration, 2.4), scene_duration * 0.8)
        broll_offset = scene_duration * 0.08
    elif scene_type == "proof" or strategy in {"webpage_capture", "generated_data_visual"}:
        # Data-heavy: needs reading time, minimum 3s
        broll_duration = max(3.0, scene_duration)
    elif scene_type == "product_demo" or strategy in {"webpage_clip"}:
        # Product demos: fill the scene
        broll_duration = scene_duration
    elif scene_type == "concept":
        broll_duration = scene_duration
    elif scene_type == "transition":
        broll_duration = 0.0  # no overlay

    # Clamp
    broll_duration = max(0.0, min(broll_duration, scene_duration))
    broll_offset = max(0.0, min(broll_offset, scene_duration - broll_duration))

    return round(broll_duration, 3), round(broll_offset, 3)


def _estimate_tts_speed(text: str, target_duration: float, *, soft_ad_mode: bool = False) -> float:
    words = max(1, len([token for token in str(text or "").split() if token]))
    target_duration = max(0.45, float(target_duration))
    words_per_second = words / target_duration
    if soft_ad_mode:
        # Soft-ad tail scenes should sound tighter and less lethargic.
        speed = words_per_second / 2.7
        return max(1.0, min(1.34, speed))
    # Keep synthesis near natural speech. Tight timing should be solved upstream by longer scene durations.
    speed = words_per_second / 2.3
    return max(0.92, min(1.18, speed))


def _clamp_float_setting(value: Any, *, default: float, minimum: float, maximum: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        parsed = default
    return max(minimum, min(maximum, parsed))


def _render_scene_voice(
    *,
    text: str,
    voice_id: str,
    target_duration: float,
    output_name: str,
    work_dir: Path,
    soft_ad_mode: bool = False,
    fish_temperature: float = 0.2,
    fish_volume: float = 0.0,
) -> tuple[Path, Path, dict[str, Any]]:
    mp3_path = work_dir / output_name
    raw_wav_path = work_dir / f"{mp3_path.stem}_raw.wav"
    wav_path = work_dir / f"{mp3_path.stem}.wav"
    tts_text = _normalize_tts_text(text)
    speech_speed = _estimate_tts_speed(tts_text, target_duration, soft_ad_mode=soft_ad_mode)
    source_mp3 = synthesize_preview(
        text=tts_text,
        voice_id=voice_id,
        output_name=mp3_path.name,
        speed=speech_speed,
        temperature=fish_temperature,
        volume=fish_volume,
    )
    mp3_path.write_bytes(source_mp3.read_bytes())
    _run(["ffmpeg", "-y", "-i", str(mp3_path), "-ac", "1", "-ar", "44100", str(raw_wav_path)])
    raw_duration = _ffprobe_duration(raw_wav_path)
    retry_speed = speech_speed
    if raw_duration > 0 and target_duration > 0:
        factor = raw_duration / float(target_duration)
        if factor > 1.08:
            retry_speed = max(0.92, min(1.22, speech_speed * min(factor, 1.12)))
            if abs(retry_speed - speech_speed) >= 0.06:
                retry_mp3 = synthesize_preview(
                    text=tts_text,
                    voice_id=voice_id,
                    output_name=mp3_path.name,
                    speed=retry_speed,
                    temperature=fish_temperature,
                    volume=fish_volume,
                )
                mp3_path.write_bytes(retry_mp3.read_bytes())
                _run(["ffmpeg", "-y", "-i", str(mp3_path), "-ac", "1", "-ar", "44100", str(raw_wav_path)])
                raw_duration = _ffprobe_duration(raw_wav_path)
    adjusted_target = float(target_duration)
    if raw_duration > 0:
        # Never compress audio more than 15% — if TTS came out longer, expand the scene instead
        if raw_duration > target_duration * 1.15:
            adjusted_target = raw_duration  # use actual TTS length, let scene expand
        else:
            adjusted_target = raw_duration  # use actual speech length — no silence padding
    if raw_duration > 0 and abs(raw_duration - adjusted_target) <= 0.03:
        wav_path.write_bytes(raw_wav_path.read_bytes())
    else:
        _normalize_audio_duration(raw_wav_path, adjusted_target, wav_path)
    normalized_duration = _ffprobe_duration(wav_path)
    meta = {
        "targetDuration": round(float(target_duration), 3),
        "adjustedTargetDuration": round(float(adjusted_target), 3),
        "rawDuration": round(float(raw_duration), 3),
        "normalizedDuration": round(float(normalized_duration), 3),
        "speedHint": round(float(retry_speed), 3),
        "fishTemperature": round(float(fish_temperature), 3),
        "fishVolume": round(float(fish_volume), 3),
        "stretchFactor": round(float(raw_duration / max(0.001, float(target_duration))), 3) if raw_duration else 0.0,
        "audioMode": "soft-ad-tts" if soft_ad_mode else "tts",
    }
    return raw_wav_path, wav_path, meta


def _clamp_tts_multiplier(value: float | int | None) -> float:
    try:
        parsed = float(value or 1.0)
    except (TypeError, ValueError):
        parsed = 1.0
    return max(0.75, min(1.5, parsed))


def _scene_tts_multiplier(scene: dict[str, Any], fallback: float) -> float:
    return _clamp_tts_multiplier(scene.get("ttsSpeed", fallback))


def _render_silence(*, duration: float, output_path: Path) -> Path:
    clipped = max(0.02, float(duration))
    _run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=mono",
            "-t",
            f"{clipped:.3f}",
            str(output_path),
        ]
    )
    return output_path


def _render_reference_scene_voice(
    *,
    scene: dict[str, Any],
    voice_id: str,
    output_name: str,
    work_dir: Path,
) -> tuple[Path, Path, dict[str, Any]]:
    source_segments = list(scene.get("sourceSegments") or [])
    if not source_segments:
        return _render_scene_voice(
            text=str(scene.get("line") or ""),
            voice_id=voice_id,
            target_duration=float(scene.get("duration") or 1.0),
            output_name=output_name,
            work_dir=work_dir,
        )
    scene_start = float(scene.get("start") or 0.0)
    scene_duration = max(0.45, float(scene.get("duration") or 1.0))
    compact_gaps = bool(scene.get("compactReferenceTimeline") or scene.get("compactPacedReferenceAudio"))
    parts: list[Path] = []
    segment_meta: list[dict[str, Any]] = []
    cursor = 0.0
    for seg_index, seg in enumerate(source_segments):
        seg_start = max(0.0, float(seg.get("start") or scene_start) - scene_start)
        seg_end = max(seg_start + 0.05, float(seg.get("end") or scene_start) - scene_start)
        gap = max(0.0, seg_start - cursor)
        if not compact_gaps and gap >= 0.035:
            silence_path = work_dir / f"{Path(output_name).stem}_gap_{seg_index:02d}.wav"
            parts.append(_render_silence(duration=gap, output_path=silence_path))
        seg_text = str(seg.get("text") or "").strip()
        if not seg_text:
            cursor = seg_end
            continue
        # Let TTS speak at natural speed — don't force seg_end - seg_start as target.
        # Use seg duration only as a soft hint: clamp between natural estimate and 1.5x the original.
        natural_estimate = _estimate_scene_duration(seg_text)
        seg_target = max(natural_estimate, min(natural_estimate * 1.5, max(0.18, seg_end - seg_start)))
        seg_name = f"{Path(output_name).stem}_part_{seg_index:02d}.mp3"
        _, seg_wav, seg_meta = _render_scene_voice(
            text=seg_text,
            voice_id=voice_id,
            target_duration=seg_target,
            output_name=seg_name,
            work_dir=work_dir,
        )
        parts.append(seg_wav)
        segment_meta.append({"index": seg_index, "text": seg_text, **seg_meta})
        cursor = seg_end
    tail_gap = max(0.0, scene_duration - cursor)
    if not compact_gaps and tail_gap >= 0.035:
        silence_path = work_dir / f"{Path(output_name).stem}_gap_tail.wav"
        parts.append(_render_silence(duration=tail_gap, output_path=silence_path))
    if not parts:
        return _render_scene_voice(
            text=str(scene.get("line") or ""),
            voice_id=voice_id,
            target_duration=scene_duration,
            output_name=output_name,
            work_dir=work_dir,
        )
    concat_file = work_dir / f"{Path(output_name).stem}_concat.txt"
    _write_concat_file(parts, concat_file)
    raw_wav_path = work_dir / f"{Path(output_name).stem}_raw.wav"
    wav_path = work_dir / f"{Path(output_name).stem}.wav"
    _run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(concat_file), "-c", "copy", str(raw_wav_path)])
    raw_wav_path.rename(wav_path)
    actual_duration = _ffprobe_duration(wav_path)
    meta = {
        "targetDuration": round(scene_duration, 3),
        "actualDuration": round(actual_duration, 3),
        "speedHint": "segmented-reference-natural",
        "segmentCount": len(source_segments),
        "compactGaps": compact_gaps,
        "segments": segment_meta,
    }
    return raw_wav_path, wav_path, meta


def _extract_reference_scene_audio(
    *,
    source_video: Path,
    scene: dict[str, Any],
    output_name: str,
    work_dir: Path,
) -> tuple[Path, Path, dict[str, Any]]:
    scene_start = max(0.0, float(scene.get("sourceAudioStart", scene.get("start") or 0.0) or 0.0))
    scene_duration = max(0.45, float(scene.get("duration") or 1.0))
    raw_wav_path = work_dir / f"{Path(output_name).stem}_original_raw.wav"
    wav_path = work_dir / f"{Path(output_name).stem}.wav"
    _run(
        [
            "ffmpeg",
            "-y",
            "-ss",
            f"{scene_start:.3f}",
            "-t",
            f"{scene_duration:.3f}",
            "-i",
            str(source_video),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "44100",
            str(raw_wav_path),
        ]
    )
    _normalize_audio_duration(raw_wav_path, scene_duration, wav_path)
    normalized_duration = _ffprobe_duration(wav_path)
    meta = {
        "targetDuration": round(scene_duration, 3),
        "rawDuration": round(_ffprobe_duration(raw_wav_path), 3),
        "normalizedDuration": round(normalized_duration, 3),
        "speedHint": "original-reference",
        "stretchFactor": round(_ffprobe_duration(raw_wav_path) / max(0.001, scene_duration), 3),
        "audioMode": "reference-original",
    }
    return raw_wav_path, wav_path, meta


def build_audio_plan(plan: dict[str, Any]) -> dict[str, Any]:
    scenes = list(plan.get("scenes") or [])
    audio_scenes: list[dict[str, Any]] = []
    cursor = 0.0
    compact_reference_timeline = bool(plan.get("compactReferenceTimeline"))
    for index, scene in enumerate(scenes):
        line = str(scene.get("line") or "").strip()
        explicit_start = scene.get("start")
        explicit_end = scene.get("end")
        explicit_duration = scene.get("duration")
        words = max(1, len(line.split()))
        if explicit_duration is not None:
            duration = float(explicit_duration)
        elif explicit_start is not None and explicit_end is not None:
            duration = float(explicit_end) - float(explicit_start)
        else:
            duration = _estimate_scene_duration(line)
        original_start = float(explicit_start) if explicit_start is not None else cursor
        original_end = float(explicit_end) if explicit_end is not None else original_start + duration
        has_source_segments = bool(list(scene.get("sourceSegments") or []))
        if compact_reference_timeline and has_source_segments:
            start = round(cursor, 2)
            end = round(start + duration, 2)
        elif explicit_start is not None:
            start = round(float(explicit_start), 2)
        else:
            start = round(cursor, 2)
        if compact_reference_timeline and has_source_segments:
            pass
        elif explicit_end is not None:
            end = round(float(explicit_end), 2)
        else:
            end = round(start + duration, 2)
        duration = max(0.45, end - start)
        purpose = str(scene.get("purpose") or "")
        audio_scenes.append(
            {
                "index": index,
                "speaker": str(scene.get("speaker") or ""),
                "audioMode": str(scene.get("audioMode") or ""),
                "purpose": purpose,
                "line": line,
                "start": start,
                "end": end,
                "duration": round(duration, 2),
                "ttsSpeed": _clamp_tts_multiplier(scene.get("ttsSpeed", 1.0)),
                "sfxPrompt": DEFAULT_SFX_MAP.get(purpose, "subtle transition whoosh"),
                "sourceSegments": list(scene.get("sourceSegments") or []),
                "sourceAudioStart": round(original_start, 3),
                "sourceAudioEnd": round(original_end, 3),
                "compactReferenceTimeline": compact_reference_timeline,
            }
        )
        cursor = end
    return {
        "duration": round(cursor, 2),
        "scenes": audio_scenes,
    }


def _reference_source_path(plan: dict[str, Any]) -> Path | None:
    source_url = str((((plan or {}).get("reference") or {}).get("source") or {}).get("sourceUrl") or "").strip()
    if not source_url:
        return None
    return _safe_media_asset_path(Path(source_url))


_ASR_PYTHON = CODEX_ASR_PYTHON
_ASR_SCRIPT = Path(__file__).parent / "asr_align.py"


def _asr_word_timestamps(audio_path: Path) -> list[dict] | None:
    """Run faster_whisper word-level transcription via subprocess. Returns list of {word, start, end} or None on failure."""
    if not _ASR_PYTHON.exists() or not audio_path.exists():
        return None
    try:
        result = subprocess.run(
            [str(_ASR_PYTHON), str(_ASR_SCRIPT), str(audio_path)],
            capture_output=True, text=True, timeout=120,
        )
        if result.returncode != 0:
            return None
        return json.loads(result.stdout.strip())
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Beat Matching — align B-roll cuts to audio pauses
# ---------------------------------------------------------------------------

_MIN_PAUSE_MS = 300  # minimum gap (ms) to qualify as a cut point


def detect_cut_points(word_timestamps: list[dict]) -> list[float]:
    """Find audio pause boundaries suitable for B-roll cuts.

    Args:
        word_timestamps: list of {word, start, end} from ASR.

    Returns:
        Sorted list of timestamps (seconds) where cuts are safe.
        Always includes the final word's end time.
    """
    if not word_timestamps:
        return []
    cut_points: list[float] = []
    for i in range(len(word_timestamps) - 1):
        gap = float(word_timestamps[i + 1]["start"]) - float(word_timestamps[i]["end"])
        if gap >= _MIN_PAUSE_MS / 1000.0:
            # Place cut at the midpoint of the gap
            midpoint = float(word_timestamps[i]["end"]) + gap / 2.0
            cut_points.append(round(midpoint, 3))
    # Always allow cut at the very end
    if word_timestamps:
        cut_points.append(round(float(word_timestamps[-1]["end"]), 3))
    return sorted(set(cut_points))


def snap_to_beat(target_time: float, cut_points: list[float], tolerance: float = 0.3) -> float:
    """Snap a target B-roll transition time to the nearest audio cut point.

    Args:
        target_time: desired transition time in seconds.
        cut_points: output of detect_cut_points().
        tolerance: max seconds to shift (default 300ms).

    Returns:
        The snapped time if a cut point is within tolerance, else the original target_time.
    """
    if not cut_points:
        return target_time
    closest = min(cut_points, key=lambda cp: abs(cp - target_time))
    if abs(closest - target_time) <= tolerance:
        return closest
    return target_time


def build_word_subtitle_segments(audio_plan: dict[str, Any]) -> list[dict[str, float | str]]:
    """Build word-level subtitle timing from planned scene bounds when ASR is unavailable."""
    segments: list[dict[str, float | str]] = []
    for scene in audio_plan.get("scenes") or []:
        line = str(scene.get("line") or "").strip()
        words = [token for token in line.split() if token]
        if not words:
            continue
        start = float(scene.get("start") or 0.0)
        if scene.get("end") is not None:
            end = float(scene["end"])
        else:
            end = start + float(scene.get("duration") or _estimate_scene_duration(line))
        if end <= start:
            end = start + max(0.18 * len(words), 0.45)
        total = max(0.18 * len(words), end - start)
        step = total / len(words)
        cursor = start
        for index, word in enumerate(words):
            word_start = cursor
            word_end = end if index == len(words) - 1 else min(end, word_start + step)
            word_end = min(end, max(word_end, word_start + 0.18))
            segments.append(
                {
                    "start": round(word_start, 3),
                    "end": round(word_end, 3),
                    "text": word.upper(),
                    "line": word.upper(),
                }
            )
            cursor = word_end
    return segments


def _align_subtitles_to_asr(
    audio_plan: dict[str, Any],
    asr_words: list[dict],
) -> list[dict[str, float | str]]:
    """
    Match ASR word timestamps to planned scene lines.
    Falls back to uniform distribution for any scene where ASR alignment fails.
    """
    # Build a flat list of expected words in order, tagged with scene index
    expected: list[tuple[int, str]] = []  # (scene_index, word)
    for scene in audio_plan.get("scenes") or []:
        line = str(scene.get("line") or "").strip()
        for w in line.split():
            if w:
                expected.append((scene["index"], w))

    # Clean ASR words: strip punctuation for matching
    def _clean(w: str) -> str:
        return re.sub(r"[^a-z0-9']", "", w.lower())

    asr_clean = [_clean(w["word"]) for w in asr_words]
    exp_clean = [_clean(w) for _, w in expected]

    def _build_uniform_scene_segments(scene: dict[str, Any]) -> list[dict[str, float | str]]:
        line = str(scene.get("line") or "").strip()
        words = [token for token in line.split() if token]
        if not words:
            return []
        start = float(scene["start"])
        end = float(scene["end"])
        total = max(0.18 * len(words), end - start)
        step = total / len(words)
        cursor = start
        scene_segments: list[dict[str, float | str]] = []
        for index, word in enumerate(words):
            word_start = cursor
            word_end = end if index == len(words) - 1 else min(end, word_start + step)
            min_end = min(end, max(word_end, word_start + 0.18))
            scene_segments.append(
                {
                    "start": round(word_start, 3),
                    "end": round(min_end, 3),
                    "text": word.upper(),
                }
            )
            cursor = min_end
        return scene_segments

    # Greedy alignment: walk through expected words, find best matching ASR word
    asr_ptr = 0
    aligned: list[tuple[int, str, float, float, bool]] = []  # (scene_idx, word, start, end, matched)
    for exp_idx, (scene_idx, word) in enumerate(expected):
        # Search forward in ASR output for a match (allow skipping 1-2 ASR words for insertions)
        matched = False
        for look in range(asr_ptr, min(asr_ptr + 4, len(asr_words))):
            if asr_clean[look] == exp_clean[exp_idx]:
                aligned.append((scene_idx, word, float(asr_words[look]["start"]), float(asr_words[look]["end"]), True))
                asr_ptr = look + 1
                matched = True
                break
        if not matched:
            aligned.append((scene_idx, word, -1.0, -1.0, False))  # unmatched — fix up below

    # Fix unmatched words by interpolating between neighbors
    for i, (scene_idx, word, start, end, matched) in enumerate(aligned):
        if start >= 0:
            continue
        prev_end = aligned[i - 1][3] if i > 0 and aligned[i - 1][3] >= 0 else None
        next_start = next((aligned[j][2] for j in range(i + 1, len(aligned)) if aligned[j][2] >= 0), None)
        if prev_end is not None and next_start is not None:
            gap = (next_start - prev_end) / max(1, sum(1 for j in range(i, len(aligned)) if aligned[j][2] < 0 and (j == i or aligned[j - 1][2] < 0)) + 1)
            aligned[i] = (scene_idx, word, round(prev_end, 3), round(prev_end + gap, 3), matched)
        elif prev_end is not None:
            aligned[i] = (scene_idx, word, round(prev_end, 3), round(prev_end + 0.18, 3), matched)
        elif next_start is not None:
            aligned[i] = (scene_idx, word, round(max(0, next_start - 0.18), 3), round(next_start, 3), matched)
        else:
            # No neighbors — fall back to scene bounds
            scene = next((s for s in (audio_plan.get("scenes") or []) if s["index"] == scene_idx), None)
            fb_start = float(scene["start"]) if scene else 0.0
            aligned[i] = (scene_idx, word, round(fb_start, 3), round(fb_start + 0.18, 3), matched)

    scene_by_idx = {s["index"]: s for s in (audio_plan.get("scenes") or [])}
    scene_segments: dict[int, list[dict[str, float | str]]] = {}
    scene_matched_counts: dict[int, int] = {}
    scene_word_counts: dict[int, int] = {}
    for scene_idx, word, start, end, matched in aligned:
        scene = scene_by_idx.get(scene_idx)
        if scene:
            scene_start = float(scene["start"])
            scene_end = float(scene["end"])
            start = max(scene_start, min(start, scene_end - 0.05))
            end = max(start + 0.05, min(end, scene_end))
        scene_segments.setdefault(scene_idx, []).append({"start": round(start, 3), "end": round(end, 3), "text": word.upper()})
        scene_word_counts[scene_idx] = scene_word_counts.get(scene_idx, 0) + 1
        if matched:
            scene_matched_counts[scene_idx] = scene_matched_counts.get(scene_idx, 0) + 1

    segments: list[dict[str, float | str]] = []
    for scene in audio_plan.get("scenes") or []:
        scene_idx = int(scene["index"])
        words_total = scene_word_counts.get(scene_idx, 0)
        matched_total = scene_matched_counts.get(scene_idx, 0)
        matched_ratio = (matched_total / words_total) if words_total else 1.0
        scene_items = scene_segments.get(scene_idx, [])
        unique_starts = len({float(item["start"]) for item in scene_items})
        coverage = sum(max(0.0, float(item["end"]) - float(item["start"])) for item in scene_items)
        scene_duration = max(0.01, float(scene["end"]) - float(scene["start"]))
        collapsed = unique_starts < max(2, math.ceil(words_total * 0.45))
        thin_coverage = coverage < max(0.7, scene_duration * 0.42)
        if scene_items and (matched_ratio < 0.6 or (collapsed and thin_coverage)):
            segments.extend(_build_uniform_scene_segments(scene))
        else:
            segments.extend(scene_items)
    return segments


def _speaker_to_voice_id(speaker: str, voice_overrides: dict[str, Any] | None = None) -> str:
    normalized = speaker.strip().lower()
    overrides = voice_overrides or {}
    override = str(overrides.get("stewie" if normalized == "stewie" else "peter") or "").strip()
    if override:
        profile = next((item for item in VOICE_PROFILES if item["id"] == override), None)
        if profile:
            return str(profile["voice_id"])
        return override
    if normalized == "stewie":
        return "e91c4f5974f149478a35affe820d02ac"
    return "b1d36a18f8d84bd59dead30474cbe3d7"


def _character_asset(character_id: str) -> str:
    for item in CHARACTERS:
        if item["id"] == character_id:
            return str(item["asset_path"])
    raise RuntimeError(f"Unknown character asset for {character_id}")


def _write_concat_file(paths: list[Path], target: Path) -> None:
    lines = [f"file {shlex.quote(str(path))}" for path in paths]
    target.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _write_srt(audio_plan: dict[str, Any], target: Path) -> None:
    rows: list[str] = []
    for idx, scene in enumerate(audio_plan.get("scenes") or [], start=1):
        start = _format_srt_time(float(scene["start"]))
        end = _format_srt_time(float(scene["end"]))
        text = str(scene.get("line") or "").strip()
        rows.append(f"{idx}\n{start} --> {end}\n{text}\n")
    target.write_text("\n".join(rows), encoding="utf-8")


def _shift_following_scenes(audio_scenes: list[dict[str, Any]], start_index: int, delta: float) -> None:
    shift = round(float(delta), 3)
    if abs(shift) < 0.01:
        return
    for next_scene in audio_scenes[start_index + 1 :]:
        next_scene["start"] = round(float(next_scene["start"]) + shift, 3)
        next_scene["end"] = round(float(next_scene["end"]) + shift, 3)


def _speaker_overlay_expression(base_x: int, base_y: int, offset_x: int, offset_y: int) -> tuple[str, str]:
    entry = 0.20
    idle_x = f"{base_x}+2*sin(t*4.2)"
    idle_y = f"{base_y}+3*sin(t*3.6)"
    x_expr = f"if(lt(t,{entry:.2f}),{base_x + offset_x} - ({offset_x})*(t/{entry:.2f}),{idle_x})"
    y_expr = f"if(lt(t,{entry:.2f}),{base_y + offset_y} - ({offset_y})*(t/{entry:.2f}),{idle_y})"
    return x_expr, y_expr


CHARACTER_LAYOUT_VARIANTS = [
    {
        "stewie": {"x": 12, "y": 806, "width": 252, "entry_x": -18, "entry_y": 30},
        "peter": {"x": 458, "y": 790, "width": 244, "entry_x": 18, "entry_y": 28},
    },
    {
        "stewie": {"x": 24, "y": 748, "width": 238, "entry_x": -16, "entry_y": 24},
        "peter": {"x": 438, "y": 820, "width": 230, "entry_x": 16, "entry_y": 30},
    },
    {
        "stewie": {"x": 382, "y": 780, "width": 236, "entry_x": 18, "entry_y": 24},
        "peter": {"x": 74, "y": 804, "width": 228, "entry_x": -18, "entry_y": 28},
    },
    {
        "stewie": {"x": 6, "y": 842, "width": 226, "entry_x": -14, "entry_y": 22},
        "peter": {"x": 484, "y": 844, "width": 218, "entry_x": 14, "entry_y": 22},
    },
    {
        "stewie": {"x": 54, "y": 786, "width": 232, "entry_x": -16, "entry_y": 28},
        "peter": {"x": 402, "y": 760, "width": 236, "entry_x": 16, "entry_y": 24},
    },
]

NON_KARAOKE_VARIANT_TEMPLATES = [
    "signal-yellow",
    "studio-white",
    "arc-blue",
    "signal-yellow-boxed",
    "studio-white-boxed",
    "arc-blue-boxed",
]

KARAOKE_TEMPLATE_GROUPS = {
    "karaoke-yellow": ["karaoke-yellow", "karaoke-white", "karaoke-green"],
    "karaoke-white": ["karaoke-white", "karaoke-yellow", "karaoke-green"],
    "karaoke-green": ["karaoke-green", "karaoke-yellow", "karaoke-white"],
    "karaoke-solo-yellow": ["karaoke-solo-yellow", "karaoke-solo-yellow-medium", "karaoke-solo-yellow-small"],
    "karaoke-solo-yellow-medium": ["karaoke-solo-yellow-medium", "karaoke-solo-yellow-small", "karaoke-solo-yellow"],
    "karaoke-solo-yellow-small": ["karaoke-solo-yellow-small", "karaoke-solo-yellow-medium", "karaoke-solo-yellow"],
    "karaoke-solo-green": ["karaoke-solo-green", "karaoke-solo-green-medium", "karaoke-solo-green-small"],
    "karaoke-solo-green-medium": ["karaoke-solo-green-medium", "karaoke-solo-green-small", "karaoke-solo-green"],
    "karaoke-solo-green-small": ["karaoke-solo-green-small", "karaoke-solo-green-medium", "karaoke-solo-green"],
    "karaoke-solo-white": ["karaoke-solo-white", "karaoke-solo-yellow-medium", "karaoke-solo-green-medium"],
}

SUBTITLE_POSITION_CYCLE = ["safe", "bottom", "center", "safe", "bottom"]


def render_variant_index(plan: dict[str, Any] | None) -> int:
    try:
        return max(0, int((plan or {}).get("variantIndex") or 0))
    except Exception:
        return 0


def variant_subtitle_template(base_template_id: str, variant_index: int | None) -> str:
    base = str(base_template_id or "signal-yellow").strip() or "signal-yellow"
    try:
        index = max(0, int(variant_index or 0))
    except Exception:
        index = 0
    if index <= 0:
        return base
    if base in KARAOKE_TEMPLATE_GROUPS:
        choices = KARAOKE_TEMPLATE_GROUPS[base]
    else:
        choices = [base if base in NON_KARAOKE_VARIANT_TEMPLATES else "signal-yellow"]
        choices.extend(item for item in NON_KARAOKE_VARIANT_TEMPLATES if item not in choices)
    return choices[(index - 1) % len(choices)]


def variant_subtitle_position(base_position: str, variant_index: int | None) -> str:
    base = str(base_position or "bottom").strip().lower() or "bottom"
    if base == "none":
        return "none"
    if base not in {"bottom", "center", "safe"}:
        base = "bottom"
    try:
        index = max(0, int(variant_index or 0))
    except Exception:
        index = 0
    if index <= 0:
        return base
    choices = [base]
    choices.extend(item for item in SUBTITLE_POSITION_CYCLE if item not in choices)
    return choices[(index - 1) % len(choices)]


def _character_layout_for_render(character_id: str, plan: dict[str, Any]) -> dict[str, int]:
    variant_index = render_variant_index(plan)
    if variant_index <= 0:
        return dict(CHARACTER_LAYOUT[character_id])
    preset = CHARACTER_LAYOUT_VARIANTS[(variant_index - 1) % len(CHARACTER_LAYOUT_VARIANTS)]
    merged = dict(CHARACTER_LAYOUT[character_id])
    merged.update(preset[character_id])
    return merged


def _media_overlay_layout(placement: str, project_mode: str = "growth") -> tuple[int, int, int]:
    if placement == "feature-full":
        return 720, 1280, 0
    if placement == "top-card":
        if project_mode == "ad":
            return 660, 560, 28
        return 660, 500, 36
    return 600, 380, 250


def _media_overlay_expression(base_y: int, placement: str, motion_treatment: str = "static") -> tuple[str, str]:
    motion = (motion_treatment or "static").strip().lower()
    if placement == "feature-full":
        return "0", "0"
    amp_x = 0
    amp_y = 0
    if motion == "graphic-motion":
        amp_x, amp_y = 8, 10
    elif motion == "cinematic-motion":
        amp_x, amp_y = 6, 8
    elif motion == "screen-flow":
        amp_x, amp_y = 5, 6
    elif motion == "gentle-push":
        amp_x, amp_y = 3, 4
    x_idle = "(W-w)/2" if amp_x <= 0 else f"(W-w)/2+{amp_x}*sin(t*0.8)"
    if placement == "top-card":
        y_idle = str(base_y) if amp_y <= 0 else f"{base_y}+{amp_y}*sin(t*0.62)"
        y_expr = f"if(lt(t,0.24),{base_y - 22} + (22)*(t/0.24),{y_idle})"
        return x_idle, y_expr
    y_idle = str(base_y) if amp_y <= 0 else f"{base_y}+{amp_y}*sin(t*0.58)"
    y_expr = f"if(lt(t,0.24),{base_y + 32} - (32)*(t/0.24),{y_idle})"
    return x_idle, y_expr


def _is_reference_media(media: dict[str, Any]) -> bool:
    strategy = str(media.get("directorStrategy") or "").strip().lower()
    path = str(media.get("path") or "").strip().lower()
    return strategy.startswith("reference") or "/reference_clips/" in path or "/generated_visuals/generated_" in path


def _is_screenshot_media(media: dict[str, Any]) -> bool:
    """Webpage captures and clips should fit inside the card (no cropping)."""
    strategy = str(media.get("directorStrategy") or "").strip().lower()
    path = str(media.get("path") or "").strip().lower()
    asset_id = str(media.get("assetId") or "").strip().lower()
    return (
        strategy in ("webpage_capture", "page_clip")
        or "/page_captures/" in path
        or "/page_clips/" in path
        or asset_id.startswith("capture_")
        or asset_id.startswith("clip_")
    )


def _image_motion_crop(motion_treatment: str) -> tuple[str, str]:
    motion = (motion_treatment or "gentle-push").strip().lower()
    dx, dy = 10, 14
    if motion == "graphic-motion":
        dx, dy = 18, 22
    elif motion == "screen-flow":
        dx, dy = 8, 10
    elif motion == "static":
        dx, dy = 0, 0
    if dx == 0 and dy == 0:
        return "(iw-ow)/2", "(ih-oh)/2"
    return f"(iw-ow)/2+{dx}*sin(t*0.9)", f"(ih-oh)/2+{dy}*cos(t*0.6)"


def _format_srt_time(value: float) -> str:
    total_ms = max(0, int(round(value * 1000)))
    hours = total_ms // 3_600_000
    minutes = (total_ms % 3_600_000) // 60_000
    seconds = (total_ms % 60_000) // 1000
    millis = total_ms % 1000
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{millis:03d}"


def render_mvp_video(
    plan: dict[str, Any],
    *,
    background_index: int = 0,
    assets: list[dict[str, Any]] | None = None,
    ad_brief: dict[str, Any] | None = None,
    scene_media_overrides: list[dict[str, Any]] | None = None,
    tts_settings: dict[str, Any] | None = None,
    subtitle_template_id: str = "signal-yellow",
    subtitle_position: str = "center",
    reference_audio_mode: str = "paced",  # "free" | "paced" | "original"
    character_id: str = "peter",
    sound_effects_enabled: bool = True,
    progress_callback: Any = None,
    resume_key: str | None = None,
) -> dict[str, Any]:
    log.info(
        "render_mvp_video: scenes=%d assets=%d overrides=%d referenceAudioMode=%s soundEffects=%s",
        len(plan.get("scenes", [])),
        len(assets or []),
        len(scene_media_overrides or []),
        reference_audio_mode,
        bool(sound_effects_enabled),
    )
    if scene_media_overrides:
        log.info("render_mvp_video overrides: %s", json.dumps([{"sceneIndex": o.get("sceneIndex"), "assetId": o.get("assetId"), "placement": o.get("placement")} for o in scene_media_overrides]))
    audio_plan = build_audio_plan(plan)
    media_plan = build_media_plan(
        plan=plan,
        assets=assets or [],
        ad_brief=ad_brief,
        scene_media_overrides=scene_media_overrides,
    )
    safe_resume_key = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(resume_key or "")).strip("-")[:80]
    render_id = f"render_{safe_resume_key}" if safe_resume_key else f"render_{uuid.uuid4().hex[:8]}"
    work_dir = RENDERS_DIR / render_id
    work_dir.mkdir(parents=True, exist_ok=True)
    PLANS_DIR.mkdir(parents=True, exist_ok=True)
    tts_settings = tts_settings or {}
    fallback_tts_speed = _clamp_tts_multiplier(tts_settings.get("speedMultiplier", 1.0))
    soft_ad_mode = bool(tts_settings.get("softAdMode"))
    voice_overrides = dict(tts_settings.get("voiceBySpeaker") or {})
    fish_temperature = _clamp_float_setting(
        tts_settings.get("fishTemperature", tts_settings.get("temperature", 0.2)),
        default=0.2,
        minimum=0.0,
        maximum=1.2,
    )
    fish_volume = _clamp_float_setting(
        tts_settings.get("fishVolume", tts_settings.get("volume", 0.0)),
        default=0.0,
        minimum=-12.0,
        maximum=12.0,
    )
    reference_source_path = _reference_source_path(plan)
    has_reference_source_audio = reference_source_path is not None
    render_fingerprint = _checkpoint_fingerprint({
        "plan": plan,
        "backgroundIndex": background_index,
        "assets": assets or [],
        "adBrief": ad_brief,
        "sceneMedia": scene_media_overrides or [],
        "ttsSettings": tts_settings,
        "subtitleTemplateId": subtitle_template_id,
        "subtitlePosition": subtitle_position,
        "referenceAudioMode": reference_audio_mode,
        "characterId": character_id,
        "soundEffectsEnabled": sound_effects_enabled,
    })
    result_checkpoint_path = work_dir / "render_result_checkpoint.json"
    completed = _read_checkpoint(result_checkpoint_path, render_fingerprint, "outputPath")
    if completed and isinstance(completed.get("result"), dict):
        return dict(completed["result"])

    segment_wavs: list[Path] = []
    scene_voice_meta: list[dict[str, Any]] = []
    previous_end = 0.0
    for scene_pos, scene in enumerate(audio_plan["scenes"]):
        if progress_callback:
            try:
                progress_callback(scene_pos, len(audio_plan["scenes"]))
            except Exception:
                pass
        scene_start = float(scene["start"])
        gap = max(0.0, scene_start - previous_end)
        if gap >= 0.035:
            gap_path = work_dir / f"scene_gap_{int(scene['index']):02d}.wav"
            segment_wavs.append(_render_silence(duration=gap, output_path=gap_path))
        mp3_path = work_dir / f"scene_{scene['index']:02d}_{scene['speaker'].lower()}.mp3"
        voice_id = _speaker_to_voice_id(str(scene["speaker"]), voice_overrides)
        scene_tts_multiplier = _scene_tts_multiplier(scene, fallback_tts_speed)
        scene_audio_mode = str(scene.get("audioMode") or "").strip().lower()
        use_original_reference = scene.get("sourceSegments") and has_reference_source_audio and (
            scene_audio_mode == "original"
            or (not scene_audio_mode and reference_audio_mode == "original")
        )
        use_paced_reference = scene.get("sourceSegments") and (
            scene_audio_mode in {"paced", "reference_tts"}
            or (not scene_audio_mode and reference_audio_mode == "paced")
        )
        audio_fingerprint = _checkpoint_fingerprint({
            "scene": scene,
            "voiceId": voice_id,
            "ttsMultiplier": scene_tts_multiplier,
            "audioMode": scene_audio_mode,
            "referenceAudioMode": reference_audio_mode,
            "referenceSource": str(reference_source_path or ""),
            "softAdMode": soft_ad_mode,
            "fishTemperature": fish_temperature,
            "fishVolume": fish_volume,
        })
        audio_checkpoint_path = work_dir / f"scene_{scene['index']:02d}_audio_checkpoint.json"
        audio_checkpoint = _read_checkpoint(audio_checkpoint_path, audio_fingerprint, "wavPath")
        if audio_checkpoint:
            wav_path = Path(str(audio_checkpoint["wavPath"]))
            voice_meta = dict(audio_checkpoint.get("voiceMeta") or {})
        elif use_original_reference:
            _, wav_path, voice_meta = _extract_reference_scene_audio(
                source_video=reference_source_path,
                scene=scene,
                output_name=mp3_path.name,
                work_dir=work_dir,
            )
        elif use_paced_reference:
            _, wav_path, voice_meta = _render_reference_scene_voice(
                scene=scene,
                voice_id=voice_id,
                output_name=mp3_path.name,
                work_dir=work_dir,
            )
            if isinstance(voice_meta.get("speedHint"), (int, float)):
                voice_meta["speedHint"] = round(float(voice_meta["speedHint"]) * scene_tts_multiplier, 3)
            if abs(scene_tts_multiplier - 1.0) >= 0.02:
                adjusted_path = work_dir / f"{wav_path.stem}_speed.wav"
                _run(
                    [
                        "ffmpeg",
                        "-y",
                        "-i",
                        str(wav_path),
                        "-af",
                        _atempo_chain(scene_tts_multiplier),
                        str(adjusted_path),
                    ]
                )
                wav_path.write_bytes(adjusted_path.read_bytes())
        else:
            _, wav_path, voice_meta = _render_scene_voice(
                text=str(scene["line"]),
                voice_id=voice_id,
                target_duration=float(scene["duration"]),
                output_name=mp3_path.name,
                work_dir=work_dir,
                soft_ad_mode=soft_ad_mode,
                fish_temperature=fish_temperature,
                fish_volume=fish_volume,
            )
            if isinstance(voice_meta.get("speedHint"), (int, float)):
                voice_meta["speedHint"] = round(float(voice_meta["speedHint"]) * scene_tts_multiplier, 3)
            if abs(scene_tts_multiplier - 1.0) >= 0.02:
                adjusted_path = work_dir / f"{wav_path.stem}_speed.wav"
                _run(
                    [
                        "ffmpeg",
                        "-y",
                        "-i",
                        str(wav_path),
                        "-af",
                        _atempo_chain(scene_tts_multiplier),
                        str(adjusted_path),
                    ]
                )
                wav_path.write_bytes(adjusted_path.read_bytes())
            if soft_ad_mode:
                leveled_path = work_dir / f"{wav_path.stem}_leveled.wav"
                _normalize_soft_ad_tts_clip(
                    source_path=wav_path,
                    output_path=leveled_path,
                    speaker=str(scene["speaker"]),
                )
                wav_path.write_bytes(leveled_path.read_bytes())
            if scene_audio_mode in {"plain_tts", "cloned_tts"}:
                voice_meta["audioMode"] = scene_audio_mode
        voice_meta["requestedTtsSpeed"] = round(scene_tts_multiplier, 3)
        segment_wavs.append(wav_path)
        # Update the timeline from the actual audio length and push following scenes forward/backward.
        actual_wav_duration = _ffprobe_duration(wav_path)
        if actual_wav_duration > 0 and abs(actual_wav_duration - float(scene["duration"])) > 0.05:
            old_end = float(scene["end"])
            scene["duration"] = round(actual_wav_duration, 3)
            scene["end"] = round(float(scene["start"]) + actual_wav_duration, 3)
            _shift_following_scenes(audio_plan["scenes"], scene_pos, float(scene["end"]) - old_end)
        scene_voice_meta.append({"index": scene["index"], "speaker": scene["speaker"], **voice_meta})
        previous_end = float(scene["end"])
        if not audio_checkpoint:
            _write_checkpoint(audio_checkpoint_path, {
                "fingerprint": audio_fingerprint,
                "wavPath": str(wav_path),
                "voiceMeta": voice_meta,
                "completedAt": time.time(),
            })

    concat_file = work_dir / "audio_concat.txt"
    _write_concat_file(segment_wavs, concat_file)
    combined_audio = work_dir / "dialogue.wav"
    _run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(concat_file), "-c", "copy", str(combined_audio)])
    if soft_ad_mode:
        leveled_dialogue = work_dir / "dialogue_leveled.wav"
        _normalize_soft_ad_dialogue_mix(source_path=combined_audio, output_path=leveled_dialogue)
        combined_audio.write_bytes(leveled_dialogue.read_bytes())
    # Recompute total duration from actual audio — scene durations may have been updated above
    actual_total = _ffprobe_duration(combined_audio)
    if actual_total > 0:
        audio_plan["duration"] = round(actual_total, 3)
    dialogue_with_sfx = work_dir / "dialogue_with_sfx.wav"
    sfx_meta: dict[str, Any] = {
        "enabled": bool(sound_effects_enabled),
        "mixed": False,
        "generatedCount": 0,
        "failedCount": 0,
    }
    if sound_effects_enabled:
        try:
            sfx_meta = dict(
                mix_sfx_with_dialogue(
                    dialogue_path=combined_audio,
                    sfx_events=[
                        {
                            "start": scene["start"],
                            "duration": min(0.45, max(0.15, float(scene["duration"]) * 0.18)),
                            "prompt": scene.get("sfxPrompt") or "soft transition whoosh",
                        }
                        for scene in audio_plan["scenes"]
                    ],
                    output_path=dialogue_with_sfx,
                    sfx_volume=0.24 if soft_ad_mode else 0.38,
                )
            )
        except SfxError as exc:
            log.warning("SFX mix failed; rendering dialogue-only audio: %s", exc)
            dialogue_with_sfx.write_bytes(combined_audio.read_bytes())
            sfx_meta = {
                "enabled": True,
                "mixed": False,
                "generatedCount": 0,
                "failedCount": len(audio_plan["scenes"]),
                "error": str(exc)[:300],
            }
    else:
        dialogue_with_sfx.write_bytes(combined_audio.read_bytes())
    audio_plan["soundEffects"] = sfx_meta

    subtitle_path = work_dir / "captions.srt"
    subtitle_track_json = work_dir / "subtitle_track.json"
    asr_words = _asr_word_timestamps(combined_audio)
    if asr_words:
        subtitle_segments = _align_subtitles_to_asr(audio_plan, asr_words)
    else:
        subtitle_segments = build_word_subtitle_segments(audio_plan)
    _write_srt({"scenes": subtitle_segments}, subtitle_path)
    subtitle_track_json.write_text(json.dumps({"segments": subtitle_segments}, ensure_ascii=False, indent=2), encoding="utf-8")

    # Beat matching: compute audio cut points for B-roll alignment
    cut_points: list[float] = []
    if asr_words:
        cut_points = detect_cut_points(asr_words)

    total_duration = max(3.0, float(audio_plan["duration"]))
    configured_background_path = BACKGROUND_VIDEOS[min(max(background_index, 0), len(BACKGROUND_VIDEOS) - 1)]
    background_path = _ensure_background_video(
        configured_background_path,
        work_dir,
        total_duration,
        scene_count=len(audio_plan["scenes"]),
    )
    base_video_path = work_dir / "mvp_video_base.mp4"
    output_path = work_dir / "mvp_video.mp4"
    stewie_asset = _character_asset("stewie")
    peter_asset = _character_asset(character_id if character_id else "peter")
    peter_flip_filter = "" if str(character_id or "").strip() == "peter_kled" else "hflip,"
    variant_index = render_variant_index(plan)
    effective_subtitle_template_id = variant_subtitle_template(subtitle_template_id, variant_index)
    effective_subtitle_position = variant_subtitle_position(subtitle_position, variant_index)
    stewie_layout = _character_layout_for_render("stewie", plan)
    peter_layout = _character_layout_for_render("peter", plan)
    media_scene_map = {item["sceneIndex"]: item for item in media_plan["sceneMedia"]}
    # Build a map from plan scenes for scene type info (used by duration intelligence)
    plan_scenes = list(plan.get("scenes") or [])
    plan_scene_map: dict[int, dict[str, Any]] = {i: s for i, s in enumerate(plan_scenes)}
    log.info("render: scene_media_map=%s", json.dumps([{"sceneIndex": k, "assetId": v.get("assetId"), "placement": v.get("placement"), "mode": v.get("mode")} for k, v in media_scene_map.items()]))
    scene_video_paths: list[Path] = []
    previous_visual_end = 0.0
    for scene in audio_plan["scenes"]:
        scene_start = float(scene["start"])
        inter_gap = max(0.0, scene_start - previous_visual_end)
        if inter_gap >= 0.035:
            gap_output = work_dir / f"scene_gap_{scene['index']:02d}_visual.mp4"
            gap_seek = max(0.0, 5 + scene["index"] * 18 - inter_gap)
            _run(
                [
                    "ffmpeg",
                    "-y",
                    "-ss",
                    f"{gap_seek:.2f}",
                    "-t",
                    f"{inter_gap:.3f}",
                    "-i",
                    str(background_path),
                    "-vf",
                    "setpts=PTS-STARTPTS,scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280",
                    "-an",
                    "-r",
                    "30",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-pix_fmt",
                    "yuv420p",
                    str(gap_output),
                ],
                cwd=work_dir,
            )
            scene_video_paths.append(gap_output)
        scene_duration = max(0.4, float(scene["duration"]))
        scene_output = work_dir / f"scene_{scene['index']:02d}_visual.mp4"
        bg_seek = 5 + scene["index"] * 18
        command_inputs = [
            "ffmpeg",
            "-y",
            "-ss",
            f"{bg_seek:.2f}",
            "-t",
            f"{scene_duration:.3f}",
            "-i",
            str(background_path),
        ]
        input_count = 1
        filter_parts = [
            "[0:v]setpts=PTS-STARTPTS,scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280[bg]",
        ]
        scene_label = "bg"
        active_placement = ""
        media = media_scene_map.get(scene["index"])
        visual_fingerprint = _checkpoint_fingerprint({
            "scene": scene,
            "media": media,
            "background": str(background_path),
            "characterId": character_id,
            "stewieLayout": stewie_layout,
            "peterLayout": peter_layout,
        })
        visual_checkpoint_path = work_dir / f"scene_{scene['index']:02d}_visual_checkpoint.json"
        visual_checkpoint = _read_checkpoint(visual_checkpoint_path, visual_fingerprint, "outputPath")
        # Compute B-roll timing using beat matching + duration intelligence
        broll_duration = scene_duration
        broll_offset = 0.0
        broll_enable = ""
        if media:
            media_strategy = str(media.get("directorStrategy") or "")
            # Get scene type from plan's sceneIntent if available, else from media
            plan_scene = plan_scene_map.get(scene["index"], {})
            si = plan_scene.get("sceneIntent")
            media_scene_type = str((si or {}).get("intent") or "").lower() if isinstance(si, dict) else ""
            if not media_scene_type:
                media_scene_type = str(media.get("sceneType") or scene.get("purpose") or "")
            broll_duration, broll_offset = estimate_broll_duration(
                scene_duration,
                asset_type=str(media.get("mediaType") or "image"),
                scene_type=media_scene_type,
                strategy=media_strategy,
            )
            # Snap entry/exit to audio cut points
            if cut_points:
                abs_entry = scene_start + broll_offset
                abs_exit = abs_entry + broll_duration
                snapped_entry = snap_to_beat(abs_entry, cut_points, tolerance=0.3)
                snapped_exit = snap_to_beat(abs_exit, cut_points, tolerance=0.3)
                broll_offset = max(0.0, snapped_entry - scene_start)
                broll_duration = max(0.3, snapped_exit - snapped_entry)
                broll_duration = min(broll_duration, scene_duration - broll_offset)
            # Build FFmpeg enable expression for the overlay (relative to scene start)
            if broll_offset > 0.05 or broll_duration < scene_duration - 0.05:
                broll_end = broll_offset + broll_duration
                broll_enable = f":enable='between(t,{broll_offset:.3f},{broll_end:.3f})'"
        if media:
            media_input_index = input_count
            media_path_obj = Path(str(media["path"]))
            media_type = str(media.get("mediaType") or "")
            placement = str(media.get("placement") or "center-card")
            motion_treatment = str(media.get("motionTreatment") or "gentle-push")
            green_screen = bool(media.get("greenScreen"))
            reference_media = _is_reference_media(media)
            screenshot_media = _is_screenshot_media(media)
            chroma = "colorkey=0x00FF00:0.34:0.14," if green_screen else ""
            active_placement = placement
            is_moving_media = media_type.startswith("video/") or str(media_path_obj).lower().endswith((".mp4", ".gif"))
            if is_moving_media:
                use_source_window = bool(media.get("useSourceWindow")) or str(media.get("directorStrategy") or "") == "reference-precise-full-video"
                if use_source_window:
                    source_start_value = media.get("sourceStart")
                    if source_start_value in (None, ""):
                        source_start_value = scene.get("sourceAudioStart", scene.get("start", 0.0))
                    source_end_value = media.get("sourceEnd")
                    try:
                        media_start = max(0.0, float(source_start_value or 0.0))
                    except Exception:
                        media_start = 0.0
                    source_duration = scene_duration
                    try:
                        if source_end_value not in (None, ""):
                            source_duration = max(0.05, min(scene_duration, float(source_end_value) - media_start))
                    except Exception:
                        source_duration = scene_duration
                    if str(media.get("directorStrategy") or "") == "reference-precise-full-video" and media_start <= 0.001 and int(scene["index"]) > 0:
                        raise RuntimeError(
                            f"reference-precise-full-video scene {scene['index']} is missing sourceStart; refusing to loop from 0s"
                        )
                    command_inputs.extend(["-ss", f"{media_start:.3f}", "-t", f"{source_duration:.3f}", "-i", str(media_path_obj)])
                else:
                    command_inputs.extend(["-stream_loop", "-1", "-i", str(media_path_obj)])
            else:
                normalized_still = _normalize_still_media_input(media_path_obj, work_dir, int(scene["index"]))
                command_inputs.extend(["-loop", "1", "-i", str(normalized_still)])
            input_count += 1
            target_w, target_h, base_y = _media_overlay_layout(placement, project_mode="ad" if ad_brief else "growth")
            media_box_label = f"mediabox{scene['index']}"
            next_label = f"scene_media_{scene['index']}"
            media_x, media_y = _media_overlay_expression(base_y, placement, motion_treatment)
            fade_in = "fade=t=in:st=0:d=0.16:alpha=1,"
            if placement == "feature-full":
                if is_moving_media:
                    filter_parts.append(
                        f"[{media_input_index}:v]setpts=PTS-STARTPTS,{chroma}scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,format=rgba,{fade_in}colorchannelmixer=aa=0.995[{media_box_label}]"
                    )
                else:
                    crop_x, crop_y = _image_motion_crop(motion_treatment)
                    filter_parts.append(
                        f"[{media_input_index}:v]setpts=PTS-STARTPTS,{chroma}scale=812:1444:force_original_aspect_ratio=increase,crop=720:1280:x='{crop_x}':y='{crop_y}',format=rgba,{fade_in}colorchannelmixer=aa=0.995[{media_box_label}]"
                    )
            else:
                inner_w = target_w - 36
                inner_h = target_h - 36
                if screenshot_media:
                    if is_moving_media:
                        filter_parts.append(
                            f"[{media_input_index}:v]setpts=PTS-STARTPTS,{chroma}scale={inner_w}:{inner_h}:force_original_aspect_ratio=decrease,format=rgba,pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2:color=white@0.985,{fade_in}colorchannelmixer=aa=0.995[{media_box_label}]"
                        )
                    else:
                        filter_parts.append(
                            f"[{media_input_index}:v]setpts=PTS-STARTPTS,{chroma}scale={inner_w}:{inner_h}:force_original_aspect_ratio=decrease,format=rgba,pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2:color=white@0.985,{fade_in}colorchannelmixer=aa=0.995[{media_box_label}]"
                        )
                else:
                    if is_moving_media:
                        filter_parts.append(
                            f"[{media_input_index}:v]setpts=PTS-STARTPTS,{chroma}scale={inner_w}:{inner_h}:force_original_aspect_ratio=decrease,format=rgba,pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2:color=black@0.0,{fade_in}colorchannelmixer=aa=0.995[{media_box_label}]"
                        )
                    else:
                        filter_parts.append(
                            f"[{media_input_index}:v]setpts=PTS-STARTPTS,{chroma}scale={inner_w}:{inner_h}:force_original_aspect_ratio=decrease,format=rgba,pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2:color=black@0.0,{fade_in}colorchannelmixer=aa=0.995[{media_box_label}]"
                        )
            filter_parts.append(
                f"[{scene_label}][{media_box_label}]overlay=x='{media_x}':y='{media_y}':repeatlast=0:eof_action=pass:format=auto{broll_enable}[{next_label}]"
            )
            scene_label = next_label

        speaker = str(scene.get("speaker") or "").strip().lower()
        if speaker in {"stewie", "peter"}:
            next_label = f"speaker_{scene['index']}"
            if speaker == "stewie":
                char_input_index = input_count
                command_inputs.extend(["-loop", "1", "-i", stewie_asset])
                input_count += 1
                overlay_x, overlay_y = _speaker_overlay_expression(
                    int(stewie_layout["x"]),
                    int(stewie_layout["y"]),
                    int(stewie_layout.get("entry_x", -20)),
                    int(stewie_layout.get("entry_y", 34)),
                )
                filter_parts.append(
                    f"[{char_input_index}:v]setpts=PTS-STARTPTS,scale={int(stewie_layout['width'])}:-1,hflip,format=rgba,fade=t=in:st=0:d=0.14:alpha=1,colorchannelmixer=aa=0.98[stewie_active]"
                )
                filter_parts.append(
                    f"[{scene_label}][stewie_active]overlay=x='{overlay_x}':y='{overlay_y}':repeatlast=0:eof_action=pass:format=auto[{next_label}]"
                )
            else:
                char_input_index = input_count
                command_inputs.extend(["-loop", "1", "-i", peter_asset])
                input_count += 1
                overlay_x, overlay_y = _speaker_overlay_expression(
                    int(peter_layout["x"]),
                    int(peter_layout["y"]),
                    int(peter_layout.get("entry_x", 20)),
                    int(peter_layout.get("entry_y", 30)),
                )
                filter_parts.append(
                    f"[{char_input_index}:v]setpts=PTS-STARTPTS,scale={int(peter_layout['width'])}:-1,{peter_flip_filter}format=rgba,fade=t=in:st=0:d=0.14:alpha=1,colorchannelmixer=aa=0.98[peter_active]"
                )
                filter_parts.append(
                    f"[{scene_label}][peter_active]overlay=x='{overlay_x}':y='{overlay_y}':repeatlast=0:eof_action=pass:format=auto[{next_label}]"
                )
            scene_label = next_label

        scene_command = command_inputs + [
            "-filter_complex",
            ";".join(filter_parts),
            "-map",
            f"[{scene_label}]",
            "-an",
            "-r",
            "30",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            str(scene_output),
        ]
        if not visual_checkpoint:
            _run(scene_command, cwd=work_dir)
            _write_checkpoint(visual_checkpoint_path, {
                "fingerprint": visual_fingerprint,
                "outputPath": str(scene_output),
                "completedAt": time.time(),
            })
        scene_video_paths.append(scene_output)
        previous_visual_end = float(scene["end"])

    video_concat_file = work_dir / "video_concat.txt"
    _write_concat_file(scene_video_paths, video_concat_file)
    silent_video_path = work_dir / "mvp_video_silent.mp4"
    _run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(video_concat_file), "-c", "copy", str(silent_video_path)], cwd=work_dir)

    base_command = [
        "ffmpeg",
        "-y",
        "-i",
        str(silent_video_path),
        "-i",
        str(dialogue_with_sfx),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-shortest",
        str(base_video_path),
    ]
    _run(base_command, cwd=work_dir)

    subtitles_burned = False
    if effective_subtitle_position == "none":
        output_path = base_video_path
    elif LOCAL_BURN_SUBTITLES.exists():
        try:
            _run(
                [
                    _subtitle_burner_python(),
                    str(LOCAL_BURN_SUBTITLES),
                    "--input",
                    str(base_video_path),
                    "--track",
                    str(subtitle_track_json),
                    "--output",
                    str(output_path),
                    "--template",
                    effective_subtitle_template_id,
                    "--position",
                    effective_subtitle_position,
                ]
            )
            subtitles_burned = True
        except RuntimeError:
            output_path = base_video_path
    else:
        output_path = base_video_path

    plan_path = PLANS_DIR / f"{render_id}_audio_plan.json"
    plan_path.write_text(json.dumps(audio_plan, ensure_ascii=False, indent=2), encoding="utf-8")
    voice_meta_path = PLANS_DIR / f"{render_id}_voice_meta.json"
    voice_meta_path.write_text(json.dumps({"scenes": scene_voice_meta}, ensure_ascii=False, indent=2), encoding="utf-8")
    media_plan_path = PLANS_DIR / f"{render_id}_media_plan.json"
    media_plan_path.write_text(json.dumps(media_plan, ensure_ascii=False, indent=2), encoding="utf-8")
    neural_virality: dict[str, Any] | None = None
    if neural_scoring_enabled():
        try:
            neural_virality = score_video_neural_virality(
                output_path,
                script=_script_text_from_plan(plan),
                plan=plan,
                metadata={
                    "renderId": render_id,
                    "projectMode": "ad" if soft_ad_mode else "growth",
                    "durationSec": total_duration,
                    "subtitleTemplateId": effective_subtitle_template_id,
                    "subtitlePosition": effective_subtitle_position,
                    "variantIndex": variant_index if variant_index > 0 else None,
                },
            )
        except Exception as exc:
            log.warning("neural virality scoring failed for %s: %s", render_id, exc)
            neural_virality = _failed_neural_report(render_id, output_path, exc)
    result = {
        "renderId": render_id,
        "outputPath": str(output_path),
        "audioPlanPath": str(plan_path),
        "voiceMetaPath": str(voice_meta_path),
        "mediaPlanPath": str(media_plan_path),
        "duration": total_duration,
        "subtitlesBurned": subtitles_burned,
        "variantIndex": variant_index if variant_index > 0 else None,
        "subtitleTemplateId": effective_subtitle_template_id,
        "subtitlePosition": effective_subtitle_position,
        "neuralVirality": neural_virality,
        "characterLayout": {
            "stewie": stewie_layout,
            "peter": peter_layout,
        },
    }
    _write_checkpoint(result_checkpoint_path, {
        "fingerprint": render_fingerprint,
        "outputPath": str(output_path),
        "result": result,
        "completedAt": time.time(),
    })
    return result
