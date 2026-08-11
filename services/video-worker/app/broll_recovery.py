from __future__ import annotations

import copy
import math
import os
from typing import Any

from .creator_contamination import (
    normalize_creator_visual_issue_type,
    text_has_creator_visual_identity_leak,
)
from .extraction_release_policy import (
    broll_safe_fallback_strategy,
    blocking_broll_issues,
    issue_is_fatal_broll_failure,
    issue_survives_terminal_no_broll,
    normalize_extraction_issue_type,
)


SAFE_FALLBACK_VERSION = 2
SAFE_FALLBACK_PAD_SEC = 0.08
OMIT_REVIEW_TOLERANCE_SEC = 0.12
MAX_BACKGROUND_CROP_CONTRACTION_FRACTION = 0.15
MAX_HARD_AD_FRAME_BOUNDARY_GAP_SEC = 0.05
# A strict dense audit emits at most 96 sample findings. Applying each exact
# interval is cheap and, critically, avoids the old overflow behavior that
# collapsed sparse findings into one huge min..max omission window.
MAX_SAFE_FALLBACK_SPANS = 96
SOURCE_CARD_PRESENTATION = "source_card"
RESTORE_REGIONS_PRESENTATION = "restore_regions"
TERMINAL_STRIP_FALLBACK = "terminal_omit"
FULL_FRAME_REGION = {
    "shape": "rect",
    "x": 0.0,
    "y": 0.0,
    "w": 1.0,
    "h": 1.0,
}


def _finite_float(value: object, default: float = 0.0) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return parsed if math.isfinite(parsed) else default


def issue_key(issue: dict[str, Any]) -> str:
    issue_type = normalize_extraction_issue_type(issue.get("type")) or "unknown"
    start = round(_finite_float(issue.get("start")), 3)
    end = round(_finite_float(issue.get("end"), start), 3)
    return f"{issue_type}:{start:.3f}:{end:.3f}"


def candidate_quality_score(
    qa_payload: dict[str, object],
    dense_payload: dict[str, object] | None = None,
    *,
    repair_round: int = 0,
) -> float:
    qa_blockers = blocking_broll_issues(qa_payload)
    dense_blockers = blocking_broll_issues(dense_payload or {})
    fatal_count = sum(issue_is_fatal_broll_failure(issue) for issue in qa_blockers)
    fatal_count += sum(issue_is_fatal_broll_failure(issue) for issue in dense_blockers)
    score = 2000.0 if bool(qa_payload.get("pass")) else 0.0
    score -= fatal_count * 10000.0
    score -= len(qa_blockers) * 500.0
    score -= len(dense_blockers) * 300.0
    score -= _finite_float((dense_payload or {}).get("flagged_count")) * 25.0
    meta = qa_payload.get("meta") if isinstance(qa_payload.get("meta"), dict) else {}
    if qa_payload.get("fallback") or meta.get("timeout_fallback"):
        score -= 150.0
    score += max(0.0, min(100.0, _finite_float(qa_payload.get("overall_score"))))
    score += max(0, min(2, int(repair_round))) * 0.01
    return round(score, 3)


def choose_best_extraction_candidate(
    candidates: list[dict[str, object]],
) -> dict[str, object]:
    if not candidates:
        raise ValueError("At least one extraction candidate is required.")
    scored: list[dict[str, object]] = []
    for candidate in candidates:
        qa_payload = dict(candidate.get("qa_payload") or {})
        dense_payload = dict(candidate.get("dense_payload") or {})
        quality_score = candidate_quality_score(
            qa_payload,
            dense_payload,
            repair_round=int(candidate.get("repair_round") or 0),
        )
        if bool(candidate.get("fatal_signal")):
            quality_score -= 10000.0
        scored.append(
            {
                **candidate,
                "quality_score": round(quality_score, 3),
            }
        )
    return max(
        scored,
        key=lambda candidate: (
            float(candidate["quality_score"]),
            int(candidate.get("repair_round") or 0),
        ),
    )


def _append_note(payload: dict[str, object], note: str) -> None:
    existing = str(payload.get("notes") or payload.get("reason") or "").strip()
    payload["notes"] = f"{existing} | {note}".strip(" |")


def _merge_intervals(
    intervals: list[tuple[float, float]],
) -> list[tuple[float, float]]:
    merged: list[tuple[float, float]] = []
    for start, end in sorted(intervals):
        start = max(0.0, _finite_float(start))
        end = max(start, _finite_float(end, start))
        if end - start <= 1e-6:
            continue
        if merged and start <= merged[-1][1] + 1e-6:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def _is_omit_fallback(value: object) -> bool:
    """Whether a row/event marker records a deliberate B-roll omission."""

    return str(value or "").strip().casefold() in {"omit", TERMINAL_STRIP_FALLBACK}


def deliberate_omit_intervals(
    plan_payload: dict[str, object] | None,
    events: list[dict[str, object]] | None = None,
) -> list[tuple[float, float]]:
    """Return the rendered spans where missing B-roll is an explicit decision."""

    intervals: list[tuple[float, float]] = []
    plan = plan_payload if isinstance(plan_payload, dict) else {}
    frames = sorted(
        (
            frame
            for frame in list(plan.get("frames") or [])
            if isinstance(frame, dict)
        ),
        key=lambda frame: _finite_float(frame.get("time_sec")),
    )
    if frames:
        for index, frame in enumerate(frames):
            if not _is_omit_fallback(frame.get("safe_fallback")):
                continue
            start = _finite_float(frame.get("time_sec"))
            if index + 1 < len(frames):
                end = _finite_float(frames[index + 1].get("time_sec"), start)
                intervals.append((start, end))
    else:
        segments = [
            segment
            for segment in list(plan.get("segments") or [])
            if isinstance(segment, dict)
        ]
        for segment in segments:
            if not _is_omit_fallback(segment.get("safe_fallback")):
                continue
            start = _finite_float(segment.get("start"))
            intervals.append((start, _finite_float(segment.get("end"), start)))

    # Older safe-fallback plans may not carry row-level provenance. Preserve a
    # bounded compatibility path from the durable events rather than treating
    # every post-render missing-material report as intentional.
    if not intervals:
        for event in events or []:
            if not _is_omit_fallback(event.get("strategy")):
                continue
            start = max(
                0.0,
                _finite_float(event.get("start")) - SAFE_FALLBACK_PAD_SEC,
            )
            end = (
                _finite_float(event.get("end"), start)
                + SAFE_FALLBACK_PAD_SEC
            )
            intervals.append((start, end))
    return _merge_intervals(intervals)


def _issue_interval(issue: dict[str, object]) -> tuple[float, float]:
    start = max(
        0.0,
        _finite_float(
            issue.get("start", issue.get("startSec", issue.get("time_sec", 0.0)))
        ),
    )
    end = max(
        start,
        _finite_float(issue.get("end", issue.get("endSec", start)), start),
    )
    return start, end


def _interval_is_deliberately_omitted(
    issue: dict[str, object],
    omit_intervals: list[tuple[float, float]],
) -> bool:
    start, end = _issue_interval(issue)
    if end - start <= 1e-6:
        return any(
            left - OMIT_REVIEW_TOLERANCE_SEC
            <= start
            <= right + OMIT_REVIEW_TOLERANCE_SEC
            for left, right in omit_intervals
        )
    cursor = start
    for left, right in omit_intervals:
        if right + OMIT_REVIEW_TOLERANCE_SEC < cursor:
            continue
        if left - OMIT_REVIEW_TOLERANCE_SEC > cursor:
            return False
        cursor = max(cursor, right + OMIT_REVIEW_TOLERANCE_SEC)
        if cursor >= end:
            return True
    return False


def _plan_units(
    plan_payload: dict[str, object] | None,
) -> tuple[str, list[dict[str, object]]]:
    """Return the plan's unit kind and its rows in render order."""

    plan = plan_payload if isinstance(plan_payload, dict) else {}
    frames = sorted(
        (
            unit
            for unit in list(plan.get("frames") or [])
            if isinstance(unit, dict)
        ),
        key=lambda unit: _finite_float(unit.get("time_sec")),
    )
    if frames:
        return "frames", frames
    return "segments", [
        unit
        for unit in list(plan.get("segments") or [])
        if isinstance(unit, dict)
    ]


