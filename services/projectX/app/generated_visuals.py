from __future__ import annotations

import json
import re
import hashlib
import subprocess
import textwrap
import unicodedata
import uuid
from pathlib import Path
from urllib import error as urllib_error
from urllib import request as urllib_request

import cv2
import numpy as np

from .comfly_client import ComflyError, chat_completion, extract_image_bytes, extract_text, extract_video_bytes, extract_video_url, image_generation, video_generation, wait_for_video_generation
from .config import COMFLY_VEO_MODEL, GENERATED_VISUALS_DIR, VECTORENGINE_IMAGE_MODELS, VECTORENGINE_VIDEO_MODEL
from .vectorengine_client import (
    VectorEngineError,
    assess_data_visual_image,
    chat_completion as vector_chat_completion,
    extract_image_bytes as vector_extract_image_bytes,
    extract_video_bytes as vector_extract_video_bytes,
    extract_video_url as vector_extract_video_url,
    image_generation as vector_image_generation,
    image_generation_chat,
    image_generation_from_reference_chat,
    video_generation as vector_video_generation,
    wait_for_video_generation as vector_wait_for_video_generation,
)


class GeneratedVisualError(RuntimeError):
    pass


_DISABLED_BACKDROP_MODELS: set[str] = set()
_DISABLED_AI_SCENE_MODELS: set[str] = set()
_LOCAL_GEMINI_BROWSER_API = "http://127.0.0.1:18100/image/generate"


def _looks_like_provider_unavailable(exc: BaseException) -> bool:
    message = str(exc or "").lower()
    return any(
        marker in message
        for marker in (
            "timed out",
            "timeout",
            "request failed",
            "connection reset",
            "connection aborted",
            "temporarily",
            "http 500",
            "http 502",
            "http 503",
            "http 504",
            "no image data",
        )
    )

_DATA_LABELS = (
    "Adobe",
    "Amazon",
    "Anthropic",
    "Apple",
    "Google",
    "Intuit",
    "Meta",
    "Microsoft",
    "Oracle",
    "Salesforce",
    "SAP",
    "ServiceNow",
    "OpenAI",
    "Nvidia",
    "Netflix",
    "Stripe",
    "Databricks",
    "Snowflake",
    "LinkedIn",
)

_LABEL_COLORS = {
    "Adobe": (46, 53, 223),
    "Amazon": (25, 168, 255),
    "Google": (218, 137, 66),
    "Meta": (217, 119, 42),
    "Microsoft": (77, 164, 44),
    "Oracle": (34, 50, 202),
    "Salesforce": (204, 133, 0),
    "SAP": (178, 111, 0),
    "ServiceNow": (105, 164, 82),
    "Intuit": (185, 105, 34),
}


def _should_disable_generation_model(exc: BaseException) -> bool:
    message = str(exc or "").lower()
    if not message:
        return False
    transient_markers = (
        "no image data",
        "timed out",
        "timeout",
        "request failed",
        "temporary",
        "connection reset",
        "connection aborted",
    )
    if any(marker in message for marker in transient_markers):
        return False
    return True


def _ascii_visual_text(text: str, limit: int = 240) -> str:
    normalized = unicodedata.normalize("NFKD", str(text or ""))
    cleaned = normalized.encode("ascii", "ignore").decode("ascii")
    cleaned = cleaned.replace("’", "'").replace("“", '"').replace("”", '"')
    cleaned = " ".join(cleaned.split()).strip()
    return cleaned[:limit].strip()


def _safe_line(text: str, limit: int) -> str:
    cleaned = _ascii_visual_text(text, limit)
    return cleaned[:limit].strip() or "VISUAL"


def _draw_multiline_text(
    canvas: np.ndarray,
    text: str,
    *,
    origin_x: int,
    origin_y: int,
    font_scale: float,
    color: tuple[int, int, int],
    thickness: int,
    max_chars: int,
    line_gap: int,
) -> int:
    y = origin_y
    for line in textwrap.wrap(text, width=max_chars) or [text]:
        cv2.putText(
            canvas,
            line,
            (origin_x, y),
            cv2.FONT_HERSHEY_SIMPLEX,
            font_scale,
            color,
            thickness,
            cv2.LINE_AA,
        )
        y += line_gap
    return y


def generate_motion_concept_clip(*, title: str, subtitle: str, accent: str, duration: float = 3.6) -> dict[str, str | int]:
    GENERATED_VISUALS_DIR.mkdir(parents=True, exist_ok=True)
    stem = f"generated_{uuid.uuid4().hex[:8]}"
    capture_path = GENERATED_VISUALS_DIR / f"{stem}.png"
    safe_title = _safe_line(title.upper(), 72)
    safe_subtitle = _safe_line(subtitle, 220)
    safe_accent = _safe_line(accent.upper(), 40)

    width, height = 812, 1444
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    top = np.array([37, 28, 17], dtype=np.float32)
    bottom = np.array([20, 15, 9], dtype=np.float32)
    for y in range(height):
        ratio = y / max(1, height - 1)
        color = (top * (1.0 - ratio) + bottom * ratio).astype(np.uint8)
        canvas[y, :] = color
    cv2.circle(canvas, (170, 210), 180, (110, 82, 45), -1, cv2.LINE_AA)
    cv2.circle(canvas, (650, 140), 120, (60, 165, 255), -1, cv2.LINE_AA)
    cv2.circle(canvas, (660, 1080), 220, (26, 52, 120), -1, cv2.LINE_AA)

    overlay = canvas.copy()
    for x in range(0, width, 70):
        cv2.line(overlay, (x, 0), (x, height), (255, 255, 255), 1, cv2.LINE_AA)
    for y in range(0, height, 70):
        cv2.line(overlay, (0, y), (width, y), (255, 255, 255), 1, cv2.LINE_AA)
    canvas = cv2.addWeighted(overlay, 0.05, canvas, 0.95, 0)

    cv2.rectangle(canvas, (42, 42), (260, 122), (86, 94, 112), -1, cv2.LINE_AA)
    cv2.putText(canvas, "GENERATED VISUAL", (62, 93), cv2.FONT_HERSHEY_SIMPLEX, 0.92, (255, 255, 255), 2, cv2.LINE_AA)

    bottom_y = _draw_multiline_text(
        canvas,
        safe_title,
        origin_x=44,
        origin_y=240,
        font_scale=1.52,
        color=(255, 255, 255),
        thickness=5,
        max_chars=14,
        line_gap=72,
    )

    card_top = bottom_y + 26
    card_bottom = min(height - 170, card_top + 260)
    cv2.rectangle(canvas, (42, card_top), (width - 42, card_bottom), (58, 64, 82), -1, cv2.LINE_AA)
    cv2.rectangle(canvas, (42, card_top), (width - 42, card_bottom), (76, 84, 105), 2, cv2.LINE_AA)
    _draw_multiline_text(
        canvas,
        safe_subtitle,
        origin_x=72,
        origin_y=card_top + 62,
        font_scale=1.02,
        color=(235, 237, 242),
        thickness=2,
        max_chars=30,
        line_gap=44,
    )

    bar_top = height - 152
    cv2.rectangle(canvas, (42, bar_top), (width - 42, height - 56), (69, 205, 244), -1, cv2.LINE_AA)
    cv2.putText(canvas, safe_accent, (68, bar_top + 62), cv2.FONT_HERSHEY_SIMPLEX, 1.06, (14, 23, 39), 3, cv2.LINE_AA)

    if not cv2.imwrite(str(capture_path), canvas):
        raise GeneratedVisualError("generated visual capture failed")

    clip_path = GENERATED_VISUALS_DIR / f"{stem}_clip.mp4"
    clip_command = [
        "ffmpeg",
        "-y",
        "-loop",
        "1",
        "-i",
        str(capture_path),
        "-t",
        str(duration),
        "-vf",
        "scale=812:1444:force_original_aspect_ratio=increase,crop=720:1280:x='46+14*sin(t*0.9)':y='88+18*cos(t*0.6)',format=yuv420p",
        "-r",
        "60",
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        str(clip_path),
    ]
    completed = subprocess.run(clip_command, capture_output=True, text=True)
    if completed.returncode != 0 or not clip_path.exists():
        detail = completed.stderr or completed.stdout or "generated visual clip failed"
        raise GeneratedVisualError(detail.strip())

    return {
        "id": f"generated_{uuid.uuid4().hex[:8]}",
        "filename": clip_path.name,
        "mediaType": "video/mp4",
        "url": f"/api/generated-assets/{clip_path.name}",
        "previewImageUrl": f"/api/generated-assets/{capture_path.name}",
        "size": clip_path.stat().st_size,
    }


def _build_veo_scene_prompt(
    *,
    title: str,
    subtitle: str,
    accent: str,
    scene_type: str,
    visual_form: str,
) -> str:
    title_text = _safe_prompt_line(title, 240)
    subtitle_text = _safe_prompt_line(subtitle, 700)
    accent_text = _safe_prompt_line(accent, 180)
    scene_type = _safe_prompt_line(scene_type, 40) or "concept"
    visual_form = _safe_prompt_line(visual_form, 60)
    return (
        "Create a premium 4-second vertical 9:16 video clip for a short-form character explainer. "
        "Use cinematic realistic motion, strong mobile composition, clear subject action, and a camera move that makes the idea immediately understandable. "
        "No subtitles, no captions, no watermarks, no logos unless explicitly requested, no unreadable UI text, no fake proof, no fake product page. "
        "Leave safe negative space around the lower portion so character cutouts and subtitles can be composited later. "
        f"Scene type: {scene_type}. "
        f"Visual form: {visual_form}. "
        f"Spoken line: {title_text}. "
        f"Target visual: {subtitle_text}. "
        f"Scene purpose: {accent_text}."
    ).strip()


def _download_video_url_bytes(url: str, *, timeout: int = 180) -> bytes:
    request = urllib_request.Request(str(url), headers={"User-Agent": "Mozilla/5.0 ProjectX/1.0"})
    with urllib_request.urlopen(request, timeout=timeout) as response:
        return response.read()


def _extract_first_url(text: str) -> str:
    match = re.search(r"https?://[^\s\"')<>]+", str(text or ""))
    if not match:
        return ""
    return match.group(0).rstrip(".,")


