from __future__ import annotations

try:
    import fcntl
except ImportError:  # Windows workers do not have fcntl.
    fcntl = None
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from datetime import datetime, timedelta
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
    PROVEN_MAX_RISK_POINTS,
    PROVEN_PLANNER_TEMPERATURE,
    PROVEN_REVIEWER_TEMPERATURE,
    PROVEN_TIMELINE_CHUNK_SEC,
    RUNTIME_DIR,
    RUN_APPLY_FULL_VIDEO_PLAN,
    RUN_APPLY_FULL_VIDEO_QA_REPAIRS,
    RUN_FULL_VIDEO_TARGETED_AUDIT,
    RUN_PROVEN_PIPELINE,
    UPLOADS_DIR,
    available_minecraft_backgrounds,
    select_minecraft_background,
)
from .db import claim_next_queued_job, connect, get_job_row, now_iso, refund_failed_job_credits, requeue_processing_jobs, update_job
from .hard_ads import append_hard_ad_to_video, get_hard_ad
from .soft_ad_bridge import build_reference_soft_ad_editor_state, render_soft_ad_editor_state
from .storage_cleanup import cleanup_after_job_completed
from .variant_visual_profile import (
    build_variant_visual_profile,
    profile_compose_args,
    profile_subtitle_template,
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
ACTIVE_PROCESS_GROUPS: dict[str, set[int]] = {}
STOP_REQUESTED_JOB_IDS: set[str] = set()
WORKER_CONTEXT = threading.local()
STALE_PROCESS_GROUP_CLEANUP_DONE = False
LAST_STALE_CLEANUP_AT = 0.0
STALE_CLEANUP_INTERVAL_SEC = 60.0
NO_ACTIVE_PROCESS_REQUEUE_AFTER_SEC = 180.0
SUPPORTS_PROCESS_GROUPS = hasattr(os, "getpgid") and hasattr(os, "killpg")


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


def variant_visual_profile_for_row(job_id: str, row: Any | None) -> dict[str, Any]:
    return build_variant_visual_profile(
        job_id=job_id,
        parent_job_id=_row_str(row, "parent_job_id") if row is not None else "",
        variant_index=_row_int(row, "variant_index") if row is not None else 0,
        subtitle_template_id=_row_str(row, "subtitle_template_id", "signal-yellow") if row is not None else "signal-yellow",
    )


def _append_hard_ad_if_configured(job_id: str, row, final_output: Path, work_dir: Path, variant_profile: dict[str, Any] | None = None) -> Path:
    if _remote_worker_mode():
        return final_output
    hard_ad_id = str(row["hard_ad_id"] if "hard_ad_id" in row.keys() and row["hard_ad_id"] else "").strip()
    if not hard_ad_id:
        return final_output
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


def validate_render_duration(input_path: Path, output_path: Path, label: str) -> None:
    if not output_path.exists():
        raise RuntimeError(f"{label} output missing: {output_path}")
    if output_path.stat().st_size < 1024 * 1024:
        raise RuntimeError(f"{label} output is too small: {output_path.stat().st_size} bytes")
    input_duration = ffprobe_duration(str(input_path))
    output_duration = ffprobe_duration(str(output_path))
    if input_duration >= 2.0 and output_duration < input_duration * 0.92:
        raise RuntimeError(
            f"{label} output is too short: {output_duration:.2f}s from {input_duration:.2f}s input"
        )


def _safe_video_duration(path: Path | str) -> float:
    try:
        candidate = Path(str(path))
        if not candidate.exists() or not candidate.is_file():
            return 0.0
        return max(0.0, ffprobe_duration(str(candidate)))
    except Exception:
        return 0.0


def _ensure_background_video(
    background_path: Path | str,
    work_dir: Path,
    target_duration_sec: float,
    *,
    background_start_sec: float = 0.0,
) -> Path:
    candidate = Path(str(background_path))
    if _safe_video_duration(candidate) > 0.0:
        return candidate

    work_dir.mkdir(parents=True, exist_ok=True)
    fallback_path = work_dir / "generated_fallback_background.mp4"
    required_duration = max(3.0, float(background_start_sec or 0.0) + max(0.0, float(target_duration_sec or 0.0)) + 10.0)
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
    return env


def base_video_path_for_job(work_dir: Path, job_id: str) -> Path:
    return work_dir / f"{job_id}_base_web.mp4"


def subtitle_track_path_for_job(work_dir: Path) -> Path:
    return work_dir / "subtitle_track.json"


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


def resumable_subtitle_base_video_for_row(row: Any, work_dir: Path | None) -> Path | None:
    if row is None or work_dir is None or not work_dir.exists():
        return None
    if str(_row_value(row, "project_mode") or "growth") == "ad":
        return None
    if str(_row_value(row, "subtitle_position") or "bottom") == "none":
        return None
    if not _subtitle_track_has_segments(subtitle_track_path_for_job(work_dir)):
        return None

    job_id = str(_row_value(row, "id") or "")
    candidates: list[Path] = []
    final_path = str(_row_value(row, "final_path") or "")
    if final_path:
        candidates.append(Path(final_path))
    if job_id:
        candidates.append(base_video_path_for_job(work_dir, job_id))

    for candidate in candidates:
        if candidate.exists() and candidate.name.endswith("_base_web.mp4"):
            return candidate
    return None


def speaker_track_path_for_job(work_dir: Path) -> Path:
    confirmed = work_dir / "speaker_track.confirmed.json"
    if confirmed.exists():
        return confirmed
    return work_dir / "speaker_track.json"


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
    if confirmed.exists():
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
        "Watch and listen to the source video. Determine who is speaking at each time range: peter or stewie. "
        "Use the audio voice, visible character/host, and transcript timing together. "
        "Do not assume alternation. Do not rely on template matching. "
        "Return STRICT JSON only with this schema: "
        '{"segments":[{"start":0.0,"end":1.23,"speaker":"peter|stewie","confidence":0.0,"reason":"short"}],'
        '"summary":"short","uncertain_ranges":[]}. '
        "Segments should cover all spoken parts and merge adjacent same-speaker ranges when safe. "
        "Transcript word timings for reference:\n"
        + json.dumps(compact_words, ensure_ascii=False)
    )
    content = [
        {"type": "text", "text": prompt},
        video_content(original_path, api_base),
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
            os.getenv("SPEAKER_REVIEW_MODEL", "gemini-3.1-pro-preview"),
            os.getenv("SPEAKER_REVIEW_FALLBACK_MODELS", "gemini-3-flash-preview,gemini-3.1-flash-lite-preview"),
        ),
        timeout_sec=int(os.getenv("SPEAKER_REVIEW_TIMEOUT_SEC", "180")),
        max_attempts=1,
        temperature=0.0,
        provider_order=provider_order,
    )
    payload = _extract_json_object(raw)
    segments = payload.get("segments")
    if not isinstance(segments, list) or not segments:
        raise RuntimeError("Gemini speaker review returned no speaker segments")
    cleaned_segments: list[dict[str, object]] = []
    for row in segments:
        if not isinstance(row, dict):
            continue
        speaker = str(row.get("speaker") or "").strip().lower()
        if speaker not in {"peter", "stewie"}:
            continue
        try:
            start = float(row.get("start"))
            end = float(row.get("end"))
        except Exception:
            continue
        if end <= start:
            continue
        cleaned_segments.append(
            {
                "start": round(start, 3),
                "end": round(end, 3),
                "speaker": speaker,
                "confidence": float(row.get("confidence") or 0.0),
                "reason": str(row.get("reason") or "Gemini multimodal speaker review"),
            }
        )
    if not cleaned_segments:
        raise RuntimeError("Gemini speaker review produced no valid Peter/Stewie segments")

    review_path = work_dir / "speaker_track.gemini_review.json"
    review_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    confirmed.write_text(
        json.dumps(
            {
                "method": "gemini_multimodal_audio_video_review",
                "source": str(original_path),
                "review": str(review_path),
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


def validate_case_only_not_empty(case_plan: Path, case_video: Path) -> tuple[bool, str]:
    try:
        plan_payload = json.loads(case_plan.read_text(encoding="utf-8"))
    except Exception as exc:
        return False, f"Unable to read extract plan for validation: {exc}"

    frames = list(plan_payload.get("frames") or [])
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

    sample_count = min(6, len(keep_frames))
    if sample_count <= 0:
        return False, "Precise extract keep-frame validation could not sample any frames."
    if len(keep_frames) == sample_count:
        sampled = keep_frames
    else:
        sampled = []
        for index in range(sample_count):
            pos = round(index * (len(keep_frames) - 1) / max(1, sample_count - 1))
            sampled.append(keep_frames[pos])

    cap = cv2.VideoCapture(str(case_video))
    if not cap.isOpened():
        return False, "Unable to open precise extract video for validation."

    keep_empty_hits = 0
    keep_ratios: list[str] = []
    try:
        for row in sampled:
            t = float(row.get("time_sec", 0.0))
            cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
            ok, frame = cap.read()
            ratio = 1.0
            if ok and frame is not None:
                ratio = _frame_green_ratio(frame)
            keep_ratios.append(f"{t:.1f}s={ratio:.3f}")
            if ratio >= 0.94:
                keep_empty_hits += 1
    finally:
        cap.release()

    allowed_empty = max(1, sample_count // 3)
    if keep_empty_hits > allowed_empty:
        return False, "Precise extract validation failed: keep frames are mostly green (" + ", ".join(keep_ratios) + ")"

    return True, ", ".join(keep_ratios)


def validate_composite_preserves_material(case_plan: Path, case_video: Path, composed_video: Path) -> tuple[bool, str, dict[str, object]]:
    try:
        plan_payload = json.loads(case_plan.read_text(encoding="utf-8"))
    except Exception as exc:
        return False, f"Unable to read extract plan for composite validation: {exc}", {"error": str(exc)}

    frames = list(plan_payload.get("frames") or [])
    keep_frames = [f for f in frames if str(f.get("action", "")).startswith("keep") and isinstance(f.get("bbox_norm"), dict)]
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


def normalize_source_video(job_id: str, source: Path, work_dir: Path) -> Path:
    """Transcode the source to H.264/yuv420p so the OpenCV-based steps can decode it.

    cv2.VideoCapture (used at 40+ sites across the worker and vendor pipelines)
    cannot decode MJPEG or HEVC sources: it opens the container but read() returns
    no frames, which aborts the pipeline at the first frame grab. Re-encoding once
    here keeps every downstream cv2 read working without touching those call sites.
    Already-compatible sources are returned unchanged to avoid a needless re-encode.
    """
    codec, pix_fmt = probe_video_stream(str(source))
    if codec == "h264" and pix_fmt == "yuv420p":
        return source
    work_dir.mkdir(parents=True, exist_ok=True)
    normalized = work_dir / f"{job_id}_original.mp4"
    run_process(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(source),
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
            str(normalized),
        ]
    )
    if not normalized.exists() or normalized.stat().st_size < 1024:
        raise RuntimeError(f"Failed to normalize source video ({codec or 'unknown'}): {source}")
    return normalized


def ensure_local_original(
    job_id: str,
    row,
    work_dir: Path,
    on_heartbeat: Callable[[], None] | None = None,
) -> Path:
    cached_original = Path(row["original_path"]) if row["original_path"] and Path(row["original_path"]).exists() else None
    if cached_original is None:
        cached_original = latest_matching_file(work_dir, "_original.mp4")
    if cached_original is not None:
        normalized_path = normalize_source_video(job_id, cached_original, work_dir)
        update_job(job_id, {"original_path": str(normalized_path)})
        return normalized_path

    if row["source_type"] == "upload":
        upload_path = resolve_upload_path(row["source_ref"])
        if upload_path is None:
            raise RuntimeError("Uploaded source file is missing.")
        normalized_path = normalize_source_video(job_id, upload_path, work_dir)
        update_job(job_id, {"original_path": str(normalized_path)})
        return normalized_path

    reel_url = str(row["source_ref"] or "").strip()
    if not reel_url:
        raise RuntimeError("Source reel URL is missing.")

    download_dir = work_dir / "source_download"
    download_dir.mkdir(parents=True, exist_ok=True)
    update_job(job_id, {"phase": "Source Download", "progress": 4})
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
    download_path = Path(stdout.strip()) if stdout.strip() else latest_matching_file(download_dir, "_original.mp4")
    if download_path is None or not download_path.exists():
        raise RuntimeError("Failed to download Instagram reel source video.")
    normalized_path = normalize_source_video(job_id, download_path, work_dir)
    update_job(job_id, {"original_path": str(normalized_path)})
    return normalized_path


def run_proven_extract(
    job_id: str,
    original_path: Path,
    work_dir: Path,
) -> dict[str, str]:
    extract_root = work_dir / "proven_runtime"
    extract_root.mkdir(parents=True, exist_ok=True)
    update_job(job_id, {"phase": "Precise Extract", "progress": 8})
    run_dir = extract_root / job_id
    stdout = run_process(
        [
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
        ],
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
    extract_ok, extract_note = validate_case_only_not_empty(case_plan, case_video)
    if not extract_ok:
        raise RuntimeError(extract_note)
    final_qa_summary = report_payload.get("final_qa_summary") or report_payload.get("final_qa_v4_summary") or {}
    gate_result = report_payload.get("gate_result") or {
        "release_ready": bool(final_qa_summary.get("pass")),
        "reason": str(final_qa_summary.get("summary") or "").strip(),
    }
    qa_warning = ""
    if not bool(gate_result.get("release_ready")):
        issues = list(final_qa_summary.get("issues") or [])
        reason = str(gate_result.get("reason") or final_qa_summary.get("summary") or "").strip()
        qa_warning = reason or f"Final QA gate reported {len(issues)} issue(s)."
        hard_gate_blocked = bool(gate_result.get("fallback_blocked") or gate_result.get("dense_keep_blocked"))
        if not hard_gate_blocked:
            try:
                report_payload["gate_result"] = {
                    **dict(gate_result),
                    "release_ready": True,
                    "forced_delivery": True,
                    "warning": qa_warning,
                }
                report_path.write_text(json.dumps(report_payload, ensure_ascii=False, indent=2), encoding="utf-8")
            except Exception:
                pass
    return {
        "report": str(report_path),
        "original": str(original_path),
        "plan": str(case_plan),
        "video": str(case_video),
        "negative_profile": str(negative_profile) if negative_profile.exists() else None,
        "run_dir": str(report_payload.get("run_dir") or report_path.parent),
        "final_qa_pass": bool(final_qa_summary.get("pass")),
        "final_qa_warning": qa_warning,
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
) -> Path:
    template_id = profile_subtitle_template(row["subtitle_template_id"], variant_profile)
    subtitle_position = character_safe_subtitle_position(row, row["subtitle_position"] or "bottom")
    if subtitle_position == "none":
        return base_video_path

    track_path = subtitle_track_path_for_job(work_dir)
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
        ensured_track = ensure_subtitle_track(job_id, row, work_dir)
        if ensured_track is None or not _subtitle_track_has_segments(ensured_track):
            return base_video_path
        track_path = ensured_track

    payload = json.loads(track_path.read_text(encoding="utf-8"))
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
            "gemini-3.1-pro-preview",
            "--fallback-models",
            "gemini-3.1-flash-lite-preview,gemini-3-flash-preview",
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
                        "gemini-3.1-pro-preview",
                        "--fallback-models",
                        "gemini-3.1-flash-lite-preview,gemini-3-flash-preview",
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
                "preview_url": f"/api/jobs/{job_id}/download",
                "output_label": f"{row['title']} · soft ad final render",
                "editor_state_json": json.dumps(render_snapshot, ensure_ascii=False),
                "error_message": None,
            },
        )
        cleanup_after_job_completed(job_id)
    except Exception as exc:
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
    try:
        if parent_job_id:
            if str(row["project_mode"] or "growth") == "ad":
                render_soft_ad_job(job_id)
                return
            render_batch_variant_job(job_id)
            return
    finally:
        if parent_job_id:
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
        extract_summary = run_proven_extract(
            job_id,
            original_path,
            work_dir,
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

        stewie_asset, peter_asset = choose_character_assets(json.loads(row["selected_character_ids"]))
        compose_output = work_dir / f"{job_id}_final.mp4"
        background_output = work_dir / f"{job_id}_minecraft_bg_segment.mp4"
        debug_json = work_dir / f"{job_id}_compose_debug.json"
        compose_validation_json = compose_validation_log_path(work_dir, job_id)
        background_video = _pick_background_for_master_row(row, job_id)
        background_video = _ensure_background_video(background_video, work_dir, _safe_video_duration(case_video))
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
        if has_subtitle_segments and not speaker_track.exists():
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
            "--minecraft",
            str(background_video),
            "--output",
            str(compose_output),
            "--background-output",
            str(background_output),
            "--debug-json",
            str(debug_json),
            "--stewie-asset",
            stewie_asset,
            "--peter-asset",
            peter_asset,
            "--stewie-template",
            str(ORIGINAL_STEWIE_TEMPLATE),
            "--peter-template",
            str(ORIGINAL_PETER_TEMPLATE),
        ]
        compose_args.extend(profile_compose_args(variant_profile))
        if speaker_track.exists():
            compose_args.extend(["--speaker-track", str(speaker_track)])
        if has_subtitle_segments:
            compose_args.extend(["--subtitle-track", str(subtitle_track)])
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
            compose_ok, compose_note, validation_payload = validate_composite_preserves_material(case_plan, case_video, compose_output)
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
        transcode_for_web(compose_output, base_web_output)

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
        )
        final_output = _append_hard_ad_if_configured(job_id, get_job_row(job_id) or row, final_output, work_dir, variant_profile)
        update_job(
            job_id,
            {
                "status": "COMPLETED",
                "phase": "Ready to review",
                "progress": 100,
                "final_path": str(final_output),
                "preview_url": f"/api/jobs/{job_id}/download",
                "error_message": None,
            },
        )
        cleanup_after_job_completed(job_id)
    except Exception as exc:
        message = str(exc).strip() or "Job failed"
        update_job(
            job_id,
            {
                "status": "FAILED",
                "phase": "Stopped by user" if message == "Stopped by user" else "Failed",
                "error_message": message,
            },
        )
        refund_failed_job_credits(job_id, "Refunded stopped job" if message == "Stopped by user" else "Refunded failed job")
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
                "preview_url": f"/api/jobs/{job_id}/download",
                "error_message": None,
            },
        )
        cleanup_after_job_completed(job_id)
    except Exception as exc:
        message = str(exc).strip() or "Subtitle resume failed"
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
        datetime.utcnow() - timedelta(seconds=max(60.0, stale_after_sec))
    ).isoformat(timespec="seconds") + "Z"
    with PROCESS_LOCK:
        local_active_job_ids = set(ACTIVE_JOBS)

    with connect() as conn:
        rows = conn.execute(
            """
            SELECT id, work_dir
            FROM jobs
            WHERE status = 'PROCESSING'
              AND updated_at < ?
            """,
            (cutoff,),
        ).fetchall()

    requeue_ids: list[str] = []
    for row in rows:
        job_id = str(row["id"])
        if job_id in local_active_job_ids:
            continue
        work_dir_value = row["work_dir"]
        work_dir = Path(str(work_dir_value)) if work_dir_value else None
        if work_dir is not None and active_processes_file_has_live_group(active_processes_path(work_dir)):
            continue
        requeue_ids.append(job_id)

    if not requeue_ids:
        return 0

    placeholders = ", ".join("?" for _ in requeue_ids)
    with connect() as conn:
        result = conn.execute(
            f"""
            UPDATE jobs
            SET status = 'QUEUED',
                phase = 'Waiting for slot',
                progress = 0,
                updated_at = ?,
                error_message = NULL
            WHERE status = 'PROCESSING'
              AND id IN ({placeholders})
            """,
            (now_iso(), *requeue_ids),
        )
        return int(result.rowcount or 0)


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
        requeue_processing_jobs()
        requeue_inactive_processing_jobs_without_processes()
        LAST_STALE_CLEANUP_AT = now
    finally:
        release_queue_worker_lock(queue_lock_fd)


