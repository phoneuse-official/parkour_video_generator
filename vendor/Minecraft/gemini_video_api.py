#!/usr/bin/env python3

from __future__ import annotations

import json
import mimetypes
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any

WORKER_ROOT = Path(
    os.getenv(
        "VIDEO_WORKER_ROOT_DIR",
        str(Path(__file__).resolve().parents[2] / "services" / "video-worker"),
    )
)
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from app.llm_usage import record_llm_attempt, reserve_llm_request


def model_sequence(primary_model: str, fallback_models: str) -> list[str]:
    names = [primary_model, *[part.strip() for part in fallback_models.split(",") if part.strip()]]
    seen: set[str] = set()
    ordered: list[str] = []
    for name in names:
        if name in seen:
            continue
        seen.add(name)
        ordered.append(name)
    return ordered


def extract_json(text: str) -> dict[str, Any]:
    stripped = text.strip()
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        import re

        match = re.search(r"\{.*\}", stripped, re.DOTALL)
        if not match:
            raise ValueError(f"Model did not return JSON: {text[:500]}")
        candidate = re.sub(r",\s*([}\]])", r"\1", match.group(0))
        return json.loads(candidate)


def chat_completion(
    content: list[dict[str, object]],
    api_base: str,
    api_key: str,
    models: list[str],
    temperature: float | None = None,
    top_p: float | None = None,
    request_timeout_sec: int = 240,
    max_retries: int = 2,
    retry_backoff_sec: float = 4.0,
) -> str:
    errors: list[str] = []
    for model in models:
        last_error: Exception | None = None
        for attempt in range(max_retries):
            reserve_llm_request(
                stage="legacy_video_analysis",
                provider="legacy_provider",
                model=model,
            )
            payload = {
                "model": model,
                "messages": [{"role": "user", "content": content}],
            }
            if temperature is not None:
                payload["temperature"] = float(temperature)
            if top_p is not None:
                payload["top_p"] = float(top_p)
            request = urllib.request.Request(
                f"{api_base.rstrip('/')}/chat/completions",
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {api_key}",
                },
                method="POST",
            )
            started = time.perf_counter()
            try:
                with urllib.request.urlopen(request, timeout=request_timeout_sec) as response:
                    data = json.loads(response.read().decode("utf-8"))
                    status_code = getattr(response, "status", 200)
                record_llm_attempt(
                    stage="legacy_video_analysis",
                    provider="legacy_provider",
                    model=model,
                    outcome="success",
                    status_code=status_code,
                    duration_ms=round((time.perf_counter() - started) * 1000),
                    usage=data.get("usage"),
                )
                return data["choices"][0]["message"]["content"]
            except urllib.error.HTTPError as exc:
                body = exc.read().decode("utf-8", errors="ignore")[:500]
                last_error = RuntimeError(f"{model} HTTP {exc.code}: {body or exc.reason}")
                record_llm_attempt(
                    stage="legacy_video_analysis",
                    provider="legacy_provider",
                    model=model,
                    outcome="http_error",
                    status_code=exc.code,
                    error_kind="http_error",
                    duration_ms=round((time.perf_counter() - started) * 1000),
                )
                if exc.code in (400, 401, 403, 404, 413, 422) or any(
                    marker in body.lower() for marker in ("insufficient", "quota", "credit")
                ):
                    break
            except urllib.error.URLError as exc:
                last_error = exc
                record_llm_attempt(
                    stage="legacy_video_analysis",
                    provider="legacy_provider",
                    model=model,
                    outcome="network_error",
                    error_kind=type(exc).__name__,
                    duration_ms=round((time.perf_counter() - started) * 1000),
                )
            if attempt < max_retries - 1:
                time.sleep(min(20.0, retry_backoff_sec * (2**attempt)))
        if last_error:
            errors.append(str(last_error))
    raise RuntimeError("chat_completion failed across models: " + " | ".join(errors))


