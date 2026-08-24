from __future__ import annotations

from typing import Any


REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION = 3
REMIX_SOURCE_ADMISSIBILITY_MIN_CONFIDENCE = 70
REMIX_ADMITTED_REGION_INSET_RATIO = 0.01
REMIX_SOURCE_RELEASE_COVERAGE_RATIO = 0.70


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
            start = max(0.0, min(duration, float(segment.get("start") or 0.0)))
            end = max(start, min(duration, float(segment.get("end") or start)))
        except (TypeError, ValueError):
            continue
        if end - start >= 0.25:
            raw_segments.append((start, end))
            excluded_layers = [
                str(item).strip()[:160]
                for item in list(segment.get("excludedTemplateLayers") or [])
                if str(item).strip()
            ]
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
                }
            )
    merged_segments: list[list[float]] = []
    for start, end in sorted(raw_segments):
        if merged_segments and start <= merged_segments[-1][1] + 0.05:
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
    try:
        confidence = int(payload.get("confidence") or 0)
        required = float(payload.get("requiredCleanBrollSec") or 0.0)
        claimed_clean = float(payload.get("cleanExtractableBrollSecEstimate") or 0.0)
    except (TypeError, ValueError):
        return False
    expected_required = required_clean_broll_sec(content_duration_sec)
    if confidence < REMIX_SOURCE_ADMISSIBILITY_MIN_CONFIDENCE:
        return False
    if abs(required - expected_required) > 0.05:
        return False
    segments = payload.get("cleanSegments")
    if not isinstance(segments, list) or not segments:
        return False
    normalized = normalize_source_admissibility(
        {
            "admissible": True,
            "confidence": confidence,
            "cleanSegments": segments,
        },
        content_duration_sec=content_duration_sec,
    )
    actual_clean = float(normalized.get("cleanExtractableBrollSecEstimate") or 0.0)
    return (
        normalized.get("admissible") is True
        and abs(actual_clean - claimed_clean) <= 0.05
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
    "REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION",
    "REMIX_SOURCE_ADMISSIBILITY_MIN_CONFIDENCE",
    "REMIX_SOURCE_RELEASE_COVERAGE_RATIO",
    "normalize_source_admissibility",
    "required_clean_broll_sec",
    "source_admissibility_report_is_valid",
    "source_admissibility_block_reason",
]
