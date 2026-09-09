from __future__ import annotations

from typing import Any


MINOR_EDGE_LEAK_MAX_SEC = 0.3
MINOR_EDGE_LEAK_TOTAL_MAX_SEC = 1.0
BACKGROUND_ONLY_LEAK_MAX_AREA_RATIO = 0.10
_MINOR_EDGE_AGGREGATE_OVERFLOW = "_minor_edge_aggregate_overflow"


HARD_BROLL_ISSUE_TYPES = frozenset(
    {
        "background_leak",
        "character_leak",
        "creator_identity_leak",
        "missing_material",
        "safe_fallback_overflow",
        "subtitle_leak",
        "undertrimmed",
        "wrong_region",
    }
)

CONDITIONAL_HARD_BROLL_ISSUE_TYPES = frozenset({"overtrimmed"})
HARD_SEVERITIES = frozenset({"critical", "high", "medium"})
FATAL_BROLL_ISSUE_TYPES = frozenset(
    {
        "creator_identity_leak",
        "qa_timeout_risky_fallback",
        "wrong_region",
    }
)
SOURCE_CARD_FALLBACK_ISSUE_TYPES = frozenset(
    {
        "background_leak",
        "undertrimmed",
    }
)
OMIT_FALLBACK_ISSUE_TYPES = frozenset(
    {
        "character_leak",
        "overtrimmed",
        "safe_fallback_overflow",
        "subtitle_leak",
    }
)


def normalize_extraction_issue_type(value: object) -> str:
    return str(value or "").strip().casefold().replace("-", "_").replace(" ", "_")


def issue_is_minor_edge_background_leak(issue: Any) -> bool:
    """Return True for a brief crop-edge blemish that may ship as a warning.

    Dense review deliberately inspects a 160ms window around each sample. It
    used to promote every such edge correction to a hard failure, even when
    the reviewer said to merely tighten the rectangle. Production visual
    review showed those tiny slivers are not worth deleting otherwise useful
    B-roll. A reviewer asking for ``full_green`` is categorically different:
    it means the kept unit is background rather than content and always stays
    blocking, no matter how short the sampled window is.
    """

    if not isinstance(issue, dict):
        return False
    if normalize_extraction_issue_type(issue.get("type")) != "background_leak":
        return False
    if normalize_extraction_issue_type(issue.get("suggested_action")) != "adjust_regions":
        return False
    try:
        start = float(issue["start"])
        end = float(issue["end"])
    except (KeyError, TypeError, ValueError):
        return False
    duration = end - start
    return 0.0 < duration <= MINOR_EDGE_LEAK_MAX_SEC + 1e-9


def issue_is_tolerable_background_only_leak(issue: Any) -> bool:
    """Allow a small, explicitly measured strip of template background.

    This is deliberately evidence-based rather than inferred from prose. The
    reviewer must affirm that the retained pixels contain real material and no
    template character, subtitle, or creator identity. Older QA payloads lack
    these fields and therefore retain the conservative blocking behavior.
    """

    if not isinstance(issue, dict):
        return False
    if normalize_extraction_issue_type(issue.get("type")) != "background_leak":
        return False
    if normalize_extraction_issue_type(issue.get("suggested_action")) != "adjust_regions":
        return False
    if issue.get("material_present") is not True:
        return False
    if any(
        issue.get(key) is not False
        for key in (
            "template_character_present",
            "template_subtitle_present",
            "creator_identity_present",
        )
    ):
        return False
    try:
        leak_area_ratio = float(issue.get("leak_area_ratio"))
    except (TypeError, ValueError):
        return False
    return 0.0 < leak_area_ratio <= BACKGROUND_ONLY_LEAK_MAX_AREA_RATIO + 1e-9


def _minor_edge_leak_total_sec(issues: list[Any]) -> float:
    """Return union duration for individually waivable edge-leak windows.

    Dense QA windows may overlap, so summing each duration would double-count
    the same blemish.  Conversely, judging each 160ms window independently
    lets a long sequence of disjoint findings tile across most of a video while
    every individual row remains waivable.  Merge intervals first, then enforce
    the per-video budget on their union.
    """

    intervals: list[tuple[float, float]] = []
    for issue in issues:
        if not issue_is_minor_edge_background_leak(issue):
            continue
        try:
            start = float(issue["start"])
            end = float(issue["end"])
        except (KeyError, TypeError, ValueError):
            continue
        intervals.append((start, end))
    if not intervals:
        return 0.0

    intervals.sort()
    merged_start, merged_end = intervals[0]
    total = 0.0
    for start, end in intervals[1:]:
        if start <= merged_end + 1e-9:
            merged_end = max(merged_end, end)
            continue
        total += merged_end - merged_start
        merged_start, merged_end = start, end
    return total + merged_end - merged_start


def issue_blocks_broll_release(issue: Any) -> bool:
    if not isinstance(issue, dict):
        return False
    issue_type = normalize_extraction_issue_type(issue.get("type"))
    if issue_type == "background_leak" and bool(
        issue.get(_MINOR_EDGE_AGGREGATE_OVERFLOW)
    ):
        return True
    if issue_type == "background_leak" and issue_is_tolerable_background_only_leak(issue):
        return False
    if issue_type == "background_leak" and issue_is_minor_edge_background_leak(issue):
        return False
    if issue_type in FATAL_BROLL_ISSUE_TYPES:
        return True
    if issue_type in HARD_BROLL_ISSUE_TYPES:
        return True
    if issue_type not in CONDITIONAL_HARD_BROLL_ISSUE_TYPES:
        return False
    severity = str(issue.get("severity") or "medium").strip().casefold()
    return severity in HARD_SEVERITIES