def _write_video_preview(video_path: Path, preview_path: Path) -> None:
    command = [
        "ffmpeg",
        "-y",
        "-ss",
        "0.2",
        "-i",
        str(video_path),
        "-frames:v",
        "1",
        "-vf",
        "scale=720:580:force_original_aspect_ratio=increase,crop=720:580",
        str(preview_path),
    ]
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0 or not preview_path.exists():
        raise GeneratedVisualError((completed.stderr or completed.stdout or "Veo preview extraction failed").strip())


def generate_veo_scene_clip(
    *,
    title: str,
    subtitle: str,
    accent: str,
    scene_type: str = "concept",
    visual_form: str = "",
    duration: int = 4,
    model: str = COMFLY_VEO_MODEL,
) -> dict[str, str | int]:
    GENERATED_VISUALS_DIR.mkdir(parents=True, exist_ok=True)
    prompt = _build_veo_scene_prompt(
        title=title,
        subtitle=subtitle,
        accent=accent,
        scene_type=scene_type,
        visual_form=visual_form,
    )
    errors: list[str] = []
    video_bytes: bytes | None = None
    source_url = ""
    provider_used = "comfly"
    comfly_unavailable = False

    try:
        initial_payload = video_generation(
            model=model,
            prompt=prompt,
            aspect_ratio="9:16",
            duration=max(4, min(8, int(duration or 4))),
            quality="720p",
            generate_audio=False,
            timeout=120,
        )
        final_payload = wait_for_video_generation(initial_payload, timeout=720, poll_interval=6)
        video_bytes, source_url = extract_video_bytes(final_payload)
    except ComflyError as exc:
        errors.append(f"videos/generations:{model}: {exc}")
        comfly_unavailable = _looks_like_provider_unavailable(exc)

    if not video_bytes and not comfly_unavailable:
        try:
            chat_payload = chat_completion(
                model=model,
                messages=[
                    {
                        "role": "user",
                        "content": prompt,
                    }
                ],
                temperature=0.2,
                timeout=720,
            )
            raw_text = extract_text(chat_payload)
            source_url = extract_video_url(chat_payload) or _extract_first_url(raw_text)
            if source_url:
                video_bytes = _download_video_url_bytes(source_url, timeout=180)
            else:
                errors.append(f"chat:{model}: no video URL in response")
        except (ComflyError, urllib_error.URLError, TimeoutError, OSError) as exc:
            errors.append(f"chat:{model}: {exc}")
            comfly_unavailable = comfly_unavailable or _looks_like_provider_unavailable(exc)

    vector_model = VECTORENGINE_VIDEO_MODEL or model
    if not video_bytes:
        try:
            initial_payload = vector_video_generation(
                model=vector_model,
                prompt=prompt,
                aspect_ratio="9:16",
                duration=max(4, min(8, int(duration or 4))),
                quality="720p",
                generate_audio=False,
                timeout=120,
            )
            final_payload = vector_wait_for_video_generation(initial_payload, timeout=720, poll_interval=6)
            video_bytes, source_url = vector_extract_video_bytes(final_payload)
            if video_bytes:
                provider_used = "vectorengine"
        except VectorEngineError as exc:
            errors.append(f"vectorengine:videos/generations:{vector_model}: {exc}")

    if not video_bytes:
        try:
            chat_payload = vector_chat_completion(
                model=vector_model,
                messages=[
                    {
                        "role": "user",
                        "content": prompt,
                    }
                ],
                temperature=0.2,
                timeout=720,
            )
            raw_text = extract_text(chat_payload)
            source_url = vector_extract_video_url(chat_payload) or _extract_first_url(raw_text)
            if source_url:
                video_bytes = _download_video_url_bytes(source_url, timeout=180)
                provider_used = "vectorengine"
            else:
                errors.append(f"vectorengine:chat:{vector_model}: no video URL in response")
        except (VectorEngineError, urllib_error.URLError, TimeoutError, OSError) as exc:
            errors.append(f"vectorengine:chat:{vector_model}: {exc}")

    if not video_bytes:
        detail = " | ".join(errors[-4:]) if errors else "Veo generation returned no video data."
        raise GeneratedVisualError(detail)
    if len(video_bytes) < 32_000:
        raise GeneratedVisualError("Veo generation returned a video payload that is too small to use.")

    stem = f"veo_{uuid.uuid4().hex[:8]}"
    clip_path = GENERATED_VISUALS_DIR / f"{stem}.mp4"
    preview_path = GENERATED_VISUALS_DIR / f"{stem}_preview.png"
    clip_path.write_bytes(video_bytes)
    try:
        _write_video_preview(clip_path, preview_path)
    except GeneratedVisualError as exc:
        raise GeneratedVisualError(f"Veo video downloaded but could not be decoded by ffmpeg: {exc}") from exc

    return {
        "id": f"generated_{uuid.uuid4().hex[:8]}",
        "filename": clip_path.name,
        "mediaType": "video/mp4",
        "url": f"/api/generated-assets/{clip_path.name}",
        "previewImageUrl": f"/api/generated-assets/{preview_path.name}",
        "size": clip_path.stat().st_size,
        "sourceUrl": f"{provider_used}:{vector_model if provider_used == 'vectorengine' else model}:{source_url}" if source_url else f"{provider_used}:{vector_model if provider_used == 'vectorengine' else model}",
        "provider": provider_used,
        "generationMode": "veo_clip",
    }


def _safe_prompt_line(text: str, limit: int) -> str:
    return " ".join(str(text or "").split())[:limit].strip()


def _detect_image_extension(image_bytes: bytes) -> str:
    if image_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if image_bytes.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if image_bytes.startswith(b"RIFF") and b"WEBP" in image_bytes[:32]:
        return "webp"
    return "png"


