from __future__ import annotations

import math
from typing import Any


REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION = 4
REMIX_SOURCE_ADMISSIBILITY_MIN_CONFIDENCE = 70
REMIX_SOURCE_GEOMETRY_MIN_CONFIDENCE = 80
REMIX_SOURCE_GEOMETRY_ANCHOR_TOLERANCE_SEC = 0.0015
REMIX_ADMITTED_REGION_INSET_RATIO = 0.01
REMIX_SOURCE_RELEASE_COVERAGE_RATIO = 0.80


_SEMANTIC_TEMPLATE_REASON_TYPES = {
    "embedded_watermark",
    "embedded_subtitles",
    "template_character_or_face",
    "template_gameplay",
    "template_only",
}


def _semantic_layer_evidence_error(reason: dict[str, Any]) -> str | None:
    reason_type = str(reason.get("type") or "").strip()
    if reason_type not in _SEMANTIC_TEMPLATE_REASON_TYPES:
        return None
    evidence = reason.get("layerEvidence")
    if not isinstance(evidence, dict):
        return f"{reason_type} is missing structured layerEvidence"
    for key in ("observedPixels", "screenPosition", "temporalBehavior"):
        if not str(evidence.get(key) or "").strip():
            return f"{reason_type} is missing layerEvidence.{key}"
    if evidence.get("intrinsicToDepictedSubject") is not False:
        return f"{reason_type} was not proven unrelated to the depicted subject"
    if evidence.get("recurringTemplateLayer") is not True:
        return f"{reason_type} was not proven to be a recurring template layer"
    if (
        reason_type == "embedded_watermark"
        and evidence.get("sameOverlayAcrossDifferentContentFrames") is not True
    ):
        return "embedded_watermark was not proven to persist unchanged across different content frames"
    return None


def required_clean_broll_sec(content_duration_sec: float) -> float:
    """Mirror the deterministic publish contract's useful-source minimum."""

    duration = max(0.0, float(content_duration_sec or 0.0))
    return round(min(12.0, max(4.0, duration * 0.15)), 3)


def normalize_source_geometry_region(region: Any) -> dict[str, Any] | None:
    if not isinstance(region, dict):
        return None
    shape = str(region.get("shape") or "rect").strip().casefold()
    try:
        if shape == "circle":
            raw_values = (
                float(region.get("cx") or 0.0),
                float(region.get("cy") or 0.0),
                float(region.get("r") or 0.0),
            )
            if not all(math.isfinite(item) for item in raw_values):
                return None
            cx, cy, radius = raw_values
            if (
                radius <= 0.0
                or cx - radius < 0.0
                or cy - radius < 0.0
                or cx + radius > 1.0
                or cy + radius > 1.0
            ):
                return None
            if radius < 0.005:
                return None
            return {
                "shape": "circle",
                "cx": round(cx, 6),
                "cy": round(cy, 6),
                "r": round(radius, 6),
            }
        if shape != "rect":
            return None
        raw_values = (
            float(region.get("x") or 0.0),
            float(region.get("y") or 0.0),
            float(region.get("w") or 0.0),
            float(region.get("h") or 0.0),
        )
        if not all(math.isfinite(item) for item in raw_values):
            return None
        x, y, width, height = raw_values
        if (
            x < 0.0
            or y < 0.0
            or width <= 0.0
            or height <= 0.0
            or x + width > 1.0
            or y + height > 1.0
        ):
            return None
    except (TypeError, ValueError):
        return None
    if width < 0.01 or height < 0.01:
        return None
    return {
        "shape": "rect",
        "x": round(x, 6),
        "y": round(y, 6),
        "w": round(width, 6),
        "h": round(height, 6),
    }


