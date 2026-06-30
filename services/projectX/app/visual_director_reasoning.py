from __future__ import annotations

import json
import logging
import threading
from typing import Any, Callable

from .comfly_client import ComflyError, chat_completion, extract_text
from .config import COMFLY_TEXT_MODELS, VECTORENGINE_TEXT_MODEL, VECTORENGINE_TEXT_MODELS
from .vectorengine_client import VectorEngineError
from .vectorengine_client import chat_completion as ve_chat_completion
from .visual_director_constants import DIRECTOR_REASONING_MODEL


log = logging.getLogger("projectX.visual_director")


class VisualDirectorError(RuntimeError):
    pass


def _ve_extract_text(payload: dict[str, Any]) -> str:
    choices = payload.get("choices") or []
    if not choices:
        return ""
    message = choices[0].get("message") or {}
    return str(message.get("content") or "").strip()


def _run_with_deadline(fn: Callable[[], Any], *, deadline_seconds: float) -> Any:
    result: dict[str, Any] = {}
    error: dict[str, BaseException] = {}

    def _runner() -> None:
        try:
            result["value"] = fn()
        except BaseException as exc:  # pragma: no cover - worker exception forwarding
            error["exc"] = exc

    worker = threading.Thread(target=_runner, daemon=True)
    worker.start()
    worker.join(max(0.1, float(deadline_seconds or 0)))
    if worker.is_alive():
        raise TimeoutError(f"Director reasoning exceeded {deadline_seconds:.1f}s deadline.")
    if "exc" in error:
        raise error["exc"]
    return result.get("value")


def _sub2api_is_disabled() -> bool:
    return True


def _disable_sub2api_temporarily(reason: str, *, seconds: float = 180.0) -> None:
    return None


def _is_sub2api_capacity_error(exc: BaseException) -> bool:
    text = str(exc).lower()
    return any(
        token in text
        for token in (
            "no available gemini accounts",
            "sub2api http 503",
            "resource_exhausted",
            "quota",
            "rate limit",
        )
    )


def _looks_like_comfly_unavailable(exc: BaseException) -> bool:
    text = str(exc or "").lower()
    return any(
        token in text
        for token in (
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
        )
    )


def _director_reasoning_json(
    *,
    messages: list[dict[str, str]],
    temperature: float,
    request_timeout: int,
    deadline_seconds: float,
    retries: int = 1,
    model: str = DIRECTOR_REASONING_MODEL,
    log_label: str = "director_reasoning",
) -> dict[str, Any]:
    last_exc: BaseException | None = None
    comfly_unavailable = False
    comfly_chain: list[str] = []
    for candidate_model in [model] + list(COMFLY_TEXT_MODELS or ()):
        cleaned = str(candidate_model or "").strip()
        if cleaned and cleaned not in comfly_chain:
            comfly_chain.append(cleaned)
    for candidate_model in comfly_chain:
        for attempt_index in range(max(1, retries + 1)):
            try:
                payload = _run_with_deadline(
                    lambda: chat_completion(
                        model=candidate_model,
                        messages=messages,
                        temperature=temperature,
                        timeout=request_timeout,
                    ),
                    deadline_seconds=deadline_seconds,
                )
                return json.loads(_extract_json_object(extract_text(payload)))
            except (TimeoutError, ComflyError, json.JSONDecodeError, ValueError, TypeError) as exc:
                last_exc = exc
                log.warning(
                    "%s comfly model %s attempt %d/%d failed: %s",
                    log_label,
                    candidate_model,
                    attempt_index + 1,
                    max(1, retries + 1),
                    exc,
                )
                if _looks_like_comfly_unavailable(exc):
                    comfly_unavailable = True
                    break
        if comfly_unavailable:
            break
    vector_chain: list[str] = []
    for candidate_model in list(VECTORENGINE_TEXT_MODELS or ()) + [VECTORENGINE_TEXT_MODEL, model]:
        cleaned = str(candidate_model or "").strip()
        if cleaned and cleaned not in vector_chain:
            vector_chain.append(cleaned)
    if comfly_unavailable or last_exc:
        for vector_model in vector_chain:
            try:
                payload = _run_with_deadline(
                    lambda: ve_chat_completion(
                        model=vector_model,
                        messages=messages,
                        temperature=temperature,
                        timeout=request_timeout,
                    ),
                    deadline_seconds=deadline_seconds,
                )
                return json.loads(_extract_json_object(extract_text(payload)))
            except (TimeoutError, VectorEngineError, json.JSONDecodeError, ValueError, TypeError) as exc:
                last_exc = exc
                log.warning("%s vectorengine model %s failed: %s", log_label, vector_model, exc)
    raise VisualDirectorError(str(last_exc or "Director reasoning failed."))


