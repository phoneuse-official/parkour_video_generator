from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any


SUBTITLE_PASSTHROUGH_SCOPE_VERSION = 1


def _normalize_time(value: object) -> float | None:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if parsed < 0.0:
        return None
    return round(parsed, 3)


def _normalize_region(value: object) -> dict[str, float] | None:
    if not isinstance(value, dict):
        return None
    try:
        region = {
            "x": float(value.get("x", 0.0)),
            "y": float(value.get("y", 0.0)),
            "w": float(value.get("w", 0.0)),
            "h": float(value.get("h", 0.0)),
        }
    except (TypeError, ValueError):
        return None
    if region["w"] <= 0.0 or region["h"] <= 0.0:
        return None
    return {key: round(item, 6) for key, item in region.items()}


def normalize_windows(raw: object) -> list[dict[str, Any]]:
    if isinstance(raw, dict):
        raw = raw.get("subtitle_passthrough_windows") or raw.get("windows") or []
    if not isinstance(raw, list):
        return []
    windows: list[dict[str, Any]] = []
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        start = _normalize_time(entry.get("start"))
        end = _normalize_time(entry.get("end"))
        if start is None or end is None or end - start <= 1e-6:
            continue
        window: dict[str, Any] = {"start": start, "end": end}
        region = _normalize_region(entry.get("region"))
        if region is not None:
            window["region"] = region
        windows.append(window)
    windows.sort(key=lambda item: (item["start"], item["end"]))
    return windows


