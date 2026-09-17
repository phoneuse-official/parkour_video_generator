from __future__ import annotations

import base64
import concurrent.futures
import hashlib
import json
import math
import os
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import cv2
import numpy as np

from .config import ENV_FILE, PIPELINE_ROOT
from .llm_usage import LlmRequestBudgetExceeded, record_llm_attempt, reserve_llm_request


if str(PIPELINE_ROOT) not in sys.path:
    sys.path.insert(0, str(PIPELINE_ROOT))

from temporal_region_tracker import RegionTrackRequest, TemporalRegionTracker


LAST_RESORT_MODELS = (
    "gemini-3-flash-preview",
    "gemini-3.1-flash-lite-preview",
    "gemini-3.1-pro-preview",
)
IMAGE_ONLY_FALLBACK_MODELS = (
    "gemini-3-flash-preview",
    "gemini-3.1-flash-lite-preview",
    "gemini-3.1-pro-preview",
)
PROJECTX_RUNTIME_DIR = Path(os.getenv("PROJECTX_RUNTIME_DIR", str(Path(__file__).resolve().parents[2] / "projectX" / "runtime")))
COMFLY_BASE_URL = os.getenv("COMFLY_BASE_URL", "https://ai.comfly.chat/v1")
VECTORENGINE_BASE_URL = os.getenv("VECTORENGINE_BASE_URL", "https://api.vectorengine.ai/v1")
PROVEN_LLM_ROUTE_MODELS = (
    "gemini-3-flash-preview",
    "gemini-3.1-flash-lite-preview",
    "gemini-3.1-pro-preview",
)
SAFE_FRAME_END_PADDING_SEC = 0.12
# Frame-plan timestamps are serialized to millisecond precision before
# rendering.  A real frame time can therefore sit up to half a millisecond
# before the rounded keyframe that represents that same frame (for example,
# 61.966666... becomes 61.967).  Without this tolerance an action transition
# is delayed by one complete frame, which can blank the first protected
# hard-ad product frame and poison every later post-selection repair.
FRAME_PLAN_TIME_ROUNDING_EPSILON_SEC = 0.0005001
from .extraction_policy import must_cut_policy_block, preserve_policy_block


def log_stage(stage: str, target_time: float, message: str) -> None:
    print(f"[{stage}] {target_time:05.2f}s {message}", flush=True)


def read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        values[key.strip()] = value.strip().strip("'\"")
    return values


def read_secret_file(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def model_sequence(primary_model: str, fallback_models: str) -> list[str]:
    explicit_fallbacks = [part.strip() for part in fallback_models.split(",") if part.strip()]
    names = [primary_model, *explicit_fallbacks]
    if not explicit_fallbacks:
        names.extend(LAST_RESORT_MODELS)
    seen: set[str] = set()
    ordered: list[str] = []
    for name in names:
        if name in seen:
            continue
        seen.add(name)
        ordered.append(name)
    return ordered


def run_process(args: list[str]) -> str:
    result = subprocess.run(args, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout or f"Process failed: {args[0]}").strip())
    return result.stdout


def extract_json(text: str) -> dict[str, object]:
    stripped = text.strip()
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", stripped, re.DOTALL)
        if not match:
            raise ValueError(f"Model did not return JSON: {text[:500]}")
        candidate = re.sub(r",\s*([}\]])", r"\1", match.group(0))
        return json.loads(candidate)


def read_cached_json(path: Path) -> dict[str, object] | None:
    if not path.exists():
        return None
    try:
        return extract_json(path.read_text(encoding="utf-8", errors="ignore"))
    except Exception:
        return None


def load_cached_json(path: Path, *, stage: str) -> dict[str, object] | None:
    payload = read_cached_json(path)
    if payload is None:
        return None
    if bool(payload.get("fallback")):
        path.unlink(missing_ok=True)
        return None
    return payload


def clamp_unit(value: float) -> float:
    return max(0.0, min(1.0, float(value)))


def normalize_score(raw: object) -> float:
    try:
        score = float(raw or 0.0)
    except (TypeError, ValueError):
        return 0.0
    if score <= 1.05:
        score *= 100.0
    elif score <= 10.0:
        score *= 10.0
    return round(max(0.0, min(100.0, score)), 1)


def clamp_bbox(bbox: dict[str, float] | None, width: int | None = None, height: int | None = None) -> dict[str, float] | None:
    if bbox is None:
        return None
    x = float(bbox["x"])
    y = float(bbox["y"])
    w = float(bbox["w"])
    h = float(bbox["h"])
    if width and height and max(abs(x), abs(y), abs(w), abs(h)) > 1.5:
        x /= float(width)
        w /= float(width)
        y /= float(height)
        h /= float(height)
    x = clamp_unit(x)
    y = clamp_unit(y)
    w = max(0.0, min(1.0 - x, w))
    h = max(0.0, min(1.0 - y, h))
    return {"x": round(x, 6), "y": round(y, 6), "w": round(w, 6), "h": round(h, 6)}


def clamp_circle(region: dict[str, float] | None, width: int | None = None, height: int | None = None) -> dict[str, float] | None:
    if region is None:
        return None
    cx = float(region["cx"])
    cy = float(region["cy"])
    r = float(region["r"])
    if width and height and max(abs(cx), abs(cy), abs(r)) > 1.5:
        cx /= float(width)
        cy /= float(height)
        r /= float(min(width, height))
    cx = clamp_unit(cx)
    cy = clamp_unit(cy)
    max_r = max(0.0, min(cx, 1.0 - cx, cy, 1.0 - cy))
    r = max(0.0, min(max_r, r))
    return {"cx": round(cx, 6), "cy": round(cy, 6), "r": round(r, 6)}


def normalize_region(region: dict[str, object], width: int, height: int) -> dict[str, object] | None:
    metadata: dict[str, object] = {}
    for key in (
        "mask_ref",
        "presentation",
        "safe_fallback_id",
        "safe_fallback_reason",
    ):
        value = str(region.get(key) or "").strip()
        if value:
            metadata[key] = value
    if "mask_required" in region:
        metadata["mask_required"] = bool(region.get("mask_required"))
    if "temporal_refine" in region:
        metadata["temporal_refine"] = bool(region.get("temporal_refine"))
    shape = str(region.get("shape") or "").strip().lower()
    if not shape:
        if all(key in region for key in ("x", "y", "w", "h")):
            shape = "rect"
        elif all(key in region for key in ("cx", "cy", "r")):
            shape = "circle"
    if shape == "rect":
        rect = clamp_bbox(region, width, height)
        if not rect or rect["w"] <= 0.0 or rect["h"] <= 0.0:
            return None
        return {"shape": "rect", **rect, **metadata}
    if shape == "circle":
        circle = clamp_circle(region, width, height)
        if not circle or circle["r"] <= 0.0:
            return None
        return {"shape": "circle", **circle, **metadata}
    return None


def region_sort_key(region: dict[str, object]) -> tuple[float, float]:
    if region.get("shape") == "circle":
        return (float(region["cy"]) - float(region["r"]), float(region["cx"]) - float(region["r"]))
    return (float(region["y"]), float(region["x"]))


def normalize_regions(payload: object, width: int, height: int) -> list[dict[str, object]]:
    regions: list[dict[str, object]] = []
    if payload is None:
        return regions
    if isinstance(payload, dict):
        single = normalize_region(payload, width, height)
        return [single] if single else []
    if not isinstance(payload, list):
        return regions
    for item in payload:
        if not isinstance(item, dict):
            continue
        region = normalize_region(item, width, height)
        if region:
            regions.append(region)
    regions.sort(key=region_sort_key)
    return regions


def _finite_float(value: object) -> float | None:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _region_bounds_norm(region: dict[str, object]) -> tuple[float, float, float, float] | None:
    if str(region.get("shape") or "rect") == "circle":
        cx = _finite_float(region.get("cx"))
        cy = _finite_float(region.get("cy"))
        radius = _finite_float(region.get("r"))
        if cx is None or cy is None or radius is None or radius <= 0.0:
            return None
        return cx - radius, cy - radius, cx + radius, cy + radius
    x = _finite_float(region.get("x"))
    y = _finite_float(region.get("y"))
    w = _finite_float(region.get("w"))
    h = _finite_float(region.get("h"))
    if x is None or y is None or w is None or h is None or w <= 0.0 or h <= 0.0:
        return None
    return x, y, x + w, y + h


def _region_overlap_norm(left: dict[str, object], right: dict[str, object]) -> tuple[float, float]:
    left_bounds = _region_bounds_norm(left)
    right_bounds = _region_bounds_norm(right)
    if left_bounds is None or right_bounds is None:
        return 0.0, 0.0
    lx0, ly0, lx1, ly1 = left_bounds
    rx0, ry0, rx1, ry1 = right_bounds
    return (
        max(0.0, min(lx1, rx1) - max(lx0, rx0)),
        max(0.0, min(ly1, ry1) - max(ly0, ry0)),
    )


def active_negative_overlap_sources(
    region: dict[str, object],
    target_time: float | None,
    subtitle_tracks: list[dict[str, object]] | None,
    character_tracks: list[dict[str, object]] | None,
) -> list[str]:
    if target_time is None:
        return []
    sources: set[str] = set()
    for track in subtitle_tracks or []:
        confidence = _finite_float(track.get("confidence"))
        if confidence is None or confidence < 50.0:
            continue
        start = _finite_float(track.get("start"))
        if start is None:
            continue
        end = _finite_float(track.get("end"))
        end = start if end is None else end
        band = track.get("band_norm")
        if start <= target_time <= end and isinstance(band, dict):
            overlap_x, overlap_y = _region_overlap_norm(region, band)
            if overlap_x > 0.05 and overlap_y > 0.01:
                sources.add("subtitle")
    for track in character_tracks or []:
        confidence = _finite_float(track.get("confidence"))
        if confidence is None or confidence < 70.0:
            continue
        start = _finite_float(track.get("start"))
        if start is None:
            continue
        end = _finite_float(track.get("end"))
        end = start if end is None else end
        if not (start <= target_time <= end):
            continue
        for character_region in track.get("regions_norm") or []:
            if isinstance(character_region, dict):
                overlap_x, overlap_y = _region_overlap_norm(region, character_region)
                if overlap_x > 0.08 and overlap_y > 0.01:
                    sources.add("character")
    return sorted(sources)


def prune_template_regions(
    regions: list[dict[str, object]],
    *,
    target_time: float | None = None,
    subtitle_tracks: list[dict[str, object]] | None = None,
    character_tracks: list[dict[str, object]] | None = None,
    events: list[dict[str, object]] | None = None,
) -> list[dict[str, object]]:
    if not regions:
        return regions
    rects = [region for region in regions if region.get("shape") == "rect"]
    kept_rects = []
    for region in rects:
        y = float(region["y"])
        w = float(region["w"])
        h = float(region["h"])
        x = float(region.get("x") or 0.0)
        # Geometry and semantic category are not proof of layer membership.
        # Prune only when a trusted recurring negative-profile track proves
        # that the candidate overlaps an active outer template layer.
        candidate = y >= 0.52 and w <= 0.46 and h <= 0.32
        overlap_sources = active_negative_overlap_sources(
            region,
            target_time,
            subtitle_tracks,
            character_tracks,
        )
        should_prune = candidate and bool(overlap_sources)
        if should_prune:
            if events is not None:
                events.append(
                    {
                        "time_sec": round(float(target_time or 0.0), 3),
                        "rule": "negative_profile_template_region",
                        "sources": overlap_sources,
                        "old_rect": {
                            "x": round(x, 4),
                            "y": round(y, 4),
                            "w": round(w, 4),
                            "h": round(h, 4),
                        },
                    }
                )
            continue
        kept_rects.append(region)
    circles = [region for region in regions if region.get("shape") == "circle"]
    filtered = [*kept_rects, *circles]
    filtered.sort(key=region_sort_key)
    return filtered


def text_mentions_nonmaterial_circle(*parts: object) -> bool:
    text = " ".join(str(part or "") for part in parts).lower()
    needles = [
        "reaction",
        "facecam",
        "speaker bubble",
        "talking-head",
        "talking head",
        "head bubble",
        "meme cutout",
        "circular meme",
        "floating head",
        "human face overlay",
        "person bubble",
    ]
    return any(needle in text for needle in needles)


def text_mentions_template_overlay(*parts: object) -> bool:
    text = " ".join(str(part or "") for part in parts).lower()
    needles = [
        "character overlay",
        "cartoon",
        "stewie",
        "peter",
        "character cutout",
        "cartoon character",
    ]
    return any(needle in text for needle in needles)


