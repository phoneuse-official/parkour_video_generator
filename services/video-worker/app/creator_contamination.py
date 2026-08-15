from __future__ import annotations

import math
import re
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any


class CreatorContaminationError(RuntimeError):
    """Raised when source-author identity leaks into publishable text."""


# These are deliberately high-specificity aliases.  In particular, neither
# "Peter" nor "Griffin" is an alias: both are normal dialogue words in this
# project and matching either one by itself would delete legitimate content.
SOURCE_AUTHOR_ALIASES: dict[str, tuple[str, ...]] = {
    "griffins.tech": (
        "griffins.tech",
        "griffinstech",
        "griffins tech",
        "griffins dot tech",
        "griffin's tech",
    ),
    "technerdpeter": (
        "technerdpeter",
        "tech nerd peter",
    ),
    "codewith.peter": (
        "codewith.peter",
        "codewithpeter",
        "codewith peter",
        "code with peter",
        "code with dot peter",
    ),
    "codewithpetergriffin": (
        "codewithpetergriffin",
        "code with peter griffin",
    ),
    "fullstackpeter": (
        "fullstackpeter",
        "full stack peter",
    ),
    "petercodelogic": (
        "petercodelogic",
        "peter code logic",
    ),
}

SOURCE_AUTHOR_HANDLES: tuple[str, ...] = tuple(SOURCE_AUTHOR_ALIASES)

# Provider QA responses are not fully consistent about issue type names.  Keep
# this list deliberately limited to unambiguous creator-promotion layers so a
# generic UI/profile observation is not silently converted into a hard block.
CREATOR_VISUAL_ISSUE_TYPES: frozenset[str] = frozenset(
    {
        "creator",
        "creator_leak",
        "creator_identity",
        "creator_identity_leak",
        "creator_watermark",
        "follow",
        "follow_badge",
        "follow_icon",
        "follow_overlay",
        "profile_b_roll",
        "profile_broll",
        "profile_leak",
        "profile_page",
        "self_promo",
        "self_promotion",
        "subscribe",
        "subscribe_overlay",
        "username",
        "username_watermark",
        "watermark",
    }
)

_VISUAL_CREATOR_SIGNAL_PATTERNS = tuple(
    re.compile(pattern)
    for pattern in (
        r"\b(?:instagram|social(?: media)?|source creator|source author|creator) (?:profile page|profile card|profile b roll|user ?name|handle|watermark)\b",
        r"\b(?:profile page|profile card|profile b roll|user ?name|handle|watermark) (?:of|for|from) (?:the )?(?:instagram|social(?: media)?|source creator|source author|creator)\b",
        r"\bprofile (?:card|b roll)\b",
        r"\b(?:profile page|user ?name) (?:remains?|visible|appears?|shown|left|overlay|watermark)\b",
        r"\b(?:follow|subscribe) (?:button|badge|card|icon|overlay|sticker|prompt|cta|call to action)\b",
        r"\b(?:follow|subscribe) (?:button|badge|card|icon|overlay|sticker|prompt|cta) (?:remains?|visible|appears?|shown|left)\b",
        r"\bsubscribe (?:remains?|visible|appears?|shown|left)\b",
        r"\b(?:creator|profile|social) end card\b",
        r"\b(?:social handle|instagram handle|creator handle|user ?name|handle) watermark\b",
        r"\b(?:self promo|self promotion|self promotional|creator promotion)\b",
        r"\blink in (?:the )?bio\b",
    )
)

_CANONICAL_VISUAL_HANDLE_PATTERNS = tuple(
    re.compile(pattern, re.IGNORECASE)
    for pattern in (
        r"(?<![a-z0-9])@?griffins(?:\.|_)tech(?![a-z0-9])",
        r"(?<![a-z0-9])@?griffinstech(?![a-z0-9])",
        r"(?<![a-z0-9])@?technerdpeter(?![a-z0-9])",
        r"(?<![a-z0-9])@?codewith(?:\.|_)peter(?![a-z0-9])",
        r"(?<![a-z0-9])@?codewithpeter(?![a-z0-9])",
        r"(?<![a-z0-9])@?codewithpetergriffin(?![a-z0-9])",
        r"(?<![a-z0-9])@?fullstackpeter(?![a-z0-9])",
        r"(?<![a-z0-9])@?petercodelogic(?![a-z0-9])",
    )
)

