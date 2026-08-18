from __future__ import annotations

import hashlib
import re
from typing import Any


_PATH_RE = re.compile(r"(?:/[\w. @+-]+){2,}")
_JOB_RE = re.compile(r"\bjob_[a-z0-9_]+\b", re.IGNORECASE)
_HEX_RE = re.compile(r"\b[a-f0-9]{8,}\b", re.IGNORECASE)
_NUMBER_RE = re.compile(r"\b\d+(?:\.\d+)?\b")

_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("source_admission", re.compile(r"source[- _]admiss|source suitability|clean coverage", re.I)),
    ("identity", re.compile(r"creator identity|wrong peter|character identity", re.I)),
    ("hard_ad", re.compile(r"hard[- _]ad|coupon|interviewpeter20|cluelypeter20", re.I)),
    ("visual_qa", re.compile(r"final qa|b-roll extraction qa|background leak|subtitle leak|wrong region", re.I)),
    ("master_artifact", re.compile(r"parent .*missing|master snapshot|case video|asset package", re.I)),
    ("subtitle", re.compile(r"subtitle|\.ass\b|caption", re.I)),
    ("compose", re.compile(r"compos|ffmpeg|encode|transcod|mux|decode", re.I)),
    ("worker_lost", re.compile(r"worker lost|dead-letter|resume attempts|timed? out", re.I)),
)


def normalize_failure_message(value: object) -> str:
    message = " ".join(str(value or "unknown failure").strip().casefold().split())
    message = _PATH_RE.sub("<path>", message)
    message = _JOB_RE.sub("<job>", message)
    message = _HEX_RE.sub("<hash>", message)
    message = _NUMBER_RE.sub("<n>", message)
    return message[:1000]


def remix_failure_record(
    message: object,
    *,
    is_variant: bool,
    phase: object = "",
) -> dict[str, Any]:
    normalized = normalize_failure_message(f"{phase} {message}")
    code = "unknown"
    for candidate, pattern in _RULES:
        if pattern.search(normalized):
            code = candidate
            break
    layer = "variant" if is_variant else "master"
    digest = hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:12]
    return {
        "layer": layer,
        "code": code,
        "fingerprint": f"{layer}:{code}:{digest}",
        "normalized": normalized,
    }


__all__ = ["normalize_failure_message", "remix_failure_record"]
