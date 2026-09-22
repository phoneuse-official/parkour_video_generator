"""Cost-aware AI policy for the Remix pipeline.

The renderer, compositor, subtitle burner, and deterministic safety gates are
all local.  AI is reserved for source geometry that cannot be reused safely.
Operators can temporarily restore the previous behavior with
``REMIX_AI_MODE=legacy``.
"""

from __future__ import annotations

import os


REMIX_AI_MODE_ADAPTIVE = "adaptive"
REMIX_AI_MODE_LEGACY = "legacy"


def _truthy(value: str) -> bool:
    return str(value or "").strip().casefold() in {"1", "true", "yes", "on"}


def remix_ai_mode() -> str:
    value = os.getenv("REMIX_AI_MODE", REMIX_AI_MODE_ADAPTIVE).strip().casefold()
    return value if value in {REMIX_AI_MODE_ADAPTIVE, REMIX_AI_MODE_LEGACY} else REMIX_AI_MODE_ADAPTIVE


def adaptive_geometry_extract_enabled() -> bool:
    return remix_ai_mode() == REMIX_AI_MODE_ADAPTIVE


def speaker_review_ai_enabled() -> bool:
    override = os.getenv("REMIX_SPEAKER_REVIEW_AI")
    if override is not None:
        return _truthy(override)
    return remix_ai_mode() == REMIX_AI_MODE_LEGACY


def publish_qa_ai_enabled() -> bool:
    override = os.getenv("REMIX_PUBLISH_QA_AI")
    if override is not None:
        return _truthy(override)
    return remix_ai_mode() == REMIX_AI_MODE_LEGACY


def policy_snapshot() -> dict[str, object]:
    return {
        "mode": remix_ai_mode(),
        "adaptiveGeometryExtract": adaptive_geometry_extract_enabled(),
        "speakerReviewAi": speaker_review_ai_enabled(),
        "publishQaAi": publish_qa_ai_enabled(),
    }


__all__ = [
    "REMIX_AI_MODE_ADAPTIVE",
    "REMIX_AI_MODE_LEGACY",
    "adaptive_geometry_extract_enabled",
    "policy_snapshot",
    "publish_qa_ai_enabled",
    "remix_ai_mode",
    "speaker_review_ai_enabled",
]
