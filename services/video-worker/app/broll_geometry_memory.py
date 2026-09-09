"""Exact-source, QA-verified memory for operator-corrected B-roll geometry.

This deliberately does *not* generalize a rectangle from one reel to another.
An entry is reusable only when the source bytes and the content boundary are
identical, and it is written only after a fresh full-window QA accepted the
operator correction.  That makes repeated/recovered jobs cheaper without
turning human labels into an unreviewed fleet-wide crop heuristic.
"""

from __future__ import annotations

import hashlib
import json
import math
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .broll_manual_annotations import sha256_file
from .config import RUNTIME_DIR
from .quality_loop import (
    TARGETED_AUDIT_CONTRACT_VERSION,
    targeted_audit_payload_is_reusable,
)
from .remix_source_admissibility import (
    REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
    normalize_source_admissibility,
    normalize_source_geometry_region,
    required_clean_broll_sec,
    source_admissibility_report_is_valid,
)
from .video_case_loop import resolve_action_at


BROLL_GEOMETRY_MEMORY_VERSION = 2
BROLL_GEOMETRY_MEMORY_DIR = RUNTIME_DIR / "broll_geometry_memory"


def _finite_float(value: object, default: float = 0.0) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return parsed if math.isfinite(parsed) else default


def _merged(intervals: list[tuple[float, float]]) -> list[tuple[float, float]]:
    result: list[tuple[float, float]] = []
    for start, end in sorted(intervals):
        if end <= start:
            continue
        if result and start <= result[-1][1] + 1e-6:
            result[-1] = (result[-1][0], max(result[-1][1], end))
        else:
            result.append((start, end))
    return result


def _subtract(
    intervals: list[tuple[float, float]],
    exclusions: list[tuple[float, float]],
) -> list[tuple[float, float]]:
    remaining: list[tuple[float, float]] = []
    for start, end in _merged(intervals):
        parts = [(start, end)]
        for excluded_start, excluded_end in _merged(exclusions):
            updated: list[tuple[float, float]] = []
            for part_start, part_end in parts:
                if excluded_end <= part_start or excluded_start >= part_end:
                    updated.append((part_start, part_end))
                    continue
                if excluded_start > part_start:
                    updated.append((part_start, min(part_end, excluded_start)))
                if excluded_end < part_end:
                    updated.append((max(part_start, excluded_end), part_end))
            parts = updated
        remaining.extend(parts)
    return _merged(remaining)


def _memory_path(
    source_sha256: str,
    source_bytes: int,
    content_end_sec: float,
    *,
    memory_dir: Path,
) -> Path:
    key = hashlib.sha256(
        f"{source_sha256}:{source_bytes}:{content_end_sec:.3f}".encode("utf-8")
    ).hexdigest()
    return memory_dir / f"{key}.json"


def _read_object(path: Path) -> dict[str, Any] | None:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return None
    return payload if isinstance(payload, dict) else None


