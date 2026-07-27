from __future__ import annotations

import math
import os
import re
from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Any
from urllib.parse import unquote, urlparse


REMIX_INSTAGRAM_SOURCE_HANDLES: tuple[str, ...] = (
    "griffins.tech",
    "technerdpeter",
    "codewith.peter",
    "codewithpetergriffin",
    "fullstackpeter",
    "petercodelogic",
)

DEFAULT_FETCH_LIMIT_PER_AUTHOR = 30
DEFAULT_TOP_PER_AUTHOR = 5
DEFAULT_MIN_PRIMARY_METRIC = 30_000
REMIX_INSTAGRAM_APIFY_ACTOR_ID = os.getenv("REMIX_INSTAGRAM_APIFY_ACTOR_ID", "apify/instagram-reel-scraper")

_INSTAGRAM_RESERVED_PROFILE_SEGMENTS = {
    "accounts",
    "direct",
    "explore",
    "p",
    "reel",
    "reels",
    "share",
    "stories",
    "tv",
}
_INSTAGRAM_HANDLE_RE = re.compile(r"^[a-z0-9._]{1,30}$", re.IGNORECASE)
_INSTAGRAM_SHORTCODE_RE = re.compile(r"^[A-Za-z0-9_-]{3,80}$")
_INSTAGRAM_REEL_PATH_RE = re.compile(
    r"/(?:reels?|p|tv)/([^/?#]+)/?",
    re.IGNORECASE,
)

_FORBIDDEN_CREATOR_ALIASES: dict[str, tuple[str, ...]] = {
    "griffins.tech": ("griffins tech",),
    "technerdpeter": ("tech nerd peter",),
    "codewith.peter": ("codewithpeter", "code with peter"),
    "codewithpetergriffin": ("code with peter griffin",),
    "fullstackpeter": ("full stack peter",),
    "petercodelogic": ("peter code logic",),
}

AccountFetcher = Callable[..., Sequence[Mapping[str, Any]]]


def normalize_instagram_handle(value: object) -> str:
    """Return a lowercase Instagram handle from a handle or profile URL."""
    text = str(value or "").strip()
    if not text:
        return ""

    if "://" in text or text.lower().startswith("www.instagram.com/"):
        candidate_url = text if "://" in text else f"https://{text}"
        try:
            parsed = urlparse(candidate_url)
        except ValueError:
            return ""
        hostname = (parsed.hostname or "").lower()
        if hostname != "instagram.com" and not hostname.endswith(".instagram.com"):
            return ""
        parts = [unquote(part).strip() for part in parsed.path.split("/") if part.strip()]
        text = parts[0] if parts else ""

    handle = text.lstrip("@").strip().lower()
    if handle in _INSTAGRAM_RESERVED_PROFILE_SEGMENTS:
        return ""
    return handle if _INSTAGRAM_HANDLE_RE.fullmatch(handle) else ""


def canonical_instagram_profile_url(value: object) -> str:
    handle = normalize_instagram_handle(value)
    return f"https://www.instagram.com/{handle}/" if handle else ""


def normalize_instagram_shortcode(value: object) -> str:
    """Return a case-preserving shortcode from a Reel/Post/TV URL or raw code."""
    text = str(value or "").strip()
    if not text:
        return ""
    if "://" in text:
        try:
            hostname = (urlparse(text).hostname or "").lower()
        except ValueError:
            return ""
        if hostname != "instagram.com" and not hostname.endswith(".instagram.com"):
            return ""
    match = _INSTAGRAM_REEL_PATH_RE.search(text)
    shortcode = unquote(match.group(1)).strip() if match else text
    return shortcode if _INSTAGRAM_SHORTCODE_RE.fullmatch(shortcode) else ""


def canonical_instagram_reel_url(value: object) -> str:
    shortcode = normalize_instagram_shortcode(value)
    return f"https://www.instagram.com/reel/{shortcode}/" if shortcode else ""