def _execution_json(
    *,
    messages: list[dict[str, str]],
    timeout: int = 20,
    deadline_seconds: float = 24,
    retries: int = 0,
    log_label: str = "execution_reasoning",
) -> dict[str, Any]:
    last_exc: BaseException | None = None
    comfly_unavailable = False
    comfly_chain: list[str] = []
    for candidate_model in [DIRECTOR_REASONING_MODEL] + list(COMFLY_TEXT_MODELS or ()):
        cleaned = str(candidate_model or "").strip()
        if cleaned and cleaned not in comfly_chain:
            comfly_chain.append(cleaned)
    for candidate_model in comfly_chain:
        for attempt_index in range(max(1, retries + 1)):
            try:
                payload = _run_with_deadline(
                    lambda: chat_completion(
                        model=candidate_model,
                        messages=messages,
                        temperature=0,
                        timeout=timeout,
                    ),
                    deadline_seconds=deadline_seconds,
                )
                return json.loads(_extract_json_object(extract_text(payload)))
            except (TimeoutError, ComflyError, json.JSONDecodeError, ValueError, TypeError) as exc:
                last_exc = exc
                log.warning(
                    "%s comfly model %s attempt %d/%d failed: %s",
                    log_label,
                    candidate_model,
                    attempt_index + 1,
                    max(1, retries + 1),
                    exc,
                )
                if _looks_like_comfly_unavailable(exc):
                    comfly_unavailable = True
                    break
        if comfly_unavailable:
            break
    vector_chain: list[str] = []
    for candidate_model in list(VECTORENGINE_TEXT_MODELS or ()) + [VECTORENGINE_TEXT_MODEL, DIRECTOR_REASONING_MODEL]:
        cleaned = str(candidate_model or "").strip()
        if cleaned and cleaned not in vector_chain:
            vector_chain.append(cleaned)
    if comfly_unavailable or last_exc:
        for vector_model in vector_chain:
            try:
                payload = _run_with_deadline(
                    lambda: ve_chat_completion(
                        model=vector_model,
                        messages=messages,
                        temperature=0,
                        timeout=timeout,
                    ),
                    deadline_seconds=deadline_seconds,
                )
                return json.loads(_extract_json_object(extract_text(payload)))
            except (TimeoutError, VectorEngineError, json.JSONDecodeError, ValueError, TypeError) as exc:
                last_exc = exc
                log.warning("%s vectorengine model %s failed: %s", log_label, vector_model, exc)
    raise VisualDirectorError(str(last_exc or "Execution reasoning failed."))


def _extract_sub2api_text(payload: dict[str, Any]) -> str:
    candidates = payload.get("candidates") or []
    if not candidates:
        return ""
    content = (candidates[0] or {}).get("content") or {}
    for part in list(content.get("parts") or []):
        text = str((part or {}).get("text") or "").strip()
        if text:
            return text
    return ""


def _messages_to_sub2api_contents(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    parts: list[dict[str, str]] = []
    for message in messages:
        role = str(message.get("role") or "user").upper()
        content = message.get("content")
        if isinstance(content, list):
            text_chunks: list[str] = []
            for item in content:
                if isinstance(item, dict) and item.get("type") == "text":
                    text_chunks.append(str(item.get("text") or ""))
            text = "\n".join(chunk for chunk in text_chunks if chunk).strip()
        else:
            text = str(content or "").strip()
        if text:
            parts.append({"text": f"[{role}]\n{text}"})
    return [{"role": "user", "parts": parts or [{"text": ""}]}]


def _sub2api_chat_completion(
    *,
    model: str,
    messages: list[dict[str, Any]],
    temperature: float,
    timeout: float,
) -> dict[str, Any]:
    raise VectorEngineError("Sub2API/local Gemini path is temporarily disabled.")


def _extract_json_object(raw: str) -> str:
    text = raw.strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:].strip()
    start = text.find("{")
    if start == -1:
        return text
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return text[start : index + 1]
    return text[start:]
