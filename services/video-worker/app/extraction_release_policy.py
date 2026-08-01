from __future__ import annotations

from typing import Any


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
        "missing_material",
        "overtrimmed",
        "safe_fallback_overflow",
        "subtitle_leak",
    }
)


def normalize_extraction_issue_type(value: object) -> str:
    return str(value or "").strip().casefold().replace("-", "_").replace(" ", "_")


def issue_blocks_broll_release(issue: Any) -> bool:
    if not isinstance(issue, dict):
        return False
    issue_type = normalize_extraction_issue_type(issue.get("type"))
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
    if not issue_blocks_broll_release(issue) or issue_is_fatal_broll_failure(issue):
        return ""
    issue_type = normalize_extraction_issue_type(issue.get("type"))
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
    return [issue for issue in issues if issue_blocks_broll_release(issue)]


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
    "issue_survives_terminal_no_broll",
    "issue_blocks_broll_release",
    "normalize_extraction_issue_type",
]