def _plan_duration_sec(plan_payload: dict[str, object] | None) -> float | None:
    """The plan's declared timeline length, when it carries one."""

    plan = plan_payload if isinstance(plan_payload, dict) else {}
    for key in ("duration_sec", "durationSec", "duration"):
        if key not in plan:
            continue
        value = _finite_float(plan.get(key), -1.0)
        if value > 0.0:
            return value
    return None


def _ordered_frame_rows(units: list[dict[str, object]]) -> list[dict[str, object]]:
    return sorted(
        (unit for unit in units if isinstance(unit, dict)),
        key=lambda unit: _finite_float(unit.get("time_sec")),
    )


def _render_visible_units(
    kind: str,
    units: list[dict[str, object]],
    *,
    duration_sec: float | None = None,
) -> list[dict[str, object]]:
    """Rows that actually paint an interval in the rendered output.

    The FINAL frame row is render-visible, not a boundary marker.
    ``video_case_loop.resolve_action_at`` returns the last row's action and
    regions for every frame at ``t >= rows[-1].time_sec`` (and for the whole
    video when there is only one row), and ``apply_plan`` walks every frame of
    the source through it. Treating that row as invisible — as this function
    did until 2026-08-01 — makes a plan whose surviving keeps live in the last
    row report "zero B-roll", which promoted an unstripped render under a
    no-B-roll claim.

    Only a row that is genuinely followed by another row at the same timestamp
    (or that starts at or past the declared duration) paints nothing.
    """

    if kind == "frames":
        ordered = _ordered_frame_rows(units)
        visible: list[dict[str, object]] = []
        for index, unit in enumerate(ordered):
            start = _finite_float(unit.get("time_sec"))
            if index + 1 < len(ordered):
                end = _finite_float(ordered[index + 1].get("time_sec"), start)
            elif duration_sec is not None:
                end = duration_sec
            else:
                # No declared duration: the last row still paints to the end of
                # the video, so assume it is visible rather than silently
                # claiming the plan retains nothing.
                end = start + 1.0
            if end - start > 1e-6:
                visible.append(unit)
        return visible
    return [
        unit
        for unit in units
        if _finite_float(unit.get("end")) - _finite_float(unit.get("start")) > 1e-6
    ]


def _unit_retains_broll(unit: dict[str, object]) -> bool:
    if "keep" not in str(unit.get("action") or "").strip().casefold():
        return False
    return bool(
        unit.get("bbox_norm")
        or unit.get("regions_norm")
        or unit.get("regions_keyframes")
    )


def _regions_cover_full_frame(regions: object) -> bool:
    """Whether one region provably preserves the whole pre-appended ad.

    The hard ad is a complete video frame, not an extracted crop. Requiring a
    full-frame rectangle makes the retention claim fail closed: a handful of
    old keep regions in the ad window is not the same thing as keeping the ad.
    """

    for region in regions if isinstance(regions, list) else []:
        if not isinstance(region, dict):
            continue
        if str(region.get("shape") or "rect").strip().casefold() != "rect":
            continue
        x = _finite_float(region.get("x"), 1.0)
        y = _finite_float(region.get("y"), 1.0)
        right = x + _finite_float(region.get("w"), 0.0)
        bottom = y + _finite_float(region.get("h"), 0.0)
        if x <= 1e-3 and y <= 1e-3 and right >= 1.0 - 1e-3 and bottom >= 1.0 - 1e-3:
            return True
    return False


def _unit_retains_full_frame(unit: dict[str, object]) -> bool:
    if "keep" not in str(unit.get("action") or "").strip().casefold():
        return False
    keyframes = unit.get("regions_keyframes")
    if isinstance(keyframes, list) and keyframes:
        return all(
            isinstance(keyframe, dict)
            and _regions_cover_full_frame(keyframe.get("regions_norm"))
            for keyframe in keyframes
        )
    return _regions_cover_full_frame(
        unit.get("regions_norm")
        or ([unit["bbox_norm"]] if isinstance(unit.get("bbox_norm"), dict) else [])
    )


def _normalized_protected_start(protected_start_sec: object) -> float | None:
    """The hard-ad boundary, or ``None`` when there is nothing to protect."""

    if protected_start_sec is None:
        return None
    value = _finite_float(protected_start_sec, -1.0)
    return value if value > 0.0 else None


def _unit_is_protected(
    kind: str,
    unit: dict[str, object],
    protected_start_sec: float | None,
) -> bool:
    """Whether this unit renders inside the protected (hard-ad) tail."""

    if protected_start_sec is None:
        return False
    key = "time_sec" if kind == "frames" else "start"
    return _finite_float(unit.get(key)) >= protected_start_sec - 1e-6


def safe_fallback_plan_has_broll(
    plan_payload: dict[str, object] | None,
    *,
    protected_start_sec: float | None = None,
) -> bool:
    """Whether the plan still paints extraction B-roll.

    ``protected_start_sec`` marks the pre-appended hard ad's window. B-roll
    there is our own ad asset, not extracted material, so it is excluded from
    the question this predicate answers.
    """

    kind, units = _plan_units(plan_payload)
    protected = _normalized_protected_start(protected_start_sec)
    duration = _plan_duration_sec(plan_payload)
    return any(
        _unit_retains_broll(unit)
        for unit in _render_visible_units(kind, units, duration_sec=duration)
        if not _unit_is_protected(kind, unit, protected)
    )


def retained_broll_duration_sec(
    plan_payload: dict[str, object] | None,
    *,
    protected_start_sec: float | None = None,
) -> float:
    """Measure unique visible B-roll seconds before a protected hard-ad tail.

    A boolean keep is too weak for a publish gate: one retained frame used to
    let an otherwise empty master fan out 65 copies. This uses the same render-
    visibility semantics as ``safe_fallback_plan_has_broll`` and unions the
    retained intervals so overlapping plan rows cannot inflate the proof.
    """

    kind, units = _plan_units(plan_payload)
    duration = _plan_duration_sec(plan_payload)
    protected = _normalized_protected_start(protected_start_sec)
    intervals: list[tuple[float, float]] = []
    if kind == "frames":
        ordered = _ordered_frame_rows(units)
        for index, unit in enumerate(ordered):
            if not _unit_retains_broll(unit):
                continue
            start = _finite_float(unit.get("time_sec"))
            end = (
                _finite_float(ordered[index + 1].get("time_sec"), start)
                if index + 1 < len(ordered)
                else (duration if duration is not None else start + 1.0)
            )
            if protected is not None:
                end = min(end, protected)
            if end - start > 1e-6 and (protected is None or start < protected):
                intervals.append((max(0.0, start), end))
    else:
        for unit in units:
            if not _unit_retains_broll(unit):
                continue
            start = max(0.0, _finite_float(unit.get("start")))
            end = _finite_float(unit.get("end"), start)
            if protected is not None:
                end = min(end, protected)
            if end - start > 1e-6 and (protected is None or start < protected):
                intervals.append((start, end))
    if not intervals:
        return 0.0
    merged: list[list[float]] = []
    for start, end in sorted(intervals):
        if not merged or start > merged[-1][1] + 1e-6:
            merged.append([start, end])
        else:
            merged[-1][1] = max(merged[-1][1], end)
    return round(sum(end - start for start, end in merged), 3)