def region_numeric_values(region: dict[str, object]) -> tuple[float, ...]:
    if region.get("shape") == "circle":
        return (float(region["cx"]), float(region["cy"]), float(region["r"]))
    return (float(region["x"]), float(region["y"]), float(region["w"]), float(region["h"]))


def regions_similar(a: list[dict[str, object]], b: list[dict[str, object]], tolerance: float = 0.05) -> bool:
    if len(a) != len(b):
        return False
    for left, right in zip(a, b):
        if str(left.get("shape")) != str(right.get("shape")):
            return False
        left_values = region_numeric_values(left)
        right_values = region_numeric_values(right)
        if len(left_values) != len(right_values):
            return False
        if any(abs(lv - rv) > tolerance for lv, rv in zip(left_values, right_values)):
            return False
    return True


def repair_shrinks_cropped_circle(
    current_regions: list[dict[str, object]],
    repair_regions: list[dict[str, object]],
    issues: list[str],
    repair_reason: str,
) -> bool:
    text = " ".join([*issues, repair_reason]).lower()
    if "cropped" not in text:
        return False
    if len(current_regions) != 1 or len(repair_regions) != 1:
        return False
    current = current_regions[0]
    repair = repair_regions[0]
    if current.get("shape") != "circle" or repair.get("shape") != "circle":
        return False
    return float(repair["r"]) < float(current["r"]) - 0.015


def top_edge_circle_false_cropped(
    current_regions: list[dict[str, object]],
    repair_regions: list[dict[str, object]],
    issues: list[str],
    repair_reason: str,
) -> bool:
    text = " ".join([*issues, repair_reason]).lower()
    if "cropped" not in text or len(current_regions) != 1:
        return False
    current = current_regions[0]
    if current.get("shape") != "circle":
        return False
    current_top = float(current["cy"]) - float(current["r"])
    if current_top > 0.02:
        return False
    if not repair_regions:
        return True
    if len(repair_regions) != 1 or repair_regions[0].get("shape") != "circle":
        return False
    return float(repair_regions[0]["r"]) <= float(current["r"]) + 0.01


def regions_from_payload(
    payload: dict[str, object],
    width: int,
    height: int,
    *,
    target_time: float | None = None,
    subtitle_tracks: list[dict[str, object]] | None = None,
    character_tracks: list[dict[str, object]] | None = None,
    negative_profile_events: list[dict[str, object]] | None = None,
) -> list[dict[str, object]]:
    regions = payload.get("regions_norm")
    if regions is None:
        regions = payload.get("corrected_regions_norm")
    event_count = len(negative_profile_events) if negative_profile_events is not None else 0
    parsed = prune_template_regions(
        normalize_regions(regions, width, height),
        target_time=target_time,
        subtitle_tracks=subtitle_tracks,
        character_tracks=character_tracks,
        events=negative_profile_events,
    )
    if parsed:
        return parsed
    bbox = payload.get("bbox_norm")
    if bbox is None:
        bbox = payload.get("corrected_bbox_norm")
    rect = clamp_bbox(bbox if isinstance(bbox, dict) else None, width, height)
    if rect:
        if negative_profile_events is not None:
            del negative_profile_events[event_count:]
        return [{"shape": "rect", **rect}]
    return []


def uses_openrouter_video_content(api_base: str | None = None) -> bool:
    base = str(api_base or os.getenv("HEYTOKEN_API_BASE", "")).strip().lower()
    return "openrouter.ai" in base


def normalize_vectorengine_base(api_base: str) -> str:
    base = str(api_base or "").strip().rstrip("/")
    if not base:
        return VECTORENGINE_BASE_URL
    if "vectorengine.ai" not in base.lower():
        return base
    if "api.vectorengine.ai" in base.lower():
        return base
    return base.replace("://vectorengine.ai", "://api.vectorengine.ai")


def provider_model_sequence(api_base: str, primary_model: str) -> list[str]:
    primary = str(primary_model or "").strip()
    if "vectorengine.ai" not in str(api_base or "").lower():
        return model_sequence(primary, "")
    fallbacks = (
        ["gemini-2.5-flash-all", "gemini-2.5-pro-all"]
        if "flash" in primary
        else ["gemini-2.5-pro-all", "gemini-2.5-flash-all"]
    )
    ordered: list[str] = []
    for name in [primary, *fallbacks]:
        if name and name not in ordered:
            ordered.append(name)
    return ordered


def video_content(path: Path, api_base: str | None = None) -> dict[str, object]:
    mime = "video/mp4"
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    url = f"data:{mime};base64,{encoded}"
    if uses_openrouter_video_content(api_base):
        return {
            "type": "video_url",
            "video_url": {
                "url": url,
            },
        }
    return {
        "type": "image_url",
        "image_url": {
            "url": url,
        },
    }


def frame_content(path: Path) -> dict[str, object]:
    mime = "image/jpeg"
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    return {
        "type": "image_url",
        "image_url": {
            "url": f"data:{mime};base64,{encoded}",
        },
    }


def chat_completion(
    content: list[dict[str, object]],
    api_base: str,
    api_key: str,
    models: list[str],
    *,
    timeout_sec: int = 60,
    max_attempts: int = 2,
    temperature: float | None = None,
    top_p: float | None = None,
    provider_order: list[str] | tuple[str, ...] | None = None,
    stage: str = "chat_completion",
    usage_path: str | Path | None = None,
    budget_path: str | Path | None = None,
    max_requests: int | None = None,
) -> str:
    errors: list[str] = []
    env_values = read_env_file(ENV_FILE)
    openai_base = os.getenv("OPENAI_BASE_URL") or env_values.get("OPENAI_BASE_URL", "")
    openai_key = os.getenv("OPENAI_API_KEY") or env_values.get("OPENAI_API_KEY", "")
    openai_vectorengine_route = "vectorengine.ai" in str(openai_base or "").lower() and bool(openai_key)
    comfly_key = os.getenv("COMFLY_API_KEY") or env_values.get("COMFLY_API_KEY", "") or read_secret_file(PROJECTX_RUNTIME_DIR / "comfly_api_key.txt")
    vector_key = (
        openai_key
        if openai_vectorengine_route
        else os.getenv("VECTORENGINE_API_KEY") or env_values.get("VECTORENGINE_API_KEY", "") or read_secret_file(PROJECTX_RUNTIME_DIR / "vectorengine_api_key.txt")
    )
    vector_base = normalize_vectorengine_base(openai_base) if openai_vectorengine_route else VECTORENGINE_BASE_URL
    heytoken_base = os.getenv("HEYTOKEN_API_BASE") or env_values.get("HEYTOKEN_API_BASE", "") or api_base
    heytoken_key = os.getenv("HEYTOKEN_API_KEY") or env_values.get("HEYTOKEN_API_KEY", "") or api_key
    route_by_name: dict[str, tuple[str, str, str]] = {
        "heytoken": ("heytoken", heytoken_base, heytoken_key),
        "vectorengine": ("vectorengine", vector_base, vector_key),
        "comfly": ("comfly", COMFLY_BASE_URL, comfly_key),
    }
    requested_models: list[str] = []
    for name in [*models, *PROVEN_LLM_ROUTE_MODELS]:
        cleaned = str(name or "").strip()
        if cleaned and cleaned.startswith("gemini-") and cleaned not in requested_models:
            requested_models.append(cleaned)
    ordered_attempts: list[tuple[str, str, str, str]] = []
    explicit_provider_order = tuple(
        provider
        for provider in (str(item or "").strip().lower() for item in (provider_order or ()))
        if provider in route_by_name
    )
    for model in requested_models:
        if openai_vectorengine_route:
            model_provider_order = ("vectorengine", *[item for item in (explicit_provider_order or ("heytoken", "comfly")) if item != "vectorengine"])
        elif explicit_provider_order:
            model_provider_order = explicit_provider_order
        elif model == "gemini-3.1-pro-preview":
            model_provider_order = ("heytoken", "comfly", "vectorengine")
        elif model == "gemini-3-flash-preview":
            model_provider_order = ("heytoken", "vectorengine", "comfly")
        elif model == "gemini-3.1-flash-lite-preview":
            model_provider_order = ("heytoken", "vectorengine", "comfly")
        else:
            model_provider_order = ("heytoken", "vectorengine", "comfly")
        for provider in model_provider_order:
            route_name, route_base, route_key = route_by_name[provider]
            if route_base and route_key:
                ordered_attempts.append((route_name, route_base, route_key, model))
    model_count = max(1, len(ordered_attempts))
    seen_attempts: set[tuple[str, str, str]] = set()
    for route_name, route_base, route_key, model in ordered_attempts:
        normalized_base = route_base.rstrip("/").casefold()
        credential_fingerprint = hashlib.sha256(route_key.encode("utf-8")).hexdigest()
        attempt_key = (normalized_base, credential_fingerprint, model)
        if attempt_key in seen_attempts:
            continue
        seen_attempts.add(attempt_key)
        if not route_base or not route_key:
            continue
        last_error: Exception | None = None
        for attempt in range(max(1, int(max_attempts))):
            reserve_llm_request(
                stage=stage,
                provider=route_name,
                model=model,
                budget_path=budget_path,
                max_requests=max_requests,
            )
            payload = {"model": model, "messages": [{"role": "user", "content": content}]}
            if temperature is not None:
                payload["temperature"] = float(temperature)
            if top_p is not None:
                payload["top_p"] = float(top_p)
            request = urllib.request.Request(
                f"{route_base.rstrip('/')}/chat/completions",
                data=json.dumps(payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "Authorization": f"Bearer {route_key}",
                },
                method="POST",
            )
            text_chars = sum(
                len(str(item.get("text") or ""))
                for item in content
                if isinstance(item, dict) and item.get("type") == "text"
            )
            media_bytes = sum(
                len(str(item.get("image_url", {}).get("url") or item.get("video_url", {}).get("url") or "")) * 3 // 4
                for item in content
                if isinstance(item, dict) and item.get("type") in {"image_url", "video_url"}
            )
            started = time.perf_counter()
            try:
                with urllib.request.urlopen(request, timeout=timeout_sec) as response:
                    data = json.loads(response.read().decode("utf-8"))
                    status_code = getattr(response, "status", 200)
                record_llm_attempt(
                    stage=stage,
                    provider=route_name,
                    model=model,
                    outcome="success",
                    status_code=status_code,
                    duration_ms=round((time.perf_counter() - started) * 1000),
                    usage=data.get("usage"),
                    text_chars=text_chars,
                    media_bytes=media_bytes,
                    usage_path=usage_path,
                )
                return data["choices"][0]["message"]["content"]
            except urllib.error.HTTPError as exc:
                body = exc.read().decode("utf-8", errors="ignore")[:500]
                last_error = RuntimeError(f"{route_name}:{model} HTTP {exc.code}: {body or exc.reason}")
                body_lower = body.lower()
                record_llm_attempt(
                    stage=stage,
                    provider=route_name,
                    model=model,
                    outcome="http_error",
                    status_code=exc.code,
                    error_kind="http_error",
                    duration_ms=round((time.perf_counter() - started) * 1000),
                    text_chars=text_chars,
                    media_bytes=media_bytes,
                    usage_path=usage_path,
                )
                if exc.code == 429:
                    if any(marker in body_lower for marker in ("model_not_found", "insufficient", "quota", "credit")):
                        break
                    if attempt + 1 < max(1, int(max_attempts)):
                        time.sleep(min(12, 2 * (2**attempt)))
                        continue
                    break
                if exc.code in (400, 401, 403, 404, 422):
                    break
            except (urllib.error.URLError, TimeoutError, socket.timeout) as exc:
                last_error = RuntimeError(f"{route_name}:{model} {exc}")
                record_llm_attempt(
                    stage=stage,
                    provider=route_name,
                    model=model,
                    outcome="network_error",
                    error_kind=type(exc).__name__,
                    duration_ms=round((time.perf_counter() - started) * 1000),
                    text_chars=text_chars,
                    media_bytes=media_bytes,
                    usage_path=usage_path,
                )
                if model_count > 1:
                    break
            if attempt + 1 < max(1, int(max_attempts)):
                time.sleep(min(12, 2 * (2**attempt)))
        if last_error:
            errors.append(str(last_error))
    raise RuntimeError("chat_completion failed across models: " + " | ".join(errors))


def _parse_frame_rate(value: object) -> float:
    text = str(value or "").strip()
    if not text or text == "0/0":
        return 0.0
    if "/" not in text:
        try:
            return float(text)
        except ValueError:
            return 0.0
    numerator, denominator = text.split("/", 1)
    try:
        denominator_float = float(denominator)
        if denominator_float == 0.0:
            return 0.0
        return float(numerator) / denominator_float
    except ValueError:
        return 0.0


