from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .config import ASR_PYTHON, ENV_FILE, RUNTIME_DIR, _env_int


INSTAGRAM_ACTOR_ID = os.getenv("INSTAGRAM_APIFY_ACTOR_ID", "3C7L8IMQOkq3isV2Y")
INSTAGRAM_SEARCH_REELS_ACTOR_ID = os.getenv("INSTAGRAM_SEARCH_REELS_APIFY_ACTOR_ID", "data-slayer/instagram-search-reels")
APIFY_BASE_URL = "https://api.apify.com/v2"
SOFT_AD_LEARNING_DIR = RUNTIME_DIR / "soft_ad_learning"
SOFT_AD_REPORTS_DIR = SOFT_AD_LEARNING_DIR / "reports"
SOFT_AD_REFERENCE_LIBRARY_PATH = SOFT_AD_LEARNING_DIR / "reference_library.json"
SOFT_AD_DOWNLOAD_DIR = SOFT_AD_LEARNING_DIR / "downloads"
SOFT_AD_VISUAL_REVIEW_DIR = SOFT_AD_LEARNING_DIR / "visual_reviews"
DEFAULT_MAX_CANDIDATES = _env_int("SOFT_AD_LEARNING_MAX_CANDIDATES", 30, 1, 200)
DEFAULT_MAX_DOWNLOADS = _env_int("SOFT_AD_LEARNING_MAX_DOWNLOADS", 10, 0, 50)
DEFAULT_MAX_TRANSCRIPTIONS = _env_int("SOFT_AD_LEARNING_MAX_TRANSCRIPTIONS", DEFAULT_MAX_DOWNLOADS, 0, 50)
DEFAULT_MAX_VIDEO_BYTES = _env_int("SOFT_AD_LEARNING_MAX_VIDEO_BYTES", 80_000_000, 1_000_000, 1_000_000_000)
DEFAULT_MIN_PRIMARY_METRIC = _env_int("SOFT_AD_LEARNING_MIN_PRIMARY_METRIC", 30_000, 0, 1_000_000_000)
DEFAULT_MAX_KEYWORD_SEARCH_PAGES = _env_int("SOFT_AD_LEARNING_MAX_KEYWORD_SEARCH_PAGES", 1, 1, 20)
DEFAULT_CONVERSION_SIGNAL_WEIGHT = _env_int("SOFT_AD_LEARNING_CONVERSION_SIGNAL_WEIGHT", 100, 0, 300) / 100.0
MAX_PROMPT_PATTERNS = _env_int("SOFT_AD_REFERENCE_PROMPT_PATTERNS", 5, 0, 12)


AD_CUE_TERMS = {
    "promo",
    "sponsor",
    "sponsored",
    "waitlist",
}

AD_CUE_PATTERNS = [
    r"\bcomment\s+[a-z0-9_-]{2,24}\b",
    r"\bdm\s+(me|us|for|the)\b",
    r"\blink\s+in\s+bio\b",
    r"\buse\s+code\b",
    r"\bpromo\s+code\b",
    r"\bdiscount\b",
    r"\bsponsored\b",
    r"\bsponsor\b",
    r"\bsign\s+up\b",
    r"\bjoin\s+the\s+waitlist\b",
    r"\bdownload\s+(the|my|our|this)\b",
    r"\btry\s+(it|this|the|my|our)\b",
    r"\b(click|tap)\s+(the\s+)?link\b",
    r"\b(free|my|our|the)\s+(guide|checklist|template)\b",
    r"\b(send|dm)\s+(you|me)\s+(the|a|my|our)?\s*(guide|checklist|template|course|link)\b",
]

PRODUCT_CONTEXT_TERMS = {
    "app",
    "built",
    "code",
    "free",
    "product",
    "template",
    "tool",
}

CONVERSION_SIGNAL_PATTERNS = [
    (r"\bcomment\s+[a-z0-9_-]{2,24}\b", 0.9),
    (r"\bdm\s+(me|us|for|the)\b", 0.8),
    (r"\blink\s+in\s+bio\b", 0.85),
    (r"\buse\s+code\b|\bpromo\s+code\b|\bdiscount\b", 0.7),
    (r"\bjoin\s+the\s+waitlist\b|\bsign\s+up\b", 0.75),
    (r"\btry\s+(it|this|the|my|our)\b", 0.55),
    (r"\bfull\s+(guide|list|template|checklist|breakdown)\b", 0.65),
    (r"\bfree\s+(guide|list|template|checklist|course|resource)\b", 0.65),
    (r"\b(send|dm)\s+(you|me)\s+(the|a|my|our)?\s*(guide|checklist|template|course|link|list)\b", 0.75),
    (r"\b(i|we)\s+(built|made|created|use)\s+(this|a|an|the)\s+(tool|app|workflow|system)\b", 0.6),
]

DEFAULT_ACCOUNT_PRODUCTS = {
    "interviewpeter": "InterviewCoder",
}

KNOWN_PRODUCT_NAMES = {
    "interviewcoder": "InterviewCoder",
    "interview coder": "InterviewCoder",
    "cluely": "Cluely",
    "kled": "KLED",
    "levels.fyi": "levels.fyi",
}

_ENV_LOADED = False

PAIN_TERMS = {
    "interview": "interview pressure",
    "leetcode": "coding interview practice",
    "debug": "debugging friction",
    "error": "implementation failure",
    "cost": "unexpected cost",
    "bill": "unexpected cost",
    "privacy": "privacy risk",
    "resume": "job search pressure",
    "job": "job search pressure",
    "ai": "AI workflow uncertainty",
    "agent": "AI workflow uncertainty",
    "deploy": "deployment friction",
    "aws": "cloud/devops friction",
}


def _now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _safe_text(value: Any, limit: int = 500) -> str:
    text = str(value or "").strip()
    text = re.sub(r"\s+", " ", text)
    if limit and len(text) > limit:
        return text[: limit - 1].rstrip() + "..."
    return text


def _number(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)) and math.isfinite(float(value)):
        return int(value)
    if isinstance(value, str):
        cleaned = re.sub(r"[^0-9.-]+", "", value)
        if not cleaned:
            return None
        try:
            return int(float(cleaned))
        except ValueError:
            return None
    return None