def instagram_source_key(value: object) -> str:
    text = str(value or "").strip()
    if text.lower().startswith("instagram:"):
        text = text.split(":", 1)[1]
    shortcode = normalize_instagram_shortcode(text)
    return f"instagram:{shortcode}" if shortcode else ""


def forbidden_creator_terms(author_handle: object) -> list[str]:
    """Build exact creator aliases without adding the unsafe generic term `peter`."""
    handle = normalize_instagram_handle(author_handle)
    if not handle:
        return []
    values = [f"@{handle}", handle]
    punctuation_spaced = re.sub(r"[._]+", " ", handle).strip()
    punctuation_compact = re.sub(r"[._]+", "", handle).strip()
    values.extend((punctuation_spaced, punctuation_compact))
    values.extend(_FORBIDDEN_CREATOR_ALIASES.get(handle, ()))
    return _unique_text(values)


def _unique_text(values: Iterable[object]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        text = str(value or "").strip()
        key = text.casefold()
        if not text or key in seen:
            continue
        seen.add(key)
        result.append(text)
    return result


def _record(value: object) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _nested_records(item: Mapping[str, Any]) -> tuple[Mapping[str, Any], ...]:
    raw_data = _record(item.get("rawData"))
    raw = _record(item.get("raw"))
    return (
        item,
        _record(item.get("metrics")),
        raw_data,
        _record(raw_data.get("metrics")),
        raw,
        _record(raw.get("metrics")),
    )


def _first_value(records: Sequence[Mapping[str, Any]], keys: Sequence[str]) -> object:
    for record in records:
        for key in keys:
            value = record.get(key)
            if value is not None and value != "":
                return value
    return None


def _first_text(records: Sequence[Mapping[str, Any]], keys: Sequence[str]) -> str:
    value = _first_value(records, keys)
    if isinstance(value, Mapping):
        nested = value.get("text")
        return str(nested).strip() if nested is not None else ""
    return str(value).strip() if value is not None else ""


def _nested_author(records: Sequence[Mapping[str, Any]]) -> str:
    direct = _first_text(
        records,
        ("authorHandle", "account", "ownerUsername", "username", "uploader", "channel"),
    )
    if direct:
        return direct
    for record in records:
        for key in ("owner", "user"):
            username = _record(record.get(key)).get("username")
            if username:
                return str(username).strip()
    return ""


def _count(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if not math.isfinite(float(value)):
            return None
        return max(0, int(round(float(value))))
    if not isinstance(value, str) or not value.strip():
        return None
    normalized = value.strip().lower().replace(",", "")
    match = re.fullmatch(r"(-?\d+(?:\.\d+)?)\s*([kmb])?", normalized)
    if not match:
        return None
    base = float(match.group(1))
    multiplier = {
        "k": 1_000,
        "m": 1_000_000,
        "b": 1_000_000_000,
    }.get(match.group(2) or "", 1)
    return max(0, int(round(base * multiplier)))


def _max_count(records: Sequence[Mapping[str, Any]], keys: Sequence[str]) -> int:
    values = [
        parsed
        for record in records
        for key in keys
        if (parsed := _count(record.get(key))) is not None
    ]
    return max(values, default=0)


def _number(value: object) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)) and math.isfinite(float(value)):
        return max(0.0, float(value))
    if isinstance(value, str):
        try:
            parsed = float(value.strip())
        except ValueError:
            return None
        return max(0.0, parsed) if math.isfinite(parsed) else None
    return None


def _duration_label(duration_sec: float | None) -> str:
    if duration_sec is None:
        return "Duration pending"
    total = max(0, round(duration_sec))
    return f"{total // 60:02d}:{total % 60:02d}"