def _float_or_zero(value: object) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _opencv_video_metadata(path: Path) -> tuple[float, int, int, float]:
    video_capture = getattr(cv2, "VideoCapture", None)
    if video_capture is None:
        return 0.0, 0, 0, 0.0
    cap = video_capture(str(path))
    if not cap.isOpened():
        return 0.0, 0, 0, 0.0
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    frame_count = cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    cap.release()
    duration = float(frame_count / fps) if fps > 0 else 0.0
    return duration, width, height, fps


def _ffprobe_video_metadata(path: Path) -> tuple[float, int, int, float]:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_entries",
            "format=duration:stream=codec_type,width,height,duration,avg_frame_rate,r_frame_rate",
            str(path),
        ],
        capture_output=True,
        text=True,
        stdin=subprocess.DEVNULL,
        check=True,
    )
    payload = json.loads(result.stdout or "{}")
    video_stream = next(
        (stream for stream in payload.get("streams", []) if stream.get("codec_type") == "video"),
        {},
    )
    duration = _float_or_zero(video_stream.get("duration")) or _float_or_zero(
        (payload.get("format") or {}).get("duration")
    )
    width = int(_float_or_zero(video_stream.get("width")))
    height = int(_float_or_zero(video_stream.get("height")))
    fps = _parse_frame_rate(video_stream.get("avg_frame_rate")) or _parse_frame_rate(
        video_stream.get("r_frame_rate")
    )
    return duration, width, height, fps


def video_duration(path: Path) -> tuple[float, int, int, float]:
    cv_duration, cv_width, cv_height, cv_fps = _opencv_video_metadata(path)
    try:
        probe_duration, probe_width, probe_height, probe_fps = _ffprobe_video_metadata(path)
    except Exception:
        probe_duration, probe_width, probe_height, probe_fps = 0.0, 0, 0, 0.0
    duration = probe_duration or cv_duration
    width = probe_width or cv_width
    height = probe_height or cv_height
    fps = probe_fps or cv_fps or 30.0
    if duration <= 0.0 and width <= 0 and height <= 0:
        raise RuntimeError(f"Unable to open video: {path}")
    return duration, width, height, fps


def sample_times(duration: float, step: float) -> list[float]:
    if duration <= 0:
        return [0.0]
    count = max(1, int(math.floor(duration / step)) + 1)
    times = [round(i * step, 3) for i in range(count)]
    safe_end = max(0.0, duration - SAFE_FRAME_END_PADDING_SEC)
    if safe_end - times[-1] > step * 0.45:
        times.append(round(safe_end, 3))
    return [round(min(t, safe_end), 3) for t in times]


def clip_window(target_time: float, duration: float, radius: float) -> tuple[float, float]:
    start = max(0.0, target_time - radius)
    end = min(duration, target_time + radius)
    if end - start < min(0.45, duration):
        start = max(0.0, min(start, duration - min(duration, 1.0)))
        end = min(duration, max(end, start + min(duration, 1.0)))
    return round(start, 3), round(end, 3)


def extract_clip(source: Path, output: Path, start: float, end: float, scale_width: int = 360) -> None:
    duration = max(0.1, end - start)
    output.parent.mkdir(parents=True, exist_ok=True)
    run_process(
        [
            "ffmpeg",
            "-y",
            "-ss",
            f"{start:.3f}",
            "-t",
            f"{duration:.3f}",
            "-i",
            str(source),
            "-an",
            "-vf",
            f"scale={scale_width}:-2",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "28",
            "-pix_fmt",
            "yuv420p",
            str(output),
        ]
    )


def _extract_frame_image_once(source: Path, output: Path, target_time: float, scale_width: int) -> None:
    vf = f"scale='min({scale_width},iw)':-2" if scale_width > 0 else "scale=iw:-2"
    run_process(
        [
            "ffmpeg",
            "-y",
            "-ss",
            f"{target_time:.3f}",
            "-i",
            str(source),
            "-frames:v",
            "1",
            "-vf",
            vf,
            str(output),
        ]
    )


def _safe_frame_time(source: Path, target_time: float) -> float:
    duration, _width, _height, fps = video_duration(source)
    frame_padding = 2.0 / fps if fps > 0 else SAFE_FRAME_END_PADDING_SEC
    end_padding = max(SAFE_FRAME_END_PADDING_SEC, min(0.5, frame_padding))
    return round(max(0.0, min(max(0.0, target_time), max(0.0, duration - end_padding))), 3)


def extract_frame_image(source: Path, output: Path, target_time: float, scale_width: int = 720) -> None:
    # Decode via ffmpeg, not cv2.VideoCapture: OpenCV's bundled decoder cannot read
    # MJPEG/HEVC sources (opens the container but read() returns no frame), which
    # silently aborted the whole pipeline at the first frame grab.
    output.parent.mkdir(parents=True, exist_ok=True)
    target = max(0.0, target_time)
    last_error: Exception | None = None
    try:
        _extract_frame_image_once(source, output, target, scale_width)
    except Exception as exc:
        last_error = exc
    if output.exists() and output.stat().st_size > 0:
        return
    try:
        fallback_target = _safe_frame_time(source, target)
    except Exception:
        fallback_target = target
    if fallback_target < target - 0.001:
        output.unlink(missing_ok=True)
        try:
            _extract_frame_image_once(source, output, fallback_target, scale_width)
        except Exception as exc:
            last_error = exc
    if not output.exists() or output.stat().st_size == 0:
        raise RuntimeError(f"Unable to extract frame at {target_time:.2f}s from {source}") from last_error


def bbox_to_pixels(bbox: dict[str, float], width: int, height: int) -> tuple[int, int, int, int]:
    x = int(round(float(bbox["x"]) * width))
    y = int(round(float(bbox["y"]) * height))
    w = int(round(float(bbox["w"]) * width))
    h = int(round(float(bbox["h"]) * height))
    x = max(0, min(width - 1, x))
    y = max(0, min(height - 1, y))
    w = max(1, min(width - x, w))
    h = max(1, min(height - y, h))
    return x, y, w, h


def circle_to_pixels(region: dict[str, float], width: int, height: int) -> tuple[int, int, int]:
    cx = int(round(float(region["cx"]) * width))
    cy = int(round(float(region["cy"]) * height))
    radius = int(round(float(region["r"]) * min(width, height)))
    cx = max(0, min(width - 1, cx))
    cy = max(0, min(height - 1, cy))
    radius = max(1, radius)
    return cx, cy, radius


def mux_audio(source_video: Path, silent_video: Path, output_video: Path) -> None:
    run_process(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(silent_video),
            "-i",
            str(source_video),
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-shortest",
            str(output_video),
        ]
    )


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def interpolate_bbox(a: dict[str, float], b: dict[str, float], ratio: float) -> dict[str, float]:
    return clamp_bbox(
        {
            "x": lerp(float(a["x"]), float(b["x"]), ratio),
            "y": lerp(float(a["y"]), float(b["y"]), ratio),
            "w": lerp(float(a["w"]), float(b["w"]), ratio),
            "h": lerp(float(a["h"]), float(b["h"]), ratio),
        }
    ) or {"x": 0.0, "y": 0.0, "w": 0.0, "h": 0.0}


def interpolate_circle(a: dict[str, float], b: dict[str, float], ratio: float) -> dict[str, float]:
    return clamp_circle(
        {
            "cx": lerp(float(a["cx"]), float(b["cx"]), ratio),
            "cy": lerp(float(a["cy"]), float(b["cy"]), ratio),
            "r": lerp(float(a["r"]), float(b["r"]), ratio),
        }
    ) or {"cx": 0.5, "cy": 0.5, "r": 0.01}


def rect_area(bbox: dict[str, float]) -> float:
    return max(0.0, float(bbox["w"])) * max(0.0, float(bbox["h"]))


def rect_iou(a: dict[str, float], b: dict[str, float]) -> float:
    ax1 = float(a["x"])
    ay1 = float(a["y"])
    ax2 = ax1 + float(a["w"])
    ay2 = ay1 + float(a["h"])
    bx1 = float(b["x"])
    by1 = float(b["y"])
    bx2 = bx1 + float(b["w"])
    by2 = by1 + float(b["h"])
    ix1 = max(ax1, bx1)
    iy1 = max(ay1, by1)
    ix2 = min(ax2, bx2)
    iy2 = min(ay2, by2)
    iw = max(0.0, ix2 - ix1)
    ih = max(0.0, iy2 - iy1)
    inter = iw * ih
    union = rect_area(a) + rect_area(b) - inter
    if union <= 0.0:
        return 0.0
    return inter / union


def should_interpolate_bbox(a: dict[str, float], b: dict[str, float]) -> bool:
    area_a = rect_area(a)
    area_b = rect_area(b)
    if area_a <= 0.0 or area_b <= 0.0:
        return False
    area_ratio = min(area_a, area_b) / max(area_a, area_b)
    iou = rect_iou(a, b)
    center_ax = float(a["x"]) + float(a["w"]) / 2.0
    center_ay = float(a["y"]) + float(a["h"]) / 2.0
    center_bx = float(b["x"]) + float(b["w"]) / 2.0
    center_by = float(b["y"]) + float(b["h"]) / 2.0
    center_shift = max(abs(center_ax - center_bx), abs(center_ay - center_by))
    return area_ratio >= 0.72 and iou >= 0.52 and center_shift <= 0.08


def should_interpolate_circle(a: dict[str, float], b: dict[str, float]) -> bool:
    ra = float(a["r"])
    rb = float(b["r"])
    if ra <= 0.0 or rb <= 0.0:
        return False
    radius_ratio = min(ra, rb) / max(ra, rb)
    center_shift = max(abs(float(a["cx"]) - float(b["cx"])), abs(float(a["cy"]) - float(b["cy"])))
    return radius_ratio >= 0.72 and center_shift <= 0.08


def should_interpolate_regions(a: list[dict[str, object]], b: list[dict[str, object]]) -> bool:
    if len(a) != len(b) or not a:
        return False
    for left, right in zip(a, b):
        left_shape = str(left.get("shape"))
        right_shape = str(right.get("shape"))
        if left_shape != right_shape:
            return False
        if left_shape == "rect" and not should_interpolate_bbox(left, right):
            return False
        if left_shape == "circle" and not should_interpolate_circle(left, right):
            return False
    return True


def interpolate_regions(a: list[dict[str, object]], b: list[dict[str, object]], ratio: float) -> list[dict[str, object]]:
    output: list[dict[str, object]] = []
    for left, right in zip(a, b):
        shape = str(left.get("shape"))
        if shape == "circle":
            output.append({"shape": "circle", **interpolate_circle(left, right, ratio)})
        else:
            output.append({"shape": "rect", **interpolate_bbox(left, right, ratio)})
    return output


def resolve_action_at(rows: list[dict[str, object]], t: float) -> tuple[str, list[dict[str, object]]]:
    if not rows:
        return "full_green", []
    if len(rows) == 1:
        row = rows[0]
        return str(row["action"]), list(row.get("regions_norm") or [])
    if t <= float(rows[0]["time_sec"]):
        row = rows[0]
        return str(row["action"]), list(row.get("regions_norm") or [])
    if t >= float(rows[-1]["time_sec"]):
        row = rows[-1]
        return str(row["action"]), list(row.get("regions_norm") or [])

    for idx in range(len(rows) - 1):
        left = rows[idx]
        right = rows[idx + 1]
        t0 = float(left["time_sec"])
        t1 = float(right["time_sec"])
        if not (t0 <= t <= t1):
            continue
        left_action = str(left["action"])
        right_action = str(right["action"])
        left_regions = list(left.get("regions_norm") or [])
        right_regions = list(right.get("regions_norm") or [])

        if left_action == "keep_regions" and right_action == "keep_regions" and left_regions and right_regions:
            if not should_interpolate_regions(left_regions, right_regions):
                # A same-action geometry change is still a keyframe boundary.
                # If the shapes cannot be safely interpolated, keep the left
                # geometry for the whole interval and switch only on the right
                # keyframe (allowing the serialized-frame rounding tolerance).
                return (
                    ("keep_regions", left_regions)
                    if t + FRAME_PLAN_TIME_ROUNDING_EPSILON_SEC < t1
                    else ("keep_regions", right_regions)
                )
            ratio = 0.0 if t1 == t0 else (t - t0) / (t1 - t0)
            return "keep_regions", interpolate_regions(left_regions, right_regions, ratio)

        if left_action == right_action:
            return left_action, left_regions if left_action == "keep_regions" else []
        # Treat action changes as hard boundaries at the next keyframe time, not at the midpoint.
        # Midpoint switching can delete real material early when a keep segment ends shortly before
        # a full_green boundary, which is exactly what happened around 17.4s in DWrA7E_DLcB.
        return (
            (left_action, left_regions if left_action == "keep_regions" else [])
            if t + FRAME_PLAN_TIME_ROUNDING_EPSILON_SEC < t1
            else (
                right_action,
                right_regions if right_action == "keep_regions" else [],
            )
        )

    row = rows[-1]
    return str(row["action"]), list(row.get("regions_norm") or [])