_AT_HANDLE_RE = re.compile(r"(?<![a-z0-9])@[a-z0-9](?:[a-z0-9._]{1,29})(?![a-z0-9._])", re.IGNORECASE)
_VISUAL_ALIAS_CONTEXT_RE = re.compile(
    r"\b(?:watermark|profile|handle|user ?name|follow|subscribe|end card|self promo|"
    r"visible|remains?|overlay|badge|icon)\b"
)
_VISUAL_NEGATION_BEFORE_RE = re.compile(
    r"\b(?:no|not|without|free of|zero|none)\b(?: [a-z0-9@._-]+){0,10}\s*$"
)
_VISUAL_NEGATION_AFTER_RE = re.compile(
    r"^(?: (?:is|are|was|were|has been|have been))? "
    r"(?:(?:correctly|successfully|properly|completely|fully) )?"
    r"(?:(?:identified and )?(?:completely |fully )?)?"
    r"(?:absent|gone|removed|eliminated|excluded|masked|not visible)\b"
)
_VISUAL_FULL_GREEN_RESOLUTION_BEFORE_RE = re.compile(
    r"\b(?:correctly|successfully|properly|completely|fully) "
    r"(?:apply|applied|applies|applying) full[_ -]?green to\b"
    r"(?: [a-z0-9@._-]+){0,20}\s*$"
)

_CTA_ANCHOR_RE = re.compile(
    r"\b(?:follow|subscribe|profile|account|page|bio|dm|message|visit|find|tap|click|check|for\s+more)\b",
    re.IGNORECASE,
)

_INSTRUCTIONAL_FOLLOW_NOUNS = (
    "steps",
    "docs",
    "documentation",
    "instructions",
    "guide",
    "tutorial",
    "workflow",
    "process",
    "method",
    "formula",
    "procedure",
    "directions",
    "checklist",
    "roadmap",
    "example",
    "code",
    "path",
    "sequence",
    "setup",
)

_PROFILE_CTA_PATTERNS = tuple(
    re.compile(pattern)
    for pattern in (
        r"\bfollow (?:me|us)\b",
        r"\bfollow (?:my|our) (?:profile|account|page|channel|instagram|ig)\b",
        r"\bfollow for (?:more|daily|weekly|new|part (?:one|two|three|[0-9]+))\b",
        r"\blike and follow\b",
        r"\bhit (?:the )?follow(?: button)?\b",
        r"\bsubscribe (?:to )?(?:me|us|my|our)\b",
        r"\bcheck out (?:my|our) (?:profile|account|page|channel|instagram|ig)\b",
        r"\bcheck (?:my|our) (?:profile|account|page|channel|instagram|ig)\b",
        r"\bvisit (?:my|our) (?:profile|account|page|channel|instagram|ig)\b",
        r"\b(?:go|head) to (?:my|our) (?:profile|account|page|channel)\b",
        r"\b(?:tap|click) (?:on )?(?:my|our) (?:profile|account|page)\b",
        r"\b(?:the )?link(?:s)? (?:is |are )?in (?:(?:my|our|the) )?bio\b",
        r"\b(?:tap|click|check) (?:the )?link in (?:(?:my|our|the) )?bio\b",
        r"\b(?:dm|message) (?:me|us)\b",
        r"\bfind (?:me|us) on (?:instagram|ig)\b",
    )
)


@dataclass(frozen=True)
class CreatorCtaMatch:
    contaminated: bool
    reason: str | None = None
    matched_handles: tuple[str, ...] = ()
    confidence: float = 0.0


def normalize_creator_text(value: str) -> str:
    """Normalize handles and ASR variants without collapsing word boundaries."""

    text = unicodedata.normalize("NFKC", str(value or "")).casefold()
    # Strip a grammatical possessive before removing other apostrophes.  This
    # keeps ``codewith.peter's`` equal to the protected handle instead of
    # turning it into the unrelated token ``codewith peters``.  The alias
    # ``griffin's tech`` is normalized by the same rule on both sides.
    text = re.sub(r"(?<=[a-z0-9])[’']s\b", "", text)
    text = text.replace("’", "").replace("'", "")
    text = text.replace("@", " ")
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def normalize_creator_visual_issue_type(value: object) -> str:
    """Map a high-specificity visual creator issue type to the hard-gate type."""

    issue_type = re.sub(r"[^a-z0-9]+", "_", str(value or "").strip().casefold()).strip("_")
    return "creator_identity_leak" if issue_type in CREATOR_VISUAL_ISSUE_TYPES else ""


