"""Validation and evidence helpers for operator-authored B-roll rectangles."""

from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
from typing import Any


MANUAL_BROLL_ANNOTATION_VERSION = 1
FIXABLE_BROLL_ISSUE_TYPES = {
    "background_leak",
    "character_leak",
    "missing_material",
    "overtrimmed",
    "subtitle_leak",
    "undertrimmed",
    "wrong_region",
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def artifact_binding(source: Path, plan: Path) -> dict[str, Any]:
    return {
        "version": MANUAL_BROLL_ANNOTATION_VERSION,
        "sourceSha256": sha256_file(source),
        "sourceBytes": source.stat().st_size,
        "planSha256": sha256_file(plan),
        "planBytes": plan.stat().st_size,
    }


def binding_matches(binding: dict[str, Any] | None, source: Path, plan: Path) -> bool:
    if not isinstance(binding, dict):
        return False
    expected = artifact_binding(source, plan)
    return all(binding.get(key) == expected[key] for key in expected)


def _number(value: object, label: str) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label} must be numeric") from exc
    if not math.isfinite(parsed):
        raise ValueError(f"{label} must be finite")
    return parsed


def normalize_regions(regions: object) -> list[dict[str, Any]]:
    if not isinstance(regions, list):
        return []
    normalized: list[dict[str, Any]] = []
    for index, raw in enumerate(regions):
        if not isinstance(raw, dict):
            raise ValueError(f"region {index + 1} must be an object")
        if str(raw.get("shape") or "rect").strip().lower() != "rect":
            raise ValueError("manual B-roll annotations currently support rectangles only")
        x = _number(raw.get("x"), "region x")
        y = _number(raw.get("y"), "region y")
        width = _number(raw.get("w"), "region width")
        height = _number(raw.get("h"), "region height")
        if x < 0.0 or y < 0.0 or width <= 0.0 or height <= 0.0:
            raise ValueError("manual B-roll rectangles must have positive in-frame bounds")
        if x + width > 1.000001 or y + height > 1.000001:
            raise ValueError("manual B-roll rectangles must stay inside the source frame")
        if width < 0.01 or height < 0.01 or width * height < 0.0004:
            raise ValueError("manual B-roll rectangle is too small to verify")
        normalized.append(
            {
                "shape": "rect",
                "x": round(x, 6),
                "y": round(y, 6),
                "w": round(width, 6),
                "h": round(height, 6),
                "manual_broll_region": True,
                "manual_annotation_version": MANUAL_BROLL_ANNOTATION_VERSION,
            }
        )
    if len(normalized) > 8:
        raise ValueError("a marked interval may contain at most 8 B-roll rectangles")
    return normalized


def normalize_segments(
    segments: list[dict[str, Any]],
    *,
    duration_sec: float,
) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    for index, raw in enumerate(segments):
        if not isinstance(raw, dict):
            continue
        start = _number(raw.get("start"), "segment start")
        end = _number(raw.get("end"), "segment end")
        if start < 0.0 or end <= start or end > duration_sec + 0.05:
            raise ValueError(f"segment {index + 1} is outside the source timeline")
        issue_type = str(raw.get("issue_type") or "").strip().lower()
        regions = normalize_regions(raw.get("regions_norm"))
        if regions and issue_type not in FIXABLE_BROLL_ISSUE_TYPES:
            issue_type = "wrong_region"
        normalized.append(
            {
                "start": round(start, 3),
                "end": round(end, 3),
                "issue_type": issue_type,
                "regions_norm": regions,
            }
        )
    if not normalized:
        raise ValueError("No valid segments provided")
    if len(normalized) > 20:
        raise ValueError("at most 20 repair intervals may be submitted at once")
    return normalized


def manual_issue(segment: dict[str, Any]) -> dict[str, Any]:
    start = float(segment["start"])
    end = float(segment["end"])
    regions = list(segment.get("regions_norm") or [])
    if not regions:
        raise ValueError("manual issue requires at least one annotated B-roll rectangle")
    return {
        "start": start,
        "end": end,
        "severity": "high",
        "type": str(segment.get("issue_type") or "wrong_region"),
        "description": "Operator marked the exact intended B-roll pixels for this interval.",
        "material_present": True,
        "background_present": False,
        "material_integrity_score": 100,
        "background_leak_score": 0,
        "safe_to_apply": True,
        "suggested_action": "adjust_regions",
        "suggested_regions_keyframes": [
            {"t": start, "regions_norm": regions},
            {"t": end, "regions_norm": regions},
        ],
        "manual_operator_annotation": True,
        "manual_annotation_version": MANUAL_BROLL_ANNOTATION_VERSION,
    }