def issue_is_fatal_broll_failure(issue: Any) -> bool:
    if not isinstance(issue, dict):
        return False
    return normalize_extraction_issue_type(issue.get("type")) in FATAL_BROLL_ISSUE_TYPES


# Terminal no-B-roll delivery waives residual findings on the theory that they
# describe material stripping already removed. That theory holds for leaks that
# live INSIDE an extracted region (background bleed, over/under-trim, missing
# material) and fails for these: a subtitle or a person still flagged after
# every region is gone is baked into the base video, so shipping would put the
# source's captions or a stranger's face in the delivered render.
TERMINAL_UNWAIVABLE_ISSUE_TYPES = frozenset(
    {
        "subtitle_leak",
        "character_leak",
    }
)


def issue_survives_terminal_no_broll(issue: Any) -> bool:
    """True when stripping every B-roll region cannot clear this finding."""
    if not isinstance(issue, dict):
        return False
    issue_type = normalize_extraction_issue_type(issue.get("type"))
    return (
        issue_type in FATAL_BROLL_ISSUE_TYPES
        or issue_type in TERMINAL_UNWAIVABLE_ISSUE_TYPES
    )


def broll_safe_fallback_strategy(issue: Any) -> str:
    if not isinstance(issue, dict) or issue_is_fatal_broll_failure(issue):
        return ""
    issue_type = normalize_extraction_issue_type(issue.get("type"))
    # Reviewers often return corrected crop geometry for a real source panel.
    # Applying that geometry is the only recovery that preserves the operator's
    # required output (source B-roll re-cut onto our Minecraft/character canvas).
    # The old policy used the current, already-leaking crop for background leaks;
    # when the re-review failed it omitted the whole interval and could collapse
    # a useful body timeline to zero B-roll.  Trust only explicit, bounded
    # keep/adjust suggestions with keyframes; malformed or geometry-free reports
    # retain their existing card/omit fail-safe below.
    if issue_type in {
        "background_leak",
        "missing_material",
        "overtrimmed",
        "undertrimmed",
    }:
        action = normalize_extraction_issue_type(issue.get("suggested_action"))
        keyframes = issue.get("suggested_regions_keyframes")
        # An explicit full_green/omit action means the source panel has
        # disappeared. Turning that interval into a source card preserves the
        # phantom keep the reviewer asked us to remove. Geometry-free leaks
        # without this exact action keep the conservative card fallback below.
        if issue_type == "background_leak" and action in {"full_green", "omit"}:
            return "omit"
        if action in {"keep_regions", "adjust_regions"} and isinstance(keyframes, list) and keyframes:
            return "restore_regions"
    if not issue_blocks_broll_release(issue):
        return ""
    if issue_type == "missing_material":
        return "omit"
    if issue_type in SOURCE_CARD_FALLBACK_ISSUE_TYPES:
        return "source_card"
    if issue_type in OMIT_FALLBACK_ISSUE_TYPES:
        return "omit"
    return ""


def blocking_broll_issues(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, dict):
        return []
    issues = payload.get("issues")
    if not isinstance(issues, list):
        return []
    minor_total_sec = _minor_edge_leak_total_sec(issues)
    minor_overflow = minor_total_sec > MINOR_EDGE_LEAK_TOTAL_MAX_SEC + 1e-9
    blockers: list[dict[str, Any]] = []
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        if issue_is_minor_edge_background_leak(issue) and minor_overflow:
            blockers.append(
                {
                    **issue,
                    _MINOR_EDGE_AGGREGATE_OVERFLOW: True,
                    "minor_edge_aggregate_total_sec": round(minor_total_sec, 6),
                    "minor_edge_aggregate_limit_sec": MINOR_EDGE_LEAK_TOTAL_MAX_SEC,
                }
            )
        elif issue_blocks_broll_release(issue):
            blockers.append(issue)
    return blockers


def broll_quality_block_reason(payload: Any) -> str:
    issues = blocking_broll_issues(payload)
    if not issues:
        return ""
    labels: list[str] = []
    for issue in issues:
        label = normalize_extraction_issue_type(issue.get("type")) or "unknown"
        if label not in labels:
            labels.append(label)
    return "B-roll extraction QA blocked release: " + ", ".join(labels) + "."


__all__ = [
    "HARD_BROLL_ISSUE_TYPES",
    "FATAL_BROLL_ISSUE_TYPES",
    "TERMINAL_UNWAIVABLE_ISSUE_TYPES",
    "broll_safe_fallback_strategy",
    "blocking_broll_issues",
    "broll_quality_block_reason",
    "issue_is_fatal_broll_failure",
    "issue_is_minor_edge_background_leak",
    "issue_is_tolerable_background_only_leak",
    "issue_survives_terminal_no_broll",
    "issue_blocks_broll_release",
    "normalize_extraction_issue_type",
]