def _normalize_region_keyframes(
    value: Any,
    *,
    start: float,
    end: float,
) -> list[dict[str, Any]]:
    keyframes_by_time: dict[float, dict[str, Any]] = {}
    for item in list(value or []):
        if not isinstance(item, dict):
            continue
        try:
            timestamp = float(item.get("t", item.get("time_sec", start)))
        except (TypeError, ValueError):
            continue
        if (
            not math.isfinite(timestamp)
            or timestamp < start - REMIX_SOURCE_GEOMETRY_ANCHOR_TOLERANCE_SEC
            or timestamp
            > end - 0.001 + REMIX_SOURCE_GEOMETRY_ANCHOR_TOLERANCE_SEC
        ):
            continue
        timestamp = max(start, min(end - 0.001, timestamp))
        regions = [
            normalized
            for region in list(
                item.get("regionsNorm") or item.get("regions_norm") or []
            )
            if (normalized := normalize_source_geometry_region(region)) is not None
        ]
        if not regions:
            continue
        keyframes_by_time[round(timestamp, 3)] = {
            "t": round(timestamp, 3),
            "regionsNorm": regions,
            "contentBoundaryEvidence": str(
                item.get("contentBoundaryEvidence") or ""
            ).strip()[:500],
        }
    return [keyframes_by_time[key] for key in sorted(keyframes_by_time)]