def _is_explicit_non_video(records: Sequence[Mapping[str, Any]]) -> bool:
    media_type = _first_text(records, ("type", "mediaType", "media_type")).lower()
    product_type = _first_text(records, ("productType", "product_type")).lower()
    has_video_signal = bool(
        product_type in {"clips", "reels"}
        or _first_value(
            records,
            (
                "videoUrl",
                "video_url",
                "videoPlayCount",
                "videoViewCount",
                "videoDuration",
                "video_duration",
                "video_versions",
            ),
        )
    )
    return media_type in {"image", "photo", "sidecar", "carousel"} and not has_video_signal


def normalize_apify_instagram_reel(
    item: Mapping[str, Any],
    *,
    account_hint: object = "",
) -> dict[str, Any] | None:
    """Normalize common Apify Instagram Scraper Reel shapes into Remix SourceVideo data."""
    if not isinstance(item, Mapping) or not item:
        return None
    records = _nested_records(item)
    if _is_explicit_non_video(records):
        return None

    source_url = _first_text(
        records,
        ("sourceUrl", "instagramUrl", "url", "reel_url", "permalink", "webpage_url", "inputUrl"),
    )
    shortcode = normalize_instagram_shortcode(
        _first_text(records, ("shortCode", "shortcode", "code")) or source_url
    )
    if not shortcode:
        return None

    author_handle = normalize_instagram_handle(_nested_author(records))
    if not author_handle:
        author_handle = normalize_instagram_handle(account_hint)
    if not author_handle:
        return None

    video_plays = _max_count(
        records,
        (
            "videoPlayCount",
            "video_play_count",
            "playCount",
            "play_count",
            "plays",
            "ig_play_count",
        ),
    )
    video_views = _max_count(
        records,
        (
            "videoViewCount",
            "video_view_count",
            "viewCount",
            "view_count",
            "views",
            "ig_view_count",
        ),
    )
    likes = _max_count(records, ("likesCount", "likeCount", "like_count", "likes"))
    comments = _max_count(
        records,
        ("commentsCount", "commentCount", "comment_count", "comments"),
    )
    shares = _max_count(records, ("reshareCount", "shareCount", "share_count", "shares"))
    primary_metric = max(video_plays, video_views)
    duration_sec = _number(
        _first_value(records, ("durationSec", "videoDuration", "video_duration", "duration"))
    )
    caption = _first_text(records, ("captionText", "caption", "description", "title", "text"))
    reel_url = canonical_instagram_reel_url(shortcode)
    source_key = instagram_source_key(shortcode)
    preview_url = _first_text(
        records,
        ("displayUrl", "display_url", "thumbnailUrl", "thumbnail_url", "posterUrl", "poster_url"),
    )
    published_at = _first_text(
        records,
        (
            "postedAt",
            "publishedAt",
            "timestamp",
            "taken_at_date",
            "taken_at_iso",
            "upload_date",
        ),
    )

    return {
        "id": f"instagram_{shortcode}",
        "shortcode": shortcode,
        "title": caption[:120] or f"Instagram reel {shortcode}",
        "caption": caption[:1600],
        "sourceType": "profile",
        "sourceLabel": f"@{author_handle}",
        "sourceRef": reel_url,
        "sourceKey": source_key,
        "authorHandle": author_handle,
        "forbiddenCreatorTerms": forbidden_creator_terms(author_handle),
        "posterSeed": shortcode,
        "posterUrl": preview_url or None,
        "previewUrl": f"/api/instagram-preview/{shortcode}",
        "durationSec": duration_sec,
        "durationLabel": _duration_label(duration_sec),
        "publishedAt": published_at or None,
        "primaryMetric": primary_metric,
        "metrics": {
            "plays": video_plays,
            "views": video_views,
            "likes": likes,
            "comments": comments,
            "shares": shares,
        },
        "selected": True,
    }