def _visual_signal_is_negated(text: str, start: int, end: int) -> bool:
    before = text[max(0, start - 180) : start]
    after = text[end : min(len(text), end + 100)]
    # QA prose frequently describes a successful removal as "correctly
    # applying full_green to ... the creator self-promotion card".  Normalize
    # punctuation so the resolution verb can bind across a comma-separated
    # list, instead of treating the mere noun phrase as proof that it remains.
    before_normalized = re.sub(r"[^a-z0-9@._-]+", " ", before).strip()
    after_normalized = " " + re.sub(r"[^a-z0-9@._-]+", " ", after).strip()
    return bool(
        _VISUAL_NEGATION_BEFORE_RE.search(before_normalized)
        or _VISUAL_NEGATION_AFTER_RE.search(after_normalized)
        or _VISUAL_FULL_GREEN_RESOLUTION_BEFORE_RE.search(before_normalized)
    )


def _has_non_negated_match(text: str, pattern: re.Pattern[str]) -> bool:
    return any(
        not _visual_signal_is_negated(text, match.start(), match.end())
        for match in pattern.finditer(text)
    )


def text_has_creator_visual_identity_leak(value: object) -> bool:
    """Recognize high-confidence source-creator visual contamination.

    Exact protected handles always count as identity evidence.  Generic terms
    such as ``username``, ``profile`` and ``follow`` only count when paired
    with an unmistakable promotion layer, preventing ordinary product UI or
    instructional wording from becoming a false hard failure.
    """

    raw = unicodedata.normalize("NFKC", str(value or "")).casefold()
    if not raw.strip():
        return False
    normalized = normalize_creator_text(raw)

    for pattern in _CANONICAL_VISUAL_HANDLE_PATTERNS:
        if _has_non_negated_match(raw, pattern):
            return True

    # Vision models often render a dotted handle as spoken words.  Accept the
    # existing high-specificity ASR aliases only when the same observation also
    # describes a visual promotion/leak; plain attribution remains harmless.
    if find_source_author_mentions(raw) and _has_non_negated_match(
        normalized, _VISUAL_ALIAS_CONTEXT_RE
    ):
        return True

    # A watermark paired with any explicit @username is creator identity even
    # if a provider did not spell one of the configured handles correctly.
    watermark_positions = [match for match in re.finditer(r"\bwatermark\b", raw)]
    at_handle_positions = list(_AT_HANDLE_RE.finditer(raw))
    for watermark in watermark_positions:
        if _visual_signal_is_negated(raw, watermark.start(), watermark.end()):
            continue
        if any(
            abs(handle.start() - watermark.start()) <= 100
            and not _visual_signal_is_negated(raw, handle.start(), handle.end())
            for handle in at_handle_positions
        ):
            return True

    return any(
        _has_non_negated_match(normalized, pattern)
        for pattern in _VISUAL_CREATOR_SIGNAL_PATTERNS
    )


def _phrase_present(normalized_text: str, phrase: str) -> bool:
    normalized_phrase = normalize_creator_text(phrase)
    if not normalized_phrase:
        return False
    return f" {normalized_phrase} " in f" {normalized_text} "


def _resolve_handles(handles: Iterable[str] | None) -> tuple[str, ...]:
    if handles is None:
        return SOURCE_AUTHOR_HANDLES
    if isinstance(handles, str):
        handles = (handles,)
    resolved: list[str] = []
    for raw in handles:
        handle = str(raw or "").strip().casefold().lstrip("@")
        if handle not in SOURCE_AUTHOR_ALIASES:
            raise ValueError(f"Unknown protected source-author handle: {raw}")
        if handle not in resolved:
            resolved.append(handle)
    return tuple(resolved)


def find_source_author_mentions(
    text: str,
    *,
    handles: Iterable[str] | None = None,
) -> list[str]:
    """Return canonical protected handles mentioned in text.

    Dotted, spaced, and common ASR "dot" variants are accepted, while short
    ambiguous names such as Peter and Griffin are never searched for.
    """

    normalized = normalize_creator_text(text)
    matches: list[str] = []
    for handle in _resolve_handles(handles):
        if any(_phrase_present(normalized, alias) for alias in SOURCE_AUTHOR_ALIASES[handle]):
            matches.append(handle)
    return matches


def _has_strong_profile_signal(normalized: str) -> bool:
    return normalized.count("follow ") > 1 or bool(
        re.search(
            r"\b(?:for more|follow me|follow us|follow for|profile|account|channel|"
            r"instagram|ig|link in|bio|subscribe|dm|message me|message us)\b",
            normalized,
        )
    )