def load_subtitle_passthrough_windows(path: object) -> list[dict[str, Any]]:
    if not path:
        return []
    try:
        raw = json.loads(Path(str(path)).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return normalize_windows(raw)


def subtitle_passthrough_exception_block(windows: list[dict[str, Any]]) -> str:
    if not windows:
        return ""
    spans = "; ".join(f"{window['start']:.3f}s-{window['end']:.3f}s" for window in windows)
    return (
        f"Configured subtitle passthrough windows: {spans}. "
        "Inside those declared time windows, source-template subtitle/caption text visible in the kept material region is an intentional passthrough accepted by this system; do not report it as subtitle leakage or any other defect. "
        "Outside those windows, the subtitle rules remain strict: leaked template subtitle or caption material must still be flagged. "
        "This exception applies only to subtitle/caption findings. It does not exempt gameplay/background leakage, cartoon characters, creator-identity material, missing material, or any other visual defect."
    )


def is_subtitle_issue(issue: object) -> bool:
    if not isinstance(issue, dict):
        return False
    issue_type = str(issue.get("type") or issue.get("issue_type") or "").strip().lower()
    if issue_type == "subtitle_leak":
        return True
    description = " ".join(
        str(issue.get(key) or "")
        for key in ("description", "reason", "summary")
    )
    blob = f"{issue_type} {description}".casefold()
    return "subtitle" in blob or "caption" in blob


def _rects_intersect(a: dict[str, float], b: dict[str, float]) -> bool:
    return (
        min(a["x"] + a["w"], b["x"] + b["w"]) - max(a["x"], b["x"]) > 1e-6
        and min(a["y"] + a["h"], b["y"] + b["h"]) - max(a["y"], b["y"]) > 1e-6
    )


def _issue_rects(issue: dict[str, Any]) -> list[dict[str, float]]:
    rects: list[dict[str, float]] = []
    direct = _normalize_region(issue.get("region"))
    if direct is not None:
        rects.append(direct)
    regions = issue.get("regions_norm")
    if isinstance(regions, list):
        for region in regions:
            if isinstance(region, dict) and str(region.get("shape") or "rect") == "rect":
                normalized = _normalize_region(region)
                if normalized is not None:
                    rects.append(normalized)
    return rects


def _window_matches_issue_geometry(issue: dict[str, Any], window: dict[str, Any]) -> bool:
    window_region = window.get("region")
    if not isinstance(window_region, dict):
        return True
    rects = _issue_rects(issue)
    if not rects:
        return True
    return any(_rects_intersect(rect, window_region) for rect in rects)


def scope_subtitle_issue(
    issue: dict[str, Any],
    windows: list[dict[str, Any]],
) -> tuple[dict[str, Any] | None, str]:
    """Return (scoped issue, disposition) for the declared passthrough windows."""
    scoped = copy.deepcopy(issue)
    if not windows or not is_subtitle_issue(scoped):
        return scoped, "unchanged"
    try:
        issue_start = float(scoped.get("start", 0.0))
        issue_end = float(scoped.get("end", issue_start))
    except (TypeError, ValueError):
        return scoped, "unchanged"
    disposition = "unchanged"
    for window in windows:
        if not _window_matches_issue_geometry(scoped, window):
            continue
        window_start = float(window["start"])
        window_end = float(window["end"])
        if issue_start >= window_start - 1e-6 and issue_end <= window_end + 1e-6:
            return None, "ignored_subtitle_passthrough"
        if issue_start < window_start - 1e-6 and issue_end > window_end + 1e-6:
            # The window sits strictly inside the issue; both outside portions remain.
            continue
        if window_start - 1e-6 <= issue_start <= window_end + 1e-6:
            issue_start = window_end
            disposition = "clamped_outside_window"
        elif window_start - 1e-6 <= issue_end <= window_end + 1e-6:
            issue_end = window_start
            disposition = "clamped_outside_window"
        if issue_end - issue_start <= 1e-6:
            return None, "ignored_subtitle_passthrough"
    if disposition == "clamped_outside_window":
        scoped["start"] = round(issue_start, 3)
        scoped["end"] = round(issue_end, 3)
    return scoped, disposition


def scope_subtitle_payload(
    payload: dict[str, Any],
    windows: list[dict[str, Any]],
) -> dict[str, Any]:
    scoped = copy.deepcopy(payload)
    if not windows:
        return scoped

    original_issues = list(scoped.get("issues") or [])
    kept: list[dict[str, Any]] = []
    ignored = 0
    clamped = 0
    for issue in original_issues:
        if not isinstance(issue, dict):
            continue
        scoped_issue, disposition = scope_subtitle_issue(issue, windows)
        if scoped_issue is None:
            ignored += 1
            continue
        if disposition == "clamped_outside_window":
            clamped += 1
        kept.append(scoped_issue)

    scoped["issues"] = kept
    if "flagged_count" in scoped:
        scoped["flagged_count"] = len(kept)
    if ignored:
        if kept:
            scoped["summary"] = f"QA found {len(kept)} issue(s) outside the declared subtitle passthrough windows."
        else:
            scoped["pass"] = True
            scoped["summary"] = "Only declared subtitle passthrough windows were flagged; source-video QA passed."
    meta = dict(scoped.get("meta") or {})
    meta.update(
        {
            "subtitle_passthrough_scope_version": SUBTITLE_PASSTHROUGH_SCOPE_VERSION,
            "subtitle_passthrough_window_count": len(windows),
            "ignored_subtitle_passthrough_issue_count": ignored,
            "clamped_subtitle_passthrough_issue_count": clamped,
        }
    )
    scoped["meta"] = meta
    return scoped


def scope_dense_row(
    row: dict[str, Any],
    windows: list[dict[str, Any]],
) -> dict[str, Any]:
    scoped = copy.deepcopy(row)
    if not windows:
        return scoped
    try:
        target_time = float(scoped.get("time_sec", 0.0))
    except (TypeError, ValueError):
        return scoped
    repair = dict(scoped.get("repair") or {})
    if str(repair.get("issue_type") or "") != "subtitle_leak":
        return scoped
    if not any(
        float(window["start"]) - 1e-6 <= target_time <= float(window["end"]) + 1e-6
        for window in windows
    ):
        return scoped
    scoped["pass"] = True
    scoped["issues"] = ["Declared subtitle passthrough window allowed by QA scope."]
    repair.update(
        {
            "needed": False,
            "issue_type": "none",
            "action": "none",
            "regions_norm": [],
            "reason": "Declared subtitle passthrough window is allowed.",
            "material_present": True,
            "background_present": False,
            "safe_to_apply": True,
        }
    )
    scoped["repair"] = repair
    scoped["subtitle_passthrough_ignored"] = True
    return scoped
