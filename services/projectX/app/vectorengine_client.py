from __future__ import annotations

import base64
import json
import re
import socket
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import cv2

from .config import VECTORENGINE_API_KEY_FILE, VECTORENGINE_BASE_URL, VECTORENGINE_VISION_MODEL, load_secret
from .url_safety import PublicUrlError, download_public_bytes


MAX_GENERATED_VIDEO_BYTES = 250_000_000
MAX_GENERATED_IMAGE_BYTES = 50_000_000


class VectorEngineError(RuntimeError):
    pass


def _request_json(path: str, payload: dict[str, Any], *, timeout: float) -> dict[str, Any]:
    api_key = load_secret(VECTORENGINE_API_KEY_FILE)
    if not api_key:
        raise VectorEngineError("VectorEngine API key is not configured.")
    request = urllib.request.Request(
        f"{VECTORENGINE_BASE_URL.rstrip('/')}{path}",
        data=json.dumps(payload).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise VectorEngineError(f"VectorEngine HTTP {exc.code}: {body[:800]}") from exc
    except urllib.error.URLError as exc:
        raise VectorEngineError(f"VectorEngine request failed: {exc.reason}") from exc
    except (TimeoutError, socket.timeout) as exc:
        raise VectorEngineError("VectorEngine request timed out.") from exc


def _request_json_get(path: str, *, timeout: float) -> dict[str, Any]:
    api_key = load_secret(VECTORENGINE_API_KEY_FILE)
    if not api_key:
        raise VectorEngineError("VectorEngine API key is not configured.")
    request = urllib.request.Request(
        f"{VECTORENGINE_BASE_URL.rstrip('/')}{path}",
        method="GET",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise VectorEngineError(f"VectorEngine HTTP {exc.code}: {body[:800]}") from exc
    except urllib.error.URLError as exc:
        raise VectorEngineError(f"VectorEngine request failed: {exc.reason}") from exc
    except (TimeoutError, socket.timeout) as exc:
        raise VectorEngineError("VectorEngine request timed out.") from exc


def _extract_text(payload: dict[str, Any]) -> str:
    choices = payload.get("choices") or []
    if not choices:
        return ""
    message = choices[0].get("message") or {}
    return str(message.get("content") or "").strip()


def _extract_json(raw: str) -> dict[str, Any]:
    text = str(raw or "").strip()
    if not text:
        raise VectorEngineError("VectorEngine returned empty output.")
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        start = text.find("{")
        end = text.rfind("}")
        if start >= 0 and end > start:
            return json.loads(text[start : end + 1])
    raise VectorEngineError("VectorEngine returned invalid JSON.")


def _encode_image_data_uri(image_path: Path) -> str:
    image = cv2.imread(str(image_path))
    if image is None:
        raise VectorEngineError(f"Unable to read image: {image_path}")
    height, width = image.shape[:2]
    longest = max(height, width)
    if longest > 768:
        scale = 768.0 / float(longest)
        image = cv2.resize(
            image,
            (max(1, int(round(width * scale))), max(1, int(round(height * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    ok, encoded = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), 72])
    if not ok:
        raise VectorEngineError("Unable to encode image for vision request.")
    raw = base64.b64encode(encoded.tobytes()).decode("ascii")
    return f"data:image/jpeg;base64,{raw}"


def chat_completion(*, model: str, messages: list[dict[str, Any]], temperature: float = 0.0, timeout: int = 45) -> dict[str, Any]:
    return _request_json(
        "/chat/completions",
        {"model": model, "messages": messages, "temperature": temperature},
        timeout=timeout,
    )


def image_generation(
    *,
    model: str,
    prompt: str,
    size: str = "1024x1024",
    quality: str = "high",
    response_format: str = "url",
    timeout: float = 120,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "model": model,
        "prompt": prompt,
        "size": size,
        "n": 1,
        "response_format": response_format,
    }
    if quality:
        payload["quality"] = quality
    return _request_json("/images/generations", payload, timeout=timeout)


def video_generation(
    *,
    model: str,
    prompt: str,
    aspect_ratio: str = "9:16",
    duration: int = 4,
    quality: str = "720p",
    generate_audio: bool = False,
    timeout: float = 120,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "model": model,
        "prompt": prompt,
        "aspect_ratio": aspect_ratio,
        "duration": duration,
        "quality": quality,
        "generate_audio": generate_audio,
        "n": 1,
        "response_format": "url",
    }
    return _request_json("/videos/generations", payload, timeout=timeout)


def _walk_values(value: Any):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from _walk_values(child)
    elif isinstance(value, list):
        for child in value:
            yield from _walk_values(child)


def _extract_url_from_text(text: str) -> str:
    match = re.search(r"https?://[^\s\"')<>]+", str(text or ""))
    if not match:
        return ""
    return match.group(0).rstrip(".,")


def extract_video_url(payload: dict[str, Any]) -> str:
    preferred_keys = {
        "video_url",
        "videoUrl",
        "video",
        "url",
        "download_url",
        "downloadUrl",
        "output_url",
        "outputUrl",
        "file_url",
        "fileUrl",
    }
    for item in _walk_values(payload):
        for key in preferred_keys:
            raw = item.get(key)
            if isinstance(raw, str) and raw.startswith(("http://", "https://")):
                return raw
        content = item.get("content")
        if isinstance(content, str):
            url = _extract_url_from_text(content)
            if url:
                return url
    return ""


def _extract_video_base64(payload: dict[str, Any]) -> str:
    for item in _walk_values(payload):
        for key in ("b64_json", "base64", "video_base64", "videoBase64"):
            raw = item.get(key)
            if isinstance(raw, str) and len(raw) > 100:
                if raw.startswith("data:"):
                    raw = raw.split(",", 1)[-1]
                return raw.strip()
    return ""


def _extract_task_id(payload: dict[str, Any]) -> str:
    for item in _walk_values(payload):
        for key in ("task_id", "taskId", "id", "uuid", "request_id", "generation_id"):
            raw = item.get(key)
            if raw is None:
                continue
            text = str(raw).strip()
            if text and not text.startswith(("http://", "https://")):
                return text
    return ""


def _extract_status(payload: dict[str, Any]) -> str:
    for item in _walk_values(payload):
        for key in ("status", "state"):
            raw = item.get(key)
            if raw is not None:
                return str(raw).lower().strip()
    return ""


def wait_for_video_generation(
    payload: dict[str, Any],
    *,
    timeout: float = 600,
    poll_interval: float = 5,
) -> dict[str, Any]:
    if extract_video_url(payload) or _extract_video_base64(payload):
        return payload
    task_id = _extract_task_id(payload)
    if not task_id:
        return payload

    deadline = time.time() + max(5.0, timeout)
    poll_paths = (
        f"/tasks/{task_id}",
        f"/videos/generations/{task_id}",
        f"/video/generations/{task_id}",
        f"/videos/{task_id}",
    )
    last_payload = payload
    last_error: VectorEngineError | None = None
    while time.time() < deadline:
        for path in poll_paths:
            try:
                current = _request_json_get(path, timeout=min(45, max(5, poll_interval + 10)))
            except VectorEngineError as exc:
                last_error = exc
                continue
            last_payload = current
            if extract_video_url(current) or _extract_video_base64(current):
                return current
            status = _extract_status(current)
            if status in {"failed", "error", "cancelled", "canceled"}:
                raise VectorEngineError(f"VectorEngine video generation failed: {json.dumps(current)[:500]}")
        time.sleep(max(1.0, poll_interval))
    if last_error:
        raise VectorEngineError(f"VectorEngine video generation polling timed out after {timeout:.0f}s; last error: {last_error}")
    raise VectorEngineError(f"VectorEngine video generation polling timed out after {timeout:.0f}s; last payload: {json.dumps(last_payload)[:500]}")


def extract_video_bytes(payload: dict[str, Any]) -> tuple[bytes | None, str]:
    video_b64 = _extract_video_base64(payload)
    if video_b64:
        try:
            return base64.b64decode(video_b64), ""
        except ValueError as exc:
            raise VectorEngineError("VectorEngine video payload contained invalid base64.") from exc
    video_url = extract_video_url(payload)
    if video_url:
        try:
            return download_public_bytes(
                video_url,
                timeout=180,
                max_bytes=MAX_GENERATED_VIDEO_BYTES,
                content_type_prefixes=("video/", "application/octet-stream", "binary/octet-stream"),
            ), video_url
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            raise VectorEngineError(f"VectorEngine video download failed HTTP {exc.code}: {body[:300]}") from exc
        except urllib.error.URLError as exc:
            raise VectorEngineError(f"VectorEngine video download failed: {exc.reason}") from exc
        except (TimeoutError, socket.timeout) as exc:
            raise VectorEngineError("VectorEngine video download timed out.") from exc
        except PublicUrlError as exc:
            raise VectorEngineError(f"VectorEngine video download was rejected: {exc}") from exc
    return None, ""


def extract_image_bytes(payload: dict[str, Any]) -> tuple[bytes | None, str]:
    data = list(payload.get("data") or [])
    if not data:
        return None, ""
    item = data[0] if isinstance(data[0], dict) else {}
    image_url = str(item.get("url") or "").strip()
    image_b64 = str(item.get("b64_json") or "").strip()
    if image_b64:
        try:
            return base64.b64decode(image_b64), image_url
        except ValueError as exc:
            raise VectorEngineError("VectorEngine image payload contained invalid base64.") from exc
    if image_url:
        try:
            return download_public_bytes(
                image_url,
                timeout=45,
                max_bytes=MAX_GENERATED_IMAGE_BYTES,
                content_type_prefixes=("image/", "application/octet-stream", "binary/octet-stream"),
            ), image_url
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            raise VectorEngineError(f"VectorEngine image download failed HTTP {exc.code}: {body[:300]}") from exc
        except urllib.error.URLError as exc:
            raise VectorEngineError(f"VectorEngine image download failed: {exc.reason}") from exc
        except (TimeoutError, socket.timeout) as exc:
            raise VectorEngineError("VectorEngine image download timed out.") from exc
        except PublicUrlError as exc:
            raise VectorEngineError(f"VectorEngine image download was rejected: {exc}") from exc
    return None, ""


def image_generation_chat(*, model: str, prompt: str, temperature: float = 0.2, timeout: int = 90) -> tuple[bytes, str]:
    payload = chat_completion(
        model=model,
        messages=[{"role": "user", "content": prompt}],
        temperature=temperature,
        timeout=timeout,
    )
    raw = _extract_text(payload)
    data_match = re.search(r"data:image/[^;]+;base64,([A-Za-z0-9+/=\n\r]+)", raw)
    if data_match:
        encoded = re.sub(r"\s+", "", data_match.group(1))
        try:
            return base64.b64decode(encoded), f"vectorengine:{model}:data-uri"
        except Exception as exc:
            raise VectorEngineError("VectorEngine returned invalid image base64.") from exc
    url_match = re.search(r"https?://[^\s)\"']+", raw)
    if url_match:
        url = url_match.group(0)
        try:
            return download_public_bytes(
                url,
                timeout=timeout,
                max_bytes=MAX_GENERATED_IMAGE_BYTES,
                content_type_prefixes=("image/", "application/octet-stream", "binary/octet-stream"),
            ), url
        except Exception as exc:
            raise VectorEngineError(f"VectorEngine image URL download failed: {exc}") from exc
    raise VectorEngineError("VectorEngine image model returned no image data.")


def image_generation_from_reference_chat(
    *,
    model: str,
    prompt: str,
    image_path: Path,
    temperature: float = 0.2,
    timeout: int = 90,
) -> tuple[bytes, str]:
    data_uri = _encode_image_data_uri(image_path)
    payload = chat_completion(
        model=model,
        messages=[
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": data_uri}},
                ],
            }
        ],
        temperature=temperature,
        timeout=timeout,
    )
    raw = _extract_text(payload)
    data_match = re.search(r"data:image/[^;]+;base64,([A-Za-z0-9+/=\n\r]+)", raw)
    if data_match:
        encoded = re.sub(r"\s+", "", data_match.group(1))
        try:
            return base64.b64decode(encoded), f"vectorengine:{model}:reference-data-uri"
        except Exception as exc:
            raise VectorEngineError("VectorEngine returned invalid reference image base64.") from exc
    url_match = re.search(r"https?://[^\s)\"']+", raw)
    if url_match:
        url = url_match.group(0)
        try:
            return download_public_bytes(
                url,
                timeout=timeout,
                max_bytes=MAX_GENERATED_IMAGE_BYTES,
                content_type_prefixes=("image/", "application/octet-stream", "binary/octet-stream"),
            ), url
        except Exception as exc:
            raise VectorEngineError(f"VectorEngine reference image URL download failed: {exc}") from exc
    raise VectorEngineError("VectorEngine reference image model returned no image data.")


def detect_source_box(image_path: Path, *, timeout: int = 45) -> dict[str, Any]:
    data_uri = _encode_image_data_uri(image_path)
    prompt = """
You are analyzing a vertical short-video frame.

Task:
- Identify the main inserted source-material region that should be kept.
- Ignore Minecraft/gameplay background, speaker characters, subtitles, and empty padding.
- Prefer the visible content panel, screenshot, document, website, image, or embedded video window.
- Many frames use a layout where the real source material is shown in the upper part and gameplay continues underneath it. In that case, crop only the upper source panel and exclude the gameplay below.
- Your box must hug the real inserted panel, not the whole frame.
- If the whole frame is already the source material, return a bbox covering almost the full frame.

Return strict JSON only:
{
  "hasSourceBox": true,
  "confidence": 0.0,
  "reason": "short reason",
  "bbox": {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}
}

Rules:
- x,y,w,h must be normalized 0..1
- bbox must stay inside the frame
- if there is no clear source-material region, set hasSourceBox to false and bbox to null
""".strip()
    payload = chat_completion(
        model=VECTORENGINE_VISION_MODEL,
        temperature=0,
        timeout=timeout,
        messages=[
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": data_uri}},
                ],
            }
        ],
    )
    parsed = _extract_json(_extract_text(payload))
    return parsed