def plan_retains_hard_ad(
    plan_payload: dict[str, object] | None,
    *,
    protected_start_sec: float | None = None,
    extracted_broll_only: bool = False,
) -> bool:
    """Whether the pre-appended hard ad is still painted on this timeline.

    ``protected_start_sec`` is non-``None`` only when the ad was concatenated
    into the source (``_hard_ad_start_for_visual_qa`` returns a boundary solely
    for a genuinely pre-appended ad), so it reaches the deliverable only as keep
    regions in ``[protected_start_sec, end]``. If nothing there paints, the
    render carries the ad's audio over gameplay with no ad on screen.

    ``extracted_broll_only`` is reserved for the current InterviewCoder CTA
    contract: the raw ad contributes its audio and three clean product crops,
    while the normal parkour/character layout remains underneath.  Those
    crops must paint continuously through the tail, but are deliberately not
    full-frame.  Legacy and terminal-delivery callers retain the stricter
    full-frame requirement.

    A terminal no-B-roll delivery is defined as "the main video, hard ad
    intact". Preserving the ad window through the strip is not enough when an
    earlier rung already greened it out: 2026-08-01 job_da2f1a38 reached v6 with
    all 112 units ``full_green`` — its own reviewer wrote that the plan had
    removed "the hard ad starting at 43.6s" — and would otherwise have been
    promoted as a no-B-roll delivery with zero units to strip.
    """

    protected = _normalized_protected_start(protected_start_sec)
    if protected is None:
        # No pre-appended ad on this timeline; nothing to keep.
        return True
    kind, units = _plan_units(plan_payload)
    duration = _plan_duration_sec(plan_payload)
    if kind == "frames":
        ordered = _ordered_frame_rows(units)
        active_index: int | None = None
        for index, unit in enumerate(ordered):
            if _finite_float(unit.get("time_sec")) >= protected - 1e-6:
                active_index = index
                break
        if active_index is None:
            return False

        # A concatenation boundary need not land exactly on the source frame
        # grid.  The renderer evaluates actions only at real frame timestamps,
        # so begin at the first frame at/after the boundary.  Admit at most one
        # locally proven frame cadence (and never more than 50 ms); otherwise a
        # sparse/missing start row could silently erase the opening of the CTA.
        first_time = _finite_float(ordered[active_index].get("time_sec"))
        boundary_gap = max(0.0, first_time - protected)
        if boundary_gap > 1e-6:
            local_deltas: list[float] = []
            left = max(0, active_index - 2)
            right = min(len(ordered) - 1, active_index + 2)
            for cursor in range(left, right):
                delta = (
                    _finite_float(ordered[cursor + 1].get("time_sec"))
                    - _finite_float(ordered[cursor].get("time_sec"))
                )
                if delta > 1e-6:
                    local_deltas.append(delta)
            if not local_deltas:
                return False
            allowed_gap = min(
                MAX_HARD_AD_FRAME_BOUNDARY_GAP_SEC,
                max(local_deltas) * 1.1 + 1e-6,
            )
            if boundary_gap > allowed_gap:
                return False
        visible = _render_visible_units(
            kind,
            ordered[active_index:],
            duration_sec=duration,
        )
        retains_required_visual = (
            _unit_retains_broll if extracted_broll_only else _unit_retains_full_frame
        )
        return bool(visible) and all(
            retains_required_visual(unit)
            for unit in visible
        )

    timeline_end = duration or max(
        (_finite_float(unit.get("end")) for unit in units),
        default=protected,
    )
    if timeline_end <= protected + 1e-6:
        return False
    cursor = protected
    for unit in sorted(units, key=lambda item: _finite_float(item.get("start"))):
        start = _finite_float(unit.get("start"))
        end = _finite_float(unit.get("end"), start)
        if end <= protected + 1e-6:
            continue
        retains_required_visual = (
            _unit_retains_broll(unit)
            if extracted_broll_only
            else _unit_retains_full_frame(unit)
        )
        if start > cursor + 1e-3 or not retains_required_visual:
            return False
        cursor = max(cursor, end)
        if cursor >= timeline_end - 1e-3:
            return True
    return False


def preserve_hard_ad_full_frame(
    plan_payload: dict[str, object],
    *,
    protected_start_sec: float | None,
) -> tuple[dict[str, object], int]:
    """Make the already re-authored hard-ad tail a complete frame.

    InterviewCoder's raw ad is transformed upstream into an official-UI
    sequence with the correct Peter asset. Source extraction must therefore
    stop at the boundary and preserve that *remixed* video as one complete
    frame, rather than independently re-cropping its logo/UI/character and
    risking an audio-only or partially missing ad.
    """

    protected = _normalized_protected_start(protected_start_sec)
    if protected is None:
        return copy.deepcopy(plan_payload), 0
    recovered = copy.deepcopy(plan_payload)
    kind, units = _plan_units(recovered)
    if not units:
        return recovered, 0
    # A pre-boundary segment can end inside the ad. Leaving that straddler in
    # the plan creates a full_green boundary row *after* the canonical keep
    # marker when run_apply_full_video_plan expands segments to frames. In the
    # 2026-08-02 canary, 70.15-70.40 full_green overrode the 70.386 marker and
    # hid almost the complete 9.1s CTA. Split first so every protected-side
    # piece is removed by the canonical rewrite.
    units = _split_units_at_boundary(kind, units, protected)
    canonical, changed = _canonical_hard_ad_units(
        kind,
        units,
        protected_start_sec=protected,
        duration_sec=_plan_duration_sec(recovered),
    )
    recovered[kind] = canonical
    recovered["hard_ad_full_frame_preserved"] = {
        "version": 1,
        "start_sec": round(protected, 3),
        "rewritten_units": changed,
    }
    return recovered, changed


def _canonical_hard_ad_units(
    kind: str,
    units: list[dict[str, object]],
    *,
    protected_start_sec: float,
    duration_sec: float | None,
) -> tuple[list[dict[str, object]], int]:
    """Replace the protected tail with one provably complete hard-ad keep."""

    boundary = protected_start_sec
    rewritten = sum(
        1 for unit in units if _unit_is_protected(kind, unit, boundary)
    )
    before = [
        unit for unit in units if not _unit_is_protected(kind, unit, boundary)
    ]
    if kind == "frames":
        marker: dict[str, object] = {
            "time_sec": round(boundary, 3),
            "action": "keep_regions",
            "regions_norm": [copy.deepcopy(FULL_FRAME_REGION)],
            "bbox_norm": copy.deepcopy(FULL_FRAME_REGION),
            "confidence": 1.0,
        }
        _append_note(marker, "terminal no-broll delivery: full hard-ad frame restored")
        return _ordered_frame_rows([*before, marker]), max(1, rewritten)

    timeline_end = duration_sec or max(
        (_finite_float(unit.get("end")) for unit in units),
        default=boundary,
    )
    if timeline_end <= boundary + 1e-6:
        return before, rewritten
    protected_segment: dict[str, object] = {
        "start": round(boundary, 3),
        "end": round(timeline_end, 3),
        "action": "keep_regions",
        "confidence": 1.0,
        "regions_norm": [copy.deepcopy(FULL_FRAME_REGION)],
        "bbox_norm": copy.deepcopy(FULL_FRAME_REGION),
        "regions_keyframes": [
            {"t": round(boundary, 3), "regions_norm": [copy.deepcopy(FULL_FRAME_REGION)]},
            {"t": round(timeline_end, 3), "regions_norm": [copy.deepcopy(FULL_FRAME_REGION)]},
        ],
        "reason": "terminal no-broll delivery: full hard-ad frame restored",
    }
    return [*before, protected_segment], max(1, rewritten)


def _split_units_at_boundary(
    kind: str,
    units: list[dict[str, object]],
    boundary: float,
) -> list[dict[str, object]]:
    """Cut the plan at ``boundary`` so no unit straddles the protected window.

    Without this a single row/segment can start before the hard ad and paint
    across into it; stripping that unit would green out the front of the ad.
    """

    if kind == "frames":
        ordered = _ordered_frame_rows(units)
        if any(
            abs(_finite_float(row.get("time_sec")) - boundary) <= 1e-3
            for row in ordered
        ):
            return ordered
        active: dict[str, object] | None = None
        for row in ordered:
            if _finite_float(row.get("time_sec")) <= boundary + 1e-6:
                active = row
            else:
                break
        if active is None:
            return ordered
        marker = copy.deepcopy(active)
        marker["time_sec"] = round(boundary, 3)
        _append_note(marker, "terminal no-broll delivery: hard-ad window preserved")
        return _ordered_frame_rows([*ordered, marker])

    rebuilt: list[dict[str, object]] = []
    for segment in units:
        start = _finite_float(segment.get("start"))
        end = _finite_float(segment.get("end"), start)
        straddles = start < boundary - 1e-6 and end > boundary + 1e-6
        if not straddles:
            rebuilt.append(segment)
            continue
        before = _slice_segment(segment, start, boundary)
        after = _slice_segment(segment, boundary, end)
        rebuilt.extend(part for part in (before, after) if part is not None)
    return rebuilt


