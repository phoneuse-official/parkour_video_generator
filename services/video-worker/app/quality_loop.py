from __future__ import annotations

import hashlib
import json
import math
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable

import cv2

from .config import (
    APPLY_CASE_ONLY,
    ENV_FILE,
    FINAL_REPAIR_PLAN,
    MEMORY_FILE,
    RUN_APPLY_FULL_VIDEO_PLAN,
    RUN_APPLY_FULL_VIDEO_QA_REPAIRS,
    RUN_CALIBRATE_KEEP_TRANSITIONS,
    RUN_CASE_ONLY,
    RUN_FULL_VIDEO_NEGATIVE_PROFILE,
    RUN_FULL_VIDEO_TARGETED_AUDIT,
    SCORE_CASE_ONLY,
)
from .negative_profile import load_negative_profile
from .video_case_loop import clamp_bbox, normalize_regions, video_duration


Heartbeat = Callable[[], None] | None
StageCallback = Callable[[str, int], None] | None


TARGETED_AUDIT_CONTRACT_VERSION = 1
TARGETED_AUDIT_DURATION_TOLERANCE_SEC = 0.15
TARGETED_AUDIT_TAIL_DECODE_WINDOW_SEC = 1.0
QUALITY_POSTPROCESS_CACHE_VERSION = 1


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _file_fingerprint(path: Path) -> dict[str, object]:
    if not path.is_file() or path.stat().st_size <= 0:
        raise ValueError(f"Missing or empty cache artifact: {path}")
    before = path.stat()
    digest = _sha256_file(path)
    after = path.stat()
    if before.st_size != after.st_size or before.st_mtime_ns != after.st_mtime_ns:
        raise ValueError(f"Cache artifact changed while hashing: {path}")
    return {"sha256": digest, "bytes": after.st_size}


def _decode_audit_media_through(
    path: Path,
    *,
    duration_sec: float,
    fps: float,
    required_through_sec: float,
    label: str,
) -> None:
    """Continuously decode the tail, falling back to a full sequential scan."""

    tolerance = max(TARGETED_AUDIT_DURATION_TOLERANCE_SEC, 3.0 / max(fps, 1.0))
    tail_start = max(
        0.0,
        required_through_sec - TARGETED_AUDIT_TAIL_DECODE_WINDOW_SEC,
    )

    def decode(start_sec: float) -> float:
        cap = cv2.VideoCapture(str(path))
        try:
            if not cap.isOpened():
                return 0.0
            if start_sec > 0.0 and not cap.set(cv2.CAP_PROP_POS_MSEC, start_sec * 1000.0):
                return 0.0
            decoded_frames = 0
            decoded_through = 0.0
            while True:
                ok, frame = cap.read()
                if not ok or frame is None or getattr(frame, "size", 0) <= 0:
                    break
                decoded_frames += 1
                by_frame = float(cap.get(cv2.CAP_PROP_POS_FRAMES) or 0.0) / fps
                by_time = float(cap.get(cv2.CAP_PROP_POS_MSEC) or 0.0) / 1000.0
                decoded_through = max(decoded_through, by_frame, by_time)
            return decoded_through if decoded_frames else 0.0
        finally:
            cap.release()

    decoded_through = decode(tail_start)
    if decoded_through + tolerance < required_through_sec and tail_start > 0.0:
        decoded_through = decode(0.0)
    if decoded_through + tolerance < required_through_sec:
        raise ValueError(
            f"{label} decodes only through {decoded_through:.3f}s, short of required "
            f"{required_through_sec:.3f}s (metadata {duration_sec:.3f}s)"
        )


def _validated_audit_media_duration(path: Path, *, label: str) -> float:
    """Resolve duration and prove that the declared media tail decodes."""

    try:
        duration, width, height, fps = video_duration(path)
    except Exception as exc:
        raise ValueError(f"{label} is not a decodable video: {path}") from exc
    if (
        not (float(duration) > 0.0)
        or int(width) <= 0
        or int(height) <= 0
        or not (float(fps) > 0.0)
    ):
        raise ValueError(f"{label} has invalid video metadata: {path}")
    duration_sec = round(float(duration), 3)
    _decode_audit_media_through(
        path,
        duration_sec=duration_sec,
        fps=float(fps),
        required_through_sec=duration_sec,
        label=label,
    )
    return duration_sec


def _audit_media_fingerprint(path: Path, *, label: str) -> dict[str, object]:
    if not path.is_file() or path.stat().st_size <= 0:
        raise ValueError(f"Missing or empty {label}: {path}")
    before = path.stat()
    duration = _validated_audit_media_duration(path, label=label)
    digest = _sha256_file(path)
    after = path.stat()
    if before.st_size != after.st_size or before.st_mtime_ns != after.st_mtime_ns:
        raise ValueError(f"{label} changed while validating: {path}")
    return {"sha256": digest, "bytes": after.st_size, "durationSec": duration}


def negative_profile_is_current_for_source(
    profile_path: Path,
    original: Path,
) -> bool:
    """Accept only a v2 evidence profile bound to the exact current source."""
    if not profile_path.is_file():
        return False
    profile = load_negative_profile(profile_path, source_path=original)
    return not bool(profile.get("profile_rejected_reason"))