def _record(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _first_number(record: dict[str, Any], keys: list[str]) -> int | None:
    for key in keys:
        value = _number(record.get(key))
        if value is not None:
            return value
    raw = _record(record.get("raw") or record.get("rawData"))
    for key in keys:
        value = _number(raw.get(key))
        if value is not None:
            return value
    return None


def _metric_number(record: dict[str, Any], metric_record: dict[str, Any], keys: list[str]) -> int | None:
    value = _first_number(record, keys)
    if value is not None:
        return value
    return _first_number(metric_record, keys)


def _first_string(record: dict[str, Any], keys: list[str]) -> str:
    for key in keys:
        value = record.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    raw = _record(record.get("raw") or record.get("rawData"))
    for key in keys:
        value = raw.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _nested_string(record: dict[str, Any], path: list[str]) -> str:
    value: Any = record
    for key in path:
        value = _record(value).get(key)
    return value.strip() if isinstance(value, str) and value.strip() else ""


def instagram_shortcode_from_url(value: str) -> str:
    text = str(value or "").strip()
    match = re.search(r"instagram\.com/(?:reel|p)/([^/?#]+)/?", text)
    if match:
        return match.group(1)
    if re.fullmatch(r"[A-Za-z0-9_-]{5,}", text):
        return text
    return ""


def _candidate_id(source_url: str, account: str = "", transcript: str = "") -> str:
    shortcode = instagram_shortcode_from_url(source_url)
    seed = shortcode or f"{source_url}|{account}|{transcript[:160]}"
    digest = hashlib.sha1(seed.encode("utf-8")).hexdigest()[:12]
    return f"soft_ad_ref_{digest}"


def _primary_metric(metrics: dict[str, Any]) -> int:
    for key in ("plays", "views", "likes"):
        value = _number(metrics.get(key))
        if value:
            return value
    return 0


def _engagement_rate(metrics: dict[str, Any]) -> float:
    plays = max(1, _primary_metric(metrics))
    likes = int(metrics.get("likes") or 0)
    comments = int(metrics.get("comments") or 0)
    shares = int(metrics.get("shares") or 0)
    return round((likes + comments * 4 + shares * 3) / plays, 5)


def _conversion_signal_score(text: str) -> float:
    low = str(text or "").lower()
    score = 0.0
    for pattern, value in CONVERSION_SIGNAL_PATTERNS:
        if re.search(pattern, low):
            score += value
    if re.search(r"\b(best|top)\s+\d*\s*(tools|apps|websites)\b", low) and score == 0:
        score -= 0.25
    return round(max(0.0, min(2.0, score)), 3)


def _candidate_signal_text(candidate: dict[str, Any]) -> str:
    return " ".join(
        str(candidate.get(key) or "")
        for key in ("caption", "transcript", "contentTopic", "adMoment", "preAdContext", "postAdContinuation")
    )


def _normalize_transcript(value: Any) -> str:
    if isinstance(value, list):
        return _safe_text(" ".join(str(item or "") for item in value), 12_000)
    return _safe_text(value, 12_000)


def normalize_instagram_candidate(item: dict[str, Any], *, account_hint: str = "", url_hint: str = "") -> dict[str, Any] | None:
    record = _record(item)
    if not record:
        return None
    caption_obj = _record(record.get("caption"))
    raw = _record(record.get("rawData") or record.get("raw"))
    source_url = (
        url_hint
        or _first_string(record, ["sourceUrl", "instagramUrl", "reel_url", "url", "permalink", "webpage_url"])
        or _first_string(raw, ["instagramUrl", "reel_url", "url", "permalink", "webpage_url"])
    )
    shortcode = (
        _first_string(record, ["shortcode", "shortCode", "code", "id"])
        or instagram_shortcode_from_url(source_url)
        or _first_string(raw, ["shortcode", "shortCode", "code", "id"])
    )
    if not source_url and shortcode:
        source_url = f"https://www.instagram.com/reel/{shortcode}/"
    if not source_url:
        return None
    account = (
        account_hint
        or _first_string(record, ["account", "ownerUsername", "username", "uploader", "channel"])
        or _nested_string(record, ["user", "username"])
        or _nested_string(record, ["owner", "username"])
        or _first_string(raw, ["ownerUsername", "username", "uploader", "channel"])
        or _nested_string(raw, ["user", "username"])
        or _nested_string(raw, ["owner", "username"])
    )
    caption = (
        _first_string(record, ["captionText", "caption", "description", "title", "text"])
        or _safe_text(caption_obj.get("text"))
        or _first_string(raw, ["caption", "description", "title", "text"])
    )
    transcript = _normalize_transcript(
        record.get("transcriptText")
        or record.get("transcript")
        or record.get("raw_transcript")
        or raw.get("transcript")
        or raw.get("raw_transcript")
        or ""
    )
    metric_record = _record(record.get("metrics"))
    metrics = {
        "views": _metric_number(record, metric_record, ["views", "viewCount", "view_count", "videoViewCount", "ig_view_count"]),
        "plays": _metric_number(record, metric_record, ["plays", "playCount", "play_count", "videoPlayCount", "ig_play_count"]),
        "likes": _metric_number(record, metric_record, ["likes", "likeCount", "like_count", "likesCount"]),
        "comments": _metric_number(record, metric_record, ["comments", "commentCount", "comment_count", "commentsCount"]),
        "shares": _metric_number(record, metric_record, ["shares", "shareCount", "share_count", "reshareCount"]),
    }
    metrics = {key: value for key, value in metrics.items() if value is not None}
    return {
        "id": _candidate_id(source_url, account, transcript or caption),
        "platform": "instagram",
        "sourceUrl": source_url,
        "account": account,
        "shortcode": shortcode,
        "caption": _safe_text(caption, 1200),
        "transcript": transcript,
        "metrics": metrics,
        "videoUrl": _first_string(record, ["videoUrl", "video_url", "downloadUrl"]) or _first_string(raw, ["videoUrl", "video_url", "downloadUrl"]),
        "durationSec": _first_number(record, ["durationSec", "duration", "videoDuration", "video_duration"]),
        "postedAt": _first_string(record, ["postedAt", "publishedAt", "timestamp", "upload_date", "taken_at_date", "taken_at_iso"]),
        "rawSource": "metadata",
    }


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def load_candidates_from_json(path: Path) -> list[dict[str, Any]]:
    payload = _read_json(path)
    if isinstance(payload, list):
        rows = payload
    elif isinstance(payload, dict):
        rows = (
            _list(payload.get("candidates"))
            or _list(payload.get("items"))
            or _list(payload.get("references"))
            or _list(payload.get("globalTop"))
            or _list(payload.get("patterns"))
        )
    else:
        rows = []
    candidates: list[dict[str, Any]] = []
    for item in rows:
        candidate = normalize_instagram_candidate(_record(item))
        if candidate:
            candidates.append(candidate)
    return _dedupe_candidates(candidates)


def _dedupe_candidates(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: set[str] = set()
    result: list[dict[str, Any]] = []
    for candidate in candidates:
        key = str(candidate.get("sourceUrl") or candidate.get("id") or "").strip()
        if not key or key in seen:
            continue
        seen.add(key)
        result.append(candidate)
    return result


def _apify_token() -> str:
    _load_env_file_once()
    return os.getenv("APIFY_API_TOKEN", "").strip()


def _load_env_file_once() -> None:
    global _ENV_LOADED
    if _ENV_LOADED:
        return
    _ENV_LOADED = True
    try:
        lines = ENV_FILE.read_text(encoding="utf-8", errors="ignore").splitlines()
    except Exception:
        return
    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        key = key.strip()
        if key and key not in os.environ:
            os.environ[key] = value.strip().strip("'\"")


def _apify_request_json(path: str, *, method: str = "GET", body: Any | None = None, timeout: int = 180) -> dict[str, Any]:
    token = _apify_token()
    if not token:
        raise RuntimeError("APIFY_API_TOKEN is missing.")
    separator = "&" if "?" in path else "?"
    url = f"{APIFY_BASE_URL}{path}{separator}token={token}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={"Content-Type": "application/json"} if data else {},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8") or "{}")


def _apify_actor_path(actor_id_or_slug: str) -> str:
    return str(actor_id_or_slug or "").strip().replace("/", "~")


def _wait_for_apify_run(run_id: str, timeout_sec: int) -> dict[str, Any]:
    deadline = time.time() + timeout_sec
    last: dict[str, Any] = {}
    while time.time() < deadline:
        payload = _apify_request_json(f"/actor-runs/{run_id}", timeout=30)
        data = _record(payload.get("data"))
        last = data
        status = str(data.get("status") or "")
        if status == "SUCCEEDED":
            return data
        if status in {"FAILED", "TIMED-OUT", "ABORTED"}:
            raise RuntimeError(str(data.get("statusMessage") or f"Apify run ended with {status}"))
        time.sleep(2.5)
    raise RuntimeError(f"Timed out waiting for Apify run {run_id}. Last status: {last.get('status')}")


def fetch_instagram_candidates_from_apify(*, account: str = "", url: str = "", limit: int = 30, timeout_sec: int = 240) -> list[dict[str, Any]]:
    actor_input: dict[str, Any]
    if url:
        actor_input = {
            "instagramUrl": url,
            "wordLevelTimestamps": True,
            "fastProcessing": False,
            "reelCount": 1,
        }
    elif account:
        actor_input = {
            "channelUsername": account.replace("@", ""),
            "reelCount": max(1, min(200, int(limit))),
            "wordLevelTimestamps": True,
            "fastProcessing": False,
        }
    else:
        return []
    payload = _apify_request_json(
        f"/acts/{_apify_actor_path(INSTAGRAM_ACTOR_ID)}/runs?waitForFinish=1",
        method="POST",
        body=actor_input,
        timeout=timeout_sec,
    )
    data = _record(payload.get("data"))
    if str(data.get("status") or "") != "SUCCEEDED":
        data = _wait_for_apify_run(str(data.get("id") or ""), timeout_sec)
    dataset_id = str(data.get("defaultDatasetId") or "").strip()
    if not dataset_id:
        return []
    items = _apify_request_json(f"/datasets/{dataset_id}/items", timeout=60)
    rows = items if isinstance(items, list) else _list(items.get("items"))  # type: ignore[union-attr]
    return [
        candidate
        for item in rows
        if (candidate := normalize_instagram_candidate(_record(item), account_hint=account, url_hint=url))
    ]


def fetch_instagram_keyword_candidates_from_apify(*, query: str, max_pages: int = 1, timeout_sec: int = 240) -> list[dict[str, Any]]:
    text = str(query or "").strip()
    if not text:
        return []
    actor_input = {
        "query": text,
        "maxPages": max(1, min(20, int(max_pages))),
    }
    payload = _apify_request_json(
        f"/acts/{_apify_actor_path(INSTAGRAM_SEARCH_REELS_ACTOR_ID)}/runs?waitForFinish=1",
        method="POST",
        body=actor_input,
        timeout=timeout_sec,
    )
    data = _record(payload.get("data"))
    if str(data.get("status") or "") != "SUCCEEDED":
        data = _wait_for_apify_run(str(data.get("id") or ""), timeout_sec)
    dataset_id = str(data.get("defaultDatasetId") or "").strip()
    if not dataset_id:
        return []
    items = _apify_request_json(f"/datasets/{dataset_id}/items", timeout=60)
    rows = items if isinstance(items, list) else _list(items.get("items"))  # type: ignore[union-attr]
    candidates: list[dict[str, Any]] = []
    for item in rows:
        candidate = normalize_instagram_candidate(_record(item))
        if candidate:
            candidate["discoveryQuery"] = text
            candidates.append(candidate)
    return candidates


def fetch_instagram_account_candidates_with_retries(*, account: str, limit: int = 30) -> list[dict[str, Any]]:
    attempts = [max(1, min(200, int(limit)))]
    for fallback_limit in (12, 5):
        if fallback_limit not in attempts:
            attempts.append(fallback_limit)
    errors: list[str] = []
    for attempt_limit in attempts:
        try:
            candidates = fetch_instagram_candidates_from_apify(account=account, limit=attempt_limit)
        except Exception as exc:
            errors.append(f"{attempt_limit}: {type(exc).__name__}: {exc}")
            continue
        if candidates:
            return candidates
        errors.append(f"{attempt_limit}: empty dataset")
    return []


