from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CODEX_ROOT = ROOT / "services" / "video-worker"
sys.path.insert(0, str(CODEX_ROOT))

from app.config import COMPOSE_WITH_MINECRAFT, ORIGINAL_PETER_TEMPLATE, ORIGINAL_STEWIE_TEMPLATE  # noqa: E402
from app.db import get_job_row, update_job  # noqa: E402
from app.pipeline import (  # noqa: E402
    base_video_path_for_job,
    choose_character_assets,
    render_subtitles,
    run_process,
    select_minecraft_background,
    transcode_for_web,
)


def latest_report(work_dir: Path) -> Path:
    reports = sorted(work_dir.glob("**/*_v1_precise_report.json"), key=lambda path: path.stat().st_mtime, reverse=True)
    if not reports:
        raise RuntimeError(f"No proven report found under {work_dir}")
    return reports[0]


def editor_plan_from_case_plan(plan_payload: dict) -> dict:
    if isinstance(plan_payload.get("scenes"), list):
        return plan_payload
    segments = plan_payload.get("segments")
    if not isinstance(segments, list):
        return plan_payload
    scenes = []
    for index, segment in enumerate(segments):
        if not isinstance(segment, dict):
            continue
        start = float(segment.get("start") or 0)
        end = float(segment.get("end") or start)
        action = str(segment.get("action") or "scene")
        reason = str(segment.get("reason") or action)
        scenes.append(
            {
                "speaker": "",
                "purpose": action,
                "line": "",
                "visual": reason,
                "start": start,
                "end": end,
                "duration": max(0.0, end - start),
                "sceneIndex": index,
            }
        )
    return {**plan_payload, "scenes": scenes}


def main() -> int:
    job_id = sys.argv[1] if len(sys.argv) > 1 else "job_fe21b43c"
    row = get_job_row(job_id)
    if row is None:
        raise RuntimeError(f"Job not found: {job_id}")

    work_dir = Path(str(row["work_dir"] or (CODEX_ROOT / ".runtime" / "jobs" / job_id)))
    report_path = latest_report(work_dir)
    report = json.loads(report_path.read_text(encoding="utf-8"))
    artifacts = dict(report.get("artifacts") or {})

    case_video = Path(str(artifacts.get("video_v5") or artifacts.get("selected_video") or ""))
    case_plan = Path(str(artifacts.get("plan_v5") or artifacts.get("selected_plan") or ""))
    negative_profile = Path(str(artifacts.get("negative_profile") or ""))
    if not case_video.exists() or not case_plan.exists():
        raise RuntimeError("Missing v5 case video or plan.")

    sidecar_plan = case_video.with_suffix(".plan.json")
    if sidecar_plan != case_plan:
        shutil.copy2(case_plan, sidecar_plan)
    artifacts["selected_video"] = str(case_video)
    artifacts["selected_plan"] = str(case_plan)
    artifacts["batch_case_video"] = str(case_video)
    artifacts["batch_case_plan"] = str(sidecar_plan)
    report["artifacts"] = artifacts
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    try:
        plan_payload = json.loads(case_plan.read_text(encoding="utf-8"))
    except Exception:
        plan_payload = {"scenes": []}
    existing_editor_state = {}
    if row["editor_state_json"]:
        try:
            existing_editor_state = json.loads(str(row["editor_state_json"]))
        except Exception:
            existing_editor_state = {}
    editor_plan = editor_plan_from_case_plan(plan_payload if isinstance(plan_payload, dict) else {"scenes": []})
    existing_editor_state.update(
        {
            "plan": editor_plan,
            "batchReady": True,
            "batchArtifacts": {
                "caseVideo": str(case_video),
                "casePlan": str(sidecar_plan),
                "negativeProfile": str(negative_profile) if negative_profile.exists() else "",
            },
        }
    )

    update_job(job_id, {"status": "PROCESSING", "phase": "Final composite", "progress": 88, "error_message": None})

    selected_ids = json.loads(str(row["selected_character_ids"] or "[]"))
    stewie_asset, peter_asset = choose_character_assets(selected_ids)
    compose_output = work_dir / f"{job_id}_final.mp4"
    background_output = work_dir / f"{job_id}_minecraft_bg_segment.mp4"
    debug_json = work_dir / f"{job_id}_compose_debug.json"
    background_video = select_minecraft_background(job_id)
    original_path = Path(str(row["original_path"] or artifacts.get("original") or report.get("original") or ""))
    if not original_path.exists():
        raise RuntimeError("Missing original video.")

    compose_args = [
        sys.executable,
        str(COMPOSE_WITH_MINECRAFT),
        "--original",
        str(original_path),
        "--case-only",
        str(case_video),
        "--plan",
        str(case_plan),
        "--minecraft",
        str(background_video),
        "--output",
        str(compose_output),
        "--background-output",
        str(background_output),
        "--debug-json",
        str(debug_json),
        "--stewie-asset",
        stewie_asset,
        "--peter-asset",
        peter_asset,
        "--stewie-template",
        str(ORIGINAL_STEWIE_TEMPLATE),
        "--peter-template",
        str(ORIGINAL_PETER_TEMPLATE),
    ]
    if negative_profile.exists():
        compose_args.extend(["--negative-profile", str(negative_profile)])
    (work_dir / f"{job_id}_finalize_compose_args.json").write_text(
        json.dumps(compose_args, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    run_process(compose_args)

    base_web_output = base_video_path_for_job(work_dir, job_id)
    update_job(job_id, {"phase": "Packaging", "progress": 96})
    transcode_for_web(compose_output, base_web_output)

    update_job(
        job_id,
        {
            "phase": "Subtitle Render",
            "progress": 97,
            "final_path": str(base_web_output),
            "preview_url": f"/api/jobs/{job_id}/download",
        },
    )
    final_output = render_subtitles(job_id, get_job_row(job_id), work_dir, base_web_output, negative_profile_path=negative_profile)
    update_job(
        job_id,
        {
            "status": "COMPLETED",
            "phase": "Ready to review",
            "progress": 100,
            "final_path": str(final_output),
            "preview_url": f"/api/jobs/{job_id}/download",
            "output_label": f"{row['title']} · final render",
            "editor_state_json": json.dumps(existing_editor_state, ensure_ascii=False),
            "error_message": None,
        },
    )
    print(json.dumps({"ok": True, "jobId": job_id, "finalPath": str(final_output)}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
