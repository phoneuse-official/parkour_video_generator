from __future__ import annotations

import json
import re
import socket
import time
import urllib.error
import urllib.request
from base64 import b64decode
from typing import Any

from .config import COMFLY_API_KEY_FILE, COMFLY_BASE_URL, load_secret
from .url_safety import PublicUrlError, download_public_bytes


MAX_GENERATED_VIDEO_BYTES = 250_000_000
MAX_GENERATED_IMAGE_BYTES = 50_000_000


class ComflyError(RuntimeError):
    pass


def _request_json(path: str, payload: dict[str, Any], *, timeout: float) -> dict[str, Any]:
    api_key = load_secret(COMFLY_API_KEY_FILE)
    if not api_key:
        raise ComflyError("Comfly API key is not configured.")

    request = urllib.request.Request(
        f"{COMFLY_BASE_URL}{path}",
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
        raise ComflyError(f"Comfly HTTP {exc.code}: {body[:500]}") from exc
    except urllib.error.URLError as exc:
        raise ComflyError(f"Comfly request failed: {exc.reason}") from exc
    except (TimeoutError, socket.timeout) as exc:
        raise ComflyError("Comfly request timed out.") from exc


def _request_json_get(path: str, *, timeout: float) -> dict[str, Any]:
    api_key = load_secret(COMFLY_API_KEY_FILE)
    if not api_key:
        raise ComflyError("Comfly API key is not configured.")

    request = urllib.request.Request(
        f"{COMFLY_BASE_URL}{path}",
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
        raise ComflyError(f"Comfly HTTP {exc.code}: {body[:500]}") from exc
    except urllib.error.URLError as exc:
        raise ComflyError(f"Comfly request failed: {exc.reason}") from exc
    except (TimeoutError, socket.timeout) as exc:
        raise ComflyError("Comfly request timed out.") from exc


def chat_completion(
    *,
    model: str,
    messages: list[dict[str, Any]],
    temperature: float = 0.7,
    timeout: float = 120,
) -> dict[str, Any]:
    return _request_json(
        "/chat/completions",
        {
            "model": model,
            "messages": messages,
            "temperature": temperature,
        },
        timeout=timeout,
    )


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
    payload_variants: list[dict[str, Any]] = [
        {
            "model": model,
            "prompt": prompt,
            "aspect_ratio": aspect_ratio,
            "duration": duration,
            "quality": quality,
            "generate_audio": generate_audio,
            "n": 1,
            "response_format": "url",
        },
        {
            "model": model,
            "prompt": prompt,
            "aspectRatio": aspect_ratio,
            "duration": duration,
            "quality": quality,
            "generateAudio": generate_audio,
        },
        {
            "model": model,
            "prompt": prompt,
            "aspect_ratio": aspect_ratio,
        },
    ]
    last_exc: ComflyError | None = None
    for payload in payload_variants:
        try:
            return _request_json("/videos/generations", payload, timeout=timeout)
        except ComflyError as exc:
            last_exc = exc
            text = str(exc)
            if "HTTP 400" not in text and "HTTP 422" not in text:
                break
    raise last_exc or ComflyError("Comfly video generation failed.")


def image_generation(
    *,
    model: str,
    prompt: str,
    size: str = "1024x1792",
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


def _walk_values(value: Any):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from _walk_values(child)
    elif isinstance(value, list):
        for child in value:
            yield from _walk_values(child)


def _extract_video_url_from_text(text: str) -> str:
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
            url = _extract_video_url_from_text(content)
            if url:
                return url
    return ""


def _extract_video_base64(payload: dict[str, Any]) -> str:
    candidate_keys = {"b64_json", "base64", "video_base64", "videoBase64"}
    for item in _walk_values(payload):
        for key in candidate_keys:
            raw = item.get(key)
            if isinstance(raw, str) and len(raw) > 100:
                if raw.startswith("data:"):
                    raw = raw.split(",", 1)[-1]
                return raw.strip()
    return ""


def _extract_task_id(payload: dict[str, Any]) -> str:
    candidate_keys = ("task_id", "taskId", "id", "uuid", "request_id", "generation_id")
    for item in _walk_values(payload):
        for key in candidate_keys:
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
    last_error: ComflyError | None = None
    while time.time() < deadline:
        for path in poll_paths:
            try:
                current = _request_json_get(path, timeout=min(45, max(5, poll_interval + 10)))
            except ComflyError as exc:
                last_error = exc
                continue
            last_payload = current
            if extract_video_url(current) or _extract_video_base64(current):
                return current
            status = _extract_status(current)
            if status in {"failed", "error", "cancelled", "canceled"}:
                raise ComflyError(f"Comfly video generation failed: {json.dumps(current)[:500]}")
        time.sleep(max(1.0, poll_interval))
    if last_error:
        raise ComflyError(f"Comfly video generation polling timed out after {timeout:.0f}s; last error: {last_error}")
    raise ComflyError(f"Comfly video generation polling timed out after {timeout:.0f}s; last payload: {json.dumps(last_payload)[:500]}")


def extract_video_bytes(payload: dict[str, Any]) -> tuple[bytes | None, str]:
    video_b64 = _extract_video_base64(payload)
    if video_b64:
        try:
            return b64decode(video_b64), ""
        except ValueError as exc:
            raise ComflyError("Comfly video payload contained invalid base64.") from exc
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
            raise ComflyError(f"Comfly video download failed HTTP {exc.code}: {body[:300]}") from exc
        except urllib.error.URLError as exc:
            raise ComflyError(f"Comfly video download failed: {exc.reason}") from exc
        except (TimeoutError, socket.timeout) as exc:
            raise ComflyError("Comfly video download timed out.") from exc
        except PublicUrlError as exc:
            raise ComflyError(f"Comfly video download was rejected: {exc}") from exc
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
            return b64decode(image_b64), image_url
        except ValueError as exc:
            raise ComflyError("Comfly image payload contained invalid base64.") from exc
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
            raise ComflyError(f"Comfly image download failed HTTP {exc.code}: {body[:300]}") from exc
        except urllib.error.URLError as exc:
            raise ComflyError(f"Comfly image download failed: {exc.reason}") from exc
        except (TimeoutError, socket.timeout) as exc:
            raise ComflyError("Comfly image download timed out.") from exc
        except PublicUrlError as exc:
            raise ComflyError(f"Comfly image download was rejected: {exc}") from exc
    return None, ""


def extract_text(payload: dict[str, Any]) -> str:
    choices = payload.get("choices") or []
    if not choices:
        return ""
    message = choices[0].get("message") or {}
    return str(message.get("content") or "").strip()
