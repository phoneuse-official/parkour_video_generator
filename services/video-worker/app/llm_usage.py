from __future__ import annotations

import json
import os
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

try:
    import fcntl
except ImportError:  # pragma: no cover - Windows workers use the process lock only.
    fcntl = None


DEFAULT_MAX_REQUESTS = 128
_PROCESS_LOCK = threading.Lock()


class LlmRequestBudgetExceeded(RuntimeError):
    """Raised before a paid request when a job has exhausted its request budget."""


def _path(value: str | Path | None, env_name: str) -> Path | None:
    raw = str(value or os.getenv(env_name, "")).strip()
    return Path(raw) if raw else None


def _positive_int(value: int | str | None, default: int) -> int:
    try:
        parsed = int(value if value is not None else default)
    except (TypeError, ValueError):
        return default
    return max(1, parsed)


@contextmanager
def _locked_file(path: Path) -> Iterator[object]:
    path.parent.mkdir(parents=True, exist_ok=True)
    with _PROCESS_LOCK:
        with path.open("a+", encoding="utf-8") as handle:
            if fcntl is not None:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            try:
                handle.seek(0)
                yield handle
            finally:
                handle.flush()
                os.fsync(handle.fileno())
                if fcntl is not None:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def reserve_llm_request(
    *,
    stage: str,
    provider: str,
    model: str,
    budget_path: str | Path | None = None,
    max_requests: int | None = None,
) -> int | None:
    """Atomically reserve one outbound request for the current job.

    The limiter is deliberately inactive without a budget file. The worker sets
    a per-job file for production subprocesses, while isolated library users and
    unit tests keep their existing behavior.
    """

    target = _path(budget_path, "PARKOURFORGE_LLM_BUDGET_PATH")
    if target is None:
        return None
    limit = _positive_int(
        max_requests if max_requests is not None else os.getenv("PARKOURFORGE_LLM_MAX_REQUESTS"),
        DEFAULT_MAX_REQUESTS,
    )
    with _locked_file(target) as handle:
        try:
            payload = json.loads(handle.read() or "{}")
        except (json.JSONDecodeError, TypeError):
            payload = {}
        used = max(0, int(payload.get("requests") or 0))
        if used >= limit:
            raise LlmRequestBudgetExceeded(
                f"AI request budget reached ({used}/{limit}) during {stage}; "
                "stopping before another paid request."
            )
        used += 1
        safe_payload = {
            "requests": used,
            "maxRequests": limit,
            "lastStage": str(stage or "unknown")[:120],
            "lastProvider": str(provider or "unknown")[:80],
            "lastModel": str(model or "unknown")[:120],
            "updatedAt": round(time.time(), 3),
        }
        handle.seek(0)
        handle.truncate()
        handle.write(json.dumps(safe_payload, ensure_ascii=True, sort_keys=True))
    return used


def _numeric_usage(value: object) -> object | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return value
    if isinstance(value, dict):
        cleaned = {
            str(key)[:80]: safe_value
            for key, child in value.items()
            if (safe_value := _numeric_usage(child)) is not None
        }
        return cleaned or None
    if isinstance(value, (list, tuple)):
        cleaned_list = [safe for child in value if (safe := _numeric_usage(child)) is not None]
        return cleaned_list or None
    return None


def record_llm_attempt(
    *,
    stage: str,
    provider: str,
    model: str,
    outcome: str,
    duration_ms: int,
    status_code: int | None = None,
    error_kind: str | None = None,
    usage: object = None,
    text_chars: int = 0,
    media_bytes: int = 0,
    usage_path: str | Path | None = None,
) -> None:
    """Append safe request telemetry without prompts, responses, URLs, or keys."""

    target = _path(usage_path, "PARKOURFORGE_LLM_USAGE_PATH")
    if target is None:
        return
    event: dict[str, object] = {
        "timestamp": round(time.time(), 3),
        "jobId": str(os.getenv("PARKOURFORGE_JOB_ID", ""))[:120],
        "stage": str(stage or "unknown")[:120],
        "provider": str(provider or "unknown")[:80],
        "model": str(model or "unknown")[:120],
        "outcome": str(outcome or "unknown")[:40],
        "durationMs": max(0, int(duration_ms)),
        "textChars": max(0, int(text_chars)),
        "mediaBytes": max(0, int(media_bytes)),
    }
    if status_code is not None:
        event["statusCode"] = int(status_code)
    if error_kind:
        event["errorKind"] = str(error_kind)[:80]
    safe_usage = _numeric_usage(usage)
    if safe_usage is not None:
        event["usage"] = safe_usage
    target.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(event, ensure_ascii=True, sort_keys=True) + "\n"
    with _locked_file(target) as handle:
        handle.seek(0, os.SEEK_END)
        handle.write(line)
