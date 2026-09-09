"""Deterministic publish/fan-out contract for InterviewCoder Remix masters."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

from .broll_recovery import plan_retains_hard_ad, retained_broll_duration_sec
from .broll_asset_ledger import BROLL_ASSET_LEDGER_NAME, validate_broll_asset_ledger
from .hard_ads import (
    CLUELY_HARD_AD_VISUAL_STRATEGY,
    get_hard_ad,
    hard_ad_master_remix_manifest_path,
    is_cluely_hard_ad,
    is_interviewcoder_hard_ad,
    probe_video,
    row_hard_ad_id,
    validate_interviewcoder_hard_ad_remix_manifest,
)


REMIX_MASTER_QUALITY_VERSION = 2
REMIX_MASTER_QUALITY_PROOF = "remix_master_quality_proof.json"


def _row_value(row: Any, key: str, default: Any = None) -> Any:
    try:
        if key in row.keys():
            return row[key]
    except Exception:
        pass
    if isinstance(row, dict):
        return row.get(key, default)
    return default


def _finite_float(value: object, default: float = 0.0) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return parsed if math.isfinite(parsed) else default


def _selected_characters(row: Any) -> set[str]:
    raw = _row_value(row, "selected_character_ids", "[]")
    try:
        values = json.loads(str(raw or "[]"))
    except (TypeError, ValueError):
        values = []
    if not isinstance(values, list):
        return set()
    return {str(value).strip() for value in values if str(value).strip()}


def _latest_report(work_dir: Path) -> tuple[Path | None, dict[str, Any] | None]:
    try:
        reports = sorted(
            work_dir.glob("**/*_v1_precise_report.json"),
            key=lambda item: item.stat().st_mtime,
            reverse=True,
        )
    except OSError:
        reports = []
    if not reports:
        return None, None
    try:
        payload = json.loads(reports[0].read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return reports[0], None
    return reports[0], payload if isinstance(payload, dict) else None


def _selected_plan(report: dict[str, Any]) -> Path | None:
    artifacts = report.get("artifacts") if isinstance(report.get("artifacts"), dict) else {}
    for key in ("selected_plan", "plan_v7", "plan_v6", "plan_v5", "plan_v4"):
        value = str(artifacts.get(key) or "").strip()
        if value and Path(value).is_file():
            return Path(value)
    return None


def _selected_effective_plan(
    report: dict[str, Any],
    authored_plan: Path,
) -> Path:
    """Return the post-render plan that the standalone asset ledger consumes.

    The precise report's ``selected_plan`` is the authored full plan used to
    prove that the hard-ad window survives.  ``run_proven_extract`` then
    applies deterministic dense/subtitle/profile clamps to the selected
    video's ``.plan.json`` sidecar; that effective plan is what the ledger and
    compositor actually consume.  Older reports may not expose a selected
    video, so retain the authored-plan fallback for compatibility.
    """

    artifacts = report.get("artifacts") if isinstance(report.get("artifacts"), dict) else {}
    selected_video = str(artifacts.get("selected_video") or "").strip()
    if selected_video:
        effective = Path(selected_video).with_suffix(".plan.json")
        if effective.is_file():
            return effective
    return authored_plan


def _not_applicable(reason: str) -> dict[str, Any]:
    return {"ok": True, "applicable": False, "reason": reason}


def _hard_ad_product_visual_start_sec(
    manifest: dict[str, Any],
    *,
    boundary: float,
) -> float:
    starts: list[float] = []
    for raw_window in list(manifest.get("productVisualWindows") or []):
        if not isinstance(raw_window, dict):
            continue
        start = _finite_float(raw_window.get("startSec"), -1.0)
        end = _finite_float(raw_window.get("endSec"), -1.0)
        if start >= 0.0 and end > start:
            starts.append(start)
    return boundary + min(starts) if starts else boundary


def interviewcoder_master_quality_verdict(row: Any) -> dict[str, Any]:
    """Prove a master has useful main B-roll and a re-authored product ad.

    This contract is checked once before a master can become COMPLETED and
    again before any variant rows are created. It deliberately does not use an
    LLM: durations, selected plan actions, official asset hashes, the Peter ID,
    and the appended-ad boundary are all deterministic facts.
    """

    if str(_row_value(row, "project_mode", "growth") or "growth") != "growth":
        return _not_applicable("not a growth render")
    if str(_row_value(row, "parent_job_id", "") or "").strip():
        return _not_applicable("row is a variant")
    ad_id = row_hard_ad_id(row)
    if not ad_id:
        return _not_applicable("no hard ad configured")
    ad = get_hard_ad(ad_id)
    if not ad:
        return _not_applicable("hard ad is unavailable")
    if is_interviewcoder_hard_ad(ad):
        required_peter = "peter_interviewcoder"
        brand_label = "InterviewCoder"
    elif is_cluely_hard_ad(ad):
        required_peter = "peter_cluely"
        brand_label = "Cluely"
    else:
        return _not_applicable("not a quality-bound hard ad")

    job_id = str(_row_value(row, "id", "") or "").strip()
    if required_peter not in _selected_characters(row):
        return {
            "ok": False,
            "applicable": True,
            "reason": f"{brand_label} master must use the {required_peter} asset.",
        }
    work_dir = Path(str(_row_value(row, "work_dir", "") or ""))
    original_path = Path(str(_row_value(row, "original_path", "") or ""))
    if not work_dir.is_dir() or not original_path.is_file():
        return {
            "ok": False,
            "applicable": True,
            "reason": f"{brand_label} master work/source artifacts are unavailable.",
        }
    manifest_verdict = validate_interviewcoder_hard_ad_remix_manifest(
        hard_ad_master_remix_manifest_path(work_dir),
        ad_id=ad_id,
        job_id=job_id,
        appended_source_path=original_path,
    )
    if not manifest_verdict.get("ok"):
        return {"ok": False, "applicable": True, "reason": manifest_verdict.get("reason")}
    manifest = dict(manifest_verdict.get("manifest") or {})
    boundary = _finite_float(manifest.get("hardAdStartSec"), -1.0)
    ad_duration = _finite_float(manifest.get("durationSec"), -1.0)
    source_duration = _finite_float(probe_video(original_path).get("durationSec"), -1.0)
    if (
        boundary <= 0.0
        or ad_duration <= 0.0
        or source_duration <= 0.0
        or abs((boundary + ad_duration) - source_duration) > max(0.6, source_duration * 0.02)
    ):
        return {
            "ok": False,
            "applicable": True,
            "reason": f"{brand_label} hard-ad boundary does not match the appended source timeline.",
        }

    report_path, report = _latest_report(work_dir)
    if report is None:
        return {"ok": False, "applicable": True, "reason": "Precise extraction report is missing."}
    gate = report.get("gate_result") if isinstance(report.get("gate_result"), dict) else {}
    safe_fallback = report.get("safe_fallback") if isinstance(report.get("safe_fallback"), dict) else {}
    if bool(gate.get("terminal_no_broll_delivery")) or bool(
        safe_fallback.get("terminal_no_broll_delivery")
    ):
        return {
            "ok": False,
            "applicable": True,
            "reason": "Terminal no-B-roll output is diagnostic only and cannot complete or fan out.",
        }
    if not bool(gate.get("release_ready")):
        return {
            "ok": False,
            "applicable": True,
            "reason": str(gate.get("reason") or "Precise extraction release gate did not pass."),
        }
    authored_plan_path = _selected_plan(report)
    if authored_plan_path is None:
        return {"ok": False, "applicable": True, "reason": "Selected extraction plan is missing."}
    effective_plan_path = _selected_effective_plan(report, authored_plan_path)
    try:
        authored_plan = json.loads(authored_plan_path.read_text(encoding="utf-8"))
        effective_plan = json.loads(effective_plan_path.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return {"ok": False, "applicable": True, "reason": "Selected extraction plan is unreadable."}
    if not isinstance(authored_plan, dict) or not isinstance(effective_plan, dict):
        return {"ok": False, "applicable": True, "reason": "Selected extraction plan is malformed."}
    retained_sec = retained_broll_duration_sec(effective_plan, protected_start_sec=boundary)
    required_sec = round(min(12.0, max(4.0, boundary * 0.15)), 3)
    if retained_sec + 1e-6 < required_sec:
        return {
            "ok": False,
            "applicable": True,
            "reason": (
                f"Main content retains only {retained_sec:.3f}s of B-roll; "
                f"at least {required_sec:.3f}s is required."
            ),
            "retainedBrollSec": retained_sec,
            "requiredBrollSec": required_sec,
        }
    ledger_verdict = validate_broll_asset_ledger(
        ledger_path=work_dir / BROLL_ASSET_LEDGER_NAME,
        source=original_path,
        plan_path=effective_plan_path,
        protected_start_sec=boundary,
    )
    if not ledger_verdict.get("ok"):
        return {"ok": False, "applicable": True, "reason": ledger_verdict.get("reason")}
    ledger = dict(ledger_verdict.get("ledger") or {})
    ledger_coverage = _finite_float(ledger.get("coverageSec"), -1.0)
    if abs(ledger_coverage - retained_sec) > 0.35:
        return {
            "ok": False,
            "applicable": True,
            "reason": "B-roll asset ledger coverage does not match the selected plan.",
        }
    if int(ledger.get("itemCount") or 0) <= 0:
        return {"ok": False, "applicable": True, "reason": "B-roll asset ledger contains no usable items."}
    extracted_broll_only = str(manifest.get("visualStrategy") or "") in {
        "extracted_source_broll_timeline_recomposition_v1",
        CLUELY_HARD_AD_VISUAL_STRATEGY,
    }
    protected_visual_start = (
        _hard_ad_product_visual_start_sec(manifest, boundary=boundary)
        if extracted_broll_only
        else boundary
    )
    if not plan_retains_hard_ad(
        authored_plan,
        protected_start_sec=protected_visual_start,
        extracted_broll_only=extracted_broll_only,
    ):
        return {
            "ok": False,
            "applicable": True,
            "reason": "Selected plan does not preserve the complete remixed hard-ad product window.",
        }
    return {
        "ok": True,
        "applicable": True,
        "reason": "",
        "version": REMIX_MASTER_QUALITY_VERSION,
        "jobId": job_id,
        "reportPath": str(report_path),
        "planPath": str(authored_plan_path),
        "effectivePlanPath": str(effective_plan_path),
        "hardAdStartSec": round(boundary, 3),
        "hardAdProductVisualStartSec": round(protected_visual_start, 3),
        "hardAdDurationSec": round(ad_duration, 3),
        "retainedBrollSec": retained_sec,
        "requiredBrollSec": required_sec,
        "brollItemCount": int(ledger.get("itemCount") or 0),
        "imageBrollCount": int(ledger.get("imageCount") or 0),
        "videoBrollCount": int(ledger.get("videoCount") or 0),
        "productVisualWindowCount": len(list(manifest.get("productVisualWindows") or [])),
        "peterAsset": required_peter,
        "hardAdBrand": brand_label,
    }


def write_interviewcoder_master_quality_proof(row: Any) -> dict[str, Any]:
    verdict = interviewcoder_master_quality_verdict(row)
    if not verdict.get("ok"):
        raise RuntimeError(str(verdict.get("reason") or "InterviewCoder master quality proof failed."))
    if not verdict.get("applicable"):
        return verdict
    work_dir = Path(str(_row_value(row, "work_dir", "") or ""))
    path = work_dir / REMIX_MASTER_QUALITY_PROOF
    staged = path.with_suffix(".tmp")
    staged.write_text(json.dumps(verdict, ensure_ascii=False, indent=2), encoding="utf-8")
    staged.replace(path)
    return verdict


def read_interviewcoder_master_quality_proof(
    row: Any,
    *,
    work_dir: Path,
) -> dict[str, Any] | None:
    """Read the immutable completion proof from a master snapshot.

    Snapshot publication hash-verifies this file together with the independent
    B-roll package. Fan-out and rendering can therefore use it after an
    operator janitor has pruned the live parent, while still proving the exact
    job and required unmirrored Interview Peter asset.
    """

    try:
        proof = json.loads(
            (work_dir / REMIX_MASTER_QUALITY_PROOF).read_text(encoding="utf-8")
        )
        selected = json.loads(str(_row_value(row, "selected_character_ids", "[]") or "[]"))
    except (OSError, TypeError, ValueError):
        return None
    selected_ids = {
        str(value).strip()
        for value in selected
        if str(value).strip()
    } if isinstance(selected, list) else set()
    try:
        version = int(proof.get("version") or 0) if isinstance(proof, dict) else 0
    except (TypeError, ValueError):
        return None
    proof_peter = str(proof.get("peterAsset") or "") if isinstance(proof, dict) else ""
    if not (
        isinstance(proof, dict)
        and bool(proof.get("ok"))
        and bool(proof.get("applicable"))
        and version == REMIX_MASTER_QUALITY_VERSION
        and str(proof.get("jobId") or "") == str(_row_value(row, "id", "") or "")
        and proof_peter in {"peter_interviewcoder", "peter_cluely"}
        and proof_peter in selected_ids
    ):
        return None
    return proof


__all__ = [
    "REMIX_MASTER_QUALITY_PROOF",
    "interviewcoder_master_quality_verdict",
    "read_interviewcoder_master_quality_proof",
    "write_interviewcoder_master_quality_proof",
]