# Remix wall-clock scales with source length, so long Reels multiply every
# variant's cost (operator rule 2026-07-27): sources longer than 90s are never
# used, under-60s sources are preferred, and 60-90s sources are the fallback
# tier when nothing shorter is available. A Reel whose duration we cannot
# determine is excluded — it cannot be proven to respect the hard cap.
REMIX_SOURCE_PREFERRED_MAX_SEC = float(os.environ.get("REMIX_SOURCE_PREFERRED_MAX_SEC") or 60)
REMIX_SOURCE_HARD_MAX_SEC = float(os.environ.get("REMIX_SOURCE_HARD_MAX_SEC") or 90)


def remix_source_duration_tier(duration_sec: object) -> int | None:
    """0 = preferred (<=60s), 1 = fallback (60-90s], None = excluded."""
    try:
        duration = float(duration_sec)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    if duration <= 0 or duration > REMIX_SOURCE_HARD_MAX_SEC:
        return None
    return 0 if duration <= REMIX_SOURCE_PREFERRED_MAX_SEC else 1


def _sort_key(source: Mapping[str, Any]) -> tuple[int, int, int, int, str]:
    metrics = _record(source.get("metrics"))
    tier = remix_source_duration_tier(source.get("durationSec"))
    return (
        2 if tier is None else tier,
        -int(source.get("primaryMetric") or 0),
        -int(metrics.get("comments") or 0),
        -int(metrics.get("likes") or 0),
        str(source.get("sourceKey") or ""),
    )


def _normalized_used_source_keys(values: Iterable[object]) -> set[str]:
    return {
        key
        for value in values
        if (key := instagram_source_key(value))
    }


def dedupe_remix_sources(
    sources: Iterable[Mapping[str, Any]],
    *,
    used_source_keys: Iterable[object] = (),
) -> list[dict[str, Any]]:
    """Keep the strongest metadata row per shortcode and omit already-used sources."""
    used = _normalized_used_source_keys(used_source_keys)
    by_key: dict[str, dict[str, Any]] = {}
    for raw_source in sources:
        source = dict(raw_source)
        source_key = instagram_source_key(
            source.get("sourceKey") or source.get("sourceRef") or source.get("shortcode")
        )
        if not source_key or source_key in used:
            continue
        source["sourceKey"] = source_key
        current = by_key.get(source_key)
        if current is None or _sort_key(source) < _sort_key(current):
            by_key[source_key] = source
    return sorted(by_key.values(), key=_sort_key)


def select_ranked_remix_sources(
    sources: Iterable[Mapping[str, Any]],
    *,
    per_author_limit: int = DEFAULT_TOP_PER_AUTHOR,
    minimum_primary_metric: int = 0,
    used_source_keys: Iterable[object] = (),
    allowed_handles: Iterable[object] = REMIX_INSTAGRAM_SOURCE_HANDLES,
    global_limit: int | None = None,
) -> list[dict[str, Any]]:
    """Take each configured author's top N, then apply one deterministic global ranking."""
    if per_author_limit <= 0:
        return []
    allowed = {
        handle
        for value in allowed_handles
        if (handle := normalize_instagram_handle(value))
    }
    grouped: dict[str, list[dict[str, Any]]] = {}
    for source in dedupe_remix_sources(sources, used_source_keys=used_source_keys):
        author = normalize_instagram_handle(source.get("authorHandle"))
        if not author or (allowed and author not in allowed):
            continue
        if int(source.get("primaryMetric") or 0) < max(0, int(minimum_primary_metric)):
            continue
        if remix_source_duration_tier(source.get("durationSec")) is None:
            continue
        source["authorHandle"] = author
        grouped.setdefault(author, []).append(source)

    selected = [
        source
        for author_sources in grouped.values()
        for source in sorted(author_sources, key=_sort_key)[:per_author_limit]
    ]
    ranked = sorted(selected, key=_sort_key)
    if global_limit is None:
        return ranked
    return ranked[: max(0, int(global_limit))]