def fetch_instagram_candidate_from_ytdlp(url: str) -> dict[str, Any] | None:
    if not shutil.which("yt-dlp"):
        return normalize_instagram_candidate({"url": url})
    completed = subprocess.run(
        ["yt-dlp", "--dump-single-json", "--skip-download", "--no-warnings", url],
        capture_output=True,
        text=True,
        timeout=120,
    )
    if completed.returncode != 0:
        return normalize_instagram_candidate({"url": url})
    try:
        payload = json.loads(completed.stdout or "{}")
    except json.JSONDecodeError:
        return normalize_instagram_candidate({"url": url})
    return normalize_instagram_candidate(_record(payload), url_hint=url)


def discover_candidates(task: dict[str, Any]) -> list[dict[str, Any]]:
    max_candidates = max(1, int(task.get("maxCandidatesPerRun") or DEFAULT_MAX_CANDIDATES))
    keywords = [str(item).strip().lower() for item in _list(task.get("keywords")) if str(item).strip()]
    candidates: list[dict[str, Any]] = []
    for path_value in _list(task.get("inputJsonPaths")):
        path = Path(str(path_value)).expanduser()
        if path.exists():
            candidates.extend(load_candidates_from_json(path))
    for item in _list(task.get("inputRecords")):
        candidate = normalize_instagram_candidate(_record(item))
        if candidate:
            candidates.append(candidate)
    allow_network = bool(task.get("allowNetwork", True))
    if allow_network:
        max_keyword_pages = max(1, int(task.get("maxKeywordSearchPages") or DEFAULT_MAX_KEYWORD_SEARCH_PAGES))
        for keyword in keywords:
            if not _apify_token():
                continue
            try:
                candidates.extend(fetch_instagram_keyword_candidates_from_apify(query=keyword, max_pages=max_keyword_pages))
            except Exception:
                continue
        for url in [str(item).strip() for item in _list(task.get("seedUrls")) if str(item).strip()]:
            fetched: list[dict[str, Any]] = []
            if _apify_token():
                try:
                    fetched = fetch_instagram_candidates_from_apify(url=url, limit=1)
                except Exception:
                    fetched = []
            candidates.extend(fetched or [candidate for candidate in [fetch_instagram_candidate_from_ytdlp(url)] if candidate])
        for account in [str(item).strip().replace("@", "") for item in _list(task.get("seedAccounts")) if str(item).strip()]:
            if not _apify_token():
                continue
            candidates.extend(fetch_instagram_account_candidates_with_retries(account=account, limit=max_candidates))
    else:
        for url in [str(item).strip() for item in _list(task.get("seedUrls")) if str(item).strip()]:
            candidate = normalize_instagram_candidate({"url": url})
            if candidate:
                candidates.append(candidate)
    if keywords:
        filtered: list[dict[str, Any]] = []
        for candidate in candidates:
            blob = f"{candidate.get('caption') or ''} {candidate.get('transcript') or ''}".lower()
            discovery_query = str(candidate.get("discoveryQuery") or "").lower()
            if discovery_query in keywords or any(keyword in blob for keyword in keywords):
                filtered.append(candidate)
        candidates = filtered
    return _dedupe_candidates(candidates)