def assess_data_visual_image(
    image_path: Path,
    *,
    expected_labels: list[str],
    expected_values: list[str],
    prompt_context: str = "",
    timeout: int = 55,
) -> dict[str, Any]:
    data_uri = _encode_image_data_uri(image_path)
    prompt = f"""
You are a strict visual QA reviewer for an automatically generated short-video data scene.

Expected entities:
{json.dumps(expected_labels, ensure_ascii=False)}

Expected numeric values:
{json.dumps(expected_values, ensure_ascii=False)}

Context:
{prompt_context[:1000]}

Judge whether the image can be used directly without deterministic text overlays.

Pass only if:
- The intended companies/entities are visually present or clearly labeled.
- Every expected numeric value is readable and correct.
- There are no wrong extra companies, wrong extra numbers, duplicate conflicting numbers, gibberish text, malformed labels, or fake UI clutter.
- The chart/visual relationship matches the claim.
- The image looks premium enough for a social video top-card.

Return strict JSON only:
{{
  "pass": true,
  "score": 0,
  "problems": ["short issue"],
  "readableLabels": ["label"],
  "readableValues": ["value"],
  "reason": "short reason"
}}
""".strip()
    payload = chat_completion(
        model=VECTORENGINE_VISION_MODEL,
        temperature=0,
        timeout=timeout,
        messages=[
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": data_uri}},
                ],
            }
        ],
    )
    parsed = _extract_json(_extract_text(payload))
    parsed["pass"] = bool(parsed.get("pass"))
    try:
        parsed["score"] = int(parsed.get("score") or 0)
    except Exception:
        parsed["score"] = 0
    return parsed