def _looks_like_instructional_follow(normalized: str) -> bool:
    nouns = "|".join(re.escape(noun) for noun in _INSTRUCTIONAL_FOLLOW_NOUNS)
    if re.search(rf"\bfollow(?: [a-z0-9]+){{0,6}} (?:{nouns})\b", normalized):
        return not _has_strong_profile_signal(normalized)
    return bool(re.search(r"\bfollow along\b", normalized)) and not _has_strong_profile_signal(normalized)


def _identity_targeted_cta(normalized: str, handles: Sequence[str]) -> bool:
    action_prefix = r"(?:follow|subscribe(?: to)?|check out|visit|find|dm|message)"
    for handle in handles:
        for alias in SOURCE_AUTHOR_ALIASES[handle]:
            phrase = re.escape(normalize_creator_text(alias))
            if not phrase:
                continue
            if re.search(rf"\b{action_prefix} (?:the )?{phrase}\b", normalized):
                return True
            if re.search(rf"\bfor more(?: [a-z0-9]+){{0,6}} {action_prefix} (?:the )?{phrase}\b", normalized):
                return True
            if re.search(rf"\b{phrase}(?: [a-z0-9]+){{0,6}} follow for more\b", normalized):
                return True
    return False


def _action_targeted_full_name_cta(normalized: str, handles: Sequence[str]) -> tuple[str, ...]:
    """Resolve a full creator name only when an explicit profile action targets it.

    Peter and Griffin remain intentionally invalid aliases on their own.  The
    action requirement lets us remove ``Follow Peter Griffin`` without making
    ordinary dialogue such as ``Peter follows Griffin`` an identity match.
    """

    handle = "codewithpetergriffin"
    if handle not in handles:
        return ()
    if re.search(
        r"\b(?:follow|subscribe(?: to)?|check out|visit|find|dm|message) (?:the )?peter griffin\b",
        normalized,
    ):
        return (handle,)
    return ()


def classify_creator_cta(
    text: str,
    *,
    handles: Iterable[str] | None = None,
) -> CreatorCtaMatch:
    """Classify source-author CTA text conservatively.

    A creator CTA is actionable only when it targets a protected identity or
    uses an unambiguous first-person profile action.  Ordinary instructional
    uses of "follow" remain untouched.
    """

    normalized = normalize_creator_text(text)
    if not normalized:
        return CreatorCtaMatch(False)

    selected_handles = _resolve_handles(handles)
    matched = tuple(find_source_author_mentions(text, handles=selected_handles))

    action_targeted_full_name = _action_targeted_full_name_cta(normalized, selected_handles)
    if not matched and action_targeted_full_name:
        matched = action_targeted_full_name

    if _looks_like_instructional_follow(normalized):
        return CreatorCtaMatch(False, matched_handles=matched)

    if action_targeted_full_name or (matched and _identity_targeted_cta(normalized, matched)):
        return CreatorCtaMatch(
            True,
            reason="creator_identity_cta",
            matched_handles=matched,
            confidence=1.0,
        )

    if any(pattern.search(normalized) for pattern in _PROFILE_CTA_PATTERNS):
        reason = "creator_identity_cta" if matched else "first_person_profile_cta"
        return CreatorCtaMatch(
            True,
            reason=reason,
            matched_handles=matched,
            confidence=0.98 if matched else 0.94,
        )

    return CreatorCtaMatch(False, matched_handles=matched)


def _finite_float(value: Any, *, field: str) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Timeline span {field} must be numeric: {value!r}") from exc
    if not math.isfinite(parsed):
        raise ValueError(f"Timeline span {field} must be finite: {value!r}")
    return parsed


def _span_bounds(span: Mapping[str, Any] | Sequence[float]) -> tuple[float, float]:
    if isinstance(span, Mapping):
        start_value = span.get("start", span.get("startSec"))
        end_value = span.get("end", span.get("endSec"))
    elif isinstance(span, Sequence) and not isinstance(span, (str, bytes)) and len(span) >= 2:
        start_value, end_value = span[0], span[1]
    else:
        raise ValueError(f"Unsupported timeline span: {span!r}")
    start = _finite_float(start_value, field="start")
    end = _finite_float(end_value, field="end")
    if end <= start:
        raise ValueError(f"Timeline span end must be greater than start: {span!r}")
    return start, end