def rank_candidates_relative(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_account: dict[str, list[int]] = {}
    global_metrics: list[int] = []
    for candidate in candidates:
        metric = _primary_metric(_record(candidate.get("metrics")))
        if metric > 0:
            global_metrics.append(metric)
            account = str(candidate.get("account") or "unknown").lower()
            by_account.setdefault(account, []).append(metric)
    global_median = statistics.median(global_metrics) if global_metrics else 0
    ranked: list[dict[str, Any]] = []
    for candidate in candidates:
        metrics = _record(candidate.get("metrics"))
        primary = _primary_metric(metrics)
        account = str(candidate.get("account") or "unknown").lower()
        account_values = by_account.get(account) or []
        baseline = statistics.median(account_values) if account_values else global_median
        if primary <= 0 or baseline <= 0:
            relative = 1.0 if primary > 0 else 0.0
        else:
            relative = primary / baseline
        engagement = _engagement_rate(metrics)
        conversion_signal = _conversion_signal_score(_candidate_signal_text(candidate))
        next_candidate = dict(candidate)
        next_candidate["conversionSignalScore"] = conversion_signal
        next_candidate["relativePerformanceScore"] = round(
            relative + min(0.5, engagement * 2.0) + conversion_signal * DEFAULT_CONVERSION_SIGNAL_WEIGHT,
            3,
        )
        next_candidate["accountBaselineMetric"] = int(baseline) if baseline else 0
        next_candidate["primaryMetric"] = primary
        next_candidate["engagementRate"] = engagement
        ranked.append(next_candidate)
    ranked.sort(
        key=lambda item: (
            float(item.get("relativePerformanceScore") or 0),
            int(item.get("primaryMetric") or 0),
        ),
        reverse=True,
    )
    return ranked


def split_transcript_into_scenes(transcript: str, *, max_scenes: int = 12) -> list[dict[str, Any]]:
    text = _safe_text(transcript, 12_000)
    if not text:
        return []
    parts = [part.strip() for part in re.split(r"(?<=[.!?])\s+|\n+", text) if part.strip()]
    if not parts:
        parts = [text]
    scenes: list[dict[str, Any]] = []
    for index, part in enumerate(parts[:max_scenes]):
        low = part.lower()
        purpose = "deliver the insight"
        if index == 0:
            purpose = "curiosity hook"
        elif _has_explicit_ad_cue(low):
            purpose = "soft product mention"
        elif low.endswith("?"):
            purpose = "ask the real question"
        scenes.append(
            {
                "sceneNumber": index + 1,
                "line": _safe_text(part, 280),
                "purpose": purpose,
            }
        )
    return scenes


def _first_ad_scene_index(scenes: list[dict[str, Any]]) -> int:
    for index, scene in enumerate(scenes):
        line = str(scene.get("line") or "").lower()
        if _has_explicit_ad_cue(line):
            return index
    return -1


def _has_explicit_ad_cue(text: str) -> bool:
    low = str(text or "").lower()
    if any(re.search(pattern, low) for pattern in AD_CUE_PATTERNS):
        return True
    return any(re.search(rf"\b{re.escape(term)}\b", low) for term in AD_CUE_TERMS)


def _ad_reveal_timing(index: int, scene_count: int) -> str:
    if index < 0 or scene_count <= 0:
        return "unclear"
    ratio = index / max(1, scene_count - 1)
    if ratio <= 0.25:
        return "early"
    if ratio >= 0.7:
        return "late"
    return "mid"


def _infer_content_topic(candidate: dict[str, Any], scenes: list[dict[str, Any]]) -> str:
    caption = _safe_text(candidate.get("caption"), 180)
    if caption:
        return caption
    if scenes:
        return _safe_text(scenes[0].get("line"), 180)
    return "Short-form educational topic"


def _infer_audience_pain(text: str) -> str:
    low = text.lower()
    for term, pain in PAIN_TERMS.items():
        if term in low:
            return pain
    if "comment" in low or "dm" in low:
        return "viewer wants a next step after the lesson"
    return "viewer needs a practical shortcut after the content"


def _infer_integration_type(text: str, ad_index: int) -> str:
    low = text.lower()
    if "comment" in low or "dm" in low or "link" in low:
        return "lead_magnet_cta"
    if "use code" in low or "discount" in low or "promo code" in low:
        return "caption_or_offer_code"
    if ad_index >= 0 and ("tool" in low or "app" in low or "built" in low):
        return "tool_demo_inside_lesson"
    if ad_index >= 0:
        return "problem_solution_bridge"
    return "content_first_soft_offer"


def _infer_product_role(text: str) -> str:
    low = text.lower()
    if "cheat sheet" in low:
        return "downloadable cheat sheet / study shortcut"
    if "template" in low or "checklist" in low or "guide" in low:
        return "downloadable next step"
    if "tool" in low or "app" in low:
        return "workflow helper"
    if "course" in low:
        return "deeper learning path"
    return "practical shortcut"


def _seller_product_map(task: dict[str, Any] | None = None) -> dict[str, str]:
    mapping = {key.lower(): value for key, value in DEFAULT_ACCOUNT_PRODUCTS.items()}
    raw_env = os.getenv("SOFT_AD_SELLER_PRODUCTS_JSON", "").strip()
    if raw_env:
        try:
            payload = json.loads(raw_env)
            if isinstance(payload, dict):
                for key, value in payload.items():
                    if str(key).strip() and str(value).strip():
                        mapping[str(key).strip().lower().replace("@", "")] = str(value).strip()
        except json.JSONDecodeError:
            pass
    raw_task = _record((task or {}).get("sellerProductsByAccount"))
    for key, value in raw_task.items():
        if str(key).strip() and str(value).strip():
            mapping[str(key).strip().lower().replace("@", "")] = str(value).strip()
    return mapping


def _infer_seller_product(candidate: dict[str, Any], text: str, seller_products_by_account: dict[str, str] | None = None) -> str:
    account = str(candidate.get("account") or "").strip().lower().replace("@", "")
    mapping = seller_products_by_account or _seller_product_map()
    if account and mapping.get(account):
        return mapping[account]
    low = text.lower()
    for marker, product_name in KNOWN_PRODUCT_NAMES.items():
        if marker in low:
            return product_name
    return ""


def _infer_lead_magnet(text: str, ad_moment: str) -> str:
    low = f"{text} {ad_moment}".lower()
    if "github" in low and ("repo" in low or "repository" in low):
        if "cheat sheet" in low or "crash course" in low:
            return "GitHub tech interview cheat sheet / crash course"
        return "GitHub repository link"
    if "cheat sheet" in low:
        return "Cheat sheet"
    if "crash course" in low:
        return "Crash course"
    if "guide" in low:
        return "Guide"
    if "checklist" in low:
        return "Checklist"
    if "template" in low:
        return "Template"
    if "direct link" in low or "send you the link" in low:
        return "Direct link"
    return ""


def _seller_product_role(seller_product: str, fallback: str) -> str:
    if seller_product.lower() == "interviewcoder":
        return "live interview support / mock interview performance tool"
    return fallback


def _approval_recommendation(pattern: dict[str, Any]) -> str:
    if str(pattern.get("visualReviewStatus") or "not_reviewed") != "reviewed":
        return "needs_visual_review"
    status = str(pattern.get("status") or "candidate")
    if status == "rejected":
        return "reject"
    usage_policy = str(pattern.get("usagePolicy") or "standard").strip().lower()
    if usage_policy == "restricted":
        return "restricted_candidate"
    risk_blob = " ".join(str(item) for item in _list(pattern.get("risks"))).lower()
    if (
        "do not approve" in risk_blob
        or "reject" in risk_blob
        or "cheating" in risk_blob
        or "undetectable" in risk_blob
    ):
        return "reject"
    if risk_blob:
        return "observe_only"
    if float(pattern.get("relativePerformanceScore") or 0) < 1.1:
        return "observe_only"
    return "approve_candidate"


def _set_approval_recommendation(pattern: dict[str, Any]) -> dict[str, Any]:
    pattern["approvalRecommendation"] = _approval_recommendation(pattern)
    return pattern


def _infer_visual_strategy(text: str) -> str:
    low = text.lower()
    if "dashboard" in low or "screen" in low or "website" in low:
        return "show real product screen only when the product becomes relevant"
    if "code" in low or "terminal" in low or "debug" in low:
        return "use concrete UI/code proof around the ad beat"
    return "keep original content visuals first, then switch to one product-specific visual"


def _infer_source_material_type(text: str) -> str:
    low = text.lower()
    if "github" in low or "repo" in low or "repository" in low:
        return "public repo or resource page"
    if "template" in low or "workflow" in low or "n8n" in low or "automation" in low:
        return "workflow/template asset"
    if "app builder" in low or "no-code" in low or "build full apps" in low:
        return "tool capability demo"
    if "tool" in low or "website" in low or "dashboard" in low or "screen" in low:
        return "visible tool/UI proof"
    if "interview" in low or "resume" in low or "job" in low:
        return "career pressure scenario"
    if "earn" in low or "money" in low or "sell" in low or "monetizable" in low or "saas" in low:
        return "monetization idea"
    if "free" in low or "cost" in low or "subscription" in low:
        return "cost arbitrage"
    return "educational pain-point clip"


def _infer_viral_hook_mechanism(text: str) -> str:
    low = text.lower()
    if re.search(r"\b(replace|replacing|beat|beats|better than|alternative)\b", low):
        return "replacement/comparison hook"
    if re.search(r"\b(free|zero cost|no subscription|no token costs|costs?|expensive)\b", low):
        return "cost shock or free-access hook"
    if re.search(r"\b(flagged|rejected|panic|freeze|stress|fail|mistake)\b", low):
        return "fear/pain avoidance hook"
    if re.search(r"\b(minutes?|seconds?|one sentence|plain english|instantly|automatically)\b", low):
        return "speed/compression hook"
    if re.search(r"\b(earn|money|sell|monetizable|offer|client)\b", low):
        return "outcome/status hook"
    if re.search(r"\b(secret|hidden|nobody|shocked|wrong|didn.t know)\b", low):
        return "discovery/reversal hook"
    return "practical shortcut hook"


def _infer_audience_expansion_lever(text: str) -> str:
    low = text.lower()
    if "ai" in low and ("tool" in low or "app" in low):
        return "broad AI-curious audience plus builders who want a shortcut"
    if "interview" in low or "resume" in low or "job" in low:
        return "job seekers, students, and career-switchers share the same pressure"
    if "automation" in low or "workflow" in low:
        return "operators and creators both want to save repetitive work"
    if "free" in low or "cost" in low:
        return "cost-sensitive viewers who feel tools are too expensive"
    if "creator" in low or "content" in low or "seo" in low:
        return "creators and small businesses looking for leverage"
    return "viewers who want a concrete next step after a useful explanation"


def _infer_controversy_bridge(text: str) -> str:
    low = text.lower()
    if "undetectable" in low or "cheat" in low or "bypass" in low:
        return "keep the tension as an ethical question, then rewrite into safer practice/support framing"
    if "free" in low and ("paid" in low or "pro" in low or "subscription" in low):
        return "use cost frustration as the tension, then verify the legitimate free tier or alternative"
    if "earn" in low or "money" in low or "monetizable" in low or "saas" in low:
        return "use the upside as curiosity, then replace guarantees with a realistic case-study path"
    if "replace" in low or "beat" in low or "replacing" in low:
        return "frame the claim as a stress test instead of an absolute verdict"
    return "make the original claim more specific, then test it with visible evidence"


def _infer_rewrite_angle(text: str) -> str:
    low = text.lower()
    if "comment" in low or "dm" in low or "link" in low:
        return "turn the material into a useful mini-breakdown, then offer the full resource via light CTA"
    if "tool" in low or "app" in low or "website" in low:
        return "turn the material into an I-tested-it proof sequence with a skeptical setup"
    if "interview" in low or "resume" in low or "job" in low:
        return "turn the material into a realistic career pressure scenario with one actionable takeaway"
    return "turn the material into a clearer before/after explanation with one concrete takeaway"


def _infer_source_search_query(candidate: dict[str, Any], text: str) -> str:
    account = str(candidate.get("account") or "").strip()
    low = text.lower()
    terms: list[str] = []
    for marker in (
        "claude code",
        "app builder",
        "ai automation",
        "n8n",
        "github repo",
        "interview ai",
        "resume ai",
        "ai tool",
        "no-code",
        "free ai",
    ):
        if marker in low:
            terms.append(marker)
    if not terms:
        source_type = _infer_source_material_type(text).replace("/", " ")
        terms.append(source_type)
    if account:
        terms.append(account)
    return " ".join(dict.fromkeys(term for term in terms if term).keys())[:160]


def _script_blueprint_from_material(text: str, ad_index: int) -> list[str]:
    hook = _infer_viral_hook_mechanism(text)
    bridge = _infer_controversy_bridge(text)
    steps = [
        f"Open with the hotspot as a {hook}, using one concrete claim or visual.",
        "Explain why the material matters to the viewer before mentioning any product.",
        "Show proof from the source material: UI, repo, result, before/after, or a real workflow step.",
        f"Add the tension: {bridge}.",
        "Turn the tension into a clearer useful takeaway, then add a light CTA only if the viewer needs the resource.",
    ]
    if ad_index >= 0:
        steps.append("Keep the product/resource reveal attached to the exact pain already shown in the source material.")
    return steps


def _build_material_strategy(candidate: dict[str, Any], text: str, ad_index: int) -> dict[str, Any]:
    return {
        "sourceMaterialType": _infer_source_material_type(text),
        "viralHookMechanism": _infer_viral_hook_mechanism(text),
        "audienceExpansionLever": _infer_audience_expansion_lever(text),
        "controversyBridge": _infer_controversy_bridge(text),
        "rewriteAngle": _infer_rewrite_angle(text),
        "sourceSearchQuery": _infer_source_search_query(candidate, text),
        "shotSelectionNotes": "prioritize the first proof frame, the clearest UI/result frame, and one human/reaction frame if present",
        "scriptBlueprint": _script_blueprint_from_material(text, ad_index),
        "materialUseRisk": "verify factual claims and rewrite risky shortcuts into product-true, audience-safe language",
    }


def build_soft_ad_pattern(
    candidate: dict[str, Any],
    *,
    transcript_override: str = "",
    seller_products_by_account: dict[str, str] | None = None,
) -> dict[str, Any]:
    transcript = transcript_override or str(candidate.get("transcript") or "")
    scenes = split_transcript_into_scenes(transcript or str(candidate.get("caption") or ""))
    ad_index = _first_ad_scene_index(scenes)
    caption = str(candidate.get("caption") or "")
    text = f"{caption} {transcript}".strip()
    caption_has_ad_cue = _has_explicit_ad_cue(caption)
    transcript_has_ad_cue = ad_index >= 0 and bool(transcript)
    pre_context = " ".join(str(scene.get("line") or "") for scene in scenes[max(0, ad_index - 2) : ad_index]).strip() if ad_index >= 0 else ""
    ad_moment = str(scenes[ad_index].get("line") or "").strip() if ad_index >= 0 else ""
    post_context = " ".join(str(scene.get("line") or "") for scene in scenes[ad_index + 1 : ad_index + 3]).strip() if ad_index >= 0 else ""
    seller_product = _infer_seller_product(candidate, text, seller_products_by_account)
    lead_magnet = _infer_lead_magnet(text, ad_moment)
    inferred_product_role = _infer_product_role(text)
    risks: list[str] = []
    if not transcript:
        risks.append("No transcript available; pattern is caption/metadata-only.")
    if ad_index < 0:
        risks.append("No explicit soft-ad cue found; use only as a content-led structure reference.")
    if caption_has_ad_cue and not transcript_has_ad_cue:
        risks.append("Ad cue appears in caption but not in the spoken transcript; spoken ad integration was not captured.")
    if float(candidate.get("relativePerformanceScore") or 0) < 1.1:
        risks.append("Relative performance is not clearly above the account baseline.")
    if not _primary_metric(_record(candidate.get("metrics"))):
        risks.append("Missing view/play metric; ranking confidence is low.")
    pattern = {
        "id": str(candidate.get("id") or _candidate_id(str(candidate.get("sourceUrl") or ""))),
        "sourceUrl": str(candidate.get("sourceUrl") or ""),
        "platform": "instagram",
        "account": str(candidate.get("account") or ""),
        "metrics": _record(candidate.get("metrics")),
        "relativePerformanceScore": float(candidate.get("relativePerformanceScore") or 0),
        "conversionSignalScore": float(candidate.get("conversionSignalScore") or _conversion_signal_score(text)),
        "contentTopic": _infer_content_topic(candidate, scenes),
        "contentValue": "A content-first explanation gives the viewer a useful takeaway before the product appears.",
        "audiencePain": _infer_audience_pain(text),
        "adIntegrationType": "caption_only_promo" if caption_has_ad_cue and not transcript_has_ad_cue else _infer_integration_type(text, ad_index),
        "sellerProduct": seller_product,
        "leadMagnet": lead_magnet,
        "productRole": _seller_product_role(seller_product, inferred_product_role),
        "leadMagnetRole": inferred_product_role if lead_magnet else "",
        "adRevealTiming": _ad_reveal_timing(ad_index, len(scenes)),
        "preAdContext": _safe_text(pre_context, 500),
        "adMoment": _safe_text(ad_moment, 500),
        "postAdContinuation": _safe_text(post_context, 500),
        "visualStrategy": _infer_visual_strategy(text),
        "materialStrategy": _build_material_strategy(candidate, text, ad_index),
        "assetNeeds": [
            "original-topic b-roll before the ad beat",
            "one concrete product screen or proof visual during the ad beat",
        ],
        "ctaStyle": "light comment/link CTA" if re.search(r"\b(comment|dm|link)\b", text, re.IGNORECASE) else "low-pressure product mention",
        "qualityNotes": _safe_text(
            f"Selected by relative performance ({candidate.get('relativePerformanceScore', 0)}x-ish) and soft-ad cue analysis.",
            300,
        ),
        "risks": risks,
        "status": "candidate",
        "visualReviewStatus": "not_reviewed",
        "visualReviewNotes": "",
        "approvalRecommendation": "needs_visual_review",
        "reviewAssets": {},
        "createdAt": _now_iso(),
        "scenes": scenes,
    }
    return _set_approval_recommendation(pattern)


def _download_direct_video(url: str, output_dir: Path, *, max_bytes: int, filename_hint: str = "video") -> Path | None:
    if not url:
        return None
    output_dir.mkdir(parents=True, exist_ok=True)
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            content_length = _number(response.headers.get("Content-Length"))
            if content_length and content_length > max_bytes:
                return None
            suffix = ".mp4"
            content_type = str(response.headers.get("Content-Type") or "").lower()
            if "webm" in content_type:
                suffix = ".webm"
            target = output_dir / f"{re.sub(r'[^A-Za-z0-9_-]+', '_', filename_hint)[:48] or 'video'}{suffix}"
            total = 0
            with target.open("wb") as handle:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_bytes:
                        try:
                            target.unlink()
                        except FileNotFoundError:
                            pass
                        return None
                    handle.write(chunk)
            return target if target.exists() and target.stat().st_size > 0 else None
    except (OSError, urllib.error.URLError, urllib.error.HTTPError):
        return None


def _download_video(url: str, output_dir: Path, *, max_bytes: int, direct_url: str = "", filename_hint: str = "video") -> Path | None:
    if direct_url:
        direct_path = _download_direct_video(direct_url, output_dir, max_bytes=max_bytes, filename_hint=filename_hint)
        if direct_path:
            return direct_path
    if not shutil.which("yt-dlp"):
        return None
    output_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        "yt-dlp",
        "--output",
        str(output_dir / "%(id)s.%(ext)s"),
        "--format",
        "mp4/best[ext=mp4]/best",
        "--max-filesize",
        str(max_bytes),
        "--no-warnings",
        "--quiet",
        "--no-write-description",
        "--no-write-info-json",
        url,
    ]
    completed = subprocess.run(cmd, capture_output=True, text=True, timeout=240)
    if completed.returncode not in (0, 1):
        return None
    videos = list(output_dir.glob("*.mp4")) + list(output_dir.glob("*.webm")) + list(output_dir.glob("*.mkv"))
    return videos[0] if videos else None


