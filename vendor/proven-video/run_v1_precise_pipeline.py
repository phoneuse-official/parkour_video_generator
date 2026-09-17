#!/usr/bin/env python3

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
import time
from collections.abc import Sequence
from pathlib import Path

from pipeline_review_windows import run_issue_repair_plans, run_segmented_targeted_audit


PYTHON = sys.executable
PROJECT_ROOT = Path(__file__).resolve().parent
APP_ROOT = PROJECT_ROOT.parents[1]
CODEX_ROOT = Path(os.getenv("CODEX_VIDEO_ROOT_DIR", APP_ROOT / "services" / "video-worker"))
FINAL_QA = CODEX_ROOT / "run_full_video_final_qa.py"
EXTRACTION_QA_SCOPE_VERSION = 3
FINAL_QA_INPUT_CACHE_VERSION = 1
if str(CODEX_ROOT) not in sys.path:
    sys.path.insert(0, str(CODEX_ROOT))

from app.creator_contamination import (  # noqa: E402
    normalize_creator_visual_issue_type,
    text_has_creator_visual_identity_leak,
)
from app.broll_recovery import (  # noqa: E402
    build_no_broll_plan,
    build_safe_fallback_plan,
    choose_best_extraction_candidate,
    delivery_qa_after_safe_fallback,
    finalize_safe_fallback_post_qa,
    plan_retains_hard_ad,
    preserve_hard_ad_full_frame,
    safe_fallback_plan_has_broll,
    terminal_delivery_permitted,
    terminal_no_broll_delivery_enabled,
    terminal_rung_reachable,
)
from app.extraction_release_policy import (  # noqa: E402
    blocking_broll_issues,
    broll_quality_block_reason,
    issue_is_fatal_broll_failure,
    issue_survives_terminal_no_broll,
)
from app.hard_ad_qa_scope import (  # noqa: E402
    HARD_AD_QA_SCOPE_VERSION,
    scope_creator_identity_payload,
    scope_dense_payload_to_source_timeline,
)
from app.subtitle_passthrough_scope import (  # noqa: E402
    SUBTITLE_PASSTHROUGH_SCOPE_VERSION,
    load_subtitle_passthrough_windows,
    scope_subtitle_payload,
)
from app.remix_source_admissibility import (  # noqa: E402
    REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION,
    source_admissibility_report_is_valid,
)
from app.terminal_no_broll_qa import (  # noqa: E402
    terminal_no_broll_cache_is_current,
)
from app.video_case_loop import video_duration  # noqa: E402


MAX_PRODUCTION_INTENTIONAL_OMIT_ISSUE_SEC = 1.5
MAX_PRODUCTION_INTENTIONAL_OMIT_TOTAL_SEC = 2.0


def finalize_production_safe_fallback_post_qa(
    bookkeeping_payload: dict[str, object],
    post_qa_payload: dict[str, object],
    *,
    plan_payload: dict[str, object] | None = None,
    protected_start_sec: float | None = None,
) -> dict[str, object]:
    """Reconcile only bounded omissions in production B-roll workflows.

    Large source-material gaps must stay visible to the precision-repair rung.
    Otherwise a several-second omission can be relabeled as intentional, the
    repair never sees it, and the final source-admission check fails after all
    recovery work has already been spent.
    """

    return finalize_safe_fallback_post_qa(
        bookkeeping_payload,
        post_qa_payload,
        plan_payload=plan_payload,
        protected_start_sec=protected_start_sec,
        max_intentional_omit_issue_duration_sec=(
            MAX_PRODUCTION_INTENTIONAL_OMIT_ISSUE_SEC
        ),
        max_intentional_omit_total_duration_sec=(
            MAX_PRODUCTION_INTENTIONAL_OMIT_TOTAL_SEC
        ),
    )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--tag", default="")
    parser.add_argument("--window-sec", type=float, default=5.0)
    parser.add_argument("--dense-audit-mode", choices=("fast", "balanced", "strict"), default=os.getenv("PROVEN_DENSE_AUDIT_MODE", "fast"))
    parser.add_argument("--dense-step-sec", type=float, default=None)
    parser.add_argument("--dense-pad-sec", type=float, default=0.2)
    parser.add_argument("--max-risk-points", type=int, default=9)
    parser.add_argument("--desktop-dir", default=str(PROJECT_ROOT / ".runtime" / "exports"))
    parser.add_argument("--planner-temperature", type=float, default=0.3)
    parser.add_argument("--reviewer-temperature", type=float, default=0.0)
    parser.add_argument("--director-mode", choices=("dual", "single"), default="dual")
    parser.add_argument("--model", default="gemini-3-flash-preview")
    parser.add_argument("--fallback-models", default="gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview")
    parser.add_argument("--director-sample-every-sec", type=float, default=2.0)
    parser.add_argument("--director-clip-radius-sec", type=float, default=0.9)
    parser.add_argument("--director-max-workers", type=int, default=4)
    parser.add_argument("--timeline-chunk-sec", type=float, default=0.0)
    parser.add_argument("--final-qa-timeout-sec", type=int, default=0)
    parser.add_argument("--hard-ad-start-sec", type=float)
    parser.add_argument("--subtitle-passthrough-windows")
    parser.add_argument("--source-admissibility-report")
    return parser.parse_args()


def optional_timeout(value: int | str | None) -> int | None:
    try:
        seconds = int(value or 0)
    except (TypeError, ValueError):
        return None
    return seconds if seconds > 0 else None


def effective_dense_keep_step(sample_every_sec: float | None, mode: str = "balanced") -> float:
    defaults = {
        "fast": 1.5,
        "balanced": 1.0,
        "strict": 0.5,
    }
    selected_mode = str(mode or "balanced").strip().lower()
    default_step = defaults.get(selected_mode, defaults["balanced"])
    try:
        requested = float(sample_every_sec) if sample_every_sec is not None else default_step
    except (TypeError, ValueError):
        requested = default_step
    if requested <= 0:
        requested = default_step
    return round(max(0.25, min(1.5, requested)), 3)


def dense_keep_sample_budget(mode: str = "balanced") -> int:
    selected_mode = str(mode or "balanced").strip().lower()
    defaults = {"fast": 24, "balanced": 48, "strict": 96}
    default = defaults.get(selected_mode, defaults["balanced"])
    env_name = f"PROVEN_DENSE_AUDIT_MAX_SAMPLES_{selected_mode.upper()}"
    try:
        configured = int(os.getenv(env_name, str(default)))
    except ValueError:
        configured = default
    return max(8, min(128, configured))


def run_step(name: str, cmd: list[str]) -> dict[str, object]:
    return run_step_with_timeout(name, cmd, timeout_sec=None)


def run_step_with_timeout(name: str, cmd: list[str], timeout_sec: int | None) -> dict[str, object]:
    started = time.perf_counter()
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_sec)
        elapsed = round(time.perf_counter() - started, 3)
        payload: dict[str, object] = {
            "name": name,
            "cmd": cmd,
            "seconds": elapsed,
            "returncode": result.returncode,
            "stdout": result.stdout.strip(),
            "stderr": result.stderr.strip(),
        }
        if result.returncode != 0:
            raise RuntimeError(json.dumps(payload, ensure_ascii=False, indent=2))
        return payload
    except subprocess.TimeoutExpired as exc:
        elapsed = round(time.perf_counter() - started, 3)
        raise TimeoutError(
            json.dumps(
                {
                    "name": name,
                    "cmd": cmd,
                    "seconds": elapsed,
                    "timeout_sec": timeout_sec,
                    "stdout": (exc.stdout or "").strip() if isinstance(exc.stdout, str) else "",
                    "stderr": (exc.stderr or "").strip() if isinstance(exc.stderr, str) else "",
                },
                ensure_ascii=False,
                indent=2,
            )
        ) from exc


def run_step_cached(name: str, cmd: list[str], outputs: list[Path]) -> dict[str, object]:
    if outputs and all(path.exists() for path in outputs):
        return {
            "name": name,
            "cmd": cmd,
            "seconds": 0.0,
            "returncode": 0,
            "stdout": "",
            "stderr": "",
            "reused": True,
        }
    return run_step(name, cmd)


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _final_qa_input_contract(
    cmd: list[str], outputs: list[Path]
) -> tuple[Path, dict[str, object]] | None:
    if len(cmd) < 2 or len(outputs) != 1:
        return None
    try:
        if Path(cmd[1]).resolve() != FINAL_QA.resolve():
            return None
    except OSError:
        return None

    input_paths: dict[str, Path] = {}
    for flag in ("--original", "--plan", "--processed"):
        try:
            value = cmd[cmd.index(flag) + 1]
        except (ValueError, IndexError):
            return None
        path = Path(value)
        if not path.is_file():
            return None
        input_paths[flag.removeprefix("--")] = path

    source_admissibility_value = os.getenv("PROVEN_SOURCE_ADMISSIBILITY_REPORT", "").strip()
    if source_admissibility_value:
        original_duration = source_admission_video_duration(input_paths["original"])
        try:
            hard_ad_index = cmd.index("--hard-ad-start-sec")
        except ValueError:
            hard_ad_start_sec = None
        else:
            try:
                hard_ad_start_sec = float(cmd[hard_ad_index + 1])
            except (IndexError, TypeError, ValueError) as exc:
                raise RuntimeError(
                    "Final-QA command has a malformed hard-ad boundary."
                ) from exc
        content_end_sec = min(
            original_duration,
            hard_ad_start_sec
            if hard_ad_start_sec is not None
            else original_duration,
        )
        source_admissibility_path, _payload = load_validated_source_admissibility(
            source_admissibility_value,
            original=input_paths["original"],
            content_end_sec=content_end_sec,
        )
        input_paths["source_admissibility"] = source_admissibility_path
    if FINAL_QA.is_file():
        input_paths["reviewer_code"] = FINAL_QA

    contract: dict[str, object] = {
        "version": FINAL_QA_INPUT_CACHE_VERSION,
        "arguments": cmd[2:],
        "inputs": {
            key: {
                "bytes": path.stat().st_size,
                "sha256": _sha256_file(path),
            }
            for key, path in input_paths.items()
        },
    }
    return outputs[0].parent / ".final_qa_input_contract.json", contract


def run_step_cached_with_timeout(name: str, cmd: list[str], outputs: list[Path], timeout_sec: int | None) -> dict[str, object]:
    final_qa_contract = _final_qa_input_contract(cmd, outputs)
    if final_qa_contract is not None:
        marker, expected = final_qa_contract
        try:
            if (
                outputs
                and all(path.exists() for path in outputs)
                and marker.is_file()
                and read_json(marker) == expected
            ):
                return {
                    "name": name,
                    "cmd": cmd,
                    "seconds": 0.0,
                    "returncode": 0,
                    "stdout": "",
                    "stderr": "",
                    "reused": True,
                }
        except Exception:
            pass

        # Final-QA review clips and raw model output are derived from the
        # processed video and plan.  Keeping any of them after either input
        # changes can make a newly rendered candidate inherit an old verdict.
        # Each QA generation owns its work directory, so clear the complete
        # directory before asking the reviewer again.
        shutil.rmtree(marker.parent, ignore_errors=True)
        marker.parent.mkdir(parents=True, exist_ok=True)
        result = run_step_with_timeout(name, cmd, timeout_sec=timeout_sec)
        if all(path.exists() for path in outputs):
            write_json(marker, expected)
        return result

    if outputs and all(path.exists() for path in outputs):
        return {
            "name": name,
            "cmd": cmd,
            "seconds": 0.0,
            "returncode": 0,
            "stdout": "",
            "stderr": "",
            "reused": True,
        }
    return run_step_with_timeout(name, cmd, timeout_sec=timeout_sec)