def build_no_broll_plan(
    plan_payload: dict[str, object] | None,
    *,
    protected_start_sec: float | None = None,
) -> tuple[dict[str, object], int]:
    """Strip every B-roll keep from a plan so only the main video ships.

    This is the last rung of the escape ladder. Repair-first has run out of
    moves and non-fatal blockers survive, so the delivery claim degrades from
    "clean B-roll" to "no B-roll at all" — a different, honest claim, not a
    forced delivery of dirty extraction. Subtitles and characters are composed
    downstream and are untouched by this rewrite.

    The hard ad is NOT downstream for a growth remix. ``hard_ads``
    ``should_preappend_hard_ad_to_source`` concatenates it into the source
    before planning, so it occupies ``[duration - adDuration, duration]`` of
    this very timeline and reaches the deliverable only as keep regions here —
    ``pipeline._append_hard_ad_if_configured`` returns the composed video
    unchanged in that case and never re-adds it. Stripping that window would
    play the ad's audio over parkour gameplay with no ad on screen. Callers
    pass the boundary as ``protected_start_sec`` (the same value the pipeline
    hands the QA reviewers as ``--hard-ad-start-sec``). The tail is rebuilt as
    one continuous full-frame keep, because partial historical keep regions do
    not prove that the complete ad remains visible.

    Returns the rewritten plan and the number of render-visible units that had
    carried strippable B-roll. A count of zero means the plan already shipped
    none, so the caller can promote the existing render instead of paying for
    another one.
    """

    plan = copy.deepcopy(plan_payload) if isinstance(plan_payload, dict) else {}
    kind, units = _plan_units(plan)
    protected = _normalized_protected_start(protected_start_sec)
    duration = _plan_duration_sec(plan)
    protected_rewritten_units = 0
    if protected is not None:
        units = _split_units_at_boundary(kind, units, protected)
        units, protected_rewritten_units = _canonical_hard_ad_units(
            kind,
            units,
            protected_start_sec=protected,
            duration_sec=duration,
        )
    visible = {
        id(unit) for unit in _render_visible_units(kind, units, duration_sec=duration)
    }

    stripped = 0
    protected_units = 0
    events: list[dict[str, object]] = []
    for index, unit in enumerate(units):
        if _unit_is_protected(kind, unit, protected):
            # The pre-appended hard ad. Our own asset, not extracted material:
            # it is the one thing on this timeline that must survive the strip.
            protected_units += 1
            continue
        retained = _unit_retains_broll(unit)
        if retained and id(unit) in visible:
            stripped += 1
            events.append(
                {
                    "id": f"terminal-no-broll-{index + 1}",
                    "strategy": TERMINAL_STRIP_FALLBACK,
                    "start": round(
                        _finite_float(
                            unit.get("time_sec", unit.get("start", 0.0))
                        ),
                        3,
                    ),
                    "end": round(
                        _finite_float(
                            unit.get("end", unit.get("time_sec", 0.0))
                        ),
                        3,
                    ),
                    "changed_units": 1,
                }
            )
        # Strip unconditionally outside the protected window, including any
        # zero-length row, so the written plan cannot re-introduce B-roll
        # through a row the visibility predicate ignores.
        unit["action"] = "full_green"
        unit["regions_norm"] = []
        unit["bbox_norm"] = None
        if "regions_keyframes" in unit:
            unit["regions_keyframes"] = []
        unit["safe_fallback"] = TERMINAL_STRIP_FALLBACK
        if retained:
            _append_note(unit, "terminal no-broll delivery: B-roll stripped")

    plan[kind] = units
    existing = (
        dict(plan.get("safe_fallback") or {})
        if isinstance(plan.get("safe_fallback"), dict)
        else {}
    )
    plan["safe_fallback"] = {
        **existing,
        "version": SAFE_FALLBACK_VERSION,
        "bounded": True,
        "terminal_strip_all": True,
        "terminal_stripped_units": stripped,
        "terminal_protected_units": protected_units,
        "terminal_protected_rewritten_units": protected_rewritten_units,
        "terminal_protected_start_sec": (
            round(protected, 3) if protected is not None else None
        ),
        "events": events,
    }
    return plan, stripped


def payload_has_creator_identity_leak(payload: dict[str, object] | None) -> bool:
    """Creator-identity signal detection mirroring the release gate's own."""

    data = payload if isinstance(payload, dict) else {}
    if text_has_creator_visual_identity_leak(data.get("summary")):
        return True
    issues = data.get("issues")
    if not isinstance(issues, list):
        return False
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        issue_type = normalize_extraction_issue_type(issue.get("type"))
        description = str(issue.get("description") or "")
        if normalize_creator_visual_issue_type(
            issue_type
        ) or text_has_creator_visual_identity_leak(f"{issue_type} {description}"):
            return True
    return False


def terminal_no_broll_delivery_enabled() -> bool:
    """Operator kill switch for the last rung of the escape ladder.

    Default ON as a diagnostic renderer so a failed extraction still leaves an
    inspectable artifact. Production proved that artifact is not a usable
    deliverable: the separate InterviewCoder publish/fan-out contract always
    rejects it, so it cannot become a master or seed 65 variants.
    """

    raw = str(os.getenv("CODEX_TERMINAL_NO_BROLL_DELIVERY", "1")).strip().casefold()
    return raw not in {"0", "false", "no", "off"}


def terminal_rung_reachable(
    qa_payload: dict[str, object] | None,
    dense_payload: dict[str, object] | None = None,
) -> bool:
    """Whether stripping all B-roll could even help, judged BEFORE the strip.

    This is the entry check, and it is deliberately looser than the acceptance
    check below. Here the findings still describe a render that HAS B-roll, so
    a subtitle_leak or character_leak is most likely inside a kept region —
    exactly the thing stripping removes. Refusing entry on those would put the
    pipeline right back in the state this rung exists to escape.

    Only the fatal set is hopeless up front: someone else's face, the wrong
    content, a risky QA fallback. Removing B-roll fixes none of them.
    """

    for payload in (qa_payload, dense_payload):
        data = payload if isinstance(payload, dict) else {}
        for issue in list(data.get("issues") or []):
            if issue_is_fatal_broll_failure(issue):
                return False
        if payload_has_creator_identity_leak(data):
            return False
    return True


def terminal_delivery_permitted(
    qa_payload: dict[str, object] | None,
    dense_payload: dict[str, object] | None = None,
) -> bool:
    """Whether a no-B-roll delivery may ship, judged AFTER the strip.

    Acceptance is fail-closed: a real, non-fallback review must pass with zero
    residual issues. In particular, subtitle/character leakage still present
    after stripping is baked into the base video and can never be waived.

    Call this on a post-strip payload only. On a pre-strip payload it would
    reject leaks the strip was about to fix; use ``terminal_rung_reachable``
    for that decision.
    """

    qa = qa_payload if isinstance(qa_payload, dict) else {}
    qa_meta = qa.get("meta") if isinstance(qa.get("meta"), dict) else {}
    if (
        not qa
        or not bool(qa.get("pass"))
        or bool(
            qa.get("fallback")
            or qa.get("timeout_fallback")
            or qa.get("fallback_reason")
            or qa.get("template_match_fallback")
            or qa_meta.get("timeout_fallback")
            or qa_meta.get("execution_error")
        )
        or list(qa.get("issues") or [])
    ):
        return False

    for payload in (qa, dense_payload):
        data = payload if isinstance(payload, dict) else {}
        meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
        if bool(
            data.get("fallback")
            or data.get("timeout_fallback")
            or data.get("fallback_reason")
            or data.get("template_match_fallback")
            or meta.get("timeout_fallback")
            or meta.get("execution_error")
        ):
            return False
        try:
            if int(data.get("flagged_count") or 0) > 0:
                return False
        except (TypeError, ValueError):
            return False
        if list(data.get("issues") or []):
            return False
        if payload_has_creator_identity_leak(data):
            return False
    return True


def _card_regions(regions: object, fallback_id: str, issue_type: str) -> list[dict[str, object]]:
    carded: list[dict[str, object]] = []
    for region in regions if isinstance(regions, list) else []:
        if not isinstance(region, dict):
            continue
        updated = copy.deepcopy(region)
        updated.pop("mask_ref", None)
        updated.pop("mask_required", None)
        updated["presentation"] = SOURCE_CARD_PRESENTATION
        updated["safe_fallback_id"] = fallback_id
        updated["safe_fallback_reason"] = issue_type
        carded.append(updated)
    return carded


