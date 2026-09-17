from __future__ import annotations

try:
    import fcntl
except ImportError:  # pragma: no cover - the authoritative server runs on Linux.
    fcntl = None

import json
import hashlib
import hmac
import math
import importlib.util
import ipaddress
import os
import re
import shutil
import threading
import uuid
import subprocess
import sys
import base64
import socket
import sqlite3
import time
import zipfile
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from .ad_copy import build_soft_ad_seed
from .config import (
    ASR_PYTHON,
    CHARACTER_OPTIONS,
    CHARACTER_UPLOADS_DIR,
    CHARACTER_UPLOADS_INDEX,
    DOWNLOAD_INSTAGRAM_REEL,
    ENV_FILE,
    HARD_ADS_DIR,
    JOBS_DIR,
    MEDIA_LIBRARY_DIR,
    MINECRAFT_BACKGROUNDS,
    PREVIEWS_DIR,
    PROJECTX_ROOT,
    REMIX_SELECTABLE_STEWIE_IDS,
    RUN_PROVEN_PIPELINE,
    RUN_REMIX_SOURCE_ADMISSIBILITY,
    RUNTIME_DIR,
    SCRIPTS_DIR,
    STATIC_DIR,
    SUBTITLE_POSITIONS,
    SUBTITLE_TEMPLATES,
    UPLOADS_DIR,
    _env_int,
)
from .backgrounds import background_source_summary, supabase_background_index_cache_payload
from .remix_master_quality import (
    interviewcoder_master_quality_verdict,
    read_interviewcoder_master_quality_proof,
)
from .db import (
    begin_childless_job_repair,
    begin_remix_source_refresh_attempt,
    begin_remote_remix_finalization,
    FANOUT_STATE_BLOCKED,
    update_job_fanout,
    DirectUploadQuotaError,
    ExclusiveDailyLimitError,
    ExclusiveRetryCooldownError,
    ExclusiveRequestKeyConflictError,
    RemixSourceAlreadyClaimedError,
    claim_direct_upload_ticket,
    claim_next_queued_job,
    complete_exclusive_job,
    complete_remote_remix_finalization,
    create_exclusive_jobs,
    create_jobs_without_internal_billing,
    delete_job_if_batch_inactive,
    exclusive_worker_count,
    fail_exclusive_job,
    fail_remote_remix_if_processing,
    finish_remix_source_refresh_attempt,
    get_exclusive_goal_summary,
    get_job_row,
    get_remix_job_row_by_request_key,
    get_user,
    init_db,
    insert_batch_variant_jobs,
    insert_batch_variant_replacement_jobs,
    insert_job,
    job_has_children,
    list_job_rows,
    list_daily_remix_job_rows,
    list_daily_remix_pack_manifests,
    row_to_job,
    now_iso,
    requeue_processing_job_if_unchanged,
    resume_paused_job_if_unchanged,
    pause_job_if_active_snapshot,
    list_jobs,
    list_available_remix_sources,
    now_label,
    pause_job_if_active_snapshot,
    touch_processing_job,
    update_job_progress_if_processing,
    remix_source_catalog_summary,
    remix_source_catalog_entry_for_key,
    remix_source_refresh_summary,
    refund_failed_job_credits,
    retry_failed_exclusive_job,
    update_job,
    upsert_remix_source_catalog,
    used_remix_source_keys,
)
from .remix_lineage_contract import row_is_daily_remix_namespace_owned
from .direct_upload import (
    DirectUploadTicketError,
    HARD_AD_DIRECT_UPLOAD_PATH,
    HARD_AD_UPLOAD_SCOPE,
    SOURCE_DIRECT_UPLOAD_PATH,
    SOURCE_UPLOAD_SCOPE,
    verify_hard_ad_upload_ticket,
    verify_source_upload_ticket,
)
from .hard_ads import (
    append_hard_ad_to_video,
    create_hard_ad_from_upload,
    delete_hard_ad,
    ensure_hard_ads,
    get_hard_ad,
    hard_ad_path,
    hard_ad_source_path,
    is_cluely_hard_ad,
    is_interviewcoder_hard_ad,
    list_hard_ads,
    row_hard_ad_id,
    row_has_preappended_hard_ad_source,
    should_preappend_hard_ad_to_source,
    update_hard_ad,
)
from .intake import (
    InstagramPreviewBusyError,
    InstagramPreviewError,
    ensure_instagram_preview_file,
    fetch_instagram_profile_videos,
    parse_instagram_input,
    single_video_from_url,
    validate_instagram_shortcode,
)
from .job_completion import handle_job_completed, reconcile_declared_fanout
from .media_library import ensure_media_library, list_media_library_assets, media_library_asset_from_file
from .page_capture import PageCaptureError, capture_page_screenshot, render_page_clip
from .remix_sources import (
    REMIX_INSTAGRAM_SOURCE_HANDLES,
    discover_ranked_remix_sources,
    forbidden_creator_terms,
    instagram_source_key,
    normalize_instagram_handle,
)
from .pipeline import _hard_ad_start_for_visual_qa, _resolve_job_artifacts, committed_creator_sanitized_source, creator_sanitization_preappended_hard_ad, ffprobe_duration, render_batch_variant_job, render_soft_ad_job, resumable_subtitle_base_video_for_row, resolve_batch_case_artifacts, resume_subtitle_render_job, run_fix_segments_job, source_identity_handles, start_worker, stop_job, trigger_queue
from .schemas import (
    BatchVariantsRequest,
    EditorStateRequest,
    ExclusiveJobsCreateRequest,
    FixSegmentsRequest,
    HardAdUpdateRequest,
    IntakeRequest,
    JobBatchActionRequest,
    JobBatchDeleteRequest,
    JobCreateRequest,
    JobParentRenameRequest,
    PageCaptureRequest,
    SceneAudioPreviewRequest,
    SceneVideoPreviewRequest,
    SoftAdLearningRequest,
    SoftAdPatternReviewRequest,
    SoftAdVisualReviewItem,
    SoftAdVisualReviewRequest,
    StorageCleanupRequest,
    VoiceMatchRequest,
    WorkerClaimRequest,
    WorkerCompleteRequest,
    WorkerFailRequest,
    WorkerHeartbeatRequest,
    WorkerProgressRequest,
)
from .soft_ad_bridge import auto_source_soft_ad_editor_state, build_reference_soft_ad_editor_state, preflight_soft_ad_editor_state, render_soft_ad_scene_preview, render_soft_ad_tail_preview
from .soft_ad_learning import (
    SOFT_AD_LEARNING_DIR,
    _resolve_report_path,
    apply_soft_ad_visual_reviews,
    approve_soft_ad_patterns,
    list_approved_soft_ad_patterns,
    list_restricted_soft_ad_patterns,
    list_soft_ad_learning_reports,
    reject_soft_ad_patterns,
    run_soft_ad_learning_task,
)
from .batch_master_snapshot import (
    batch_master_snapshot_available,
    batch_master_snapshot_work_dir,
    restore_batch_master_work_dir,
)
from .broll_manual_annotations import artifact_binding, normalize_segments
from .storage_cleanup import (
    cleanup_completed_job_cache,
    cleanup_runtime_storage,
    job_dir_reclaim_verdict,
    remove_job_storage,
)
from .url_safety import PublicUrlError, validate_public_http_url
from .variant_visual_profile import (
    build_variant_visual_profile,
    generation_recipe_context,
    select_variant_character_ids,
    select_variant_subtitle_position,
    select_variant_subtitle_template,
)


PROJECT_MODES = [
    {"id": "growth", "name": "Growth"},
    {"id": "ad", "name": "Soft Ad"},
]
VIDEO_STYLE_OPTIONS = [
    {"id": "educational", "name": "Educational"},
    {"id": "comedy", "name": "Comedy"},
]
DURATION_OPTIONS = [
    {"id": "30", "name": "30s", "seconds": 30},
    {"id": "45", "name": "45s", "seconds": 45},
    {"id": "60", "name": "60s", "seconds": 60},
]
SCRIPT_INPUT_OPTIONS = [
    {"id": "topic", "name": "Topic"},
    {"id": "script", "name": "Script"},
]
EDITOR_SYNC_LOCK = threading.Lock()
EDITOR_SYNC_IN_FLIGHT: set[str] = set()
FIX_SEGMENTS_LOCK = threading.Lock()
FIX_SEGMENTS_IN_FLIGHT: set[str] = set()
REMIX_SOURCE_REFRESH_STATE_LOCK = threading.Lock()
REMIX_SOURCE_REFRESH_STATE: dict[str, Any] = {
    "refreshing": False,
    "startedAt": None,
    "completedAt": None,
    "error": None,
    "errorsByAuthor": {},
    "fetchedCount": 0,
    "sourceCount": 0,
}
LOCAL_CORS_ORIGIN_REGEX = r"^https?://(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$"
DIRECT_UPLOAD_ALLOWED_ORIGINS_ENV = "HARD_AD_UPLOAD_ALLOWED_ORIGINS"
SOURCE_UPLOAD_ALLOWED_SUFFIXES = {".mp4", ".mov", ".m4v", ".webm"}
SOURCE_UPLOAD_MAX_BYTES = 1_000_000_000
SOURCE_UPLOAD_CHUNK_BYTES = 1024 * 1024
MEDIA_LIBRARY_IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
MEDIA_LIBRARY_VIDEO_SUFFIXES = {".mp4", ".mov", ".m4v", ".webm"}
MEDIA_LIBRARY_UPLOAD_ALLOWED_SUFFIXES = MEDIA_LIBRARY_IMAGE_SUFFIXES | MEDIA_LIBRARY_VIDEO_SUFFIXES
MEDIA_LIBRARY_UPLOAD_MAX_BYTES = 500_000_000
MEDIA_LIBRARY_UPLOAD_CHUNK_BYTES = 1024 * 1024
HARD_AD_UPLOAD_ALLOWED_SUFFIXES = {".mp4", ".mov", ".m4v", ".webm"}
HARD_AD_UPLOAD_MAX_BYTES = 1_000_000_000
CHARACTER_UPLOAD_ALLOWED_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp"}
CHARACTER_UPLOAD_MAX_BYTES = 25_000_000
CHARACTER_UPLOAD_CHUNK_BYTES = 1024 * 1024
MAX_WORKER_BUNDLE_FILES = 2_000
MAX_WORKER_BUNDLE_UNCOMPRESSED_BYTES = 2_000_000_000
REMOTE_COMPLETION_RECEIPT_NAME = "remote_completion_receipt.json"
REMOTE_COMPLETION_RECEIPT_VERSION = 1
REMOTE_FINALIZE_PHASE = "Remote finalize"
REMOTE_FINALIZE_STALE_SEC = 30 * 60
REMOTE_FINALIZE_LOCKS_GUARD = threading.Lock()
REMOTE_FINALIZE_LOCKS: dict[str, threading.Lock] = {}
MAX_PUBLIC_JOB_BUNDLE_UNCOMPRESSED_BYTES = _env_int(
    "MAX_PUBLIC_JOB_BUNDLE_UNCOMPRESSED_BYTES",
    12_000_000_000,
    500_000_000,
    20_000_000_000,
)
MAX_PUBLIC_JOB_BUNDLE_JOBS = 100
JOB_BUNDLE_ALLOWED_SUFFIXES = {".json", ".mp4", ".mov", ".txt", ".srt", ".jpg", ".jpeg", ".png", ".ass"}


def _normalized_http_origin(value: str | None) -> str:
    try:
        parsed = urllib.parse.urlsplit(str(value or "").strip())
    except Exception:
        return ""
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return ""
    default_port = 80 if parsed.scheme == "http" else 443
    try:
        port = parsed.port
    except ValueError:
        return ""
    host = parsed.hostname.lower()
    if ":" in host:
        host = f"[{host}]"
    authority = host if not port or port == default_port else f"{host}:{port}"
    return f"{parsed.scheme}://{authority}"


def _direct_upload_allowed_origin(value: str | None) -> str:
    origin = _normalized_http_origin(value)
    if not origin:
        return ""
    configured = {
        normalized
        for item in os.getenv(DIRECT_UPLOAD_ALLOWED_ORIGINS_ENV, "").split(",")
        if (normalized := _normalized_http_origin(item))
    }
    if origin in configured:
        return origin
    return ""


def _direct_upload_cors_headers(origin: str, *, preflight: bool = False) -> dict[str, str]:
    headers = {
        "Access-Control-Allow-Origin": origin,
        "Cache-Control": "no-store",
        "Vary": "Origin",
    }
    if preflight:
        headers.update(
            {
                "Access-Control-Allow-Headers": "Authorization, Content-Type",
                "Access-Control-Allow-Methods": "PUT, OPTIONS",
                "Access-Control-Max-Age": "300",
            }
        )
    return headers


VOICE_PROFILE_IDS = {
    "peter_classic": "b1d36a18f8d84bd59dead30474cbe3d7",
    "peter_gravel": "6a7ffdb16f624ba49b8aa17ff46bcfaf",
    "peter_fast": "e34b4e061b874623a08f41e5c4fecfb9",
    "peter_dry": "5c4a35a82acc47f78cc8d205870f0797",
    "stewie_classic": "e91c4f5974f149478a35affe820d02ac",
    "stewie_snark": "e39ad28e636c441ebe6a53b44cc0559e",
    "stewie_bright": "e39ad28e636c441ebe6a53b44cc0559e",
    "stewie_deadpan": "e39ad28e636c441ebe6a53b44cc0559e",
}

VOICE_PROFILE_LABELS = {
    "peter_classic": "Classic Peter",
    "peter_gravel": "Gravel Peter",
    "peter_fast": "Fast Peter",
    "peter_dry": "Dry Peter",
    "stewie_classic": "Classic Stewie",
    "stewie_snark": "Snark Stewie",
    "stewie_bright": "Bright Stewie",
    "stewie_deadpan": "Deadpan Stewie",
}


def _safe_slug(value: str, fallback: str = "character") -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(value or "").strip().lower()).strip("_")
    return cleaned or fallback


def _source_upload_suffix(filename: str | None) -> str:
    suffix = Path(filename or "").suffix.lower()
    if suffix not in SOURCE_UPLOAD_ALLOWED_SUFFIXES:
        raise HTTPException(status_code=400, detail="Upload an MP4, MOV, M4V, or WEBM source video.")
    return suffix