def detect_material_regions(
    *,
    image_paths: list[Path],
    target_time: float,
    clip_start: float,
    clip_end: float,
    timeout: int = 60,
) -> dict[str, Any]:
    if not image_paths:
        raise VectorEngineError("At least one image is required for material-region detection.")
    prompt = f"""
Extract only the real source material at {target_time:.2f}s from this short-video template.

Keep:
- webpage, screenshot, document, photo, embedded media, true content panel

Cut:
- Minecraft/gameplay/background
- subtitle text and subtitle band
- cartoon characters / reaction heads / floating overlays

Rules:
- If no real source material is visible at the target frame, return full_green.
- If it exists, return the smallest accurate regions that keep all of it.
- Use multiple rects if needed.
- Do not keep gameplay margins.

Return strict JSON only:
{{
  "time_sec": {target_time:.2f},
  "action": "keep_regions|full_green",
  "confidence": 100,
  "regions_norm": [
    {{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0}},
    {{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}}
  ],
  "reason": "short reason"
}}

Rules:
- All coordinates are normalized 0..1 relative to the full frame.
- Use the middle image as the exact target frame when multiple images are provided.
- If action is full_green, regions_norm must be [].
""".strip()
    content: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
    for index, image_path in enumerate(image_paths):
        label = "target frame"
        if len(image_paths) >= 3:
            if index == 0:
                label = "earlier context frame"
            elif index == len(image_paths) - 1:
                label = "later context frame"
            elif index == len(image_paths) // 2:
                label = "target frame"
        content.append({"type": "text", "text": f"Image {index + 1}: {label}"})
        content.append({"type": "image_url", "image_url": {"url": _encode_image_data_uri(image_path)}})
    payload = chat_completion(
        model=VECTORENGINE_VISION_MODEL,
        temperature=0,
        timeout=timeout,
        messages=[{"role": "user", "content": content}],
    )
    return _extract_json(_extract_text(payload))