def _issue_regions_at(issue: dict[str, Any], target: float) -> list[dict[str, object]]:
    keyframes = [
        row
        for row in list(issue.get("suggested_regions_keyframes") or [])
        if isinstance(row, dict) and isinstance(row.get("regions_norm"), list)
    ]
    if not keyframes:
        return []
    nearest = min(
        keyframes,
        key=lambda row: abs(_finite_float(row.get("t"), target) - target),
    )
    return [
        copy.deepcopy(region)
        for region in list(nearest.get("regions_norm") or [])
        if isinstance(region, dict)
    ]


def _temporal_restore_keyframes(
    issue: dict[str, Any],
) -> list[tuple[float, list[dict[str, object]]]]:
    """Return a safe step timeline when a reviewer marks panel on/off edges.

    A crop correction normally contains a rectangle at both ends.  Real B-roll
    transitions are different: reviewers describe them with an empty region at
    the exact disappearance/appearance edge, for example ``[] -> rect`` or
    ``rect -> []``.  Treating an empty endpoint as malformed made every such
    correction a no-op and caused otherwise usable remixes to fail after v7.

    This helper accepts only a small, bounded, monotonic timeline with at least
    one independently supplied safe rectangle.  Empty rows mean "show only our
    Minecraft/character canvas"; non-empty rows mean "paste this extracted
    B-roll crop".  An all-empty suggestion still fails closed.
    """

    try:
        issue_start = max(0.0, _finite_float(issue.get("start")))
        issue_end = _finite_float(issue.get("end"), issue_start)
    except (TypeError, ValueError):
        return []
    if issue_end <= issue_start or issue_end - issue_start > 12.0:
        return []
    raw_rows = [
        row
        for row in list(issue.get("suggested_regions_keyframes") or [])
        if isinstance(row, dict) and isinstance(row.get("regions_norm"), list)
    ]
    if not (2 <= len(raw_rows) <= 8):
        return []
    timeline: list[tuple[float, list[dict[str, object]]]] = []
    saw_empty = False
    saw_safe_regions = False
    previous = float("-inf")
    for row in raw_rows:
        t = _finite_float(row.get("t"), float("nan"))
        if not math.isfinite(t) or t < issue_start - 0.25 or t > issue_end + 0.25:
            return []
        if t <= previous + 1e-6:
            return []
        previous = t
        regions = [
            copy.deepcopy(region)
            for region in list(row.get("regions_norm") or [])
            if isinstance(region, dict)
        ]
        if regions:
            if not _regions_are_restore_safe(regions):
                return []
            saw_safe_regions = True
        else:
            saw_empty = True
        timeline.append((t, regions))
    if not saw_empty or not saw_safe_regions:
        return []
    return timeline


def _temporal_regions_at(
    timeline: list[tuple[float, list[dict[str, object]]]],
    target: float,
) -> list[dict[str, object]]:
    selected = timeline[0][1]
    for time_sec, regions in timeline:
        if time_sec <= target + 1e-6:
            selected = regions
        else:
            break
    return copy.deepcopy(selected)


def _bbox_for_regions(regions: list[dict[str, object]]) -> dict[str, float] | None:
    bounds: list[tuple[float, float, float, float]] = []
    for region in regions:
        if str(region.get("shape") or "rect") == "circle":
            cx = _finite_float(region.get("cx"))
            cy = _finite_float(region.get("cy"))
            radius = max(0.0, _finite_float(region.get("r")))
            bounds.append((cx - radius, cy - radius, cx + radius, cy + radius))
        else:
            x = _finite_float(region.get("x"))
            y = _finite_float(region.get("y"))
            width = max(0.0, _finite_float(region.get("w")))
            height = max(0.0, _finite_float(region.get("h")))
            if width > 0.0 and height > 0.0:
                bounds.append((x, y, x + width, y + height))
    if not bounds:
        return None
    x0 = max(0.0, min(row[0] for row in bounds))
    y0 = max(0.0, min(row[1] for row in bounds))
    x1 = min(1.0, max(row[2] for row in bounds))
    y1 = min(1.0, max(row[3] for row in bounds))
    if x1 <= x0 or y1 <= y0:
        return None
    return {
        "x": round(x0, 6),
        "y": round(y0, 6),
        "w": round(x1 - x0, 6),
        "h": round(y1 - y0, 6),
    }


def _regions_are_card_safe(regions: object) -> bool:
    if not isinstance(regions, list) or not regions:
        return False
    total_area = 0.0
    for region in regions:
        if not isinstance(region, dict):
            return False
        if str(region.get("shape") or "rect").strip().lower() == "circle":
            radius = max(0.0, _finite_float(region.get("r")))
            total_area += math.pi * radius * radius
            continue
        width = max(0.0, _finite_float(region.get("w")))
        height = max(0.0, _finite_float(region.get("h")))
        if width >= 0.92 and height >= 0.92:
            return False
        total_area += width * height
    return 0.0 < total_area <= 0.72


def _regions_are_restore_safe(regions: object) -> bool:
    """Reject malformed review geometry without changing legacy card fallback."""
    if not _regions_are_card_safe(regions):
        return False
    for region in regions if isinstance(regions, list) else []:
        shape = str(region.get("shape") or "rect").strip().lower()
        if shape == "circle":
            cx = _finite_float(region.get("cx"))
            cy = _finite_float(region.get("cy"))
            radius = _finite_float(region.get("r"))
            if (
                radius <= 0.0
                or cx - radius < 0.0
                or cy - radius < 0.0
                or cx + radius > 1.0
                or cy + radius > 1.0
            ):
                return False
            continue
        x = _finite_float(region.get("x"))
        y = _finite_float(region.get("y"))
        width = _finite_float(region.get("w"))
        height = _finite_float(region.get("h"))
        if (
            width <= 0.0
            or height <= 0.0
            or x < 0.0
            or y < 0.0
            or x + width > 1.0
            or y + height > 1.0
        ):
            return False
    return True


def _bounded_background_crop_regions(
    reviewed_regions: list[dict[str, object]],
    current_regions: object,
    issue_type: str,
) -> list[dict[str, object]]:
    """Prevent one noisy review round from deleting useful card content.

    Repeated full-video review is intentionally allowed to tighten a crop, but
    a single model response can overreact to a narrow background strip and cut
    away a third of a screenshot.  For a one-rectangle background correction,
    cap width/height contraction at 15% per independently rendered round. A
    genuinely dirty crop can still converge over another bounded review; one
    hallucinated box cannot destroy the content in a single step.
    """

    current = [
        region
        for region in current_regions if isinstance(region, dict)
    ] if isinstance(current_regions, list) else []
    if (
        issue_type != "background_leak"
        or len(reviewed_regions) != 1
        or len(current) != 1
        or str(reviewed_regions[0].get("shape") or "rect").strip().casefold() != "rect"
        or str(current[0].get("shape") or "rect").strip().casefold() != "rect"
        or not _regions_are_restore_safe(reviewed_regions)
        or not _regions_are_restore_safe(current)
        or not (
            current[0].get("safe_fallback_id")
            or current[0].get("safe_fallback_reason")
            or current[0].get("presentation") == SOURCE_CARD_PRESENTATION
        )
    ):
        return copy.deepcopy(reviewed_regions)

    reviewed = copy.deepcopy(reviewed_regions[0])
    existing = current[0]
    current_x = _finite_float(existing.get("x"))
    current_y = _finite_float(existing.get("y"))
    current_w = _finite_float(existing.get("w"))
    current_h = _finite_float(existing.get("h"))
    reviewed_x = _finite_float(reviewed.get("x"))
    reviewed_y = _finite_float(reviewed.get("y"))
    reviewed_w = _finite_float(reviewed.get("w"))
    reviewed_h = _finite_float(reviewed.get("h"))
    floor_scale = 1.0 - MAX_BACKGROUND_CROP_CONTRACTION_FRACTION
    bounded_w = max(reviewed_w, current_w * floor_scale)
    bounded_h = max(reviewed_h, current_h * floor_scale)
    if bounded_w > current_w + 1e-9 or bounded_h > current_h + 1e-9:
        # Expansion is an overtrim repair, not a background-leak tightening;
        # leave the reviewer's safe geometry untouched in that case.
        return [reviewed]

    center_x = reviewed_x + reviewed_w / 2.0
    center_y = reviewed_y + reviewed_h / 2.0
    bounded_x = min(
        max(center_x - bounded_w / 2.0, current_x),
        current_x + current_w - bounded_w,
    )
    bounded_y = min(
        max(center_y - bounded_h / 2.0, current_y),
        current_y + current_h - bounded_h,
    )
    reviewed.update(
        {
            "x": round(bounded_x, 6),
            "y": round(bounded_y, 6),
            "w": round(bounded_w, 6),
            "h": round(bounded_h, 6),
        }
    )
    return [reviewed]