def targeted_audit_artifact_binding(
    *,
    original: Path,
    plan: Path,
    processed: Path,
    negative_profile: Path | None = None,
    manual_region_evidence: Path | None = None,
) -> dict[str, object]:
    original_fingerprint = _audit_media_fingerprint(
        original,
        label="targeted audit original video",
    )
    plan_fingerprint = _file_fingerprint(plan)
    processed_fingerprint = _audit_media_fingerprint(
        processed,
        label="targeted audit processed video",
    )
    binding: dict[str, object] = {
        "originalSha256": original_fingerprint["sha256"],
        "originalBytes": original_fingerprint["bytes"],
        "originalDurationSec": original_fingerprint["durationSec"],
        "planSha256": plan_fingerprint["sha256"],
        "planBytes": plan_fingerprint["bytes"],
        "processedSha256": processed_fingerprint["sha256"],
        "processedBytes": processed_fingerprint["bytes"],
        "processedDurationSec": processed_fingerprint["durationSec"],
    }
    if negative_profile is not None:
        profile_fingerprint = _file_fingerprint(negative_profile)
        binding.update(
            {
                "negativeProfileSha256": profile_fingerprint["sha256"],
                "negativeProfileBytes": profile_fingerprint["bytes"],
            }
        )
    if manual_region_evidence is not None:
        manual_fingerprint = _file_fingerprint(manual_region_evidence)
        binding.update(
            {
                "manualEvidenceSha256": manual_fingerprint["sha256"],
                "manualEvidenceBytes": manual_fingerprint["bytes"],
            }
        )
    return binding


def _finite_float(value: object) -> float | None:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _targeted_audit_review_key(
    binding: dict[str, object],
    *,
    focus_start: float,
    focus_end: float,
) -> str:
    payload = {
        "artifactBinding": binding,
        "focusStartSec": round(max(0.0, float(focus_start)), 3),
        "focusEndSec": round(max(0.0, float(focus_end)), 3),
    }
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def targeted_audit_payload_is_reusable(
    payload: object,
    *,
    original: Path,
    plan: Path,
    processed: Path,
    negative_profile: Path | None = None,
    manual_region_evidence: Path | None = None,
    focus_start: float,
    focus_end: float,
) -> bool:
    """Accept only a real audit bound to the exact current artifacts/focus."""

    if not isinstance(payload, dict):
        return False
    if type(payload.get("auditContractVersion")) is not int or (
        payload.get("auditContractVersion") != TARGETED_AUDIT_CONTRACT_VERSION
    ):
        return False
    if payload.get("reviewMode") != "targeted-audit":
        return False
    if payload.get("providerReview") is not True or payload.get("fallback") is not False:
        return False
    if payload.get("timeout_fallback") not in (None, False, "") or bool(
        payload.get("fallback_reason")
    ):
        return False
    issues = payload.get("issues")
    if not isinstance(issues, list) or any(not isinstance(item, dict) for item in issues):
        return False
    if payload.get("pass") is not (not issues):
        return False
    actual_start = _finite_float(payload.get("focusStartSec"))
    actual_end = _finite_float(payload.get("focusEndSec"))
    expected_start = round(max(0.0, float(focus_start)), 3)
    expected_end = round(max(0.0, float(focus_end)), 3)
    if (
        actual_start is None
        or actual_end is None
        or round(actual_start, 3) != expected_start
        or round(actual_end, 3) != expected_end
    ):
        return False
    try:
        expected_binding = targeted_audit_artifact_binding(
            original=original,
            plan=plan,
            processed=processed,
            negative_profile=negative_profile,
            manual_region_evidence=manual_region_evidence,
        )
    except (OSError, ValueError):
        return False
    if payload.get("artifactBinding") != expected_binding:
        return False
    original_duration = _finite_float(expected_binding.get("originalDurationSec"))
    processed_duration = _finite_float(expected_binding.get("processedDurationSec"))
    if (
        original_duration is None
        or processed_duration is None
        or expected_end <= expected_start
        or expected_end > original_duration + TARGETED_AUDIT_DURATION_TOLERANCE_SEC
        or expected_end > processed_duration + TARGETED_AUDIT_DURATION_TOLERANCE_SEC
    ):
        return False
    review_key = payload.get("reviewArtifactKey")
    return isinstance(review_key, str) and review_key == _targeted_audit_review_key(
        expected_binding,
        focus_start=expected_start,
        focus_end=expected_end,
    )


def load_reusable_targeted_audit(
    path: Path,
    *,
    original: Path,
    plan: Path,
    processed: Path,
    negative_profile: Path | None = None,
    manual_region_evidence: Path | None = None,
    focus_start: float,
    focus_end: float,
) -> dict[str, object] | None:
    if not path.is_file():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return None
    if not targeted_audit_payload_is_reusable(
        payload,
        original=original,
        plan=plan,
        processed=processed,
        negative_profile=negative_profile,
        manual_region_evidence=manual_region_evidence,
        focus_start=focus_start,
        focus_end=focus_end,
    ):
        return None
    return payload


def quality_postprocess_cache_is_reusable(
    cache_path: Path,
    *,
    audit_path: Path,
    outputs: dict[str, Path],
) -> bool:
    if not cache_path.is_file():
        return False
    try:
        payload = json.loads(cache_path.read_text(encoding="utf-8"))
        if not isinstance(payload, dict):
            return False
        if payload.get("contractVersion") != QUALITY_POSTPROCESS_CACHE_VERSION:
            return False
        if payload.get("audit") != _file_fingerprint(audit_path):
            return False
        output_bindings = payload.get("outputs")
        if not isinstance(output_bindings, dict) or set(output_bindings) != set(outputs):
            return False
        return all(
            output_bindings.get(name) == _file_fingerprint(path)
            for name, path in outputs.items()
        )
    except (OSError, ValueError, TypeError):
        return False