def fetch_configured_profiles_from_apify(
    *,
    handles: Iterable[object] = REMIX_INSTAGRAM_SOURCE_HANDLES,
    limit_per_author: int = DEFAULT_FETCH_LIMIT_PER_AUTHOR,
    timeout_sec: int = 300,
) -> Sequence[Mapping[str, Any]]:
    """Fetch all configured profiles in one official Instagram Reel Scraper run."""

    from .soft_ad_learning import (
        _apify_actor_path,
        _apify_request_json,
        _record,
        _wait_for_apify_run,
    )

    normalized_handles = _unique_text(filter(None, map(normalize_instagram_handle, handles)))
    if not normalized_handles:
        return []
    actor_input = {
        "username": [canonical_instagram_profile_url(handle) for handle in normalized_handles],
        "resultsLimit": max(1, min(200, int(limit_per_author))),
        "includeSharesCount": False,
        "includeTranscript": False,
        "includeDownloadedVideo": False,
    }
    payload = _apify_request_json(
        f"/acts/{_apify_actor_path(REMIX_INSTAGRAM_APIFY_ACTOR_ID)}/runs?waitForFinish=1",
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
    items = _apify_request_json(f"/datasets/{dataset_id}/items", timeout=90)
    if isinstance(items, list):
        return [item for item in items if isinstance(item, Mapping)]
    return [item for item in items.get("items", []) if isinstance(item, Mapping)]


def discover_ranked_remix_sources(
    *,
    fetch_account: AccountFetcher | None = None,
    handles: Iterable[object] = REMIX_INSTAGRAM_SOURCE_HANDLES,
    fetch_limit_per_author: int = DEFAULT_FETCH_LIMIT_PER_AUTHOR,
    per_author_limit: int = DEFAULT_TOP_PER_AUTHOR,
    minimum_primary_metric: int = DEFAULT_MIN_PRIMARY_METRIC,
    used_source_keys: Iterable[object] = (),
    global_limit: int | None = None,
) -> dict[str, Any]:
    """Fetch configured accounts through an injectable adapter and return API-ready sources."""
    normalized_handles = _unique_text(filter(None, map(normalize_instagram_handle, handles)))
    normalized_sources: list[dict[str, Any]] = []
    errors: dict[str, str] = {}
    fetched_count = 0

    if fetch_account is None:
        try:
            rows = list(
                fetch_configured_profiles_from_apify(
                    handles=normalized_handles,
                    limit_per_author=fetch_limit_per_author,
                )
            )
            fetched_count = len(rows)
            for row in rows:
                source = normalize_apify_instagram_reel(row)
                if source:
                    normalized_sources.append(source)
        except Exception as exc:
            errors["batch"] = f"{type(exc).__name__}: {exc}"
    else:
        for handle in normalized_handles:
            try:
                rows = list(fetch_account(account=handle, limit=max(1, int(fetch_limit_per_author))))
            except Exception as exc:
                errors[handle] = f"{type(exc).__name__}: {exc}"
                continue
            fetched_count += len(rows)
            for row in rows:
                source = normalize_apify_instagram_reel(row, account_hint=handle)
                if source:
                    normalized_sources.append(source)

    seen_handles = {
        handle
        for source in normalized_sources
        if (handle := normalize_instagram_handle(source.get("authorHandle")))
    }
    for handle in normalized_handles:
        if handle not in seen_handles:
            errors.setdefault(handle, "No Reel records were returned for this profile in the batch run.")

    sources = select_ranked_remix_sources(
        normalized_sources,
        per_author_limit=per_author_limit,
        minimum_primary_metric=minimum_primary_metric,
        used_source_keys=used_source_keys,
        allowed_handles=normalized_handles,
        global_limit=global_limit,
    )
    return {
    "handles": normalized_handles,
        "profileUrls": [canonical_instagram_profile_url(handle) for handle in normalized_handles],
        "fetchedCount": fetched_count,
        "normalizedCount": len(normalized_sources),
        "sourceCount": len(sources),
        "sources": sources,
        "errors": errors,
    }