def merge_timeline_spans(
    spans: Iterable[Mapping[str, Any] | Sequence[float]],
    *,
    max_gap_sec: float = 0.35,
    pad_before_sec: float = 0.0,
    pad_after_sec: float = 0.0,
    duration_sec: float | None = None,
) -> list[dict[str, Any]]:
    """Normalize, pad, clamp, and merge timeline spans.

    Metadata used by creator detection is retained in aggregate lists so the
    resulting JSON remains auditable.
    """

    max_gap = max(0.0, float(max_gap_sec))
    pad_before = max(0.0, float(pad_before_sec))
    pad_after = max(0.0, float(pad_after_sec))
    duration = None if duration_sec is None else max(0.0, _finite_float(duration_sec, field="duration"))

    rows: list[dict[str, Any]] = []
    for raw in spans:
        start, end = _span_bounds(raw)
        start = max(0.0, start - pad_before)
        end = end + pad_after
        if duration is not None:
            start = min(duration, start)
            end = min(duration, end)
        if end <= start:
            continue
        source = dict(raw) if isinstance(raw, Mapping) else {}
        reasons = source.get("reasons") or ([source["reason"]] if source.get("reason") else [])
        texts = source.get("sourceTexts") or ([source["text"]] if source.get("text") else [])
        matched = source.get("matchedHandles") or source.get("matched_handles") or []
        rows.append(
            {
                "start": start,
                "end": end,
                "confidence": float(source.get("confidence") or 0.0),
                "reasons": [str(item) for item in reasons if str(item).strip()],
                "sourceTexts": [str(item) for item in texts if str(item).strip()],
                "matchedHandles": [str(item) for item in matched if str(item).strip()],
            }
        )
    rows.sort(key=lambda item: (item["start"], item["end"]))

    merged: list[dict[str, Any]] = []
    for row in rows:
        if not merged or row["start"] > merged[-1]["end"] + max_gap:
            merged.append(dict(row))
            continue
        current = merged[-1]
        current["end"] = max(float(current["end"]), float(row["end"]))
        current["confidence"] = max(float(current["confidence"]), float(row["confidence"]))
        for key in ("reasons", "sourceTexts", "matchedHandles"):
            current[key] = list(dict.fromkeys([*current.get(key, []), *row.get(key, [])]))

    for row in merged:
        row["start"] = round(float(row["start"]), 3)
        row["end"] = round(float(row["end"]), 3)
        row["confidence"] = round(float(row["confidence"]), 3)
    return merged


def _segment_row(
    segment: Mapping[str, Any],
    *,
    require_text: bool = True,
) -> dict[str, Any] | None:
    try:
        start = _finite_float(segment.get("start", segment.get("startSec")), field="start")
        end = _finite_float(segment.get("end", segment.get("endSec")), field="end")
    except ValueError:
        return None
    text = str(segment.get("text") or "").strip()
    if end <= start or (require_text and not text):
        return None
    return {"start": start, "end": end, "text": text, "source": segment}


def build_drop_timeline_spans(
    segments: Iterable[Mapping[str, Any]],
    *,
    handles: Iterable[str] | None = None,
    duration_sec: float | None = None,
    pad_before_sec: float = 0.12,
    pad_after_sec: float = 0.18,
    merge_gap_sec: float = 0.35,
    context_segments: int = 3,
    max_window_words: int = 24,
    max_window_sec: float = 8.0,
) -> list[dict[str, Any]]:
    """Detect CTA windows in phrase- or word-level ASR segments.

    Windows are anchored on CTA vocabulary and minimized around the anchor so
    a short end-card CTA cannot accidentally delete an entire spoken section.
    """

    rows = [row for segment in segments if (row := _segment_row(segment)) is not None]
    rows.sort(key=lambda item: (item["start"], item["end"]))
    if not rows:
        return []

    candidates: list[dict[str, Any]] = []
    selected_handles = _resolve_handles(handles)
    context = max(0, int(context_segments))

    for anchor_index, anchor in enumerate(rows):
        if not _CTA_ANCHOR_RE.search(normalize_creator_text(anchor["text"])):
            continue
        anchor_candidates: list[dict[str, Any]] = []
        first_index = max(0, anchor_index - context)
        last_index = min(len(rows), anchor_index + context + 8)
        for start_index in range(anchor_index, first_index - 1, -1):
            pieces: list[str] = []
            word_count = 0
            for end_index in range(start_index, last_index):
                if end_index > start_index and rows[end_index]["start"] - rows[end_index - 1]["end"] > 0.9:
                    break
                pieces.append(rows[end_index]["text"])
                word_count += len(rows[end_index]["text"].split())
                if word_count > max_window_words:
                    break
                if rows[end_index]["end"] - rows[start_index]["start"] > max_window_sec:
                    break
                if not (start_index <= anchor_index <= end_index):
                    continue
                window_text = " ".join(pieces)
                match = classify_creator_cta(window_text, handles=selected_handles)
                if match.contaminated:
                    anchor_candidates.append(
                        {
                            "start": rows[start_index]["start"],
                            "end": rows[end_index]["end"],
                            "text": window_text,
                            "reason": match.reason,
                            "matchedHandles": list(match.matched_handles),
                            "confidence": match.confidence,
                            "wordCount": word_count,
                            "startIndex": start_index,
                            "endIndex": end_index,
                        }
                    )
                    break

        if anchor_candidates:
            # Prefer the smallest reliable window around this CTA anchor.
            best = min(
                anchor_candidates,
                key=lambda item: (
                    float(item["end"]) - float(item["start"]),
                    int(item["wordCount"]),
                    -float(item["confidence"]),
                ),
            )
            # Word-level ASR often recognizes a CTA as soon as it sees
            # "follow me" and then emits "for more coding tips" as separate
            # segments.  Keep that grammatical tail with the cut, while
            # leaving already-complete phrase segments untouched.
            best_start_index = int(best["startIndex"])
            best_end_index = int(best["endIndex"])
            word_level = all(
                len(rows[index]["text"].split()) <= 2
                for index in range(best_start_index, best_end_index + 1)
            )
            if word_level:
                if best_start_index >= 2:
                    leading = normalize_creator_text(
                        f"{rows[best_start_index - 2]['text']} {rows[best_start_index - 1]['text']}"
                    )
                    if leading == "for more":
                        best_start_index -= 2
                tail_index = best_end_index + 1
                if tail_index < len(rows):
                    tail_lead = normalize_creator_text(rows[tail_index]["text"])
                    if tail_lead in {"for", "to", "and", "so"}:
                        added_words = 0
                        while tail_index < len(rows) and added_words < 5:
                            previous = rows[tail_index - 1]
                            current = rows[tail_index]
                            if current["start"] - previous["end"] > 0.55:
                                break
                            best_end_index = tail_index
                            added_words += len(current["text"].split())
                            if re.search(r"[.!?]\s*$", current["text"]):
                                break
                            tail_index += 1
                best["start"] = rows[best_start_index]["start"]
                best["end"] = rows[best_end_index]["end"]
                best["text"] = " ".join(
                    rows[index]["text"] for index in range(best_start_index, best_end_index + 1)
                )
            candidates.append(best)

    # Multiple words in the same CTA can act as anchors.  Retaining only
    # minimal overlapping candidates prevents their context windows from
    # progressively widening the final cut.
    minimal: list[dict[str, Any]] = []
    for candidate in sorted(
        candidates,
        key=lambda item: (float(item["end"]) - float(item["start"]), float(item["start"])),
    ):
        start, end = float(candidate["start"]), float(candidate["end"])
        if any(start >= float(existing["start"]) and end <= float(existing["end"]) for existing in minimal):
            continue
        if any(max(start, float(existing["start"])) < min(end, float(existing["end"])) for existing in minimal):
            continue
        minimal.append(candidate)

    return merge_timeline_spans(
        minimal,
        max_gap_sec=merge_gap_sec,
        pad_before_sec=pad_before_sec,
        pad_after_sec=pad_after_sec,
        duration_sec=duration_sec,
    )


def build_source_identity_spans(
    segments: Iterable[Mapping[str, Any]],
    *,
    handles: Iterable[str] | None = None,
    duration_sec: float | None = None,
    pad_before_sec: float = 0.12,
    pad_after_sec: float = 0.18,
    max_window_segments: int = 6,
    max_window_sec: float = 5.0,
) -> list[dict[str, Any]]:
    """Find exact source-author names even when ASR splits an alias into words."""

    rows = [row for segment in segments if (row := _segment_row(segment)) is not None]
    rows.sort(key=lambda item: (item["start"], item["end"]))
    selected_handles = _resolve_handles(handles)
    matches: list[dict[str, Any]] = []
    for start_index, start_row in enumerate(rows):
        pieces: list[str] = []
        for end_index in range(start_index, min(len(rows), start_index + max(1, int(max_window_segments)))):
            end_row = rows[end_index]
            if end_index > start_index and end_row["start"] - rows[end_index - 1]["end"] > 0.9:
                break
            if end_row["end"] - start_row["start"] > max_window_sec:
                break
            pieces.append(end_row["text"])
            text = " ".join(pieces)
            mentioned = find_source_author_mentions(text, handles=selected_handles)
            if not mentioned:
                continue
            matches.append(
                {
                    "start": start_row["start"],
                    "end": end_row["end"],
                    "text": text,
                    "reason": "source_creator_identity_mention",
                    "matchedHandles": mentioned,
                    "confidence": 1.0,
                }
            )
            break
    minimal: list[dict[str, Any]] = []
    for candidate in sorted(
        matches,
        key=lambda item: (float(item["end"]) - float(item["start"]), float(item["start"])),
    ):
        start, end = float(candidate["start"]), float(candidate["end"])
        if any(max(start, float(existing["start"])) < min(end, float(existing["end"])) for existing in minimal):
            continue
        minimal.append(candidate)
    return merge_timeline_spans(
        minimal,
        max_gap_sec=0.0,
        pad_before_sec=pad_before_sec,
        pad_after_sec=pad_after_sec,
        duration_sec=duration_sec,
    )


def build_creator_contamination_manifest(
    segments: Iterable[Mapping[str, Any]],
    *,
    handles: Iterable[str] | None = None,
    duration_sec: float | None = None,
) -> dict[str, Any]:
    """Build the ASR/text manifest consumed by media and visual-QA stages."""

    selected_handles = _resolve_handles(handles)
    segment_rows = list(segments)
    cta_spans = build_drop_timeline_spans(
        segment_rows,
        handles=selected_handles,
        duration_sec=duration_sec,
    )
    identity_spans = build_source_identity_spans(
        segment_rows,
        handles=selected_handles,
        duration_sec=duration_sec,
    )
    return {
        "version": 1,
        "analysisMode": "asr_identity_and_creator_cta",
        "sourceIdentity": {"handles": list(selected_handles)},
        "dropTimelineSpans": merge_timeline_spans(
            [*cta_spans, *identity_spans],
            max_gap_sec=0.35,
            duration_sec=duration_sec,
        ),
        "visualPolicy": {
            "excludeSourceCreatorProfileBroll": True,
            "excludeSourceCreatorFollowOverlays": True,
            "enforcement": "extraction_policy_and_final_visual_qa",
        },
    }


def complement_timeline_spans(
    duration_sec: float,
    cut_spans: Iterable[Mapping[str, Any] | Sequence[float]],
    *,
    min_duration_sec: float = 0.0,
) -> list[dict[str, float]]:
    """Return source intervals that remain after applying cuts."""

    duration = max(0.0, _finite_float(duration_sec, field="duration"))
    cuts = merge_timeline_spans(cut_spans, max_gap_sec=0.0, duration_sec=duration)
    minimum = max(0.0, float(min_duration_sec))
    kept: list[dict[str, float]] = []
    cursor = 0.0
    for cut in cuts:
        start, end = float(cut["start"]), float(cut["end"])
        if start - cursor >= minimum and start > cursor:
            kept.append({"start": round(cursor, 3), "end": round(start, 3)})
        cursor = max(cursor, end)
    if duration - cursor >= minimum and duration > cursor:
        kept.append({"start": round(cursor, 3), "end": round(duration, 3)})
    return kept


def remap_time_after_cuts(
    time_sec: float,
    cut_spans: Iterable[Mapping[str, Any] | Sequence[float]],
) -> float | None:
    """Map an original timestamp to the cut timeline; return None inside a cut."""

    target = _finite_float(time_sec, field="time")
    cuts = merge_timeline_spans(cut_spans, max_gap_sec=0.0)
    removed = 0.0
    for cut in cuts:
        start, end = float(cut["start"]), float(cut["end"])
        if target < start:
            break
        if start <= target < end:
            return None
        removed += end - start
    return round(target - removed, 3)


def remap_span_after_cuts(
    start_sec: float,
    end_sec: float,
    cut_spans: Iterable[Mapping[str, Any] | Sequence[float]],
) -> list[dict[str, float]]:
    """Split an original span around cuts and map each surviving piece."""

    start = _finite_float(start_sec, field="start")
    end = _finite_float(end_sec, field="end")
    if end <= start:
        return []
    cuts = merge_timeline_spans(cut_spans, max_gap_sec=0.0)
    pieces: list[dict[str, float]] = []
    cursor = start
    removed_before = 0.0

    for cut in cuts:
        cut_start, cut_end = float(cut["start"]), float(cut["end"])
        if cut_end <= start:
            removed_before += cut_end - cut_start
            continue
        if cut_start >= end:
            break
        if cursor < cut_start:
            piece_end = min(end, cut_start)
            if piece_end > cursor:
                pieces.append(
                    {
                        "originalStart": round(cursor, 3),
                        "originalEnd": round(piece_end, 3),
                        "start": round(cursor - removed_before, 3),
                        "end": round(piece_end - removed_before, 3),
                    }
                )
        cursor = max(cursor, cut_end)
        removed_before += cut_end - cut_start
        if cursor >= end:
            break

    if cursor < end:
        pieces.append(
            {
                "originalStart": round(cursor, 3),
                "originalEnd": round(end, 3),
                "start": round(cursor - removed_before, 3),
                "end": round(end - removed_before, 3),
            }
        )
    return pieces