def _nearest_frame(rows: list[dict[str, object]], target: float) -> dict[str, object]:
    if not rows:
        return {
            "time_sec": round(target, 3),
            "action": "full_green",
            "regions_norm": [],
            "bbox_norm": None,
        }
    return copy.deepcopy(
        min(
            rows,
            key=lambda row: (
                abs(_finite_float(row.get("time_sec")) - target),
                _finite_float(row.get("time_sec")),
            ),
        )
    )


def _apply_issue_to_frames(
    frames: list[dict[str, object]],
    issue: dict[str, Any],
    strategy: str,
    fallback_id: str,
) -> tuple[list[dict[str, object]], int, str]:
    rows_by_time = {
        round(_finite_float(row.get("time_sec")), 3): copy.deepcopy(row)
        for row in frames
        if isinstance(row, dict)
    }
    current = [rows_by_time[key] for key in sorted(rows_by_time)]
    if not current:
        return current, 0, strategy
    start = max(0.0, _finite_float(issue.get("start")) - SAFE_FALLBACK_PAD_SEC)
    raw_end = _finite_float(issue.get("end"), start)
    end = max(start + 0.12, raw_end + SAFE_FALLBACK_PAD_SEC)
    temporal_restore = (
        _temporal_restore_keyframes(issue)
        if strategy == RESTORE_REGIONS_PRESENTATION
        else []
    )
    if temporal_restore:
        # The empty/non-empty change points are exact authored edges; padding
        # would hide the prior/next panel beyond the reviewed interval.
        start = max(0.0, _finite_float(issue.get("start")))
        end = max(start + 0.12, _finite_float(issue.get("end"), start))
    plan_start = min(rows_by_time)
    plan_end = max(rows_by_time) + (1.0 if len(rows_by_time) == 1 else 0.0)
    if end <= plan_start or start >= plan_end:
        return current, 0, strategy
    start = max(plan_start, start)
    end = min(plan_end, end)
    restore = _nearest_frame(current, end)
    restore["time_sec"] = round(end, 3)
    patch_times = {
        key for key in rows_by_time if start - 1e-6 <= key < end - 1e-6
    }
    patch_times.add(round(start, 3))
    if not patch_times:
        return current, 0, strategy

    effective_strategy = strategy
    if strategy == RESTORE_REGIONS_PRESENTATION:
        if not temporal_restore and any(
            not _regions_are_restore_safe(_issue_regions_at(issue, time_sec))
            for time_sec in patch_times
        ):
            return current, 0, strategy
    if strategy == SOURCE_CARD_PRESENTATION:
        for time_sec in patch_times:
            row = rows_by_time.get(time_sec) or _nearest_frame(current, time_sec)
            regions = row.get("regions_norm")
            if (
                "keep" not in str(row.get("action") or "")
                or not _regions_are_card_safe(regions)
            ):
                effective_strategy = "omit"
                break

    changed = 0
    issue_type = normalize_extraction_issue_type(issue.get("type"))
    if temporal_restore:
        # Explicit reviewer transition points must become authored frame rows;
        # otherwise a short panel appearance/disappearance can sit entirely
        # between the director's old sampling timestamps and never take effect.
        patch_times.update(
            round(time_sec, 3)
            for time_sec, _ in temporal_restore
            if start - 1e-6 <= time_sec < end - 1e-6
        )
    for time_sec in sorted(patch_times):
        row = rows_by_time.get(time_sec) or _nearest_frame(current, time_sec)
        updated = copy.deepcopy(row)
        updated["time_sec"] = round(time_sec, 3)
        if effective_strategy == RESTORE_REGIONS_PRESENTATION:
            # A crop correction may only tighten/expand an already-present
            # source panel.  It must not invent B-roll inside a row the
            # director explicitly marked full_green.  Missing-material is the
            # one exception: its contract is specifically to restore absent
            # material from reviewed geometry.
            if (
                not temporal_restore
                and issue_type != "missing_material"
                and "keep" not in str(row.get("action") or "")
            ):
                continue
            reviewed_regions = (
                _temporal_regions_at(temporal_restore, time_sec)
                if temporal_restore
                else _issue_regions_at(issue, time_sec)
            )
            if (
                temporal_restore
                and reviewed_regions
                and issue_type != "missing_material"
                and "keep" not in str(row.get("action") or "")
            ):
                # A background-leak correction may time/crop an already kept
                # panel, but it cannot invent content in a row the director
                # classified as empty. Only an explicit missing-material
                # finding carries that authority.
                continue
            reviewed_regions = _bounded_background_crop_regions(
                reviewed_regions,
                row.get("regions_norm"),
                issue_type,
            )
            restored_regions = _card_regions(
                reviewed_regions,
                fallback_id,
                issue_type,
            )
            if restored_regions:
                updated["action"] = "keep_regions"
                updated["regions_norm"] = restored_regions
                updated["bbox_norm"] = _bbox_for_regions(restored_regions)
            else:
                updated["action"] = "full_green"
                updated["regions_norm"] = []
                updated["bbox_norm"] = None
            updated["safe_fallback"] = RESTORE_REGIONS_PRESENTATION
            _append_note(
                updated,
                f"safe fallback temporal restore: {issue_type}"
                if temporal_restore
                else f"safe fallback restore: {issue_type}",
            )
        elif effective_strategy == SOURCE_CARD_PRESENTATION:
            updated["regions_norm"] = _card_regions(
                updated.get("regions_norm"),
                fallback_id,
                issue_type,
            )
            updated["safe_fallback"] = SOURCE_CARD_PRESENTATION
            _append_note(updated, f"safe fallback card: {issue_type}")
        else:
            updated["action"] = "full_green"
            updated["regions_norm"] = []
            updated["bbox_norm"] = None
            updated["safe_fallback"] = "omit"
            _append_note(updated, f"safe fallback omit: {issue_type}")
        if rows_by_time.get(time_sec) != updated:
            rows_by_time[time_sec] = updated
            changed += 1
    if changed > 0 and round(end, 3) not in rows_by_time:
        rows_by_time[round(end, 3)] = restore
        changed += 1
    return [rows_by_time[key] for key in sorted(rows_by_time)], changed, effective_strategy


def _regions_at(segment: dict[str, object], target: float) -> list[dict[str, object]]:
    keyframes = [
        item
        for item in list(segment.get("regions_keyframes") or [])
        if isinstance(item, dict)
    ]
    if keyframes:
        nearest = min(
            keyframes,
            key=lambda item: abs(_finite_float(item.get("t"), target) - target),
        )
        return copy.deepcopy(list(nearest.get("regions_norm") or []))
    return copy.deepcopy(list(segment.get("regions_norm") or []))


def _slice_segment(
    segment: dict[str, object],
    start: float,
    end: float,
    *,
    strategy: str = "",
    fallback_id: str = "",
    issue_type: str = "",
) -> dict[str, object] | None:
    if end - start <= 1e-6:
        return None
    sliced = copy.deepcopy(segment)
    sliced["start"] = round(start, 3)
    sliced["end"] = round(end, 3)
    if strategy == "omit":
        sliced["action"] = "full_green"
        sliced["regions_keyframes"] = []
        sliced["safe_fallback"] = "omit"
        _append_note(sliced, f"safe fallback omit: {issue_type}")
        return sliced
    if "keep" not in str(sliced.get("action") or ""):
        return sliced
    start_regions = _regions_at(segment, start)
    end_regions = _regions_at(segment, end)
    if strategy == SOURCE_CARD_PRESENTATION:
        start_regions = _card_regions(start_regions, fallback_id, issue_type)
        end_regions = _card_regions(end_regions, fallback_id, issue_type)
        sliced["safe_fallback"] = SOURCE_CARD_PRESENTATION
        _append_note(sliced, f"safe fallback card: {issue_type}")
    sliced["regions_keyframes"] = [
        {"t": round(start, 3), "regions_norm": start_regions},
        {"t": round(end, 3), "regions_norm": end_regions},
    ]
    return sliced