def draw_regions_on_frame(frame: np.ndarray, regions: list[dict[str, object]], color: tuple[int, int, int], thickness: int) -> None:
    height, width = frame.shape[:2]
    for region in regions:
        if region.get("shape") == "circle":
            cx, cy, radius = circle_to_pixels(region, width, height)
            cv2.circle(frame, (cx, cy), radius, color, thickness)
        else:
            x, y, w, h = bbox_to_pixels(region, width, height)
            cv2.rectangle(frame, (x, y), (x + w, y + h), color, thickness)


def render_overlay_frame(original: Path, output: Path, target_time: float, row: dict[str, object], scale_width: int = 720) -> None:
    cap = cv2.VideoCapture(str(original))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open video: {original}")
    cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, target_time) * 1000.0)
    ok, frame = cap.read()
    cap.release()
    if not ok or frame is None:
        raise RuntimeError(f"Unable to extract frame at {target_time:.2f}s from {original}")
    if scale_width > 0 and frame.shape[1] > scale_width:
        scale = scale_width / float(frame.shape[1])
        target_height = max(2, int(round(frame.shape[0] * scale)))
        frame = cv2.resize(frame, (scale_width, target_height), interpolation=cv2.INTER_AREA)
    draw_regions_on_frame(frame, list(row.get("regions_norm") or []), (0, 255, 255), 4)
    label = f"target={target_time:05.2f}s action={row.get('action', 'full_green')}"
    cv2.rectangle(frame, (0, 0), (frame.shape[1], 40), (12, 12, 12), -1)
    cv2.putText(frame, label, (10, 27), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 255, 255), 2, cv2.LINE_AA)
    output.parent.mkdir(parents=True, exist_ok=True)
    if not cv2.imwrite(str(output), frame):
        raise RuntimeError(f"Unable to write overlay frame: {output}")