def _transcribe_video(video_path: Path) -> str:
    python = ASR_PYTHON if ASR_PYTHON.exists() else Path(sys.executable)
    snippet = """
import sys
from faster_whisper import WhisperModel
video_path = sys.argv[1]
model = WhisperModel("small.en", device="auto", compute_type="int8")
segments, _ = model.transcribe(video_path, beam_size=1, language="en", word_timestamps=False)
print(" ".join(seg.text.strip() for seg in segments))
"""
    completed = subprocess.run(
        [str(python), "-c", snippet, str(video_path)],
        capture_output=True,
        text=True,
        timeout=180,
    )
    if completed.returncode != 0:
        return ""
    return _safe_text(completed.stdout, 12_000)


def _make_contact_sheet(video_path: Path, output_path: Path) -> str:
    if not shutil.which("ffmpeg"):
        return ""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    completed = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-y",
            "-i",
            str(video_path),
            "-vf",
            "fps=1,scale=220:-1,tile=8x12",
            "-frames:v",
            "1",
            "-q:v",
            "3",
            str(output_path),
        ],
        capture_output=True,
        text=True,
        timeout=90,
    )
    if completed.returncode != 0 or not output_path.exists():
        return ""
    return str(output_path)


def _maybe_download_and_transcribe(
    candidate: dict[str, Any],
    *,
    run_id: str,
    keep_videos: bool,
    max_bytes: int,
    transcribe: bool = True,
) -> tuple[str, dict[str, Any]]:
    if str(candidate.get("transcript") or "").strip():
        return str(candidate.get("transcript") or ""), {"status": "skipped", "reason": "candidate already has transcript"}
    url = str(candidate.get("sourceUrl") or "")
    if not url:
        return "", {"status": "skipped", "reason": "missing sourceUrl"}
    work_root = SOFT_AD_DOWNLOAD_DIR / run_id
    with tempfile.TemporaryDirectory(prefix="soft_ad_ref_", dir=str(work_root) if work_root.exists() else None) as tmp:
        tmp_dir = Path(tmp)
        shortcode = instagram_shortcode_from_url(url) or str(candidate.get("id") or "video")
        video_path = _download_video(
            url,
            tmp_dir,
            max_bytes=max_bytes,
            direct_url=str(candidate.get("videoUrl") or ""),
            filename_hint=shortcode,
        )
        if not video_path:
            return "", {"status": "failed", "reason": "yt-dlp download failed or yt-dlp is unavailable"}
        contact_sheet_path = _make_contact_sheet(
            video_path,
            SOFT_AD_VISUAL_REVIEW_DIR / run_id / f"{shortcode}_contact_sheet.jpg",
        )
        transcript = _transcribe_video(video_path) if transcribe else ""
        log = {
            "status": "completed" if transcript else ("contact_sheet_only" if not transcribe else "failed"),
            "videoPath": str(video_path) if keep_videos else "",
            "contactSheetPath": contact_sheet_path,
            "videoBytes": video_path.stat().st_size if video_path.exists() else 0,
            "transcribed": bool(transcribe),
            "transcriptChars": len(transcript),
        }
        if keep_videos:
            SOFT_AD_DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
            target = SOFT_AD_DOWNLOAD_DIR / run_id / video_path.name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(video_path, target)
            log["videoPath"] = str(target)
        return transcript, log


def _report_id() -> str:
    return f"soft_ad_learning_{datetime.now(UTC).strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"


def _write_report_markdown(report: dict[str, Any], path: Path) -> None:
    lines = [
        "# Instagram Soft Ad Learning Report",
        "",
        f"Run: `{report['runId']}`",
        f"Created: {report['createdAt']}",
        f"Platform: {report['task'].get('platform', 'instagram')}",
        f"Candidates reviewed: {report['candidateCount']}",
        f"Candidate patterns: {len(report['patterns'])}",
        f"Minimum primary metric: {report['task'].get('minPrimaryMetric', 0):,}",
        f"Filtered below metric threshold: {len(report.get('filteredOutCandidates') or [])}",
        "",
        "## Approval Queue",
        "",
        "Patterns below are candidates only. They do not affect generation until approved.",
        "",
    ]
    for index, pattern in enumerate(report["patterns"], start=1):
        metrics = _record(pattern.get("metrics"))
        metric_label = f"{_primary_metric(metrics):,}" if _primary_metric(metrics) else "unknown"
        risks = _list(pattern.get("risks"))
        lines.extend(
            [
                f"### {index}. {pattern.get('contentTopic') or pattern.get('id')}",
                "",
                f"- Pattern ID: `{pattern.get('id')}`",
                f"- Source: {pattern.get('sourceUrl')}",
                f"- Account: {pattern.get('account') or 'unknown'}",
                f"- Primary metric: {metric_label}",
                f"- Relative performance: {pattern.get('relativePerformanceScore', 0)}",
                f"- Conversion signal: {pattern.get('conversionSignalScore', 0)}",
                f"- Visual review: {pattern.get('visualReviewStatus') or 'not_reviewed'}",
                f"- Approval recommendation: {pattern.get('approvalRecommendation') or 'needs_visual_review'}",
                f"- Integration: {pattern.get('adIntegrationType')} / {pattern.get('adRevealTiming')}",
                f"- Seller product: {pattern.get('sellerProduct') or 'unknown'}",
                f"- Lead magnet: {pattern.get('leadMagnet') or 'none detected'}",
                f"- Product role: {pattern.get('productRole')}",
                f"- Lead magnet role: {pattern.get('leadMagnetRole') or 'none'}",
                f"- Audience pain: {pattern.get('audiencePain')}",
                f"- Content value: {pattern.get('contentValue')}",
                f"- Material type: {_record(pattern.get('materialStrategy')).get('sourceMaterialType') or 'unknown'}",
                f"- Viral hook: {_record(pattern.get('materialStrategy')).get('viralHookMechanism') or 'unknown'}",
                f"- Rewrite angle: {_record(pattern.get('materialStrategy')).get('rewriteAngle') or 'unknown'}",
                f"- Controversy bridge: {_record(pattern.get('materialStrategy')).get('controversyBridge') or 'unknown'}",
                f"- Source search query: {_record(pattern.get('materialStrategy')).get('sourceSearchQuery') or 'unknown'}",
                f"- Pre-ad context: {pattern.get('preAdContext') or 'unclear'}",
                f"- Ad moment: {pattern.get('adMoment') or 'unclear'}",
                f"- Post-ad continuation: {pattern.get('postAdContinuation') or 'unclear'}",
                f"- Visual strategy: {pattern.get('visualStrategy')}",
                f"- CTA style: {pattern.get('ctaStyle')}",
                f"- Review notes: {pattern.get('visualReviewNotes') or 'none'}",
                f"- Risks: {'; '.join(str(item) for item in risks) if risks else 'none flagged'}",
                "",
            ]
        )
        assets = _record(pattern.get("reviewAssets"))
        if assets.get("contactSheetPath"):
            lines.insert(-1, f"- Contact sheet: {assets.get('contactSheetPath')}")
    path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")


def _write_material_strategy_report(report: dict[str, Any], path: Path) -> None:
    patterns = [dict(item) for item in _list(report.get("patterns")) if isinstance(item, dict)]
    material_counts: dict[str, int] = {}
    hook_counts: dict[str, int] = {}
    rewrite_counts: dict[str, int] = {}
    for pattern in patterns:
        strategy = _record(pattern.get("materialStrategy"))
        material_type = str(strategy.get("sourceMaterialType") or "unknown")
        hook = str(strategy.get("viralHookMechanism") or "unknown")
        rewrite = str(strategy.get("rewriteAngle") or "unknown")
        material_counts[material_type] = material_counts.get(material_type, 0) + 1
        hook_counts[hook] = hook_counts.get(hook, 0) + 1
        rewrite_counts[rewrite] = rewrite_counts.get(rewrite, 0) + 1

    def ranked_lines(values: dict[str, int]) -> list[str]:
        return [f"- {key}: {count}" for key, count in sorted(values.items(), key=lambda item: (-item[1], item[0]))]

    lines = [
        "# Instagram Material Strategy Learning Report",
        "",
        f"Run: `{report['runId']}`",
        f"Created: {report['createdAt']}",
        f"Candidates reviewed: {report['candidateCount']}",
        f"Source soft-ad report: {report.get('markdownPath')}",
        "",
        "## What To Search For",
        "",
        "Prioritize source material with visible proof: UI screens, repos, dashboards, rankings, before/after results, or creator-tested workflows. The best素材 is not just a topic; it is a claim that can be shown on screen and then made clearer.",
        "",
        "## Material Types Found",
        "",
        *ranked_lines(material_counts),
        "",
        "## Viral Hook Mechanisms",
        "",
        *ranked_lines(hook_counts),
        "",
        "## Rewrite Angles",
        "",
        *ranked_lines(rewrite_counts),
        "",
        "## Operating Rules Learned",
        "",
        "- Search for a claim that already has tension: free vs paid, faster vs old workflow, AI replacement, interview pressure, creator bottleneck, or hidden resource.",
        "- Keep only material that can be verified visually; weak素材 without a concrete proof frame is hard to turn into a strong script.",
        "- Rewrite broad hype into a testable question: `Is this actually useful?`, `What changed?`, `Who should use it?`, `Where does it fail?`.",
        "- Use controversy as a bridge, not the whole video. The final script needs a useful takeaway before any CTA.",
        "- Pick素材 that lets the product appear as the next logical step after the proof, not as a separate sales interruption.",
        "",
        "## Candidate Material Cards",
        "",
    ]
    for index, pattern in enumerate(patterns, start=1):
        strategy = _record(pattern.get("materialStrategy"))
        metrics = _record(pattern.get("metrics"))
        lines.extend(
            [
                f"### {index}. {pattern.get('contentTopic') or pattern.get('id')}",
                "",
                f"- Pattern ID: `{pattern.get('id')}`",
                f"- Source: {pattern.get('sourceUrl')}",
                f"- Account: {pattern.get('account') or 'unknown'}",
                f"- Primary metric: {_primary_metric(metrics):,}" if _primary_metric(metrics) else "- Primary metric: unknown",
                f"- Relative performance: {pattern.get('relativePerformanceScore', 0)}",
                f"- Material type: {strategy.get('sourceMaterialType') or 'unknown'}",
                f"- Viral hook: {strategy.get('viralHookMechanism') or 'unknown'}",
                f"- Audience expansion: {strategy.get('audienceExpansionLever') or 'unknown'}",
                f"- Controversy bridge: {strategy.get('controversyBridge') or 'unknown'}",
                f"- Rewrite angle: {strategy.get('rewriteAngle') or 'unknown'}",
                f"- Search query to find more: {strategy.get('sourceSearchQuery') or 'unknown'}",
                f"- Shot selection: {strategy.get('shotSelectionNotes') or 'unknown'}",
                "- Script blueprint:",
            ]
        )
        for step in _list(strategy.get("scriptBlueprint")):
            lines.append(f"  - {step}")
        lines.extend(["", f"- Material risk: {strategy.get('materialUseRisk') or 'none flagged'}", ""])
    path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")


def run_soft_ad_learning_task(task: dict[str, Any]) -> dict[str, Any]:
    if str(task.get("platform") or "instagram") != "instagram":
        raise ValueError("Only Instagram learning is supported in v1.")
    max_candidates = max(1, int(task.get("maxCandidatesPerRun") or DEFAULT_MAX_CANDIDATES))
    max_downloads = max(0, int(task.get("maxDownloadsPerRun") or DEFAULT_MAX_DOWNLOADS))
    max_transcriptions = max(
        0,
        int(
            task.get("maxTranscriptionsPerRun")
            if task.get("maxTranscriptionsPerRun") is not None
            else min(max_downloads, DEFAULT_MAX_TRANSCRIPTIONS)
        ),
    )
    keep_videos = bool(task.get("keepVideos", False))
    download_videos = bool(task.get("downloadVideos", True))
    max_video_bytes = max(1_000_000, int(task.get("maxVideoBytes") or DEFAULT_MAX_VIDEO_BYTES))
    min_primary_metric = max(0, int(task.get("minPrimaryMetric") if task.get("minPrimaryMetric") is not None else DEFAULT_MIN_PRIMARY_METRIC))
    run_id = str(task.get("runId") or _report_id())

    ranked_candidates = rank_candidates_relative(discover_candidates(task))
    filtered_out = [candidate for candidate in ranked_candidates if int(candidate.get("primaryMetric") or 0) < min_primary_metric]
    candidates = [
        candidate
        for candidate in ranked_candidates
        if int(candidate.get("primaryMetric") or 0) >= min_primary_metric
    ][:max_candidates]
    patterns: list[dict[str, Any]] = []
    download_logs: dict[str, Any] = {}
    seller_products_by_account = _seller_product_map(task)
    for index, candidate in enumerate(candidates):
        transcript = str(candidate.get("transcript") or "")
        if download_videos and index < max_downloads:
            transcript, download_logs[str(candidate.get("id"))] = _maybe_download_and_transcribe(
                candidate,
                run_id=run_id,
                keep_videos=keep_videos,
                max_bytes=max_video_bytes,
                transcribe=index < max_transcriptions,
            )
        pattern = build_soft_ad_pattern(
            candidate,
            transcript_override=transcript,
            seller_products_by_account=seller_products_by_account,
        )
        log = _record(download_logs.get(str(candidate.get("id"))) if download_logs else {})
        if log.get("contactSheetPath") or log.get("videoPath"):
            pattern["reviewAssets"] = {
                key: value
                for key, value in {
                    "contactSheetPath": log.get("contactSheetPath"),
                    "videoPath": log.get("videoPath") if keep_videos else "",
                }.items()
                if value
            }
        patterns.append(pattern)

    SOFT_AD_REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    report_path = SOFT_AD_REPORTS_DIR / f"{run_id}.json"
    markdown_path = SOFT_AD_REPORTS_DIR / f"{run_id}.md"
    material_markdown_path = SOFT_AD_REPORTS_DIR / f"{run_id}_material_strategy.md"
    report = {
        "runId": run_id,
        "createdAt": _now_iso(),
        "task": {
            "platform": "instagram",
            "seedAccounts": _list(task.get("seedAccounts")),
            "seedUrls": _list(task.get("seedUrls")),
            "keywords": _list(task.get("keywords")),
            "sellerProductsByAccount": seller_products_by_account,
            "maxCandidatesPerRun": max_candidates,
            "maxDownloadsPerRun": max_downloads,
            "maxTranscriptionsPerRun": max_transcriptions,
            "maxKeywordSearchPages": max(1, int(task.get("maxKeywordSearchPages") or DEFAULT_MAX_KEYWORD_SEARCH_PAGES)),
            "minPrimaryMetric": min_primary_metric,
            "approvalRequired": bool(task.get("approvalRequired", True)),
            "downloadVideos": download_videos,
            "keepVideos": keep_videos,
        },
        "discoveredCandidateCount": len(ranked_candidates),
        "candidateCount": len(candidates),
        "candidates": candidates,
        "filteredOutCandidates": filtered_out[:50],
        "patterns": patterns,
        "downloadLogs": download_logs,
        "libraryMutation": "none",
        "reportPath": str(report_path),
        "markdownPath": str(markdown_path),
        "materialStrategyMarkdownPath": str(material_markdown_path),
    }
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    _write_report_markdown(report, markdown_path)
    _write_material_strategy_report(report, material_markdown_path)
    return report