def _apply_issue_to_segments(
    segments: list[dict[str, object]],
    issue: dict[str, Any],
    strategy: str,
    fallback_id: str,
) -> tuple[list[dict[str, object]], int, str]:
    start = max(0.0, _finite_float(issue.get("start")) - SAFE_FALLBACK_PAD_SEC)
    raw_end = _finite_float(issue.get("end"), start)
    end = max(start + 0.12, raw_end + SAFE_FALLBACK_PAD_SEC)
    issue_type = normalize_extraction_issue_type(issue.get("type"))
    effective_strategy = strategy
    temporal_restore = (
        _temporal_restore_keyframes(issue)
        if strategy == RESTORE_REGIONS_PRESENTATION
        else []
    )
    if temporal_restore:
        # Do not pad authored on/off edges: those timestamps are the reviewer's
        # exact statement of when the source panel appears and disappears.
        start = max(0.0, _finite_float(issue.get("start")))
        end = max(start + 0.12, _finite_float(issue.get("end"), start))
    if strategy == RESTORE_REGIONS_PRESENTATION:
        if not temporal_restore and (
            not _regions_are_restore_safe(_issue_regions_at(issue, start)) or not _regions_are_restore_safe(
            _issue_regions_at(issue, end)
            )
        ):
            return [copy.deepcopy(segment) for segment in segments], 0, strategy
    if strategy == SOURCE_CARD_PRESENTATION:
        overlapping = [
            segment
            for segment in segments
            if min(_finite_float(segment.get("end")), end)
            - max(_finite_float(segment.get("start")), start)
            > 1e-6
        ]
        if not overlapping or any(
            "keep" not in str(segment.get("action") or "")
            or not _regions_are_card_safe(
                _regions_at(segment, max(start, _finite_float(segment.get("start"))))
            )
            for segment in overlapping
        ):
            effective_strategy = "omit"

    rebuilt: list[dict[str, object]] = []
    changed = 0
    for segment in segments:
        seg_start = _finite_float(segment.get("start"))
        seg_end = _finite_float(segment.get("end"), seg_start)
        overlap_start = max(seg_start, start)
        overlap_end = min(seg_end, end)
        if overlap_end - overlap_start <= 1e-6:
            rebuilt.append(copy.deepcopy(segment))
            continue
        if temporal_restore:
            before = _slice_segment(segment, seg_start, overlap_start)
            after = _slice_segment(segment, overlap_end, seg_end)
            cuts = sorted(
                {
                    overlap_start,
                    overlap_end,
                    *(
                        time_sec
                        for time_sec, _ in temporal_restore
                        if overlap_start + 1e-6 < time_sec < overlap_end - 1e-6
                    ),
                }
            )
            middle_parts: list[dict[str, object]] = []
            for part_start, part_end in zip(cuts, cuts[1:]):
                reviewed_regions = _temporal_regions_at(
                    temporal_restore,
                    (part_start + part_end) / 2.0,
                )
                part = _slice_segment(segment, part_start, part_end)
                if part is None:
                    continue
                if reviewed_regions:
                    if (
                        issue_type != "missing_material"
                        and "keep" not in str(part.get("action") or "")
                    ):
                        # Preserve the original empty decision. A reviewer that
                        # labels this background_leak may tighten timing, but
                        # restoring previously absent pixels requires the
                        # stronger missing_material classification.
                        middle_parts.append(part)
                        continue
                    reviewed_regions = _bounded_background_crop_regions(
                        reviewed_regions,
                        _regions_at(segment, (part_start + part_end) / 2.0),
                        issue_type,
                    )
                    restored_regions = _card_regions(
                        reviewed_regions,
                        fallback_id,
                        issue_type,
                    )
                    part["action"] = "keep_regions"
                    part["regions_keyframes"] = [
                        {"t": round(part_start, 3), "regions_norm": restored_regions},
                        {"t": round(part_end, 3), "regions_norm": copy.deepcopy(restored_regions)},
                    ]
                else:
                    part["action"] = "full_green"
                    part["regions_keyframes"] = []
                    part.pop("bbox_norm", None)
                part["safe_fallback"] = RESTORE_REGIONS_PRESENTATION
                _append_note(part, f"safe fallback temporal restore: {issue_type}")
                middle_parts.append(part)
            rebuilt.extend(
                part for part in (before, *middle_parts, after) if part is not None
            )
            changed += len(middle_parts)
            continue
        if (
            effective_strategy == RESTORE_REGIONS_PRESENTATION
            and issue_type != "missing_material"
            and "keep" not in str(segment.get("action") or "")
        ):
            rebuilt.append(copy.deepcopy(segment))
            continue
        if (
            effective_strategy == RESTORE_REGIONS_PRESENTATION
            and issue_type != "missing_material"
        ):
            # Dense review windows are deliberately short (normally 160 ms),
            # but their geometry judges the director segment that paints that
            # window.  Tightening only the sampled sliver leaves the same bad
            # rectangle on both sides and causes full-video QA to rediscover a
            # multi-second leak.  Apply the reviewed crop to the complete
            # overlapping keep segment; full_green gaps remain untouched by
            # the guard above.
            overlap_start = seg_start
            overlap_end = seg_end
        before = _slice_segment(segment, seg_start, overlap_start)
        if effective_strategy == RESTORE_REGIONS_PRESENTATION:
            middle = _slice_segment(segment, overlap_start, overlap_end)
            if middle is not None:
                start_regions = _card_regions(
                    _bounded_background_crop_regions(
                        _issue_regions_at(issue, overlap_start),
                        _regions_at(segment, overlap_start),
                        issue_type,
                    ),
                    fallback_id,
                    issue_type,
                )
                end_regions = _card_regions(
                    _bounded_background_crop_regions(
                        _issue_regions_at(issue, overlap_end),
                        _regions_at(segment, overlap_end),
                        issue_type,
                    ),
                    fallback_id,
                    issue_type,
                )
                middle["action"] = "keep_regions"
                middle["regions_keyframes"] = [
                    {"t": round(overlap_start, 3), "regions_norm": start_regions},
                    {"t": round(overlap_end, 3), "regions_norm": end_regions},
                ]
                middle["safe_fallback"] = RESTORE_REGIONS_PRESENTATION
                _append_note(middle, f"safe fallback restore: {issue_type}")
        else:
            middle = _slice_segment(
                segment,
                overlap_start,
                overlap_end,
                strategy=effective_strategy,
                fallback_id=fallback_id,
                issue_type=issue_type,
            )
        after = _slice_segment(segment, overlap_end, seg_end)
        rebuilt.extend(part for part in (before, middle, after) if part is not None)
        changed += 1
    return rebuilt, changed, effective_strategy


