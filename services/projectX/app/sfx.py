from __future__ import annotations

import json
import logging
import math
import struct
import subprocess
import urllib.error
import urllib.request
import wave
import uuid
from pathlib import Path

from .config import SFX_DIR, VENDOR_DIR


log = logging.getLogger("projectX.sfx")


class SfxError(RuntimeError):
    pass


def _read_env_file(path: Path) -> dict[str, str]:
    if not path.exists():
        return {}
    values: dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def _official_eleven_config() -> dict[str, str]:
    videoman_env = VENDOR_DIR / "videoman" / ".env"
    values = _read_env_file(videoman_env)
    api_key = values.get("ELEVENLABS_API_KEY", "").strip()
    return {
        "api_key": api_key,
        "base_url": "https://api.elevenlabs.io",
        "model_id": values.get("ELEVENLABS_SFX_MODEL_ID", "eleven_text_to_sound_v2").strip() or "eleven_text_to_sound_v2",
    }


def _write_wave(samples: list[float], target: Path, sample_rate: int = 44100) -> None:
    clipped = [max(-1.0, min(1.0, sample)) for sample in samples]
    frames = b"".join(struct.pack("<h", int(sample * 32767.0)) for sample in clipped)
    with wave.open(str(target), "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(frames)


def _synthesize_local_sfx(*, prompt: str, duration: float, output_name: str) -> Path:
    SFX_DIR.mkdir(parents=True, exist_ok=True)
    wav_path = SFX_DIR / output_name

    sample_rate = 44100
    total_frames = max(1, int(sample_rate * duration))
    lowered = prompt.lower()
    base_freq = 740.0
    tail = 0.18
    noise_mix = 0.08

    if "whoosh" in lowered or "rise" in lowered:
        base_freq = 280.0
        tail = 0.28
        noise_mix = 0.18
    elif "impact" in lowered or "hit" in lowered:
        base_freq = 120.0
        tail = 0.12
        noise_mix = 0.32
    elif "click" in lowered or "confirm" in lowered:
        base_freq = 1100.0
        tail = 0.06
        noise_mix = 0.03
    elif "pop" in lowered or "ping" in lowered:
        base_freq = 860.0
        tail = 0.09
        noise_mix = 0.06

    samples: list[float] = []
    for index in range(total_frames):
        t = index / sample_rate
        decay = math.exp(-t / max(0.01, tail))
        glide = 1.0 + (0.9 * (1.0 - min(1.0, t / max(duration, 0.001))))
        tone = math.sin(2 * math.pi * base_freq * glide * t)
        overtone = 0.35 * math.sin(2 * math.pi * base_freq * 2.01 * t)
        pseudo_noise = math.sin(2 * math.pi * (base_freq * 3.7) * t + (index % 17)) * noise_mix
        samples.append((tone + overtone + pseudo_noise) * 0.42 * decay)

    _write_wave(samples, wav_path, sample_rate=sample_rate)
    return wav_path


def _synthesize_with_official_elevenlabs(*, prompt: str, duration: float, output_name: str) -> Path:
    config = _official_eleven_config()
    if not config["api_key"]:
        raise SfxError("Missing official ElevenLabs API key for sound effects.")

    SFX_DIR.mkdir(parents=True, exist_ok=True)
    target = SFX_DIR / output_name
    if target.suffix.lower() != ".mp3":
        target = target.with_suffix(".mp3")

    payload = json.dumps(
        {
            "text": prompt,
            "model_id": config["model_id"],
            "duration_seconds": max(0.5, min(30.0, float(duration))),
            "prompt_influence": 0.35,
        }
    ).encode("utf-8")
    request_obj = urllib.request.Request(
        config["base_url"].rstrip("/") + "/v1/sound-generation",
        data=payload,
        method="POST",
        headers={
            "xi-api-key": config["api_key"],
            "Content-Type": "application/json",
            "Accept": "audio/mpeg",
        },
    )
    try:
        with urllib.request.urlopen(request_obj, timeout=45) as response:
            target.write_bytes(response.read())
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise SfxError(f"ElevenLabs sound generation failed: {exc.code} {body[:400]}") from exc
    except urllib.error.URLError as exc:
        raise SfxError(f"ElevenLabs sound generation failed: {exc.reason}") from exc
    return target


def synthesize_sfx(*, prompt: str, duration: float = 0.35, output_name: str | None = None) -> Path:
    output_name = output_name or f"sfx_{uuid.uuid4().hex[:8]}.wav"
    official_name = Path(output_name).with_suffix(".mp3").name
    try:
        return _synthesize_with_official_elevenlabs(prompt=prompt, duration=duration, output_name=official_name)
    except SfxError as exc:
        log.warning("Official SFX generation failed; using local fallback: %s", exc)
        local_name = Path(output_name).with_suffix(".wav").name
        return _synthesize_local_sfx(prompt=prompt, duration=duration, output_name=local_name)


def mix_sfx_with_dialogue(
    *,
    dialogue_path: Path,
    sfx_events: list[dict],
    output_path: Path,
    sfx_volume: float = 0.6,
) -> dict[str, object]:
    if not sfx_events:
        output_path.write_bytes(dialogue_path.read_bytes())
        return {"enabled": True, "mixed": False, "generatedCount": 0, "failedCount": 0}

    command = ["ffmpeg", "-y", "-i", str(dialogue_path)]
    filters: list[str] = []
    input_index = 1
    mix_inputs = ["[0:a]"]
    failures: list[str] = []

    for event in sfx_events:
        try:
            sfx_path = synthesize_sfx(
                prompt=str(event.get("prompt") or "soft transition whoosh"),
                duration=float(event.get("duration") or 0.35),
                output_name=f"{Path(output_path).stem}_{input_index:02d}.wav",
            )
        except SfxError as exc:
            failures.append(str(exc)[:240])
            log.warning("Skipping SFX event at %.3fs: %s", float(event.get("start") or 0.0), exc)
            continue
        delay_ms = max(0, int(float(event.get("start") or 0.0) * 1000))
        command.extend(["-i", str(sfx_path)])
        filters.append(f"[{input_index}:a]adelay={delay_ms}|{delay_ms},volume={max(0.0, float(sfx_volume)):.3f}[sfx{input_index}]")
        mix_inputs.append(f"[sfx{input_index}]")
        input_index += 1

    if input_index == 1:
        # All SFX events failed — just copy dialogue as-is
        output_path.write_bytes(dialogue_path.read_bytes())
        return {
            "enabled": True,
            "mixed": False,
            "generatedCount": 0,
            "failedCount": len(sfx_events),
            "errors": failures[:3],
        }

    filters.append(f"{''.join(mix_inputs)}amix=inputs={len(mix_inputs)}:normalize=0[aout]")
    command.extend(
        [
            "-filter_complex",
            ";".join(filters),
            "-map",
            "[aout]",
            "-ac",
            "1",
            "-ar",
            "44100",
            str(output_path),
        ]
    )

    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0:
        detail = completed.stderr or completed.stdout or "sfx mix failed"
        raise SfxError(detail.strip())
    return {
        "enabled": True,
        "mixed": True,
        "generatedCount": input_index - 1,
        "failedCount": len(failures),
        "volume": max(0.0, float(sfx_volume)),
        "errors": failures[:3],
    }