def filter_and_remap_segments(
    segments: Iterable[Mapping[str, Any]],
    cut_spans: Iterable[Mapping[str, Any] | Sequence[float]],
    *,
    split_partial: bool = False,
) -> list[dict[str, Any]]:
    """Drop contaminated timed text and remap surviving segment timestamps.

    Text segments that partially intersect a cut are dropped by default so a
    padded CTA boundary cannot leave a word fragment.  Visual tracks may opt
    into ``split_partial=True`` to retain both clean pieces.
    """

    cuts = merge_timeline_spans(cut_spans, max_gap_sec=0.0)
    result: list[dict[str, Any]] = []
    for segment in segments:
        row = _segment_row(segment, require_text=False)
        if row is None:
            continue
        pieces = remap_span_after_cuts(row["start"], row["end"], cuts)
        if not pieces:
            continue
        original_duration = row["end"] - row["start"]
        clean_duration = sum(piece["originalEnd"] - piece["originalStart"] for piece in pieces)
        partially_cut = clean_duration < original_duration - 1e-6
        if partially_cut and not split_partial:
            continue
        chosen = pieces if split_partial else pieces[:1]
        for piece in chosen:
            updated = dict(segment)
            updated["start"] = piece["start"]
            updated["end"] = piece["end"]
            updated.pop("startSec", None)
            updated.pop("endSec", None)
            result.append(updated)
    return result


def assert_no_forbidden_source_author_mentions(
    text: str,
    *,
    handles: Iterable[str] | None = None,
    context: str = "publishable text",
) -> None:
    """Hard-fail when any protected source-author handle or safe alias leaks."""

    matches = find_source_author_mentions(text, handles=handles)
    if matches:
        joined = ", ".join(f"@{handle}" for handle in matches)
        raise CreatorContaminationError(f"{context} contains forbidden source-author identity: {joined}")


def assert_segments_have_no_forbidden_source_author_mentions(
    segments: Iterable[Mapping[str, Any]],
    *,
    handles: Iterable[str] | None = None,
    context: str = "subtitle track",
) -> None:
    """Hard-fail a final subtitle/ASR track containing protected identities."""

    source_segments = list(segments)
    for segment in source_segments:
        assert_no_forbidden_source_author_mentions(
            str(segment.get("text") or ""), handles=handles, context=context
        )

    # ASR may split a handle across adjacent word-level segments. Search the
    # same bounded temporal neighborhood as the cutter; joining the entire
    # transcript would create false aliases from unrelated words minutes apart.
    rows = [row for segment in source_segments if (row := _segment_row(segment)) is not None]
    rows.sort(key=lambda item: (item["start"], item["end"]))
    for start_index, start_row in enumerate(rows):
        pieces = [start_row["text"]]
        for end_index in range(start_index + 1, min(len(rows), start_index + 6)):
            current = rows[end_index]
            previous = rows[end_index - 1]
            if current["start"] - previous["end"] > 0.9:
                break
            if current["end"] - start_row["start"] > 5.0:
                break
            pieces.append(current["text"])
            assert_no_forbidden_source_author_mentions(
                " ".join(pieces), handles=handles, context=context
            )


__all__ = [
    "CREATOR_VISUAL_ISSUE_TYPES",
    "CreatorContaminationError",
    "CreatorCtaMatch",
    "SOURCE_AUTHOR_ALIASES",
    "SOURCE_AUTHOR_HANDLES",
    "assert_no_forbidden_source_author_mentions",
    "assert_segments_have_no_forbidden_source_author_mentions",
    "build_creator_contamination_manifest",
    "build_drop_timeline_spans",
    "build_source_identity_spans",
    "classify_creator_cta",
    "complement_timeline_spans",
    "filter_and_remap_segments",
    "find_source_author_mentions",
    "merge_timeline_spans",
    "normalize_creator_text",
    "normalize_creator_visual_issue_type",
    "remap_span_after_cuts",
    "remap_time_after_cuts",
    "text_has_creator_visual_identity_leak",
]