def pump_queue_once(lane: str = "any") -> bool:
    recover_stale_queue_jobs_once()
    claimed_job_id = claim_next_queued_job(lane)
    if claimed_job_id is None:
        return False
    process_queued_job(claimed_job_id)
    return True


def _pick_background_for_variant(variant_index: int, parent_job_id: str, target_duration_sec: float) -> tuple[Path, int, float]:
    """Return (background_video_path, seed, start_sec) for the given variant.

    Variants must not look like duplicate uploads. We rotate background files
    first, then rotate each file through thirds of its timeline so repeated
    batches for the same parent do not keep landing on the same visual window.
    """
    backgrounds = available_minecraft_backgrounds()
    zero_based = max(0, int(variant_index) - 1)
    bg = backgrounds[zero_based % len(backgrounds)]
    seed_material = f"{parent_job_id}:{variant_index}:{bg.name}".encode("utf-8")
    seed = int.from_bytes(hashlib.sha256(seed_material).digest()[:8], "big") & 0x7FFFFFFF
    try:
        bg_duration = ffprobe_duration(str(bg))
    except Exception:
        bg_duration = 0.0
    max_start = max(0.0, bg_duration - max(0.0, float(target_duration_sec)) - 0.05)
    if max_start <= 0:
        return bg, seed, 0.0
    bucket_count = 3
    bucket_index = (zero_based // max(1, len(backgrounds))) % bucket_count
    bucket_span = max_start / bucket_count
    jitter_span = max(0.0, bucket_span * 0.55)
    jitter = (seed % 10000) / 10000.0 * jitter_span
    start_sec = min(max_start, bucket_index * bucket_span + jitter)
    return bg, seed, start_sec


def _pick_background_for_master_row(row, job_id: str) -> Path:
    variant_index = int(row["variant_index"] if "variant_index" in row.keys() and row["variant_index"] is not None else 0)
    if variant_index <= 0:
        return select_minecraft_background(job_id)
    backgrounds = available_minecraft_backgrounds()
    return backgrounds[(variant_index - 1) % len(backgrounds)]


def _existing_artifact_path(artifacts: dict, keys: tuple[str, ...]) -> Path | None:
    for key in keys:
        raw = str(artifacts.get(key) or "").strip()
        if not raw:
            continue
        path = Path(raw)
        if path.exists():
            return path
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
                ("selected_video", "video_v5", "video_v4", "video_v3", "video_v2", "video_v1", "case_video"),
            )
            case_plan = _existing_artifact_path(
                artifacts,
                ("selected_plan", "plan_v5", "plan_v4", "plan_v3", "plan_v2", "plan_v1", "case_plan", "plan"),
            )
            negative_profile = _existing_artifact_path(artifacts, ("negative_profile",))
        except Exception:
            pass

    if case_video is None:
        videos = sorted(parent_work_dir.glob("**/*_full_video_case_v5*.mp4"), key=lambda p: p.stat().st_mtime, reverse=True)
        if not videos:
            videos = sorted(parent_work_dir.glob("**/*_full_video_case_v4_precise.mp4"), key=lambda p: p.stat().st_mtime, reverse=True)
        if videos:
            case_video = videos[0]

    if case_plan is None and case_video is not None:
        plan_candidate = case_video.with_suffix(".plan.json")
        if plan_candidate.exists():
            case_plan = plan_candidate

    if case_plan is None:
        plans = sorted(parent_work_dir.glob("**/*_full_video_plan_v5*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        if not plans:
            plans = sorted(parent_work_dir.glob("**/*_full_video_plan_v4*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        if not plans:
            plans = sorted(parent_work_dir.glob("**/*_full_video_plan.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        if plans:
            case_plan = plans[0]

    if negative_profile is None:
        profiles = sorted(parent_work_dir.glob("**/*_negative_profile.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        if profiles:
            negative_profile = profiles[0]

    return case_video, case_plan, negative_profile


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
        update_job(variant_job_id, {"status": "FAILED", "phase": "Failed", "error_message": "Missing parent_job_id"})
        return

    parent_row = get_job_row(parent_job_id)
    if parent_row is None:
        update_job(variant_job_id, {"status": "FAILED", "phase": "Failed", "error_message": "Parent job not found"})
        return

    parent_work_dir = Path(str(parent_row["work_dir"] or ""))
    if not parent_work_dir.exists():
        update_job(variant_job_id, {"status": "FAILED", "phase": "Failed", "error_message": "Parent work dir missing"})
        return

    case_video, case_plan, negative_profile = resolve_batch_case_artifacts(parent_work_dir)

    if case_video is None:
        update_job(variant_job_id, {"status": "FAILED", "phase": "Failed", "error_message": "Could not find case video in parent job"})
        return

    # Work dir for this variant
    work_dir = JOBS_DIR / variant_job_id
    work_dir.mkdir(parents=True, exist_ok=True)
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
            "original_path": str(parent_row["original_path"] or ""),
            "error_message": None,
        },
    )

    # Pick background + seed
    case_duration = _safe_video_duration(case_video)
    background_video, bg_seed, bg_start_sec = _pick_background_for_variant(
        variant_index,
        str(parent_job_id),
        case_duration,
    )
    background_video = _ensure_background_video(
        background_video,
        work_dir,
        case_duration,
        background_start_sec=bg_start_sec,
    )

    stewie_asset, peter_asset = choose_character_assets(json.loads(row["selected_character_ids"]))
    compose_output = work_dir / f"{variant_job_id}_final.mp4"
    background_output = work_dir / f"{variant_job_id}_minecraft_bg_segment.mp4"
    debug_json = work_dir / f"{variant_job_id}_compose_debug.json"
    parent_track = subtitle_track_path_for_job(parent_work_dir)
    parent_speaker_track = speaker_track_path_for_job(parent_work_dir)

    try:
        compose_args = [
            sys.executable,
            str(COMPOSE_WITH_MINECRAFT),
            "--original",
            str(parent_row["original_path"] or ""),
            "--case-only",
            str(case_video),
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
        compose_args.extend(profile_compose_args(variant_profile))
        if parent_speaker_track.exists():
            compose_args.extend(["--speaker-track", str(parent_speaker_track)])
        if parent_track.exists():
            compose_args.extend(["--subtitle-track", str(parent_track)])
        if case_plan and case_plan.exists():
            compose_args.extend(["--plan", str(case_plan)])
        if negative_profile and negative_profile.exists():
            compose_args.extend(["--negative-profile", str(negative_profile)])

        run_process(
            compose_args,
            on_heartbeat=lambda: _advance_job_progress(variant_job_id, 68, 2, "Background Composite"),
        )
        validate_render_duration(case_video, compose_output, "Batch composite")

        base_web_output = base_video_path_for_job(work_dir, variant_job_id)
        update_job(variant_job_id, {"progress": 70, "phase": "Packaging"})
        transcode_for_web(compose_output, base_web_output)
        validate_render_duration(compose_output, base_web_output, "Batch web transcode")

        # Reuse subtitle track from parent job (skip ASR – already done)
        subtitle_position = character_safe_subtitle_position(row, row["subtitle_position"] or "bottom")
        template_id = profile_subtitle_template(row["subtitle_template_id"], variant_profile)

        if parent_track.exists() and subtitle_position != "none":
            # Copy track and frames into variant work dir so render_subtitles finds them
            variant_track = subtitle_track_path_for_job(work_dir)
            import shutil as _shutil
            _shutil.copy2(str(parent_track), str(variant_track))

            parent_frames = subtitle_frames_dir_for_job(parent_work_dir)
            if parent_frames.exists():
                variant_frames = subtitle_frames_dir_for_job(work_dir)
                if not variant_frames.exists():
                    _shutil.copytree(str(parent_frames), str(variant_frames))

            payload = json.loads(variant_track.read_text(encoding="utf-8"))
            if payload.get("segments"):
                update_job(variant_job_id, {"progress": 90, "phase": "Subtitle Render"})
                output_path = subtitled_video_path_for_job(work_dir, variant_job_id, template_id)
                run_process(
                    [
                        sys.executable,
                        str(BURN_SUBTITLES),
                        "--input",
                        str(base_web_output),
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
                validate_render_duration(base_web_output, final_output, "Batch subtitle render")
            else:
                final_output = base_web_output
        else:
            final_output = base_web_output

        final_output = _append_hard_ad_if_configured(variant_job_id, row, final_output, work_dir, variant_profile)
        update_job(
            variant_job_id,
            {
                "status": "COMPLETED",
                "phase": "Ready to review",
                "progress": 100,
                "final_path": str(final_output),
                "preview_url": f"/api/jobs/{variant_job_id}/download",
                "error_message": None,
            },
        )
        cleanup_after_job_completed(variant_job_id)
    except Exception as exc:
        message = str(exc).strip() or "Variant render failed"
        update_job(
            variant_job_id,
            {
                "status": "FAILED",
                "phase": "Failed",
                "error_message": message,
            },
        )


def trigger_queue() -> None:
    QUEUE_WAKE_EVENT.set()


def queue_loop(lane: str) -> None:
    while not STOP_EVENT.is_set():
        try:
            did_work = pump_queue_once(lane)
        except Exception:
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
    variant_workers = _env_int("CODEX_VARIANT_WORKERS", 4, minimum=0, maximum=8)
    soft_ad_workers = _env_int("CODEX_SOFT_AD_WORKERS", 1, minimum=0, maximum=4)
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


def _resolve_job_artifacts(job_id: str):
    """Return (original_path, case_video, case_plan, negative_profile, work_dir) for a completed job."""
    row = get_job_row(job_id)
    if row is None:
        return None, None, None, None, None

    work_dir = Path(str(row["work_dir"] or ""))
    original_path = Path(str(row["original_path"] or "")) if row["original_path"] else None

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

    if case_video:
        cp = case_video.with_suffix(".plan.json")
        if cp.exists():
            case_plan = cp

    return original_path, case_video, case_plan, negative_profile, work_dir


def run_fix_segments_job(job_id: str, segments: list[dict], force_recompose: bool = False) -> None:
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

    fix_dir = work_dir / "fix_segments"
    fix_dir.mkdir(parents=True, exist_ok=True)

    seg_states = [{"start": s["start"], "end": s["end"], "issue_type": s.get("issue_type", ""), "status": "pending", "issues_found": 0} for s in segments]
    _update_fix_state(job_id, {"status": "processing", "progress": 5, "segments": seg_states})

    # Step 1: Run targeted audit on each segment window
    all_audit_issues: list[dict] = []
    for i, seg in enumerate(segments):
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

        try:
            audit_stdout = run_process(audit_args)
            audit_payload = json.loads(audit_stdout or "{}")
            audit_path = audit_payload.get("audit") or str(window_dir / "targeted_audit.json")
            if Path(audit_path).exists():
                audit_data = json.loads(Path(audit_path).read_text(encoding="utf-8"))
                issues = audit_data.get("issues") or []
                all_audit_issues.extend(issues)
                seg_states[i]["issues_found"] = len(issues)
        except Exception as exc:
            seg_states[i]["error"] = str(exc)[:200]
        seg_states[i]["status"] = "done"

    _update_fix_state(job_id, {"segments": seg_states, "progress": 50})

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
            "--full-plan", str(case_plan),
            "--qa", str(combined_audit_path),
            "--output", str(repaired_plan_path),
        ]
        if negative_profile and negative_profile.exists():
            repair_args.extend(["--negative-profile", str(negative_profile)])

        try:
            run_process(repair_args)
        except Exception as exc:
            _update_fix_state(job_id, {"status": "failed", "error": f"Repair failed: {exc}"})
            return

        _update_fix_state(job_id, {"progress": 60})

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
            run_process(apply_args)
        except Exception as exc:
            _update_fix_state(job_id, {"status": "failed", "error": f"Plan apply failed: {exc}"})
            return

        if not fixed_case_video.exists():
            _update_fix_state(job_id, {"status": "failed", "error": "Fixed case video was not produced"})
            return

        _update_fix_state(job_id, {"progress": 75})
    else:
        # force_recompose with no audit issues: reuse original case video + original plan
        fixed_case_video = case_video
        repaired_plan_path = case_plan
        _update_fix_state(job_id, {"progress": 75})

    # Step 4: Re-compose with same Minecraft background (same seed → same clip)
    variant_profile = variant_visual_profile_for_row(job_id, row)
    write_variant_visual_profile(fix_dir, job_id, variant_profile)
    stewie_asset, peter_asset = choose_character_assets(json.loads(row["selected_character_ids"]))
    compose_output = fix_dir / "fixed_composite.mp4"
    background_output = fix_dir / "fixed_bg_segment.mp4"
    debug_json = fix_dir / "fixed_compose_debug.json"
    background_video = select_minecraft_background(job_id)  # same seed = same bg
    background_video = _ensure_background_video(background_video, fix_dir, _safe_video_duration(fixed_case_video))
    subtitle_track = subtitle_track_path_for_job(work_dir)
    speaker_track = speaker_track_path_for_job(work_dir)

    compose_args = [
        sys.executable,
        str(COMPOSE_WITH_MINECRAFT),
        "--original", str(original_path),
        "--case-only", str(fixed_case_video),
        "--plan", str(repaired_plan_path),
        "--minecraft", str(background_video),
        "--output", str(compose_output),
        "--background-output", str(background_output),
        "--debug-json", str(debug_json),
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
    except Exception as exc:
        _update_fix_state(job_id, {"status": "failed", "error": f"Compose failed: {exc}"})
        return

    _update_fix_state(job_id, {"progress": 88})

    # Step 5: Transcode for web
    base_web = fix_dir / f"{job_id}_fixed_base_web.mp4"
    try:
        transcode_for_web(compose_output, base_web)
    except Exception as exc:
        _update_fix_state(job_id, {"status": "failed", "error": f"Transcode failed: {exc}"})
        return

    # Step 6: Re-burn subtitles reusing existing track
    subtitle_position = character_safe_subtitle_position(row, row["subtitle_position"] or "bottom")
    template_id = profile_subtitle_template(str(row["subtitle_template_id"] or "signal-yellow"), variant_profile)
    parent_track = subtitle_track_path_for_job(work_dir)
    final_output = base_web

    if parent_track.exists() and subtitle_position != "none":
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
                if subtitled.exists():
                    final_output = subtitled
        except Exception:
            pass  # subtitle burn failure is non-fatal, use base_web

    _update_fix_state(job_id, {"progress": 97})

    # Step 7: Save annotation for future learning
    try:
        annotation = {
            "job_id": job_id,
            "original": str(original_path),
            "segments": segments,
            "issues_found": len(all_audit_issues),
            "timestamp": __import__("datetime").datetime.utcnow().isoformat() + "Z",
        }
        with open(FIX_ANNOTATIONS_FILE, "a", encoding="utf-8") as f:
            f.write(json.dumps(annotation, ensure_ascii=False) + "\n")
    except Exception:
        pass

    # Step 8: Update job with fixed video
    update_job(job_id, {
        "final_path": str(final_output),
        "preview_url": f"/api/jobs/{job_id}/download",
        "phase": "Fixed · Ready to review",
        "output_label": f"{row['title']} · fixed",
    })
    _update_fix_state(job_id, {
        "status": "completed",
        "progress": 100,
        "fixed_video_url": f"/api/jobs/{job_id}/download",
        "issues_found": len(all_audit_issues),
    })
    cleanup_after_job_completed(job_id)
