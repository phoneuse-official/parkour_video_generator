from __future__ import annotations

import json
import urllib.error
import urllib.request
from pathlib import Path

from .config import FISH_AUDIO_API_KEY_FILE, FISH_AUDIO_BASE_URL, FISH_AUDIO_MODEL, RUNTIME_DIR, load_secret


PREVIEW_DIR = RUNTIME_DIR / "fish_previews"


class FishAudioError(RuntimeError):
    pass


def synthesize_preview(
    *,
    text: str,
    voice_id: str,
    output_name: str,
    speed: float | None = None,
    temperature: float | None = None,
    volume: float | None = None,
) -> Path:
    api_key = load_secret(FISH_AUDIO_API_KEY_FILE)
    if not api_key:
        raise FishAudioError("Fish Audio API key is not configured.")

    payload_obj = {"text": text, "reference_id": voice_id, "format": "mp3"}
    prosody: dict[str, float] = {}
    if speed is not None:
        prosody["speed"] = max(0.5, min(2.0, float(speed)))
    if volume is not None:
        prosody["volume"] = max(-12.0, min(12.0, float(volume)))
    elif speed is not None:
        prosody["volume"] = 0
    if prosody:
        payload_obj["prosody"] = prosody
    if temperature is not None:
        payload_obj["temperature"] = float(temperature)
    payload = json.dumps(payload_obj).encode("utf-8")

    request = urllib.request.Request(
        f"{FISH_AUDIO_BASE_URL}/tts",
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "model": FISH_AUDIO_MODEL,
        },
    )

    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            content_type = response.headers.get("Content-Type", "")
            if "audio/" not in content_type:
                body = response.read().decode("utf-8", errors="replace")
                raise FishAudioError(f"Fish Audio returned non-audio content: {body[:240]}")
            target = PREVIEW_DIR / output_name
            target.write_bytes(response.read())
            return target
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise FishAudioError(f"Fish Audio HTTP {exc.code}: {body[:320]}") from exc
    except urllib.error.URLError as exc:
        raise FishAudioError(f"Fish Audio request failed: {exc.reason}") from exc