def write_quality_postprocess_cache(
    cache_path: Path,
    *,
    audit_path: Path,
    outputs: dict[str, Path],
) -> None:
    payload = {
        "contractVersion": QUALITY_POSTPROCESS_CACHE_VERSION,
        "audit": _file_fingerprint(audit_path),
        "outputs": {
            name: _file_fingerprint(path)
            for name, path in outputs.items()
        },
    }
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = cache_path.with_suffix(cache_path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    temporary.replace(cache_path)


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


def latest_matching_file(directory: Path, suffix: str) -> Path | None:
    matches = sorted(directory.glob(f"*{suffix}"), key=lambda item: item.stat().st_mtime, reverse=True)
    return matches[0] if matches else None


def any_matching_path(directory: Path, pattern: str) -> bool:
    return any(directory.glob(pattern))


def run_process(
    args: list[str],
    on_heartbeat: Heartbeat = None,
    heartbeat_sec: float = 4.0,
) -> str:
    process = subprocess.Popen(
        args,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=dict(**dict(), **__import__("os").environ),
    )
    last_beat = time.time()
    while True:
        try:
            stdout, stderr = process.communicate(timeout=heartbeat_sec)
            if process.returncode != 0:
                raise RuntimeError((stderr or stdout or f"Process failed: {args[0]}").strip())
            return stdout
        except subprocess.TimeoutExpired:
            if on_heartbeat and time.time() - last_beat >= heartbeat_sec:
                on_heartbeat()
                last_beat = time.time()


def probe_duration(path: Path) -> float:
    # Use the same stream-first duration resolver as the targeted-audit
    # process. Container and video-stream durations can differ by a frame;
    # mixing the two would reject a freshly generated full-window audit as a
    # focus mismatch forever.
    duration, _width, _height, _fps = video_duration(path)
    return duration


def parse_score_payload(score_path: Path) -> tuple[float, list[dict[str, object]], list[dict[str, object]]]:
    payload = json.loads(score_path.read_text(encoding="utf-8"))
    rows = payload.get("frames", [])
    rows = sorted(rows, key=lambda item: (float(item.get("score", 100.0)), float(item.get("time_sec", 0.0))))
    low_rows = [row for row in rows if float(row.get("score", 100.0)) < 88.0]
    return float(payload.get("overall_score", 0.0)), rows, low_rows


def synthesize_score_payload(score_path: Path | None) -> Path | None:
    if score_path is None:
        return None
    if score_path.exists():
        return score_path

    raw_dir = score_path.with_suffix("")
    if not raw_dir.exists() or not raw_dir.is_dir():
        return None

    rows: list[dict[str, object]] = []
    for raw_path in sorted(raw_dir.glob("batch_*_raw.txt")):
        text = raw_path.read_text(encoding="utf-8", errors="ignore")
        match = re.search(r"\{.*\}", text, re.S)
        if not match:
            continue
        try:
            payload = json.loads(match.group(0))
        except Exception:
            continue
        for row in payload.get("frames", []) or []:
            if isinstance(row, dict):
                rows.append(row)

    if not rows:
        return None

    score_path.write_text(
        json.dumps(
            {
                "overall_score": round(sum(float(row.get("score", 0.0)) for row in rows) / len(rows), 1),
                "frames": sorted(rows, key=lambda item: float(item.get("time_sec", 0.0))),
                "source": "synthesized_from_raw_batches",
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return score_path


def score_tuple_for_path(score_path: Path | None) -> tuple[float, list[dict[str, object]], list[dict[str, object]]] | None:
    score_path = synthesize_score_payload(score_path)
    if score_path is None or not score_path.exists():
        return None
    try:
        return parse_score_payload(score_path)
    except Exception:
        return None


def focus_times_from_rows(rows: list[dict[str, object]], max_count: int) -> list[float]:
    values: list[float] = []
    for row in rows:
        time_sec = round(float(row.get("time_sec", 0.0)), 3)
        if time_sec in values:
            continue
        values.append(time_sec)
        if len(values) >= max_count:
            break
    return values


def severity_rank(value: object) -> int:
    return {"high": 3, "medium": 2, "low": 1}.get(str(value or "").lower(), 0)


def build_issue_windows(
    issues: list[dict[str, object]],
    *,
    duration_sec: float,
    padding_sec: float = 0.35,
) -> list[tuple[float, float]]:
    valid: list[tuple[dict[str, object], float, float]] = []
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        start = _finite_float(issue.get("start"))
        end = _finite_float(issue.get("end", issue.get("start")))
        if start is None or end is None:
            continue
        if end < start:
            start, end = end, start
        if end < 0.0 or start > duration_sec:
            continue
        valid.append((issue, start, end))
    ranked = sorted(
        valid,
        key=lambda item: (
            -severity_rank(item[0].get("severity")),
            -(item[2] - item[1]),
            item[1],
        ),
    )
    windows: list[tuple[float, float]] = []
    for _issue, issue_start, issue_end in ranked:
        start = max(0.0, issue_start - padding_sec)
        end = min(duration_sec, issue_end + padding_sec)
        if end - start < 0.2:
            end = min(duration_sec, start + 0.2)
        if end - start <= 1e-6:
            continue
        windows.append((round(start, 3), round(end, 3)))
    if not windows:
        return []
    windows.sort()
    merged: list[tuple[float, float]] = [windows[0]]
    for start, end in windows[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end + 0.15:
            merged[-1] = (prev_start, max(prev_end, end))
            continue
        merged.append((start, end))
    return merged


def merged_override_count(path: Path | None) -> int:
    if path is None or not path.exists():
        return 0
    payload = json.loads(path.read_text(encoding="utf-8"))
    return len(payload.get("overrides", []))


def report_stage(on_stage: StageCallback, phase: str, progress: int) -> None:
    if on_stage:
        on_stage(phase, progress)


def infer_base_case_stage(work_dir: Path) -> tuple[str, int]:
    if any_matching_path(work_dir, "*_case_only_green_gemini_score_v1*.json") or any_matching_path(work_dir, "*_score_frames_v1*"):
        return "Case Scoring", 40
    if any_matching_path(work_dir, "*_case_only_green_gemini_v1.mp4"):
        return "Case Rendering", 32
    if any_matching_path(work_dir, "*_case_only_green_gemini_plan_v1.json") or any_matching_path(
        work_dir, "*_case_only_green_gemini_plan_v1"
    ):
        return "Case Planning", 24
    if any_matching_path(work_dir, "*_video_understanding.json") or any_matching_path(work_dir, "*_video_understanding.raw.txt"):
        return "Video Understanding", 16
    return "Video Understanding", 12


def normalize_row_action(raw: object) -> str:
    action = str(raw or "full_green").strip().lower()
    if action == "keep_bbox":
        action = "keep_regions"
    if action not in {"keep_regions", "full_green"}:
        return "full_green"
    return action


def row_regions(row: dict[str, object], width: int, height: int) -> list[dict[str, object]]:
    regions = normalize_regions(row.get("regions_norm"), width, height)
    if regions:
        return regions
    bbox = row.get("bbox_norm")
    if isinstance(bbox, dict):
        rect = clamp_bbox(bbox, width, height)
        if rect and rect["w"] > 0.0 and rect["h"] > 0.0:
            return [{"shape": "rect", **rect}]
    return []


def merge_segment_plan(segments: list[dict[str, object]]) -> list[dict[str, object]]:
    if not segments:
        return []
    merged = [segments[0]]
    for segment in segments[1:]:
        prev = merged[-1]
        contiguous = abs(float(prev.get("end", 0.0)) - float(segment.get("start", 0.0))) <= 1e-6
        same_action = prev.get("action") == segment.get("action")
        same_reason = prev.get("reason") == segment.get("reason")
        if not (contiguous and same_action and same_reason):
            merged.append(segment)
            continue
        if prev.get("action") == "full_green":
            prev["end"] = segment["end"]
            continue
        prev_keyframes = list(prev.get("regions_keyframes") or [])
        next_keyframes = list(segment.get("regions_keyframes") or [])
        if not prev_keyframes or not next_keyframes:
            merged.append(segment)
            continue
        if prev_keyframes[-1].get("regions_norm") != next_keyframes[0].get("regions_norm"):
            merged.append(segment)
            continue
        prev["end"] = segment["end"]
        prev["regions_keyframes"] = [prev_keyframes[0], next_keyframes[-1]]
    return merged


def frames_to_segments_payload(frame_plan: dict[str, object], duration_sec: float) -> dict[str, object]:
    rows = sorted(frame_plan.get("frames") or [], key=lambda item: float(item.get("time_sec", 0.0)))
    frame_size = frame_plan.get("frame_size") or [720, 1280]
    width = int(frame_size[0]) if isinstance(frame_size, list) and len(frame_size) >= 2 else 720
    height = int(frame_size[1]) if isinstance(frame_size, list) and len(frame_size) >= 2 else 1280

    segments: list[dict[str, object]] = []
    for index, row in enumerate(rows):
        start = round(float(row.get("time_sec", 0.0)), 3)
        if index + 1 < len(rows):
            end = round(float(rows[index + 1].get("time_sec", start)), 3)
        else:
            end = round(max(start, duration_sec), 3)
        if end - start <= 1e-6:
            continue

        action = normalize_row_action(row.get("action"))
        confidence = float(row.get("confidence") or 0.0)
        reason = str(row.get("reason") or row.get("notes") or "")

        if action == "keep_regions":
            start_regions = row_regions(row, width, height)
            if not start_regions:
                action = "full_green"
        else:
            start_regions = []

        if action == "full_green":
            segments.append(
                {
                    "start": start,
                    "end": end,
                    "action": "full_green",
                    "confidence": confidence,
                    "reason": reason,
                    "regions_keyframes": [],
                }
            )
            continue

        next_row = rows[index + 1] if index + 1 < len(rows) else None
        next_action = normalize_row_action(next_row.get("action")) if next_row else "keep_regions"
        end_regions = row_regions(next_row, width, height) if next_row and next_action == "keep_regions" else start_regions
        if not end_regions:
            end_regions = start_regions

        segments.append(
            {
                "start": start,
                "end": end,
                "action": "keep_regions",
                "confidence": confidence,
                "reason": reason,
                "regions_keyframes": [
                    {"t": start, "regions_norm": start_regions},
                    {"t": end, "regions_norm": end_regions},
                ],
            }
        )

    return {
        "segments": merge_segment_plan(segments),
        "frame_size": [width, height],
        "source_plan_format": "frames",
        "guardrail": frame_plan.get("guardrail"),
    }


def ensure_segment_plan(plan_path: Path, work_dir: Path, duration_sec: float) -> Path:
    payload = json.loads(plan_path.read_text(encoding="utf-8"))
    if isinstance(payload.get("segments"), list):
        return plan_path
    segment_plan_path = work_dir / f"{plan_path.stem}_segments.json"
    # Conversion is cheap, while reusing a same-name conversion after the
    # frame plan changed would make the downstream audit appear current even
    # though it never saw the new plan. Always regenerate deterministically.
    converted = frames_to_segments_payload(payload, duration_sec)
    segment_plan_path.write_text(
        json.dumps(converted, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return segment_plan_path


def score_improved(
    current_score_tuple: tuple[float, list[dict[str, object]], list[dict[str, object]]] | None,
    candidate_score_tuple: tuple[float, list[dict[str, object]], list[dict[str, object]]] | None,
) -> bool:
    if candidate_score_tuple is None:
        return False
    if current_score_tuple is None:
        return True
    current_score, _current_rows, current_low_rows = current_score_tuple
    candidate_score, _candidate_rows, candidate_low_rows = candidate_score_tuple
    return candidate_score > current_score + 0.3 or (
        len(candidate_low_rows) < len(current_low_rows) and candidate_score >= current_score - 0.3
    )


def json_output_path(stdout: str, key: str) -> Path | None:
    try:
        payload = json.loads(stdout.strip())
    except Exception:
        return None
    value = payload.get(key)
    return Path(str(value)) if value else None


def verify_repaired_windows(
    work_dir: Path,
    *,
    original: Path,
    plan_path: Path,
    processed: Path,
    negative_profile_path: Path | None,
    source_issues: list[dict[str, object]],
    on_stage: StageCallback = None,
) -> dict[str, object]:
    duration_sec = probe_duration(original)
    windows = build_issue_windows(source_issues, duration_sec=duration_sec)
    verify_dir = work_dir / f"{processed.stem}_targeted_verify_v3"
    verify_dir.mkdir(parents=True, exist_ok=True)

    issue_count_after = 0
    audit_paths: list[str] = []
    for index, (start, end) in enumerate(windows, start=1):
        report_stage(on_stage, f"Targeted Verify {index}/{len(windows)}", 61)
        window_dir = verify_dir / f"window_{index:02d}"
        audit_args = [
            sys.executable,
            str(RUN_FULL_VIDEO_TARGETED_AUDIT),
            "--original",
            str(original),
            "--plan",
            str(plan_path),
            "--processed",
            str(processed),
            "--work-dir",
            str(window_dir),
            "--start",
            f"{start:.3f}",
            "--end",
            f"{end:.3f}",
        ]
        if negative_profile_path and negative_profile_path.exists():
            audit_args.extend(["--negative-profile", str(negative_profile_path)])
        audit_stdout = run_process(audit_args)
        audit_path = json_output_path(audit_stdout, "audit")
        if audit_path is None:
            audit_path = latest_matching_file(window_dir, "_targeted_audit.json")
        if audit_path is None or not audit_path.exists():
            raise RuntimeError(
                f"Targeted repair verification {index}/{len(windows)} produced no audit."
            )
        verify_payload = load_reusable_targeted_audit(
            audit_path,
            original=original,
            plan=plan_path,
            processed=processed,
            negative_profile=negative_profile_path,
            focus_start=start,
            focus_end=end,
        )
        if verify_payload is None:
            raise RuntimeError(
                f"Targeted repair verification {index}/{len(windows)} is stale or unbound."
            )
        audit_paths.append(str(audit_path))
        issue_count_after += len(verify_payload.get("issues") or [])

    if windows and len(audit_paths) != len(windows):
        raise RuntimeError("Targeted repair verification did not audit every repair window.")

    # Transition calibration is deliberately global: it can move any
    # keep/full-green boundary, including boundaries far from the issue that
    # triggered repair. Window-only verification therefore cannot prove the
    # rerender safe. Require one additional full-video provider verdict bound
    # to the exact calibrated plan and rendered pixels.
    report_stage(on_stage, "Full Repaired Video Verify", 62)
    full_verify_dir = verify_dir / "full_video"
    full_verify_dir.mkdir(parents=True, exist_ok=True)
    full_audit_path = full_verify_dir / f"{processed.stem}_targeted_audit.json"
    full_payload = load_reusable_targeted_audit(
        full_audit_path,
        original=original,
        plan=plan_path,
        processed=processed,
        negative_profile=negative_profile_path,
        focus_start=0.0,
        focus_end=duration_sec,
    )
    if full_payload is None:
        full_args = [
            sys.executable,
            str(RUN_FULL_VIDEO_TARGETED_AUDIT),
            "--original",
            str(original),
            "--plan",
            str(plan_path),
            "--processed",
            str(processed),
            "--work-dir",
            str(full_verify_dir),
            "--start",
            "0.000",
            "--end",
            f"{duration_sec:.3f}",
        ]
        if negative_profile_path and negative_profile_path.exists():
            full_args.extend(["--negative-profile", str(negative_profile_path)])
        full_stdout = run_process(full_args)
        produced_full_audit = json_output_path(full_stdout, "audit")
        if produced_full_audit is not None:
            full_audit_path = produced_full_audit
        full_payload = load_reusable_targeted_audit(
            full_audit_path,
            original=original,
            plan=plan_path,
            processed=processed,
            negative_profile=negative_profile_path,
            focus_start=0.0,
            focus_end=duration_sec,
        )
    if full_payload is None:
        raise RuntimeError(
            "Full repaired-video verification is missing, stale, or unbound."
        )
    full_issue_count = len(full_payload.get("issues") or [])
    issue_count_after += full_issue_count

    summary = {
        "windows": windows,
        "audit_paths": audit_paths,
        "audited_count": len(audit_paths),
        "full_video_audit": str(full_audit_path),
        "full_video_audited": True,
        "full_video_issue_count": full_issue_count,
        "issue_count_after": issue_count_after,
    }
    summary_path = verify_dir / f"{processed.stem}_targeted_verify_summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    summary["summary"] = str(summary_path)
    return summary


def run_case_plan_postprocess(
    work_dir: Path,
    *,
    original: Path,
    plan_path: Path,
    current_video: Path,
    current_score_path: Path | None,
    api_base: str,
    api_key: str,
    on_stage: StageCallback = None,
) -> dict[str, object]:
    duration_sec = probe_duration(original)
    segment_plan_path = ensure_segment_plan(plan_path, work_dir, duration_sec)
    negative_profile_path = work_dir / f"{original.stem}_negative_profile.json"

    report_stage(on_stage, "Negative Profile", 46)
    if not negative_profile_is_current_for_source(negative_profile_path, original):
        profile_stdout = run_process(
            [
                sys.executable,
                str(RUN_FULL_VIDEO_NEGATIVE_PROFILE),
                "--original",
                str(original),
                "--work-dir",
                str(work_dir),
            ]
        )
        maybe_profile = json_output_path(profile_stdout, "profile")
        if maybe_profile is not None:
            negative_profile_path = maybe_profile
    if not negative_profile_is_current_for_source(negative_profile_path, original):
        raise RuntimeError(
            "Negative-profile producer did not create a current v2 profile "
            "bound to the exact original; refusing stale cutting evidence."
        )

    audit_dir = work_dir / f"{current_video.stem}_targeted_audit_v1"
    audit_path = audit_dir / f"{current_video.stem}_targeted_audit.json"
    report_stage(on_stage, "Targeted Audit", 52)
    audit_payload = load_reusable_targeted_audit(
        audit_path,
        original=original,
        plan=segment_plan_path,
        processed=current_video,
        negative_profile=(
            negative_profile_path if negative_profile_path.exists() else None
        ),
        focus_start=0.0,
        focus_end=duration_sec,
    )
    if audit_payload is None:
        audit_args = [
            sys.executable,
            str(RUN_FULL_VIDEO_TARGETED_AUDIT),
            "--original",
            str(original),
            "--plan",
            str(segment_plan_path),
            "--processed",
            str(current_video),
            "--work-dir",
            str(audit_dir),
        ]
        if negative_profile_path.exists():
            audit_args.extend(["--negative-profile", str(negative_profile_path)])
        audit_stdout = run_process(audit_args)
        maybe_audit = json_output_path(audit_stdout, "audit")
        if maybe_audit is not None:
            audit_path = maybe_audit
        audit_payload = load_reusable_targeted_audit(
            audit_path,
            original=original,
            plan=segment_plan_path,
            processed=current_video,
            negative_profile=(
                negative_profile_path if negative_profile_path.exists() else None
            ),
            focus_start=0.0,
            focus_end=duration_sec,
        )
    if audit_payload is None:
        raise RuntimeError(
            "Targeted audit did not produce a current hash-bound provider report."
        )
    issue_count = len(audit_payload.get("issues") or [])
    if issue_count == 0:
        current_score_tuple = score_tuple_for_path(current_score_path)
        return {
            "accepted": False,
            "no_repair_needed": True,
            "verified_clean_audit": True,
            "issue_count": 0,
            "issue_count_after": 0,
            "changed_segments": 0,
            "negative_profile": (
                str(negative_profile_path) if negative_profile_path.exists() else None
            ),
            "segment_plan": str(segment_plan_path),
            "audit": str(audit_path),
            "verification": str(audit_path),
            "video": str(current_video),
            "plan": str(plan_path),
            "score": None,
            "score_before": (
                None if current_score_tuple is None else round(current_score_tuple[0], 1)
            ),
            "score_after": None,
            "low_frames_before": (
                None if current_score_tuple is None else len(current_score_tuple[2])
            ),
            "low_frames_after": None,
        }

    repaired_segment_plan = work_dir / f"{current_video.stem}_targeted_repair_v2.json"
    calibrated_segment_plan = work_dir / f"{current_video.stem}_boundary_v3.json"
    rerendered_video = work_dir / f"{current_video.stem}_quality_v3.mp4"
    rerendered_plan = rerendered_video.with_suffix(".plan.json")
    cache_path = work_dir / f"{current_video.stem}_quality_v3.cache.json"
    postprocess_outputs = {
        "repairedSegmentPlan": repaired_segment_plan,
        "calibratedSegmentPlan": calibrated_segment_plan,
        "rerenderedVideo": rerendered_video,
        "rerenderedPlan": rerendered_plan,
    }
    postprocess_cache_valid = quality_postprocess_cache_is_reusable(
        cache_path,
        audit_path=audit_path,
        outputs=postprocess_outputs,
    )

    report_stage(on_stage, "Plan Repairs", 56)
    if not postprocess_cache_valid:
        repair_args = [
            sys.executable,
            str(RUN_APPLY_FULL_VIDEO_QA_REPAIRS),
            "--original",
            str(original),
            "--full-plan",
            str(segment_plan_path),
            "--qa",
            str(audit_path),
            "--output",
            str(repaired_segment_plan),
        ]
        if negative_profile_path.exists():
            repair_args.extend(["--negative-profile", str(negative_profile_path)])
        run_process(repair_args)

    repaired_payload = json.loads(repaired_segment_plan.read_text(encoding="utf-8"))
    changed_segments = int(repaired_payload.get("repair_changed_segments", 0))

    report_stage(on_stage, "Transition Calibration", 58)
    if not postprocess_cache_valid:
        run_process(
            [
                sys.executable,
                str(RUN_CALIBRATE_KEEP_TRANSITIONS),
                "--full-plan",
                str(repaired_segment_plan),
                "--output",
                str(calibrated_segment_plan),
            ]
        )

    report_stage(on_stage, "Case Re-Render", 60)
    if not postprocess_cache_valid:
        run_process(
            [
                sys.executable,
                str(RUN_APPLY_FULL_VIDEO_PLAN),
                "--original",
                str(original),
                "--full-plan",
                str(calibrated_segment_plan),
                "--output",
                str(rerendered_video),
            ]
        )
        write_quality_postprocess_cache(
            cache_path,
            audit_path=audit_path,
            outputs=postprocess_outputs,
        )

    verify_summary = verify_repaired_windows(
        work_dir,
        original=original,
        plan_path=rerendered_plan if rerendered_plan.exists() else plan_path,
        processed=rerendered_video,
        negative_profile_path=negative_profile_path if negative_profile_path.exists() else None,
        source_issues=audit_payload.get("issues") or [],
        on_stage=on_stage,
    )
    current_score_tuple = score_tuple_for_path(current_score_path)
    candidate_score_tuple = None
    verified_windows = list(verify_summary.get("windows") or [])
    verification_complete = bool(verified_windows) and int(
        verify_summary.get("audited_count", 0)
    ) == len(verified_windows) and verify_summary.get("full_video_audited") is True
    accepted = (
        issue_count > 0
        and changed_segments > 0
        and verification_complete
        and int(verify_summary.get("issue_count_after", 0)) == 0
    )

    return {
        "accepted": accepted,
        "issue_count": issue_count,
        "issue_count_after": int(verify_summary.get("issue_count_after", 0)),
        "changed_segments": changed_segments,
        "negative_profile": str(negative_profile_path) if negative_profile_path.exists() else None,
        "segment_plan": str(segment_plan_path),
        "audit": str(audit_path),
        "verification": str(verify_summary.get("summary")),
        "repaired_segment_plan": str(repaired_segment_plan),
        "calibrated_segment_plan": str(calibrated_segment_plan),
        "video": str(rerendered_video),
        "plan": str(rerendered_plan if rerendered_plan.exists() else plan_path),
        "score": None,
        "score_before": None if current_score_tuple is None else round(current_score_tuple[0], 1),
        "score_after": None,
        "low_frames_before": None if current_score_tuple is None else len(current_score_tuple[2]),
        "low_frames_after": None,
    }


def run_case_quality_loop(
    work_dir: Path,
    *,
    original_path: Path | None = None,
    reel_url: str | None = None,
    on_heartbeat: Heartbeat = None,
    on_stage: StageCallback = None,
    score_target: float = 94.0,
    max_rounds: int = 3,
    min_improve: float = 0.8,
    max_focus_times: int = 8,
) -> dict[str, object]:
    if original_path is None and not reel_url:
        raise ValueError("Provide original_path or reel_url")

    work_dir.mkdir(parents=True, exist_ok=True)
    env_values = read_env_file(ENV_FILE)
    api_base = env_values.get("HEYTOKEN_API_BASE", "")
    api_key = env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini API credentials are missing from the environment file.")

    base_cmd = [
        sys.executable,
        str(RUN_CASE_ONLY),
        "--output-dir",
        str(work_dir),
        "--env-file",
        str(ENV_FILE),
        "--memory-file",
        str(MEMORY_FILE),
        "--app-fast-mode",
        "--model",
        "gemini-3-flash-preview-nothinking",
        "--fallback-models",
        "gemini-3-flash-preview",
        "--plan-temperature",
        "0",
        "--plan-top-p",
        "0",
        "--plan-batch-workers",
        "3",
        "--plan-chunk-window-sec",
        "5.0",
        "--plan-chunk-overlap-sec",
        "0.5",
        "--iterative-max-rounds",
        "0",
        "--qa-sample-every-sec",
        "1.0",
        "--qa-batch-size",
        "1",
        "--final-audit-batch-size",
        "1",
        "--final-audit-max-targets",
        "8",
    ]
    if original_path is not None:
        base_cmd.extend(["--original", str(original_path)])
    else:
        base_cmd.extend(["--reel-url", str(reel_url)])

    report_stage(on_stage, "Video Understanding", 12)
    last_base_stage: tuple[str, int] | None = None

    def base_heartbeat() -> None:
        nonlocal last_base_stage
        stage = infer_base_case_stage(work_dir)
        if stage != last_base_stage:
            report_stage(on_stage, stage[0], stage[1])
            last_base_stage = stage
        if on_heartbeat:
            on_heartbeat()

    run_process(base_cmd, on_heartbeat=base_heartbeat if (on_stage or on_heartbeat) else None)
    summary_path = latest_matching_file(work_dir, "_case_only_pipeline_summary.json")
    if summary_path is None:
        raise RuntimeError("Base case-only pipeline summary was not produced.")

    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    shortcode = summary["shortcode"]
    original = Path(summary["original"])
    # Treat the external pipeline as a single-pass extractor. App-owned repairs decide what wins next.
    plan_path = Path(summary.get("plan_v1") or summary.get("final_plan") or summary.get("plan_v2") or summary["plan_v1"])
    current_video = Path(summary.get("video_v1") or summary.get("final_video") or summary.get("video_v2") or summary["video_v1"])
    current_overrides = Path(summary["final_overrides"]) if summary.get("final_overrides") else None
    current_score_path = synthesize_score_payload(Path(summary.get("score_v1") or summary.get("final_score")))
    if current_score_path is None:
        raise RuntimeError("Base case-only score summary was not produced.")
    current_score, score_rows, low_rows = parse_score_payload(current_score_path)

    accepted_rounds: list[dict[str, object]] = []
    seen_focus_sets: set[tuple[float, ...]] = set()
    postprocess_summary: dict[str, object] | None = None
    allow_iterative_repairs = True

    try:
        postprocess_summary = run_case_plan_postprocess(
            work_dir,
            original=original,
            plan_path=plan_path,
            current_video=current_video,
            current_score_path=current_score_path,
            api_base=api_base,
            api_key=api_key,
            on_stage=on_stage,
        )
    except Exception as exc:
        raise RuntimeError(
            "Targeted audit/postprocess verification failed; refusing the base video."
        ) from exc

    if postprocess_summary and postprocess_summary.get("accepted"):
        postprocess_score_tuple = None
        if postprocess_summary.get("score"):
            postprocess_score_path = Path(str(postprocess_summary["score"]))
            postprocess_score_tuple = score_tuple_for_path(postprocess_score_path)
            if postprocess_score_tuple is not None:
                current_score, score_rows, low_rows = postprocess_score_tuple
                current_score_path = postprocess_score_path
        current_video = Path(str(postprocess_summary["video"]))
        plan_path = Path(str(postprocess_summary["plan"]))
        current_overrides = None
        allow_iterative_repairs = False
        accepted_rounds.append(
            {
                "round": "targeted_repair_v1",
                "issue_count": postprocess_summary.get("issue_count"),
                "issue_count_after": postprocess_summary.get("issue_count_after"),
                "changed_segments": postprocess_summary.get("changed_segments"),
                "score_before": postprocess_summary.get("score_before"),
                "score_after": postprocess_summary.get("score_after"),
                "low_frames_before": postprocess_summary.get("low_frames_before"),
                "low_frames_after": postprocess_summary.get("low_frames_after"),
                "accepted": True,
                "video": str(current_video),
                "plan": str(plan_path),
                "score": None if current_score_path is None else str(current_score_path),
                "verification": postprocess_summary.get("verification"),
            }
        )
    elif not (
        postprocess_summary
        and postprocess_summary.get("no_repair_needed") is True
        and postprocess_summary.get("verified_clean_audit") is True
        and int(postprocess_summary.get("issue_count", -1)) == 0
    ):
        issue_count = (
            postprocess_summary.get("issue_count") if postprocess_summary else "unknown"
        )
        raise RuntimeError(
            "Targeted postprocess did not converge after reporting repairable issues "
            f"(issue_count={issue_count}); refusing the base video."
        )

    if allow_iterative_repairs:
        allow_iterative_repairs = False

    for round_index in range(1, max_rounds + 1):
        if not allow_iterative_repairs:
            break
        focus_times = focus_times_from_rows(low_rows, max_focus_times)
        focus_key = tuple(focus_times)
        if current_score >= score_target and not focus_times:
            break
        if not focus_times or focus_key in seen_focus_sets:
            break
        seen_focus_sets.add(focus_key)

        overrides_path = work_dir / f"{shortcode}_quality_overrides_r{round_index}.json"
        frames_dir = work_dir / f"{shortcode}_quality_audit_r{round_index}"
        candidate_video = work_dir / f"{shortcode}_quality_video_r{round_index}.mp4"
        candidate_score = work_dir / f"{shortcode}_quality_score_r{round_index}.json"
        candidate_score_frames = work_dir / f"{shortcode}_quality_score_frames_r{round_index}"

        report_stage(on_stage, f"Repair Round {round_index}: Plan", min(68, 62 + round_index * 2))
        repair_cmd = [
            sys.executable,
            str(FINAL_REPAIR_PLAN),
            "--original",
            str(summary["original"]),
            "--processed",
            str(current_video),
            "--plan",
            str(plan_path),
            "--output",
            str(overrides_path),
            "--frames-dir",
            str(frames_dir),
            "--api-base",
            api_base,
            "--api-key",
            api_key,
            "--model",
            "gemini-3-flash-preview",
            "--fallback-models",
            "gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview",
            "--batch-size",
            "1",
            "--max-targets",
            str(max_focus_times),
            "--focus-times",
            ",".join(f"{time_sec:.3f}" for time_sec in focus_times),
            "--memory-file",
            str(MEMORY_FILE),
        ]
        if current_overrides and current_overrides.exists():
            repair_cmd.extend(["--overrides", str(current_overrides)])

        repair_stdout = run_process(repair_cmd, on_heartbeat=on_heartbeat)
        updated_match = re.search(r"updated_overrides=(\d+)", repair_stdout)
        updated_count = int(updated_match.group(1)) if updated_match else merged_override_count(overrides_path)
        if updated_count <= 0 or not overrides_path.exists():
            break

        report_stage(on_stage, f"Repair Round {round_index}: Render", min(70, 64 + round_index * 2))
        run_process(
            [
                sys.executable,
                str(APPLY_CASE_ONLY),
                "--original",
                str(summary["original"]),
                "--plan",
                str(plan_path),
                "--overrides",
                str(overrides_path),
                "--output",
                str(candidate_video),
            ],
            on_heartbeat=on_heartbeat,
        )

        report_stage(on_stage, f"Repair Round {round_index}: Score", min(72, 66 + round_index * 2))
        run_process(
            [
                sys.executable,
                str(SCORE_CASE_ONLY),
                "--original",
                str(summary["original"]),
                "--processed",
                str(candidate_video),
                "--output",
                str(candidate_score),
                "--frames-dir",
                str(candidate_score_frames),
                "--api-base",
                api_base,
                "--api-key",
                api_key,
                "--model",
                "gemini-3-flash-preview",
                "--fallback-models",
                "gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview",
                "--sample-every-sec",
                "0.8",
                "--batch-size",
                "1",
            ],
            on_heartbeat=on_heartbeat,
        )

        candidate_score = synthesize_score_payload(candidate_score) or candidate_score
        next_score, next_rows, next_low_rows = parse_score_payload(candidate_score)
        better = next_score > current_score + min_improve or (
            len(next_low_rows) < len(low_rows) and next_score >= current_score - 0.3
        )
        accepted_rounds.append(
            {
                "round": round_index,
                "focus_times": focus_times,
                "score_before": round(current_score, 1),
                "score_after": round(next_score, 1),
                "low_frames_before": len(low_rows),
                "low_frames_after": len(next_low_rows),
                "accepted": better,
                "video": str(candidate_video),
                "overrides": str(overrides_path),
                "score": str(candidate_score),
            }
        )
        if not better:
            break

        current_video = candidate_video
        current_overrides = overrides_path
        current_score_path = candidate_score
        current_score = next_score
        score_rows = next_rows
        low_rows = next_low_rows

    loop_summary = {
        "shortcode": shortcode,
        "original": summary["original"],
        "plan": str(plan_path),
        "video": str(current_video),
        "overrides": None if current_overrides is None else str(current_overrides),
        "score": str(current_score_path),
        "overall_score": round(current_score, 1),
        "low_frame_count": len(low_rows),
        "accepted_rounds": accepted_rounds,
        "postprocess": postprocess_summary,
        "base_summary": str(summary_path),
    }
    loop_summary_path = work_dir / f"{shortcode}_quality_loop_summary.json"
    loop_summary_path.write_text(json.dumps(loop_summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return loop_summary
