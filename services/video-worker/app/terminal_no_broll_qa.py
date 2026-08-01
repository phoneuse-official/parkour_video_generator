from __future__ import annotations

import copy
import math
from typing import Any

from .hard_ad_qa_scope import normalize_hard_ad_start


TERMINAL_NO_BROLL_QA_CONTRACT_VERSION = 1
TERMINAL_HARD_AD_CONTENT_ISSUE_TYPES = frozenset(
    {
        "background_leak",
        "subtitle_leak",
        "character_leak",
        "creator_identity_leak",
        "undertrimmed",
    }
)


def _issue_type(issue: dict[str, Any]) -> str:
    return (
        str(issue.get("type") or issue.get("issue_type") or "")
        .strip()
        .casefold()
        .replace("-", "_")
        .replace(" ", "_")
    )


def _finite_time(value: object, default: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return parsed if math.isfinite(parsed) else default


def terminal_no_broll_contract_block(
    duration_sec: float,
    hard_ad_start_sec: object,
) -> str:
    """The visual contract for the rendered terminal extraction layer."""

    boundary = normalize_hard_ad_start(hard_ad_start_sec)
    if boundary is None:
        expected = (
            "There is no configured hard ad. The processed output must be solid "
            "chroma green for the entire timeline."
        )
    else:
        expected = (
            f"From 0.000s up to {boundary:.3f}s, the processed output must be solid "
            "chroma green. From {boundary:.3f}s through the end, it must preserve "
            "the complete configured hard ad full-frame; compare that tail directly "
            "with the same interval in the original reference."
        )
    return (
        "TERMINAL NO-B-ROLL CONTRACT. This is intentionally NOT an extraction-"
        "fidelity review. The pipeline has deliberately removed every optional "
        "B-roll region after exhausting its bounded repair budget. "
        f"The timeline is about {duration_sec:.2f}s. {expected} "
        "Solid chroma green means the terminal extraction layer is empty and is a "
        "successful result; do not report missing_material merely because source "
        "panels or B-roll are absent there. Minor codec variation around green is "
        "acceptable, but any visible source panel, source subtitle, source person, "
        "creator identity, or other non-green residue outside the hard ad must fail. "
        "The configured hard ad is a first-party full-frame asset and may itself "
        "contain gameplay/Minecraft imagery, captions, cartoon characters, people, "
        "branding, handles, or calls to action; those are expected ad content and "
        "must not be reported as background/subtitle/character/creator leakage. "
        "The hard ad must fail if it is missing, greened out, cropped, partially "
        "covered, corrupted, or visibly differs from the original reference tail."
    )


def scope_terminal_no_broll_payload(
    payload: dict[str, Any],
    hard_ad_start_sec: object,
) -> dict[str, Any]:
    """Remove old extraction-taxonomy findings that describe official ad content.

    A terminal reviewer may still emit an old ``background_leak`` label for a
    Minecraft-looking frame inside the configured advertisement. That label is
    outside the terminal contract. Findings before the boundary remain strict;
    findings that cross it are clamped to the pre-ad interval. Missing/cropped/
    wrong hard-ad findings are deliberately not waived.
    """

    scoped = copy.deepcopy(payload)
    boundary = normalize_hard_ad_start(hard_ad_start_sec)
    original_issues = [
        issue for issue in list(scoped.get("issues") or []) if isinstance(issue, dict)
    ]
    kept: list[dict[str, Any]] = []
    ignored = 0
    clamped = 0
    if boundary is None:
        kept = [copy.deepcopy(issue) for issue in original_issues]
    else:
        for issue in original_issues:
            updated = copy.deepcopy(issue)
            if _issue_type(updated) not in TERMINAL_HARD_AD_CONTENT_ISSUE_TYPES:
                kept.append(updated)
                continue
            issue_start = _finite_time(updated.get("start"), 0.0)
            issue_end = _finite_time(updated.get("end"), issue_start)
            if issue_start >= boundary - 1e-6:
                ignored += 1
                continue
            if issue_end > boundary:
                updated["end"] = boundary
                if boundary - issue_start <= 1e-6:
                    ignored += 1
                    continue
                clamped += 1
            kept.append(updated)

    scoped["issues"] = kept
    if "flagged_count" in scoped:
        scoped["flagged_count"] = len(kept)
    if ignored and not kept:
        scoped["pass"] = True
        scoped["summary"] = (
            "Only expected content inside the configured full-frame hard ad was "
            "flagged; terminal no-B-roll QA passed."
        )
    elif ignored:
        scoped["summary"] = (
            f"Terminal no-B-roll QA retained {len(kept)} issue(s) outside the "
            "configured hard-ad content exception."
        )

    meta = dict(scoped.get("meta") or {})
    meta.update(
        {
            "terminal_no_broll_qa_contract_version": TERMINAL_NO_BROLL_QA_CONTRACT_VERSION,
            "terminal_no_broll_hard_ad_start_sec": boundary,
            "ignored_terminal_hard_ad_content_issue_count": ignored,
            "clamped_terminal_hard_ad_issue_count": clamped,
        }
    )
    scoped["meta"] = meta
    return scoped


def terminal_no_broll_cache_is_current(payload: dict[str, Any] | None) -> bool:
    data = payload if isinstance(payload, dict) else {}
    meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
    try:
        version = int(meta.get("terminal_no_broll_qa_contract_version") or 0)
    except (TypeError, ValueError):
        return False
    return version == TERMINAL_NO_BROLL_QA_CONTRACT_VERSION


__all__ = [
    "TERMINAL_NO_BROLL_QA_CONTRACT_VERSION",
    "scope_terminal_no_broll_payload",
    "terminal_no_broll_cache_is_current",
    "terminal_no_broll_contract_block",
]