def render_overlay_clip(
    original: Path,
    output: Path,
    start: float,
    end: float,
    row: dict[str, object],
) -> None:
    cap = cv2.VideoCapture(str(original))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open video: {original}")
    cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000.0)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    target_width = 360
    scale = target_width / float(width or 1)
    out_width = target_width
    out_height = max(2, int(round(height * scale)))
    output.parent.mkdir(parents=True, exist_ok=True)
    writer = cv2.VideoWriter(str(output), cv2.VideoWriter_fourcc(*"mp4v"), fps, (out_width, out_height))
    if not writer.isOpened():
        raise RuntimeError("Unable to open overlay writer")

    frame_count = max(1, int(round((end - start) * fps)))
    action = str(row.get("action") or "full_green")
    regions = row.get("regions_norm") or []
    target_time = float(row["time_sec"])
    for _ in range(frame_count):
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        canvas = cv2.resize(frame, (out_width, out_height), interpolation=cv2.INTER_AREA)
        if action == "keep_regions":
            draw_regions_on_frame(canvas, regions, (0, 255, 255), 3)
        label = f"target={target_time:05.2f}s action={action}"
        cv2.rectangle(canvas, (0, 0), (out_width, 36), (12, 12, 12), -1)
        cv2.putText(canvas, label, (10, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (255, 255, 255), 2, cv2.LINE_AA)
        writer.write(canvas)
    writer.release()
    cap.release()


PROVEN_OUTER_TEMPLATE_EVIDENCE_TYPES = frozenset(
    {
        "recurring_track",
        "negative_profile_overlap",
        "registered_template_asset",
        "cross_frame_independent_motion",
    }
)


def normalize_layer_membership(value: object) -> str | None:
    membership = str(value or "").strip().lower().replace("-", "_")
    aliases = {
        "outer_recurring_template": "outer_template",
        "recurring_template": "outer_template",
        "template": "outer_template",
        "source": "source_intrinsic",
        "intrinsic": "source_intrinsic",
    }
    membership = aliases.get(membership, membership)
    return membership if membership in {"source_intrinsic", "outer_template", "uncertain"} else None


def normalize_template_provenance(payload: dict[str, object]) -> tuple[str | None, dict[str, object] | None]:
    membership = normalize_layer_membership(
        payload.get("layer_membership") or payload.get("corrected_layer_membership")
    )
    raw = payload.get("template_provenance") or payload.get("corrected_template_provenance")
    if not isinstance(raw, dict):
        return membership, None
    evidence_type = str(raw.get("evidence_type") or "").strip().lower().replace("-", "_")
    evidence = str(
        raw.get("evidence")
        or raw.get("detail")
        or raw.get("track_id")
        or raw.get("asset_id")
        or ""
    ).strip()
    return membership, {
        # Deliberately require the JSON boolean true; strings such as "true"
        # are not sufficient to authorize destructive full-frame removal.
        "proven": raw.get("proven") is True,
        "evidence_type": evidence_type,
        "evidence": evidence,
    }


def has_proven_outer_template_provenance(row: dict[str, object]) -> bool:
    if normalize_layer_membership(row.get("layer_membership")) != "outer_template":
        return False
    provenance = row.get("template_provenance")
    if not isinstance(provenance, dict) or provenance.get("proven") is not True:
        return False
    evidence_type = str(provenance.get("evidence_type") or "").strip().lower().replace("-", "_")
    evidence = str(provenance.get("evidence") or "").strip()
    return evidence_type in PROVEN_OUTER_TEMPLATE_EVIDENCE_TYPES and bool(evidence)


def normalize_plan_row(
    target_time: float,
    payload: dict[str, object],
    width: int,
    height: int,
    *,
    subtitle_tracks: list[dict[str, object]] | None = None,
    character_tracks: list[dict[str, object]] | None = None,
) -> dict[str, object]:
    action = str(payload.get("action") or payload.get("corrected_action") or "full_green").strip().lower()
    if action == "keep_bbox":
        action = "keep_regions"
    if action not in {"keep_regions", "full_green"}:
        action = "full_green"
    reason = str(payload.get("reason") or payload.get("notes") or "")
    layer_membership, template_provenance = normalize_template_provenance(payload)
    negative_profile_events: list[dict[str, object]] = []
    regions = regions_from_payload(
        payload,
        width,
        height,
        target_time=target_time,
        subtitle_tracks=subtitle_tracks,
        character_tracks=character_tracks,
        negative_profile_events=negative_profile_events,
    )
    if regions and text_mentions_nonmaterial_circle(reason):
        regions = [region for region in regions if region.get("shape") != "circle"]
    if action == "full_green":
        negative_profile_events.clear()
        regions = []
    elif not regions:
        action = "full_green"
    normalized = {
        "time_sec": round(float(target_time), 3),
        "action": action,
        "confidence": normalize_score(payload.get("confidence", payload.get("score", 0.0))),
        "regions_norm": regions,
        "bbox_norm": clamp_bbox(
            {
                "x": min(
                    (
                        float(region["cx"]) - float(region["r"])
                        if region.get("shape") == "circle"
                        else float(region["x"])
                    )
                    for region in regions
                ),
                "y": min(
                    (
                        float(region["cy"]) - float(region["r"])
                        if region.get("shape") == "circle"
                        else float(region["y"])
                    )
                    for region in regions
                ),
                "w": max(
                    (
                        float(region["cx"]) + float(region["r"])
                        if region.get("shape") == "circle"
                        else float(region["x"]) + float(region["w"])
                    )
                    for region in regions
                )
                - min(
                    (
                        float(region["cx"]) - float(region["r"])
                        if region.get("shape") == "circle"
                        else float(region["x"])
                    )
                    for region in regions
                ),
                "h": max(
                    (
                        float(region["cy"]) + float(region["r"])
                        if region.get("shape") == "circle"
                        else float(region["y"]) + float(region["h"])
                    )
                    for region in regions
                )
                - min(
                    (
                        float(region["cy"]) - float(region["r"])
                        if region.get("shape") == "circle"
                        else float(region["y"])
                    )
                    for region in regions
                ),
            }
        )
        if regions
        else None,
        "notes": reason,
    }
    if negative_profile_events:
        normalized["_negative_profile_prune_events"] = negative_profile_events
    if layer_membership:
        normalized["layer_membership"] = layer_membership
    if template_provenance:
        normalized["template_provenance"] = template_provenance
    return normalized


def frame_has_strong_ui_signal(frame_path: Path, region: dict[str, object] | None = None) -> bool:
    frame = cv2.imread(str(frame_path))
    if frame is None or frame.size == 0:
        return True
    if region and region.get("shape") == "rect":
        height, width = frame.shape[:2]
        x = max(0, min(width - 1, int(round(float(region.get("x", 0.0)) * width))))
        y = max(0, min(height - 1, int(round(float(region.get("y", 0.0)) * height))))
        w = max(1, int(round(float(region.get("w", 0.0)) * width)))
        h = max(1, int(round(float(region.get("h", 0.0)) * height)))
        x1 = min(width, x + w)
        y1 = min(height, y + h)
        crop = frame[y:y1, x:x1]
    else:
        crop = frame
    if crop.size == 0:
        return True
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    dark = float((gray < 40).mean())
    bright = float((gray > 215).mean())
    if dark >= 0.55 or bright >= 0.45:
        return True
    edges = cv2.Canny(gray, 60, 160)
    line_threshold = max(30, crop.shape[1] // 8)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=35, minLineLength=line_threshold, maxLineGap=12)
    return lines is not None and len(lines) >= 4


def apply_near_fullframe_guardrail(row: dict[str, object], target_frame: Path) -> dict[str, object]:
    normalized = dict(row)
    if str(normalized.get("action") or "") != "keep_regions":
        return normalized
    regions = list(normalized.get("regions_norm") or [])
    if len(regions) != 1 or str(regions[0].get("shape") or "") != "rect":
        return normalized
    region = regions[0]
    width = float(region.get("w", 0.0))
    height = float(region.get("h", 0.0))
    near_fullframe = width >= 0.9 and height >= 0.82
    if not near_fullframe:
        return normalized
    # A provider's structured provenance is useful audit context, but it is
    # still self-reported by the same model that proposed the crop. Never let
    # this geometric heuristic erase an almost-full source frame on its own;
    # the independent dense/final QA (and source-bound negative profile) owns
    # the destructive decision.
    prior = str(normalized.get("notes") or "").strip()
    marker = (
        "near-fullframe-outer-template-candidate-awaiting-qa"
        if has_proven_outer_template_provenance(normalized)
        else "near-fullframe-source-candidate-awaiting-qa"
    )
    normalized["notes"] = f"{prior} {marker}".strip()
    return normalized


def build_plan_prompt(
    target_time: float,
    clip_start: float,
    clip_end: float,
    *,
    final_authority: bool = False,
    plan_intent: str = "extract_material",
) -> list[dict[str, object]]:
    must_cut_policy = must_cut_policy_block()
    preserve_policy = preserve_policy_block()
    if plan_intent == "preserve_foreground":
        authority_text = (
            "This is the FINAL executable geometry for a foreground-preservation background swap. "
            if final_authority
            else "This is a candidate foreground-preservation proposal for a background swap. "
        )
        prompt = (
            "You are the foreground-preservation director for a vertical short-video background swap task. "
            "Video 1 is a short ORIGINAL source clip and provides temporal context around one target frame. "
            "Image 2 is the exact target frame and should control the exact geometry. "
            f"The target absolute time in the full video is {target_time:.2f}s. "
            f"The clip covers {clip_start:.2f}s to {clip_end:.2f}s of the full video. "
            f"{authority_text}"
            "Goal: preserve EVERYTHING that should remain visible after swapping the gameplay/scenery background. "
            "Treat screenshot cards, app windows, webpage panels, thumbnails, logos, CTA labels, arrows, captions, subtitles, cartoon characters, human cutouts, face bubbles, icons, stickers, and decorative foreground overlays as material that must stay. "
            "The only thing to remove is the moving scenery/gameplay/background layer behind these foreground elements. "
            "Preserve all foreground text and subtitle chips in this task. Preserve cartoon characters in this task. "
            "If multiple foreground elements are separated by visible background gaps, use MULTIPLE regions instead of one loose union box. "
            "Do NOT use a large rectangle if it would include obvious empty background between foreground elements. "
            "If a foreground element is circularly masked, a circle region is allowed; otherwise use rect regions. "
            "Trust the exact target frame geometry more than neighboring moments in the clip. "
            "All coordinates must be normalized 0..1 relative to the FULL ORIGINAL frame. Never return pixel coordinates. "
            "If the frame truly contains only gameplay/scenery with no foreground overlays to preserve, use full_green. "
            "Return strict JSON only with this schema: "
            '{"time_sec":0.0,"action":"keep_regions|full_green","confidence":100,"regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}],"reason":"short"}. '
            "When action is full_green, regions_norm must be an empty array."
        )
        return [{"type": "text", "text": prompt}]
    authority_text = (
        "This is the FINAL executable geometry for this target time. There is no downstream review model. "
        if final_authority
        else "This is a candidate local geometry proposal, not the final authority. A review director will verify it. "
    )
    prompt = (
        "You are Director 1, the first-pass planner for a vertical short-video template. "
        "Video 1 is a short ORIGINAL source clip and provides temporal context around one target frame. "
        "Image 2 is the exact target frame and should control the exact geometry. "
        f"The target absolute time in the full video is {target_time:.2f}s. "
        f"The clip covers {clip_start:.2f}s to {clip_end:.2f}s of the full video. "
        f"{authority_text}"
        "We only want to preserve the true case-study material content from the template. "
        f"{must_cut_policy} "
        f"{preserve_policy} "
        "First decide layer membership from temporal and structural evidence, not visual category. Gameplay, captions, names, people, and characters may be the source subject. "
        "Set layer_membership to outer_template only when independent evidence proves a recurring decorative layer outside the source—for example a trusted recurring track, a registered template asset, or motion independent of the source across frames. Record that evidence in template_provenance. "
        "If membership is uncertain, preserve the candidate, use layer_membership uncertain, and lower confidence so QA can inspect it; ambiguity alone is never a reason to erase it. "
        "If the source panel is a centered square/card/window, return one tight rect around that panel only. "
        "Exclude visible margins, characters, or subtitle chips only when they are independently proven to be an outer template layer. "
        "A region spanning almost the full frame width is usually wrong unless the source panel truly touches both side edges. "
        "The material is often in the upper part, but check the FULL frame including edges and corners; it may change size, may be split-screen, a grid, a multi-panel collage, a phone/app UI, or another source-content panel, and may disappear. "
        "Content panels can be ANY size and appear ANYWHERE in the frame: small logo cards, app icons, brand badges, stickers showing source content, and floating side panels are source material too. "
        "Box EACH separate content panel as its own region; multiple regions per frame are expected. Do not merge separate panels into one box, and do not skip a panel because it is small or peripheral. "
        "The material may contain internal UI, screenshots, cards, and text; keep all of that if it belongs to the material itself. "
        "A text or caption band inside the depicted source panel is source material by default. Crop it only when temporal/spatial evidence proves it is a recurring template subtitle layer or source-creator promotion outside the depicted content. "
        "A circular region is allowed ONLY when the real source material itself is circularly masked. "
        "Do NOT count recurring template reaction windows, facecam bubbles, speaker bubbles, or floating talking-head overlays outside the depicted content as material. A person or face naturally inside a documentary, interview, news, product-demo, or app/video panel is source material. "
        "Never crop to just one subpanel inside the real material window. Keep the whole real material content. "
        "For the exact target time, trust the still image geometry more than neighboring moments in the clip. "
        "If there are separated panels with visible gaps between them, use MULTIPLE rect regions instead of one loose union box. "
        "If a 2x2 or 3x3 grid has template background video visible in the gaps, you must split it into multiple rect regions so the gaps stay green. "
        "If the source material itself is circularly masked, use a circle region; otherwise use rect regions. "
        "Order regions top-to-bottom, then left-to-right. "
        "Do NOT lazily reuse a default box. The regions must match the exact target frame geometry. "
        "All coordinates must be normalized 0..1 relative to the FULL ORIGINAL frame. Never return pixel coordinates. "
        "A near-full-frame source subject is valid and must remain. Convert a near-full-frame candidate to full_green only with explicit proven outer-template provenance; generic words such as gameplay, background, or full frame are not proof. "
        "If source material is definitely absent, use full_green. If it is merely ambiguous, preserve it with lower confidence for QA. "
        "Return strict JSON only with this schema: "
        '{"time_sec":0.0,"action":"keep_regions|full_green","confidence":100,"layer_membership":"source_intrinsic|outer_template|uncertain","template_provenance":{"proven":false,"evidence_type":"none|recurring_track|negative_profile_overlap|registered_template_asset|cross_frame_independent_motion","evidence":"short or empty"},"regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}],"reason":"short"}. '
        "When action is full_green, regions_norm must be an empty array."
    )
    return [{"type": "text", "text": prompt}]


def build_image_only_plan_prompt(
    target_time: float,
    clip_start: float,
    clip_end: float,
    *,
    final_authority: bool = False,
    plan_intent: str = "extract_material",
) -> list[dict[str, object]]:
    must_cut_policy = must_cut_policy_block()
    preserve_policy = preserve_policy_block()
    if plan_intent == "preserve_foreground":
        authority_text = (
            "This is the FINAL executable geometry for a foreground-preservation background swap. "
            if final_authority
            else "This is a candidate foreground-preservation proposal for a background swap. "
        )
        prompt = (
            "You are the foreground-preservation director for a vertical short-video background swap task. "
            "Image 1 is an earlier context frame near the target time. "
            "Image 2 is the exact target frame and should control the exact geometry. "
            "Image 3 is a later context frame near the target time. "
            f"The target absolute time in the full video is {target_time:.2f}s. "
            f"The context window covers about {clip_start:.2f}s to {clip_end:.2f}s of the full video. "
            f"{authority_text}"
            "Goal: preserve EVERYTHING that should remain visible after swapping the gameplay/scenery background. "
            "Treat screenshot cards, app windows, webpage panels, thumbnails, logos, CTA labels, arrows, captions, subtitles, cartoon characters, human cutouts, face bubbles, icons, stickers, and decorative foreground overlays as material that must stay. "
            "The only thing to remove is the moving scenery/gameplay/background layer behind these foreground elements. "
            "Preserve all foreground text and subtitle chips in this task. Preserve cartoon characters in this task. "
            "If multiple foreground elements are separated by visible background gaps, use MULTIPLE regions instead of one loose union box. "
            "Do NOT use a large rectangle if it would include obvious empty background between foreground elements. "
            "If a foreground element is circularly masked, a circle region is allowed; otherwise use rect regions. "
            "Trust the exact target frame geometry more than nearby context frames. "
            "All coordinates must be normalized 0..1 relative to the FULL ORIGINAL frame. Never return pixel coordinates. "
            "If the frame truly contains only gameplay/scenery with no foreground overlays to preserve, use full_green. "
            "Return strict JSON only with this schema: "
            '{"time_sec":0.0,"action":"keep_regions|full_green","confidence":100,"regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}],"reason":"short"}. '
            "When action is full_green, regions_norm must be an empty array."
        )
        return [{"type": "text", "text": prompt}]

    authority_text = (
        "This is the FINAL executable geometry for this target time. There is no downstream review model. "
        if final_authority
        else "This is a candidate local geometry proposal, not the final authority. A review director will verify it. "
    )
    prompt = (
        "You are Director 1, the first-pass planner for a vertical short-video template. "
        "Image 1 is an earlier context frame near the target time. "
        "Image 2 is the exact target frame and should control the exact geometry. "
        "Image 3 is a later context frame near the target time. "
        f"The target absolute time in the full video is {target_time:.2f}s. "
        f"The context window covers about {clip_start:.2f}s to {clip_end:.2f}s of the full video. "
        f"{authority_text}"
        "We only want to preserve the true case-study material content from the template. "
        f"{must_cut_policy} "
        f"{preserve_policy} "
        "First decide layer membership from the three-frame temporal evidence, not from visual category. Gameplay, captions, names, people, and characters may be source-intrinsic. "
        "Set layer_membership to outer_template only when independent cross-frame or registered-template evidence proves a recurring decorative layer outside the source, and record that evidence in template_provenance. If uncertain, preserve the candidate with lower confidence for QA. "
        "The material is often in the upper part, but check the FULL frame including edges and corners; it may change size, may be split-screen, a grid, a multi-panel collage, a phone/app UI, or another source-content panel, and may disappear. "
        "Content panels can be ANY size and appear ANYWHERE in the frame: small logo cards, app icons, brand badges, stickers showing source content, and floating side panels are source material too. "
        "Box EACH separate content panel as its own region; multiple regions per frame are expected. Do not merge separate panels into one box, and do not skip a panel because it is small or peripheral. "
        "The material may contain internal UI, screenshots, cards, and text; keep all of that if it belongs to the material itself. "
        "A text or caption band inside the depicted source panel is source material by default. Crop it only when temporal/spatial evidence proves it is a recurring template subtitle layer or source-creator promotion outside the depicted content. "
        "A circular region is allowed ONLY when the real source material itself is circularly masked. "
        "Do NOT count recurring template reaction windows, facecam bubbles, speaker bubbles, or floating talking-head overlays outside the depicted content as material. A person or face naturally inside a documentary, interview, news, product-demo, or app/video panel is source material. "
        "Never crop to just one subpanel inside the real material window. Keep the whole real material content. "
        "Trust the exact target frame geometry more than nearby context frames. "
        "If there are separated panels with visible gaps between them, use MULTIPLE rect regions instead of one loose union box. "
        "If a 2x2 or 3x3 grid has template background video visible in the gaps, you must split it into multiple rect regions so the gaps stay green. "
        "If the source material itself is circularly masked, use a circle region; otherwise use rect regions. "
        "Order regions top-to-bottom, then left-to-right. "
        "Do NOT lazily reuse a default box. The regions must match the exact target frame geometry. "
        "All coordinates must be normalized 0..1 relative to the FULL ORIGINAL frame. Never return pixel coordinates. "
        "A near-full-frame source subject is valid. Generic words such as gameplay, background, or full frame are not proof of an outer layer. Use full_green only when source material is definitely absent; if it is merely ambiguous, preserve it with lower confidence for QA. "
        "Return strict JSON only with this schema: "
        '{"time_sec":0.0,"action":"keep_regions|full_green","confidence":100,"layer_membership":"source_intrinsic|outer_template|uncertain","template_provenance":{"proven":false,"evidence_type":"none|recurring_track|negative_profile_overlap|registered_template_asset|cross_frame_independent_motion","evidence":"short or empty"},"regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}],"reason":"short"}. '
        "When action is full_green, regions_norm must be an empty array."
    )
    return [{"type": "text", "text": prompt}]


def request_plan_for_time_image_fallback(
    original_clip: Path,
    target_frame: Path,
    target_time: float,
    clip_start: float,
    clip_end: float,
    width: int,
    height: int,
    api_base: str,
    api_key: str,
    raw_path: Path,
    *,
    timeout_sec: int = 30,
    final_authority: bool = False,
    plan_intent: str = "extract_material",
    temperature: float | None = None,
    extra_text_blocks: list[str] | None = None,
    subtitle_tracks: list[dict[str, object]] | None = None,
    character_tracks: list[dict[str, object]] | None = None,
) -> dict[str, object]:
    clip_duration, _width, _height, _fps = video_duration(original_clip)
    safe_end = max(0.0, clip_duration - 0.04)
    before_time = min(safe_end, max(0.0, clip_duration * 0.25))
    after_time = max(0.0, min(safe_end, clip_duration * 0.75))
    if after_time < before_time:
        after_time = before_time

    context_dir = original_clip.parent
    before_frame = context_dir / "context_before.jpg"
    after_frame = context_dir / "context_after.jpg"
    extract_frame_image(original_clip, before_frame, before_time)
    extract_frame_image(original_clip, after_frame, after_time)

    content = build_image_only_plan_prompt(
        target_time,
        clip_start,
        clip_end,
        final_authority=final_authority,
        plan_intent=plan_intent,
    )
    for block in extra_text_blocks or []:
        text = str(block or "").strip()
        if text:
            content.append({"type": "text", "text": text})
    content.append({"type": "text", "text": "Reference 1: earlier context frame near the target time."})
    content.append(frame_content(before_frame))
    content.append({"type": "text", "text": "Reference 2: exact target frame."})
    content.append(frame_content(target_frame))
    content.append({"type": "text", "text": "Reference 3: later context frame near the target time."})
    content.append(frame_content(after_frame))

    raw_text = chat_completion(
        content,
        api_base,
        api_key,
        list(IMAGE_ONLY_FALLBACK_MODELS),
        timeout_sec=min(timeout_sec, 30),
        max_attempts=2,
        temperature=temperature,
        stage="planner_image_fallback",
    )
    raw_path.write_text(raw_text, encoding="utf-8")
    normalized = normalize_plan_row(
        target_time,
        extract_json(raw_text),
        width,
        height,
        subtitle_tracks=subtitle_tracks,
        character_tracks=character_tracks,
    )
    normalized = apply_near_fullframe_guardrail(normalized, target_frame)
    normalized["notes"] = f"{normalized.get('notes', '')} image-only-fallback".strip()
    return normalized


def build_audit_prompt(target_time: float) -> list[dict[str, object]]:
    must_cut_policy = must_cut_policy_block()
    preserve_policy = preserve_policy_block()
    prompt = (
        "You are Director 2, the review model for a material-window extraction task. "
        "Video 1 is the original context clip. Image 2 is the exact original target frame. Video 3 is the same clip with the CURRENT draft regions drawn. Image 4 is the exact target frame with the CURRENT draft regions drawn. "
        f"The target absolute time is {target_time:.2f}s. "
        "Review whether the current draft action and regions are correct for the target time only. "
        f"{must_cut_policy} "
        f"{preserve_policy} "
        "Hard rules: prefer preserving the whole real material over a crop that cuts real content; "
        "for the target-time decision, trust the exact still images more than neighboring moments in the clips; "
        "visual category is not layer membership: gameplay, captions, names, people, and characters can be intrinsic source content; "
        "change a near-full-frame draft to full_green only when explicit temporal or structural evidence proves it is an outer recurring template layer; generic words such as gameplay, background, or full frame are not proof; "
        "if template background video is visible between panels, split the material into multiple rect regions instead of one enclosing rect; "
        "use multiple regions when panels are separated; "
        "a circle region is valid only when the source material itself is circularly masked; recurring template reaction windows, facecam bubbles, and speaker bubbles outside the depicted source content must not be kept, while people naturally inside the depicted footage must stay; "
        "never crop to a subpanel; never include surrounding template background video outside the real material window; "
        "do not complain about internal UI/text that belongs inside the real material window. "
        "Text or caption bands inside the depicted source panel must stay unless they are proven recurring template subtitles or source-creator promotion outside the depicted content. "
        "All coordinates must be normalized 0..1 relative to the FULL ORIGINAL frame. Never return pixel coordinates. "
        "Return strict JSON only with this schema: "
        '{"time_sec":0.0,"needs_change":false,"corrected_action":"keep_regions|full_green","corrected_layer_membership":"source_intrinsic|outer_template|uncertain|null","corrected_template_provenance":{"proven":false,"evidence_type":"none|recurring_track|negative_profile_overlap|registered_template_asset|cross_frame_independent_motion","evidence":"short or empty"},"corrected_regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}],"score":100,"reason":"short"}. '
        "When needs_change is false, corrected_action must be null and corrected_regions_norm must be an empty array."
    )
    return [{"type": "text", "text": prompt}]


def build_qa_prompt(target_time: float) -> list[dict[str, object]]:
    must_cut_policy = must_cut_policy_block()
    preserve_policy = preserve_policy_block()
    prompt = (
        "You are Director 2, the final QA model for a material-window extraction task. "
        "Video 1 is the original context clip. Image 2 is the exact original target frame. Video 3 is the overlay clip showing the current regions at the target time. Image 4 is the exact overlay target frame. "
        "Video 5 is the processed output clip. Image 6 is the exact processed target frame. "
        f"Score only the target absolute time {target_time:.2f}s. "
        "The processed output is correct only if it keeps the whole true material window and nothing else. "
        f"{must_cut_policy} "
        f"{preserve_policy} "
        "For the target-time decision, trust the exact still images more than neighboring moments in the clips. "
        "If template background video is visible between panels, the repair must split the material into multiple rect regions instead of one enclosing rect. "
        "Use multiple regions when panels are separated. A circle region is valid only when the source material itself is circularly masked. "
        "Recurring template reaction windows, facecam bubbles, and speaker bubbles outside the depicted source content must not appear in repair regions; people naturally inside the depicted footage are source material. "
        "High severity if an independently proven outer-template background layer leaks into the kept region. Do not call source-intrinsic gameplay, labels, people, or characters a leak based only on category. "
        "High severity if the material window is missing or cropped. "
        "Do not complain about internal UI/text that belongs inside the material window. "
        "Text or caption bands inside the depicted source panel must stay unless they are proven recurring template subtitles or source-creator promotion outside the depicted content. "
        "Return score as an integer from 0 to 100, where 100 is perfect. "
        "All coordinates must be normalized 0..1 relative to the FULL ORIGINAL frame. Never return pixel coordinates. "
        "Return strict JSON only with this schema: "
        '{"time_sec":0.0,"score":100,"pass":true,"issues":["short"],"repair":{"needed":true,"action":"keep_regions|full_green|none","regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}],"reason":"short"}}. '
        "If no repair is needed, set repair.action to none and repair.regions_norm to an empty array."
    )
    return [{"type": "text", "text": prompt}]


def request_plan_for_time(
    original_clip: Path,
    target_frame: Path,
    target_time: float,
    clip_start: float,
    clip_end: float,
    width: int,
    height: int,
    api_base: str,
    api_key: str,
    models: list[str],
    raw_path: Path,
    *,
    timeout_sec: int = 60,
    max_attempts: int = 5,
    final_authority: bool = False,
    plan_intent: str = "extract_material",
    temperature: float | None = None,
    extra_text_blocks: list[str] | None = None,
    subtitle_tracks: list[dict[str, object]] | None = None,
    character_tracks: list[dict[str, object]] | None = None,
) -> dict[str, object]:
    cached = load_cached_json(raw_path, stage="planner")
    if cached is not None:
        return apply_near_fullframe_guardrail(
            normalize_plan_row(
                target_time,
                cached,
                width,
                height,
                subtitle_tracks=subtitle_tracks,
                character_tracks=character_tracks,
            ),
            target_frame,
        )
    content = build_plan_prompt(
        target_time,
        clip_start,
        clip_end,
        final_authority=final_authority,
        plan_intent=plan_intent,
    )
    for block in extra_text_blocks or []:
        text = str(block or "").strip()
        if text:
            content.append({"type": "text", "text": text})
    content.append({"type": "text", "text": "Reference 1: original context clip."})
    content.append(video_content(original_clip, api_base=api_base))
    content.append({"type": "text", "text": "Reference 2: exact original target frame."})
    content.append(frame_content(target_frame))
    try:
        raw_text = chat_completion(
            content,
            api_base,
            api_key,
            models,
            timeout_sec=timeout_sec,
            max_attempts=max_attempts,
            temperature=temperature,
            stage="planner",
        )
        raw_path.write_text(raw_text, encoding="utf-8")
        return apply_near_fullframe_guardrail(
            normalize_plan_row(
                target_time,
                extract_json(raw_text),
                width,
                height,
                subtitle_tracks=subtitle_tracks,
                character_tracks=character_tracks,
            ),
            target_frame,
        )
    except LlmRequestBudgetExceeded:
        raise
    except Exception as primary_exc:
        try:
            return request_plan_for_time_image_fallback(
                original_clip,
                target_frame,
                target_time,
                clip_start,
                clip_end,
                width,
                height,
                api_base,
                api_key,
                raw_path,
                timeout_sec=min(timeout_sec, 30),
                final_authority=final_authority,
                plan_intent=plan_intent,
                temperature=temperature,
                extra_text_blocks=extra_text_blocks,
                subtitle_tracks=subtitle_tracks,
                character_tracks=character_tracks,
            )
        except Exception as image_exc:
            raise RuntimeError(f"{primary_exc} | image-only fallback failed: {image_exc}") from image_exc


def request_audit_for_time(
    original_clip: Path,
    target_frame: Path,
    overlay_clip: Path,
    overlay_frame: Path,
    target_time: float,
    current_row: dict[str, object],
    width: int,
    height: int,
    api_base: str,
    api_key: str,
    models: list[str],
    raw_path: Path,
    *,
    timeout_sec: int = 60,
    max_attempts: int = 5,
    temperature: float | None = None,
    extra_text_blocks: list[str] | None = None,
    subtitle_tracks: list[dict[str, object]] | None = None,
    character_tracks: list[dict[str, object]] | None = None,
) -> dict[str, object]:
    cached = load_cached_json(raw_path, stage="audit")
    if cached is not None:
        payload = cached
        if bool(payload.get("needs_change")):
            normalized = normalize_plan_row(
                target_time,
                payload,
                width,
                height,
                subtitle_tracks=subtitle_tracks,
                character_tracks=character_tracks,
            )
            normalized["notes"] = f"audit: {payload.get('reason', '')}".strip()
            return apply_near_fullframe_guardrail(normalized, target_frame)
        row = dict(current_row)
        row["notes"] = str(payload.get("reason") or row.get("notes") or "")
        row["confidence"] = normalize_score(payload.get("score", row.get("confidence", 0.0)))
        return row
    content = build_audit_prompt(target_time)
    content.append({"type": "text", "text": f"Current draft row: {json.dumps(current_row, ensure_ascii=False)}"})
    for block in extra_text_blocks or []:
        text = str(block or "").strip()
        if text:
            content.append({"type": "text", "text": text})
    content.append({"type": "text", "text": "Reference 1: original context clip."})
    content.append(video_content(original_clip, api_base=api_base))
    content.append({"type": "text", "text": "Reference 2: exact original target frame."})
    content.append(frame_content(target_frame))
    content.append({"type": "text", "text": "Reference 3: original clip with current draft regions drawn."})
    content.append(video_content(overlay_clip, api_base=api_base))
    content.append({"type": "text", "text": "Reference 4: exact target frame with current draft regions drawn."})
    content.append(frame_content(overlay_frame))
    raw_text = chat_completion(
        content,
        api_base,
        api_key,
        models,
        timeout_sec=timeout_sec,
        max_attempts=max_attempts,
        temperature=temperature,
        stage="reviewer",
    )
    raw_path.write_text(raw_text, encoding="utf-8")
    payload = extract_json(raw_text)
    if bool(payload.get("needs_change")):
        normalized = normalize_plan_row(
            target_time,
            payload,
            width,
            height,
            subtitle_tracks=subtitle_tracks,
            character_tracks=character_tracks,
        )
        normalized["notes"] = f"audit: {payload.get('reason', '')}".strip()
        return apply_near_fullframe_guardrail(normalized, target_frame)
    row = dict(current_row)
    row["notes"] = str(payload.get("reason") or row.get("notes") or "")
    row["confidence"] = normalize_score(payload.get("score", row.get("confidence", 0.0)))
    return row


def request_qa_for_time(
    original_clip: Path,
    target_frame: Path,
    overlay_clip: Path,
    overlay_frame: Path,
    processed_clip: Path,
    processed_frame: Path,
    target_time: float,
    current_row: dict[str, object],
    width: int,
    height: int,
    api_base: str,
    api_key: str,
    models: list[str],
    raw_path: Path,
    *,
    temperature: float | None = None,
    extra_text_blocks: list[str] | None = None,
) -> dict[str, object]:
    current_regions = list(current_row.get("regions_norm") or [])
    cached = load_cached_json(raw_path, stage="qa")
    if cached is not None:
        payload = cached
        score = normalize_score(payload.get("score", 0.0))
        issues = [str(item) for item in payload.get("issues", []) if str(item).strip()]
        repair = payload.get("repair") or {}
        action = str(repair.get("action") or "none").strip().lower()
        if action == "keep_bbox":
            action = "keep_regions"
        repair_regions = regions_from_payload(repair if isinstance(repair, dict) else {}, width, height)
        repair_reason = str(repair.get("reason") or "")
        if text_mentions_template_overlay(issues, repair_reason):
            if (action == "keep_regions" and regions_similar(current_regions, repair_regions)) or (
                action == "keep_regions" and not repair_regions
            ) or (action == "full_green" and not repair_regions):
                return {
                    "time_sec": round(target_time, 3),
                    "score": 100.0,
                    "pass": True,
                    "issues": [],
                    "repair": {
                        "needed": False,
                        "action": "none",
                        "regions_norm": [],
                        "bbox_norm": None,
                        "reason": "",
                    },
                }
        if top_edge_circle_false_cropped(current_regions, repair_regions, issues, repair_reason):
            return {
                "time_sec": round(target_time, 3),
                "score": 100.0,
                "pass": True,
                "issues": [],
                "repair": {
                    "needed": False,
                    "action": "none",
                    "regions_norm": [],
                    "bbox_norm": None,
                    "reason": "",
                },
            }
        if repair_shrinks_cropped_circle(current_regions, repair_regions, issues, repair_reason):
            repair_regions = []
            action = "none"
        repair_needed = bool(repair.get("needed")) and (
            action == "full_green" or (action == "keep_regions" and bool(repair_regions))
        )
        return {
            "time_sec": round(target_time, 3),
            "score": round(score, 1),
            "pass": bool(payload.get("pass")) and score >= 92.0,
            "issues": issues,
            "repair": {
                "needed": repair_needed,
                "action": action if repair_needed else "none",
                "regions_norm": repair_regions if repair_needed and action == "keep_regions" else [],
                "bbox_norm": None,
                "reason": repair_reason,
            },
        }
    content = build_qa_prompt(target_time)
    for block in extra_text_blocks or []:
        text = str(block or "").strip()
        if text:
            content.append({"type": "text", "text": text})
    content.append({"type": "text", "text": "Reference 1: original context clip."})
    content.append(video_content(original_clip, api_base=api_base))
    content.append({"type": "text", "text": "Reference 2: exact original target frame."})
    content.append(frame_content(target_frame))
    content.append({"type": "text", "text": "Reference 3: original clip with current draft regions drawn."})
    content.append(video_content(overlay_clip, api_base=api_base))
    content.append({"type": "text", "text": "Reference 4: exact target frame with current draft regions drawn."})
    content.append(frame_content(overlay_frame))
    content.append({"type": "text", "text": "Reference 5: processed output clip."})
    content.append(video_content(processed_clip, api_base=api_base))
    content.append({"type": "text", "text": "Reference 6: exact processed target frame."})
    content.append(frame_content(processed_frame))
    raw_text = chat_completion(
        content,
        api_base,
        api_key,
        models,
        max_attempts=1,
        temperature=temperature,
        stage="point_qa",
    )
    raw_path.write_text(raw_text, encoding="utf-8")
    payload = extract_json(raw_text)
    score = normalize_score(payload.get("score", 0.0))
    issues = [str(item) for item in payload.get("issues", []) if str(item).strip()]
    repair = payload.get("repair") or {}
    action = str(repair.get("action") or "none").strip().lower()
    if action == "keep_bbox":
        action = "keep_regions"
    repair_regions = regions_from_payload(repair if isinstance(repair, dict) else {}, width, height)
    repair_reason = str(repair.get("reason") or "")
    if text_mentions_template_overlay(issues, repair_reason):
        if (action == "keep_regions" and regions_similar(current_regions, repair_regions)) or (
            action == "keep_regions" and not repair_regions
        ) or (action == "full_green" and not repair_regions):
            return {
                "time_sec": round(target_time, 3),
                "score": 100.0,
                "pass": True,
                "issues": [],
                "repair": {
                    "needed": False,
                    "action": "none",
                    "regions_norm": [],
                    "bbox_norm": None,
                    "reason": "",
                },
            }
    if top_edge_circle_false_cropped(current_regions, repair_regions, issues, repair_reason):
        return {
            "time_sec": round(target_time, 3),
            "score": 100.0,
            "pass": True,
            "issues": [],
            "repair": {
                "needed": False,
                "action": "none",
                "regions_norm": [],
                "bbox_norm": None,
                "reason": "",
            },
        }
    if repair_shrinks_cropped_circle(current_regions, repair_regions, issues, repair_reason):
        repair_regions = []
        action = "none"
    repair_needed = bool(repair.get("needed")) and (
        action == "full_green" or (action == "keep_regions" and bool(repair_regions))
    )
    return {
        "time_sec": round(target_time, 3),
        "score": round(score, 1),
        "pass": bool(payload.get("pass")) and score >= 92.0,
        "issues": issues,
        "repair": {
            "needed": repair_needed,
            "action": action if repair_needed else "none",
            "regions_norm": repair_regions if repair_needed and action == "keep_regions" else [],
            "bbox_norm": None,
            "reason": repair_reason,
        },
    }


def row_map(rows: list[dict[str, object]]) -> dict[float, dict[str, object]]:
    return {round(float(row["time_sec"]), 3): row for row in rows}


def sorted_rows(mapping: dict[float, dict[str, object]]) -> list[dict[str, object]]:
    return [mapping[key] for key in sorted(mapping)]


def is_top_ui_rect_row(row: dict[str, object]) -> bool:
    if str(row.get("action")) != "keep_regions":
        return False
    regions = list(row.get("regions_norm") or [])
    if len(regions) != 1:
        return False
    region = regions[0]
    if region.get("shape") != "rect":
        return False
    y = float(region["y"])
    h = float(region["h"])
    return y <= 0.12 and 0.25 <= h <= 0.45


def stabilize_top_ui_rows(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    stabilized = [dict(row) for row in rows]
    for idx, row in enumerate(stabilized):
        if not is_top_ui_rect_row(row):
            continue
        region = dict(row["regions_norm"][0])
        left = float(region["x"])
        right = left + float(region["w"])
        top = float(region["y"])
        bottom = top + float(region["h"])
        candidate_rights = [right]
        candidate_lefts = [left]
        for neighbor_idx in (idx - 1, idx + 1):
            if not (0 <= neighbor_idx < len(stabilized)):
                continue
            neighbor = stabilized[neighbor_idx]
            if not is_top_ui_rect_row(neighbor):
                continue
            nregion = neighbor["regions_norm"][0]
            ny = float(nregion["y"])
            nh = float(nregion["h"])
            if abs(ny - top) > 0.03 or abs(nh - float(region["h"])) > 0.06:
                continue
            candidate_lefts.append(float(nregion["x"]))
            candidate_rights.append(float(nregion["x"]) + float(nregion["w"]))
            bottom = max(bottom, ny + nh)
        new_left = min(candidate_lefts)
        new_right = max(candidate_rights)
        if new_right > right + 0.02 or new_left < left - 0.02:
            updated = clamp_bbox({"x": new_left, "y": top, "w": new_right - new_left, "h": bottom - top})
            if updated:
                row["regions_norm"] = [{"shape": "rect", **updated}]
                row["bbox_norm"] = updated
                row["notes"] = f"{row.get('notes', '')} stabilized-ui".strip()
    return stabilized


def fill_missing_rows(
    times: list[float],
    rows: dict[float, dict[str, object]],
    *,
    default_action: str = "full_green",
) -> dict[float, dict[str, object]]:
    filled = {round(float(key), 3): value for key, value in rows.items()}
    ordered_keys = sorted(filled)
    for target_time in times:
        key = round(float(target_time), 3)
        if key in filled:
            continue
        nearest_key = None
        nearest_gap = None
        for candidate in ordered_keys:
            gap = abs(candidate - key)
            if nearest_gap is None or gap < nearest_gap:
                nearest_key = candidate
                nearest_gap = gap
        if nearest_key is not None and nearest_gap is not None and nearest_gap <= 1.25:
            clone = dict(filled[nearest_key])
            clone["time_sec"] = key
            clone["notes"] = f"filled from nearest {nearest_key:.2f}s"
            filled[key] = clone
        else:
            filled[key] = {
                "time_sec": key,
                "action": default_action,
                "confidence": 0.0,
                "regions_norm": [],
                "notes": "fallback: missing sample",
            }
    return filled


def render_regions_into_mask(mask: np.ndarray, regions: list[dict[str, object]], width: int, height: int) -> None:
    for region in regions:
        if region.get("shape") == "circle":
            cx, cy, radius = circle_to_pixels(region, width, height)
            cv2.circle(mask, (cx, cy), radius, 255, -1)
        else:
            x, y, w, h = bbox_to_pixels(region, width, height)
            cv2.rectangle(mask, (x, y), (x + w, y + h), 255, -1)


def apply_plan(original: Path, plan_path: Path, output: Path) -> None:
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    rows = sorted(plan.get("frames", []), key=lambda item: float(item["time_sec"]))
    cap = cv2.VideoCapture(str(original))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open video: {original}")

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    green_frame = np.full((height, width, 3), (0, 255, 0), dtype=np.uint8)

    temp_video = output.with_suffix(".silent.mp4")
    writer = cv2.VideoWriter(str(temp_video), cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
    if not writer.isOpened():
        raise RuntimeError("Unable to create output writer")

    extraction_tracking_mode = os.getenv(
        "PROVEN_EXTRACTION_TEMPORAL_REGION_TRACKING",
        os.getenv("PROVEN_TEMPORAL_REGION_TRACKING", "shadow"),
    ).strip().lower()
    region_tracker = TemporalRegionTracker(mode=extraction_tracking_mode)
    tracking_applied_frames = 0
    tracking_candidate_frames = 0
    resolved_rows: list[dict[str, object]] = []

    def tracked_regions_for_frame(
        frame: np.ndarray,
        regions: list[dict[str, object]],
    ) -> list[dict[str, object]]:
        nonlocal tracking_applied_frames, tracking_candidate_frames
        requests: list[RegionTrackRequest] = []
        request_indexes: dict[int, str] = {}
        for index, region in enumerate(regions):
            if (
                str(region.get("shape") or "rect").lower() != "rect"
                or str(region.get("mask_ref") or "").strip()
                or str(region.get("presentation") or "").strip() == "source_card"
                or region.get("temporal_refine") is False
            ):
                continue
            rect = bbox_to_pixels(region, width, height)
            key = f"extract:{index}"
            requests.append(RegionTrackRequest(key=key, rect=rect))
            request_indexes[index] = key
        results = region_tracker.update(frame, requests)
        refined: list[dict[str, object]] = []
        applied_here = False
        candidate_here = False
        for index, region in enumerate(regions):
            key = request_indexes.get(index)
            result = results.get(key) if key else None
            if result is None or not result.applied:
                refined.append(dict(region))
                if result is not None and result.would_apply:
                    candidate_here = True
                continue
            x, y, w, h = result.rect
            updated = dict(region)
            updated.update(
                {
                    "shape": "rect",
                    "x": round(x / float(width), 6),
                    "y": round(y / float(height), 6),
                    "w": round(w / float(width), 6),
                    "h": round(h / float(height), 6),
                }
            )
            refined.append(updated)
            applied_here = True
            candidate_here = True
        if applied_here:
            tracking_applied_frames += 1
        if candidate_here:
            tracking_candidate_frames += 1
        return refined

    frame_index = 0
    while True:
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        t = frame_index / fps
        action, regions = resolve_action_at(rows, t)
        if action == "keep_regions" and regions:
            regions = tracked_regions_for_frame(frame, regions)
        else:
            region_tracker.update(frame, [])
        out = green_frame.copy()
        if action == "keep_regions" and regions:
            mask = np.zeros((height, width), dtype=np.uint8)
            render_regions_into_mask(mask, regions, width, height)
            mask_3 = cv2.merge([mask, mask, mask])
            out = np.where(mask_3 > 0, frame, out)
        if region_tracker.apply_changes:
            resolved_rows.append(
                {
                    "time_sec": round(t, 4),
                    "action": "keep_regions" if action == "keep_regions" and regions else "full_green",
                    "confidence": 100.0,
                    "regions_norm": regions if action == "keep_regions" else [],
                    "bbox_norm": None,
                    "notes": "per-frame temporal extraction track",
                }
            )
        writer.write(out)
        frame_index += 1

    writer.release()
    cap.release()
    mux_audio(original, temp_video, output)
    if temp_video.exists():
        temp_video.unlink()
    if region_tracker.apply_changes and tracking_applied_frames > 0:
        updated_plan = dict(plan)
        updated_plan["frames"] = resolved_rows
        updated_plan["temporal_region_tracking"] = {
            "version": 1,
            "mode": "apply",
            "frame_count": frame_index,
            "applied_frames": tracking_applied_frames,
            "candidate_frames": tracking_candidate_frames,
        }
        staged = plan_path.with_name(f".{plan_path.name}.temporal.tmp")
        staged.write_text(
            json.dumps(updated_plan, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        staged.replace(plan_path)


def extract_processed_clip(processed: Path, output: Path, start: float, end: float) -> None:
    extract_clip(processed, output, start, end)


def run_video_case_loop(
    original: Path,
    work_dir: Path,
    *,
    explicit_times: list[float] | None = None,
    sample_every_sec: float = 0.5,
    clip_radius_sec: float = 0.7,
    max_repair_rounds: int = 1,
    max_workers: int = 1,
    model: str = "gemini-3-flash-preview",
    fallback_models: str = "gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview",
) -> dict[str, object]:
    env_values = read_env_file(ENV_FILE)
    api_base = env_values.get("HEYTOKEN_API_BASE", "")
    api_key = env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini API credentials are missing from the environment file.")

    work_dir.mkdir(parents=True, exist_ok=True)
    models = model_sequence(model, fallback_models)
    duration, width, height, _fps = video_duration(original)
    if explicit_times:
        safe_end = max(0.0, duration - 0.04)
        times = sorted({round(max(0.0, min(float(t), safe_end)), 3) for t in explicit_times})
    else:
        times = sample_times(duration, sample_every_sec)
    shortcode = original.stem.replace("_original", "")

    samples_dir = work_dir / f"{shortcode}_video_samples"
    plan_raw_dir = work_dir / f"{shortcode}_video_plan_v1_raw"
    audit_raw_dir = work_dir / f"{shortcode}_video_plan_v2_raw"
    qa_raw_dir = work_dir / f"{shortcode}_video_qa_v1_raw"
    plan_raw_dir.mkdir(parents=True, exist_ok=True)
    audit_raw_dir.mkdir(parents=True, exist_ok=True)
    qa_raw_dir.mkdir(parents=True, exist_ok=True)

    current_rows: dict[float, dict[str, object]] = {}

    def planner_worker(args: tuple[int, float]) -> tuple[float, dict[str, object]]:
        index, target_time = args
        start, end = clip_window(target_time, duration, clip_radius_sec)
        clip_dir = samples_dir / f"t_{target_time:05.2f}"
        original_clip = clip_dir / "original.mp4"
        target_frame = clip_dir / "target.jpg"
        raw_path = plan_raw_dir / f"sample_{index:03d}_{target_time:05.2f}.txt"
        extract_clip(original, original_clip, start, end)
        extract_frame_image(original, target_frame, target_time)
        try:
            row = request_plan_for_time(
                original_clip,
                target_frame,
                target_time,
                start,
                end,
                width,
                height,
                api_base,
                api_key,
                models,
                raw_path,
            )
            log_stage("planner", target_time, f"{row['action']} conf={row.get('confidence', 0)}")
        except Exception as exc:
            raw_path.write_text(
                json.dumps(
                    {
                        "fallback": True,
                        "stage": "planner",
                        "time_sec": round(float(target_time), 3),
                        "error": str(exc),
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )
            log_stage("planner", target_time, f"fallback {exc}")
            raise RuntimeError(f"planner failed at {target_time:.3f}s: {exc}") from exc
        return target_time, row

    planner_executor = concurrent.futures.ThreadPoolExecutor(max_workers=max_workers)
    planner_futures: list[concurrent.futures.Future[tuple[float, dict[str, object]]]] = []
    try:
        planner_futures = [
            planner_executor.submit(planner_worker, (index, target_time))
            for index, target_time in enumerate(times, start=1)
        ]
        for future in concurrent.futures.as_completed(planner_futures):
            target_time, row = future.result()
            current_rows[target_time] = row
    except Exception:
        for future in planner_futures:
            future.cancel()
        planner_executor.shutdown(wait=False, cancel_futures=True)
        raise
    else:
        planner_executor.shutdown(wait=True)

    current_rows = fill_missing_rows(times, current_rows)
    plan_v1 = {"frames": sorted_rows(current_rows)}
    plan_v1_path = work_dir / f"{shortcode}_video_plan_v1.json"
    plan_v1_path.write_text(json.dumps(plan_v1, ensure_ascii=False, indent=2), encoding="utf-8")

    def audit_worker(args: tuple[int, float]) -> tuple[float, dict[str, object]]:
        index, target_time = args
        row = current_rows[target_time]
        start, end = clip_window(target_time, duration, clip_radius_sec)
        clip_dir = samples_dir / f"t_{target_time:05.2f}"
        original_clip = clip_dir / "original.mp4"
        target_frame = clip_dir / "target.jpg"
        overlay_clip = clip_dir / "overlay_v1.mp4"
        try:
            overlay_frame = clip_dir / "overlay_v1.jpg"
            render_overlay_clip(original, overlay_clip, start, end, row)
            render_overlay_frame(original, overlay_frame, target_time, row)
            audited = request_audit_for_time(
                original_clip,
                target_frame,
                overlay_clip,
                overlay_frame,
                target_time,
                row,
                width,
                height,
                api_base,
                api_key,
                models,
                audit_raw_dir / f"sample_{index:03d}_{target_time:05.2f}.txt",
            )
            log_stage("audit", target_time, f"{audited['action']} conf={audited.get('confidence', 0)}")
        except Exception as exc:
            audited = dict(row)
            audited["notes"] = f"audit fallback: {exc}"
            log_stage("audit", target_time, f"fallback {exc}")
        return target_time, audited

    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
        futures = [executor.submit(audit_worker, (index, target_time)) for index, target_time in enumerate(times, start=1)]
        for future in concurrent.futures.as_completed(futures):
            target_time, row = future.result()
            current_rows[target_time] = row

    current_rows = fill_missing_rows(times, current_rows)
    plan_v2_rows = stabilize_top_ui_rows(sorted_rows(current_rows))
    current_rows = row_map(plan_v2_rows)
    plan_v2 = {"frames": plan_v2_rows}
    plan_v2_path = work_dir / f"{shortcode}_video_plan_v2.json"
    plan_v2_path.write_text(json.dumps(plan_v2, ensure_ascii=False, indent=2), encoding="utf-8")

    video_v2 = work_dir / f"{shortcode}_video_case_v2.mp4"
    apply_plan(original, plan_v2_path, video_v2)

    def qa_worker(args: tuple[int, float, Path, dict[float, dict[str, object]], Path]) -> dict[str, object]:
        index, target_time, processed_video, rows_map, qa_dir = args
        start, end = clip_window(target_time, duration, clip_radius_sec)
        clip_dir = samples_dir / f"t_{target_time:05.2f}"
        original_clip = clip_dir / "original.mp4"
        target_frame = clip_dir / "target.jpg"
        overlay_clip = clip_dir / "overlay_v2.mp4"
        processed_clip = clip_dir / "processed_v2.mp4"
        try:
            overlay_frame = clip_dir / "overlay_v2.jpg"
            processed_frame = clip_dir / "processed_v2.jpg"
            render_overlay_clip(original, overlay_clip, start, end, rows_map[target_time])
            render_overlay_frame(original, overlay_frame, target_time, rows_map[target_time])
            extract_processed_clip(processed_video, processed_clip, start, end)
            extract_frame_image(processed_video, processed_frame, target_time)
            qa_row = request_qa_for_time(
                original_clip,
                target_frame,
                overlay_clip,
                overlay_frame,
                processed_clip,
                processed_frame,
                target_time,
                rows_map[target_time],
                width,
                height,
                api_base,
                api_key,
                models,
                qa_dir / f"sample_{index:03d}_{target_time:05.2f}.txt",
            )
            log_stage("qa", target_time, f"score={qa_row['score']} pass={qa_row['pass']} repair={qa_row['repair']['action']}")
            return qa_row
        except Exception as exc:
            log_stage("qa", target_time, f"fallback {exc}")
            return {
                "time_sec": round(target_time, 3),
                "score": 0.0,
                "pass": False,
                "issues": [f"qa fallback: {exc}"],
                "repair": {"needed": False, "action": "none", "regions_norm": [], "reason": ""},
            }

    qa_rows: list[dict[str, object]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
        futures = [
            executor.submit(qa_worker, (index, target_time, video_v2, current_rows, qa_raw_dir))
            for index, target_time in enumerate(times, start=1)
        ]
        for future in concurrent.futures.as_completed(futures):
            qa_rows.append(future.result())
    qa_rows.sort(key=lambda item: float(item["time_sec"]))

    qa_v1 = {
        "frames": qa_rows,
        "overall_score": round(sum(row["score"] for row in qa_rows) / max(1, len(qa_rows)), 1),
    }
    qa_v1_path = work_dir / f"{shortcode}_video_qa_v1.json"
    qa_v1_path.write_text(json.dumps(qa_v1, ensure_ascii=False, indent=2), encoding="utf-8")

    best_plan_path = plan_v2_path
    best_video_path = video_v2
    best_score_path = qa_v1_path
    best_score = qa_v1["overall_score"]
    repair_rounds: list[dict[str, object]] = []

    plan_rows_map = current_rows
    previous_qa_rows = qa_rows
    for round_index in range(1, max_repair_rounds + 1):
        flagged = [row for row in previous_qa_rows if row["repair"]["needed"]]
        if not flagged:
            break
        next_rows = {key: dict(value) for key, value in plan_rows_map.items()}
        changed = 0
        for row in flagged:
            target_time = round(float(row["time_sec"]), 3)
            repair = row["repair"]
            action = str(repair["action"])
            if action not in {"keep_regions", "full_green"}:
                continue
            repaired_regions = normalize_regions(repair.get("regions_norm"), width, height)
            if action == "keep_regions" and not repaired_regions:
                continue
            next_rows[target_time] = {
                "time_sec": target_time,
                "action": action,
                "confidence": 100.0,
                "regions_norm": repaired_regions,
                "bbox_norm": clamp_bbox(
                    {
                        "x": min(
                            (
                                float(region["cx"]) - float(region["r"])
                                if region.get("shape") == "circle"
                                else float(region["x"])
                            )
                            for region in repaired_regions
                        ),
                        "y": min(
                            (
                                float(region["cy"]) - float(region["r"])
                                if region.get("shape") == "circle"
                                else float(region["y"])
                            )
                            for region in repaired_regions
                        ),
                        "w": max(
                            (
                                float(region["cx"]) + float(region["r"])
                                if region.get("shape") == "circle"
                                else float(region["x"]) + float(region["w"])
                            )
                            for region in repaired_regions
                        )
                        - min(
                            (
                                float(region["cx"]) - float(region["r"])
                                if region.get("shape") == "circle"
                                else float(region["x"])
                            )
                            for region in repaired_regions
                        ),
                        "h": max(
                            (
                                float(region["cy"]) + float(region["r"])
                                if region.get("shape") == "circle"
                                else float(region["y"]) + float(region["h"])
                            )
                            for region in repaired_regions
                        )
                        - min(
                            (
                                float(region["cy"]) - float(region["r"])
                                if region.get("shape") == "circle"
                                else float(region["y"])
                            )
                            for region in repaired_regions
                        ),
                    }
                )
                if repaired_regions
                else None,
                "notes": f"qa repair: {repair.get('reason', '')}".strip(),
            }
            changed += 1
        if changed <= 0:
            break

        repaired_plan = {"frames": sorted_rows(next_rows)}
        repaired_plan["frames"] = stabilize_top_ui_rows(repaired_plan["frames"])
        next_rows = row_map(repaired_plan["frames"])
        repaired_plan_path = work_dir / f"{shortcode}_video_plan_r{round_index + 2}.json"
        repaired_plan_path.write_text(json.dumps(repaired_plan, ensure_ascii=False, indent=2), encoding="utf-8")
        repaired_video_path = work_dir / f"{shortcode}_video_case_r{round_index + 2}.mp4"
        apply_plan(original, repaired_plan_path, repaired_video_path)

        repaired_qa_dir = work_dir / f"{shortcode}_video_qa_r{round_index + 2}_raw"
        repaired_qa_dir.mkdir(parents=True, exist_ok=True)
        repaired_qa_rows: list[dict[str, object]] = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures = [
                executor.submit(
                    qa_worker,
                    (index, target_time, repaired_video_path, next_rows, repaired_qa_dir),
                )
                for index, target_time in enumerate(times, start=1)
            ]
            for future in concurrent.futures.as_completed(futures):
                repaired_qa_rows.append(future.result())
        repaired_qa_rows.sort(key=lambda item: float(item["time_sec"]))

        repaired_qa = {
            "frames": repaired_qa_rows,
            "overall_score": round(sum(item["score"] for item in repaired_qa_rows) / max(1, len(repaired_qa_rows)), 1),
        }
        repaired_qa_path = work_dir / f"{shortcode}_video_qa_r{round_index + 2}.json"
        repaired_qa_path.write_text(json.dumps(repaired_qa, ensure_ascii=False, indent=2), encoding="utf-8")
        repair_rounds.append(
            {
                "round": round_index,
                "changed": changed,
                "plan": str(repaired_plan_path),
                "video": str(repaired_video_path),
                "score": str(repaired_qa_path),
                "overall_score": repaired_qa["overall_score"],
            }
        )

        if repaired_qa["overall_score"] <= best_score:
            break

        plan_rows_map = next_rows
        previous_qa_rows = repaired_qa_rows
        best_score = repaired_qa["overall_score"]
        best_plan_path = repaired_plan_path
        best_video_path = repaired_video_path
        best_score_path = repaired_qa_path

    summary = {
        "shortcode": shortcode,
        "original": str(original),
        "width": width,
        "height": height,
        "duration_sec": round(duration, 3),
        "sample_every_sec": sample_every_sec,
        "clip_radius_sec": clip_radius_sec,
        "plan_v1": str(plan_v1_path),
        "plan_v2": str(plan_v2_path),
        "video_v2": str(video_v2),
        "score_v1": str(qa_v1_path),
        "best_plan": str(best_plan_path),
        "best_video": str(best_video_path),
        "best_score": str(best_score_path),
        "overall_score": best_score,
        "repair_rounds": repair_rounds,
    }
    summary_path = work_dir / f"{shortcode}_video_case_loop_summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary
