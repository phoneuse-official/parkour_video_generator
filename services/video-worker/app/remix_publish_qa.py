"""Independent, hash-bound publish QA for completed Remix artifacts.

Extraction QA answers whether source material was isolated correctly.  This
gate reviews the actual delivered MP4 (including captions, characters and
audio) and deliberately keeps a missing/provider-fallback verdict unscored.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from uuid import uuid4

from .config import PROVEN_LLM_MAX_REQUESTS
from .hard_ads import probe_video
from .remix_ai_policy import publish_qa_ai_enabled
from .video_case_loop import chat_completion, extract_json, video_content


REMIX_PUBLISH_QA_VERSION = 1
REMIX_PUBLISH_QA_REPORT = "remix_publish_qa.json"
REMIX_PUBLISH_QA_REVIEW = "remix_publish_qa_review.mp4"
REMIX_PUBLISH_QA_MIN_SCORE = 85

_ISSUE_TYPES = {
    "broll_mismatch",
    "generic_visual",
    "caption_unreadable",
    "caption_blocking",
    "hook_weak",
    "cta_missing",
    "cta_unclear",
    "audio_desync",
    "background_distracting",
    "brand_mismatch",
    "other",
}
_ISSUE_ACTIONS = {
    "replace_broll",
    "rewrite_line",
    "adjust_captions",
    "adjust_music",
    "manual_review",
    "none",
}
_CHECK_KEYS = (
    "hookClearIn2s",
    "scriptMatchesVisuals",
    "captionsReadable",
    "ctaVisible",
    "brandSafe",
    "musicNotOverpowering",
    "backgroundNotDistracting",
    "looksPublishReady",
)


def _row_value(row: Any, key: str, default: Any = None) -> Any:
    try:
        if key in row.keys():
            return row[key]
    except Exception:
        pass
    if isinstance(row, dict):
        return row.get(key, default)
    return default


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _stable_binding(path: Path) -> dict[str, object]:
    before = path.stat()
    if not path.is_file() or path.is_symlink() or before.st_size <= 0:
        raise RuntimeError("Remix publish QA final artifact is not a regular non-empty file.")
    digest = _sha256(path)
    after = path.stat()
    identity_before = (
        before.st_dev,
        before.st_ino,
        before.st_size,
        before.st_mtime_ns,
        before.st_ctime_ns,
    )
    identity_after = (
        after.st_dev,
        after.st_ino,
        after.st_size,
        after.st_mtime_ns,
        after.st_ctime_ns,
    )
    if identity_before != identity_after:
        raise RuntimeError("Remix publish QA final artifact changed while it was hashed.")
    media = probe_video(path)
    duration = float(media.get("durationSec") or 0.0)
    if (
        not math.isfinite(duration)
        or duration <= 0.0
        or int(media.get("width") or 0) <= 0
        or int(media.get("height") or 0) <= int(media.get("width") or 0)
        or not bool(media.get("hasAudio"))
    ):
        raise RuntimeError("Remix publish QA requires a decodable vertical video with audio.")
    return {
        "finalSha256": digest,
        "finalBytes": int(after.st_size),
        "finalDurationSec": round(duration, 3),
    }


def _binding_matches(left: object, right: dict[str, object]) -> bool:
    if not isinstance(left, dict):
        return False
    try:
        return (
            str(left.get("finalSha256") or "") == str(right["finalSha256"])
            and int(left.get("finalBytes") or 0) == int(right["finalBytes"])
            and abs(float(left.get("finalDurationSec") or 0.0) - float(right["finalDurationSec"]))
            <= 0.15
        )
    except (TypeError, ValueError):
        return False


def _selected_characters(row: Any) -> list[str]:
    raw = _row_value(row, "selected_character_ids", "[]")
    if isinstance(raw, list):
        values = raw
    else:
        try:
            values = json.loads(str(raw or "[]"))
        except (TypeError, ValueError):
            values = []
    if not isinstance(values, list):
        return []
    return [str(value).strip() for value in values if str(value).strip()]


def _contract_binding(row: Any) -> dict[str, object]:
    return {
        "jobId": str(_row_value(row, "id", "") or "").strip(),
        "selectedCharacterIds": _selected_characters(row),
        "hardAdId": str(_row_value(row, "hard_ad_id", "") or "").strip() or None,
    }


def _prepare_review(final_path: Path, work_dir: Path, binding: dict[str, object]) -> Path:
    review = work_dir / REMIX_PUBLISH_QA_REVIEW
    sidecar = review.with_suffix(".json")
    try:
        cached = json.loads(sidecar.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        cached = None
    if review.is_file() and _binding_matches(cached, binding):
        review_probe = probe_video(review)
        if (
            review_probe.get("hasAudio")
            and float(review_probe.get("durationSec") or 0.0)
            + 0.2
            >= float(binding["finalDurationSec"])
        ):
            return review

    temporary = work_dir / f".{REMIX_PUBLISH_QA_REVIEW}.{uuid4().hex}.tmp.mp4"
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-i",
                str(final_path),
                "-vf",
                "scale=360:-2:flags=lanczos",
                "-r",
                "15",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "32",
                "-c:a",
                "aac",
                "-b:a",
                "64k",
                "-movflags",
                "+faststart",
                str(temporary),
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=max(120, int(float(binding["finalDurationSec"]) * 4)),
        )
        review_probe = probe_video(temporary)
        if (
            not review_probe.get("hasAudio")
            or float(review_probe.get("durationSec") or 0.0)
            + 0.2
            < float(binding["finalDurationSec"])
        ):
            raise RuntimeError("Remix publish QA review proxy is incomplete or has no audio.")
        os.replace(temporary, review)
        sidecar.write_text(
            json.dumps(binding, sort_keys=True, indent=2) + "\n",
            encoding="utf-8",
        )
        return review
    finally:
        temporary.unlink(missing_ok=True)


def _prompt(row: Any, binding: dict[str, object]) -> str:
    characters = _selected_characters(row)
    hard_ad_id = str(_row_value(row, "hard_ad_id", "") or "").strip()
    hard_ad_rule = (
        f"A first-party hard-ad section is expected and must clearly match {hard_ad_id}."
        if hard_ad_id
        else "No hard ad is configured; do not require a CTA or product-ad section."
    )
    return (
        "You are the independent FINAL publish QA reviewer for a rendered vertical Remix short. "
        f"Review the complete {binding['finalDurationSec']} second video, including its audio. "
        "The continuous Minecraft/parkour gameplay is an intentional retention background and is not a defect. "
        "Peter and Stewie are intentional foreground characters. Source B-roll appears as panels above the gameplay. "
        f"Expected character assets: {json.dumps(characters)}. {hard_ad_rule} "
        "Fail or request repair for blank/green/broken frames; leaked source-template gameplay, captions, characters, "
        "creator handles or watermarks inside source panels; missing or badly cropped source material; unreadable, "
        "mistimed or duplicated captions; incorrect Peter identity; silent, clipped, distorted or visibly desynchronized "
        "speech; incomplete ending; or any other visible delivery defect. Judge the opening hook for clarity within two "
        "seconds. For a no-hard-ad Remix, cta_visible means the absence of a CTA is appropriate and must be true. "
        "Return strict JSON only with exactly this shape: "
        '{"publish_score":100,"decision":"pass|repair|fail","summary":"short",'
        '"issues":[{"start_sec":0.0,"end_sec":0.0,"type":"broll_mismatch|generic_visual|caption_unreadable|caption_blocking|hook_weak|cta_missing|cta_unclear|audio_desync|brand_mismatch|other","severity":"low|medium|high","evidence":"specific visible or audible evidence","suggested_action":"replace_broll|rewrite_line|adjust_captions|adjust_music|manual_review|none"}],'
        '"checks":{"hook_clear_in_2s":true,"script_matches_visuals":true,"captions_readable":true,"cta_visible":true,"brand_safe":true,"music_not_overpowering":true,"background_not_distracting":true,"looks_publish_ready":true}}. '
        "A pass requires an empty issues array, every check true, and publish_score at least 85."
    )


def _normalize_payload(payload: object) -> dict[str, object]:
    if not isinstance(payload, dict):
        raise RuntimeError("Remix publish QA provider returned a non-object payload.")
    decision = str(payload.get("decision") or "").strip().lower()
    if decision not in {"pass", "repair", "fail"}:
        raise RuntimeError("Remix publish QA provider returned an invalid decision.")
    try:
        score = int(round(float(payload.get("publish_score"))))
    except (TypeError, ValueError):
        raise RuntimeError("Remix publish QA provider returned an invalid score.") from None
    if score < 0 or score > 100:
        raise RuntimeError("Remix publish QA provider score is out of range.")
    raw_issues = payload.get("issues")
    raw_checks = payload.get("checks")
    if not isinstance(raw_issues, list) or not isinstance(raw_checks, dict):
        raise RuntimeError("Remix publish QA provider omitted issues or checks.")
    checks: dict[str, bool] = {}
    wire_checks = {
        "hookClearIn2s": "hook_clear_in_2s",
        "scriptMatchesVisuals": "script_matches_visuals",
        "captionsReadable": "captions_readable",
        "ctaVisible": "cta_visible",
        "brandSafe": "brand_safe",
        "musicNotOverpowering": "music_not_overpowering",
        "backgroundNotDistracting": "background_not_distracting",
        "looksPublishReady": "looks_publish_ready",
    }
    for output_key, wire_key in wire_checks.items():
        value = raw_checks.get(wire_key)
        if not isinstance(value, bool):
            raise RuntimeError(f"Remix publish QA check {wire_key} is missing or non-boolean.")
        checks[output_key] = value
    issues: list[dict[str, object]] = []
    for raw in raw_issues[:64]:
        if not isinstance(raw, dict):
            raise RuntimeError("Remix publish QA issue is not an object.")
        issue_type = str(raw.get("type") or "other").strip().lower()
        severity = str(raw.get("severity") or "medium").strip().lower()
        action = str(raw.get("suggested_action") or "manual_review").strip().lower()
        if issue_type not in _ISSUE_TYPES:
            issue_type = "other"
        if severity not in {"low", "medium", "high"}:
            severity = "medium"
        if action not in _ISSUE_ACTIONS:
            action = "manual_review"
        try:
            start = max(0.0, float(raw.get("start_sec") or 0.0))
            end = max(start, float(raw.get("end_sec") or start))
        except (TypeError, ValueError):
            raise RuntimeError("Remix publish QA issue has invalid timestamps.") from None
        if not math.isfinite(start) or not math.isfinite(end):
            raise RuntimeError("Remix publish QA issue has non-finite timestamps.")
        issues.append(
            {
                "startSec": round(start, 3),
                "endSec": round(end, 3),
                "type": issue_type,
                "severity": severity,
                "evidence": str(raw.get("evidence") or "Unspecified publish issue.")[:800],
                "suggestedAction": action,
            }
        )
    local_pass = (
        decision == "pass"
        and score >= REMIX_PUBLISH_QA_MIN_SCORE
        and not issues
        and all(checks[key] for key in _CHECK_KEYS)
    )
    if decision == "pass" and not local_pass:
        decision = "repair"
    return {
        "publishScore": score,
        "decision": decision,
        "summary": str(payload.get("summary") or "")[:1200],
        "issues": issues,
        "checks": checks,
    }


def remix_publish_qa_snapshot(
    row: Any,
    *,
    reviewer: Callable[..., str] = chat_completion,
) -> dict[str, object] | None:
    """Return a cached/current report or run one fail-closed provider review."""

    if str(_row_value(row, "pipeline", "") or "").strip().lower() == "exclusive":
        return None
    if not publish_qa_ai_enabled():
        return None
    final_value = str(_row_value(row, "final_path", "") or "").strip()
    work_value = str(_row_value(row, "work_dir", "") or "").strip()
    if not final_value or not work_value:
        return None
    final_path = Path(final_value)
    work_dir = Path(work_value)
    if not final_path.is_file() or not work_dir.is_dir():
        return None
    binding = _stable_binding(final_path)
    report_path = work_dir / REMIX_PUBLISH_QA_REPORT
    try:
        cached = json.loads(report_path.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        cached = None
    if (
        isinstance(cached, dict)
        and int(cached.get("version") or 0) == REMIX_PUBLISH_QA_VERSION
        and _binding_matches(cached.get("artifactBinding"), binding)
        and cached.get("contractBinding") == _contract_binding(row)
        and cached.get("status") == "completed"
    ):
        return cached

    base = {
        "version": REMIX_PUBLISH_QA_VERSION,
        "reportPath": str(report_path.resolve()),
        "artifactBinding": binding,
        "contractBinding": _contract_binding(row),
        "reviewedAt": _now_iso(),
    }
    try:
        review_path = _prepare_review(final_path, work_dir, binding)
        models = [
            name.strip()
            for name in os.getenv(
                "REMIX_PUBLISH_QA_MODELS",
                "gemini-3-flash-preview,gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview",
            ).split(",")
            if name.strip()
        ]
        content = [
            {"type": "text", "text": _prompt(row, binding)},
            {"type": "text", "text": "Reference: the complete final rendered Remix video with audio."},
            video_content(review_path, api_base=os.getenv("HEYTOKEN_API_BASE", "")),
        ]
        raw = reviewer(
            content,
            os.getenv("HEYTOKEN_API_BASE", ""),
            os.getenv("HEYTOKEN_API_KEY", ""),
            models,
            timeout_sec=120,
            max_attempts=1,
            temperature=0.0,
            stage="publish_qa",
            usage_path=work_dir / "llm_usage.jsonl",
            budget_path=work_dir / ".llm_request_budget.json",
            max_requests=PROVEN_LLM_MAX_REQUESTS,
        )
        normalized = _normalize_payload(extract_json(raw))
        if _stable_binding(final_path) != binding:
            raise RuntimeError("Remix final artifact changed during publish QA.")
        report = {
            **base,
            "status": "completed",
            "providerReview": True,
            "fallback": False,
            **normalized,
        }
    except Exception as exc:
        report = {
            **base,
            "status": "error",
            "providerReview": False,
            "fallback": False,
            "reason": str(exc)[:1200],
            "issues": [],
        }
    temporary = report_path.with_name(f".{report_path.name}.{uuid4().hex}.tmp")
    try:
        temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(temporary, report_path)
    finally:
        temporary.unlink(missing_ok=True)
    return report