def _canonical_sha256(payload: dict[str, Any], *, omit: str) -> str:
    canonical = {key: value for key, value in payload.items() if key != omit}
    encoded = json.dumps(
        canonical,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _verified_plan_geometry(
    plan: dict[str, Any],
    *,
    allowed_intervals: list[tuple[float, float]],
    content_end: float,
) -> list[dict[str, Any]]:
    """Project the QA-reviewed executable plan into reusable clean geometry."""

    rows: list[dict[str, Any]] = []
    for raw in list(plan.get("frames") or []):
        if not isinstance(raw, dict):
            continue
        regions = [
            normalized
            for region in list(raw.get("regions_norm") or [])
            if (normalized := normalize_source_geometry_region(region)) is not None
        ]
        action = str(raw.get("action") or "full_green")
        rows.append(
            {
                "time_sec": max(
                    0.0,
                    min(content_end, _finite_float(raw.get("time_sec"))),
                ),
                "action": "keep_regions"
                if "keep" in action and regions
                else "full_green",
                "regions_norm": regions,
            }
        )
    rows.sort(key=lambda row: float(row["time_sec"]))
    evidence: list[dict[str, Any]] = []
    for index, row in enumerate(rows):
        row_start = max(0.0, min(content_end, _finite_float(row.get("time_sec"))))
        row_end = content_end
        if index + 1 < len(rows):
            row_end = max(
                row_start,
                min(content_end, _finite_float(rows[index + 1].get("time_sec"), row_start)),
            )
        if row_end - row_start < 0.25 or row.get("action") != "keep_regions":
            continue
        for allowed_start, allowed_end in allowed_intervals:
            start = max(row_start, allowed_start)
            end = min(row_end, allowed_end)
            if end - start >= 0.25:
                keyframes = _clipped_regions_keyframes(
                    rows,
                    start=start,
                    end=end,
                    evidence="QA-verified executable repair plan.",
                )
                if not keyframes:
                    continue
                evidence.append(
                    {
                        "start": round(start, 3),
                        "end": round(end, 3),
                        "content": "Source B-roll retained by the QA-verified executable repair plan.",
                        "intrinsicContent": (
                            "All pixels inside these plan regions survived operator correction and "
                            "a fresh full-window extraction audit."
                        ),
                        "excludedTemplateLayers": [],
                        "watermarkCheck": "Fresh post-repair QA found no recurring template watermark.",
                        "geometryConfidence": 100,
                        "geometrySource": "operator_verified",
                        "regionsKeyframes": keyframes,
                    }
                )
    return evidence


def _clipped_regions_keyframes(
    rows: list[dict[str, Any]],
    *,
    start: float,
    end: float,
    evidence: str,
) -> list[dict[str, Any]]:
    """Clip geometry with the compositor's exact interpolation semantics."""

    if end - start < 0.25:
        return []
    closing = max(start, end - 0.001)
    by_time: dict[float, dict[str, Any]] = {}

    def add(timestamp: float, regions: list[dict[str, Any]]) -> None:
        normalized = [
            item
            for region in regions
            if (item := normalize_source_geometry_region(region)) is not None
        ]
        if not normalized:
            return
        rounded = round(timestamp, 3)
        by_time[rounded] = {
            "t": rounded,
            "regionsNorm": json.loads(json.dumps(normalized)),
            "contentBoundaryEvidence": evidence,
        }

    start_action, start_regions = resolve_action_at(rows, start)
    end_action, end_regions = resolve_action_at(rows, closing)
    if start_action != "keep_regions" or end_action != "keep_regions":
        return []
    add(start, start_regions)
    for row in rows:
        timestamp = float(row.get("time_sec") or 0.0)
        if start + 0.0005 < timestamp < closing - 0.0005:
            if row.get("action") == "keep_regions":
                add(timestamp, list(row.get("regions_norm") or []))
    add(closing, end_regions)
    return [by_time[key] for key in sorted(by_time)]


def _base_evidence_for_intervals(
    source_report: dict[str, Any],
    intervals: list[tuple[float, float]],
) -> list[dict[str, Any]]:
    """Clip provider evidence without promoting it to operator authority."""

    source_evidence = [
        item
        for item in list(source_report.get("segmentEvidence") or [])
        if isinstance(item, dict)
    ]
    output: list[dict[str, Any]] = []
    for interval_start, interval_end in intervals:
        cursor = interval_start
        matching = sorted(
            (
                max(interval_start, _finite_float(item.get("start"), -1.0)),
                min(interval_end, _finite_float(item.get("end"), -1.0)),
                item,
            )
            for item in source_evidence
            if min(interval_end, _finite_float(item.get("end"), -1.0))
            - max(interval_start, _finite_float(item.get("start"), -1.0))
            >= 0.25
        )
        for start, end, item in matching:
            if start - cursor >= 0.25:
                output.append({"start": round(cursor, 3), "end": round(start, 3)})
            copied = json.loads(json.dumps(item))
            copied["start"] = round(start, 3)
            copied["end"] = round(end, 3)
            copied["geometrySource"] = "provider"
            source_rows = []
            for raw in list(item.get("regionsKeyframes") or []):
                if not isinstance(raw, dict):
                    continue
                regions = [
                    normalized
                    for region in list(raw.get("regionsNorm") or [])
                    if (normalized := normalize_source_geometry_region(region)) is not None
                ]
                if regions:
                    source_rows.append(
                        {
                            "time_sec": _finite_float(raw.get("t"), start),
                            "action": "keep_regions",
                            "regions_norm": regions,
                        }
                    )
            source_rows.sort(key=lambda row: float(row["time_sec"]))
            clipped_keyframes = _clipped_regions_keyframes(
                source_rows,
                start=start,
                end=end,
                evidence="Clipped from source-admission provider geometry.",
            )
            if clipped_keyframes:
                copied["regionsKeyframes"] = clipped_keyframes
            else:
                copied["regionsKeyframes"] = []
                copied["geometryConfidence"] = 0
            output.append(copied)
            cursor = max(cursor, end)
        if interval_end - cursor >= 0.25:
            output.append({"start": round(cursor, 3), "end": round(interval_end, 3)})
    return output


def write_verified_broll_geometry_memory(
    *,
    source: Path,
    content_end_sec: float,
    source_report_path: Path,
    manual_evidence_path: Path,
    manual_bound_plan_path: Path,
    verification_report_path: Path,
    verified_plan_path: Path,
    verified_processed_path: Path,
    final_video: Path,
    memory_dir: Path = BROLL_GEOMETRY_MEMORY_DIR,
) -> Path:
    """Persist a reusable exact-source report after a successful manual repair.

    Every input is checked again here rather than trusting the caller's control
    flow.  In particular, a QA fallback, any remaining issue, a stale manual
    source binding, or a missing final artifact prevents learning.
    """

    for label, path in (
        ("source", source),
        ("source report", source_report_path),
        ("manual evidence", manual_evidence_path),
        ("manual-bound input plan", manual_bound_plan_path),
        ("verification report", verification_report_path),
        ("verified plan", verified_plan_path),
        ("verified processed extraction", verified_processed_path),
        ("final video", final_video),
    ):
        if not path.is_file() or path.stat().st_size <= 0:
            raise ValueError(f"{label} is missing or empty")
    if final_video.stat().st_size < 1024:
        raise ValueError("final video is too small to be a real deliverable")

    content_end = round(max(0.0, _finite_float(content_end_sec)), 3)
    if content_end <= 0.0:
        raise ValueError("content boundary is unavailable")
    source_sha = sha256_file(source)
    source_bytes = source.stat().st_size
    source_report = _read_object(source_report_path)
    manual = _read_object(manual_evidence_path)
    verification = _read_object(verification_report_path)
    verified_plan = _read_object(verified_plan_path)
    if source_report is None or manual is None or verification is None or verified_plan is None:
        raise ValueError("B-roll learning evidence is malformed")
    if (
        int(source_report.get("contractVersion") or 0)
        != REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION
        or not isinstance(source_report.get("cleanSegments"), list)
        or not isinstance(source_report.get("segmentEvidence"), list)
        or not source_admissibility_report_is_valid(
            source_report,
            content_duration_sec=content_end,
        )
        or str(source_report.get("sourceSha256") or "") != source_sha
        or int(source_report.get("sourceBytes") or -1) != source_bytes
        or abs(_finite_float(source_report.get("contentEndSec"), -1.0) - content_end) > 0.05
        or abs(
            _finite_float(source_report.get("requiredCleanBrollSec"), -1.0)
            - required_clean_broll_sec(content_end)
        )
        > 0.05
    ):
        raise ValueError("source-admission evidence is not bound to this source")
    binding = manual.get("artifactBinding")
    if not isinstance(binding, dict) or (
        str(binding.get("sourceSha256") or "") != source_sha
        or int(binding.get("sourceBytes") or -1) != source_bytes
        or str(binding.get("planSha256") or "")
        != sha256_file(manual_bound_plan_path)
        or int(binding.get("planBytes") or -1)
        != manual_bound_plan_path.stat().st_size
    ):
        raise ValueError("manual B-roll evidence is not bound to this source")
    if int(manual.get("version") or 0) != 1 or str(
        manual.get("annotationSha256") or ""
    ) != _canonical_sha256(manual, omit="annotationSha256"):
        raise ValueError("manual B-roll evidence has an invalid annotation hash")
    # Use the same complete contract as the audit cache consumer. This proves
    # explicit non-fallback provider review, clean pass semantics, exact
    # source/plan/processed/manual bindings, decodable media durations, focus
    # coverage, and a reviewArtifactKey recomputed from those facts.
    if (
        verification.get("pass") is not True
        or verification.get("issues") != []
        or not targeted_audit_payload_is_reusable(
            verification,
            original=source,
            plan=verified_plan_path,
            processed=verified_processed_path,
            manual_region_evidence=manual_evidence_path,
            focus_start=0.0,
            focus_end=content_end,
        )
    ):
        raise ValueError(
            "fresh B-roll verification did not produce a clean real pass or is "
            "not bound to the reviewed artifacts"
        )

    base_intervals: list[tuple[float, float]] = []
    for item in list(source_report.get("cleanSegments") or []):
        if not isinstance(item, dict):
            continue
        start = max(0.0, _finite_float(item.get("start")))
        end = min(content_end, _finite_float(item.get("end"), start))
        if end - start >= 0.25:
            base_intervals.append((start, end))
    manual_segments = [
        item for item in list(manual.get("segments") or []) if isinstance(item, dict)
    ]
    positive_intervals = [
        (
            max(0.0, _finite_float(item.get("start"))),
            min(content_end, _finite_float(item.get("end"))),
        )
        for item in manual_segments
        if list(item.get("regions_norm") or [])
    ]
    exclusions = [
        (
            max(0.0, _finite_float(item.get("start"))),
            min(content_end, _finite_float(item.get("end"))),
        )
        for item in list(manual.get("excludedSegments") or [])
        if isinstance(item, dict)
    ]
    base_intervals = _subtract(base_intervals, exclusions)
    # Promote only the exact operator-authored windows from the reviewed
    # executable plan. The unrelated machine crops remain ordinary provider
    # evidence and never become permanent 100-confidence geometry merely
    # because one local correction passed a whole-window review.
    base_without_manual = _subtract(base_intervals, positive_intervals)
    clean_segments = _base_evidence_for_intervals(
        source_report,
        base_without_manual,
    ) + _verified_plan_geometry(
        verified_plan,
        allowed_intervals=positive_intervals,
        content_end=content_end,
    )
    normalized = normalize_source_admissibility(
        {
            "admissible": True,
            "confidence": 100,
            "cleanExtractableBrollSecEstimate": sum(
                float(item["end"]) - float(item["start"])
                for item in clean_segments
            ),
            "cleanSegments": clean_segments,
            "blockingReasons": [],
            "summary": "Exact-source geometry accepted by operator annotation and fresh QA.",
        },
        content_duration_sec=content_end,
    )
    normalized.update(
        {
            "sourceSha256": source_sha,
            "sourceBytes": source_bytes,
            "contentEndSec": content_end,
        }
    )
    if not source_admissibility_report_is_valid(
        normalized,
        content_duration_sec=content_end,
    ):
        raise ValueError("verified annotations do not satisfy the source-admission contract")
    if (
        int(normalized.get("autoGeometryReadySegments") or 0) <= 0
        and not exclusions
    ):
        raise ValueError("verified annotations contain no reusable correction")

    memory_payload = {
        **normalized,
        "memoryVersion": BROLL_GEOMETRY_MEMORY_VERSION,
        "learningMode": "exact_source_verified",
        "manualAnnotationSha256": str(manual.get("annotationSha256") or ""),
        "verificationReportSha256": sha256_file(verification_report_path),
        "verifiedPlanSha256": sha256_file(verified_plan_path),
        "verifiedProcessedSha256": sha256_file(verified_processed_path),
        "verifiedFinalSha256": sha256_file(final_video),
        "verifiedFinalBytes": final_video.stat().st_size,
        "verifiedExclusions": [
            {"start": round(start, 3), "end": round(end, 3)}
            for start, end in _merged(exclusions)
        ],
        "verifiedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    if not memory_payload["manualAnnotationSha256"]:
        raise ValueError("manual B-roll evidence has no stable annotation hash")
    path = _memory_path(
        source_sha,
        source_bytes,
        content_end,
        memory_dir=memory_dir,
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    memory_payload["memoryPayloadSha256"] = _canonical_sha256(
        memory_payload,
        omit="memoryPayloadSha256",
    )
    staged = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    staged.write_text(
        json.dumps(memory_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    staged.replace(path)
    return path


def load_verified_broll_geometry_memory(
    *,
    source: Path,
    content_end_sec: float,
    memory_dir: Path = BROLL_GEOMETRY_MEMORY_DIR,
) -> dict[str, Any] | None:
    if not source.is_file() or source.stat().st_size <= 0:
        return None
    content_end = round(max(0.0, _finite_float(content_end_sec)), 3)
    source_sha = sha256_file(source)
    source_bytes = source.stat().st_size
    path = _memory_path(
        source_sha,
        source_bytes,
        content_end,
        memory_dir=memory_dir,
    )
    payload = _read_object(path)
    if payload is None:
        return None
    try:
        valid_binding = (
            int(payload.get("memoryVersion") or 0) == BROLL_GEOMETRY_MEMORY_VERSION
            and int(payload.get("contractVersion") or 0)
            == REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION
            and payload.get("learningMode") == "exact_source_verified"
            and str(payload.get("sourceSha256") or "") == source_sha
            and int(payload.get("sourceBytes") or -1) == source_bytes
            and abs(_finite_float(payload.get("contentEndSec"), -1.0) - content_end)
            <= 0.05
            and bool(str(payload.get("manualAnnotationSha256") or "").strip())
            and bool(str(payload.get("verificationReportSha256") or "").strip())
            and bool(str(payload.get("verifiedPlanSha256") or "").strip())
            and bool(str(payload.get("verifiedProcessedSha256") or "").strip())
            and bool(str(payload.get("verifiedFinalSha256") or "").strip())
            and int(payload.get("verifiedFinalBytes") or 0) >= 1024
            and str(payload.get("memoryPayloadSha256") or "")
            == _canonical_sha256(payload, omit="memoryPayloadSha256")
            and (
                int(payload.get("autoGeometryReadySegments") or 0) > 0
                or bool(list(payload.get("verifiedExclusions") or []))
            )
        )
    except (TypeError, ValueError):
        return None
    if not valid_binding or not source_admissibility_report_is_valid(
        payload,
        content_duration_sec=content_end,
    ):
        return None
    return payload


__all__ = [
    "BROLL_GEOMETRY_MEMORY_DIR",
    "BROLL_GEOMETRY_MEMORY_VERSION",
    "TARGETED_AUDIT_CONTRACT_VERSION",
    "load_verified_broll_geometry_memory",
    "write_verified_broll_geometry_memory",
]