def _copy_source_upload(file: UploadFile, target_path: Path) -> int:
    total = 0
    try:
        with target_path.open("wb") as output:
            while True:
                chunk = file.file.read(SOURCE_UPLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                total += len(chunk)
                if total > SOURCE_UPLOAD_MAX_BYTES:
                    raise HTTPException(status_code=413, detail="Uploaded source video is too large.")
                output.write(chunk)
    except Exception:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise
    if total <= 0:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise HTTPException(status_code=400, detail="Uploaded source video is empty.")
    return total


def _media_library_upload_suffix(filename: str | None) -> str:
    suffix = Path(filename or "").suffix.lower()
    if suffix not in MEDIA_LIBRARY_UPLOAD_ALLOWED_SUFFIXES:
        raise HTTPException(
            status_code=400,
            detail="Upload a PNG, JPG, GIF, WEBP, MP4, MOV, M4V, or WEBM media file.",
        )
    return suffix


def _copy_media_library_upload(file: UploadFile, target_path: Path) -> int:
    total = 0
    try:
        with target_path.open("wb") as output:
            while True:
                chunk = file.file.read(MEDIA_LIBRARY_UPLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                total += len(chunk)
                if total > MEDIA_LIBRARY_UPLOAD_MAX_BYTES:
                    raise HTTPException(status_code=413, detail="Uploaded media file is too large.")
                output.write(chunk)
    except Exception:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise
    if total <= 0:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise HTTPException(status_code=400, detail="Uploaded media file is empty.")
    return total


def _validate_media_library_upload(target_path: Path, suffix: str) -> None:
    try:
        if suffix in MEDIA_LIBRARY_IMAGE_SUFFIXES:
            from PIL import Image

            with Image.open(target_path) as image:
                image.verify()
        else:
            ffprobe_duration(str(target_path))
    except Exception as exc:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise HTTPException(status_code=400, detail="Upload a valid media file.") from exc


def _hard_ad_upload_suffix(filename: str | None) -> str:
    suffix = Path(filename or "").suffix.lower()
    if suffix not in HARD_AD_UPLOAD_ALLOWED_SUFFIXES:
        raise HTTPException(status_code=400, detail="Upload an MP4, MOV, M4V, or WEBM hard ad video.")
    return suffix


def _character_upload_suffix(filename: str | None) -> str:
    suffix = Path(filename or "").suffix.lower()
    if suffix not in CHARACTER_UPLOAD_ALLOWED_SUFFIXES:
        raise HTTPException(status_code=400, detail="Upload a PNG, JPG, or WEBP character image.")
    return suffix


def _copy_character_upload(file: UploadFile, target_path: Path) -> int:
    total = 0
    try:
        with target_path.open("wb") as output:
            while True:
                chunk = file.file.read(CHARACTER_UPLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                total += len(chunk)
                if total > CHARACTER_UPLOAD_MAX_BYTES:
                    raise HTTPException(status_code=413, detail="Uploaded character image is too large.")
                output.write(chunk)
    except Exception:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise
    if total <= 0:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise HTTPException(status_code=400, detail="Uploaded character image is empty.")
    return total


def _validate_character_upload(target_path: Path) -> None:
    try:
        from PIL import Image

        with Image.open(target_path) as image:
            image.verify()
    except Exception as exc:
        try:
            target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise HTTPException(status_code=400, detail="Upload a valid character image.") from exc


def _custom_character_options() -> list[dict[str, Any]]:
    if not CHARACTER_UPLOADS_INDEX.exists():
        return []
    try:
        payload = json.loads(CHARACTER_UPLOADS_INDEX.read_text(encoding="utf-8"))
    except Exception:
        return []
    characters = payload.get("characters") if isinstance(payload, dict) else payload
    if not isinstance(characters, list):
        return []
    result: list[dict[str, Any]] = []
    for item in characters:
        if not isinstance(item, dict):
            continue
        asset_path = Path(str(item.get("asset_path") or ""))
        if not asset_path.exists():
            continue
        slot = str(item.get("slot") or "").strip()
        if slot not in {"left", "right"}:
            continue
        result.append(
            {
                "id": str(item.get("id") or asset_path.stem),
                "name": str(item.get("name") or item.get("label") or asset_path.stem),
                "slot": slot,
                "asset_path": str(asset_path),
                "description": str(item.get("description") or item.get("brandName") or "Uploaded brand character."),
                "brandName": str(item.get("brandName") or ""),
                "kitId": str(item.get("kitId") or ""),
                "uploaded": True,
            }
        )
    return result


def _all_character_options() -> list[dict[str, Any]]:
    seen: set[str] = set()
    options: list[dict[str, Any]] = []
    for item in [*CHARACTER_OPTIONS, *_custom_character_options()]:
        character_id = str(item.get("id") or "")
        if not character_id or character_id in seen:
            continue
        seen.add(character_id)
        options.append(item)
    return options


def _write_custom_character_options(characters: list[dict[str, Any]]) -> None:
    CHARACTER_UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    CHARACTER_UPLOADS_INDEX.write_text(
        json.dumps({"characters": characters}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def _projectx_secret(path_name: str) -> str:
    env_names = [Path(path_name).stem.upper(), path_name.upper().replace(".", "_")]
    for env_name in env_names:
        direct = os.environ.get(env_name)
        if direct:
            return direct.strip()
    key_path = PROJECTX_ROOT / "runtime" / path_name
    try:
        return key_path.read_text(encoding="utf-8").strip()
    except Exception:
        return ""


def _resolve_voice_id(speaker: str, requested: str | None) -> str:
    requested = str(requested or "").strip()
    if requested:
        return VOICE_PROFILE_IDS.get(requested, requested)
    return "e91c4f5974f149478a35affe820d02ac" if speaker == "stewie" else "b1d36a18f8d84bd59dead30474cbe3d7"


def _retry_should_preserve_work_dir(row, work_dir: Path | None) -> bool:
    if work_dir is None or not work_dir.exists():
        return False
    if os.getenv("VIDEO_WORKER_PRESERVE_RETRY_CACHE", "1").strip().lower() in {"0", "false", "no", "off"}:
        return False
    job_id = str(row["id"] or "")
    run_dir = work_dir / "proven_runtime" / job_id
    return any(run_dir.glob("*_full_video_case_v4_precise.mp4"))


def _recommended_voice_by_context(editor_state: dict[str, Any], row) -> dict[str, str]:
    plan = dict(editor_state.get("plan") or {})
    mode = str(row["project_mode"] or plan.get("projectMode") or "").lower()
    style = str(row["video_style_id"] or plan.get("styleId") or "").lower()
    input_mode = str(row["script_input_mode"] or plan.get("inputMode") or "").lower()
    if mode == "ad":
        return {"peter": "peter_fast", "stewie": "stewie_snark"}
    if style == "comedy":
        return {"peter": "peter_dry", "stewie": "stewie_snark"}
    if input_mode == "script":
        return {"peter": "peter_gravel", "stewie": "stewie_deadpan"}
    return {"peter": "peter_classic", "stewie": "stewie_classic"}


def _job_audio_source(row) -> Path | None:
    for key in ("original_path", "final_path"):
        candidate = Path(str(row[key] or "")).resolve()
        if candidate.exists() and candidate.is_file():
            return candidate
    return None


def _extract_voice_samples(*, source_video: Path, scenes: list[dict[str, Any]], work_dir: Path) -> dict[str, list[Path]]:
    sample_dir = work_dir / "voice_match_samples"
    sample_dir.mkdir(parents=True, exist_ok=True)
    by_speaker: dict[str, list[Path]] = {"peter": [], "stewie": []}
    for index, scene in enumerate(scenes):
        speaker = str(scene.get("speaker") or "").strip().lower()
        if speaker not in by_speaker or len(by_speaker[speaker]) >= 3:
            continue
        duration = max(0.0, float(scene.get("duration") or 0.0))
        start = max(0.0, float(scene.get("start") or 0.0))
        segments = list(scene.get("sourceSegments") or [])
        if segments:
            longest = max(segments, key=lambda item: float(item.get("duration") or 0.0))
            start = max(0.0, float(longest.get("start") or start))
            duration = max(duration, float(longest.get("duration") or 0.0))
        if duration < 0.8:
            continue
        duration = min(duration, 4.5)
        target = sample_dir / f"{speaker}_{len(by_speaker[speaker]) + 1}_{index:02d}.mp3"
        completed = subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-ss",
                f"{start:.3f}",
                "-t",
                f"{duration:.3f}",
                "-i",
                str(source_video),
                "-vn",
                "-ac",
                "1",
                "-ar",
                "24000",
                "-b:a",
                "64k",
                str(target),
            ],
            capture_output=True,
            text=True,
        )
        if completed.returncode == 0 and target.exists() and target.stat().st_size > 1000:
            by_speaker[speaker].append(target)
    return by_speaker


def _vectorengine_voice_match(samples: dict[str, list[Path]]) -> tuple[dict[str, str], dict[str, float], dict[str, str], str]:
    content: list[dict[str, Any]] = [{
        "type": "text",
        "text": (
            "You are matching reference character voices to fixed TTS voice profiles. "
            "Return strict JSON only with keys voiceBySpeaker, confidence, notes. "
            "Allowed peter profiles: peter_classic, peter_gravel, peter_fast, peter_dry. "
            "Allowed stewie profiles: stewie_classic, stewie_snark, stewie_bright, stewie_deadpan. "
            "Pick the closest profile by pace, pitch, energy, dryness, and delivery style. "
            "If uncertain, use lower confidence but still pick one."
        ),
    }]
    for speaker, paths in samples.items():
        for index, path in enumerate(paths[:3], start=1):
            raw = base64.b64encode(path.read_bytes()).decode("ascii")
            content.append({"type": "text", "text": f"{speaker} sample {index}"})
            content.append({"type": "input_audio", "input_audio": {"data": raw, "format": "mp3"}})
    endpoints = [
        ("vector", "https://api.vectorengine.ai/v1", _projectx_secret("vectorengine_api_key.txt")),
        ("comfly", "https://ai.comfly.chat/v1", _projectx_secret("comfly_api_key.txt")),
    ]
    models = [
        model.strip()
        for model in os.environ.get("VOICE_MATCH_MODELS", "gemini-3-flash-preview,gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview").split(",")
        if model.strip()
    ]
    errors: list[str] = []
    response_payload: dict[str, Any] | None = None
    used_model = ""
    for provider, base_url, api_key in endpoints:
        if not api_key:
            errors.append(f"{provider}: missing api key")
            continue
        for model in models:
            payload = {"model": model, "temperature": 0, "messages": [{"role": "user", "content": content}]}
            request = urllib.request.Request(
                f"{base_url.rstrip('/')}/chat/completions",
                data=json.dumps(payload).encode("utf-8"),
                method="POST",
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            )
            try:
                with urllib.request.urlopen(request, timeout=120) as response:
                    response_payload = json.loads(response.read().decode("utf-8"))
                used_model = f"{provider}:{model}"
                break
            except urllib.error.HTTPError as exc:
                body = exc.read().decode("utf-8", errors="replace")
                errors.append(f"{provider}:{model} HTTP {exc.code}: {body[:240]}")
            except (urllib.error.URLError, socket.timeout, TimeoutError) as exc:
                errors.append(f"{provider}:{model}: {exc}")
        if response_payload is not None:
            break
    if response_payload is None:
        raise RuntimeError("Voice match failed across providers: " + " | ".join(errors))
    raw_text = str((((response_payload.get("choices") or [{}])[0].get("message") or {}).get("content") or "")).strip()
    start = raw_text.find("{")
    end = raw_text.rfind("}")
    parsed = json.loads(raw_text[start : end + 1] if start >= 0 and end > start else raw_text)
    raw_voice_by_speaker = parsed.get("voiceBySpeaker") if isinstance(parsed, dict) else {}
    raw_confidence = parsed.get("confidence") if isinstance(parsed, dict) else {}
    raw_notes = parsed.get("notes") if isinstance(parsed, dict) else {}
    voice_by_speaker = dict(raw_voice_by_speaker) if isinstance(raw_voice_by_speaker, dict) else {}
    confidence = dict(raw_confidence) if isinstance(raw_confidence, dict) else {}
    notes = dict(raw_notes) if isinstance(raw_notes, dict) else {}
    result = {
        "peter": str(voice_by_speaker.get("peter") or "peter_classic"),
        "stewie": str(voice_by_speaker.get("stewie") or "stewie_classic"),
    }
    for speaker, allowed in {"peter": {"peter_classic", "peter_gravel", "peter_fast", "peter_dry"}, "stewie": {"stewie_classic", "stewie_snark", "stewie_bright", "stewie_deadpan"}}.items():
        if result[speaker] not in allowed:
            result[speaker] = "peter_classic" if speaker == "peter" else "stewie_classic"
    return result, {k: float(confidence.get(k) or 0.0) for k in ("peter", "stewie")}, {k: str(notes.get(k) or "") for k in ("peter", "stewie")}, used_model


def _extract_summary_from_row(row) -> dict[str, str]:
    work_dir = Path(str(row["work_dir"] or "")).resolve() if str(row["work_dir"] or "").strip() else None
    report_path = None
    case_video = None
    negative_profile = None
    if work_dir and work_dir.exists():
        reports = sorted(work_dir.glob("**/*_v1_precise_report.json"), key=lambda item: item.stat().st_mtime, reverse=True)
        if reports:
            report_path = reports[0]
            try:
                report_payload = json.loads(report_path.read_text(encoding="utf-8"))
                artifacts = dict(report_payload.get("artifacts") or {})
                selected_video = str(artifacts.get("selected_video") or "").strip()
                if selected_video:
                    candidate = Path(selected_video)
                    if candidate.exists():
                        case_video = candidate
                neg = str(artifacts.get("negative_profile") or "").strip()
                if neg:
                    candidate = Path(neg)
                    if candidate.exists():
                        negative_profile = candidate
            except Exception:
                report_path = None
        if case_video is None:
            videos = sorted(work_dir.glob("**/*_full_video_case_v4_precise.mp4"), key=lambda item: item.stat().st_mtime, reverse=True)
            if videos:
                case_video = videos[0]
        if negative_profile is None:
            profiles = sorted(work_dir.glob("**/*_negative_profile.json"), key=lambda item: item.stat().st_mtime, reverse=True)
            if profiles:
                negative_profile = profiles[0]
    case_plan = case_video.with_suffix(".plan.json") if case_video and case_video.with_suffix(".plan.json").exists() else None
    return {
        "original": str(row["original_path"] or ""),
        "video": str(case_video or row["final_path"] or ""),
        "plan": str(case_plan or ""),
        "negative_profile": str(negative_profile or ""),
        "report": str(report_path or ""),
        "run_dir": str(report_path.parent if report_path else work_dir or ""),
    }


def _exclusive_job_is_recently_alive(row) -> bool:
    """A Node-claimed exclusive job leaves no local process for
    ``_job_has_live_process`` to find; its liveness proof is a fresh
    ``updated_at`` (bumped by /progress and the per-job /heartbeat).
    Requeueing a live one from batch-action 'start' would double-claim — and
    double-spend — the same job."""
    if str(_worker_row_value(row, "pipeline", "") or "") != "exclusive":
        return False
    raw_updated_at = str(_worker_row_value(row, "updated_at", "") or "").strip()
    if not raw_updated_at:
        return False
    try:
        normalized = raw_updated_at[:-1] + "+00:00" if raw_updated_at.endswith("Z") else raw_updated_at
        updated_at = datetime.fromisoformat(normalized)
        if updated_at.tzinfo is None:
            updated_at = updated_at.replace(tzinfo=timezone.utc)
        age_sec = (datetime.now(timezone.utc) - updated_at.astimezone(timezone.utc)).total_seconds()
    except Exception:
        # An unreadable timestamp must fail safe: assume the worker is alive
        # rather than risk a duplicate claim of a paid render.
        return True
    return age_sec < 180.0


def _job_has_live_process(job_id: str) -> bool:
    try:
        completed = subprocess.run(
            ["ps", "-Ao", "pid,command"],
            capture_output=True,
            text=True,
            timeout=5,
        )
    except Exception:
        return False
    if completed.returncode != 0:
        return False
    markers = (
        "run_v1_precise_pipeline.py",
        "run_full_video_plan_once.py",
        "run_full_video_final_qa.py",
        "run_proven_pipeline.py",
        "run_post_extract_finalize.py",
    )
    for line in (completed.stdout or "").splitlines():
        if job_id in line and any(marker in line for marker in markers):
            return True
    return False


def _build_editor_state_async(job_id: str) -> None:
    try:
        row = get_job_row(job_id)
        if row is None:
            return
        summary = _extract_summary_from_row(row)
        report_path = Path(str(summary.get("report") or ""))
        if not report_path.exists():
            return
        editor_state = build_reference_soft_ad_editor_state(row=row, extract_summary=summary)
        case_video = Path(str(summary.get("video") or ""))
        update_job(
            job_id,
            {
                "status": "COMPLETED",
                "phase": "Draft ready to edit",
                "progress": 100,
                "final_path": None,
                "preview_url": None,
                "output_label": f"{row['title']} · soft ad draft",
                "editor_state_json": json.dumps(editor_state, ensure_ascii=False),
                "error_message": None,
            },
        )
    finally:
        with EDITOR_SYNC_LOCK:
            EDITOR_SYNC_IN_FLIGHT.discard(job_id)


def _sync_job_from_disk(row) -> None:
    job_id = str(row["id"])
    work_dir_value = str(row["work_dir"] or "").strip()
    if not work_dir_value:
        return
    work_dir = Path(work_dir_value)
    if not work_dir.exists():
        return

    original_path = Path(str(row["original_path"] or "")).resolve() if str(row["original_path"] or "").strip() else None
    stem = original_path.stem if original_path and original_path.exists() else ""
    run_dir = work_dir / "proven_runtime" / job_id
    if not stem or not run_dir.exists():
        return

    if _job_has_live_process(job_id):
        from .pipeline import detect_proven_extract_status

        phase, suggested_progress = detect_proven_extract_status(run_dir, stem)
        update_job(
            job_id,
            {
                "status": "PROCESSING",
                "phase": phase,
                "progress": max(int(row["progress"] or 0), int(suggested_progress)),
                "error_message": None,
            },
        )
        return

    summary = _extract_summary_from_row(row)
    report_path = Path(str(summary.get("report") or ""))
    if not report_path.exists():
        return

    if str(row["project_mode"] or "growth") == "ad" and not str(row["editor_state_json"] or "").strip():
        with EDITOR_SYNC_LOCK:
            if job_id in EDITOR_SYNC_IN_FLIGHT:
                return
            EDITOR_SYNC_IN_FLIGHT.add(job_id)
        update_job(
            job_id,
            {
                "status": "PROCESSING",
                "phase": "Preparing edit draft",
                "progress": max(int(row["progress"] or 0), 96),
                "error_message": None,
            },
        )
        threading.Thread(target=_build_editor_state_async, args=(job_id,), daemon=True).start()


def _configured_remote_worker_token() -> str:
    return os.getenv("CODEX_REMOTE_WORKER_TOKEN", "").strip()


def _has_valid_remote_worker_token(token: str | None) -> bool:
    expected = _configured_remote_worker_token()
    if not expected:
        return False
    candidate = str(token or "").strip()
    return bool(candidate and hmac.compare_digest(candidate, expected))


def _configured_web_proxy_token() -> str:
    return os.getenv("WORKER_PROXY_TOKEN", "").strip()


def _has_valid_web_proxy_token(token: str | None) -> bool:
    expected = _configured_web_proxy_token()
    if not expected:
        return False
    candidate = str(token or "").strip()
    return bool(candidate and hmac.compare_digest(candidate, expected))


def _is_loopback_client_host(host: str | None) -> bool:
    if not host:
        return False
    normalized = host.strip()
    if normalized.lower() == "localhost":
        return True
    if normalized.startswith("[") and normalized.endswith("]"):
        normalized = normalized[1:-1]
    try:
        address = ipaddress.ip_address(normalized)
    except ValueError:
        return False
    if address.is_loopback:
        return True
    ipv4_mapped = getattr(address, "ipv4_mapped", None)
    return bool(ipv4_mapped and ipv4_mapped.is_loopback)


def _video_worker_access_denial_reason(
    path: str,
    client_host: str | None,
    worker_token: str | None,
    web_proxy_token: str | None,
) -> str | None:
    # Keep the liveness endpoint usable by local supervision and nginx. It is
    # deliberately read-only and exposes no job or artifact data.
    if path == "/api/health":
        return None
    if path.startswith("/api/worker/"):
        if _has_valid_remote_worker_token(worker_token):
            return None
        if _configured_remote_worker_token():
            return "Remote worker API access requires a valid token."
        return "Remote worker API is not configured."

    # On a deployed VPS WORKER_PROXY_TOKEN is configured. From that point on,
    # even a 127.0.0.1 peer (including nginx) must authenticate: socket source
    # and Host are routing facts, never authorization signals.
    if _configured_web_proxy_token():
        if _has_valid_web_proxy_token(web_proxy_token):
            return None
        return "Video worker access requires a valid proxy token."
    if _is_loopback_client_host(client_host):
        return None
    return "Remote video worker access is limited to localhost."


app = FastAPI(title="Codex Video")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[],
    allow_origin_regex=LOCAL_CORS_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.middleware("http")
async def video_worker_access_middleware(request, call_next):
    if request.url.path in {HARD_AD_DIRECT_UPLOAD_PATH, SOURCE_DIRECT_UPLOAD_PATH}:
        source_upload = request.url.path == SOURCE_DIRECT_UPLOAD_PATH
        upload_label = "Source" if source_upload else "Hard-ad"
        origin = _direct_upload_allowed_origin(request.headers.get("origin"))
        if not origin:
            return JSONResponse(
                {"error": f"{upload_label} direct upload origin is not allowed."},
                status_code=403,
                headers={"Cache-Control": "no-store", "Vary": "Origin"},
            )

        if request.method.upper() == "OPTIONS":
            requested_method = request.headers.get("access-control-request-method", "").upper()
            requested_headers = {
                item.strip().lower()
                for item in request.headers.get("access-control-request-headers", "").split(",")
                if item.strip()
            }
            if requested_method != "PUT" or "authorization" not in requested_headers or not requested_headers.issubset(
                {"authorization", "content-type"}
            ):
                return JSONResponse(
                    {"error": f"{upload_label} direct upload preflight is invalid."},
                    status_code=403,
                    headers=_direct_upload_cors_headers(origin),
                )
            return Response(status_code=204, headers=_direct_upload_cors_headers(origin, preflight=True))

        if request.method.upper() != "PUT":
            return JSONResponse(
                {"error": f"{upload_label} direct upload requires PUT."},
                status_code=405,
                headers={**_direct_upload_cors_headers(origin), "Allow": "PUT, OPTIONS"},
            )

        raw_content_length = request.headers.get("content-length", "").strip()
        try:
            content_length = int(raw_content_length)
        except (TypeError, ValueError):
            content_length = None
        try:
            verify_ticket = verify_source_upload_ticket if source_upload else verify_hard_ad_upload_ticket
            claims = verify_ticket(
                request.headers.get("authorization", ""),
                request_origin=origin,
                content_type=request.headers.get("content-type", ""),
                content_length=content_length,
            )
        except DirectUploadTicketError as exc:
            return JSONResponse(
                {"error": str(exc)},
                status_code=401,
                headers=_direct_upload_cors_headers(origin),
            )

        required_bytes = int(claims["fileBytes"])
        upload_dir = UPLOADS_DIR if source_upload else HARD_ADS_DIR
        upload_dir.mkdir(parents=True, exist_ok=True)
        disk_reserve_bytes = _env_int(
            "SOURCE_UPLOAD_MIN_FREE_DISK_BYTES" if source_upload else "HARD_AD_UPLOAD_MIN_FREE_DISK_BYTES",
            10_000_000_000,
            0,
            1_000_000_000_000,
        )
        if int(shutil.disk_usage(upload_dir).free) < required_bytes + disk_reserve_bytes:
            return JSONResponse(
                {"error": f"{upload_label} upload is unavailable because the video server disk reserve is low."},
                status_code=507,
                headers=_direct_upload_cors_headers(origin),
            )
        try:
            claimed = claim_direct_upload_ticket(
                str(claims["jti"]),
                SOURCE_UPLOAD_SCOPE if source_upload else HARD_AD_UPLOAD_SCOPE,
                int(claims["exp"]),
                now_epoch=int(time.time()),
                file_bytes=required_bytes,
            )
        except DirectUploadQuotaError:
            return JSONResponse(
                {"error": f"The daily {upload_label.lower()} upload safety quota has been reached."},
                status_code=429,
                headers={**_direct_upload_cors_headers(origin), "Retry-After": "3600"},
            )
        if not claimed:
            return JSONResponse(
                {"error": f"{upload_label} upload ticket has already been used."},
                status_code=409,
                headers=_direct_upload_cors_headers(origin),
            )

        if source_upload:
            request.state.source_upload_claims = claims
        else:
            request.state.hard_ad_upload_claims = claims
        response = await call_next(request)
        for name, value in _direct_upload_cors_headers(origin).items():
            response.headers[name] = value
        return response

    client_host = request.client.host if request.client else None
    denial_reason = _video_worker_access_denial_reason(
        request.url.path,
        client_host,
        request.headers.get("x-worker-token"),
        request.headers.get("x-parkourforge-worker-proxy-token"),
    )
    if denial_reason:
        return JSONResponse({"detail": denial_reason}, status_code=403)
    return await call_next(request)


@app.on_event("startup")
def startup() -> None:
    init_db()
    STATIC_DIR.mkdir(parents=True, exist_ok=True)
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)
    MEDIA_LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
    HARD_ADS_DIR.mkdir(parents=True, exist_ok=True)
    CHARACTER_UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    SOFT_AD_LEARNING_DIR.mkdir(parents=True, exist_ok=True)
    ensure_media_library()
    ensure_hard_ads()
    from .config import PAGE_CAPTURES_DIR, PAGE_CLIPS_DIR

    PAGE_CAPTURES_DIR.mkdir(parents=True, exist_ok=True)
    PAGE_CLIPS_DIR.mkdir(parents=True, exist_ok=True)
    cleanup_runtime_storage(dry_run=False, clean_completed=False, clean_orphans=True, ignore_root_grace=False)
    if str(os.getenv("CODEX_DISABLE_LOCAL_WORKERS", "")).strip().lower() not in {"1", "true", "yes", "on"}:
        start_worker()


@app.get("/", response_class=HTMLResponse)
def index() -> str:
    return (
        "<!doctype html><html><head><meta charset='utf-8'>"
        "<title>CreatorForge Remix API</title></head>"
        "<body style='font-family: system-ui; padding: 32px;'>"
        "<h1>CreatorForge Remix API</h1>"
        "<p>This port serves the Remix API. Open the product at "
        "<a href='http://127.0.0.1:3000/remix'>http://127.0.0.1:3000/remix</a>.</p>"
        "</body></html>"
    )


@app.get("/editor", response_class=HTMLResponse)
def editor_page() -> str:
    return (STATIC_DIR / "editor.html").read_text(encoding="utf-8")


@app.get("/api/health")
def health() -> dict[str, bool]:
    return {"ok": True}


def _remix_source_refresh_snapshot() -> dict[str, Any]:
    persistent = remix_source_refresh_summary()
    with REMIX_SOURCE_REFRESH_STATE_LOCK:
        snapshot = dict(REMIX_SOURCE_REFRESH_STATE)
    snapshot["startedAt"] = snapshot.get("startedAt") or persistent.get("lastStartedAt")
    snapshot["completedAt"] = snapshot.get("completedAt") or persistent.get("lastCompletedAt")
    snapshot["nextAllowedAt"] = persistent.get("nextAllowedAt")
    snapshot["attemptsToday"] = persistent.get("attemptsToday", 0)
    raw_error = snapshot.get("error") or persistent.get("lastError")
    snapshot["error"] = (
        "Source discovery failed and will retry after the protected cooldown."
        if raw_error
        else None
    )
    raw_errors_by_author = snapshot.get("errorsByAuthor")
    if isinstance(raw_errors_by_author, dict):
        snapshot["errorsByAuthor"] = {
            str(key): "refresh_failed" for key in raw_errors_by_author
        }
    return snapshot


def _remix_source_catalog_is_stale(summary: dict[str, Any]) -> bool:
    if int(summary.get("total") or 0) <= 0:
        return True
    raw = str(summary.get("lastRefreshedAt") or "").strip()
    if not raw:
        return True
    try:
        refreshed_at = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        age_seconds = (datetime.now(timezone.utc) - refreshed_at.astimezone(timezone.utc)).total_seconds()
    except Exception:
        return True
    refresh_hours = _env_int("REMIX_SOURCE_REFRESH_HOURS", 24, 1, 24 * 30)
    return age_seconds >= refresh_hours * 3600


def _run_remix_source_refresh() -> None:
    try:
        result = discover_ranked_remix_sources(
            fetch_limit_per_author=_env_int("REMIX_SOURCE_FETCH_LIMIT_PER_AUTHOR", 60, 1, 200),
            per_author_limit=_env_int("REMIX_SOURCE_TOP_PER_AUTHOR", 10, 1, 30),
            minimum_primary_metric=_env_int("REMIX_SOURCE_MIN_VIEWS", 30_000, 0, 2_000_000_000),
            global_limit=_env_int("REMIX_SOURCE_CATALOG_LIMIT", 60, 1, 120),
            used_source_keys=used_remix_source_keys(),
        )
        source_rows = [dict(item) for item in result.get("sources") or [] if isinstance(item, dict)]
        if int(result.get("fetchedCount") or 0) <= 0:
            errors = dict(result.get("errors") or {})
            detail = "; ".join(str(value) for value in errors.values() if str(value).strip())
            raise RuntimeError(detail or "Instagram discovery returned no Reel records.")
        if int(result.get("normalizedCount") or 0) <= 0:
            raise RuntimeError("Instagram discovery returned records in an unsupported format.")
        upsert_remix_source_catalog(source_rows)
        finish_remix_source_refresh_attempt(
            now_epoch=int(time.time()),
            next_attempt_seconds=_env_int("REMIX_SOURCE_REFRESH_HOURS", 24, 1, 24 * 30) * 3600,
            error=None,
        )
        with REMIX_SOURCE_REFRESH_STATE_LOCK:
            REMIX_SOURCE_REFRESH_STATE.update(
                {
                    "refreshing": False,
                    "completedAt": now_iso(),
                    "error": None,
                    "errorsByAuthor": dict(result.get("errors") or {}),
                    "fetchedCount": int(result.get("fetchedCount") or 0),
                    "sourceCount": len(source_rows),
                }
            )
    except Exception as exc:
        error = f"{type(exc).__name__}: {exc}"
        finish_remix_source_refresh_attempt(
            now_epoch=int(time.time()),
            next_attempt_seconds=_env_int("REMIX_SOURCE_REFRESH_FAILURE_RETRY_MINUTES", 60, 5, 24 * 60) * 60,
            error=error,
        )
        with REMIX_SOURCE_REFRESH_STATE_LOCK:
            REMIX_SOURCE_REFRESH_STATE.update(
                {
                    "refreshing": False,
                    "completedAt": now_iso(),
                    "error": error,
                }
            )


def _start_remix_source_refresh() -> bool:
    with REMIX_SOURCE_REFRESH_STATE_LOCK:
        if bool(REMIX_SOURCE_REFRESH_STATE.get("refreshing")):
            return False
        reserved = begin_remix_source_refresh_attempt(
            now_epoch=int(time.time()),
            retry_after_seconds=_env_int(
                "REMIX_SOURCE_REFRESH_FAILURE_RETRY_MINUTES", 60, 5, 24 * 60
            ) * 60,
            max_attempts_per_day=_env_int("REMIX_SOURCE_MAX_PAID_RUNS_PER_DAY", 2, 1, 6),
        )
        if not reserved:
            return False
        REMIX_SOURCE_REFRESH_STATE.update(
            {
                "refreshing": True,
                "startedAt": now_iso(),
                "completedAt": None,
                "error": None,
                "errorsByAuthor": {},
                "fetchedCount": 0,
                "sourceCount": 0,
            }
        )
    threading.Thread(target=_run_remix_source_refresh, name="remix-source-refresh", daemon=True).start()
    return True


def _remix_source_response(limit: int, *, auto_refresh: bool) -> dict[str, Any]:
    # GET is cache-only. Paid Apify work is started exclusively by the POST
    # route, which is protected by a persistent cooldown and daily run budget.
    _ = auto_refresh
    catalog_summary = remix_source_catalog_summary()
    return {
        "ok": True,
        "sources": list_available_remix_sources(limit),
        "profiles": [f"https://www.instagram.com/{handle}/" for handle in REMIX_INSTAGRAM_SOURCE_HANDLES],
        "catalog": catalog_summary,
        "catalogStale": _remix_source_catalog_is_stale(catalog_summary),
        **_remix_source_refresh_snapshot(),
    }


@app.get("/api/remix/sources")
def remix_source_catalog(limit: int = Query(24, ge=1, le=100), autoRefresh: bool = Query(False)) -> dict[str, Any]:
    return _remix_source_response(limit, auto_refresh=autoRefresh)


@app.post("/api/remix/sources/refresh")
def refresh_remix_source_catalog(limit: int = Query(24, ge=1, le=100)) -> JSONResponse:
    started = _start_remix_source_refresh()
    payload = _remix_source_response(limit, auto_refresh=False)
    payload["started"] = started
    return JSONResponse(payload, status_code=202 if started else 200)


@app.get("/api/remix/daily/jobs")
def daily_remix_jobs(startDay: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$")) -> dict[str, Any]:
    return {
        "jobs": [row_to_job(row) for row in list_daily_remix_job_rows(startDay)],
    }


@app.get("/api/remix/daily/packs")
def daily_remix_packs(startDay: str = Query(..., pattern=r"^\d{4}-\d{2}-\d{2}$")) -> dict[str, Any]:
    packs = list_daily_remix_pack_manifests(startDay)
    ready = sum(bool(pack["ready"]) for pack in packs)
    completed_videos = sum(
        min(int(pack["target"]), int(pack["completed"]))
        for pack in packs
    )
    terminal_completed_videos = sum(
        min(int(pack["target"]), int(pack["terminalCompleted"]))
        for pack in packs
    )
    return {
        "contractVersion": 2,
        "dailyTargetPacks": 8,
        "dailyTargetVideos": 520,
        "packs": packs,
        "summary": {
            "trackedPacks": len(packs),
            "readyPacks": ready,
            "terminalCompletedVideos": terminal_completed_videos,
            "deliverableCompletedVideos": completed_videos,
            "completedVideos": completed_videos,
            "deliveryPendingVideos": sum(
                int(pack["deliveryPending"]) for pack in packs
            ),
            "deliveryRejectedVideos": sum(
                int(pack["deliveryRejected"]) for pack in packs
            ),
            "deliveryPendingPacks": sum(
                pack["status"] == "delivery_pending" for pack in packs
            ),
            "blockedPacks": sum(
                pack["status"] in {"blocked", "delivery_blocked"}
                for pack in packs
            ),
            "successDeficit": sum(int(pack["successDeficit"]) for pack in packs),
        },
    }


def _preflight_check(check_id: str, label: str, ok: bool, required: bool, message: str) -> dict[str, Any]:
    return {
        "id": check_id,
        "label": label,
        "ok": ok,
        "required": required,
        "message": message,
    }


def _local_asr_available() -> bool:
    if ASR_PYTHON.exists():
        try:
            result = subprocess.run(
                [
                    str(ASR_PYTHON),
                    "-c",
                    "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('faster_whisper') else 1)",
                ],
                check=False,
                capture_output=True,
                text=True,
                timeout=10,
            )
            return result.returncode == 0
        except Exception:
            return False
    return importlib.util.find_spec("faster_whisper") is not None


def _remix_preflight_payload(request: JobCreateRequest) -> dict[str, Any]:
    env_values = _read_env_values(ENV_FILE)
    provider_base = env_values.get("HEYTOKEN_API_BASE", "") or os.getenv("HEYTOKEN_API_BASE", "")
    provider_key = env_values.get("HEYTOKEN_API_KEY", "") or os.getenv("HEYTOKEN_API_KEY", "")
    local_asr_ready = _local_asr_available()
    selected_character_ids = [str(item).strip() for item in request.selectedCharacterIds if str(item).strip()]
    available_characters = {str(item["id"]): item for item in _all_character_options()}
    unknown_character_ids = [item for item in selected_character_ids if item not in available_characters]
    valid_character_ids = [item for item in selected_character_ids if item in available_characters]
    left_count = sum(1 for item in valid_character_ids if available_characters[item].get("slot") == "left")
    right_count = sum(1 for item in valid_character_ids if available_characters[item].get("slot") == "right")
    valid_character_pair = len(valid_character_ids) == 2 and not unknown_character_ids and left_count == 1 and right_count == 1
    selected_hard_ad_id = str(request.hardAdId or "").strip()
    hard_ad_ready = True
    hard_ad_message = "No hard ad is selected; only the source video will be remixed."
    if selected_hard_ad_id:
        try:
            _validated_hard_ad_id(selected_hard_ad_id)
            hard_ad_message = "The selected hard ad will be included in the Remix input."
        except HTTPException as exc:
            hard_ad_ready = False
            hard_ad_message = str(exc.detail)
    backgrounds = background_source_summary()
    wants_soft_ad = str(request.projectMode or "growth") == "ad"
    has_soft_ad_brief = bool(
        request.productName.strip()
        and (request.productSummary.strip() or request.productUrl.strip())
    )

    checks = [
        _preflight_check(
            "source-videos",
            "Source videos",
            len(request.sourceVideos) > 0,
            True,
            "At least one source video is selected." if request.sourceVideos else "Add or select at least one source video.",
        ),
        _preflight_check(
            "characters",
            "Character tracks",
            valid_character_pair,
            True,
            "One left character track and one Peter appearance are selected."
            if valid_character_pair
            else "Select one left character track and one Peter appearance.",
        ),
        _preflight_check(
            "hard-ad",
            "Hard ad",
            hard_ad_ready,
            True,
            hard_ad_message,
        ),
        _preflight_check(
            "soft-ad-brief",
            "Soft Ad brief",
            (not wants_soft_ad) or has_soft_ad_brief,
            wants_soft_ad,
            (
                "Soft Ad is not selected; no product details are needed."
                if not wants_soft_ad
                else "Product name plus a summary or product URL are set."
                if has_soft_ad_brief
                else "Add a product name and either a product summary or product URL before queueing Soft Ad."
            ),
        ),
        _preflight_check(
            "variant-count",
            "Variant count",
            1 <= int(request.variantCount) <= 100,
            True,
            "Variant count is within the local worker range."
            if 1 <= int(request.variantCount) <= 100
            else "Use 1-100 variants per source.",
        ),
        _preflight_check(
            "ffmpeg",
            "FFmpeg",
            bool(shutil.which("ffmpeg")) and bool(shutil.which("ffprobe")),
            True,
            "FFmpeg and ffprobe are available."
            if bool(shutil.which("ffmpeg")) and bool(shutil.which("ffprobe"))
            else "Install ffmpeg and ffprobe before running Remix jobs.",
        ),
        _preflight_check(
            "local-asr",
            "Local ASR",
            local_asr_ready,
            True,
            "faster-whisper is available for local subtitle timing."
            if local_asr_ready
            else "Install video worker requirements again: .venv/bin/pip install -r services/video-worker/requirements.txt",
        ),
        _preflight_check(
            "provider-env",
            "Gemini configuration",
            bool(provider_base and provider_key),
            True,
            "Gemini API settings are configured; live quota is shown in Settings and checked when generation starts."
            if bool(provider_base and provider_key)
            else "HEYTOKEN_API_BASE and HEYTOKEN_API_KEY are missing from the root .env.local.",
        ),
        _preflight_check(
            "minecraft-backgrounds",
            "Minecraft backgrounds",
            bool(backgrounds.get("ok")),
            True,
            str(backgrounds.get("message") or ""),
        ),
        _preflight_check(
            "proven-pipeline",
            "Precise video pipeline",
            RUN_PROVEN_PIPELINE.exists(),
            True,
            "Precise video pipeline is present."
            if RUN_PROVEN_PIPELINE.exists()
            else f"Missing precise video pipeline: {RUN_PROVEN_PIPELINE}",
        ),
        _preflight_check(
            "source-admissibility",
            "Source safety gate",
            RUN_REMIX_SOURCE_ADMISSIBILITY.exists(),
            True,
            (
                "The source will be tested before the rest of the batch starts."
                if int(request.variantCount or 1) > 1
                else "The source will be tested before the full render starts."
            )
            if RUN_REMIX_SOURCE_ADMISSIBILITY.exists()
            else f"Missing source safety gate: {RUN_REMIX_SOURCE_ADMISSIBILITY}",
        ),
        _preflight_check(
            "instagram-downloader",
            "Source downloader",
            DOWNLOAD_INSTAGRAM_REEL.exists(),
            True,
            "Source downloader is present."
            if DOWNLOAD_INSTAGRAM_REEL.exists()
            else f"Missing source downloader: {DOWNLOAD_INSTAGRAM_REEL}",
        ),
    ]
    blocking_issues = [str(check["message"]) for check in checks if check["required"] and not check["ok"]]
    return {
        "ok": len(blocking_issues) == 0,
        "blockingIssues": blocking_issues,
        "checks": checks,
    }


@app.post("/api/remix/preflight")
def remix_preflight(request: JobCreateRequest) -> dict[str, Any]:
    return _remix_preflight_payload(request)


@app.post("/api/worker/heartbeat")
def worker_heartbeat(
    request: WorkerHeartbeatRequest,
    x_worker_token: str = Header(default="", alias="X-Worker-Token"),
) -> dict[str, Any]:
    _require_worker_token(x_worker_token)
    _record_worker_heartbeat(request)
    return {"ok": True, "serverTime": now_iso()}


@app.post("/api/worker/claim")
def worker_claim(
    request: WorkerClaimRequest,
    x_worker_token: str = Header(default="", alias="X-Worker-Token"),
) -> dict[str, Any]:
    _require_worker_token(x_worker_token)
    lane = request.lane if request.lane in {"any", "master", "variant", "soft_ad", "exclusive"} else "any"
    if lane == "exclusive" and exclusive_worker_count() <= 0:
        # A8: 0 closes the lane — queued exclusive jobs simply keep waiting.
        return {"ok": True, "claimed": False, "laneClosed": True, "serverTime": now_iso()}
    job_id = claim_next_queued_job(lane)
    if not job_id:
        return {"ok": True, "claimed": False, "serverTime": now_iso()}
    row = get_job_row(job_id)
    if row is None:
        return {"ok": True, "claimed": False, "serverTime": now_iso()}
    if str(_worker_row_value(row, "pipeline", "") or "") == "exclusive":
        # A1: the exclusive worker is a resident Node process on this host.
        # There is no source video to download or pre-append — the job carries
        # (or will author) its script/contract, so the remix source machinery
        # is skipped entirely.
        update_job(job_id, {"phase": f"Claimed by {request.workerId}", "progress": max(1, int(row["progress"] or 0))})
        return {
            "ok": True,
            "claimed": True,
            "serverTime": now_iso(),
            "job": _row_payload(get_job_row(job_id)),
        }
    source_original_url = ""
    try:
        source_original = _ensure_worker_source_original(row)
        if source_original:
            source_original_url = f"/api/worker/jobs/{job_id}/source-original"
    except Exception as exc:
        update_job(
            job_id,
            {
                "status": "FAILED",
                "phase": "Source Download failed",
                "progress": max(1, int(row["progress"] or 0)),
                "error_message": str(exc).strip()[:4000] or "Failed to prepare source video.",
            },
        )
        return {"ok": True, "claimed": False, "serverTime": now_iso()}
    update_job(job_id, {"phase": f"Claimed by {request.workerId}", "progress": max(1, int(row["progress"] or 0))})
    row = get_job_row(job_id)
    parent = None
    parent_bundle_url = ""
    parent_job_id = str(row["parent_job_id"] or "") if row is not None and "parent_job_id" in row.keys() else ""
    if parent_job_id:
        parent_row = get_job_row(parent_job_id)
        if parent_row is not None:
            parent = _row_payload(parent_row)
            parent_bundle_url = f"/api/worker/jobs/{parent_job_id}/bundle"
    return {
        "ok": True,
        "claimed": True,
        "serverTime": now_iso(),
        "job": _row_payload(row),
        "parentJob": parent,
        "parentBundleUrl": parent_bundle_url,
        "sourceOriginalUrl": source_original_url,
        "sourceOriginalPreappendedHardAd": row_has_preappended_hard_ad_source(
            row,
            job_id=job_id,
            work_dir=str(row["work_dir"] or "") if row is not None and "work_dir" in row.keys() else "",
        ),
    }


@app.post("/api/worker/jobs/{job_id}/progress")
def worker_job_progress(
    job_id: str,
    request: WorkerProgressRequest,
    x_worker_token: str = Header(default="", alias="X-Worker-Token"),
) -> dict[str, Any]:
    _require_worker_token(x_worker_token)
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    status = str(_worker_row_value(row, "status", ""))
    # A4: progress may only touch PROCESSING rows. The old unconditional
    # status='PROCESSING' overwrite let a straggler post resurrect a job the
    # operator had paused/stopped or that another path had already finalized.
    # The 409 doubles as the stop/pause signal for the remote exclusive worker,
    # which aborts its current phase on rejection (A1).
    if status != "PROCESSING":
        raise HTTPException(
            status_code=409,
            detail=f"Job is {status or 'not processing'}; progress update rejected.",
        )
    batch_day_key = str(request.batchDayKey or "").strip() or None
    # Same contract as the create endpoint: exclusive day grouping is UTC
    # YYYY-MM-DD everywhere (Q5/A9 — Library exday keys, jobs-page day groups).
    # A local-timezone date or full timestamp would silently corrupt grouping.
    if batch_day_key is not None and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", batch_day_key):
        raise HTTPException(status_code=400, detail="batchDayKey must be a UTC day (YYYY-MM-DD).")
    applied = update_job_progress_if_processing(
        job_id,
        phase=request.phase or None,
        progress=request.progress,
        script_json=(
            json.dumps(request.script, ensure_ascii=False) if request.script is not None else None
        ),
        contract_json=(
            json.dumps(request.contract, ensure_ascii=False) if request.contract is not None else None
        ),
        provenance_json=(
            json.dumps(request.provenance, ensure_ascii=False)
            if request.provenance is not None
            else None
        ),
        generate_post_intent=bool(request.generatePostIntent),
        batch_day_key=batch_day_key,
        preserve_remote_finalization=True,
    )
    if not applied:
        raise HTTPException(status_code=409, detail="Job is no longer processing; progress update rejected.")
    return {"ok": True, "status": "PROCESSING"}


@app.post("/api/worker/jobs/{job_id}/heartbeat")
def worker_job_heartbeat(
    job_id: str,
    request: WorkerHeartbeatRequest,
    x_worker_token: str = Header(default="", alias="X-Worker-Token"),
) -> dict[str, Any]:
    """Per-job liveness (A3): bumps ``updated_at`` only, independently of the
    progress channel, so a worker whose progress posts break does not present
    as staleness to the worker-lost/requeue sweeps."""
    _require_worker_token(x_worker_token)
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    applied = touch_processing_job(job_id)
    refreshed = get_job_row(job_id)
    return {
        "ok": True,
        "applied": applied,
        "status": str(_worker_row_value(refreshed, "status", "")),
        "phase": str(_worker_row_value(refreshed, "phase", "")),
        "serverTime": now_iso(),
    }


@app.post("/api/worker/jobs/{job_id}/upload")
def worker_job_upload(
    job_id: str,
    kind: str = Form(...),
    relativePath: str = Form(default=""),
    file: UploadFile = File(...),
    x_worker_token: str = Header(default="", alias="X-Worker-Token"),
) -> dict[str, Any]:
    _require_worker_token(x_worker_token)
    if get_job_row(job_id) is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    clean_kind = _safe_slug(kind, "artifact")
    fallback_name = Path(file.filename or f"{clean_kind}.bin").name
    relative = _safe_worker_relative(relativePath or fallback_name, fallback_name)
    target = _worker_uploads_dir() / job_id / clean_kind / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("wb") as handle:
        shutil.copyfileobj(file.file, handle)
    return {
        "ok": True,
        "kind": clean_kind,
        "serverPath": str(target),
        "relativePath": relative,
        "size": target.stat().st_size,
    }


@app.get("/api/worker/jobs/{job_id}/bundle")
def worker_job_bundle(
    job_id: str,
    x_worker_token: str = Header(default="", alias="X-Worker-Token"),
) -> FileResponse:
    _require_worker_token(x_worker_token)
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    uploaded = _worker_uploads_dir() / job_id / "bundle" / f"{job_id}_bundle.zip"
    if uploaded.exists():
        return FileResponse(uploaded, filename=uploaded.name)
    if not row["work_dir"]:
        raise HTTPException(status_code=404, detail="Job bundle not found.")
    work_dir = Path(str(row["work_dir"]))
    if not work_dir.exists():
        raise HTTPException(status_code=404, detail="Job bundle not found.")
    bundle = _zip_work_dir(job_id, work_dir)
    return FileResponse(bundle, filename=bundle.name)


@app.get("/api/worker/jobs/{job_id}/source-original")
def worker_job_source_original(
    job_id: str,
    x_worker_token: str = Header(default="", alias="X-Worker-Token"),
) -> FileResponse:
    _require_worker_token(x_worker_token)
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    source = _ensure_worker_source_original(row)
    if source is None or not source.exists():
        raise HTTPException(status_code=404, detail="Source original not found.")
    return FileResponse(source, filename=source.name)


@app.get("/api/worker/runtime-config")
def worker_runtime_config(
    x_worker_token: str = Header(default="", alias="X-Worker-Token"),
) -> dict[str, Any]:
    _require_worker_token(x_worker_token)
    return {"ok": True, **_worker_runtime_config_payload()}


def _complete_exclusive_worker_job(job_id: str, row: Any, request: WorkerCompleteRequest) -> dict[str, Any]:
    """Exclusive completion (A1): the resident Node worker renders onto this
    host's filesystem, so completion is a guarded status flip — no uploaded
    bundle, no remix finalize/contamination machinery, no library remix-sync.
    Artifact registration is the Node worker's job (render_artifacts store)."""
    status = str(_worker_row_value(row, "status", ""))
    if status == "COMPLETED":
        return {"ok": True, "idempotent": True, "job": row_to_job(row)}
    if status != "PROCESSING":
        # Terminal-state guard (A4): FAILED/PAUSED/QUEUED are the operator's
        # decision surface; a straggler completion must not undo it.
        raise HTTPException(
            status_code=409,
            detail=f"Exclusive job is {status or 'unknown'}; completion rejected.",
        )
    final_path_value = str(request.finalPath or "").strip()
    if not final_path_value:
        # A COMPLETED exclusive job is "Ready to post" — it must always point at
        # a real artifact for Node registration/library delivery to consume, so
        # an omitted finalPath is a worker bug, not an acceptable completion.
        raise HTTPException(
            status_code=400,
            detail="Exclusive completion requires finalPath (server-local absolute path).",
        )
    final_path = Path(final_path_value)
    if not final_path.is_file() or final_path.stat().st_size <= 0:
        raise HTTPException(
            status_code=400,
            detail="Exclusive final video path is missing or empty on the server.",
        )
    applied = complete_exclusive_job(
        job_id,
        phase=request.phase or "Ready to post",
        final_path=final_path_value,
    )
    if not applied:
        raise HTTPException(status_code=409, detail="Exclusive job is no longer processing; completion rejected.")
    return {"ok": True, "idempotent": False, "job": row_to_job(get_job_row(job_id))}


@app.post("/api/worker/jobs/{job_id}/complete")
def worker_job_complete(
    job_id: str,
    request: WorkerCompleteRequest,
    x_worker_token: str = Header(default="", alias="X-Worker-Token"),
) -> dict[str, Any]:
    _require_worker_token(x_worker_token)
    precheck_row = get_job_row(job_id)
    if precheck_row is not None and str(_worker_row_value(precheck_row, "pipeline", "") or "") == "exclusive":
        return _complete_exclusive_worker_job(job_id, precheck_row, request)
    with _remote_finalize_guard(job_id):
        row = get_job_row(job_id)
        if row is None:
            raise HTTPException(status_code=404, detail="Job not found.")
        if str(_worker_row_value(row, "status", "")) == "COMPLETED":
            return {"ok": True, "idempotent": True, "job": row_to_job(row)}
        if str(_worker_row_value(row, "status", "")) != "PROCESSING":
            raise HTTPException(
                status_code=409,
                detail=(
                    f"Job is {_worker_row_value(row, 'status', 'not processing')}; "
                    "late completion rejected."
                ),
            )
        if _remote_finalize_is_recent(row):
            raise HTTPException(status_code=409, detail="Remote job finalization is already in progress.")

        claimed = begin_remote_remix_finalization(
            job_id,
            phase=REMOTE_FINALIZE_PHASE,
        )
        if not claimed:
            latest = get_job_row(job_id)
            if latest is not None and str(_worker_row_value(latest, "status", "")) == "COMPLETED":
                return {"ok": True, "idempotent": True, "job": row_to_job(latest)}
            raise HTTPException(status_code=409, detail="Job state changed; late completion rejected.")
        staging_dir: Path | None = None
        failure_phase = "Remote finalize validation failed"
        try:
            final_path = _worker_uploaded_path(
                job_id,
                "final",
                request.finalUploadPath,
                missing_detail="Uploaded final video is missing.",
            )
            if not request.bundleUploadPath:
                raise HTTPException(status_code=400, detail="Uploaded worker bundle is required for completion.")
            bundle_path = _worker_uploaded_path(
                job_id,
                "bundle",
                request.bundleUploadPath,
                missing_detail="Uploaded bundle is missing.",
            )
            staging_dir = _extract_worker_bundle(job_id, bundle_path)
            _, uploaded_probe = _validate_remote_completion_receipt(
                job_id=job_id,
                worker_id=request.workerId,
                work_dir=staging_dir,
                final_path=final_path,
            )

            central_original_value = str(_worker_row_value(row, "original_path", "") or "").strip()
            central_original = Path(central_original_value) if central_original_value else None
            original_for_job = committed_creator_sanitized_source(
                job_id,
                staging_dir,
                unchanged_source=central_original,
            )
            manifest_candidate = staging_dir / "creator_contamination_manifest.json"
            contamination_manifest_for_job = manifest_candidate if manifest_candidate.exists() else None
            row_for_completion: Any = dict(row)
            row_for_completion["work_dir"] = str(staging_dir)
            if original_for_job is not None:
                row_for_completion["original_path"] = str(original_for_job)

            parent_job_id = str(_worker_row_value(row, "parent_job_id", "") or "")
            raw_source_identity = _worker_row_value(row, "source_identity_json", None)
            source_identity_declared = bool(
                raw_source_identity
                and (not isinstance(raw_source_identity, str) or raw_source_identity.strip())
            )
            resolved_source_handles = source_identity_handles(row)
            protected_source_identity = source_identity_declared and not parent_job_id
            if protected_source_identity and not resolved_source_handles:
                failure_phase = "Creator identity cleanup verification failed"
                raise HTTPException(
                    status_code=409,
                    detail="Remote job has invalid source-creator identity metadata.",
                )
            if protected_source_identity and original_for_job is None:
                failure_phase = "Creator identity cleanup verification failed"
                raise HTTPException(
                    status_code=409,
                    detail="Remote worker bundle is missing a valid creator-cleanup commit.",
                )
            if protected_source_identity and original_for_job is not None:
                try:
                    original_for_job.resolve().relative_to(staging_dir.resolve())
                except ValueError as exc:
                    failure_phase = "Creator identity cleanup verification failed"
                    raise HTTPException(
                        status_code=409,
                        detail="Remote creator-cleanup commit does not include its validated source video.",
                    ) from exc
            if original_for_job is None and parent_job_id:
                parent_row = get_job_row(parent_job_id)
                parent_original_value = str(_worker_row_value(parent_row, "original_path", "") or "") if parent_row else ""
                if parent_original_value:
                    parent_original = Path(parent_original_value)
                    if parent_original.exists():
                        original_for_job = parent_original

            failure_phase = "Hard Ad Failed" if row_hard_ad_id(row_for_completion) else "Remote finalize failed"
            final_for_job = _append_hard_ad_for_job(job_id, row_for_completion, final_path)
            failure_phase = "Remote finalize validation failed"
            finalized_probe = _validate_remote_finalized_output(
                final_for_job,
                uploaded_final_path=final_path,
                uploaded_probe=uploaded_probe,
                row=row_for_completion,
            )
            if not isinstance(finalized_probe, dict):
                finalized_probe = uploaded_probe

            original_relative: Path | None = None
            manifest_relative: Path | None = None
            if original_for_job is not None:
                try:
                    original_relative = original_for_job.resolve().relative_to(staging_dir.resolve())
                except ValueError:
                    original_relative = None
            if contamination_manifest_for_job is not None:
                manifest_relative = contamination_manifest_for_job.relative_to(staging_dir)

            if not update_job_progress_if_processing(
                job_id,
                phase=f"{REMOTE_FINALIZE_PHASE} promotion",
                progress=99,
            ):
                raise HTTPException(status_code=409, detail="Job state changed during remote finalization.")
            canonical_work_dir = _promote_worker_bundle(job_id, staging_dir)
            staging_dir = None
            if original_relative is not None:
                original_for_job = canonical_work_dir / original_relative
            if manifest_relative is not None:
                contamination_manifest_for_job = canonical_work_dir / manifest_relative

            completed = complete_remote_remix_finalization(
                job_id,
                phase=request.phase or "Ready to review",
                final_path=str(final_for_job),
                work_dir=str(canonical_work_dir),
                preview_url=f"/api/jobs/{job_id}/download",
                resolution=(
                    f"{int(finalized_probe['width'])}x{int(finalized_probe['height'])}"
                ),
                original_path=str(original_for_job) if original_for_job is not None else None,
                contamination_manifest_path=(
                    str(contamination_manifest_for_job)
                    if contamination_manifest_for_job is not None
                    else None
                ),
            )
            if not completed:
                raise HTTPException(status_code=409, detail="Job state changed; remote completion rejected.")
            handle_job_completed(job_id)
            return {"ok": True, "idempotent": False, "job": row_to_job(get_job_row(job_id))}
        except HTTPException as exc:
            _mark_remote_finalize_failed(
                job_id,
                phase=failure_phase,
                error=str(exc.detail),
            )
            raise
        except Exception as exc:
            _mark_remote_finalize_failed(
                job_id,
                phase=failure_phase,
                error=str(exc).strip() or "Remote finalize failed",
            )
            raise HTTPException(status_code=500, detail=f"Remote finalize failed: {exc}") from exc
        finally:
            if staging_dir is not None:
                shutil.rmtree(staging_dir, ignore_errors=True)


@app.post("/api/worker/jobs/{job_id}/fail")
def worker_job_fail(
    job_id: str,
    request: WorkerFailRequest,
    x_worker_token: str = Header(default="", alias="X-Worker-Token"),
) -> dict[str, Any]:
    _require_worker_token(x_worker_token)
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if str(_worker_row_value(row, "pipeline", "") or "") == "exclusive":
        status = str(_worker_row_value(row, "status", ""))
        phase = str(_worker_row_value(row, "phase", ""))
        # Terminal-state guards (A4): COMPLETED/FAILED stay as-is, and an
        # operator PAUSE outranks a straggler worker failure post. The guarded
        # UPDATE only moves PROCESSING → FAILED.
        applied = fail_exclusive_job(
            job_id,
            phase=request.phase or "Worker failed",
            error=request.error[:4000],
        )
        return {"ok": True, "ignored": not applied, "status": status, "phase": phase}
    with _remote_finalize_guard(job_id):
        row = get_job_row(job_id)
        if row is None:
            raise HTTPException(status_code=404, detail="Job not found.")
        status = str(_worker_row_value(row, "status", ""))
        phase = str(_worker_row_value(row, "phase", ""))
        if status != "PROCESSING" or _remote_finalize_phase_is_protected(phase):
            return {"ok": True, "ignored": True, "status": status, "phase": phase}
        applied = fail_remote_remix_if_processing(
            job_id,
            phase=request.phase or "Worker failed",
            error=request.error[:4000],
        )
        if not applied:
            latest = get_job_row(job_id)
            return {
                "ok": True,
                "ignored": True,
                "status": str(_worker_row_value(latest, "status", "")) if latest else "",
                "phase": str(_worker_row_value(latest, "phase", "")) if latest else "",
            }
        refund_failed_job_credits(job_id, "Refunded failed remote Remix job")
        parent_job_id = str(_worker_row_value(row, "parent_job_id", "") or "").strip()
        if parent_job_id:
            reconcile_declared_fanout(parent_job_id)
        return {"ok": True, "ignored": False}


@app.get("/api/bootstrap")
def bootstrap() -> dict[str, Any]:
    # Keep the initial UI load cheap. Disk/job recovery can touch large runtime
    # folders on external volumes, so doing it for every historical job here can
    # block /api/bootstrap and leave the Remix page with only fallback data.
    # A5.2 row cap: terminal history is pruned to the newest rows before the
    # jobs table absorbs 210 exclusive jobs/day; active jobs always survive the
    # cap so the deploy guard's queueSummary never undercounts.
    jobs = list_jobs(limit=_env_int("CODEX_BOOTSTRAP_MAX_JOBS", 500, 50, 10_000))
    # The queue UI only needs operational metadata. Script contracts,
    # provenance, and editor snapshots can be very large and have dedicated
    # endpoints for the views that need them. Shipping them for hundreds of
    # historical rows pushed /api/bootstrap beyond proxy response limits.
    for job in jobs:
        for field in ("script", "contract", "provenance", "editorState"):
            job.pop(field, None)
    characters = [
        {
            **item,
            "previewUrl": f"/api/characters/{item['id']}/preview",
        }
        for item in _all_character_options()
        if item.get("slot") != "left" or str(item.get("id") or "") in REMIX_SELECTABLE_STEWIE_IDS
    ]
    return {
        "user": get_user(),
        "jobs": jobs,
        "characters": characters,
        "subtitleTemplates": SUBTITLE_TEMPLATES,
        "subtitlePositions": SUBTITLE_POSITIONS,
        "projectModes": PROJECT_MODES,
        "videoStyles": VIDEO_STYLE_OPTIONS,
        "durationOptions": DURATION_OPTIONS,
        "scriptInputOptions": SCRIPT_INPUT_OPTIONS,
        "characterCast": characters,
        "characterArchetypes": [],
        "voiceEmotions": [],
        "mediaLibrary": list_media_library_assets(),
        "hardAds": list_hard_ads(),
    }


@app.post("/api/soft-ad-learning/runs")
def create_soft_ad_learning_run(request: SoftAdLearningRequest) -> dict[str, Any]:
    try:
        report = run_soft_ad_learning_task(request.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc).strip() or "Soft-ad learning failed.") from exc
    return {"ok": True, "report": report}


@app.get("/api/soft-ad-learning/reports")
def soft_ad_learning_reports() -> dict[str, Any]:
    return {"reports": list_soft_ad_learning_reports()}


@app.get("/api/soft-ad-learning/reports/{run_id}")
def soft_ad_learning_report(run_id: str) -> dict[str, Any]:
    try:
        report_path = _resolve_report_path(run_id)
        payload = json.loads(report_path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return {"report": payload}


@app.post("/api/soft-ad-learning/reports/{run_id}/approve")
def approve_soft_ad_learning_patterns(run_id: str, request: SoftAdPatternReviewRequest) -> dict[str, Any]:
    try:
        return approve_soft_ad_patterns(
            report_id_or_path=run_id,
            pattern_ids=request.patternIds,
            approve_all=request.approveAll,
            force=request.force,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/soft-ad-learning/reports/{run_id}/visual-review")
def visual_review_soft_ad_learning_patterns(run_id: str, request: SoftAdVisualReviewRequest) -> dict[str, Any]:
    if not request.reviews:
        raise HTTPException(status_code=400, detail="Submit at least one visual review.")
    try:
        return apply_soft_ad_visual_reviews(
            report_id_or_path=run_id,
            reviews=[item.model_dump() for item in request.reviews],
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/soft-ad-learning/reports/{run_id}/reject")
def reject_soft_ad_learning_patterns(run_id: str, request: SoftAdPatternReviewRequest) -> dict[str, Any]:
    if not request.patternIds:
        raise HTTPException(status_code=400, detail="Select at least one pattern to reject.")
    try:
        return reject_soft_ad_patterns(report_id_or_path=run_id, pattern_ids=request.patternIds)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/soft-ad-learning/patterns")
def approved_soft_ad_learning_patterns(includeRestricted: bool = Query(False)) -> dict[str, Any]:
    return {"patterns": list_approved_soft_ad_patterns(include_restricted=includeRestricted)}


@app.get("/api/soft-ad-learning/patterns/restricted")
def restricted_soft_ad_learning_patterns() -> dict[str, Any]:
    return {"patterns": list_restricted_soft_ad_patterns()}


@app.get("/api/hard-ads")
def hard_ads_index() -> dict[str, Any]:
    return {"hardAds": list_hard_ads()}


@app.get("/api/hard-ads/{ad_id}/video")
def hard_ad_video(ad_id: str):
    ad = get_hard_ad(ad_id)
    if ad is None:
        raise HTTPException(status_code=404, detail="Hard ad not found.")
    if str(ad.get("health") or "") != "available":
        raise HTTPException(status_code=404, detail="Hard ad video is missing or unavailable.")
    target = hard_ad_path(ad)
    return FileResponse(target, filename=target.name)


@app.put(HARD_AD_DIRECT_UPLOAD_PATH)
async def direct_upload_hard_ad(request: Request) -> dict[str, Any]:
    claims = getattr(request.state, "hard_ad_upload_claims", None)
    if not isinstance(claims, dict):
        raise HTTPException(status_code=401, detail="Hard-ad upload ticket was not verified.")

    original_name = str(claims.get("fileName") or "")
    suffix = _hard_ad_upload_suffix(original_name)
    expected_bytes = int(claims.get("fileBytes") or 0)
    if expected_bytes <= 0 or expected_bytes > HARD_AD_UPLOAD_MAX_BYTES:
        raise HTTPException(status_code=400, detail="Hard-ad upload size is invalid.")

    HARD_ADS_DIR.mkdir(parents=True, exist_ok=True)
    staged_path = HARD_ADS_DIR / f".direct-upload-{claims['jti']}{suffix}.part"
    total = 0
    try:
        with staged_path.open("xb") as output:
            async for chunk in request.stream():
                if not chunk:
                    continue
                total += len(chunk)
                if total > expected_bytes or total > HARD_AD_UPLOAD_MAX_BYTES:
                    raise HTTPException(status_code=413, detail="Uploaded hard ad video is too large.")
                output.write(chunk)
            output.flush()
            os.fsync(output.fileno())

        if total != expected_bytes:
            raise HTTPException(
                status_code=400,
                detail="Uploaded hard ad video size does not match its ticket.",
            )

        ad = create_hard_ad_from_upload(
            source_path=staged_path,
            original_name=original_name,
            label=str(claims.get("label") or ""),
            brand=str(claims.get("brand") or ""),
            variant=str(claims.get("variant") or ""),
            enabled=True,
            move_source=True,
        )
        return {"ok": True, "hardAd": ad, "hardAds": list_hard_ads()}
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=507, detail="Hard-ad upload could not be stored.") from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail="Hard-ad upload failed while processing the video.") from exc
    finally:
        try:
            staged_path.unlink(missing_ok=True)
        except Exception:
            pass


@app.put(SOURCE_DIRECT_UPLOAD_PATH)
async def direct_upload_source(request: Request) -> dict[str, Any]:
    claims = getattr(request.state, "source_upload_claims", None)
    if not isinstance(claims, dict):
        raise HTTPException(status_code=401, detail="Source upload ticket was not verified.")

    original_name = str(claims.get("fileName") or "")
    suffix = _source_upload_suffix(original_name)
    expected_bytes = int(claims.get("fileBytes") or 0)
    if expected_bytes <= 0 or expected_bytes > HARD_AD_UPLOAD_MAX_BYTES:
        raise HTTPException(status_code=400, detail="Source upload size is invalid.")

    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    target_name = f"upload_{uuid.uuid4().hex[:8]}{suffix}"
    target_path = UPLOADS_DIR / target_name
    staged_path = UPLOADS_DIR / f".direct-upload-{claims['jti']}{suffix}.part"
    total = 0
    try:
        with staged_path.open("xb") as output:
            async for chunk in request.stream():
                if not chunk:
                    continue
                total += len(chunk)
                if total > expected_bytes or total > HARD_AD_UPLOAD_MAX_BYTES:
                    raise HTTPException(status_code=413, detail="Uploaded source video is too large.")
                output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
        if total != expected_bytes:
            raise HTTPException(status_code=400, detail="Uploaded source video size does not match its ticket.")
        try:
            duration_sec = ffprobe_duration(str(staged_path))
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Upload a valid source video file.") from exc
        staged_path.replace(target_path)
        label = "Uploaded file"
        if duration_sec > 0:
            rounded = max(0, round(duration_sec))
            label = f"{str(rounded // 60).zfill(2)}:{str(rounded % 60).zfill(2)}"
        source_video = {
            "id": f"upload_video_{uuid.uuid4().hex[:8]}",
            "title": Path(original_name or "upload.mp4").stem,
            "durationLabel": label,
            "publishedAt": "Local upload",
            "sourceType": "upload",
            "sourceLabel": "Local file",
            "posterSeed": target_name,
            "posterUrl": None,
            "previewUrl": f"/api/uploads/{target_name}",
            "sourceRef": f"upload:{target_name}",
            "selected": True,
        }
        return {"inputType": "upload", "inputValue": original_name, "sourceVideos": [source_video]}
    except HTTPException:
        raise
    except OSError as exc:
        raise HTTPException(status_code=507, detail="Source upload could not be stored.") from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail="Source upload failed while processing the video.") from exc
    finally:
        try:
            staged_path.unlink(missing_ok=True)
        except Exception:
            pass


@app.post("/api/hard-ads/upload")
async def legacy_hard_ad_upload_disabled() -> None:
    # Never parse a legacy multipart body: it bypassed the signed ticket,
    # persistent quota, disk reserve, and exact Nginx rate-limited upload seam.
    raise HTTPException(
        status_code=410,
        detail="Legacy hard-ad upload is disabled. Request a direct-upload ticket first.",
    )


@app.patch("/api/hard-ads/{ad_id}")
def patch_hard_ad(ad_id: str, request: HardAdUpdateRequest) -> dict[str, Any]:
    patch = request.model_dump(exclude_unset=True)
    ad = update_hard_ad(ad_id, patch)
    if ad is None:
        raise HTTPException(status_code=404, detail="Hard ad not found.")
    return {"ok": True, "hardAd": ad, "hardAds": list_hard_ads()}


@app.delete("/api/hard-ads/{ad_id}")
def remove_hard_ad(ad_id: str) -> dict[str, Any]:
    if not delete_hard_ad(ad_id):
        raise HTTPException(status_code=404, detail="Hard ad not found.")
    return {"ok": True, "hardAds": list_hard_ads()}


@app.get("/api/characters/{character_id}/preview")
def character_preview(character_id: str):
    character = next((item for item in _all_character_options() if item["id"] == character_id), None)
    if not character:
        raise HTTPException(status_code=404, detail="Character not found.")
    target = Path(str(character.get("asset_path") or ""))
    if not target.exists():
        raise HTTPException(status_code=404, detail="Character preview missing.")
    return FileResponse(target)


@app.post("/api/characters/upload")
async def upload_character(
    file: UploadFile = File(...),
    label: str = Form(default=""),
    slot: str = Form(default="right"),
    brandName: str = Form(default=""),
) -> dict[str, Any]:
    normalized_slot = str(slot or "").strip().lower()
    if normalized_slot not in {"left", "right"}:
        raise HTTPException(status_code=400, detail="Character slot must be left or right.")
    suffix = _character_upload_suffix(file.filename)
    CHARACTER_UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    base_label = label.strip() or Path(file.filename or "Brand character").stem
    brand_slug = _safe_slug(brandName or base_label, "brand")
    character_id = f"{brand_slug}_{normalized_slot}_{uuid.uuid4().hex[:6]}"
    target_path = CHARACTER_UPLOADS_DIR / f"{character_id}{suffix}"
    _copy_character_upload(file, target_path)
    _validate_character_upload(target_path)

    existing = _custom_character_options()
    record = {
        "id": character_id,
        "name": base_label,
        "slot": normalized_slot,
        "asset_path": str(target_path),
        "description": f"{brandName.strip()} brand character" if brandName.strip() else "Uploaded brand character.",
        "brandName": brandName.strip(),
        "kitId": brand_slug,
        "uploaded": True,
    }
    _write_custom_character_options([*existing, record])
    return {
        "ok": True,
        "character": {
            **record,
            "label": record["name"],
            "assetPath": record["asset_path"],
            "previewUrl": f"/api/characters/{character_id}/preview",
            "voiceId": "",
        },
    }


@app.post("/api/intake")
def intake(request: IntakeRequest) -> dict[str, Any]:
    try:
        parsed = parse_instagram_input(request.value)
        if not parsed["type"]:
            raise HTTPException(status_code=400, detail="Paste an Instagram profile URL or a reel URL.")
        if parsed["type"] == "profile":
            source_videos = fetch_instagram_profile_videos(str(parsed["trimmed"]))
        else:
            source_videos = single_video_from_url(str(parsed["trimmed"]))
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "inputType": parsed["type"],
        "inputValue": parsed["trimmed"],
        "sourceVideos": source_videos,
    }


@app.post("/api/intake/upload")
async def intake_upload(file: UploadFile = File(...)) -> dict[str, Any]:
    try:
        suffix = _source_upload_suffix(file.filename)
        target_name = f"upload_{uuid.uuid4().hex[:8]}{suffix}"
        target_path = UPLOADS_DIR / target_name
        UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        _copy_source_upload(file, target_path)
        try:
            duration_sec = ffprobe_duration(str(target_path))
        except Exception as exc:
            try:
                target_path.unlink(missing_ok=True)
            except Exception:
                pass
            raise HTTPException(status_code=400, detail="Upload a valid source video file.") from exc
    except HTTPException:
        raise
    except Exception as exc:
        try:
            if "target_path" in locals():
                target_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise HTTPException(status_code=500, detail="Upload failed while processing the video.") from exc
    label = "Uploaded file"
    if duration_sec > 0:
        total = max(0, round(duration_sec))
        label = f"{str(total // 60).zfill(2)}:{str(total % 60).zfill(2)}"
    source_video = {
        "id": f"upload_video_{uuid.uuid4().hex[:8]}",
        "title": Path(file.filename or "upload.mp4").stem,
        "durationLabel": label,
        "publishedAt": "Local upload",
        "sourceType": "upload",
        "sourceLabel": "Local file",
        "posterSeed": target_name,
        "posterUrl": None,
        "previewUrl": f"/api/uploads/{target_name}",
        "sourceRef": f"upload:{target_name}",
        "selected": True,
    }
    return {
        "inputType": "upload",
        "inputValue": file.filename,
        "sourceVideos": [source_video],
    }


@app.get("/api/uploads/{filename}")
def upload_file(filename: str):
    target = UPLOADS_DIR / Path(filename).name
    if not target.exists():
        preview_target = PREVIEWS_DIR / Path(filename).name
        if preview_target.exists():
            return FileResponse(preview_target)
        projectx_upload = PROJECTX_ROOT / "runtime" / "uploads" / Path(filename).name
        if projectx_upload.exists():
            return FileResponse(projectx_upload)
        raise HTTPException(status_code=404, detail="Upload not found.")
    return FileResponse(target)


@app.get("/api/reference/clips/{filename}")
def reference_clip_file(filename: str):
    target = PROJECTX_ROOT / "runtime" / "reference_clips" / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Reference clip not found.")
    return FileResponse(target)


@app.get("/api/generated-assets/{filename}")
def generated_asset_file(filename: str):
    target = PROJECTX_ROOT / "runtime" / "generated_visuals" / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Generated asset not found.")
    return FileResponse(target)


@app.get("/api/media-library")
def get_media_library() -> dict[str, Any]:
    return {"assets": list_media_library_assets()}


@app.post("/api/media-library/upload")
async def upload_media_library_asset(file: UploadFile = File(...)) -> dict[str, Any]:
    suffix = _media_library_upload_suffix(file.filename)
    temp_name = f"library_upload_{uuid.uuid4().hex[:8]}{suffix}"
    temp_path = MEDIA_LIBRARY_DIR / temp_name
    MEDIA_LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
    _copy_media_library_upload(file, temp_path)
    _validate_media_library_upload(temp_path, suffix)
    try:
        asset = media_library_asset_from_file(temp_path, original_name=file.filename or temp_name)
    finally:
        try:
            temp_path.unlink(missing_ok=True)
        except Exception:
            pass
    return {"ok": True, "asset": asset}


@app.get("/api/media-library/files/{filename}")
def media_library_file(filename: str):
    target = MEDIA_LIBRARY_DIR / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Media library file not found.")
    return FileResponse(target)


@app.get("/api/jobs/{job_id}/editor-state")
def get_editor_state(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    editor_state_payload = {
        "plan": None,
        "bridge": None,
        "sceneMedia": [],
        "assets": [],
        "ttsSettings": {"speedMultiplier": 1.0},
        "referenceSource": {},
        "sourceLog": [],
    }
    editor_state = row_to_job(row).get("editorState")
    if isinstance(editor_state, dict):
        editor_state_payload.update(editor_state)
    return {"jobId": job_id, "editorState": editor_state_payload}


@app.put("/api/jobs/{job_id}/editor-state")
def put_editor_state(job_id: str, request: EditorStateRequest) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    payload = {
        "plan": request.plan,
        "bridge": request.bridge,
        "sceneMedia": request.sceneMedia or [],
        "assets": request.assets or [],
        "ttsSettings": request.ttsSettings or {"speedMultiplier": 1.0},
        "referenceSource": request.referenceSource or {},
        "sourceLog": request.sourceLog or [],
    }
    update_job(job_id, {"editor_state_json": json.dumps(payload, ensure_ascii=False)})
    return {"ok": True, "jobId": job_id, "editorState": payload}


@app.post("/api/jobs/{job_id}/voice-match")
def match_job_voices(job_id: str, request: VoiceMatchRequest) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    editor_state = row_to_job(row).get("editorState") or {}
    if not isinstance(editor_state, dict) or not editor_state.get("plan"):
        raise HTTPException(status_code=400, detail="Seed or save an editor draft first.")
    existing = dict((editor_state.get("ttsSettings") or {}).get("voiceMatch") or {})
    if existing and not request.force:
        return {"ok": True, "jobId": job_id, **existing, "editorState": editor_state}
    scenes = list((dict(editor_state.get("plan") or {}).get("scenes") or []))
    work_dir = Path(str(row["work_dir"] or (JOBS_DIR / job_id))).resolve()
    work_dir.mkdir(parents=True, exist_ok=True)
    source_video = _job_audio_source(row)
    fallback = _recommended_voice_by_context(editor_state, row)
    notes: dict[str, str] = {"peter": "Fallback recommendation.", "stewie": "Fallback recommendation."}
    confidence: dict[str, float] = {"peter": 0.35, "stewie": 0.35}
    sample_paths: dict[str, list[str]] = {"peter": [], "stewie": []}
    model = "fallback"
    status = "fallback"
    error = ""
    voice_by_speaker = fallback
    if source_video:
        samples = _extract_voice_samples(source_video=source_video, scenes=scenes, work_dir=work_dir)
        sample_paths = {speaker: [str(path) for path in paths] for speaker, paths in samples.items()}
        if samples.get("peter") or samples.get("stewie"):
            try:
                matched, matched_confidence, matched_notes, model = _vectorengine_voice_match(samples)
                voice_by_speaker = {**fallback, **matched}
                confidence = {**confidence, **matched_confidence}
                confidence = {speaker: (value if value > 0 else 0.6) for speaker, value in confidence.items()}
                notes = {**notes, **matched_notes}
                status = "matched"
            except Exception as exc:
                error = str(exc)
    else:
        error = "No original or final video file is available for voice matching."
    tts_settings = dict(editor_state.get("ttsSettings") or {})
    voice_match = {
        "status": status,
        "model": model,
        "voiceBySpeaker": voice_by_speaker,
        "confidence": confidence,
        "notes": notes,
        "samplePaths": sample_paths,
        "error": error,
    }
    tts_settings["voiceBySpeaker"] = voice_by_speaker
    tts_settings["voiceMatch"] = voice_match
    tts_settings["voiceMatchingMode"] = "audio_match" if status == "matched" else "recommended_profile_fallback"
    editor_state["ttsSettings"] = tts_settings
    logs = list(editor_state.get("sourceLog") or [])
    logs.append({
        "type": "voice_match",
        "status": status,
        "model": model,
        "voiceBySpeaker": voice_by_speaker,
        "confidence": confidence,
        "error": error,
    })
    editor_state["sourceLog"] = logs[-200:]
    update_job(job_id, {"editor_state_json": json.dumps(editor_state, ensure_ascii=False)})
    return {"ok": True, "jobId": job_id, **voice_match, "editorState": editor_state}


@app.post("/api/jobs/{job_id}/editor-state/seed")
def seed_editor_state(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if str(row["project_mode"] or "growth") != "ad":
        raise HTTPException(status_code=400, detail="Only Soft Ad jobs can seed an ad draft.")
    payload = build_reference_soft_ad_editor_state(row=row, extract_summary=_extract_summary_from_row(row))
    update_job(job_id, {"editor_state_json": json.dumps(payload, ensure_ascii=False)})
    return {"ok": True, "jobId": job_id, "editorState": payload}


@app.post("/api/jobs/{job_id}/editor-state/auto-source-tail")
def auto_source_editor_tail(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if str(row["project_mode"] or "growth") != "ad":
        raise HTTPException(status_code=400, detail="Only Soft Ad jobs can auto-source ad tail scenes.")
    editor_state = row_to_job(row).get("editorState") or {}
    if not editor_state:
        raise HTTPException(status_code=400, detail="Seed or save an editor draft first.")
    payload = auto_source_soft_ad_editor_state(row=row, editor_state=editor_state)
    update_job(job_id, {"editor_state_json": json.dumps(payload, ensure_ascii=False)})
    return {"ok": True, "jobId": job_id, "editorState": payload}


@app.post("/api/jobs/{job_id}/scene-audio-preview")
def scene_audio_preview(job_id: str, request: SceneAudioPreviewRequest) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    editor_state = row_to_job(row).get("editorState") or {}
    plan = dict(editor_state.get("plan") or {})
    scenes = list(plan.get("scenes") or [])
    scene_index = int(request.sceneIndex)
    if scene_index < 0 or scene_index >= len(scenes):
        raise HTTPException(status_code=404, detail="Scene not found.")
    scene = dict(scenes[scene_index] or {})
    preview_dir = Path(str(row["work_dir"] or "")).resolve() / "editor_audio_previews"
    preview_dir.mkdir(parents=True, exist_ok=True)
    requested_mode = str(request.mode or "").strip().lower()
    scene_mode = str(scene.get("audioMode") or "").strip().lower()
    mode = requested_mode or scene_mode or ("original" if list(scene.get("sourceSegments") or []) else "cloned_tts")
    speed = max(0.5, min(2.0, float(request.speed or 1.0)))
    slug = f"{job_id}_scene_{scene_index:02d}_{mode}_{str(speed).replace('.', '_')}"
    if mode == "original":
        original_path = Path(str(row["original_path"] or "")).resolve()
        final_path = Path(str(row["final_path"] or "")).resolve()
        source_path = original_path if original_path.exists() else final_path if final_path.exists() else None
        if source_path is not None:
            start = max(0.0, float(scene.get("start") or 0.0))
            duration = max(0.45, float(scene.get("duration") or 1.0))
            target = preview_dir / f"{slug}.mp3"
            completed = subprocess.run(
                [
                    "ffmpeg",
                    "-y",
                    "-ss",
                    f"{start:.3f}",
                    "-t",
                    f"{duration:.3f}",
                    "-i",
                    str(source_path),
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    "44100",
                    "-b:a",
                    "160k",
                    str(target),
                ],
                capture_output=True,
                text=True,
            )
            if completed.returncode == 0:
                return {
                    "ok": True,
                    "jobId": job_id,
                    "sceneIndex": scene_index,
                    "mode": mode,
                    "speed": 1.0,
                    "url": f"/api/jobs/{job_id}/audio-previews/{target.name}",
                    "filename": target.name,
                }
        mode = "cloned_tts"
        slug = f"{job_id}_scene_{scene_index:02d}_{mode}_{str(speed).replace('.', '_')}"

    speaker = str(scene.get("speaker") or "").strip().lower()
    voice_by_speaker = dict((editor_state.get("ttsSettings") or {}).get("voiceBySpeaker") or {})
    requested_voice = str(request.voiceId or voice_by_speaker.get(speaker) or "")
    voice_id = _resolve_voice_id(speaker, requested_voice)
    text = str(scene.get("line") or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Scene line is empty.")
    target = preview_dir / f"{slug}.mp3"
    completed = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS_DIR / "projectx_fish_preview_bridge.py"),
            "--text",
            text,
            "--voice-id",
            voice_id,
            "--output-name",
            target.name,
            "--speed",
            str(speed),
        ],
        capture_output=True,
        text=True,
    )
    if completed.returncode != 0:
        raise HTTPException(status_code=502, detail=(completed.stderr or completed.stdout or "Fish preview failed").strip())
    payload = json.loads(completed.stdout or "{}")
    source_path = Path(str(payload.get("path") or ""))
    if not source_path.exists():
        raise HTTPException(status_code=502, detail="Fish preview file was not created.")
    target.write_bytes(source_path.read_bytes())
    return {
        "ok": True,
        "jobId": job_id,
        "sceneIndex": scene_index,
        "mode": mode,
        "speed": speed,
        "url": f"/api/jobs/{job_id}/audio-previews/{target.name}",
        "filename": target.name,
    }


@app.post("/api/jobs/{job_id}/render-ad")
def render_ad_job(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if str(row["project_mode"] or "growth") != "ad":
        raise HTTPException(status_code=400, detail="Only Soft Ad jobs can render from the editor.")
    if not str(row["editor_state_json"] or "").strip():
        raise HTTPException(status_code=400, detail="Seed or save an editor draft first.")
    if str(row["status"] or "") == "PROCESSING":
        raise HTTPException(status_code=409, detail="This job is already processing.")
    try:
        editor_state = row_to_job(row).get("editorState") or {}
        preflight_soft_ad_editor_state(row=row, editor_state=editor_state)
    except Exception as exc:
        raise HTTPException(status_code=409, detail=str(exc).strip() or "Soft Ad render preflight failed.") from exc
    update_job(
        job_id,
        {
            "status": "PROCESSING",
            "phase": "Render queued",
            "progress": 10,
            "error_message": None,
        },
    )
    threading.Thread(target=render_soft_ad_job, args=(job_id,), daemon=True).start()
    return {"ok": True, "jobId": job_id, "status": "PROCESSING"}


@app.post("/api/jobs/{job_id}/render-ad/preflight")
def preflight_render_ad_job(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if str(row["project_mode"] or "growth") != "ad":
        return {"ok": False, "jobId": job_id, "error": "Only Soft Ad jobs can render from the editor."}
    editor_state = row_to_job(row).get("editorState") or {}
    if not editor_state:
        return {"ok": False, "jobId": job_id, "error": "Seed or save an editor draft first."}
    try:
        qa = preflight_soft_ad_editor_state(row=row, editor_state=editor_state)
        return {"ok": True, "jobId": job_id, "qa": qa}
    except Exception as exc:
        return {"ok": False, "jobId": job_id, "error": str(exc).strip() or "Soft Ad render preflight failed."}


@app.post("/api/jobs/{job_id}/scene-video-preview")
def scene_video_preview(job_id: str, request: SceneVideoPreviewRequest) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if str(row["project_mode"] or "growth") != "ad":
        raise HTTPException(status_code=400, detail="Only Soft Ad jobs support scene video preview.")
    editor_state = row_to_job(row).get("editorState") or {}
    if not editor_state:
        raise HTTPException(status_code=400, detail="Seed or save an editor draft first.")
    work_dir = Path(str(row["work_dir"] or "")).resolve()
    try:
        result = render_soft_ad_scene_preview(
            row=row,
            editor_state=editor_state,
            work_dir=work_dir,
            scene_index=int(request.sceneIndex),
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    filename = Path(str(result.get("previewPath") or "")).name
    return {
        "ok": True,
        "jobId": job_id,
        "sceneIndex": int(request.sceneIndex),
        "url": f"/api/jobs/{job_id}/video-previews/{filename}",
        "filename": filename,
        "duration": result.get("duration"),
    }


@app.post("/api/jobs/{job_id}/tail-video-preview")
def tail_video_preview(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if str(row["project_mode"] or "growth") != "ad":
        raise HTTPException(status_code=400, detail="Only Soft Ad jobs support tail video preview.")
    editor_state = row_to_job(row).get("editorState") or {}
    if not editor_state:
        raise HTTPException(status_code=400, detail="Seed or save an editor draft first.")
    work_dir = Path(str(row["work_dir"] or "")).resolve()
    try:
        result = render_soft_ad_tail_preview(
            row=row,
            editor_state=editor_state,
            work_dir=work_dir,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    filename = Path(str(result.get("previewPath") or "")).name
    return {
        "ok": True,
        "jobId": job_id,
        "url": f"/api/jobs/{job_id}/video-previews/{filename}",
        "filename": filename,
        "duration": result.get("duration"),
        "sceneCount": result.get("sceneCount"),
    }


@app.get("/api/jobs/{job_id}/audio-previews/{filename}")
def job_audio_preview(job_id: str, filename: str):
    row = get_job_row(job_id)
    if row is None or not row["work_dir"]:
        raise HTTPException(status_code=404, detail="Preview not found.")
    preview_dir = Path(str(row["work_dir"])).resolve() / "editor_audio_previews"
    target = preview_dir / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Preview not found.")
    return FileResponse(target)


@app.get("/api/jobs/{job_id}/video-previews/{filename}")
def job_video_preview(job_id: str, filename: str):
    row = get_job_row(job_id)
    if row is None or not row["work_dir"]:
        raise HTTPException(status_code=404, detail="Preview not found.")
    preview_dir = Path(str(row["work_dir"])).resolve() / "editor_video_previews"
    target = preview_dir / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Preview not found.")
    return FileResponse(target)


@app.post("/api/page/capture")
def page_capture(request: PageCaptureRequest) -> dict[str, Any]:
    try:
        url = validate_public_http_url(request.url)
    except PublicUrlError as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
    try:
        capture_path = capture_page_screenshot(url=url, device=request.device, wait_ms=max(0, int(request.waitMs or 0)))
    except PageCaptureError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "id": f"capture_{uuid.uuid4().hex[:8]}",
        "filename": capture_path.name,
        "url": f"/api/page/captures/{capture_path.name}",
        "previewImageUrl": f"/api/page/captures/{capture_path.name}",
    }


@app.post("/api/page/clip")
def page_clip(request: PageCaptureRequest) -> dict[str, Any]:
    try:
        url = validate_public_http_url(request.url)
    except PublicUrlError as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
    try:
        capture_path = capture_page_screenshot(url=url, device=request.device, wait_ms=max(0, int(request.waitMs or 0)))
        clip_path = render_page_clip(source_url=url)
    except PageCaptureError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "id": f"clip_{uuid.uuid4().hex[:8]}",
        "filename": clip_path.name,
        "url": f"/api/page/clips/{clip_path.name}",
        "previewImageUrl": f"/api/page/captures/{capture_path.name}",
    }


@app.get("/api/page/captures/{filename}")
def page_capture_file(filename: str):
    from .config import PAGE_CAPTURES_DIR

    target = PAGE_CAPTURES_DIR / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Capture not found.")
    return FileResponse(target)


@app.get("/api/page/clips/{filename}")
def page_clip_file(filename: str):
    from .config import PAGE_CLIPS_DIR

    target = PAGE_CLIPS_DIR / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Clip not found.")
    return FileResponse(target)


@app.get("/api/instagram-preview/{shortcode}")
def instagram_preview(shortcode: str):
    try:
        clean_shortcode = validate_instagram_shortcode(shortcode)
    except InstagramPreviewError as exc:
        raise HTTPException(status_code=400, detail="Instagram preview shortcode is invalid.") from exc
    try:
        # Public UI previews must never park AnyIO's shared sync thread pool
        # behind a long cache fill. Trusted worker source preparation keeps
        # the default blocking/single-flight behavior so production jobs reuse
        # an in-progress preview instead of being marked failed.
        target = ensure_instagram_preview_file(clean_shortcode, wait_for_cache=False)
    except InstagramPreviewBusyError as exc:
        raise HTTPException(
            status_code=503,
            detail="Instagram preview is being prepared. Try again shortly.",
            headers={"Retry-After": "3"},
        ) from exc
    except Exception as exc:
        print(
            f"[instagram-preview] {type(exc).__name__}: {exc}",
            file=sys.stderr,
        )
        raise HTTPException(
            status_code=502,
            detail="Instagram preview is unavailable. Try again later.",
        ) from exc
    return FileResponse(
        target,
        media_type="video/mp4",
        headers={
            "Cache-Control": "private, max-age=300",
            "Cross-Origin-Resource-Policy": "same-origin",
            "X-Content-Type-Options": "nosniff",
        },
    )


def _worker_uploads_dir() -> Path:
    path = RUNTIME_DIR / "remote_worker_uploads"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _worker_state_path() -> Path:
    return RUNTIME_DIR / "remote_workers.json"


def _require_worker_token(token: str) -> None:
    if not _configured_remote_worker_token():
        raise HTTPException(status_code=503, detail="Remote worker API is not configured.")
    if not _has_valid_remote_worker_token(token):
        raise HTTPException(status_code=401, detail="Invalid worker token.")


def _row_payload(row) -> dict[str, Any]:
    payload = dict(row)
    for key, value in list(payload.items()):
        if isinstance(value, Path):
            payload[key] = str(value)
    return payload


def _safe_worker_relative(value: str, fallback: str) -> str:
    raw = str(value or "").replace("\\", "/").strip().lstrip("/")
    parts = [part for part in raw.split("/") if part and part not in {".", ".."}]
    safe = "/".join(re.sub(r"[^a-zA-Z0-9._-]+", "_", part) for part in parts)
    return safe or fallback


def _worker_uploaded_path(job_id: str, kind: str, value: str, *, missing_detail: str) -> Path:
    if not str(value or "").strip():
        raise HTTPException(status_code=400, detail=missing_detail)
    root = (_worker_uploads_dir() / job_id / _safe_slug(kind, "artifact")).resolve()
    candidate = Path(str(value)).resolve()
    try:
        candidate.relative_to(root)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Uploaded worker file is outside the worker upload directory.") from exc
    if not candidate.exists() or not candidate.is_file():
        raise HTTPException(status_code=400, detail=missing_detail)
    return candidate


def _worker_row_value(row: Any, key: str, default: Any = None) -> Any:
    try:
        if key in row.keys():
            value = row[key]
            return default if value is None else value
    except Exception:
        pass
    if isinstance(row, dict):
        value = row.get(key, default)
        return default if value is None else value
    return default


def _remote_finalize_lock(job_id: str) -> threading.Lock:
    with REMOTE_FINALIZE_LOCKS_GUARD:
        lock = REMOTE_FINALIZE_LOCKS.get(job_id)
        if lock is None:
            lock = threading.Lock()
            REMOTE_FINALIZE_LOCKS[job_id] = lock
        return lock


@contextmanager
def _remote_finalize_guard(job_id: str):
    thread_lock = _remote_finalize_lock(job_id)
    with thread_lock:
        fd: int | None = None
        try:
            if fcntl is not None:
                lock_dir = JOBS_DIR / ".remote-finalize-locks"
                lock_dir.mkdir(parents=True, exist_ok=True)
                lock_path = lock_dir / f"{_safe_slug(job_id, 'job')}.lock"
                fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
                fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            if fd is not None:
                try:
                    fcntl.flock(fd, fcntl.LOCK_UN)
                finally:
                    os.close(fd)


def _remote_finalize_phase_is_protected(value: Any) -> bool:
    phase = str(value or "").strip()
    return phase == "Appending Hard Ad" or phase.startswith(REMOTE_FINALIZE_PHASE)


def _remote_finalize_is_recent(row: Any) -> bool:
    if str(_worker_row_value(row, "status", "")) != "PROCESSING":
        return False
    if not _remote_finalize_phase_is_protected(_worker_row_value(row, "phase", "")):
        return False
    raw_updated_at = str(_worker_row_value(row, "updated_at", "") or "").strip()
    if not raw_updated_at:
        return True
    try:
        normalized = raw_updated_at[:-1] + "+00:00" if raw_updated_at.endswith("Z") else raw_updated_at
        updated_at = datetime.fromisoformat(normalized)
        if updated_at.tzinfo is None:
            updated_at = updated_at.replace(tzinfo=timezone.utc)
        age_sec = (datetime.now(timezone.utc) - updated_at.astimezone(timezone.utc)).total_seconds()
    except Exception:
        return True
    return age_sec < REMOTE_FINALIZE_STALE_SEC


def _sha256_worker_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def _probe_remote_final_video(path: Path) -> dict[str, Any]:
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=codec_type,width,height,duration:format=duration",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail="Uploaded final video could not be probed.") from exc
    if result.returncode != 0:
        raise HTTPException(status_code=422, detail="Uploaded final video is not a playable video.")
    try:
        payload = json.loads(result.stdout or "{}")
    except Exception as exc:
        raise HTTPException(status_code=422, detail="Uploaded final video returned invalid probe data.") from exc
    streams = [item for item in list(payload.get("streams") or []) if isinstance(item, dict)]
    video = next((item for item in streams if str(item.get("codec_type") or "") == "video"), None)
    if video is None or int(video.get("width") or 0) <= 0 or int(video.get("height") or 0) <= 0:
        raise HTTPException(status_code=422, detail="Uploaded final file has no playable video stream.")
    raw_duration = (payload.get("format") or {}).get("duration") or video.get("duration")
    try:
        duration = float(raw_duration or 0.0)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="Uploaded final video has no valid duration.") from exc
    if not math.isfinite(duration) or duration <= 0.0:
        raise HTTPException(status_code=422, detail="Uploaded final video has no valid duration.")
    return {
        "durationSec": duration,
        "width": int(video.get("width") or 0),
        "height": int(video.get("height") or 0),
    }


def _validate_remote_completion_receipt(
    *,
    job_id: str,
    worker_id: str,
    work_dir: Path,
    final_path: Path,
) -> tuple[dict[str, Any], dict[str, Any]]:
    receipt_path = work_dir / REMOTE_COMPLETION_RECEIPT_NAME
    try:
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=409, detail="Remote worker bundle is missing its completion receipt.") from exc
    except Exception as exc:
        raise HTTPException(status_code=409, detail="Remote worker completion receipt is invalid.") from exc
    if not isinstance(receipt, dict):
        raise HTTPException(status_code=409, detail="Remote worker completion receipt is invalid.")
    if int(receipt.get("version") or 0) != REMOTE_COMPLETION_RECEIPT_VERSION:
        raise HTTPException(status_code=409, detail="Remote worker completion receipt version is unsupported.")
    if str(receipt.get("jobId") or "") != str(job_id):
        raise HTTPException(status_code=409, detail="Remote worker completion receipt belongs to another job.")
    if str(receipt.get("workerId") or "") != str(worker_id):
        raise HTTPException(status_code=409, detail="Remote worker completion receipt belongs to another worker.")
    if Path(str(receipt.get("finalFile") or "")).name != final_path.name:
        raise HTTPException(status_code=409, detail="Remote worker completion receipt names a different final video.")
    try:
        expected_bytes = int(receipt.get("finalBytes"))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=409, detail="Remote worker completion receipt has invalid final bytes.") from exc
    if expected_bytes < 1024 or final_path.stat().st_size != expected_bytes:
        raise HTTPException(status_code=409, detail="Uploaded final video size does not match its completion receipt.")
    expected_sha = str(receipt.get("finalSha256") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", expected_sha):
        raise HTTPException(status_code=409, detail="Remote worker completion receipt has an invalid final hash.")
    actual_sha = _sha256_worker_file(final_path)
    if not hmac.compare_digest(actual_sha, expected_sha):
        raise HTTPException(status_code=409, detail="Uploaded final video hash does not match its completion receipt.")

    commit_path = work_dir / "creator_contamination_commit.json"
    receipt_commit_sha = str(receipt.get("creatorCommitSha256") or "").strip().lower()
    receipt_commit_file = str(receipt.get("creatorCommitFile") or "").strip()
    if commit_path.exists():
        if receipt_commit_file != commit_path.name or not re.fullmatch(r"[0-9a-f]{64}", receipt_commit_sha):
            raise HTTPException(status_code=409, detail="Completion receipt is not bound to its creator-cleanup commit.")
        if not hmac.compare_digest(_sha256_worker_file(commit_path), receipt_commit_sha):
            raise HTTPException(status_code=409, detail="Creator-cleanup commit hash does not match the completion receipt.")
    elif receipt_commit_sha or receipt_commit_file:
        raise HTTPException(status_code=409, detail="Completion receipt references a missing creator-cleanup commit.")

    probe = _probe_remote_final_video(final_path)
    try:
        expected_duration = float(receipt.get("finalDurationSec") or 0.0)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=409, detail="Remote worker completion receipt has an invalid duration.") from exc
    if not math.isfinite(expected_duration) or expected_duration <= 0.0:
        raise HTTPException(status_code=409, detail="Remote worker completion receipt has an invalid duration.")
    actual_duration = float(probe["durationSec"])
    if abs(actual_duration - expected_duration) > max(0.5, expected_duration * 0.02):
        raise HTTPException(status_code=409, detail="Uploaded final video duration does not match its completion receipt.")
    return receipt, probe


def _validate_remote_finalized_output(
    final_path: Path,
    *,
    uploaded_final_path: Path,
    uploaded_probe: dict[str, Any],
    row: Any,
) -> dict[str, Any]:
    if final_path.resolve() == uploaded_final_path.resolve():
        return uploaded_probe
    probe = _probe_remote_final_video(final_path)
    uploaded_duration = float(uploaded_probe.get("durationSec") or 0.0)
    hard_ad = get_hard_ad(row_hard_ad_id(row))
    hard_ad_duration = float((hard_ad or {}).get("durationSec") or 0.0)
    if hard_ad_duration > 0.0:
        expected_duration = uploaded_duration + hard_ad_duration
        if abs(float(probe["durationSec"]) - expected_duration) > max(1.0, expected_duration * 0.03):
            raise HTTPException(status_code=422, detail="Final video duration does not include the complete hard ad.")
    elif float(probe["durationSec"]) + 0.5 < uploaded_duration:
        raise HTTPException(status_code=422, detail="Finalized remote video is shorter than the uploaded render.")
    return probe


def _mark_remote_finalize_failed(
    job_id: str,
    *,
    phase: str,
    error: str,
) -> None:
    applied = fail_remote_remix_if_processing(
        job_id,
        phase=phase,
        error=str(error or "Remote finalize failed")[:4000],
        finalizing_only=True,
    )
    if not applied:
        return
    refund_failed_job_credits(job_id, "Refunded failed remote Remix finalization")
    current = get_job_row(job_id)
    parent_job_id = (
        str(_worker_row_value(current, "parent_job_id", "") or "").strip()
        if current is not None
        else ""
    )
    if parent_job_id:
        reconcile_declared_fanout(parent_job_id)


def _append_hard_ad_for_job(job_id: str, row, final_path: Path) -> Path:
    row_work_dir = Path(str(row["work_dir"] or "")) if "work_dir" in row.keys() and row["work_dir"] else None
    unchanged_value = row["original_path"] if "original_path" in row.keys() else None
    unchanged_source = Path(str(unchanged_value)) if str(unchanged_value or "").strip() else None
    hard_ad_id = row_hard_ad_id(row)
    already_preappended = row_has_preappended_hard_ad_source(
        row,
        job_id=job_id,
        work_dir=row_work_dir,
    ) or (
        row_work_dir is not None
        and creator_sanitization_preappended_hard_ad(
            job_id,
            row_work_dir,
            unchanged_source=unchanged_source,
        )
    )
    parent_job_id = str(row["parent_job_id"] or "") if "parent_job_id" in row.keys() else ""
    if not already_preappended and parent_job_id and hard_ad_id:
        parent_row = get_job_row(parent_job_id)
        if parent_row is not None and row_hard_ad_id(parent_row) == hard_ad_id:
            parent_work_value = str(parent_row["work_dir"] or "") if "work_dir" in parent_row.keys() else ""
            parent_work_dir = Path(parent_work_value) if parent_work_value else None
            parent_original_value = str(parent_row["original_path"] or "") if "original_path" in parent_row.keys() else ""
            parent_original = Path(parent_original_value) if parent_original_value else None
            already_preappended = bool(
                parent_work_dir
                and (
                    row_has_preappended_hard_ad_source(
                        parent_row,
                        job_id=parent_job_id,
                        work_dir=parent_work_dir,
                    )
                    or creator_sanitization_preappended_hard_ad(
                        parent_job_id,
                        parent_work_dir,
                        unchanged_source=parent_original,
                    )
                )
            )
    if already_preappended:
        return final_path
    if not hard_ad_id:
        return final_path
    if should_preappend_hard_ad_to_source(row):
        raise RuntimeError(
            "Selected hard ad is missing from the Remix input; refusing to append an unchanged ad after rendering."
        )
    hard_ad = get_hard_ad(hard_ad_id)
    if hard_ad is None:
        raise RuntimeError(f"Hard ad asset is missing: {hard_ad_id}")
    label = _safe_slug(str(hard_ad.get("label") or hard_ad_id), "hard-ad")
    update_job(job_id, {"phase": "Appending Hard Ad", "progress": 99})
    output_path = final_path.parent / f"{final_path.stem}_hard_ad_{label}.mp4"
    variant_profile = build_variant_visual_profile(
        job_id=job_id,
        parent_job_id=str(row["parent_job_id"] if "parent_job_id" in row.keys() and row["parent_job_id"] else ""),
        variant_index=int(row["variant_index"] if "variant_index" in row.keys() and row["variant_index"] else 0),
        subtitle_template_id=str(row["subtitle_template_id"] if "subtitle_template_id" in row.keys() and row["subtitle_template_id"] else "signal-yellow"),
        subtitle_position=str(row["subtitle_position"] if "subtitle_position" in row.keys() and row["subtitle_position"] else "bottom"),
        subtitle_variant_already_selected=bool(row["variant_index"] if "variant_index" in row.keys() else 0),
    )
    return append_hard_ad_to_video(main_video=final_path, ad=hard_ad, output_path=output_path, variant_profile=variant_profile)


def _record_worker_heartbeat(payload: WorkerHeartbeatRequest) -> None:
    state_path = _worker_state_path()
    try:
        state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.exists() else {}
    except Exception:
        state = {}
    workers = state.get("workers") if isinstance(state, dict) else {}
    if not isinstance(workers, dict):
        workers = {}
    workers[payload.workerId] = {
        "workerId": payload.workerId,
        "hostname": payload.hostname,
        "version": payload.version,
        "currentJobId": payload.currentJobId,
        "capacity": payload.capacity,
        "freeDiskGb": payload.freeDiskGb,
        "lastSeenAt": now_iso(),
    }
    state_path.write_text(json.dumps({"workers": workers}, ensure_ascii=False, indent=2), encoding="utf-8")


def _instagram_shortcode_from_row(row) -> str:
    for value in (row["preview_url"], row["source_ref"], row["poster_seed"]):
        text = str(value or "").strip()
        if not text:
            continue
        match = re.search(r"/(?:reels?|p|tv)/([^/?#]+)/?", text)
        if match:
            return match.group(1)
        match = re.search(r"/api/instagram-preview/([^/?#]+)", text)
        if match:
            return match.group(1)
        if re.fullmatch(r"[A-Za-z0-9_-]{5,}", text):
            return text
    return ""


def _worker_job_work_dir(row) -> Path:
    job_id = str(row["id"])
    try:
        existing = str(row["work_dir"] or "").strip()
    except Exception:
        existing = ""
    work_dir = Path(existing) if existing else JOBS_DIR / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    return work_dir


def _prepare_worker_source_with_hard_ad(row, source_path: Path) -> Path:
    job_id = str(row["id"])
    work_dir = _worker_job_work_dir(row)
    if not should_preappend_hard_ad_to_source(row):
        update_job(job_id, {"original_path": str(source_path), "work_dir": str(work_dir)})
        return source_path

    output_path = hard_ad_source_path(job_id, work_dir)
    try:
        if source_path.resolve() == output_path.resolve():
            update_job(job_id, {"original_path": str(source_path), "work_dir": str(work_dir)})
            return source_path
    except OSError:
        pass
    if output_path.exists() and output_path.stat().st_size > 1024:
        update_job(job_id, {"original_path": str(output_path), "work_dir": str(work_dir)})
        return output_path

    hard_ad_id = row_hard_ad_id(row)
    hard_ad = get_hard_ad(hard_ad_id)
    if hard_ad is None:
        raise RuntimeError(f"Hard ad asset is missing: {hard_ad_id}")
    update_job(job_id, {"phase": "Preparing Remix input", "progress": 7})
    append_hard_ad_to_video(
        main_video=source_path,
        ad=hard_ad,
        output_path=output_path,
        variant_profile=None,
    )
    if not output_path.exists() or output_path.stat().st_size < 1024:
        raise RuntimeError("Failed to include the hard ad in the Remix input.")
    update_job(job_id, {"original_path": str(output_path), "work_dir": str(work_dir)})
    return output_path


def _ensure_worker_source_original(row) -> Path | None:
    original_value = str(row["original_path"] or "").strip()
    if original_value:
        original_path = Path(original_value)
        if original_path.exists() and original_path.stat().st_size > 0:
            return _prepare_worker_source_with_hard_ad(row, original_path)

    source_type = str(row["source_type"] or "").strip()
    if source_type == "upload":
        source_ref = str(row["source_ref"] or "").strip()
        if source_ref.startswith("upload:"):
            upload_path = UPLOADS_DIR / Path(source_ref.split(":", 1)[1]).name
            if upload_path.exists() and upload_path.stat().st_size > 0:
                return _prepare_worker_source_with_hard_ad(row, upload_path)
        return None

    shortcode = _instagram_shortcode_from_row(row)
    if not shortcode:
        return None
    cached_preview = ensure_instagram_preview_file(shortcode)
    if cached_preview.exists() and cached_preview.stat().st_size > 0:
        return _prepare_worker_source_with_hard_ad(row, cached_preview)
    return None


def _read_env_values(path: Path) -> dict[str, str]:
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


def _read_secret_file(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except Exception:
        return ""


def _worker_runtime_config_payload() -> dict[str, Any]:
    env_values = _read_env_values(ENV_FILE)
    env: dict[str, str] = {}
    for key in (
        "HEYTOKEN_API_BASE",
        "HEYTOKEN_API_KEY",
        "NEXT_PUBLIC_SUPABASE_URL",
        "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
        "SUPABASE_BACKGROUND_BUCKET",
        "SUPABASE_BACKGROUND_LIST_CACHE_TTL_SEC",
    ):
        value = env_values.get(key, "") or os.getenv(key) or ""
        if value:
            env[key] = value
    if env.get("NEXT_PUBLIC_SUPABASE_URL"):
        env.setdefault("SUPABASE_BACKGROUND_LIST_CACHE_TTL_SEC", "86400")

    runtime_dir = PROJECTX_ROOT / "runtime"
    files: dict[str, str] = {}
    background_index = supabase_background_index_cache_payload(env_values)
    if background_index:
        background_index_json = json.dumps(background_index, ensure_ascii=False, indent=2)
        files[".worker-runtime/supabase_backgrounds_index.json"] = background_index_json
        files["services/video-worker/.runtime/supabase_backgrounds_index.json"] = background_index_json
    for name in (
        "comfly_api_key.txt",
        "vectorengine_api_key.txt",
        "fish_audio_api_key.txt",
        "sub2api_gemini_api_key.txt",
    ):
        value = _read_secret_file(runtime_dir / name)
        if value:
            files[f"services/projectX/runtime/{name}"] = value
    return {"env": env, "files": files}


def _zip_work_dir(job_id: str, work_dir: Path) -> Path:
    bundle_dir = _worker_uploads_dir() / job_id
    bundle_dir.mkdir(parents=True, exist_ok=True)
    target = bundle_dir / f"{job_id}_bundle.zip"
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
        for path in sorted(work_dir.rglob("*")):
            if not path.is_file() or path.suffix.lower() not in JOB_BUNDLE_ALLOWED_SUFFIXES:
                continue
            try:
                relative = path.relative_to(work_dir).as_posix()
            except ValueError:
                continue
            archive.write(path, relative)
    return target


def _job_download_bundle_dir() -> Path:
    path = RUNTIME_DIR / "job_download_bundles"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _delete_file_safely(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


def _stream_file_then_delete(path: Path):
    try:
        with path.open("rb") as handle:
            while chunk := handle.read(1024 * 1024):
                yield chunk
    finally:
        _delete_file_safely(path)


def _split_bundle_job_ids(value: str) -> list[str]:
    seen: set[str] = set()
    job_ids: list[str] = []
    for item in str(value or "").split(","):
        job_id = item.strip()
        if not job_id or job_id in seen:
            continue
        if not re.fullmatch(r"[a-zA-Z0-9_.-]{1,128}", job_id):
            raise HTTPException(status_code=400, detail="Invalid job id in bundle request.")
        seen.add(job_id)
        job_ids.append(job_id)
    if not job_ids:
        raise HTTPException(status_code=400, detail="Select at least one job to bundle.")
    if len(job_ids) > MAX_PUBLIC_JOB_BUNDLE_JOBS:
        raise HTTPException(status_code=400, detail=f"Bundle up to {MAX_PUBLIC_JOB_BUNDLE_JOBS} jobs at once.")
    return job_ids


def _bundle_job_dir_name(row, fallback_index: int) -> str:
    job_id = _safe_slug(str(row["id"] or f"job_{fallback_index}"), f"job_{fallback_index}")[:64]
    variant_index = row["variant_index"] if "variant_index" in row.keys() else None
    parent_job_id = str(row["parent_job_id"] or "") if "parent_job_id" in row.keys() else ""
    if parent_job_id or variant_index:
        try:
            prefix = f"variant-{max(1, int(variant_index or fallback_index)):03d}"
        except Exception:
            prefix = f"variant-{fallback_index:03d}"
    else:
        prefix = "main"
    return f"{prefix}-{job_id}"


def _write_public_job_bundle(
    rows: list[Any],
    label: str,
    *,
    include_artifacts: bool = True,
    include_metadata: bool = True,
) -> Path:
    root_name = _safe_slug(label or "remix-project", "remix-project")[:96]
    target = _job_download_bundle_dir() / f"{root_name}_{uuid.uuid4().hex[:8]}.zip"
    file_count = 0
    total_size = 0
    final_file_count = 0
    # Finals-only downloads are user-facing export zips written to disk and streamed
    # back, so they can safely be larger than internal worker bundles.
    size_limit = (
        MAX_WORKER_BUNDLE_UNCOMPRESSED_BYTES
        if include_artifacts or include_metadata
        else MAX_PUBLIC_JOB_BUNDLE_UNCOMPRESSED_BYTES
    )

    def reserve_file(size: int) -> None:
        nonlocal file_count, total_size
        file_count += 1
        if file_count > MAX_WORKER_BUNDLE_FILES:
            raise HTTPException(status_code=413, detail="Job bundle contains too many files.")
        total_size += max(0, int(size))
        if total_size > size_limit:
            actual_gb = total_size / 1_000_000_000
            limit_gb = size_limit / 1_000_000_000
            raise HTTPException(
                status_code=413,
                detail=f"Job bundle is too large ({actual_gb:.2f}GB > {limit_gb:.2f}GB).",
            )

    compression = zipfile.ZIP_DEFLATED if include_artifacts or include_metadata else zipfile.ZIP_STORED
    zip_kwargs: dict[str, Any] = {"compression": compression, "allowZip64": True}
    if compression == zipfile.ZIP_DEFLATED:
        zip_kwargs["compresslevel"] = 3

    try:
        with zipfile.ZipFile(target, "w", **zip_kwargs) as archive:
            for index, row in enumerate(rows, start=1):
                bundle_job_name = _bundle_job_dir_name(row, index)
                job_dir = f"{root_name}/{bundle_job_name}"
                if include_metadata:
                    try:
                        metadata_payload = row_to_job(row)
                    except Exception:
                        metadata_payload = dict(row)
                    metadata = json.dumps(metadata_payload, indent=2, ensure_ascii=False).encode("utf-8")
                    reserve_file(len(metadata))
                    archive.writestr(f"{job_dir}/job.json", metadata)

                final_path_value = str(row["final_path"] or "")
                if final_path_value:
                    final_path = Path(final_path_value)
                    if final_path.exists() and final_path.is_file() and final_path.suffix.lower() in JOB_BUNDLE_ALLOWED_SUFFIXES:
                        reserve_file(final_path.stat().st_size)
                        if include_artifacts or include_metadata:
                            archive.write(final_path, f"{job_dir}/final/{final_path.name}")
                        else:
                            archive.write(final_path, f"{root_name}/{bundle_job_name}{final_path.suffix.lower()}")
                        final_file_count += 1

                if not include_artifacts:
                    continue

                work_dir_value = str(row["work_dir"] or "")
                if not work_dir_value:
                    continue
                work_dir = Path(work_dir_value).resolve()
                if not work_dir.exists():
                    continue
                for path in sorted(work_dir.rglob("*")):
                    if not path.is_file() or path.suffix.lower() not in JOB_BUNDLE_ALLOWED_SUFFIXES:
                        continue
                    resolved = path.resolve()
                    try:
                        relative = resolved.relative_to(work_dir).as_posix()
                    except ValueError:
                        continue
                    reserve_file(path.stat().st_size)
                    archive.write(path, f"{job_dir}/artifacts/{relative}")
    except Exception:
        target.unlink(missing_ok=True)
        raise

    if not include_artifacts and not include_metadata and final_file_count == 0:
        target.unlink(missing_ok=True)
        raise HTTPException(status_code=404, detail="No final videos were found for this bundle.")
    return target


def _extract_worker_bundle(job_id: str, bundle_path: Path) -> Path:
    if not re.fullmatch(r"[a-zA-Z0-9_.-]{1,128}", str(job_id or "")):
        raise HTTPException(status_code=400, detail="Invalid worker job id.")
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    staging_dir = JOBS_DIR / f".{job_id}.remote-staging-{uuid.uuid4().hex}"
    staging_dir.mkdir(parents=False, exist_ok=False)
    try:
        with zipfile.ZipFile(bundle_path) as archive:
            file_count = 0
            total_size = 0
            target_root = staging_dir.resolve()
            for member in archive.infolist():
                member_path = (staging_dir / member.filename).resolve()
                if target_root not in member_path.parents and member_path != target_root:
                    raise HTTPException(status_code=400, detail="Invalid bundle path.")
                if member.is_dir():
                    continue
                file_count += 1
                if file_count > MAX_WORKER_BUNDLE_FILES:
                    raise HTTPException(status_code=413, detail="Worker bundle contains too many files.")
                total_size += int(member.file_size or 0)
                if total_size > MAX_WORKER_BUNDLE_UNCOMPRESSED_BYTES:
                    raise HTTPException(status_code=413, detail="Worker bundle is too large.")
            archive.extractall(staging_dir)
        return staging_dir
    except Exception:
        shutil.rmtree(staging_dir, ignore_errors=True)
        raise


def _promote_worker_bundle(job_id: str, staging_dir: Path) -> Path:
    jobs_root = JOBS_DIR.resolve()
    staging = staging_dir.resolve()
    if staging.parent != jobs_root or not staging.name.startswith(f".{job_id}.remote-staging-"):
        raise HTTPException(status_code=400, detail="Invalid worker staging directory.")
    canonical = JOBS_DIR / job_id
    backup = JOBS_DIR / f".{job_id}.remote-backup-{uuid.uuid4().hex}"
    had_canonical = canonical.exists() or canonical.is_symlink()
    if had_canonical:
        canonical.replace(backup)
    try:
        staging_dir.replace(canonical)
    except Exception:
        if had_canonical and backup.exists() and not canonical.exists():
            backup.replace(canonical)
        raise
    if backup.exists() or backup.is_symlink():
        if backup.is_dir() and not backup.is_symlink():
            shutil.rmtree(backup, ignore_errors=True)
        else:
            backup.unlink(missing_ok=True)
    return canonical


def _variant_selected_character_ids(
    selected_character_ids: list[str],
    variant_index: int,
    available_characters: dict[str, dict[str, Any]] | None = None,
) -> list[str]:
    available = available_characters or {str(item["id"]): item for item in _all_character_options()}
    return select_variant_character_ids(selected_character_ids, variant_index, available)


def _valid_character_pair(
    character_ids: list[str],
    available_characters: dict[str, dict[str, Any]],
) -> list[str]:
    valid_character_ids = [
        str(item).strip()
        for item in list(character_ids or [])
        if str(item).strip() and str(item).strip() in available_characters
    ]
    left_count = sum(1 for item in valid_character_ids if available_characters[item].get("slot") == "left")
    right_count = sum(1 for item in valid_character_ids if available_characters[item].get("slot") == "right")
    if len(valid_character_ids) == 2 and left_count == 1 and right_count == 1:
        return valid_character_ids
    return []


def _row_selected_character_ids(row: Any) -> list[str]:
    try:
        return [
            str(item).strip()
            for item in json.loads(str(row["selected_character_ids"] or "[]"))
            if str(item).strip()
        ]
    except Exception:
        return []


def _batch_variant_base_character_ids(
    row: Any,
    request: BatchVariantsRequest,
    available_characters: dict[str, dict[str, Any]],
) -> list[str]:
    request_character_ids = _valid_character_pair(
        [str(item).strip() for item in list(request.selectedCharacterIds or []) if str(item).strip()],
        available_characters,
    )
    if request_character_ids:
        return request_character_ids
    parent_character_ids = _valid_character_pair(_row_selected_character_ids(row), available_characters)
    if parent_character_ids:
        return parent_character_ids
    return []


def _validated_hard_ad_id(value: str) -> str | None:
    hard_ad_id = str(value or "").strip()
    if not hard_ad_id:
        return None
    hard_ad = get_hard_ad(hard_ad_id)
    if hard_ad is None:
        raise HTTPException(status_code=400, detail="Selected hard ad was not found.")
    if not bool(hard_ad.get("configuredEnabled", hard_ad.get("enabled", True))):
        raise HTTPException(status_code=400, detail="Selected hard ad is disabled.")
    health = str(hard_ad.get("health") or "").strip().lower()
    if health == "missing":
        raise HTTPException(
            status_code=400,
            detail="Selected hard ad is unavailable because its video file is missing.",
        )
    if health and health != "available":
        raise HTTPException(
            status_code=400,
            detail="Selected hard ad is unavailable because its video file is unreadable or invalid.",
        )
    if not bool(hard_ad.get("enabled", True)):
        raise HTTPException(status_code=400, detail="Selected hard ad is unavailable.")
    return hard_ad_id


def _validate_hard_ad_character_contract(
    hard_ad_id: str | None,
    character_ids: list[str],
) -> None:
    if not hard_ad_id:
        return
    ad = get_hard_ad(hard_ad_id)
    required_peter = (
        "peter_interviewcoder"
        if ad and is_interviewcoder_hard_ad(ad)
        else "peter_cluely"
        if ad and is_cluely_hard_ad(ad)
        else ""
    )
    if required_peter and required_peter not in set(character_ids):
        raise HTTPException(
            status_code=400,
            detail=f"Selected hard ad requires the {required_peter} asset.",
        )


def _validated_character_ids(
    character_ids: list[str],
    available_characters: dict[str, dict[str, Any]] | None = None,
) -> list[str]:
    available = available_characters or {
        str(item["id"]): item for item in _all_character_options()
    }
    valid = _valid_character_pair(character_ids, available)
    if not valid:
        raise HTTPException(
            status_code=400,
            detail="Select one left character track and one Peter appearance.",
        )
    left_id = next(
        (item for item in valid if available[item].get("slot") == "left"),
        "",
    )
    right_id = next(
        (item for item in valid if available[item].get("slot") == "right"),
        "",
    )
    if left_id not in REMIX_SELECTABLE_STEWIE_IDS:
        raise HTTPException(
            status_code=400,
            detail="New Remix jobs may use only Stewie Clean or Stewie Nano.",
        )
    return [left_id, right_id]


def _normalized_parent_title(value: str) -> str:
    title = _compact_video_title(value, "")
    if not title:
        raise HTTPException(status_code=400, detail="Parent name cannot be empty.")
    return title


def _compact_video_title(value: Any, fallback: str = "Untitled video") -> str:
    """Keep social caption metadata, but use a short clean operator label."""
    title = re.sub(r"https?://\S+", " ", str(value or ""), flags=re.IGNORECASE)
    title = re.sub(r"#[\w.-]+", " ", title, flags=re.UNICODE)
    title = re.sub(r"\s+", " ", title).strip() or fallback
    if len(title) <= 72:
        return title
    sliced = title[:71].rstrip()
    last_space = sliced.rfind(" ")
    if last_space >= 42:
        sliced = sliced[:last_space].rstrip()
    return f"{sliced}…"


def _row_field(row: Any, key: str, default: Any = None) -> Any:
    try:
        if hasattr(row, "keys") and key not in row.keys():
            return default
        return row[key]
    except Exception:
        return default


def _row_variant_index(row: Any, fallback_index: int) -> int | None:
    raw_value = _row_field(row, "variant_index")
    try:
        variant_index = int(raw_value or 0)
    except Exception:
        variant_index = 0
    if variant_index > 0:
        return variant_index
    parent_job_id = str(_row_field(row, "parent_job_id", "") or "").strip()
    if parent_job_id:
        return max(1, fallback_index)
    return None


def _renamed_job_title_for_parent(row: Any, parent_title: str, fallback_index: int) -> str:
    variant_index = _row_variant_index(row, fallback_index)
    if variant_index:
        return f"{parent_title} · variant {variant_index}"
    return parent_title


def _unique_job_ids(values: list[str], required_job_id: str) -> list[str]:
    seen: set[str] = set()
    job_ids: list[str] = []
    for raw_job_id in [required_job_id, *values]:
        job_id = str(raw_job_id or "").strip()
        if not job_id or job_id in seen:
            continue
        seen.add(job_id)
        job_ids.append(job_id)
    return job_ids


def _remix_source_metadata(video: dict[str, Any]) -> tuple[str | None, str | None]:
    # Profile intake already labels rows as @username. Preserve the same
    # creator-safety policy for manually loaded items from the six trusted
    # profiles, not only for items returned by automatic discovery.
    supplied_author_handle = normalize_instagram_handle(
        video.get("authorHandle")
        or video.get("author_handle")
        or video.get("sourceLabel")
        or video.get("source_label")
    )
    source_ref_key = instagram_source_key(video.get("sourceRef") or video.get("source_ref"))
    if video.get("autoDiscovered") is True:
        supplied_key = instagram_source_key(video.get("sourceKey") or video.get("source_key"))
        catalog_entry = remix_source_catalog_entry_for_key(supplied_key) if supplied_key else None
        catalog_author = normalize_instagram_handle(
            catalog_entry.get("authorHandle") if catalog_entry else None
        )
        catalog_source_key = instagram_source_key(
            catalog_entry.get("sourceUrl") if catalog_entry else None
        )
        if (
            not catalog_entry
            or catalog_author not in REMIX_INSTAGRAM_SOURCE_HANDLES
            or not supplied_key
            or supplied_key != source_ref_key
            or catalog_source_key != supplied_key
            or supplied_author_handle != catalog_author
        ):
            raise HTTPException(status_code=400, detail="Automatic Remix source identity does not match its Reel URL.")
        identity = json.dumps(
            {
                "authorHandle": catalog_author,
                "handles": [catalog_author],
                "forbiddenCreatorTerms": forbidden_creator_terms(catalog_author),
            },
            ensure_ascii=False,
        )
        return supplied_key, identity

    author_handle = supplied_author_handle
    if source_ref_key:
        catalog_entry = remix_source_catalog_entry_for_key(source_ref_key)
        catalog_author = normalize_instagram_handle(
            catalog_entry.get("authorHandle") if catalog_entry else None
        )
        if catalog_author in REMIX_INSTAGRAM_SOURCE_HANDLES:
            if (
                supplied_author_handle in REMIX_INSTAGRAM_SOURCE_HANDLES
                and supplied_author_handle != catalog_author
            ):
                raise HTTPException(
                    status_code=400,
                    detail="Remix source identity does not match its catalog Reel URL.",
                )
            author_handle = catalog_author
    trusted_author = author_handle in REMIX_INSTAGRAM_SOURCE_HANDLES
    identity: str | None = None
    if trusted_author:
        identity = json.dumps(
            {
                "authorHandle": author_handle,
                "handles": [author_handle],
                "forbiddenCreatorTerms": forbidden_creator_terms(author_handle),
            },
            ensure_ascii=False,
        )
    elif source_ref_key:
        # A manually pasted Reel may predate the discovery catalog. Apply the
        # safe, high-specificity aliases for all configured source accounts so
        # manual intake cannot bypass creator-profile/CTA cleanup. The alias
        # lists deliberately exclude ambiguous bare names such as Peter.
        all_terms = list(
            dict.fromkeys(
                term
                for handle in REMIX_INSTAGRAM_SOURCE_HANDLES
                for term in forbidden_creator_terms(handle)
            )
        )
        identity = json.dumps(
            {
                "authorHandle": None,
                "handles": list(REMIX_INSTAGRAM_SOURCE_HANDLES),
                "forbiddenCreatorTerms": all_terms,
            },
            ensure_ascii=False,
        )
    # Manual Instagram inputs also receive a stable key, so future automatic
    # discovery cannot reuse a Reel that the operator already queued by URL.
    return source_ref_key or None, identity


def _queue_job_payload(
    video: dict[str, Any],
    request: JobCreateRequest,
    *,
    variant_index: int = 1,
    variant_count: int = 1,
    validated_hard_ad_id: str | None = None,
    delivery_root_id: str | None = None,
) -> dict[str, Any]:
    job_id = f"job_{uuid.uuid4().hex[:8]}"
    mode_label = "Soft Ad" if request.projectMode == "ad" else "Growth"
    base_source_id = str(video.get("id") or job_id)
    base_title = _compact_video_title(video.get("title"), "Untitled video")
    title = base_title if variant_count <= 1 else f"{base_title} · variant {variant_index}"
    balanced_variation = request.variationStrategy == "balanced" and variant_count > 1
    subtitle_position = request.subtitlePosition
    video_style_id = request.videoStyleId
    if balanced_variation and variant_index % 2 == 0:
        if subtitle_position != "none":
            subtitle_position = "safe" if subtitle_position != "safe" else "bottom"
        video_style_id = "comedy" if video_style_id != "comedy" else "educational"
    poster_seed = str(video.get("posterSeed") or base_source_id or job_id)
    if variant_count > 1:
        poster_seed = f"{poster_seed}:variant:{variant_index}:{job_id}"
    output_label = f"{mode_label} · final render"
    if variant_count > 1:
        output_label = f"{output_label} · visual mix {variant_index}"
    selected_character_ids = (
        _variant_selected_character_ids(request.selectedCharacterIds, variant_index)
        if variant_count > 1
        else request.selectedCharacterIds
    )
    subtitle_template_id = (
        select_variant_subtitle_template(request.subtitleTemplateId, variant_index)
        if variant_count > 1
        else request.subtitleTemplateId
    )
    variant_subtitle_position = (
        select_variant_subtitle_position(subtitle_position, variant_index)
        if variant_count > 1
        else subtitle_position
    )
    remix_source_key, source_identity_json = _remix_source_metadata(video)
    return {
        "id": job_id,
        "source_video_id": base_source_id if variant_count <= 1 else f"{base_source_id}_v{variant_index}",
        "title": title,
        "status": "QUEUED",
        "phase": "Waiting for slot",
        "progress": 0,
        "created_at": now_iso(),
        "updated_at": now_iso(),
        "duration_label": str(video.get("durationLabel") or "00:40"),
        "source_type": str(video.get("sourceType") or "video"),
        "source_label": str(video.get("sourceLabel") or "Instagram reel"),
        "poster_seed": poster_seed,
        "source_ref": str(video.get("sourceRef") or ""),
        "preview_url": str(video.get("previewUrl") or ""),
        "credits_cost": 0,
        "selected_character_ids": json.dumps(selected_character_ids),
        "subtitle_template_id": subtitle_template_id,
        "subtitle_position": variant_subtitle_position,
        "resolution": "1080x1920",
        "output_label": output_label,
        "original_path": None,
        "work_dir": None,
        "final_path": None,
        "error_message": None,
        "credits_refunded": 0,
        "project_mode": request.projectMode,
        "video_style_id": video_style_id,
        "script_input_mode": request.scriptInputMode,
        "product_name": request.productName,
        "product_summary": request.productSummary,
        "product_url": request.productUrl,
        "target_audience": request.targetAudience,
        "cta_text": request.ctaText,
        "hard_ad_id": validated_hard_ad_id or _validated_hard_ad_id(request.hardAdId),
        "variant_index": variant_index if variant_count > 1 else None,
        "batch_variant_target": (
            int(request.batchVariantTarget)
            if variant_count == 1
            and request.projectMode == "growth"
            and int(request.batchVariantTarget) > 0
            else None
        ),
        "batch_variant_canary": (
            min(int(request.batchVariantCanary), int(request.batchVariantTarget))
            if variant_count == 1
            and request.projectMode == "growth"
            and int(request.batchVariantTarget) > 0
            and int(request.batchVariantCanary) > 0
            else None
        ),
        "remix_source_key": remix_source_key,
        "source_identity_json": source_identity_json,
        "delivery_root_id": delivery_root_id or f"remix:{job_id}",
        "request_key": str(request.requestKey or "").strip() or None,
        "company_id": str(request.companyId or "").strip() or None,
        "batch_day_key": str(request.batchDayKey or "").strip() or None,
    }


def _remix_automation_contract_matches(
    row: Any,
    request: JobCreateRequest,
    *,
    company_id: str,
    batch_day_key: str,
) -> bool:
    try:
        selected = json.loads(str(row["selected_character_ids"] or "[]"))
    except (KeyError, TypeError, ValueError):
        return False
    return bool(
        str(row["company_id"] or "") == company_id
        and str(row["batch_day_key"] or "") == batch_day_key
        and selected == request.selectedCharacterIds
        and str(row["hard_ad_id"] or "") == str(request.hardAdId or "").strip()
        and int(row["batch_variant_target"] or 0) == int(request.batchVariantTarget or 0)
        and int(
            (
                row["batch_variant_canary"]
                if "batch_variant_canary" in row.keys()
                else 0
            )
            or 0
        ) == int(request.batchVariantCanary or 0)
    )


@app.post("/api/jobs")
def create_jobs(request: JobCreateRequest) -> dict[str, Any]:
    selected_videos = [item for item in request.sourceVideos if bool(item.get("selected"))]
    if not selected_videos:
        raise HTTPException(status_code=400, detail="Select at least one video.")
    request.selectedCharacterIds = _validated_character_ids(request.selectedCharacterIds)
    variant_count = max(1, min(100, int(request.variantCount or 1)))
    requested_variant_count = variant_count
    request_key = str(request.requestKey or "").strip()
    company_id = str(request.companyId or "").strip().lower()
    batch_day_key = str(request.batchDayKey or "").strip()
    if request_key:
        if (
            len(selected_videos) != 1
            or variant_count != 1
            or len(request_key) > 160
            or company_id not in {"interviewcoder", "cluely"}
            or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", batch_day_key)
        ):
            raise HTTPException(
                status_code=400,
                detail="Automated Remix identity requires one master, a supported company, and a UTC YYYY-MM-DD batch day.",
            )
        existing = get_remix_job_row_by_request_key(request_key)
        if existing is not None:
            if not _remix_automation_contract_matches(
                existing,
                request,
                company_id=company_id,
                batch_day_key=batch_day_key,
            ):
                raise HTTPException(status_code=409, detail="Remix request key already belongs to a different contract.")
            return {
                "ok": True,
                "created": False,
                "jobs": [row_to_job(existing)],
                "user": get_user(),
            }
    if int(request.batchVariantTarget) > 0 and (
        variant_count != 1 or request.projectMode != "growth"
    ):
        raise HTTPException(
            status_code=400,
            detail="A batch variant target requires one growth master per selected source.",
        )
    if int(request.batchVariantCanary) > int(request.batchVariantTarget):
        raise HTTPException(
            status_code=400,
            detail="A batch variant canary cannot exceed its declared target.",
        )
    if len(selected_videos) * variant_count > 100:
        raise HTTPException(status_code=400, detail="Queue up to 100 remix jobs at once.")

    # Interactive growth batches must prove the source before they fan out.
    # Previously, variantCount=65 inserted 65 independent full-pipeline jobs at
    # once. A source with baked-in template gameplay, characters, or captions
    # could therefore consume many provider calls before the first rejection
    # was visible. Reuse the existing declared-master Canary contract instead:
    # render one master, then up to three variants, and release the remainder
    # only after every test render succeeds. Explicit automation/operator
    # contracts already provide their own target and remain unchanged.
    staged_interactive_growth = bool(
        not request_key
        and request.projectMode == "growth"
        and requested_variant_count > 1
        and int(request.batchVariantTarget or 0) == 0
    )
    if staged_interactive_growth:
        request.variantCount = 1
        request.batchVariantTarget = requested_variant_count
        request.batchVariantCanary = min(3, requested_variant_count)
        variant_count = 1
    selected_source_keys = [
        key
        for video in selected_videos
        if (key := instagram_source_key(video.get("sourceKey") or video.get("source_key")))
        or (key := instagram_source_key(video.get("sourceRef") or video.get("source_ref")))
    ]
    if len(selected_source_keys) != len(set(selected_source_keys)):
        raise HTTPException(status_code=400, detail="Each automatically discovered Reel can only be selected once.")
    hard_ad_id = _validated_hard_ad_id(request.hardAdId)
    _validate_hard_ad_character_contract(hard_ad_id, request.selectedCharacterIds)
    payloads: list[dict[str, Any]] = []
    for video in selected_videos:
        delivery_payloads = [
            _queue_job_payload(
                video,
                request,
                variant_index=variant_index,
                variant_count=variant_count,
                validated_hard_ad_id=hard_ad_id,
            )
            for variant_index in range(1, variant_count + 1)
        ]
        # The server creates the delivery identity. Every variant from this
        # one source/request shares it; a later request gets a new identity.
        delivery_root_id = f"remix:{delivery_payloads[0]['id']}"
        for payload in delivery_payloads:
            payload["delivery_root_id"] = delivery_root_id
        payloads.extend(delivery_payloads)
    try:
        create_jobs_without_internal_billing(payloads)
    except RemixSourceAlreadyClaimedError as exc:
        raise HTTPException(
            status_code=409,
            detail="This automatically discovered Reel was already queued or used. Refresh sources to pick a new one.",
        ) from exc
    except sqlite3.IntegrityError as exc:
        # The daily scheduler is a singleton, but this keeps idempotency atomic
        # if an operator/API replay races it between the pre-check and INSERT.
        existing = get_remix_job_row_by_request_key(request_key) if request_key else None
        if existing is None:
            raise
        if not _remix_automation_contract_matches(
            existing,
            request,
            company_id=company_id,
            batch_day_key=batch_day_key,
        ):
            raise HTTPException(
                status_code=409,
                detail="Remix request key was concurrently claimed by a different contract.",
            ) from exc
        return {
            "ok": True,
            "created": False,
            "jobs": [row_to_job(existing)],
            "user": get_user(),
        }
    trigger_queue()
    created_jobs = [
        row_to_job(row)
        for payload in payloads
        if (row := get_job_row(str(payload["id"]))) is not None
    ]
    return {
        "ok": True,
        "created": True,
        # Return only this request's jobs. Returning the entire historical
        # queue grew this response past common reverse-proxy limits and made a
        # successful bulk submission look like a failed request in the UI.
        "jobs": created_jobs,
        "user": get_user(),
    }


def _exclusive_job_payload(
    company_id: str,
    *,
    ordinal: int,
    count: int,
    title: str,
    request_key: str | None,
    batch_day_key: str,
) -> dict[str, Any]:
    job_id = f"job_{uuid.uuid4().hex[:8]}"
    base_title = title or f"{company_id} exclusive"
    return {
        "id": job_id,
        "source_video_id": f"exclusive_{company_id}_{ordinal}",
        "title": base_title if count <= 1 else f"{base_title} · {ordinal}/{count}",
        "status": "QUEUED",
        "phase": "Waiting for slot",
        "progress": 0,
        "created_at": now_iso(),
        "updated_at": now_iso(),
        # There is no source video: the script phase authors the content and
        # the duration is unknown until render.
        "duration_label": "—",
        "source_type": "exclusive",
        "source_label": company_id,
        "poster_seed": f"exclusive:{company_id}:{job_id}",
        "source_ref": None,
        "preview_url": None,
        # Server-owned production: exclusive jobs never debit credits.
        "credits_cost": 0,
        "selected_character_ids": "[]",
        "subtitle_template_id": "none",
        "subtitle_position": "none",
        "resolution": "1080x1920",
        "output_label": "Exclusive · final render",
        "original_path": None,
        "work_dir": None,
        "final_path": None,
        "error_message": None,
        "credits_refunded": 0,
        # ``pipeline`` is the lane discriminator; project_mode keeps its legacy
        # default so no remix-era switch statement grows a new case.
        "project_mode": "growth",
        "video_style_id": "educational",
        "script_input_mode": "topic",
        "pipeline": "exclusive",
        "company_id": company_id,
        "batch_day_key": batch_day_key,
        "request_key": request_key,
        "goal_title": base_title,
        # Ordinal within the request: pairs with request_key in the partial
        # unique index for idempotent creation (A10/Q6).
        "variant_index": ordinal,
        "generate_post_intent": 0,
    }


@app.post("/api/exclusive/jobs")
def create_exclusive_jobs_endpoint(request: ExclusiveJobsCreateRequest) -> dict[str, Any]:
    """Create a goal of N successful exclusive artifacts.

    N initial attempts are queued atomically with request_key idempotency.
    Failed attempts remain terminal and managed goals add fresh replacements.
    The rolling-24h EXCLUSIVE_DAILY_REQUEST_LIMIT_PER_CLIENT check counts
    requested successes at creation (§4.6), not replacement attempts. No
    credits are debited. There is no python lane thread to wake — the resident
    Node worker polls /api/worker/claim.
    """
    company_id = str(request.companyId or "").strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", company_id):
        raise HTTPException(status_code=400, detail="companyId must be a short lowercase slug.")
    count = int(request.count or 1)
    if count < 1 or count > 500:
        raise HTTPException(status_code=400, detail="Queue between 1 and 500 exclusive jobs at once.")
    request_key = (
        str(request.requestKey or "").strip()[:128]
        or f"exclusive:{company_id}:{uuid.uuid4().hex}"
    )
    existing_goal = get_exclusive_goal_summary(request_key)
    batch_day_key = (
        str(request.batchDayKey or "").strip()
        or str((existing_goal or {}).get("batchDayKey") or "").strip()
        or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    )
    base_title = (
        str(request.title or "").strip()
        or str((existing_goal or {}).get("baseTitle") or "").strip()
    )
    # Exclusive day grouping is UTC everywhere (Q5/A9: Library exday keys).
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", batch_day_key):
        raise HTTPException(status_code=400, detail="batchDayKey must be a UTC day (YYYY-MM-DD).")
    payloads = [
        _exclusive_job_payload(
            company_id,
            ordinal=ordinal,
            count=count,
            title=base_title,
            request_key=request_key,
            batch_day_key=batch_day_key,
        )
        for ordinal in range(1, count + 1)
    ]
    try:
        jobs, created = create_exclusive_jobs(payloads, company_id=company_id, request_key=request_key)
    except ExclusiveDailyLimitError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except ExclusiveRequestKeyConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {
        "ok": True,
        "created": created,
        "companyId": company_id,
        "requestKey": request_key,
        "batchDayKey": batch_day_key,
        "goal": get_exclusive_goal_summary(request_key),
        "jobs": jobs,
    }


def _is_managed_exclusive_goal_row(row: Any) -> bool:
    return (
        str(_worker_row_value(row, "pipeline", "") or "") == "exclusive"
        and int(_worker_row_value(row, "goal_target", 0) or 0) > 0
    )


def _daily_managed_remix_owner_row(row: Any) -> Any | None:
    """Resolve automation ownership through the master, failing closed by namespace."""

    if row_is_daily_remix_namespace_owned(row):
        return row
    parent_job_id = str(_worker_row_value(row, "parent_job_id", "") or "").strip()
    if not parent_job_id:
        return None
    parent = get_job_row(parent_job_id)
    if parent is not None and row_is_daily_remix_namespace_owned(parent):
        return parent
    return None


def _retry_job_from_row(row, *, trigger: bool = True) -> dict[str, Any]:
    job_id = str(row["id"])
    daily_managed_owner = _daily_managed_remix_owner_row(row)
    if daily_managed_owner is not None and str(row["status"] or "") == "PAUSED":
        resumed = resume_paused_job_if_unchanged(
            job_id,
            expected_updated_at=str(row["updated_at"] or ""),
        )
        if not resumed:
            raise HTTPException(
                status_code=409,
                detail="Job state changed before the resume could be applied.",
            )
        if trigger:
            trigger_queue()
        return {
            "ok": True,
            "job": next((item for item in list_jobs() if item["id"] == job_id), None),
            "user": get_user(),
        }
    if daily_managed_owner is not None:
        raise HTTPException(
            status_code=409,
            detail=(
                "Daily Remix attempts cannot be replayed in place. "
                "The managed lineage must preserve its Canary and attempt-budget audit."
            ),
        )
    if (
        _is_managed_exclusive_goal_row(row)
        and str(_worker_row_value(row, "status", "")) in {"FAILED", "COMPLETED"}
    ):
        raise HTTPException(
            status_code=409,
            detail=(
                "This job belongs to a successful-artifact goal and cannot be replayed. "
                "Failed attempts receive fresh replacement jobs; an open circuit requires "
                "operator review."
            ),
        )
    work_dir = Path(str(row["work_dir"])) if row["work_dir"] else None
    # A3: retrying a FAILED exclusive row is a deliberate fresh render
    # attempt. Consult the prior attempt's durable spend marker atomically;
    # a worker-lost marker must age past the orphan cooldown, then the marker
    # is cleared so the new worker may declare its own intent before one POST.
    if (
        str(_worker_row_value(row, "pipeline", "") or "") == "exclusive"
        and str(_worker_row_value(row, "status", "") or "") == "FAILED"
    ):
        try:
            retried = retry_failed_exclusive_job(job_id)
        except ExclusiveRetryCooldownError as exc:
            raise HTTPException(
                status_code=409,
                detail=str(exc),
                headers={"Retry-After": str(exc.retry_after_seconds)},
            ) from exc
        if not retried:
            raise HTTPException(
                status_code=409,
                detail="Exclusive job state changed before the retry could be applied.",
            )
        if trigger:
            trigger_queue()
        return {
            "ok": True,
            "job": next((item for item in list_jobs() if item["id"] == job_id), None),
            "user": get_user(),
        }

    if resumable_subtitle_base_video_for_row(row, work_dir):
        update_job(
            job_id,
            {
                "status": "PROCESSING",
                "phase": "Subtitle Render",
                "progress": 97,
                "error_message": None,
                "credits_cost": 0,
                "credits_refunded": 0,
            },
        )
        threading.Thread(target=resume_subtitle_render_job, args=(job_id,), daemon=True).start()
        return {"ok": True, "job": next((item for item in list_jobs() if item["id"] == job_id), None), "user": get_user()}

    if work_dir and work_dir.exists() and not _retry_should_preserve_work_dir(row, work_dir):
        shutil.rmtree(work_dir, ignore_errors=True)

    update_job(
        job_id,
        {
            "status": "QUEUED",
            "phase": "Waiting for slot",
            "progress": 0,
            "created_at": now_iso(),
            "error_message": None,
            "final_path": None,
            "credits_cost": 0,
            "credits_refunded": 0,
            # Human explicitly retried — give it a fresh resume budget.
            "resume_attempts": 0,
        },
    )
    if trigger:
        trigger_queue()
    return {"ok": True, "job": next((item for item in list_jobs() if item["id"] == job_id), None), "user": get_user()}


def _stop_job_from_row(row) -> dict[str, Any]:
    job_id = str(row["id"])
    work_dir = Path(str(row["work_dir"])) if row["work_dir"] else None
    # CAS first, kill after: a /fail (goal reconcile spawns a replacement) or
    # completion landing between the caller's snapshot and this write must
    # win — an unconditional PAUSED write would launder a terminal goal
    # original into a replayable state next to its replacement.
    paused = pause_job_if_active_snapshot(
        job_id,
        expected_status=str(row["status"] or ""),
        expected_updated_at=str(row["updated_at"] or ""),
    )
    if not paused:
        raise HTTPException(
            status_code=409,
            detail="Job state changed before the stop could be applied.",
        )
    if int(_worker_row_value(row, "credits_cost", 0) or 0) > 0:
        # A paused job is recoverable, so return its wallet credits now and
        # let _retry_job_from_row debit them again only if the operator later
        # resumes it. Otherwise a stopped batch permanently strands the full
        # batch cost and prevents the operator from choosing a better source.
        refund_failed_job_credits(job_id, "Refunded paused job")
    stop_job(job_id, work_dir)
    return {"ok": True}


@app.post("/api/jobs/{job_id}/retry")
def retry_job(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if row["status"] == "PROCESSING":
        raise HTTPException(status_code=400, detail="Stop the job before retrying it.")
    return _retry_job_from_row(row)


@app.post("/api/jobs/{job_id}/stop")
def stop_job_endpoint(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return _stop_job_from_row(row)


@app.post("/api/jobs/batch-action")
def batch_job_action(request: JobBatchActionRequest) -> dict[str, Any]:
    action = str(request.action or "").strip().lower()
    if action not in {"pause", "stop", "start", "retry"}:
        raise HTTPException(status_code=400, detail="Unsupported batch action.")

    job_ids: list[str] = []
    seen: set[str] = set()
    for raw_job_id in request.jobIds:
        job_id = str(raw_job_id or "").strip()
        if not job_id or job_id in seen:
            continue
        seen.add(job_id)
        job_ids.append(job_id)
    if not job_ids:
        raise HTTPException(status_code=400, detail="Pick at least one job.")
    if len(job_ids) > 200:
        raise HTTPException(status_code=400, detail="Batch action is limited to 200 jobs.")

    changed: list[str] = []
    skipped: list[dict[str, str]] = []
    missing: list[str] = []

    for job_id in job_ids:
        row = get_job_row(job_id)
        if row is None:
            missing.append(job_id)
            continue
        status = str(row["status"] or "")

        try:
            if (
                action in {"start", "retry"}
                and _daily_managed_remix_owner_row(row) is not None
                and not (action == "start" and status == "PAUSED")
            ):
                skipped.append(
                    {
                        "id": job_id,
                        "reason": (
                            "daily Remix attempts are automation-managed; "
                            "use lineage reconciliation"
                        ),
                    }
                )
                continue
            if action in {"pause", "stop"}:
                if status not in {"QUEUED", "PROCESSING"}:
                    skipped.append({"id": job_id, "reason": "job is not active"})
                    continue
                _stop_job_from_row(row)
                changed.append(job_id)
                continue

            if action == "start":
                if status in {"PAUSED", "FAILED"}:
                    _retry_job_from_row(row, trigger=False)
                    changed.append(job_id)
                    continue
                if status == "QUEUED":
                    changed.append(job_id)
                    continue
                if status == "PROCESSING":
                    if _job_has_live_process(job_id) or _exclusive_job_is_recently_alive(row):
                        skipped.append({"id": job_id, "reason": "job is already processing"})
                        continue
                    if _is_managed_exclusive_goal_row(row):
                        skipped.append(
                            {
                                "id": job_id,
                                "reason": (
                                    "managed success-goal attempts cannot be restarted in place; "
                                    "worker loss creates a fresh replacement"
                                ),
                            }
                        )
                        continue
                    applied = requeue_processing_job_if_unchanged(
                        job_id,
                        expected_updated_at=str(row["updated_at"] or ""),
                    )
                    if not applied:
                        skipped.append({"id": job_id, "reason": "job state changed"})
                        continue
                    changed.append(job_id)
                    continue
                if status == "COMPLETED":
                    continue
                skipped.append({"id": job_id, "reason": "job cannot be started"})
                continue

            if status != "FAILED":
                skipped.append({"id": job_id, "reason": "job is not failed"})
                continue
            _retry_job_from_row(row, trigger=False)
            changed.append(job_id)
        except HTTPException as exc:
            detail = exc.detail if isinstance(exc.detail, str) else "action failed"
            skipped.append({"id": job_id, "reason": detail})
        except Exception as exc:
            skipped.append({"id": job_id, "reason": str(exc)})

    if action in {"start", "retry"} and changed:
        trigger_queue()

    return {
        "ok": True,
        "action": action,
        "changed": changed,
        "skipped": skipped,
        "missing": missing,
        "user": get_user(),
    }


@app.patch("/api/jobs/{job_id}/parent-title")
def rename_job_parent_title(job_id: str, request: JobParentRenameRequest) -> dict[str, Any]:
    parent_title = _normalized_parent_title(request.title)
    anchor_row = get_job_row(job_id)
    if anchor_row is None:
        raise HTTPException(status_code=404, detail="Job not found.")

    job_ids = _unique_job_ids(request.jobIds, job_id)
    if len(job_ids) > MAX_PUBLIC_JOB_BUNDLE_JOBS:
        raise HTTPException(status_code=400, detail=f"Rename up to {MAX_PUBLIC_JOB_BUNDLE_JOBS} jobs at once.")

    rows = []
    missing: list[str] = []
    for item in job_ids:
        row = get_job_row(item)
        if row is None:
            missing.append(item)
            continue
        rows.append(row)

    if not rows:
        raise HTTPException(status_code=404, detail="No matching jobs found.")

    changed: list[str] = []
    for index, row in enumerate(rows, start=1):
        new_title = _renamed_job_title_for_parent(row, parent_title, index)
        old_title = str(row["title"] or "")
        patch: dict[str, Any] = {"title": new_title}
        output_label = str(row["output_label"] or "")
        if old_title and old_title in output_label:
            patch["output_label"] = output_label.replace(old_title, new_title, 1)
        update_job(str(row["id"]), patch)
        changed.append(str(row["id"]))

    return {
        "ok": True,
        "title": parent_title,
        "changed": changed,
        "missing": missing,
    }


@app.post("/api/jobs/batch-delete")
def remove_jobs(request: JobBatchDeleteRequest) -> dict[str, Any]:
    job_ids = _unique_job_ids(request.jobIds, "")
    if not job_ids:
        raise HTTPException(status_code=400, detail="Pick at least one job.")
    if len(job_ids) > 200:
        raise HTTPException(status_code=400, detail="Batch delete is limited to 200 jobs.")

    deleted: list[str] = []
    skipped: list[dict[str, str]] = []
    missing: list[str] = []
    for job_id in job_ids:
        try:
            remove_job(job_id)
            deleted.append(job_id)
        except HTTPException as exc:
            if exc.status_code == 404:
                missing.append(job_id)
                continue
            detail = exc.detail if isinstance(exc.detail, str) else "delete failed"
            skipped.append({"id": job_id, "reason": detail})

    return {
        "ok": True,
        "deleted": deleted,
        "skipped": skipped,
        "missing": missing,
    }


@app.delete("/api/jobs/{job_id}")
def remove_job(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if row["status"] == "PROCESSING":
        raise HTTPException(status_code=400, detail="Stop the job before removing it.")
    if _daily_managed_remix_owner_row(row) is not None:
        raise HTTPException(
            status_code=409,
            detail=(
                "Daily Remix masters and variants cannot be removed because their rows "
                "are part of Canary, success, and attempt-budget accounting."
            ),
        )
    if job_has_children(job_id):
        raise HTTPException(
            status_code=409,
            detail="A batch master with child variants cannot be removed.",
        )
    if _is_managed_exclusive_goal_row(row):
        raise HTTPException(
            status_code=409,
            detail=(
                "Jobs owned by a successful-artifact goal cannot be removed because "
                "their audit rows are part of target accounting. Clean completed cache instead."
            ),
        )
    delete_outcome = delete_job_if_batch_inactive(job_id)
    if delete_outcome == "not_found":
        raise HTTPException(status_code=404, detail="Job not found.")
    if delete_outcome == "processing":
        raise HTTPException(status_code=400, detail="Stop the job before removing it.")
    if delete_outcome == "batch_active":
        raise HTTPException(
            status_code=409,
            detail=(
                "This video belongs to an active batch. Pause or finish the whole "
                "batch before deleting any of its videos."
            ),
        )
    if delete_outcome == "has_children":
        raise HTTPException(
            status_code=409,
            detail="A batch master with child variants cannot be removed.",
        )
    storage = remove_job_storage(row)
    return {"ok": True, "storage": storage}


@app.get("/api/storage/reclaim-verdicts")
def storage_reclaim_verdicts() -> dict[str, Any]:
    """Which job work dirs a disk reclaimer may take, and which it must not.

    Exists so an operator-side janitor can ask instead of inferring. Inferring
    from "does this row have children" is what made two completed masters
    unfannable: a master that has just completed has none yet.
    """

    verdicts = [job_dir_reclaim_verdict(row) for row in list_job_rows()]
    return {
        "ok": True,
        "verdicts": verdicts,
        "protectedJobIds": [
            item["jobId"] for item in verdicts if not item["reclaimable"]
        ],
    }


@app.post("/api/storage/cleanup")
def cleanup_storage(request: StorageCleanupRequest) -> dict[str, Any]:
    return cleanup_runtime_storage(
        dry_run=bool(request.dryRun),
        clean_completed=bool(request.cleanCompleted),
        clean_orphans=bool(request.cleanOrphans),
        ignore_root_grace=bool(request.ignoreRootGrace),
    )


@app.post("/api/jobs/{job_id}/cleanup-cache")
def cleanup_job_cache(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if row["status"] == "PROCESSING":
        raise HTTPException(status_code=400, detail="Stop the job before cleaning cache.")
    result = cleanup_completed_job_cache(row, dry_run=False, ignore_root_grace=True)
    return {"ok": bool(result.get("ok")), "storage": result}


def _work_dir_artifacts(job_id: str) -> list[dict[str, str]]:
    row = get_job_row(job_id)
    if row is None or not row["work_dir"]:
        return []
    work_dir = Path(str(row["work_dir"]))
    if not work_dir.exists():
        return []

    artifacts: list[dict[str, str]] = []
    for path in sorted(work_dir.rglob("*")):
        if not path.is_file():
            continue
        if path.suffix.lower() not in {".json", ".mp4", ".txt", ".srt", ".jpg", ".png", ".ass"}:
            continue
        relative = path.relative_to(work_dir).as_posix()
        artifacts.append(
            {
                "name": path.name,
                "relativePath": relative,
                "downloadUrl": f"/api/jobs/{job_id}/artifacts/{relative}",
            }
        )
        if len(artifacts) >= 40:
            break
    return artifacts


@app.get("/api/jobs/{job_id}/artifacts")
def job_artifacts(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    artifacts = _work_dir_artifacts(job_id)
    if row["final_path"]:
        final_path = Path(str(row["final_path"]))
        if final_path.exists():
            artifacts.insert(
                0,
                {
                    "name": final_path.name,
                    "relativePath": "final output",
                    "downloadUrl": f"/api/jobs/{job_id}/download?download=1",
                },
            )
    return {"artifacts": artifacts}


@app.get("/api/jobs/{job_id}/artifacts/{artifact_path:path}")
def artifact_file(job_id: str, artifact_path: str):
    row = get_job_row(job_id)
    if row is None or not row["work_dir"]:
        raise HTTPException(status_code=404, detail="Artifact not found.")
    work_dir = Path(str(row["work_dir"])).resolve()
    target = (work_dir / artifact_path).resolve()
    if work_dir not in target.parents and target != work_dir:
        raise HTTPException(status_code=400, detail="Invalid artifact path.")
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Artifact not found.")
    return FileResponse(target)


@app.get("/api/jobs/{job_id}/download")
def download_job(job_id: str, download: int = Query(default=0)) -> FileResponse:
    row = get_job_row(job_id)
    if row is None or not row["final_path"]:
        raise HTTPException(status_code=404, detail="Final video not found.")
    target = Path(str(row["final_path"]))
    if not target.exists():
        raise HTTPException(status_code=404, detail="Final video not found.")
    target_name = target.name.lower()
    if str(row["project_mode"] or "") == "ad" and (
        str(row["phase"] or "").lower().startswith("draft")
        or "_full_video_case_" in target_name
        or target_name.endswith("_case.mp4")
        or "_case_v" in target_name
    ):
        raise HTTPException(status_code=409, detail="Soft Ad draft is not a final render. Click Render final ad first.")
    filename = target.name if int(download or 0) else None
    return FileResponse(target, filename=filename)


@app.get("/api/jobs/download-bundle")
def download_jobs_bundle(
    jobIds: str = Query(default=""),
    label: str = Query(default="remix-project"),
    mode: str = Query(default="full"),
) -> StreamingResponse:
    job_ids = _split_bundle_job_ids(jobIds)
    normalized_mode = str(mode or "full").strip().lower()
    if normalized_mode not in {"full", "finals"}:
        raise HTTPException(status_code=400, detail="Bundle mode must be 'full' or 'finals'.")
    rows = []
    for item in job_ids:
        row = get_job_row(item)
        if row is None:
            raise HTTPException(status_code=404, detail=f"Job {item} was not found.")
        rows.append(row)
    bundle = _write_public_job_bundle(
        rows,
        label,
        include_artifacts=normalized_mode == "full",
        include_metadata=normalized_mode == "full",
    )
    headers = {
        "Content-Disposition": f'attachment; filename="{bundle.name}"',
        "Content-Length": str(bundle.stat().st_size),
    }
    return StreamingResponse(_stream_file_then_delete(bundle), media_type="application/zip", headers=headers)


def _mark_fanout(job_id: str, *, state: str, blocked_reason: str = "") -> None:
    """Advisory fan-out bookkeeping — never fail a request over it.

    The mark exists so reclaimers and pollers can tell a fanned master from an
    unfanned one. Losing the write costs observability, but raising here would
    fail a request whose variants already exist and invite a double fan.
    """

    try:
        update_job_fanout(job_id, state=state, blocked_reason=blocked_reason)
    except Exception as exc:
        print(f"[batch-variants] could not record fan-out state for {job_id}: {exc}", flush=True)


def _contract_json_with_remix_recipe(
    raw_contract: Any,
    recipe_snapshot: dict[str, Any],
) -> Any:
    """Deep-preserve the parent contract while stamping a valid recipe."""

    if recipe_snapshot.get("enabled") is not True:
        return raw_contract
    if isinstance(raw_contract, dict):
        contract = json.loads(json.dumps(raw_contract))
    elif raw_contract is None or not str(raw_contract).strip():
        contract = {}
    else:
        try:
            parsed = json.loads(str(raw_contract))
        except (TypeError, ValueError) as exc:
            raise ValueError("Parent contract_json is malformed; refusing to overwrite it") from exc
        if not isinstance(parsed, dict):
            raise ValueError("Parent contract_json is not an object; refusing to overwrite it")
        contract = parsed
    contract["remixRecipe"] = json.loads(json.dumps(recipe_snapshot))
    return json.dumps(contract, ensure_ascii=False, sort_keys=True)


def _create_batch_variants(
    job_id: str,
    request: BatchVariantsRequest,
    *,
    target_total: int | None = None,
    completed_fanout_state: str = "complete",
    successful_target: int | None = None,
    max_attempts: int | None = None,
) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if str(row["status"] or "") != "COMPLETED":
        raise HTTPException(status_code=400, detail="Only completed jobs can be batch-varied.")
    project_mode = str(row["project_mode"] or "growth")
    hard_ad_id = _validated_hard_ad_id(request.hardAdId)
    full_remix_for_hard_ad_change = bool(
        project_mode == "growth" and hard_ad_id != row_hard_ad_id(row)
    )

    parent_work_dir = Path(str(row["work_dir"] or ""))
    snapshot_work_dir = batch_master_snapshot_work_dir(job_id)
    if not full_remix_for_hard_ad_change and snapshot_work_dir is not None:
        parent_work_dir = snapshot_work_dir
    if not full_remix_for_hard_ad_change and not parent_work_dir.exists():
        # The work dir can be reclaimed between completion and the first fan.
        # Rebuild it from the master snapshot rather than failing; only report
        # the master unusable when no snapshot survives either.
        restored = restore_batch_master_work_dir(row)
        if restored is not None:
            parent_work_dir = restored
        else:
            reason = (
                "The master's work dir was reclaimed before fan-out and no "
                "artifact snapshot survives. Re-render the master to fan it."
            )
            _mark_fanout(job_id, state=FANOUT_STATE_BLOCKED, blocked_reason=reason)
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "master_artifacts_reclaimed",
                    "message": "Parent job work dir is missing; this video cannot be used as a batch master.",
                    "remedy": reason,
                    "retryable": False,
                    "jobId": job_id,
                    "snapshotAvailable": batch_master_snapshot_available(job_id),
                },
            )
    if project_mode == "growth":
        # A hard-ad change re-runs the whole remix from the source (the ad is
        # concatenated into the source before planning), so the parent's case
        # artifacts are irrelevant and must not be required here.
        if not full_remix_for_hard_ad_change:
            quality = (
                read_interviewcoder_master_quality_proof(
                    row,
                    work_dir=snapshot_work_dir,
                )
                if snapshot_work_dir is not None
                else None
            )
            if quality is None:
                quality = interviewcoder_master_quality_verdict(row)
            if not quality.get("ok"):
                reason = str(
                    quality.get("reason")
                    or "Parent master failed the InterviewCoder publish contract."
                )
                _mark_fanout(job_id, state=FANOUT_STATE_BLOCKED, blocked_reason=reason)
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "master_quality_unverified",
                        "message": reason,
                        "retryable": False,
                        "jobId": job_id,
                    },
                )
            case_video, case_plan, _ = resolve_batch_case_artifacts(parent_work_dir)
            if case_video is None:
                raise HTTPException(status_code=400, detail="Parent job is missing the case video needed for batch variants.")
            if case_plan is None:
                raise HTTPException(status_code=400, detail="Parent job is missing scene plan data needed for batch variants.")
    elif project_mode == "ad":
        editor_state = row_to_job(row).get("editorState") or {}
        final_path = Path(str(row["final_path"] or ""))
        if not editor_state or not dict(editor_state.get("plan") or {}).get("scenes"):
            raise HTTPException(status_code=400, detail="Soft Ad parent is missing editor state needed for variants.")
        if not final_path.exists():
            raise HTTPException(status_code=400, detail="Soft Ad parent must be rendered before creating variants.")
        try:
            preflight_soft_ad_editor_state(row=row, editor_state=editor_state)
        except Exception as exc:
            detail = str(exc)
            raise HTTPException(
                status_code=409,
                detail=(
                    "Soft Ad variant source media is missing or expired. "
                    "Open the Remix editor, replace the missing scene assets, or restore the original source video before creating variants. "
                    f"{detail}"
                ),
            ) from exc
    else:
        raise HTTPException(status_code=400, detail="Unsupported project mode for batch variants.")

    count = max(1, min(100, int(request.count)))
    base_subtitle_template = request.subtitleTemplateId.strip() or str(row["subtitle_template_id"] or "signal-yellow")
    base_subtitle_position = request.subtitlePosition.strip() or str(row["subtitle_position"] or "bottom")
    available_characters = {item["id"]: item for item in _all_character_options()}
    base_selected_character_ids = _batch_variant_base_character_ids(row, request, available_characters)
    base_selected_character_ids = _validated_character_ids(
        base_selected_character_ids,
        available_characters,
    )
    company_id = str(row["company_id"] or "").strip().casefold() if "company_id" in row.keys() else ""
    recipe_snapshot, generation_weights = generation_recipe_context(company_id)
    try:
        variant_contract_json = _contract_json_with_remix_recipe(
            row["contract_json"] if "contract_json" in row.keys() else None,
            recipe_snapshot,
        )
    except ValueError as exc:
        _mark_fanout(job_id, state=FANOUT_STATE_BLOCKED, blocked_reason=str(exc))
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    def build_variant_payload(variant_index: int) -> dict[str, Any]:
        variant_id = f"{job_id}_v{variant_index}_{uuid.uuid4().hex[:6]}"
        variant_character_ids = _variant_selected_character_ids(
            base_selected_character_ids,
            variant_index,
            available_characters,
        )
        recipe_seed = f"{job_id}:{variant_index}"
        subtitle_template = select_variant_subtitle_template(
            base_subtitle_template,
            variant_index,
            recipe_seed,
            company_id,
            generation_weights,
        )
        subtitle_position = select_variant_subtitle_position(
            base_subtitle_position,
            variant_index,
            recipe_seed,
            company_id,
            generation_weights,
        )
        now = now_iso()
        return {
                "id": variant_id,
                "source_video_id": str(row["source_video_id"] or ""),
                "title": f"{row['title']} · variant {variant_index}",
                "status": "QUEUED",
                "phase": "Queued",
                "progress": 0,
                "created_at": now,
                "updated_at": now,
                "duration_label": str(row["duration_label"] or ""),
                "source_type": str(row["source_type"] or ""),
                "source_label": str(row["source_label"] or ""),
                "poster_seed": str(row["poster_seed"] or variant_id),
                "source_ref": row["source_ref"],
                "preview_url": row["preview_url"],
                "credits_cost": 0,
                "selected_character_ids": json.dumps(variant_character_ids),
                "subtitle_template_id": subtitle_template,
                "subtitle_position": subtitle_position,
                "resolution": str(row["resolution"] or "1080x1920"),
                "output_label": f"{row['title']} · variant {variant_index}",
                "original_path": None if full_remix_for_hard_ad_change else row["original_path"],
                "work_dir": None,
                "final_path": None,
                "error_message": None,
                "credits_refunded": 0,
                "project_mode": project_mode,
                "video_style_id": str(row["video_style_id"] or "educational"),
                "script_input_mode": str(row["script_input_mode"] or "topic"),
                "product_name": row["product_name"] if "product_name" in row.keys() else None,
                "product_summary": row["product_summary"] if "product_summary" in row.keys() else None,
                "product_url": row["product_url"] if "product_url" in row.keys() else None,
                "target_audience": row["target_audience"] if "target_audience" in row.keys() else None,
                "cta_text": row["cta_text"] if "cta_text" in row.keys() else None,
                "editor_state_json": row["editor_state_json"] if "editor_state_json" in row.keys() else None,
                "hard_ad_id": hard_ad_id,
                "parent_job_id": job_id,
                "variant_index": variant_index,
                "remix_source_key": row["remix_source_key"] if "remix_source_key" in row.keys() else None,
                "source_identity_json": row["source_identity_json"] if "source_identity_json" in row.keys() else None,
                "contamination_manifest_path": (
                    row["contamination_manifest_path"]
                    if not full_remix_for_hard_ad_change and "contamination_manifest_path" in row.keys()
                    else None
                ),
                "delivery_root_id": (
                    str(row["delivery_root_id"] or "")
                    if "delivery_root_id" in row.keys()
                    else f"remix:{job_id}"
                ) or f"remix:{job_id}",
                "company_id": company_id or None,
                "batch_day_key": row["batch_day_key"] if "batch_day_key" in row.keys() else None,
                "contract_json": variant_contract_json,
            }

    try:
        if successful_target is not None:
            inserted = insert_batch_variant_replacement_jobs(
                job_id,
                successful_target,
                max_attempts or max(int(successful_target), int(successful_target) * 2),
                build_variant_payload,
            )
        elif completed_fanout_state == "complete":
            inserted = insert_batch_variant_jobs(
                job_id,
                count,
                build_variant_payload,
                target_total=target_total,
            )
        else:
            inserted = insert_batch_variant_jobs(
                job_id,
                count,
                build_variant_payload,
                target_total=target_total,
                completed_fanout_state=completed_fanout_state,
            )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    created_ids = [str(payload["id"]) for payload in inserted["created"]]
    if created_ids:
        trigger_queue()
    return {
        "ok": True,
        "parentJobId": job_id,
        "count": len(created_ids),
        "variantJobIds": created_ids,
        "existingCount": inserted["existingCount"],
        "totalCount": inserted["totalCount"],
        "targetTotal": inserted["targetTotal"],
        "targetSatisfied": inserted["targetSatisfied"],
        "completedCount": inserted.get("completedCount"),
        "viableCount": inserted.get("viableCount"),
        "budgetExhausted": inserted.get("budgetExhausted", False),
        "fanoutState": inserted.get("fanoutState"),
        "blockedReason": inserted.get("blockedReason"),
    }


@app.post("/api/jobs/{job_id}/batch-variants")
def create_batch_variants(job_id: str, request: BatchVariantsRequest) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if _daily_managed_remix_owner_row(row) is not None:
        raise HTTPException(
            status_code=409,
            detail=(
                "Daily Remix fan-out is automation-managed. "
                "Use the reconcile endpoint; manual waves cannot bypass Canary gating."
            ),
        )
    return _create_batch_variants(job_id, request)


@app.post("/api/jobs/{job_id}/reconcile-fanout")
def reconcile_batch_variants(job_id: str) -> dict[str, Any]:
    """Idempotent scheduler backstop for staged Remix fan-out."""

    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if str(row["parent_job_id"] or "").strip():
        raise HTTPException(status_code=400, detail="Only a Remix master can reconcile fan-out.")
    return reconcile_declared_fanout(job_id)


def create_declared_batch_variants(
    job_id: str,
    request: BatchVariantsRequest,
    *,
    target_total: int | None = None,
    completed_fanout_state: str = "complete",
) -> dict[str, Any]:
    """Fill a master's declared target without adding a duplicate wave."""

    return _create_batch_variants(
        job_id,
        request,
        target_total=int(request.count) if target_total is None else int(target_total),
        completed_fanout_state=completed_fanout_state,
    )


def reconcile_declared_batch_replacements(
    job_id: str,
    request: BatchVariantsRequest,
    *,
    success_target: int,
    max_attempts: int,
) -> dict[str, Any]:
    """Fill only the deficit between viable children and required successes."""

    return _create_batch_variants(
        job_id,
        request,
        successful_target=success_target,
        max_attempts=max_attempts,
        completed_fanout_state="fanout",
    )


@app.get("/fix", response_class=HTMLResponse)
def fix_page() -> str:
    return (STATIC_DIR / "fix.html").read_text(encoding="utf-8")


SOURCE_COVERAGE_FAILURE_RE = re.compile(
    r"Source suitability preflight could not be realized by the extraction plan:\s*"
    r"only\s+(?P<retained>\d+(?:\.\d+)?)s\s+of admitted B-roll remains;\s*"
    r"(?P<required>\d+(?:\.\d+)?)s\s+is required\.?",
    re.IGNORECASE,
)
BROLL_QA_FAILURE_RE = re.compile(
    r"B-roll extraction QA|"
    r"background(?:_|[ -])leak(?:age|s)?|"
    r"character(?:_|[ -])leak(?:s)?|"
    r"subtitle(?:_|[ -])leak(?:s|age)?|"
    r"missing(?:_|[ -])material|"
    r"overtrimmed|undertrimmed|wrong(?:_|[ -])region",
    re.IGNORECASE,
)


def _fix_editor_mode(row: Any) -> str | None:
    status = str(row["status"] or "")
    if status == "COMPLETED":
        return "qa"
    # Keep an in-flight repair reopenable.  The page loads fix-status and
    # fix-context together; rejecting the context while the reserved parent is
    # PROCESSING made a refresh replace the live progress UI with
    # "Error loading job" even though the repair was healthy.
    if status == "PROCESSING" and str(row["phase"] or "") == "B-roll repair":
        return "qa"
    if status != "FAILED":
        return None
    if str(row["phase"] or "") == "B-roll repair failed":
        return "qa"
    error = str(row["error_message"] or "") if "error_message" in row.keys() else ""
    if SOURCE_COVERAGE_FAILURE_RE.search(error):
        return "coverage"
    if BROLL_QA_FAILURE_RE.search(error):
        return "qa"
    return None


def _coverage_failure_context(row: Any) -> dict[str, float] | None:
    error = str(row["error_message"] or "") if "error_message" in row.keys() else ""
    match = SOURCE_COVERAGE_FAILURE_RE.search(error)
    if match is None:
        return None
    retained = float(match.group("retained"))
    required = float(match.group("required"))
    return {
        "retainedSec": retained,
        "requiredSec": required,
        "deficitSec": round(max(0.0, required - retained), 3),
    }


def _fix_editor_row(job_id: str):
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if str(row["project_mode"] or "growth") != "growth":
        raise HTTPException(status_code=400, detail="Fix segments is only available for Growth mode jobs.")
    if _fix_editor_mode(row) is not None:
        return row
    raise HTTPException(
        status_code=400,
        detail="Only completed jobs, B-roll QA failures, or clean-coverage shortfalls can be opened in the Fix Editor.",
    )


def _fix_context_issues(work_dir: Path) -> list[dict[str, Any]]:
    if not work_dir.exists():
        return []
    reports = sorted(
        (
            path
            for path in work_dir.glob("**/*.json")
            if "qa" in path.name.lower() or "audit" in path.name.lower()
        ),
        key=lambda path: path.stat().st_mtime,
        reverse=True,
    )
    # A failed render can have several historical QA/repair rounds in the same
    # work directory.  Only the newest real QA verdict describes the plan the
    # Fix Editor opens.  Aggregating every older report made already-repaired
    # ranges reappear (and could turn two current findings into dozens of
    # misleading rows for the operator).
    current_payload: dict[str, Any] | None = None
    for report in reports:
        try:
            payload = json.loads(report.read_text(encoding="utf-8") or "{}")
        except Exception:
            continue
        if isinstance(payload, dict) and isinstance(payload.get("issues"), list):
            current_payload = payload
            break

    if current_payload is None:
        return []

    issues: list[dict[str, Any]] = []
    seen: set[tuple[float, float, str]] = set()
    for issue in current_payload["issues"]:
        if not isinstance(issue, dict):
            continue
        try:
            start = round(float(issue.get("start") or 0.0), 3)
            end = round(float(issue.get("end") or start), 3)
        except (TypeError, ValueError):
            continue
        issue_type = str(issue.get("type") or "").strip().lower()
        if issue_type not in {
            "background_leak",
            "character_leak",
            "missing_material",
            "overtrimmed",
            "subtitle_leak",
            "undertrimmed",
            "wrong_region",
        }:
            continue
        identity = (start, end, issue_type)
        if identity in seen:
            continue
        seen.add(identity)
        issues.append(
            {
                "start": start,
                "end": end,
                "issue_type": issue_type,
                "description": str(issue.get("description") or "")[:500],
                "severity": str(issue.get("severity") or ""),
            }
        )
        if len(issues) >= 30:
            break
    return issues


@app.get("/api/jobs/{job_id}/fix-context")
def fix_context(job_id: str) -> dict[str, Any]:
    row = _fix_editor_row(job_id)
    original_path, case_video, case_plan, _negative_profile, work_dir = _resolve_job_artifacts(job_id)
    if not original_path or not original_path.is_file():
        raise HTTPException(status_code=409, detail="Creator-sanitized source is unavailable.")
    if not case_video or not case_video.is_file() or not case_plan or not case_plan.is_file():
        raise HTTPException(status_code=409, detail="The extraction plan needed for repair is unavailable.")
    hard_ad_start_sec = _hard_ad_start_for_visual_qa(job_id, row, original_path, work_dir)
    return {
        "jobId": job_id,
        "title": str(row["title"] or job_id),
        "status": str(row["status"] or ""),
        "durationSec": ffprobe_duration(original_path),
        "sourceUrl": f"/api/jobs/{job_id}/fix-source",
        "artifactBinding": artifact_binding(original_path, case_plan),
        "qaIssues": _fix_context_issues(work_dir),
        "repairMode": _fix_editor_mode(row),
        "coverage": _coverage_failure_context(row),
        "maxEditableEndSec": hard_ad_start_sec or ffprobe_duration(original_path),
    }


@app.get("/api/jobs/{job_id}/fix-source")
def fix_source(job_id: str) -> FileResponse:
    _fix_editor_row(job_id)
    original_path, _case_video, _case_plan, _negative_profile, _work_dir = _resolve_job_artifacts(job_id)
    if not original_path or not original_path.is_file():
        raise HTTPException(status_code=404, detail="Creator-sanitized source is unavailable.")
    return FileResponse(
        str(original_path),
        media_type="video/mp4",
        headers={"Cache-Control": "private, no-store", "Accept-Ranges": "bytes"},
    )


@app.post("/api/jobs/{job_id}/fix-segments")
def fix_segments(job_id: str, request: FixSegmentsRequest) -> dict[str, Any]:
    row = _fix_editor_row(job_id)
    if job_has_children(job_id):
        raise HTTPException(
            status_code=409,
            detail=(
                "This master already has Variant children; repair requires a new "
                "master lineage."
            ),
        )
    repair_mode = _fix_editor_mode(row) or "qa"
    coverage_context = _coverage_failure_context(row)
    original_path, _case_video, case_plan, _negative_profile, _work_dir = _resolve_job_artifacts(job_id)
    if not original_path or not original_path.is_file() or not case_plan or not case_plan.is_file():
        raise HTTPException(status_code=409, detail="Repair artifacts are unavailable.")
    try:
        segments = normalize_segments(
            request.segments,
            duration_sec=ffprobe_duration(original_path),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    has_manual_regions = any(segment.get("regions_norm") for segment in segments)
    if repair_mode == "coverage" and not has_manual_regions:
        raise HTTPException(
            status_code=400,
            detail="Clean-coverage repair requires at least one exact B-roll rectangle.",
        )
    if has_manual_regions and request.artifact_binding != artifact_binding(original_path, case_plan):
        raise HTTPException(
            status_code=409,
            detail="The source or extraction plan changed while you were annotating. Reload before submitting.",
        )
    if has_manual_regions:
        hard_ad_start_sec = _hard_ad_start_for_visual_qa(
            job_id, row, original_path, _work_dir
        )
        if hard_ad_start_sec is not None and any(
            float(segment["end"]) > hard_ad_start_sec + 1e-6 for segment in segments
        ):
            raise HTTPException(
                status_code=400,
                detail="Manual B-roll regions must stay before the remixed hard-ad window.",
            )
    # The repair pipeline writes fixed-path evidence and QA artifacts. Two
    # submissions for one job would otherwise race and could bind audit A to
    # annotation B. Keep the entire repair single-flight per job.
    with FIX_SEGMENTS_LOCK:
        if job_id in FIX_SEGMENTS_IN_FLIGHT:
            raise HTTPException(
                status_code=409,
                detail="A B-roll repair for this job is already running.",
            )
        FIX_SEGMENTS_IN_FLIGHT.add(job_id)

    # Persist initial fix state
    fix_state = {"status": "processing", "progress": 0, "segments": [
        {"start": s["start"], "end": s["end"], "issue_type": s.get("issue_type", ""), "region_count": len(s.get("regions_norm") or []), "status": "pending", "issues_found": 0}
        for s in segments
    ]}
    previous_status = str(row["status"] or "FAILED")
    previous_phase = str(row["phase"] or "") if "phase" in row.keys() else ""
    try:
        # Reserve the parent under BEGIN IMMEDIATE. The same transaction checks
        # that no child exists and moves the parent out of COMPLETED, so the
        # formal fan-out allocator cannot race an in-place repair.
        previous_status = begin_childless_job_repair(
            job_id,
            fix_state_json=json.dumps(fix_state, ensure_ascii=False),
        )
        threading.Thread(
            target=_run_fix_segments_singleflight,
            args=(
                job_id,
                segments,
                request.force_recompose,
                request.artifact_binding,
                previous_status,
                previous_phase,
                repair_mode,
                coverage_context["requiredSec"] if coverage_context else None,
            ),
            daemon=True,
        ).start()
    except ValueError as exc:
        with FIX_SEGMENTS_LOCK:
            FIX_SEGMENTS_IN_FLIGHT.discard(job_id)
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except Exception:
        # Thread startup failed after the DB reservation. Restore the prior
        # terminal state; no repair code has run and no artifacts changed.
        update_job(
            job_id,
            {
                "status": previous_status,
                "phase": previous_phase,
                "fix_state_json": json.dumps(
                    {
                        **fix_state,
                        "status": "failed",
                        "error": "B-roll repair worker could not start.",
                    },
                    ensure_ascii=False,
                ),
            },
        )
        with FIX_SEGMENTS_LOCK:
            FIX_SEGMENTS_IN_FLIGHT.discard(job_id)
        raise
    return {"ok": True, "jobId": job_id, "segmentCount": len(segments)}


def _run_fix_segments_singleflight(
    job_id: str,
    segments: list[dict[str, Any]],
    force_recompose: bool,
    request_binding: dict[str, Any] | None,
    previous_status: str,
    previous_phase: str,
    repair_mode: str,
    required_clean_broll_sec: float | None,
) -> None:
    unexpected_error: str | None = None
    try:
        run_fix_segments_job(
            job_id,
            segments,
            force_recompose,
            request_binding,
            repair_mode,
            required_clean_broll_sec,
        )
    except Exception as exc:  # pragma: no cover - defensive thread boundary
        unexpected_error = str(exc).strip() or exc.__class__.__name__
    finally:
        row = get_job_row(job_id)
        if (
            row is not None
            and str(row["status"] or "") == "PROCESSING"
            and str(row["phase"] or "") == "B-roll repair"
        ):
            fix_state: dict[str, Any] = {}
            try:
                fix_state = json.loads(str(row["fix_state_json"] or "{}"))
            except (TypeError, ValueError, json.JSONDecodeError):
                fix_state = {}
            if unexpected_error is None and fix_state.get("status") == "completed":
                # A clean audit with no requested change leaves the original
                # terminal asset untouched; restore exactly that state.
                update_job(
                    job_id,
                    {"status": previous_status, "phase": previous_phase},
                )
            else:
                error = (
                    unexpected_error
                    or str(fix_state.get("error") or "").strip()
                    or "B-roll repair stopped before publishing a verified result."
                )
                fix_state.update({"status": "failed", "error": error[:500]})
                update_job(
                    job_id,
                    {
                        "status": "FAILED",
                        "phase": "B-roll repair failed",
                        "error_message": error[:500],
                        "fix_state_json": json.dumps(fix_state, ensure_ascii=False),
                    },
                )
        with FIX_SEGMENTS_LOCK:
            FIX_SEGMENTS_IN_FLIGHT.discard(job_id)


@app.get("/api/jobs/{job_id}/fix-status")
def fix_status(job_id: str) -> dict[str, Any]:
    row = get_job_row(job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    fix_state = None
    if "fix_state_json" in row.keys() and row["fix_state_json"]:
        try:
            fix_state = json.loads(row["fix_state_json"])
        except Exception:
            pass
    return {"jobId": job_id, "fixState": fix_state}


@app.exception_handler(HTTPException)
def http_exception_handler(_, exc: HTTPException):
    detail = exc.detail
    if isinstance(detail, dict):
        # Structured detail: keep `error` a plain string so existing clients
        # keep rendering it, and surface the machine-readable fields alongside
        # so a poller can tell "retry later" from "this will never work".
        content = {
            **detail,
            "error": str(
                detail.get("message") or detail.get("error") or "Request failed"
            ),
        }
    else:
        content = {"error": detail}
    return JSONResponse(
        status_code=exc.status_code,
        content=content,
        headers=exc.headers,
    )