def normalize_source_admissibility(
    payload: Any,
    *,
    content_duration_sec: float,
) -> dict[str, Any]:
    """Turn provider output into one fail-closed, auditable decision."""

    data = payload if isinstance(payload, dict) else {}
    try:
        confidence = max(0, min(100, int(round(float(data.get("confidence") or 0)))))
    except (TypeError, ValueError):
        confidence = 0
    raw_segments: list[tuple[float, float]] = []
    segment_evidence: list[dict[str, Any]] = []
    duration = max(0.0, float(content_duration_sec or 0.0))
    for segment in list(data.get("cleanSegments") or []):
        if not isinstance(segment, dict):
            continue
        try:
            raw_start = float(segment.get("start") or 0.0)
            raw_end = float(segment.get("end") or raw_start)
        except (TypeError, ValueError):
            continue
        if (
            not math.isfinite(raw_start)
            or not math.isfinite(raw_end)
            or raw_start < -REMIX_SOURCE_GEOMETRY_ANCHOR_TOLERANCE_SEC
            or raw_end
            > duration + REMIX_SOURCE_GEOMETRY_ANCHOR_TOLERANCE_SEC
            or raw_end <= raw_start
        ):
            continue
        start = max(0.0, min(duration, raw_start))
        end = max(start, min(duration, raw_end))
        if end - start >= 0.25:
            raw_segments.append((start, end))
            excluded_layers = [
                str(item).strip()[:160]
                for item in list(segment.get("excludedTemplateLayers") or [])
                if str(item).strip()
            ]
            try:
                geometry_confidence = max(
                    0,
                    min(100, int(round(float(segment.get("geometryConfidence") or 0)))),
                )
            except (TypeError, ValueError):
                geometry_confidence = 0
            region_keyframes = _normalize_region_keyframes(
                segment.get("regionsKeyframes"),
                start=start,
                end=end,
            )
            segment_evidence.append(
                {
                    "start": round(start, 3),
                    "end": round(end, 3),
                    "content": str(segment.get("content") or "").strip()[:500],
                    "intrinsicContent": str(
                        segment.get("intrinsicContent") or ""
                    ).strip()[:500],
                    "excludedTemplateLayers": excluded_layers,
                    "watermarkCheck": str(
                        segment.get("watermarkCheck") or ""
                    ).strip()[:300],
                    "geometryConfidence": geometry_confidence,
                    "geometrySource": str(
                        segment.get("geometrySource") or "provider"
                    ).strip()[:80],
                    "regionsKeyframes": region_keyframes,
                    "autoGeometryReady": bool(
                        geometry_confidence >= REMIX_SOURCE_GEOMETRY_MIN_CONFIDENCE
                        and len(region_keyframes) >= 2
                        and abs(float(region_keyframes[0]["t"]) - start)
                        <= REMIX_SOURCE_GEOMETRY_ANCHOR_TOLERANCE_SEC
                        and abs(float(region_keyframes[-1]["t"]) - (end - 0.001))
                        <= REMIX_SOURCE_GEOMETRY_ANCHOR_TOLERANCE_SEC
                        and all(
                            str(keyframe.get("contentBoundaryEvidence") or "").strip()
                            for keyframe in region_keyframes
                        )
                    ),
                }
            )
    merged_segments: list[list[float]] = []
    for start, end in sorted(raw_segments):
        # Even a short full-green gap is authoritative. A 50ms convenience
        # merge previously swallowed operator exclusions and made dirty pixels
        # eligible again on exact-source replay.
        if merged_segments and start <= merged_segments[-1][1] + 1e-6:
            merged_segments[-1][1] = max(merged_segments[-1][1], end)
        else:
            merged_segments.append([start, end])
    clean_sec = sum(end - start for start, end in merged_segments)
    required_sec = required_clean_broll_sec(content_duration_sec)
    provider_admissible = data.get("admissible") is True
    reasons = [
        {
            "type": str(reason.get("type") or "unsupported_source").strip()[:80],
            "start": reason.get("start"),
            "end": reason.get("end"),
            "description": str(reason.get("description") or "").strip()[:500],
            "layerEvidence": reason.get("layerEvidence")
            if isinstance(reason.get("layerEvidence"), dict)
            else None,
        }
        for reason in list(data.get("blockingReasons") or [])
        if isinstance(reason, dict)
    ]
    confidence_ok = confidence >= REMIX_SOURCE_ADMISSIBILITY_MIN_CONFIDENCE
    enough_clean_material = clean_sec + 1e-6 >= required_sec
    evidence_errors = [
        error
        for reason in reasons
        if (error := _semantic_layer_evidence_error(reason)) is not None
    ]
    # A timestamp span is not semantic admission evidence by itself.  Require
    # the provider (or an exact-source QA memory promotion) to state what the
    # depicted content is, which pixels are intrinsic to that content, and the
    # result of its recurring-watermark check for every admitted interval.
    # Otherwise a schema-minimal `{start, end}` response could silently become
    # durable extraction truth and skip the next provider review.
    for index, segment in enumerate(segment_evidence):
        for field in ("content", "intrinsicContent", "watermarkCheck"):
            if not str(segment.get(field) or "").strip():
                evidence_errors.append(
                    f"clean segment {index} is missing semantic evidence field {field}"
                )
    admissible = (
        provider_admissible
        and confidence_ok
        and enough_clean_material
        and not evidence_errors
    )
    if not confidence_ok:
        reasons.append(
            {
                "type": "uncertain_source",
                "start": None,
                "end": None,
                "description": (
                    "Source suitability confidence is below the fail-closed "
                    f"minimum ({confidence} < {REMIX_SOURCE_ADMISSIBILITY_MIN_CONFIDENCE})."
                ),
            }
        )
    if not enough_clean_material:
        reasons.append(
            {
                "type": "insufficient_clean_broll",
                "start": None,
                "end": None,
                "description": (
                    f"Only about {clean_sec:.3f}s can be cleanly isolated; "
                    f"the master requires at least {required_sec:.3f}s."
                ),
            }
        )
    return {
        "contractVersion": REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
        "admissible": admissible,
        "providerAdmissible": provider_admissible,
        "confidence": confidence,
        "cleanExtractableBrollSecEstimate": round(clean_sec, 3),
        "providerCleanExtractableBrollSecEstimate": data.get(
            "cleanExtractableBrollSecEstimate"
        ),
        "cleanSegments": [
            {"start": round(start, 3), "end": round(end, 3)}
            for start, end in merged_segments
        ],
        "segmentEvidence": segment_evidence,
        "autoGeometryReadySegments": sum(
            1 for item in segment_evidence if item.get("autoGeometryReady") is True
        ),
        "requiredCleanBrollSec": required_sec,
        "blockingReasons": reasons,
        "evidenceErrors": evidence_errors,
        "summary": str(data.get("summary") or "").strip()[:1000],
    }