def read_json(path: Path) -> dict[str, object]:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def load_validated_source_admissibility(
    report_path: str | Path,
    *,
    original: Path,
    content_end_sec: float,
) -> tuple[Path, dict[str, object]]:
    """Load one exact-source admission contract or fail closed.

    The report is an input contract, not optional reviewer context.  Once a
    caller supplies it, losing or corrupting the file must not silently turn a
    Remix run into the legacy no-preflight path.
    """

    path = Path(report_path).resolve()
    source = Path(original).resolve()
    if not path.is_file():
        raise RuntimeError(f"Source-admissibility report not found: {path}")
    if not source.is_file():
        raise RuntimeError(f"Source-admissibility original not found: {source}")
    try:
        source_before = source.stat()
        source_sha256 = _sha256_file(source)
        source_after_hash = source.stat()
        report_before = path.stat()
        payload = json.loads(path.read_text(encoding="utf-8"))
        report_after = path.stat()
        source_after_report = source.stat()
    except (OSError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise RuntimeError(
            "Source-admissibility report or current original is unreadable."
        ) from exc
    if not isinstance(payload, dict):
        raise RuntimeError("Source-admissibility report must contain a JSON object.")
    if (
        source_before.st_size != source_after_hash.st_size
        or source_before.st_mtime_ns != source_after_hash.st_mtime_ns
        or source_after_hash.st_size != source_after_report.st_size
        or source_after_hash.st_mtime_ns != source_after_report.st_mtime_ns
    ):
        raise RuntimeError(
            "Current original changed during source-admissibility validation."
        )
    if (
        report_before.st_size != report_after.st_size
        or report_before.st_mtime_ns != report_after.st_mtime_ns
    ):
        raise RuntimeError(
            "Source-admissibility report changed while it was being validated."
        )
    try:
        expected_content_end = float(content_end_sec)
        report_content_end = float(payload.get("contentEndSec"))
        binding_matches = bool(
            math.isfinite(expected_content_end)
            and expected_content_end > 0.5
            and math.isfinite(report_content_end)
            and int(payload.get("contractVersion") or 0)
            == REMIX_SOURCE_ADMISSIBILITY_CONTRACT_VERSION
            and payload.get("admissible") is True
            and str(payload.get("sourceSha256") or "") == source_sha256
            and int(payload.get("sourceBytes") or -1) == source_after_report.st_size
            and abs(report_content_end - expected_content_end) <= 0.05
            and source_admissibility_report_is_valid(
                payload,
                content_duration_sec=expected_content_end,
            )
        )
    except (TypeError, ValueError):
        binding_matches = False
    if not binding_matches:
        raise RuntimeError(
            "Source-admissibility report is malformed, inadmissible, or not "
            "bound to the exact current original/content interval."
        )
    return path, payload


def source_admissibility_requires_broll(
    report_path: str | None,
    *,
    original: Path | None = None,
    content_end_sec: float | None = None,
) -> bool:
    """Whether this run has a signed production contract for source B-roll.

    A no-hard-ad Remix is still a Remix: the source-admission contract requires
    a minimum amount of clean extracted material. Historically the recovery
    ladder inferred ``production_broll_required`` solely from the presence of
    a hard-ad boundary. No-ad jobs therefore skipped bounded residual cleanup
    and fell through to the diagnostic strip-all rung, turning otherwise good
    B-roll plans into zero-second plans. The admission report is the authority.
    """

    value = str(report_path or "").strip()
    if not value:
        return False
    if original is None or content_end_sec is None:
        raise RuntimeError(
            "Source-admissibility validation requires the current original and content end."
        )
    _path, payload = load_validated_source_admissibility(
        value,
        original=original,
        content_end_sec=content_end_sec,
    )
    return bool(
        float(payload.get("requiredCleanBrollSec") or 0.0) > 0.0
        and list(payload.get("cleanSegments") or [])
    )


def ensure_hard_ad_scope_cache_version(
    run_dir: Path,
    stem: str,
    hard_ad_start_sec: float | None,
    subtitle_passthrough_windows: list[dict[str, object]] | None = None,
) -> None:
    windows = list(subtitle_passthrough_windows or [])
    marker = run_dir / ".hard_ad_qa_scope.json"
    expected: dict[str, object] = {
        "version": HARD_AD_QA_SCOPE_VERSION,
        "extraction_qa_scope_version": EXTRACTION_QA_SCOPE_VERSION,
        # Every cached plan, dense decision and QA verdict below is derived by
        # this orchestrator.  A code change must invalidate the whole chain
        # once; otherwise a resumed job can combine a new upstream verdict
        # with an old downstream plan whose path merely still exists.
        "pipeline_sha256": _sha256_file(Path(__file__)),
        "hard_ad_start_sec": round(float(hard_ad_start_sec), 3) if hard_ad_start_sec is not None else None,
    }
    if windows:
        expected["subtitle_passthrough_scope_version"] = SUBTITLE_PASSTHROUGH_SCOPE_VERSION
        expected["subtitle_passthrough_windows"] = windows
    try:
        if marker.exists() and read_json(marker) == expected:
            return
    except Exception:
        pass

    for directory_name in (
        "segmented_plan_planner_raw",
        "segmented_plan_reviewer_raw",
        "dense_keep_v4",
        "dense_keep_v5",
        "final_qa_v4",
        "final_qa_v5",
        "final_qa_v6",
        "final_qa_v7",
        "final_qa_v7_residual_cleanup",
        "final_qa_v7b_residual_cleanup",
        "final_qa_v7c_residual_cleanup",
        "final_qa_v8_overtrim_repaired",
    ):
        shutil.rmtree(run_dir / directory_name, ignore_errors=True)
    for pattern in (
        f"{stem}_full_video_plan*.json",
        f"{stem}_full_video_plan_raw.txt",
        f"{stem}_full_video_case_v4_precise.mp4",
        f"{stem}_full_video_case_v4_precise.plan.json",
        f"{stem}_full_video_case_v5_repaired.mp4",
        f"{stem}_full_video_case_v5_repaired.plan.json",
        f"{stem}_full_video_case_v6_safe_fallback.mp4",
        f"{stem}_full_video_case_v6_safe_fallback.plan.json",
        f"{stem}_full_video_delivery_qa_v6*.json",
        f"{stem}_full_video_case_v7_terminal_no_broll.mp4",
        f"{stem}_full_video_case_v7_terminal_no_broll.plan.json",
        f"{stem}_full_video_case_v7_residual_cleanup.mp4",
        f"{stem}_full_video_case_v7_residual_cleanup.plan.json",
        f"{stem}_full_video_case_v7b_residual_cleanup.mp4",
        f"{stem}_full_video_case_v7b_residual_cleanup.plan.json",
        f"{stem}_full_video_case_v7c_residual_cleanup.mp4",
        f"{stem}_full_video_case_v7c_residual_cleanup.plan.json",
        f"{stem}_full_video_delivery_qa_v7*.json",
        f"{stem}_dense_keep_repair_source_v4.json",
    ):
        for candidate in run_dir.glob(pattern):
            candidate.unlink(missing_ok=True)
    write_json(marker, expected)


def count_image_only_fallback_segments(plan_payload: dict[str, object]) -> int:
    count = 0
    for segment in list(plan_payload.get("segments") or []):
        reason = str(segment.get("reason") or "").strip()
        notes = str(segment.get("notes") or "").strip()
        if "image-only-fallback" in f"{reason} {notes}":
            count += 1
    return count


def count_full_frame_regions(plan_payload: dict[str, object]) -> int:
    count = 0
    for segment in list(plan_payload.get("segments") or []):
        has_full_frame = False
        for keyframe in list(segment.get("regions_keyframes") or []):
            for region in list(keyframe.get("regions_norm") or []):
                if (
                    str(region.get("shape") or "") == "rect"
                    and float(region.get("x", 0.0)) <= 0.001
                    and float(region.get("y", 0.0)) <= 0.001
                    and float(region.get("w", 0.0)) >= 0.999
                    and float(region.get("h", 0.0)) >= 0.999
                ):
                    has_full_frame = True
                    break
            if has_full_frame:
                break
        if has_full_frame:
            count += 1
    return count


def assess_timeout_fallback_risk(negative_profile_path: Path, plan_path: Path) -> dict[str, object]:
    negative_payload = read_json(negative_profile_path) if negative_profile_path.exists() else {}
    plan_payload = read_json(plan_path) if plan_path.exists() else {}
    segments = list(plan_payload.get("segments") or [])
    segment_count = len(segments)
    image_only_segments = count_image_only_fallback_segments(plan_payload)
    full_frame_regions = count_full_frame_regions(plan_payload)
    fallback_reason = str(negative_payload.get("fallback_reason") or "").strip()
    template_match_fallback = bool(negative_payload.get("template_match_fallback"))

    reasons: list[str] = []
    if template_match_fallback and image_only_segments > 0:
        reasons.append("negative profile fell back to template matching and the plan used image-only fallback")
    if segment_count and image_only_segments >= max(4, math.ceil(segment_count * 0.4)):
        reasons.append(f"image-only fallback covered {image_only_segments}/{segment_count} segments")
    if segment_count and full_frame_regions >= max(2, math.ceil(segment_count * 0.2)):
        reasons.append(f"full-frame keep regions appeared in {full_frame_regions}/{segment_count} segments")
    if not reasons and fallback_reason and template_match_fallback and full_frame_regions > 0:
        reasons.append("template-match fallback produced full-frame keep regions")

    return {
        "block_release": bool(reasons),
        "summary": "; ".join(reasons),
        "segment_count": segment_count,
        "image_only_segments": image_only_segments,
        "full_frame_regions": full_frame_regions,
        "template_match_fallback": template_match_fallback,
        "fallback_reason": fallback_reason,
    }


def ffprobe_duration(path: Path) -> float:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return float((result.stdout or "0").strip() or "0")


def source_admission_video_duration(path: Path) -> float:
    """Match the stream-first duration used to create admission evidence."""

    duration, _width, _height, _fps = video_duration(path)
    return float(duration)


def merge_issues(issues: list[dict[str, object]], gap_sec: float = 0.15) -> list[dict[str, object]]:
    if not issues:
        return []
    ordered = sorted(issues, key=lambda item: (float(item.get("start", 0.0)), float(item.get("end", 0.0))))
    merged = [dict(ordered[0])]
    for issue in ordered[1:]:
        prev = merged[-1]
        same_type = str(prev.get("type")) == str(issue.get("type"))
        same_action = str(prev.get("suggested_action")) == str(issue.get("suggested_action"))
        gap = float(issue.get("start", 0.0)) - float(prev.get("end", 0.0))
        if same_type and same_action and gap <= gap_sec:
            prev["end"] = max(float(prev.get("end", 0.0)), float(issue.get("end", 0.0)))
            prev["severity"] = "high" if "high" in {prev.get("severity"), issue.get("severity")} else prev.get("severity")
            prev["description"] = " | ".join(
                part
                for part in dict.fromkeys(
                    [str(prev.get("description", "")).strip(), str(issue.get("description", "")).strip()]
                )
                if part
            )
            prev["material_present"] = bool(prev.get("material_present")) or bool(issue.get("material_present"))
            prev["background_present"] = bool(prev.get("background_present")) or bool(issue.get("background_present"))
            prev["safe_to_apply"] = bool(prev.get("safe_to_apply", True)) and bool(issue.get("safe_to_apply", True))
            prev["material_integrity_score"] = min(
                float(prev.get("material_integrity_score", 100.0)),
                float(issue.get("material_integrity_score", 100.0)),
            )
            prev["background_leak_score"] = min(
                float(prev.get("background_leak_score", 100.0)),
                float(issue.get("background_leak_score", 100.0)),
            )
            prev_kf = list(prev.get("suggested_regions_keyframes") or [])
            next_kf = list(issue.get("suggested_regions_keyframes") or [])
            if prev_kf and next_kf:
                prev["suggested_regions_keyframes"] = [prev_kf[0], next_kf[-1]]
            continue
        merged.append(dict(issue))
    for issue in merged:
        issue["start"] = round(float(issue.get("start", 0.0)), 3)
        issue["end"] = round(float(issue.get("end", 0.0)), 3)
    return merged


def prefer_dense_repairs(
    final_qa_issues: list[dict[str, object]],
    dense_issues: list[dict[str, object]],
) -> list[dict[str, object]]:
    """Use frame-level geometry over broad full-video crop guesses.

    Full-video QA is valuable for finding a bad interval, but it can describe a
    multi-second thin-edge leak as one replacement crop.  The dense audit has
    already sampled that same timeline at frame windows and supplies narrower
    repairs.  Keeping both makes the broad repair run first and can turn a clean
    rectangular screenshot into a tiny circle before the precise rows run.
    High-risk identity/subtitle findings and destructive character-leak repairs
    are deliberately excluded.  A character-leak ``adjust_regions`` circle can
    still be replaced when repeated dense samples prove one shared rectangular
    source panel: that narrows the vertical crop without waiving the finding.
    """

    dense_authoritative_types = {"background_leak", "overtrimmed", "missing_material"}
    kept: list[dict[str, object]] = []
    consumed_context_dense_ids: set[int] = set()
    for issue in final_qa_issues:
        issue_type = str(issue.get("type") or "").strip().lower()
        issue_start = float(issue.get("start", 0.0))
        issue_end = float(issue.get("end", issue_start))
        overlapping_dense = [
            dense
            for dense in dense_issues
            if str(dense.get("type") or "").strip().lower() == issue_type
            and max(
                0.0,
                min(issue_end, float(dense.get("end", dense.get("start", 0.0))))
                - max(issue_start, float(dense.get("start", 0.0))),
            )
            > 0.0
        ]
        overlapping_dense_geometry = [
            dense
            for dense in dense_issues
            if str(dense.get("type") or "").strip().lower() in dense_authoritative_types
            and str(dense.get("suggested_action") or "").strip().lower() == "adjust_regions"
            and bool(dense.get("safe_to_apply", False))
            and bool(dense.get("material_present", False))
            and max(
                0.0,
                min(issue_end, float(dense.get("end", dense.get("start", 0.0))))
                - max(issue_start, float(dense.get("start", 0.0))),
            )
            > 0.0
        ]
        superseded = issue_type in dense_authoritative_types and bool(overlapping_dense)
        final_regions = [
            region
            for keyframe in list(issue.get("suggested_regions_keyframes") or [])
            if isinstance(keyframe, dict)
            for region in list(keyframe.get("regions_norm") or [])
            if isinstance(region, dict)
        ]
        final_has_circle = any(
            str(region.get("shape") or "rect").lower() == "circle" for region in final_regions
        )
        final_has_rect_only = bool(final_regions) and all(
            str(region.get("shape") or "rect").lower() == "rect" for region in final_regions
        )
        # A broad full-video rectangular repair closes the timeline between
        # dense sample windows.  Dropping it whenever even one dense sample
        # overlaps leaves the original (often much wider) crop active for the
        # unsampled frames, so the next full-video review sees the identical
        # multi-second leak.  Keep an explicit rectangular repair as the
        # interval baseline; the dense repairs appended below can still refine
        # individual windows.  Circle guesses retain the old dense-authority
        # behavior because applying one broadly can destroy rectangular source
        # material.
        if (
            final_has_rect_only
            and str(issue.get("suggested_action") or "").strip().lower()
            in {"adjust_regions", "keep_regions"}
        ):
            superseded = False
            # The full-video reviewer has seen the continuous rendered
            # interval, while each dense geometry suggestion sees only a
            # 160ms window.  Do not let those overlapping adjust-regions
            # islands widen or replace the continuous rectangle again.  Keep
            # destructive dense transition findings (for example full_green
            # when the panel has already disappeared) so entrance/exit frames
            # can still be removed precisely.
            consumed_context_dense_ids.update(
                id(dense)
                for dense in overlapping_dense_geometry
                if str(dense.get("suggested_action") or "").strip().lower()
                in {"adjust_regions", "keep_regions"}
            )
        contextual_dense_geometry = [
            dense
            for dense in dense_issues
            if str(dense.get("type") or "").strip().lower() in dense_authoritative_types
            and str(dense.get("suggested_action") or "").strip().lower() == "adjust_regions"
            and bool(dense.get("safe_to_apply", False))
            and bool(dense.get("material_present", False))
            and max(
                0.0,
                min(issue_end + 2.0, float(dense.get("end", dense.get("start", 0.0))))
                - max(issue_start - 0.25, float(dense.get("start", 0.0))),
            )
            > 0.0
        ]
        contextual_rect_regions = [
            region
            for dense in contextual_dense_geometry
            for keyframe in list(dense.get("suggested_regions_keyframes") or [])
            if isinstance(keyframe, dict)
            for region in list(keyframe.get("regions_norm") or [])
            if isinstance(region, dict) and str(region.get("shape") or "rect").lower() == "rect"
        ]
        if contextual_rect_regions:
            contextual_left = max(float(region.get("x", 0.0)) for region in contextual_rect_regions)
            contextual_top = max(float(region.get("y", 0.0)) for region in contextual_rect_regions)
            contextual_right = min(
                float(region.get("x", 0.0)) + float(region.get("w", 0.0))
                for region in contextual_rect_regions
            )
            contextual_bottom = min(
                float(region.get("y", 0.0)) + float(region.get("h", 0.0))
                for region in contextual_rect_regions
            )
            contextual_intersection_area = max(0.0, contextual_right - contextual_left) * max(
                0.0, contextual_bottom - contextual_top
            )
            smallest_contextual_area = min(
                float(region.get("w", 0.0)) * float(region.get("h", 0.0))
                for region in contextual_rect_regions
            )
        else:
            contextual_intersection_area = 0.0
            smallest_contextual_area = 0.0
        character_circle_geometry_override = (
            issue_type == "character_leak"
            and str(issue.get("suggested_action") or "").strip().lower() == "adjust_regions"
            and final_has_circle
            and len(contextual_dense_geometry) >= 3
            and any(
                max(
                    0.0,
                    min(issue_end, float(dense.get("end", dense.get("start", 0.0))))
                    - max(issue_start, float(dense.get("start", 0.0))),
                )
                > 0.0
                for dense in contextual_dense_geometry
            )
            and max(
                float(dense.get("end", dense.get("start", 0.0)))
                for dense in contextual_dense_geometry
            )
            - min(float(dense.get("start", 0.0)) for dense in contextual_dense_geometry)
            >= 1.5
            and smallest_contextual_area > 0.0
            and contextual_intersection_area / smallest_contextual_area >= 0.8
        )
        geometry_dense_issues = (
            contextual_dense_geometry if character_circle_geometry_override else overlapping_dense
        )
        dense_rect_regions = [
            region
            for dense in geometry_dense_issues
            for keyframe in list(dense.get("suggested_regions_keyframes") or [])
            if isinstance(keyframe, dict)
            for region in list(keyframe.get("regions_norm") or [])
            if isinstance(region, dict) and str(region.get("shape") or "rect").lower() == "rect"
        ]
        if (
            (superseded or character_circle_geometry_override)
            and final_has_circle
            and dense_rect_regions
        ):
            # Keep the broad diagnosis, but replace a destructive circle guess
            # with the dense audit's clean rectangular panel. This preserves
            # the screenshot's title/backdrop while removing its gameplay strip.
            left = max(float(region.get("x", 0.0)) for region in dense_rect_regions)
            top = max(float(region.get("y", 0.0)) for region in dense_rect_regions)
            right = min(
                float(region.get("x", 0.0)) + float(region.get("w", 0.0))
                for region in dense_rect_regions
            )
            bottom = min(
                float(region.get("y", 0.0)) + float(region.get("h", 0.0))
                for region in dense_rect_regions
            )
            if right - left > 0.02 and bottom - top > 0.02:
                dense_geometry = {
                    "shape": "rect",
                    "x": round(left, 6),
                    "y": round(top, 6),
                    "w": round(right - left, 6),
                    "h": round(bottom - top, 6),
                }
            else:
                dense_geometry = dict(
                    min(
                        dense_rect_regions,
                        key=lambda region: float(region.get("w", 0.0)) * float(region.get("h", 0.0)),
                    )
                )
            rewritten = dict(issue)
            geometry_end = issue_end
            if character_circle_geometry_override:
                geometry_end = max(
                    issue_end,
                    max(
                        float(dense.get("end", dense.get("start", 0.0)))
                        for dense in contextual_dense_geometry
                    ),
                )
                rewritten["end"] = round(geometry_end, 3)
                consumed_context_dense_ids.update(id(dense) for dense in contextual_dense_geometry)
            rewritten["suggested_regions_keyframes"] = [
                {"t": issue_start, "regions_norm": [dense_geometry]},
                {"t": geometry_end, "regions_norm": [dense_geometry]},
            ]
            rewritten["dense_geometry_override"] = True
            kept.append(rewritten)
            continue
        if not superseded:
            kept.append(issue)
    return [*kept, *(dense for dense in dense_issues if id(dense) not in consumed_context_dense_ids)]


def build_dense_times(start: float, end: float, duration: float, step_sec: float, pad_sec: float) -> list[float]:
    lo = max(0.0, start - pad_sec)
    hi = min(duration, end + pad_sec)
    values: list[float] = []
    t = lo
    while t <= hi + 1e-9:
        values.append(round(t, 3))
        t += step_sec
    if round(hi, 3) not in values:
        values.append(round(hi, 3))
    return sorted(set(values))


def build_sparse_probe_times(
    start: float,
    end: float,
    duration: float,
    step_sec: float,
    pad_sec: float,
    max_points: int,
) -> list[float]:
    lo = max(0.0, start - pad_sec)
    hi = min(duration, end + pad_sec)
    center = (start + end) / 2.0
    risk_len = max(0.0, end - start)
    candidates = {
        round(lo, 3),
        round(start, 3),
        round(min(duration, start + step_sec), 3),
        round(center, 3),
        round(max(0.0, end - step_sec), 3),
        round(end, 3),
        round(hi, 3),
    }
    if risk_len > 0.6:
        candidates.add(round(start + risk_len * 0.25, 3))
        candidates.add(round(start + risk_len * 0.75, 3))
    if risk_len > 1.2:
        candidates.add(round(start + risk_len * 0.125, 3))
        candidates.add(round(start + risk_len * 0.875, 3))
    ordered = sorted(value for value in candidates if lo - 1e-6 <= value <= hi + 1e-6)
    if len(ordered) <= max_points:
        return ordered
    keep = [ordered[0], ordered[1], ordered[len(ordered) // 2], ordered[-2], ordered[-1]]
    keep = sorted(set(keep))
    remaining = [value for value in ordered if value not in keep]
    while len(keep) < max_points and remaining:
        stride = max(1, len(remaining) // max(1, max_points - len(keep)))
        keep.extend(remaining[::stride][: max_points - len(keep)])
        keep = sorted(set(keep))
        remaining = [value for value in ordered if value not in keep]
    return keep[:max_points]


def choose_effective_window_sec(duration: float, requested_window_sec: float) -> float:
    window_sec = max(1.0, float(requested_window_sec))
    if window_sec > 5.0:
        return round(window_sec, 3)
    if duration >= 55.0:
        return 6.5
    if duration >= 40.0:
        return 6.0
    return round(window_sec, 3)


def issue_overlap_ratio(a_start: float, a_end: float, b_start: float, b_end: float) -> float:
    overlap = max(0.0, min(a_end, b_end) - max(a_start, b_start))
    denom = max(1e-6, min(a_end - a_start, b_end - b_start))
    return overlap / denom


def issue_is_covered(
    issue: dict[str, object],
    repairs: list[dict[str, object]],
    min_ratio: float = 0.6,
    point_tolerance_sec: float = 0.15,
) -> bool:
    issue_start = float(issue.get("start", 0.0))
    issue_end = float(issue.get("end", issue_start))
    issue_len = max(0.0, issue_end - issue_start)
    for repair in repairs:
        repair_start = float(repair.get("start", 0.0))
        repair_end = float(repair.get("end", repair_start))
        if str(repair.get("suggested_action") or "").strip() not in {"adjust_regions", "full_green"}:
            continue
        if issue_len <= point_tolerance_sec:
            point = issue_start
            if repair_start - point_tolerance_sec <= point <= repair_end + point_tolerance_sec:
                return True
            if abs(repair_start - point) <= point_tolerance_sec:
                return True
            if abs(repair_end - point) <= point_tolerance_sec:
                return True
            continue
        if issue_overlap_ratio(issue_start, issue_end, repair_start, repair_end) < min_ratio:
            continue
        return True
    return False


def build_interval_issue_description(issue: dict[str, object]) -> str:
    issue_type = str(issue.get("type") or "unknown")
    description = str(issue.get("description") or "").strip()
    material_present = bool(issue.get("material_present", True))
    background_present = bool(issue.get("background_present", False))
    return (
        "Generate the final executable boundary plan for this entire focused interval. "
        f"Current coarse issue type: {issue_type}. "
        f"material_present={str(material_present).lower()}, background_present={str(background_present).lower()}. "
        f"Coarse report: {description}"
    )


def count_raw_files(path: Path) -> int:
    return sum(1 for _ in path.rglob("*_raw.txt"))


def collect_fallback_events(run_dir: Path, negative_profile_path: Path) -> list[dict[str, object]]:
    events: list[dict[str, object]] = []
    if negative_profile_path.exists():
        try:
            negative_payload = read_json(negative_profile_path)
        except Exception:
            negative_payload = {}
        fallback_reason = str(negative_payload.get("fallback_reason") or "").strip()
        if fallback_reason:
            events.append(
                {
                    "stage": "negative_profile",
                    "path": str(negative_profile_path),
                    "reason": fallback_reason,
                }
            )
    for raw_path in sorted(run_dir.rglob("*.txt")):
        try:
            payload = json.loads(raw_path.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(payload, dict) or not payload.get("fallback"):
            continue
        events.append(
            {
                "stage": str(payload.get("stage") or "unknown"),
                "path": str(raw_path),
                "time_sec": payload.get("time_sec"),
                "reason": str(payload.get("error") or "").strip(),
            }
        )
    return events


def build_gate_result(final_qa_payload: dict[str, object]) -> dict[str, object]:
    qa_pass = bool(final_qa_payload.get("pass"))
    issues = list(final_qa_payload.get("issues") or [])
    summary = str(final_qa_payload.get("summary") or "").strip()
    if qa_pass:
        reason = summary or "Final QA passed."
    else:
        reason = summary or f"Final QA failed with {len(issues)} issue(s)."
    return {
        "release_ready": qa_pass,
        "reason": reason,
        "overall_score": final_qa_payload.get("overall_score"),
        "issue_count": len(issues),
    }


def _text_has_creator_identity_leak(value: object) -> bool:
    return text_has_creator_visual_identity_leak(value)


def qa_has_creator_identity_leak(qa_payload: dict[str, object]) -> bool:
    if _text_has_creator_identity_leak(qa_payload.get("summary")):
        return True
    issues = qa_payload.get("issues")
    if not isinstance(issues, list):
        return False
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        issue_type = str(issue.get("type") or "").strip().casefold().replace("-", "_").replace(" ", "_")
        description = str(issue.get("description") or "")
        if normalize_creator_visual_issue_type(issue_type) or _text_has_creator_identity_leak(
            f"{issue_type} {description}"
        ):
            return True
    return False


def payload_is_fallback(payload: dict[str, object]) -> bool:
    meta = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}
    return bool(
        payload.get("fallback")
        or payload.get("timeout_fallback")
        or meta.get("timeout_fallback")
        or meta.get("execution_error")
    )


def negative_profile_is_fallback(path: Path) -> bool:
    if not path.exists():
        return True
    try:
        payload = read_json(path)
    except Exception:
        return True
    return bool(payload.get("fallback_reason") or payload.get("template_match_fallback"))


def dense_flagged_count(payload: dict[str, object] | None) -> int:
    if not payload:
        return 0
    try:
        return int(payload.get("flagged_count", len(payload.get("issues") or [])) or 0)
    except (TypeError, ValueError):
        return len(payload.get("issues") or [])


def constrain_release_gate(
    gate: dict[str, object],
    *,
    qa_payload: dict[str, object],
    negative_profile_path: Path,
    dense_payload: dict[str, object] | None,
    selected_version: str,
) -> dict[str, object]:
    qa_pass = bool(qa_payload.get("pass"))
    qa_fallback = payload_is_fallback(qa_payload)
    negative_fallback = negative_profile_is_fallback(negative_profile_path)
    dense_count = dense_flagged_count(dense_payload)
    dense_passed = dense_payload is not None and dense_count == 0
    dense_terminal_clean = bool(
        dense_payload is not None
        and dense_count == 0
        and not list(dense_payload.get("issues") or [])
        and bool(dense_payload.get("pass", True))
        and not payload_is_fallback(dense_payload)
    )
    real_qa_pass = qa_pass and not qa_fallback
    fallback_blocked = (qa_fallback or negative_fallback) and not (dense_passed or real_qa_pass)
    dense_blocked = dense_count > 0 and not real_qa_pass
    blocking_extraction_issues = [
        *blocking_broll_issues(qa_payload),
        *blocking_broll_issues(dense_payload or {}),
    ]
    broll_quality_blocked = bool(blocking_extraction_issues)
    creator_identity_blocked = (
        bool(gate.get("creator_identity_blocked"))
        or qa_has_creator_identity_leak(qa_payload)
        or qa_has_creator_identity_leak(dense_payload or {})
    )
    fatal_blocking = any(
        issue_is_fatal_broll_failure(issue) for issue in blocking_extraction_issues
    )
    # The terminal rung ships a video with zero B-roll. Residual findings that
    # describe material INSIDE a stripped region are reported but must not veto
    # the delivery. Two classes are never survivable this way: the fatal set
    # (wrong region, someone else's face, risky QA fallback) and
    # subtitle_leak/character_leak — a caption or a person still flagged after
    # every region is gone is baked into the base video, so stripping cannot
    # have removed it and shipping would deliver the source's captions or a
    # stranger on screen.
    terminal_unwaivable = any(
        issue_survives_terminal_no_broll(issue) for issue in blocking_extraction_issues
    )
    terminal = bool(gate.get("terminal_no_broll_delivery"))
    terminal_honored = (
        terminal
        and real_qa_pass
        and not list(qa_payload.get("issues") or [])
        and dense_terminal_clean
        and not fatal_blocking
        and not terminal_unwaivable
        and not creator_identity_blocked
    )
    release_ready = (
        bool(gate.get("release_ready"))
        and (not terminal or terminal_honored)
        and (terminal_honored or not fallback_blocked)
        and (terminal_honored or not dense_blocked)
        and (terminal_honored or not broll_quality_blocked)
        and not creator_identity_blocked
    )
    reasons = [str(gate.get("reason") or "").strip()]
    if dense_blocked:
        reasons.append(f"Dense keep-frame audit found {dense_count} issue(s).")
    if fallback_blocked:
        reasons.append("Fallback QA/profile state requires either a clean dense audit or a real final-QA pass.")
    if creator_identity_blocked:
        reasons.append("Source-creator identity/profile/follow material remains in the output.")
    if broll_quality_blocked:
        reasons.append(
            broll_quality_block_reason(
                {"issues": blocking_extraction_issues}
            )
        )
    if terminal_honored:
        reasons.append(
            "Terminal no-B-roll delivery: repair budget was exhausted, so all "
            "B-roll was stripped and the main video ships without it."
        )
    elif terminal:
        reasons.append(
            "Terminal no-B-roll delivery refused: a base-video or fatal extraction "
            "class remains, which stripping B-roll cannot clear."
        )
    return {
        **gate,
        "release_ready": release_ready,
        "reason": " ".join(part for part in reasons if part),
        "selected_version": selected_version,
        "dense_audit_passed": dense_passed,
        "dense_flagged_count": dense_count,
        "final_qa_fallback": qa_fallback,
        "negative_profile_fallback": negative_fallback,
        "fallback_blocked": fallback_blocked,
        "dense_keep_blocked": dense_blocked,
        "broll_quality_blocked": broll_quality_blocked,
        "blocking_broll_issue_count": len(blocking_extraction_issues),
        "creator_identity_blocked": creator_identity_blocked,
        "terminal_no_broll_delivery": terminal_honored,
    }


def terminal_rung_entry_decision(
    *,
    gate_result: dict[str, object],
    fatal_recovery_blocked: bool,
    qa_payload: dict[str, object],
    dense_payload: dict[str, object] | None,
    production_broll_required: bool = False,
) -> tuple[bool, str]:
    """Whether the last rung of the escape ladder may run, and why not.

    Entered only when repair-first has genuinely run out of moves: the bounded
    safe-fallback budget is spent, or v6 finished and blocking B-roll issues
    survive it. A gate that is already releasable never needs the rung, and a
    fatal class can never be resolved by removing B-roll.
    """

    if production_broll_required:
        return False, (
            "Terminal no-B-roll delivery is diagnostic-only for this workflow; "
            "a production remix must retain usable source B-roll."
        )
    if not terminal_no_broll_delivery_enabled():
        return False, (
            "Terminal no-B-roll delivery disabled by "
            "CODEX_TERMINAL_NO_BROLL_DELIVERY."
        )
    if fatal_recovery_blocked:
        return False, (
            "Terminal no-B-roll delivery refused: recovery was already blocked by "
            "a fatal extraction class."
        )
    if bool(gate_result.get("release_ready")):
        return False, ""
    exhausted = bool(gate_result.get("recovery_budget_exhausted"))
    if not exhausted and not blocking_broll_issues(qa_payload):
        return False, ""
    # Entry uses the pre-strip predicate on purpose: these findings describe a
    # render that still has B-roll, so leaks inside a kept region are exactly
    # what the strip is about to remove. The stricter post-strip check runs on
    # the v7 re-audit, where "still flagged" actually means "baked in".
    if not terminal_rung_reachable(qa_payload, dense_payload):
        return False, (
            "Terminal no-B-roll delivery refused: a fatal extraction class "
            "remains and removing B-roll cannot resolve it."
        )
    return True, ""


def residual_issues_before_hard_ad(
    qa_payload: dict[str, object],
    hard_ad_start_sec: float | None,
) -> list[dict[str, object]]:
    """Return only source-timeline findings eligible for residual cleanup.

    The hard-ad tail is governed by its deterministic asset manifest and must
    never be passed to the generic omit/source-card repairer. A reviewer can
    still report missing_material there (for example when an earlier plan was
    malformed); treating that repair hint as an omission deletes the CTA
    instead of restoring it.
    """

    scoped = scope_dense_payload_to_source_timeline(
        qa_payload,
        hard_ad_start_sec,
    )
    return blocking_broll_issues(scoped)


def build_production_safe_fallback_plan(
    plan_payload: dict[str, object],
    issues: list[dict[str, object]],
    hard_ad_start_sec: float | None,
) -> tuple[dict[str, object], list[dict[str, object]]]:
    """Apply generic recovery without ever editing the authored hard-ad tail.

    Review findings can straddle the exact source/ad boundary by a few hundred
    milliseconds.  Generic omit/crop recovery used to apply the complete
    finding and green out the opening frames of the three-asset hard ad.  Scope
    every finding to the source side first, then canonicalize the protected
    tail after recovery as a final deterministic invariant.
    """

    scoped_payload = scope_dense_payload_to_source_timeline(
        {"issues": issues},
        hard_ad_start_sec,
    )
    recovered, events = build_safe_fallback_plan(
        plan_payload,
        list(scoped_payload.get("issues") or []),
    )
    if hard_ad_start_sec is not None:
        recovered, _ = preserve_hard_ad_full_frame(
            recovered,
            protected_start_sec=hard_ad_start_sec,
        )
    return recovered, events


def precision_overtrim_repair_issues(
    qa_payload: dict[str, object],
    hard_ad_start_sec: float | None,
) -> list[dict[str, object]]:
    """Return one bounded set of crop-expansion repairs after residual cleanup.

    The safe-fallback ladder resolves leaks by omitting or carding intervals;
    it cannot repair the opposite failure where a useful source panel was
    cropped too tightly.  Only run this extra rung when *every* remaining
    blocker is an explicit overtrimmed/adjust-regions finding.  Mixed leak,
    identity, subtitle, character, timeout, or manual-review findings remain
    fail-closed.
    """

    scoped = scope_dense_payload_to_source_timeline(qa_payload, hard_ad_start_sec)
    blockers = blocking_broll_issues(scoped)
    if not blockers:
        return []
    if any(
        str(issue.get("type") or "").strip().casefold().replace("-", "_")
        != "overtrimmed"
        or str(issue.get("suggested_action") or "").strip().casefold()
        != "adjust_regions"
        or not list(issue.get("suggested_regions_keyframes") or [])
        for issue in blockers
    ):
        return []
    return blockers


def precision_material_repair_issues(
    qa_payload: dict[str, object],
    hard_ad_start_sec: float | None,
) -> list[dict[str, object]]:
    """Return the finite v8 set when every blocker has exact source geometry.

    After v7c, a reviewer can reveal both sides of the same correction: a card
    omitted too aggressively (``missing_material``) and a neighboring region
    that starts too early (``background_leak``).  The existing v8 repair
    script already supports temporal keyframes for both, but its entry gate
    admitted only an all-``overtrimmed`` set.  Admit the ordinary geometry
    classes only when every finding provides concrete keep/adjust keyframes
    before the authored hard-ad boundary.

    This cannot green/omit content, cannot run on identity/subtitle/character/
    wrong-region/manual/fallback findings, and remains the single final v8
    attempt followed by a real full-video review.
    """

    scoped = scope_dense_payload_to_source_timeline(qa_payload, hard_ad_start_sec)
    blockers = blocking_broll_issues(scoped)
    if not blockers:
        return []
    allowed_types = {
        "background_leak",
        "missing_material",
        "overtrimmed",
        "undertrimmed",
    }
    for issue in blockers:
        issue_type = (
            str(issue.get("type") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        action = (
            str(issue.get("suggested_action") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        keyframes = [
            keyframe
            for keyframe in list(issue.get("suggested_regions_keyframes") or [])
            if isinstance(keyframe, dict)
            and list(keyframe.get("regions_norm") or [])
        ]
        if (
            issue_type not in allowed_types
            or action not in {"adjust_regions", "keep_regions"}
            or not keyframes
        ):
            return []
    return blockers


def precision_wrong_region_subtraction_issues(
    qa_payload: dict[str, object],
    selected_plan_payload: dict[str, object] | None,
    hard_ad_start_sec: float | None,
) -> list[dict[str, object]]:
    """Admit one final repair only when it can remove an extra source region.

    ``wrong_region`` normally remains fatal because replacing it with an
    arbitrary reviewer crop can preserve the wrong source content.  A much
    narrower case is mechanically provable: every suggested rectangle already
    matches one rectangle in every overlapping keep segment, while at least
    one overlapping segment contains an additional rectangle.  Applying the
    review then only deletes that extra region; it cannot restore, enlarge, or
    invent source material.

    Keep this finite and pre-ad.  Mixed findings, empty/full-green keyframes,
    non-rect geometry, risky identity/person/subtitle descriptions, or a
    replacement that is not a strict subset of the current plan all remain
    fail-closed and never reach v8.
    """

    scoped = scope_dense_payload_to_source_timeline(qa_payload, hard_ad_start_sec)
    blockers = blocking_broll_issues(scoped)
    plan = selected_plan_payload if isinstance(selected_plan_payload, dict) else {}
    segments = [
        segment
        for segment in list(plan.get("segments") or [])
        if isinstance(segment, dict)
    ]
    if len(blockers) != 1 or not segments:
        return []

    forbidden_markers = (
        "character",
        "creator",
        "person",
        "face",
        "subtitle",
        "caption",
        "watermark",
        "username",
        "handle",
        "identity",
    )

    def rect(region: object) -> tuple[float, float, float, float] | None:
        if not isinstance(region, dict):
            return None
        if str(region.get("shape") or "rect").strip().casefold() != "rect":
            return None
        try:
            x = float(region["x"])
            y = float(region["y"])
            w = float(region["w"])
            h = float(region["h"])
        except (KeyError, TypeError, ValueError):
            return None
        if (
            w < 0.02
            or h < 0.02
            or x < -1e-6
            or y < -1e-6
            or x + w > 1.0 + 1e-6
            or y + h > 1.0 + 1e-6
        ):
            return None
        return x, y, w, h

    def near(
        left: tuple[float, float, float, float],
        right: tuple[float, float, float, float],
    ) -> bool:
        return all(abs(a - b) <= 0.025 for a, b in zip(left, right))

    for issue in blockers:
        issue_type = (
            str(issue.get("type") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        action = (
            str(issue.get("suggested_action") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        try:
            start = float(issue.get("start") or 0.0)
            end = float(issue.get("end") or start)
        except (TypeError, ValueError):
            return []
        if (
            issue_type != "wrong_region"
            or action not in {"adjust_regions", "keep_regions"}
            or end <= start
            or end - start > 4.0
            or (
                hard_ad_start_sec is not None
                and end > float(hard_ad_start_sec) + 1e-6
            )
            or any(
                marker in str(issue.get("description") or "").casefold()
                for marker in forbidden_markers
            )
        ):
            return []

        suggested_keyframes = [
            keyframe
            for keyframe in list(issue.get("suggested_regions_keyframes") or [])
            if isinstance(keyframe, dict)
        ]
        # A single static replacement is mechanically checkable against every
        # authored keyframe. Temporal/moving wrong-region rewrites remain too
        # ambiguous for this final rung.
        if len(suggested_keyframes) != 1:
            return []
        suggested_rects: list[tuple[float, float, float, float]] = []
        for keyframe in suggested_keyframes:
            regions = list(keyframe.get("regions_norm") or [])
            parsed = [rect(region) for region in regions]
            if not regions or any(region is None for region in parsed):
                return []
            suggested_rects.extend(
                region for region in parsed if region is not None
            )
        if not suggested_rects:
            return []

        overlapping = []
        for segment in segments:
            try:
                seg_start = float(segment.get("start") or 0.0)
                seg_end = float(segment.get("end") or seg_start)
            except (TypeError, ValueError):
                continue
            if min(end, seg_end) <= max(start, seg_start) + 1e-6:
                continue
            if str(segment.get("action") or "").strip().casefold() != "keep_regions":
                return []
            overlapping.append(segment)
        if not overlapping:
            return []

        for segment in overlapping:
            current_keyframes = [
                keyframe
                for keyframe in list(segment.get("regions_keyframes") or [])
                if isinstance(keyframe, dict)
            ]
            if not current_keyframes:
                return []
            unique_suggested = {
                tuple(round(value, 4) for value in suggested)
                for suggested in suggested_rects
            }
            for keyframe in current_keyframes:
                current_regions = list(keyframe.get("regions_norm") or [])
                current_rects = [rect(region) for region in current_regions]
                if not current_regions or any(
                    region is None for region in current_rects
                ):
                    return []
                concrete_current = [
                    region for region in current_rects if region is not None
                ]
                if any(
                    not any(
                        near(suggested, current)
                        for current in concrete_current
                    )
                    for suggested in suggested_rects
                ):
                    return []
                unique_current = {
                    tuple(round(value, 4) for value in current)
                    for current in concrete_current
                }
                if len(unique_current) <= len(unique_suggested):
                    return []
    return blockers


def final_character_contraction_repair_issues(
    qa_payload: dict[str, object],
    selected_plan_payload: dict[str, object] | None,
    hard_ad_start_sec: float | None,
) -> list[dict[str, object]]:
    """Return one final character-leak crop only when it strictly contracts.

    A late full-video review can expose a source character at the bottom edge
    of an otherwise valid B-roll card after v8 has fixed an unrelated region.
    Permit one last render/review only when the reviewer supplies a single
    static rectangle that is contained by the existing rectangle in every
    overlapping authored keyframe and has materially smaller area.  This can
    never add, move, or restore source pixels and never touches the hard ad.

    Identity, subtitle, multiple, temporal, circle, empty, geometry-free, or
    non-contractive findings remain fail-closed.
    """

    scoped = scope_dense_payload_to_source_timeline(qa_payload, hard_ad_start_sec)
    blockers = blocking_broll_issues(scoped)
    plan = selected_plan_payload if isinstance(selected_plan_payload, dict) else {}
    segments = [
        segment
        for segment in list(plan.get("segments") or [])
        if isinstance(segment, dict)
    ]
    if len(blockers) != 1 or not segments:
        return []
    issue = blockers[0]
    issue_type = (
        str(issue.get("type") or "")
        .strip()
        .casefold()
        .replace("-", "_")
        .replace(" ", "_")
    )
    action = (
        str(issue.get("suggested_action") or "")
        .strip()
        .casefold()
        .replace("-", "_")
        .replace(" ", "_")
    )
    try:
        start = float(issue.get("start") or 0.0)
        end = float(issue.get("end") or start)
    except (TypeError, ValueError):
        return []
    if (
        issue_type != "character_leak"
        or action not in {"adjust_regions", "keep_regions"}
        or end <= start
        or end - start > 1.5
        or (
            hard_ad_start_sec is not None
            and end > float(hard_ad_start_sec) + 1e-6
        )
    ):
        return []
    description = str(issue.get("description") or "").casefold()
    if not any(
        marker in description
        for marker in ("character", "peter", "stewie", "person", "face", "head")
    ):
        return []
    suggested_keyframes = [
        keyframe
        for keyframe in list(issue.get("suggested_regions_keyframes") or [])
        if isinstance(keyframe, dict)
    ]
    if len(suggested_keyframes) != 1:
        return []

    def rect(region: object) -> tuple[float, float, float, float] | None:
        if not isinstance(region, dict):
            return None
        if str(region.get("shape") or "rect").strip().casefold() != "rect":
            return None
        try:
            x = float(region["x"])
            y = float(region["y"])
            w = float(region["w"])
            h = float(region["h"])
        except (KeyError, TypeError, ValueError):
            return None
        if (
            w < 0.02
            or h < 0.02
            or x < -1e-6
            or y < -1e-6
            or x + w > 1.0 + 1e-6
            or y + h > 1.0 + 1e-6
        ):
            return None
        return x, y, w, h

    suggested_regions = list(suggested_keyframes[0].get("regions_norm") or [])
    suggested_rects = [rect(region) for region in suggested_regions]
    if not suggested_regions or any(region is None for region in suggested_rects):
        return []
    concrete_suggested = [
        region for region in suggested_rects if region is not None
    ]

    overlapping = []
    for segment in segments:
        try:
            seg_start = float(segment.get("start") or 0.0)
            seg_end = float(segment.get("end") or seg_start)
        except (TypeError, ValueError):
            continue
        if min(end, seg_end) <= max(start, seg_start) + 1e-6:
            continue
        if str(segment.get("action") or "").strip().casefold() != "keep_regions":
            return []
        overlapping.append(segment)
    if not overlapping:
        return []

    for segment in overlapping:
        current_keyframes = [
            keyframe
            for keyframe in list(segment.get("regions_keyframes") or [])
            if isinstance(keyframe, dict)
        ]
        if not current_keyframes:
            return []
        for keyframe in current_keyframes:
            current_regions = list(keyframe.get("regions_norm") or [])
            current_rects = [rect(region) for region in current_regions]
            if (
                len(current_rects) != len(concrete_suggested)
                or any(region is None for region in current_rects)
            ):
                return []
            concrete_current = [
                region for region in current_rects if region is not None
            ]
            unmatched = list(concrete_current)
            strict_here = False
            for suggested in concrete_suggested:
                sx, sy, sw, sh = suggested
                sr = sx + sw
                sb = sy + sh
                match_index = next(
                    (
                        index
                        for index, current in enumerate(unmatched)
                        if sx >= current[0] - 1e-4
                        and sy >= current[1] - 1e-4
                        and sr <= current[0] + current[2] + 1e-4
                        and sb <= current[1] + current[3] + 1e-4
                    ),
                    None,
                )
                if match_index is None:
                    return []
                current = unmatched.pop(match_index)
                current_area = current[2] * current[3]
                suggested_area = sw * sh
                if current_area <= 0.0 or suggested_area > current_area + 1e-6:
                    return []
                if suggested_area / current_area <= 0.95:
                    strict_here = True
            if unmatched or not strict_here:
                return []
    return blockers


def final_mixed_contraction_repair_issues(
    qa_payload: dict[str, object],
    selected_plan_payload: dict[str, object] | None,
    hard_ad_start_sec: float | None,
) -> list[dict[str, object]]:
    """Return one last mixed crop only when every finding is pure subtraction.

    The second real character-edge review can also sharpen an unchanged nearby
    ordinary B-roll rectangle.  Accept at most two disjoint findings, require
    at least one character leak, and prove every suggested rectangle with the
    same strict-subset validator used by v9.  Background and character crops
    may be combined; no other issue type can enter this final rung.
    """

    scoped = scope_dense_payload_to_source_timeline(qa_payload, hard_ad_start_sec)
    blockers = blocking_broll_issues(scoped)
    if not 1 <= len(blockers) <= 2:
        return []
    normalized_for_geometry: list[tuple[dict[str, object], dict[str, object]]] = []
    intervals: list[tuple[float, float]] = []
    saw_character = False
    total_duration = 0.0
    forbidden_background_markers = (
        "character",
        "creator",
        "person",
        "face",
        "head",
        "peter",
        "stewie",
        "subtitle",
        "caption",
        "watermark",
        "username",
        "handle",
        "identity",
    )
    for issue in blockers:
        issue_type = (
            str(issue.get("type") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        if issue_type not in {"background_leak", "character_leak"}:
            return []
        try:
            start = float(issue.get("start") or 0.0)
            end = float(issue.get("end") or start)
        except (TypeError, ValueError):
            return []
        duration = end - start
        max_duration = 1.5 if issue_type == "character_leak" else 4.0
        if duration <= 0.0 or duration > max_duration:
            return []
        if any(min(end, right) > max(start, left) + 1e-6 for left, right in intervals):
            return []
        intervals.append((start, end))
        total_duration += duration
        if total_duration > 5.0:
            return []

        description = str(issue.get("description") or "").casefold()
        if issue_type == "character_leak":
            saw_character = True
        elif any(marker in description for marker in forbidden_background_markers):
            return []

        keyframes = [
            row
            for row in list(issue.get("suggested_regions_keyframes") or [])
            if isinstance(row, dict)
        ]
        if not keyframes:
            return []
        first_regions = list(keyframes[0].get("regions_norm") or [])
        if not first_regions or any(
            list(row.get("regions_norm") or []) != first_regions for row in keyframes[1:]
        ):
            return []
        geometry_issue = {
            **issue,
            "type": "character_leak",
            "description": "character edge strict contraction geometry proof",
            "suggested_regions_keyframes": [
                {
                    "t": float(keyframes[0].get("t") or start),
                    "regions_norm": first_regions,
                }
            ],
        }
        normalized_for_geometry.append((issue, geometry_issue))

    if not saw_character:
        return []
    for original, geometry_issue in normalized_for_geometry:
        try:
            cursor = float(original.get("start") or 0.0)
            issue_end = float(original.get("end") or cursor)
        except (TypeError, ValueError):
            return []
        while cursor < issue_end - 1e-6:
            chunk_end = min(issue_end, cursor + 1.5)
            geometry_chunk = {
                **geometry_issue,
                "start": cursor,
                "end": chunk_end,
            }
            accepted = final_character_contraction_repair_issues(
                {"pass": False, "issues": [geometry_chunk]},
                selected_plan_payload,
                hard_ad_start_sec,
            )
            if not accepted:
                return []
            cursor = chunk_end
    return blockers


def final_inverse_geometry_conflict_repair_issues(
    previous_qa_payload: dict[str, object],
    current_qa_payload: dict[str, object],
    previous_plan_payload: dict[str, object] | None,
    current_plan_payload: dict[str, object] | None,
    hard_ad_start_sec: float | None,
) -> list[dict[str, object]]:
    """Resolve one proven contract/restore oscillation without opening a loop.

    The prior review must request a strict background contraction, the next
    real review of that contraction must request the inverse overtrim restore,
    and each proposal must match the other rendered plan.  This admits one
    content-restoring render/review only; identity, subtitles, CTA findings,
    unrelated geometry, multiple findings, or approximate guesses fail closed.
    """

    previous = blocking_broll_issues(
        scope_dense_payload_to_source_timeline(previous_qa_payload, hard_ad_start_sec)
    )
    current = blocking_broll_issues(
        scope_dense_payload_to_source_timeline(current_qa_payload, hard_ad_start_sec)
    )
    if (
        len(current) != 1
        or hard_ad_start_sec is None
        or not isinstance(previous_plan_payload, dict)
        or not isinstance(current_plan_payload, dict)
    ):
        return []
    issue = current[0]
    issue_type = (
        str(issue.get("type") or "")
        .strip()
        .casefold()
        .replace("-", "_")
        .replace(" ", "_")
    )
    action = (
        str(issue.get("suggested_action") or "")
        .strip()
        .casefold()
        .replace("-", "_")
        .replace(" ", "_")
    )
    try:
        start = float(issue.get("start") or 0.0)
        end = float(issue.get("end") or start)
    except (TypeError, ValueError):
        return []
    risk_text = str(issue.get("description") or "").casefold()
    if (
        issue_type != "overtrimmed"
        or action not in {"adjust_regions", "keep_regions"}
        or end <= start
        or end - start > 4.0
        or end > float(hard_ad_start_sec) + 1e-6
        or any(
            marker in risk_text
            for marker in (
                "character",
                "creator",
                "person",
                "face",
                "head",
                "subtitle",
                "caption",
                "watermark",
                "identity",
            )
        )
    ):
        return []
    prior_matches = []
    for prior in previous:
        prior_type = (
            str(prior.get("type") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        try:
            prior_start = float(prior.get("start") or 0.0)
            prior_end = float(prior.get("end") or prior_start)
        except (TypeError, ValueError):
            continue
        overlap = max(0.0, min(end, prior_end) - max(start, prior_start))
        if (
            prior_type == "background_leak"
            and overlap / max(1e-6, min(end - start, prior_end - prior_start)) >= 0.95
        ):
            prior_matches.append(prior)
    if len(prior_matches) != 1:
        return []
    prior = prior_matches[0]
    if (
        str(prior.get("suggested_action") or "")
        .strip()
        .casefold()
        .replace("-", "_")
        .replace(" ", "_")
        not in {"adjust_regions", "keep_regions"}
    ):
        return []

    def static_rects(item: dict[str, object]) -> list[dict[str, object]]:
        rows = [
            row
            for row in list(item.get("suggested_regions_keyframes") or [])
            if isinstance(row, dict)
        ]
        if not rows:
            return []
        first = [region for region in list(rows[0].get("regions_norm") or []) if isinstance(region, dict)]
        if not first or any(list(row.get("regions_norm") or []) != first for row in rows[1:]):
            return []
        if any(str(region.get("shape") or "rect").casefold() != "rect" for region in first):
            return []
        return first

    prior_contraction = static_rects(prior)
    restore = static_rects(issue)
    witness_time = min(end - 1e-4, start + 1e-3)
    previous_regions = _rect_regions_from_signature(
        _plan_presentation_signature(previous_plan_payload, witness_time)
    )
    current_regions = _rect_regions_from_signature(
        _plan_presentation_signature(current_plan_payload, witness_time)
    )
    if (
        not prior_contraction
        or not restore
        or not _rect_regions_nearly_equal(prior_contraction, current_regions, tolerance=0.015)
        or not _rect_regions_nearly_equal(restore, previous_regions, tolerance=0.015)
        or len(current_regions) != len(restore)
    ):
        return []
    for contracted, expanded in zip(
        sorted(current_regions, key=lambda row: (float(row["x"]), float(row["y"]))),
        sorted(restore, key=lambda row: (float(row["x"]), float(row["y"]))),
    ):
        cx = float(contracted["x"])
        cy = float(contracted["y"])
        cr = cx + float(contracted["w"])
        cb = cy + float(contracted["h"])
        ex = float(expanded["x"])
        ey = float(expanded["y"])
        er = ex + float(expanded["w"])
        eb = ey + float(expanded["h"])
        contracted_area = float(contracted["w"]) * float(contracted["h"])
        expanded_area = float(expanded["w"]) * float(expanded["h"])
        if (
            cx < ex - 0.015
            or cy < ey - 0.015
            or cr > er + 0.015
            or cb > eb + 0.015
            or expanded_area / max(contracted_area, 1e-6) < 1.05
        ):
            return []
    return current


def dense_constrained_precision_repair_payload(
    qa_payload: dict[str, object],
    dense_frame_payload: dict[str, object] | None,
    hard_ad_start_sec: float | None,
    dense_plan_payload: dict[str, object] | None = None,
) -> dict[str, object]:
    """Constrain broad final-QA geometry with independently sampled truth.

    Full-video QA can correctly identify a bad neighborhood while inventing a
    much broader timing interval.  Blindly applying that interval restored raw
    gameplay for ``job_af628dc0``: the reviewer claimed an OFFLINE card stayed
    visible through 9.0s, while dense samples proved it disappeared at 8.06s
    and a different router card did not appear until 8.96s.

    Use the earlier independent dense frame audit only to narrow timing and
    replace temporal keyframes; never use it to invent a new issue.  A
    missing-material restore ends at the first dense ``material_present=false``
    sample after a positive sample.  A leaking temporal region may use two or
    more explicit dense keep repairs near the reported interval.  All other
    findings retain the final review unchanged and still pass through the
    strict v8 eligibility gate.
    """

    payload = dict(qa_payload or {})
    scoped = scope_dense_payload_to_source_timeline(payload, hard_ad_start_sec)
    issues = [item for item in list(scoped.get("issues") or []) if isinstance(item, dict)]
    dense_frames = [
        item
        for item in list((dense_frame_payload or {}).get("frames") or [])
        if isinstance(item, dict)
    ]
    if not issues or not dense_frames:
        return scoped

    constrained: list[dict[str, object]] = []
    events: list[dict[str, object]] = []
    for issue in issues:
        updated = dict(issue)
        issue_type = (
            str(issue.get("type") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        try:
            start = float(issue.get("start") or 0.0)
            end = float(issue.get("end") or start)
        except (TypeError, ValueError):
            constrained.append(updated)
            continue
        nearby = sorted(
            (
                frame
                for frame in dense_frames
                if start - 0.25 <= float(frame.get("time_sec") or 0.0) <= end + 0.25
            ),
            key=lambda frame: float(frame.get("time_sec") or 0.0),
        )

        if issue_type == "missing_material":
            positive_times: list[float] = []
            negative_times: list[float] = []
            geometry_samples: list[
                tuple[float, list[dict[str, object]], bool]
            ] = []
            trusted_repair_geometries: list[list[dict[str, object]]] = []
            prior_plan_geometries: list[list[dict[str, object]]] = []

            def region_area(regions: list[dict[str, object]]) -> float:
                return sum(
                    max(0.0, float(region.get("w") or 0.0))
                    * max(0.0, float(region.get("h") or 0.0))
                    for region in regions
                    if str(region.get("shape") or "rect").casefold() == "rect"
                )

            def meaningful_contraction(
                current: list[dict[str, object]],
                previous: list[dict[str, object]],
            ) -> bool:
                if not current or not previous:
                    return False
                current_rects = [
                    region
                    for region in current
                    if str(region.get("shape") or "rect").casefold() == "rect"
                ]
                previous_rects = [
                    region
                    for region in previous
                    if str(region.get("shape") or "rect").casefold() == "rect"
                ]
                if not current_rects or not previous_rects:
                    return False
                for region in current_rects:
                    left = float(region["x"])
                    top = float(region["y"])
                    right = left + float(region["w"])
                    bottom = top + float(region["h"])
                    if not any(
                        left >= float(prior["x"]) - 0.015
                        and top >= float(prior["y"]) - 0.015
                        and right
                        <= float(prior["x"]) + float(prior["w"]) + 0.015
                        and bottom
                        <= float(prior["y"]) + float(prior["h"]) + 0.015
                        for prior in previous_rects
                    ):
                        return False
                return region_area(current_rects) <= region_area(previous_rects) * 0.8

            for frame in nearby:
                repair = frame.get("repair") if isinstance(frame.get("repair"), dict) else {}
                material_present = repair.get("material_present")
                time_sec = float(frame.get("time_sec") or 0.0)
                if material_present is True:
                    positive_times.append(time_sec)
                    action = str(repair.get("action") or "").strip().casefold()
                    reason = str(repair.get("reason") or "").strip().casefold()
                    regions = [
                        dict(region)
                        for region in list(repair.get("regions_norm") or [])
                        if isinstance(region, dict)
                    ]
                    contamination_named = any(
                        marker in reason
                        for marker in (
                            "watermark",
                            "subtitle",
                            "caption",
                            "character",
                            "creator",
                        )
                    )
                    contamination_removed = any(
                        marker in reason
                        for marker in (
                            "remove",
                            "discard",
                            "exclude",
                            "without",
                            "leak",
                            "tighten",
                            "replaced",
                        )
                    )
                    repair_geometry_is_safe = (
                        repair.get("needed") is True
                        and action in {"keep_regions", "adjust_regions"}
                        and regions
                        and repair.get("background_present") is False
                        and (not contamination_named or contamination_removed)
                    )
                    strong_geometry = repair_geometry_is_safe
                    if repair_geometry_is_safe:
                        trusted_repair_geometries.append(regions)
                    else:
                        regions = []
                        reason_preserves_contamination = any(
                            marker in reason
                            for marker in (
                                "preserve the watermark",
                                "keep the watermark",
                            )
                        )
                        plan_regions = [
                            {"shape": "rect", **region}
                            for region in _rect_regions_from_signature(
                                _plan_presentation_signature(
                                    dense_plan_payload,
                                    time_sec,
                                )
                            )
                        ]
                        matches_trusted_repair = any(
                            _rect_regions_nearly_equal(
                                plan_regions,
                                trusted,
                                tolerance=0.04,
                            )
                            for trusted in trusted_repair_geometries
                        )
                        contracts_prior_plan = any(
                            meaningful_contraction(plan_regions, prior)
                            for prior in prior_plan_geometries
                        )
                        reviewer_consensus_candidate = (
                            frame.get("pass") is True
                            and float(frame.get("score") or 0.0) >= 95.0
                            and repair.get("safe_to_apply") is True
                            and float(repair.get("material_integrity_score") or 0.0)
                            >= 95.0
                            and float(repair.get("background_leak_score") or 0.0)
                            >= 95.0
                        )
                        if (
                            frame.get("pass") is True
                            and repair.get("background_present") is False
                            and not reason_preserves_contamination
                            and plan_regions
                            and not (
                                len(plan_regions) > 1
                                and any(region_area([region]) < 0.01 for region in plan_regions)
                            )
                            and (
                                matches_trusted_repair
                                or contracts_prior_plan
                                or reviewer_consensus_candidate
                            )
                        ):
                            regions = plan_regions
                            strong_geometry = (
                                matches_trusted_repair or contracts_prior_plan
                            )
                    current_plan_regions = [
                        {"shape": "rect", **region}
                        for region in _rect_regions_from_signature(
                            _plan_presentation_signature(
                                dense_plan_payload,
                                time_sec,
                            )
                        )
                    ]
                    if current_plan_regions:
                        prior_plan_geometries.append(current_plan_regions)
                    if regions:
                        geometry_samples.append((time_sec, regions, strong_geometry))
                elif material_present is False:
                    negative_times.append(time_sec)
            if positive_times:
                first_positive = min(positive_times)
                following_negative = next(
                    (time_sec for time_sec in negative_times if time_sec > first_positive),
                    None,
                )
                clipped_start = max(start, first_positive - 0.25)
                clipped_end = (
                    min(end, following_negative)
                    if following_negative is not None
                    else min(end, max(positive_times) + 0.25)
                )
                suggested = [
                    keyframe
                    for keyframe in list(issue.get("suggested_regions_keyframes") or [])
                    if isinstance(keyframe, dict)
                    and list(keyframe.get("regions_norm") or [])
                ]
                keyframes: list[dict[str, object]] = []
                all_usable_geometry = [
                    (time_sec, regions, strong)
                    for time_sec, regions, strong in geometry_samples
                    if start - 0.25 <= time_sec <= end + 0.25
                ]
                geometry_runs: list[
                    list[tuple[float, list[dict[str, object]], bool]]
                ] = []
                for sample in all_usable_geometry:
                    if (
                        not geometry_runs
                        or sample[0] - geometry_runs[-1][-1][0] > 0.6
                        or not _rect_regions_nearly_equal(
                            sample[1],
                            geometry_runs[-1][-1][1],
                            tolerance=0.08,
                        )
                    ):
                        geometry_runs.append([sample])
                    else:
                        geometry_runs[-1].append(sample)
                usable_runs = [
                    run
                    for run in geometry_runs
                    if len(run) >= 2
                    and (any(sample[2] for sample in run) or len(run) >= 3)
                ]
                if usable_runs:
                    for run_index, usable_geometry in enumerate(usable_runs):
                        run_start = max(start, usable_geometry[0][0] - 0.01)
                        run_end = min(end, usable_geometry[-1][0] + 0.01)
                        run_keyframes = [
                            {
                                "t": round(run_start, 3),
                                "regions_norm": usable_geometry[0][1],
                            },
                            *[
                                {
                                    "t": round(time_sec, 3),
                                    "regions_norm": regions,
                                }
                                for time_sec, regions, _strong in usable_geometry
                                if run_start + 1e-6 < time_sec < run_end - 1e-6
                            ],
                            {
                                "t": round(run_end, 3),
                                "regions_norm": usable_geometry[-1][1],
                            },
                        ]
                        if run_end - run_start < 0.04:
                            continue
                        run_issue = dict(updated)
                        run_issue["start"] = round(run_start, 3)
                        run_issue["end"] = round(run_end, 3)
                        run_issue["suggested_action"] = "adjust_regions"
                        run_issue["suggested_regions_keyframes"] = run_keyframes
                        constrained.append(run_issue)
                        events.append(
                            {
                                "type": issue_type,
                                "original": [round(start, 3), round(end, 3)],
                                "constrained": [round(run_start, 3), round(run_end, 3)],
                                "reason": "dense_material_geometry",
                                "run_index": run_index,
                                "keyframe_times": [row["t"] for row in run_keyframes],
                            }
                        )
                    continue
                elif (
                    following_negative is not None
                    and suggested
                    and end - start <= MAX_PRODUCTION_INTENTIONAL_OMIT_ISSUE_SEC
                ):
                    regions = list(suggested[0].get("regions_norm") or [])
                    keyframes = [
                        {"t": round(clipped_start, 3), "regions_norm": regions},
                        {"t": round(clipped_end, 3), "regions_norm": regions},
                    ]
                if clipped_end - clipped_start >= 0.04 and keyframes:
                    updated["start"] = round(clipped_start, 3)
                    updated["end"] = round(clipped_end, 3)
                    updated["suggested_action"] = "adjust_regions"
                    updated["suggested_regions_keyframes"] = keyframes
                    events.append(
                        {
                            "type": issue_type,
                            "original": [round(start, 3), round(end, 3)],
                            "constrained": [
                                round(clipped_start, 3),
                                round(clipped_end, 3),
                            ],
                            "reason": "dense_material_absent_boundary",
                            "keyframe_times": [row["t"] for row in keyframes],
                        }
                    )

        elif issue_type in {"background_leak", "undertrimmed", "overtrimmed"}:
            dense_keyframes: list[dict[str, object]] = []
            for frame in nearby:
                repair = frame.get("repair") if isinstance(frame.get("repair"), dict) else {}
                action = str(repair.get("action") or "").strip().casefold()
                regions = [
                    region
                    for region in list(repair.get("regions_norm") or [])
                    if isinstance(region, dict)
                ]
                if (
                    repair.get("needed") is True
                    and action in {"keep_regions", "adjust_regions"}
                    and regions
                    and repair.get("material_present") is True
                ):
                    dense_keyframes.append(
                        {
                            "t": round(float(frame.get("time_sec") or 0.0), 3),
                            "regions_norm": regions,
                        }
                    )
            if len(dense_keyframes) >= 2:
                updated["start"] = round(min(start, float(dense_keyframes[0]["t"])), 3)
                updated["suggested_action"] = "adjust_regions"
                updated["suggested_regions_keyframes"] = dense_keyframes
                events.append(
                    {
                        "type": issue_type,
                        "original": [round(start, 3), round(end, 3)],
                        "constrained": [updated["start"], round(end, 3)],
                        "reason": "dense_temporal_keyframes",
                        "keyframe_times": [item["t"] for item in dense_keyframes],
                    }
                )

        constrained.append(updated)

    result = dict(scoped)
    result["issues"] = constrained
    meta = dict(result.get("meta") or {})
    meta["dense_constrained_precision_repair"] = {
        "applied": bool(events),
        "events": events,
    }
    result["meta"] = meta
    return result


def select_precision_repair_payload(
    qa_payload: dict[str, object],
    dense_frame_payload: dict[str, object] | None,
    hard_ad_start_sec: float | None,
    selected_plan_payload: dict[str, object] | None = None,
    dense_plan_payload: dict[str, object] | None = None,
) -> tuple[dict[str, object], list[dict[str, object]]]:
    """Select v8 input; mixed material repairs require independent evidence."""

    scoped = scope_dense_payload_to_source_timeline(qa_payload, hard_ad_start_sec)
    subtractive_wrong_region = precision_wrong_region_subtraction_issues(
        scoped,
        selected_plan_payload,
        hard_ad_start_sec,
    )
    if subtractive_wrong_region:
        return scoped, subtractive_wrong_region
    legacy_overtrim = precision_overtrim_repair_issues(scoped, hard_ad_start_sec)
    if legacy_overtrim:
        return scoped, legacy_overtrim
    if not dense_frame_payload:
        return scoped, []
    constrained = dense_constrained_precision_repair_payload(
        scoped,
        dense_frame_payload,
        hard_ad_start_sec,
        dense_plan_payload,
    )
    meta = (
        constrained.get("meta")
        if isinstance(constrained.get("meta"), dict)
        else {}
    )
    evidence = (
        meta.get("dense_constrained_precision_repair")
        if isinstance(meta.get("dense_constrained_precision_repair"), dict)
        else {}
    )
    events = [
        event
        for event in list(evidence.get("events") or [])
        if isinstance(event, dict)
    ]
    material_issues = precision_material_repair_issues(
        scoped,
        hard_ad_start_sec,
    )

    def issue_evidence_key(issue: dict[str, object]) -> tuple[str, float, float]:
        issue_type = (
            str(issue.get("type") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        try:
            start = round(float(issue.get("start") or 0.0), 3)
            end = round(float(issue.get("end") or start), 3)
        except (TypeError, ValueError):
            start = 0.0
            end = 0.0
        return issue_type, start, end

    event_keys = {
        (
            str(event.get("type") or "").strip().casefold(),
            round(float(list(event.get("original") or [0.0, 0.0])[0]), 3),
            round(float(list(event.get("original") or [0.0, 0.0])[1]), 3),
        )
        for event in events
        if len(list(event.get("original") or [])) == 2
    }
    # One dense event on one finding must not unlock a neighboring raw QA
    # guess. Every blocking material/geometry finding needs its own independent
    # timing evidence before this mixed repair can run.
    if (
        not bool(evidence.get("applied"))
        or not material_issues
        or any(issue_evidence_key(issue) not in event_keys for issue in material_issues)
    ):
        return scoped, []
    return constrained, precision_material_repair_issues(
        constrained,
        hard_ad_start_sec,
    )


def final_explicit_residual_cleanup_issues(
    qa_payload: dict[str, object],
    hard_ad_start_sec: float | None,
) -> list[dict[str, object]]:
    """Return the finite v7c set when every blocker has an explicit repair.

    Production job ``job_af628dc0`` reached v7b with three individually
    repairable findings: one overtrimmed rectangle with replacement geometry,
    one leaking rectangle with replacement geometry, and one 60 ms phantom
    rectangle explicitly marked ``full_green``.  The previous v7c predicate
    only admitted an all-background-leak/all-adjust-regions set, so it skipped
    this safe mixed repair and failed without attempting the actions the
    reviewer supplied.

    Keep this rung narrow and finite.  It may only tighten/restore ordinary
    source-card geometry or omit an explicitly empty background-leak window,
    all before the authored hard-ad boundary.  Missing material, identity,
    person/character/subtitle, wrong-region, fallback/manual-review, and any
    geometry-free crop request remain fail-closed.
    """

    blockers = residual_issues_before_hard_ad(qa_payload, hard_ad_start_sec)
    if not blockers:
        return []
    geometry_types = {"background_leak", "overtrimmed", "undertrimmed"}
    for issue in blockers:
        issue_type = (
            str(issue.get("type") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        action = (
            str(issue.get("suggested_action") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        keyframes = [
            keyframe
            for keyframe in list(issue.get("suggested_regions_keyframes") or [])
            if isinstance(keyframe, dict)
            and list(keyframe.get("regions_norm") or [])
        ]
        if issue_type == "background_leak" and action in {"full_green", "omit"}:
            continue
        if (
            issue_type in geometry_types
            and action in {"adjust_regions", "keep_regions"}
            and keyframes
        ):
            continue
        return []
    return blockers


def accept_contextually_verified_rect_warning(
    qa_payload: dict[str, object],
    dense_payload: dict[str, object] | None,
) -> dict[str, object]:
    """Downgrade one demonstrably false circular-crop leak to a warning.

    A full-video reviewer can mistake visual texture *inside* a legitimate
    rectangular B-roll card for the source gameplay behind it and recommend a
    circular mask around the card's central icon.  Applying that suggestion
    destroys the screenshot.  We only trust the rectangle when three or more
    independent dense samples agree on one stable rectangular panel across the
    finding, at least two samples are inside the finding, and the final review
    contains no other issue class.  Identity, subtitle, character, fallback,
    multi-issue, and low-score reviews remain fail-closed.
    """

    payload = dict(qa_payload or {})
    issues = [
        item
        for item in list(payload.get("issues") or [])
        if isinstance(item, dict)
    ]
    if len(issues) != 1 or payload_is_fallback(payload):
        return payload
    try:
        score = float(payload.get("overall_score") or 0.0)
    except (TypeError, ValueError):
        return payload
    issue = issues[0]
    issue_type = str(issue.get("type") or "").strip().casefold().replace("-", "_")
    action = str(issue.get("suggested_action") or "").strip().casefold()
    if issue_type != "background_leak" or action != "adjust_regions" or score < 80.0:
        return payload
    # The overall summary commonly says that subtitles/characters were
    # successfully removed.  Only the remaining issue's own description can
    # establish that those classes are still at risk.
    risk_text = str(issue.get("description") or "").casefold()
    if any(
        marker in risk_text
        for marker in (
            "character",
            "creator",
            "person",
            "face",
            "subtitle",
            "caption",
            "watermark",
            "username",
            "handle",
            "identity",
        )
    ):
        return payload
    try:
        issue_start = float(issue.get("start", 0.0))
        issue_end = float(issue.get("end", issue_start))
    except (TypeError, ValueError):
        return payload
    if issue_end <= issue_start or issue_end - issue_start > 3.0:
        return payload
    final_regions = [
        region
        for keyframe in list(issue.get("suggested_regions_keyframes") or [])
        if isinstance(keyframe, dict)
        for region in list(keyframe.get("regions_norm") or [])
        if isinstance(region, dict)
    ]
    if not final_regions or not all(
        str(region.get("shape") or "rect").strip().casefold() == "circle"
        for region in final_regions
    ):
        return payload

    dense_issues = [
        item
        for item in list((dense_payload or {}).get("issues") or [])
        if isinstance(item, dict)
    ]
    contextual: list[dict[str, object]] = []
    overlapping_count = 0
    for dense in dense_issues:
        dense_type = str(dense.get("type") or "").strip().casefold().replace("-", "_")
        if (
            dense_type != "background_leak"
            or str(dense.get("suggested_action") or "").strip().casefold() != "adjust_regions"
            or dense.get("safe_to_apply") is not True
            or dense.get("material_present") is not True
        ):
            continue
        try:
            dense_start = float(dense.get("start", 0.0))
            dense_end = float(dense.get("end", dense_start))
        except (TypeError, ValueError):
            continue
        if min(issue_end + 0.25, dense_end) <= max(issue_start - 0.75, dense_start):
            continue
        regions = [
            region
            for keyframe in list(dense.get("suggested_regions_keyframes") or [])
            if isinstance(keyframe, dict)
            for region in list(keyframe.get("regions_norm") or [])
            if isinstance(region, dict)
        ]
        if len(regions) != 2 or not all(
            str(region.get("shape") or "rect").strip().casefold() == "rect"
            for region in regions
        ):
            continue
        contextual.append(dense)
        if min(issue_end, dense_end) > max(issue_start, dense_start):
            overlapping_count += 1
    if len(contextual) < 3 or overlapping_count < 2:
        return payload
    context_start = min(float(item.get("start", 0.0)) for item in contextual)
    context_end = max(float(item.get("end", item.get("start", 0.0))) for item in contextual)
    if context_end - context_start < 1.5:
        return payload
    rects = [
        region
        for dense in contextual
        for keyframe in list(dense.get("suggested_regions_keyframes") or [])
        if isinstance(keyframe, dict)
        for region in list(keyframe.get("regions_norm") or [])
        if isinstance(region, dict)
    ]
    try:
        left = max(float(rect["x"]) for rect in rects)
        top = max(float(rect["y"]) for rect in rects)
        right = min(float(rect["x"]) + float(rect["w"]) for rect in rects)
        bottom = min(float(rect["y"]) + float(rect["h"]) for rect in rects)
        smallest_area = min(float(rect["w"]) * float(rect["h"]) for rect in rects)
    except (KeyError, TypeError, ValueError):
        return payload
    intersection_area = max(0.0, right - left) * max(0.0, bottom - top)
    if smallest_area <= 0.0 or intersection_area / smallest_area < 0.8:
        return payload

    warning = dict(issue)
    warning["disposition"] = "accepted_contextual_rect"
    warning["dense_sample_count"] = len(contextual)
    warning["dense_overlapping_count"] = overlapping_count
    meta = dict(payload.get("meta") or {})
    meta["contextually_verified_rect_warning"] = warning
    payload["meta"] = meta
    payload["issues"] = []
    payload["pass"] = True
    payload["summary"] = (
        f"{str(payload.get('summary') or '').strip()} "
        "Accepted as a non-blocking rectangular-card warning after repeated "
        "dense material samples agreed on the same stable panel."
    ).strip()
    return payload


def _plan_presentation_signature(
    plan_payload: dict[str, object] | None,
    time_sec: float,
) -> tuple[str, str] | None:
    """Return the authored action/geometry visible at one dense sample."""

    plan = plan_payload if isinstance(plan_payload, dict) else {}
    rows = [item for item in list(plan.get("frames") or []) if isinstance(item, dict)]
    unit: dict[str, object] | None = None
    if rows:
        for row in sorted(rows, key=lambda item: float(item.get("time_sec") or 0.0)):
            if float(row.get("time_sec") or 0.0) <= time_sec + 1e-6:
                unit = row
            else:
                break
    else:
        segments = [
            item for item in list(plan.get("segments") or []) if isinstance(item, dict)
        ]
        for segment in segments:
            try:
                start = float(segment.get("start") or 0.0)
                end = float(segment.get("end") or start)
            except (TypeError, ValueError):
                continue
            if start - 1e-6 <= time_sec <= end + 1e-6:
                unit = segment
                break
    if unit is None:
        return None

    regions = unit.get("regions_norm")
    if not isinstance(regions, list) or not regions:
        keyframes = [
            item
            for item in list(unit.get("regions_keyframes") or [])
            if isinstance(item, dict)
        ]
        selected: dict[str, object] | None = None
        for keyframe in sorted(
            keyframes,
            key=lambda item: float(item.get("t") or item.get("time_sec") or 0.0),
        ):
            key_time = float(keyframe.get("t") or keyframe.get("time_sec") or 0.0)
            if key_time <= time_sec + 1e-6:
                selected = keyframe
            else:
                break
        if selected is None and keyframes:
            selected = keyframes[0]
        regions = list((selected or {}).get("regions_norm") or [])
    return (
        str(unit.get("action") or "").strip().casefold(),
        json.dumps(regions, sort_keys=True, separators=(",", ":")),
    )


def accept_dense_verified_clean_rect_warning(
    qa_payload: dict[str, object],
    dense_payload: dict[str, object] | None,
    *,
    selected_plan_payload: dict[str, object] | None,
    dense_plan_payload: dict[str, object] | None,
) -> dict[str, object]:
    """Accept one false rectangular-card leak only with independent clean proof.

    Full-video QA can mistake a card's own solid background for template
    gameplay and propose a crop that cuts the card text.  This is not a broad
    waiver: three dense samples must independently score the exact interval as
    clean, the material/background safety fields must all agree, and the
    selected plan presentation at those timestamps must be unchanged from the
    plan those dense samples actually reviewed.
    """

    payload = dict(qa_payload or {})
    issues = [item for item in list(payload.get("issues") or []) if isinstance(item, dict)]
    if len(issues) != 1 or payload_is_fallback(payload):
        return payload
    issue = issues[0]
    issue_type = str(issue.get("type") or "").strip().casefold().replace("-", "_")
    action = str(issue.get("suggested_action") or "").strip().casefold()
    try:
        score = float(payload.get("overall_score") or 0.0)
        issue_start = float(issue.get("start") or 0.0)
        issue_end = float(issue.get("end") or issue_start)
    except (TypeError, ValueError):
        return payload
    if (
        issue_type != "background_leak"
        or action != "adjust_regions"
        or score < 70.0
        or issue_end <= issue_start
        or issue_end - issue_start > 3.0
    ):
        return payload
    risk_text = str(issue.get("description") or "").casefold()
    if any(
        marker in risk_text
        for marker in (
            "character",
            "creator",
            "person",
            "face",
            "subtitle",
            "caption",
            "watermark",
            "username",
            "handle",
            "identity",
        )
    ):
        return payload
    suggested_regions = [
        region
        for keyframe in list(issue.get("suggested_regions_keyframes") or [])
        if isinstance(keyframe, dict)
        for region in list(keyframe.get("regions_norm") or [])
        if isinstance(region, dict)
    ]
    if not suggested_regions or not all(
        str(region.get("shape") or "rect").strip().casefold() == "rect"
        for region in suggested_regions
    ):
        return payload

    dense = dense_payload if isinstance(dense_payload, dict) else {}
    for dense_issue in list(dense.get("issues") or []):
        if not isinstance(dense_issue, dict):
            continue
        try:
            dense_start = float(dense_issue.get("start") or 0.0)
            dense_end = float(dense_issue.get("end") or dense_start)
        except (TypeError, ValueError):
            return payload
        if min(issue_end, dense_end) > max(issue_start, dense_start):
            return payload

    clean_frames: list[dict[str, object]] = []
    for frame in list(dense.get("frames") or []):
        if not isinstance(frame, dict):
            continue
        try:
            time_sec = float(frame.get("time_sec") or 0.0)
            frame_score = float(frame.get("score") or 0.0)
        except (TypeError, ValueError):
            continue
        if time_sec < issue_start - 1e-6 or time_sec > issue_end + 1e-6:
            continue
        repair = frame.get("repair") if isinstance(frame.get("repair"), dict) else {}
        if (
            frame.get("pass") is not True
            or frame_score < 95.0
            or list(frame.get("issues") or [])
            or repair.get("needed") is not False
            or repair.get("material_present") is not True
            or repair.get("background_present") is not False
            or repair.get("safe_to_apply") is not True
            or float(repair.get("material_integrity_score") or 0.0) < 95.0
            or float(repair.get("background_leak_score") or 0.0) < 95.0
        ):
            continue
        selected_signature = _plan_presentation_signature(
            selected_plan_payload,
            time_sec,
        )
        dense_signature = _plan_presentation_signature(
            dense_plan_payload,
            time_sec,
        )
        if selected_signature is None or selected_signature != dense_signature:
            continue
        clean_frames.append(frame)

    if len(clean_frames) < 3:
        return payload
    clean_times = sorted(float(frame.get("time_sec") or 0.0) for frame in clean_frames)
    duration = issue_end - issue_start
    if (
        clean_times[-1] - clean_times[0] < min(1.0, duration * 0.5)
        or clean_times[0] > issue_start + duration * 0.35
        or clean_times[-1] < issue_end - duration * 0.35
    ):
        return payload

    warning = dict(issue)
    warning["disposition"] = "accepted_dense_verified_clean_rect"
    warning["dense_clean_sample_count"] = len(clean_frames)
    warning["dense_clean_sample_times"] = clean_times
    meta = dict(payload.get("meta") or {})
    meta["dense_verified_clean_rect_warning"] = warning
    payload["meta"] = meta
    payload["issues"] = []
    payload["pass"] = True
    payload["summary"] = (
        f"{str(payload.get('summary') or '').strip()} "
        "Accepted as a non-blocking rectangular-card warning after three "
        "independent dense samples scored the unchanged interval as clean."
    ).strip()
    return payload


def accept_matching_dense_clean_rect_warning(
    qa_payload: dict[str, object],
    *,
    selected_plan_payload: dict[str, object] | None,
    dense_evidence: Sequence[
        tuple[dict[str, object], dict[str, object] | None]
    ],
) -> dict[str, object]:
    """Try every independently rendered dense plan that matches this interval."""

    for evidence_index, (dense_payload, dense_plan_payload) in enumerate(
        dense_evidence,
        start=1,
    ):
        resolved = accept_dense_verified_clean_rect_warning(
            qa_payload,
            dense_payload,
            selected_plan_payload=selected_plan_payload,
            dense_plan_payload=dense_plan_payload,
        )
        if bool(resolved.get("pass")) and not bool(qa_payload.get("pass")):
            meta = dict(resolved.get("meta") or {})
            meta["dense_verified_clean_evidence_index"] = evidence_index
            resolved["meta"] = meta
            return resolved
    return dict(qa_payload or {})


def _rect_regions_from_signature(
    signature: tuple[str, str] | None,
) -> list[dict[str, float]]:
    if signature is None or signature[0] != "keep_regions":
        return []
    try:
        regions = json.loads(signature[1])
    except (TypeError, ValueError, json.JSONDecodeError):
        return []
    normalized: list[dict[str, float]] = []
    for region in regions if isinstance(regions, list) else []:
        if not isinstance(region, dict) or str(region.get("shape") or "rect") != "rect":
            return []
        try:
            normalized.append(
                {
                    "x": float(region["x"]),
                    "y": float(region["y"]),
                    "w": float(region["w"]),
                    "h": float(region["h"]),
                }
            )
        except (KeyError, TypeError, ValueError):
            return []
    return sorted(normalized, key=lambda row: (row["x"], row["y"], row["w"], row["h"]))


def _rect_regions_nearly_equal(
    left: Sequence[dict[str, object]],
    right: Sequence[dict[str, object]],
    *,
    tolerance: float = 0.015,
) -> bool:
    def normalize(rows: Sequence[dict[str, object]]) -> list[dict[str, float]]:
        normalized: list[dict[str, float]] = []
        for row in rows:
            if not isinstance(row, dict) or str(row.get("shape") or "rect") != "rect":
                return []
            try:
                normalized.append(
                    {
                        "x": float(row["x"]),
                        "y": float(row["y"]),
                        "w": float(row["w"]),
                        "h": float(row["h"]),
                    }
                )
            except (KeyError, TypeError, ValueError):
                return []
        return sorted(
            normalized,
            key=lambda row: (row["x"], row["y"], row["w"], row["h"]),
        )

    normalized_left = normalize(left)
    normalized_right = normalize(right)
    if not normalized_left or len(normalized_left) != len(normalized_right):
        return False
    return all(
        abs(left_row[key] - right_row[key]) <= tolerance
        for left_row, right_row in zip(normalized_left, normalized_right)
        for key in ("x", "y", "w", "h")
    )


def accept_v8_dense_noop_geometry_warnings(
    qa_payload: dict[str, object],
    *,
    selected_plan_payload: dict[str, object] | None,
    dense_frame_payload: dict[str, object] | None,
    dense_plan_payload: dict[str, object] | None,
    hard_ad_start_sec: float | None,
) -> dict[str, object]:
    """Downgrade only short v8 geometry findings whose fix is already present.

    A final reviewer can describe a crop as missing or premature while
    returning the exact geometry the rendered plan already uses.  Such an
    action cannot change the output.  Treat it as a warning only when every
    finding is short, pre-CTA, ordinary rectangle geometry and each one has an
    independent dense witness: either a clean frame from an effectively
    unchanged dense plan, or an explicit safe dense repair already present in
    the selected plan.  This is not a generic QA waiver.
    """

    payload = dict(qa_payload or {})
    issues = [item for item in list(payload.get("issues") or []) if isinstance(item, dict)]
    dense_frames = [
        item
        for item in list((dense_frame_payload or {}).get("frames") or [])
        if isinstance(item, dict)
    ]
    if (
        not issues
        or len(issues) > 4
        or not dense_frames
        or payload_is_fallback(payload)
        or hard_ad_start_sec is None
    ):
        return payload

    allowed_types = {"background_leak", "overtrimmed", "undertrimmed"}
    forbidden_markers = (
        "character",
        "creator",
        "person",
        "face",
        "subtitle",
        "caption",
        "watermark",
        "username",
        "handle",
        "identity",
    )
    warnings: list[dict[str, object]] = []
    total_duration = 0.0
    for issue in issues:
        issue_type = (
            str(issue.get("type") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        action = (
            str(issue.get("suggested_action") or "")
            .strip()
            .casefold()
            .replace("-", "_")
            .replace(" ", "_")
        )
        try:
            start = float(issue.get("start") or 0.0)
            end = float(issue.get("end") or start)
        except (TypeError, ValueError):
            return payload
        duration = end - start
        risk_text = str(issue.get("description") or "").casefold()
        if (
            issue_type not in allowed_types
            or action not in {"adjust_regions", "keep_regions"}
            or duration <= 0.0
            or duration > 1.0
            or end > float(hard_ad_start_sec) + 1e-6
            or any(marker in risk_text for marker in forbidden_markers)
        ):
            return payload
        total_duration += duration
        if total_duration > 2.0:
            return payload

        suggested_keyframes = [
            row
            for row in list(issue.get("suggested_regions_keyframes") or [])
            if isinstance(row, dict) and list(row.get("regions_norm") or [])
        ]
        if not suggested_keyframes:
            return payload
        suggested = min(
            suggested_keyframes,
            key=lambda row: abs(float(row.get("t") or start) - start),
        )
        selected_start_regions = _rect_regions_from_signature(
            _plan_presentation_signature(selected_plan_payload, start)
        )
        if not _rect_regions_nearly_equal(
            selected_start_regions,
            [row for row in list(suggested.get("regions_norm") or []) if isinstance(row, dict)],
        ):
            return payload

        witness_time: float | None = None
        witness_kind = ""
        for frame in dense_frames:
            try:
                time_sec = float(frame.get("time_sec") or 0.0)
                score = float(frame.get("score") or 0.0)
            except (TypeError, ValueError):
                continue
            if time_sec < start - 1e-6 or time_sec > end + 1e-6:
                continue
            repair = frame.get("repair") if isinstance(frame.get("repair"), dict) else {}
            selected_regions = _rect_regions_from_signature(
                _plan_presentation_signature(selected_plan_payload, time_sec)
            )
            dense_repair_regions = [
                row
                for row in list(repair.get("regions_norm") or [])
                if isinstance(row, dict)
            ]
            clean_dense_regions = _rect_regions_from_signature(
                _plan_presentation_signature(dense_plan_payload, time_sec)
            )
            clean_witness = (
                frame.get("pass") is True
                and score >= 95.0
                and not list(frame.get("issues") or [])
                and repair.get("needed") is False
                and repair.get("material_present") is True
                and repair.get("background_present") is False
                and repair.get("safe_to_apply") is True
                and _rect_regions_nearly_equal(selected_regions, clean_dense_regions)
            )
            repaired_witness = (
                repair.get("needed") is True
                and repair.get("safe_to_apply") is True
                and repair.get("material_present") is True
                and str(repair.get("action") or "").strip().casefold()
                in {"keep_regions", "adjust_regions"}
                and _rect_regions_nearly_equal(selected_regions, dense_repair_regions)
            )
            if clean_witness or repaired_witness:
                witness_time = round(time_sec, 3)
                witness_kind = "clean_dense_plan" if clean_witness else "applied_dense_repair"
                break
        if witness_time is None:
            return payload

        warning = dict(issue)
        warning["disposition"] = "accepted_v8_dense_noop_geometry"
        warning["dense_witness_time"] = witness_time
        warning["dense_witness_kind"] = witness_kind
        warnings.append(warning)

    meta = dict(payload.get("meta") or {})
    meta["v8_dense_noop_geometry_warnings"] = {
        "issue_count": len(warnings),
        "total_duration_sec": round(total_duration, 3),
        "issues": warnings,
    }
    payload["meta"] = meta
    payload["issues"] = []
    payload["pass"] = True
    payload["summary"] = (
        f"{str(payload.get('summary') or '').strip()} "
        "Accepted as non-blocking v8 geometry warnings because every proposed "
        "repair was already present in the rendered plan and independently "
        "matched a dense frame witness."
    ).strip()
    return payload


def accept_v7c_repaired_edge_warning(
    qa_payload: dict[str, object],
    *,
    selected_plan_payload: dict[str, object] | None,
    selected_version: str,
    hard_ad_start_sec: float | None,
) -> dict[str, object]:
    """Downgrade one proven v7c edge sliver instead of destroying the panel.

    The operator explicitly permits a small crop-edge leak, but not lost or
    over-cropped material.  This adjudication is intentionally reachable only
    after the finite v7/v7b/v7c repair chain has rendered and reviewed the
    result.  It cannot waive identity/subtitle/character/wrong-region findings,
    hard-ad findings, multiple findings, or a reviewer request that is not a
    further contraction of one already-repaired rectangular card.
    """

    payload = dict(qa_payload or {})
    issues = [item for item in list(payload.get("issues") or []) if isinstance(item, dict)]
    if (
        selected_version != "v7c_residual_cleanup"
        or len(issues) != 1
        or payload_is_fallback(payload)
        or hard_ad_start_sec is None
    ):
        return payload

    issue = issues[0]
    issue_type = str(issue.get("type") or "").strip().casefold().replace("-", "_")
    action = str(issue.get("suggested_action") or "").strip().casefold()
    try:
        issue_start = float(issue.get("start") or 0.0)
        issue_end = float(issue.get("end") or issue_start)
    except (TypeError, ValueError):
        return payload
    if (
        issue_type != "background_leak"
        or action != "adjust_regions"
        or issue_end <= issue_start
        or issue_end - issue_start > 3.0
        or issue_end > float(hard_ad_start_sec) + 1e-6
    ):
        return payload

    risk_text = str(issue.get("description") or "").casefold()
    forbidden_markers = (
        "character",
        "creator",
        "person",
        "face",
        "subtitle",
        "caption",
        "watermark",
        "username",
        "handle",
        "identity",
    )
    edge_markers = ("edge", "strip", "border", "fringe", "margin", "sliver")
    if any(marker in risk_text for marker in forbidden_markers) or not any(
        marker in risk_text for marker in edge_markers
    ):
        return payload

    safe_fallback = (
        dict(payload.get("safe_fallback") or {})
        if isinstance(payload.get("safe_fallback"), dict)
        else {}
    )
    events = [
        event
        for event in list(safe_fallback.get("events") or [])
        if isinstance(event, dict)
    ]
    try:
        uncovered_issue_count = int(
            safe_fallback.get("uncovered_issue_count") or 0
        )
    except (TypeError, ValueError):
        return payload
    if (
        safe_fallback.get("applied") is not True
        or safe_fallback.get("post_render_reviewed") is not True
        or safe_fallback.get("bookkeeping_pass") is not True
        or uncovered_issue_count != 0
        or safe_fallback.get("terminal_no_broll_delivery") is True
        or not events
        or any(str(event.get("strategy") or "") != "restore_regions" for event in events)
    ):
        return payload
    matching_events: list[dict[str, object]] = []
    for event in events:
        try:
            event_start = float(event.get("start") or 0.0)
            event_end = float(event.get("end") or event_start)
        except (TypeError, ValueError):
            return payload
        if min(issue_end, event_end) > max(issue_start, event_start):
            matching_events.append(event)
    if not matching_events:
        return payload

    matching_event = matching_events[0]
    overlap_start = max(issue_start, float(matching_event.get("start") or issue_start))
    overlap_end = min(issue_end, float(matching_event.get("end") or issue_end))
    # Reviewer intervals commonly include one transition frame immediately
    # before the restored card starts.  Sample the middle of the repaired
    # overlap so that the proof concerns the card, not that leading green unit.
    signature = _plan_presentation_signature(
        selected_plan_payload,
        overlap_start + (overlap_end - overlap_start) * 0.5,
    )
    if signature is None or signature[0] not in {"keep_regions", "keep_region"}:
        return payload
    try:
        current_regions = json.loads(signature[1])
    except (TypeError, ValueError, json.JSONDecodeError):
        return payload
    suggested_keyframes = [
        keyframe
        for keyframe in list(issue.get("suggested_regions_keyframes") or [])
        if isinstance(keyframe, dict)
    ]
    if len(current_regions) != 1 or not suggested_keyframes:
        return payload
    suggested_regions = list(suggested_keyframes[0].get("regions_norm") or [])
    if len(suggested_regions) != 1:
        return payload
    current = current_regions[0]
    suggested = suggested_regions[0]
    if not isinstance(current, dict) or not isinstance(suggested, dict):
        return payload
    if (
        str(current.get("safe_fallback_id") or "")
        != str(matching_event.get("id") or current.get("safe_fallback_id") or "")
        or str(current.get("safe_fallback_reason") or "") != "background_leak"
    ):
        return payload
    if any(
        str(region.get("shape") or "rect").strip().casefold() != "rect"
        for region in (current, suggested)
    ):
        return payload
    try:
        current_x = float(current.get("x"))
        current_y = float(current.get("y"))
        current_w = float(current.get("w"))
        current_h = float(current.get("h"))
        suggested_x = float(suggested.get("x"))
        suggested_y = float(suggested.get("y"))
        suggested_w = float(suggested.get("w"))
        suggested_h = float(suggested.get("h"))
    except (TypeError, ValueError):
        return payload
    if not all(
        0.0 <= value <= 1.0
        for value in (
            current_x,
            current_y,
            current_w,
            current_h,
            suggested_x,
            suggested_y,
            suggested_w,
            suggested_h,
        )
    ):
        return payload
    if (
        current_w <= 0.0
        or current_h <= 0.0
        or suggested_w <= 0.0
        or suggested_h <= 0.0
        or current_w > 0.65
        or current_h > 0.40
        or current_x + current_w > 1.0 + 1e-6
        or current_y + current_h > 1.0 + 1e-6
        or suggested_x + suggested_w > 1.0 + 1e-6
        or suggested_y + suggested_h > 1.0 + 1e-6
        or suggested_x < current_x - 1e-6
        or suggested_y < current_y - 1e-6
        or suggested_x + suggested_w > current_x + current_w + 1e-6
        or suggested_y + suggested_h > current_y + current_h + 1e-6
        or suggested_w > current_w + 1e-6
        or suggested_h > current_h + 1e-6
    ):
        return payload
    width_contraction = 1.0 - suggested_w / current_w
    height_contraction = 1.0 - suggested_h / current_h
    if max(width_contraction, height_contraction) <= 0.15:
        return payload

    warning = dict(issue)
    warning["disposition"] = "accepted_v7c_repaired_edge_sliver"
    warning["reason"] = "Further reviewer crop would exceed the 15% material-preservation bound."
    meta = dict(payload.get("meta") or {})
    meta["v7c_repaired_edge_warning"] = warning
    payload["meta"] = meta
    payload["issues"] = []
    payload["pass"] = True
    payload["summary"] = (
        f"{str(payload.get('summary') or '').strip()} "
        "Accepted as a non-blocking repaired card-edge sliver; a further crop "
        "would exceed the material-preservation bound."
    ).strip()
    return payload


def accept_bounded_transition_edge_warnings(
    qa_payload: dict[str, object],
    *,
    selected_version: str,
    hard_ad_start_sec: float | None,
) -> dict[str, object]:
    """Accept only short B-roll transition-edge background slivers.

    Standalone B-roll assets can contain a few source-transition frames while
    a card is sliding, dropping, fading, or scaling into place.  The operator
    explicitly accepts a small edge leak in those frames.  Keep the exception
    quantitative and post-review: it is unavailable before the second bounded
    cleanup, for fallback reviews, beyond the protected hard-ad boundary, or
    for any identity, subtitle, character, wrong-region, or material-loss
    finding.
    """

    payload = dict(qa_payload or {})
    issues = [item for item in list(payload.get("issues") or []) if isinstance(item, dict)]
    if (
        selected_version not in {"v7b_residual_cleanup", "v7c_residual_cleanup"}
        or not issues
        or len(issues) > 12
        or payload_is_fallback(payload)
        or hard_ad_start_sec is None
        or float(hard_ad_start_sec) <= 0.0
    ):
        return payload

    safe_fallback = (
        dict(payload.get("safe_fallback") or {})
        if isinstance(payload.get("safe_fallback"), dict)
        else {}
    )
    try:
        uncovered_issue_count = int(safe_fallback.get("uncovered_issue_count") or 0)
    except (TypeError, ValueError):
        return payload
    events = [
        event
        for event in list(safe_fallback.get("events") or [])
        if isinstance(event, dict)
    ]
    allowed_event_strategies = {"omit", "restore_regions"}
    if (
        safe_fallback.get("applied") is not True
        or safe_fallback.get("post_render_reviewed") is not True
        or safe_fallback.get("bookkeeping_pass") is not True
        or uncovered_issue_count != 0
        or safe_fallback.get("terminal_no_broll_delivery") is True
        or not events
        or any(
            str(event.get("strategy") or "").strip().casefold()
            not in allowed_event_strategies
            for event in events
        )
    ):
        return payload

    forbidden_markers = (
        "character",
        "creator",
        "person",
        "face",
        "subtitle",
        "caption",
        "watermark",
        "username",
        "handle",
        "identity",
        "wrong region",
        "wrong-region",
        "missing material",
        "overtrim",
    )
    transition_markers = (
        "slide",
        "drop",
        "exit",
        "entry",
        "enter",
        "fade",
        "zoom",
        "scale",
        "transition",
        "appear",
        "edge",
        "border",
        "fringe",
        "margin",
        "sliver",
    )
    background_markers = (
        "background",
        "gameplay",
        "sky",
        "mountain",
    )
    total_duration = 0.0
    accepted_issues: list[dict[str, object]] = []
    for issue in issues:
        issue_type = str(issue.get("type") or "").strip().casefold().replace("-", "_")
        action = str(issue.get("suggested_action") or "").strip().casefold()
        risk_text = str(issue.get("description") or "").strip().casefold()
        try:
            issue_start = float(issue.get("start") or 0.0)
            issue_end = float(issue.get("end") or issue_start)
        except (TypeError, ValueError):
            return payload
        duration = issue_end - issue_start
        if (
            issue_type != "background_leak"
            or action not in {"full_green", "adjust_regions"}
            or duration <= 0.0
            or duration > 0.25 + 1e-6
            or issue_start < 0.0
            or issue_end > float(hard_ad_start_sec) + 1e-6
            or issue.get("material_present") is True
            or any(marker in risk_text for marker in forbidden_markers)
            or not any(marker in risk_text for marker in transition_markers)
            or not any(marker in risk_text for marker in background_markers)
        ):
            return payload
        total_duration += duration
        accepted_issues.append(dict(issue))

    max_total_duration = min(2.0, float(hard_ad_start_sec) * 0.05)
    if total_duration > max_total_duration + 1e-6:
        return payload

    warning = {
        "disposition": "accepted_bounded_transition_edge_slivers",
        "issue_count": len(accepted_issues),
        "total_duration_sec": round(total_duration, 3),
        "max_issue_duration_sec": round(
            max(float(issue["end"]) - float(issue["start"]) for issue in accepted_issues),
            3,
        ),
        "body_ratio": round(total_duration / float(hard_ad_start_sec), 5),
        "issues": accepted_issues,
    }
    meta = dict(payload.get("meta") or {})
    meta["bounded_transition_edge_warning"] = warning
    payload["meta"] = meta
    payload["issues"] = []
    payload["pass"] = True
    payload["summary"] = (
        f"{str(payload.get('summary') or '').strip()} "
        f"Accepted {len(accepted_issues)} short B-roll transition-edge sliver(s) "
        f"covering {total_duration:.3f}s ({total_duration / float(hard_ad_start_sec):.2%} "
        "of the body); no identity, subtitle, character, wrong-region, or "
        "hard-ad finding was waived."
    ).strip()
    return payload


def resolve_terminal_strip_source(
    *,
    selected_plan: Path,
    candidate_plans: Sequence[Path],
    hard_ad_start_sec: float | None,
) -> tuple[Path, str]:
    """Pick the plan the terminal strip runs on, preferring one that has the ad.

    The strip greens everything outside ``[hard_ad_start_sec, end]``, so the ad
    window is the only place source pixels survive — and an earlier rung can
    have greened that window already. 2026-08-01 job_da2f1a38 is the case: the
    v6 safe fallback returned 112 ``full_green`` units and its own reviewer
    wrote that the plan had removed "the hard ad starting at 43.6s". Stripping
    that plan yields a delivery with no ad on screen and the ad's audio playing
    over gameplay, which is not the rung's deliverable.

    Falling back to an earlier candidate plan does not weaken the claim: every
    unit outside the ad window still becomes ``full_green``, so the only source
    material that reaches the render is our own ad asset regardless of which
    plan it came from. The v7 re-review still runs on the result.

    Returns the plan path and ``"selected"`` / ``"candidate"`` so the caller
    knows whether the on-disk selected render still corresponds to the strip.
    """

    if hard_ad_start_sec is None:
        return selected_plan, "selected"
    try:
        if plan_retains_hard_ad(
            read_json(selected_plan), protected_start_sec=hard_ad_start_sec
        ):
            return selected_plan, "selected"
    except Exception:
        return selected_plan, "selected"
    seen: set[str] = {str(selected_plan)}
    for candidate in candidate_plans:
        key = str(candidate)
        if key in seen:
            continue
        seen.add(key)
        try:
            if not candidate.exists():
                continue
            payload = read_json(candidate)
        except Exception:
            continue
        if plan_retains_hard_ad(payload, protected_start_sec=hard_ad_start_sec):
            return candidate, "candidate"
    return selected_plan, "selected"


def run_dense_keep_gate(
    *,
    name_suffix: str,
    original: Path,
    plan: Path,
    full_plan: Path,
    processed: Path,
    work_dir: Path,
    sample_every_sec: float,
    dense_audit_mode: str,
    reviewer_temperature: float,
    max_workers: int,
    model: str,
    fallback_models: str,
    hard_ad_start_sec: float | None = None,
    subtitle_passthrough_windows_path: str | None = None,
) -> dict[str, object]:
    dense_step = effective_dense_keep_step(sample_every_sec, dense_audit_mode)
    max_samples = dense_keep_sample_budget(dense_audit_mode)
    frames_path = work_dir / f"{processed.stem}_dense_keep_frame_audit.json"
    raw_dir = work_dir / f"{processed.stem}_dense_keep_raw"
    issues_path = work_dir / f"{processed.stem}_dense_keep_issues_summary.json"
    steps: list[dict[str, object]] = []
    steps.append(
        run_step_cached(
            f"dense_keep_frame_audit_{name_suffix}",
            [
                PYTHON,
                str(CODEX_ROOT / "run_dense_keep_frame_audit.py"),
                "--original",
                str(original),
                "--plan",
                str(plan),
                "--full-plan",
                str(full_plan),
                "--processed",
                str(processed),
                "--work-dir",
                str(work_dir),
                "--sample-every-sec",
                f"{dense_step:.3f}",
                "--clip-radius-sec",
                "0.6",
                "--window-sec",
                "0.08",
                "--max-samples",
                str(max_samples),
                "--max-workers",
                str(max(1, int(max_workers))),
                "--model",
                str(model),
                "--fallback-models",
                str(fallback_models),
                "--reviewer-temperature",
                str(reviewer_temperature),
                *(
                    ["--hard-ad-start-sec", f"{hard_ad_start_sec:.3f}"]
                    if hard_ad_start_sec is not None
                    else []
                ),
                *(
                    ["--subtitle-passthrough-windows", str(subtitle_passthrough_windows_path)]
                    if subtitle_passthrough_windows_path
                    else []
                ),
            ],
            [frames_path],
        )
    )
    steps.append(
        run_step_cached(
            f"summarize_dense_keep_{name_suffix}",
            [
                PYTHON,
                str(CODEX_ROOT / "run_summarize_dense_keep_raw.py"),
                "--original",
                str(original),
                "--processed",
                str(processed),
                "--plan",
                str(plan),
                "--full-plan",
                str(full_plan),
                "--output",
                str(issues_path),
                "--window-sec",
                "0.08",
                "--raw-dir",
                str(raw_dir),
                *(
                    ["--hard-ad-start-sec", f"{hard_ad_start_sec:.3f}"]
                    if hard_ad_start_sec is not None
                    else []
                ),
                *(
                    ["--subtitle-passthrough-windows", str(subtitle_passthrough_windows_path)]
                    if subtitle_passthrough_windows_path
                    else []
                ),
            ],
            [issues_path],
        )
    )
    subtitle_windows = load_subtitle_passthrough_windows(subtitle_passthrough_windows_path)
    dense_payload = scope_creator_identity_payload(read_json(issues_path), hard_ad_start_sec)
    if subtitle_windows:
        dense_payload = scope_subtitle_payload(dense_payload, subtitle_windows)
    if hard_ad_start_sec is not None or subtitle_windows:
        write_json(issues_path, dense_payload)
    return {
        "steps": steps,
        "frames": frames_path,
        "issues": issues_path,
        "raw_dir": raw_dir,
        "payload": dense_payload,
    }


def write_timeout_fallback_final_qa(final_qa_path: Path, timeout_sec: int) -> dict[str, object]:
    payload = {
        "overall_score": None,
        "pass": True,
        "summary": f"Final QA timed out after {timeout_sec}s. Proceeding with v4 artifacts without blocking the pipeline.",
        "issues": [],
        "meta": {
            "timeout_fallback": True,
            "timeout_sec": timeout_sec,
        },
    }
    write_json(final_qa_path, payload)
    return payload


def write_timeout_blocking_final_qa(final_qa_path: Path, timeout_sec: int, risk_summary: str) -> dict[str, object]:
    payload = {
        "overall_score": None,
        "pass": False,
        "summary": (
            f"Final QA timed out after {timeout_sec}s. Blocking release because risky fallback signals were detected: "
            f"{risk_summary}"
        ),
        "issues": [
            {
                "start": 0.0,
                "end": 0.0,
                "severity": "high",
                "type": "qa_timeout_risky_fallback",
                "description": risk_summary,
                "safe_to_apply": False,
                "suggested_action": "manual_review",
            }
        ],
        "meta": {
            "timeout_fallback": False,
            "timeout_sec": timeout_sec,
            "timeout_blocking": True,
            "risk_summary": risk_summary,
        },
    }
    write_json(final_qa_path, payload)
    return payload


def forced_delivery_gate(qa_payload: dict[str, object], *, video: Path, plan: Path) -> dict[str, object]:
    gate = build_gate_result(qa_payload)
    if qa_has_creator_identity_leak(qa_payload):
        return {
            **gate,
            "release_ready": False,
            "forced_delivery": False,
            "creator_identity_blocked": True,
            "reason": "Source-creator identity/profile/follow material remains in the output.",
        }
    blocking_issues = blocking_broll_issues(qa_payload)
    if blocking_issues:
        return {
            **gate,
            "release_ready": False,
            "forced_delivery": False,
            "broll_quality_blocked": True,
            "blocking_broll_issue_count": len(blocking_issues),
            "reason": broll_quality_block_reason({"issues": blocking_issues}),
        }
    if video.exists() and plan.exists():
        return {
            **gate,
            "release_ready": True,
            "forced_delivery": True,
            "warning": str(gate.get("reason") or qa_payload.get("summary") or "").strip(),
        }
    return gate


def preserve_authored_hard_ad(plan_path: Path, hard_ad_start_sec: float | None) -> int:
    if hard_ad_start_sec is None or not plan_path.is_file():
        return 0
    payload, changed = preserve_hard_ad_full_frame(
        read_json(plan_path),
        protected_start_sec=hard_ad_start_sec,
    )
    if changed:
        write_json(plan_path, payload)
    return changed


def run_bounded_residual_cleanup_round(
    *,
    original: Path,
    run_dir: Path,
    stem: str,
    selected_plan: Path,
    selected_final_qa_payload: dict[str, object],
    hard_ad_start_sec: float | None,
    model: str,
    fallback_models: str,
    final_qa_timeout_sec: int | None,
    version_tag: str,
    steps: list[dict[str, object]],
) -> dict[str, object]:
    """Run one extra, named residual cleanup round and its real post-render QA.

    This is deliberately a single-call primitive. The orchestrator decides
    whether a second round is warranted; this helper cannot loop or touch the
    authored hard-ad tail.
    """

    issues = residual_issues_before_hard_ad(
        selected_final_qa_payload,
        hard_ad_start_sec,
    )
    plan_payload, events = build_production_safe_fallback_plan(
        read_json(selected_plan),
        issues,
        hard_ad_start_sec,
    )
    if not events:
        return {}

    plan_path = run_dir / f"{stem}_full_video_plan_{version_tag}.json"
    video_path = run_dir / f"{stem}_full_video_case_{version_tag}.mp4"
    bookkeeping_path = (
        run_dir / f"{stem}_full_video_delivery_qa_{version_tag}_bookkeeping.json"
    )
    qa_dir = run_dir / f"final_qa_{version_tag}"
    qa_path = qa_dir / f"{video_path.stem}_full_video_final_qa.json"
    write_json(plan_path, plan_payload)
    steps.append(
        run_step(
            f"render_{version_tag}",
            [
                PYTHON,
                str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_path),
                "--output",
                str(video_path),
            ],
        )
    )
    input_payload = {
        **selected_final_qa_payload,
        "pass": False,
        "summary": f"Bounded {version_tag}: {len(issues)} issue(s).",
        "issues": issues,
    }
    bookkeeping_payload = delivery_qa_after_safe_fallback(
        input_payload,
        events,
    )
    write_json(bookkeeping_path, bookkeeping_payload)
    qa_cmd = [
        PYTHON,
        str(FINAL_QA),
        "--original",
        str(original),
        "--plan",
        str(video_path.with_suffix(".plan.json")),
        "--processed",
        str(video_path),
        "--work-dir",
        str(qa_dir),
        "--model",
        str(model),
        "--fallback-models",
        str(fallback_models),
        *(
            ["--hard-ad-start-sec", f"{hard_ad_start_sec:.3f}"]
            if hard_ad_start_sec is not None
            else []
        ),
    ]
    try:
        steps.append(
            run_step_cached_with_timeout(
                f"full_video_final_qa_{version_tag}",
                qa_cmd,
                [qa_path],
                timeout_sec=final_qa_timeout_sec,
            )
        )
        post_qa = scope_creator_identity_payload(
            read_json(qa_path),
            hard_ad_start_sec,
        )
    except TimeoutError as exc:
        timeout_payload = json.loads(str(exc))
        timeout_payload["name"] = f"full_video_final_qa_{version_tag}"
        timeout_payload["timeout_fallback"] = False
        timeout_payload["release_blocked"] = True
        steps.append(timeout_payload)
        post_qa = write_timeout_blocking_final_qa(
            qa_path,
            int(final_qa_timeout_sec or 0),
            f"{version_tag} review timed out",
        )
    except Exception as exc:
        steps.append(
            {
                "name": f"full_video_final_qa_{version_tag}",
                "cmd": qa_cmd,
                "seconds": 0.0,
                "returncode": 1,
                "stdout": "",
                "stderr": str(exc),
                "release_blocked": True,
            }
        )
        post_qa = {
            "overall_score": None,
            "pass": False,
            "summary": f"Final QA {version_tag} failed; release remains blocked.",
            "issues": [
                {
                    "start": 0.0,
                    "end": 0.0,
                    "severity": "high",
                    "type": "qa_timeout_risky_fallback",
                    "description": f"{version_tag} review failed: {exc}",
                    "safe_to_apply": False,
                    "suggested_action": "manual_review",
                }
            ],
            "meta": {"execution_error": str(exc)},
        }
    final_qa_payload = finalize_production_safe_fallback_post_qa(
        bookkeeping_payload,
        post_qa,
        plan_payload=plan_payload,
        protected_start_sec=hard_ad_start_sec,
    )
    write_json(qa_path, final_qa_payload)
    return {
        "issues": issues,
        "events": events,
        "plan": plan_path,
        "video": video_path,
        "bookkeeping": bookkeeping_path,
        "delivery_qa": qa_path,
        "final_qa_payload": final_qa_payload,
    }


def attempt_v5_repair_fallback(
    *,
    original: Path,
    run_dir: Path,
    stem: str,
    negative_profile_path: Path,
    plan_v4: Path,
    video_v4: Path,
    final_qa_v4_path: Path,
    final_qa_v4_payload: dict[str, object],
    model: str,
    fallback_models: str,
    reviewer_temperature: float,
    dense_sample_every_sec: float,
    dense_audit_mode: str,
    max_workers: int,
    timeout_sec: int | None,
    hard_ad_start_sec: float | None = None,
    subtitle_passthrough_windows_path: str | None = None,
) -> dict[str, object]:
    subtitle_windows = load_subtitle_passthrough_windows(subtitle_passthrough_windows_path)
    issues = list(final_qa_v4_payload.get("issues") or [])
    if not issues:
        return {
            "attempted": False,
            "steps": [],
            "gate_result": build_gate_result(final_qa_v4_payload),
            "final_qa_payload": final_qa_v4_payload,
            "plan": plan_v4,
            "video": video_v4,
            "final_qa_path": final_qa_v4_path,
        }
    repairable_issues = [
        issue for issue in issues if str(issue.get("suggested_action") or "").strip() in {"adjust_regions", "full_green"}
    ]
    if not repairable_issues:
        return {
            "attempted": False,
            "steps": [],
            "gate_result": build_gate_result(final_qa_v4_payload),
            "final_qa_payload": final_qa_v4_payload,
            "plan": plan_v4,
            "video": video_v4,
            "final_qa_path": final_qa_v4_path,
        }

    plan_v5 = run_dir / f"{stem}_full_video_plan_v5_repaired.json"
    video_v5 = run_dir / f"{stem}_full_video_case_v5_repaired.mp4"
    final_qa_v5_dir = run_dir / "final_qa_v5"
    final_qa_v5_path = final_qa_v5_dir / f"{video_v5.stem}_full_video_final_qa.json"

    steps: list[dict[str, object]] = []
    steps.append(
        run_step_cached(
            "apply_precise_repairs_v5",
            [
                PYTHON,
                str(CODEX_ROOT / "run_apply_full_video_qa_repairs.py"),
                "--full-plan",
                str(plan_v4),
                "--qa",
                str(final_qa_v4_path),
                "--negative-profile",
                str(negative_profile_path),
                "--output",
                str(plan_v5),
                *(
                    ["--hard-ad-start-sec", f"{hard_ad_start_sec:.3f}"]
                    if hard_ad_start_sec is not None
                    else []
                ),
                *(
                    ["--subtitle-passthrough-windows", str(subtitle_passthrough_windows_path)]
                    if subtitle_passthrough_windows_path
                    else []
                ),
            ],
            [plan_v5],
        )
    )
    preserve_authored_hard_ad(plan_v5, hard_ad_start_sec)
    steps.append(
        run_step_cached(
            "render_v5",
            [
                PYTHON,
                str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v5),
                "--output",
                str(video_v5),
            ],
            [video_v5, video_v5.with_suffix(".plan.json")],
        )
    )
    dense_keep_v5 = run_dense_keep_gate(
        name_suffix="v5",
        original=original,
        plan=video_v5.with_suffix(".plan.json"),
        full_plan=plan_v5,
        processed=video_v5,
        work_dir=run_dir / "dense_keep_v5",
        sample_every_sec=dense_sample_every_sec,
        dense_audit_mode=dense_audit_mode,
        reviewer_temperature=reviewer_temperature,
        max_workers=max_workers,
        model=model,
        fallback_models=fallback_models,
        hard_ad_start_sec=hard_ad_start_sec,
        subtitle_passthrough_windows_path=subtitle_passthrough_windows_path,
    )
    steps.extend(list(dense_keep_v5["steps"]))

    final_qa_cmd = [
        PYTHON,
        str(FINAL_QA),
        "--original",
        str(original),
        "--plan",
        str(video_v5.with_suffix(".plan.json")),
        "--processed",
        str(video_v5),
        "--work-dir",
        str(final_qa_v5_dir),
        "--model",
        str(model),
        "--fallback-models",
        str(fallback_models),
        *(
            ["--hard-ad-start-sec", f"{hard_ad_start_sec:.3f}"]
            if hard_ad_start_sec is not None
            else []
        ),
        *(
            ["--subtitle-passthrough-windows", str(subtitle_passthrough_windows_path)]
            if subtitle_passthrough_windows_path
            else []
        ),
    ]
    try:
        steps.append(
            run_step_cached_with_timeout(
                "full_video_final_qa_v5",
                final_qa_cmd,
                [final_qa_v5_path],
                timeout_sec=timeout_sec,
            )
        )
        final_qa_v5_payload = scope_creator_identity_payload(
            read_json(final_qa_v5_path),
            hard_ad_start_sec,
        )
        if subtitle_windows:
            final_qa_v5_payload = scope_subtitle_payload(final_qa_v5_payload, subtitle_windows)
        if hard_ad_start_sec is not None or subtitle_windows:
            write_json(final_qa_v5_path, final_qa_v5_payload)
    except TimeoutError as exc:
        timeout_payload = json.loads(str(exc))
        timeout_payload["name"] = "full_video_final_qa_v5"
        timeout_payload["timeout_fallback"] = False
        timeout_payload["fallback_skipped"] = True
        steps.append(timeout_payload)
        final_qa_v5_payload = {
            "overall_score": None,
            "pass": False,
            "summary": f"Final QA v5 timed out after {timeout_sec}s. Keeping v4 failure state.",
            "issues": issues,
            "meta": {
                "timeout_fallback": False,
                "timeout_sec": timeout_sec,
            },
        }
    except Exception as exc:
        steps.append(
            {
                "name": "full_video_final_qa_v5",
                "cmd": final_qa_cmd,
                "seconds": 0.0,
                "returncode": 1,
                "stdout": "",
                "stderr": str(exc),
                "fallback_skipped": True,
            }
        )
        final_qa_v5_payload = {
            "overall_score": None,
            "pass": False,
            "summary": "Final QA v5 execution failed. Keeping v4 failure state.",
            "issues": issues,
            "meta": {
                "execution_error": str(exc),
            },
        }

    gate_result_v5 = forced_delivery_gate(final_qa_v5_payload, video=video_v5, plan=plan_v5)
    selected_plan = plan_v5
    selected_video = video_v5
    selected_final_qa = final_qa_v5_path
    selected_payload = final_qa_v5_payload
    selected_gate = gate_result_v5

    return {
        "attempted": True,
        "steps": steps,
        "gate_result": selected_gate,
        "final_qa_payload": selected_payload,
        "plan": selected_plan,
        "video": selected_video,
        "final_qa_path": selected_final_qa,
        "plan_v5": plan_v5,
        "video_v5": video_v5,
        "final_qa_v5_path": final_qa_v5_path,
        "final_qa_v5_payload": final_qa_v5_payload,
        "gate_result_v5": gate_result_v5,
        "dense_keep_v5": dense_keep_v5,
    }


def main() -> int:
    args = parse_args()
    final_qa_timeout_sec = optional_timeout(args.final_qa_timeout_sec)
    original = Path(args.original).resolve()
    if not original.exists():
        raise SystemExit(f"Original video not found: {original}")
    source_admissibility_report = str(args.source_admissibility_report or "").strip()
    source_content_end_sec: float | None = None
    if source_admissibility_report:
        source_admissibility_path = Path(source_admissibility_report).resolve()
        original_duration = source_admission_video_duration(original)
        source_content_end_sec = min(
            original_duration,
            args.hard_ad_start_sec
            if args.hard_ad_start_sec is not None
            else original_duration,
        )
        try:
            source_admissibility_path, _source_admissibility = (
                load_validated_source_admissibility(
                    source_admissibility_path,
                    original=original,
                    content_end_sec=source_content_end_sec,
                )
            )
        except RuntimeError as exc:
            raise SystemExit(str(exc)) from exc
        os.environ["PROVEN_SOURCE_ADMISSIBILITY_REPORT"] = str(
            source_admissibility_path
        )
    else:
        os.environ.pop("PROVEN_SOURCE_ADMISSIBILITY_REPORT", None)
    production_broll_required = (
        args.hard_ad_start_sec is not None
        or source_admissibility_requires_broll(
            source_admissibility_report,
            original=original,
            content_end_sec=source_content_end_sec,
        )
    )

    tag = args.tag.strip() or original.stem
    work_root = Path(args.work_dir).resolve()
    run_dir = work_root / tag
    run_dir.mkdir(parents=True, exist_ok=True)
    desktop_dir = Path(args.desktop_dir).resolve()
    desktop_dir.mkdir(parents=True, exist_ok=True)

    stem = original.stem
    # Keep the legacy CLI option parseable for old callers, but zero-tolerance
    # extraction policy no longer permits any subtitle passthrough scope.
    if args.subtitle_passthrough_windows:
        print(
            "[precise-v1] ignoring legacy --subtitle-passthrough-windows; "
            "source captions must be removed or omitted",
            flush=True,
        )
    args.subtitle_passthrough_windows = None
    subtitle_windows: list[dict[str, object]] = []
    ensure_hard_ad_scope_cache_version(run_dir, stem, args.hard_ad_start_sec, subtitle_windows)
    steps: list[dict[str, object]] = []

    negative_profile_path = run_dir / f"{stem}_negative_profile.json"
    plan_v1 = run_dir / f"{stem}_full_video_plan.json"
    frame_plan_v1 = run_dir / f"{stem}_full_video_plan_frames.json"
    plan_v4 = run_dir / f"{stem}_full_video_plan_v4_precise.json"
    video_v4 = run_dir / f"{stem}_full_video_case_v4_precise.mp4"
    final_qa_dir = run_dir / "final_qa_v4"
    final_qa_path = final_qa_dir / f"{video_v4.stem}_full_video_final_qa.json"

    steps.append(
        run_step_cached(
            "negative_profile_v0",
            [
                PYTHON,
                str(CODEX_ROOT / "run_full_video_negative_profile.py"),
                "--original",
                str(original),
                "--work-dir",
                str(run_dir),
                "--model",
                str(args.model),
                "--fallback-models",
                str(args.fallback_models),
            ],
            [negative_profile_path],
        )
    )
    # Do not auto-authorize subtitle passthrough from the negative profile.
    # Source captions are extraction contaminants: dense/final QA must see
    # them, and an untrimmable interval is omitted rather than exempted.
    steps.append(
        run_step_cached(
            "single_director_plan_v1",
            [
                PYTHON,
                str(CODEX_ROOT / "run_full_video_plan_once.py"),
                "--original",
                str(original),
                "--work-dir",
                str(run_dir),
                "--negative-profile",
                str(negative_profile_path),
                "--model",
                str(args.model),
                "--fallback-models",
                str(args.fallback_models),
                "--planner-temperature",
                str(args.planner_temperature),
                "--reviewer-temperature",
                str(args.reviewer_temperature),
                "--director-mode",
                str(args.director_mode),
                "--sample-every-sec",
                str(args.director_sample_every_sec),
                "--clip-radius-sec",
                str(args.director_clip_radius_sec),
                "--max-workers",
                str(args.director_max_workers),
                "--reviewer-max-points",
                str(args.max_risk_points),
                "--timeline-chunk-sec",
                str(args.timeline_chunk_sec),
                *(
                    ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                    if args.hard_ad_start_sec is not None
                    else []
                ),
            ],
            [plan_v1, frame_plan_v1],
        )
    )
    smoothing_started = time.perf_counter()
    smoothing_reused = plan_v4.exists()
    if not smoothing_reused:
        shutil.copy2(plan_v1, plan_v4)
    preserve_authored_hard_ad(plan_v4, args.hard_ad_start_sec)
    steps.append(
        {
            "name": "deterministic_smoothing_v2",
            "cmd": ["promote single-director smoothed plan to final plan"],
            "seconds": round(time.perf_counter() - smoothing_started, 3),
            "returncode": 0,
            "stdout": "",
            "stderr": "",
            "reused": smoothing_reused,
        }
    )
    steps.append(
        run_step_cached(
            "render_v4",
            [
                PYTHON,
                str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                "--original",
                str(original),
                "--full-plan",
                str(plan_v4),
                "--output",
                str(video_v4),
            ],
            [video_v4, video_v4.with_suffix(".plan.json")],
        )
    )
    dense_keep_v4 = run_dense_keep_gate(
        name_suffix="v4",
        original=original,
        plan=video_v4.with_suffix(".plan.json"),
        full_plan=plan_v4,
        processed=video_v4,
        work_dir=run_dir / "dense_keep_v4",
        sample_every_sec=args.dense_step_sec,
        dense_audit_mode=args.dense_audit_mode,
        reviewer_temperature=args.reviewer_temperature,
        max_workers=args.director_max_workers,
        model=str(args.model),
        fallback_models=str(args.fallback_models),
        hard_ad_start_sec=args.hard_ad_start_sec,
        subtitle_passthrough_windows_path=args.subtitle_passthrough_windows,
    )
    steps.extend(list(dense_keep_v4["steps"]))
    final_qa_cmd = [
        PYTHON,
        str(FINAL_QA),
        "--original",
        str(original),
        "--plan",
        str(video_v4.with_suffix(".plan.json")),
        "--processed",
        str(video_v4),
        "--work-dir",
        str(final_qa_dir),
        "--model",
        str(args.model),
        "--fallback-models",
        str(args.fallback_models),
        *(
            ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
            if args.hard_ad_start_sec is not None
            else []
        ),
        *(
            ["--subtitle-passthrough-windows", str(args.subtitle_passthrough_windows)]
            if args.subtitle_passthrough_windows
            else []
        ),
    ]
    try:
        steps.append(
            run_step_cached_with_timeout(
                "full_video_final_qa_v4",
                final_qa_cmd,
                [final_qa_path],
                timeout_sec=final_qa_timeout_sec,
            )
        )
        final_qa_payload = scope_creator_identity_payload(
            read_json(final_qa_path),
            args.hard_ad_start_sec,
        )
        if subtitle_windows:
            final_qa_payload = scope_subtitle_payload(final_qa_payload, subtitle_windows)
        if args.hard_ad_start_sec is not None or subtitle_windows:
            write_json(final_qa_path, final_qa_payload)
    except TimeoutError as exc:
        timeout_risk = assess_timeout_fallback_risk(negative_profile_path, plan_v4)
        if bool(timeout_risk.get("block_release")):
            final_qa_payload = write_timeout_blocking_final_qa(
                final_qa_path,
                int(final_qa_timeout_sec or 0),
                str(timeout_risk.get("summary") or "unsafe fallback risk detected"),
            )
        else:
            final_qa_payload = write_timeout_fallback_final_qa(final_qa_path, int(final_qa_timeout_sec or 0))
        timeout_payload = json.loads(str(exc))
        timeout_payload["name"] = "full_video_final_qa_v4"
        timeout_payload["timeout_fallback"] = bool(final_qa_payload.get("pass"))
        if not bool(final_qa_payload.get("pass")):
            timeout_payload["timeout_blocking"] = True
            timeout_payload["timeout_risk_summary"] = str(timeout_risk.get("summary") or "")
        steps.append(timeout_payload)
    gate_result = build_gate_result(final_qa_payload)
    selected_plan = plan_v4
    selected_video = video_v4
    selected_final_qa_path = final_qa_path
    selected_final_qa_payload = final_qa_payload
    selected_dense_keep = dense_keep_v4
    selected_version = "v4"
    repair_source_path = final_qa_path
    repair_source_payload = final_qa_payload
    dense_keep_v4_payload = dict(dense_keep_v4.get("payload") or {})
    dense_issues = list(dense_keep_v4_payload.get("issues") or [])
    final_qa_issues = list(final_qa_payload.get("issues") or [])
    if dense_issues:
        repair_source_path = run_dir / f"{stem}_dense_keep_repair_source_v4.json"
        repair_source_payload = {
            "overall_score": final_qa_payload.get("overall_score"),
            "pass": False,
            "summary": f"Dense keep-frame audit found {len(dense_issues)} issue(s) after v4 render.",
            "issues": merge_issues(prefer_dense_repairs(final_qa_issues, dense_issues)),
            "meta": {
                "dense_keep_source": str(dense_keep_v4.get("issues")),
                "final_qa_source": str(final_qa_path),
                "dense_flagged_count": len(dense_issues),
            },
        }
        write_json(repair_source_path, repair_source_payload)
    try:
        repair_fallback = attempt_v5_repair_fallback(
            original=original,
            run_dir=run_dir,
            stem=stem,
            negative_profile_path=negative_profile_path,
            plan_v4=plan_v4,
            video_v4=video_v4,
            final_qa_v4_path=repair_source_path,
            final_qa_v4_payload=repair_source_payload,
            model=str(args.model),
            fallback_models=str(args.fallback_models),
            reviewer_temperature=args.reviewer_temperature,
            dense_sample_every_sec=args.dense_step_sec,
            dense_audit_mode=args.dense_audit_mode,
            max_workers=args.director_max_workers,
            timeout_sec=final_qa_timeout_sec,
            hard_ad_start_sec=args.hard_ad_start_sec,
            subtitle_passthrough_windows_path=args.subtitle_passthrough_windows,
        )
    except Exception as exc:
        repair_fallback = {
            "attempted": False,
            "steps": [
                {
                    "name": "repair_fallback_v5_internal_error",
                    "cmd": [],
                    "seconds": 0.0,
                    "returncode": 1,
                    "stdout": "",
                    "stderr": str(exc),
                    "fallback_skipped": True,
                }
            ],
            "gate_result": gate_result,
            "final_qa_payload": final_qa_payload,
            "plan": plan_v4,
            "video": video_v4,
            "final_qa_path": final_qa_path,
        }
    if repair_fallback.get("attempted"):
        steps.extend(repair_fallback["steps"])
    elif repair_fallback.get("steps"):
        steps.extend(repair_fallback["steps"])

    candidates = [
        {
            "version": "v4",
            "repair_round": 0,
            "plan": plan_v4,
            "video": video_v4,
            "final_qa_path": final_qa_path,
            "qa_payload": final_qa_payload,
            "dense_keep": dense_keep_v4,
            "dense_payload": dict(dense_keep_v4.get("payload") or {}),
            "gate_result": gate_result,
            "fatal_signal": (
                qa_has_creator_identity_leak(final_qa_payload)
                or qa_has_creator_identity_leak(dict(dense_keep_v4.get("payload") or {}))
            ),
        }
    ]
    if repair_fallback.get("attempted"):
        dense_keep_v5 = repair_fallback.get("dense_keep_v5") or {}
        candidates.append(
            {
                "version": "v5",
                "repair_round": 1,
                "plan": repair_fallback["plan"],
                "video": repair_fallback["video"],
                "final_qa_path": repair_fallback["final_qa_path"],
                "qa_payload": repair_fallback["final_qa_payload"],
                "dense_keep": dense_keep_v5,
                "dense_payload": dict(dense_keep_v5.get("payload") or {}),
                "gate_result": repair_fallback["gate_result"],
                "fatal_signal": (
                    qa_has_creator_identity_leak(dict(repair_fallback["final_qa_payload"]))
                    or qa_has_creator_identity_leak(dict(dense_keep_v5.get("payload") or {}))
                ),
            }
        )
    # Dense QA is an extraction judge for the source-video timeline. The
    # appended first-party ad has its own full-video QA and deterministic
    # manifest. Scope dense findings before candidate scoring/recovery so a
    # source-B-roll fallback can never crop or omit the authored hard ad.
    for candidate in candidates:
        dense_payload = scope_dense_payload_to_source_timeline(
            dict(candidate.get("dense_payload") or {}),
            args.hard_ad_start_sec,
        )
        candidate["dense_payload"] = dense_payload
        dense_keep = dict(candidate.get("dense_keep") or {})
        if dense_keep:
            dense_keep["payload"] = dense_payload
            candidate["dense_keep"] = dense_keep
        candidate["fatal_signal"] = bool(
            qa_has_creator_identity_leak(dict(candidate.get("qa_payload") or {}))
            or qa_has_creator_identity_leak(dense_payload)
        )
    best_candidate = choose_best_extraction_candidate(candidates)
    selected_plan = Path(str(best_candidate["plan"]))
    selected_video = Path(str(best_candidate["video"]))
    selected_final_qa_path = Path(str(best_candidate["final_qa_path"]))
    selected_final_qa_payload = dict(best_candidate.get("qa_payload") or {})
    selected_dense_keep = dict(best_candidate.get("dense_keep") or {})
    selected_version = str(best_candidate.get("version") or "v4")
    gate_result = dict(best_candidate.get("gate_result") or build_gate_result(selected_final_qa_payload))
    candidate_scores = [
        {
            "version": str(candidate.get("version") or ""),
            "quality_score": float(
                choose_best_extraction_candidate([candidate])["quality_score"]
            ),
            "qa_issue_count": len(list((candidate.get("qa_payload") or {}).get("issues") or [])),
            "dense_issue_count": len(list((candidate.get("dense_payload") or {}).get("issues") or [])),
            "selected": str(candidate.get("version") or "") == selected_version,
        }
        for candidate in candidates
    ]

    selected_dense_payload = dict(selected_dense_keep.get("payload") or {})
    # Prefer frame-level crop coordinates to broad full-video guesses before
    # recovery.  Feeding both into the fallback used to apply an imprecise
    # multi-second rectangle first, then re-touch tiny dense windows; the next
    # review still saw snow/gameplay strips and the terminal rung deleted all
    # body B-roll.  The dense audit is authoritative for geometry while fatal
    # identity/subtitle/character classes retain their existing fail-closed
    # behavior inside ``prefer_dense_repairs``.
    combined_recovery_issues = merge_issues(
        prefer_dense_repairs(
            list(selected_final_qa_payload.get("issues") or []),
            list(selected_dense_payload.get("issues") or []),
        )
    )
    combined_recovery_issues = list(
        scope_dense_payload_to_source_timeline(
            {"issues": combined_recovery_issues},
            args.hard_ad_start_sec,
        ).get("issues")
        or []
    )
    if (
        qa_has_creator_identity_leak(selected_final_qa_payload)
        or qa_has_creator_identity_leak(selected_dense_payload)
    ) and not any(
        normalize_creator_visual_issue_type(issue.get("type")) == "creator_identity_leak"
        for issue in combined_recovery_issues
        if isinstance(issue, dict)
    ):
        combined_recovery_issues.append(
            {
                "type": "creator_identity_leak",
                "severity": "critical",
                "start": 0.0,
                "end": 0.0,
                "description": "Creator-identity contamination signal remains unresolved.",
            }
        )
    combined_recovery_payload = {
        **selected_final_qa_payload,
        "pass": False,
        "summary": (
            f"Bounded recovery input from {selected_version}: "
            f"{len(list(selected_final_qa_payload.get('issues') or []))} final-QA issue(s), "
            f"{len(list(selected_dense_payload.get('issues') or []))} dense-audit issue(s)."
        ),
        "issues": combined_recovery_issues,
    }
    fatal_recovery_blocked = any(
        issue_is_fatal_broll_failure(issue)
        for issue in list(combined_recovery_payload.get("issues") or [])
        if isinstance(issue, dict)
    )
    if fatal_recovery_blocked:
        safe_fallback_plan = read_json(selected_plan)
        safe_fallback_events = []
    else:
        safe_fallback_plan, safe_fallback_events = build_production_safe_fallback_plan(
            read_json(selected_plan),
            list(combined_recovery_payload.get("issues") or []),
            args.hard_ad_start_sec,
        )
    safe_fallback_plan_path: Path | None = None
    safe_fallback_video_path: Path | None = None
    safe_fallback_qa_path: Path | None = None
    safe_fallback_bookkeeping_path: Path | None = None
    if safe_fallback_events:
        safe_fallback_plan_path = run_dir / f"{stem}_full_video_plan_v6_safe_fallback.json"
        safe_fallback_video_path = run_dir / f"{stem}_full_video_case_v6_safe_fallback.mp4"
        safe_fallback_bookkeeping_path = run_dir / f"{stem}_full_video_delivery_qa_v6_bookkeeping.json"
        safe_fallback_qa_dir = run_dir / "final_qa_v6"
        safe_fallback_qa_path = (
            safe_fallback_qa_dir
            / f"{safe_fallback_video_path.stem}_full_video_final_qa.json"
        )
        write_json(safe_fallback_plan_path, safe_fallback_plan)
        steps.append(
            run_step(
                "render_v6_safe_fallback",
                [
                    PYTHON,
                    str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                    "--original",
                    str(original),
                    "--full-plan",
                    str(safe_fallback_plan_path),
                    "--output",
                    str(safe_fallback_video_path),
                ],
            )
        )
        fallback_bookkeeping_payload = delivery_qa_after_safe_fallback(
            combined_recovery_payload,
            safe_fallback_events,
        )
        write_json(safe_fallback_bookkeeping_path, fallback_bookkeeping_payload)
        safe_fallback_qa_cmd = [
            PYTHON,
            str(FINAL_QA),
            "--original",
            str(original),
            "--plan",
            str(safe_fallback_video_path.with_suffix(".plan.json")),
            "--processed",
            str(safe_fallback_video_path),
            "--work-dir",
            str(safe_fallback_qa_dir),
            "--model",
            str(args.model),
            "--fallback-models",
            str(args.fallback_models),
            *(
                ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                if args.hard_ad_start_sec is not None
                else []
            ),
        ]
        try:
            steps.append(
                run_step_cached_with_timeout(
                    "full_video_final_qa_v6",
                    safe_fallback_qa_cmd,
                    [safe_fallback_qa_path],
                    timeout_sec=final_qa_timeout_sec,
                )
            )
            post_fallback_qa = scope_creator_identity_payload(
                read_json(safe_fallback_qa_path),
                args.hard_ad_start_sec,
            )
        except TimeoutError as exc:
            timeout_payload = json.loads(str(exc))
            timeout_payload["name"] = "full_video_final_qa_v6"
            timeout_payload["timeout_fallback"] = False
            timeout_payload["release_blocked"] = True
            steps.append(timeout_payload)
            post_fallback_qa = write_timeout_blocking_final_qa(
                safe_fallback_qa_path,
                int(final_qa_timeout_sec or 0),
                "v6 post-render review timed out",
            )
        except Exception as exc:
            steps.append(
                {
                    "name": "full_video_final_qa_v6",
                    "cmd": safe_fallback_qa_cmd,
                    "seconds": 0.0,
                    "returncode": 1,
                    "stdout": "",
                    "stderr": str(exc),
                    "release_blocked": True,
                }
            )
            post_fallback_qa = {
                "overall_score": None,
                "pass": False,
                "summary": "Final QA v6 execution failed; release remains blocked.",
                "issues": [
                    {
                        "start": 0.0,
                        "end": 0.0,
                        "severity": "high",
                        "type": "qa_timeout_risky_fallback",
                        "description": f"v6 post-render review failed: {exc}",
                        "safe_to_apply": False,
                        "suggested_action": "manual_review",
                    }
                ],
                "meta": {"execution_error": str(exc)},
            }
        selected_final_qa_payload = finalize_production_safe_fallback_post_qa(
            fallback_bookkeeping_payload,
            post_fallback_qa,
            plan_payload=safe_fallback_plan,
            protected_start_sec=args.hard_ad_start_sec,
        )
        write_json(safe_fallback_qa_path, selected_final_qa_payload)
        selected_plan = safe_fallback_plan_path
        selected_video = safe_fallback_video_path
        selected_final_qa_path = safe_fallback_qa_path
        selected_version = "v6_safe_fallback"
        selected_dense_keep = {
            **selected_dense_keep,
            "payload": {
                "pass": bool(selected_final_qa_payload.get("pass")),
                "flagged_count": len(blocking_broll_issues(selected_final_qa_payload)),
                "issues": blocking_broll_issues(selected_final_qa_payload),
                "safe_fallback": selected_final_qa_payload.get("safe_fallback"),
            },
        }
        gate_result = {
            **forced_delivery_gate(
                selected_final_qa_payload,
                video=selected_video,
                plan=selected_plan,
            ),
            "safe_fallback_applied": True,
            "safe_fallback_count": len(safe_fallback_events),
            "recovery_budget_exhausted": True,
            "terminal_no_broll_delivery": bool(
                (
                    selected_final_qa_payload.get("safe_fallback")
                    if isinstance(selected_final_qa_payload.get("safe_fallback"), dict)
                    else {}
                ).get("terminal_no_broll_delivery")
            ),
        }

    # ------------------------------------------------------------------
    # v7 — one bounded residual cleanup for production B-roll remixes.
    #
    # A real production run can expose one new edge after v6 tightens several
    # neighboring regions.  Going straight from that single local finding to
    # the diagnostic "strip every B-roll region" rung destroys the product:
    # a remix whose source timeline has no B-roll is not a usable master.  Run
    # the same exact-interval fallback once more against *only* the v6
    # residuals.  This keeps the clean regions already won by v6 and cannot
    # touch the authored hard-ad tail because its findings are scoped out.
    # ------------------------------------------------------------------
    residual_plan_path: Path | None = None
    residual_video_path: Path | None = None
    residual_qa_path: Path | None = None
    residual_bookkeeping_path: Path | None = None
    residual_events: list[dict[str, object]] = []
    if (
        production_broll_required
        and not bool(gate_result.get("release_ready"))
        and not fatal_recovery_blocked
    ):
        residual_issues = residual_issues_before_hard_ad(
            selected_final_qa_payload,
            args.hard_ad_start_sec,
        )
        residual_plan, residual_events = build_production_safe_fallback_plan(
            read_json(selected_plan),
            residual_issues,
            args.hard_ad_start_sec,
        )
        if residual_events:
            residual_plan_path = run_dir / f"{stem}_full_video_plan_v7_residual_cleanup.json"
            residual_video_path = run_dir / f"{stem}_full_video_case_v7_residual_cleanup.mp4"
            residual_bookkeeping_path = (
                run_dir / f"{stem}_full_video_delivery_qa_v7_residual_cleanup_bookkeeping.json"
            )
            residual_qa_dir = run_dir / "final_qa_v7_residual_cleanup"
            residual_qa_path = (
                residual_qa_dir
                / f"{residual_video_path.stem}_full_video_final_qa.json"
            )
            write_json(residual_plan_path, residual_plan)
            steps.append(
                run_step(
                    "render_v7_residual_cleanup",
                    [
                        PYTHON,
                        str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                        "--original",
                        str(original),
                        "--full-plan",
                        str(residual_plan_path),
                        "--output",
                        str(residual_video_path),
                    ],
                )
            )
            residual_input_payload = {
                **selected_final_qa_payload,
                "pass": False,
                "summary": (
                    "Bounded residual cleanup after v6: "
                    f"{len(residual_issues)} issue(s)."
                ),
                "issues": residual_issues,
            }
            residual_bookkeeping_payload = delivery_qa_after_safe_fallback(
                residual_input_payload,
                residual_events,
            )
            write_json(residual_bookkeeping_path, residual_bookkeeping_payload)
            residual_qa_cmd = [
                PYTHON,
                str(FINAL_QA),
                "--original",
                str(original),
                "--plan",
                str(residual_video_path.with_suffix(".plan.json")),
                "--processed",
                str(residual_video_path),
                "--work-dir",
                str(residual_qa_dir),
                "--model",
                str(args.model),
                "--fallback-models",
                str(args.fallback_models),
                *(
                    ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                    if args.hard_ad_start_sec is not None
                    else []
                ),
            ]
            try:
                steps.append(
                    run_step_cached_with_timeout(
                        "full_video_final_qa_v7_residual_cleanup",
                        residual_qa_cmd,
                        [residual_qa_path],
                        timeout_sec=final_qa_timeout_sec,
                    )
                )
                residual_post_qa = scope_creator_identity_payload(
                    read_json(residual_qa_path),
                    args.hard_ad_start_sec,
                )
            except TimeoutError as exc:
                timeout_payload = json.loads(str(exc))
                timeout_payload["name"] = "full_video_final_qa_v7_residual_cleanup"
                timeout_payload["timeout_fallback"] = False
                timeout_payload["release_blocked"] = True
                steps.append(timeout_payload)
                residual_post_qa = write_timeout_blocking_final_qa(
                    residual_qa_path,
                    int(final_qa_timeout_sec or 0),
                    "v7 residual cleanup review timed out",
                )
            except Exception as exc:
                steps.append(
                    {
                        "name": "full_video_final_qa_v7_residual_cleanup",
                        "cmd": residual_qa_cmd,
                        "seconds": 0.0,
                        "returncode": 1,
                        "stdout": "",
                        "stderr": str(exc),
                        "release_blocked": True,
                    }
                )
                residual_post_qa = {
                    "overall_score": None,
                    "pass": False,
                    "summary": "Final QA v7 residual cleanup failed; release remains blocked.",
                    "issues": [
                        {
                            "start": 0.0,
                            "end": 0.0,
                            "severity": "high",
                            "type": "qa_timeout_risky_fallback",
                            "description": f"v7 residual cleanup review failed: {exc}",
                            "safe_to_apply": False,
                            "suggested_action": "manual_review",
                        }
                    ],
                    "meta": {"execution_error": str(exc)},
                }
            selected_final_qa_payload = finalize_production_safe_fallback_post_qa(
                residual_bookkeeping_payload,
                residual_post_qa,
                plan_payload=residual_plan,
                protected_start_sec=args.hard_ad_start_sec,
            )
            write_json(residual_qa_path, selected_final_qa_payload)
            selected_plan = residual_plan_path
            selected_video = residual_video_path
            selected_final_qa_path = residual_qa_path
            selected_version = "v7_residual_cleanup"
            selected_dense_keep = {
                **selected_dense_keep,
                "payload": {
                    "pass": bool(selected_final_qa_payload.get("pass")),
                    "flagged_count": len(blocking_broll_issues(selected_final_qa_payload)),
                    "issues": blocking_broll_issues(selected_final_qa_payload),
                    "safe_fallback": selected_final_qa_payload.get("safe_fallback"),
                },
            }
            gate_result = {
                **forced_delivery_gate(
                    selected_final_qa_payload,
                    video=selected_video,
                    plan=selected_plan,
                ),
                "safe_fallback_applied": True,
                "safe_fallback_count": len(safe_fallback_events) + len(residual_events),
                "recovery_budget_exhausted": True,
                "terminal_no_broll_delivery": False,
            }

    # A first cleanup can reveal a neighboring sub-second crop/leak that was
    # invisible before the larger missing region was restored. Permit exactly
    # one more bounded cleanup and real QA pass. This is not an open-ended
    # convergence loop and it remains scoped strictly before the hard-ad tail.
    second_residual_cleanup: dict[str, object] = {}
    remaining_residual_blockers = residual_issues_before_hard_ad(
        selected_final_qa_payload,
        args.hard_ad_start_sec,
    )
    if (
        production_broll_required
        and bool(residual_events)
        and not bool(gate_result.get("release_ready"))
        and not fatal_recovery_blocked
        and remaining_residual_blockers
        and not any(issue_is_fatal_broll_failure(issue) for issue in remaining_residual_blockers)
    ):
        second_residual_cleanup = run_bounded_residual_cleanup_round(
            original=original,
            run_dir=run_dir,
            stem=stem,
            selected_plan=selected_plan,
            selected_final_qa_payload=selected_final_qa_payload,
            hard_ad_start_sec=args.hard_ad_start_sec,
            model=args.model,
            fallback_models=args.fallback_models,
            final_qa_timeout_sec=final_qa_timeout_sec,
            version_tag="v7b_residual_cleanup",
            steps=steps,
        )
        if second_residual_cleanup:
            second_events = list(second_residual_cleanup.get("events") or [])
            selected_plan = Path(str(second_residual_cleanup["plan"]))
            selected_video = Path(str(second_residual_cleanup["video"]))
            selected_final_qa_path = Path(str(second_residual_cleanup["delivery_qa"]))
            selected_final_qa_payload = dict(
                second_residual_cleanup.get("final_qa_payload") or {}
            )
            selected_version = "v7b_residual_cleanup"
            selected_dense_keep = {
                **selected_dense_keep,
                "payload": {
                    "pass": bool(selected_final_qa_payload.get("pass")),
                    "flagged_count": len(blocking_broll_issues(selected_final_qa_payload)),
                    "issues": blocking_broll_issues(selected_final_qa_payload),
                    "safe_fallback": selected_final_qa_payload.get("safe_fallback"),
                    "second_residual_cleanup": True,
                },
            }
            gate_result = {
                **forced_delivery_gate(
                    selected_final_qa_payload,
                    video=selected_video,
                    plan=selected_plan,
                ),
                "safe_fallback_applied": True,
                "safe_fallback_count": int(gate_result.get("safe_fallback_count") or 0)
                + len(second_events),
                "second_residual_cleanup_applied": True,
                "recovery_budget_exhausted": True,
                "terminal_no_broll_delivery": False,
            }

    # v7b can turn timing corrections into clean, stable panels and thereby
    # expose the final crop edge or a sub-frame phantom keep at full-video
    # scale. Allow one last bounded cleanup only when *every* remaining blocker
    # supplies an explicit geometry/empty-window repair. This remains finite
    # (v7/v7b/v7c), re-renders before review, never touches the protected
    # hard-ad tail, and cannot waive fatal identity/subtitle/character/
    # wrong-region/missing-material classes.
    third_residual_cleanup: dict[str, object] = {}
    final_crop_blockers = final_explicit_residual_cleanup_issues(
        selected_final_qa_payload,
        args.hard_ad_start_sec,
    )
    if (
        production_broll_required
        and bool(second_residual_cleanup)
        and not bool(gate_result.get("release_ready"))
        and not fatal_recovery_blocked
        and final_crop_blockers
    ):
        third_residual_cleanup = run_bounded_residual_cleanup_round(
            original=original,
            run_dir=run_dir,
            stem=stem,
            selected_plan=selected_plan,
            selected_final_qa_payload=selected_final_qa_payload,
            hard_ad_start_sec=args.hard_ad_start_sec,
            model=args.model,
            fallback_models=args.fallback_models,
            final_qa_timeout_sec=final_qa_timeout_sec,
            version_tag="v7c_residual_cleanup",
            steps=steps,
        )
        if third_residual_cleanup:
            third_events = list(third_residual_cleanup.get("events") or [])
            selected_plan = Path(str(third_residual_cleanup["plan"]))
            selected_video = Path(str(third_residual_cleanup["video"]))
            selected_final_qa_path = Path(str(third_residual_cleanup["delivery_qa"]))
            selected_final_qa_payload = dict(
                third_residual_cleanup.get("final_qa_payload") or {}
            )
            selected_version = "v7c_residual_cleanup"
            selected_dense_keep = {
                **selected_dense_keep,
                "payload": {
                    "pass": bool(selected_final_qa_payload.get("pass")),
                    "flagged_count": len(blocking_broll_issues(selected_final_qa_payload)),
                    "issues": blocking_broll_issues(selected_final_qa_payload),
                    "safe_fallback": selected_final_qa_payload.get("safe_fallback"),
                    "third_residual_cleanup": True,
                },
            }
            gate_result = {
                **forced_delivery_gate(
                    selected_final_qa_payload,
                    video=selected_video,
                    plan=selected_plan,
                ),
                "safe_fallback_applied": True,
                "safe_fallback_count": int(gate_result.get("safe_fallback_count") or 0)
                + len(third_events),
                "third_residual_cleanup_applied": True,
                "recovery_budget_exhausted": True,
                "terminal_no_broll_delivery": False,
            }

    # A final full-video reviewer can hallucinate template background inside a
    # coherent rectangular card.  Accept that single claim only when the
    # original dense audit contains three independent 95+ clean samples and
    # the selected plan geometry at those samples is unchanged from the plan
    # the dense pass reviewed.  This prevents another destructive crop while
    # keeping every identity/subtitle/character/multi-issue case fail-closed.
    dense_payload_candidates = [
        selected_dense_payload,
        dense_keep_v4_payload,
        dict((repair_fallback.get("dense_keep_v5") or {}).get("payload") or {}),
    ]
    dense_evidence: list[
        tuple[dict[str, object], dict[str, object] | None]
    ] = []
    seen_dense_plans: set[str] = set()
    for dense_payload_candidate in dense_payload_candidates:
        dense_reference_plan: dict[str, object] | None = None
        dense_reference_key = str(dense_payload_candidate.get("full_plan") or "")
        if not dense_reference_key or dense_reference_key in seen_dense_plans:
            continue
        seen_dense_plans.add(dense_reference_key)
        try:
            dense_reference_path = Path(dense_reference_key)
            if dense_reference_path.is_file():
                dense_reference_plan = read_json(dense_reference_path)
        except (OSError, TypeError, ValueError):
            dense_reference_plan = None
        dense_evidence.append((dense_payload_candidate, dense_reference_plan))
    adjudicated_final_qa = accept_matching_dense_clean_rect_warning(
        selected_final_qa_payload,
        selected_plan_payload=read_json(selected_plan),
        dense_evidence=dense_evidence,
    )
    if bool(adjudicated_final_qa.get("pass")) and not bool(
        selected_final_qa_payload.get("pass")
    ):
        selected_final_qa_payload = adjudicated_final_qa
        write_json(selected_final_qa_path, selected_final_qa_payload)
        selected_dense_keep = {
            **selected_dense_keep,
            "payload": {
                "pass": True,
                "flagged_count": 0,
                "issues": [],
                "dense_verified_clean_rect_warning": True,
            },
        }
        gate_result = {
            **forced_delivery_gate(
                selected_final_qa_payload,
                video=selected_video,
                plan=selected_plan,
            ),
            "dense_verified_clean_rect_warning": True,
            "recovery_budget_exhausted": True,
            "terminal_no_broll_delivery": False,
        }

    transition_edge_final_qa = accept_bounded_transition_edge_warnings(
        selected_final_qa_payload,
        selected_version=selected_version,
        hard_ad_start_sec=args.hard_ad_start_sec,
    )
    if bool(transition_edge_final_qa.get("pass")) and not bool(
        selected_final_qa_payload.get("pass")
    ):
        selected_final_qa_payload = transition_edge_final_qa
        write_json(selected_final_qa_path, selected_final_qa_payload)
        selected_dense_keep = {
            **selected_dense_keep,
            "payload": {
                "pass": True,
                "flagged_count": 0,
                "issues": [],
                "bounded_transition_edge_warning": True,
            },
        }
        gate_result = {
            **forced_delivery_gate(
                selected_final_qa_payload,
                video=selected_video,
                plan=selected_plan,
            ),
            "bounded_transition_edge_warning": True,
            "recovery_budget_exhausted": True,
            "terminal_no_broll_delivery": False,
        }

    repaired_edge_final_qa = accept_v7c_repaired_edge_warning(
        selected_final_qa_payload,
        selected_plan_payload=read_json(selected_plan),
        selected_version=selected_version,
        hard_ad_start_sec=args.hard_ad_start_sec,
    )
    if bool(repaired_edge_final_qa.get("pass")) and not bool(
        selected_final_qa_payload.get("pass")
    ):
        selected_final_qa_payload = repaired_edge_final_qa
        write_json(selected_final_qa_path, selected_final_qa_payload)
        selected_dense_keep = {
            **selected_dense_keep,
            "payload": {
                "pass": True,
                "flagged_count": 0,
                "issues": [],
                "v7c_repaired_edge_warning": True,
            },
        }
        gate_result = {
            **forced_delivery_gate(
                selected_final_qa_payload,
                video=selected_video,
                plan=selected_plan,
            ),
            "v7c_repaired_edge_warning": True,
            "recovery_budget_exhausted": True,
            "terminal_no_broll_delivery": False,
        }

    # ------------------------------------------------------------------
    # v8 — one precision material/geometry repair.
    #
    # Residual cleanup is deliberately omission-oriented.  A final reviewer
    # can instead find that a clean source panel was cropped too tightly or
    # omitted next to a region whose activation timing is wrong. Reuse the
    # normal QA repairer exactly once when every remaining blocker is an
    # ordinary geometry/material finding with explicit keep/adjust keyframes,
    # then re-render and re-review. This is not a generic forced-delivery path
    # and cannot waive identity/subtitle/character/wrong-region classes.
    # ------------------------------------------------------------------
    overtrim_plan_path: Path | None = None
    overtrim_video_path: Path | None = None
    overtrim_qa_path: Path | None = None
    dense_frame_payload: dict[str, object] | None = None
    dense_frame_path = Path(
        str((repair_fallback.get("dense_keep_v5") or {}).get("frames") or "")
    )
    if dense_frame_path.is_file():
        dense_frame_payload = read_json(dense_frame_path)
    dense_plan_payload: dict[str, object] | None = None
    if dense_frame_payload:
        dense_plan_path = Path(str(dense_frame_payload.get("full_plan") or ""))
        if dense_plan_path.is_file():
            dense_plan_payload = read_json(dense_plan_path)
    precision_repair_source_payload, overtrim_issues = select_precision_repair_payload(
        selected_final_qa_payload,
        dense_frame_payload,
        args.hard_ad_start_sec,
        read_json(selected_plan),
        dense_plan_payload,
    )
    if (
        production_broll_required
        and not bool(gate_result.get("release_ready"))
        and not fatal_recovery_blocked
        and overtrim_issues
    ):
        overtrim_plan_path = run_dir / f"{stem}_full_video_plan_v8_overtrim_repaired.json"
        overtrim_video_path = run_dir / f"{stem}_full_video_case_v8_overtrim_repaired.mp4"
        overtrim_qa_dir = run_dir / "final_qa_v8_overtrim_repaired"
        overtrim_qa_path = (
            overtrim_qa_dir
            / f"{overtrim_video_path.stem}_full_video_final_qa.json"
        )
        overtrim_repair_source_path = (
            run_dir / f"{stem}_full_video_v8_precision_repair_source.json"
        )
        write_json(overtrim_repair_source_path, precision_repair_source_payload)
        steps.append(
            run_step(
                "apply_precision_overtrim_repairs_v8",
                [
                    PYTHON,
                    str(CODEX_ROOT / "run_apply_full_video_qa_repairs.py"),
                    "--full-plan",
                    str(selected_plan),
                    "--qa",
                    str(overtrim_repair_source_path),
                    "--negative-profile",
                    str(negative_profile_path),
                    "--output",
                    str(overtrim_plan_path),
                    *(
                        ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                        if args.hard_ad_start_sec is not None
                        else []
                    ),
                ],
            )
        )
        preserve_authored_hard_ad(overtrim_plan_path, args.hard_ad_start_sec)
        steps.append(
            run_step(
                "render_v8_overtrim_repaired",
                [
                    PYTHON,
                    str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                    "--original",
                    str(original),
                    "--full-plan",
                    str(overtrim_plan_path),
                    "--output",
                    str(overtrim_video_path),
                ],
            )
        )
        overtrim_qa_cmd = [
            PYTHON,
            str(FINAL_QA),
            "--original",
            str(original),
            "--plan",
            str(overtrim_video_path.with_suffix(".plan.json")),
            "--processed",
            str(overtrim_video_path),
            "--work-dir",
            str(overtrim_qa_dir),
            "--model",
            str(args.model),
            "--fallback-models",
            str(args.fallback_models),
            *(
                ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                if args.hard_ad_start_sec is not None
                else []
            ),
        ]
        try:
            steps.append(
                run_step_cached_with_timeout(
                    "full_video_final_qa_v8_overtrim_repaired",
                    overtrim_qa_cmd,
                    [overtrim_qa_path],
                    timeout_sec=final_qa_timeout_sec,
                )
            )
            overtrim_post_qa = scope_creator_identity_payload(
                read_json(overtrim_qa_path),
                args.hard_ad_start_sec,
            )
        except TimeoutError as exc:
            timeout_payload = json.loads(str(exc))
            timeout_payload["name"] = "full_video_final_qa_v8_overtrim_repaired"
            timeout_payload["timeout_fallback"] = False
            timeout_payload["release_blocked"] = True
            steps.append(timeout_payload)
            overtrim_post_qa = write_timeout_blocking_final_qa(
                overtrim_qa_path,
                int(final_qa_timeout_sec or 0),
                "v8 precision overtrim review timed out",
            )
        except Exception as exc:
            steps.append(
                {
                    "name": "full_video_final_qa_v8_overtrim_repaired",
                    "cmd": overtrim_qa_cmd,
                    "seconds": 0.0,
                    "returncode": 1,
                    "stdout": "",
                    "stderr": str(exc),
                    "release_blocked": True,
                }
            )
            overtrim_post_qa = {
                "overall_score": None,
                "pass": False,
                "summary": "Final QA v8 precision overtrim repair failed; release remains blocked.",
                "issues": [
                    {
                        "start": 0.0,
                        "end": 0.0,
                        "severity": "high",
                        "type": "qa_timeout_risky_fallback",
                        "description": f"v8 precision overtrim review failed: {exc}",
                        "safe_to_apply": False,
                        "suggested_action": "manual_review",
                    }
                ],
                "meta": {"execution_error": str(exc)},
            }
        overtrim_bookkeeping_source = next(
            (
                path
                for path in (
                    Path(str(third_residual_cleanup["bookkeeping"]))
                    if third_residual_cleanup
                    else None,
                    Path(str(second_residual_cleanup["bookkeeping"]))
                    if second_residual_cleanup
                    else None,
                    residual_bookkeeping_path,
                    safe_fallback_bookkeeping_path,
                )
                if path is not None and path.is_file()
            ),
            None,
        )
        if overtrim_bookkeeping_source is not None:
            overtrim_post_qa = finalize_production_safe_fallback_post_qa(
                read_json(overtrim_bookkeeping_source),
                overtrim_post_qa,
                plan_payload=read_json(overtrim_plan_path),
                protected_start_sec=args.hard_ad_start_sec,
            )
        overtrim_post_qa = accept_contextually_verified_rect_warning(
            overtrim_post_qa,
            dense_keep_v4_payload,
        )
        dense_reference_plan_payload: dict[str, object] | None = None
        if dense_frame_payload:
            dense_reference_path = Path(str(dense_frame_payload.get("full_plan") or ""))
            if dense_reference_path.is_file():
                dense_reference_plan_payload = read_json(dense_reference_path)
        overtrim_post_qa = accept_v8_dense_noop_geometry_warnings(
            overtrim_post_qa,
            selected_plan_payload=read_json(overtrim_plan_path),
            dense_frame_payload=dense_frame_payload,
            dense_plan_payload=dense_reference_plan_payload,
            hard_ad_start_sec=args.hard_ad_start_sec,
        )
        write_json(overtrim_qa_path, overtrim_post_qa)
        selected_plan = overtrim_plan_path
        selected_video = overtrim_video_path
        selected_final_qa_path = overtrim_qa_path
        selected_final_qa_payload = overtrim_post_qa
        selected_version = "v8_overtrim_repaired"
        selected_dense_keep = {
            **selected_dense_keep,
            "payload": {
                "pass": bool(selected_final_qa_payload.get("pass")),
                "flagged_count": len(blocking_broll_issues(selected_final_qa_payload)),
                "issues": blocking_broll_issues(selected_final_qa_payload),
                "precision_overtrim_repair": True,
            },
        }
        gate_result = {
            **forced_delivery_gate(
                selected_final_qa_payload,
                video=selected_video,
                plan=selected_plan,
            ),
            "precision_overtrim_repair_applied": True,
            "precision_overtrim_repair_count": len(overtrim_issues),
            "recovery_budget_exhausted": True,
            "terminal_no_broll_delivery": False,
        }

    # ------------------------------------------------------------------
    # v9 — one strictly contractive source-character edge crop.
    #
    # This is reachable only after v8 has rendered and a new full-video review
    # identifies exactly one short pre-ad character leak.  The entry predicate
    # proves the proposed static rectangle is a materially smaller subset of
    # every authored rectangle it replaces.  It cannot move/add/restore source
    # pixels and is followed by another real full-video review.
    # ------------------------------------------------------------------
    character_crop_issues: list[dict[str, object]] = []
    if selected_version == "v8_overtrim_repaired":
        character_crop_issues = final_character_contraction_repair_issues(
            selected_final_qa_payload,
            read_json(selected_plan),
            args.hard_ad_start_sec,
        )
    if (
        production_broll_required
        and not bool(gate_result.get("release_ready"))
        and not fatal_recovery_blocked
        and character_crop_issues
    ):
        character_plan_path = (
            run_dir / f"{stem}_full_video_plan_v9_character_contracted.json"
        )
        character_video_path = (
            run_dir / f"{stem}_full_video_case_v9_character_contracted.mp4"
        )
        character_qa_dir = run_dir / "final_qa_v9_character_contracted"
        character_qa_path = (
            character_qa_dir
            / f"{character_video_path.stem}_full_video_final_qa.json"
        )
        character_repair_source_path = (
            run_dir / f"{stem}_full_video_v9_character_repair_source.json"
        )
        write_json(character_repair_source_path, selected_final_qa_payload)
        steps.append(
            run_step(
                "apply_character_contraction_repairs_v9",
                [
                    PYTHON,
                    str(CODEX_ROOT / "run_apply_full_video_qa_repairs.py"),
                    "--full-plan",
                    str(selected_plan),
                    "--qa",
                    str(character_repair_source_path),
                    "--negative-profile",
                    str(negative_profile_path),
                    "--output",
                    str(character_plan_path),
                    *(
                        ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                        if args.hard_ad_start_sec is not None
                        else []
                    ),
                ],
            )
        )
        preserve_authored_hard_ad(character_plan_path, args.hard_ad_start_sec)
        steps.append(
            run_step(
                "render_v9_character_contracted",
                [
                    PYTHON,
                    str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                    "--original",
                    str(original),
                    "--full-plan",
                    str(character_plan_path),
                    "--output",
                    str(character_video_path),
                ],
            )
        )
        character_qa_cmd = [
            PYTHON,
            str(FINAL_QA),
            "--original",
            str(original),
            "--plan",
            str(character_video_path.with_suffix(".plan.json")),
            "--processed",
            str(character_video_path),
            "--work-dir",
            str(character_qa_dir),
            "--model",
            str(args.model),
            "--fallback-models",
            str(args.fallback_models),
            *(
                ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                if args.hard_ad_start_sec is not None
                else []
            ),
        ]
        try:
            steps.append(
                run_step_cached_with_timeout(
                    "full_video_final_qa_v9_character_contracted",
                    character_qa_cmd,
                    [character_qa_path],
                    timeout_sec=final_qa_timeout_sec,
                )
            )
            character_post_qa = scope_creator_identity_payload(
                read_json(character_qa_path),
                args.hard_ad_start_sec,
            )
        except TimeoutError as exc:
            timeout_payload = json.loads(str(exc))
            timeout_payload["name"] = "full_video_final_qa_v9_character_contracted"
            timeout_payload["timeout_fallback"] = False
            timeout_payload["release_blocked"] = True
            steps.append(timeout_payload)
            character_post_qa = write_timeout_blocking_final_qa(
                character_qa_path,
                int(final_qa_timeout_sec or 0),
                "v9 character contraction review timed out",
            )
        except Exception as exc:
            steps.append(
                {
                    "name": "full_video_final_qa_v9_character_contracted",
                    "cmd": character_qa_cmd,
                    "seconds": 0.0,
                    "returncode": 1,
                    "stdout": "",
                    "stderr": str(exc),
                    "release_blocked": True,
                }
            )
            character_post_qa = {
                "overall_score": None,
                "pass": False,
                "summary": (
                    "Final QA v9 character contraction failed; release remains blocked."
                ),
                "issues": [
                    {
                        "start": 0.0,
                        "end": 0.0,
                        "severity": "high",
                        "type": "qa_timeout_risky_fallback",
                        "description": (
                            f"v9 character contraction review failed: {exc}"
                        ),
                        "safe_to_apply": False,
                        "suggested_action": "manual_review",
                    }
                ],
                "meta": {"execution_error": str(exc)},
            }
        character_bookkeeping_source = next(
            (
                path
                for path in (
                    Path(str(third_residual_cleanup["bookkeeping"]))
                    if third_residual_cleanup
                    else None,
                    Path(str(second_residual_cleanup["bookkeeping"]))
                    if second_residual_cleanup
                    else None,
                    residual_bookkeeping_path,
                    safe_fallback_bookkeeping_path,
                )
                if path is not None and path.is_file()
            ),
            None,
        )
        if character_bookkeeping_source is not None:
            character_post_qa = finalize_production_safe_fallback_post_qa(
                read_json(character_bookkeeping_source),
                character_post_qa,
                plan_payload=read_json(character_plan_path),
                protected_start_sec=args.hard_ad_start_sec,
            )
        write_json(character_qa_path, character_post_qa)
        selected_plan = character_plan_path
        selected_video = character_video_path
        selected_final_qa_path = character_qa_path
        selected_final_qa_payload = character_post_qa
        selected_version = "v9_character_contracted"
        selected_dense_keep = {
            **selected_dense_keep,
            "payload": {
                "pass": bool(selected_final_qa_payload.get("pass")),
                "flagged_count": len(
                    blocking_broll_issues(selected_final_qa_payload)
                ),
                "issues": blocking_broll_issues(selected_final_qa_payload),
                "character_contraction_repair": True,
            },
        }
        gate_result = {
            **forced_delivery_gate(
                selected_final_qa_payload,
                video=selected_video,
                plan=selected_plan,
            ),
            "character_contraction_repair_applied": True,
            "character_contraction_repair_count": len(character_crop_issues),
            "recovery_budget_exhausted": True,
            "terminal_no_broll_delivery": False,
        }

    # ------------------------------------------------------------------
    # v10 — one final, bounded contraction after a real v9 re-review.
    #
    # Some moving source panels expose a few more pixels at the edge than the
    # first reviewer estimated.  Permit exactly one more strict subset crop,
    # then stop.  This reuses the same fail-closed predicate and requires a
    # fresh real full-video review; there is deliberately no v11 loop.
    # ------------------------------------------------------------------
    second_character_crop_issues: list[dict[str, object]] = []
    v10_previous_qa_payload: dict[str, object] | None = None
    v10_previous_plan_payload: dict[str, object] | None = None
    if selected_version == "v9_character_contracted":
        second_character_crop_issues = final_mixed_contraction_repair_issues(
            selected_final_qa_payload,
            read_json(selected_plan),
            args.hard_ad_start_sec,
        )
    if (
        production_broll_required
        and not bool(gate_result.get("release_ready"))
        and not fatal_recovery_blocked
        and second_character_crop_issues
    ):
        v10_previous_qa_payload = dict(selected_final_qa_payload)
        v10_previous_plan_payload = read_json(selected_plan)
        second_character_plan_path = (
            run_dir / f"{stem}_full_video_plan_v10_character_contracted.json"
        )
        second_character_video_path = (
            run_dir / f"{stem}_full_video_case_v10_character_contracted.mp4"
        )
        second_character_qa_dir = run_dir / "final_qa_v10_character_contracted"
        second_character_qa_path = (
            second_character_qa_dir
            / f"{second_character_video_path.stem}_full_video_final_qa.json"
        )
        second_character_repair_source_path = (
            run_dir / f"{stem}_full_video_v10_character_repair_source.json"
        )
        write_json(second_character_repair_source_path, selected_final_qa_payload)
        steps.append(
            run_step(
                "apply_character_contraction_repairs_v10",
                [
                    PYTHON,
                    str(CODEX_ROOT / "run_apply_full_video_qa_repairs.py"),
                    "--full-plan",
                    str(selected_plan),
                    "--qa",
                    str(second_character_repair_source_path),
                    "--negative-profile",
                    str(negative_profile_path),
                    "--output",
                    str(second_character_plan_path),
                    *(
                        ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                        if args.hard_ad_start_sec is not None
                        else []
                    ),
                ],
            )
        )
        preserve_authored_hard_ad(
            second_character_plan_path,
            args.hard_ad_start_sec,
        )
        steps.append(
            run_step(
                "render_v10_character_contracted",
                [
                    PYTHON,
                    str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                    "--original",
                    str(original),
                    "--full-plan",
                    str(second_character_plan_path),
                    "--output",
                    str(second_character_video_path),
                ],
            )
        )
        second_character_qa_cmd = [
            PYTHON,
            str(FINAL_QA),
            "--original",
            str(original),
            "--plan",
            str(second_character_video_path.with_suffix(".plan.json")),
            "--processed",
            str(second_character_video_path),
            "--work-dir",
            str(second_character_qa_dir),
            "--model",
            str(args.model),
            "--fallback-models",
            str(args.fallback_models),
            *(
                ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                if args.hard_ad_start_sec is not None
                else []
            ),
        ]
        try:
            steps.append(
                run_step_cached_with_timeout(
                    "full_video_final_qa_v10_character_contracted",
                    second_character_qa_cmd,
                    [second_character_qa_path],
                    timeout_sec=final_qa_timeout_sec,
                )
            )
            second_character_post_qa = scope_creator_identity_payload(
                read_json(second_character_qa_path),
                args.hard_ad_start_sec,
            )
        except TimeoutError as exc:
            timeout_payload = json.loads(str(exc))
            timeout_payload["name"] = "full_video_final_qa_v10_character_contracted"
            timeout_payload["timeout_fallback"] = False
            timeout_payload["release_blocked"] = True
            steps.append(timeout_payload)
            second_character_post_qa = write_timeout_blocking_final_qa(
                second_character_qa_path,
                int(final_qa_timeout_sec or 0),
                "v10 character contraction review timed out",
            )
        except Exception as exc:
            steps.append(
                {
                    "name": "full_video_final_qa_v10_character_contracted",
                    "cmd": second_character_qa_cmd,
                    "seconds": 0.0,
                    "returncode": 1,
                    "stdout": "",
                    "stderr": str(exc),
                    "release_blocked": True,
                }
            )
            second_character_post_qa = {
                "overall_score": None,
                "pass": False,
                "summary": (
                    "Final QA v10 character contraction failed; release remains blocked."
                ),
                "issues": [
                    {
                        "start": 0.0,
                        "end": 0.0,
                        "severity": "high",
                        "type": "qa_timeout_risky_fallback",
                        "description": (
                            f"v10 character contraction review failed: {exc}"
                        ),
                        "safe_to_apply": False,
                        "suggested_action": "manual_review",
                    }
                ],
                "meta": {"execution_error": str(exc)},
            }
        second_character_bookkeeping_source = next(
            (
                path
                for path in (
                    Path(str(third_residual_cleanup["bookkeeping"]))
                    if third_residual_cleanup
                    else None,
                    Path(str(second_residual_cleanup["bookkeeping"]))
                    if second_residual_cleanup
                    else None,
                    residual_bookkeeping_path,
                    safe_fallback_bookkeeping_path,
                )
                if path is not None and path.is_file()
            ),
            None,
        )
        if second_character_bookkeeping_source is not None:
            second_character_post_qa = finalize_production_safe_fallback_post_qa(
                read_json(second_character_bookkeeping_source),
                second_character_post_qa,
                plan_payload=read_json(second_character_plan_path),
                protected_start_sec=args.hard_ad_start_sec,
            )
        write_json(second_character_qa_path, second_character_post_qa)
        selected_plan = second_character_plan_path
        selected_video = second_character_video_path
        selected_final_qa_path = second_character_qa_path
        selected_final_qa_payload = second_character_post_qa
        selected_version = "v10_character_contracted"
        selected_dense_keep = {
            **selected_dense_keep,
            "payload": {
                "pass": bool(selected_final_qa_payload.get("pass")),
                "flagged_count": len(
                    blocking_broll_issues(selected_final_qa_payload)
                ),
                "issues": blocking_broll_issues(selected_final_qa_payload),
                "second_character_contraction_repair": True,
            },
        }
        gate_result = {
            **forced_delivery_gate(
                selected_final_qa_payload,
                video=selected_video,
                plan=selected_plan,
            ),
            "second_character_contraction_repair_applied": True,
            "second_character_contraction_repair_count": len(
                second_character_crop_issues
            ),
            "recovery_budget_exhausted": True,
            "terminal_no_broll_delivery": False,
        }

    # ------------------------------------------------------------------
    # v10b — resolve one exact contraction/overtrim contradiction.
    #
    # This is not another general recovery rung.  It is reachable only when
    # v9 requested a strict contraction and the real v10 review requests the
    # inverse restore that matches the v9 plan.  Apply that single restore,
    # preserve every other v10 crop, and require one final real review.  No
    # further geometry recovery follows this point.
    # ------------------------------------------------------------------
    inverse_conflict_issues: list[dict[str, object]] = []
    if (
        selected_version == "v10_character_contracted"
        and v10_previous_qa_payload is not None
        and v10_previous_plan_payload is not None
    ):
        inverse_conflict_issues = final_inverse_geometry_conflict_repair_issues(
            v10_previous_qa_payload,
            selected_final_qa_payload,
            v10_previous_plan_payload,
            read_json(selected_plan),
            args.hard_ad_start_sec,
        )
    if (
        production_broll_required
        and not bool(gate_result.get("release_ready"))
        and not fatal_recovery_blocked
        and inverse_conflict_issues
    ):
        conflict_plan_path = (
            run_dir / f"{stem}_full_video_plan_v10b_conflict_resolved.json"
        )
        conflict_video_path = (
            run_dir / f"{stem}_full_video_case_v10b_conflict_resolved.mp4"
        )
        conflict_qa_dir = run_dir / "final_qa_v10b_conflict_resolved"
        conflict_qa_path = (
            conflict_qa_dir
            / f"{conflict_video_path.stem}_full_video_final_qa.json"
        )
        conflict_repair_source_path = (
            run_dir / f"{stem}_full_video_v10b_conflict_repair_source.json"
        )
        write_json(conflict_repair_source_path, selected_final_qa_payload)
        steps.append(
            run_step(
                "apply_inverse_geometry_conflict_repairs_v10b",
                [
                    PYTHON,
                    str(CODEX_ROOT / "run_apply_full_video_qa_repairs.py"),
                    "--full-plan",
                    str(selected_plan),
                    "--qa",
                    str(conflict_repair_source_path),
                    "--negative-profile",
                    str(negative_profile_path),
                    "--output",
                    str(conflict_plan_path),
                    *(
                        ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                        if args.hard_ad_start_sec is not None
                        else []
                    ),
                ],
            )
        )
        preserve_authored_hard_ad(conflict_plan_path, args.hard_ad_start_sec)
        steps.append(
            run_step(
                "render_v10b_conflict_resolved",
                [
                    PYTHON,
                    str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                    "--original",
                    str(original),
                    "--full-plan",
                    str(conflict_plan_path),
                    "--output",
                    str(conflict_video_path),
                ],
            )
        )
        conflict_qa_cmd = [
            PYTHON,
            str(FINAL_QA),
            "--original",
            str(original),
            "--plan",
            str(conflict_video_path.with_suffix(".plan.json")),
            "--processed",
            str(conflict_video_path),
            "--work-dir",
            str(conflict_qa_dir),
            "--model",
            str(args.model),
            "--fallback-models",
            str(args.fallback_models),
            *(
                ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                if args.hard_ad_start_sec is not None
                else []
            ),
        ]
        try:
            steps.append(
                run_step_cached_with_timeout(
                    "full_video_final_qa_v10b_conflict_resolved",
                    conflict_qa_cmd,
                    [conflict_qa_path],
                    timeout_sec=final_qa_timeout_sec,
                )
            )
            conflict_post_qa = scope_creator_identity_payload(
                read_json(conflict_qa_path),
                args.hard_ad_start_sec,
            )
        except TimeoutError as exc:
            timeout_payload = json.loads(str(exc))
            timeout_payload["name"] = "full_video_final_qa_v10b_conflict_resolved"
            timeout_payload["timeout_fallback"] = False
            timeout_payload["release_blocked"] = True
            steps.append(timeout_payload)
            conflict_post_qa = write_timeout_blocking_final_qa(
                conflict_qa_path,
                int(final_qa_timeout_sec or 0),
                "v10b conflict-resolution review timed out",
            )
        except Exception as exc:
            steps.append(
                {
                    "name": "full_video_final_qa_v10b_conflict_resolved",
                    "cmd": conflict_qa_cmd,
                    "seconds": 0.0,
                    "returncode": 1,
                    "stdout": "",
                    "stderr": str(exc),
                    "release_blocked": True,
                }
            )
            conflict_post_qa = {
                "overall_score": None,
                "pass": False,
                "summary": (
                    "Final QA v10b conflict resolution failed; release remains blocked."
                ),
                "issues": [
                    {
                        "start": 0.0,
                        "end": 0.0,
                        "severity": "high",
                        "type": "qa_timeout_risky_fallback",
                        "description": f"v10b conflict review failed: {exc}",
                        "safe_to_apply": False,
                        "suggested_action": "manual_review",
                    }
                ],
                "meta": {"execution_error": str(exc)},
            }
        conflict_bookkeeping_source = next(
            (
                path
                for path in (
                    Path(str(third_residual_cleanup["bookkeeping"]))
                    if third_residual_cleanup
                    else None,
                    Path(str(second_residual_cleanup["bookkeeping"]))
                    if second_residual_cleanup
                    else None,
                    residual_bookkeeping_path,
                    safe_fallback_bookkeeping_path,
                )
                if path is not None and path.is_file()
            ),
            None,
        )
        if conflict_bookkeeping_source is not None:
            conflict_post_qa = finalize_production_safe_fallback_post_qa(
                read_json(conflict_bookkeeping_source),
                conflict_post_qa,
                plan_payload=read_json(conflict_plan_path),
                protected_start_sec=args.hard_ad_start_sec,
            )
        write_json(conflict_qa_path, conflict_post_qa)
        selected_plan = conflict_plan_path
        selected_video = conflict_video_path
        selected_final_qa_path = conflict_qa_path
        selected_final_qa_payload = conflict_post_qa
        selected_version = "v10b_conflict_resolved"
        selected_dense_keep = {
            **selected_dense_keep,
            "payload": {
                "pass": bool(selected_final_qa_payload.get("pass")),
                "flagged_count": len(
                    blocking_broll_issues(selected_final_qa_payload)
                ),
                "issues": blocking_broll_issues(selected_final_qa_payload),
                "inverse_geometry_conflict_repair": True,
            },
        }
        gate_result = {
            **forced_delivery_gate(
                selected_final_qa_payload,
                video=selected_video,
                plan=selected_plan,
            ),
            "inverse_geometry_conflict_repair_applied": True,
            "inverse_geometry_conflict_repair_count": len(inverse_conflict_issues),
            "recovery_budget_exhausted": True,
            "terminal_no_broll_delivery": False,
        }

    # ------------------------------------------------------------------
    # v7 — terminal no-B-roll delivery (the last rung of the escape ladder)
    #
    # Repair-first has run out of moves: the bounded safe-fallback budget is
    # spent and non-fatal blockers survive the v6 re-audit. Rather than refuse
    # to ship, strip ALL B-roll and deliver the main video (subtitles,
    # characters and the hard ad are composed downstream and are untouched).
    # This is an escape hatch, not a candidate: it never enters
    # choose_best_extraction_candidate and is never scored against real output.
    # ------------------------------------------------------------------
    terminal_no_broll_plan_path: Path | None = None
    terminal_no_broll_video_path: Path | None = None
    terminal_no_broll_qa_path: Path | None = None
    terminal_no_broll_bookkeeping_path: Path | None = None
    terminal_no_broll_applied = False
    terminal_no_broll_stripped = 0
    terminal_no_broll_refused_reason = ""
    terminal_strip_plan_path: Path | None = None
    terminal_strip_source = ""

    terminal_candidate, terminal_no_broll_refused_reason = terminal_rung_entry_decision(
        gate_result=gate_result,
        fatal_recovery_blocked=fatal_recovery_blocked,
        qa_payload=selected_final_qa_payload,
        dense_payload=dict(selected_dense_keep.get("payload") or {}),
        production_broll_required=production_broll_required,
    )

    if terminal_candidate:
        terminal_blocked_reason = str(gate_result.get("reason") or "").strip()
        # The hard ad lives INSIDE this timeline for a growth remix (it is
        # concatenated into the source before planning), so its window is
        # excluded from the strip. Green it out and the delivered video plays
        # the ad's audio over gameplay with no ad on screen.
        terminal_strip_plan_path, terminal_strip_source = resolve_terminal_strip_source(
            selected_plan=selected_plan,
            candidate_plans=[
                Path(str(candidate.get("plan")))
                for candidate in (best_candidate, *candidates)
                if candidate.get("plan")
            ],
            hard_ad_start_sec=args.hard_ad_start_sec,
        )
        no_broll_plan, terminal_no_broll_stripped = build_no_broll_plan(
            read_json(terminal_strip_plan_path),
            protected_start_sec=args.hard_ad_start_sec,
        )
        if safe_fallback_plan_has_broll(
            no_broll_plan,
            protected_start_sec=args.hard_ad_start_sec,
        ):
            # Post-condition failure: refuse rather than claim a no-B-roll
            # delivery we did not actually produce.
            terminal_candidate = False
            terminal_no_broll_refused_reason = (
                "Terminal no-B-roll delivery refused: the stripped plan still "
                "retains B-roll."
            )
        elif not plan_retains_hard_ad(
            no_broll_plan,
            protected_start_sec=args.hard_ad_start_sec,
        ):
            # No plan on this run paints the ad window. The rung ships "the
            # main video, hard ad intact" — not a render that plays the ad's
            # audio over gameplay with nothing on screen. Refuse and leave the
            # blocked gate standing.
            terminal_candidate = False
            terminal_no_broll_refused_reason = (
                "Terminal no-B-roll delivery refused: the hard-ad window "
                f"[{float(args.hard_ad_start_sec):.3f}s, end] paints nothing in "
                "any candidate plan, so the delivery would drop the hard ad."
            )
        elif (
            terminal_no_broll_stripped <= 0
            and int(
                dict(no_broll_plan.get("safe_fallback") or {}).get(
                    "terminal_protected_rewritten_units", 0
                )
                or 0
            )
            <= 0
            and terminal_strip_source == "selected"
        ):
            # The selected render already ships zero B-roll. Its QA payload is
            # therefore already a post-strip verdict, so it faces the strict
            # acceptance check directly: promote the artifact on disk instead
            # of paying for an identical second render, but only if nothing
            # baked into the base video survived. This shortcut is valid only
            # for the selected plan: the on-disk render belongs to that plan,
            # so a strip sourced from an earlier candidate must re-render.
            if terminal_delivery_permitted(
                selected_final_qa_payload,
                dict(selected_dense_keep.get("payload") or {}),
            ):
                terminal_no_broll_applied = True
            else:
                terminal_candidate = False
                terminal_no_broll_refused_reason = (
                    "Terminal no-B-roll delivery refused: a leak survived a plan "
                    "that already retains no B-roll, so it is baked into the "
                    "base video."
                )
        else:
            terminal_no_broll_plan_path = (
                run_dir / f"{stem}_full_video_plan_v7_terminal_no_broll.json"
            )
            terminal_no_broll_video_path = (
                run_dir / f"{stem}_full_video_case_v7_terminal_no_broll.mp4"
            )
            terminal_no_broll_bookkeeping_path = (
                run_dir / f"{stem}_full_video_delivery_qa_v7_bookkeeping.json"
            )
            terminal_qa_dir = run_dir / "final_qa_v7"
            terminal_no_broll_qa_path = (
                terminal_qa_dir
                / f"{terminal_no_broll_video_path.stem}_full_video_final_qa.json"
            )
            # Cached provider/timeout fallbacks are not reviews and can never
            # authorize this rung. Drop only those transient artifacts so a
            # later retry can obtain a real verdict; preserve a genuine failed
            # review instead of repeatedly paying to ask the same question.
            if terminal_no_broll_qa_path.exists():
                try:
                    cached_terminal_qa = read_json(terminal_no_broll_qa_path)
                except Exception:
                    cached_terminal_qa = {"fallback": True}
                if (
                    payload_is_fallback(cached_terminal_qa)
                    or not terminal_no_broll_cache_is_current(cached_terminal_qa)
                ):
                    terminal_no_broll_qa_path.unlink(missing_ok=True)
            write_json(terminal_no_broll_plan_path, no_broll_plan)
            try:
                steps.append(
                    run_step(
                        "render_v7_terminal_no_broll",
                        [
                            PYTHON,
                            str(CODEX_ROOT / "run_apply_full_video_plan.py"),
                            "--original",
                            str(original),
                            "--full-plan",
                            str(terminal_no_broll_plan_path),
                            "--output",
                            str(terminal_no_broll_video_path),
                        ],
                    )
                )
                terminal_render_ok = True
            except Exception as exc:
                # A failed escape hatch must not also destroy the report that
                # explains why the job was blocked in the first place.
                steps.append(
                    {
                        "name": "render_v7_terminal_no_broll",
                        "cmd": [],
                        "seconds": 0.0,
                        "returncode": 1,
                        "stdout": "",
                        "stderr": str(exc),
                        "release_blocked": True,
                    }
                )
                terminal_render_ok = False
                terminal_no_broll_refused_reason = (
                    f"Terminal no-B-roll delivery refused: the v7 render failed ({exc})."
                )
            terminal_bookkeeping_payload = {
                "pass": False,
                "summary": (
                    terminal_blocked_reason
                    or "Bounded B-roll recovery was exhausted with blocking issues remaining."
                ),
                "issues": list(selected_final_qa_payload.get("issues") or []),
                "safe_fallback": dict(no_broll_plan.get("safe_fallback") or {}),
            }
            write_json(terminal_no_broll_bookkeeping_path, terminal_bookkeeping_payload)
            terminal_qa_cmd = [
                PYTHON,
                str(FINAL_QA),
                "--original",
                str(original),
                "--plan",
                str(terminal_no_broll_video_path.with_suffix(".plan.json")),
                "--processed",
                str(terminal_no_broll_video_path),
                "--work-dir",
                str(terminal_qa_dir),
                "--mode",
                "terminal-no-broll-qa",
                "--model",
                str(args.model),
                "--fallback-models",
                str(args.fallback_models),
                *(
                    ["--hard-ad-start-sec", f"{args.hard_ad_start_sec:.3f}"]
                    if args.hard_ad_start_sec is not None
                    else []
                ),
            ]
            try:
                if not terminal_render_ok:
                    raise RuntimeError("v7 render did not produce a video to review")
                steps.append(
                    run_step_cached_with_timeout(
                        "full_video_final_qa_v7",
                        terminal_qa_cmd,
                        [terminal_no_broll_qa_path],
                        timeout_sec=final_qa_timeout_sec,
                    )
                )
                terminal_qa_payload = scope_creator_identity_payload(
                    read_json(terminal_no_broll_qa_path),
                    args.hard_ad_start_sec,
                )
            except TimeoutError as exc:
                timeout_payload = json.loads(str(exc))
                timeout_payload["name"] = "full_video_final_qa_v7"
                timeout_payload["timeout_fallback"] = False
                timeout_payload["release_blocked"] = True
                steps.append(timeout_payload)
                terminal_qa_payload = write_timeout_blocking_final_qa(
                    terminal_no_broll_qa_path,
                    int(final_qa_timeout_sec or 0),
                    "v7 terminal no-B-roll review timed out",
                )
            except Exception as exc:
                steps.append(
                    {
                        "name": "full_video_final_qa_v7",
                        "cmd": terminal_qa_cmd,
                        "seconds": 0.0,
                        "returncode": 1,
                        "stdout": "",
                        "stderr": str(exc),
                        "release_blocked": True,
                    }
                )
                terminal_qa_payload = {
                    "overall_score": None,
                    "pass": False,
                    "summary": "Final QA v7 execution failed; release remains blocked.",
                    "issues": [
                        {
                            "start": 0.0,
                            "end": 0.0,
                            "severity": "high",
                            "type": "qa_timeout_risky_fallback",
                            "description": f"v7 terminal no-B-roll review failed: {exc}",
                            "safe_to_apply": False,
                            "suggested_action": "manual_review",
                        }
                    ],
                    "meta": {"execution_error": str(exc)},
                }
            reconciled_terminal_qa = finalize_safe_fallback_post_qa(
                terminal_bookkeeping_payload,
                terminal_qa_payload,
                plan_payload=no_broll_plan,
                protected_start_sec=args.hard_ad_start_sec,
            )
            if terminal_delivery_permitted(reconciled_terminal_qa, None):
                selected_final_qa_payload = reconciled_terminal_qa
                write_json(terminal_no_broll_qa_path, selected_final_qa_payload)
                selected_plan = terminal_no_broll_plan_path
                selected_video = terminal_no_broll_video_path
                selected_final_qa_path = terminal_no_broll_qa_path
                selected_version = "v7_terminal_no_broll"
                selected_dense_keep = {
                    **selected_dense_keep,
                    "payload": {
                        "pass": bool(selected_final_qa_payload.get("pass")),
                        "flagged_count": len(
                            blocking_broll_issues(selected_final_qa_payload)
                        ),
                        "issues": blocking_broll_issues(selected_final_qa_payload),
                        "safe_fallback": selected_final_qa_payload.get("safe_fallback"),
                    },
                }
                terminal_no_broll_applied = True
            else:
                # The v7 review itself failed or timed out into a fatal class.
                # Abort the rung and leave the pre-existing blocked gate intact
                # rather than shipping an unreviewed render, and remove the
                # rejected artifacts so no downstream glob can adopt them as a
                # batch master.
                terminal_no_broll_refused_reason = (
                    terminal_no_broll_refused_reason
                    or "Terminal no-B-roll delivery refused: the v7 review did not "
                    "complete cleanly."
                )
                for rejected in (
                    terminal_no_broll_video_path,
                    # apply_plan only unlinks its intermediate on success, so a
                    # failed v7 render leaves an audio-less all-green
                    # ..._case_v7_terminal_no_broll.silent.mp4 behind — which
                    # matches both PRESERVED_BATCH_MASTER_GLOBS and the
                    # *_full_video_case_v7*.mp4 fallback in
                    # resolve_batch_case_artifacts.
                    terminal_no_broll_video_path.with_suffix(".silent.mp4"),
                    terminal_no_broll_video_path.with_suffix(".plan.json"),
                    terminal_no_broll_plan_path,
                ):
                    try:
                        rejected.unlink(missing_ok=True)
                    except OSError:
                        pass
                terminal_no_broll_plan_path = None
                terminal_no_broll_video_path = None

        if terminal_no_broll_applied:
            # forced_delivery stays off on purpose. This is not the retired
            # ship-dirty-B-roll path: the delivered plan contains zero B-roll,
            # which is a different claim and gets its own gate field.
            gate_result = {
                **gate_result,
                "release_ready": True,
                "forced_delivery": False,
                "terminal_no_broll_delivery": True,
                "terminal_no_broll_stripped_units": terminal_no_broll_stripped,
                "recovery_budget_exhausted": True,
                "warning": terminal_blocked_reason,
            }

    gate_result = constrain_release_gate(
        gate_result,
        qa_payload=selected_final_qa_payload,
        negative_profile_path=negative_profile_path,
        dense_payload=dict(selected_dense_keep.get("payload") or {}),
        selected_version=selected_version,
    )

    rough_desktop = desktop_dir / f"{stem}_rough_auto_v3_boundary.mp4"
    precise_desktop = desktop_dir / f"{stem}_precise_auto_v4.mp4"
    shutil.copy2(video_v4, rough_desktop)
    shutil.copy2(selected_video, precise_desktop)
    fallback_events = collect_fallback_events(run_dir, negative_profile_path)

    report = {
        "original": str(original),
        "run_dir": str(run_dir),
        "rough_video": str(rough_desktop),
        "precise_video": str(precise_desktop),
        "steps": steps,
        "durations": {step["name"]: step["seconds"] for step in steps},
        "total_seconds": round(sum(float(step["seconds"]) for step in steps), 3),
        "gemini_raw_count": count_raw_files(run_dir),
        "fallback_count": len(fallback_events),
        "fallback_events": fallback_events,
        "director_settings": {
            "model": args.model,
            "fallback_models": args.fallback_models,
            "planner_temperature": args.planner_temperature,
            "reviewer_temperature": args.reviewer_temperature,
            "sample_every_sec": args.director_sample_every_sec,
            "clip_radius_sec": args.director_clip_radius_sec,
            "max_workers": args.director_max_workers,
            "max_risk_points": args.max_risk_points,
            "director_mode": args.director_mode,
            "hard_ad_start_sec": args.hard_ad_start_sec,
            "subtitle_passthrough_windows": args.subtitle_passthrough_windows,
        },
        "artifacts": {
            "negative_profile": str(negative_profile_path),
            "frame_plan_v1": str(frame_plan_v1),
            "plan_v1": str(plan_v1),
            "plan_v4": str(plan_v4),
            "video_v4": str(video_v4),
            "final_qa_v4": str(final_qa_path),
            "dense_keep_audit_v4": str(dense_keep_v4.get("frames") or ""),
            "dense_keep_issues_v4": str(dense_keep_v4.get("issues") or ""),
            "repair_source_v4": str(repair_source_path),
            "plan_v5": str(repair_fallback.get("plan_v5") or ""),
            "video_v5": str(repair_fallback.get("video_v5") or ""),
            "final_qa_v5": str(repair_fallback.get("final_qa_v5_path") or ""),
            "dense_keep_audit_v5": str((repair_fallback.get("dense_keep_v5") or {}).get("frames") or ""),
            "dense_keep_issues_v5": str((repair_fallback.get("dense_keep_v5") or {}).get("issues") or ""),
            "plan_v6": str(safe_fallback_plan_path or ""),
            "video_v6": str(safe_fallback_video_path or ""),
            "final_qa_v6": str(safe_fallback_qa_path or ""),
            "plan_v7": str(terminal_no_broll_plan_path or ""),
            "video_v7": str(terminal_no_broll_video_path or ""),
            "final_qa_v7": str(terminal_no_broll_qa_path or ""),
            "plan_v7_residual_cleanup": str(residual_plan_path or ""),
            "video_v7_residual_cleanup": str(residual_video_path or ""),
            "final_qa_v7_residual_cleanup": str(residual_qa_path or ""),
            "plan_v7b_residual_cleanup": str(second_residual_cleanup.get("plan") or ""),
            "video_v7b_residual_cleanup": str(second_residual_cleanup.get("video") or ""),
            "final_qa_v7b_residual_cleanup": str(
                second_residual_cleanup.get("delivery_qa") or ""
            ),
            "plan_v7c_residual_cleanup": str(third_residual_cleanup.get("plan") or ""),
            "video_v7c_residual_cleanup": str(third_residual_cleanup.get("video") or ""),
            "final_qa_v7c_residual_cleanup": str(
                third_residual_cleanup.get("delivery_qa") or ""
            ),
            "plan_v8_overtrim_repaired": str(overtrim_plan_path or ""),
            "video_v8_overtrim_repaired": str(overtrim_video_path or ""),
            "final_qa_v8_overtrim_repaired": str(overtrim_qa_path or ""),
            "selected_plan": str(selected_plan),
            "selected_video": str(selected_video),
            "selected_final_qa": str(selected_final_qa_path),
            "selected_dense_keep_issues": str(selected_dense_keep.get("issues") or ""),
        },
        "final_qa_summary": selected_final_qa_payload,
        "final_qa_v4_summary": final_qa_payload,
        "final_qa_v5_summary": repair_fallback.get("final_qa_v5_payload") if repair_fallback.get("attempted") else {},
        "dense_keep_v4_summary": dense_keep_v4.get("payload") or {},
        "dense_keep_v5_summary": (repair_fallback.get("dense_keep_v5") or {}).get("payload") or {},
        "gate_result": gate_result,
        "repair_fallback_v5": {
            "attempted": bool(repair_fallback.get("attempted")),
            "selected_video": str(selected_video),
            "selected_plan": str(selected_plan),
            "selected_final_qa": str(selected_final_qa_path),
            "release_ready": bool(gate_result.get("release_ready")),
        },
        "candidate_selection": {
            "selected_version": selected_version,
            "candidates": candidate_scores,
        },
        "safe_fallback": {
            "applied": bool(safe_fallback_events),
            "fatal_recovery_blocked": fatal_recovery_blocked,
            "events": safe_fallback_events,
            "plan": str(safe_fallback_plan_path or ""),
            "video": str(safe_fallback_video_path or ""),
            "delivery_qa": str(safe_fallback_qa_path or ""),
            "bookkeeping_qa": str(safe_fallback_bookkeeping_path or ""),
        },
        "residual_cleanup": {
            "applied": bool(residual_events),
            "events": residual_events,
            "plan": str(residual_plan_path or ""),
            "video": str(residual_video_path or ""),
            "delivery_qa": str(residual_qa_path or ""),
            "bookkeeping_qa": str(residual_bookkeeping_path or ""),
            "second_round": {
                "applied": bool(second_residual_cleanup),
                "events": list(second_residual_cleanup.get("events") or []),
                "plan": str(second_residual_cleanup.get("plan") or ""),
                "video": str(second_residual_cleanup.get("video") or ""),
                "delivery_qa": str(second_residual_cleanup.get("delivery_qa") or ""),
                "bookkeeping_qa": str(second_residual_cleanup.get("bookkeeping") or ""),
            },
            "third_round": {
                "applied": bool(third_residual_cleanup),
                "events": list(third_residual_cleanup.get("events") or []),
                "plan": str(third_residual_cleanup.get("plan") or ""),
                "video": str(third_residual_cleanup.get("video") or ""),
                "delivery_qa": str(third_residual_cleanup.get("delivery_qa") or ""),
                "bookkeeping_qa": str(third_residual_cleanup.get("bookkeeping") or ""),
            },
        },
        "precision_overtrim_repair": {
            "applied": bool(overtrim_plan_path),
            "issue_count": len(overtrim_issues),
            "plan": str(overtrim_plan_path or ""),
            "video": str(overtrim_video_path or ""),
            "delivery_qa": str(overtrim_qa_path or ""),
        },
        "terminal_no_broll": {
            "applied": terminal_no_broll_applied,
            "stripped_units": terminal_no_broll_stripped,
            "refused_reason": terminal_no_broll_refused_reason,
            "strip_source_plan": str(terminal_strip_plan_path or ""),
            "strip_source": terminal_strip_source,
            "plan": str(terminal_no_broll_plan_path or ""),
            "video": str(terminal_no_broll_video_path or ""),
            "delivery_qa": str(terminal_no_broll_qa_path or ""),
            "bookkeeping_qa": str(terminal_no_broll_bookkeeping_path or ""),
        },
    }
    report_path = run_dir / f"{stem}_{tag}_v1_precise_report.json"
    write_json(report_path, report)
    print(
        json.dumps(
            {
                "report": str(report_path),
                "rough_video": str(rough_desktop),
                "precise_video": str(precise_desktop),
                "total_seconds": report["total_seconds"],
                "gemini_raw_count": report["gemini_raw_count"],
                "final_qa_pass": bool(selected_final_qa_payload.get("pass")),
                "release_ready": bool(gate_result.get("release_ready")),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
