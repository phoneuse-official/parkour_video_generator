#!/usr/bin/env python3
"""Build the reviewed Cluely hard-ad source from official visuals + Fish TTS.

Exact coupon copy is rendered by ffmpeg, never by an image model. The output is
a clean source asset: no Minecraft, baked Peter/Stewie, or inherited captions.
The Remix compositor adds the selected characters/subtitles later and applies
job/variant-specific hard-ad presentation transforms.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


OFFICIAL_HERO_URL = "https://cluely.com/videos/home/hero-v2/pro-res-vp9-chrome.webm"
OFFICIAL_TRANSCRIPT_URL = "https://cluely.com/_next/static/media/transcript-tab.1c48d5b2.png"
OFFICIAL_ICON_URL = "https://cluely.com/favicon/dark/favicon-512x512.png"
STEWIE_LINE = "How are you this calm on dates, meetings, and interviews?"
PETER_LINE = (
    "Cluely listens live, then gives me instant answers, notes, and next steps while I talk. "
    "Use CluelyPeter20 for 20 percent off."
)
COUPON_CODE = "CLUELYPETER20"
FISH_URL = "https://api.fish.audio/v1/tts"
FISH_MODEL = "s2-pro"
FISH_SPEECH_SPEED = 1.24
DIALOGUE_GAP_SEC = 0.08
AUDIO_CACHE_VERSION = 2


def run(command: list[str]) -> None:
    completed = subprocess.run(command, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout or "").strip()
        raise RuntimeError(f"Command failed: {' '.join(command[:4])}: {detail[-1600:]}")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download(url: str, target: Path) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "ParkourForge asset builder/1.0"})
    with urllib.request.urlopen(request, timeout=120) as response, target.open("wb") as output:
        shutil.copyfileobj(response, output)
    if target.stat().st_size <= 1024:
        raise RuntimeError(f"Official asset is unexpectedly small: {url}")


def tts(text: str, voice_id: str, target: Path, api_key: str) -> None:
    payload = json.dumps(
        {
            "text": text,
            "reference_id": voice_id,
            "format": "mp3",
            "prosody": {"speed": FISH_SPEECH_SPEED, "volume": 0},
        }
    ).encode("utf-8")
    request = urllib.request.Request(
        FISH_URL,
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "model": FISH_MODEL,
        },
    )
    with urllib.request.urlopen(request, timeout=180) as response, target.open("wb") as output:
        content_type = response.headers.get("Content-Type", "")
        if "audio/" not in content_type:
            raise RuntimeError("Fish Audio returned non-audio content.")
        shutil.copyfileobj(response, output)
    if target.stat().st_size <= 1024:
        raise RuntimeError("Fish Audio output is unexpectedly small.")


def probe_duration(path: Path) -> float:
    completed = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
        capture_output=True,
        text=True,
        check=True,
    )
    return float(completed.stdout.strip())


def build_coupon_card(icon_path: Path, target: Path) -> None:
    image = Image.new("RGB", (1080, 1280), "#071827")
    icon = Image.open(icon_path).convert("RGBA")
    icon.thumbnail((190, 190), Image.Resampling.LANCZOS)
    image.paste(icon, ((1080 - icon.width) // 2, 110), icon)
    draw = ImageDraw.Draw(image)
    font_path = Path("/System/Library/Fonts/Supplemental/Arial Bold.ttf")
    if not font_path.exists():
        font_path = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
    if not font_path.exists():
        raise RuntimeError("A reviewed bold font is required for the deterministic coupon card.")
    brand_font = ImageFont.truetype(str(font_path), 88)
    code_font = ImageFont.truetype(str(font_path), 86)
    discount_font = ImageFont.truetype(str(font_path), 108)
    detail_font = ImageFont.truetype(str(font_path), 42)

    def centered(text: str, y: int, font: ImageFont.FreeTypeFont, fill: str) -> None:
        box = draw.textbbox((0, 0), text, font=font)
        draw.text(((1080 - (box[2] - box[0])) / 2, y), text, font=font, fill=fill)

    centered("CLUELY", 325, brand_font, "#FFFFFF")
    centered(COUPON_CODE, 540, code_font, "#FFFFFF")
    centered("20% OFF", 700, discount_font, "#73D6FF")
    centered("USE CODE AT CLUELY.COM", 875, detail_font, "#B8C7D9")
    image.save(target, format="PNG", optimize=True)


def build(output_dir: Path) -> dict[str, object]:
    api_key = os.getenv("FISH_AUDIO_API_KEY", "").strip() or os.getenv("FISH_API_KEY", "").strip()
    stewie_voice = os.getenv("STEWIE_FISH_REFERENCE_ID", "").strip()
    peter_voice = os.getenv("PETER_FISH_REFERENCE_ID", "").strip()
    if not api_key or not stewie_voice or not peter_voice:
        raise RuntimeError("FISH_AUDIO_API_KEY/FISH_API_KEY and both character reference IDs are required.")

    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="cluely-hard-ad-") as temp_value:
        temp = Path(temp_value)
        hero = temp / "official-hero.webm"
        transcript = temp / "official-transcript.png"
        icon = temp / "official-icon.png"
        cache_dir = output_dir / ".build-cache"
        cache_dir.mkdir(parents=True, exist_ok=True)
        # The cache version is part of the authored voice contract. Bump it
        # whenever copy or prosody changes so a rebuild cannot silently reuse
        # stale speech from an earlier ad.
        stewie_mp3 = cache_dir / f"stewie-v{AUDIO_CACHE_VERSION}.mp3"
        peter_mp3 = cache_dir / f"peter-v{AUDIO_CACHE_VERSION}.mp3"
        silence = temp / "silence.wav"
        dialogue = temp / "dialogue.m4a"
        coupon = temp / "coupon.png"
        output = output_dir / "cluely-hard-ad-v1.mp4"

        download(OFFICIAL_HERO_URL, hero)
        download(OFFICIAL_TRANSCRIPT_URL, transcript)
        download(OFFICIAL_ICON_URL, icon)
        if not stewie_mp3.is_file() or stewie_mp3.stat().st_size <= 1024:
            tts(STEWIE_LINE, stewie_voice, stewie_mp3, api_key)
        if not peter_mp3.is_file() or peter_mp3.stat().st_size <= 1024:
            tts(PETER_LINE, peter_voice, peter_mp3, api_key)
        run(
            [
                "ffmpeg", "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono",
                "-t", f"{DIALOGUE_GAP_SEC:.2f}", str(silence),
            ]
        )
        run(
            [
                "ffmpeg", "-y", "-i", str(stewie_mp3), "-i", str(silence), "-i", str(peter_mp3),
                "-filter_complex", "[0:a]aresample=48000[a0];[1:a]aresample=48000[a1];[2:a]aresample=48000[a2];[a0][a1][a2]concat=n=3:v=0:a=1,loudnorm=I=-16:LRA=7:TP=-1.5[a]",
                "-map", "[a]", "-c:a", "aac", "-b:a", "160k", str(dialogue),
            ]
        )
        duration = max(8.0, probe_duration(dialogue) + 0.25)
        final_card_sec = min(2.8, max(2.2, duration * 0.28))
        transcript_start = min(3.8, max(3.0, duration * 0.38))
        coupon_start = duration - final_card_sec

        build_coupon_card(icon, coupon)

        run(
            [
                "ffmpeg", "-y", "-stream_loop", "-1", "-i", str(hero), "-loop", "1", "-i", str(transcript),
                "-loop", "1", "-i", str(coupon), "-i", str(dialogue),
                "-filter_complex",
                (
                    f"color=c=0x030B12:s=1080x1920:r=30:d={duration:.3f}[bg];"
                    f"[0:v]trim=duration={transcript_start:.3f},setpts=PTS-STARTPTS,scale=1080:-2:flags=lanczos,format=rgba[hero];"
                    f"[1:v]scale=1000:-2:flags=lanczos,format=rgba[ui];"
                    f"[2:v]scale=1000:-2:flags=lanczos,format=rgba[card];"
                    f"[bg][hero]overlay=0:(H-h)/2:enable='between(t,0,{transcript_start:.3f})'[s1];"
                    f"[s1][ui]overlay=(W-w)/2:(H-h)/2:enable='between(t,{transcript_start:.3f},{coupon_start:.3f})'[s2];"
                    f"[s2][card]overlay=(W-w)/2:(H-h)/2:enable='between(t,{coupon_start:.3f},{duration + 0.05:.3f})',format=yuv420p[v]"
                ),
                "-map", "[v]", "-map", "3:a:0", "-af", "apad=pad_dur=0.5",
                "-t", f"{duration:.3f}",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(output),
            ]
        )

        manifest: dict[str, object] = {
            "version": 1,
            "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
            "adId": "ad_cluely_v1",
            "brand": "Cluely",
            "durationSec": round(probe_duration(output), 3),
            "dialogue": [
                {"speaker": "stewie", "text": STEWIE_LINE},
                {"speaker": "peter", "text": PETER_LINE},
            ],
            "voiceDirection": {
                "model": FISH_MODEL,
                "speechSpeed": FISH_SPEECH_SPEED,
                "dialogueGapSec": DIALOGUE_GAP_SEC,
                "cacheVersion": AUDIO_CACHE_VERSION,
            },
            "coupon": {"code": COUPON_CODE, "discount": "20% OFF"},
            "officialSources": [
                {"url": OFFICIAL_HERO_URL, "sha256": sha256(hero), "role": "meeting-video"},
                {"url": OFFICIAL_TRANSCRIPT_URL, "sha256": sha256(transcript), "role": "product-ui"},
                {"url": OFFICIAL_ICON_URL, "sha256": sha256(icon), "role": "brand-icon"},
            ],
            "visualWindows": [
                {"startSec": 0, "endSec": round(transcript_start, 3), "role": "meeting-video"},
                {"startSec": round(transcript_start, 3), "endSec": round(coupon_start, 3), "role": "product-ui"},
                {"startSec": round(coupon_start, 3), "endSec": round(duration, 3), "role": "deterministic-coupon-card"},
            ],
            "renderedVideo": output.name,
            "renderedSha256": sha256(output),
            "strategy": "official_product_broll_plus_deterministic_coupon_v1",
        }
        manifest_path = output_dir / "manifest.json"
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return manifest


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(build(args.output_dir.resolve()), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
