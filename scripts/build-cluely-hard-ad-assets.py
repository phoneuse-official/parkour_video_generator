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


OFFICIAL_HOME_URL = "https://cluely.com/"
OFFICIAL_NOTES_URL = "https://cluely.com/_next/static/media/mobile-notes.5dc13f8d.png"
OFFICIAL_ICON_URL = "https://cluely.com/favicon/dark/favicon-512x512.png"
OFFICIAL_ASSIST_CAPTURE = (
    Path(__file__).resolve().parents[1]
    / "services/video-worker/assets/hard_ads/cluely-v1/source/official-assist-answer.png"
)
STEWIE_LINE = "How do you never panic on dates, meetings, or interviews?"
PETER_ASSIST_LINE = "Oh, I panic. Cluely just feeds me the next move before anyone notices."
PETER_NOTES_LINE = "Then it saves the notes and action items I was pretending to remember."
PETER_CTA_LINE = "Use code Cluely Peter twenty for twenty percent off."
COUPON_CODE = "CLUELYPETER20"
FISH_URL = "https://api.fish.audio/v1/tts"
FISH_MODEL = "s2-pro"
FISH_SPEECH_SPEED = 1.28
DIALOGUE_GAP_SEC = 0.06
PETER_BEAT_GAP_SEC = 0.03
AUDIO_CACHE_VERSION = 4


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
        font_path = Path("/usr/share/fonts/truetype/lato/Lato-Bold.ttf")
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


