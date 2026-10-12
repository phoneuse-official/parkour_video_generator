from __future__ import annotations

try:
    import fcntl
except ImportError:  # Windows workers do not have fcntl.
    fcntl = None
import hashlib
import json
import math
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import traceback
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

import cv2

from .config import (
    ASR_PYTHON,
    BURN_SUBTITLES,
    CHARACTER_OPTIONS,
    CHARACTER_UPLOADS_INDEX,
    COMPOSE_WITH_MINECRAFT,
    DOWNLOAD_INSTAGRAM_REEL,
    ENV_FILE,
    EXTRACT_SUBTITLES,
    EXTRACT_SUBTITLES_GEMINI,
    JOBS_DIR,
    ORIGINAL_PETER_TEMPLATE,
    ORIGINAL_STEWIE_TEMPLATE,
    PROVEN_DIRECTOR_CLIP_RADIUS_SEC,
    PROVEN_DIRECTOR_MODE,
    PROVEN_DIRECTOR_MAX_WORKERS,
    PROVEN_DIRECTOR_SAMPLE_EVERY_SEC,
    PROVEN_LLM_FALLBACK_MODELS,
    PROVEN_LLM_MAX_REQUESTS,
    PROVEN_LLM_MODEL,
    PROVEN_MAX_PLANNER_SAMPLES,
    PROVEN_MAX_RISK_POINTS,
    PROVEN_PLANNER_TEMPERATURE,
    PROVEN_REVIEWER_TEMPERATURE,
    PROVEN_TIMELINE_CHUNK_SEC,
    PROJECTX_ROOT,
    ROOT_DIR,
    RUNTIME_DIR,
    RUN_APPLY_FULL_VIDEO_PLAN,
    RUN_APPLY_FULL_VIDEO_QA_REPAIRS,
    RUN_FULL_VIDEO_FINAL_QA,
    RUN_FULL_VIDEO_TARGETED_AUDIT,
    RUN_PROVEN_PIPELINE,
    RUN_REMIX_SOURCE_ADMISSIBILITY,
    UPLOADS_DIR,
)
from .creator_contamination import (
    SOURCE_AUTHOR_HANDLES,
    CreatorContaminationError,
    assert_segments_have_no_forbidden_source_author_mentions,
    build_creator_contamination_manifest,
    complement_timeline_spans,
    filter_and_remap_segments,
    normalize_creator_visual_issue_type,
    text_has_creator_visual_identity_leak,
)
from .extraction_release_policy import (
    blocking_broll_issues,
    broll_quality_block_reason,
    issue_is_fatal_broll_failure,
    issue_survives_terminal_no_broll,
)
from .broll_recovery import build_safe_fallback_plan
from .backgrounds import (
    ensure_minecraft_background_candidate,
    minecraft_background_candidates,
    select_minecraft_background,
)
from .db import (
    EXCLUSIVE_PIPELINE,
    EXCLUSIVE_WORKER_LOST_ERROR,
    EXCLUSIVE_WORKER_LOST_PHASE,
    claim_next_queued_job,
    connect,
    fail_stale_exclusive_jobs,
    get_job_row,
    job_has_children,
    max_resume_attempts,
    now_iso,
    refund_failed_job_credits,
    requeue_processing_jobs,
    update_job,
)
from .hard_ads import (
    append_hard_ad_to_video,
    bind_hard_ad_remix_to_appended_source,
    build_preappended_hard_ad_visual_filter,
    get_hard_ad,
    hard_ad_master_remix_manifest_path,
    hard_ad_remix_uses_extracted_broll_only,
    hard_ad_path,
    hard_ad_source_path,
    prepare_interviewcoder_hard_ad_remix,
    row_hard_ad_id,
    row_has_preappended_hard_ad_source,
    should_preappend_hard_ad_to_source,
    validate_interviewcoder_hard_ad_remix_manifest,
)
from .green_screen_qa import (
    detect_green_contamination,
    rect_removals as green_rect_removals,
    repair_spans as green_repair_spans,
)
from .negative_profile import (
    clamp_case_plan_with_negative_profile,
    require_negative_profile,
    row_bbox,
)
from .soft_ad_bridge import build_reference_soft_ad_editor_state, render_soft_ad_editor_state
from .script_variants import rewrite_subtitle_track_for_variant
from .batch_master_snapshot import (
    batch_master_snapshot_work_dir,
    restore_batch_master_work_dir,
)
from .broll_asset_ledger import (
    BROLL_ASSET_LEDGER_NAME,
    build_broll_asset_ledger,
    stable_broll_source_identity,
    validate_authoritative_speaker_compose_debug,
    validate_standalone_broll_compose_debug,
)
from .broll_region_refinement import refine_broll_plan_regions
from .broll_manual_annotations import (
    artifact_binding as manual_artifact_binding,
    binding_matches as manual_binding_matches,
    extend_source_admissibility_with_manual_regions,
    manual_exclusion_issue,
    manual_issue,
    validate_manual_admission_extension,
    write_evidence as write_manual_broll_evidence,
)
from .broll_geometry_memory import (
    load_verified_broll_geometry_memory,
    write_verified_broll_geometry_memory,
)
from .quality_loop import (
    targeted_audit_artifact_binding,
    targeted_audit_payload_is_reusable,
)
from .job_completion import handle_job_completed, reconcile_declared_fanout
from .remix_master_quality import (
    interviewcoder_master_quality_verdict,
    read_interviewcoder_master_quality_proof,
    write_interviewcoder_master_quality_proof,
)
from .remix_source_admissibility import (
    REMIX_ADMITTED_REGION_INSET_RATIO,
    REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
    REMIX_SOURCE_GEOMETRY_MIN_CONFIDENCE,
    REMIX_SOURCE_RELEASE_COVERAGE_RATIO,
    normalize_source_geometry_region,
    source_admissibility_block_reason,
    source_admissibility_report_is_valid,
)
from .remix_ai_policy import (
    adaptive_geometry_extract_enabled,
    policy_snapshot as remix_ai_policy_snapshot,
    speaker_review_ai_enabled,
)
from .local_source_admission import detect_local_source_admission
from .variant_uniqueness import write_variant_uniqueness_report
from .variant_visual_profile import (
    build_variant_visual_profile,
    diversify_opening_enabled,
    profile_compose_args,
    profile_hard_ad_mode,
    profile_subtitle_position,
    profile_subtitle_template,
    profile_voice_variation,
    write_variant_visual_profile,
)


WORKER_STARTED = False
ACTIVE_JOB_ID: str | None = None
ACTIVE_WORK_DIR: Path | None = None
ACTIVE_JOBS: dict[str, Path | None] = {}
WORKER_THREADS: list[threading.Thread] = []
STOP_EVENT = threading.Event()
QUEUE_WAKE_EVENT = threading.Event()
PROCESS_LOCK = threading.Lock()
VARIANT_CLAIM_LOCK = threading.Lock()
ACTIVE_PROCESS_GROUPS: dict[str, set[int]] = {}
STOP_REQUESTED_JOB_IDS: set[str] = set()
WORKER_CONTEXT = threading.local()
BACKGROUND_MOSAIC_LOCKS: dict[str, threading.Lock] = {}
BACKGROUND_MOSAIC_LOCKS_GUARD = threading.Lock()
STALE_PROCESS_GROUP_CLEANUP_DONE = False
LAST_STALE_CLEANUP_AT = 0.0
STALE_CLEANUP_INTERVAL_SEC = 60.0
NO_ACTIVE_PROCESS_REQUEUE_AFTER_SEC = 180.0
# Dense safety review uses 160 ms findings. A clean post-selection render can
# therefore land one review window below the heuristic 70% coverage target
# after omitting an unsafe edge. Fresh, issue-free final QA may absorb exactly
# that quantization window; the signed source-admission minimum remains strict.
SOURCE_RELEASE_FINAL_QA_TOLERANCE_SEC = 0.160
SUPPORTS_PROCESS_GROUPS = hasattr(os, "getpgid") and hasattr(os, "killpg")
VARIANT_BUSY_PROCESS_CACHE: dict[str, Any] = {"checked_at": 0.0, "busy": False}


def _remote_worker_mode() -> bool:
    return os.getenv("PARKOURFORGE_REMOTE_WORKER", "").strip().lower() in {"1", "true", "yes", "on"}


def _row_int(row: Any, key: str, default: int = 0) -> int:
    try:
        if key in row.keys() and row[key] is not None:
            return int(row[key])
    except Exception:
        return default
    return default


def _row_str(row: Any, key: str, default: str = "") -> str:
    try:
        if key in row.keys() and row[key] is not None:
            return str(row[key])
    except Exception:
        return default
    return default


def _persisted_generation_recipe_for_row(row: Any | None) -> dict[str, Any] | None:
    if row is None:
        return None
    raw = _row_str(row, "contract_json")
    if not raw:
        return None
    try:
        contract = json.loads(raw)
    except (TypeError, ValueError):
        return None
    recipe = contract.get("remixRecipe") if isinstance(contract, dict) else None
    if not isinstance(recipe, dict) or recipe.get("enabled") is not True:
        return None
    if not str(recipe.get("weightsVersion") or "").strip():
        return None
    if not list(recipe.get("dimensions") or []):
        return None
    return json.loads(json.dumps(recipe))


def variant_visual_profile_for_row(job_id: str, row: Any | None) -> dict[str, Any]:
    variant_index = _row_int(row, "variant_index") if row is not None else 0
    profile = build_variant_visual_profile(
        job_id=job_id,
        parent_job_id=_row_str(row, "parent_job_id") if row is not None else "",
        variant_index=variant_index,
        subtitle_template_id=_row_str(row, "subtitle_template_id", "signal-yellow") if row is not None else "signal-yellow",
        subtitle_position=_row_str(row, "subtitle_position", "bottom") if row is not None else "bottom",
        subtitle_variant_already_selected=variant_index > 0,
        company_id=_row_str(row, "company_id") if row is not None else "",
        generation_recipe=_persisted_generation_recipe_for_row(row),
    )
    try:
        raw_character_ids = json.loads(_row_str(row, "selected_character_ids", "[]"))
        if isinstance(raw_character_ids, list):
            selected_character_ids = {
                str(item).strip()
                for item in raw_character_ids
                if str(item).strip()
            }
        else:
            selected_character_ids = set()
    except (TypeError, ValueError):
        selected_character_ids = set()
    branded_peter_ids = {
        "peter_interviewcoder",
        "peter_cluely",
        "peter_dapital",
        "peter_levels_fyi",
        "peter_kled",
    }
    if selected_character_ids.intersection(branded_peter_ids):
        # Branded Peter assets contain readable shirt text. Both the
        # variant PNG mirror and the compose script's right-side orientation
        # flip would reverse that brand text, so keep it left and unmirrored.
        profile["character_layout"] = "normal"
        profile["peter_mirror"] = False
    return profile


def _script_variant_rewrite_enabled() -> bool:
    return _env_bool("BATCH_VARIANT_SCRIPT_REWRITE_ENABLED", False)


def _variant_index_from_profile(profile: dict[str, Any] | None) -> int:
    try:
        return max(0, int((profile or {}).get("variant_index") or 0))
    except Exception:
        return 0


def _maybe_rewrite_subtitle_track_for_variant(
    *,
    source_track: Path,
    output_track: Path,
    row: Any | None,
    parent_row: Any | None,
    variant_profile: dict[str, Any] | None,
) -> Path:
    variant_index = _variant_index_from_profile(variant_profile)
    if variant_index <= 0 or not _script_variant_rewrite_enabled():
        if source_track != output_track:
            shutil.copy2(str(source_track), str(output_track))
        return output_track
    return rewrite_subtitle_track_for_variant(
        source_track,
        output_track,
        row=row,
        parent_row=parent_row,
        variant_index=variant_index,
    )


def _batch_variant_creator_handles(row: Any, parent_row: Any) -> list[str]:
    return source_identity_handles(row) or source_identity_handles(parent_row)


def _assert_batch_variant_creator_subtitle_payload(
    row: Any,
    parent_row: Any,
    payload: dict[str, Any],
) -> None:
    handles = _batch_variant_creator_handles(row, parent_row)
    if handles:
        assert_segments_have_no_forbidden_source_author_mentions(
            payload.get("segments") or [],
            handles=handles,
            context="batch variant subtitle track",
        )


def _write_variant_uniqueness_report_safe(
    *,
    job_id: str,
    work_dir: Path,
    final_video: Path,
    variant_profile: dict[str, Any] | None,
    parent_final_video: Path | None = None,
    parent_work_dir: Path | None = None,
    compose_debug_path: Path | None = None,
    subtitle_track_path: Path | None = None,
) -> Path | None:
    try:
        background_recipe_path = work_dir / f"{job_id}_background_recipe.json"
        return write_variant_uniqueness_report(
            job_id=job_id,
            work_dir=work_dir,
            final_video=final_video,
            variant_profile=variant_profile,
            parent_final_video=parent_final_video if parent_final_video and parent_final_video.exists() else None,
            parent_work_dir=parent_work_dir if parent_work_dir and parent_work_dir.exists() else None,
            compose_debug_path=compose_debug_path if compose_debug_path and compose_debug_path.exists() else None,
            background_recipe_path=background_recipe_path if background_recipe_path.exists() else None,
            subtitle_track_path=subtitle_track_path if subtitle_track_path and subtitle_track_path.exists() else None,
        )
    except Exception:
        return None


def _append_hard_ad_if_configured(job_id: str, row, final_output: Path, work_dir: Path, variant_profile: dict[str, Any] | None = None) -> Path:
    original_value = _row_value(row, "original_path", "")
    unchanged_source = Path(str(original_value)) if str(original_value or "").strip() else None
    if _remote_worker_mode():
        return final_output
    hard_ad_id = row_hard_ad_id(row)
    already_preappended = row_has_preappended_hard_ad_source(
        row, job_id=job_id, work_dir=work_dir
    ) or creator_sanitization_preappended_hard_ad(
        job_id,
        work_dir,
        unchanged_source=unchanged_source,
    )
    parent_job_id = str(_row_value(row, "parent_job_id", "") or "").strip()
    if not already_preappended and parent_job_id:
        parent_row = get_job_row(parent_job_id)
        if parent_row is not None:
            parent_work_value = str(_row_value(parent_row, "work_dir", "") or "").strip()
            parent_work_dir = Path(parent_work_value) if parent_work_value else None
            parent_original_value = str(_row_value(parent_row, "original_path", "") or "").strip()
            parent_original = Path(parent_original_value) if parent_original_value else None
            already_preappended = bool(
                parent_work_dir
                and hard_ad_id
                and row_hard_ad_id(parent_row) == hard_ad_id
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
        return final_output
    if not hard_ad_id:
        return final_output
    if should_preappend_hard_ad_to_source(row):
        raise RuntimeError(
            "Selected hard ad is missing from the Remix input; refusing to append an unchanged ad after rendering."
        )
    hard_ad = get_hard_ad(hard_ad_id)
    if hard_ad is None:
        raise RuntimeError(f"Hard ad asset is missing: {hard_ad_id}")
    update_job(job_id, {"progress": 99, "phase": "Appending Hard Ad"})
    appended_output = work_dir / f"{job_id}_with_hard_ad.mp4"
    append_hard_ad_to_video(main_video=final_output, ad=hard_ad, output_path=appended_output, variant_profile=variant_profile)
    return appended_output


def _env_int(name: str, default: int, minimum: int = 0, maximum: int = 16) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


def _env_float(name: str, default: float, minimum: float = 0.0, maximum: float = 10.0) -> float:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return str(raw).strip().lower() not in {"0", "false", "no", "off"}


QUEUE_MIN_FREE_DISK_BYTES_ENV = "CODEX_QUEUE_MIN_FREE_DISK_BYTES"
QUEUE_MIN_FREE_DISK_BYTES_DEFAULT = 8 * 1024 * 1024 * 1024


def queue_has_storage_capacity() -> bool:
    """Refuse new claims before a render can consume the last disk space."""

    minimum_free = _env_int(
        QUEUE_MIN_FREE_DISK_BYTES_ENV,
        QUEUE_MIN_FREE_DISK_BYTES_DEFAULT,
        minimum=0,
        maximum=1024 * 1024 * 1024 * 1024,
    )
    return int(shutil.disk_usage(JOBS_DIR).free) >= minimum_free


def _variant_busy_process_cache_ttl_sec() -> float:
    return _env_float("CODEX_VARIANT_BUSY_PROCESS_CACHE_SEC", 3.0, minimum=0.0, maximum=30.0)


def _variant_busy_process_patterns() -> tuple[str, ...]:
    raw = os.getenv("CODEX_VARIANT_SHARED_BUSY_PATTERNS", "")
    parts = [part.strip() for part in raw.split(",") if part.strip()]
    if not parts:
        parts = [
            "scripts/cli-render-batch.ts",
            "/tmp/cli-render-batch-",
            # TMPDIR-agnostic scratch anchor (A8/A10 handoff): exclusive-queue
            # render children carry a <TMPDIR>/cli-render-batch-… scratch path,
            # and TMPDIR points at /data/parkourforge/tmp[-ram] on the VPS, so
            # the literal /tmp/ entry above misses them. Subsumes that entry;
            # cannot match the resident claimer (scripts/exclusive-worker.ts
            # argv carries no scratch path — matching it would deadlock
            # adaptive concurrency) nor the CLI name (ends ".ts", not "-").
            "cli-render-batch-",
            # Reserved per-job exclusive render CLI name (map Q1/A10): ships
            # before any process shape that needs it, keeping all four pattern
            # sites (this list, count_render_processes.py,
            # vpsRenderScheduler.ts, the handoff note) in lockstep.
            "scripts/render-one-exclusive.ts",
            "scripts/scheduled-production-run.ts",
        ]
    return tuple(parts)


def _iter_process_cmdlines() -> list[str]:
    proc_root = Path("/proc")
    if not proc_root.is_dir():
        return []
    current_pid = os.getpid()
    cmdlines: list[str] = []
    for entry in proc_root.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            if int(entry.name) == current_pid:
                continue
            raw = (entry / "cmdline").read_bytes()
        except Exception:
            continue
        if not raw:
            continue
        cmdline = raw.replace(b"\x00", b" ").decode("utf-8", errors="ignore").strip()
        if cmdline:
            cmdlines.append(cmdline)
    return cmdlines


def _external_heavy_render_active() -> bool:
    if not _env_bool("CODEX_VARIANT_ADAPTIVE_CONCURRENCY", True):
        return False

    now = time.monotonic()
    ttl = _variant_busy_process_cache_ttl_sec()
    try:
        checked_at = float(VARIANT_BUSY_PROCESS_CACHE.get("checked_at") or 0.0)
    except Exception:
        checked_at = 0.0
    if ttl > 0 and now - checked_at < ttl:
        return bool(VARIANT_BUSY_PROCESS_CACHE.get("busy"))

    patterns = _variant_busy_process_patterns()
    busy = any(any(pattern in cmdline for pattern in patterns) for cmdline in _iter_process_cmdlines())
    VARIANT_BUSY_PROCESS_CACHE["checked_at"] = now
    VARIANT_BUSY_PROCESS_CACHE["busy"] = busy
    return busy


def _variant_processing_count() -> int:
    with connect() as conn:
        row = conn.execute(
            """
            SELECT COUNT(*) AS count
            FROM jobs
            WHERE status = 'PROCESSING'
              AND parent_job_id IS NOT NULL
              AND COALESCE(project_mode, 'growth') != 'ad'
            """
        ).fetchone()
    return int(row["count"] if row is not None else 0)


def _variant_lane_worker_cap() -> int:
    configured_workers = _env_int("CODEX_VARIANT_WORKERS", 8, minimum=0, maximum=8)
    solo_workers = _env_int("CODEX_VARIANT_SOLO_WORKERS", configured_workers, minimum=0, maximum=8)
    shared_workers = _env_int(
        "CODEX_VARIANT_SHARED_WORKERS",
        min(4, solo_workers),
        minimum=0,
        maximum=8,
    )
    if _external_heavy_render_active():
        return min(solo_workers, shared_workers)
    return solo_workers


def _variant_lane_may_claim() -> bool:
    cap = _variant_lane_worker_cap()
    if cap <= 0:
        return False
    return _variant_processing_count() < cap


def gemini_subtitle_sampling_args() -> list[str]:
    return [
        "--sample-every-sec",
        str(_env_float("SUBTITLE_GEMINI_SAMPLE_EVERY_SEC", 0.5, minimum=0.12, maximum=2.0)),
        "--batch-size",
        str(_env_int("SUBTITLE_GEMINI_BATCH_SIZE", 20, minimum=4, maximum=64)),
    ]


def is_subtitle_provider_quota_error(message: str) -> bool:
    text = str(message or "").lower()
    quota_markers = (
        "insufficient quota",
        "resource_exhausted",
        "quota exceeded",
        "rate limit",
        "rate_limit",
        "billing",
        "http 403",
        " 403",
    )
    provider_markers = ("gemini", "heytoken", "vectorengine", "comfly", "provider")
    return any(marker in text for marker in quota_markers) and any(marker in text for marker in provider_markers)


def ensure_runtime_dirs() -> None:
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)


def latest_matching_file(directory: Path, suffix: str) -> Path | None:
    matches = sorted(directory.glob(f"*{suffix}"), key=lambda item: item.stat().st_mtime, reverse=True)
    return matches[0] if matches else None


def active_processes_path(work_dir: Path) -> Path:
    return work_dir / "_active_processes.json"


def queue_worker_lock_path() -> Path:
    return RUNTIME_DIR / "queue_worker.lock"


def try_acquire_queue_worker_lock() -> int | None:
    ensure_runtime_dirs()
    fd = os.open(queue_worker_lock_path(), os.O_CREAT | os.O_RDWR, 0o644)
    if fcntl is None:
        return fd
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        return None
    return fd


def release_queue_worker_lock(fd: int) -> None:
    try:
        if fcntl is not None:
            fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def _refresh_legacy_active_job_locked() -> None:
    global ACTIVE_JOB_ID, ACTIVE_WORK_DIR
    if ACTIVE_JOBS:
        ACTIVE_JOB_ID, ACTIVE_WORK_DIR = next(iter(ACTIVE_JOBS.items()))
    else:
        ACTIVE_JOB_ID = None
        ACTIVE_WORK_DIR = None


def set_current_job_context(job_id: str, work_dir: Path | None) -> None:
    WORKER_CONTEXT.job_id = job_id
    WORKER_CONTEXT.work_dir = work_dir
    with PROCESS_LOCK:
        ACTIVE_JOBS[job_id] = work_dir
        _refresh_legacy_active_job_locked()


def update_current_job_work_dir(job_id: str, work_dir: Path) -> None:
    WORKER_CONTEXT.work_dir = work_dir
    with PROCESS_LOCK:
        if job_id in ACTIVE_JOBS:
            ACTIVE_JOBS[job_id] = work_dir
        _refresh_legacy_active_job_locked()


def clear_current_job_context(job_id: str) -> None:
    with PROCESS_LOCK:
        ACTIVE_JOBS.pop(job_id, None)
        _refresh_legacy_active_job_locked()
    if getattr(WORKER_CONTEXT, "job_id", None) == job_id:
        WORKER_CONTEXT.job_id = None
        WORKER_CONTEXT.work_dir = None


def _write_active_processes_file(job_id: str, work_dir: Path) -> None:
    path = active_processes_path(work_dir)
    pgids = sorted(ACTIVE_PROCESS_GROUPS.get(job_id) or [])
    if not pgids:
        path.unlink(missing_ok=True)
        return
    payload = {
        "job_id": job_id,
        "process_groups": pgids,
    }
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def register_active_process(job_id: str | None, work_dir: Path | None, process: subprocess.Popen[str]) -> None:
    if not job_id or work_dir is None:
        return
    if not SUPPORTS_PROCESS_GROUPS:
        return
    try:
        pgid = os.getpgid(process.pid)
    except OSError:
        return
    setattr(process, "_parkourforge_pgid", pgid)
    with PROCESS_LOCK:
        ACTIVE_PROCESS_GROUPS.setdefault(job_id, set()).add(pgid)
        _write_active_processes_file(job_id, work_dir)


def unregister_active_process(job_id: str | None, work_dir: Path | None, process: subprocess.Popen[str]) -> None:
    if not job_id or work_dir is None:
        return
    if not SUPPORTS_PROCESS_GROUPS:
        return
    pgid = getattr(process, "_parkourforge_pgid", None)
    if pgid is None:
        try:
            pgid = os.getpgid(process.pid)
        except OSError:
            pgid = None
    with PROCESS_LOCK:
        groups = ACTIVE_PROCESS_GROUPS.get(job_id)
        if groups is not None and pgid is not None:
            groups.discard(pgid)
            if not groups:
                ACTIVE_PROCESS_GROUPS.pop(job_id, None)
        _write_active_processes_file(job_id, work_dir)


def _kill_process_group(pgid: int) -> None:
    if not SUPPORTS_PROCESS_GROUPS:
        return
    try:
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        return
    except OSError:
        return
    time.sleep(0.3)
    try:
        os.killpg(pgid, 0)
    except OSError:
        return
    try:
        os.killpg(pgid, signal.SIGKILL)
    except OSError:
        return


def _process_group_is_alive(pgid: int) -> bool:
    if not SUPPORTS_PROCESS_GROUPS:
        return False
    try:
        os.killpg(pgid, 0)
    except OSError:
        return False
    return True


def active_processes_file_has_live_group(path: Path) -> bool:
    if not path.exists():
        return False
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return False
    for pgid in payload.get("process_groups", []):
        try:
            if _process_group_is_alive(int(pgid)):
                return True
        except Exception:
            continue
    return False


def terminate_job_processes(job_id: str, work_dir: Path | None) -> None:
    if not SUPPORTS_PROCESS_GROUPS:
        return
    pgids: set[int] = set()
    with PROCESS_LOCK:
        pgids.update(ACTIVE_PROCESS_GROUPS.get(job_id) or set())
    if work_dir is not None:
        path = active_processes_path(work_dir)
        if path.exists():
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
                pgids.update(int(item) for item in payload.get("process_groups", []))
            except Exception:
                pass
    for pgid in sorted(pgids):
        _kill_process_group(pgid)
    with PROCESS_LOCK:
        ACTIVE_PROCESS_GROUPS.pop(job_id, None)
    if work_dir is not None:
        active_processes_path(work_dir).unlink(missing_ok=True)


def cleanup_stale_process_groups() -> None:
    if not SUPPORTS_PROCESS_GROUPS:
        return
    if not JOBS_DIR.exists():
        return
    for path in JOBS_DIR.glob("job_*/_active_processes.json"):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            path.unlink(missing_ok=True)
            continue
        for pgid in payload.get("process_groups", []):
            try:
                _kill_process_group(int(pgid))
            except Exception:
                continue
        path.unlink(missing_ok=True)


def stop_job(job_id: str, work_dir: Path | None) -> None:
    STOP_REQUESTED_JOB_IDS.add(job_id)
    terminate_job_processes(job_id, work_dir)


def job_was_paused(job_id: str, error: Exception | str) -> bool:
    if "stopped by user" in str(error).lower():
        return True
    row = get_job_row(job_id)
    if row is None:
        return False
    try:
        status = row["status"]
    except (KeyError, IndexError, TypeError):
        # Some tests and legacy callers provide a deliberately narrow job
        # projection. A missing status cannot prove that the job was paused.
        return False
    return str(status or "").upper() == "PAUSED"


def mark_job_paused(job_id: str) -> None:
    update_job(
        job_id,
        {
            "status": "PAUSED",
            "phase": "Paused by user",
            "error_message": None,
        },
    )


def ffprobe_duration(path: str) -> float:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            path,
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    try:
        return float(result.stdout.strip())
    except ValueError:
        return 0.0


def ffprobe_has_audio(path: Path | str) -> bool:
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=codec_type",
                "-of",
                "csv=p=0",
                str(path),
            ],
            capture_output=True,
            text=True,
            check=True,
        )
    except Exception:
        return False
    return "audio" in (result.stdout or "").strip().lower()


def ffprobe_audio_sample_rate(path: Path | str) -> int:
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=sample_rate",
                "-of",
                "csv=p=0",
                str(path),
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        sample_rate = int((result.stdout or "").strip().splitlines()[0])
    except Exception:
        sample_rate = 44100
    return sample_rate if sample_rate > 0 else 44100


def _ffprobe_stream_duration(path: str, stream: str) -> float:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            stream,
            "-show_entries",
            "stream=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            path,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    try:
        return float(result.stdout.strip().splitlines()[0])
    except (ValueError, IndexError):
        return 0.0


def validate_render_duration(input_path: Path, output_path: Path, label: str) -> None:
    if not output_path.exists():
        raise RuntimeError(f"{label} output missing: {output_path}")
    if output_path.stat().st_size < 1024 * 1024:
        raise RuntimeError(f"{label} output is too small: {output_path.stat().st_size} bytes")
    input_duration = ffprobe_duration(str(input_path))
    output_duration = ffprobe_duration(str(output_path))
    # 0.92 let several-percent VFR-squash drift and background-starvation
    # truncation ship silently; intentional variant tempo jitter stays within
    # ~1.2%, so a 2% + 0.6s envelope still passes legitimate renders.
    allowed_shortfall = max(0.6, input_duration * 0.02)
    if input_duration >= 2.0 and output_duration < input_duration - allowed_shortfall:
        raise RuntimeError(
            f"{label} output is too short: {output_duration:.2f}s from {input_duration:.2f}s input"
        )
    video_duration = _ffprobe_stream_duration(str(output_path), "v:0")
    audio_duration = _ffprobe_stream_duration(str(output_path), "a:0")
    if video_duration > 2.0 and audio_duration > 2.0 and abs(video_duration - audio_duration) > 0.75:
        raise RuntimeError(
            f"{label} audio/video stream durations diverge: video {video_duration:.2f}s vs audio {audio_duration:.2f}s"
        )


def _voice_variation_output_path(input_path: Path, work_dir: Path, variation_id: str) -> Path:
    safe_id = re.sub(r"[^a-zA-Z0-9._-]+", "-", str(variation_id or "voice")).strip("-._") or "voice"
    return work_dir / f"{input_path.stem}_voice_{safe_id}.mp4"


def _seeded_unit(seed: str, dimension: str) -> float:
    """Deterministic float in [0, 1) derived from a variant seed and dimension."""
    digest = hashlib.sha256(f"{seed}:{dimension}".encode("utf-8")).hexdigest()
    return int(digest[:8], 16) / float(0x1_0000_0000)


def apply_voice_variation_for_profile(
    input_path: Path,
    work_dir: Path,
    variant_profile: dict[str, Any] | None,
    *,
    on_heartbeat: Callable[[], None] | None = None,
) -> Path:
    variation = profile_voice_variation(variant_profile)
    variation_id = str(variation.get("id") or "natural")
    if variation_id == "natural":
        return input_path
    if not ffprobe_has_audio(input_path):
        return input_path

    # Continuous seed-derived variation so sibling variants never share an
    # audio fingerprint: pitch magnitude 0.25..0.85 semitones with a seeded
    # sign, an independent tempo factor 0.988..1.012 (duration drifts slightly
    # instead of being exactly compensated), and a mild +/-1.5dB tone shift.
    seed = str((variant_profile or {}).get("seed") or "") or f"voice:{variation_id}"
    magnitude = 0.25 + _seeded_unit(seed, "voice_semitones") * 0.60
    semitones = magnitude if _seeded_unit(seed, "voice_direction") >= 0.5 else -magnitude
    bass_gain = -1.5 + _seeded_unit(seed, "voice_bass") * 3.0
    treble_gain = -1.5 + _seeded_unit(seed, "voice_treble") * 3.0

    factor = 2 ** (semitones / 12.0)
    # Exact tempo compensation: an independent tempo drift stretches ONLY the
    # audio stream, so burned-in subtitles (locked to video frames) desync by
    # up to ~0.7s at the tail — the exact defect the CFR/timestamp work fixed.
    # Duration/byte-size variety comes from the seeded outro pad instead.
    tempo = 1.0 / factor
    sample_rate = ffprobe_audio_sample_rate(input_path)
    output_path = _voice_variation_output_path(input_path, work_dir, f"seeded-{'up' if semitones >= 0 else 'down'}")
    audio_filter = (
        f"asetrate={sample_rate}*{factor:.6f},aresample={sample_rate},atempo={tempo:.6f},"
        f"bass=g={bass_gain:.2f},treble=g={treble_gain:.2f},apad"
    )
    run_process(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(input_path),
            "-map",
            "0:v:0",
            "-map",
            "0:a:0",
            "-c:v",
            "copy",
            "-filter:a",
            audio_filter,
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-shortest",
            "-movflags",
            "+faststart",
            str(output_path),
        ],
        on_heartbeat=on_heartbeat,
    )
    return output_path if output_path.exists() and output_path.stat().st_size > 1024 else input_path


def _safe_video_duration(path: Path | str) -> float:
    try:
        candidate = Path(str(path))
        if not candidate.exists() or not candidate.is_file():
            return 0.0
        return max(0.0, ffprobe_duration(str(candidate)))
    except Exception:
        return 0.0


def _safe_video_resolution(path: Path | str, fallback: str = "") -> str:
    """Return the final file's real pixel dimensions for job metadata."""

    cap = None
    try:
        cap = cv2.VideoCapture(str(path))
        if not cap.isOpened():
            return fallback
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        if width <= 0 or height <= 0:
            return fallback
        return f"{width}x{height}"
    except Exception:
        return fallback
    finally:
        if cap is not None:
            cap.release()


def _source_admission_video_duration(path: Path | str) -> float:
    """Use the exact stream-first duration resolver used by the admission runner."""

    try:
        from .video_case_loop import video_duration

        duration, _width, _height, _fps = video_duration(Path(str(path)))
        return max(0.0, float(duration))
    except Exception:
        return 0.0


def _opencv_readable_video_duration(path: Path | str) -> float:
    cap = cv2.VideoCapture(str(path))
    try:
        if not cap.isOpened():
            return 0.0
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        frames = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0)
        if fps <= 0.0 or frames <= 0.0:
            return 0.0
        return max(0.0, frames / fps)
    finally:
        cap.release()


def _ensure_background_video(
    background_path: Path | str,
    work_dir: Path,
    target_duration_sec: float,
    *,
    background_start_sec: float = 0.0,
) -> Path:
    candidate = Path(str(background_path))
    required_duration = max(3.0, float(background_start_sec or 0.0) + max(0.0, float(target_duration_sec or 0.0)) + 0.25)
    candidate_duration = _safe_video_duration(candidate)
    if candidate_duration >= required_duration:
        return candidate

    work_dir.mkdir(parents=True, exist_ok=True)
    if candidate_duration > 0.25 and candidate.exists() and candidate.is_file():
        stem = re.sub(r"[^A-Za-z0-9_.-]+", "_", candidate.stem)[:80] or "background"
        extended_path = work_dir / f"{stem}_extended_background.mp4"
        if _safe_video_duration(extended_path) >= required_duration - 0.25:
            return extended_path
        run_process(
            [
                "ffmpeg",
                "-y",
                "-stream_loop",
                "-1",
                "-i",
                str(candidate),
                "-t",
                f"{required_duration:.3f}",
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                str(extended_path),
            ],
            on_heartbeat=lambda: None,
        )
        if _safe_video_duration(extended_path) >= required_duration - 0.25:
            return extended_path

    fallback_path = work_dir / "generated_fallback_background.mp4"
    required_duration = max(required_duration + 9.75, 3.0)
    if _safe_video_duration(fallback_path) >= required_duration - 0.25:
        return fallback_path

    run_process(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"color=c=0x10141f:s=720x1280:r=30:d={required_duration:.3f}",
            "-vf",
            "noise=alls=7:allf=t+u,eq=brightness=-0.015:contrast=1.08",
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(fallback_path),
        ],
        on_heartbeat=lambda: None,
    )
    if _safe_video_duration(fallback_path) <= 0.0:
        raise RuntimeError(f"Generated fallback background is not a valid video: {fallback_path}")
    return fallback_path


def run_process(
    args: list[str],
    cwd: str | None = None,
    on_heartbeat: Callable[[], None] | None = None,
    heartbeat_sec: float = 4.0,
) -> str:
    current_job_id = getattr(WORKER_CONTEXT, "job_id", None) or ACTIVE_JOB_ID
    current_work_dir = getattr(WORKER_CONTEXT, "work_dir", None) or ACTIVE_WORK_DIR
    process = subprocess.Popen(
        args,
        cwd=cwd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=child_process_env(),
        start_new_session=True,
    )
    register_active_process(current_job_id, current_work_dir, process)
    last_beat = time.time()

    try:
        while True:
            try:
                stdout, stderr = process.communicate(timeout=heartbeat_sec)
                if process.returncode != 0:
                    if current_job_id and current_job_id in STOP_REQUESTED_JOB_IDS:
                        raise RuntimeError("Stopped by user")
                    raise RuntimeError((stderr or stdout or f"Process failed: {args[0]}").strip())
                return stdout
            except subprocess.TimeoutExpired:
                if current_job_id and current_job_id in STOP_REQUESTED_JOB_IDS:
                    terminate_job_processes(current_job_id, current_work_dir)
                    raise RuntimeError("Stopped by user")
                if on_heartbeat and time.time() - last_beat >= heartbeat_sec:
                    on_heartbeat()
                    last_beat = time.time()
    finally:
        unregister_active_process(current_job_id, current_work_dir, process)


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


def child_process_env() -> dict[str, str]:
    env = os.environ.copy()
    env_values = read_env_file(ENV_FILE)
    for key, value in env_values.items():
        if key and value:
            env[key] = value
    # The root env file supplies provider credentials, but it can outlive an
    # immutable release and therefore must not redirect subprocess imports or
    # state to a stale deployment tree. Keep children bound to the paths this
    # worker process already resolved from its service environment.
    env.update(
        {
            "CODEX_VIDEO_ROOT_DIR": str(ROOT_DIR),
            "VIDEO_WORKER_ROOT_DIR": str(ROOT_DIR),
            "VIDEO_WORKER_RUNTIME_DIR": str(RUNTIME_DIR),
            "PROJECTX_ROOT_DIR": str(PROJECTX_ROOT),
        }
    )
    current_job_id = getattr(WORKER_CONTEXT, "job_id", None) or ACTIVE_JOB_ID
    current_work_dir = getattr(WORKER_CONTEXT, "work_dir", None) or ACTIVE_WORK_DIR
    if current_job_id and current_work_dir:
        env.update(
            {
                "PARKOURFORGE_JOB_ID": str(current_job_id),
                "PARKOURFORGE_LLM_USAGE_PATH": str(Path(current_work_dir) / "llm_usage.jsonl"),
                "PARKOURFORGE_LLM_BUDGET_PATH": str(Path(current_work_dir) / ".llm_request_budget.json"),
                "PARKOURFORGE_LLM_MAX_REQUESTS": str(PROVEN_LLM_MAX_REQUESTS),
                "PROVEN_MAX_PLANNER_SAMPLES": str(PROVEN_MAX_PLANNER_SAMPLES),
            }
        )
    return env


def base_video_path_for_job(work_dir: Path, job_id: str) -> Path:
    return work_dir / f"{job_id}_base_web.mp4"


def subtitle_track_path_for_job(work_dir: Path) -> Path:
    return work_dir / "subtitle_track.json"


def creator_contamination_manifest_path(work_dir: Path) -> Path:
    return work_dir / "creator_contamination_manifest.json"


def creator_contamination_commit_path(work_dir: Path) -> Path:
    return work_dir / "creator_contamination_commit.json"


def creator_source_subtitle_backup_path(work_dir: Path) -> Path:
    return work_dir / "subtitle_track.creator_source.json"


def creator_sanitized_subtitle_track_path(work_dir: Path) -> Path:
    return work_dir / "subtitle_track.creator_sanitized.json"


def creator_sanitized_video_path(job_id: str, original_path: Path, work_dir: Path) -> Path:
    _ = original_path
    return work_dir / f"{job_id}_creator_sanitized.mp4"


def _atomic_write_bytes(path: Path, payload: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    staged = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        with staged.open("xb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        staged.replace(path)
    finally:
        staged.unlink(missing_ok=True)


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    _atomic_write_bytes(path, json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"))


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def _source_admissibility_cache_path(
    *,
    source_sha256: str,
    source_bytes: int,
    content_end_sec: float,
) -> Path:
    content_end_ms = round(max(0.0, float(content_end_sec)) * 1000)
    cache_name = (
        f"v{REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION}_"
        f"{source_sha256}_{int(source_bytes)}_{content_end_ms}.json"
    )
    return RUNTIME_DIR / "source_admissibility_cache" / cache_name


def _source_admissibility_shared_cache_enabled(work_dir: Path) -> bool:
    configured = os.getenv("REMIX_SOURCE_ADMISSIBILITY_SHARED_CACHE", "").strip().casefold()
    if configured in {"0", "false", "no", "off"}:
        return False
    if configured in {"1", "true", "yes", "on"}:
        return True
    try:
        Path(work_dir).resolve().relative_to(RUNTIME_DIR.resolve())
        return True
    except (OSError, ValueError):
        return False


def _load_bound_source_admissibility(
    path: Path,
    *,
    source_sha256: str,
    source_bytes: int,
    content_end_sec: float,
) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    try:
        cached = json.loads(path.read_text(encoding="utf-8"))
        if (
            isinstance(cached, dict)
            and int(cached.get("contractVersion") or 0)
            == REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION
            and str(cached.get("sourceSha256") or "") == source_sha256
            and int(cached.get("sourceBytes") or -1) == source_bytes
            and abs(float(cached.get("contentEndSec") or -1.0) - content_end_sec)
            <= 0.05
            and source_admissibility_report_is_valid(
                cached,
                content_duration_sec=content_end_sec,
            )
        ):
            return cached
    except (OSError, json.JSONDecodeError, TypeError, ValueError):
        return None
    return None


def committed_creator_sanitized_source(
    job_id: str,
    work_dir: Path,
    *,
    unchanged_source: Path | None = None,
) -> Path | None:
    """Return only a sanitizer output backed by the final commit marker."""
    commit_path = creator_contamination_commit_path(work_dir)
    if not commit_path.exists():
        return None
    try:
        commit = json.loads(commit_path.read_text(encoding="utf-8") or "{}")
        if (
            commit.get("status") != "committed"
            or int(commit.get("version") or 0) != 1
            or str(commit.get("jobId") or "") != str(job_id)
        ):
            return None
        manifest = work_dir / Path(str(commit.get("manifestFile") or "")).name
        sanitized_track = work_dir / Path(str(commit.get("subtitleTrackFile") or "")).name
        if not manifest.exists() or not sanitized_track.exists():
            return None
        if _sha256_file(manifest) != str(commit.get("manifestSha256") or ""):
            return None
        if _sha256_file(sanitized_track) != str(commit.get("subtitleTrackSha256") or ""):
            return None
        manifest_payload = json.loads(manifest.read_text(encoding="utf-8") or "{}")
        if bool(manifest_payload.get("sourcePreappendedHardAd")) != bool(
            commit.get("sourcePreappendedHardAd")
        ):
            return None
        video_file = str(commit.get("videoFile") or "").strip()
        if video_file:
            relative_video = Path(video_file)
            if relative_video.is_absolute():
                return None
            video_candidate = work_dir / relative_video
            video = video_candidate.resolve()
            try:
                video.relative_to(work_dir.resolve())
            except ValueError:
                return None
            if not video.exists() or not video.is_file():
                return None
            if video.stat().st_size != int(commit.get("videoBytes") or -1):
                return None
            if _sha256_file(video) != str(commit.get("videoSha256") or ""):
                return None
            duration = _safe_video_duration(video)
            expected_duration = float(commit.get("videoDurationSec") or 0.0)
            if duration <= 0.0 or abs(duration - expected_duration) > max(0.5, expected_duration * 0.02):
                return None
            return video_candidate
        if not bool(commit.get("sourceUnchanged")):
            return None
        # A local source can live outside the work directory. Remote workers
        # always commit their prepared/normalized source as videoFile so the
        # server validates bundle bytes instead of comparing a different raw
        # VPS download byte-for-byte.
        if not unchanged_source or not unchanged_source.exists() or not unchanged_source.is_file():
            return None
        if unchanged_source.stat().st_size != int(commit.get("sourceBytes") or -1):
            return None
        if _sha256_file(unchanged_source) != str(commit.get("sourceSha256") or ""):
            return None
        duration = _safe_video_duration(unchanged_source)
        expected_duration = float(commit.get("sourceDurationSec") or 0.0)
        if duration <= 0.0 or abs(duration - expected_duration) > max(0.5, expected_duration * 0.02):
            return None
        return unchanged_source
    except Exception:
        return None


def creator_sanitization_preappended_hard_ad(
    job_id: str,
    work_dir: Path,
    *,
    unchanged_source: Path | None = None,
) -> bool:
    if committed_creator_sanitized_source(
        job_id,
        work_dir,
        unchanged_source=unchanged_source,
    ) is None:
        return False
    try:
        payload = json.loads(
            creator_contamination_commit_path(work_dir).read_text(encoding="utf-8") or "{}"
        )
    except Exception:
        return False
    return bool(payload.get("status") == "committed" and payload.get("sourcePreappendedHardAd"))


def _row_value(row: Any, key: str, default: Any = None) -> Any:
    try:
        return row[key]
    except Exception:
        if isinstance(row, dict):
            return row.get(key, default)
        return default


def _subtitle_track_has_segments(track_path: Path) -> bool:
    if not track_path.exists():
        return False
    try:
        payload = json.loads(track_path.read_text(encoding="utf-8") or "{}")
    except Exception:
        return False
    return bool(payload.get("segments"))


def _should_validate_authoritative_speaker_compose(
    subtitle_track: Path,
    speaker_track: Path,
) -> bool:
    """Require speaker proof only when an authoritative track was supplied.

    Speaker review is optional for the zero/low-AI remix path.  The compositor
    may therefore receive subtitles without an explicit speaker track and use
    its legacy deterministic character timing.  In that case there is no
    authoritative speaker artifact to validate; treating its absence as a
    corrupt proof makes every otherwise-valid batch variant fail after render.
    """

    return _subtitle_track_has_segments(subtitle_track) and speaker_track.is_file()


def _subtitle_payload_references_frames(payload: dict[str, Any]) -> bool:
    for key in ("framesDir", "frames_dir", "frameDir", "frame_dir"):
        if str(payload.get(key) or "").strip():
            return True
    for segment in list(payload.get("segments") or []):
        if not isinstance(segment, dict):
            continue
        for key in ("frame", "framePath", "frame_path", "image", "imagePath", "image_path"):
            if str(segment.get(key) or "").strip():
                return True
    return False


def resumable_subtitle_base_video_for_row(row: Any, work_dir: Path | None) -> Path | None:
    if row is None or work_dir is None or not work_dir.exists():
        return None
    if str(_row_value(row, "project_mode") or "growth") == "ad":
        return None
    if str(_row_value(row, "subtitle_position") or "bottom") == "none":
        return None
    track_path = subtitle_track_path_for_job(work_dir)
    if not _subtitle_track_has_segments(track_path):
        return None

    job_id = str(_row_value(row, "id") or "")
    if source_identity_handles(row):
        original_value = str(_row_value(row, "original_path") or "").strip()
        original_path = Path(original_value) if original_value else None
        committed_source = committed_creator_sanitized_source(
            job_id,
            work_dir,
            unchanged_source=original_path,
        )
        if committed_source is None:
            return None
        try:
            commit = json.loads(
                creator_contamination_commit_path(work_dir).read_text(encoding="utf-8") or "{}"
            )
            if _sha256_file(track_path) != str(commit.get("subtitleTrackSha256") or ""):
                return None
            if original_path is None or original_path.resolve() != committed_source.resolve():
                return None
        except Exception:
            return None
    candidates: list[Path] = []
    final_path = str(_row_value(row, "final_path") or "")
    if final_path:
        candidates.append(Path(final_path))
    if job_id:
        candidates.append(base_video_path_for_job(work_dir, job_id))

    for candidate in candidates:
        if candidate.exists() and candidate.name.endswith("_base_web.mp4"):
            if source_identity_handles(row):
                try:
                    if candidate.stat().st_mtime_ns < creator_contamination_commit_path(work_dir).stat().st_mtime_ns:
                        continue
                except OSError:
                    continue
            return candidate
    return None


def speaker_track_path_for_job(work_dir: Path) -> Path:
    confirmed = work_dir / "speaker_track.confirmed.json"
    if confirmed.exists():
        return confirmed
    return work_dir / "speaker_track.json"


SPEAKER_TRACK_CONTRACT_VERSION = 2


def _confirmed_speaker_track_is_current(
    path: Path,
    original_path: Path,
    subtitle_track: Path,
) -> bool:
    if not path.is_file() or not original_path.is_file() or not subtitle_track.is_file():
        return False
    try:
        payload = json.loads(path.read_text(encoding="utf-8") or "{}")
        segments = list(payload.get("segments") or [])
        return (
            int(payload.get("contractVersion") or 0) == SPEAKER_TRACK_CONTRACT_VERSION
            and str(payload.get("sourceSha256") or "") == _sha256_file(original_path)
            and str(payload.get("subtitleTrackSha256") or "") == _sha256_file(subtitle_track)
            and bool(segments)
            and all(
                isinstance(segment, dict)
                and str(segment.get("speaker") or "") in {"peter", "stewie"}
                for segment in segments
            )
        )
    except (OSError, TypeError, ValueError, json.JSONDecodeError):
        return False


def align_reviewed_speakers_to_subtitles(
    reviewed_segments: list[dict[str, object]],
    subtitle_segments: list[dict[str, object]],
) -> list[dict[str, object]]:
    """Bind every spoken subtitle word to Peter or Stewie.

    The multimodal review determines voice identity, while the ASR word track
    is the authoritative TTS timing. Any voice that is not explicitly Peter is
    intentionally rendered as Stewie, per the operator contract. This also
    prevents silent holes or an unknown third speaker from falling back to
    visual template matching during composition.
    """

    reviewed: list[dict[str, object]] = []
    for row in reviewed_segments:
        if not isinstance(row, dict):
            continue
        try:
            start = float(row.get("start"))
            end = float(row.get("end"))
        except (TypeError, ValueError):
            continue
        if end <= start:
            continue
        raw_speaker = str(row.get("speaker") or "").strip().lower()
        reviewed.append(
            {
                "start": start,
                "end": end,
                "speaker": "peter" if raw_speaker == "peter" else "stewie",
                "reviewedSpeaker": raw_speaker or "other",
                "confidence": float(row.get("confidence") or 0.0),
                "reason": str(row.get("reason") or "multimodal speaker review"),
            }
        )

    aligned: list[dict[str, object]] = []
    for word in subtitle_segments:
        if not isinstance(word, dict):
            continue
        try:
            start = float(word.get("start"))
            end = float(word.get("end"))
        except (TypeError, ValueError):
            continue
        if end <= start:
            continue
        overlaps = [
            (
                max(0.0, min(end, float(row["end"])) - max(start, float(row["start"]))),
                row,
            )
            for row in reviewed
        ]
        overlap, selected = max(overlaps, key=lambda item: item[0], default=(0.0, None))
        if selected is None or overlap <= 0.0:
            # A reviewer may omit a brief third-party interjection. The
            # operator-defined default is Stewie, never Peter and never a
            # template-derived guess.
            speaker = "stewie"
            confidence = 0.0
            reason = "unclassified TTS mapped to Stewie"
        else:
            speaker = str(selected["speaker"])
            confidence = float(selected.get("confidence") or 0.0)
            reason = str(selected.get("reason") or "multimodal speaker review")

        if aligned and aligned[-1]["speaker"] == speaker and start - float(aligned[-1]["end"]) <= 0.85:
            aligned[-1]["end"] = round(max(float(aligned[-1]["end"]), end), 3)
            aligned[-1]["confidence"] = round(
                min(float(aligned[-1]["confidence"]), confidence), 3
            )
            continue
        aligned.append(
            {
                "start": round(start, 3),
                "end": round(end, 3),
                "speaker": speaker,
                "confidence": round(confidence, 3),
                "reason": reason,
            }
        )
    return aligned


def speaker_review_max_video_bytes() -> int:
    raw = os.getenv("SPEAKER_REVIEW_MAX_VIDEO_BYTES", "").strip()
    if not raw:
        return 24 * 1024 * 1024
    try:
        value = int(raw)
    except ValueError:
        return 24 * 1024 * 1024
    return max(4 * 1024 * 1024, min(96 * 1024 * 1024, value))


def _speaker_review_clip_is_valid(path: Path, original_path: Path, max_bytes: int) -> bool:
    if not path.exists() or not path.is_file():
        return False
    if path.stat().st_size <= 1024 or path.stat().st_size > max_bytes:
        return False
    original_duration = _safe_video_duration(original_path)
    review_duration = _safe_video_duration(path)
    if original_duration <= 0.0 or review_duration <= 0.0:
        return False
    return review_duration >= max(1.0, original_duration * 0.92)


def prepare_speaker_review_video(original_path: Path, work_dir: Path) -> Path:
    """Return a small audio/video review clip for Gemini speaker identification."""
    max_bytes = speaker_review_max_video_bytes()
    try:
        if original_path.stat().st_size <= max_bytes:
            return original_path
    except OSError:
        return original_path

    review_path = work_dir / "speaker_review_source.mp4"
    if _speaker_review_clip_is_valid(review_path, original_path, max_bytes):
        return review_path

    work_dir.mkdir(parents=True, exist_ok=True)
    profiles = [
        {"width": 540, "fps": 12, "crf": 34, "audio": "48k"},
        {"width": 420, "fps": 10, "crf": 37, "audio": "40k"},
        {"width": 360, "fps": 8, "crf": 40, "audio": "32k"},
    ]
    last_size = 0
    for profile in profiles:
        tmp_path = review_path.with_suffix(".tmp.mp4")
        tmp_path.unlink(missing_ok=True)
        vf = (
            f"scale='min({int(profile['width'])},iw)':-2:flags=bicubic,"
            f"fps={int(profile['fps'])},format=yuv420p"
        )
        run_process(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(original_path),
                "-map",
                "0:v:0",
                "-map",
                "0:a:0?",
                "-vf",
                vf,
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                str(int(profile["crf"])),
                "-c:a",
                "aac",
                "-b:a",
                str(profile["audio"]),
                "-ac",
                "1",
                "-ar",
                "16000",
                "-movflags",
                "+faststart",
                str(tmp_path),
            ],
            on_heartbeat=lambda: None,
        )
        if tmp_path.exists():
            last_size = tmp_path.stat().st_size
            tmp_path.replace(review_path)
        if _speaker_review_clip_is_valid(review_path, original_path, max_bytes):
            metadata_path = work_dir / "speaker_review_source.json"
            metadata_path.write_text(
                json.dumps(
                    {
                        "source": str(original_path),
                        "review": str(review_path),
                        "sourceBytes": original_path.stat().st_size,
                        "reviewBytes": review_path.stat().st_size,
                        "maxBytes": max_bytes,
                        "profile": profile,
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )
            return review_path

    raise RuntimeError(
        f"Speaker review video is still too large after compression: {last_size} bytes "
        f"(limit {max_bytes} bytes)."
    )


def _extract_json_object(raw: str) -> dict[str, object]:
    text = str(raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        text = text[start : end + 1]
    payload = json.loads(text)
    if not isinstance(payload, dict):
        raise RuntimeError("Gemini speaker review returned non-object JSON")
    return payload


def ensure_gemini_speaker_track(
    job_id: str,
    original_path: Path,
    work_dir: Path,
    subtitle_track: Path,
) -> Path:
    """Create a confirmed Peter/Stewie speaker timeline before compose.

    Template matching is useful as a last-resort visual fallback, but it is not
    reliable enough to decide the dialogue track. This review uses the original
    video/audio plus transcript timings and writes a confirmed track that compose
    will consume with --speaker-track.
    """
    confirmed = work_dir / "speaker_track.confirmed.json"
    if _confirmed_speaker_track_is_current(confirmed, original_path, subtitle_track):
        return confirmed

    from .video_case_loop import chat_completion, model_sequence, read_env_file, video_content

    env_values = read_env_file(ENV_FILE)
    api_base = env_values.get("HEYTOKEN_API_BASE", "")
    api_key = env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini speaker review requires HEYTOKEN_API_BASE and HEYTOKEN_API_KEY")

    subtitle_payload: dict[str, object] = {}
    if subtitle_track.exists():
        subtitle_payload = json.loads(subtitle_track.read_text(encoding="utf-8"))
    compact_words = []
    for segment in list(subtitle_payload.get("segments") or []):
        if not isinstance(segment, dict):
            continue
        compact_words.append(
            {
                "start": segment.get("start"),
                "end": segment.get("end"),
                "text": segment.get("text"),
            }
        )

    prompt = (
        "You are verifying speaker identity for a short Peter Griffin / Stewie style reel. "
        "Watch and listen to the source video. Determine who is speaking at each time range: peter, stewie, or other. "
        "Use the audio voice, visible character/host, and transcript timing together. "
        "Do not assume alternation. Do not rely on template matching. "
        "Classify any Brian, Lois, narrator, interview guest, or any voice that is not definitely Peter or Stewie as other. "
        "Return STRICT JSON only with this schema: "
        '{"segments":[{"start":0.0,"end":1.23,"speaker":"peter|stewie|other","confidence":0.0,"reason":"short"}],'
        '"summary":"short","uncertain_ranges":[]}. '
        "Segments should cover all spoken parts and merge adjacent same-speaker ranges when safe. "
        "Transcript word timings for reference:\n"
        + json.dumps(compact_words, ensure_ascii=False)
    )
    review_source = prepare_speaker_review_video(original_path, work_dir)
    content = [
        {"type": "text", "text": prompt},
        video_content(review_source, api_base),
    ]
    provider_order = [
        part.strip()
        for part in os.getenv("SPEAKER_REVIEW_PROVIDER_ORDER", "comfly,heytoken,vectorengine").split(",")
        if part.strip()
    ]
    raw = chat_completion(
        content,
        api_base=api_base,
        api_key=api_key,
        models=model_sequence(
            os.getenv("SPEAKER_REVIEW_MODEL", "gemini-3-flash-preview"),
            os.getenv("SPEAKER_REVIEW_FALLBACK_MODELS", "gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview"),
        ),
        timeout_sec=int(os.getenv("SPEAKER_REVIEW_TIMEOUT_SEC", "180")),
        max_attempts=1,
        temperature=0.0,
        provider_order=provider_order,
        stage="speaker_review",
        usage_path=work_dir / "llm_usage.jsonl",
        budget_path=work_dir / ".llm_request_budget.json",
        max_requests=PROVEN_LLM_MAX_REQUESTS,
    )
    payload = _extract_json_object(raw)
    segments = payload.get("segments")
    if not isinstance(segments, list) or not segments:
        raise RuntimeError("Gemini speaker review returned no speaker segments")
    reviewed_segments: list[dict[str, object]] = []
    for row in segments:
        if not isinstance(row, dict):
            continue
        speaker = str(row.get("speaker") or "").strip().lower()
        try:
            start = float(row.get("start"))
            end = float(row.get("end"))
        except Exception:
            continue
        if end <= start:
            continue
        reviewed_segments.append(
            {
                "start": round(start, 3),
                "end": round(end, 3),
                "speaker": speaker or "other",
                "confidence": float(row.get("confidence") or 0.0),
                "reason": str(row.get("reason") or "Gemini multimodal speaker review"),
            }
        )
    if not reviewed_segments:
        raise RuntimeError("Gemini speaker review produced no valid timed speaker segments")
    cleaned_segments = align_reviewed_speakers_to_subtitles(
        reviewed_segments,
        [row for row in list(subtitle_payload.get("segments") or []) if isinstance(row, dict)],
    )
    if not cleaned_segments:
        raise RuntimeError("Speaker review could not be aligned to the final TTS timing")

    review_path = work_dir / "speaker_track.gemini_review.json"
    review_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    confirmed.write_text(
        json.dumps(
            {
                "contractVersion": SPEAKER_TRACK_CONTRACT_VERSION,
                "method": "gemini_multimodal_audio_video_review",
                "source": str(original_path),
                "sourceSha256": _sha256_file(original_path),
                "subtitleTrackSha256": _sha256_file(subtitle_track),
                "review_source": str(review_source),
                "review": str(review_path),
                "unknownSpeakerPolicy": "stewie",
                "segments": cleaned_segments,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return confirmed


def subtitle_frames_dir_for_job(work_dir: Path) -> Path:
    return work_dir / "subtitle_frames"


def subtitled_video_path_for_job(work_dir: Path, job_id: str, template_id: str) -> Path:
    return work_dir / f"{job_id}_{template_id}_subtitled.mp4"


def compose_validation_log_path(work_dir: Path, job_id: str) -> Path:
    return work_dir / f"{job_id}_compose_validation.json"


def transcode_for_web(input_path: Path, output_path: Path) -> None:
    run_process(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(input_path),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            str(output_path),
        ]
    )


def resolve_upload_path(source_ref: str | None) -> Path | None:
    if not source_ref or not source_ref.startswith("upload:"):
        return None
    name = source_ref.split(":", 1)[1]
    path = UPLOADS_DIR / name
    return path if path.exists() else None


def json_payload_from_stdout(stdout: str) -> dict[str, object]:
    text = str(stdout or "").strip()
    if not text:
        raise RuntimeError("Expected JSON output but command returned empty stdout.")
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"Unable to parse command JSON output: {text[:400]}") from exc
    if not isinstance(payload, dict):
        raise RuntimeError("Expected JSON object output from command.")
    return payload


def count_matching_files(directory: Path, pattern: str) -> int:
    if not directory.exists():
        return 0
    return sum(1 for _ in directory.glob(pattern))


def _frame_green_ratio(frame) -> float:
    if frame is None or frame.size == 0:
        return 1.0
    b = frame[:, :, 0].astype("int16")
    g = frame[:, :, 1].astype("int16")
    r = frame[:, :, 2].astype("int16")
    green_mask = (g >= 200) & (r <= 60) & (b <= 60)
    return float(green_mask.mean())


def _crop_norm(frame, bbox: dict[str, float] | None):
    if frame is None or frame.size == 0 or not bbox:
        return None
    height, width = frame.shape[:2]
    x = max(0, min(width - 1, int(round(float(bbox.get("x", 0.0)) * width))))
    y = max(0, min(height - 1, int(round(float(bbox.get("y", 0.0)) * height))))
    w = max(1, int(round(float(bbox.get("w", 0.0)) * width)))
    h = max(1, int(round(float(bbox.get("h", 0.0)) * height)))
    x2 = max(x + 1, min(width, x + w))
    y2 = max(y + 1, min(height, y + h))
    if x >= x2 or y >= y2:
        return None
    return frame[y:y2, x:x2]


def _compose_region_diff(case_region, composed_region) -> float:
    if case_region is None or composed_region is None:
        return 999.0
    if case_region.size == 0 or composed_region.size == 0:
        return 999.0
    target_h = min(case_region.shape[0], composed_region.shape[0], 160)
    target_w = min(case_region.shape[1], composed_region.shape[1], 160)
    if target_h < 8 or target_w < 8:
        return 999.0
    case_small = cv2.resize(case_region, (target_w, target_h), interpolation=cv2.INTER_AREA)
    composed_small = cv2.resize(composed_region, (target_w, target_h), interpolation=cv2.INTER_AREA)
    diff = cv2.absdiff(case_small, composed_small)
    return float(diff.mean())


def _block_source_geometry_reseed(row: dict[str, Any], reason: str) -> None:
    """Make a subtractive QA decision durable across later admission passes."""

    row["source_admissibility_seed_blocked"] = True
    row["source_admissibility_seed_block_reason"] = str(reason).strip()[:240]


def validate_case_only_not_empty(case_plan: Path, case_video: Path) -> tuple[bool, str]:
    try:
        plan_payload = json.loads(case_plan.read_text(encoding="utf-8"))
    except Exception as exc:
        return False, f"Unable to read extract plan for validation: {exc}"

    frames = sorted(
        (
            frame
            for frame in list(plan_payload.get("frames") or [])
            if isinstance(frame, dict)
        ),
        key=lambda frame: float(frame.get("time_sec") or 0.0),
    )
    keep_frames = [f for f in frames if str(f.get("action", "")).startswith("keep")]
    if not keep_frames:
        all_full_green = bool(frames) and all(str(f.get("action", "")) == "full_green" for f in frames)
        if all_full_green:
            try:
                duration = ffprobe_duration(str(case_video))
            except Exception:
                duration = 0.0
            if duration > 0.0:
                return True, f"Precise extract found no source panel; using full-green fallback ({duration:.1f}s)."
        return False, "Precise extract produced no keep frames."

    cap = cv2.VideoCapture(str(case_video))
    if not cap.isOpened():
        return False, "Unable to open precise extract video for validation."

    fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
    frame_count = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0)
    video_duration = frame_count / fps if fps > 0.0 and frame_count > 0.0 else 0.0
    if video_duration <= 0.0:
        try:
            video_duration = ffprobe_duration(str(case_video))
        except Exception:
            video_duration = 0.0
    frame_step = 1.0 / fps if fps > 0.0 else 1.0 / 30.0

    # A plan row describes the action from its timestamp until the next row.
    # Sampling the row timestamp itself is unsafe at a transition: the decoder
    # may still return the preceding green frame. Likewise, terminal marker
    # rows at exactly the video duration are not render-visible at all. Build
    # real keep intervals and sample their interior instead.
    renderable_keeps: list[tuple[dict[str, Any], float]] = []
    for index, row in enumerate(frames):
        if not str(row.get("action", "")).startswith("keep"):
            continue
        start = max(0.0, float(row.get("time_sec") or 0.0))
        end = (
            max(start, float(frames[index + 1].get("time_sec") or start))
            if index + 1 < len(frames)
            else max(start, video_duration)
        )
        if video_duration > 0.0:
            end = min(end, video_duration)
        if end - start <= max(1e-3, frame_step * 0.25):
            continue
        inset = min(max(frame_step, 0.04), (end - start) * 0.25)
        sample_time = min(end - frame_step * 0.5, start + inset)
        if sample_time <= start + 1e-6:
            sample_time = start + (end - start) * 0.5
        renderable_keeps.append((row, sample_time))

    if not renderable_keeps:
        cap.release()
        return False, "Precise extract produced no render-visible keep intervals."
    sample_count = min(6, len(renderable_keeps))
    if len(renderable_keeps) == sample_count:
        sampled = renderable_keeps
    else:
        sampled = []
        for index in range(sample_count):
            pos = round(index * (len(renderable_keeps) - 1) / max(1, sample_count - 1))
            sampled.append(renderable_keeps[pos])

    empty_rows: list[dict[str, Any]] = []
    keep_ratios: list[str] = []
    try:
        for row, t in sampled:
            cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
            ok, frame = cap.read()
            ratio = 1.0
            if ok and frame is not None:
                # Measure INSIDE the row's keep bbox, not the whole frame: the
                # case is green everywhere outside keeps, so a small panel used
                # to read as "mostly green" and fail perfectly good extracts.
                bbox = row.get("bbox_norm")
                if not isinstance(bbox, dict):
                    bbox = row_bbox(list(row.get("regions_norm") or []))
                region = _crop_norm(frame, bbox) if isinstance(bbox, dict) else None
                ratio = _frame_green_ratio(region if region is not None else frame)
            keep_ratios.append(f"{t:.1f}s={ratio:.3f}")
            if ratio >= 0.94:
                empty_rows.append(row)
    finally:
        cap.release()

    if empty_rows and len(empty_rows) == len(sampled):
        # Every sampled keep is green inside its own rect — wholesale
        # extraction failure, nothing real to ship. This stays a hard stop.
        return False, "Precise extract validation failed: every sampled keep region is green (" + ", ".join(keep_ratios) + ")"

    if empty_rows:
        # 只修不挡: a keep row whose rect keyed to pure green contributes
        # nothing to the composite (green is replaced by the parkour
        # background anyway). Downgrade those rows to full_green and continue
        # instead of failing the whole render.
        for row in empty_rows:
            row["action"] = "full_green"
            row["regions_norm"] = []
            row["bbox_norm"] = None
            _block_source_geometry_reseed(row, "empty keep pixel validation")
            note = str(row.get("notes") or "").strip()
            row["notes"] = (note + " empty-keep-downgrade").strip()
        backup = case_plan.with_suffix(".pre_empty_keep_downgrade.json")
        if not backup.exists():
            backup.write_text(case_plan.read_text(encoding="utf-8"), encoding="utf-8")
        case_plan.write_text(json.dumps(plan_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return True, (
            f"empty-keep repair: downgraded {len(empty_rows)} sampled keep row(s) to full_green ("
            + ", ".join(keep_ratios) + ")"
        )

    return True, ", ".join(keep_ratios)


def validate_composite_preserves_material(case_plan: Path, case_video: Path, composed_video: Path) -> tuple[bool, str, dict[str, object]]:
    try:
        plan_payload = json.loads(case_plan.read_text(encoding="utf-8"))
    except Exception as exc:
        return False, f"Unable to read extract plan for composite validation: {exc}", {"error": str(exc)}

    frames = list(plan_payload.get("frames") or [])
    keep_frames: list[dict[str, object]] = []
    for frame in frames:
        if not isinstance(frame, dict) or not str(frame.get("action", "")).startswith("keep"):
            continue
        bbox = frame.get("bbox_norm")
        if not isinstance(bbox, dict):
            bbox = row_bbox(list(frame.get("regions_norm") or []))
        if not isinstance(bbox, dict):
            continue
        normalized = dict(frame)
        normalized["bbox_norm"] = bbox
        keep_frames.append(normalized)
    if not keep_frames:
        all_full_green = bool(frames) and all(str(f.get("action", "")) == "full_green" for f in frames)
        if all_full_green:
            try:
                duration = ffprobe_duration(str(composed_video))
            except Exception:
                duration = 0.0
            if duration > 0.0:
                return True, f"Composite has no source panel to preserve; using full-green fallback ({duration:.1f}s).", {
                    "fallback": "full_green_no_source_panel",
                    "duration": duration,
                }
        return False, "Composite validation failed: precise extract plan has no keep frames.", {"error": "no_keep_frames"}

    sample_count = min(6, len(keep_frames))
    sampled: list[dict[str, object]] = []
    if len(keep_frames) <= sample_count:
        sampled = keep_frames
    else:
        for index in range(sample_count):
            pos = round(index * (len(keep_frames) - 1) / max(1, sample_count - 1))
            sampled.append(keep_frames[pos])

    case_cap = cv2.VideoCapture(str(case_video))
    composed_cap = cv2.VideoCapture(str(composed_video))
    if not case_cap.isOpened() or not composed_cap.isOpened():
        if case_cap.isOpened():
            case_cap.release()
        if composed_cap.isOpened():
            composed_cap.release()
        return False, "Composite validation failed: unable to open case-only or composed video.", {"error": "open_video_failed"}

    bad_hits = 0
    observations: list[str] = []
    samples: list[dict[str, object]] = []
    try:
        for row in sampled:
            t = float(row.get("time_sec", 0.0))
            bbox = row.get("bbox_norm")
            case_cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
            composed_cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
            ok_case, case_frame = case_cap.read()
            ok_comp, comp_frame = composed_cap.read()
            if not ok_case or not ok_comp or case_frame is None or comp_frame is None:
                bad_hits += 1
                observations.append(f"{t:.1f}s=read_fail")
                samples.append({"time_sec": t, "status": "read_fail"})
                continue
            case_region = _crop_norm(case_frame, bbox)
            comp_region = _crop_norm(comp_frame, bbox)
            case_green = _frame_green_ratio(case_region) if case_region is not None else 1.0
            comp_green = _frame_green_ratio(comp_region) if comp_region is not None else 1.0
            diff = _compose_region_diff(case_region, comp_region)
            observations.append(f"{t:.1f}s=diff:{diff:.1f}/caseG:{case_green:.2f}/outG:{comp_green:.2f}")
            sample = {
                "time_sec": t,
                "case_green_ratio": case_green,
                "output_green_ratio": comp_green,
                "mean_abs_diff": diff,
                "bbox_norm": bbox,
            }
            if case_green < 0.70 and comp_green > 0.90:
                bad_hits += 1
                sample["status"] = "bad"
            elif case_green < 0.70 and diff > 42.0:
                sample["status"] = "transformed"
            else:
                sample["status"] = "ok"
            samples.append(sample)
    finally:
        case_cap.release()
        composed_cap.release()

    allowed_bad = max(1, sample_count // 3)
    payload = {
        "sample_count": sample_count,
        "bad_hits": bad_hits,
        "allowed_bad_hits": allowed_bad,
        "samples": samples,
    }
    if bad_hits > allowed_bad:
        return False, "Composite validation failed: composed video is missing extracted material (" + ", ".join(observations) + ")", payload
    return True, ", ".join(observations), payload


def detect_proven_extract_status(run_dir: Path, stem: str) -> tuple[str, int]:
    negative_profile = run_dir / f"{stem}_negative_profile.json"
    plan_v1 = run_dir / f"{stem}_full_video_plan.json"
    frame_plan_v1 = run_dir / f"{stem}_full_video_plan_frames.json"
    plan_v4 = run_dir / f"{stem}_full_video_plan_v4_precise.json"
    video_v4 = run_dir / f"{stem}_full_video_case_v4_precise.mp4"
    final_qa_path = run_dir / "final_qa_v4" / f"{video_v4.stem}_full_video_final_qa.json"
    plan_v5 = run_dir / f"{stem}_full_video_plan_v5_repaired.json"
    video_v5 = run_dir / f"{stem}_full_video_case_v5_repaired.mp4"
    final_qa_v5_dir = run_dir / "final_qa_v5"

    # New short-chain v1 route:
    # negative_profile -> single_director_plan_v1 -> deterministic_smoothing_v2 -> render_v4 -> final_qa_v4
    if final_qa_v5_dir.exists():
        return ("Precise Extract · Final QA (v5 repair)", 67)
    if video_v5.exists() or plan_v5.exists():
        return ("Precise Extract · V5 Repair", 63)
    if final_qa_path.exists() or (run_dir / "final_qa_v4").exists():
        return ("Precise Extract · Final QA", 67)
    if video_v4.exists():
        return ("Precise Extract · Final Render", 64)
    if plan_v4.exists():
        return ("Precise Extract · Deterministic Smoothing", 56)
    if plan_v1.exists() or frame_plan_v1.exists():
        return ("Precise Extract · Single Director Planning", 34)

    # Legacy artifacts remain supported as a fallback for older experimental runs.
    video_v1 = run_dir / f"{stem}_full_video_case_v1.mp4"
    targeted_v1_json = run_dir / "targeted_v1" / f"{video_v1.stem}_targeted_audit.json"
    plan_v2 = run_dir / f"{stem}_full_video_plan_v2_targeted.json"
    video_v2 = run_dir / f"{stem}_full_video_case_v2_targeted.mp4"
    plan_v3 = run_dir / f"{stem}_full_video_plan_v3_boundary.json"
    video_v3 = run_dir / f"{stem}_full_video_case_v3_boundary.mp4"
    interval_repair_path = run_dir / "interval_repair_v5" / f"{stem}_interval_repair_merged_issues.json"
    if interval_repair_path.exists() or (run_dir / "interval_repair_v5").exists():
        return ("Precise Extract · Interval Repair", 63)
    if (run_dir / "compare_windows_v4").exists():
        return ("Precise Extract · Compare Review", 58)
    if video_v3.exists() or plan_v3.exists():
        return ("Precise Extract · Boundary Render", 54)
    if video_v2.exists() or plan_v2.exists():
        return ("Precise Extract · Targeted Repair", 50)
    if targeted_v1_json.exists() or (run_dir / "targeted_v1").exists():
        return ("Precise Extract · Targeted Review", 46)
    if video_v1.exists() or plan_v1.exists():
        return ("Precise Extract · First Render", 40)
    planner_samples = count_matching_files(run_dir / "segmented_plan_planner_raw", "sample_*.txt")
    if planner_samples:
        progress = min(38, 14 + planner_samples)
        return (f"Precise Extract · Planning ({planner_samples} samples)", progress)
    if negative_profile.exists():
        return ("Precise Extract · Planning", 12)
    return ("Precise Extract · Negative Profile", 9)


def heartbeat_proven_extract(job_id: str, run_dir: Path, stem: str) -> None:
    row = get_job_row(job_id)
    if row is None:
        return
    phase, suggested_progress = detect_proven_extract_status(run_dir, stem)
    next_progress = min(68, max(int(row["progress"]), suggested_progress))
    update_job(job_id, {"progress": next_progress, "phase": phase})


def probe_video_timing(path: str) -> tuple[str, str, float]:
    """Return (r_frame_rate, avg_frame_rate, start_time) for the first video stream."""
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=r_frame_rate,avg_frame_rate,start_time",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            path,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    lines = [line.strip() for line in result.stdout.splitlines() if line.strip()]
    r_rate = lines[0] if len(lines) >= 1 else ""
    avg_rate = lines[1] if len(lines) >= 2 else ""
    try:
        start_time = float(lines[2]) if len(lines) >= 3 else 0.0
    except ValueError:
        start_time = 0.0
    return r_rate, avg_rate, start_time


def _fps_fraction_to_float(value: str) -> float:
    try:
        if "/" in value:
            num, den = value.split("/", 1)
            return float(num) / float(den) if float(den) else 0.0
        return float(value)
    except (ValueError, ZeroDivisionError):
        return 0.0


def probe_video_stream(path: str) -> tuple[str, str]:
    """Return (codec_name, pix_fmt) for the first video stream, or ("", "") on failure."""
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_name,pix_fmt",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            path,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    lines = [line.strip() for line in result.stdout.splitlines() if line.strip()]
    codec = lines[0] if len(lines) >= 1 else ""
    pix_fmt = lines[1] if len(lines) >= 2 else ""
    return codec, pix_fmt


def source_identity_handles(row: Any) -> list[str]:
    raw = _row_value(row, "source_identity_json")
    if not raw:
        return []
    try:
        payload = json.loads(str(raw)) if isinstance(raw, str) else dict(raw)
    except Exception:
        return list(SOURCE_AUTHOR_HANDLES)
    values: list[Any] = []
    if isinstance(payload, dict):
        values.extend(payload.get("handles") if isinstance(payload.get("handles"), list) else [])
        values.append(payload.get("authorHandle") or payload.get("author_handle"))
    allowed = set(SOURCE_AUTHOR_HANDLES)
    handles: list[str] = []
    for value in values:
        handle = str(value or "").strip().lower().lstrip("@")
        if handle in allowed and handle not in handles:
            handles.append(handle)
    # Nonempty but malformed/unknown identity metadata must not silently turn
    # creator cleanup off. Fall back to all six high-specificity handles; that
    # set intentionally excludes ambiguous bare names such as Peter/Griffin.
    return handles or list(SOURCE_AUTHOR_HANDLES)


def _creator_analysis_end(row: Any, original_path: Path, duration_sec: float) -> float:
    job_id = str(_row_value(row, "id") or "")
    work_dir = str(_row_value(row, "work_dir") or "")
    if not row_has_preappended_hard_ad_source(row, job_id=job_id, work_dir=work_dir):
        return duration_sec
    hard_ad = get_hard_ad(row_hard_ad_id(row))
    hard_ad_duration = float((hard_ad or {}).get("durationSec") or 0.0)
    if hard_ad_duration <= 0.0 or hard_ad_duration >= duration_sec:
        raise CreatorContaminationError(
            "Legacy pre-appended hard-ad duration is unavailable; refusing source cleanup to protect the ad."
        )
    return max(0.0, duration_sec - hard_ad_duration)


def _hard_ad_start_for_visual_qa(
    job_id: str,
    row: Any,
    original_path: Path,
    work_dir: Path,
) -> float | None:
    preappended = row_has_preappended_hard_ad_source(
        row,
        job_id=job_id,
        work_dir=work_dir,
    ) or creator_sanitization_preappended_hard_ad(
        job_id,
        work_dir,
        unchanged_source=original_path,
    )
    if not preappended:
        return None
    duration_sec = _safe_video_duration(original_path)
    hard_ad = get_hard_ad(row_hard_ad_id(row))
    hard_ad_duration = float((hard_ad or {}).get("durationSec") or 0.0)
    if duration_sec <= 0.0 or hard_ad_duration <= 0.0 or hard_ad_duration >= duration_sec:
        raise CreatorContaminationError(
            "Pre-appended hard-ad boundary is unavailable; refusing visual QA without a safe source/ad boundary."
        )
    return round(duration_sec - hard_ad_duration, 3)


def bind_remixed_hard_ad_to_final_source(
    job_id: str,
    row: Any,
    original_path: Path,
    work_dir: Path,
) -> None:
    """Bind the hard-ad proof after creator cleanup selects the final source.

    Creator cleanup may replace the pre-appended source with a committed,
    timeline-shortened video. Retries resume from that committed video, so the
    durable proof must follow the exact final bytes and updated ad boundary.
    """
    manifest_path = hard_ad_master_remix_manifest_path(work_dir)
    if not manifest_path.is_file():
        return
    ad_id = row_hard_ad_id(row)
    prepared = validate_interviewcoder_hard_ad_remix_manifest(
        manifest_path,
        ad_id=ad_id,
        job_id=job_id,
    )
    if not prepared.get("ok"):
        raise RuntimeError(str(prepared.get("reason") or "Hard-ad B-roll proof failed."))
    hard_ad_start_sec = _hard_ad_start_for_visual_qa(
        job_id,
        row,
        original_path,
        work_dir,
    )
    if hard_ad_start_sec is None:
        raise RuntimeError("Remixed hard-ad proof has no pre-appended source boundary.")
    bind_hard_ad_remix_to_appended_source(
        work_dir=work_dir,
        appended_source=original_path,
        main_duration_sec=hard_ad_start_sec,
    )
    bound = validate_interviewcoder_hard_ad_remix_manifest(
        manifest_path,
        ad_id=ad_id,
        job_id=job_id,
        appended_source_path=original_path,
    )
    if not bound.get("ok"):
        raise RuntimeError(str(bound.get("reason") or "Hard-ad B-roll proof failed."))


def _segments_before_time(segments: list[dict[str, Any]], end_sec: float) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for segment in segments:
        try:
            start = float(segment.get("start", segment.get("startSec", segment.get("start_sec"))))
            end = float(segment.get("end", segment.get("endSec", segment.get("end_sec"))))
        except (TypeError, ValueError):
            continue
        if end <= start or start >= end_sec:
            continue
        row = dict(segment)
        start_key = "start" if "start" in row else "startSec" if "startSec" in row else "start_sec"
        end_key = "end" if "end" in row else "endSec" if "endSec" in row else "end_sec"
        row[start_key] = max(0.0, start)
        row[end_key] = min(end, end_sec)
        rows.append(row)
    return rows


def _write_timeline_before(
    source_path: Path,
    output_path: Path,
    end_sec: float,
) -> Path:
    """Write a shape-preserving timeline clipped before ``end_sec``.

    Batch variants recompose a parent's pre-appended hard-ad source.  The hard
    ad owns its approved product visuals and original audio; carrying the
    generated overlay timelines through that boundary draws extra characters
    or captions over those visuals.  Preserve all top-level metadata while
    clipping only ``segments`` (or a legacy top-level list).
    """
    payload = json.loads(source_path.read_text(encoding="utf-8"))
    if isinstance(payload, dict):
        raw_segments = payload.get("segments")
        if not isinstance(raw_segments, list):
            raise RuntimeError(f"Timeline has no segments array: {source_path}")
        next_payload: Any = {
            **payload,
            "segments": _segments_before_time(
                [dict(item) for item in raw_segments if isinstance(item, dict)],
                end_sec,
            ),
        }
    elif isinstance(payload, list):
        next_payload = _segments_before_time(
            [dict(item) for item in payload if isinstance(item, dict)],
            end_sec,
        )
    else:
        raise RuntimeError(f"Timeline has an unsupported payload shape: {source_path}")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    staged = output_path.with_name(f".{output_path.name}.{uuid.uuid4().hex}.tmp")
    staged.write_text(json.dumps(next_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    staged.replace(output_path)
    return output_path


def _resolve_hard_ad_overlay_tracks(
    *,
    speaker_track: Path,
    subtitle_track: Path,
    output_dir: Path,
    source_work_dir: Path,
    hard_ad_start_sec: float,
) -> tuple[Path, Path]:
    """Resolve character/caption timelines for a pre-appended hard ad.

    The extracted-B-roll InterviewCoder contract treats the ad as source audio
    plus product media, then re-authors it in the normal Minecraft + our
    Peter/Stewie + subtitle format.  Those overlays must therefore span the ad.
    Legacy pre-composed ads remain source-owned and keep the old clipping rule.
    """
    if hard_ad_remix_uses_extracted_broll_only(source_work_dir):
        return speaker_track, subtitle_track
    compose_speaker_track = speaker_track
    compose_subtitle_track = subtitle_track
    if speaker_track.exists():
        compose_speaker_track = _write_timeline_before(
            speaker_track,
            output_dir / "speaker_track.pre_hard_ad.json",
            hard_ad_start_sec,
        )
    if subtitle_track.exists():
        compose_subtitle_track = _write_timeline_before(
            subtitle_track,
            output_dir / "subtitle_track.pre_hard_ad.json",
            hard_ad_start_sec,
        )
    return compose_speaker_track, compose_subtitle_track


def _cut_video_timeline(
    input_path: Path,
    output_path: Path,
    keep_intervals: list[dict[str, float]],
) -> None:
    if not keep_intervals:
        raise CreatorContaminationError("Creator cleanup would remove the entire source video.")
    has_audio = ffprobe_has_audio(input_path)
    count = len(keep_intervals)
    filters: list[str] = []
    video_inputs: list[str] = []
    audio_inputs: list[str] = []
    if count > 1:
        filters.append("[0:v]split=" + str(count) + "".join(f"[vsrc{index}]" for index in range(count)))
        if has_audio:
            filters.append("[0:a]asplit=" + str(count) + "".join(f"[asrc{index}]" for index in range(count)))
    for index, interval in enumerate(keep_intervals):
        start = float(interval["start"])
        end = float(interval["end"])
        video_source = f"vsrc{index}" if count > 1 else "0:v"
        filters.append(
            f"[{video_source}]trim=start={start:.3f}:end={end:.3f},setpts=PTS-STARTPTS[v{index}]"
        )
        video_inputs.append(f"[v{index}]")
        if has_audio:
            audio_source = f"asrc{index}" if count > 1 else "0:a"
            filters.append(
                f"[{audio_source}]atrim=start={start:.3f}:end={end:.3f},asetpts=PTS-STARTPTS[a{index}]"
            )
            audio_inputs.append(f"[a{index}]")
    if has_audio:
        filters.append("".join(value for pair in zip(video_inputs, audio_inputs) for value in pair) + f"concat=n={count}:v=1:a=1[vout][aout]")
    else:
        filters.append("".join(video_inputs) + f"concat=n={count}:v=1:a=0[vout]")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    staged_output = output_path.with_name(
        f".{output_path.stem}.{uuid.uuid4().hex}.part{output_path.suffix or '.mp4'}"
    )
    command = [
        "ffmpeg", "-y", "-i", str(input_path), "-filter_complex", ";".join(filters),
        "-map", "[vout]",
    ]
    if has_audio:
        command.extend(["-map", "[aout]"])
    command.extend(
        [
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(staged_output),
        ]
    )
    try:
        run_process(command, on_heartbeat=lambda: None)
        if not staged_output.exists() or staged_output.stat().st_size < 1024:
            raise CreatorContaminationError("Creator cleanup did not produce a valid source video.")
        staged_output.replace(output_path)
    finally:
        staged_output.unlink(missing_ok=True)


def _invalidate_downstream_after_creator_cut(job_id: str, work_dir: Path) -> None:
    """Remove every cache whose timeline was derived from the uncut source."""
    shutil.rmtree(work_dir / "proven_runtime" / job_id, ignore_errors=True)
    for directory_name in ("subtitle_frames", "background_mosaic_chunks"):
        shutil.rmtree(work_dir / directory_name, ignore_errors=True)
    exact_names = {
        "speaker_track.json",
        "speaker_track.confirmed.json",
        "speaker_review_source.mp4",
        "speaker_review_source.json",
        f"{job_id}_base_web.mp4",
        f"{job_id}_final.mp4",
        f"{job_id}_minecraft_bg_segment.mp4",
        f"{job_id}_compose_debug.json",
        f"{job_id}_compose_validation.json",
        f"{job_id}_background_mosaic.mp4",
        f"{job_id}_background_recipe.json",
    }
    for candidate in work_dir.iterdir():
        if not candidate.is_file():
            continue
        if candidate.name in exact_names or (
            candidate.name.startswith(f"{job_id}_")
            and ("subtitled" in candidate.name or "with_hard_ad" in candidate.name)
        ):
            candidate.unlink(missing_ok=True)


def sanitize_creator_contamination(job_id: str, row: Any, original_path: Path, work_dir: Path) -> Path:
    handles = source_identity_handles(row)
    if not handles:
        return original_path
    track_path = subtitle_track_path_for_job(work_dir)
    manifest_path = creator_contamination_manifest_path(work_dir)
    commit_path = creator_contamination_commit_path(work_dir)
    sanitized_path = creator_sanitized_video_path(job_id, original_path, work_dir)
    sanitized_track_path = creator_sanitized_subtitle_track_path(work_dir)
    source_track_backup = creator_source_subtitle_backup_path(work_dir)

    committed_source = committed_creator_sanitized_source(
        job_id,
        work_dir,
        unchanged_source=original_path,
    )
    if committed_source is not None:
        update_job(
            job_id,
            {
                "original_path": str(committed_source),
                "contamination_manifest_path": str(manifest_path),
            },
        )
        return committed_source
    if commit_path.exists():
        raise CreatorContaminationError(
            "Creator cleanup commit marker is invalid; refusing to reuse mismatched video/text artifacts."
        )
    try:
        if original_path.resolve() == sanitized_path.resolve():
            raise CreatorContaminationError(
                "Creator-cleaned source has no valid commit marker; refusing a second destructive cleanup."
            )
    except OSError:
        pass

    # Recover the raw ASR track after an interrupted multi-file commit, then
    # discard every uncommitted output. The final marker is written last.
    if source_track_backup.exists():
        _atomic_write_bytes(track_path, source_track_backup.read_bytes())
    for incomplete in (sanitized_path, sanitized_track_path, manifest_path):
        incomplete.unlink(missing_ok=True)

    if not _subtitle_track_has_segments(track_path):
        ensured = ensure_subtitle_track(job_id, row, work_dir)
        if ensured is not None:
            track_path = ensured
    if not _subtitle_track_has_segments(track_path):
        raise CreatorContaminationError(
            "Creator identity cleanup requires a verified ASR/subtitle track; source was not rendered."
        )
    try:
        track_payload = json.loads(track_path.read_text(encoding="utf-8") or "{}")
    except Exception as exc:
        raise CreatorContaminationError("Creator identity cleanup could not read the ASR track.") from exc
    segments = [dict(item) for item in track_payload.get("segments") or [] if isinstance(item, dict)]
    duration_sec = _safe_video_duration(original_path)
    if duration_sec <= 0.0:
        raise CreatorContaminationError("Creator identity cleanup could not read the source duration.")
    source_bytes = original_path.stat().st_size
    source_sha256 = _sha256_file(original_path)
    analysis_end = _creator_analysis_end(row, original_path, duration_sec)
    analysis_segments = _segments_before_time(segments, analysis_end)
    source_preappended_hard_ad = row_has_preappended_hard_ad_source(
        row,
        job_id=job_id,
        work_dir=work_dir,
    )
    manifest = build_creator_contamination_manifest(
        analysis_segments,
        handles=handles,
        duration_sec=analysis_end,
    )
    manifest["sourceVideo"] = str(original_path)
    manifest["sourceDurationSec"] = round(duration_sec, 3)
    manifest["analysisEndSec"] = round(analysis_end, 3)
    manifest["sourcePreappendedHardAd"] = source_preappended_hard_ad
    cut_spans = list(manifest.get("dropTimelineSpans") or [])

    final_source_path = original_path
    if cut_spans:
        keep_intervals = complement_timeline_spans(duration_sec, cut_spans, min_duration_sec=0.04)
        update_job(job_id, {"phase": "Creator identity cleanup", "progress": 8})
        _cut_video_timeline(original_path, sanitized_path, keep_intervals)
        expected_duration = duration_sec - sum(float(span["end"]) - float(span["start"]) for span in cut_spans)
        actual_duration = _safe_video_duration(sanitized_path)
        if actual_duration <= 0.0 or abs(actual_duration - expected_duration) > max(0.8, expected_duration * 0.025):
            sanitized_path.unlink(missing_ok=True)
            raise CreatorContaminationError(
                f"Creator cleanup duration check failed: expected {expected_duration:.2f}s, got {actual_duration:.2f}s."
            )
        final_source_path = sanitized_path
        track_payload["segments"] = filter_and_remap_segments(segments, cut_spans)
        for key in ("framesDir", "frames_dir", "frameDir", "frame_dir"):
            track_payload.pop(key, None)
        for segment in track_payload["segments"]:
            for key in ("frame", "framePath", "frame_path", "image", "imagePath", "image_path"):
                segment.pop(key, None)
        manifest["sanitizedVideo"] = str(sanitized_path)
        manifest["sanitizedDurationSec"] = round(actual_duration, 3)
        manifest["keptTimelineSpans"] = keep_intervals

    assert_segments_have_no_forbidden_source_author_mentions(
        track_payload.get("segments") or [],
        handles=handles,
        context="sanitized subtitle track",
    )

    # Prepare immutable source/remapped track snapshots first. Replace the
    # canonical track only after video validation; commit marker is last.
    _atomic_write_bytes(source_track_backup, track_path.read_bytes())
    _atomic_write_json(sanitized_track_path, track_payload)
    _atomic_write_json(manifest_path, manifest)
    _atomic_write_json(track_path, track_payload)
    if cut_spans:
        _invalidate_downstream_after_creator_cut(job_id, work_dir)
    try:
        committed_video_file = final_source_path.resolve().relative_to(work_dir.resolve()).as_posix()
    except ValueError:
        committed_video_file = ""
    commit_payload = {
        "version": 1,
        "status": "committed",
        "jobId": job_id,
        "sourceUnchanged": not bool(cut_spans),
        "sourcePreappendedHardAd": source_preappended_hard_ad,
        "sourceBytes": source_bytes,
        "sourceDurationSec": round(duration_sec, 3),
        "sourceSha256": source_sha256,
        "videoFile": committed_video_file,
        "videoBytes": final_source_path.stat().st_size if committed_video_file else 0,
        "videoDurationSec": round(_safe_video_duration(final_source_path), 3) if committed_video_file else 0.0,
        "videoSha256": _sha256_file(final_source_path) if committed_video_file else "",
        "subtitleTrackFile": sanitized_track_path.name,
        "subtitleTrackSha256": _sha256_file(sanitized_track_path),
        "manifestFile": manifest_path.name,
        "manifestSha256": _sha256_file(manifest_path),
        "committedAt": now_iso(),
    }
    _atomic_write_json(commit_path, commit_payload)
    update_job(
        job_id,
        {
            "original_path": str(final_source_path),
            "contamination_manifest_path": str(manifest_path),
        },
    )
    return final_source_path


def normalize_source_video(job_id: str, source: Path, work_dir: Path) -> Path:
    """Transcode the source to H.264/yuv420p so the OpenCV-based steps can decode it.

    cv2.VideoCapture (used at 40+ sites across the worker and vendor pipelines)
    cannot decode MJPEG or HEVC sources: it opens the container but read() returns
    no frames, which aborts the pipeline at the first frame grab. Re-encoding once
    here keeps every downstream cv2 read working without touching those call sites.
    Already-compatible sources are returned unchanged to avoid a needless re-encode.
    """
    codec, pix_fmt = probe_video_stream(str(source))
    r_rate, avg_rate, start_time = probe_video_timing(str(source))
    r_fps = _fps_fraction_to_float(r_rate)
    avg_fps = _fps_fraction_to_float(avg_rate)
    # VFR sources (or nonzero stream start offsets) survive an h264 skip and
    # then desync every OpenCV frame-index timeline downstream (subtitles,
    # plan actions, character tracks) — force strict CFR with zeroed
    # timestamps whenever the source is not already clean.
    is_cfr = r_fps > 0 and avg_fps > 0 and abs(r_fps - avg_fps) <= max(0.002 * avg_fps, 0.01)
    starts_at_zero = abs(start_time) < 0.01
    if codec == "h264" and pix_fmt == "yuv420p" and is_cfr and starts_at_zero:
        return source
    target_fps = avg_fps if 10.0 <= avg_fps <= 121.0 else 30.0
    work_dir.mkdir(parents=True, exist_ok=True)
    normalized = work_dir / f"{job_id}_original.mp4"
    output_path = normalized
    replaces_source = False
    try:
        replaces_source = source.resolve() == normalized.resolve()
    except OSError:
        replaces_source = False
    if replaces_source:
        output_path = normalized.with_name(f"{normalized.stem}.normalizing-{uuid.uuid4().hex[:8]}.mp4")
        try:
            output_path.unlink()
        except FileNotFoundError:
            pass
    run_process(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(source),
            "-vf",
            f"fps={target_fps:.6f}",
            "-avoid_negative_ts",
            "make_zero",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
            str(output_path),
        ]
    )
    if not output_path.exists() or output_path.stat().st_size < 1024:
        raise RuntimeError(f"Failed to normalize source video ({codec or 'unknown'}): {source}")
    if replaces_source:
        output_path.replace(normalized)
    return normalized


def prepare_remix_source_video(job_id: str, row, source: Path, work_dir: Path) -> Path:
    if should_preappend_hard_ad_to_source(row):
        output_path = hard_ad_source_path(job_id, work_dir)
        try:
            if source.resolve() == output_path.resolve():
                update_job(job_id, {"original_path": str(output_path), "work_dir": str(work_dir)})
                return output_path
        except OSError:
            pass
        hard_ad_id = row_hard_ad_id(row)
        hard_ad = get_hard_ad(hard_ad_id)
        if hard_ad is None:
            raise RuntimeError(f"Hard ad asset is missing: {hard_ad_id}")
        remixed_ad_path = prepare_interviewcoder_hard_ad_remix(
            ad=hard_ad,
            work_dir=work_dir,
            job_id=job_id,
        )
        requires_remix_proof = remixed_ad_path.resolve() != hard_ad_path(hard_ad).resolve()
        if output_path.exists() and output_path.stat().st_size > 1024:
            if requires_remix_proof:
                cached_proof = validate_interviewcoder_hard_ad_remix_manifest(
                    hard_ad_master_remix_manifest_path(work_dir),
                    ad_id=hard_ad_id,
                    job_id=job_id,
                    appended_source_path=output_path,
                )
                if not cached_proof.get("ok"):
                    output_path.unlink(missing_ok=True)
                else:
                    update_job(job_id, {"original_path": str(output_path), "work_dir": str(work_dir)})
                    return output_path
            else:
                update_job(job_id, {"original_path": str(output_path), "work_dir": str(work_dir)})
                return output_path
        update_job(job_id, {"phase": "Preparing Remix input", "progress": 7})
        main_duration_sec = _safe_video_duration(source)
        append_kwargs: dict[str, Any] = {
            "main_video": source,
            "ad": hard_ad,
            "output_path": output_path,
            "variant_profile": None,
        }
        if requires_remix_proof:
            append_kwargs["ad_video_path"] = remixed_ad_path
        append_hard_ad_to_video(**append_kwargs)
        if not output_path.exists() or output_path.stat().st_size < 1024:
            raise RuntimeError("Failed to include the hard ad in the Remix input.")
        if requires_remix_proof:
            bind_hard_ad_remix_to_appended_source(
                work_dir=work_dir,
                appended_source=output_path,
                main_duration_sec=main_duration_sec,
            )
            proof = validate_interviewcoder_hard_ad_remix_manifest(
                hard_ad_master_remix_manifest_path(work_dir),
                ad_id=hard_ad_id,
                job_id=job_id,
                appended_source_path=output_path,
            )
            if not proof.get("ok"):
                raise RuntimeError(str(proof.get("reason") or "InterviewCoder hard-ad remix proof failed."))
        update_job(job_id, {"original_path": str(output_path), "work_dir": str(work_dir)})
        return output_path

    normalized_path = normalize_source_video(job_id, source, work_dir)
    update_job(job_id, {"original_path": str(normalized_path)})
    return normalized_path


def ensure_remix_source_admissible(
    job_id: str,
    row: Any,
    source: Path,
    work_dir: Path,
) -> Path:
    """Run one cached, full-source suitability review before expensive extraction.

    The precise pipeline can recover small crop mistakes, but rect/circle masks
    cannot turn perspective panels, nested gameplay, or source-watermarked
    collages into clean standalone B-roll. Reject those sources before the
    multi-pass planner/render loop. A retry of the same exact source reuses a
    hash-bound report and therefore cannot spend on this review twice.
    """

    enabled = str(os.getenv("REMIX_SOURCE_ADMISSIBILITY_PREFLIGHT", "1")).strip().casefold()
    if enabled in {"0", "false", "no", "off"}:
        return source
    if not RUN_REMIX_SOURCE_ADMISSIBILITY.is_file():
        raise RuntimeError(
            f"Remix source suitability preflight is missing: {RUN_REMIX_SOURCE_ADMISSIBILITY}"
        )
    source_duration = _source_admission_video_duration(source)
    hard_ad_start = _hard_ad_start_for_visual_qa(job_id, row, source, work_dir)
    content_end = min(
        source_duration,
        hard_ad_start if hard_ad_start is not None else source_duration,
    )
    if content_end <= 0.5:
        raise RuntimeError("Remix source suitability preflight found no source-content interval.")

    review_dir = work_dir / "source_admissibility"
    report_path = review_dir / "source_admissibility.json"
    source_size = source.stat().st_size
    source_sha = _sha256_file(source)
    global_cache_path = (
        _source_admissibility_cache_path(
            source_sha256=source_sha,
            source_bytes=source_size,
            content_end_sec=content_end,
        )
        if _source_admissibility_shared_cache_enabled(work_dir)
        else None
    )
    payload = _load_bound_source_admissibility(
        report_path,
        source_sha256=source_sha,
        source_bytes=source_size,
        content_end_sec=content_end,
    )
    if payload is None and global_cache_path is not None:
        payload = _load_bound_source_admissibility(
            global_cache_path,
            source_sha256=source_sha,
            source_bytes=source_size,
            content_end_sec=content_end,
        )
        if payload is not None:
            _atomic_write_json(report_path, payload)
            update_job(
                job_id,
                {
                    "phase": "Source suitability · reused exact-source review",
                    "progress": 10,
                },
            )
    if payload is None:
        remembered = load_verified_broll_geometry_memory(
            source=source,
            content_end_sec=content_end,
        )
        if remembered is not None:
            review_dir.mkdir(parents=True, exist_ok=True)
            staged = report_path.with_name(f".{report_path.name}.{uuid.uuid4().hex}.memory.tmp")
            staged.write_text(
                json.dumps(remembered, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            staged.replace(report_path)
            payload = remembered
            update_job(
                job_id,
                {
                    "phase": "Source suitability · verified geometry memory",
                    "progress": 10,
                },
            )
    if payload is None:
        local_admission = (
            detect_local_source_admission(
                source=source,
                content_end_sec=content_end,
                proof_path=review_dir / "local_source_admission_proof.json",
            )
            if adaptive_geometry_extract_enabled()
            else None
        )
        if local_admission is not None and source_admissibility_report_is_valid(
            local_admission,
            content_duration_sec=content_end,
        ):
            review_dir.mkdir(parents=True, exist_ok=True)
            _atomic_write_json(report_path, local_admission)
            payload = local_admission
            update_job(
                job_id,
                {
                    "phase": "Source suitability · local panel proof",
                    "progress": 10,
                },
            )
    if payload is None:
        update_job(job_id, {"phase": "Source suitability preflight", "progress": 9})
        stdout = run_process(
            [
                sys.executable,
                str(RUN_REMIX_SOURCE_ADMISSIBILITY),
                "--source",
                str(source),
                "--work-dir",
                str(review_dir),
                "--content-end-sec",
                f"{content_end:.3f}",
            ],
            on_heartbeat=lambda: _advance_job_progress(
                job_id,
                10,
                1,
                "Source suitability preflight",
            ),
        )
        result = json_payload_from_stdout(stdout)
        payload = result.get("decision") if isinstance(result.get("decision"), dict) else None
        if payload is None and report_path.is_file():
            payload = json.loads(report_path.read_text(encoding="utf-8"))
    try:
        before = source.stat()
        current_source_sha = _sha256_file(source)
        current_source_duration = _source_admission_video_duration(source)
        current_hard_ad_start = _hard_ad_start_for_visual_qa(
            job_id,
            row,
            source,
            work_dir,
        )
        current_content_end = min(
            current_source_duration,
            current_hard_ad_start
            if current_hard_ad_start is not None
            else current_source_duration,
        )
        after = source.stat()
        stable_source = (
            before.st_size == after.st_size
            and before.st_mtime_ns == after.st_mtime_ns
        )
        payload_binding_matches = bool(
            isinstance(payload, dict)
            and stable_source
            and str(payload.get("sourceSha256") or "") == current_source_sha
            and int(payload.get("sourceBytes") or -1) == after.st_size
            and abs(
                float(payload.get("contentEndSec") or -1.0)
                - round(current_content_end, 3)
            )
            <= 1e-6
        )
    except (OSError, TypeError, ValueError):
        payload_binding_matches = False
    if not payload_binding_matches:
        raise RuntimeError(
            "Remix source suitability decision is not bound to the exact "
            "current source/content interval; refusing a stale preflight result."
        )
    if not source_admissibility_report_is_valid(
        payload,
        content_duration_sec=current_content_end,
    ):
        raise RuntimeError(source_admissibility_block_reason(payload))
    _atomic_write_json(report_path, payload)
    if global_cache_path is not None:
        _atomic_write_json(global_cache_path, payload)
    return source


def ensure_local_original(
    job_id: str,
    row,
    work_dir: Path,
    on_heartbeat: Callable[[], None] | None = None,
) -> Path:
    existing_original = Path(
        str(_row_value(row, "original_path") or work_dir / f"{job_id}_original.mp4")
    )
    if source_identity_handles(row):
        committed_source = committed_creator_sanitized_source(
            job_id,
            work_dir,
            unchanged_source=existing_original,
        )
        if committed_source is not None:
            update_job(job_id, {"original_path": str(committed_source)})
            return committed_source
        expected_sanitized = creator_sanitized_video_path(job_id, existing_original, work_dir)
        try:
            original_is_uncommitted_sanitized = existing_original.resolve() == expected_sanitized.resolve()
        except OSError:
            original_is_uncommitted_sanitized = False
        if original_is_uncommitted_sanitized:
            raise CreatorContaminationError(
                "Creator-cleaned source is missing a valid commit marker; refusing unsafe retry."
            )
    preappended_source = hard_ad_source_path(job_id, work_dir)
    if (
        row_has_preappended_hard_ad_source(row, job_id=job_id, work_dir=work_dir)
        and preappended_source.exists()
        and preappended_source.stat().st_size > 1024
    ):
        update_job(job_id, {"original_path": str(preappended_source)})
        return preappended_source

    cached_original = Path(row["original_path"]) if row["original_path"] and Path(row["original_path"]).exists() else None
    if cached_original is None:
        cached_original = latest_matching_file(work_dir, "_original.mp4")
    if cached_original is not None:
        return prepare_remix_source_video(job_id, row, cached_original, work_dir)

    if row["source_type"] == "upload":
        upload_path = resolve_upload_path(row["source_ref"])
        if upload_path is None:
            raise RuntimeError("Uploaded source file is missing.")
        return prepare_remix_source_video(job_id, row, upload_path, work_dir)

    reel_url = str(row["source_ref"] or "").strip()
    if not reel_url:
        raise RuntimeError("Source reel URL is missing.")

    download_dir = work_dir / "source_download"
    download_dir.mkdir(parents=True, exist_ok=True)
    update_job(job_id, {"phase": "Source Download", "progress": 4})
    download_path: Path | None = None
    last_error = ""
    for attempt in range(3):
        if attempt:
            time.sleep(2.0 * attempt)
        try:
            stdout = run_process(
                [
                    sys.executable,
                    str(DOWNLOAD_INSTAGRAM_REEL),
                    "--url",
                    reel_url,
                    "--output-dir",
                    str(download_dir),
                ],
                on_heartbeat=on_heartbeat,
                heartbeat_sec=4.0,
            )
        except RuntimeError as exc:
            if "Stopped by user" in str(exc):
                raise
            last_error = str(exc)
            continue
        candidate = Path(stdout.strip()) if stdout.strip() else latest_matching_file(download_dir, "_original.mp4")
        if candidate is None or not candidate.exists():
            last_error = "Downloader did not produce an output file."
            continue
        try:
            duration = ffprobe_duration(str(candidate))
        except Exception as exc:
            duration = 0.0
            last_error = f"ffprobe could not read the downloaded file: {exc}"
        if duration > 0:
            download_path = candidate
            break
        last_error = last_error or "Downloaded file has no decodable duration."
        try:
            candidate.unlink(missing_ok=True)
        except OSError:
            pass
    if download_path is None:
        stderr_tail = last_error.strip()[-600:]
        raise RuntimeError(
            f"Failed to download Instagram reel source video ({reel_url}). "
            f"Downloader error tail: {stderr_tail or 'no output'}"
        )
    return prepare_remix_source_video(job_id, row, download_path, work_dir)


def _plan_keep_rows(plan: dict) -> list[dict[str, object]]:
    """Normalize both plan schemas to rows {start, end, regions, ref}.

    The case-video sidecar plan (what compose consumes) is {"frames": [
    {time_sec, action, regions_norm, ...}]} sampled ~1/sec; the full-video
    plan is {"segments": [{start, end, action, regions_keyframes, ...}]}.
    `ref` points at the original mutable dict so repairs can write back.
    """
    rows: list[dict[str, object]] = []
    frames = plan.get("frames")
    if isinstance(frames, list) and frames:
        ordered = sorted(
            (f for f in frames if isinstance(f, dict)),
            key=lambda f: float(f.get("time_sec") or 0.0),
        )
        for i, frame in enumerate(ordered):
            start = float(frame.get("time_sec") or 0.0)
            end = float(ordered[i + 1].get("time_sec")) if i + 1 < len(ordered) else start + 1.0
            if "keep" not in str(frame.get("action") or ""):
                continue
            rows.append({
                "start": start,
                "end": end,
                "regions": [r for r in (frame.get("regions_norm") or []) if isinstance(r, dict)],
                "ref": frame,
            })
        return rows
    for segment in plan.get("segments") or []:
        if not isinstance(segment, dict) or "keep" not in str(segment.get("action") or ""):
            continue
        keyframes = segment.get("regions_keyframes") or []
        regions = (keyframes[0].get("regions_norm") if keyframes and isinstance(keyframes[0], dict) else None) or segment.get("regions_norm") or []
        try:
            rows.append({
                "start": float(segment.get("start") or 0.0),
                "end": float(segment.get("end") or 0.0),
                "regions": [r for r in regions if isinstance(r, dict)],
                "ref": segment,
            })
        except (TypeError, ValueError):
            continue
    return rows


def residue_candidate_regions(regions: list[dict[str, object]]) -> list[dict[str, object]]:
    return [
        region
        for region in regions
        if str(region.get("presentation") or "").strip().lower() != "source_card"
    ]


def detect_background_residue_in_composite(
    case_plan: Path,
    original_video: Path,
) -> tuple[bool, str, dict[str, object]]:
    """Flag kept plan rects that look like the source's own gameplay
    background (the misclassification that ships a floating parkour panel).

    Signal per sampled keep rect: (a) temporal motion inside the rect is
    comparable to the motion of the region OUTSIDE all keep rects (gameplay
    background moves constantly; UI/case panels are mostly static), and
    (b) the rect's hue/sat histogram correlates with the outside region
    (parkour footage looks like parkour footage; screenshots/memes do not).
    Both must hold on a large rect for it to count as residue.
    """
    try:
        plan = json.loads(case_plan.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return True, f"residue check skipped: unreadable plan ({exc})", {}
    keep_rows = _plan_keep_rows(plan)
    if not keep_rows:
        return True, "residue check: no keep segments", {"samples": []}
    cap = cv2.VideoCapture(str(original_video))
    if not cap.isOpened():
        return True, "residue check skipped: source unreadable", {}
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    frame_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    frame_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    if frame_w <= 0 or frame_h <= 0:
        cap.release()
        return True, "residue check skipped: no frame size", {}

    def rect_px(region: dict) -> tuple[int, int, int, int] | None:
        try:
            x = int(float(region["x"]) * frame_w)
            y = int(float(region["y"]) * frame_h)
            w = int(float(region["w"]) * frame_w)
            h = int(float(region["h"]) * frame_h)
        except (KeyError, TypeError, ValueError):
            return None
        x = max(0, min(frame_w - 2, x)); y = max(0, min(frame_h - 2, y))
        w = max(1, min(frame_w - x, w)); h = max(1, min(frame_h - y, h))
        return x, y, w, h

    def read_gray_at(t_sec: float):
        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, int(t_sec * fps)))
        ok, frame = cap.read()
        return (cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), frame) if ok else (None, None)

    import numpy as _np

    def measure_at(
        t_sec: float,
        all_regions: list,
        residue_candidates: list,
    ) -> list[dict[str, object]]:
        gray_a, color_a = read_gray_at(t_sec)
        gray_b, _ = read_gray_at(t_sec + 0.33)
        if gray_a is None or gray_b is None:
            return []
        keep_mask = _np.zeros(gray_a.shape, dtype=bool)
        for region in all_regions:
            box = rect_px(region) if isinstance(region, dict) else None
            if box is None:
                continue
            x, y, w, h = box
            keep_mask[y:y + h, x:x + w] = True
        boxes: list[tuple[tuple[int, int, int, int], dict[str, object]]] = []
        for region in residue_candidates:
            box = rect_px(region) if isinstance(region, dict) else None
            if box is None:
                continue
            boxes.append((box, region))
        if not boxes or keep_mask.all():
            return []
        diff = cv2.absdiff(gray_a, gray_b).astype("float32")
        motion_out = float(diff[~keep_mask].mean())
        hsv = cv2.cvtColor(color_a, cv2.COLOR_BGR2HSV)
        outside_mask = (~keep_mask).astype("uint8")
        hist_out = cv2.calcHist([hsv], [0, 1], outside_mask, [24, 16], [0, 180, 0, 256])
        cv2.normalize(hist_out, hist_out)
        def boundary_continuity(x: int, y: int, w: int, h: int) -> float | None:
            """Fraction of the rect perimeter whose inside band matches the
            outside band — un-removed background is continuous across the
            rect edge, a real panel has a content discontinuity there."""
            band, gap, tol = 5, 2, 14.0
            gray = gray_a.astype("float32")
            pieces = []
            if y - gap - band >= 0:
                pieces.append(_np.abs(gray[y + gap:y + gap + band, x:x + w].mean(axis=0) - gray[y - gap - band:y - gap, x:x + w].mean(axis=0)) < tol)
            if y + h + gap + band < frame_h:
                pieces.append(_np.abs(gray[y + h - gap - band:y + h - gap, x:x + w].mean(axis=0) - gray[y + h + gap:y + h + gap + band, x:x + w].mean(axis=0)) < tol)
            if x - gap - band >= 0:
                pieces.append(_np.abs(gray[y:y + h, x + gap:x + gap + band].mean(axis=1) - gray[y:y + h, x - gap - band:x - gap].mean(axis=1)) < tol)
            if x + w + gap + band < frame_w:
                pieces.append(_np.abs(gray[y:y + h, x + w - gap - band:x + w - gap].mean(axis=1) - gray[y:y + h, x + w + gap:x + w + gap + band].mean(axis=1)) < tol)
            if not pieces:
                return None
            return float(_np.concatenate(pieces).mean())

        readings = []
        for (x, y, w, h), region in boxes:
            area_ratio = (w * h) / float(frame_w * frame_h)
            if area_ratio < 0.05:
                continue
            motion_in = float(diff[y:y + h, x:x + w].mean())
            hist_in = cv2.calcHist([hsv[y:y + h, x:x + w]], [0, 1], None, [24, 16], [0, 180, 0, 256])
            cv2.normalize(hist_in, hist_in)
            hist_corr = float(cv2.compareHist(hist_in, hist_out, cv2.HISTCMP_CORREL))
            continuity = boundary_continuity(x, y, w, h)
            background_like = (
                motion_in >= max(3.0, 0.4 * motion_out) and
                motion_out >= 2.0 and
                hist_corr >= 0.5
            )
            readings.append({
                "region": dict(region),
                "area_ratio": area_ratio,
                "motion_in": motion_in,
                "motion_out": motion_out,
                "hist_corr": hist_corr,
                "continuity": continuity,
                "background_like": background_like,
                # Repair-grade: three independent signals agree. Calibrated on
                # three real jobs — confirmed residue reads continuity .77-.98
                # with hist .58-.86; the trickiest legitimate panel (a dark
                # table wider than its rect) read continuity .88 but hist .51.
                "repair_grade": bool(
                    background_like and hist_corr >= 0.6 and (continuity or 0.0) >= 0.6
                ),
            })
        return readings

    samples: list[dict[str, object]] = []
    step = max(1, len(keep_rows) // 60)
    for row in keep_rows[::step][:60]:
        regions = row["regions"]
        residue_candidates = residue_candidate_regions(regions)
        if not residue_candidates:
            continue
        start = float(row["start"]); end = max(float(row["end"]), start + 0.2)
        t_mid = start + 0.5 * (end - start)
        for reading in measure_at(t_mid, regions, residue_candidates):
            samples.append({
                "time_sec": round(t_mid, 2),
                "row_start": round(start, 2),
                "row_end": round(end, 2),
                "region": dict(reading["region"]),
                "area_ratio": round(float(reading["area_ratio"]), 3),
                "motion_in": round(float(reading["motion_in"]), 2),
                "motion_out": round(float(reading["motion_out"]), 2),
                "hist_corr": round(float(reading["hist_corr"]), 3),
                "continuity": round(float(reading["continuity"]), 3) if reading["continuity"] is not None else None,
                "background_like": bool(reading["background_like"]),
                "repair_grade": bool(reading["repair_grade"]),
            })
    cap.release()
    flagged = [item for item in samples if item["background_like"]]
    repairable = [item for item in samples if item["repair_grade"]]
    payload = {
        "samples": samples,
        "flagged": len(flagged),
        "repair_grade": len(repairable),
        "sampled": len(samples),
        "repair_spans": [[float(item["row_start"]), float(item["row_end"])] for item in repairable],
    }
    # Ambiguous matches remain advisory. The narrower repair-grade subset is
    # enforced after the final composite so known source-background residue
    # cannot be delivered.
    if flagged:
        times = ", ".join(str(item["time_sec"]) for item in flagged[:8])
        return True, (
            f"residue warning: {len(flagged)}/{len(samples)} kept rects look like source "
            f"gameplay background (t={times}s; {len(repairable)} repair-grade)"
        ), payload
    return True, f"residue check ok (0/{len(samples)} flagged)", payload


def apply_final_composite_residue_gate(
    compose_ok: bool,
    compose_note: str,
    residue_note: str,
    residue_payload: dict[str, object],
) -> tuple[bool, str]:
    repair_grade = int(residue_payload.get("repair_grade") or 0)
    sampled = int(residue_payload.get("sampled") or 0)
    residue_ratio = repair_grade / sampled if sampled > 0 else 1.0
    minor_background_only_residue = (
        0 < repair_grade <= 4 and sampled > 0 and residue_ratio <= 0.08
    )
    notes = [str(compose_note or "").strip()]
    if repair_grade > 0 and not minor_background_only_residue:
        compose_ok = False
        notes.append(
            f"final composite gate: {repair_grade} repair-grade "
            "source-background residue sample(s) remain"
        )
    elif minor_background_only_residue:
        notes.append(
            f"minor background-only residue accepted: {repair_grade}/{sampled} samples"
        )
    if "warning" in str(residue_note or "").lower():
        notes.append(str(residue_note).strip())
    return compose_ok, " | ".join(note for note in notes if note)


def apply_final_background_residue_repairs_to_plan(
    case_plan: Path,
    residue_payload: dict[str, object],
    *,
    hard_ad_start_sec: float | None = None,
) -> dict[str, int]:
    """Remove the connected rect tracks proven to be source background.

    The final composite gate samples only a bounded subset of plan rows. A
    repair must therefore remove the whole contiguous track containing the
    sampled rect, not just the sampled frame; otherwise the next render still
    flashes the same dirty crop between samples. Sibling regions remain intact.

    Hard-ad rows are deliberately not auto-repaired here. The hard-ad contract
    requires its B-roll to survive remixing, so residue there remains a loud
    failure for a dedicated ad repair instead of silently deleting ad content.
    """
    try:
        plan = json.loads(case_plan.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"tracks": 0, "rows": 0, "regions": 0}
    frames = plan.get("frames")
    if not isinstance(frames, list) or not frames:
        return {"tracks": 0, "rows": 0, "regions": 0}

    ordered = sorted(
        (frame for frame in frames if isinstance(frame, dict)),
        key=lambda frame: float(frame.get("time_sec") or 0.0),
    )

    def bbox(region: dict[str, object]) -> tuple[float, float, float, float] | None:
        try:
            if str(region.get("shape") or "rect").lower() == "circle":
                cx = float(region["cx"]); cy = float(region["cy"])
                radius = max(0.0, float(region["r"]))
                return cx - radius, cy - radius, cx + radius, cy + radius
            x = float(region.get("x", 0.0)); y = float(region.get("y", 0.0))
            width = float(region.get("w", 0.0)); height = float(region.get("h", 0.0))
            return x, y, x + width, y + height
        except (KeyError, TypeError, ValueError):
            return None

    def matching_region_index(frame: dict[str, object], target: tuple[float, float, float, float]) -> int | None:
        regions = frame.get("regions_norm")
        if not isinstance(regions, list):
            return None
        best_index: int | None = None
        best_iou = 0.0
        for index, region in enumerate(regions):
            if not isinstance(region, dict):
                continue
            candidate = bbox(region)
            if candidate is None:
                continue
            score = _rect_iou(candidate, target)
            if score > best_iou:
                best_iou = score
                best_index = index
        return best_index if best_iou >= 0.70 else None

    repair_samples = [
        sample
        for sample in list(residue_payload.get("samples") or [])
        if isinstance(sample, dict) and bool(sample.get("repair_grade"))
    ]
    repaired_tracks = 0
    repaired_rows: set[int] = set()
    repaired_regions = 0
    max_frame_gap_sec = 0.12

    for sample in repair_samples:
        try:
            sample_time = float(sample.get("time_sec"))
        except (TypeError, ValueError):
            continue
        if hard_ad_start_sec is not None and sample_time >= float(hard_ad_start_sec) - 0.05:
            continue
        region = sample.get("region")
        target = bbox(region) if isinstance(region, dict) else None
        if target is None:
            continue
        anchor = min(
            range(len(ordered)),
            key=lambda index: abs(float(ordered[index].get("time_sec") or 0.0) - sample_time),
        )
        anchor_match = matching_region_index(ordered[anchor], target)
        if anchor_match is None:
            # A prior sample may already have removed this same track.
            continue

        track_matches = {anchor: anchor_match}
        for direction in (-1, 1):
            index = anchor
            rolling_target = target
            while True:
                next_index = index + direction
                if next_index < 0 or next_index >= len(ordered):
                    break
                current_time = float(ordered[index].get("time_sec") or 0.0)
                next_time = float(ordered[next_index].get("time_sec") or 0.0)
                if abs(next_time - current_time) > max_frame_gap_sec:
                    break
                if hard_ad_start_sec is not None and next_time >= float(hard_ad_start_sec) - 0.05:
                    break
                match_index = matching_region_index(ordered[next_index], rolling_target)
                if match_index is None:
                    break
                track_matches[next_index] = match_index
                next_regions = ordered[next_index].get("regions_norm") or []
                next_region = next_regions[match_index]
                next_bbox = bbox(next_region) if isinstance(next_region, dict) else None
                if next_bbox is not None:
                    rolling_target = next_bbox
                index = next_index

        removed_this_track = 0
        for row_index, match_index in sorted(track_matches.items()):
            frame = ordered[row_index]
            regions = list(frame.get("regions_norm") or [])
            regions.pop(match_index)
            frame["regions_norm"] = regions
            if not regions:
                frame["action"] = "full_green"
                frame["bbox_norm"] = None
                _block_source_geometry_reseed(frame, "background residue QA")
            repaired_rows.add(row_index)
            repaired_regions += 1
            removed_this_track += 1
        if removed_this_track:
            repaired_tracks += 1

    if repaired_regions:
        plan["final_background_residue_repair"] = {
            "tracks": repaired_tracks,
            "rows": len(repaired_rows),
            "regions": repaired_regions,
        }
        case_plan.write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "tracks": repaired_tracks,
        "rows": len(repaired_rows),
        "regions": repaired_regions,
    }


def apply_green_qa_rect_removals_to_plan(case_plan: Path, removals: list[dict[str, Any]]) -> int:
    """Surgically remove flagged keep regions from the compose plan.

    Two green-QA classes need RECT-level (not span-level) enforcement because
    a legitimate panel usually shares their time window:
    - caption keeps: {"rect": {...}} — remove regions matching the rect
      (IoU >= 0.4) in rows inside the window; other regions survive.
    - giant-motion keeps: {"rect": None} — remove ALL regions in the window
      (the fullscreen gameplay rect IS the row's content).
    A row left with no regions becomes full_green.
    """
    if not removals:
        return 0
    try:
        plan = json.loads(case_plan.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return 0
    rows = plan.get("frames") or []

    def _bbox(region: dict[str, Any]) -> tuple[float, float, float, float] | None:
        try:
            if str(region.get("shape") or "rect").lower() == "circle" and {"cx", "cy", "r"} <= set(region):
                cx, cy, r = float(region["cx"]), float(region["cy"]), max(0.0, float(region["r"]))
                return (cx - r, cy - r, r * 2.0, r * 2.0)
            return (
                float(region.get("x", 0)), float(region.get("y", 0)),
                float(region.get("w", 0)), float(region.get("h", 0)),
            )
        except (TypeError, ValueError):
            return None

    def _iou(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
        ix = max(0.0, min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0]))
        iy = max(0.0, min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1]))
        inter = ix * iy
        union = a[2] * a[3] + b[2] * b[3] - inter
        return inter / union if union > 0 else 0.0

    changed = 0
    for row in rows:
        if str(row.get("action") or "") != "keep_regions":
            continue
        try:
            t = float(row.get("time_sec", row.get("start_sec", 0.0)))
        except (TypeError, ValueError):
            continue
        regions = row.get("regions_norm") or []
        if not regions:
            continue
        surviving = regions
        for removal in removals:
            if not (float(removal["start"]) - 0.25 <= t <= float(removal["end"]) + 0.25):
                continue
            target = removal.get("rect")
            if target is None:
                surviving = []
                break
            target_rect = (
                float(target["x"]), float(target["y"]),
                float(target["w"]), float(target["h"]),
            )
            surviving = [
                region for region in surviving
                if (_bbox(region) is None or _iou(_bbox(region), target_rect) < 0.4)
            ]
        if len(surviving) != len(regions):
            changed += 1
            row["regions_norm"] = surviving
            if not surviving:
                row["action"] = "full_green"
                row["bbox_norm"] = None
                _block_source_geometry_reseed(row, "green contamination QA")
    if changed:
        case_plan.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
    return changed


def apply_dense_audit_repairs_to_plan(
    case_plan: Path,
    run_dir: Path,
    extra_spans: list[tuple[float, float]] | None = None,
    *,
    include_dense_summary: bool = True,
) -> int:
    """Apply the dense-keep audit's verdicts to the plan the composite consumes.

    Three repair classes, all deterministic and audit-driven:
    - background_leak (no material): overlapping keep time becomes full_green.
      Rows are CLIPPED, not killed: a row is only fully removed when repair
      spans cover >=60% of it; otherwise it is split at span boundaries
      (whole-row removal was measured to delete 30-50% extra keep time and
      8/39 rows that other verdicts said contained real material).
    - material guard: rows overlapping any material_present=True verdict are
      never full_greened.
    - overtrimmed (material cropped too small): the row rect expands to the
      union with the audit's suggested rect — expansion-only, so this can
      never introduce a new crop.
    """
    # The precise orchestrator already folds dense V5 evidence into any later
    # selected V6/V7 plan.  Replaying that older summary after selection can
    # resurrect a panel that the final post-render review deliberately removed
    # (for example an overtrimmed suggestion at a later full_green boundary).
    # Callers working from the selected plan can therefore apply only their
    # newly measured residue/green-QA spans.
    summaries = (
        sorted(run_dir.glob("dense_keep_v5/*_dense_keep_issues_summary.json"))
        if include_dense_summary
        else []
    )
    issues: list = []
    if summaries:
        try:
            issues = json.loads(summaries[-1].read_text(encoding="utf-8")).get("issues") or []
        except (OSError, json.JSONDecodeError):
            issues = []

    def issue_span(issue: dict) -> tuple[float, float] | None:
        try:
            return (float(issue["start"]), float(issue["end"]))
        except (KeyError, TypeError, ValueError):
            return None

    leak_spans: list[tuple[float, float]] = [
        (float(span[0]), float(span[1])) for span in (extra_spans or [])
    ]
    material_spans: list[tuple[float, float]] = []
    expand_repairs: list[tuple[float, float, dict]] = []
    for issue in issues:
        if not isinstance(issue, dict) or issue.get("safe_to_apply") is not True:
            continue
        span = issue_span(issue)
        if span is None:
            continue
        issue_type = str(issue.get("type"))
        has_material = issue.get("material_present") is True
        if has_material:
            material_spans.append(span)
        suggested = issue.get("suggested_regions_keyframes") or []
        suggested_rect = None
        if isinstance(suggested, list) and suggested and isinstance(suggested[0], dict):
            regions = suggested[0].get("regions_norm") or []
            if regions and isinstance(regions[0], dict):
                suggested_rect = regions[0]
        if issue_type == "overtrimmed" and suggested_rect:
            expand_repairs.append((span[0], span[1], suggested_rect))
        elif issue_type == "background_leak":
            if has_material:
                if str(issue.get("suggested_action")) == "adjust_regions" and suggested_rect:
                    expand_repairs.append((span[0], span[1], suggested_rect))
            elif (
                str(issue.get("severity")) in {"high", "critical"}
                and str(issue.get("suggested_action") or "full_green") == "full_green"
            ):
                leak_spans.append(span)

    if not leak_spans and not expand_repairs:
        return 0
    try:
        plan = json.loads(case_plan.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return 0

    def overlaps(a_start: float, a_end: float, b_start: float, b_end: float) -> bool:
        return a_start < b_end and a_end > b_start

    def union_rect(rect: dict, other: dict) -> dict:
        try:
            x0 = min(float(rect["x"]), float(other["x"]))
            y0 = min(float(rect["y"]), float(other["y"]))
            x1 = max(float(rect["x"]) + float(rect["w"]), float(other["x"]) + float(other["w"]))
            y1 = max(float(rect["y"]) + float(rect["h"]), float(other["y"]) + float(other["h"]))
        except (KeyError, TypeError, ValueError):
            return rect
        return {**rect, "x": round(x0, 4), "y": round(y0, 4), "w": round(x1 - x0, 4), "h": round(y1 - y0, 4)}

    def rect_iou(a: dict, b: dict) -> float:
        try:
            ax0, ay0 = float(a["x"]), float(a["y"])
            ax1, ay1 = ax0 + float(a["w"]), ay0 + float(a["h"])
            bx0, by0 = float(b["x"]), float(b["y"])
            bx1, by1 = bx0 + float(b["w"]), by0 + float(b["h"])
        except (KeyError, TypeError, ValueError):
            return 0.0
        ix = max(0.0, min(ax1, bx1) - max(ax0, bx0))
        iy = max(0.0, min(ay1, by1) - max(ay0, by0))
        inter = ix * iy
        union = (ax1 - ax0) * (ay1 - ay0) + (bx1 - bx0) * (by1 - by0) - inter
        return inter / union if union > 0 else 0.0

    def expansion_allowed(current: dict, suggested: dict) -> bool:
        """A suggested rect refines THE SAME panel only when it mostly
        overlaps the current rect and moves each edge modestly. Audit spans
        overlap adjacent rows in time, so a wide video-panel suggestion was
        smearing onto a neighboring tight logo-card row — union of two
        different panels exploded the card to near-full width (shipped)."""
        if rect_iou(current, suggested) < 0.5:
            return False
        try:
            cx0, cy0 = float(current["x"]), float(current["y"])
            cx1, cy1 = cx0 + float(current["w"]), cy0 + float(current["h"])
            sx0, sy0 = float(suggested["x"]), float(suggested["y"])
            sx1, sy1 = sx0 + float(suggested["w"]), sy0 + float(suggested["h"])
        except (KeyError, TypeError, ValueError):
            return False
        max_edge_growth = max(cx0 - sx0, cy0 - sy0, sx1 - cx1, sy1 - cy1)
        return max_edge_growth <= 0.10

    def apply_expansions(row_start: float, row_end: float, frame: dict) -> bool:
        expanded = False
        for span_start, span_end, rect in expand_repairs:
            if not overlaps(row_start, row_end, span_start, span_end):
                continue
            current = None
            regions = frame.get("regions_norm")
            if isinstance(regions, list) and regions and isinstance(regions[0], dict):
                current = regions[0]
            elif isinstance(frame.get("bbox_norm"), dict):
                current = frame["bbox_norm"]
            if current is None or not expansion_allowed(current, rect):
                continue
            regions = frame.get("regions_norm")
            if isinstance(regions, list) and regions and isinstance(regions[0], dict):
                regions[0] = union_rect(regions[0], rect)
                expanded = True
            bbox = frame.get("bbox_norm")
            if isinstance(bbox, dict):
                frame["bbox_norm"] = union_rect(bbox, rect)
                expanded = True
            keyframes = frame.get("regions_keyframes")
            if isinstance(keyframes, list):
                for keyframe in keyframes:
                    kf_regions = keyframe.get("regions_norm") if isinstance(keyframe, dict) else None
                    if isinstance(kf_regions, list) and kf_regions and isinstance(kf_regions[0], dict):
                        kf_regions[0] = union_rect(kf_regions[0], rect)
                        expanded = True
        if expanded:
            note_key = "notes" if "notes" in frame else "reason"
            frame[note_key] = f"{str(frame.get(note_key) or '')} | dense audit overtrimmed repair".strip(" |")
        return expanded

    def full_green_copy(frame: dict, t: float) -> dict:
        cleaned = {k: v for k, v in frame.items() if k not in ("regions_keyframes", "regions_norm", "bbox_norm")}
        cleaned["time_sec"] = round(t, 4)
        cleaned["action"] = "full_green"
        _block_source_geometry_reseed(cleaned, "dense background-leak QA")
        note_key = "notes" if "notes" in frame else "reason"
        cleaned[note_key] = f"dense audit background_leak repair (was: {str(frame.get(note_key) or '')[:120]})"
        return cleaned

    changed = 0
    frames = plan.get("frames")
    if isinstance(frames, list) and frames:
        ordered = sorted(
            (frame for frame in frames if isinstance(frame, dict)),
            key=lambda frame: float(frame.get("time_sec") or 0.0),
        )
        rebuilt: list[dict] = []
        for index, frame in enumerate(ordered):
            row_start = float(frame.get("time_sec") or 0.0)
            row_end = (
                float(ordered[index + 1].get("time_sec"))
                if index + 1 < len(ordered)
                else row_start + 1.0
            )
            if row_end <= row_start:
                row_end = row_start + 0.01
            if "keep" not in str(frame.get("action") or ""):
                rebuilt.append(frame)
                continue
            row_leaks = sorted(
                (max(row_start, s), min(row_end, e))
                for s, e in leak_spans
                if overlaps(row_start, row_end, s, e)
            )
            protected = any(overlaps(row_start, row_end, s, e) for s, e in material_spans)
            if apply_expansions(row_start, row_end, frame):
                changed += 1
            if not row_leaks or protected:
                rebuilt.append(frame)
                continue
            covered = sum(e - s for s, e in row_leaks) / (row_end - row_start)
            if covered >= 0.6:
                rebuilt.append(full_green_copy(frame, row_start))
                changed += 1
                continue
            # Split: keep material outside the flagged sub-spans, green inside.
            cursor = row_start
            for leak_start, leak_end in row_leaks:
                if leak_start > cursor + 0.01:
                    keep_part = json.loads(json.dumps(frame))
                    keep_part["time_sec"] = round(cursor, 4)
                    rebuilt.append(keep_part)
                rebuilt.append(full_green_copy(frame, max(leak_start, cursor)))
                cursor = leak_end
            if cursor < row_end - 0.01:
                tail = json.loads(json.dumps(frame))
                tail["time_sec"] = round(cursor, 4)
                rebuilt.append(tail)
            changed += 1
        plan["frames"] = rebuilt
    else:
        for row in _plan_keep_rows(plan):
            seg_start = float(row["start"])
            seg_end = float(row["end"])
            ref = row["ref"]
            if apply_expansions(seg_start, seg_end, ref):
                changed += 1
            if any(overlaps(seg_start, seg_end, s, e) for s, e in material_spans):
                continue
            row_leaks = [(s, e) for s, e in leak_spans if overlaps(seg_start, seg_end, s, e)]
            if not row_leaks:
                continue
            covered = sum(min(seg_end, e) - max(seg_start, s) for s, e in row_leaks) / max(0.01, seg_end - seg_start)
            if covered >= 0.6:
                ref["action"] = "full_green"
                ref.pop("regions_keyframes", None)
                ref.pop("regions_norm", None)
                ref.pop("bbox_norm", None)
                _block_source_geometry_reseed(ref, "dense background-leak QA")
                note_key = "notes" if "notes" in ref else "reason"
                ref[note_key] = f"dense audit background_leak repair (was: {str(ref.get(note_key) or '')[:120]})"
                changed += 1
    if changed:
        backup = case_plan.with_suffix(".pre_audit_repair.json")
        if not backup.exists():
            backup.write_text(case_plan.read_text(encoding="utf-8"), encoding="utf-8")
        plan["dense_audit_repaired_segments"] = changed
        case_plan.write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")
    return changed


def _plan_frame_size(plan: dict[str, Any]) -> tuple[float, float]:
    frame_size = plan.get("frame_size")
    if isinstance(frame_size, list) and len(frame_size) >= 2:
        try:
            return float(frame_size[0]), float(frame_size[1])
        except (TypeError, ValueError):
            pass
    width = plan.get("width") or plan.get("frame_width")
    height = plan.get("height") or plan.get("frame_height")
    try:
        if width and height:
            return float(width), float(height)
    except (TypeError, ValueError):
        pass
    return 1080.0, 1920.0


def _suppression_sidecar_path(work_dir: Path) -> Path:
    return work_dir / "subtitle_suppression_windows.json"


def _rect_of(region: dict[str, Any]) -> tuple[float, float, float, float] | None:
    if not isinstance(region, dict):
        return None
    shape = str(region.get("shape") or "rect").lower()
    try:
        if shape == "circle" and all(k in region for k in ("cx", "cy", "r")):
            cx, cy, r = float(region["cx"]), float(region["cy"]), float(region["r"])
            return (cx - r, cy - r, cx + r, cy + r)
        x, y = float(region.get("x") or 0.0), float(region.get("y") or 0.0)
        w, h = float(region.get("w") or 0.0), float(region.get("h") or 0.0)
        if w <= 0 or h <= 0:
            return None
        return (x, y, x + w, y + h)
    except (TypeError, ValueError):
        return None


def _rect_iou(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def _stabilize_plan_regions(
    case_plan: Path,
    negative_profile_path: Path | None,
    *,
    source_path: Path | None = None,
) -> dict[str, int]:
    """Plan post-pass killing region-level flicker on multi-piece panels.

    1. Vertical merge: keep rects that are x-aligned and vertically bracket a
       small gap intersecting the source caption band are one panel the
       planner split around the caption — union them (面板整取).
    2. Gap fill: a region present at rows t-1 and t+1 (IoU>=0.5) but missing
       at t blinks off for a second — restore the interpolated rect.
    3. Isolated presence: a region present at exactly one row with no match
       in either neighbor blinks ON — drop it.
    """
    stats = {"merged": 0, "filled": 0, "dropped": 0}
    profile = (
        require_negative_profile(
            negative_profile_path,
            source_path=source_path,
            purpose="plan-region stabilization",
        )
        if negative_profile_path is not None
        else None
    )
    try:
        plan = json.loads(case_plan.read_text(encoding="utf-8"))
    except Exception:
        return stats
    frames = [f for f in (plan.get("frames") or []) if isinstance(f, dict)]
    if not frames:
        return stats
    bands: list[tuple[float, float, tuple[float, float, float, float]]] = []
    if profile is not None:
        for track in profile.get("subtitle_tracks") or []:
            if not isinstance(track, dict) or float(track.get("confidence") or 0.0) < 50:
                continue
            band = track.get("band_norm") if isinstance(track.get("band_norm"), dict) else None
            rect = _rect_of({**(band or {}), "shape": "rect"}) if band else None
            if rect is None:
                continue
            try:
                bands.append((float(track.get("start") or 0.0), float(track.get("end") or 0.0), rect))
            except (TypeError, ValueError):
                continue

    def caption_band_at(t: float) -> list[tuple[float, float, float, float]]:
        return [rect for (b_start, b_end, rect) in bands if b_start <= t <= b_end]

    # 1. vertical merge within each keep row
    for frame in frames:
        if not str(frame.get("action") or "").startswith("keep"):
            continue
        t = float(frame.get("time_sec") or 0.0)
        active_bands = caption_band_at(t)
        if not active_bands:
            continue
        regions = list(frame.get("regions_norm") or [])
        rects = [(idx, _rect_of(r)) for idx, r in enumerate(regions)]
        rects = [(idx, r) for idx, r in rects if r is not None and str(regions[idx].get("shape") or "rect") == "rect"]
        merged_into: dict[int, int] = {}
        for i_pos in range(len(rects)):
            for j_pos in range(i_pos + 1, len(rects)):
                i_idx, a = rects[i_pos]
                j_idx, b = rects[j_pos]
                if i_idx in merged_into or j_idx in merged_into:
                    continue
                top, bottom = (a, b) if a[1] <= b[1] else (b, a)
                gap_y0, gap_y1 = top[3], bottom[1]
                if gap_y1 - gap_y0 <= 0 or gap_y1 - gap_y0 > 0.16:
                    continue
                x_overlap = min(a[2], b[2]) - max(a[0], b[0])
                min_w = min(a[2] - a[0], b[2] - b[0])
                if min_w <= 0 or x_overlap / min_w < 0.6:
                    continue
                gap_rect = (max(a[0], b[0]), gap_y0, min(a[2], b[2]), gap_y1)
                if not any(_rect_iou(gap_rect, band) > 0.0 for band in active_bands):
                    continue
                union = (min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]))
                regions[i_idx] = {
                    **regions[i_idx],
                    "shape": "rect",
                    "x": round(union[0], 6),
                    "y": round(union[1], 6),
                    "w": round(union[2] - union[0], 6),
                    "h": round(union[3] - union[1], 6),
                }
                merged_into[j_idx] = i_idx
                rects[i_pos] = (i_idx, union)
                stats["merged"] += 1
        if merged_into:
            frame["regions_norm"] = [r for idx, r in enumerate(regions) if idx not in merged_into]
            frame["bbox_norm"] = row_bbox(frame["regions_norm"])
            frame["notes"] = (str(frame.get("notes") or "").strip() + " panel-merge").strip()

    # 2 & 3. region-track temporal smoothing across rows
    keep_rows = [f for f in frames if str(f.get("action") or "").startswith("keep") or str(f.get("action") or "") == "full_green"]
    for pos in range(1, len(keep_rows) - 1):
        prev_f, cur_f, next_f = keep_rows[pos - 1], keep_rows[pos], keep_rows[pos + 1]
        prev_rects = [r for r in (_rect_of(x) for x in (prev_f.get("regions_norm") or [])) if r]
        next_rects = [r for r in (_rect_of(x) for x in (next_f.get("regions_norm") or [])) if r]
        cur_regions = list(cur_f.get("regions_norm") or [])
        cur_rects = [r for r in (_rect_of(x) for x in cur_regions) if r]
        # gap fill: neighbor pair matches each other but nothing matches at cur.
        # Never turn an explicit full_green decision back into source material.
        # A final reviewer may have intentionally greened exactly that interval;
        # preserving a brief omission is safer than reintroducing gameplay,
        # captions, or a source character between two similar panels.
        row_filled = 0
        if str(cur_f.get("action") or "") != "full_green":
            for a in prev_rects:
                match_next = next((b for b in next_rects if _rect_iou(a, b) >= 0.5), None)
                if match_next is None:
                    continue
                if any(_rect_iou(a, c) >= 0.3 for c in cur_rects):
                    continue
                mid = tuple((a[k] + match_next[k]) / 2.0 for k in range(4))
                cur_regions.append({
                    "shape": "rect",
                    "x": round(mid[0], 6),
                    "y": round(mid[1], 6),
                    "w": round(mid[2] - mid[0], 6),
                    "h": round(mid[3] - mid[1], 6),
                })
                cur_rects.append(mid)  # type: ignore[arg-type]
                row_filled += 1
                stats["filled"] += 1
        if row_filled and cur_regions and not str(cur_f.get("action") or "").startswith("keep"):
            cur_f["action"] = "keep_regions"
        # isolated presence: at cur but unmatched in BOTH neighbors
        surviving = []
        for region, rect in zip(cur_regions, (_rect_of(x) for x in cur_regions)):
            if rect is None:
                surviving.append(region)
                continue
            in_prev = any(_rect_iou(rect, a) >= 0.3 for a in prev_rects)
            in_next = any(_rect_iou(rect, b) >= 0.3 for b in next_rects)
            if not in_prev and not in_next and "panel-merge" not in str(cur_f.get("notes") or ""):
                stats["dropped"] += 1
                continue
            surviving.append(region)
        cur_regions = surviving
        if cur_regions:
            cur_f["regions_norm"] = cur_regions
            cur_f["bbox_norm"] = row_bbox(cur_regions)
        elif str(cur_f.get("action") or "").startswith("keep"):
            cur_f["action"] = "full_green"
            cur_f["regions_norm"] = []
            cur_f["bbox_norm"] = None
            _block_source_geometry_reseed(cur_f, "temporal geometry stabilization")

    if any(stats.values()):
        backup = case_plan.with_suffix(".pre_stabilize.json")
        if not backup.exists():
            backup.write_text(case_plan.read_text(encoding="utf-8"), encoding="utf-8")
        case_plan.write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")
    return stats


def _geometric_suppression_spans(
    plan: dict[str, Any],
    negative_profile_path: Path | None,
    *,
    source_path: Path | None = None,
) -> list[dict[str, float]]:
    """Rows where a kept region intersects the source caption band.

    The source caption rides INSIDE kept panels far more often than the
    clamp's residual rows alone — our karaoke must stay silent for every
    such moment or the two caption layers double up."""
    if negative_profile_path is None:
        return []
    profile = require_negative_profile(
        negative_profile_path,
        source_path=source_path,
        purpose="geometric suppression planning",
    )
    bands: list[tuple[float, float, tuple[float, float, float, float]]] = []
    for track in profile.get("subtitle_tracks") or []:
        if not isinstance(track, dict) or float(track.get("confidence") or 0.0) < 50:
            continue
        band = track.get("band_norm") if isinstance(track.get("band_norm"), dict) else None
        rect = _rect_of({**(band or {}), "shape": "rect"}) if band else None
        if rect is None:
            continue
        try:
            bands.append((float(track.get("start") or 0.0), float(track.get("end") or 0.0), rect))
        except (TypeError, ValueError):
            continue
    if not bands:
        return []
    frames = [f for f in (plan.get("frames") or []) if isinstance(f, dict)]
    spans: list[dict[str, float]] = []
    for index, frame in enumerate(frames):
        if not str(frame.get("action") or "").startswith("keep"):
            continue
        t = float(frame.get("time_sec") or 0.0)
        t_end = (
            float(frames[index + 1].get("time_sec") or t + 1.0)
            if index + 1 < len(frames)
            else t + 1.0
        )
        hit = False
        for region in frame.get("regions_norm") or []:
            rect = _rect_of(region)
            if rect is None:
                continue
            for b_start, b_end, band_rect in bands:
                if b_end < t or b_start > t_end:
                    continue
                x_overlap = min(rect[2], band_rect[2]) - max(rect[0], band_rect[0])
                y_overlap = min(rect[3], band_rect[3]) - max(rect[1], band_rect[1])
                if x_overlap > 0.05 and y_overlap > 0.01:
                    hit = True
                    break
            if hit:
                break
        if hit:
            if spans and t - spans[-1]["end"] <= 0.05:
                spans[-1]["end"] = round(t_end, 3)
            else:
                spans.append({"start": round(t, 3), "end": round(t_end, 3)})
    return spans


def _apply_subtitle_passthrough_identity_policy(
    case_plan: Path,
    row,
    work_dir: Path,
    negative_profile_path: Path | None = None,
) -> tuple[int, int]:
    """Eliminate legacy subtitle passthrough windows by omitting their spans."""
    try:
        plan = json.loads(case_plan.read_text(encoding="utf-8"))
    except Exception:
        return (0, 0)
    windows = list(plan.get("subtitle_passthrough_windows") or [])
    sidecar = _suppression_sidecar_path(work_dir)
    if not windows:
        sidecar.unlink(missing_ok=True)
        return (0, 0)
    issues: list[dict[str, Any]] = []
    for win in windows:
        try:
            w_start = float(win.get("start") or 0.0)
            w_end = float(win.get("end") or w_start)
        except (TypeError, ValueError):
            continue
        issues.append(
            {
                "type": "subtitle_leak",
                "severity": "high",
                "start": max(0.0, w_start),
                "end": max(w_start + 0.12, w_end),
                "description": "Legacy subtitle passthrough window removed by zero-tolerance policy.",
                "safe_to_apply": True,
                "suggested_action": "full_green",
            }
        )
    recovered, events = build_safe_fallback_plan(plan, issues)
    recovered.pop("subtitle_passthrough_windows", None)
    recovered["legacy_subtitle_passthrough_removed"] = {
        "window_count": len(windows),
        "omission_count": len(events),
    }
    case_plan.write_text(
        json.dumps(recovered, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    sidecar.unlink(missing_ok=True)
    return (0, len(events))


def apply_final_negative_profile_clamp_to_plan(
    case_plan: Path,
    negative_profile: Path | None,
    *,
    source_path: Path | None = None,
    min_residuals_to_fail: int = 2,
) -> tuple[int, str, dict[str, Any]]:
    if negative_profile is None:
        return 0, "negative-profile final clamp skipped: no profile", {}
    profile = require_negative_profile(
        negative_profile,
        source_path=source_path,
        purpose="final negative-profile clamp",
    )
    try:
        plan = json.loads(case_plan.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return 0, f"negative-profile final clamp skipped: unreadable plan ({exc})", {}
    frame_width, frame_height = _plan_frame_size(plan)
    updated, events, residuals, warnings = clamp_case_plan_with_negative_profile(
        plan,
        profile,
        frame_width=frame_width,
        frame_height=frame_height,
    )
    payload: dict[str, Any] = {
        "events": events,
        "residuals": residuals,
        "warnings": warnings,
        "event_count": len(events),
        "residual_count": len(residuals),
        "warning_count": len(warnings),
    }
    # Un-clampable subtitle residuals are omitted, never passed through. This
    # preserves throughput without authorizing source captions to ship.
    # CHARACTER residuals also never pass through: the affected region is
    # dropped from the plan.
    if residuals:
        char_residuals = [item for item in residuals if item.get("type") == "character"]
        sub_residuals = [item for item in residuals if item.get("type") != "character"]
        dropped = 0
        subtitle_omit_events: list[dict[str, object]] = []
        if char_residuals:
            frames = updated.get("frames")
            if isinstance(frames, list):
                for item in char_residuals:
                    r_start = float(item.get("start") or 0.0)
                    r_end = float(item.get("end") or r_start)
                    region_index = int(item.get("regionIndex") or 0)
                    for frame in frames:
                        if not isinstance(frame, dict):
                            continue
                        t = float(frame.get("time_sec") or 0.0)
                        if not (r_start - 0.01 <= t <= r_end + 0.01):
                            continue
                        regions = list(frame.get("regions_norm") or [])
                        if region_index >= len(regions):
                            continue
                        regions.pop(region_index)
                        dropped += 1
                        if regions:
                            frame["regions_norm"] = regions
                            frame["bbox_norm"] = row_bbox(regions)
                        else:
                            frame["action"] = "full_green"
                            frame["regions_norm"] = []
                            frame["bbox_norm"] = None
                            _block_source_geometry_reseed(
                                frame,
                                "negative-profile character QA",
                            )
        seen_spans: set[tuple[float, float]] = set()
        subtitle_issues: list[dict[str, Any]] = []
        for item in sub_residuals:
            try:
                start = round(max(0.0, float(item.get("start") or 0.0)), 3)
                end = round(max(start + 0.12, float(item.get("end") or start)), 3)
            except (TypeError, ValueError):
                continue
            key = (start, end)
            if key in seen_spans:
                continue
            seen_spans.add(key)
            subtitle_issues.append(
                {
                    "type": "subtitle_leak",
                    "severity": "high",
                    "start": start,
                    "end": end,
                    "description": "Negative-profile subtitle band could not be cropped safely.",
                    "safe_to_apply": True,
                    "suggested_action": "full_green",
                }
            )
        if subtitle_issues:
            updated, subtitle_omit_events = build_safe_fallback_plan(
                updated,
                subtitle_issues,
            )
            updated.pop("subtitle_passthrough_windows", None)
            payload["subtitle_omit_issues"] = subtitle_issues
            payload["subtitle_omit_events"] = subtitle_omit_events
            payload["subtitle_omit_count"] = len(subtitle_omit_events)
        payload["character_regions_dropped"] = dropped
        preview = ", ".join(f"{item.get('type')}@{item.get('start')}-{item.get('end')}" for item in residuals[:5])
        payload["note"] = (
            f"negative-profile clamp: {len(sub_residuals)} subtitle residual(s) -> "
            f"{len(subtitle_omit_events)} omission window(s), "
            f"{len(char_residuals)} character residual(s) -> region drops ({preview})"
        )
    if events or residuals:
        updated["negative_profile_final_clamp"] = {
            "event_count": len(events),
            "warning_count": len(warnings),
            "subtitle_omit_count": int(payload.get("subtitle_omit_count") or 0),
        }
        backup = case_plan.with_suffix(".pre_negative_profile_clamp.json")
        if not backup.exists():
            backup.write_text(case_plan.read_text(encoding="utf-8"), encoding="utf-8")
        case_plan.write_text(json.dumps(updated, ensure_ascii=False, indent=2), encoding="utf-8")
    if residuals or warnings:
        sidecar = case_plan.with_suffix(".negative_profile_final_clamp.json")
        sidecar.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    if residuals:
        return len(events), (
            f"negative-profile final clamp: {len(events)} repair(s), "
            f"{len(residuals)} residual(s) removed from delivery"
        ), payload
    if events:
        return len(events), f"negative-profile final clamp applied {len(events)} region repair(s)", payload
    if warnings:
        return 0, f"negative-profile final clamp had {len(warnings)} profile warning(s), no repairs", payload
    return 0, "negative-profile final clamp ok (no repairs)", payload


def _text_has_creator_identity_leak(value: Any) -> bool:
    return text_has_creator_visual_identity_leak(value)


def final_qa_has_creator_identity_leak(qa_payload: Any) -> bool:
    if not isinstance(qa_payload, dict):
        return False
    if _text_has_creator_identity_leak(qa_payload.get("summary")):
        return True
    issues = qa_payload.get("issues")
    if not isinstance(issues, list):
        return False
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        issue_type = str(issue.get("type") or "").strip().casefold().replace("-", "_").replace(" ", "_")
        description = str(issue.get("description") or "")
        if normalize_creator_visual_issue_type(issue_type) or _text_has_creator_identity_leak(
            f"{issue_type} {description}"
        ):
            return True
    return False


def resolve_extraction_release_decision(
    gate_result: dict[str, Any] | None,
    final_qa_summary: dict[str, Any] | None,
) -> dict[str, Any]:
    """Decide what the worker is allowed to do with an extraction gate result.

    The orchestrator already ran the full escape ladder and stamped its
    verdict. The worker's job here is to honor it, not to re-litigate it — the
    2026-08-01 stall happened because this function's inline predecessor
    recomputed ``blocking_broll_issues`` and raised even when the gate had
    reached the terminal rung.

    The terminal rung's residual findings describe B-roll that is no longer in
    the output, so they must not block. Fatal classes and creator identity are
    never survivable by stripping B-roll and keep their unconditional block.
    """

    gate = dict(gate_result or {})
    summary = dict(final_qa_summary or {})
    blocking_issues = blocking_broll_issues(summary)
    fatal_issues = [
        issue for issue in blocking_issues if issue_is_fatal_broll_failure(issue)
    ]
    # Same unwaivable set the orchestrator's gate uses: the fatal classes plus
    # subtitle_leak/character_leak, which by definition cannot have come from
    # B-roll that is no longer in the plan.
    unwaivable_issues = [
        issue for issue in blocking_issues if issue_survives_terminal_no_broll(issue)
    ]
    creator_identity_blocked = final_qa_has_creator_identity_leak(summary) or bool(
        gate.get("creator_identity_blocked")
    )
    summary_meta = summary.get("meta") if isinstance(summary.get("meta"), dict) else {}
    real_clean_qa = (
        bool(summary.get("pass"))
        and not list(summary.get("issues") or [])
        and not bool(
            summary.get("fallback")
            or summary.get("timeout_fallback")
            or summary.get("fallback_reason")
            or summary.get("template_match_fallback")
            or summary_meta.get("timeout_fallback")
            or summary_meta.get("execution_error")
        )
    )
    # ``fatal_issues`` is a subset of ``unwaivable_issues`` today, but it is
    # named here so that narrowing TERMINAL_UNWAIVABLE_ISSUE_TYPES can never
    # silently drop the fatal veto at this site.
    terminal_no_broll = (
        bool(gate.get("terminal_no_broll_delivery"))
        and real_clean_qa
        and not fatal_issues
        and not unwaivable_issues
        and not creator_identity_blocked
    )
    broll_quality_blocked = (not terminal_no_broll) and bool(
        gate.get("broll_quality_blocked") or blocking_issues
    )
    return {
        "blocking_issues": blocking_issues,
        "fatal_issues": fatal_issues,
        "unwaivable_issues": unwaivable_issues,
        "creator_identity_blocked": creator_identity_blocked,
        "terminal_no_broll": terminal_no_broll,
        "broll_quality_blocked": broll_quality_blocked,
    }


def apply_non_extraction_release_compatibility(
    gate_result: dict[str, Any],
    warning: str,
    *,
    broll_quality_blocked: bool,
    creator_identity_blocked: bool,
    terminal_no_broll: bool = False,
) -> dict[str, Any]:
    """Keep legacy fallback/dense warnings deliverable without weakening B-roll safety."""

    if creator_identity_blocked:
        return dict(gate_result)
    if terminal_no_broll and not broll_quality_blocked:
        # The terminal rung already decided this ships with zero B-roll. Do not
        # relabel it as a forced delivery — that field means "shipped dirty",
        # which is a different and stronger claim than "shipped clean-empty".
        #
        # The ``broll_quality_blocked`` guard makes this branch a pass-through
        # of the caller's own verdict rather than an unconditional ship-it
        # override behind one boolean: resolve_extraction_release_decision
        # already forces broll_quality_blocked False whenever it sets
        # terminal_no_broll, so the two disagreeing means someone new is
        # calling this with a still-blocked gate.
        return {
            **dict(gate_result),
            "release_ready": True,
            "terminal_no_broll_delivery": True,
            "warning": warning,
        }
    if bool(gate_result.get("release_ready")) or broll_quality_blocked:
        return dict(gate_result)
    return {
        **dict(gate_result),
        "release_ready": True,
        "forced_delivery": True,
        "legacy_quality_warning": True,
        "warning": warning,
    }


def _reset_case_plan_from_selected_full_plan(
    selected_plan: Path,
    case_plan: Path,
) -> None:
    """Rebuild the compositor sidecar from the final selected plan.

    ``run_apply_full_video_plan.py`` writes both a full segment plan and a
    frame sidecar.  Later operational recovery used to mutate only the
    sidecar.  On a retry the cached sidecar then survived even when it no
    longer matched the V6/V7 plan that actually passed post-render QA.  Since
    the standalone B-roll ledger consumes the sidecar directly from the raw
    source, that mismatch can turn a reviewed ``full_green`` interval back
    into source gameplay.

    Treat the selected full plan as authoritative on every entry and recreate
    the lightweight frame shape before applying the current run's strictly
    subtractive post-selection clamps.
    """

    from .video_case_loop import normalize_regions

    payload = json.loads(selected_plan.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise RuntimeError("Selected precise plan is not an object.")

    rows_by_time: dict[float, dict[str, Any]] = {}

    def normalized_row(
        *,
        timestamp: float,
        action: str,
        confidence: float,
        regions_value: object,
        notes: str,
        safe_fallback: str,
        source_metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        regions = (
            normalize_regions(regions_value, 720, 1280)
            if action != "full_green"
            else []
        )
        normalized = {
            "time_sec": round(float(timestamp), 3),
            "action": "keep_regions" if regions else "full_green",
            "confidence": float(confidence),
            "regions_norm": regions,
            "bbox_norm": row_bbox(regions) if regions else None,
            "notes": str(notes or ""),
            "safe_fallback": str(safe_fallback or ""),
        }
        # Dense/final QA removals are authoritative negative evidence. The
        # selected full plan is used to rebuild the lightweight compositor
        # sidecar, so dropping these fields here would silently revive a crop
        # that QA already removed when source-admission geometry is replayed.
        if isinstance(source_metadata, dict):
            if source_metadata.get("source_admissibility_seed_blocked") is True:
                normalized["source_admissibility_seed_blocked"] = True
                reason = str(
                    source_metadata.get("source_admissibility_seed_block_reason")
                    or "qa_removed"
                ).strip()
                normalized["source_admissibility_seed_block_reason"] = reason
        return normalized

    frame_rows = [row for row in list(payload.get("frames") or []) if isinstance(row, dict)]
    if frame_rows:
        for row in frame_rows:
            timestamp = round(float(row.get("time_sec") or 0.0), 3)
            action = str(row.get("action") or "full_green")
            regions_value: object = row.get("regions_norm") or []
            if action != "full_green" and not regions_value and isinstance(row.get("bbox_norm"), dict):
                regions_value = [row["bbox_norm"]]
            rows_by_time[timestamp] = normalized_row(
                timestamp=timestamp,
                action=action,
                confidence=float(row.get("confidence") or 0.0),
                regions_value=regions_value,
                notes=str(row.get("notes") or row.get("reason") or ""),
                safe_fallback=str(row.get("safe_fallback") or ""),
                source_metadata=row,
            )
    else:
        segments = sorted(
            (row for row in list(payload.get("segments") or []) if isinstance(row, dict)),
            key=lambda row: (float(row.get("start") or 0.0), float(row.get("end") or 0.0)),
        )
        if not segments:
            raise RuntimeError("Selected precise plan has no frames or segments.")
        for segment in segments:
            start = round(float(segment.get("start") or 0.0), 3)
            end = round(float(segment.get("end") or start), 3)
            action = str(segment.get("action") or "full_green")
            confidence = float(segment.get("confidence") or 0.0)
            reason = str(segment.get("reason") or segment.get("notes") or "")
            safe_fallback = str(segment.get("safe_fallback") or "")
            if action == "full_green":
                rows_by_time[start] = normalized_row(
                    timestamp=start,
                    action="full_green",
                    confidence=confidence,
                    regions_value=[],
                    notes=reason,
                    safe_fallback=safe_fallback,
                    source_metadata=segment,
                )
                rows_by_time[end] = normalized_row(
                    timestamp=end,
                    action="full_green",
                    confidence=confidence,
                    regions_value=[],
                    notes=reason,
                    safe_fallback=safe_fallback,
                    source_metadata=segment,
                )
                continue

            keyframes = [
                row
                for row in list(segment.get("regions_keyframes") or [])
                if isinstance(row, dict)
            ]
            if not keyframes and segment.get("regions_norm"):
                keyframes = [
                    {"t": start, "regions_norm": segment.get("regions_norm")},
                    {"t": end, "regions_norm": segment.get("regions_norm")},
                ]
            for keyframe in keyframes:
                timestamp = round(float(keyframe.get("t") or start), 3)
                rows_by_time[timestamp] = normalized_row(
                    timestamp=timestamp,
                    action=action,
                    confidence=confidence,
                    regions_value=keyframe.get("regions_norm") or [],
                    notes=reason,
                    safe_fallback=safe_fallback,
                    source_metadata=segment,
                )
            rows_by_time.setdefault(
                end,
                normalized_row(
                    timestamp=end,
                    action="full_green",
                    confidence=confidence,
                    regions_value=[],
                    notes=f"segment boundary after {reason}",
                    safe_fallback="",
                    source_metadata=segment,
                ),
            )

    rows = [rows_by_time[key] for key in sorted(rows_by_time)]
    if not rows:
        raise RuntimeError("Selected precise plan produced an empty case sidecar.")
    reset_payload = {
        "frames": rows,
        "selected_full_plan": str(selected_plan.resolve()),
        "selected_full_plan_sha256": _sha256_file(selected_plan),
    }
    staged = case_plan.with_name(f".{case_plan.name}.{uuid.uuid4().hex}.selected.tmp")
    staged.write_text(json.dumps(reset_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    staged.replace(case_plan)


def _source_admissibility_preflight_enabled() -> bool:
    value = str(os.getenv("REMIX_SOURCE_ADMISSIBILITY_PREFLIGHT", "1")).strip().casefold()
    return value not in {"0", "false", "no", "off"}


def _require_current_source_admissibility_report(
    *,
    work_dir: Path,
    source_path: Path,
    hard_ad_start_sec: float | None,
) -> tuple[Path, dict[str, Any]]:
    report_path = work_dir / "source_admissibility" / "source_admissibility.json"
    if not source_path.is_file():
        raise RuntimeError("Source-admission validation cannot find the current source.")
    if not report_path.is_file():
        raise RuntimeError(
            "Source-admission preflight is enabled but its report is missing."
        )
    try:
        before = source_path.stat()
        source_sha = _sha256_file(source_path)
        after = source_path.stat()
        payload = json.loads(report_path.read_text(encoding="utf-8") or "{}")
        final = source_path.stat()
    except (OSError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise RuntimeError(
            "Source-admission report or current source is unreadable."
        ) from exc
    if (
        before.st_size != after.st_size
        or before.st_mtime_ns != after.st_mtime_ns
        or after.st_size != final.st_size
        or after.st_mtime_ns != final.st_mtime_ns
    ):
        raise RuntimeError("Current source changed during source-admission validation.")
    try:
        content_end = float(payload.get("contentEndSec") or 0.0)
        required_clean_sec = float(payload.get("requiredCleanBrollSec") or 0.0)
        binding_matches = bool(
            isinstance(payload, dict)
            and int(payload.get("contractVersion") or 0)
            == REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION
            and payload.get("admissible") is True
            and str(payload.get("sourceSha256") or "") == source_sha
            and int(payload.get("sourceBytes") or -1) == final.st_size
            and math.isfinite(content_end)
            and content_end > 0.5
            and math.isfinite(required_clean_sec)
            and required_clean_sec > 0.0
            and (
                hard_ad_start_sec is None
                or content_end <= float(hard_ad_start_sec) + 0.05
            )
        )
    except (TypeError, ValueError):
        binding_matches = False
    if not binding_matches:
        raise RuntimeError(
            "Source-admission report is stale or not bound to the exact current source."
        )
    raw_segments = payload.get("cleanSegments")
    valid_segments: list[tuple[float, float]] = []
    if isinstance(raw_segments, list):
        for item in raw_segments:
            if not isinstance(item, dict):
                continue
            try:
                start = float(item.get("start"))
                end = float(item.get("end"))
            except (TypeError, ValueError):
                continue
            if (
                math.isfinite(start)
                and math.isfinite(end)
                and 0.0 <= start < end <= content_end + 0.001
            ):
                valid_segments.append((start, min(end, content_end)))
    valid_segments.sort()
    merged_segments: list[tuple[float, float]] = []
    for start, end in valid_segments:
        if merged_segments and start <= merged_segments[-1][1] + 1e-6:
            merged_segments[-1] = (
                merged_segments[-1][0],
                max(merged_segments[-1][1], end),
            )
        else:
            merged_segments.append((start, end))
    clean_duration = sum(end - start for start, end in merged_segments)
    if (
        not isinstance(raw_segments, list)
        or len(valid_segments) != len(raw_segments)
        or clean_duration + 1e-6 < required_clean_sec
        or not source_admissibility_report_is_valid(
            payload,
            content_duration_sec=content_end,
        )
    ):
        raise RuntimeError(
            "Source-admission report is malformed, incomplete, or not admissible."
        )
    return report_path, payload


def constrain_case_plan_to_admitted_source_segments(
    case_plan: Path,
    *,
    work_dir: Path,
    source_path: Path,
    hard_ad_start_sec: float | None,
    inset_admitted_regions: bool = True,
    enforce_required_duration: bool = True,
) -> int:
    """Constrain B-roll to the source preflight's explicit clean intervals.

    Keeps outside admitted intervals become full_green; admitted body crops
    receive a small safety inset.  A clean interval may backfill at most one
    second from its first already-verified crop to close planner boundary drift.
    The pre-appended first-party hard-ad tail is outside this scope and remains
    untouched for the hash-bound hard-ad restoration that follows.
    """

    if not _source_admissibility_preflight_enabled():
        return 0
    if not case_plan.is_file():
        raise RuntimeError("Extraction plan is missing for source-admission constraint.")
    report_path, admission = _require_current_source_admissibility_report(
        work_dir=work_dir,
        source_path=source_path,
        hard_ad_start_sec=hard_ad_start_sec,
    )
    try:
        payload = json.loads(case_plan.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        raise RuntimeError("Extraction plan is unreadable for source-admission constraint.") from None
    segments: list[tuple[float, float]] = []
    for item in list(admission.get("cleanSegments") or []):
        if not isinstance(item, dict):
            continue
        try:
            start = max(0.0, float(item.get("start") or 0.0))
            end = max(start, float(item.get("end") or start))
        except (TypeError, ValueError):
            continue
        if end - start >= 0.25:
            segments.append((start, end))
    admission_geometry: list[dict[str, Any]] = []
    exact_verified_memory = (
        str(admission.get("learningMode") or "") == "exact_source_verified"
    )
    try:
        admission_confidence = int(admission.get("confidence") or 0)
        admission_content_end = float(admission.get("contentEndSec") or 0.0)
    except (TypeError, ValueError):
        admission_confidence = 0
        admission_content_end = 0.0
    admission_has_no_blockers = not list(admission.get("blockingReasons") or [])
    for item in list(admission.get("segmentEvidence") or []):
        if not isinstance(item, dict):
            continue
        try:
            start = max(0.0, float(item.get("start") or 0.0))
            end = max(start, float(item.get("end") or start))
            confidence = int(item.get("geometryConfidence") or 0)
        except (TypeError, ValueError):
            continue
        if (
            confidence < REMIX_SOURCE_GEOMETRY_MIN_CONFIDENCE
            or item.get("autoGeometryReady") is not True
        ):
            continue
        if not any(
            clean_start - 1e-6 <= start
            and end <= clean_end + 1e-6
            and end - start >= 0.25
            for clean_start, clean_end in segments
        ):
            continue
        raw_keyframes = [
            keyframe
            for keyframe in list(item.get("regionsKeyframes") or [])
            if isinstance(keyframe, dict)
        ]
        normalized_keyframe_regions = [
            [
                normalized
                for region in list(keyframe.get("regionsNorm") or [])
                if (normalized := normalize_source_geometry_region(region)) is not None
            ]
            for keyframe in raw_keyframes
        ]
        full_frame_keyframes = bool(raw_keyframes) and all(
            len(regions) == 1
            and str(regions[0].get("shape") or "rect") == "rect"
            and float(regions[0].get("x") or 0.0) <= 0.001
            and float(regions[0].get("y") or 0.0) <= 0.001
            and float(regions[0].get("w") or 0.0) >= 0.999
            and float(regions[0].get("h") or 0.0) >= 0.999
            for regions in normalized_keyframe_regions
        )
        anchored_full_frame = (
            full_frame_keyframes
            and abs(float(raw_keyframes[0].get("t") or start) - start) <= 0.051
            and abs(float(raw_keyframes[-1].get("t") or end) - end) <= 0.051
            and start <= 0.051
            and end >= admission_content_end - 0.051
            and admission_content_end > 0.0
            and admission_confidence >= 95
            and confidence >= 95
            and admission_has_no_blockers
            and not list(item.get("excludedTemplateLayers") or [])
            and bool(str(item.get("content") or "").strip())
            and bool(str(item.get("intrinsicContent") or "").strip())
            and re.search(
                r"\b(?:not applicable|none|no)\b",
                str(item.get("watermarkCheck") or ""),
                re.IGNORECASE,
            ) is not None
        )
        geometry_source = (
            "operator_verified"
            if exact_verified_memory
            and str(item.get("geometrySource") or "") == "operator_verified"
            else "provider_full_frame" if anchored_full_frame else "provider"
        )
        keyframes: list[dict[str, Any]] = []
        for keyframe in list(item.get("regionsKeyframes") or []):
            if not isinstance(keyframe, dict):
                continue
            try:
                timestamp = max(
                    start,
                    min(end - 0.001, float(keyframe.get("t", start))),
                )
            except (TypeError, ValueError):
                continue
            regions = [
                normalized
                for region in list(keyframe.get("regionsNorm") or [])
                if (normalized := normalize_source_geometry_region(region)) is not None
            ]
            if not regions:
                continue
            keyframes.append(
                {
                    "time_sec": round(timestamp, 3),
                    "action": "keep_regions",
                    "confidence": confidence,
                    "regions_norm": regions,
                    "bbox_norm": None,
                    "notes": (
                        "source suitability preflight: auto-seeded clean B-roll geometry; "
                        + str(keyframe.get("contentBoundaryEvidence") or "").strip()
                    ).rstrip("; "),
                    "safe_fallback": "source_admissibility_geometry_seed",
                    "source_admissibility_geometry_source": geometry_source,
                }
            )
        if keyframes:
            keyframes.sort(key=lambda row: float(row["time_sec"]))
            admission_geometry.append(
                {
                    "start": start,
                    "end": end,
                    "source": geometry_source,
                    "keyframes": keyframes,
                }
            )
    # Geometry seeds are a one-time recovery for planner omissions. Later
    # subtractive QA/repair passes deliberately call with insetting disabled;
    # never resurrect a crop that one of those passes removed.
    if not inset_admitted_regions:
        admission_geometry = [
            item
            for item in admission_geometry
            if item.get("source") in {"operator_verified", "provider_full_frame"}
        ]
    rows = [row for row in list(payload.get("frames") or []) if isinstance(row, dict)]
    if not segments or not rows:
        return 0
    rows.sort(key=lambda row: float(row.get("time_sec") or 0.0))

    def admitted(timestamp: float) -> bool:
        if hard_ad_start_sec is not None and timestamp >= hard_ad_start_sec - 1e-6:
            return True
        return any(start - 1e-6 <= timestamp < end - 1e-6 for start, end in segments)

    def active_row(timestamp: float) -> dict[str, Any]:
        selected = rows[0]
        for row in rows:
            if float(row.get("time_sec") or 0.0) > timestamp + 1e-6:
                break
            selected = row
        copied = json.loads(json.dumps(selected))
        copied["time_sec"] = round(timestamp, 3)
        return copied

    backfilled_starts = 0
    seeded_geometry_rows = 0

    def geometry_for_segment(start: float, end: float) -> list[dict[str, Any]]:
        """Return every evidence island contained by a normalized clean span.

        Normalization intentionally merges adjacent clean intervals for the
        duration contract, while retaining each interval's independent crop
        evidence. Requiring an exact start/end match here used to discard all
        geometry for e.g. 0-4 + 4-8 after it became one 0-8 clean span.
        """

        return [
            json.loads(json.dumps(item))
            for item in admission_geometry
            if start - 1e-6 <= float(item["start"])
            and float(item["end"]) <= end + 1e-6
        ]

    def admitted_start_row(start: float, end: float) -> dict[str, Any]:
        nonlocal backfilled_starts, seeded_geometry_rows
        current = active_row(start)
        if current.get("source_admissibility_seed_blocked") is True:
            return current
        if "keep" in str(current.get("action") or "") and list(
            current.get("regions_norm") or []
        ):
            return current
        geometry = [
            item
            for item in geometry_for_segment(start, end)
            if abs(float(item["start"]) - start) <= 0.051
        ]
        if geometry:
            # Prefer the independently reviewed, boundary-anchored geometry.
            # Pulling a later planner crop backwards manufactures pixels that
            # were never verified for the clean-segment start.
            copied = json.loads(json.dumps(geometry[0]["keyframes"][0]))
            copied["time_sec"] = round(start, 3)
            seeded_geometry_rows += 1
            return copied
        for candidate in rows:
            timestamp = float(candidate.get("time_sec") or 0.0)
            if timestamp < start - 1e-6:
                continue
            if timestamp >= end - 1e-6:
                break
            if timestamp - start > 1.0 + 1e-9:
                break
            if "keep" not in str(candidate.get("action") or "") or not list(
                candidate.get("regions_norm") or []
            ):
                continue
            copied = json.loads(json.dumps(candidate))
            copied["time_sec"] = round(start, 3)
            prior = str(copied.get("notes") or "").strip()
            copied["notes"] = (
                f"{prior} | source suitability preflight: clean-segment start backfill"
                if prior
                else "source suitability preflight: clean-segment start backfill"
            )
            backfilled_starts += 1
            return copied
        return current

    rows_by_time = {
        round(float(row.get("time_sec") or 0.0), 3): json.loads(json.dumps(row))
        for row in rows
    }
    for start, end in segments:
        start_key = round(start, 3)
        start_row = rows_by_time.get(start_key)
        if not (
            isinstance(start_row, dict)
            and "keep" in str(start_row.get("action") or "")
            and list(start_row.get("regions_norm") or [])
        ):
            rows_by_time[start_key] = admitted_start_row(start, end)
        for geometry in geometry_for_segment(start, end):
            authoritative = geometry.get("source") in {"operator_verified", "provider_full_frame"}
            for seeded in list(geometry.get("keyframes") or []):
                seed_key = round(float(seeded.get("time_sec") or start), 3)
                current = rows_by_time.get(seed_key)
                inherited = current if isinstance(current, dict) else active_row(seed_key)
                if not authoritative and isinstance(current, dict):
                    # A full_green row removed by a semantic/dense QA is a
                    # durable tombstone. Ordinary provider geometry can fill a
                    # planner omission, but can never revive that rejected crop.
                    if current.get("source_admissibility_seed_blocked") is True:
                        continue
                if (
                    not authoritative
                    and isinstance(inherited, dict)
                    and inherited.get("source_admissibility_seed_blocked") is True
                ):
                    continue
                # Ordinary provider geometry is only a recovery seed for a
                # planner omission. It must not replace an existing non-empty
                # planner crop, including one inherited from an earlier row.
                # Exact operator-verified memory remains authoritative and is
                # intentionally allowed to correct that crop.
                if (
                    not authoritative
                    and isinstance(inherited, dict)
                    and "keep" in str(inherited.get("action") or "")
                    and list(inherited.get("regions_norm") or [])
                ):
                    continue
                if current == seeded:
                    continue
                rows_by_time[seed_key] = json.loads(json.dumps(seeded))
                seeded_geometry_rows += 1
            # Stop the evidence island at its exact boundary even when the
            # duration contract merged it with an adjacent clean interval.
            rows_by_time.setdefault(
                round(float(geometry["end"]), 3),
                active_row(float(geometry["end"])),
            )
        rows_by_time.setdefault(round(end, 3), active_row(end))
    if hard_ad_start_sec is not None:
        rows_by_time.setdefault(
            round(hard_ad_start_sec, 3),
            active_row(hard_ad_start_sec),
        )

    changed = 0
    inset_regions = 0
    for timestamp in sorted(rows_by_time):
        row = rows_by_time[timestamp]
        if admitted(timestamp):
            if hard_ad_start_sec is not None and timestamp >= hard_ad_start_sec - 1e-6:
                continue
            if not inset_admitted_regions:
                continue
            if row.get("source_admissibility_geometry_source") in {"operator_verified", "provider_full_frame"}:
                # The stored rectangle is the exact pixel geometry that the
                # operator saw and the fresh QA approved. Applying another 1%
                # inset would execute different pixels than the proof.
                continue
            regions = row.get("regions_norm")
            if not isinstance(regions, list):
                continue
            inset: list[dict[str, Any]] = []
            for region in regions:
                if not isinstance(region, dict) or str(region.get("shape") or "rect") != "rect":
                    inset.append(region)
                    continue
                try:
                    x = float(region.get("x") or 0.0)
                    y = float(region.get("y") or 0.0)
                    width = float(region.get("w") or 0.0)
                    height = float(region.get("h") or 0.0)
                except (TypeError, ValueError):
                    inset.append(region)
                    continue
                dx = width * REMIX_ADMITTED_REGION_INSET_RATIO
                dy = height * REMIX_ADMITTED_REGION_INSET_RATIO
                if width <= 2 * dx + 0.01 or height <= 2 * dy + 0.01:
                    inset.append(region)
                    continue
                inset.append(
                    {
                        **region,
                        "x": round(x + dx, 6),
                        "y": round(y + dy, 6),
                        "w": round(width - 2 * dx, 6),
                        "h": round(height - 2 * dy, 6),
                    }
                )
                inset_regions += 1
            row["regions_norm"] = inset
            prior = str(row.get("notes") or "").strip()
            row["notes"] = (
                f"{prior} | source suitability preflight: 1% clean-edge inset"
                if prior
                else "source suitability preflight: 1% clean-edge inset"
            )
            continue
        retained = "keep" in str(row.get("action") or "") or bool(
            row.get("regions_norm")
        )
        row["action"] = "full_green"
        row["regions_norm"] = []
        row["bbox_norm"] = None
        row["safe_fallback"] = "source_admissibility_omit"
        prior = str(row.get("notes") or "").strip()
        row["notes"] = (
            f"{prior} | source suitability preflight: outside admitted clean interval"
            if prior
            else "source suitability preflight: outside admitted clean interval"
        )
        if retained:
            changed += 1
    final_rows = [rows_by_time[key] for key in sorted(rows_by_time)]
    payload["frames"] = final_rows
    try:
        content_end = float(admission.get("contentEndSec") or 0.0)
        required_clean_sec = float(admission.get("requiredCleanBrollSec") or 0.0)
    except (TypeError, ValueError):
        content_end = 0.0
        required_clean_sec = 0.0
    body_end = content_end
    if hard_ad_start_sec is not None:
        body_end = min(body_end or hard_ad_start_sec, hard_ad_start_sec)
    retained_clean_sec = 0.0
    if body_end > 0.0:
        for index, row in enumerate(final_rows):
            start = max(0.0, float(row.get("time_sec") or 0.0))
            if start >= body_end:
                break
            end = body_end
            if index + 1 < len(final_rows):
                end = min(body_end, float(final_rows[index + 1].get("time_sec") or start))
            if end <= start:
                continue
            if "keep" in str(row.get("action") or "") and list(row.get("regions_norm") or []):
                retained_clean_sec += end - start
    prior_evidence = (
        dict(payload.get("source_admissibility") or {})
        if isinstance(payload.get("source_admissibility"), dict)
        else {}
    )
    payload["source_admissibility"] = {
        "contractVersion": int(admission.get("contractVersion") or 0),
        "report": str(report_path),
        "sourceSha256": str(admission.get("sourceSha256") or ""),
        "sourceBytes": int(admission.get("sourceBytes") or 0),
        "contentEndSec": round(content_end, 3),
        "cleanSegments": [
            {"start": round(start, 3), "end": round(end, 3)}
            for start, end in segments
        ],
        "omittedKeepRows": changed,
        "insetRegionRows": (
            inset_regions
            if inset_admitted_regions
            else int(prior_evidence.get("insetRegionRows") or 0)
        ),
        "backfilledCleanSegmentStarts": (
            backfilled_starts
            if inset_admitted_regions
            else int(prior_evidence.get("backfilledCleanSegmentStarts") or 0)
        ),
        "autoSeededGeometryRows": (
            seeded_geometry_rows
            if inset_admitted_regions
            else int(prior_evidence.get("autoSeededGeometryRows") or 0)
        ),
        "regionInsetRatio": (
            REMIX_ADMITTED_REGION_INSET_RATIO
            if inset_admitted_regions
            else float(prior_evidence.get("regionInsetRatio") or 0.0)
        ),
        "retainedCleanBrollSec": round(retained_clean_sec, 3),
        "requiredCleanBrollSec": round(required_clean_sec, 3),
    }
    staged = case_plan.with_name(f".{case_plan.name}.{uuid.uuid4().hex}.admission.tmp")
    staged.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    staged.replace(case_plan)
    if (
        enforce_required_duration
        and required_clean_sec > 0.0
        and retained_clean_sec + 1e-6 < required_clean_sec
    ):
        raise RuntimeError(
            "Source suitability preflight could not be realized by the extraction plan: "
            f"only {retained_clean_sec:.3f}s of admitted B-roll remains; "
            f"{required_clean_sec:.3f}s is required."
        )
    return changed


def validate_case_plan_realizes_admitted_source_duration(
    case_plan: Path,
    *,
    hard_ad_start_sec: float | None,
    enforce_release_target: bool = False,
    minimum_required_sec: float | None = None,
    require_source_admission: bool | None = None,
    source_path: Path | None = None,
    source_admission_work_dir: Path | None = None,
    validate_retained_duration: bool = True,
    release_target_tolerance_sec: float = 0.0,
) -> float:
    """Fail closed when the final rendered plan undershoots source admission.

    Intermediate post-selection repairs may temporarily retain too little
    material: the next fresh QA is precisely what discovers the missing clean
    islands and supplies timeline-aware repair geometry.  The old code applied
    the final duration gate inside every intermediate repair, so one tiny exact
    edit could abort the ladder before its unresolved long findings reached the
    dedicated repair-plan rung.  Recompute from final frame rows here instead
    of trusting retained-duration metadata that wrapper edits may have made
    stale.
    """

    try:
        payload = json.loads(case_plan.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError) as exc:
        raise RuntimeError("Final extraction plan is unreadable for source-admission validation.") from exc
    strict = (
        _source_admissibility_preflight_enabled()
        and require_source_admission is not False
    )
    evidence = payload.get("source_admissibility") if isinstance(payload, dict) else None
    if not isinstance(evidence, dict):
        if strict:
            raise RuntimeError(
                "Final extraction plan is missing required source-admission evidence."
            )
        return 0.0
    try:
        evidence_contract = int(evidence.get("contractVersion") or 0)
    except (TypeError, ValueError):
        evidence_contract = 0
    if (
        strict and evidence_contract != REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION
    ):
        raise RuntimeError(
            "Final extraction plan has invalid source-admission evidence."
        )
    try:
        required_clean_sec = float(evidence.get("requiredCleanBrollSec") or 0.0)
        content_end = float(evidence.get("contentEndSec") or 0.0)
    except (TypeError, ValueError):
        required_clean_sec = 0.0
        content_end = 0.0
    if required_clean_sec <= 0.0:
        if strict:
            raise RuntimeError(
                "Final extraction plan has no valid source-admission duration target."
            )
        return 0.0
    if strict:
        if source_path is None or source_admission_work_dir is None:
            raise RuntimeError(
                "Strict source-admission validation requires the current source and job root."
            )
        _report_path, current_report = _require_current_source_admissibility_report(
            work_dir=source_admission_work_dir,
            source_path=source_path,
            hard_ad_start_sec=hard_ad_start_sec,
        )
        try:
            identity_matches = bool(
                str(evidence.get("sourceSha256") or "")
                == str(current_report.get("sourceSha256") or "")
                and int(evidence.get("sourceBytes") or -1)
                == int(current_report.get("sourceBytes") or -2)
                and abs(
                    float(evidence.get("contentEndSec") or -1.0)
                    - float(current_report.get("contentEndSec") or -2.0)
                )
                <= 1e-6
                and abs(
                    required_clean_sec
                    - float(current_report.get("requiredCleanBrollSec") or -1.0)
                )
                <= 1e-6
            )
        except (TypeError, ValueError):
            identity_matches = False
        report_segments = current_report.get("cleanSegments")
        plan_segments = evidence.get("cleanSegments")
        manual_marker_present = bool(
            str(evidence.get("manualAnnotationSha256") or "").strip()
            or evidence.get("manualAnnotationVersion") is not None
        )
        manual_extension_valid = False
        if manual_marker_present:
            manual_root = source_admission_work_dir.resolve()
            manual_evidence_path = manual_root / "fix_segments" / "manual_broll_evidence.json"
            manual_bound_plan_path = (
                manual_root / "fix_segments" / "manual_annotation_input.plan.json"
            )
            try:
                for manual_path in (manual_evidence_path, manual_bound_plan_path):
                    manual_path.resolve().relative_to(manual_root)
                validate_manual_admission_extension(
                    evidence,
                    report_segments=report_segments,
                    evidence_path=manual_evidence_path,
                    bound_plan_path=manual_bound_plan_path,
                    source_path=source_path,
                    hard_ad_start_sec=hard_ad_start_sec,
                )
            except (OSError, RuntimeError, TypeError, ValueError) as exc:
                raise RuntimeError(
                    "Final extraction plan manual source-admission evidence is "
                    "missing, stale, or does not match the bound annotation."
                ) from exc
            manual_extension_valid = True
        if (
            not identity_matches
            or not isinstance(plan_segments, list)
            or (
                not manual_extension_valid
                and plan_segments != report_segments
            )
        ):
            raise RuntimeError(
                "Final extraction plan source-admission evidence does not match "
                "the current hash-bound report."
            )
    if not validate_retained_duration:
        return 0.0
    body_end = content_end
    if hard_ad_start_sec is not None:
        body_end = min(body_end or hard_ad_start_sec, hard_ad_start_sec)
    admitted_segments: list[tuple[float, float]] = []
    for item in list(evidence.get("cleanSegments") or []):
        if not isinstance(item, dict):
            continue
        try:
            segment_start = max(0.0, float(item.get("start") or 0.0))
            segment_end = min(body_end, float(item.get("end") or segment_start))
        except (TypeError, ValueError):
            continue
        if segment_end > segment_start:
            admitted_segments.append((segment_start, segment_end))
    admitted_segments.sort()
    merged_segments: list[tuple[float, float]] = []
    for segment_start, segment_end in admitted_segments:
        if merged_segments and segment_start <= merged_segments[-1][1] + 1e-6:
            merged_segments[-1] = (
                merged_segments[-1][0],
                max(merged_segments[-1][1], segment_end),
            )
        else:
            merged_segments.append((segment_start, segment_end))
    candidate_clean_sec = sum(end - start for start, end in merged_segments)
    strict_target_clean_sec = max(
        required_clean_sec,
        float(minimum_required_sec or 0.0),
    )
    target_clean_sec = strict_target_clean_sec
    if enforce_release_target:
        target_clean_sec = max(
            strict_target_clean_sec,
            candidate_clean_sec * REMIX_SOURCE_RELEASE_COVERAGE_RATIO,
        )
    rows = [row for row in list(payload.get("frames") or []) if isinstance(row, dict)]
    rows.sort(key=lambda row: float(row.get("time_sec") or 0.0))
    retained_clean_sec = 0.0
    if body_end > 0.0:
        for index, row in enumerate(rows):
            start = max(0.0, float(row.get("time_sec") or 0.0))
            if start >= body_end:
                break
            end = body_end
            if index + 1 < len(rows):
                end = min(body_end, float(rows[index + 1].get("time_sec") or start))
            if (
                end > start
                and "keep" in str(row.get("action") or "")
                and list(row.get("regions_norm") or [])
            ):
                retained_clean_sec += sum(
                    max(0.0, min(end, segment_end) - max(start, segment_start))
                    for segment_start, segment_end in merged_segments
                )
    retained_clean_sec = round(retained_clean_sec, 3)
    bounded_release_tolerance_sec = min(
        SOURCE_RELEASE_FINAL_QA_TOLERANCE_SEC,
        max(0.0, float(release_target_tolerance_sec or 0.0)),
    )
    if (
        retained_clean_sec + 1e-6 < strict_target_clean_sec
        or retained_clean_sec + bounded_release_tolerance_sec + 1e-6
        < target_clean_sec
    ):
        raise RuntimeError(
            "Source suitability preflight could not be realized by the extraction plan: "
            f"only {retained_clean_sec:.3f}s of admitted B-roll remains; "
            f"{target_clean_sec:.3f}s is required."
        )
    return retained_clean_sec


def _final_qa_release_target_tolerance_sec(
    qa_payload: dict[str, Any],
) -> float:
    """Allow one audit window only after real, issue-free final pixel QA."""

    meta = qa_payload.get("meta") if isinstance(qa_payload.get("meta"), dict) else {}
    if (
        qa_payload.get("pass") is not True
        or list(qa_payload.get("issues") or [])
        or qa_payload.get("fallback")
        or qa_payload.get("timeout_fallback")
        or qa_payload.get("fallback_reason")
        or qa_payload.get("template_match_fallback")
        or meta.get("timeout_fallback")
        or meta.get("execution_error")
    ):
        return 0.0
    return SOURCE_RELEASE_FINAL_QA_TOLERANCE_SEC


def _dual_review_supports_advisory_middle_text(
    case_plan: Path,
    final_qa_payload: dict[str, Any],
) -> bool:
    """Return true when ambiguous in-panel text has two semantic attestations.

    The OpenCV middle-text detector cannot distinguish a burned subtitle from
    text inside a useful UI screenshot. Requiring a pass on every final-QA
    dimension created a destructive catch-22: an unrelated crop or
    missing-material finding made this ambiguous detector authoritative, it
    deleted the text-rich source panel, and the next QA reported still more
    missing material.

    Keep the heuristic advisory when hash-bound source admission selected
    explicit clean intervals and a real semantic final QA reports only
    geometry/material findings. Explicit subtitle, character, identity,
    wrong-region, timeout, fallback, or unknown findings remain fail-closed.
    """

    qa_meta = (
        final_qa_payload.get("meta")
        if isinstance(final_qa_payload.get("meta"), dict)
        else {}
    )
    if bool(
        final_qa_payload.get("fallback")
        or final_qa_payload.get("timeout_fallback")
        or final_qa_payload.get("fallback_reason")
        or final_qa_payload.get("template_match_fallback")
        or qa_meta.get("timeout_fallback")
        or qa_meta.get("execution_error")
    ):
        return False
    issues = [
        issue
        for issue in list(final_qa_payload.get("issues") or [])
        if isinstance(issue, dict)
    ]
    if not bool(final_qa_payload.get("pass")) and not issues:
        return False
    advisory_compatible_types = {
        "background_leak",
        "missing_material",
        "overtrimmed",
        "undertrimmed",
    }
    if any(
        _normalized_extraction_issue_type(issue.get("type"))
        not in advisory_compatible_types
        for issue in issues
    ):
        return False
    try:
        payload = json.loads(case_plan.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return False
    evidence = payload.get("source_admissibility") if isinstance(payload, dict) else None
    if not isinstance(evidence, dict):
        return False
    try:
        contract_version = int(evidence.get("contractVersion") or 0)
        required_clean_sec = float(evidence.get("requiredCleanBrollSec") or 0.0)
    except (TypeError, ValueError):
        return False
    return bool(
        contract_version == REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION
        and str(evidence.get("sourceSha256") or "")
        and list(evidence.get("cleanSegments") or [])
        and required_clean_sec > 0.0
    )


def _green_rect_removals_for_release(
    green_report: Any,
    *,
    advisory_intrinsic_text: bool,
) -> list[dict[str, Any]]:
    """Filter ambiguous text-shaped rect removals after semantic review.

    A short text-rich crop inside a hash-admitted panel can be a product UI,
    code, diagram label, or other intrinsic B-roll. When source admission and
    a genuine semantic review agree that only geometry/material work remains,
    deleting that whole rectangle is not evidence-based. Moving giant keeps
    remain candidates; the hard-ad restoration layer protects the first-party
    ad tail separately.
    """

    removals = list(green_rect_removals(green_report))
    if not advisory_intrinsic_text:
        return removals
    return [removal for removal in removals if removal.get("rect") is None]


def _restore_release_coverage_checkpoint_if_regressed(
    case_plan: Path,
    checkpoint_plan: Path,
    *,
    hard_ad_start_sec: float | None,
    require_source_admission: bool = True,
    source_path: Path | None = None,
    source_admission_work_dir: Path | None = None,
) -> dict[str, Any]:
    """Roll back a heuristic wrapper edit that crosses the release floor.

    Safety repairs are allowed to reduce retained duration, but a weaker
    wrapper heuristic must never turn a release-eligible selected plan into a
    sparse plan.  Restoring the checkpoint does not release it: the caller
    still rerenders and sends it through fresh final QA.  This guard only
    prevents later repair rungs from starting from an already-destroyed
    baseline.
    """

    before_ok = False
    before_retained = 0.0
    before_error = ""
    after_ok = False
    after_retained = 0.0
    after_error = ""
    try:
        before_retained = validate_case_plan_realizes_admitted_source_duration(
            checkpoint_plan,
            hard_ad_start_sec=hard_ad_start_sec,
            enforce_release_target=True,
            require_source_admission=require_source_admission,
            source_path=source_path,
            source_admission_work_dir=source_admission_work_dir,
        )
        before_ok = True
    except RuntimeError as exc:
        before_error = str(exc)
    try:
        after_retained = validate_case_plan_realizes_admitted_source_duration(
            case_plan,
            hard_ad_start_sec=hard_ad_start_sec,
            enforce_release_target=True,
            require_source_admission=require_source_admission,
            source_path=source_path,
            source_admission_work_dir=source_admission_work_dir,
        )
        after_ok = True
    except RuntimeError as exc:
        after_error = str(exc)

    restored = before_ok and not after_ok
    if restored:
        staged = case_plan.with_name(
            f".{case_plan.name}.{uuid.uuid4().hex}.coverage-rollback.tmp"
        )
        staged.write_bytes(checkpoint_plan.read_bytes())
        staged.replace(case_plan)
    return {
        "restored": restored,
        "checkpoint": str(checkpoint_plan),
        "beforeEligible": before_ok,
        "beforeRetainedCleanBrollSec": round(before_retained, 3),
        "beforeError": before_error,
        "afterEligible": after_ok,
        "afterRetainedCleanBrollSec": round(after_retained, 3),
        "afterError": after_error,
    }


def adjudicate_source_admissibility_qa(
    payload: dict[str, Any],
    *,
    plan_path: Path,
    hard_ad_start_sec: float | None,
) -> dict[str, Any]:
    """Waive only omissions that the exact source-admission contract required.

    The final visual reviewer is intentionally unaware that dirty source
    intervals were excluded before extraction, so it reports those absences as
    ``missing_material``.  Fully omitted findings are waived.  Coarse findings
    spanning both dirty gaps and admitted clean islands are split: only the
    exact clean/hard-ad intersections remain blocking.  Crop leaks,
    subtitle/character leakage, and every hard-ad issue remain untouched and
    blocking.
    """

    try:
        plan = json.loads(plan_path.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return payload
    evidence = plan.get("source_admissibility") if isinstance(plan, dict) else None
    if not isinstance(evidence, dict):
        return payload
    try:
        content_end = float(evidence.get("contentEndSec") or 0.0)
    except (TypeError, ValueError):
        content_end = 0.0
    body_end = content_end
    if hard_ad_start_sec is not None:
        body_end = min(body_end or hard_ad_start_sec, hard_ad_start_sec)
    segments: list[tuple[float, float]] = []
    for item in list(evidence.get("cleanSegments") or []):
        if not isinstance(item, dict):
            continue
        try:
            start = max(0.0, float(item.get("start") or 0.0))
            end = float(item.get("end") or start)
        except (TypeError, ValueError):
            continue
        if body_end > 0.0:
            end = min(end, body_end)
        if end > start:
            segments.append((start, end))
    if not segments:
        return payload

    try:
        required_clean_sec = float(evidence.get("requiredCleanBrollSec") or 0.0)
    except (TypeError, ValueError):
        required_clean_sec = 0.0
    segments.sort()
    merged_candidate_segments: list[tuple[float, float]] = []
    for segment_start, segment_end in segments:
        if (
            merged_candidate_segments
            and segment_start <= merged_candidate_segments[-1][1] + 1e-6
        ):
            merged_candidate_segments[-1] = (
                merged_candidate_segments[-1][0],
                max(merged_candidate_segments[-1][1], segment_end),
            )
        else:
            merged_candidate_segments.append((segment_start, segment_end))
    segments = merged_candidate_segments
    candidate_clean_sec = round(sum(end - start for start, end in segments), 3)
    release_clean_target_sec = round(
        max(
            required_clean_sec,
            candidate_clean_sec * REMIX_SOURCE_RELEASE_COVERAGE_RATIO,
        ),
        3,
    )
    retained_clean_sec = 0.0
    minimum_clean_duration_realized = False
    release_clean_target_realized = False
    if required_clean_sec > 0.0:
        try:
            retained_clean_sec = validate_case_plan_realizes_admitted_source_duration(
                plan_path,
                hard_ad_start_sec=hard_ad_start_sec,
                require_source_admission=False,
            )
        except RuntimeError:
            pass
        else:
            minimum_clean_duration_realized = True
            release_clean_target_realized = (
                retained_clean_sec + 1e-6 >= release_clean_target_sec
            )

    boundary_omission_max_sec = 0.75
    boundary_omission_total_max_sec = 1.0
    boundary_omission_total_sec = 0.0
    kept: list[dict[str, Any]] = []
    waived: list[dict[str, Any]] = []

    def merged_intersections(start: float, end: float) -> list[tuple[float, float]]:
        protected: list[tuple[float, float]] = []
        for clean_start, clean_end in segments:
            overlap_start = max(start, clean_start)
            overlap_end = min(end, clean_end)
            if overlap_end - overlap_start > 0.05:
                protected.append((overlap_start, overlap_end))
        if hard_ad_start_sec is not None:
            overlap_start = max(start, hard_ad_start_sec)
            if end - overlap_start > 0.05:
                protected.append((overlap_start, end))
        protected.sort()
        merged: list[tuple[float, float]] = []
        for overlap_start, overlap_end in protected:
            if merged and overlap_start <= merged[-1][1] + 0.05:
                merged[-1] = (merged[-1][0], max(merged[-1][1], overlap_end))
            else:
                merged.append((overlap_start, overlap_end))
        return merged

    def clipped_issue(
        issue: dict[str, Any],
        start: float,
        end: float,
        *,
        adjudication: str | None = None,
    ) -> dict[str, Any]:
        clipped = {**issue, "start": round(start, 3), "end": round(end, 3)}
        keyframes = []
        for frame in list(issue.get("suggested_regions_keyframes") or []):
            if not isinstance(frame, dict):
                continue
            try:
                timestamp = float(frame.get("t"))
            except (TypeError, ValueError):
                continue
            if start - 1e-6 <= timestamp <= end + 1e-6:
                keyframes.append(frame)
        if "suggested_regions_keyframes" in clipped:
            clipped["suggested_regions_keyframes"] = keyframes
        if adjudication is not None:
            clipped["adjudication"] = adjudication
        return clipped

    for issue in list(payload.get("issues") or []):
        if not isinstance(issue, dict):
            continue
        if _normalized_extraction_issue_type(issue.get("type")) != "missing_material":
            kept.append(issue)
            continue
        try:
            issue_start = float(issue.get("start"))
            issue_end = float(issue.get("end"))
        except (TypeError, ValueError):
            kept.append(issue)
            continue
        duration = issue_end - issue_start
        touches_clean_boundary = any(
            (
                issue_start <= start + 0.05
                and issue_end > start
                and issue_end <= start + boundary_omission_max_sec + 1e-9
            )
            or (
                issue_start < end
                and issue_start >= end - boundary_omission_max_sec - 1e-9
                and issue_end >= end - 0.05
            )
            for start, end in segments
        )
        bounded_boundary_omission = (
            0.0 < duration <= boundary_omission_max_sec + 1e-9
            and touches_clean_boundary
            and boundary_omission_total_sec + duration
            <= boundary_omission_total_max_sec + 1e-9
        )
        if issue_end <= issue_start:
            kept.append(issue)
            continue
        # Source admission defines a minimum amount of clean source material,
        # not a requirement to preserve every candidate interval it found.
        # Once the final frame plan independently proves both that minimum and
        # at least 80% of the source's admitted candidate duration, remaining
        # body omissions are acceptable.  This keeps high-opportunity sources
        # visually rich instead of releasing a sparse minimum-only result.  It
        # never waives a leak, a fatal issue, or missing authored hard-ad
        # material.
        if release_clean_target_realized and (
            hard_ad_start_sec is None or issue_start < hard_ad_start_sec
        ):
            body_end = issue_end
            if hard_ad_start_sec is not None:
                body_end = min(body_end, hard_ad_start_sec)
            if body_end - issue_start > 0.05:
                waived.append(
                    clipped_issue(
                        issue,
                        issue_start,
                        body_end,
                        adjudication="high_coverage_admitted_source_realized",
                    )
                )
            issue_start = body_end
            if issue_end - issue_start <= 0.05:
                continue
            duration = issue_end - issue_start
            touches_clean_boundary = any(
                (
                    issue_start <= start + 0.05
                    and issue_end > start
                    and issue_end <= start + boundary_omission_max_sec + 1e-9
                )
                or (
                    issue_start < end
                    and issue_start >= end - boundary_omission_max_sec - 1e-9
                    and issue_end >= end - 0.05
                )
                for start, end in segments
            )
            bounded_boundary_omission = (
                0.0 < duration <= boundary_omission_max_sec + 1e-9
                and touches_clean_boundary
                and boundary_omission_total_sec + duration
                <= boundary_omission_total_max_sec + 1e-9
            )
        if bounded_boundary_omission:
            boundary_omission_total_sec += duration
            waived.append(
                clipped_issue(
                    issue,
                    issue_start,
                    issue_end,
                    adjudication="bounded_source_admission_boundary_omission",
                )
            )
            continue

        protected = merged_intersections(issue_start, issue_end)
        if not protected:
            waived.append(
                clipped_issue(
                    issue,
                    issue_start,
                    issue_end,
                    adjudication="outside_source_admission_clean_segments",
                )
            )
            continue

        # Reviewers commonly collapse a long sequence of intentionally omitted
        # dirty intervals and valid clean islands into one coarse
        # ``missing_material`` finding.  Keeping that whole range blocking lets
        # the repair prompt restore the dirty intervals that source admission
        # explicitly rejected.  Preserve only the exact clean/hard-ad
        # intersections as blockers and record the complementary spans as
        # waived evidence.
        cursor = issue_start
        for protected_start, protected_end in protected:
            if protected_start - cursor > 0.05:
                waived.append(
                    clipped_issue(
                        issue,
                        cursor,
                        protected_start,
                        adjudication="outside_source_admission_clean_segments",
                    )
                )
            kept.append(clipped_issue(issue, protected_start, protected_end))
            cursor = max(cursor, protected_end)
        if issue_end - cursor > 0.05:
            waived.append(
                clipped_issue(
                    issue,
                    cursor,
                    issue_end,
                    adjudication="outside_source_admission_clean_segments",
                )
            )
    if not waived:
        return payload
    result = {**payload, "issues": kept}
    meta = dict(result.get("meta") or {})
    meta["source_admissibility_adjudication"] = {
        "version": 1,
        "plan": str(plan_path),
        "boundaryOmissionTotalSec": round(boundary_omission_total_sec, 3),
        "boundaryOmissionLimitSec": boundary_omission_total_max_sec,
        "retainedCleanBrollSec": round(retained_clean_sec, 3),
        "requiredCleanBrollSec": round(required_clean_sec, 3),
        "minimumCleanDurationRealized": minimum_clean_duration_realized,
        "candidateCleanBrollSec": candidate_clean_sec,
        "releaseCleanTargetSec": release_clean_target_sec,
        "releaseCleanTargetRealized": release_clean_target_realized,
        "waivedMissingMaterial": waived,
    }
    result["meta"] = meta
    # This adjudicator is authorized to waive only the exact missing-material
    # spans recorded above.  It must never promote the report to pass while an
    # unknown or informationally-classified issue remains: the global B-roll
    # release policy intentionally ignores some style-only types, and treating
    # that as proof of visual safety would let a novel critical finding escape.
    if not bool(result.get("fallback")) and not kept:
        result["pass"] = True
        result["summary"] = (
            "Source-admission-constrained extraction passed after meeting its clean-material "
            f"release target; omitted {len(waived)} non-required source interval(s)."
        )
    return result


def _normalized_extraction_issue_type(value: object) -> str:
    return str(value or "").strip().casefold().replace("-", "_").replace(" ", "_")


def _hard_ad_manifest_region_rows(
    manifest: dict[str, Any],
    hard_ad_start_sec: float,
) -> list[dict[str, object]]:
    """Build exact extraction rows for the three reviewed product assets.

    ``prepare_interviewcoder_hard_ad_remix`` renders each clean crop at 1080px
    wide and vertically centers it on a 1080x1920 dark stage.  Reconstructing
    those rectangles from the hash-bound manifest is deterministic and avoids
    asking generic source-video QA to rediscover the authored CTA geometry.
    """

    assets = {
        str(item.get("id") or ""): item
        for item in list(manifest.get("brollAssets") or [])
        if isinstance(item, dict)
    }
    rows_by_time: dict[float, dict[str, object]] = {}
    for window in list(manifest.get("productVisualWindows") or []):
        if not isinstance(window, dict):
            continue
        asset = assets.get(str(window.get("brollId") or "")) or {}
        crop = dict(asset.get("crop") or {})
        try:
            crop_width = float(crop.get("width") or 0.0)
            crop_height = float(crop.get("height") or 0.0)
            start = hard_ad_start_sec + float(window.get("startSec") or 0.0)
            end = hard_ad_start_sec + float(window.get("endSec") or 0.0)
            render_width = float(window.get("renderWidth") or 1080.0)
        except (TypeError, ValueError):
            continue
        if crop_width <= 0.0 or crop_height <= 0.0:
            asset_path = Path(str(asset.get("path") or ""))
            media_type = str(asset.get("mediaType") or "").strip().casefold()
            if asset_path.is_file() and media_type == "image":
                image = cv2.imread(str(asset_path))
                if image is not None:
                    crop_height, crop_width = image.shape[:2]
            elif asset_path.is_file():
                capture = cv2.VideoCapture(str(asset_path))
                try:
                    crop_width = float(capture.get(cv2.CAP_PROP_FRAME_WIDTH) or 0.0)
                    crop_height = float(capture.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0.0)
                finally:
                    capture.release()
        if crop_width <= 0.0 or crop_height <= 0.0 or end <= start:
            continue
        render_width = min(1080.0, max(2.0, render_width))
        scaled_height = max(2, int(round((render_width * crop_height / crop_width) / 2.0)) * 2)
        scaled_height = min(1920, scaled_height)
        x = (1080.0 - render_width) / 2.0 / 1080.0
        y = (1920 - scaled_height) / 2.0 / 1920.0
        region = {
            "shape": "rect",
            "x": round(x, 6),
            "y": round(y, 6),
            "w": round(render_width / 1080.0, 6),
            "h": round(scaled_height / 1920.0, 6),
            "temporal_refine": False,
        }
        note = f"hash-bound hard-ad B-roll: {window.get('brollId') or 'product'}"
        for timestamp in (start, max(start, end - 0.001)):
            rows_by_time[round(timestamp, 3)] = {
                "time_sec": round(timestamp, 3),
                "action": "keep_regions",
                "confidence": 100.0,
                "regions_norm": [region],
                "bbox_norm": {key: region[key] for key in ("x", "y", "w", "h")},
                "notes": note,
                "safe_fallback": "",
            }
    return [rows_by_time[key] for key in sorted(rows_by_time)]


def _restore_extracted_hard_ad_regions(
    *,
    case_plan: Path,
    work_dir: Path,
    original_path: Path,
    job_id: str,
    row: Any,
    hard_ad_start_sec: float | None,
) -> int:
    if hard_ad_start_sec is None or not hard_ad_remix_uses_extracted_broll_only(work_dir):
        return 0
    manifest_path = hard_ad_master_remix_manifest_path(work_dir)
    proof = validate_interviewcoder_hard_ad_remix_manifest(
        manifest_path,
        ad_id=row_hard_ad_id(row),
        job_id=job_id,
        appended_source_path=original_path,
    )
    if not proof.get("ok"):
        raise RuntimeError(str(proof.get("reason") or "Hard-ad B-roll proof failed."))
    manifest = dict(proof.get("manifest") or {})
    authored_rows = _hard_ad_manifest_region_rows(manifest, hard_ad_start_sec)
    if not authored_rows:
        raise RuntimeError("Hard-ad B-roll proof has no renderable product windows.")
    payload = json.loads(case_plan.read_text(encoding="utf-8"))
    frames = [row for row in list(payload.get("frames") or []) if isinstance(row, dict)]
    if not frames:
        raise RuntimeError("Hard-ad B-roll restoration requires a frame plan.")
    kept = [
        frame
        for frame in frames
        if float(frame.get("time_sec") or 0.0) < hard_ad_start_sec - 1e-6
    ]
    rows_by_time = {
        round(float(frame.get("time_sec") or 0.0), 3): frame
        for frame in kept + authored_rows
    }
    payload["frames"] = [rows_by_time[key] for key in sorted(rows_by_time)]
    payload["hard_ad_manifest_regions"] = {
        "version": 1,
        "manifest": str(manifest_path),
        "manifest_sha256": _sha256_file(manifest_path),
        "hard_ad_start_sec": round(hard_ad_start_sec, 3),
        "authored_rows": len(authored_rows),
    }
    staged = case_plan.with_name(f".{case_plan.name}.{uuid.uuid4().hex}.hard-ad.tmp")
    staged.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    staged.replace(case_plan)
    return len(authored_rows)


def _explicit_post_selection_repair_payload(
    qa_payload: dict[str, Any],
    hard_ad_start_sec: float | None,
    *,
    repair_plan_output: bool = False,
) -> dict[str, Any]:
    """Return only reviewer actions that are safe to apply without guessing.

    The precise orchestrator can exhaust its bounded recovery ladder and hand
    the worker a failed QA payload plus a sidecar that is subsequently changed
    by deterministic residue/negative-profile clamps.  Reusing the pre-clamp
    QA verdict is invalid, but blindly applying every remaining finding is
    equally unsafe: geometry-free missing-material findings used to become
    omissions and delete useful B-roll.

    Admit only exact, source-timeline edits:

    * an explicit ``full_green`` background-leak interval; or
    * a keep/adjust action with concrete region keyframes.

    Identity/fallback findings remain fail-closed.  A dedicated repair-plan
    response may classify an exact replacement crop as ``wrong_region`` (that
    type is part of the repair-plan schema).  Accept it only when the repair
    model explicitly says the crop is safe, contains material, contains no
    background, and supplies concrete keyframes.  The downstream repair is
    still clamped by the negative profile, constrained to the signed source
    admission intervals, rerendered, and reviewed again.  Generic final-QA
    ``wrong_region`` findings remain non-executable.

    Inside the authored hard-ad tail, the only admitted edit is restoring
    missing product material from exact reviewer keyframes; generic cleanup is
    forbidden there.
    """

    allowed_geometry_types = {
        "background_leak",
        "character_leak",
        "missing_material",
        "overtrimmed",
        "subtitle_leak",
        "undertrimmed",
    }
    selected: list[dict[str, Any]] = []
    for issue in blocking_broll_issues(qa_payload):
        issue_type = _normalized_extraction_issue_type(issue.get("type"))
        repair_plan_wrong_region = (
            repair_plan_output
            and issue_type == "wrong_region"
            and issue.get("safe_to_apply") is True
            and issue.get("material_present") is True
            and issue.get("background_present") is False
        )
        if (
            issue_is_fatal_broll_failure(issue)
            and not repair_plan_wrong_region
        ) or (
            issue_type not in allowed_geometry_types
            and not repair_plan_wrong_region
        ):
            continue
        try:
            start = float(issue.get("start") or 0.0)
            end = float(issue.get("end") or start)
        except (TypeError, ValueError):
            continue
        if end <= start:
            continue
        action = _normalized_extraction_issue_type(issue.get("suggested_action"))
        keyframes = [
            frame
            for frame in list(issue.get("suggested_regions_keyframes") or [])
            if isinstance(frame, dict) and list(frame.get("regions_norm") or [])
        ]
        explicit_empty = issue_type == "background_leak" and action in {
            "full_green",
            "omit",
        }
        explicit_geometry = (
            action in {"adjust_regions", "keep_regions"} and bool(keyframes)
        )
        # A single crop is safe only for a short, visually stable interval.
        # Production replay job_d26af36e exposed a 9.9-second final-QA issue
        # spanning several unrelated UIs; applying its lone keyframe across
        # the entire interval fixed the last frame but severely overtrimmed
        # the preceding material.  Reject such underspecified geometry from a
        # normal QA response so the bounded repair-plan rung gets a chance to
        # return timeline-aware keyframes.  If that dedicated rung still gives
        # one keyframe, retain only the two-second island beginning at its
        # attested timestamp.  This never extrapolates the crop over the long
        # interval, while allowing several independently attested islands to
        # restore enough admitted material for final QA and duration checks.
        if explicit_geometry and len(keyframes) == 1 and end - start > 2.0:
            if repair_plan_output:
                try:
                    anchor = float(keyframes[0].get("t") or start)
                except (TypeError, ValueError):
                    explicit_geometry = False
                else:
                    start = max(start, min(anchor, end))
                    end = min(end, start + 2.0)
                    explicit_geometry = end > start
            else:
                explicit_geometry = False
        if hard_ad_start_sec is not None:
            wholly_in_hard_ad = start >= hard_ad_start_sec - 1e-6
            if wholly_in_hard_ad:
                restores_authored_material = (
                    issue_type in {"missing_material", "undertrimmed"}
                    and explicit_geometry
                )
                if not restores_authored_material:
                    continue
            elif end > hard_ad_start_sec:
                end = hard_ad_start_sec
        if not explicit_empty and not explicit_geometry:
            continue
        normalized = dict(issue)
        normalized["start"] = round(start, 3)
        normalized["end"] = round(end, 3)
        normalized["safe_to_apply"] = True
        if explicit_empty:
            normalized["suggested_action"] = "full_green"
            normalized["suggested_regions_keyframes"] = []
        selected.append(normalized)
    return {
        "issues": selected,
        "meta": {"post_selection_explicit_repair_version": 1},
    }


def _post_selection_precision_prompt_allowed(qa_payload: dict[str, Any]) -> bool:
    """True when one bounded geometry-repair prompt is safe to request."""

    blockers = blocking_broll_issues(qa_payload)
    if not blockers:
        return False
    allowed = {"background_leak", "missing_material", "overtrimmed", "undertrimmed"}
    return all(
        not issue_is_fatal_broll_failure(issue)
        and _normalized_extraction_issue_type(issue.get("type")) in allowed
        for issue in blockers
    )


def _bounded_post_selection_exact_leak_omission(
    issue: dict[str, Any],
    hard_ad_start_sec: float | None,
) -> dict[str, Any] | None:
    """Turn one precisely timed short leak into a subtractive cleanup edit.

    Character edges can remain visible for slightly longer than background or
    subtitle flashes while an animated source cutout bounces across an
    otherwise valid panel. Omitting at most three seconds is still bounded,
    strictly subtractive, and followed by both the signed retained-duration
    gate and fresh final QA. Other leak classes keep the existing two-second
    ceiling. No edit may reach the authored hard-ad window.
    """

    issue_type = _normalized_extraction_issue_type(issue.get("type"))
    if issue_type not in {"background_leak", "character_leak", "subtitle_leak"}:
        return None
    try:
        start = float(issue.get("start") or 0.0)
        end = float(issue.get("end") or start)
    except (TypeError, ValueError):
        return None
    if hard_ad_start_sec is not None:
        if start >= hard_ad_start_sec - 1e-6:
            return None
        end = min(end, hard_ad_start_sec)
    max_duration_sec = 3.0 if issue_type == "character_leak" else 2.0
    if end <= start or end - start > max_duration_sec + 1e-9:
        return None
    return {
        **issue,
        "start": round(start, 3),
        "end": round(end, 3),
        "safe_to_apply": True,
        "suggested_action": "full_green",
        "suggested_regions_keyframes": [],
        "adjudication": "bounded_cleanup_exact_leak_omission",
    }


def _post_selection_cleanup_payload(
    qa_payload: dict[str, Any],
    hard_ad_start_sec: float | None,
    *,
    prefer_exact_omission: bool,
) -> dict[str, Any]:
    """Build one subtractive cleanup payload from fresh QA evidence.

    The first cleanup pass may try an exact contraction supplied by the
    reviewer.  If that same short leak survives fresh QA, a later cleanup pass
    must prefer the bounded full-green omission.  Otherwise the existing
    adjust-regions row occupies the same span key and silently prevents the
    omission helper from ever taking effect.
    """

    cleanup = _explicit_post_selection_repair_payload(
        qa_payload,
        hard_ad_start_sec,
    )
    cleanup["issues"] = [
        issue
        for issue in list(cleanup.get("issues") or [])
        if (
            _normalized_extraction_issue_type(issue.get("suggested_action"))
            == "full_green"
            or (
                _normalized_extraction_issue_type(issue.get("type"))
                in {"background_leak", "character_leak", "subtitle_leak"}
                and _normalized_extraction_issue_type(issue.get("suggested_action"))
                == "adjust_regions"
                and not prefer_exact_omission
            )
        )
    ]
    selected_spans = {
        (
            _normalized_extraction_issue_type(issue.get("type")),
            round(float(issue.get("start") or 0.0), 3),
            round(float(issue.get("end") or 0.0), 3),
        )
        for issue in list(cleanup.get("issues") or [])
    }
    for issue in blocking_broll_issues(qa_payload):
        omission = _bounded_post_selection_exact_leak_omission(
            issue,
            hard_ad_start_sec,
        )
        if omission is None:
            continue
        span_key = (
            _normalized_extraction_issue_type(omission.get("type")),
            round(float(omission.get("start") or 0.0), 3),
            round(float(omission.get("end") or 0.0), 3),
        )
        if span_key in selected_spans:
            continue
        cleanup["issues"].append(omission)
    return cleanup


def _render_post_selection_case(
    *,
    original_path: Path,
    source_plan: Path,
    output_video: Path,
    job_id: str,
) -> tuple[Path, Path]:
    run_process(
        [
            sys.executable,
            str(RUN_APPLY_FULL_VIDEO_PLAN),
            "--original",
            str(original_path),
            "--full-plan",
            str(source_plan),
            "--output",
            str(output_video),
        ],
        on_heartbeat=lambda: heartbeat_proven_extract(
            job_id,
            output_video.parent,
            original_path.stem,
        ),
    )
    sidecar = output_video.with_suffix(".plan.json")
    if not output_video.is_file() or not sidecar.is_file():
        raise RuntimeError("Post-selection render did not produce its video/plan pair.")
    return sidecar, output_video


def _preserve_post_selection_hard_ad_tail(
    *,
    source_plan: Path,
    repaired_plan: Path,
    hard_ad_start_sec: float | None,
) -> int:
    """Keep the already-authored hard-ad tail immutable across QA repairs.

    ``apply_full_video_qa_repairs`` writes an end marker at the end of every
    repair interval.  When a body finding is clipped exactly to the hard-ad
    boundary, that marker can replace the hash-bound keep row at the same
    timestamp.  The subsequent renderer then expands one blank frame into the
    protected tail and publication correctly fails closed.

    Post-selection repairs are allowed to change only the body.  Copying the
    protected rows from the previously rendered source plan is therefore the
    narrowest repair: it preserves the exact remixed product-window geometry
    that already passed the hard-ad contract and cannot add source B-roll.
    """

    if hard_ad_start_sec is None:
        return 0
    source_payload = json.loads(source_plan.read_text(encoding="utf-8"))
    repaired_payload = json.loads(repaired_plan.read_text(encoding="utf-8"))
    source_frames = [
        frame
        for frame in list(source_payload.get("frames") or [])
        if isinstance(frame, dict)
    ]
    repaired_frames = [
        frame
        for frame in list(repaired_payload.get("frames") or [])
        if isinstance(frame, dict)
    ]
    if not source_frames or not repaired_frames:
        raise RuntimeError("Post-selection hard-ad preservation requires frame plans.")
    boundary = float(hard_ad_start_sec)
    protected_rows = [
        json.loads(json.dumps(frame))
        for frame in source_frames
        if float(frame.get("time_sec") or 0.0) >= boundary - 1e-6
    ]
    if not protected_rows:
        # A rendered frame plan may begin on the first real frame after a
        # fractional boundary.  Preserve that cadence-aligned tail as long as
        # it is within the same 50 ms allowance used by plan_retains_hard_ad.
        after_boundary = [
            frame
            for frame in source_frames
            if float(frame.get("time_sec") or 0.0) > boundary
        ]
        if after_boundary:
            first_time = float(after_boundary[0].get("time_sec") or 0.0)
            if first_time - boundary <= 0.05 + 1e-6:
                protected_rows = [json.loads(json.dumps(frame)) for frame in after_boundary]
    if not protected_rows:
        raise RuntimeError("Source plan has no protected hard-ad tail to preserve.")
    body_rows = [
        frame
        for frame in repaired_frames
        if float(frame.get("time_sec") or 0.0) < boundary - 1e-6
    ]
    rows_by_time = {
        round(float(frame.get("time_sec") or 0.0), 6): frame
        for frame in body_rows + protected_rows
    }
    repaired_payload["frames"] = [rows_by_time[key] for key in sorted(rows_by_time)]
    for key in ("hard_ad_manifest_regions", "hard_ad_full_frame_preserved"):
        if key in source_payload:
            repaired_payload[key] = json.loads(json.dumps(source_payload[key]))
    staged = repaired_plan.with_name(
        f".{repaired_plan.name}.{uuid.uuid4().hex}.hard-ad-tail.tmp"
    )
    staged.write_text(
        json.dumps(repaired_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    staged.replace(repaired_plan)
    return len(protected_rows)


def _append_source_admissibility_report_arg(
    command: list[str],
    work_dir: Path,
    *,
    source_path: Path | None = None,
    hard_ad_start_sec: float | None = None,
) -> Path | None:
    if not _source_admissibility_preflight_enabled():
        return None
    if source_path is None:
        raise RuntimeError(
            "Source-admission preflight is enabled but no current source was supplied."
        )
    report, _payload = _require_current_source_admissibility_report(
        work_dir=work_dir,
        source_path=source_path,
        hard_ad_start_sec=hard_ad_start_sec,
    )
    command.extend(["--source-admissibility-report", str(report)])
    return report


def _apply_post_selection_repair(
    *,
    original_path: Path,
    source_plan: Path,
    repair_payload: dict[str, Any],
    negative_profile: Path | None,
    hard_ad_start_sec: float | None,
    output_stem: Path,
    job_id: str,
    source_admission_work_dir: Path,
) -> tuple[Path, Path] | None:
    issues = list(repair_payload.get("issues") or [])
    if not issues:
        return None
    repair_input = output_stem.with_suffix(".repair-input.json")
    repaired_plan = output_stem.with_suffix(".full-plan.json")
    repair_input.write_text(
        json.dumps(repair_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    command = [
        sys.executable,
        str(RUN_APPLY_FULL_VIDEO_QA_REPAIRS),
        "--original",
        str(original_path),
        "--full-plan",
        str(source_plan),
        "--qa",
        str(repair_input),
        "--output",
        str(repaired_plan),
    ]
    if negative_profile is not None and negative_profile.is_file():
        command.extend(["--negative-profile", str(negative_profile)])
    if hard_ad_start_sec is not None:
        command.extend(["--hard-ad-start-sec", f"{hard_ad_start_sec:.3f}"])
    # The deterministic repair applicator does not consume semantic evidence.
    # Its output is constrained against the hash-bound source-admission report
    # immediately below, before it can be rendered.  Only reviewer commands
    # receive --source-admissibility-report.
    repair_stdout = run_process(
        command,
        on_heartbeat=lambda: heartbeat_proven_extract(
            job_id,
            output_stem.parent,
            original_path.stem,
        ),
    )
    repair_result = json_payload_from_stdout(repair_stdout)
    changed = int(
        repair_result.get("changed_frames")
        or repair_result.get("changed_segments")
        or 0
    )
    if changed <= 0 or not repaired_plan.is_file():
        return None
    # Repairs are generated from reviewer findings and can be broader than the
    # source-admission clean islands.  Re-apply the hash-bound admission
    # contract before every post-selection render so a later recovery rung can
    # never resurrect dirty source material.  The original 1% inset is not
    # repeated, otherwise each bounded pass would progressively shrink crops.
    constrain_case_plan_to_admitted_source_segments(
        repaired_plan,
        work_dir=source_admission_work_dir,
        source_path=original_path,
        hard_ad_start_sec=hard_ad_start_sec,
        inset_admitted_regions=False,
        enforce_required_duration=False,
    )
    _preserve_post_selection_hard_ad_tail(
        source_plan=source_plan,
        repaired_plan=repaired_plan,
        hard_ad_start_sec=hard_ad_start_sec,
    )
    output_video = output_stem.with_suffix(".mp4")
    return _render_post_selection_case(
        original_path=original_path,
        source_plan=repaired_plan,
        output_video=output_video,
        job_id=job_id,
    )


def _run_post_selection_final_qa(
    *,
    original_path: Path,
    plan_path: Path,
    video_path: Path,
    work_dir: Path,
    hard_ad_start_sec: float | None,
    job_id: str,
    source_admission_work_dir: Path,
    mode: str = "final-qa",
    coarse_qa_path: Path | None = None,
) -> tuple[Path, dict[str, Any]]:
    command = [
        sys.executable,
        str(RUN_FULL_VIDEO_FINAL_QA),
        "--original",
        str(original_path),
        "--plan",
        str(plan_path),
        "--processed",
        str(video_path),
        "--work-dir",
        str(work_dir),
        "--mode",
        mode,
    ]
    if hard_ad_start_sec is not None:
        command.extend(["--hard-ad-start-sec", f"{hard_ad_start_sec:.3f}"])
    _append_source_admissibility_report_arg(
        command,
        source_admission_work_dir,
        source_path=original_path,
        hard_ad_start_sec=hard_ad_start_sec,
    )
    if coarse_qa_path is not None:
        command.extend(["--coarse-qa", str(coarse_qa_path)])
    stdout = run_process(
        command,
        on_heartbeat=lambda: heartbeat_proven_extract(
            job_id,
            work_dir,
            original_path.stem,
        ),
    )
    result = json_payload_from_stdout(stdout)
    qa_path = Path(str(result.get("qa") or ""))
    if not qa_path.is_file():
        raise RuntimeError("Post-selection QA did not produce a parsed report.")
    payload = json.loads(qa_path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise RuntimeError("Post-selection QA report is not an object.")
    if mode == "final-qa" and bool(payload.get("fallback")):
        warning = str(payload.get("warning") or payload.get("summary") or "provider unavailable")
        payload = {
            **payload,
            "pass": False,
            "summary": "Post-selection QA fallback is not release evidence.",
            "issues": [
                {
                    "start": 0.0,
                    "end": 0.0,
                    "severity": "high",
                    "type": "qa_timeout_risky_fallback",
                    "description": warning[:300],
                    "suggested_action": "manual_review",
                }
            ],
        }
    if mode == "final-qa":
        validate_case_plan_realizes_admitted_source_duration(
            plan_path,
            hard_ad_start_sec=hard_ad_start_sec,
            require_source_admission=True,
            source_path=original_path,
            source_admission_work_dir=source_admission_work_dir,
            validate_retained_duration=False,
        )
        payload = adjudicate_source_admissibility_qa(
            payload,
            plan_path=plan_path,
            hard_ad_start_sec=hard_ad_start_sec,
        )
    meta = dict(payload.get("meta") or {})
    meta["post_selection_evidence"] = {
        "version": 1,
        "plan": str(plan_path),
        "plan_sha256": _sha256_file(plan_path),
        "video": str(video_path),
        "video_sha256": _sha256_file(video_path),
    }
    payload["meta"] = meta
    qa_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return qa_path, payload


def _post_selection_repair_and_reqa(
    *,
    job_id: str,
    original_path: Path,
    run_dir: Path,
    case_plan: Path,
    case_video: Path,
    negative_profile: Path | None,
    hard_ad_start_sec: float | None,
    prior_qa_payload: dict[str, Any],
    force_rerender: bool,
    source_admission_work_dir: Path,
    require_source_admission: bool = True,
) -> tuple[Path, Path, Path, dict[str, Any]] | None:
    """Bind the final mutable sidecar to a fresh render and fresh QA.

    The ladder is finite: the established four repair stages, at most two
    subtractive cleanup passes, one optional multi-anchor quality restoration,
    then at most three final subtractive cleanup passes.  Every rendered stage
    receives fresh QA; only the single multi-anchor stage may add material.
    """

    admission_root = source_admission_work_dir
    explicit = _explicit_post_selection_repair_payload(
        prior_qa_payload,
        hard_ad_start_sec,
    )
    first_stem = run_dir / f"{case_video.stem}_post_selection_v1"
    repaired = _apply_post_selection_repair(
        original_path=original_path,
        source_plan=case_plan,
        repair_payload=explicit,
        negative_profile=negative_profile,
        hard_ad_start_sec=hard_ad_start_sec,
        output_stem=first_stem,
        job_id=job_id,
        source_admission_work_dir=admission_root,
    )
    if repaired is None:
        if not force_rerender:
            return None
        # Wrapper-level residue and negative-profile edits can make the
        # retained-duration evidence stale before this first fresh render.
        # Refresh it without applying the final duration gate: the bounded QA
        # ladder still needs a chance to restore admitted clean material.
        if require_source_admission:
            constrain_case_plan_to_admitted_source_segments(
                case_plan,
                work_dir=admission_root,
                source_path=original_path,
                hard_ad_start_sec=hard_ad_start_sec,
                inset_admitted_regions=False,
                enforce_required_duration=False,
            )
        plan_path, video_path = _render_post_selection_case(
            original_path=original_path,
            source_plan=case_plan,
            output_video=first_stem.with_suffix(".mp4"),
            job_id=job_id,
        )
    else:
        plan_path, video_path = repaired
    qa_path, qa_payload = _run_post_selection_final_qa(
        original_path=original_path,
        plan_path=plan_path,
        video_path=video_path,
        work_dir=run_dir / "final_qa_post_selection_v1",
        hard_ad_start_sec=hard_ad_start_sec,
        job_id=job_id,
        source_admission_work_dir=admission_root,
    )
    if bool(qa_payload.get("fallback")):
        return plan_path, video_path, qa_path, qa_payload

    # A real final-QA response often already contains exact keyframes.  Use
    # those coordinates directly; asking a second model pass to restate them
    # adds latency and can discard useful material.  Only request a dedicated
    # repair plan when the fresh reviewer found ordinary geometry problems but
    # did not provide an actionable edit.
    precision_source = qa_path
    precision = _explicit_post_selection_repair_payload(
        qa_payload,
        hard_ad_start_sec,
    )
    if not list(precision.get("issues") or []):
        if not _post_selection_precision_prompt_allowed(qa_payload):
            validate_case_plan_realizes_admitted_source_duration(
                plan_path,
                hard_ad_start_sec=hard_ad_start_sec,
                enforce_release_target=True,
                require_source_admission=require_source_admission,
                source_path=original_path if require_source_admission else None,
                source_admission_work_dir=(admission_root if require_source_admission else None),
                release_target_tolerance_sec=(
                    _final_qa_release_target_tolerance_sec(qa_payload)
                ),
            )
            return plan_path, video_path, qa_path, qa_payload
        repair_prompt_path, repair_prompt = _run_post_selection_final_qa(
            original_path=original_path,
            plan_path=plan_path,
            video_path=video_path,
            work_dir=run_dir / "repair_plan_post_selection_v2",
            hard_ad_start_sec=hard_ad_start_sec,
            job_id=job_id,
            source_admission_work_dir=admission_root,
            mode="repair-plan",
            coarse_qa_path=qa_path,
        )
        precision_source = repair_prompt_path
        precision = _explicit_post_selection_repair_payload(
            repair_prompt,
            hard_ad_start_sec,
            repair_plan_output=True,
        )
    second_stem = run_dir / f"{case_video.stem}_post_selection_v2"
    repaired_second = _apply_post_selection_repair(
        original_path=original_path,
        source_plan=plan_path,
        repair_payload=precision,
        negative_profile=negative_profile,
        hard_ad_start_sec=hard_ad_start_sec,
        output_stem=second_stem,
        job_id=job_id,
        source_admission_work_dir=admission_root,
    )
    if repaired_second is None:
        validate_case_plan_realizes_admitted_source_duration(
            plan_path,
            hard_ad_start_sec=hard_ad_start_sec,
            enforce_release_target=True,
            require_source_admission=require_source_admission,
            source_path=original_path if require_source_admission else None,
            source_admission_work_dir=(admission_root if require_source_admission else None),
            release_target_tolerance_sec=(
                _final_qa_release_target_tolerance_sec(qa_payload)
            ),
        )
        return plan_path, video_path, qa_path, qa_payload
    plan_path, video_path = repaired_second
    qa_path, qa_payload = _run_post_selection_final_qa(
        original_path=original_path,
        plan_path=plan_path,
        video_path=video_path,
        work_dir=run_dir / "final_qa_post_selection_v2",
        hard_ad_start_sec=hard_ad_start_sec,
        job_id=job_id,
        source_admission_work_dir=admission_root,
    )
    # One last exact-only pass handles layered findings: once missing material
    # is restored, the reviewer may finally see a subtitle strip or a loose
    # edge that was invisible in the greener prior render.  No new repair-plan
    # prompt is allowed here; absent concrete coordinates, release stays
    # blocked.
    third_precision = _explicit_post_selection_repair_payload(
        qa_payload,
        hard_ad_start_sec,
    )
    if not bool(qa_payload.get("pass")) and list(third_precision.get("issues") or []):
        third_stem = run_dir / f"{case_video.stem}_post_selection_v3"
        repaired_third = _apply_post_selection_repair(
            original_path=original_path,
            source_plan=plan_path,
            repair_payload=third_precision,
            negative_profile=negative_profile,
            hard_ad_start_sec=hard_ad_start_sec,
            output_stem=third_stem,
            job_id=job_id,
            source_admission_work_dir=admission_root,
        )
        if repaired_third is not None:
            third_source = qa_path
            plan_path, video_path = repaired_third
            qa_path, qa_payload = _run_post_selection_final_qa(
                original_path=original_path,
                plan_path=plan_path,
                video_path=video_path,
                work_dir=run_dir / "final_qa_post_selection_v3",
                hard_ad_start_sec=hard_ad_start_sec,
                job_id=job_id,
                source_admission_work_dir=admission_root,
            )
            third_meta = dict(qa_payload.get("meta") or {})
            third_meta["post_selection_exact_followup_source"] = str(third_source)
            qa_payload["meta"] = third_meta
            qa_path.write_text(
                json.dumps(qa_payload, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
    # A concrete follow-up can reveal a different, previously hidden edge but
    # still leave the final reviewer without coordinates.  Production replay
    # job_b7d773c4 demonstrated this shape: v3 correctly restored the missing
    # panels, then exposed two full-width boxes and one empty interval.  Do not
    # guess or waive those findings.  Permit exactly one last repair-plan call,
    # apply only its explicit source-timeline edits, and require another real
    # final QA.  Fatal/subtitle/character findings never enter this rung.
    if (
        not bool(qa_payload.get("pass"))
        and not bool(qa_payload.get("fallback"))
        and _post_selection_precision_prompt_allowed(qa_payload)
    ):
        # Prefer the exact coordinates already returned by the v3 final
        # reviewer.  Production job_b5949d31 showed that unconditionally asking
        # a second model to restate two actionable rectangles added roughly ten
        # minutes and could drift away from the evidence.  Request a dedicated
        # repair plan only when the final reviewer gave ordinary geometry
        # findings without executable coordinates.
        final_prompt_path = qa_path
        final_precision = _explicit_post_selection_repair_payload(
            qa_payload,
            hard_ad_start_sec,
        )
        if not list(final_precision.get("issues") or []):
            final_prompt_path, final_prompt = _run_post_selection_final_qa(
                original_path=original_path,
                plan_path=plan_path,
                video_path=video_path,
                work_dir=run_dir / "repair_plan_post_selection_v4",
                hard_ad_start_sec=hard_ad_start_sec,
                job_id=job_id,
                source_admission_work_dir=admission_root,
                mode="repair-plan",
                coarse_qa_path=qa_path,
            )
            final_precision = _explicit_post_selection_repair_payload(
                final_prompt,
                hard_ad_start_sec,
                repair_plan_output=True,
            )
        fourth_stem = run_dir / f"{case_video.stem}_post_selection_v4"
        repaired_fourth = _apply_post_selection_repair(
            original_path=original_path,
            source_plan=plan_path,
            repair_payload=final_precision,
            negative_profile=negative_profile,
            hard_ad_start_sec=hard_ad_start_sec,
            output_stem=fourth_stem,
            job_id=job_id,
            source_admission_work_dir=admission_root,
        )
        if repaired_fourth is not None:
            plan_path, video_path = repaired_fourth
            qa_path, qa_payload = _run_post_selection_final_qa(
                original_path=original_path,
                plan_path=plan_path,
                video_path=video_path,
                work_dir=run_dir / "final_qa_post_selection_v4",
                hard_ad_start_sec=hard_ad_start_sec,
                job_id=job_id,
                source_admission_work_dir=admission_root,
            )
            final_meta = dict(qa_payload.get("meta") or {})
            final_meta["post_selection_final_geometry_source"] = str(final_prompt_path)
            qa_payload["meta"] = final_meta
            qa_path.write_text(
                json.dumps(qa_payload, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
    def apply_cleanup_pass(
        cleanup_version: int,
        *,
        prefer_exact_omission: bool,
    ) -> bool:
        nonlocal plan_path, video_path, qa_path, qa_payload
        if bool(qa_payload.get("pass")) or bool(qa_payload.get("fallback")):
            return False
        cleanup = _post_selection_cleanup_payload(
            qa_payload,
            hard_ad_start_sec,
            prefer_exact_omission=prefer_exact_omission,
        )
        cleanup_stem = run_dir / f"{case_video.stem}_post_selection_v{cleanup_version}"
        repaired_cleanup = _apply_post_selection_repair(
            original_path=original_path,
            source_plan=plan_path,
            repair_payload=cleanup,
            negative_profile=negative_profile,
            hard_ad_start_sec=hard_ad_start_sec,
            output_stem=cleanup_stem,
            job_id=job_id,
            source_admission_work_dir=admission_root,
        )
        if repaired_cleanup is None:
            return False
        plan_path, video_path = repaired_cleanup
        qa_path, qa_payload = _run_post_selection_final_qa(
            original_path=original_path,
            plan_path=plan_path,
            video_path=video_path,
            work_dir=run_dir / f"final_qa_post_selection_v{cleanup_version}",
            hard_ad_start_sec=hard_ad_start_sec,
            job_id=job_id,
            source_admission_work_dir=admission_root,
        )
        return True

    # Restoring the last bounded material islands can reveal short transition
    # edges, followed by a subtitle/character edge that was hidden underneath.
    # Permit at most two cleanup-only passes and demand fresh QA after each.
    # Only exact omission or leak-crop contraction is admitted; missing/
    # overtrim geometry is excluded, so these rungs cannot resurrect source
    # characters, subtitles, gameplay, or broad dirty crops.
    for cleanup_index, cleanup_version in enumerate((5, 6)):
        if not apply_cleanup_pass(
            cleanup_version,
            prefer_exact_omission=cleanup_index > 0,
        ):
            break

    # A cleanup QA can finally describe widespread overtrim with multiple
    # independent timeline keyframes.  Apply that evidence once to raise the
    # result from a sparse minimum-only extraction to the release quality
    # target, then allow only bounded cleanup.  A one-keyframe long crop cannot
    # enter this rung, and every restored pixel is still constrained by the
    # signed source-admission segments and reviewed again.
    if not bool(qa_payload.get("pass")) and not bool(qa_payload.get("fallback")):
        quality_restore = _explicit_post_selection_repair_payload(
            qa_payload,
            hard_ad_start_sec,
        )
        quality_restore["issues"] = [
            issue
            for issue in list(quality_restore.get("issues") or [])
            if (
                _normalized_extraction_issue_type(issue.get("type"))
                in {"missing_material", "overtrimmed", "undertrimmed"}
                and len(list(issue.get("suggested_regions_keyframes") or [])) >= 2
            )
        ]
        quality_stem = run_dir / f"{case_video.stem}_post_selection_v7"
        repaired_quality = _apply_post_selection_repair(
            original_path=original_path,
            source_plan=plan_path,
            repair_payload=quality_restore,
            negative_profile=negative_profile,
            hard_ad_start_sec=hard_ad_start_sec,
            output_stem=quality_stem,
            job_id=job_id,
            source_admission_work_dir=admission_root,
        )
        if repaired_quality is not None:
            plan_path, video_path = repaired_quality
            qa_path, qa_payload = _run_post_selection_final_qa(
                original_path=original_path,
                plan_path=plan_path,
                video_path=video_path,
                work_dir=run_dir / "final_qa_post_selection_v7",
                hard_ad_start_sec=hard_ad_start_sec,
                job_id=job_id,
                source_admission_work_dir=admission_root,
            )
            for cleanup_index, cleanup_version in enumerate((8, 9, 10)):
                if not apply_cleanup_pass(
                    cleanup_version,
                    prefer_exact_omission=cleanup_index > 0,
                ):
                    break
    meta = dict(qa_payload.get("meta") or {})
    meta["post_selection_precision_source"] = str(precision_source)
    qa_payload["meta"] = meta
    qa_path.write_text(json.dumps(qa_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    validate_case_plan_realizes_admitted_source_duration(
        plan_path,
        hard_ad_start_sec=hard_ad_start_sec,
        enforce_release_target=True,
        require_source_admission=require_source_admission,
        source_path=original_path if require_source_admission else None,
        source_admission_work_dir=(admission_root if require_source_admission else None),
        release_target_tolerance_sec=(
            _final_qa_release_target_tolerance_sec(qa_payload)
        ),
    )
    return plan_path, video_path, qa_path, qa_payload


def _merge_timeline_intervals(
    intervals: list[tuple[float, float]],
) -> list[tuple[float, float]]:
    merged: list[tuple[float, float]] = []
    for start, end in sorted(intervals):
        if end <= start:
            continue
        if merged and start <= merged[-1][1] + 1e-6:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def admission_geometry_extract_verdict(
    admission: dict[str, Any],
) -> dict[str, object]:
    """Decide whether signed admission geometry can replace AI planning.

    This is intentionally stricter than source admission itself: enough of the
    admitted timeline must have boundary-anchored, high-confidence rectangles
    to meet the same release-coverage target used by the final plan validator.
    """

    if admission.get("admissible") is not True:
        return {"ok": False, "reason": "source is not admissible"}
    if list(admission.get("blockingReasons") or []):
        return {"ok": False, "reason": "source admission still has blockers"}
    try:
        required_sec = max(0.0, float(admission.get("requiredCleanBrollSec") or 0.0))
        content_end = max(0.0, float(admission.get("contentEndSec") or 0.0))
    except (TypeError, ValueError):
        return {"ok": False, "reason": "source admission duration is invalid"}

    clean_intervals: list[tuple[float, float]] = []
    for raw in list(admission.get("cleanSegments") or []):
        if not isinstance(raw, dict):
            continue
        try:
            start = max(0.0, float(raw.get("start") or 0.0))
            end = min(content_end, float(raw.get("end") or start))
        except (TypeError, ValueError):
            continue
        if end - start >= 0.25:
            clean_intervals.append((start, end))
    clean_intervals = _merge_timeline_intervals(clean_intervals)
    candidate_sec = sum(end - start for start, end in clean_intervals)
    target_sec = max(required_sec, candidate_sec * REMIX_SOURCE_RELEASE_COVERAGE_RATIO)
    if not clean_intervals or target_sec <= 0.0:
        return {"ok": False, "reason": "source admission has no usable clean timeline"}

    geometry_intervals: list[tuple[float, float]] = []
    eligible_segments = 0
    for raw in list(admission.get("segmentEvidence") or []):
        if not isinstance(raw, dict):
            continue
        try:
            start = max(0.0, float(raw.get("start") or 0.0))
            end = min(content_end, float(raw.get("end") or start))
            confidence = int(raw.get("geometryConfidence") or 0)
        except (TypeError, ValueError):
            continue
        keyframes = [
            item
            for item in list(raw.get("regionsKeyframes") or [])
            if isinstance(item, dict)
            and any(
                normalize_source_geometry_region(region) is not None
                for region in list(item.get("regionsNorm") or [])
            )
        ]
        if (
            raw.get("autoGeometryReady") is not True
            or confidence < REMIX_SOURCE_GEOMETRY_MIN_CONFIDENCE
            or len(keyframes) < 2
            or end - start < 0.25
        ):
            continue
        if not any(
            clean_start - 1e-6 <= start and end <= clean_end + 1e-6
            for clean_start, clean_end in clean_intervals
        ):
            continue
        geometry_intervals.append((start, end))
        eligible_segments += 1
    geometry_intervals = _merge_timeline_intervals(geometry_intervals)
    geometry_sec = sum(end - start for start, end in geometry_intervals)
    ok = geometry_sec + 1e-6 >= target_sec
    return {
        "ok": ok,
        "reason": (
            ""
            if ok
            else (
                f"only {geometry_sec:.3f}s of signed geometry is available; "
                f"{target_sec:.3f}s is required"
            )
        ),
        "candidateCleanSec": round(candidate_sec, 3),
        "requiredCleanSec": round(required_sec, 3),
        "releaseTargetSec": round(target_sec, 3),
        "signedGeometrySec": round(geometry_sec, 3),
        "eligibleSegments": eligible_segments,
    }


def _local_static_panel_green_qa_is_safe(
    admission: dict[str, Any],
    green_report: Any,
) -> bool:
    """Treat intrinsic text as advisory only for the bounded local detector."""

    return bool(
        str(admission.get("reviewMethod") or "")
        == "deterministic_static_panel_v1"
        and green_report.middle_subtitle_spans
        and not green_report.leak_spans
        and not green_report.subtitle_spans
        and not green_report.caption_keep_rects
        and not green_report.giant_motion_spans
    )


def run_admission_geometry_extract(
    job_id: str,
    original_path: Path,
    work_dir: Path,
    row: Any,
) -> dict[str, Any]:
    """Render a precise case from already signed source geometry, with no AI."""

    hard_ad_start_sec = _hard_ad_start_for_visual_qa(
        job_id,
        row,
        original_path,
        work_dir,
    )
    if (
        hard_ad_start_sec is not None
        and not hard_ad_remix_uses_extracted_broll_only(work_dir)
    ):
        raise RuntimeError(
            "adaptive local extract does not support this hard-ad visual strategy"
        )
    report_path, admission = _require_current_source_admissibility_report(
        work_dir=work_dir,
        source_path=original_path,
        hard_ad_start_sec=hard_ad_start_sec,
    )
    verdict = admission_geometry_extract_verdict(admission)
    if not verdict.get("ok"):
        raise RuntimeError(str(verdict.get("reason") or "signed geometry is incomplete"))

    update_job(job_id, {"phase": "Local B-roll Extract", "progress": 10})
    run_dir = work_dir / "adaptive_local" / job_id
    run_dir.mkdir(parents=True, exist_ok=True)
    content_end = float(admission.get("contentEndSec") or 0.0)
    authored_plan = run_dir / f"{job_id}_admission_geometry.plan.json"
    authored_plan.write_text(
        json.dumps(
            {
                "frames": [
                    {
                        "time_sec": 0.0,
                        "action": "full_green",
                        "confidence": 100.0,
                        "regions_norm": [],
                        "bbox_norm": None,
                        "notes": "adaptive local extract seed",
                        "safe_fallback": "",
                    },
                    {
                        "time_sec": round(content_end, 3),
                        "action": "full_green",
                        "confidence": 100.0,
                        "regions_norm": [],
                        "bbox_norm": None,
                        "notes": "adaptive local extract terminal marker",
                        "safe_fallback": "",
                    },
                ],
                "adaptive_local_extract": {
                    "version": 1,
                    "sourceAdmissionReport": str(report_path),
                    "verdict": verdict,
                },
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    constrain_case_plan_to_admitted_source_segments(
        authored_plan,
        work_dir=work_dir,
        source_path=original_path,
        hard_ad_start_sec=hard_ad_start_sec,
    )
    restored_hard_ad_rows = _restore_extracted_hard_ad_regions(
        case_plan=authored_plan,
        work_dir=work_dir,
        original_path=original_path,
        job_id=job_id,
        row=row,
        hard_ad_start_sec=hard_ad_start_sec,
    )
    pixel_refinement = refine_broll_plan_regions(
        source=original_path,
        plan_path=authored_plan,
        protected_start_sec=hard_ad_start_sec,
    )
    validate_case_plan_realizes_admitted_source_duration(
        authored_plan,
        hard_ad_start_sec=hard_ad_start_sec,
        enforce_release_target=True,
        require_source_admission=True,
        source_path=original_path,
        source_admission_work_dir=work_dir,
    )

    case_plan, case_video = _render_post_selection_case(
        original_path=original_path,
        source_plan=authored_plan,
        output_video=run_dir / f"{job_id}_admission_geometry_case.mp4",
        job_id=job_id,
    )
    extract_ok, extract_note = validate_case_only_not_empty(case_plan, case_video)
    if not extract_ok:
        raise RuntimeError(extract_note)
    retained_sec = validate_case_plan_realizes_admitted_source_duration(
        case_plan,
        hard_ad_start_sec=hard_ad_start_sec,
        enforce_release_target=True,
        require_source_admission=True,
        source_path=original_path,
        source_admission_work_dir=work_dir,
    )
    green_report = detect_green_contamination(case_video, case_plan)
    # The deterministic detector has already proven that every admitted rect
    # is a temporally stable upper source card and clamps it above the known
    # dialogue-caption band.  In that narrowly bounded case, green QA's
    # generic middle-text heuristic may legitimately see words inside a UI,
    # diagram, or article screenshot.  Keep that signal in the audit payload,
    # but do not spend an AI call merely to relabel intrinsic panel text.
    local_middle_text_only = _local_static_panel_green_qa_is_safe(
        admission,
        green_report,
    )
    green_release_ok = green_report.ok or local_middle_text_only
    if not green_release_ok or "skipped" in green_report.note.casefold():
        raise RuntimeError(
            "local B-roll safety check needs AI review: " + green_report.note
        )
    _residue_ok, residue_note, residue_payload = detect_background_residue_in_composite(
        case_plan,
        original_path,
    )
    if "skipped" in residue_note.casefold() or int(residue_payload.get("repair_grade") or 0) > 0:
        raise RuntimeError(
            "local B-roll background check needs AI review: " + residue_note
        )

    green_payload = green_report.payload()
    green_payload["raw_ok"] = bool(green_payload.get("ok"))
    green_payload["ok"] = green_release_ok
    green_payload["middle_subtitle_enforcement"] = (
        "advisory_local_static_panel_proof"
        if local_middle_text_only
        else "enforced"
    )
    final_qa_summary = {
        "pass": True,
        "summary": (
            "Signed source geometry was rendered locally and passed deterministic "
            "coverage, green-screen, and background-residue checks."
        ),
        "issues": [],
        "providerReview": False,
        "deterministicOnly": True,
        "humanReviewRecommended": True,
    }
    precise_report = run_dir / f"{job_id}_v1_precise_report.json"
    report_payload = {
        "version": 1,
        "run_dir": str(run_dir),
        "mode": "adaptive_local_signed_geometry",
        "ai_policy": remix_ai_policy_snapshot(),
        "source_admission": verdict,
        "pixel_region_refinement": pixel_refinement,
        "green_screen_qa": green_payload,
        "background_residue_qa": residue_payload,
        "retained_clean_broll_sec": round(retained_sec, 3),
        "restored_hard_ad_rows": restored_hard_ad_rows,
        "artifacts": {
            "selected_plan": str(case_plan),
            "selected_video": str(case_video),
            "plan_v4": str(case_plan),
            "video_v4": str(case_video),
            "source_admissibility": str(report_path),
        },
        "final_qa_summary": final_qa_summary,
        "gate_result": {
            "release_ready": True,
            "reason": final_qa_summary["summary"],
            "deterministic_only": True,
            "human_review_recommended": True,
        },
    }
    precise_report.write_text(
        json.dumps(report_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return {
        "report": str(precise_report),
        "original": str(original_path),
        "plan": str(case_plan),
        "video": str(case_video),
        "negative_profile": None,
        "run_dir": str(run_dir),
        "final_qa_pass": True,
        "final_qa_warning": "",
        "terminal_no_broll_delivery": False,
        "adaptive_local_extract": True,
    }


def run_adaptive_extract(
    job_id: str,
    original_path: Path,
    work_dir: Path,
    row: Any,
) -> dict[str, Any]:
    """Use no-AI signed geometry first, escalating uncertain sources to AI."""

    if not adaptive_geometry_extract_enabled():
        return run_proven_extract(job_id, original_path, work_dir, row)
    try:
        return run_admission_geometry_extract(job_id, original_path, work_dir, row)
    except Exception as exc:
        if job_was_paused(job_id, exc):
            raise
        print(
            "[adaptive-extract] signed local geometry was not sufficient; "
            f"escalating to Flash/Pro review: {exc}",
            flush=True,
        )
        update_job(
            job_id,
            {
                "phase": "AI B-roll Review",
                "progress": 10,
                "error_message": None,
            },
        )
        return run_proven_extract(job_id, original_path, work_dir, row)


def run_proven_extract(
    job_id: str,
    original_path: Path,
    work_dir: Path,
    row: Any | None = None,
) -> dict[str, str]:
    extract_root = work_dir / "proven_runtime"
    extract_root.mkdir(parents=True, exist_ok=True)
    update_job(job_id, {"phase": "Precise Extract", "progress": 8})
    run_dir = extract_root / job_id
    command = [
        sys.executable,
        str(RUN_PROVEN_PIPELINE),
        "extract",
        "--original",
        str(original_path),
        "--work-dir",
        str(extract_root),
        "--tag",
        job_id,
        "--planner-temperature",
        str(PROVEN_PLANNER_TEMPERATURE),
        "--reviewer-temperature",
        str(PROVEN_REVIEWER_TEMPERATURE),
        "--director-mode",
        str(PROVEN_DIRECTOR_MODE),
        "--model",
        str(PROVEN_LLM_MODEL),
        "--fallback-models",
        str(PROVEN_LLM_FALLBACK_MODELS),
        "--director-sample-every-sec",
        str(PROVEN_DIRECTOR_SAMPLE_EVERY_SEC),
        "--director-clip-radius-sec",
        str(PROVEN_DIRECTOR_CLIP_RADIUS_SEC),
        "--director-max-workers",
        str(PROVEN_DIRECTOR_MAX_WORKERS),
        "--max-risk-points",
        str(PROVEN_MAX_RISK_POINTS),
        "--timeline-chunk-sec",
        str(PROVEN_TIMELINE_CHUNK_SEC),
    ]
    hard_ad_start_sec = (
        _hard_ad_start_for_visual_qa(job_id, row, original_path, work_dir)
        if row is not None
        else None
    )
    if hard_ad_start_sec is not None:
        command.extend(["--hard-ad-start-sec", f"{hard_ad_start_sec:.3f}"])
    _append_source_admissibility_report_arg(
        command,
        work_dir,
        source_path=original_path,
        hard_ad_start_sec=hard_ad_start_sec,
    )
    # Do not pass subtitle exception windows. The precise orchestrator keeps
    # the legacy flag parseable but normalizes it away under zero-tolerance
    # extraction policy.
    stdout = run_process(
        command,
        on_heartbeat=lambda: heartbeat_proven_extract(job_id, run_dir, original_path.stem),
        heartbeat_sec=4.0,
    )
    payload = json_payload_from_stdout(stdout)
    report_path = Path(str(payload.get("report") or ""))
    if not report_path.exists():
        raise RuntimeError("Proven extract report was not generated.")
    report_payload = json.loads(report_path.read_text(encoding="utf-8"))
    artifacts = report_payload.get("artifacts") or {}
    full_plan_v4 = Path(str(artifacts.get("selected_plan") or artifacts.get("plan_v4") or ""))
    case_video = Path(str(artifacts.get("selected_video") or artifacts.get("video_v4") or ""))
    derived_case_plan = case_video.with_suffix(".plan.json") if str(case_video) else Path("")
    case_plan = derived_case_plan if derived_case_plan.exists() else full_plan_v4
    negative_profile = Path(str(artifacts.get("negative_profile") or ""))
    if not case_plan.exists() or not case_video.exists():
        raise RuntimeError("Proven extract did not produce the expected precise plan/video artifacts.")
    case_plan_reset_from_selected = False
    if full_plan_v4.exists() and full_plan_v4.resolve() != case_plan.resolve():
        _reset_case_plan_from_selected_full_plan(full_plan_v4, case_plan)
        case_plan_reset_from_selected = True
    wrapper_plan_sha_before = _sha256_file(case_plan)
    admission_omitted = constrain_case_plan_to_admitted_source_segments(
        case_plan,
        work_dir=work_dir,
        source_path=original_path,
        hard_ad_start_sec=hard_ad_start_sec,
    )
    if admission_omitted:
        print(
            "[proven-extract] source suitability preflight omitted "
            f"{admission_omitted} non-admitted keep row(s)",
            flush=True,
        )
    if _sha256_file(case_plan) != wrapper_plan_sha_before:
        # The admission contract may have supplied high-confidence geometry
        # to an all-green planner result. Every pixel diagnostic below must
        # inspect a render of that *new* executable plan; checking the stale
        # selected video made valid recovery look like a zero-second extract
        # and failed before the bounded fresh-QA ladder could run.
        case_plan, case_video = _render_post_selection_case(
            original_path=original_path,
            source_plan=case_plan,
            output_video=case_video.with_name(
                f"{case_video.stem}_source_admission_seeded.mp4"
            ),
            job_id=job_id,
        )
    extract_ok, extract_note = validate_case_only_not_empty(case_plan, case_video)
    if not extract_ok:
        raise RuntimeError(extract_note)
    residue_ok, residue_note, residue_payload = detect_background_residue_in_composite(case_plan, original_path)
    residue_spans = [
        (float(span[0]), float(span[1]))
        for span in (residue_payload.get("repair_spans") or [])
    ]
    # Green-screen contamination gate (operator request): scan the case video
    # against its plan for non-green content where green is expected (leaks),
    # source-caption carriage in kept rects, and giant keeps. Enforced spans
    # ride the same repair pipe as the residue detector — compose re-reads the
    # repaired plan, so plan-level greening fixes the final output even though
    # the case mp4 artifact itself is not re-rendered.
    green_report = detect_green_contamination(case_video, case_plan)
    print(f"[proven-extract] {green_report.note}", flush=True)
    selected_final_qa_summary = (
        report_payload.get("final_qa_summary")
        or report_payload.get("final_qa_v4_summary")
        or {}
    )
    advisory_intrinsic_text = _dual_review_supports_advisory_middle_text(
        case_plan,
        dict(selected_final_qa_summary),
    )
    green_payload = green_report.payload()
    green_payload["middle_subtitle_enforcement"] = (
        "advisory_dual_semantic_review"
        if advisory_intrinsic_text
        else "enforced"
    )
    green_payload["caption_keep_enforcement"] = (
        "advisory_dual_semantic_review"
        if advisory_intrinsic_text
        else "enforced"
    )
    report_payload["green_screen_qa"] = green_payload
    # Persist immediately — the only other write-back sits in the
    # forced-delivery branch, so passing runs would drop the payload.
    try:
        report_path.write_text(json.dumps(report_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass
    # Source subtitles are zero-tolerance extraction contaminants. Do not
    # suppress green-QA findings merely because the negative profile already
    # recognized a caption band.
    green_spans = green_repair_spans(
        green_report,
        include_middle_subtitles=not advisory_intrinsic_text,
    )
    if advisory_intrinsic_text and (
        green_report.middle_subtitle_spans or green_report.caption_keep_rects
    ):
        print(
            "[proven-extract] retained ambiguous intrinsic-text panels for fresh QA "
            "after source-admission + selected-final-QA corroboration",
            flush=True,
        )
    # Rect-level surgery first (caption keeps / moving giant keeps) — the
    # span pipe below would green legitimate panels sharing those windows.
    green_removals = _green_rect_removals_for_release(
        green_report,
        advisory_intrinsic_text=advisory_intrinsic_text,
    )
    rect_removed = apply_green_qa_rect_removals_to_plan(case_plan, green_removals)
    if rect_removed:
        print(f"[proven-extract] removed {rect_removed} caption/giant-motion keep row(s) from plan (green-qa)", flush=True)
    coverage_guards: list[dict[str, Any]] = []
    audit_checkpoint = case_plan.with_suffix(".pre_release_guard_audit.json")
    audit_checkpoint.write_bytes(case_plan.read_bytes())
    audit_repaired = apply_dense_audit_repairs_to_plan(
        case_plan,
        Path(str(report_payload.get("run_dir") or report_path.parent)),
        extra_spans=residue_spans + green_spans,
        include_dense_summary=False,
    )
    audit_guard_restored = False
    if audit_repaired:
        guard = _restore_release_coverage_checkpoint_if_regressed(
            case_plan,
            audit_checkpoint,
            hard_ad_start_sec=hard_ad_start_sec,
            source_path=original_path,
            source_admission_work_dir=work_dir,
        )
        guard["stage"] = "audit_residue_green_spans"
        guard["attemptedChanges"] = audit_repaired
        coverage_guards.append(guard)
        audit_guard_restored = bool(guard["restored"])
        if audit_guard_restored:
            print(
                "[proven-extract] rolled back broad audit/residue repair: "
                "release-quality B-roll coverage would regress below target",
                flush=True,
            )
    if audit_repaired and not audit_guard_restored:
        print(f"[proven-extract] applied {audit_repaired} background_leak repair(s) to plan (audit + residue + green-qa)", flush=True)
    if "warning" in residue_note:
        print(f"[proven-extract] {residue_note}", flush=True)
    stabilize_checkpoint = case_plan.with_suffix(".pre_release_guard_stabilize.json")
    stabilize_checkpoint.write_bytes(case_plan.read_bytes())
    stabilize_stats = _stabilize_plan_regions(
        case_plan,
        negative_profile if negative_profile.exists() else None,
        source_path=original_path,
    )
    stabilize_guard_restored = False
    if any(stabilize_stats.values()):
        guard = _restore_release_coverage_checkpoint_if_regressed(
            case_plan,
            stabilize_checkpoint,
            hard_ad_start_sec=hard_ad_start_sec,
            source_path=original_path,
            source_admission_work_dir=work_dir,
        )
        guard["stage"] = "stabilize_regions"
        guard["attemptedChanges"] = dict(stabilize_stats)
        coverage_guards.append(guard)
        stabilize_guard_restored = bool(guard["restored"])
        if stabilize_guard_restored:
            print(
                "[proven-extract] rolled back plan stabilization: "
                "release-quality B-roll coverage would regress below target",
                flush=True,
            )
    if any(stabilize_stats.values()) and not stabilize_guard_restored:
        print(
            "[proven-extract] plan stabilization: "
            f"{stabilize_stats['merged']} panel merge(s), {stabilize_stats['filled']} gap fill(s), "
            f"{stabilize_stats['dropped']} isolated region(s) dropped",
            flush=True,
        )
    clamp_checkpoint = case_plan.with_suffix(".pre_release_guard_negative_clamp.json")
    clamp_checkpoint.write_bytes(case_plan.read_bytes())
    final_clamp_count, final_clamp_note, final_clamp_payload = apply_final_negative_profile_clamp_to_plan(
        case_plan,
        negative_profile if negative_profile.exists() else None,
        source_path=original_path,
    )
    if final_clamp_count:
        guard = _restore_release_coverage_checkpoint_if_regressed(
            case_plan,
            clamp_checkpoint,
            hard_ad_start_sec=hard_ad_start_sec,
            source_path=original_path,
            source_admission_work_dir=work_dir,
        )
        guard["stage"] = "negative_profile_clamp"
        guard["attemptedChanges"] = final_clamp_count
        coverage_guards.append(guard)
        if guard["restored"]:
            print(
                "[proven-extract] rolled back negative-profile clamp: "
                "release-quality B-roll coverage would regress below target",
                flush=True,
            )
    if final_clamp_count or "warning" in final_clamp_note:
        print(f"[proven-extract] {final_clamp_note}", flush=True)
    passthrough_count, subtitle_omission_count = _apply_subtitle_passthrough_identity_policy(
        case_plan, row, work_dir, negative_profile if negative_profile.exists() else None
    )
    if passthrough_count or subtitle_omission_count:
        print(
            f"[proven-extract] subtitle zero-tolerance: "
            f"{subtitle_omission_count} legacy passthrough window(s) omitted",
            flush=True,
        )
    restored_hard_ad_rows = _restore_extracted_hard_ad_regions(
        case_plan=case_plan,
        work_dir=work_dir,
        original_path=original_path,
        job_id=job_id,
        row=row,
        hard_ad_start_sec=hard_ad_start_sec,
    )
    if restored_hard_ad_rows:
        print(
            "[proven-extract] restored "
            f"{restored_hard_ad_rows} hash-bound hard-ad B-roll plan row(s)",
            flush=True,
        )
    pixel_refinement = refine_broll_plan_regions(
        source=original_path,
        plan_path=case_plan,
        protected_start_sec=hard_ad_start_sec,
    )
    if int(pixel_refinement.get("changed") or 0) > 0:
        report_payload["pixel_region_refinement"] = pixel_refinement
        print(
            "[proven-extract] pixel-boundary refinement replaced "
            f"{pixel_refinement['changed']} broad semantic region(s) with proven card bounds",
            flush=True,
        )
    if coverage_guards:
        report_payload["wrapper_release_coverage_guards"] = coverage_guards
    final_qa_summary = selected_final_qa_summary
    gate_result = report_payload.get("gate_result") or {
        "release_ready": bool(final_qa_summary.get("pass")),
        "reason": str(final_qa_summary.get("summary") or "").strip(),
    }
    wrapper_plan_changed = (
        case_plan_reset_from_selected
        or _sha256_file(case_plan) != wrapper_plan_sha_before
    )
    if wrapper_plan_changed or not bool(final_qa_summary.get("pass")):
        post_selection = _post_selection_repair_and_reqa(
            job_id=job_id,
            original_path=original_path,
            run_dir=Path(str(report_payload.get("run_dir") or report_path.parent)),
            case_plan=case_plan,
            case_video=case_video,
            negative_profile=negative_profile if negative_profile.exists() else None,
            hard_ad_start_sec=hard_ad_start_sec,
            prior_qa_payload=dict(final_qa_summary),
            force_rerender=wrapper_plan_changed,
            source_admission_work_dir=work_dir,
        )
        if post_selection is not None:
            case_plan, case_video, post_selection_qa_path, final_qa_summary = post_selection
            gate_result = {
                "release_ready": bool(final_qa_summary.get("pass")),
                "reason": str(final_qa_summary.get("summary") or "").strip(),
                "post_selection_revalidated": True,
                "post_selection_plan_sha256": _sha256_file(case_plan),
                "post_selection_video_sha256": _sha256_file(case_video),
            }
            artifacts = dict(report_payload.get("artifacts") or {})
            artifacts.update(
                {
                    "selected_plan": str(case_plan),
                    "selected_video": str(case_video),
                    "selected_final_qa": str(post_selection_qa_path),
                }
            )
            report_payload["artifacts"] = artifacts
            report_payload["final_qa_summary"] = final_qa_summary
            report_payload["gate_result"] = gate_result
            report_path.write_text(
                json.dumps(report_payload, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
    decision = resolve_extraction_release_decision(gate_result, final_qa_summary)
    blocking_extraction_issues = decision["blocking_issues"]
    creator_identity_blocked = decision["creator_identity_blocked"]
    terminal_no_broll = decision["terminal_no_broll"]
    broll_quality_blocked = decision["broll_quality_blocked"]
    if creator_identity_blocked:
        reason = "Source-creator profile, handle, Follow prompt, or creator end card remains in visual QA."
        report_payload["gate_result"] = {
            **dict(gate_result),
            "release_ready": False,
            "forced_delivery": False,
            "creator_identity_blocked": True,
            "reason": reason,
        }
        try:
            report_path.write_text(json.dumps(report_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass
        raise CreatorContaminationError(reason)

    qa_warning = ""
    if not bool(gate_result.get("release_ready")):
        issues = list(final_qa_summary.get("issues") or [])
        reason = str(gate_result.get("reason") or final_qa_summary.get("summary") or "").strip()
        qa_warning = reason or f"Final QA gate reported {len(issues)} issue(s)."
        gate_result = apply_non_extraction_release_compatibility(
            dict(gate_result),
            qa_warning,
            broll_quality_blocked=broll_quality_blocked,
            creator_identity_blocked=creator_identity_blocked,
            terminal_no_broll=terminal_no_broll,
        )
        try:
            report_payload["gate_result"] = gate_result
            report_path.write_text(json.dumps(report_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass
    if broll_quality_blocked:
        reason = str(gate_result.get("reason") or "").strip() or broll_quality_block_reason(
            {"issues": blocking_extraction_issues}
        )
        raise RuntimeError(reason or "B-roll extraction QA blocked release.")
    if not bool(gate_result.get("release_ready")):
        raise RuntimeError(
            str(gate_result.get("reason") or qa_warning or "Precise extraction QA blocked release.")
        )
    if terminal_no_broll:
        print(
            "[proven-extract] terminal no-B-roll delivery: shipping the main video "
            f"with zero B-roll ({int(gate_result.get('terminal_no_broll_stripped_units') or 0)} unit(s) stripped)",
            flush=True,
        )
    return {
        "report": str(report_path),
        "original": str(original_path),
        "plan": str(case_plan),
        "video": str(case_video),
        "negative_profile": str(negative_profile) if negative_profile.exists() else None,
        "run_dir": str(report_payload.get("run_dir") or report_path.parent),
        "final_qa_pass": bool(final_qa_summary.get("pass")),
        "final_qa_warning": qa_warning,
        "terminal_no_broll_delivery": terminal_no_broll,
        "negative_profile_final_clamp": final_clamp_payload,
    }


def choose_character_assets(selected_character_ids: list[str]) -> tuple[str, str]:
    aliases = {
        "stewie": "stewie_clean",
        "peter": "peter_clean",
    }
    registry = {item["id"]: item for item in CHARACTER_OPTIONS}
    if CHARACTER_UPLOADS_INDEX.exists():
        try:
            payload = json.loads(CHARACTER_UPLOADS_INDEX.read_text(encoding="utf-8"))
            custom_items = payload.get("characters") if isinstance(payload, dict) else payload
            for item in custom_items or []:
                if not isinstance(item, dict):
                    continue
                character_id = str(item.get("id") or "")
                asset_path = Path(str(item.get("asset_path") or ""))
                slot = str(item.get("slot") or "")
                if character_id and slot in {"left", "right"} and asset_path.exists():
                    registry[character_id] = {
                        "id": character_id,
                        "slot": slot,
                        "asset_path": str(asset_path),
                    }
        except Exception:
            pass
    normalized_ids = [aliases.get(str(item), str(item)) for item in selected_character_ids]
    selected = [registry[item] for item in normalized_ids if item in registry]
    left_fallback = registry.get("stewie_clean") or next((item for item in CHARACTER_OPTIONS if item.get("slot") == "left"), CHARACTER_OPTIONS[0])
    right_fallback = registry.get("peter_clean") or next((item for item in CHARACTER_OPTIONS if item.get("slot") == "right"), CHARACTER_OPTIONS[-1])
    left = next((item for item in selected if item["slot"] == "left"), left_fallback)
    right = next((item for item in selected if item["slot"] == "right"), right_fallback)
    return str(left["asset_path"]), str(right["asset_path"])


def character_safe_subtitle_position(row: Any, subtitle_position: str | None) -> str:
    normalized = str(subtitle_position or "bottom").strip().lower()
    if normalized == "none":
        return "none"
    if normalized not in {"bottom", "center", "safe"}:
        normalized = "bottom"
    project_mode = str(_row_value(row, "project_mode") or "growth").strip().lower()
    if project_mode != "ad" and normalized == "bottom":
        return "safe"
    return normalized


def render_subtitles(
    job_id: str,
    row,
    work_dir: Path,
    base_video_path: Path,
    negative_profile_path: Path | None = None,
    variant_profile: dict[str, Any] | None = None,
    track_path_override: Path | None = None,
) -> Path:
    template_id = profile_subtitle_template(row["subtitle_template_id"], variant_profile)
    profile_position = profile_subtitle_position(str(row["subtitle_position"] or "bottom"), variant_profile)
    subtitle_position = character_safe_subtitle_position(row, profile_position)
    if subtitle_position == "none":
        return base_video_path

    track_path = track_path_override or subtitle_track_path_for_job(work_dir)
    frames_dir = subtitle_frames_dir_for_job(work_dir)
    output_path = subtitled_video_path_for_job(work_dir, job_id, template_id)

    update_job(
        job_id,
        {
            "status": "PROCESSING",
            "phase": "Subtitle Render",
            "progress": 97,
            "final_path": str(base_video_path),
            "preview_url": f"/api/jobs/{job_id}/download",
            "error_message": None,
        },
    )

    if not _subtitle_track_has_segments(track_path):
        if track_path_override is not None:
            return base_video_path
        ensured_track = ensure_subtitle_track(job_id, row, work_dir)
        if ensured_track is None or not _subtitle_track_has_segments(ensured_track):
            return base_video_path
        track_path = ensured_track

    track_path = _maybe_rewrite_subtitle_track_for_variant(
        source_track=track_path,
        output_track=track_path,
        row=row,
        parent_row=None,
        variant_profile=variant_profile,
    )

    payload = json.loads(track_path.read_text(encoding="utf-8"))
    handles = source_identity_handles(row)
    if handles:
        assert_segments_have_no_forbidden_source_author_mentions(
            payload.get("segments") or [],
            handles=handles,
            context="final subtitle track",
        )
    if not payload.get("segments"):
        return base_video_path

    run_process(
        [
            sys.executable,
            str(BURN_SUBTITLES),
            "--input",
            str(base_video_path),
            "--track",
            str(track_path),
            "--output",
            str(output_path),
            "--template",
            template_id,
            "--position",
            subtitle_position,
        ]
    )
    return output_path


def build_ad_editor_state(row, extract_summary: dict[str, str]) -> dict[str, object]:
    return build_reference_soft_ad_editor_state(row=row, extract_summary=extract_summary)


def ensure_subtitle_track(job_id: str, row, work_dir: Path) -> Path | None:
    track_path = subtitle_track_path_for_job(work_dir)
    frames_dir = subtitle_frames_dir_for_job(work_dir)

    if not track_path.exists() or not (json.loads(track_path.read_text(encoding="utf-8") or "{}").get("segments")):
        env_values = read_env_file(ENV_FILE)
        asr_args = [
            str(ASR_PYTHON if ASR_PYTHON.exists() else sys.executable),
            str(EXTRACT_SUBTITLES),
            "--original",
            str(row["original_path"]),
            "--output",
            str(track_path),
            "--frames-dir",
            str(frames_dir),
            "--api-base",
            env_values.get("HEYTOKEN_API_BASE", os.getenv("HEYTOKEN_API_BASE", "")),
            "--api-key",
            env_values.get("HEYTOKEN_API_KEY", os.getenv("HEYTOKEN_API_KEY", "")),
            "--model",
            str(PROVEN_LLM_MODEL),
            "--fallback-models",
            str(PROVEN_LLM_FALLBACK_MODELS),
            "--asr-model",
            "small.en",
            "--segment-mode",
            "word",
            "--min-word-duration",
            "0.18",
        ]
        try:
            run_process(asr_args, on_heartbeat=lambda: _advance_job_progress(job_id, 72, 2, "Subtitle Analysis"))
        except Exception:
            try:
                run_process(
                    [
                        sys.executable,
                        str(EXTRACT_SUBTITLES_GEMINI),
                        "--original",
                        str(row["original_path"]),
                        "--output",
                        str(track_path),
                        "--frames-dir",
                        str(frames_dir),
                        "--api-base",
                        env_values.get("HEYTOKEN_API_BASE", os.getenv("HEYTOKEN_API_BASE", "")),
                        "--api-key",
                        env_values.get("HEYTOKEN_API_KEY", os.getenv("HEYTOKEN_API_KEY", "")),
                        "--model",
                        str(PROVEN_LLM_MODEL),
                        "--fallback-models",
                        str(PROVEN_LLM_FALLBACK_MODELS),
                        *gemini_subtitle_sampling_args(),
                    ],
                    on_heartbeat=lambda: _advance_job_progress(job_id, 72, 2, "Subtitle Analysis"),
                )
            except Exception as fallback_exc:
                if not is_subtitle_provider_quota_error(str(fallback_exc)):
                    raise
                unavailable_path = work_dir / "subtitle_track.unavailable.json"
                unavailable_path.write_text(
                    json.dumps(
                        {
                            "reason": "subtitle provider quota exhausted",
                            "source": str(row["original_path"]),
                        },
                        ensure_ascii=False,
                        indent=2,
                    ),
                    encoding="utf-8",
                )
                track_path.unlink(missing_ok=True)
                update_job(
                    job_id,
                    {
                        "phase": "Subtitle skipped",
                        "error_message": None,
                    },
                )
                return None

    return track_path if track_path.exists() else None


def _soft_ad_expected_duration(editor_state: dict) -> float:
    scenes = list((dict(editor_state.get("plan") or {}).get("scenes") or []))
    total = 0.0
    for scene in scenes:
        if not isinstance(scene, dict):
            continue
        try:
            duration = float(scene.get("duration") or 0.0)
        except Exception:
            duration = 0.0
        if duration <= 0:
            try:
                start = float(scene.get("start") or 0.0)
                end = float(scene.get("end") or 0.0)
                duration = max(0.0, end - start)
            except Exception:
                duration = 0.0
        total += max(0.0, duration)
    return total


def _looks_like_case_layer(path: Path) -> bool:
    name = path.name.lower()
    return "_full_video_case_" in name or name.endswith("_case.mp4") or "_case_v" in name


def validate_soft_ad_final_output(path: Path, editor_state: dict, label: str) -> None:
    if not path.exists():
        raise RuntimeError(f"{label} output missing: {path}")
    if _looks_like_case_layer(path):
        raise RuntimeError(f"{label} points to an extraction layer, not a final ad render: {path.name}")
    if path.stat().st_size < 1024 * 1024:
        raise RuntimeError(f"{label} output is too small: {path.stat().st_size} bytes")
    duration = ffprobe_duration(str(path))
    expected = _soft_ad_expected_duration(editor_state)
    if duration < 5.0:
        raise RuntimeError(f"{label} output is too short: {duration:.2f}s")
    if expected >= 8.0 and duration < expected * 0.65:
        raise RuntimeError(
            f"{label} appears incomplete: {duration:.2f}s rendered from {expected:.2f}s of editor scenes"
        )


def render_soft_ad_job(job_id: str) -> None:
    row = get_job_row(job_id)
    if row is None:
        return
    work_dir = Path(str(row["work_dir"] or (JOBS_DIR / job_id)))
    work_dir.mkdir(parents=True, exist_ok=True)
    variant_profile = variant_visual_profile_for_row(job_id, row)
    write_variant_visual_profile(work_dir, job_id, variant_profile)
    try:
        editor_state = json.loads(str(row["editor_state_json"] or "{}"))
        if not isinstance(editor_state, dict) or not editor_state.get("plan"):
            raise RuntimeError("Soft ad editor draft is empty.")
        update_job(
            job_id,
            {
                "status": "PROCESSING",
                "phase": "Rendering edited draft",
                "progress": 20,
                "error_message": None,
            },
        )
        result = render_soft_ad_editor_state(row=row, editor_state=editor_state, work_dir=work_dir)
        output_path = Path(str(result.get("outputPath") or ""))
        if not output_path.exists():
            raise RuntimeError("Soft ad render did not produce an output video.")
        final_target = work_dir / f"{job_id}_soft_ad_final.mp4"
        final_target.parent.mkdir(parents=True, exist_ok=True)
        validate_soft_ad_final_output(output_path, editor_state, "Soft ad render")
        transcode_for_web(output_path, final_target)
        validate_soft_ad_final_output(final_target, editor_state, "Soft ad final")
        final_output = _append_hard_ad_if_configured(job_id, row, final_target, work_dir, variant_profile)
        render_snapshot = {
            **editor_state,
            "lastRender": {
                "outputPath": str(final_output),
                "sourceOutputPath": str(output_path),
                "sceneCount": len(list((dict(editor_state.get("plan") or {}).get("scenes") or []))),
            },
        }
        update_job(
            job_id,
            {
                "status": "COMPLETED",
                "phase": "Ready",
                "progress": 100,
                "final_path": str(final_output),
                "resolution": _safe_video_resolution(
                    final_output,
                    _row_str(row, "resolution", ""),
                ),
                "preview_url": f"/api/jobs/{job_id}/download",
                "output_label": f"{row['title']} · soft ad final render",
                "editor_state_json": json.dumps(render_snapshot, ensure_ascii=False),
                "error_message": None,
            },
        )
        handle_job_completed(job_id)
    except Exception as exc:
        if job_was_paused(job_id, exc):
            mark_job_paused(job_id)
        else:
            update_job(
                job_id,
                {
                    "status": "FAILED",
                    "phase": "Render failed",
                    "progress": 100,
                    "error_message": str(exc).strip() or "Soft ad render failed.",
                },
            )


def process_queued_job(job_id: str) -> None:
    work_dir = JOBS_DIR / job_id
    set_current_job_context(job_id, work_dir)
    row = get_job_row(job_id)
    if row is None:
        clear_current_job_context(job_id)
        return
    variant_profile = variant_visual_profile_for_row(job_id, row)

    # Variant jobs (background-swap batch) have their own render path
    parent_job_id = row["parent_job_id"] if "parent_job_id" in row.keys() else None
    render_full_remix_variant = False
    if parent_job_id and str(row["project_mode"] or "growth") == "growth":
        parent_row = get_job_row(str(parent_job_id))
        render_full_remix_variant = bool(
            parent_row is not None
            and row_hard_ad_id(parent_row) != row_hard_ad_id(row)
        )
    if parent_job_id and not render_full_remix_variant:
        try:
            if str(row["project_mode"] or "growth") == "ad":
                render_soft_ad_job(job_id)
                return
            render_batch_variant_job(job_id)
            return
        finally:
            STOP_REQUESTED_JOB_IDS.discard(job_id)
            clear_current_job_context(job_id)

    work_dir.mkdir(parents=True, exist_ok=True)
    update_current_job_work_dir(job_id, work_dir)
    write_variant_visual_profile(work_dir, job_id, variant_profile)
    STOP_REQUESTED_JOB_IDS.discard(job_id)
    update_job(
        job_id,
        {
            "status": "PROCESSING",
            "phase": "Video Analysis",
            "progress": 8,
            "work_dir": str(work_dir),
            "error_message": None,
        },
    )

    try:
        original_path = ensure_local_original(
            job_id,
            row,
            work_dir,
            on_heartbeat=lambda: _advance_job_progress(job_id, 8, 1, "Source Download"),
        )
        refreshed_source_row = get_job_row(job_id)
        if refreshed_source_row is None:
            raise RuntimeError("Job disappeared during source preparation.")
        original_path = sanitize_creator_contamination(
            job_id,
            refreshed_source_row,
            original_path,
            work_dir,
        )
        bind_remixed_hard_ad_to_final_source(
            job_id,
            refreshed_source_row,
            original_path,
            work_dir,
        )
        original_path = ensure_remix_source_admissible(
            job_id,
            refreshed_source_row,
            original_path,
            work_dir,
        )
        admitted_source_identity = stable_broll_source_identity(original_path)
        extract_summary = run_adaptive_extract(
            job_id,
            original_path,
            work_dir,
            refreshed_source_row,
        )

        row = get_job_row(job_id)
        if row is None:
            raise RuntimeError("Job disappeared during processing.")
        if str(row["project_mode"] or "growth") == "ad":
            editor_state = build_ad_editor_state(row, extract_summary)
            case_video = Path(str(extract_summary["video"]))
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
            return

        summary = {"original": extract_summary["original"]}
        case_plan = Path(str(extract_summary["plan"]))
        case_video = Path(str(extract_summary["video"]))
        negative_profile = extract_summary.get("negative_profile")
        case_overrides = None

        hard_ad_start_for_ledger = _hard_ad_start_for_visual_qa(
            job_id,
            row,
            Path(str(summary["original"])),
            work_dir,
        )
        if hard_ad_start_for_ledger is not None and hard_ad_master_remix_manifest_path(work_dir).is_file():
            bind_hard_ad_remix_to_appended_source(
                work_dir=work_dir,
                appended_source=Path(str(summary["original"])),
                main_duration_sec=hard_ad_start_for_ledger,
            )
        update_job(
            job_id,
            {"original_path": str(summary["original"]), "work_dir": str(work_dir)},
        )
        build_broll_asset_ledger(
            source=Path(str(summary["original"])),
            plan_path=case_plan,
            work_dir=work_dir,
            protected_start_sec=hard_ad_start_for_ledger,
            expected_source_identity=admitted_source_identity,
        )
        broll_asset_ledger = work_dir / BROLL_ASSET_LEDGER_NAME
        precompose_quality = interviewcoder_master_quality_verdict(get_job_row(job_id) or row)
        if not precompose_quality.get("ok"):
            raise RuntimeError(
                str(
                    precompose_quality.get("reason")
                    or "InterviewCoder master failed the pre-compose quality contract."
                )
            )

        stewie_asset, peter_asset = choose_character_assets(json.loads(row["selected_character_ids"]))
        compose_output = work_dir / f"{job_id}_final.mp4"
        background_output = work_dir / f"{job_id}_minecraft_bg_segment.mp4"
        debug_json = work_dir / f"{job_id}_compose_debug.json"
        compose_validation_json = compose_validation_log_path(work_dir, job_id)
        case_duration = _safe_video_duration(case_video)
        background_video, bg_seed, bg_start_sec = _prepare_master_background(row, job_id, work_dir, case_duration)
        background_video = _ensure_background_video(
            background_video,
            work_dir,
            case_duration,
            background_start_sec=bg_start_sec,
        )
        subtitle_track = subtitle_track_path_for_job(work_dir)
        speaker_track = speaker_track_path_for_job(work_dir)
        if not _subtitle_track_has_segments(subtitle_track):
            refreshed_row = get_job_row(job_id)
            if refreshed_row is not None:
                ensured_track = ensure_subtitle_track(job_id, refreshed_row, work_dir)
                if ensured_track is not None:
                    subtitle_track = ensured_track
        subtitle_track = subtitle_track_path_for_job(work_dir)
        has_subtitle_segments = _subtitle_track_has_segments(subtitle_track)
        if has_subtitle_segments and speaker_review_ai_enabled():
            update_job(
                job_id,
                {
                    "progress": 72,
                    "phase": "Speaker Review",
                },
            )
            speaker_track = ensure_gemini_speaker_track(
                job_id,
                Path(str(summary["original"])),
                work_dir,
                subtitle_track,
            )
        compose_speaker_track = speaker_track
        compose_subtitle_track = subtitle_track
        if hard_ad_start_for_ledger is not None:
            compose_speaker_track, compose_subtitle_track = _resolve_hard_ad_overlay_tracks(
                speaker_track=speaker_track,
                subtitle_track=subtitle_track,
                output_dir=work_dir,
                source_work_dir=work_dir,
                hard_ad_start_sec=hard_ad_start_for_ledger,
            )

        update_job(
            job_id,
            {
                "progress": 74,
                "phase": "Background Composite",
                "original_path": summary["original"],
                "work_dir": str(work_dir),
            },
        )
        compose_args = [
            sys.executable,
            str(COMPOSE_WITH_MINECRAFT),
            "--original",
            str(summary["original"]),
            "--case-only",
            str(case_video),
            "--plan",
            str(case_plan),
            "--broll-ledger",
            str(broll_asset_ledger),
            "--minecraft",
            str(background_video),
            "--output",
            str(compose_output),
            "--background-output",
            str(background_output),
            "--debug-json",
            str(debug_json),
            "--seed",
            str(bg_seed),
            "--background-start-sec",
            f"{bg_start_sec:.3f}",
            "--stewie-asset",
            stewie_asset,
            "--peter-asset",
            peter_asset,
            "--stewie-template",
            str(ORIGINAL_STEWIE_TEMPLATE),
            "--peter-template",
            str(ORIGINAL_PETER_TEMPLATE),
        ]
        hard_ad_remix_manifest = hard_ad_master_remix_manifest_path(work_dir)
        if hard_ad_remix_manifest.is_file():
            compose_args.extend(["--hard-ad-manifest", str(hard_ad_remix_manifest)])
        source_mask_manifest = work_dir / "source_mask_manifest.json"
        if source_mask_manifest.exists():
            compose_args.extend(["--mask-manifest", str(source_mask_manifest)])
        compose_args.extend(profile_compose_args(variant_profile))
        if compose_speaker_track.exists():
            compose_args.extend(["--speaker-track", str(compose_speaker_track)])
        if _subtitle_track_has_segments(compose_subtitle_track):
            compose_args.extend(["--subtitle-track", str(compose_subtitle_track)])
        if negative_profile and Path(str(negative_profile)).exists():
            compose_args.extend(["--negative-profile", str(negative_profile)])
        if case_overrides and Path(case_overrides).exists():
            compose_args.extend(["--overrides", str(case_overrides)])

        compose_attempts = 2
        compose_note = ""
        compose_validation_payload: dict[str, object] = {"attempts": []}
        for attempt in range(1, compose_attempts + 1):
            run_process(
                compose_args,
                on_heartbeat=lambda: _advance_job_progress(job_id, 96, 4, "Background Composite"),
            )
            compose_proof = validate_standalone_broll_compose_debug(debug_json)
            if not compose_proof.get("ok"):
                raise RuntimeError(str(compose_proof.get("reason") or "Standalone B-roll compose proof failed."))
            if _should_validate_authoritative_speaker_compose(
                compose_subtitle_track,
                compose_speaker_track,
            ):
                speaker_proof = validate_authoritative_speaker_compose_debug(
                    debug_json,
                    compose_speaker_track,
                )
                if not speaker_proof.get("ok"):
                    raise RuntimeError(
                        str(speaker_proof.get("reason") or "Authoritative speaker compose proof failed.")
                    )
            compose_ok, compose_note, validation_payload = validate_composite_preserves_material(case_plan, case_video, compose_output)
            _, residue_note, residue_payload = detect_background_residue_in_composite(case_plan, Path(str(summary["original"])))
            validation_payload = {**validation_payload, "background_residue": residue_payload}
            compose_ok, compose_note = apply_final_composite_residue_gate(
                compose_ok,
                compose_note,
                residue_note,
                residue_payload,
            )
            compose_validation_payload["attempts"].append(
                {
                    "attempt": attempt,
                    "ok": compose_ok,
                    "note": compose_note,
                    "compose_output": str(compose_output),
                    "debug_json": str(debug_json),
                    "validation": validation_payload,
                }
            )
            compose_validation_json.write_text(json.dumps(compose_validation_payload, ensure_ascii=False, indent=2), encoding="utf-8")
            if compose_ok:
                break
            if attempt >= compose_attempts:
                raise RuntimeError(compose_note)
            residue_repair = apply_final_background_residue_repairs_to_plan(
                case_plan,
                residue_payload,
                hard_ad_start_sec=hard_ad_start_for_ledger,
            )
            if int(residue_repair.get("regions") or 0) > 0:
                validate_case_plan_realizes_admitted_source_duration(
                    case_plan,
                    hard_ad_start_sec=hard_ad_start_for_ledger,
                    enforce_release_target=True,
                    require_source_admission=True,
                    source_path=Path(str(summary["original"])),
                    source_admission_work_dir=work_dir,
                )
                # The compositor consumes the standalone asset package, not
                # the plan rectangles directly. Rebuild it after plan repair;
                # otherwise retrying would render the same already-materialized
                # dirty crop while the plan-only gate incorrectly turns green.
                build_broll_asset_ledger(
                    source=Path(str(summary["original"])),
                    plan_path=case_plan,
                    work_dir=work_dir,
                    protected_start_sec=hard_ad_start_for_ledger,
                    expected_source_identity=admitted_source_identity,
                )
                print(
                    "[composite] removed "
                    f"{residue_repair['regions']} source-background region(s) "
                    f"across {residue_repair['rows']} plan row(s) before retry",
                    flush=True,
                )
            update_job(
                job_id,
                {
                    "phase": f"Background Composite Retry {attempt}",
                    "progress": 88,
                    "error_message": None,
                },
            )

        base_web_output = base_video_path_for_job(work_dir, job_id)
        update_job(job_id, {"progress": 96, "phase": "Packaging"})
        voice_source = apply_voice_variation_for_profile(
            compose_output,
            work_dir,
            variant_profile,
            on_heartbeat=lambda: _advance_job_progress(job_id, 96, 1, "Voice Variation"),
        )
        if voice_source != compose_output:
            validate_render_duration(compose_output, voice_source, "Voice variation")
        transcode_for_web(voice_source, base_web_output)

        update_job(
            job_id,
            {
                "progress": 97,
                "phase": "Subtitle Render",
                "final_path": str(base_web_output),
                "preview_url": f"/api/jobs/{job_id}/download",
                "output_label": f"{row['title']} · final render",
            },
        )

        negative_profile_path = Path(str(negative_profile)) if negative_profile else None
        final_output = render_subtitles(
            job_id,
            get_job_row(job_id),
            work_dir,
            base_web_output,
            negative_profile_path=negative_profile_path,
            variant_profile=variant_profile,
            track_path_override=compose_subtitle_track,
        )
        final_output = _append_hard_ad_if_configured(job_id, get_job_row(job_id) or row, final_output, work_dir, variant_profile)
        _write_variant_uniqueness_report_safe(
            job_id=job_id,
            work_dir=work_dir,
            final_video=final_output,
            variant_profile=variant_profile,
            compose_debug_path=debug_json,
            subtitle_track_path=compose_subtitle_track,
        )
        quality_row = get_job_row(job_id) or row
        write_interviewcoder_master_quality_proof(quality_row)
        update_job(
            job_id,
            {
                "status": "COMPLETED",
                "phase": "Ready to review",
                "progress": 100,
                "final_path": str(final_output),
                "resolution": _safe_video_resolution(
                    final_output,
                    _row_str(row, "resolution", ""),
                ),
                "preview_url": f"/api/jobs/{job_id}/download",
                "error_message": None,
            },
        )
        handle_job_completed(job_id)
    except Exception as exc:
        message = str(exc).strip() or "Job failed"
        if job_was_paused(job_id, exc):
            mark_job_paused(job_id)
        else:
            update_job(
                job_id,
                {
                    "status": "FAILED",
                    "phase": "Failed",
                    "error_message": message,
                },
            )
            refund_failed_job_credits(job_id, "Refunded failed job")
    finally:
        STOP_REQUESTED_JOB_IDS.discard(job_id)
        clear_current_job_context(job_id)


def resume_subtitle_render_job(job_id: str) -> None:
    work_dir = JOBS_DIR / job_id
    set_current_job_context(job_id, work_dir)
    STOP_REQUESTED_JOB_IDS.discard(job_id)
    try:
        row = get_job_row(job_id)
        if row is None:
            return
        existing_work_dir = Path(str(row["work_dir"] or work_dir))
        base_video = resumable_subtitle_base_video_for_row(row, existing_work_dir)
        if base_video is None:
            raise RuntimeError("Job cannot resume at subtitle render; retry from the beginning.")

        variant_profile = variant_visual_profile_for_row(job_id, row)
        write_variant_visual_profile(existing_work_dir, job_id, variant_profile)
        final_output = render_subtitles(job_id, row, existing_work_dir, base_video, variant_profile=variant_profile)
        final_output = _append_hard_ad_if_configured(job_id, row, final_output, existing_work_dir, variant_profile)
        update_job(
            job_id,
            {
                "status": "COMPLETED",
                "phase": "Ready to review",
                "progress": 100,
                "final_path": str(final_output),
                "resolution": _safe_video_resolution(
                    final_output,
                    _row_str(row, "resolution", ""),
                ),
                "preview_url": f"/api/jobs/{job_id}/download",
                "error_message": None,
            },
        )
        handle_job_completed(job_id)
    except Exception as exc:
        message = str(exc).strip() or "Subtitle resume failed"
        if job_was_paused(job_id, exc):
            mark_job_paused(job_id)
        else:
            update_job(
                job_id,
                {
                    "status": "FAILED",
                    "phase": "Failed",
                    "progress": 100,
                    "error_message": message,
                },
            )
            refund_failed_job_credits(job_id, "Refunded failed job")
    finally:
        STOP_REQUESTED_JOB_IDS.discard(job_id)
        clear_current_job_context(job_id)


def _advance_job_progress(job_id: str, max_progress: int, step: int, phase: str) -> None:
    row = get_job_row(job_id)
    if row is None:
        return
    next_progress = min(max_progress, int(row["progress"]) + step)
    update_job(job_id, {"progress": next_progress, "phase": phase})


def requeue_inactive_processing_jobs_without_processes(
    stale_after_sec: float = NO_ACTIVE_PROCESS_REQUEUE_AFTER_SEC,
) -> int:
    cutoff = (
        datetime.now(timezone.utc) - timedelta(seconds=max(60.0, stale_after_sec))
    ).isoformat(timespec="seconds").replace("+00:00", "Z")
    with PROCESS_LOCK:
        local_active_job_ids = set(ACTIVE_JOBS)

    with connect() as conn:
        rows = conn.execute(
            """
            SELECT id, work_dir, resume_attempts, COALESCE(pipeline, 'remix') AS pipeline
            FROM jobs
            WHERE status = 'PROCESSING'
              AND updated_at < ?
            """,
            (cutoff,),
        ).fetchall()

    cap = max_resume_attempts()
    requeue_ids: list[str] = []
    dead_letter_ids: list[str] = []
    worker_lost_ids: list[str] = []
    for row in rows:
        job_id = str(row["id"])
        if job_id in local_active_job_ids:
            continue
        work_dir_value = row["work_dir"]
        work_dir = Path(str(work_dir_value)) if work_dir_value else None
        if work_dir is not None and active_processes_file_has_live_group(active_processes_path(work_dir)):
            continue
        # A3: exclusive jobs run in the resident Node worker, which proves
        # liveness by bumping updated_at over /progress and the per-job
        # /heartbeat. A stale exclusive row therefore means the worker is
        # gone — fail this attempt and let a managed success goal atomically
        # create a fresh replacement. The original paid attempt is never
        # requeued; legacy jobs remain available for human retry.
        if str(row["pipeline"]) == EXCLUSIVE_PIPELINE:
            worker_lost_ids.append(job_id)
            continue
        # Cap the resume loop: a job whose process group keeps dying before it
        # finishes must be dead-lettered, not requeued forever (incident 2026-07-07).
        if int(row["resume_attempts"] or 0) >= cap:
            dead_letter_ids.append(job_id)
        else:
            requeue_ids.append(job_id)

    if not requeue_ids and not dead_letter_ids and not worker_lost_ids:
        return 0

    # Worker-lost exclusive rows go through the goal-reconciling fail path:
    # one BEGIN IMMEDIATE per batch, stale-cutoff recheck inside every UPDATE
    # (a heartbeat landing after the snapshot wins), and managed success goals
    # atomically spawn their replacement attempts.
    if worker_lost_ids:
        fail_stale_exclusive_jobs(
            worker_lost_ids,
            updated_before=cutoff,
            phase=EXCLUSIVE_WORKER_LOST_PHASE,
            error=EXCLUSIVE_WORKER_LOST_ERROR,
        )

    with connect() as conn:
        actually_dead_lettered_ids: list[str] = []
        if dead_letter_ids:
            placeholders = ", ".join("?" for _ in dead_letter_ids)
            dead_lettered = conn.execute(
                f"""
                UPDATE jobs
                SET status = 'FAILED',
                    phase = 'Failed',
                    error_message = 'Dead-lettered after ' || resume_attempts
                        || ' resume attempts (render process kept dying before completion)',
                    updated_at = ?
                WHERE status = 'PROCESSING'
                  AND updated_at < ?
                  AND id IN ({placeholders})
                RETURNING id
                """,
                (now_iso(), cutoff, *dead_letter_ids),
            )
            actually_dead_lettered_ids = [
                str(row["id"]) for row in dead_lettered.fetchall()
            ]
        requeued = 0
        if requeue_ids:
            placeholders = ", ".join("?" for _ in requeue_ids)
            result = conn.execute(
                f"""
                UPDATE jobs
                SET status = 'QUEUED',
                    phase = 'Waiting for slot',
                    progress = 0,
                    resume_attempts = resume_attempts + 1,
                    updated_at = ?,
                    error_message = NULL
                WHERE status = 'PROCESSING'
                  AND updated_at < ?
                  AND id IN ({placeholders})
                """,
                (now_iso(), cutoff, *requeue_ids),
            )
            requeued = int(result.rowcount or 0)

    for job_id in actually_dead_lettered_ids:
        refund_failed_job_credits(job_id, "Refunded dead-lettered job (render process kept dying)")
    return requeued


def _stale_job_row_is_locally_live(row) -> bool:
    """A3 liveness veto for the 60-minute updated_at-only requeue path:
    ``updated_at`` alone cannot tell a slow render from a dead worker, so a job
    whose process group is demonstrably alive on this host must not be
    recovered out from under it."""
    job_id = str(row["id"])
    with PROCESS_LOCK:
        if job_id in ACTIVE_JOBS:
            return True
    try:
        work_dir_value = row["work_dir"]
    except (IndexError, KeyError):
        return False
    if not work_dir_value:
        return False
    return active_processes_file_has_live_group(active_processes_path(Path(str(work_dir_value))))


def recover_stale_queue_jobs_once() -> None:
    global LAST_STALE_CLEANUP_AT, STALE_PROCESS_GROUP_CLEANUP_DONE
    now = time.monotonic()
    if now - LAST_STALE_CLEANUP_AT < STALE_CLEANUP_INTERVAL_SEC:
        return
    queue_lock_fd = try_acquire_queue_worker_lock()
    if queue_lock_fd is None:
        return
    try:
        if not STALE_PROCESS_GROUP_CLEANUP_DONE:
            cleanup_stale_process_groups()
            STALE_PROCESS_GROUP_CLEANUP_DONE = True
        requeue_processing_jobs(job_is_live=_stale_job_row_is_locally_live)
        requeue_inactive_processing_jobs_without_processes()
        LAST_STALE_CLEANUP_AT = now
    finally:
        release_queue_worker_lock(queue_lock_fd)


def pump_queue_once(lane: str = "any") -> bool:
    recover_stale_queue_jobs_once()
    # Claiming changes the row to PROCESSING. Check capacity first so a full
    # render volume cannot create another apparently-running 1% job.
    if not queue_has_storage_capacity():
        return False
    if lane == "variant":
        with VARIANT_CLAIM_LOCK:
            if not _variant_lane_may_claim():
                return False
            claimed_job_id = claim_next_queued_job(lane)
    else:
        claimed_job_id = claim_next_queued_job(lane)
    if claimed_job_id is None:
        return False
    try:
        process_queued_job(claimed_job_id)
    except Exception as exc:
        # process_queued_job owns failures after its render try begins. This
        # catches startup/preamble failures (for example mkdir on a full
        # volume), which previously escaped and left the claimed row frozen at
        # 1% forever while queue_loop silently swallowed the exception.
        STOP_REQUESTED_JOB_IDS.discard(claimed_job_id)
        clear_current_job_context(claimed_job_id)
        row = get_job_row(claimed_job_id)
        if row is not None and str(row["status"] or "") == "PROCESSING":
            if isinstance(exc, OSError) and exc.errno == 28:
                update_job(
                    claimed_job_id,
                    {
                        "status": "QUEUED",
                        "phase": "Waiting for storage capacity",
                        "progress": 0,
                        "error_message": None,
                    },
                )
            else:
                message = str(exc).strip() or exc.__class__.__name__
                update_job(
                    claimed_job_id,
                    {
                        "status": "FAILED",
                        "phase": "Worker startup failed",
                        "progress": 100,
                        "error_message": message,
                    },
                )
                refund_failed_job_credits(
                    claimed_job_id,
                    "Refunded job that failed before render startup",
                )
        raise
    return True


def _background_identity(background: dict[str, Any]) -> str:
    return str(
        background.get("id")
        or background.get("object_path")
        or background.get("url")
        or background.get("path")
        or "background"
    )


def _background_seed(*parts: object) -> int:
    seed_material = ":".join(str(part) for part in parts).encode("utf-8")
    return int.from_bytes(hashlib.sha256(seed_material).digest()[:8], "big") & 0x7FFFFFFF


def _fnv1a64(text: str) -> int:
    """FNV-1a 64 over UTF-8 bytes — the opening-diversification seed source
    mandated by docs/selfimprove/auto-attribution-design.md (§1: seeded over
    f"{job_id}:{variant_index}" for remix renders; no random, no re-rolls)."""
    value = 0xCBF29CE484222325
    for byte in text.encode("utf-8"):
        value ^= byte
        value = (value * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return value


def _seeded_background_hue_deg(seed: int) -> float:
    """PARKOURFORGE_DIVERSIFY_OPENING: bounded ±3° hue term for mosaic
    segments (design §1 remix lever 3). Deterministic from the segment seed
    (which _background_seed clamps to 31 bits — stay in the low bits)."""
    return -3.0 + ((seed >> 11) % 6001) / 1000.0


# Series whose clips show a THIRD-PERSON HUMAN/humanoid character. Mid-motion
# with blur the figure reads exactly like a keying-residue ghost behind the
# panel (operator complaints: Steep snowboarder root-caused to
# background-205-011; Fortnite skin root-caused to
# FORTNITE_PARKOUR_vertical_bg_part_052 in job_2eb4495f). First-person
# parkour (MINECRAFT_*) and vehicle footage (GTA_*, 208/209/211/213) are
# fine; ROBLOX_/SUBWAY_ cartoon avatars are operator-endorsed formats and
# stay. Keep in sync with apps/web BLOCKED_BACKGROUND_SERIES.
BACKGROUND_HUMAN_SERIES = ("205", "206", "207", "215", "219")
BACKGROUND_HUMAN_NAME_PREFIXES = ("FORTNITE_", "STEEP_")


def _background_has_third_person_human(background: dict[str, Any]) -> bool:
    identity = _background_identity(background)
    if any(f"background-{prefix}-" in identity for prefix in BACKGROUND_HUMAN_SERIES):
        return True
    name = identity.rsplit("/", 1)[-1]
    return name.startswith(BACKGROUND_HUMAN_NAME_PREFIXES)


def _ordered_background_candidates(seed_key: str) -> list[dict[str, Any]]:
    backgrounds = [
        background
        for background in minecraft_background_candidates()
        if not _background_has_third_person_human(background)
    ]
    return sorted(
        backgrounds,
        key=lambda background: hashlib.sha256(f"{seed_key}:{_background_identity(background)}".encode("utf-8")).digest(),
    )


def _candidate_duration(background: dict[str, Any], path: Path) -> float:
    try:
        duration = float(background.get("durationSec") or 0.0)
    except Exception:
        duration = 0.0
    if duration > 0.0:
        return duration
    try:
        return ffprobe_duration(str(path))
    except Exception:
        return 0.0


def _background_start_sec(
    *,
    seed: int,
    zero_based_index: int,
    pool_size: int,
    background_duration_sec: float,
    target_duration_sec: float,
    wide_jitter_seed: int | None = None,
) -> float:
    max_start = max(0.0, float(background_duration_sec) - max(0.0, float(target_duration_sec)) - 0.05)
    if max_start <= 0:
        return 0.0
    if wide_jitter_seed is not None:
        # PARKOURFORGE_DIVERSIFY_OPENING (design §1 remix lever 1), FIRST
        # mosaic segment only: widen the jitter from within-one-bucket to the
        # full usable range so frame 0 varies across renders that land on the
        # same clip. Deterministic — mixes the fnv1a64 job/variant seed with
        # the per-segment seed; no random, no re-rolls.
        unit = ((int(wide_jitter_seed) ^ (int(seed) << 13)) % 1_000_003) / 1_000_003.0
        return min(max_start, unit * max_start)
    bucket_count = min(11, max(3, int(max_start // max(20.0, float(target_duration_sec) or 30.0)) + 1))
    bucket_index = ((zero_based_index // max(1, pool_size)) + ((seed >> 8) % bucket_count)) % bucket_count
    bucket_span = max_start / bucket_count
    jitter = ((seed >> 20) % 1_000_000) / 1_000_000.0
    return min(max_start, bucket_index * bucket_span + jitter * bucket_span * 0.92)


def _background_mosaic_enabled() -> bool:
    return _env_bool("BACKGROUND_MOSAIC_ENABLED", True)


def _background_mosaic_fast_local_concat_enabled() -> bool:
    return _env_bool("BACKGROUND_MOSAIC_FAST_LOCAL_CONCAT_ENABLED", True)


def _variant_direct_subtitle_render_enabled() -> bool:
    return _env_bool("BATCH_VARIANT_DIRECT_SUBTITLE_RENDER_ENABLED", True)


def _mosaic_chunk_duration(seed: int) -> float:
    minimum = _env_float("BACKGROUND_MOSAIC_CHUNK_MIN_SEC", 5.0, minimum=3.0, maximum=60.0)
    maximum = _env_float("BACKGROUND_MOSAIC_CHUNK_MAX_SEC", 10.0, minimum=minimum, maximum=90.0)
    unit = ((seed >> 12) % 1_000_000) / 1_000_000.0
    return minimum + unit * (maximum - minimum)


BACKGROUND_MOSAIC_SELECTION_STRATEGY = "parent-sequential-v5-duration-checked"


def _mosaic_segment_duration(
    *,
    candidate: dict[str, Any],
    seed: int,
    remaining_sec: float,
    source_duration_sec: float | None = None,
) -> float:
    remaining = max(0.0, float(remaining_sec))
    if remaining <= 0.0:
        return 0.0

    duration = 0.0
    if source_duration_sec is not None:
        duration = max(0.0, float(source_duration_sec))
    else:
        try:
            duration = max(0.0, float(candidate.get("durationSec") or 0.0))
        except Exception:
            duration = 0.0

    if str(candidate.get("source") or "") == "local-generated" and duration > 0.0:
        return min(remaining, max(1.0, duration - 0.03))

    requested = _mosaic_chunk_duration(seed)
    if duration > 0.0:
        requested = min(requested, max(1.0, duration - 0.03))
    return min(remaining, requested)


def _planned_mosaic_cursor_after_variant(
    *,
    backgrounds: list[dict[str, Any]],
    selection_seed: str,
    cursor: int,
    variant_index: int,
    target_duration_sec: float,
    max_segments: int,
) -> int:
    if not backgrounds:
        return cursor

    target = max(8.0, float(target_duration_sec) + 1.0)
    elapsed = 0.0
    segment_count = 0
    probes = 0
    while elapsed < target and segment_count < max_segments and probes < len(backgrounds):
        candidate = backgrounds[cursor % len(backgrounds)]
        cursor += 1
        probes += 1
        identity = _background_identity(candidate)
        seed = _background_seed(selection_seed, "plan", variant_index, segment_count, identity)
        duration = _mosaic_segment_duration(candidate=candidate, seed=seed, remaining_sec=target - elapsed)
        if duration < 2.0 and segment_count and elapsed >= float(target_duration_sec):
            break
        if duration <= 0.0:
            continue
        elapsed += duration
        segment_count += 1
    return cursor


def _variant_mosaic_start_cursor(
    *,
    backgrounds: list[dict[str, Any]],
    selection_seed: str,
    variant_index: int,
    target_duration_sec: float,
    max_segments: int,
) -> int:
    cursor = 0
    for previous_variant_index in range(1, max(1, int(variant_index))):
        cursor = _planned_mosaic_cursor_after_variant(
            backgrounds=backgrounds,
            selection_seed=selection_seed,
            cursor=cursor,
            variant_index=previous_variant_index,
            target_duration_sec=target_duration_sec,
            max_segments=max_segments,
        )
    return cursor


def _even(value: float) -> int:
    return max(2, int(round(value)) // 2 * 2)


def _mosaic_segment_filter(seed: int, hue_deg: float = 0.0) -> tuple[str, dict[str, float]]:
    zoom = 1.015 + ((seed >> 4) % 9000) / 9000.0 * 0.075
    pan_x = ((seed >> 17) % 1_000_000) / 1_000_000.0
    pan_y = ((seed >> 29) % 1_000_000) / 1_000_000.0
    brightness = -0.014 + ((seed >> 41) % 10_000) / 10_000.0 * 0.028
    contrast = 0.985 + ((seed >> 9) % 10_000) / 10_000.0 * 0.055
    saturation = 0.965 + ((seed >> 23) % 10_000) / 10_000.0 * 0.095
    width = _even(1080 * zoom)
    height = _even(1920 * zoom)
    # PARKOURFORGE_DIVERSIFY_OPENING (design §1 remix lever 3): bounded seeded
    # hue term beside the eq grade. hue_deg=0.0 (flag off) leaves the filter
    # graph byte-identical.
    hue_term = f",hue=h={hue_deg:.2f}" if abs(float(hue_deg or 0.0)) >= 0.01 else ""
    vf = (
        "scale=1080:1920:force_original_aspect_ratio=increase,"
        "crop=1080:1920,"
        f"scale={width}:{height},"
        f"crop=1080:1920:(iw-1080)*{pan_x:.5f}:(ih-1920)*{pan_y:.5f},"
        "fps=30,setsar=1,format=yuv420p,"
        f"eq=brightness={brightness:.5f}:contrast={contrast:.5f}:saturation={saturation:.5f}"
        f"{hue_term}"
    )
    return vf, {
        "zoom": round(zoom, 4),
        "panX": round(pan_x, 4),
        "panY": round(pan_y, 4),
        "brightness": round(brightness, 4),
        "contrast": round(contrast, 4),
        "saturation": round(saturation, 4),
        **({"hueDeg": round(float(hue_deg), 2)} if hue_term else {}),
    }


def _concat_file_line(path: Path) -> str:
    escaped = str(path.resolve()).replace("'", "'\\''")
    return f"file '{escaped}'"


def _can_fast_concat_local_mosaic_segment(
    *,
    candidate: dict[str, Any],
    source_path: Path,
    source_duration_sec: float,
    segment_duration_sec: float,
    variant_index: int = 0,
) -> bool:
    if not _background_mosaic_fast_local_concat_enabled():
        return False
    if int(variant_index or 0) > 0:
        # Variants must not emit raw shared library chunks: siblings reusing the
        # same clip would carry byte-identical background pixels. Force the
        # per-segment zoom/pan/eq filter path so background pixels differ.
        return False
    if str(candidate.get("source") or "") != "local-generated":
        return False
    if source_path.suffix.lower() != ".mp4":
        return False
    if source_duration_sec <= 0.0:
        return False
    # Local generated clips are already vertical h264/yuv420p. Use the whole clip
    # as a mosaic segment so parent jobs avoid re-encoding every background chunk.
    return segment_duration_sec >= max(1.0, source_duration_sec - 0.25)


def _background_mosaic_cache_matches(recipe_path: Path, selection_seed: str) -> bool:
    try:
        recipe = json.loads(recipe_path.read_text(encoding="utf-8"))
    except Exception:
        return False
    return (
        str(recipe.get("selectionSeedKey") or "") == selection_seed
        and str(recipe.get("selectionStrategy") or "") == BACKGROUND_MOSAIC_SELECTION_STRATEGY
    )


def _background_ids_from_recipe(recipe_path: Path) -> set[str]:
    try:
        recipe = json.loads(recipe_path.read_text(encoding="utf-8"))
    except Exception:
        return set()
    ids: set[str] = set()
    for segment in list(recipe.get("segments") or []):
        if not isinstance(segment, dict):
            continue
        background_id = str(segment.get("backgroundId") or "").strip()
        if background_id:
            ids.add(background_id)
    return ids


def _used_background_ids_for_parent(parent_job_id: str, *, exclude_job_id: str = "") -> set[str]:
    parent = str(parent_job_id or "").strip()
    if not parent:
        return set()
    used: set[str] = set()
    try:
        with connect() as conn:
            rows = conn.execute(
                """
                SELECT id, work_dir
                FROM jobs
                WHERE parent_job_id = ?
                  AND id != ?
                """,
                (parent, str(exclude_job_id or "")),
            ).fetchall()
    except Exception:
        rows = []

    for row in rows:
        try:
            job_id = str(row["id"] or "")
            work_dir_value = str(row["work_dir"] or "").strip()
        except Exception:
            continue
        work_dir = Path(work_dir_value) if work_dir_value else JOBS_DIR / job_id
        used.update(_background_ids_from_recipe(work_dir / f"{job_id}_background_recipe.json"))
    return used


def _background_lock_for_selection(selection_seed: str) -> threading.Lock:
    lock_key = hashlib.sha256(str(selection_seed or "background").encode("utf-8")).hexdigest()
    with BACKGROUND_MOSAIC_LOCKS_GUARD:
        lock = BACKGROUND_MOSAIC_LOCKS.get(lock_key)
        if lock is None:
            lock = threading.Lock()
            BACKGROUND_MOSAIC_LOCKS[lock_key] = lock
        return lock


@contextmanager
def _locked_background_selection(selection_seed: str):
    lock_key = hashlib.sha256(str(selection_seed or "background").encode("utf-8")).hexdigest()
    thread_lock = _background_lock_for_selection(selection_seed)
    lock_path = RUNTIME_DIR / f"background_mosaic_{lock_key}.lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    thread_lock.acquire()
    fd: int | None = None
    try:
        if fcntl is not None:
            fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o644)
            fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        if fd is not None:
            try:
                fcntl.flock(fd, fcntl.LOCK_UN)
            finally:
                os.close(fd)
        thread_lock.release()


def _build_background_mosaic(
    *,
    job_id: str,
    work_dir: Path,
    seed_key: str,
    target_duration_sec: float,
    variant_index: int = 0,
    selection_seed_key: str | None = None,
    excluded_background_ids: set[str] | None = None,
    allow_fast_local_concat: bool = True,
) -> tuple[Path, int, float] | None:
    if not _background_mosaic_enabled() or float(target_duration_sec or 0.0) < 8.0:
        return None

    selection_seed = selection_seed_key or seed_key
    backgrounds = _ordered_background_candidates(selection_seed)
    if not backgrounds:
        return None

    work_dir.mkdir(parents=True, exist_ok=True)
    chunks_dir = work_dir / "background_mosaic_chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)
    output_path = work_dir / f"{job_id}_background_mosaic.mp4"
    recipe_path = work_dir / f"{job_id}_background_recipe.json"
    if (
        output_path.exists()
        and output_path.stat().st_size > 1024 * 1024
        and _background_mosaic_cache_matches(recipe_path, selection_seed)
        and _safe_video_duration(output_path) >= float(target_duration_sec or 0.0) - 0.25
    ):
        return output_path, _background_seed(seed_key, "mosaic"), 0.0

    for old_chunk in chunks_dir.glob("chunk_*.mp4"):
        try:
            old_chunk.unlink(missing_ok=True)
        except OSError:
            pass

    target = max(8.0, float(target_duration_sec) + 1.0)
    max_segments = _env_int("BACKGROUND_MOSAIC_MAX_SEGMENTS", 24, minimum=1, maximum=40)
    excluded_ids = {str(item) for item in (excluded_background_ids or set()) if str(item).strip()}
    pool_identities = {_background_identity(background) for background in backgrounds}
    excluded_ids &= pool_identities
    remaining_fresh_identities = set(pool_identities - excluded_ids)
    selected_identities: set[str] = set()
    variant_cursor = _variant_mosaic_start_cursor(
        backgrounds=backgrounds,
        selection_seed=selection_seed,
        variant_index=int(variant_index),
        target_duration_sec=target_duration_sec,
        max_segments=max_segments,
    )
    variant_offset = variant_cursor % len(backgrounds)
    pool_cycle = variant_cursor // len(backgrounds)
    cursor = variant_cursor
    # PARKOURFORGE_DIVERSIFY_OPENING (design §1 remix): deterministic seed for
    # the first-segment opening jitter, fnv1a64 over f"{job_id}:{variant_index}".
    # None (flag off) keeps every downstream path byte-identical.
    opening_jitter_seed = (
        _fnv1a64(f"{job_id}:{int(variant_index)}") if diversify_opening_enabled() else None
    )
    elapsed = 0.0
    segments: list[dict[str, Any]] = []
    chunk_paths: list[Path] = []
    used_fast_local_concat = False
    previous_identity = ""
    probes = 0
    max_probes = max(len(backgrounds) * max(2, max_segments + 1), max_segments * max(2, min(len(backgrounds), 4)))

    while elapsed < target and len(segments) < max_segments and probes < max_probes:
        segment_index = len(segments)
        candidate_index = cursor % len(backgrounds)
        cursor += 1
        probes += 1
        candidate = backgrounds[candidate_index]
        identity = _background_identity(candidate)
        if remaining_fresh_identities and (identity in excluded_ids or identity in selected_identities):
            continue
        if identity == previous_identity and len(backgrounds) > 1:
            continue
        segment_seed = _background_seed(seed_key, variant_index, segment_index, identity)

        try:
            source_path = ensure_minecraft_background_candidate(candidate)
        except Exception:
            continue
        source_duration = _candidate_duration(candidate, source_path)
        segment_duration = _mosaic_segment_duration(
            candidate=candidate,
            seed=segment_seed,
            remaining_sec=target - elapsed,
            source_duration_sec=source_duration,
        )
        if segment_duration < 2.0 and segments and elapsed >= float(target_duration_sec):
            break
        if segment_duration <= 0.0:
            continue
        start_sec = _background_start_sec(
            seed=segment_seed,
            zero_based_index=candidate_index,
            pool_size=len(backgrounds),
            background_duration_sec=source_duration,
            target_duration_sec=segment_duration,
            wide_jitter_seed=opening_jitter_seed if segment_index == 0 else None,
        )
        fast_local_concat = allow_fast_local_concat and _can_fast_concat_local_mosaic_segment(
            candidate=candidate,
            source_path=source_path,
            source_duration_sec=source_duration,
            segment_duration_sec=segment_duration,
            variant_index=int(variant_index),
        )
        if fast_local_concat:
            chunk_path = source_path
            visual_variation = {"fastLocalConcat": True}
            used_fast_local_concat = True
            start_sec = 0.0
            segment_duration = source_duration
            if opening_jitter_seed is not None and segment_index == 0:
                # Design §1 remix lever 1: exempt only the FIRST chunk from the
                # start_sec=0.0 pin so frame 0 varies. The trim is a stream
                # copy of the same source (no re-encode), so the later fast
                # chunks and the `-c copy` concat stay codec-homogeneous. Any
                # failure falls back to the pinned whole-clip fast path.
                trim_sec = _background_start_sec(
                    seed=segment_seed,
                    zero_based_index=candidate_index,
                    pool_size=len(backgrounds),
                    background_duration_sec=source_duration,
                    target_duration_sec=2.5,
                    wide_jitter_seed=opening_jitter_seed,
                )
                if trim_sec > 0.25:
                    trimmed_chunk = chunks_dir / f"chunk_{segment_index:03d}.mp4"
                    try:
                        run_process(
                            [
                                "ffmpeg",
                                "-y",
                                "-ss",
                                f"{trim_sec:.3f}",
                                "-i",
                                str(source_path),
                                "-c",
                                "copy",
                                "-avoid_negative_ts",
                                "make_zero",
                                "-movflags",
                                "+faststart",
                                str(trimmed_chunk),
                            ],
                            on_heartbeat=lambda: None,
                        )
                    except Exception:
                        trimmed_chunk = None
                    if trimmed_chunk is not None and trimmed_chunk.exists() and trimmed_chunk.stat().st_size > 1024:
                        trimmed_duration = _safe_video_duration(trimmed_chunk)
                        if trimmed_duration >= 1.0:
                            chunk_path = trimmed_chunk
                            start_sec = trim_sec
                            segment_duration = trimmed_duration
                            visual_variation = {
                                "fastLocalConcat": True,
                                "openingTrimSec": round(trim_sec, 3),
                            }
        else:
            segment_hue_deg = (
                _seeded_background_hue_deg(segment_seed) if opening_jitter_seed is not None else 0.0
            )
            vf, visual_variation = _mosaic_segment_filter(segment_seed, hue_deg=segment_hue_deg)
            chunk_path = chunks_dir / f"chunk_{segment_index:03d}.mp4"
            run_process(
                [
                    "ffmpeg",
                    "-y",
                    "-ss",
                    f"{start_sec:.3f}",
                    "-t",
                    f"{segment_duration:.3f}",
                    "-i",
                    str(source_path),
                    "-vf",
                    vf,
                    "-an",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "21",
                    "-movflags",
                    "+faststart",
                    str(chunk_path),
                ],
                on_heartbeat=lambda: None,
            )
            if not chunk_path.exists() or chunk_path.stat().st_size < 1024:
                continue

        chunk_paths.append(chunk_path)
        segments.append(
            {
                "index": segment_index,
                "backgroundId": identity,
                "source": str(source_path),
                "startSec": round(start_sec, 3),
                "durationSec": round(segment_duration, 3),
                "variation": visual_variation,
            }
        )
        previous_identity = identity
        selected_identities.add(identity)
        remaining_fresh_identities.discard(identity)
        elapsed += segment_duration

    if not chunk_paths:
        return None

    concat_path = chunks_dir / "concat.txt"
    concat_path.write_text(
        "\n".join(_concat_file_line(chunk) for chunk in chunk_paths) + "\n",
        encoding="utf-8",
    )
    concat_args = [
        "ffmpeg",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concat_path.name,
    ]
    if used_fast_local_concat:
        concat_args.extend(["-c", "copy"])
    else:
        concat_args.extend(["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-r", "30", "-an"])
    concat_args.extend(["-movflags", "+faststart", str(output_path)])
    try:
        run_process(
            concat_args,
            cwd=str(chunks_dir),
            on_heartbeat=lambda: None,
        )
    except Exception:
        if used_fast_local_concat and allow_fast_local_concat:
            try:
                output_path.unlink(missing_ok=True)
            except OSError:
                pass
            return _build_background_mosaic(
                job_id=job_id,
                work_dir=work_dir,
                seed_key=seed_key,
                target_duration_sec=target_duration_sec,
                variant_index=variant_index,
                selection_seed_key=selection_seed_key,
                excluded_background_ids=excluded_background_ids,
                allow_fast_local_concat=False,
            )
        raise
    if not output_path.exists() or output_path.stat().st_size < 1024:
        return None
    output_duration = _safe_video_duration(output_path)
    readable_duration = _opencv_readable_video_duration(output_path)
    if min(output_duration, readable_duration) < float(target_duration_sec) - 0.25:
        if used_fast_local_concat and allow_fast_local_concat:
            try:
                output_path.unlink(missing_ok=True)
            except OSError:
                pass
            return _build_background_mosaic(
                job_id=job_id,
                work_dir=work_dir,
                seed_key=seed_key,
                target_duration_sec=target_duration_sec,
                variant_index=variant_index,
                selection_seed_key=selection_seed_key,
                excluded_background_ids=excluded_background_ids,
                allow_fast_local_concat=False,
            )
        return None

    recipe_path.write_text(
        json.dumps(
            {
                "version": 1,
                "jobId": job_id,
                "seedKey": seed_key,
                "selectionSeedKey": selection_seed,
                "selectionStrategy": BACKGROUND_MOSAIC_SELECTION_STRATEGY,
                "variantCursor": variant_cursor,
                "variantOffset": variant_offset,
                "poolCycle": pool_cycle,
                "excludedBackgroundCount": len(excluded_ids),
                "targetDurationSec": round(float(target_duration_sec), 3),
                "mosaicDurationSec": round(elapsed, 3),
                "outputDurationSec": round(output_duration, 3),
                "readableDurationSec": round(readable_duration, 3),
                "segments": segments,
                "output": str(output_path),
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return output_path, _background_seed(seed_key, "mosaic"), 0.0


def _prepare_master_background(row, job_id: str, work_dir: Path, target_duration_sec: float) -> tuple[Path, int, float]:
    variant_index = int(row["variant_index"] if "variant_index" in row.keys() and row["variant_index"] is not None else 0)
    seed_key = f"{job_id}:{_row_str(row, 'created_at')}:{_row_str(row, 'poster_seed')}"
    mosaic = _build_background_mosaic(
        job_id=job_id,
        work_dir=work_dir,
        seed_key=seed_key,
        target_duration_sec=target_duration_sec,
        variant_index=variant_index,
    )
    if mosaic is not None:
        return mosaic
    return _pick_background_for_master_row(row, job_id, target_duration_sec)


def _prepare_variant_background(
    variant_job_id: str,
    variant_index: int,
    parent_job_id: str,
    work_dir: Path,
    target_duration_sec: float,
) -> tuple[Path, int, float]:
    seed_key = f"{parent_job_id}:{variant_job_id}:{variant_index}"
    selection_seed = f"{parent_job_id}:background-mosaic"
    with _locked_background_selection(selection_seed):
        excluded_background_ids = _used_background_ids_for_parent(parent_job_id, exclude_job_id=variant_job_id)
        mosaic = _build_background_mosaic(
            job_id=variant_job_id,
            work_dir=work_dir,
            seed_key=seed_key,
            selection_seed_key=selection_seed,
            target_duration_sec=target_duration_sec,
            variant_index=variant_index,
            excluded_background_ids=excluded_background_ids,
        )
    if mosaic is not None:
        return mosaic
    return _pick_background_for_variant(variant_index, parent_job_id, target_duration_sec)


def _pick_background_for_variant(variant_index: int, parent_job_id: str, target_duration_sec: float) -> tuple[Path, int, float]:
    """Return (background_video_path, seed, start_sec) for the given variant.

    Variants must not look like duplicate uploads. We use a parent-specific
    shuffled pool, then rotate each reused file through distinct timeline
    buckets so repeated batches avoid the same visual window.
    """
    backgrounds = _ordered_background_candidates(parent_job_id)
    zero_based = max(0, int(variant_index) - 1)
    bg = backgrounds[zero_based % len(backgrounds)]
    bg_id = _background_identity(bg)
    seed = _background_seed(parent_job_id, variant_index, bg_id)
    try:
        bg_path = ensure_minecraft_background_candidate(bg)
    except Exception:
        bg_path = select_minecraft_background(f"{parent_job_id}:{variant_index}:fallback")
        bg = {"durationSec": 0.0}
    bg_duration = _candidate_duration(bg, bg_path)
    start_sec = _background_start_sec(
        seed=seed,
        zero_based_index=zero_based,
        pool_size=len(backgrounds),
        background_duration_sec=bg_duration,
        target_duration_sec=target_duration_sec,
    )
    return bg_path, seed, start_sec


def _pick_background_for_master_row(row, job_id: str, target_duration_sec: float) -> tuple[Path, int, float]:
    variant_index = int(row["variant_index"] if "variant_index" in row.keys() and row["variant_index"] is not None else 0)
    seed_key = f"{job_id}:{_row_str(row, 'created_at')}:{_row_str(row, 'poster_seed')}"
    backgrounds = _ordered_background_candidates(seed_key)
    zero_based = max(0, variant_index - 1)
    candidate = backgrounds[zero_based % len(backgrounds)]
    bg_id = _background_identity(candidate)
    seed = _background_seed(seed_key, variant_index, bg_id)
    try:
        bg_path = ensure_minecraft_background_candidate(candidate)
    except Exception:
        bg_path = select_minecraft_background(f"{job_id}:{variant_index}:fallback")
        candidate = {"durationSec": 0.0}
    bg_duration = _candidate_duration(candidate, bg_path)
    start_sec = _background_start_sec(
        seed=seed,
        zero_based_index=zero_based,
        pool_size=len(backgrounds),
        background_duration_sec=bg_duration,
        target_duration_sec=target_duration_sec,
    )
    return bg_path, seed, start_sec


def _existing_artifact_path(artifacts: dict, keys: tuple[str, ...]) -> Path | None:
    for key in keys:
        raw = str(artifacts.get(key) or "").strip()
        if not raw:
            continue
        path = Path(raw)
        if path.exists():
            return path
    return None


def _newest_matching_artifact(root: Path, patterns: tuple[str, ...]) -> Path | None:
    """First pattern in preference order that matches, newest file within it."""

    for pattern in patterns:
        try:
            matches = sorted(
                root.glob(pattern),
                key=lambda item: item.stat().st_mtime,
                reverse=True,
            )
        except OSError:
            continue
        if matches:
            return matches[0]
    return None


def resolve_batch_case_artifacts(parent_work_dir: Path) -> tuple[Path | None, Path | None, Path | None]:
    """Find the source case video, scene plan, and negative profile for variants."""
    case_video: Path | None = None
    case_plan: Path | None = None
    negative_profile: Path | None = None

    reports = sorted(parent_work_dir.glob("**/*_v1_precise_report.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    if reports:
        try:
            report_payload = json.loads(reports[0].read_text(encoding="utf-8"))
            artifacts = dict(report_payload.get("artifacts") or {})
            case_video = _existing_artifact_path(
                artifacts,
                (
                    "selected_video",
                    "video_v7",
                    "video_v6",
                    "video_v5",
                    "video_v4",
                    "video_v3",
                    "video_v2",
                    "video_v1",
                    "case_video",
                ),
            )
            case_plan = _existing_artifact_path(
                artifacts,
                (
                    "selected_plan",
                    "plan_v7",
                    "plan_v6",
                    "plan_v5",
                    "plan_v4",
                    "plan_v3",
                    "plan_v2",
                    "plan_v1",
                    "case_plan",
                    "plan",
                ),
            )
            negative_profile = _existing_artifact_path(artifacts, ("negative_profile",))
        except Exception:
            pass

    if case_video is None:
        case_video = _newest_matching_artifact(
            parent_work_dir,
            (
                "**/*_admission_geometry_case.mp4",
                "**/*_full_video_case_v7*.mp4",
                "**/*_full_video_case_v6*.mp4",
                "**/*_full_video_case_v5*.mp4",
                "**/*_full_video_case_v4_precise.mp4",
            ),
        )

    if case_plan is None and case_video is not None:
        plan_candidate = case_video.with_suffix(".plan.json")
        if plan_candidate.exists():
            case_plan = plan_candidate

    if case_plan is None:
        case_plan = _newest_matching_artifact(
            parent_work_dir,
            (
                "**/*_full_video_plan_v7*.json",
                "**/*_full_video_plan_v6*.json",
                "**/*_full_video_plan_v5*.json",
                "**/*_full_video_plan_v4*.json",
                "**/*_full_video_plan.json",
            ),
        )

    if negative_profile is None:
        profiles = sorted(parent_work_dir.glob("**/*_negative_profile.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        if profiles:
            negative_profile = profiles[0]

    return case_video, case_plan, negative_profile


def _rebase_master_artifact_path(
    path: Path | None,
    *,
    live_work_dir: Path,
    stable_work_dir: Path,
) -> Path | None:
    """Map a live parent artifact to the same file in its snapshot lease."""

    if path is None:
        return None
    try:
        relative = path.resolve().relative_to(live_work_dir.resolve())
    except (OSError, ValueError):
        return path
    candidate = stable_work_dir / relative
    return candidate if candidate.is_file() else None


def _write_variant_snapshot_broll_ledger(
    *,
    ledger_path: Path,
    live_work_dir: Path,
    stable_work_dir: Path,
    output_path: Path,
) -> Path:
    """Bind a parent's B-roll ledger to its immutable snapshot assets.

    Ledger paths are absolute by design. Copying the JSON into the snapshot
    therefore does not by itself protect a render from an operator janitor
    pruning the live parent mid-compose. Variants get a tiny private ledger
    whose paths point at the snapshot lease; the source audio and each body
    B-roll item then remain available for the complete render.
    """

    payload = json.loads(ledger_path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise RuntimeError("Parent standalone B-roll asset package is malformed.")

    def stable_path(value: object, label: str) -> str:
        source = Path(str(value or ""))
        mapped = _rebase_master_artifact_path(
            source,
            live_work_dir=live_work_dir,
            stable_work_dir=stable_work_dir,
        )
        if mapped is None or not mapped.is_file():
            raise RuntimeError(f"Snapshot is missing the parent {label}: {source}")
        return str(mapped.resolve())

    for key, label in (("sourcePath", "source audio"), ("planPath", "B-roll plan")):
        payload[key] = stable_path(payload.get(key), label)
    items = [item for item in list(payload.get("items") or []) if isinstance(item, dict)]
    if not items:
        raise RuntimeError("Parent standalone B-roll asset package contains no media.")
    rebound: list[dict[str, Any]] = []
    for index, item in enumerate(items, start=1):
        row = dict(item)
        row["assetPath"] = stable_path(row.get("assetPath"), f"B-roll asset {index}")
        if row.get("previewPath"):
            row["previewPath"] = stable_path(
                row.get("previewPath"), f"B-roll preview {index}"
            )
        rebound.append(row)
    payload["items"] = rebound
    output_path.parent.mkdir(parents=True, exist_ok=True)
    staged = output_path.with_name(f".{output_path.name}.{uuid.uuid4().hex}.tmp")
    staged.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    staged.replace(output_path)
    return output_path


BRAND_CHARACTER_ASSET_PATTERN = re.compile(r"interviewcoder|levels|kled|cluely|dapital", re.IGNORECASE)


def _mirrored_character_asset_for_variant(
    asset_path: str,
    work_dir: Path,
    variant_profile: dict[str, Any] | None,
    mirror_key: str,
) -> str:
    """Return a horizontally flipped copy of the character PNG for variants.

    The compose script has no mirror flags, so mirrored variants get a flipped
    copy written into the job work dir. Brand characters are never mirrored
    because their logo/text would render reversed.
    """
    profile = dict(variant_profile or {})
    if not profile.get("is_variant") or not bool(profile.get(mirror_key)):
        return asset_path
    source = Path(str(asset_path or ""))
    if not source.exists():
        return asset_path
    if BRAND_CHARACTER_ASSET_PATTERN.search(source.stem):
        return asset_path
    mirrored = work_dir / f"{source.stem}_mirrored{source.suffix}"
    try:
        if not (mirrored.exists() and mirrored.stat().st_size > 0):
            image = cv2.imread(str(source), cv2.IMREAD_UNCHANGED)
            if image is None:
                return asset_path
            if not cv2.imwrite(str(mirrored), cv2.flip(image, 1)):
                return asset_path
    except Exception:
        return asset_path
    return str(mirrored)


def _variant_outro_pad_sec(variant_profile: dict[str, Any] | None) -> float:
    profile = dict(variant_profile or {})
    if not profile.get("is_variant"):
        return 0.0
    seed = str(profile.get("seed") or "")
    return round(0.2 + _seeded_unit(seed, "outro_pad") * 0.8, 3)


MUSIC_BED_POOL_DIR = (
    Path(__file__).resolve().parents[3] / "apps" / "web" / "public" / "assets" / "music" / "selected-tracks"
)


def _variant_music_bed_choice(variant_profile: dict[str, Any] | None) -> tuple[Path, float, float] | None:
    """Seeded (track, start_offset_sec, volume) pick from the production-
    approved music pool. None for parents or when the pool is unavailable."""
    if not variant_profile or not variant_profile.get("is_variant"):
        return None
    seed = str(variant_profile.get("seed") or "")
    if not seed:
        return None
    try:
        tracks = sorted(item for item in MUSIC_BED_POOL_DIR.glob("*.mp3") if item.is_file())
    except OSError:
        return None
    if not tracks:
        return None
    track = tracks[int(hashlib.sha256(f"{seed}:music_track".encode()).hexdigest()[:8], 16) % len(tracks)]
    start_offset = _seeded_unit(seed, "music_offset") * 45.0
    volume = 0.055 + _seeded_unit(seed, "music_volume") * 0.035
    return track, start_offset, volume


def _apply_variant_music_bed(
    input_path: Path,
    work_dir: Path,
    variant_profile: dict[str, Any] | None,
    *,
    on_heartbeat: Callable[[], None] | None = None,
) -> tuple[Path, dict[str, Any] | None]:
    """Mix a low-volume seeded music bed under the narration (variants only).

    The strongest audio-fingerprint breaker between sibling variants: pitch/EQ
    keep the RMS envelope nearly identical, a different bed does not. Video
    stream is copied; best-effort — failure returns the input unchanged.
    """
    choice = _variant_music_bed_choice(variant_profile)
    if choice is None:
        return input_path, None
    track, start_offset, volume = choice
    if not ffprobe_has_audio(input_path):
        return input_path, None
    output_path = work_dir / f"{input_path.stem}_music_bed.mp4"
    filter_complex = (
        f"[1:a]atrim=start={start_offset:.2f},asetpts=PTS-STARTPTS,"
        f"aloop=loop=-1:size=2e9,volume={volume:.3f}[bed];"
        f"[0:a][bed]amix=inputs=2:duration=first:normalize=0[aout]"
    )
    args = [
        "ffmpeg", "-y",
        "-i", str(input_path),
        "-stream_loop", "-1", "-i", str(track),
        "-filter_complex", filter_complex,
        "-map", "0:v", "-map", "[aout]",
        "-c:v", "copy",
        "-c:a", "aac", "-b:a", "128k",
        "-movflags", "+faststart",
        str(output_path),
    ]
    try:
        run_process(args, on_heartbeat=on_heartbeat)
    except Exception as error:
        if "stopped by user" in str(error).lower():
            raise
        return input_path, None
    if not output_path.exists() or output_path.stat().st_size < 1024:
        return input_path, None
    meta = {"track": track.name, "startOffsetSec": round(start_offset, 2), "volume": round(volume, 3)}
    return output_path, meta


def _apply_variant_outro_pad(
    input_path: Path,
    work_dir: Path,
    variant_profile: dict[str, Any] | None,
    *,
    on_heartbeat: Callable[[], None] | None = None,
) -> Path:
    """Append a seed-derived 0.2-1.0s outro pad (frozen last frame + silence).

    Keeps sibling variants from sharing the exact duration, frame count, and
    byte size. Best-effort: any failure falls back to the unpadded input.
    """
    pad_sec = _variant_outro_pad_sec(variant_profile)
    if pad_sec <= 0.0:
        return input_path
    output_path = work_dir / f"{input_path.stem}_outro_pad.mp4"
    args = [
        "ffmpeg",
        "-y",
        "-i",
        str(input_path),
        "-vf",
        f"tpad=stop_mode=clone:stop_duration={pad_sec:.3f}",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
    ]
    if ffprobe_has_audio(input_path):
        args.extend(["-af", f"apad=pad_dur={pad_sec:.3f}", "-c:a", "aac", "-b:a", "128k"])
    args.extend(["-movflags", "+faststart", str(output_path)])
    try:
        run_process(args, on_heartbeat=on_heartbeat)
    except Exception as error:
        if "stopped by user" in str(error).lower():
            raise
        return input_path
    return output_path if output_path.exists() and output_path.stat().st_size > 1024 else input_path


def _remix_preappended_hard_ad_for_variant(
    *,
    input_path: Path,
    work_dir: Path,
    variant_job_id: str,
    hard_ad_start_sec: float,
    variant_profile: dict[str, Any] | None,
    on_heartbeat: Callable[[], None] | None = None,
) -> Path:
    """Visibly transform a batch variant's baked-in hard-ad tail.

    Character and subtitle timelines are clipped before this boundary, so this
    pass changes the ad's presentation without duplicating its baked-in Peter,
    Stewie, captions or CTA.
    """

    mode = profile_hard_ad_mode(variant_profile)
    filter_complex = build_preappended_hard_ad_visual_filter(hard_ad_start_sec, mode)
    output_path = work_dir / f"{variant_job_id}_hard_ad_remixed.mp4"
    command = [
        "ffmpeg",
        "-y",
        "-i",
        str(input_path),
        "-filter_complex",
        filter_complex,
        "-map",
        "[v]",
    ]
    if ffprobe_has_audio(input_path):
        command.extend(["-map", "0:a:0", "-c:a", "copy"])
    command.extend(
        [
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(output_path),
        ]
    )
    run_process(command, on_heartbeat=on_heartbeat)
    validate_render_duration(input_path, output_path, "Batch hard-ad remix")
    if not output_path.is_file() or output_path.stat().st_size <= 1024:
        raise RuntimeError("Batch hard-ad remix did not produce a usable video.")
    input_sha256 = _sha256_file(input_path)
    output_sha256 = _sha256_file(output_path)
    if input_sha256 == output_sha256:
        raise RuntimeError("Batch hard-ad remix left the video byte-identical to its parent.")
    _atomic_write_json(
        work_dir / "hard_ad_variant_remix.json",
        {
            "version": 2,
            "jobId": variant_job_id,
            "hardAdStartSec": round(float(hard_ad_start_sec), 3),
            "mode": mode,
            "input": str(input_path.resolve()),
            "inputSha256": input_sha256,
            "output": str(output_path.resolve()),
            "outputSha256": output_sha256,
            "remixed": True,
        },
    )
    return output_path


def _mark_batch_variant_failed(
    variant_job_id: str,
    *,
    parent_job_id: object | None,
    error: object,
) -> None:
    """Record a local terminal failure and immediately reconcile its lineage."""

    message = str(error or "Variant render failed").strip() or "Variant render failed"
    update_job(
        variant_job_id,
        {
            "status": "FAILED",
            "phase": "Failed",
            "error_message": message,
        },
    )
    clean_parent_id = str(parent_job_id or "").strip()
    if not clean_parent_id:
        return
    try:
        reconcile_declared_fanout(clean_parent_id)
    except Exception as exc:
        # The FAILED row is authoritative. A scheduler/API reconciliation is an
        # idempotent backstop if this best-effort wake-up cannot run here.
        print(
            f"[batch-variant] could not reconcile {clean_parent_id} after "
            f"{variant_job_id} failed: {exc}",
            flush=True,
        )


def render_batch_variant_job(variant_job_id: str) -> None:
    """Render a single background-swap variant of a completed growth job.

    The variant job row must already exist in the DB with parent_job_id and
    variant_index set. This function:
      1. Resolves the parent job's case_video, plan, negative_profile
      2. Picks a background file + seed based on variant_index
      3. Runs compose_case_only_with_minecraft.py (fast – skips all AI steps)
      4. Re-uses the existing subtitle track from the parent job
      5. Burns subtitles and marks the variant COMPLETED
    """
    row = get_job_row(variant_job_id)
    if row is None:
        return

    parent_job_id = row["parent_job_id"] if "parent_job_id" in row.keys() else None
    variant_index = int(row["variant_index"] if "variant_index" in row.keys() and row["variant_index"] is not None else 0)

    if not parent_job_id:
        _mark_batch_variant_failed(
            variant_job_id,
            parent_job_id=None,
            error="Missing parent_job_id",
        )
        return

    parent_row = get_job_row(parent_job_id)
    if parent_row is None:
        _mark_batch_variant_failed(
            variant_job_id,
            parent_job_id=parent_job_id,
            error="Parent job not found",
        )
        return

    live_parent_work_dir = Path(str(parent_row["work_dir"] or ""))
    stable_parent_work_dir = batch_master_snapshot_work_dir(str(parent_job_id))

    # A completed InterviewCoder master writes this deterministic proof before
    # its atomically published snapshot. Trust that immutable proof instead of
    # re-reading a live parent directory that an operator janitor may prune
    # between individual validation reads.
    parent_quality: dict[str, Any] | None = None
    if stable_parent_work_dir is not None:
        parent_quality = read_interviewcoder_master_quality_proof(
            parent_row,
            work_dir=stable_parent_work_dir,
        )

    if parent_quality is None:
        # Legacy/no-snapshot masters still use the live deterministic contract.
        # Repair a partially pruned directory first when a complete snapshot is
        # available but its older manifest lacks the quality proof.
        restored = restore_batch_master_work_dir(parent_row)
        if restored is not None:
            live_parent_work_dir = restored
        parent_quality = interviewcoder_master_quality_verdict(parent_row)
    if not parent_quality.get("ok"):
        _mark_batch_variant_failed(
            variant_job_id,
            parent_job_id=parent_job_id,
            error=str(
                parent_quality.get("reason")
                or "Parent master failed the InterviewCoder publish contract."
            ),
        )
        return

    if stable_parent_work_dir is None and not live_parent_work_dir.exists():
        # A reclaimer may have taken the master's work dir after the variant
        # rows were created. Rebuild it from the snapshot before giving up.
        restored = restore_batch_master_work_dir(parent_row)
        if restored is None:
            _mark_batch_variant_failed(
                variant_job_id,
                parent_job_id=parent_job_id,
                error=(
                    "Parent work dir missing and no master snapshot survives; "
                    "re-render the master to fan it."
                ),
            )
            return
        live_parent_work_dir = restored

    parent_work_dir = stable_parent_work_dir or live_parent_work_dir
    case_video, case_plan, negative_profile = resolve_batch_case_artifacts(parent_work_dir)
    if stable_parent_work_dir is not None:
        case_video = _rebase_master_artifact_path(
            case_video,
            live_work_dir=live_parent_work_dir,
            stable_work_dir=stable_parent_work_dir,
        )
        case_plan = _rebase_master_artifact_path(
            case_plan,
            live_work_dir=live_parent_work_dir,
            stable_work_dir=stable_parent_work_dir,
        )
        negative_profile = _rebase_master_artifact_path(
            negative_profile,
            live_work_dir=live_parent_work_dir,
            stable_work_dir=stable_parent_work_dir,
        )

    if case_video is None:
        _mark_batch_variant_failed(
            variant_job_id,
            parent_job_id=parent_job_id,
            error="Could not find case video in parent job",
        )
        return
    broll_asset_ledger = parent_work_dir / BROLL_ASSET_LEDGER_NAME
    if not broll_asset_ledger.is_file():
        _mark_batch_variant_failed(
            variant_job_id,
            parent_job_id=parent_job_id,
            error="Parent standalone B-roll asset package is missing.",
        )
        return

    # Work dir for this variant
    work_dir = JOBS_DIR / variant_job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    if stable_parent_work_dir is not None:
        try:
            broll_asset_ledger = _write_variant_snapshot_broll_ledger(
                ledger_path=broll_asset_ledger,
                live_work_dir=live_parent_work_dir,
                stable_work_dir=stable_parent_work_dir,
                output_path=work_dir / "broll_asset_ledger.snapshot.json",
            )
        except Exception as exc:
            _mark_batch_variant_failed(
                variant_job_id,
                parent_job_id=parent_job_id,
                error=str(exc).strip() or "Master snapshot B-roll package is unusable.",
            )
            return

    parent_original_path = Path(str(parent_row["original_path"] or ""))
    if stable_parent_work_dir is not None:
        stable_original = _rebase_master_artifact_path(
            parent_original_path,
            live_work_dir=live_parent_work_dir,
            stable_work_dir=stable_parent_work_dir,
        )
        if stable_original is None or not stable_original.is_file():
            _mark_batch_variant_failed(
                variant_job_id,
                parent_job_id=parent_job_id,
                error="Master snapshot is missing the original audio timeline.",
            )
            return
        parent_original_path = stable_original

    parent_context = dict(parent_row)
    parent_context["work_dir"] = str(parent_work_dir)
    parent_context["original_path"] = str(parent_original_path)
    update_current_job_work_dir(variant_job_id, work_dir)
    variant_profile = variant_visual_profile_for_row(variant_job_id, row)
    write_variant_visual_profile(work_dir, variant_job_id, variant_profile)
    STOP_REQUESTED_JOB_IDS.discard(variant_job_id)

    update_job(
        variant_job_id,
        {
            "status": "PROCESSING",
            "phase": "Background Composite",
            "progress": 10,
            "work_dir": str(work_dir),
            "original_path": str(parent_original_path),
            "error_message": None,
        },
    )

    # Pick background + seed
    case_duration = _safe_video_duration(case_video)
    background_video, bg_seed, bg_start_sec = _prepare_variant_background(
        variant_job_id,
        variant_index,
        str(parent_job_id),
        work_dir,
        case_duration,
    )
    background_video = _ensure_background_video(
        background_video,
        work_dir,
        case_duration,
        background_start_sec=bg_start_sec,
    )

    stewie_asset, peter_asset = choose_character_assets(json.loads(row["selected_character_ids"]))
    stewie_asset = _mirrored_character_asset_for_variant(stewie_asset, work_dir, variant_profile, "stewie_mirror")
    peter_asset = _mirrored_character_asset_for_variant(peter_asset, work_dir, variant_profile, "peter_mirror")
    compose_output = work_dir / f"{variant_job_id}_final.mp4"
    background_output = work_dir / f"{variant_job_id}_minecraft_bg_segment.mp4"
    debug_json = work_dir / f"{variant_job_id}_compose_debug.json"
    parent_track = subtitle_track_path_for_job(parent_work_dir)
    parent_speaker_track = speaker_track_path_for_job(parent_work_dir)
    compose_subtitle_track = parent_track
    compose_speaker_track = parent_speaker_track
    hard_ad_start_sec: float | None = None

    try:
        if row_hard_ad_id(parent_row) and row_hard_ad_id(parent_row) == row_hard_ad_id(row):
            parent_original_value = str(parent_original_path)
            if not parent_original_value:
                raise RuntimeError("Batch variant parent hard-ad source path is missing.")
            hard_ad_start_sec = _hard_ad_start_for_visual_qa(
                str(parent_job_id),
                parent_context,
                Path(parent_original_value),
                parent_work_dir,
            )
            if hard_ad_start_sec is None:
                raise RuntimeError("Batch variant parent hard-ad boundary is unavailable.")
            if not parent_speaker_track.exists():
                raise RuntimeError(
                    "Batch variant parent speaker track is missing; refusing to duplicate hard-ad characters."
                )
            compose_speaker_track, compose_subtitle_track = _resolve_hard_ad_overlay_tracks(
                speaker_track=parent_speaker_track,
                subtitle_track=parent_track,
                output_dir=work_dir,
                source_work_dir=parent_work_dir,
                hard_ad_start_sec=hard_ad_start_sec,
            )
    except Exception as exc:
        _mark_batch_variant_failed(
            variant_job_id,
            parent_job_id=parent_job_id,
            error=str(exc).strip() or "Variant hard-ad overlay boundary failed",
        )
        return

    try:
        protected_handles = _batch_variant_creator_handles(row, parent_row)
        if protected_handles:
            parent_original = parent_original_path
            if committed_creator_sanitized_source(
                str(parent_job_id),
                parent_work_dir,
                unchanged_source=parent_original,
            ) is None:
                raise CreatorContaminationError(
                    "Batch variant parent is missing a valid creator-cleanup commit."
                )
            try:
                creator_commit = json.loads(
                    creator_contamination_commit_path(parent_work_dir).read_text(encoding="utf-8") or "{}"
                )
            except Exception as exc:
                raise CreatorContaminationError(
                    "Batch variant parent creator-cleanup commit is unreadable."
                ) from exc
            if not parent_track.exists() or _sha256_file(parent_track) != str(
                creator_commit.get("subtitleTrackSha256") or ""
            ):
                raise CreatorContaminationError(
                    "Batch variant parent subtitle track does not match its creator-cleanup commit."
                )

        compose_args = [
            sys.executable,
            str(COMPOSE_WITH_MINECRAFT),
            "--original",
            str(parent_original_path),
            "--case-only",
            str(case_video),
            "--broll-ledger",
            str(broll_asset_ledger),
            "--minecraft",
            str(background_video),
            "--output",
            str(compose_output),
            "--background-output",
            str(background_output),
            "--debug-json",
            str(debug_json),
            "--seed",
            str(bg_seed),
            "--background-start-sec",
            f"{bg_start_sec:.3f}",
            "--stewie-asset",
            stewie_asset,
            "--peter-asset",
            peter_asset,
            "--stewie-template",
            str(ORIGINAL_STEWIE_TEMPLATE),
            "--peter-template",
            str(ORIGINAL_PETER_TEMPLATE),
        ]
        parent_hard_ad_remix_manifest = hard_ad_master_remix_manifest_path(parent_work_dir)
        if parent_hard_ad_remix_manifest.is_file():
            compose_args.extend(["--hard-ad-manifest", str(parent_hard_ad_remix_manifest)])
        compose_args.extend(profile_compose_args(variant_profile))
        if compose_speaker_track.exists():
            compose_args.extend(["--speaker-track", str(compose_speaker_track)])
        if compose_subtitle_track.exists():
            compose_args.extend(["--subtitle-track", str(compose_subtitle_track)])
        if case_plan and case_plan.exists():
            compose_args.extend(["--plan", str(case_plan)])
        if negative_profile and negative_profile.exists():
            compose_args.extend(["--negative-profile", str(negative_profile)])

        run_process(
            compose_args,
            on_heartbeat=lambda: _advance_job_progress(variant_job_id, 68, 2, "Background Composite"),
        )
        compose_proof = validate_standalone_broll_compose_debug(debug_json)
        if not compose_proof.get("ok"):
            raise RuntimeError(str(compose_proof.get("reason") or "Standalone B-roll compose proof failed."))
        if _should_validate_authoritative_speaker_compose(
            compose_subtitle_track,
            compose_speaker_track,
        ):
            speaker_proof = validate_authoritative_speaker_compose_debug(
                debug_json,
                compose_speaker_track,
            )
            if not speaker_proof.get("ok"):
                raise RuntimeError(
                    str(speaker_proof.get("reason") or "Authoritative speaker compose proof failed.")
                )
        validate_render_duration(case_video, compose_output, "Batch composite")

        packaging_source = compose_output
        if hard_ad_start_sec is not None and not hard_ad_remix_uses_extracted_broll_only(parent_work_dir):
            packaging_source = _remix_preappended_hard_ad_for_variant(
                input_path=compose_output,
                work_dir=work_dir,
                variant_job_id=variant_job_id,
                hard_ad_start_sec=hard_ad_start_sec,
                variant_profile=variant_profile,
                on_heartbeat=lambda: _advance_job_progress(
                    variant_job_id,
                    70,
                    1,
                    "Hard-ad Remix",
                ),
            )

        base_web_output = base_video_path_for_job(work_dir, variant_job_id)
        update_job(variant_job_id, {"progress": 70, "phase": "Packaging"})
        voice_source = apply_voice_variation_for_profile(
            packaging_source,
            work_dir,
            variant_profile,
            on_heartbeat=lambda: _advance_job_progress(variant_job_id, 76, 1, "Voice Variation"),
        )
        if voice_source != compose_output:
            validate_render_duration(compose_output, voice_source, "Batch voice variation")

        # Reuse subtitle text/timing from the parent job; variants only change visual treatment.
        profile_position = profile_subtitle_position(str(row["subtitle_position"] or "bottom"), variant_profile)
        subtitle_position = character_safe_subtitle_position(row, profile_position)
        template_id = profile_subtitle_template(row["subtitle_template_id"], variant_profile)

        final_output: Path | None = None
        if parent_track.exists() and subtitle_position != "none":
            # Copy frames into variant work dir so subtitle artifacts remain self-contained.
            variant_track = subtitle_track_path_for_job(work_dir)
            _maybe_rewrite_subtitle_track_for_variant(
                source_track=parent_track,
                output_track=variant_track,
                row=row,
                parent_row=parent_row,
                variant_profile=variant_profile,
            )

            if hard_ad_start_sec is not None and not hard_ad_remix_uses_extracted_broll_only(parent_work_dir):
                _write_timeline_before(
                    variant_track,
                    variant_track,
                    hard_ad_start_sec,
                )

            payload = json.loads(variant_track.read_text(encoding="utf-8"))
            _assert_batch_variant_creator_subtitle_payload(row, parent_row, payload)
            parent_frames = subtitle_frames_dir_for_job(parent_work_dir)
            if parent_frames.exists() and _subtitle_payload_references_frames(payload):
                variant_frames = subtitle_frames_dir_for_job(work_dir)
                if not variant_frames.exists():
                    shutil.copytree(str(parent_frames), str(variant_frames))
            if payload.get("segments"):
                update_job(variant_job_id, {"progress": 90, "phase": "Subtitle Render"})
                output_path = subtitled_video_path_for_job(work_dir, variant_job_id, template_id)
                subtitle_input = voice_source
                if not _variant_direct_subtitle_render_enabled():
                    transcode_for_web(voice_source, base_web_output)
                    validate_render_duration(voice_source, base_web_output, "Batch web transcode")
                    subtitle_input = base_web_output
                run_process(
                    [
                        sys.executable,
                        str(BURN_SUBTITLES),
                        "--input",
                        str(subtitle_input),
                        "--track",
                        str(variant_track),
                        "--output",
                        str(output_path),
                        "--template",
                        template_id,
                        "--position",
                        subtitle_position,
                    ],
                    on_heartbeat=lambda: _advance_job_progress(variant_job_id, 98, 1, "Subtitle Render"),
                )
                final_output = output_path
                validate_render_duration(subtitle_input, final_output, "Batch subtitle render")

        if final_output is None:
            transcode_for_web(voice_source, base_web_output)
            validate_render_duration(voice_source, base_web_output, "Batch web transcode")
            final_output = base_web_output

        final_output, music_bed_meta = _apply_variant_music_bed(
            final_output,
            work_dir,
            variant_profile,
            on_heartbeat=lambda: _advance_job_progress(variant_job_id, 99, 1, "Packaging"),
        )
        if music_bed_meta and isinstance(variant_profile, dict):
            variant_profile["music_bed"] = music_bed_meta
        final_output = _apply_variant_outro_pad(
            final_output,
            work_dir,
            variant_profile,
            on_heartbeat=lambda: _advance_job_progress(variant_job_id, 99, 1, "Packaging"),
        )
        final_output = _append_hard_ad_if_configured(variant_job_id, row, final_output, work_dir, variant_profile)
        parent_final_path = Path(str(parent_row["final_path"] or "")) if str(parent_row["final_path"] or "").strip() else None
        _write_variant_uniqueness_report_safe(
            job_id=variant_job_id,
            work_dir=work_dir,
            final_video=final_output,
            variant_profile=variant_profile,
            parent_final_video=parent_final_path,
            parent_work_dir=parent_work_dir,
            compose_debug_path=debug_json,
            subtitle_track_path=subtitle_track_path_for_job(work_dir),
        )
        update_job(
            variant_job_id,
            {
                "status": "COMPLETED",
                "phase": "Ready to review",
                "progress": 100,
                "final_path": str(final_output),
                "resolution": _safe_video_resolution(
                    final_output,
                    _row_str(row, "resolution", ""),
                ),
                "preview_url": f"/api/jobs/{variant_job_id}/download",
                "error_message": None,
            },
        )
        handle_job_completed(variant_job_id)
    except Exception as exc:
        message = str(exc).strip() or "Variant render failed"
        if job_was_paused(variant_job_id, exc):
            mark_job_paused(variant_job_id)
        else:
            _mark_batch_variant_failed(
                variant_job_id,
                parent_job_id=parent_job_id,
                error=message,
            )


def trigger_queue() -> None:
    QUEUE_WAKE_EVENT.set()


def queue_loop(lane: str) -> None:
    while not STOP_EVENT.is_set():
        try:
            did_work = pump_queue_once(lane)
        except Exception:
            # A worker exception must be visible in the service journal. The
            # old blanket swallow made production jobs look alive at 1% with
            # no operator evidence explaining the failure.
            traceback.print_exc()
            did_work = False
        if did_work:
            continue
        QUEUE_WAKE_EVENT.wait(2.5)
        QUEUE_WAKE_EVENT.clear()


def start_worker() -> None:
    global WORKER_STARTED
    if WORKER_STARTED:
        return
    ensure_runtime_dirs()
    master_workers = _env_int("CODEX_MASTER_WORKERS", 1, minimum=0, maximum=4)
    variant_workers = _env_int("CODEX_VARIANT_WORKERS", 8, minimum=0, maximum=8)
    soft_ad_workers = _env_int("CODEX_SOFT_AD_WORKERS", 1, minimum=0, maximum=4)
    # The exclusive lane intentionally has NO python lane thread (A1): the
    # resident Node worker claims remotely over /api/worker/claim, and
    # CODEX_EXCLUSIVE_WORKERS (db.exclusive_worker_count) only gates whether
    # those claims are honored and how many may be PROCESSING at once.
    lanes: list[tuple[str, int]] = [
        ("master", master_workers),
        ("variant", variant_workers),
        ("soft_ad", soft_ad_workers),
    ]
    for lane, count in lanes:
        for index in range(count):
            thread = threading.Thread(
                target=queue_loop,
                args=(lane,),
                name=f"codex-video-queue-{lane}-{index + 1}",
                daemon=True,
            )
            thread.start()
            WORKER_THREADS.append(thread)
    WORKER_STARTED = True
    QUEUE_WAKE_EVENT.set()


def stop_worker() -> None:
    STOP_EVENT.set()
    QUEUE_WAKE_EVENT.set()
    with PROCESS_LOCK:
        active_jobs = list(ACTIVE_JOBS.items())
    for job_id, work_dir in active_jobs:
        terminate_job_processes(job_id, work_dir)


# ---------------------------------------------------------------------------
# Fix Segments: partial re-extraction for user-marked bad time ranges
# ---------------------------------------------------------------------------

FIX_ANNOTATIONS_FILE = RUNTIME_DIR / "fix_annotations.jsonl"


def _update_fix_state(job_id: str, patch: dict) -> None:
    row = get_job_row(job_id)
    if row is None:
        return
    current = {}
    if "fix_state_json" in row.keys() and row["fix_state_json"]:
        try:
            current = json.loads(row["fix_state_json"])
        except Exception:
            pass
    current.update(patch)
    update_job(job_id, {"fix_state_json": json.dumps(current, ensure_ascii=False)})


def _fix_audit_binding(
    *,
    original: Path,
    plan: Path,
    processed: Path,
    negative_profile: Path | None = None,
    manual_evidence: Path | None = None,
) -> dict[str, object]:
    """Build the same media-aware binding emitted by targeted-audit.

    Keep this compatibility wrapper for callers/tests that still use the Fix
    helper name, but do not maintain a second artifact contract here.  The
    shared producer/consumer binding includes decoded media durations in
    addition to hashes and byte sizes.
    """

    return targeted_audit_artifact_binding(
        original=original,
        plan=plan,
        processed=processed,
        negative_profile=negative_profile,
        manual_region_evidence=manual_evidence,
    )


def _validated_fix_audit_issues(
    payload: object,
    *,
    original: Path,
    plan: Path,
    processed: Path,
    focus_start: float,
    focus_end: float,
    negative_profile: Path | None = None,
    manual_evidence: Path | None = None,
) -> list[dict[str, Any]]:
    """Validate one real, immutable provider verdict before acting on it."""

    if not targeted_audit_payload_is_reusable(
        payload,
        original=original,
        plan=plan,
        processed=processed,
        negative_profile=negative_profile,
        manual_region_evidence=manual_evidence,
        focus_start=focus_start,
        focus_end=focus_end,
    ):
        raise RuntimeError(
            "B-roll verification is missing, stale, unbound, incomplete, or not "
            "a real provider verdict for the requested media window."
        )
    return list(payload.get("issues") or [])


def _fix_verification_end(original: Path, processed: Path) -> float:
    """Return a full-audit boundary both decoded videos can actually cover.

    Re-applying an extraction plan can end one or two frames before the source.
    The targeted-audit producer correctly clamps to that shorter duration, so
    asking the consumer to validate against the longer source duration makes a
    genuine provider verdict look stale or unbound.
    """

    return round(
        min(_safe_video_duration(original), _safe_video_duration(processed)),
        3,
    )


def _resolve_job_artifacts(job_id: str):
    """Return (original_path, case_video, case_plan, negative_profile, work_dir) for a completed job."""
    row = get_job_row(job_id)
    if row is None:
        return None, None, None, None, None

    work_dir = Path(str(row["work_dir"] or ""))
    original_path = Path(str(row["original_path"] or "")) if row["original_path"] else None
    if work_dir.exists():
        committed_original = committed_creator_sanitized_source(
            job_id,
            work_dir,
            unchanged_source=original_path,
        )
        if committed_original is not None:
            original_path = committed_original
        elif source_identity_handles(row):
            # Fix Editor must never fall back to the raw/pre-cleanup source for
            # a protected Remix job when its sanitizer commit is missing or
            # damaged.
            return None, None, None, None, work_dir

    case_video: Path | None = None
    case_plan: Path | None = None
    negative_profile: Path | None = None

    if work_dir.exists():
        reports = sorted(work_dir.glob("**/*_v1_precise_report.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        if reports:
            try:
                rp = json.loads(reports[0].read_text(encoding="utf-8"))
                artifacts = dict(rp.get("artifacts") or {})
                sv = str(artifacts.get("selected_video") or "").strip()
                if sv and Path(sv).exists():
                    case_video = Path(sv)
                neg = str(artifacts.get("negative_profile") or "").strip()
                if neg and Path(neg).exists():
                    negative_profile = Path(neg)
            except Exception:
                pass
        if case_video is None:
            vids = sorted(work_dir.glob("**/*_full_video_case_v4_precise.mp4"), key=lambda p: p.stat().st_mtime, reverse=True)
            if vids:
                case_video = vids[0]
        if negative_profile is None:
            profs = sorted(work_dir.glob("**/*_negative_profile.json"), key=lambda p: p.stat().st_mtime, reverse=True)
            if profs:
                negative_profile = profs[0]

        # A selected report points at the plan that entered post-selection,
        # not necessarily the plan that ultimately failed.  Coverage and QA
        # failures often have a later paired ``*_post_selection_vN`` video and
        # plan.  Repairing the earlier selection can show a different retained
        # duration and silently fix the wrong pixels, so bind the editor to the
        # newest executable plan that has its exact rendered video sibling.
        paired_plans: list[tuple[float, Path, Path]] = []
        for plan in work_dir.glob("**/*.plan.json"):
            video = Path(str(plan)[: -len(".plan.json")] + ".mp4")
            if video.is_file():
                paired_plans.append((plan.stat().st_mtime, video, plan))
        if paired_plans:
            _mtime, case_video, case_plan = max(paired_plans, key=lambda item: item[0])

    if case_video and case_plan is None:
        cp = case_video.with_suffix(".plan.json")
        if cp.exists():
            case_plan = cp

    return original_path, case_video, case_plan, negative_profile, work_dir


def run_fix_segments_job(
    job_id: str,
    segments: list[dict],
    force_recompose: bool = False,
    artifact_binding: dict | None = None,
    repair_mode: str = "qa",
    coverage_required_sec: float | None = None,
) -> None:
    """Partially re-extract user-marked bad time ranges and recompose the final video.

    Segments is a list of {"start": float, "end": float, "issue_type": str}.
    This function:
      1. Runs run_full_video_targeted_audit.py with --start/--end on each segment
      2. Aggregates all issues into a combined audit JSON
      3. Runs run_apply_full_video_qa_repairs.py to patch the plan
      4. Runs run_apply_full_video_plan.py to re-extract with the patched plan
      5. Re-composes with the same Minecraft background (same seed = same bg clip)
      6. Re-burns subtitles from existing track
      7. Updates job final_path
    """
    row = get_job_row(job_id)
    if row is None:
        return
    if job_has_children(job_id):
        _update_fix_state(
            job_id,
            {
                "status": "failed",
                "error": (
                    "This master already has Variant children; repair requires "
                    "a new master lineage."
                ),
            },
        )
        return

    original_path, case_video, case_plan, negative_profile, work_dir = _resolve_job_artifacts(job_id)

    if not original_path or not original_path.exists():
        _update_fix_state(job_id, {"status": "failed", "error": "Original video not found"})
        return
    if not case_video or not case_video.exists():
        _update_fix_state(job_id, {"status": "failed", "error": "Case video not found"})
        return
    if not case_plan or not case_plan.exists():
        _update_fix_state(job_id, {"status": "failed", "error": "Plan file not found"})
        return

    try:
        fix_hard_ad_start_sec = _hard_ad_start_for_visual_qa(
            job_id, row, original_path, work_dir
        )
    except Exception as exc:
        _update_fix_state(
            job_id,
            {"status": "failed", "error": f"Hard-ad boundary check failed: {exc}"},
        )
        return

    manual_segments = [segment for segment in segments if segment.get("regions_norm")]
    excluded_segments = [
        segment
        for segment in segments
        if not segment.get("regions_norm")
        and str(segment.get("issue_type") or "")
        in {"background_leak", "character_leak", "subtitle_leak"}
    ]
    has_operator_annotation = bool(manual_segments or excluded_segments)
    if has_operator_annotation and not manual_binding_matches(
        artifact_binding,
        original_path,
        case_plan,
    ):
        _update_fix_state(
            job_id,
            {
                "status": "failed",
                "error": "Manual B-roll evidence no longer matches the source and plan. Reload before retrying.",
            },
        )
        return

    fix_dir = work_dir / "fix_segments"
    fix_dir.mkdir(parents=True, exist_ok=True)

    manual_evidence_path: Path | None = None
    manual_evidence_payload: dict[str, Any] | None = None
    manual_bound_plan_path: Path | None = None
    if has_operator_annotation:
        # Preserve the exact plan bytes the UI annotation was bound to. The
        # repaired plan necessarily changes afterwards; learning must prove
        # both the operator's original view and the final reviewed execution,
        # rather than accepting a plan hash that happens to be current later.
        manual_bound_plan_path = fix_dir / "manual_annotation_input.plan.json"
        shutil.copy2(case_plan, manual_bound_plan_path)
        manual_evidence_path = fix_dir / "manual_broll_evidence.json"
        manual_evidence_payload = write_manual_broll_evidence(
            manual_evidence_path,
            job_id=job_id,
            binding=manual_artifact_binding(original_path, manual_bound_plan_path),
            segments=segments,
            excluded_segments=excluded_segments,
        )

    seg_states = [{"start": s["start"], "end": s["end"], "issue_type": s.get("issue_type", ""), "region_count": len(s.get("regions_norm") or []), "status": "pending", "issues_found": 0} for s in segments]
    _update_fix_state(job_id, {"status": "processing", "progress": 5, "segments": seg_states})

    # Step 1: Run targeted audit on each segment window
    all_audit_issues: list[dict] = []
    audit_errors: list[str] = []
    for i, seg in enumerate(segments):
        if seg.get("regions_norm"):
            seg_states[i]["status"] = "applying_annotation"
            seg_states[i]["issues_found"] = 1
            all_audit_issues.append(manual_issue(seg))
            _update_fix_state(
                job_id,
                {"segments": seg_states, "progress": 5 + int((i + 1) / len(segments) * 40)},
            )
            seg_states[i]["status"] = "done"
            continue
        if seg in excluded_segments:
            seg_states[i]["status"] = "applying_annotation"
            seg_states[i]["issues_found"] = 1
            all_audit_issues.append(manual_exclusion_issue(seg))
            _update_fix_state(
                job_id,
                {"segments": seg_states, "progress": 5 + int((i + 1) / len(segments) * 40)},
            )
            seg_states[i]["status"] = "done"
            continue
        seg_states[i]["status"] = "auditing"
        _update_fix_state(job_id, {"segments": seg_states, "progress": 5 + int(i / len(segments) * 40)})

        window_dir = fix_dir / f"seg_{i:02d}"
        window_dir.mkdir(parents=True, exist_ok=True)

        audit_args = [
            sys.executable,
            str(RUN_FULL_VIDEO_TARGETED_AUDIT),
            "--original", str(original_path),
            "--plan", str(case_plan),
            "--processed", str(case_video),
            "--work-dir", str(window_dir),
            "--start", f"{float(seg['start']):.3f}",
            "--end", f"{float(seg['end']):.3f}",
        ]
        if negative_profile and negative_profile.exists():
            audit_args.extend(["--negative-profile", str(negative_profile)])

        audit_start = round(max(0.0, float(seg["start"])), 3)
        audit_end = round(
            min(
                _safe_video_duration(original_path),
                max(audit_start + 0.2, float(seg["end"])),
            ),
            3,
        )
        try:
            audit_stdout = run_process(audit_args)
            audit_payload = json.loads(audit_stdout or "{}")
            audit_path = audit_payload.get("audit") or str(window_dir / "targeted_audit.json")
            audit_report_path = Path(str(audit_path))
            if not audit_report_path.is_file():
                raise RuntimeError("Targeted B-roll audit report was not produced.")
            audit_data = json.loads(audit_report_path.read_text(encoding="utf-8") or "{}")
            issues = _validated_fix_audit_issues(
                audit_data,
                original=original_path,
                plan=case_plan,
                processed=case_video,
                focus_start=audit_start,
                focus_end=audit_end,
                negative_profile=(
                    negative_profile
                    if negative_profile is not None and negative_profile.exists()
                    else None
                ),
            )
            all_audit_issues.extend(issues)
            seg_states[i]["issues_found"] = len(issues)
        except Exception as exc:
            seg_states[i]["error"] = str(exc)[:200]
            audit_errors.append(str(exc)[:400])
        seg_states[i]["status"] = "done"

    _update_fix_state(job_id, {"segments": seg_states, "progress": 50})

    protected_handles = source_identity_handles(row)
    if audit_errors:
        _update_fix_state(
            job_id,
            {
                "status": "failed",
                "error": (
                    "B-roll audit failed closed; no repaired output was released. "
                    + "; ".join(audit_errors)[:300]
                ),
            },
        )
        return

    if not all_audit_issues:
        if not force_recompose:
            _update_fix_state(job_id, {"status": "completed", "progress": 100, "note": "No issues found by audit — video unchanged", "fixed_video_url": f"/api/jobs/{job_id}/download"})
            return
        # force_recompose: skip repair, use existing plan as-is and recompose
        _update_fix_state(job_id, {"progress": 55, "note": "No issues found by audit — force recomposing with plan mode…"})
        repaired_plan_path = case_plan  # use original plan unchanged

    if all_audit_issues:
        # Step 2: Write combined audit file and apply repairs to plan
        combined_audit_path = fix_dir / "combined_audit.json"
        combined_audit_path.write_text(json.dumps({"issues": all_audit_issues}, ensure_ascii=False, indent=2), encoding="utf-8")

        repaired_plan_path = fix_dir / "repaired_plan.json"
        repair_args = [
            sys.executable,
            str(RUN_APPLY_FULL_VIDEO_QA_REPAIRS),
            "--original", str(original_path),
            "--full-plan", str(case_plan),
            "--qa", str(combined_audit_path),
            "--output", str(repaired_plan_path),
        ]
        # Manual fixes must respect the same first-party hard-ad boundary as
        # the main extract path: without it a creator-identity repair inside
        # the appended interviewpeter ad window would green out the paid
        # promo/end card. Mirror run_proven_extract's --hard-ad-start-sec.
        if fix_hard_ad_start_sec is not None:
            repair_args.extend(["--hard-ad-start-sec", f"{fix_hard_ad_start_sec:.3f}"])
        if negative_profile and negative_profile.exists():
            repair_args.extend(["--negative-profile", str(negative_profile)])

        try:
            repair_stdout = run_process(repair_args)
        except Exception as exc:
            _update_fix_state(job_id, {"status": "failed", "error": f"Repair failed: {exc}"})
            return

        creator_issues = [
            issue
            for issue in all_audit_issues
            if final_qa_has_creator_identity_leak({"issues": [issue]})
        ]
        try:
            repair_result = json.loads(repair_stdout or "{}")
            changed_segments = int(repair_result.get("changed_segments") or 0)
        except Exception:
            changed_segments = 0
        if creator_issues and changed_segments <= 0:
            _update_fix_state(
                job_id,
                {
                    "status": "failed",
                    "error": "Creator identity repair made no verified plan change; fixed output was blocked.",
                },
            )
            return

        _update_fix_state(job_id, {"progress": 60})

        if repair_mode == "coverage":
            if manual_evidence_payload is None:
                _update_fix_state(
                    job_id,
                    {
                        "status": "failed",
                        "error": "Coverage repair requires exact operator-marked B-roll rectangles.",
                    },
                )
                return
            try:
                extend_source_admissibility_with_manual_regions(
                    repaired_plan_path,
                    segments=manual_segments,
                    excluded_segments=excluded_segments,
                    evidence=manual_evidence_payload,
                    hard_ad_start_sec=fix_hard_ad_start_sec,
                    coverage_required_sec=coverage_required_sec,
                )
                validate_case_plan_realizes_admitted_source_duration(
                    repaired_plan_path,
                    hard_ad_start_sec=fix_hard_ad_start_sec,
                    enforce_release_target=True,
                    require_source_admission=True,
                    source_path=original_path,
                    source_admission_work_dir=work_dir,
                )
            except (OSError, RuntimeError, ValueError) as exc:
                _update_fix_state(
                    job_id,
                    {
                        "status": "failed",
                        "error": (
                            "The marked regions still do not satisfy the clean B-roll "
                            f"coverage target: {exc}"
                        ),
                    },
                )
                return

        # Step 3: Re-apply plan to produce new case_video
        fixed_case_video = fix_dir / "fixed_case.mp4"
        apply_args = [
            sys.executable,
            str(RUN_APPLY_FULL_VIDEO_PLAN),
            "--original", str(original_path),
            "--full-plan", str(repaired_plan_path),
            "--output", str(fixed_case_video),
        ]
        try:
            apply_stdout = run_process(apply_args)
        except Exception as exc:
            _update_fix_state(job_id, {"status": "failed", "error": f"Plan apply failed: {exc}"})
            return

        if not fixed_case_video.exists():
            _update_fix_state(job_id, {"status": "failed", "error": "Fixed case video was not produced"})
            return

        # run_apply_full_video_plan normalizes the executable plan beside the
        # rendered case video.  That paired ``*.plan.json`` is the artifact
        # which actually produced fixed_case.mp4, and (unlike the intermediate
        # repaired_plan.json) it is part of the durable batch-master snapshot.
        # Binding the ledger to the intermediate file made repaired masters
        # work only until the live job directory was reclaimed; every variant
        # then failed because its snapshot could not rebind ledger.planPath.
        applied_plan_path = fixed_case_video.with_suffix(".plan.json")
        try:
            apply_payload = json.loads(apply_stdout or "{}")
            reported_plan = Path(str(apply_payload.get("plan") or ""))
            if reported_plan.is_file():
                applied_plan_path = reported_plan
        except (TypeError, ValueError, json.JSONDecodeError):
            pass
        if not applied_plan_path.is_file():
            _update_fix_state(
                job_id,
                {
                    "status": "failed",
                    "error": "Fixed case plan was not produced for durable variant fan-out.",
                },
            )
            return
        repaired_plan_path = applied_plan_path

        _update_fix_state(job_id, {"progress": 75})
    else:
        # force_recompose with no audit issues: reuse original case video + original plan
        fixed_case_video = case_video
        repaired_plan_path = case_plan
        _update_fix_state(job_id, {"progress": 75})

    # Any changed extraction is untrusted until fresh pixels from the exact
    # applied plan pass a full, hash-bound provider audit. Manual rectangles are
    # authority over what belongs inside B-roll, not permission to skip QA.
    # Creator-protected jobs retain this full audit even for force-recompose.
    verification_path: Path | None = None
    verification_qa: dict[str, Any] | None = None
    if all_audit_issues or protected_handles or manual_evidence_path is not None:
        verification_dir = fix_dir / "creator_verification"
        verification_dir.mkdir(parents=True, exist_ok=True)
        verification_end = _fix_verification_end(original_path, fixed_case_video)
        verification_args = [
            sys.executable,
            str(RUN_FULL_VIDEO_TARGETED_AUDIT),
            "--original", str(original_path),
            "--plan", str(repaired_plan_path),
            "--processed", str(fixed_case_video),
            "--work-dir", str(verification_dir),
            "--start", "0.000",
            "--end", f"{verification_end:.3f}",
        ]
        if negative_profile and negative_profile.exists():
            verification_args.extend(["--negative-profile", str(negative_profile)])
        if manual_evidence_path is not None:
            verification_args.extend(["--manual-region-evidence", str(manual_evidence_path)])
        try:
            verification_stdout = run_process(verification_args)
            verification_payload = json.loads(verification_stdout or "{}")
            verification_path = Path(str(verification_payload.get("audit") or ""))
            if not verification_path.exists():
                raise RuntimeError("full B-roll verification report was not produced")
            verification_qa = json.loads(verification_path.read_text(encoding="utf-8") or "{}")
            verification_issues = _validated_fix_audit_issues(
                verification_qa,
                original=original_path,
                plan=repaired_plan_path,
                processed=fixed_case_video,
                focus_start=0.0,
                focus_end=verification_end,
                negative_profile=(
                    negative_profile
                    if negative_profile is not None and negative_profile.exists()
                    else None
                ),
                manual_evidence=manual_evidence_path,
            )
        except Exception as exc:
            _update_fix_state(
                job_id,
                {
                    "status": "failed",
                    "error": f"B-roll verification failed: {str(exc)[:300]}",
                },
            )
            return
        if final_qa_has_creator_identity_leak(verification_qa):
            _update_fix_state(
                job_id,
                {
                    "status": "failed",
                    "error": "Creator profile, handle, Follow prompt, or watermark remains after repair.",
                },
            )
            return
        if verification_issues:
            _update_fix_state(
                job_id,
                {
                    "status": "failed",
                    "error": "Fresh QA still found B-roll leakage, loss, or a wrong crop after repair.",
                    "verification_issues": verification_issues[:20],
                },
            )
            return

    # Every changed Fix plan must still realize the current hash-bound source
    # admission contract.  The full-video pixel audit above proves geometry;
    # this independent gate proves that the report was not deleted, replaced,
    # or detached from the source while the repair was running.
    try:
        validate_case_plan_realizes_admitted_source_duration(
            repaired_plan_path,
            hard_ad_start_sec=fix_hard_ad_start_sec,
            enforce_release_target=True,
            require_source_admission=True,
            source_path=original_path,
            source_admission_work_dir=work_dir,
        )
    except (OSError, RuntimeError, ValueError) as exc:
        _update_fix_state(
            job_id,
            {
                "status": "failed",
                "error": f"Source-admission release gate failed: {str(exc)[:300]}",
            },
        )
        return

    # Step 4: Re-compose with same Minecraft background (same seed → same clip)
    # Manual Add Missing B-roll repairs must publish the same durable,
    # standalone asset package as the ordinary master path.  Variants never
    # chroma-key the already-composed parent video; they rebuild from this
    # ledger so each visual profile can move the gameplay/characters without
    # moving source B-roll.  Omitting the ledger here made a repaired master
    # look complete while every subsequently fanned variant failed at 1%.
    try:
        build_broll_asset_ledger(
            source=original_path,
            plan_path=repaired_plan_path,
            work_dir=work_dir,
            protected_start_sec=fix_hard_ad_start_sec,
        )
    except Exception as exc:
        _update_fix_state(
            job_id,
            {
                "status": "failed",
                "error": f"Standalone B-roll package build failed: {str(exc)[:300]}",
            },
        )
        return
    broll_asset_ledger = work_dir / BROLL_ASSET_LEDGER_NAME
    if not broll_asset_ledger.is_file():
        _update_fix_state(
            job_id,
            {
                "status": "failed",
                "error": "Standalone B-roll package was not published for variant fan-out.",
            },
        )
        return

    variant_profile = variant_visual_profile_for_row(job_id, row)
    write_variant_visual_profile(fix_dir, job_id, variant_profile)
    stewie_asset, peter_asset = choose_character_assets(json.loads(row["selected_character_ids"]))
    compose_output = fix_dir / "fixed_composite.mp4"
    background_output = fix_dir / "fixed_bg_segment.mp4"
    debug_json = fix_dir / "fixed_compose_debug.json"
    fixed_case_duration = _safe_video_duration(fixed_case_video)
    background_video, bg_seed, bg_start_sec = _prepare_master_background(row, job_id, fix_dir, fixed_case_duration)
    background_video = _ensure_background_video(
        background_video,
        fix_dir,
        fixed_case_duration,
        background_start_sec=bg_start_sec,
    )
    subtitle_track = subtitle_track_path_for_job(work_dir)
    speaker_track = speaker_track_path_for_job(work_dir)
    if _subtitle_track_has_segments(subtitle_track):
        try:
            _update_fix_state(
                job_id,
                {"progress": 78, "note": "Aligning Peter/Stewie assets to the final TTS timeline…"},
            )
            speaker_track = ensure_gemini_speaker_track(
                job_id,
                original_path,
                work_dir,
                subtitle_track,
            )
        except Exception as exc:
            _update_fix_state(
                job_id,
                {
                    "status": "failed",
                    "error": f"Speaker/TTS alignment failed: {str(exc)[:300]}",
                },
            )
            return

    compose_args = [
        sys.executable,
        str(COMPOSE_WITH_MINECRAFT),
        "--original", str(original_path),
        "--case-only", str(fixed_case_video),
        "--plan", str(repaired_plan_path),
        "--broll-ledger", str(broll_asset_ledger),
        "--minecraft", str(background_video),
        "--output", str(compose_output),
        "--background-output", str(background_output),
        "--debug-json", str(debug_json),
        "--seed", str(bg_seed),
        "--background-start-sec", f"{bg_start_sec:.3f}",
        "--stewie-asset", stewie_asset,
        "--peter-asset", peter_asset,
        "--stewie-template", str(ORIGINAL_STEWIE_TEMPLATE),
        "--peter-template", str(ORIGINAL_PETER_TEMPLATE),
    ]
    compose_args.extend(profile_compose_args(variant_profile))
    if speaker_track.exists():
        compose_args.extend(["--speaker-track", str(speaker_track)])
    if subtitle_track.exists():
        compose_args.extend(["--subtitle-track", str(subtitle_track)])
    if negative_profile and negative_profile.exists():
        compose_args.extend(["--negative-profile", str(negative_profile)])

    try:
        run_process(compose_args)
        compose_proof = validate_standalone_broll_compose_debug(debug_json)
        if not compose_proof.get("ok"):
            raise RuntimeError(
                str(
                    compose_proof.get("reason")
                    or "Standalone B-roll compose proof failed."
                )
            )
        if _should_validate_authoritative_speaker_compose(
            subtitle_track,
            speaker_track,
        ):
            speaker_proof = validate_authoritative_speaker_compose_debug(
                debug_json,
                speaker_track,
            )
            if not speaker_proof.get("ok"):
                raise RuntimeError(
                    str(speaker_proof.get("reason") or "Authoritative speaker compose proof failed.")
                )
    except Exception as exc:
        _update_fix_state(job_id, {"status": "failed", "error": f"Compose failed: {exc}"})
        return

    _update_fix_state(job_id, {"progress": 88})

    # Step 5: Transcode for web
    base_web = fix_dir / f"{job_id}_fixed_base_web.mp4"
    try:
        voice_source = apply_voice_variation_for_profile(compose_output, fix_dir, variant_profile)
        if voice_source != compose_output:
            validate_render_duration(compose_output, voice_source, "Fixed voice variation")
        transcode_for_web(voice_source, base_web)
    except Exception as exc:
        _update_fix_state(job_id, {"status": "failed", "error": f"Transcode failed: {exc}"})
        return

    # Step 6: Re-burn subtitles reusing existing track
    subtitle_position = character_safe_subtitle_position(row, row["subtitle_position"] or "bottom")
    template_id = profile_subtitle_template(str(row["subtitle_template_id"] or "signal-yellow"), variant_profile)
    parent_track = subtitle_track_path_for_job(work_dir)
    final_output = base_web

    if parent_track.exists() and subtitle_position != "none":
        try:
            parent_payload = json.loads(parent_track.read_text(encoding="utf-8") or "{}")
            if protected_handles:
                commit = json.loads(
                    creator_contamination_commit_path(work_dir).read_text(encoding="utf-8") or "{}"
                )
                if _sha256_file(parent_track) != str(commit.get("subtitleTrackSha256") or ""):
                    raise CreatorContaminationError(
                        "Fix subtitle track does not match the committed creator-cleaned timeline."
                    )
                assert_segments_have_no_forbidden_source_author_mentions(
                    parent_payload.get("segments") or [],
                    handles=protected_handles,
                    context="fixed subtitle track",
                )
        except Exception as exc:
            _update_fix_state(job_id, {"status": "failed", "error": f"Subtitle safety check failed: {exc}"})
            return
        fix_track = fix_dir / "subtitle_track.json"
        import shutil as _shutil
        _shutil.copy2(str(parent_track), str(fix_track))
        parent_frames = subtitle_frames_dir_for_job(work_dir)
        if parent_frames.exists():
            fix_frames = fix_dir / "subtitle_frames"
            if not fix_frames.exists():
                _shutil.copytree(str(parent_frames), str(fix_frames))
        try:
            payload = json.loads(fix_track.read_text(encoding="utf-8"))
            if payload.get("segments"):
                subtitled = fix_dir / f"{job_id}_fixed_{template_id}_subtitled.mp4"
                run_process([
                    sys.executable,
                    str(BURN_SUBTITLES),
                    "--input", str(base_web),
                    "--track", str(fix_track),
                    "--output", str(subtitled),
                    "--template", template_id,
                    "--position", subtitle_position,
                ])
                if not subtitled.exists():
                    raise RuntimeError("fixed subtitle output was not produced")
                final_output = subtitled
        except Exception as exc:
            _update_fix_state(job_id, {"status": "failed", "error": f"Subtitle burn failed: {exc}"})
            return

    _update_fix_state(job_id, {"progress": 97})

    try:
        final_output = _append_hard_ad_if_configured(
            job_id,
            get_job_row(job_id) or row,
            final_output,
            work_dir,
            variant_profile,
        )
    except Exception as exc:
        _update_fix_state(job_id, {"status": "failed", "error": f"Hard Ad append failed: {exc}"})
        return

    # The formal API reservation keeps the parent PROCESSING throughout the
    # repair, which blocks the transactional fan-out allocator. Re-check here
    # as an independent last line of defense against direct/external inserts
    # before publishing a new snapshot and completion event.
    if job_has_children(job_id):
        _update_fix_state(
            job_id,
            {
                "status": "failed",
                "error": (
                    "Variant children appeared during B-roll repair; the new "
                    "master snapshot was not published."
                ),
            },
        )
        return

    # Step 7: Save annotation for future learning. General learning remains a
    # shadow dataset; only an exact source-byte match can be reused
    # automatically, and only after the fresh verification above passed.
    geometry_memory_path: Path | None = None
    geometry_memory_error: str | None = None
    if (
        manual_evidence_path is not None
        and manual_bound_plan_path is not None
        and verification_path is not None
        and verification_qa is not None
    ):
        try:
            content_end_sec = min(
                _safe_video_duration(original_path),
                fix_hard_ad_start_sec
                if fix_hard_ad_start_sec is not None
                else _safe_video_duration(original_path),
            )
            geometry_memory_path = write_verified_broll_geometry_memory(
                source=original_path,
                content_end_sec=content_end_sec,
                source_report_path=(
                    work_dir
                    / "source_admissibility"
                    / "source_admissibility.json"
                ),
                manual_evidence_path=manual_evidence_path,
                manual_bound_plan_path=manual_bound_plan_path,
                verification_report_path=verification_path,
                verified_plan_path=repaired_plan_path,
                verified_processed_path=fixed_case_video,
                final_video=final_output,
            )
        except Exception as exc:
            # A learning-cache failure must not invalidate a fully verified
            # deliverable. Keep it visible in the durable shadow log instead.
            geometry_memory_error = str(exc)[:500]
    try:
        annotation = {
            "job_id": job_id,
            "original": str(original_path),
            "segments": segments,
            "issues_found": len(all_audit_issues),
            "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "learning_mode": "exact_source_verified" if geometry_memory_path else "shadow_only",
            "geometry_memory": str(geometry_memory_path or ""),
            "geometry_memory_error": geometry_memory_error,
        }
        with open(FIX_ANNOTATIONS_FILE, "a", encoding="utf-8") as f:
            f.write(json.dumps(annotation, ensure_ascii=False) + "\n")
    except Exception:
        pass

    # Re-check immediately before the terminal write as well. The earlier
    # guard prevents publishing/learning after ordinary races; this one keeps
    # the completion event and final-path update adjacent to the invariant.
    if job_has_children(job_id):
        _update_fix_state(
            job_id,
            {
                "status": "failed",
                "error": (
                    "Variant children appeared during B-roll repair; the new "
                    "master snapshot was not published."
                ),
            },
        )
        return

    # Step 8: Update job with fixed video
    update_job(job_id, {
        "status": "COMPLETED",
        "progress": 100,
        "final_path": str(final_output),
        "resolution": _safe_video_resolution(
            final_output,
            _row_str(row, "resolution", ""),
        ),
        "preview_url": f"/api/jobs/{job_id}/download",
        "phase": "Fixed · Ready to review",
        "output_label": f"{row['title']} · fixed",
        "error_message": None,
    })
    _update_fix_state(job_id, {
        "status": "completed",
        "progress": 100,
        "fixed_video_url": f"/api/jobs/{job_id}/download",
        "issues_found": len(all_audit_issues),
        # _update_fix_state intentionally merges incremental progress.  A
        # successful retry must explicitly retire findings from the previous
        # failed attempt, otherwise the Fix UI keeps rendering the old
        # "needs B-roll repair" banner beside a completed, verified video.
        "error": None,
        "verification_issues": [],
    })
    handle_job_completed(job_id)