def _load_library() -> dict[str, Any]:
    if not SOFT_AD_REFERENCE_LIBRARY_PATH.exists():
        return {"version": "soft-ad-reference-library-v1", "updatedAt": "", "patterns": []}
    try:
        payload = _read_json(SOFT_AD_REFERENCE_LIBRARY_PATH)
    except Exception:
        payload = {}
    patterns = _list(_record(payload).get("patterns"))
    return {
        "version": str(_record(payload).get("version") or "soft-ad-reference-library-v1"),
        "updatedAt": str(_record(payload).get("updatedAt") or ""),
        "patterns": [dict(item) for item in patterns if isinstance(item, dict)],
    }


def _write_library(library: dict[str, Any]) -> None:
    SOFT_AD_LEARNING_DIR.mkdir(parents=True, exist_ok=True)
    library["updatedAt"] = _now_iso()
    SOFT_AD_REFERENCE_LIBRARY_PATH.write_text(json.dumps(library, ensure_ascii=False, indent=2), encoding="utf-8")


def _resolve_report_path(report_id_or_path: str) -> Path:
    value = str(report_id_or_path or "").strip()
    candidate = Path(value).expanduser()
    if candidate.exists():
        return candidate
    if value.endswith(".json"):
        candidate = SOFT_AD_REPORTS_DIR / value
    else:
        candidate = SOFT_AD_REPORTS_DIR / f"{value}.json"
    if not candidate.exists():
        raise FileNotFoundError(f"Soft-ad learning report not found: {report_id_or_path}")
    return candidate


def list_soft_ad_learning_reports() -> list[dict[str, Any]]:
    SOFT_AD_REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    reports: list[dict[str, Any]] = []
    for path in sorted(SOFT_AD_REPORTS_DIR.glob("*.json"), key=lambda item: item.stat().st_mtime, reverse=True):
        try:
            payload = _read_json(path)
        except Exception:
            continue
        reports.append(
            {
                "runId": str(payload.get("runId") or path.stem),
                "createdAt": str(payload.get("createdAt") or ""),
                "candidateCount": int(payload.get("candidateCount") or 0),
                "patternCount": len(_list(payload.get("patterns"))),
                "reportPath": str(path),
                "markdownPath": str(path.with_suffix(".md")),
            }
        )
    return reports


VISUAL_REVIEW_UPDATE_FIELDS = {
    "contentTopic",
    "contentValue",
    "audiencePain",
    "adIntegrationType",
    "sellerProduct",
    "leadMagnet",
    "productRole",
    "leadMagnetRole",
    "adRevealTiming",
    "preAdContext",
    "adMoment",
    "postAdContinuation",
    "visualStrategy",
    "materialStrategy",
    "assetNeeds",
    "ctaStyle",
    "qualityNotes",
    "risks",
    "usagePolicy",
    "riskCategory",
    "restrictedUseGuidance",
}


def apply_soft_ad_visual_reviews(*, report_id_or_path: str, reviews: list[dict[str, Any]]) -> dict[str, Any]:
    report_path = _resolve_report_path(report_id_or_path)
    report = _read_json(report_path)
    by_id = {
        str(review.get("patternId") or review.get("id") or "").strip(): _record(review)
        for review in reviews
        if str(review.get("patternId") or review.get("id") or "").strip()
    }
    if not by_id:
        raise ValueError("No visual review pattern IDs were provided.")
    reviewed = 0
    next_patterns: list[dict[str, Any]] = []
    for pattern in [dict(item) for item in _list(report.get("patterns")) if isinstance(item, dict)]:
        pattern_id = str(pattern.get("id") or "")
        review = by_id.get(pattern_id)
        if review:
            status = str(review.get("visualReviewStatus") or review.get("status") or "reviewed").strip() or "reviewed"
            pattern["visualReviewStatus"] = status
            pattern["visualReviewedAt"] = _now_iso() if status == "reviewed" else ""
            pattern["visualReviewNotes"] = _safe_text(review.get("notes") or review.get("visualReviewNotes"), 1200)
            evidence = _record(review.get("evidence") or review.get("visualEvidence"))
            if evidence:
                pattern["visualReviewEvidence"] = evidence
            updates = _record(review.get("updates"))
            for key, value in updates.items():
                if key in VISUAL_REVIEW_UPDATE_FIELDS:
                    pattern[key] = value
            reviewed += 1
        next_patterns.append(_set_approval_recommendation(pattern))
    if reviewed == 0:
        raise ValueError("No matching candidate patterns were selected for visual review.")
    report["patterns"] = next_patterns
    report["libraryMutation"] = "none"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    _write_report_markdown(report, report_path.with_suffix(".md"))
    return {"ok": True, "reviewedCount": reviewed, "reportPath": str(report_path)}


def approve_soft_ad_patterns(*, report_id_or_path: str, pattern_ids: list[str] | None = None, approve_all: bool = False, force: bool = False) -> dict[str, Any]:
    report_path = _resolve_report_path(report_id_or_path)
    report = _read_json(report_path)
    requested = {str(item).strip() for item in (pattern_ids or []) if str(item).strip()}
    patterns = [dict(item) for item in _list(report.get("patterns")) if isinstance(item, dict)]
    approved: list[dict[str, Any]] = []
    next_patterns: list[dict[str, Any]] = []
    blocked: list[str] = []
    for pattern in patterns:
        pattern_id = str(pattern.get("id") or "")
        if approve_all or pattern_id in requested:
            if not force and str(pattern.get("visualReviewStatus") or "not_reviewed") != "reviewed":
                blocked.append(pattern_id or str(pattern.get("sourceUrl") or "unknown"))
                next_patterns.append(_set_approval_recommendation(pattern))
                continue
            pattern["status"] = "approved"
            pattern["approvedAt"] = _now_iso()
            approved.append(_set_approval_recommendation(pattern))
        next_patterns.append(_set_approval_recommendation(pattern))
    if blocked:
        raise ValueError(
            "Visual review is required before approval for pattern(s): "
            + ", ".join(blocked)
            + ". Apply a visual review first, or pass force=True for an explicit override."
        )
    if not approved:
        raise ValueError("No matching candidate patterns were selected for approval.")
    report["patterns"] = next_patterns
    report["libraryMutation"] = "approved"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    _write_report_markdown(report, report_path.with_suffix(".md"))

    library = _load_library()
    by_id = {str(item.get("id") or ""): dict(item) for item in _list(library.get("patterns")) if isinstance(item, dict)}
    for pattern in approved:
        by_id[str(pattern.get("id") or "")] = pattern
    library["patterns"] = sorted(
        by_id.values(),
        key=lambda item: (float(item.get("relativePerformanceScore") or 0), str(item.get("approvedAt") or "")),
        reverse=True,
    )
    _write_library(library)
    return {"ok": True, "approvedCount": len(approved), "library": library, "reportPath": str(report_path)}


def reject_soft_ad_patterns(*, report_id_or_path: str, pattern_ids: list[str]) -> dict[str, Any]:
    report_path = _resolve_report_path(report_id_or_path)
    report = _read_json(report_path)
    requested = {str(item).strip() for item in pattern_ids if str(item).strip()}
    rejected = 0
    next_patterns: list[dict[str, Any]] = []
    for pattern in [dict(item) for item in _list(report.get("patterns")) if isinstance(item, dict)]:
        if str(pattern.get("id") or "") in requested:
            pattern["status"] = "rejected"
            pattern["rejectedAt"] = _now_iso()
            rejected += 1
        next_patterns.append(_set_approval_recommendation(pattern))
    report["patterns"] = next_patterns
    report["libraryMutation"] = "rejected"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    _write_report_markdown(report, report_path.with_suffix(".md"))
    return {"ok": True, "rejectedCount": rejected, "reportPath": str(report_path)}


def _tokenize(value: str) -> set[str]:
    return {
        token
        for token in re.findall(r"[a-z0-9]{3,}", value.lower())
        if token not in {"the", "and", "for", "with", "this", "that", "from", "your", "into", "product"}
    }