def source_admissibility_report_is_valid(
    payload: Any,
    *,
    content_duration_sec: float,
) -> bool:
    """Require cached admission evidence to satisfy the full v1 contract.

    ``admissible=true`` alone is not enough: an old or hand-written cache row
    without exact clean intervals would otherwise disable the subtractive plan
    constraint while still skipping the paid review.
    """

    if not isinstance(payload, dict):
        return False
    if int(payload.get("contractVersion") or 0) != REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION:
        return False
    if payload.get("admissible") is not True:
        return False
    if payload.get("providerAdmissible") is not True:
        return False
    if not isinstance(payload.get("evidenceErrors"), list) or payload.get(
        "evidenceErrors"
    ):
        return False
    reasons = payload.get("blockingReasons")
    evidence = payload.get("segmentEvidence")
    summary = payload.get("summary")
    if (
        not isinstance(reasons, list)
        or any(not isinstance(item, dict) for item in reasons)
        or not isinstance(evidence, list)
        or not evidence
        or any(not isinstance(item, dict) for item in evidence)
        or not isinstance(summary, str)
        or not summary.strip()
    ):
        return False
    try:
        confidence = int(payload.get("confidence") or 0)
        required = float(payload.get("requiredCleanBrollSec") or 0.0)
        claimed_clean = float(payload.get("cleanExtractableBrollSecEstimate") or 0.0)
        provider_claimed_clean = float(
            payload.get("providerCleanExtractableBrollSecEstimate")
        )
        auto_geometry_count = int(payload.get("autoGeometryReadySegments"))
    except (TypeError, ValueError):
        return False
    if not all(
        math.isfinite(value)
        for value in (required, claimed_clean, provider_claimed_clean)
    ):
        return False
    expected_required = required_clean_broll_sec(content_duration_sec)
    if confidence < REMIX_SOURCE_ADMISSIBILITY_MIN_CONFIDENCE:
        return False
    if abs(required - expected_required) > 0.05:
        return False
    segments = payload.get("cleanSegments")
    if not isinstance(segments, list) or not segments:
        return False
    # Rebuild the decision from the rich per-segment evidence rather than from
    # the interval summary.  A hand-written cache containing only
    # ``admissible=true`` and broad clean spans must not stand in for the
    # provider's semantic/layer review.  Exact-source memory also supplies this
    # same complete evidence envelope after a fresh QA promotion.
    normalized = normalize_source_admissibility(
        {
            "admissible": payload.get("providerAdmissible"),
            "confidence": confidence,
            "cleanExtractableBrollSecEstimate": provider_claimed_clean,
            "cleanSegments": evidence,
            "blockingReasons": reasons,
            "summary": summary,
        },
        content_duration_sec=content_duration_sec,
    )
    actual_clean = float(normalized.get("cleanExtractableBrollSecEstimate") or 0.0)
    return (
        normalized.get("admissible") is True
        and normalized.get("providerAdmissible") is True
        and normalized.get("cleanSegments") == segments
        and normalized.get("segmentEvidence") == evidence
        and normalized.get("blockingReasons") == reasons
        and normalized.get("evidenceErrors") == []
        and int(normalized.get("autoGeometryReadySegments") or 0)
        == auto_geometry_count
        and str(normalized.get("summary") or "") == summary.strip()[:1000]
        and abs(actual_clean - claimed_clean) <= 0.05
        and abs(provider_claimed_clean - claimed_clean) <= 0.05
        and actual_clean + 1e-6 >= expected_required
    )


def source_admissibility_block_reason(payload: Any) -> str:
    data = payload if isinstance(payload, dict) else {}
    reasons = [
        str(reason.get("description") or reason.get("type") or "").strip()
        for reason in list(data.get("blockingReasons") or [])
        if isinstance(reason, dict)
    ]
    detail = next((reason for reason in reasons if reason), "Source geometry is not safely extractable.")
    return (
        "Source suitability preflight rejected this Remix before full extraction: "
        f"{detail} Choose a source with at least {float(data.get('requiredCleanBrollSec') or 0.0):.1f}s "
        "of cleanly isolatable B-roll. Text, people, or game-like imagery intrinsic to the B-roll "
        "are allowed; recurring template subtitles, template characters/gameplay, and source-creator "
        "self-promotion must be separable from it."
    )


__all__ = [
    "REMIX_ADMITTED_REGION_INSET_RATIO",
    "REMIX_SOURCE_GEOMETRY_MIN_CONFIDENCE",
    "REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION",
    "REMIX_SOURCE_ADMISSIBILITY_MIN_CONFIDENCE",
    "REMIX_SOURCE_RELEASE_COVERAGE_RATIO",
    "normalize_source_admissibility",
    "normalize_source_geometry_region",
    "required_clean_broll_sec",
    "source_admissibility_report_is_valid",
    "source_admissibility_block_reason",
]