def _try_local_gemini_browser_image(*, prompt: str, timeout_seconds: int = 150) -> tuple[bytes, str] | None:
    payload = json.dumps(
        {
            "prompt": prompt,
            "timeoutMs": max(30000, int(timeout_seconds * 1000)),
            "returnBase64": False,
        }
    ).encode("utf-8")
    req = urllib_request.Request(
        _LOCAL_GEMINI_BROWSER_API,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib_request.urlopen(req, timeout=timeout_seconds + 10) as response:
            raw = response.read()
    except (urllib_error.URLError, TimeoutError, ConnectionError, OSError):
        return None
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except Exception:
        return None
    if not parsed.get("ok"):
        return None
    image_path = str(parsed.get("imagePath") or "").strip()
    if not image_path:
        return None
    path_obj = Path(image_path)
    if not path_obj.exists():
        return None
    image_bytes = path_obj.read_bytes()
    return image_bytes, f"local-gemini-browser:{image_path}"


def _build_scene_image_prompt(*, title: str, subtitle: str, accent: str, scene_type: str, visual_form: str = "") -> str:
    title_text = _safe_prompt_line(title, 220)
    subtitle_text = _safe_prompt_line(subtitle, 260)
    accent_text = _safe_prompt_line(accent, 120)
    normalized_visual_form = str(visual_form or "").lower().strip()
    scene_style = {
        "proof": "editorial evidence visual with charts, dashboards, data callouts, and clean information design",
        "product_demo": "premium product illustration that feels like a real software UI moment",
        "cta": "polished abstract product-marketing visual with blurred dashboard shapes, analytics energy, and no readable UI text",
        "brand_compare": "editorial comparison visual that clearly separates multiple companies or products",
        "brand_focus": "brand-specific editorial visual with recognizable company context",
        "reaction": "expressive cinematic reaction visual with strong emotion and motion energy",
        "concept": "tasteful conceptual editorial illustration",
        "transition": "minimal clean transition visual",
    }.get(scene_type, "premium editorial illustration")
    if normalized_visual_form == "screen_punchline":
        scene_style = "extremely realistic browser or app screenshot-style visual with believable UI spacing and crystal-clear readable text"
    return (
        "Create a premium horizontal 720x580 top-card scene image for a 9:16 short-form video. "
        "The image must look premium, modern, and visually specific, not like a generic motion card or code-drawn UI mockup. "
        "Avoid text-heavy posters, meme layouts, watermarks, fake app chrome, fake buttons, fake search boxes, and low-effort stock aesthetics. "
        "Do not place any readable words, labels, captions, or typography inside the image. "
        "Use strong composition, clean lighting, and high contrast for mobile viewing. "
        f"Primary line: {title_text}. "
        f"Visual brief: {subtitle_text}. "
        f"Scene purpose: {accent_text}. "
        f"Visual style: {scene_style}. "
        "Prefer realistic product, dashboard, chart, webpage, or editorial cues when relevant."
    ).strip()


def _prefers_gpt_image_2_scene(*, title: str, subtitle: str, accent: str, scene_type: str, visual_form: str = "") -> bool:
    blob = " ".join([title, subtitle, accent, scene_type, visual_form]).lower()
    if str(visual_form or "").lower().strip() in {"screen_punchline", "product_ui", "cta_page"}:
        return True
    if str(scene_type or "").lower() == "product_demo" and any(
        token in blob
        for token in (
            "ui",
            "interface",
            "chat",
            "prompt",
            "answer",
            "citation",
            "citations",
            "footnote",
            "source",
            "sources",
            "dashboard",
            "button",
            "play button",
            "album art",
            "waveform",
            "browser",
            "website",
            "homepage",
            "screen",
            "screenshot",
        )
    ):
        return True
    return any(
        token in blob
        for token in (
            "browser screenshot",
            "homepage screenshot",
            "website screenshot",
            "official homepage",
            "billing screen",
            "subscription screen",
            "search result",
            "search interface",
            "answer result",
            "chat interface",
            "prompt box",
            "source citations",
            "footnote numbers",
            "ui mockup",
            "interface mockup",
            "product ui",
            "dashboard",
            "split screen",
            "split-screen",
            "before and after",
            "typography",
            "exact text",
            "text card",
            "headline",
            "photoreal",
            "realistic photo",
            "tired programmer",
            "exhausted programmer",
            "late night",
            "laptop screen",
        )
    )


def _build_gpt_image_2_scene_prompt(*, title: str, subtitle: str, accent: str, scene_type: str, visual_form: str = "") -> str:
    title_text = _safe_prompt_line(title, 260)
    subtitle_text = _safe_prompt_line(subtitle, 520)
    accent_text = _safe_prompt_line(accent, 180)
    blob = f"{title_text} {subtitle_text} {accent_text} {scene_type} {visual_form}".lower()
    if str(visual_form or "").lower().strip() == "screen_punchline":
        return (
            "Create an ultra-realistic mobile-friendly browser or app screenshot for a short-form video top card. "
            "The UI should look convincingly real, clean, modern, and premium, with crisp readable on-screen text and believable layout spacing. "
            "This is a screen-based comedic payoff, so the exact on-screen wording matters and must be rendered clearly and correctly. "
            "Keep the composition vertically safe for 9:16 editing, with the main UI filling the upper portion of frame and no unnecessary clutter. "
            "No watermarks, no broken letters, no extra logos, no stock-photo feel. "
            f"Spoken line: {title_text}. "
            f"Target visual: {subtitle_text}. "
            f"Scene purpose: {accent_text}."
        ).strip()
    if any(token in blob for token in ("website screenshot", "homepage screenshot", "browser screenshot", "search interface", "answer result", "product ui", "dashboard", "ui mockup")):
        return (
            "Create a high-fidelity realistic desktop browser or product UI screenshot mockup for a short-form video top card. "
            "It should look like a clean modern SaaS/product screenshot, not an illustration and not a poster. "
            "Use accurate UI spacing, realistic browser/app chrome when requested, readable interface structure, and minimal text. "
            "Do not pretend this is real evidence; make it a polished visual mockup. "
            f"Spoken line: {title_text}. "
            f"Target visual: {subtitle_text}. "
            f"Scene purpose: {accent_text}. "
            "Avoid gibberish text, watermarks, extra logos, broken letters, and clutter."
        ).strip()
    if any(token in blob for token in ("typography", "exact text", "text card", "headline", "slogan")):
        return (
            "Create a premium horizontal typography card for a short-form video. "
            "Use bold modern editorial design, strong hierarchy, and clean negative space. "
            f"Main text should express: {title_text}. "
            f"Supporting context: {subtitle_text}. "
            f"Purpose: {accent_text}. "
            "Keep text short, readable, and correctly spelled. No watermark."
        ).strip()
    if any(token in blob for token in ("photoreal", "realistic photo", "tired programmer", "exhausted programmer", "late night", "laptop screen")):
        return (
            "Create a photorealistic editorial image for a short-form video top card. "
            "Natural camera perspective, realistic lighting, believable human posture, no staged stock-photo feel. "
            f"Spoken line: {title_text}. "
            f"Target visual: {subtitle_text}. "
            f"Scene purpose: {accent_text}. "
            "No readable text, no watermark, no fake UI unless explicitly requested."
        ).strip()
    return _build_scene_image_prompt(title=title, subtitle=subtitle, accent=accent, scene_type=scene_type, visual_form=visual_form)


def _fit_within(width: int, height: int, target_w: int, target_h: int) -> tuple[int, int]:
    scale = min(target_w / max(1, width), target_h / max(1, height))
    return max(1, int(round(width * scale))), max(1, int(round(height * scale)))


def _cover_size(width: int, height: int, target_w: int, target_h: int) -> tuple[int, int]:
    scale = max(target_w / max(1, width), target_h / max(1, height))
    return max(1, int(round(width * scale))), max(1, int(round(height * scale)))


def _crop_for_panel_focus(source: np.ndarray, target_w: int, target_h: int) -> np.ndarray:
    src_h, src_w = source.shape[:2]
    if src_h <= 0 or src_w <= 0 or target_w <= 0 or target_h <= 0:
        return source
    target_ratio = target_w / float(target_h)
    source_ratio = src_w / float(src_h)
    if source_ratio <= target_ratio * 1.15:
        return source

    crop_w = int(round(src_h * target_ratio))
    crop_w = max(1, min(src_w, crop_w))
    max_x = max(0, src_w - crop_w)
    # Evidence screenshots often carry the useful salary table/chart in the left-center region.
    x0 = int(round(max_x * 0.18))
    x0 = max(0, min(max_x, x0))

    crop_h = src_h
    if crop_h / float(crop_w) > target_h / float(target_w) * 1.25:
        desired_h = int(round(crop_w * (target_h / float(target_w))))
        desired_h = max(1, min(src_h, desired_h))
        max_y = max(0, src_h - desired_h)
        y0 = int(round(max_y * 0.22))
        y0 = max(0, min(max_y, y0))
        return source[y0 : y0 + desired_h, x0 : x0 + crop_w]
    return source[:, x0 : x0 + crop_w]


def _render_vertical_scene_image(image_bytes: bytes, output_path: str) -> None:
    source = cv2.imdecode(np.frombuffer(image_bytes, dtype=np.uint8), cv2.IMREAD_COLOR)
    if source is None:
        raise GeneratedVisualError("Generated image could not be decoded.")

    target_w, target_h = 1024, 1792
    src_h, src_w = source.shape[:2]
    bg_w, bg_h = _cover_size(src_w, src_h, target_w, target_h)
    background = cv2.resize(source, (bg_w, bg_h), interpolation=cv2.INTER_LINEAR)
    x0 = max(0, (bg_w - target_w) // 2)
    y0 = max(0, (bg_h - target_h) // 2)
    background = background[y0 : y0 + target_h, x0 : x0 + target_w]
    background = cv2.GaussianBlur(background, (0, 0), sigmaX=26, sigmaY=26)
    background = cv2.addWeighted(background, 0.62, np.full_like(background, 14), 0.38, 0)

    fg_w, fg_h = _fit_within(src_w, src_h, int(target_w * 0.9), int(target_h * 0.72))
    foreground = cv2.resize(source, (fg_w, fg_h), interpolation=cv2.INTER_AREA)
    canvas = background.copy()
    top = max(0, (target_h - fg_h) // 2)
    left = max(0, (target_w - fg_w) // 2)
    shadow = canvas.copy()
    cv2.rectangle(shadow, (left - 18, top - 18), (left + fg_w + 18, top + fg_h + 18), (0, 0, 0), -1, cv2.LINE_AA)
    canvas = cv2.addWeighted(shadow, 0.22, canvas, 0.78, 0)
    canvas[top : top + fg_h, left : left + fg_w] = foreground

    if not cv2.imwrite(output_path, canvas):
        raise GeneratedVisualError("Failed to save vertical AI scene image.")


def _render_top_card_scene_image(image_bytes: bytes, output_path: str) -> None:
    source = cv2.imdecode(np.frombuffer(image_bytes, dtype=np.uint8), cv2.IMREAD_COLOR)
    if source is None:
        raise GeneratedVisualError("Generated image could not be decoded.")

    target_w, target_h = 720, 580
    src_h, src_w = source.shape[:2]
    bg_w, bg_h = _cover_size(src_w, src_h, target_w, target_h)
    card = cv2.resize(source, (bg_w, bg_h), interpolation=cv2.INTER_LINEAR)
    x0 = max(0, (bg_w - target_w) // 2)
    y0 = max(0, (bg_h - target_h) // 2)
    card = card[y0 : y0 + target_h, x0 : x0 + target_w]

    # Keep AI-generated art as the visual language; only add a subtle safe crop treatment.
    vignette = np.zeros_like(card)
    cv2.rectangle(vignette, (0, 0), (target_w, target_h), (18, 22, 28), -1, cv2.LINE_AA)
    card = cv2.addWeighted(card, 0.94, vignette, 0.06, 0)
    cv2.rectangle(card, (0, 0), (target_w, 7), (34, 42, 55), -1, cv2.LINE_AA)
    cv2.rectangle(card, (0, target_h - 7), (target_w, target_h), (45, 139, 214), -1, cv2.LINE_AA)

    if not cv2.imwrite(output_path, card):
        raise GeneratedVisualError("Failed to save top-card AI scene image.")


def _render_top_card_fit_image(image_bytes: bytes, output_path: str) -> None:
    source = cv2.imdecode(np.frombuffer(image_bytes, dtype=np.uint8), cv2.IMREAD_COLOR)
    if source is None:
        raise GeneratedVisualError("Generated image could not be decoded.")

    target_w, target_h = 720, 580
    src_h, src_w = source.shape[:2]
    fg_w, fg_h = _fit_within(src_w, src_h, target_w, target_h)
    foreground = cv2.resize(source, (fg_w, fg_h), interpolation=cv2.INTER_AREA)
    canvas = np.full((target_h, target_w, 3), (18, 22, 28), dtype=np.uint8)
    left = max(0, (target_w - fg_w) // 2)
    top = max(0, (target_h - fg_h) // 2)
    canvas[top : top + fg_h, left : left + fg_w] = foreground
    cv2.rectangle(canvas, (0, 0), (target_w, 7), (34, 42, 55), -1, cv2.LINE_AA)
    cv2.rectangle(canvas, (0, target_h - 7), (target_w, target_h), (45, 139, 214), -1, cv2.LINE_AA)

    if not cv2.imwrite(output_path, canvas):
        raise GeneratedVisualError("Failed to save fitted top-card AI image.")


def _build_data_backdrop_prompt(*, title: str, subtitle: str, accent: str, scene_type: str, visual_kind: str, point_count: int, data_context: str = "") -> str:
    kind_direction = {
        "bars": f"Design around {max(2, point_count)} clean horizontal bar lanes with subtle depth and clear empty label/value zones.",
        "single": "Design around one hero metric module with a premium dashboard-card feel.",
        "compare": "Design around two balanced side-by-side comparison panels with a restrained versus motif.",
        "spread": "Design around a wide gap or arrow motif that leaves room for one exact spread value.",
        "concept": "Design a conceptual editorial card about company choice mattering more than category.",
        "cta-ui": "Design a polished SaaS search/query interface card with empty fields and clean product-dashboard energy.",
    }.get(visual_kind, "Design a tasteful editorial data visual background.")
    return (
        "Create a premium horizontal visual card background for a 9:16 short-form video top overlay. "
        "The final crop is 720x580, so use a clean editorial composition with generous negative space. "
        "Make it feel like high-end information design, data analytics, SaaS dashboard, data journalism, or modern business editorial art. "
        f"{kind_direction} "
        "Do not include readable text, numbers, company names, logos, UI labels, watermarks, fake captions, or typographic posters. "
        "Use abstract chart shapes, polished panels, subtle depth, and tasteful lighting only. "
        "Leave clear space in the upper-left for title text and leave the middle open for exact data labels that will be added later. "
        f"Scene type: {_safe_prompt_line(scene_type, 60)}. "
        f"Visual kind: {_safe_prompt_line(visual_kind, 40)}. "
        f"{_safe_prompt_line(data_context, 700)} "
        f"Spoken line context: {_safe_prompt_line(title, 220)}. "
        f"Visual brief: {_safe_prompt_line(subtitle, 180)}. "
        f"Scene purpose: {_safe_prompt_line(accent, 140)}."
    ).strip()


def _try_ai_data_backdrop(*, title: str, subtitle: str, accent: str, scene_type: str, visual_kind: str, point_count: int, data_context: str = "") -> np.ndarray | None:
    prompt = _build_data_backdrop_prompt(title=title, subtitle=subtitle, accent=accent, scene_type=scene_type, visual_kind=visual_kind, point_count=point_count, data_context=data_context)
    cache_key = hashlib.sha1(prompt.encode("utf-8")).hexdigest()[:16]
    cache_path = GENERATED_VISUALS_DIR / f"backdrop_{cache_key}.png"
    if cache_path.exists():
        cached = cv2.imread(str(cache_path), cv2.IMREAD_COLOR)
        if cached is not None:
            return cv2.resize(cached, (720, 580), interpolation=cv2.INTER_AREA)
    image_bytes: bytes | None = None
    model_errors: list[str] = []
    for model_name in ("gemini-3.1-flash-image-preview", "gemini-3-pro-image-preview"):
        if model_name in _DISABLED_BACKDROP_MODELS:
            continue
        try:
            image_bytes, _source_url = image_generation_chat(
                model=model_name,
                prompt=prompt,
                temperature=0.2,
                timeout=35 if model_name == "gemini-3.1-flash-image-preview" else 90,
            )
            if image_bytes:
                break
        except VectorEngineError as exc:
            model_errors.append(f"vector:{model_name}: {exc}")
            _DISABLED_BACKDROP_MODELS.add(model_name)
            continue
    for model_name in ("gpt-image-2", "gpt-image-1.5"):
        if image_bytes:
            break
        if model_name in _DISABLED_BACKDROP_MODELS:
            continue
        try:
            payload = image_generation(
                model=model_name,
                prompt=prompt,
                size="1024x1024",
                quality="high",
                response_format="url",
                timeout=65,
            )
            image_bytes, _source_url = extract_image_bytes(payload)
            if image_bytes:
                break
        except ComflyError as exc:
            model_errors.append(f"comfly:{model_name}: {exc}")
            _DISABLED_BACKDROP_MODELS.add(model_name)
            continue
    if not image_bytes:
        if model_errors:
            error_path = GENERATED_VISUALS_DIR / "last_data_backdrop_error.txt"
            try:
                error_path.write_text("\n".join(model_errors[-8:]), encoding="utf-8")
            except Exception:
                pass
        return None
    source = cv2.imdecode(np.frombuffer(image_bytes, dtype=np.uint8), cv2.IMREAD_COLOR)
    if source is None:
        return None
    src_h, src_w = source.shape[:2]
    bg_w, bg_h = _cover_size(src_w, src_h, 720, 580)
    background = cv2.resize(source, (bg_w, bg_h), interpolation=cv2.INTER_LINEAR)
    x0 = max(0, (bg_w - 720) // 2)
    y0 = max(0, (bg_h - 580) // 2)
    card = background[y0 : y0 + 580, x0 : x0 + 720]
    # Keep model aesthetics visible, but reserve readability for exact deterministic overlays.
    card = cv2.GaussianBlur(card, (0, 0), sigmaX=0.4, sigmaY=0.4)
    wash = np.full_like(card, (242, 239, 231))
    card = cv2.addWeighted(card, 0.42, wash, 0.58, 0)
    try:
        cv2.imwrite(str(cache_path), card)
    except Exception:
        pass
    return card


def generate_ai_scene_image(
    *,
    title: str,
    subtitle: str,
    accent: str,
    scene_type: str = "concept",
    visual_form: str = "",
    model: str = "gpt-image-2",
) -> dict[str, str | int]:
    GENERATED_VISUALS_DIR.mkdir(parents=True, exist_ok=True)
    prompt = _build_scene_image_prompt(
        title=title,
        subtitle=subtitle,
        accent=accent,
        scene_type=scene_type,
        visual_form=visual_form,
    )
    prefers_gpt_image_2 = True
    if prefers_gpt_image_2:
        prompt = _build_gpt_image_2_scene_prompt(
            title=title,
            subtitle=subtitle,
            accent=accent,
            scene_type=scene_type,
            visual_form=visual_form,
        )
    prompt_variants = [
        prompt,
        (
            f"Create one clear mobile-first visual for this scene. "
            f"Keep composition simple. "
            f"{'Use realistic browser or product UI chrome only if the target visual asks for a screenshot/mockup. ' if prefers_gpt_image_2 else 'No extra text, no browser chrome. '}"
            f"{_safe_prompt_line(subtitle, 260)} "
            f"Spoken line: {_safe_prompt_line(title, 180)}. "
            f"Purpose: {_safe_prompt_line(accent, 100)}."
        ).strip(),
        (
            f"Single clean concept image. "
            f"{_safe_prompt_line(subtitle, 220)} "
            f"Minimal background, strong focal subject, legible visual metaphor, no extra labels."
        ).strip(),
    ]
    vector_models: list[str] = list(VECTORENGINE_IMAGE_MODELS or ())
    comfly_models: list[str] = [str(model or "gpt-image-2").strip() or "gpt-image-2"]
    seen_comfly_models: set[str] = set()
    seen_vector_models: set[str] = set()
    image_bytes: bytes | None = None
    source_url = ""
    errors: list[str] = []
    if not prefers_gpt_image_2:
        local_result = _try_local_gemini_browser_image(prompt=prompt_variants[0], timeout_seconds=150)
        if local_result:
            image_bytes, source_url = local_result
        else:
            errors.append("local-gemini-browser: unavailable or failed")

    comfly_unavailable = False
    for model_name in comfly_models:
        if image_bytes:
            break
        normalized = str(model_name or "").strip()
        disabled_key = f"comfly:{normalized}"
        if not normalized or normalized in seen_comfly_models or disabled_key in _DISABLED_AI_SCENE_MODELS:
            continue
        seen_comfly_models.add(normalized)
        for prompt_index, prompt_variant in enumerate(prompt_variants):
            for retry_index in range(2):
                try:
                    payload = image_generation(
                        model=normalized,
                        prompt=prompt_variant,
                        size="1024x1024",
                        quality="high",
                        response_format="url",
                        timeout=90,
                    )
                    image_bytes, source_url = extract_image_bytes(payload)
                    if image_bytes:
                        source_url = f"comfly:{normalized}:{source_url}"
                    else:
                        errors.append(f"comfly:{normalized}:p{prompt_index}: no image data")
                        comfly_unavailable = True
                        break
                except ComflyError as exc:
                    errors.append(f"comfly:{normalized}:p{prompt_index}: {exc}")
                    if _should_disable_generation_model(exc):
                        _DISABLED_AI_SCENE_MODELS.add(disabled_key)
                        break
                    if _looks_like_provider_unavailable(exc):
                        comfly_unavailable = True
                        break
                    if retry_index == 1:
                        break
                    continue
                if image_bytes:
                    break
            if comfly_unavailable:
                break
            if image_bytes:
                break
        if image_bytes or comfly_unavailable:
            break

    for model_name in vector_models:
        if image_bytes:
            break
        normalized = str(model_name or "").strip()
        disabled_key = f"vectorengine:{normalized}"
        if not normalized or normalized in seen_vector_models or disabled_key in _DISABLED_AI_SCENE_MODELS:
            continue
        seen_vector_models.add(normalized)
        for prompt_index, prompt_variant in enumerate(prompt_variants):
            for retry_index in range(2):
                try:
                    if normalized.startswith("gemini-"):
                        image_bytes, source_url = image_generation_chat(
                            model=normalized,
                            prompt=prompt_variant,
                            temperature=0.18 if prompt_index == 0 else 0.12,
                            timeout=35 if normalized == "gemini-3.1-flash-image-preview" else 90,
                        )
                    else:
                        payload = vector_image_generation(
                            model=normalized,
                            prompt=prompt_variant,
                            size="1024x1024",
                            quality="high",
                            response_format="url",
                            timeout=90,
                        )
                        image_bytes, source_url = vector_extract_image_bytes(payload)
                    if image_bytes:
                        source_url = f"vectorengine:{normalized}:{source_url}"
                    else:
                        errors.append(f"vectorengine:{normalized}:p{prompt_index}: no image data")
                        break
                except VectorEngineError as exc:
                    errors.append(f"vectorengine:{normalized}:p{prompt_index}: {exc}")
                    if _should_disable_generation_model(exc):
                        _DISABLED_AI_SCENE_MODELS.add(disabled_key)
                        break
                    if retry_index == 1:
                        break
                    continue
                if image_bytes:
                    break
            if image_bytes:
                break

    if not image_bytes:
        detail = " | ".join(errors[-4:]) if errors else "AI image generation returned no image data."
        raise GeneratedVisualError(detail)

    stem = f"generated_{uuid.uuid4().hex[:8]}"
    raw_extension = _detect_image_extension(image_bytes)
    raw_path = GENERATED_VISUALS_DIR / f"{stem}_raw.{raw_extension}"
    raw_path.write_bytes(image_bytes)
    image_path = GENERATED_VISUALS_DIR / f"{stem}.png"
    _render_top_card_scene_image(image_bytes, str(image_path))
    media_type = "image/png"

    return {
        "id": f"generated_{uuid.uuid4().hex[:8]}",
        "filename": image_path.name,
        "mediaType": media_type,
        "url": f"/api/generated-assets/{image_path.name}",
        "previewImageUrl": f"/api/generated-assets/{image_path.name}",
        "size": image_path.stat().st_size,
        "sourceUrl": source_url,
    }


def _ordered_data_labels(text: str) -> list[str]:
    blob = _ascii_visual_text(text, 600)
    hits: list[tuple[int, str]] = []
    for label in _DATA_LABELS:
        for match in re.finditer(rf"\b{re.escape(label)}\b", blob, flags=re.IGNORECASE):
            hits.append((match.start(), label))
    result: list[str] = []
    for _pos, label in sorted(hits, key=lambda item: item[0]):
        if label not in result:
            result.append(label)
    return result


def _money_values(text: str) -> list[tuple[int, float, str]]:
    values: list[tuple[int, float, str]] = []
    blob = _ascii_visual_text(text, 700)
    for match in re.finditer(r"(\$?)\s*(\d+(?:\.\d+)?)\s*([kKmMbB%]?)", blob):
        marker = match.group(1) or ""
        suffix = (match.group(3) or "").upper()
        if marker != "$" and suffix not in {"K", "M", "B", "%"}:
            continue
        try:
            value = float(match.group(2))
        except ValueError:
            continue
        unit = suffix or ("K" if marker == "$" else "")
        values.append((match.start(), value, unit))
    return values


def _direct_label_value(label: str, text: str) -> tuple[float, str] | None:
    blob = _ascii_visual_text(text, 700)
    escaped = re.escape(label)
    patterns = (
        rf"\b{escaped}\b\s*(?:[:=-]|hits?|pays?|paid|median|comp|tc|total comp|is|at)?\s*\$?\s*(\d+(?:\.\d+)?)\s*([kKmMbB%]?)",
        rf"\$?\s*(\d+(?:\.\d+)?)\s*([kKmMbB%]?)[^A-Za-z]{{0,18}}(?:at|for|from|in)?\s*\b{escaped}\b",
    )
    for pattern in patterns:
        match = re.search(pattern, blob, flags=re.IGNORECASE)
        if not match:
            continue
        try:
            value = float(match.group(1))
        except ValueError:
            continue
        return value, (match.group(2) or "K").upper()
    return None


def _extract_chart_points(title: str, subtitle: str) -> list[dict[str, str | float]]:
    line = _ascii_visual_text(title, 700)
    visual = _ascii_visual_text(subtitle, 700)
    line_labels = _ordered_data_labels(line)
    visual_labels = _ordered_data_labels(visual)
    values = _money_values(line)
    points: list[dict[str, str | float]] = []

    for label in line_labels:
        direct = _direct_label_value(label, line)
        if direct:
            value, unit = direct
            points.append({"label": label, "value": value, "unit": unit or "K"})

    if not points and line_labels and values:
        if len(line_labels) == len(values):
            for label, (_pos, value, unit) in zip(line_labels, values):
                points.append({"label": label, "value": value, "unit": unit or "K"})
        elif len(line_labels) == 1:
            _pos, value, unit = values[0]
            points.append({"label": line_labels[0], "value": value, "unit": unit or "K"})

    if not points and visual_labels and values:
        labels = visual_labels[: len(values)]
        for label, (_pos, value, unit) in zip(labels, values):
            points.append({"label": label, "value": value, "unit": unit or "K"})

    if not points and values:
        fallback_labels = ["HIGH", "LOW"] if len(values) >= 2 else ["VALUE"]
        for label, (_pos, value, unit) in zip(fallback_labels, values):
            points.append({"label": label, "value": value, "unit": unit or "K"})

    deduped: list[dict[str, str | float]] = []
    seen: set[str] = set()
    for point in points:
        label_key = str(point.get("label") or "").lower()
        if label_key in seen:
            continue
        seen.add(label_key)
        deduped.append(point)
    return deduped[:4]


def _format_value(value: float, unit: str) -> str:
    number = int(value) if abs(value - int(value)) < 0.05 else round(value, 1)
    prefix = "$" if str(unit).upper() in {"K", "M", "B", ""} else ""
    return f"{prefix}{number}{str(unit or 'K').upper()}"


def _data_context_summary(*, title: str, subtitle: str, points: list[dict[str, str | float]], labels: list[str]) -> str:
    parts: list[str] = []
    if points:
        parts.append(
            "Exact data points: "
            + "; ".join(
                f"{_safe_prompt_line(str(point.get('label') or 'Item'), 40)} = {_format_value(float(point.get('value') or 0), str(point.get('unit') or 'K'))}"
                for point in points
            )
        )
    elif labels:
        parts.append("Named entities: " + ", ".join(_safe_prompt_line(label, 40) for label in labels[:4]))
    title_labels = _ordered_data_labels(title)
    subtitle_labels = _ordered_data_labels(subtitle)
    if title_labels or subtitle_labels:
        parts.append("Brand/entity focus: " + ", ".join(dict.fromkeys([*title_labels, *subtitle_labels]).keys()))
    values = _money_values(title)
    if values:
        parts.append("Spoken numeric values: " + ", ".join(_format_value(value, unit or "K") for _pos, value, unit in values[:6]))
    return " ".join(parts)[:700]


def _label_color(label: str, index: int) -> tuple[int, int, int]:
    return _LABEL_COLORS.get(label, ((72 + index * 41) % 190 + 30, (118 + index * 33) % 150 + 50, (172 + index * 57) % 120 + 80))


def _draw_pill(canvas: np.ndarray, x1: int, y1: int, x2: int, y2: int, color: tuple[int, int, int]) -> None:
    radius = max(6, (y2 - y1) // 2)
    cv2.rectangle(canvas, (x1 + radius, y1), (x2 - radius, y2), color, -1, cv2.LINE_AA)
    cv2.circle(canvas, (x1 + radius, y1 + radius), radius, color, -1, cv2.LINE_AA)
    cv2.circle(canvas, (x2 - radius, y1 + radius), radius, color, -1, cv2.LINE_AA)


def _blend_rect(canvas: np.ndarray, x1: int, y1: int, x2: int, y2: int, color: tuple[int, int, int], alpha: float) -> None:
    x1 = max(0, min(canvas.shape[1], x1))
    x2 = max(0, min(canvas.shape[1], x2))
    y1 = max(0, min(canvas.shape[0], y1))
    y2 = max(0, min(canvas.shape[0], y2))
    if x2 <= x1 or y2 <= y1:
        return
    overlay = canvas.copy()
    cv2.rectangle(overlay, (x1, y1), (x2, y2), color, -1, cv2.LINE_AA)
    canvas[y1:y2, x1:x2] = cv2.addWeighted(overlay[y1:y2, x1:x2], alpha, canvas[y1:y2, x1:x2], 1.0 - alpha, 0)


def _draw_data_header(canvas: np.ndarray, title: str, subtitle: str, *, label: str = "DATA SNAPSHOT") -> None:
    title_y = 82
    if label:
        cv2.putText(canvas, label, (32, 42), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (92, 84, 72), 2, cv2.LINE_AA)
    else:
        title_y = 58
    title_end_y = _draw_multiline_text(
        canvas,
        _safe_line(title, 90),
        origin_x=32,
        origin_y=title_y,
        font_scale=0.72,
        color=(28, 34, 43),
        thickness=2,
        max_chars=36,
        line_gap=32,
    )
    subtitle_text = _safe_line(subtitle, 120)
    if subtitle_text and subtitle_text != "VISUAL":
        _draw_multiline_text(
            canvas,
            subtitle_text,
            origin_x=32,
            origin_y=max(142, title_end_y + 4),
            font_scale=0.42,
            color=(86, 95, 108),
            thickness=1,
            max_chars=62,
            line_gap=20,
        )


def _draw_bar_chart(canvas: np.ndarray, points: list[dict[str, str | float]]) -> None:
    max_value = max(float(point.get("value") or 0) for point in points) or 1.0
    chart_x, chart_y = 38, 198
    label_w = 142
    bar_w = 390
    row_h = 86 if len(points) <= 3 else 70
    _blend_rect(canvas, 24, chart_y - 26, 696, chart_y + row_h * len(points) + 24, (255, 255, 255), 0.22)
    for index, point in enumerate(points):
        y = chart_y + index * row_h
        label = _safe_line(str(point.get("label") or f"ITEM {index + 1}"), 18)
        value = float(point.get("value") or 0)
        unit = str(point.get("unit") or "K")
        color = _label_color(label, index)
        _blend_rect(canvas, chart_x, y - 7, 674, y + 54, (255, 255, 255), 0.34)
        _draw_pill(canvas, chart_x + 4, y + 8, chart_x + 128, y + 44, color)
        cv2.putText(canvas, label.upper()[:13], (chart_x + 20, y + 32), cv2.FONT_HERSHEY_SIMPLEX, 0.44, (255, 255, 255), 2, cv2.LINE_AA)
        track_x = chart_x + label_w
        track_y = y + 10
        _draw_pill(canvas, track_x, track_y, track_x + bar_w, track_y + 30, (229, 232, 232))
        fill_w = max(58, int(round(bar_w * value / max_value)))
        _draw_pill(canvas, track_x, track_y, track_x + fill_w, track_y + 30, color)
        cv2.putText(canvas, _format_value(value, unit), (track_x + bar_w + 18, y + 35), cv2.FONT_HERSHEY_SIMPLEX, 0.74, (25, 29, 36), 2, cv2.LINE_AA)
        cv2.line(canvas, (track_x, y + 66), (662, y + 66), (215, 219, 220), 1, cv2.LINE_AA)


def _draw_single_value(canvas: np.ndarray, point: dict[str, str | float]) -> None:
    label = _safe_line(str(point.get("label") or "VALUE"), 24)
    value = float(point.get("value") or 0)
    unit = str(point.get("unit") or "K")
    color = _label_color(label, 0)
    _draw_pill(canvas, 54, 230, 260, 282, color)
    cv2.putText(canvas, label.upper()[:17], (78, 264), cv2.FONT_HERSHEY_SIMPLEX, 0.68, (255, 255, 255), 2, cv2.LINE_AA)
    cv2.putText(canvas, _format_value(value, unit), (54, 390), cv2.FONT_HERSHEY_SIMPLEX, 2.42, (27, 33, 42), 5, cv2.LINE_AA)
    cv2.putText(canvas, "MEDIAN VALUE", (58, 438), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (92, 101, 112), 2, cv2.LINE_AA)
    cv2.rectangle(canvas, (54, 478), (666, 510), (225, 229, 231), -1, cv2.LINE_AA)
    cv2.rectangle(canvas, (54, 478), (612, 510), color, -1, cv2.LINE_AA)


def _draw_spread(canvas: np.ndarray, title: str, points: list[dict[str, str | float]]) -> None:
    values = _money_values(title)
    spread_index = 0
    title_blob = _ascii_visual_text(title, 700).lower()
    if values and ("spread" in title_blob or "gap" in title_blob or "difference" in title_blob):
        spread_index = len(values) - 1
    spread_value = values[spread_index][1] if values else 0
    spread_unit = values[spread_index][2] if values else "K"
    cv2.putText(canvas, _format_value(spread_value, spread_unit), (62, 330), cv2.FONT_HERSHEY_SIMPLEX, 2.2, (27, 33, 42), 5, cv2.LINE_AA)
    cv2.putText(canvas, "SPREAD INSIDE ONE CATEGORY", (68, 382), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (92, 101, 112), 2, cv2.LINE_AA)
    cv2.line(canvas, (82, 470), (638, 470), (34, 42, 55), 5, cv2.LINE_AA)
    cv2.line(canvas, (638, 470), (610, 448), (34, 42, 55), 5, cv2.LINE_AA)
    cv2.line(canvas, (638, 470), (610, 492), (34, 42, 55), 5, cv2.LINE_AA)
    left = _safe_line(str(points[0].get("label") if points else "LOW"), 16)
    right = _safe_line(str(points[-1].get("label") if len(points) > 1 else "HIGH"), 16)
    cv2.putText(canvas, left.upper(), (82, 528), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (92, 101, 112), 2, cv2.LINE_AA)
    cv2.putText(canvas, right.upper(), (512, 528), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (92, 101, 112), 2, cv2.LINE_AA)


def _draw_compare(canvas: np.ndarray, labels: list[str]) -> None:
    labels = labels[:2] if len(labels) >= 2 else ["OPTION A", "OPTION B"]
    boxes = ((50, 248, 306, 430), (414, 248, 670, 430))
    for index, (label, box) in enumerate(zip(labels, boxes)):
        x1, y1, x2, y2 = box
        color = _label_color(label, index)
        _rounded_panel(canvas, (x1, y1), (x2, y2), color=(252, 252, 249), radius=28)
        cv2.rectangle(canvas, (x1, y1), (x2, y2), color, 4, cv2.LINE_AA)
        cv2.putText(canvas, _safe_line(label.upper(), 18), (x1 + 32, y1 + 98), cv2.FONT_HERSHEY_SIMPLEX, 0.88, (27, 33, 42), 3, cv2.LINE_AA)
        cv2.putText(canvas, "COMP", (x1 + 34, y1 + 138), cv2.FONT_HERSHEY_SIMPLEX, 0.48, (92, 101, 112), 2, cv2.LINE_AA)
    cv2.circle(canvas, (360, 340), 43, (34, 42, 55), -1, cv2.LINE_AA)
    cv2.putText(canvas, "VS", (337, 352), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (255, 255, 255), 2, cv2.LINE_AA)


def _draw_category_concept(canvas: np.ndarray) -> None:
    cv2.putText(canvas, "CATEGORY", (52, 315), cv2.FONT_HERSHEY_SIMPLEX, 0.78, (94, 101, 109), 2, cv2.LINE_AA)
    cv2.putText(canvas, "<", (310, 328), cv2.FONT_HERSHEY_SIMPLEX, 1.48, (34, 42, 55), 4, cv2.LINE_AA)
    cv2.putText(canvas, "COMPANY", (392, 318), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (27, 33, 42), 3, cv2.LINE_AA)
    cv2.rectangle(canvas, (392, 350), (646, 368), (45, 139, 214), -1, cv2.LINE_AA)
    cv2.putText(canvas, "Pick the company, not just the category.", (54, 468), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (92, 101, 112), 2, cv2.LINE_AA)


def _draw_cta_ui(canvas: np.ndarray, *, title: str = "Product Explorer", prompt_text: str = "Ask a question...") -> None:
    _rounded_panel(canvas, (46, 218), (674, 500), color=(252, 252, 249), radius=28)
    cv2.rectangle(canvas, (46, 218), (674, 500), (215, 220, 222), 2, cv2.LINE_AA)
    cv2.putText(canvas, title[:32], (78, 272), cv2.FONT_HERSHEY_SIMPLEX, 0.74, (27, 33, 42), 2, cv2.LINE_AA)
    _draw_pill(canvas, 78, 302, 642, 356, (242, 244, 245))
    cv2.putText(canvas, prompt_text[:36], (106, 337), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (69, 78, 89), 2, cv2.LINE_AA)
    _draw_pill(canvas, 78, 392, 256, 436, (45, 139, 214))
    cv2.putText(canvas, "PLAIN ENGLISH", (98, 420), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 2, cv2.LINE_AA)
    _draw_pill(canvas, 278, 392, 446, 436, (34, 42, 55))
    cv2.putText(canvas, "VISUAL ANSWER", (298, 420), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 2, cv2.LINE_AA)
    _draw_pill(canvas, 468, 392, 642, 436, (246, 171, 41))
    cv2.putText(canvas, "COMMENT LINK", (490, 420), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (24, 31, 42), 2, cv2.LINE_AA)


def _clean_data_visual_subtitle(subtitle: str, points: list[dict[str, str | float]], title: str) -> str:
    point_labels = [str(point.get("label") or "") for point in points if str(point.get("label") or "")]
    if not point_labels:
        return subtitle
    line_labels = _ordered_data_labels(title)
    subtitle_labels = _ordered_data_labels(subtitle)
    if line_labels:
        extras = [label for label in subtitle_labels if label not in point_labels]
        if extras:
            return f"Focused on spoken entities: {', '.join(point_labels[:3])}"
    return subtitle


def _data_visual_kind(*, blob: str, points: list[dict[str, str | float]], labels: list[str], scene_type: str) -> str:
    if str(scene_type or "").lower() == "cta" or ("data explorer" in blob and "plain english" in blob):
        return "cta-ui"
    if "category < company" in blob or ("category" in blob and "company" in blob and "matters more" in blob):
        return "concept"
    if len(points) >= 2 and any(token in blob for token in ("bar", "bars", "bar chart", "chart", "range", "ranges from", "down to")):
        return "bars"
    if ("spread" in blob or "gap" in blob or "difference" in blob) and len(points) <= 2:
        return "spread"
    if len(points) >= 2:
        return "bars"
    if len(points) == 1:
        return "single"
    if len(labels) >= 2:
        return "compare"
    return "generic"


def _data_visual_header_title(*, visual_kind: str, points: list[dict[str, str | float]], labels: list[str]) -> str:
    point_labels = [str(point.get("label") or "") for point in points if str(point.get("label") or "")]
    if visual_kind == "cta-ui":
        return "Ask comp questions in plain English"
    if visual_kind == "concept":
        return "Company beats category"
    if visual_kind == "spread":
        return "Comp spread"
    if visual_kind == "single" and point_labels:
        return point_labels[0]
    if visual_kind in {"bars", "compare"}:
        source = point_labels or labels
        if len(source) >= 2:
            return f"{source[0]} vs {source[1]}"
        if source:
            return source[0]
    if labels:
        return labels[0]
    return ""


def _build_data_reference_redesign_prompt(*, title: str, subtitle: str, accent: str, scene_type: str, visual_kind: str, data_context: str = "") -> str:
    return (
        "Use the attached exact data reference card as composition guidance for a premium horizontal 720x580 top-card visual. "
        "The attachment is the source of truth for layout, entities, values, and relative bar lengths, but your output should be the art/background layer only. "
        "Do not render readable company names, numbers, logos, labels, captions, or text; exact data will be overlaid later by the production renderer. "
        "Make the visual feel like high-end data journalism and modern data analytics, not a plain code chart. "
        "Improve depth, composition, materials, lighting, spacing, and background texture. "
        "Preserve the approximate chart geometry and visual hierarchy as abstract shapes only. "
        "Avoid adding unrelated companies, extra numbers, watermarks, fake browser chrome, or dense unreadable UI. "
        "Keep label and value zones clean because exact labels will be overlaid after generation. "
        f"{_safe_prompt_line(data_context, 700)} "
        f"Scene type: {_safe_prompt_line(scene_type, 60)}. "
        f"Visual kind: {_safe_prompt_line(visual_kind, 40)}. "
        f"Spoken line: {_safe_prompt_line(title, 220)}. "
        f"Visual brief: {_safe_prompt_line(subtitle, 180)}. "
        f"Purpose: {_safe_prompt_line(accent, 140)}."
    ).strip()


def _try_ai_reference_redesign(
    *,
    reference_path: Path,
    title: str,
    subtitle: str,
    accent: str,
    scene_type: str,
    visual_kind: str,
    data_context: str = "",
) -> np.ndarray | None:
    prompt = _build_data_reference_redesign_prompt(
        title=title,
        subtitle=subtitle,
        accent=accent,
        scene_type=scene_type,
        visual_kind=visual_kind,
        data_context=data_context,
    )
    cache_key = hashlib.sha1((prompt + str(reference_path.stat().st_mtime_ns)).encode("utf-8")).hexdigest()[:16]
    cache_path = GENERATED_VISUALS_DIR / f"redesign_{cache_key}.png"
    if cache_path.exists():
        cached = cv2.imread(str(cache_path), cv2.IMREAD_COLOR)
        if cached is not None:
            return cv2.resize(cached, (720, 580), interpolation=cv2.INTER_AREA)

    errors: list[str] = []
    image_bytes: bytes | None = None
    for model_name in ("gemini-3.1-flash-image-preview", "gemini-3-pro-image-preview"):
        if model_name in _DISABLED_BACKDROP_MODELS:
            continue
        try:
            image_bytes, _source_url = image_generation_from_reference_chat(
                model=model_name,
                prompt=prompt,
                image_path=reference_path,
                temperature=0.18,
                timeout=35 if model_name == "gemini-3.1-flash-image-preview" else 90,
            )
            if image_bytes:
                break
        except VectorEngineError as exc:
            errors.append(f"vector-reference:{model_name}: {exc}")
            _DISABLED_BACKDROP_MODELS.add(model_name)

    if not image_bytes:
        for model_name in ("gpt-image-1.5",):
            if model_name in _DISABLED_BACKDROP_MODELS:
                continue
            try:
                prompt_with_reference_note = (
                    f"{prompt}\n\nUse this exact reference card as source truth. "
                    f"Reference card path for internal pipeline: {reference_path.name}."
                )
                payload = image_generation(
                    model=model_name,
                    prompt=prompt_with_reference_note,
                    size="1024x1024",
                    quality="high",
                    response_format="url",
                    timeout=80,
                )
                image_bytes, _source_url = extract_image_bytes(payload)
                if image_bytes:
                    break
            except ComflyError as exc:
                errors.append(f"comfly-reference:{model_name}: {exc}")
                _DISABLED_BACKDROP_MODELS.add(model_name)

    if not image_bytes:
        if errors:
            try:
                (GENERATED_VISUALS_DIR / "last_reference_redesign_error.txt").write_text("\n".join(errors[-8:]), encoding="utf-8")
            except Exception:
                pass
        return None

    source = cv2.imdecode(np.frombuffer(image_bytes, dtype=np.uint8), cv2.IMREAD_COLOR)
    if source is None:
        return None
    src_h, src_w = source.shape[:2]
    bg_w, bg_h = _cover_size(src_w, src_h, 720, 580)
    canvas = cv2.resize(source, (bg_w, bg_h), interpolation=cv2.INTER_LINEAR)
    x0 = max(0, (bg_w - 720) // 2)
    y0 = max(0, (bg_h - 580) // 2)
    canvas = canvas[y0 : y0 + 580, x0 : x0 + 720]
    try:
        cv2.imwrite(str(cache_path), canvas)
    except Exception:
        pass
    return canvas


def _build_full_data_visual_prompt(
    *,
    title: str,
    subtitle: str,
    accent: str,
    scene_type: str,
    visual_kind: str,
    data_context: str,
) -> str:
    kind_direction = {
        "bars": "Use a premium chart composition with branded bars, clear value labels, tasteful gridlines, and a strong editorial finance/data feel.",
        "single": "Use one premium hero metric card with the entity, exact value, and subtle benchmark context.",
        "compare": "Use two premium side-by-side brand panels with a clean versus relationship and exact labels.",
        "spread": "Use a dramatic premium gap/spread visual with exact spread value and clear low-to-high direction.",
        "concept": "Use a refined conceptual business visual with one clear message and minimal supporting graphic elements.",
    }.get(visual_kind, "Use a premium editorial data visual.")
    return (
        "Create a finished premium horizontal 720x580 data infographic for a short-form video top-card. "
        "This is the final image, so include the exact readable company/entity names and exact readable numbers from the data context. "
        "Do not invent any extra companies, values, labels, UI, captions, watermarks, or fake browser chrome. "
        "Make it look like an expensive data-journalism graphic or high-end SaaS data analytics visual, not a basic template. "
        "Use brand-aware color cues without malformed logos. If an official logo cannot be rendered cleanly, use clean text and brand-color systems instead. "
        f"{kind_direction} "
        "Keep all text large, legible, and sparse. Use strong hierarchy, polished spacing, depth, lighting, and mobile-safe contrast. "
        f"{_safe_prompt_line(data_context, 700)} "
        f"Scene type: {_safe_prompt_line(scene_type, 60)}. "
        f"Visual kind: {_safe_prompt_line(visual_kind, 40)}. "
        f"Spoken line: {_safe_prompt_line(title, 220)}. "
        f"Visual brief: {_safe_prompt_line(subtitle, 220)}. "
        f"Purpose: {_safe_prompt_line(accent, 140)}."
    ).strip()


def _try_ai_full_data_visual(
    *,
    title: str,
    subtitle: str,
    accent: str,
    scene_type: str,
    visual_kind: str,
    data_context: str,
    expected_labels: list[str],
    expected_values: list[str],
) -> tuple[np.ndarray | None, dict[str, object] | None, str]:
    if not expected_labels and not expected_values:
        return None, None, ""
    prompt = _build_full_data_visual_prompt(
        title=title,
        subtitle=subtitle,
        accent=accent,
        scene_type=scene_type,
        visual_kind=visual_kind,
        data_context=data_context,
    )
    model_errors: list[str] = []
    models = ("gemini-3.1-flash-image-preview", "gemini-3-pro-image-preview", "gpt-image-1.5")
    for attempt_index in range(2):
        for model_name in models:
            if model_name in _DISABLED_BACKDROP_MODELS:
                continue
            image_bytes: bytes | None = None
            source_url = ""
            attempt_prompt = (
                f"{prompt}\n\nAttempt {attempt_index + 1}: be exact. "
                f"Expected labels: {', '.join(expected_labels)}. "
                f"Expected values: {', '.join(expected_values)}."
            )
            try:
                if model_name.startswith("gemini-"):
                    image_bytes, source_url = image_generation_chat(
                        model=model_name,
                        prompt=attempt_prompt,
                        temperature=0.16,
                        timeout=35 if model_name == "gemini-3.1-flash-image-preview" else 90,
                    )
                else:
                    payload = image_generation(
                        model=model_name,
                        prompt=attempt_prompt,
                        size="1024x1024",
                        quality="high",
                        response_format="url",
                        timeout=80,
                    )
                    image_bytes, source_url = extract_image_bytes(payload)
            except (VectorEngineError, ComflyError) as exc:
                model_errors.append(f"{model_name}: {exc}")
                if any(token in str(exc).lower() for token in ("timed out", "no channel", "quota")):
                    _DISABLED_BACKDROP_MODELS.add(model_name)
                continue
            if not image_bytes:
                continue

            stem = f"full_data_{uuid.uuid4().hex[:8]}"
            candidate_path = GENERATED_VISUALS_DIR / f"{stem}.png"
            try:
                _render_top_card_fit_image(image_bytes, str(candidate_path))
            except GeneratedVisualError as exc:
                model_errors.append(f"{model_name}: render failed: {exc}")
                continue
            try:
                qa = assess_data_visual_image(
                    candidate_path,
                    expected_labels=expected_labels,
                    expected_values=expected_values,
                    prompt_context=f"{data_context} {title} {subtitle}",
                    timeout=55,
                )
            except VectorEngineError as exc:
                model_errors.append(f"vision-qa:{model_name}: {exc}")
                if "quota" in str(exc).lower():
                    image = cv2.imread(str(candidate_path), cv2.IMREAD_COLOR)
                    if image is not None:
                        return cv2.resize(image, (720, 580), interpolation=cv2.INTER_AREA), {
                            "pass": False,
                            "score": 0,
                            "qaUnavailable": True,
                            "reason": f"Vision QA unavailable: {exc}",
                        }, source_url
                continue
            qa_score = int(qa.get("score") or 0)
            normalized_score = qa_score * 10 if 0 < qa_score <= 10 else qa_score
            if bool(qa.get("pass")) and normalized_score >= 82:
                image = cv2.imread(str(candidate_path), cv2.IMREAD_COLOR)
                if image is not None:
                    qa["normalizedScore"] = normalized_score
                    return cv2.resize(image, (720, 580), interpolation=cv2.INTER_AREA), qa, source_url
            model_errors.append(f"{model_name}: QA failed: {qa}")

    if model_errors:
        try:
            (GENERATED_VISUALS_DIR / "last_full_data_visual_error.txt").write_text("\n".join(model_errors[-12:]), encoding="utf-8")
        except Exception:
            pass
    return None, None, ""


def _draw_data_visual_content(
    canvas: np.ndarray,
    *,
    title: str,
    accent: str,
    points: list[dict[str, str | float]],
    labels: list[str],
    blob: str,
    visual_kind: str,
) -> None:
    width, height = 720, 580
    cv2.rectangle(canvas, (0, 0), (width, 8), (34, 42, 55), -1, cv2.LINE_AA)
    cv2.rectangle(canvas, (0, height - 7), (width, height), (45, 139, 214), -1, cv2.LINE_AA)
    _draw_data_header(
        canvas,
        _data_visual_header_title(visual_kind=visual_kind, points=points, labels=labels),
        "",
        label="",
    )

    if "category < company" in blob or ("category" in blob and "company" in blob and "matters more" in blob):
        _draw_category_concept(canvas)
    elif len(points) >= 2 and any(token in blob for token in ("bar", "bars", "bar chart", "chart", "range", "ranges from", "down to")):
        _draw_bar_chart(canvas, points)
    elif ("spread" in blob or "gap" in blob or "difference" in blob) and len(points) <= 2:
        _draw_spread(canvas, title, points)
    elif len(points) >= 2:
        _draw_bar_chart(canvas, points)
    elif len(points) == 1:
        _draw_single_value(canvas, points[0])
    elif len(labels) >= 2:
        _draw_compare(canvas, labels)
    else:
        pass


def generate_data_visual_image(
    *,
    title: str,
    subtitle: str,
    accent: str,
    scene_type: str = "proof",
) -> dict[str, str | int | list[dict[str, str | float]]]:
    GENERATED_VISUALS_DIR.mkdir(parents=True, exist_ok=True)
    stem = f"data_visual_{uuid.uuid4().hex[:8]}"
    output_path = GENERATED_VISUALS_DIR / f"{stem}.png"

    points = _extract_chart_points(title, subtitle)
    labels = _ordered_data_labels(title) or _ordered_data_labels(subtitle)
    data_context = _data_context_summary(title=title, subtitle=subtitle, points=points, labels=labels)
    blob = f"{_ascii_visual_text(title, 500)} {_ascii_visual_text(subtitle, 500)} {_ascii_visual_text(accent, 200)}".lower()
    visual_kind = _data_visual_kind(blob=blob, points=points, labels=labels, scene_type=scene_type)
    width, height = 720, 580

    expected_labels = [str(point.get("label") or "") for point in points if str(point.get("label") or "")]
    if not expected_labels:
        expected_labels = labels[:4]
    expected_values = [_format_value(float(point.get("value") or 0), str(point.get("unit") or "K")) for point in points]
    allow_ai_enhancement = bool(expected_values) or visual_kind in {"bars", "spread"} or (
        visual_kind == "compare" and len(expected_labels) >= 2
    )

    if allow_ai_enhancement:
        full_ai_canvas, full_ai_qa, full_ai_source_url = _try_ai_full_data_visual(
            title=title,
            subtitle=subtitle,
            accent=accent,
            scene_type=scene_type,
            visual_kind=visual_kind,
            data_context=data_context,
            expected_labels=expected_labels,
            expected_values=expected_values,
        )
        if full_ai_canvas is not None:
            if not cv2.imwrite(str(output_path), full_ai_canvas):
                raise GeneratedVisualError("Failed to save generated full AI data visual image.")
            return {
                "id": f"generated_{uuid.uuid4().hex[:8]}",
                "filename": output_path.name,
                "mediaType": "image/png",
                "url": f"/api/generated-assets/{output_path.name}",
                "previewImageUrl": f"/api/generated-assets/{output_path.name}",
                "size": output_path.stat().st_size,
                "sourceUrl": full_ai_source_url or "generated:ai_full_data_visual",
                "chartData": points,
                "visualKind": visual_kind,
                "generationMode": "ai_full_qa_unavailable" if bool((full_ai_qa or {}).get("qaUnavailable")) else "ai_full_qa_passed",
                "visionQa": full_ai_qa or {},
            }

    reference_path = GENERATED_VISUALS_DIR / f"{stem}_reference.png"
    reference_canvas = np.full((height, width, 3), (241, 237, 228), dtype=np.uint8)
    _draw_data_visual_content(
        reference_canvas,
        title=title,
        accent=accent,
        points=points,
        labels=labels,
        blob=blob,
        visual_kind=visual_kind,
    )
    cv2.imwrite(str(reference_path), reference_canvas)

    canvas = None
    if allow_ai_enhancement and visual_kind != "cta-ui":
        canvas = _try_ai_reference_redesign(
            reference_path=reference_path,
            title=title,
            subtitle=subtitle,
            accent=accent,
            scene_type=scene_type,
            visual_kind=visual_kind,
            data_context=data_context,
        )
    if canvas is None and allow_ai_enhancement:
        canvas = _try_ai_data_backdrop(
        title=title,
        subtitle=subtitle,
        accent=accent,
        scene_type=scene_type,
        visual_kind=visual_kind,
        point_count=len(points),
        data_context=data_context,
        )
    if canvas is None:
        canvas = np.full((height, width, 3), (241, 237, 228), dtype=np.uint8)
    else:
        canvas = cv2.GaussianBlur(canvas, (0, 0), sigmaX=2, sigmaY=2)
        wash = np.full_like(canvas, (242, 239, 231))
        canvas = cv2.addWeighted(canvas, 0.75, wash, 0.25, 0)
    _draw_data_visual_content(
        canvas,
        title=title,
        accent=accent,
        points=points,
        labels=labels,
        blob=blob,
        visual_kind=visual_kind,
    )

    if not cv2.imwrite(str(output_path), canvas):
        raise GeneratedVisualError("Failed to save generated data visual image.")

    return {
        "id": f"generated_{uuid.uuid4().hex[:8]}",
        "filename": output_path.name,
        "mediaType": "image/png",
        "url": f"/api/generated-assets/{output_path.name}",
        "previewImageUrl": f"/api/generated-assets/{output_path.name}",
        "size": output_path.stat().st_size,
        "sourceUrl": "generated:data_visual",
        "chartData": points,
        "visualKind": visual_kind,
        "generationMode": "fallback_deterministic_overlay",
    }


def _rounded_panel(
    canvas: np.ndarray,
    top_left: tuple[int, int],
    bottom_right: tuple[int, int],
    *,
    color: tuple[int, int, int],
    radius: int = 28,
) -> None:
    x1, y1 = top_left
    x2, y2 = bottom_right
    cv2.rectangle(canvas, (x1 + radius, y1), (x2 - radius, y2), color, -1, cv2.LINE_AA)
    cv2.rectangle(canvas, (x1, y1 + radius), (x2, y2 - radius), color, -1, cv2.LINE_AA)
    for cx, cy in ((x1 + radius, y1 + radius), (x2 - radius, y1 + radius), (x1 + radius, y2 - radius), (x2 - radius, y2 - radius)):
        cv2.circle(canvas, (cx, cy), radius, color, -1, cv2.LINE_AA)


def _draw_evidence_panel(
    canvas: np.ndarray,
    *,
    panel: dict[str, str],
    x1: int,
    y1: int,
    x2: int,
    y2: int,
    label_color: tuple[int, int, int] = (70, 178, 255),
) -> None:
    padding = 20
    _rounded_panel(canvas, (x1, y1), (x2, y2), color=(245, 247, 250), radius=28)
    inner_x1 = x1 + padding
    inner_x2 = x2 - padding
    inner_y1 = y1 + 58
    inner_y2 = y2 - padding
    label = _safe_line(panel.get("label") or "Evidence", 24)
    _rounded_panel(canvas, (inner_x1, y1 + 16), (min(inner_x1 + 210, x2 - 20), y1 + 48), color=label_color, radius=14)
    cv2.putText(canvas, label.upper(), (inner_x1 + 14, y1 + 39), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (14, 24, 38), 2, cv2.LINE_AA)

    source = cv2.imread(panel["imagePath"], cv2.IMREAD_COLOR)
    if source is None:
        return
    target_w = inner_x2 - inner_x1
    target_h = inner_y2 - inner_y1
    source = _crop_for_panel_focus(source, target_w, target_h)
    src_h, src_w = source.shape[:2]
    fg_w, fg_h = _fit_within(src_w, src_h, target_w, target_h)
    resized = cv2.resize(source, (fg_w, fg_h), interpolation=cv2.INTER_AREA)
    place_x = inner_x1 + max(0, (target_w - fg_w) // 2)
    place_y = inner_y1 + max(0, (target_h - fg_h) // 2)
    canvas[place_y : place_y + fg_h, place_x : place_x + fg_w] = resized
    cv2.rectangle(canvas, (place_x, place_y), (place_x + fg_w, place_y + fg_h), (203, 213, 225), 2, cv2.LINE_AA)


def _choose_evidence_variant(title: str, subtitle: str, panel_count: int) -> str:
    blob = f"{title} {subtitle}".lower()
    if panel_count >= 3:
        return "stacked_triple"
    if any(token in blob for token in ("spread", "gap", "tax bracket", "difference", "different")):
        return "delta_dual"
    if any(token in blob for token in ("same as", "vs", "versus", "compared", "side by side")):
        return "split_dual"
    return "stacked_dual"


def generate_evidence_composite_image(
    *,
    title: str,
    subtitle: str,
    panels: list[dict[str, str]],
) -> dict[str, str | int | list[str]]:
    valid_panels: list[dict[str, str]] = []
    for panel in panels:
        image_path = Path(str(panel.get("imagePath") or ""))
        if image_path.exists():
            valid_panels.append(
                {
                    "label": str(panel.get("label") or ""),
                    "imagePath": str(image_path),
                    "sourceUrl": str(panel.get("sourceUrl") or ""),
                }
            )
    if len(valid_panels) < 2:
        raise GeneratedVisualError("Need at least two real screenshots to build an evidence composite.")

    GENERATED_VISUALS_DIR.mkdir(parents=True, exist_ok=True)
    stem = f"evidence_{uuid.uuid4().hex[:8]}"
    output_path = GENERATED_VISUALS_DIR / f"{stem}.png"

    width, height = 1280, 1024
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    top = np.array([246, 248, 244], dtype=np.float32)
    bottom = np.array([224, 232, 236], dtype=np.float32)
    for y in range(height):
        ratio = y / max(1, height - 1)
        color = (top * (1.0 - ratio) + bottom * ratio).astype(np.uint8)
        canvas[y, :] = color

    cv2.circle(canvas, (1080, 120), 180, (205, 219, 171), -1, cv2.LINE_AA)
    cv2.circle(canvas, (140, 850), 240, (214, 226, 234), -1, cv2.LINE_AA)
    canvas = cv2.addWeighted(canvas, 0.94, np.full_like(canvas, 255), 0.06, 0)

    safe_title = _safe_line(title, 110)
    safe_subtitle = _safe_line(subtitle, 180)
    _draw_multiline_text(
        canvas,
        safe_title,
        origin_x=68,
        origin_y=72,
        font_scale=1.16,
        color=(24, 31, 42),
        thickness=3,
        max_chars=38,
        line_gap=52,
    )
    _draw_multiline_text(
        canvas,
        safe_subtitle,
        origin_x=68,
        origin_y=148,
        font_scale=0.68,
        color=(82, 96, 112),
        thickness=2,
        max_chars=60,
        line_gap=30,
    )

    panel_count = min(len(valid_panels), 3)
    variant = _choose_evidence_variant(safe_title, safe_subtitle, panel_count)

    if variant == "split_dual":
        left = valid_panels[0]
        right = valid_panels[1]
        _draw_evidence_panel(canvas, panel=left, x1=52, y1=260, x2=610, y2=910)
        _draw_evidence_panel(canvas, panel=right, x1=670, y1=260, x2=1228, y2=910, label_color=(92, 188, 232))
        cv2.circle(canvas, (640, 590), 54, (31, 41, 55), -1, cv2.LINE_AA)
        cv2.circle(canvas, (640, 590), 48, (251, 209, 89), -1, cv2.LINE_AA)
        cv2.putText(canvas, "VS", (613, 604), cv2.FONT_HERSHEY_SIMPLEX, 0.98, (31, 41, 55), 3, cv2.LINE_AA)
    elif variant == "delta_dual":
        hero_top, hero_bottom = 218, 300
        _rounded_panel(canvas, (52, hero_top), (width - 52, hero_bottom), color=(31, 41, 55), radius=24)
        cv2.putText(canvas, "COMP GAP", (84, 272), cv2.FONT_HERSHEY_SIMPLEX, 0.82, (251, 209, 89), 2, cv2.LINE_AA)
        cv2.putText(canvas, safe_title[:44], (292, 272), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (245, 247, 250), 2, cv2.LINE_AA)
        y1, y2 = 324, height - 70
        x_gap = 24
        left_x1, left_x2 = 52, width // 2 - x_gap // 2
        right_x1, right_x2 = width // 2 + x_gap // 2, width - 52
        _draw_evidence_panel(canvas, panel=valid_panels[0], x1=left_x1, y1=y1, x2=left_x2, y2=y2)
        _draw_evidence_panel(canvas, panel=valid_panels[1], x1=right_x1, y1=y1, x2=right_x2, y2=y2, label_color=(244, 175, 76))
    else:
        top_y = 235
        bottom_margin = 60
        available_h = height - top_y - bottom_margin
        gap = 22
        panel_h = int((available_h - gap * (panel_count - 1)) / panel_count)
        for index, panel in enumerate(valid_panels[:panel_count]):
            y1 = top_y + index * (panel_h + gap)
            y2 = y1 + panel_h
            x1, x2 = 52, width - 52
            label_color = (244, 175, 76) if index % 2 == 0 else (92, 188, 232)
            _draw_evidence_panel(canvas, panel=panel, x1=x1, y1=y1, x2=x2, y2=y2, label_color=label_color)

    if not cv2.imwrite(str(output_path), canvas):
        raise GeneratedVisualError("Failed to save evidence composite image.")

    source_urls = [panel["sourceUrl"] for panel in valid_panels if panel.get("sourceUrl")]
    return {
        "id": f"generated_{uuid.uuid4().hex[:8]}",
        "filename": output_path.name,
        "mediaType": "image/png",
        "url": f"/api/generated-assets/{output_path.name}",
        "previewImageUrl": f"/api/generated-assets/{output_path.name}",
        "size": output_path.stat().st_size,
        "sourceUrl": source_urls[0] if source_urls else "",
        "evidenceSourceUrls": source_urls,
        "compositeVariant": variant,
    }