def build_safe_fallback_plan(
    plan_payload: dict[str, object],
    issues: list[dict[str, Any]],
) -> tuple[dict[str, object], list[dict[str, object]]]:
    recovered = copy.deepcopy(plan_payload)
    events: list[dict[str, object]] = []
    eligible_issues = sorted(
        (
            (index, issue)
            for index, issue in enumerate(issues)
            if broll_safe_fallback_strategy(issue)
        ),
        key=lambda pair: (
            0 if broll_safe_fallback_strategy(pair[1]) == "omit" else 1,
            _finite_float(pair[1].get("start")),
        ),
    )
    # Fail closed if an unexpected caller supplies more than the bounded dense
    # audit can produce. Never turn disjoint overflow findings into a broad
    # omission interval: that previously deleted valid B-roll and hard ads
    # between the first and last sparse finding.
    budgeted_issues = eligible_issues[:MAX_SAFE_FALLBACK_SPANS]
    ordered_issues = sorted(
        budgeted_issues,
        key=lambda pair: (
            {
                RESTORE_REGIONS_PRESENTATION: 0,
                SOURCE_CARD_PRESENTATION: 1,
                "omit": 2,
            }.get(broll_safe_fallback_strategy(pair[1]), 3),
            _finite_float(pair[1].get("start")),
        ),
    )
    for issue_index, issue in ordered_issues:
        strategy = broll_safe_fallback_strategy(issue)
        if not strategy:
            continue
        fallback_id = (
            "broll-fallback-overflow"
            if issue_index < 0
            else f"broll-fallback-{issue_index + 1}"
        )
        if isinstance(recovered.get("frames"), list) and recovered.get("frames"):
            frames, changed, effective_strategy = _apply_issue_to_frames(
                list(recovered["frames"]),
                issue,
                strategy,
                fallback_id,
            )
            recovered["frames"] = frames
        else:
            segments, changed, effective_strategy = _apply_issue_to_segments(
                [
                    segment
                    for segment in list(recovered.get("segments") or [])
                    if isinstance(segment, dict)
                ],
                issue,
                strategy,
                fallback_id,
            )
            recovered["segments"] = segments
        if changed <= 0:
            continue
        events.append(
            {
                "id": fallback_id,
                "issue_key": issue_key(issue),
                "issue_type": normalize_extraction_issue_type(issue.get("type")),
                "start": round(_finite_float(issue.get("start")), 3),
                "end": round(_finite_float(issue.get("end"), _finite_float(issue.get("start"))), 3),
                "strategy": effective_strategy,
                "changed_units": changed,
                "covered_issue_keys": list(issue.get("_covered_issue_keys") or []),
            }
        )
    recovered["safe_fallback"] = {
        "version": SAFE_FALLBACK_VERSION,
        "bounded": True,
        "events": events,
    }
    return recovered, events


def delivery_qa_after_safe_fallback(
    qa_payload: dict[str, object],
    events: list[dict[str, object]],
) -> dict[str, object]:
    covered_keys = {
        str(event.get("issue_key") or "")
        for event in events
        if int(event.get("changed_units") or 0) > 0
    }
    for event in events:
        if int(event.get("changed_units") or 0) <= 0:
            continue
        covered_keys.update(
            str(key)
            for key in list(event.get("covered_issue_keys") or [])
            if str(key)
        )
    issues = [
        issue
        for issue in list(qa_payload.get("issues") or [])
        if isinstance(issue, dict)
    ]
    uncovered = [issue for issue in issues if issue_key(issue) not in covered_keys]
    unresolved_blockers = blocking_broll_issues({"issues": uncovered})
    return {
        **qa_payload,
        "pass": not unresolved_blockers,
        "summary": (
            f"Bounded B-roll recovery applied {len(events)} safe fallback span(s); "
            f"{len(unresolved_blockers)} blocking issue(s) remain."
        ),
        "issues": uncovered,
        "safe_fallback": {
            "version": SAFE_FALLBACK_VERSION,
            "applied": bool(events),
            "events": events,
            "source_summary": str(qa_payload.get("summary") or ""),
            "source_issue_count": len(issues),
            "uncovered_issue_count": len(uncovered),
        },
    }


def finalize_safe_fallback_post_qa(
    bookkeeping_payload: dict[str, object],
    post_qa_payload: dict[str, object],
    *,
    plan_payload: dict[str, object] | None = None,
    protected_start_sec: float | None = None,
    max_intentional_omit_issue_duration_sec: float | None = None,
    max_intentional_omit_total_duration_sec: float | None = None,
) -> dict[str, object]:
    """Reconcile rendered v6 review with deliberate omission provenance.

    The review remains authoritative for visible contamination and accidental
    absence. ``missing_material`` is different inside a plan span explicitly
    marked ``safe_fallback=omit``: absence is the requested rendering result,
    not an extraction failure.
    """

    safe_fallback = (
        dict(bookkeeping_payload.get("safe_fallback") or {})
        if isinstance(bookkeeping_payload.get("safe_fallback"), dict)
        else {}
    )
    events = [
        event
        for event in list(safe_fallback.get("events") or [])
        if isinstance(event, dict)
    ]
    omit_intervals = deliberate_omit_intervals(plan_payload, events)
    post_issues = [
        issue
        for issue in list(post_qa_payload.get("issues") or [])
        if isinstance(issue, dict)
    ]
    intentional_candidates: list[dict[str, object]] = []
    retained_issues: list[dict[str, object]] = []
    for issue in post_issues:
        issue_type = normalize_extraction_issue_type(issue.get("type"))
        issue_duration = max(
            0.0,
            _finite_float(issue.get("end"), _finite_float(issue.get("start")))
            - _finite_float(issue.get("start")),
        )
        if (
            issue_type == "missing_material"
            and _interval_is_deliberately_omitted(issue, omit_intervals)
            and (
                max_intentional_omit_issue_duration_sec is None
                or issue_duration
                <= max(0.0, float(max_intentional_omit_issue_duration_sec)) + 1e-6
            )
        ):
            intentional_candidates.append(
                {
                    **copy.deepcopy(issue),
                    "resolution": "intentional_safe_fallback_omit",
                }
            )
            continue
        retained_issues.append(copy.deepcopy(issue))

    intentional_duration = sum(
        max(
            0.0,
            _finite_float(issue.get("end"), _finite_float(issue.get("start")))
            - _finite_float(issue.get("start")),
        )
        for issue in intentional_candidates
    )
    if (
        max_intentional_omit_total_duration_sec is not None
        and intentional_duration
        > max(0.0, float(max_intentional_omit_total_duration_sec)) + 1e-6
    ):
        retained_issues.extend(
            {key: value for key, value in issue.items() if key != "resolution"}
            for issue in intentional_candidates
        )
        intentional_missing: list[dict[str, object]] = []
    else:
        intentional_missing = intentional_candidates

    raw_post_pass = bool(post_qa_payload.get("pass"))
    effective_pass = raw_post_pass or (
        bool(intentional_missing) and not retained_issues
    )
    summary = str(post_qa_payload.get("summary") or "")
    if intentional_missing:
        summary = (
            f"Post-render QA reconciled {len(intentional_missing)} "
            "missing_material issue(s) with deliberate omission; "
            f"{len(retained_issues)} issue(s) remain."
        )
    terminal_no_broll = bool(plan_payload) and not safe_fallback_plan_has_broll(
        plan_payload,
        protected_start_sec=protected_start_sec,
    )
    return {
        **post_qa_payload,
        "pass": effective_pass,
        "summary": summary,
        "issues": retained_issues,
        "safe_fallback": {
            **safe_fallback,
            "post_render_reviewed": True,
            "bookkeeping_pass": bool(bookkeeping_payload.get("pass")),
            "bookkeeping_summary": str(bookkeeping_payload.get("summary") or ""),
            "post_render_pass": raw_post_pass,
            "post_render_effective_pass": effective_pass,
            "post_render_summary": str(post_qa_payload.get("summary") or ""),
            "post_render_raw_issue_count": len(post_issues),
            "intentional_omit_missing_material_count": len(intentional_missing),
            "intentional_omit_missing_material_issues": intentional_missing,
            "omit_intervals": [
                {"start": round(start, 3), "end": round(end, 3)}
                for start, end in omit_intervals
            ],
            "terminal_no_broll_delivery": terminal_no_broll,
        },
    }


__all__ = [
    "SAFE_FALLBACK_VERSION",
    "MAX_SAFE_FALLBACK_SPANS",
    "SOURCE_CARD_PRESENTATION",
    "TERMINAL_STRIP_FALLBACK",
    "build_no_broll_plan",
    "build_safe_fallback_plan",
    "candidate_quality_score",
    "choose_best_extraction_candidate",
    "deliberate_omit_intervals",
    "delivery_qa_after_safe_fallback",
    "finalize_safe_fallback_post_qa",
    "issue_key",
    "payload_has_creator_identity_leak",
    "plan_retains_hard_ad",
    "preserve_hard_ad_full_frame",
    "retained_broll_duration_sec",
    "safe_fallback_plan_has_broll",
    "terminal_delivery_permitted",
    "terminal_no_broll_delivery_enabled",
    "terminal_rung_reachable",
]