def manual_exclusion_issue(segment: dict[str, Any]) -> dict[str, Any]:
    """Build the fail-closed plan repair for an operator-confirmed empty window.

    A no-region decision means the source window has no rectangularly separable
    B-roll.  Re-asking the visual model to choose a region can contradict that
    operator decision and reintroduce gameplay pixels.  The complete repaired
    video is still audited afterwards, so an incorrect exclusion loses material
    and is blocked before publication.
    """

    start = float(segment["start"])
    end = float(segment["end"])
    return {
        "start": start,
        "end": end,
        "severity": "high",
        "type": str(segment.get("issue_type") or "background_leak"),
        "description": "Operator confirmed that no clean rectangular B-roll exists in this interval.",
        "material_present": False,
        "background_present": True,
        "material_integrity_score": 100,
        "background_leak_score": 100,
        "safe_to_apply": True,
        "suggested_action": "full_green",
        "suggested_regions_keyframes": [],
        "manual_operator_annotation": True,
        "manual_no_region_annotation": True,
        "manual_annotation_version": MANUAL_BROLL_ANNOTATION_VERSION,
    }


def write_evidence(
    path: Path,
    *,
    job_id: str,
    binding: dict[str, Any],
    segments: list[dict[str, Any]],
    excluded_segments: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    payload = {
        "version": MANUAL_BROLL_ANNOTATION_VERSION,
        "jobId": job_id,
        "artifactBinding": binding,
        "segments": [segment for segment in segments if segment.get("regions_norm")],
        "excludedSegments": [
            {
                "start": round(float(segment["start"]), 3),
                "end": round(float(segment["end"]), 3),
                "issue_type": str(segment.get("issue_type") or "background_leak"),
            }
            for segment in list(excluded_segments or [])
            if not segment.get("regions_norm")
        ],
    }
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    payload["annotationSha256"] = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    path.parent.mkdir(parents=True, exist_ok=True)
    staged = path.with_suffix(path.suffix + ".tmp")
    staged.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    staged.replace(path)
    return payload


def _canonical_annotation_sha256(payload: dict[str, Any]) -> str:
    unsigned = {
        key: value
        for key, value in payload.items()
        if key != "annotationSha256"
    }
    canonical = json.dumps(
        unsigned,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _merge_intervals(intervals: list[tuple[float, float]]) -> list[tuple[float, float]]:
    merged: list[tuple[float, float]] = []
    for start, end in sorted(intervals):
        if end <= start:
            continue
        if merged and start <= merged[-1][1] + 1e-6:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def _subtract_intervals(
    intervals: list[tuple[float, float]],
    exclusions: list[tuple[float, float]],
) -> list[tuple[float, float]]:
    remaining: list[tuple[float, float]] = []
    for start, end in _merge_intervals(intervals):
        parts = [(start, end)]
        for excluded_start, excluded_end in _merge_intervals(exclusions):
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
    return _merge_intervals(remaining)


def _validated_intervals(
    rows: object,
    *,
    body_end: float,
    require_regions: bool,
    label: str,
) -> list[tuple[float, float]]:
    if not isinstance(rows, list):
        raise ValueError(f"{label} must be a list")
    intervals: list[tuple[float, float]] = []
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            raise ValueError(f"{label} row {index + 1} must be an object")
        start = _number(row.get("start"), f"{label} start")
        end = _number(row.get("end"), f"{label} end")
        if start < 0.0 or end <= start or end > body_end + 1e-6:
            raise ValueError(f"{label} row {index + 1} is outside the source timeline")
        if require_regions and not normalize_regions(row.get("regions_norm")):
            raise ValueError(f"{label} row {index + 1} has no exact B-roll rectangle")
        intervals.append((round(start, 3), round(end, 3)))
    return _merge_intervals(intervals)


def validate_manual_admission_extension(
    admission: dict[str, Any],
    *,
    report_segments: object,
    evidence_path: Path,
    bound_plan_path: Path,
    source_path: Path,
    hard_ad_start_sec: float | None,
) -> list[dict[str, float]]:
    """Rebuild a manual timeline extension from its independently bound artifact.

    A marker copied into a plan is not authority.  The evidence file must retain
    its canonical hash, remain bound to the exact source and pre-repair plan the
    operator saw, and describe the exact positive/negative intervals that turn
    the cached provider report into the plan's expanded admission timeline.
    """

    try:
        marker_version = int(admission.get("manualAnnotationVersion") or 0)
    except (TypeError, ValueError):
        marker_version = 0
    marker_sha = str(admission.get("manualAnnotationSha256") or "").strip().casefold()
    if marker_version != MANUAL_BROLL_ANNOTATION_VERSION or len(marker_sha) != 64:
        raise ValueError("Manual B-roll admission marker is malformed")
    try:
        evidence = json.loads(evidence_path.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise ValueError("Manual B-roll evidence is missing or unreadable") from exc
    if not isinstance(evidence, dict):
        raise ValueError("Manual B-roll evidence must be an object")
    try:
        evidence_version = int(evidence.get("version") or 0)
    except (TypeError, ValueError):
        evidence_version = 0
    evidence_sha = str(evidence.get("annotationSha256") or "").strip().casefold()
    if (
        evidence_version != MANUAL_BROLL_ANNOTATION_VERSION
        or len(evidence_sha) != 64
        or evidence_sha != marker_sha
        or _canonical_annotation_sha256(evidence) != evidence_sha
    ):
        raise ValueError("Manual B-roll evidence hash is malformed or stale")
    try:
        bound = binding_matches(
            evidence.get("artifactBinding"),
            source_path,
            bound_plan_path,
        )
    except OSError as exc:
        raise ValueError("Manual B-roll evidence binding is unreadable") from exc
    if not bound:
        raise ValueError("Manual B-roll evidence no longer matches its source and bound plan")

    try:
        content_end = _number(admission.get("contentEndSec"), "content end")
    except ValueError as exc:
        raise ValueError("Manual B-roll admission has no valid content boundary") from exc
    body_end = content_end
    if hard_ad_start_sec is not None:
        hard_ad_start = _number(hard_ad_start_sec, "hard-ad boundary")
        body_end = min(body_end, hard_ad_start)
    if body_end <= 0.0:
        raise ValueError("Manual B-roll admission has no editable source timeline")

    baseline = _validated_intervals(
        report_segments,
        body_end=body_end,
        require_regions=False,
        label="source-admission report segments",
    )
    positive = _validated_intervals(
        evidence.get("segments"),
        body_end=body_end,
        require_regions=True,
        label="manual B-roll segments",
    )
    if not positive:
        raise ValueError("Manual B-roll evidence has no positive rectangle interval")
    excluded = _validated_intervals(
        evidence.get("excludedSegments"),
        body_end=body_end,
        require_regions=False,
        label="manual B-roll exclusions",
    )
    expected = _merge_intervals(_subtract_intervals(baseline, excluded) + positive)

    plan_positive = _validated_intervals(
        admission.get("manualCleanSegments"),
        body_end=body_end,
        require_regions=False,
        label="plan manual B-roll segments",
    )
    plan_excluded = _validated_intervals(
        admission.get("manualExcludedSegments"),
        body_end=body_end,
        require_regions=False,
        label="plan manual B-roll exclusions",
    )
    plan_segments = _validated_intervals(
        admission.get("cleanSegments"),
        body_end=body_end,
        require_regions=False,
        label="plan source-admission segments",
    )
    if plan_positive != positive or plan_excluded != excluded or plan_segments != expected:
        raise ValueError("Manual B-roll plan intervals do not match the bound annotation")
    return [
        {"start": round(start, 3), "end": round(end, 3)}
        for start, end in expected
    ]


def extend_source_admissibility_with_manual_regions(
    plan_path: Path,
    *,
    segments: list[dict[str, Any]],
    excluded_segments: list[dict[str, Any]] | None = None,
    evidence: dict[str, Any],
    hard_ad_start_sec: float | None,
    coverage_required_sec: float | None = None,
) -> dict[str, Any]:
    """Make operator-proven regions count toward a failed coverage contract.

    The operator is authoritative only for the exact, hash-bound rectangles
    they drew.  Their intervals may expand the semantic source-admission
    timeline, but never cross the first-party hard-ad boundary.  The fresh
    full-video audit remains responsible for verifying the pixels and edges.
    """

    payload = json.loads(plan_path.read_text(encoding="utf-8") or "{}")
    admission = payload.get("source_admissibility")
    if not isinstance(admission, dict):
        raise ValueError("The extraction plan has no source-admission contract to repair")

    try:
        content_end = float(admission.get("contentEndSec") or 0.0)
    except (TypeError, ValueError):
        content_end = 0.0
    body_end = content_end
    if hard_ad_start_sec is not None:
        body_end = min(body_end or hard_ad_start_sec, hard_ad_start_sec)
    if body_end <= 0.0:
        raise ValueError("The editable source timeline boundary is unavailable")

    existing: list[tuple[float, float]] = []
    for item in list(admission.get("cleanSegments") or []):
        if not isinstance(item, dict):
            continue
        try:
            start = max(0.0, float(item.get("start") or 0.0))
            end = min(body_end, float(item.get("end") or start))
        except (TypeError, ValueError):
            continue
        if end > start:
            existing.append((start, end))

    manual: list[tuple[float, float]] = []
    for segment in segments:
        if not list(segment.get("regions_norm") or []):
            continue
        start = max(0.0, float(segment["start"]))
        end = float(segment["end"])
        if end > body_end + 1e-6:
            raise ValueError("Manual B-roll regions must stay before the hard-ad boundary")
        if end > start:
            manual.append((start, end))
    if not manual:
        raise ValueError("Coverage repair requires at least one exact B-roll rectangle")

    excluded: list[tuple[float, float]] = []
    for segment in list(excluded_segments or []):
        if list(segment.get("regions_norm") or []):
            continue
        start = max(0.0, float(segment["start"]))
        end = min(body_end, float(segment["end"]))
        if end > start:
            excluded.append((start, end))

    # Source admission is a geometric contract, not just a semantic one.  An
    # operator may prove that an interval contains only template gameplay (or
    # a transparent icon that cannot be rectangle-extracted without leaking
    # gameplay).  Remove those hash-bound false positives before adding exact
    # positive rectangles back.  Positive rectangles intentionally win when
    # the two decisions touch the same boundary.
    corrected_existing = _subtract_intervals(existing, excluded)
    merged = _merge_intervals(corrected_existing + manual)
    annotation_sha = str(evidence.get("annotationSha256") or "").strip()
    if not annotation_sha:
        raise ValueError("Manual B-roll evidence is missing its annotation hash")
    admission["cleanSegments"] = [
        {"start": round(start, 3), "end": round(end, 3)}
        for start, end in merged
    ]
    admission["manualCleanSegments"] = [
        {"start": round(start, 3), "end": round(end, 3)}
        for start, end in _merge_intervals(manual)
    ]
    admission["manualExcludedSegments"] = [
        {"start": round(start, 3), "end": round(end, 3)}
        for start, end in _merge_intervals(excluded)
    ]
    admission["manualAnnotationSha256"] = annotation_sha
    admission["manualAnnotationVersion"] = MANUAL_BROLL_ANNOTATION_VERSION
    if coverage_required_sec is not None:
        admission["manualCoverageTargetSec"] = round(
            max(0.0, float(coverage_required_sec)), 3
        )
    payload["source_admissibility"] = admission

    staged = plan_path.with_suffix(plan_path.suffix + ".manual-admission.tmp")
    staged.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    staged.replace(plan_path)
    return admission


__all__ = [
    "FIXABLE_BROLL_ISSUE_TYPES",
    "MANUAL_BROLL_ANNOTATION_VERSION",
    "artifact_binding",
    "binding_matches",
    "extend_source_admissibility_with_manual_regions",
    "manual_issue",
    "manual_exclusion_issue",
    "normalize_segments",
    "validate_manual_admission_extension",
    "write_evidence",
]