def _pattern_relevance(pattern: dict[str, Any], ad_brief: dict[str, Any]) -> float:
    brief_blob = " ".join(
        str(ad_brief.get(key) or "")
        for key in ("productName", "productSummary", "targetAudience", "ctaText", "topic", "sourceTopic")
    )
    pattern_blob = " ".join(
        str(pattern.get(key) or "")
        for key in (
            "contentTopic",
            "contentValue",
            "audiencePain",
            "adIntegrationType",
            "sellerProduct",
            "leadMagnet",
            "productRole",
            "leadMagnetRole",
            "ctaStyle",
        )
    )
    brief_tokens = _tokenize(brief_blob)
    pattern_tokens = _tokenize(pattern_blob)
    overlap = len(brief_tokens & pattern_tokens)
    return overlap * 2.0 + float(pattern.get("relativePerformanceScore") or 0)


def list_approved_soft_ad_patterns(*, include_restricted: bool = False) -> list[dict[str, Any]]:
    return [
        dict(item)
        for item in _list(_load_library().get("patterns"))
        if (
            isinstance(item, dict)
            and str(item.get("status") or "") == "approved"
            and (include_restricted or str(item.get("usagePolicy") or "standard").strip().lower() != "restricted")
        )
    ]


def list_restricted_soft_ad_patterns() -> list[dict[str, Any]]:
    return [
        dict(item)
        for item in _list(_load_library().get("patterns"))
        if (
            isinstance(item, dict)
            and str(item.get("status") or "") == "approved"
            and str(item.get("usagePolicy") or "standard").strip().lower() == "restricted"
        )
    ]


def load_approved_soft_ad_patterns(
    ad_brief: dict[str, Any] | None = None,
    *,
    limit: int = MAX_PROMPT_PATTERNS,
    include_restricted: bool = False,
) -> list[dict[str, Any]]:
    patterns = list_approved_soft_ad_patterns(include_restricted=include_restricted)
    if limit <= 0:
        return []
    brief = dict(ad_brief or {})
    patterns.sort(key=lambda item: _pattern_relevance(item, brief), reverse=True)
    return [_compact_prompt_pattern(pattern) for pattern in patterns[:limit]]


def _compact_prompt_pattern(pattern: dict[str, Any]) -> dict[str, Any]:
    keys = [
        "id",
        "sourceUrl",
        "account",
        "relativePerformanceScore",
        "contentTopic",
        "contentValue",
        "audiencePain",
        "adIntegrationType",
        "sellerProduct",
        "leadMagnet",
        "productRole",
        "leadMagnetRole",
        "adRevealTiming",
        "preAdContext",
        "adMoment",
        "postAdContinuation",
        "visualStrategy",
        "materialStrategy",
        "assetNeeds",
        "ctaStyle",
        "qualityNotes",
        "risks",
        "usagePolicy",
        "riskCategory",
        "restrictedUseGuidance",
    ]
    return {key: pattern.get(key) for key in keys if pattern.get(key) not in (None, "", [])}


def format_patterns_for_prompt(patterns: list[dict[str, Any]]) -> str:
    if not patterns:
        return "No approved soft-ad reference patterns are available yet."
    lines: list[str] = []
    for index, pattern in enumerate(patterns, start=1):
        usage_policy = str(pattern.get("usagePolicy") or "standard")
        restricted_lines = []
        if usage_policy == "restricted":
            restricted_lines = [
                f"   Usage policy: restricted / {pattern.get('riskCategory') or 'unspecified'}",
                f"   Restricted guidance: {pattern.get('restrictedUseGuidance') or 'Study the conversion structure only; rewrite risky claims safely.'}",
            ]
        lines.append(
            "\n".join(
                [
                    f"{index}. {pattern.get('contentTopic') or pattern.get('id')}",
                    f"   Integration: {pattern.get('adIntegrationType')} / {pattern.get('adRevealTiming')}",
                    f"   Seller product: {pattern.get('sellerProduct') or 'unknown'}",
                    f"   Lead magnet: {pattern.get('leadMagnet') or 'none detected'}",
                    f"   Audience pain: {pattern.get('audiencePain')}",
                    f"   Product role: {pattern.get('productRole')}",
                    f"   Lead magnet role: {pattern.get('leadMagnetRole') or 'none'}",
                    f"   Pre-ad context: {pattern.get('preAdContext') or 'unclear'}",
                    f"   Ad moment: {pattern.get('adMoment') or 'unclear'}",
                    f"   Post-ad continuation: {pattern.get('postAdContinuation') or 'unclear'}",
                    f"   Visual strategy: {pattern.get('visualStrategy')}",
                    f"   CTA style: {pattern.get('ctaStyle')}",
                    f"   Material strategy: {_record(pattern.get('materialStrategy')).get('rewriteAngle') or 'unknown'}",
                ]
                + restricted_lines
            )
        )
    return "\n".join(lines)


def _parse_cli_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run or approve Instagram soft-ad learning reports.")
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run")
    run.add_argument("--seed-account", action="append", default=[])
    run.add_argument("--seed-url", action="append", default=[])
    run.add_argument("--keyword", action="append", default=[])
    run.add_argument("--input-json", action="append", default=[])
    run.add_argument("--max-candidates", type=int, default=DEFAULT_MAX_CANDIDATES)
    run.add_argument("--max-downloads", type=int, default=DEFAULT_MAX_DOWNLOADS)
    run.add_argument("--max-transcriptions", type=int, default=None)
    run.add_argument("--max-keyword-pages", type=int, default=DEFAULT_MAX_KEYWORD_SEARCH_PAGES)
    run.add_argument("--min-primary-metric", type=int, default=DEFAULT_MIN_PRIMARY_METRIC)
    run.add_argument("--seller-product", action="append", default=[], help="Map an account to a product, e.g. interviewpeter=InterviewCoder. Without '=', applies to all seed accounts.")
    run.add_argument("--no-download", action="store_true")
    run.add_argument("--keep-videos", action="store_true")
    run.add_argument("--no-network", action="store_true")
    approve = sub.add_parser("approve")
    approve.add_argument("--report", required=True)
    approve.add_argument("--pattern", action="append", default=[])
    approve.add_argument("--all", action="store_true")
    approve.add_argument("--force", action="store_true")
    visual_review = sub.add_parser("visual-review")
    visual_review.add_argument("--report", required=True)
    visual_review.add_argument("--pattern", action="append", required=True)
    visual_review.add_argument("--notes", default="")
    visual_review.add_argument("--status", default="reviewed", choices=["reviewed", "not_reviewed", "rejected"])
    reject = sub.add_parser("reject")
    reject.add_argument("--report", required=True)
    reject.add_argument("--pattern", action="append", required=True)
    list_approved = sub.add_parser("list-approved")
    list_approved.add_argument("--include-restricted", action="store_true")
    sub.add_parser("list-restricted")
    return parser.parse_args(argv)


def _parse_cli_seller_products(values: list[str], seed_accounts: list[str]) -> dict[str, str]:
    mapping: dict[str, str] = {}
    accounts = [str(item).strip().lower().replace("@", "") for item in seed_accounts if str(item).strip()]
    for value in values:
        text = str(value or "").strip()
        if not text:
            continue
        if "=" in text:
            account, product = text.split("=", 1)
            if account.strip() and product.strip():
                mapping[account.strip().lower().replace("@", "")] = product.strip()
        else:
            for account in accounts:
                mapping[account] = text
    return mapping


def cli_main(argv: list[str] | None = None) -> int:
    args = _parse_cli_args(argv or sys.argv[1:])
    if args.command == "run":
        report = run_soft_ad_learning_task(
            {
                "platform": "instagram",
                "seedAccounts": args.seed_account,
                "seedUrls": args.seed_url,
                "keywords": args.keyword,
                "inputJsonPaths": args.input_json,
                "sellerProductsByAccount": _parse_cli_seller_products(args.seller_product, args.seed_account),
                "maxCandidatesPerRun": args.max_candidates,
                "maxDownloadsPerRun": args.max_downloads,
                "maxTranscriptionsPerRun": args.max_transcriptions,
                "maxKeywordSearchPages": args.max_keyword_pages,
                "minPrimaryMetric": args.min_primary_metric,
                "downloadVideos": not args.no_download,
                "keepVideos": args.keep_videos,
                "allowNetwork": not args.no_network,
                "approvalRequired": True,
            }
        )
        print(
            json.dumps(
                {
                    "runId": report["runId"],
                    "reportPath": report["reportPath"],
                    "markdownPath": report["markdownPath"],
                    "materialStrategyMarkdownPath": report.get("materialStrategyMarkdownPath"),
                },
                indent=2,
            )
        )
        return 0
    if args.command == "approve":
        result = approve_soft_ad_patterns(
            report_id_or_path=args.report,
            pattern_ids=args.pattern,
            approve_all=bool(args.all),
            force=bool(args.force),
        )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    if args.command == "visual-review":
        result = apply_soft_ad_visual_reviews(
            report_id_or_path=args.report,
            reviews=[
                {
                    "patternId": pattern_id,
                    "visualReviewStatus": args.status,
                    "notes": args.notes,
                }
                for pattern_id in args.pattern
            ],
        )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    if args.command == "reject":
        result = reject_soft_ad_patterns(report_id_or_path=args.report, pattern_ids=args.pattern)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    if args.command == "list-approved":
        print(
            json.dumps(
                {"patterns": list_approved_soft_ad_patterns(include_restricted=bool(args.include_restricted))},
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0
    if args.command == "list-restricted":
        print(json.dumps({"patterns": list_restricted_soft_ad_patterns()}, ensure_ascii=False, indent=2))
        return 0
    return 1