def build_assist_card(icon_path: Path, target: Path, *, answered: bool) -> None:
    """Recreate the reviewed Cluely Assist flow without the demo call behind it."""

    width, height = 1000, 620
    image = Image.new("RGB", (width, height), "#09121D")
    draw = ImageDraw.Draw(image)
    font_path = Path("/System/Library/Fonts/Supplemental/Arial.ttf")
    bold_path = Path("/System/Library/Fonts/Supplemental/Arial Bold.ttf")
    if not font_path.exists():
        font_path = Path("/usr/share/fonts/truetype/lato/Lato-Regular.ttf")
    if not bold_path.exists():
        bold_path = Path("/usr/share/fonts/truetype/lato/Lato-Bold.ttf")
    if not font_path.exists() or not bold_path.exists():
        raise RuntimeError("Reviewed regular and bold fonts are required for the Assist card.")
    label_font = ImageFont.truetype(str(bold_path), 32)
    prompt_font = ImageFont.truetype(str(bold_path), 34)
    answer_font = ImageFont.truetype(str(font_path), 34)
    helper_font = ImageFont.truetype(str(font_path), 24)

    icon = Image.open(icon_path).convert("RGBA")
    icon.thumbnail((54, 54), Image.Resampling.LANCZOS)
    image.paste(icon, (48, 36), icon)
    draw.text((122, 46), "CLUELY ASSIST", font=label_font, fill="#F8FAFC")
    draw.rounded_rectangle((633, 34, 952, 100), radius=26, fill="#1769E0")
    draw.text((674, 50), "What should I say?", font=prompt_font, fill="#FFFFFF")

    draw.rounded_rectangle(
        (48, 130, 952, 406),
        radius=28,
        fill="#111C29",
        outline="#334155",
        width=3,
    )
    if answered:
        draw.text((82, 164), "LIVE ANSWER", font=helper_font, fill="#74C7FF")
        answer_lines = (
            "Start with the outcome.",
            "Then give one concrete example",
            "and finish with what you learned.",
        )
        for index, line in enumerate(answer_lines):
            draw.text((82, 215 + index * 55), line, font=answer_font, fill="#F8FAFC")
    else:
        draw.text((82, 192), "Listening to your conversation…", font=answer_font, fill="#CBD5E1")
        draw.ellipse((82, 270, 98, 286), fill="#74C7FF")
        draw.ellipse((112, 270, 128, 286), fill="#4DAEEB")
        draw.ellipse((142, 270, 158, 286), fill="#288CCE")

    # Draw the Assist marker ourselves.  The production Linux font fallback
    # does not contain the decorative star used by the website and rendered a
    # visible tofu square in the reviewed B-roll.
    draw.ellipse((66, 465, 76, 475), fill="#74C7FF")
    draw.text((96, 456), "Assist", font=helper_font, fill="#E2E8F0")
    draw.text((265, 456), "What should I say?", font=helper_font, fill="#E2E8F0")
    draw.text((594, 456), "Follow-up questions", font=helper_font, fill="#E2E8F0")
    draw.rounded_rectangle((48, 510, 952, 582), radius=24, outline="#334155", width=3)
    draw.text((78, 530), "Ask about your screen or conversation", font=helper_font, fill="#94A3B8")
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
        assist_reference = temp / "official-assist-answer-reference.png"
        assist_prompt = temp / "assist-prompt.png"
        assist_answer = temp / "assist-answer.png"
        notes_full = temp / "official-notes.png"
        notes = temp / "official-notes-clean.png"
        icon = temp / "official-icon.png"
        cache_dir = output_dir / ".build-cache"
        cache_dir.mkdir(parents=True, exist_ok=True)
        # The cache version is part of the authored voice contract. Bump it
        # whenever copy or prosody changes so a rebuild cannot silently reuse
        # stale speech from an earlier ad.
        stewie_mp3 = cache_dir / f"stewie-v{AUDIO_CACHE_VERSION}.mp3"
        peter_assist_mp3 = cache_dir / f"peter-assist-v{AUDIO_CACHE_VERSION}.mp3"
        peter_notes_mp3 = cache_dir / f"peter-notes-v{AUDIO_CACHE_VERSION}.mp3"
        peter_cta_mp3 = cache_dir / f"peter-cta-v{AUDIO_CACHE_VERSION}.mp3"
        dialogue_silence = temp / "dialogue-silence.wav"
        beat_silence = temp / "beat-silence.wav"
        dialogue = temp / "dialogue.m4a"
        coupon = temp / "coupon.png"
        output = output_dir / "cluely-hard-ad-v1.mp4"

        if not OFFICIAL_ASSIST_CAPTURE.is_file() or OFFICIAL_ASSIST_CAPTURE.stat().st_size <= 1024:
            raise RuntimeError("The reviewed Cluely Assist capture is missing.")
        shutil.copy2(OFFICIAL_ASSIST_CAPTURE, assist_reference)
        download(OFFICIAL_NOTES_URL, notes_full)
        download(OFFICIAL_ICON_URL, icon)
        build_assist_card(icon, assist_prompt, answered=False)
        build_assist_card(icon, assist_answer, answered=True)
        notes_source = Image.open(notes_full).convert("RGBA")
        # Reviewed clean crop: the notes title, tabs and first Action Items.
        # It excludes the surrounding page and avoids shrinking a full long
        # transcript into an unreadable portrait card.
        notes_source.crop((80, 120, 1880, 1170)).save(notes, format="PNG", optimize=True)
        if not stewie_mp3.is_file() or stewie_mp3.stat().st_size <= 1024:
            tts(STEWIE_LINE, stewie_voice, stewie_mp3, api_key)
        if not peter_assist_mp3.is_file() or peter_assist_mp3.stat().st_size <= 1024:
            tts(PETER_ASSIST_LINE, peter_voice, peter_assist_mp3, api_key)
        if not peter_notes_mp3.is_file() or peter_notes_mp3.stat().st_size <= 1024:
            tts(PETER_NOTES_LINE, peter_voice, peter_notes_mp3, api_key)
        if not peter_cta_mp3.is_file() or peter_cta_mp3.stat().st_size <= 1024:
            tts(PETER_CTA_LINE, peter_voice, peter_cta_mp3, api_key)
        run(
            [
                "ffmpeg", "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono",
                "-t", f"{DIALOGUE_GAP_SEC:.2f}", str(dialogue_silence),
            ]
        )
        run(
            [
                "ffmpeg", "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono",
                "-t", f"{PETER_BEAT_GAP_SEC:.2f}", str(beat_silence),
            ]
        )
        run(
            [
                "ffmpeg", "-y",
                "-i", str(stewie_mp3),
                "-i", str(dialogue_silence),
                "-i", str(peter_assist_mp3),
                "-i", str(beat_silence),
                "-i", str(peter_notes_mp3),
                "-i", str(beat_silence),
                "-i", str(peter_cta_mp3),
                "-filter_complex",
                (
                    "[0:a]aresample=48000[a0];[1:a]aresample=48000[a1];"
                    "[2:a]aresample=48000[a2];[3:a]aresample=48000[a3];"
                    "[4:a]aresample=48000[a4];[5:a]aresample=48000[a5];"
                    "[6:a]aresample=48000[a6];"
                    "[a0][a1][a2][a3][a4][a5][a6]concat=n=7:v=0:a=1,"
                    "loudnorm=I=-16:LRA=7:TP=-1.5[a]"
                ),
                "-map", "[a]", "-c:a", "aac", "-b:a", "160k", str(dialogue),
            ]
        )
        stewie_duration = probe_duration(stewie_mp3)
        assist_duration = probe_duration(peter_assist_mp3)
        notes_duration = probe_duration(peter_notes_mp3)
        cta_duration = probe_duration(peter_cta_mp3)
        assist_start = stewie_duration + DIALOGUE_GAP_SEC
        assist_end = assist_start + assist_duration
        notes_start = assist_end + PETER_BEAT_GAP_SEC
        notes_end = notes_start + notes_duration
        coupon_start = notes_start + notes_duration + PETER_BEAT_GAP_SEC
        cta_end = coupon_start + cta_duration
        duration = max(8.0, coupon_start + cta_duration + 0.18)

        build_coupon_card(icon, coupon)

        def centered_source_geometry(path: Path) -> dict[str, int]:
            with Image.open(path) as source_image:
                source_width, source_height = source_image.size
            scaled_height = round((source_height * 1000 / source_width) / 2) * 2
            return {
                "x": 40,
                "y": (1920 - scaled_height) // 2,
                "width": 1000,
                "height": scaled_height,
            }

        assist_geometry = centered_source_geometry(assist_prompt)
        notes_geometry = centered_source_geometry(notes)
        coupon_geometry = centered_source_geometry(coupon)

        run(
            [
                "ffmpeg", "-y",
                "-loop", "1", "-i", str(assist_prompt),
                "-loop", "1", "-i", str(assist_answer),
                "-loop", "1", "-i", str(notes),
                "-loop", "1", "-i", str(coupon),
                "-i", str(dialogue),
                "-filter_complex",
                (
                    f"color=c=0x030B12:s=1080x1920:r=30:d={duration:.3f}[bg];"
                    f"[0:v]scale=1000:-2:flags=lanczos,format=rgba[prompt];"
                    f"[1:v]scale=1000:-2:flags=lanczos,format=rgba[answer];"
                    f"[2:v]scale=1000:-2:flags=lanczos,format=rgba[notes];"
                    f"[3:v]scale=1000:-2:flags=lanczos,format=rgba[card];"
                    f"[bg][prompt]overlay=(W-w)/2:(H-h)/2:enable='between(t,0,{assist_start:.3f})'[s1];"
                    f"[s1][answer]overlay=(W-w)/2:(H-h)/2:enable='between(t,{assist_start:.3f},{notes_start:.3f})'[s2];"
                    f"[s2][notes]overlay=(W-w)/2:(H-h)/2:enable='between(t,{notes_start:.3f},{coupon_start:.3f})'[s3];"
                    f"[s3][card]overlay=(W-w)/2:(H-h)/2:enable='between(t,{coupon_start:.3f},{duration + 0.05:.3f})',format=yuv420p[v]"
                ),
                "-map", "[v]", "-map", "4:a:0", "-af", "apad=pad_dur=0.5",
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
                {
                    "speaker": "stewie",
                    "text": STEWIE_LINE,
                    "startSec": 0,
                    "endSec": round(stewie_duration, 3),
                },
                {
                    "speaker": "peter",
                    "text": PETER_ASSIST_LINE,
                    "startSec": round(assist_start, 3),
                    "endSec": round(assist_end, 3),
                },
                {
                    "speaker": "peter",
                    "text": PETER_NOTES_LINE,
                    "startSec": round(notes_start, 3),
                    "endSec": round(notes_end, 3),
                },
                {
                    "speaker": "peter",
                    "text": PETER_CTA_LINE,
                    "startSec": round(coupon_start, 3),
                    "endSec": round(cta_end, 3),
                },
            ],
            "voiceDirection": {
                "model": FISH_MODEL,
                "speechSpeed": FISH_SPEECH_SPEED,
                "dialogueGapSec": DIALOGUE_GAP_SEC,
                "peterBeatGapSec": PETER_BEAT_GAP_SEC,
                "cacheVersion": AUDIO_CACHE_VERSION,
            },
            "coupon": {"code": COUPON_CODE, "discount": "20% OFF"},
            "officialSources": [
                {
                    "url": OFFICIAL_HOME_URL,
                    "sha256": sha256(assist_reference),
                    "role": "assist-ui-reference",
                    "capture": "reviewed exact element screenshot; reference only, not rendered",
                },
                {"url": OFFICIAL_NOTES_URL, "sha256": sha256(notes_full), "role": "meeting-notes-ui"},
                {"url": OFFICIAL_ICON_URL, "sha256": sha256(icon), "role": "brand-icon"},
            ],
            "visualWindows": [
                {
                    "startSec": 0,
                    "endSec": round(notes_start, 3),
                    "role": "assist-live-flow",
                    "sourceFrame": assist_geometry,
                },
                {
                    "startSec": round(notes_start, 3),
                    "endSec": round(coupon_start, 3),
                    "role": "meeting-notes-ui",
                    "sourceFrame": notes_geometry,
                },
                {
                    "startSec": round(coupon_start, 3),
                    "endSec": round(duration, 3),
                    "role": "deterministic-coupon-card",
                    "sourceFrame": coupon_geometry,
                },
            ],
            "renderedVideo": output.name,
            "renderedSha256": sha256(output),
            "strategy": "clean_assist_flow_plus_official_notes_and_coupon_v3",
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
