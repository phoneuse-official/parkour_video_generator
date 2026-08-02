from __future__ import annotations

import copy
from typing import Any

from .creator_contamination import (
    normalize_creator_visual_issue_type,
    text_has_creator_visual_identity_leak,
)


HARD_AD_QA_SCOPE_VERSION = 2


def is_expected_hard_ad_character_issue(issue: object) -> bool:
    """Whether QA is objecting to a character inside the appended ad.

    A first-party hard ad is an intentionally authored segment. Its Peter or
    Stewie artwork belongs to that segment like its brand strip and CTA;
    asking source extraction to crop it out corrupts the ad. The same finding
    before the hard-ad boundary remains a zero-tolerance template leak.
    """

    if not isinstance(issue, dict):
        return False
    issue_type = str(issue.get("type") or issue.get("issue_type") or "")
    normalized = issue_type.strip().casefold().replace("-", "_").replace(" ", "_")
    return normalized == "character_leak"


def normalize_hard_ad_start(value: object) -> float | None:
    try:
        start = float(value)
    except (TypeError, ValueError):
        return None
    if start < 0.0:
        return None
    return round(start, 3)


def hard_ad_creator_exception_block(hard_ad_start_sec: object) -> str:
    start = normalize_hard_ad_start(hard_ad_start_sec)
    if start is None:
        return ""
    return (
        f"Configured first-party hard-ad boundary: {start:.3f}s. "
        f"The interval from {start:.3f}s through the end is a hard ad intentionally appended by this system, not part of the source video. "
        "Inside that hard-ad interval, preserve the ad's own brand, handle, profile, Follow/Subscribe CTA, discount code, and promotional end card; do not classify those elements as source-creator identity leakage. "
        f"Before {start:.3f}s, the source-video creator identity rule remains strict: source Instagram/profile/handle/Follow/Subscribe/link-in-bio material must still be removed. "
        "The ad's own intentionally authored cartoon characters are also valid inside that hard-ad interval. "
        "Do not ask source extraction to crop or delete them. This exception does not exempt gameplay/background leakage, template subtitles, missing material, or any other visual defect."
    )


def is_creator_identity_issue(issue: object) -> bool:
    if not isinstance(issue, dict):
        return False
    issue_type = str(issue.get("type") or issue.get("issue_type") or "")
    if normalize_creator_visual_issue_type(issue_type):
        return True
    description = " ".join(
        str(issue.get(key) or "")
        for key in ("description", "reason", "summary")
    )
    return text_has_creator_visual_identity_leak(f"{issue_type} {description}")


def scope_creator_identity_issue(
    issue: dict[str, Any],
    hard_ad_start_sec: object,
) -> tuple[dict[str, Any] | None, str]:
    """Return (scoped issue, disposition) for the first-party hard-ad interval."""
    start = normalize_hard_ad_start(hard_ad_start_sec)
    scoped = copy.deepcopy(issue)
    eligible = is_creator_identity_issue(scoped) or is_expected_hard_ad_character_issue(scoped)
    if start is None or not eligible:
        return scoped, "unchanged"
    try:
        issue_start = float(scoped.get("start", 0.0))
        issue_end = float(scoped.get("end", issue_start))
    except (TypeError, ValueError):
        return scoped, "unchanged"
    if issue_start >= start - 1e-6:
        return None, "ignored_hard_ad"
    if issue_end > start:
        scoped["end"] = start
        if float(scoped["end"]) - issue_start <= 1e-6:
            return None, "ignored_hard_ad"
        return scoped, "clamped_to_source"
    return scoped, "unchanged"