def _multipart_request(file_path: Path, api_base: str, api_key: str) -> urllib.request.Request:
    boundary = f"----CodexBoundary{uuid.uuid4().hex}"
    mime_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
    chunks: list[bytes] = []

    def add_text_field(name: str, value: str) -> None:
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode("utf-8"))
        chunks.append(value.encode("utf-8"))
        chunks.append(b"\r\n")

    add_text_field("purpose", "vision")
    chunks.append(f"--{boundary}\r\n".encode("utf-8"))
    chunks.append(
        (
            f'Content-Disposition: form-data; name="file"; filename="{file_path.name}"\r\n'
            f"Content-Type: {mime_type}\r\n\r\n"
        ).encode("utf-8")
    )
    chunks.append(file_path.read_bytes())
    chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(chunks)
    return urllib.request.Request(
        f"{api_base.rstrip('/')}/files",
        data=body,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "Content-Length": str(len(body)),
        },
        method="POST",
    )


def _extract_upload_url(payload: dict[str, Any]) -> str:
    candidates: list[Any] = [
        payload.get("url"),
        payload.get("data", {}).get("url") if isinstance(payload.get("data"), dict) else None,
        payload.get("result", {}).get("url") if isinstance(payload.get("result"), dict) else None,
        payload.get("file", {}).get("url") if isinstance(payload.get("file"), dict) else None,
    ]
    data = payload.get("data")
    if isinstance(data, list):
        for item in data:
            if isinstance(item, dict) and item.get("url"):
                candidates.append(item.get("url"))
    for candidate in candidates:
        if isinstance(candidate, str) and candidate.startswith(("http://", "https://")):
            return candidate
    raise RuntimeError(f"Upload response did not contain a file url: {json.dumps(payload, ensure_ascii=False)[:500]}")


def upload_file(file_path: Path, api_base: str, api_key: str, timeout_sec: int = 240) -> dict[str, Any]:
    request = _multipart_request(file_path, api_base, api_key)
    with urllib.request.urlopen(request, timeout=timeout_sec) as response:
        payload = json.loads(response.read().decode("utf-8"))
    return {
        "response": payload,
        "url": _extract_upload_url(payload),
        "size_bytes": file_path.stat().st_size,
        "file": str(file_path),
    }


def prepare_video_for_upload(
    source_path: Path,
    work_dir: Path,
    max_upload_mb: float,
    force_prepare: bool = False,
    prepared_height: int = 540,
    prepared_fps: int = 12,
) -> dict[str, Any]:
    work_dir.mkdir(parents=True, exist_ok=True)
    max_bytes = int(max_upload_mb * 1024 * 1024)
    original_size = source_path.stat().st_size
    if original_size <= max_bytes and not force_prepare:
        return {
            "source": str(source_path),
            "prepared": str(source_path),
            "prepared_from_original": False,
            "size_bytes": original_size,
        }

    first_pass_extra = [
        "-vf",
        f"scale=-2:{prepared_height}",
        "-r",
        str(prepared_fps),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "31",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
    ]
    attempts = [
        ("analysis_preferred", first_pass_extra),
        ("analysis_crf34", ["-c:v", "libx264", "-preset", "veryfast", "-crf", "34", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an"]),
        ("analysis_540p", ["-vf", "scale=-2:540", "-r", "12", "-c:v", "libx264", "-preset", "veryfast", "-crf", "34", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an"]),
        ("analysis_480p", ["-vf", "scale=-2:480", "-r", "10", "-c:v", "libx264", "-preset", "veryfast", "-crf", "36", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an"]),
    ]
    last_output: Path | None = None
    for suffix, extra_args in attempts:
        output_path = work_dir / f"{source_path.stem}_{suffix}.mp4"
        command = [
            "ffmpeg",
            "-y",
            "-i",
            str(source_path),
            *extra_args,
            str(output_path),
        ]
        subprocess.run(command, check=True, capture_output=True, text=True)
        last_output = output_path
        if output_path.stat().st_size <= max_bytes:
            return {
                "source": str(source_path),
                "prepared": str(output_path),
                "prepared_from_original": True,
                "size_bytes": output_path.stat().st_size,
            }
    if last_output is None:
        raise RuntimeError(f"Failed to prepare upload video for {source_path}")
    return {
        "source": str(source_path),
        "prepared": str(last_output),
        "prepared_from_original": True,
        "size_bytes": last_output.stat().st_size,
        "warning": f"prepared video still exceeds {max_upload_mb}MB",
    }