def scope_creator_identity_payload(
    payload: dict[str, Any],
    hard_ad_start_sec: object,
) -> dict[str, Any]:
    start = normalize_hard_ad_start(hard_ad_start_sec)
    scoped = copy.deepcopy(payload)
    if start is None:
        return scoped

    original_issues = list(scoped.get("issues") or [])
    kept: list[dict[str, Any]] = []
    ignored = 0
    clamped = 0
    for issue in original_issues:
        if not isinstance(issue, dict):
            continue
        scoped_issue, disposition = scope_creator_identity_issue(issue, start)
        if scoped_issue is None:
            ignored += 1
            continue
        if disposition == "clamped_to_source":
            clamped += 1
        kept.append(scoped_issue)

    scoped["issues"] = kept
    if "flagged_count" in scoped:
        scoped["flagged_count"] = len(kept)
    if ignored:
        if kept:
            scoped["summary"] = f"QA found {len(kept)} issue(s) outside the configured first-party hard-ad interval."
        else:
            scoped["pass"] = True
            scoped["summary"] = "Only configured first-party hard-ad promotion was flagged; source-video QA passed."
    meta = dict(scoped.get("meta") or {})
    meta.update(
        {
            "hard_ad_qa_scope_version": HARD_AD_QA_SCOPE_VERSION,
            "hard_ad_start_sec": start,
            "ignored_hard_ad_creator_issue_count": ignored,
            "clamped_creator_issue_count": clamped,
        }
    )
    scoped["meta"] = meta
    return scoped


def scope_dense_audit_row(
    row: dict[str, Any],
    hard_ad_start_sec: object,
) -> dict[str, Any]:
    start = normalize_hard_ad_start(hard_ad_start_sec)
    scoped = copy.deepcopy(row)
    if start is None:
        return scoped
    try:
        target_time = float(scoped.get("time_sec", 0.0))
    except (TypeError, ValueError):
        return scoped
    repair = dict(scoped.get("repair") or {})
    probe = {
        "type": repair.get("issue_type"),
        "description": " ".join(
            [
                *(str(item) for item in scoped.get("issues") or []),
                str(repair.get("reason") or ""),
            ]
        ),
    }
    if target_time < start - 1e-6 or not (
        is_creator_identity_issue(probe) or is_expected_hard_ad_character_issue(probe)
    ):
        return scoped
    scoped["pass"] = True
    scoped["issues"] = ["Configured hard-ad content allowed by QA scope."]
    repair.update(
        {
            "needed": False,
            "issue_type": "none",
            "action": "none",
            "regions_norm": [],
            "reason": "Configured first-party hard-ad promotion is allowed.",
            "material_present": True,
            "background_present": False,
            "safe_to_apply": True,
        }
    )
    scoped["repair"] = repair
    scoped["hard_ad_creator_issue_ignored"] = True
    return scoped


def scope_dense_payload_to_source_timeline(
    payload: dict[str, Any],
    hard_ad_start_sec: object,
) -> dict[str, Any]:
    """Keep dense extraction findings on the source timeline only.

    The dense pass judges whether source B-roll was cut cleanly.  Once the
    system-authored hard ad begins, the full-video QA and the deterministic
    hard-ad manifest are the authorities. Feeding dense findings from that
    interval into the generic safe-fallback ladder can otherwise crop or omit
    the ad itself while trying to repair source footage.

    Crossing findings remain blocking on their source-side interval; findings
    wholly inside the hard ad are excluded from *dense* recovery only.
    """

    start = normalize_hard_ad_start(hard_ad_start_sec)
    scoped = copy.deepcopy(payload)
    if start is None:
        return scoped
    kept: list[dict[str, Any]] = []
    ignored = 0
    clamped = 0
    for raw_issue in list(scoped.get("issues") or []):
        if not isinstance(raw_issue, dict):
            continue
        issue = copy.deepcopy(raw_issue)
        try:
            issue_start = float(issue.get("start", 0.0))
            issue_end = float(issue.get("end", issue_start))
        except (TypeError, ValueError):
            kept.append(issue)
            continue
        if issue_start >= start - 1e-6:
            ignored += 1
            continue
        if issue_end > start:
            issue["end"] = start
            clamped += 1
        kept.append(issue)
    scoped["issues"] = kept
    if "flagged_count" in scoped:
        scoped["flagged_count"] = len(kept)
    meta = dict(scoped.get("meta") or {})
    meta.update(
        {
            "hard_ad_qa_scope_version": HARD_AD_QA_SCOPE_VERSION,
            "hard_ad_start_sec": start,
            "ignored_dense_hard_ad_issue_count": ignored,
            "clamped_dense_source_issue_count": clamped,
        }
    )
    scoped["meta"] = meta
    return scoped
