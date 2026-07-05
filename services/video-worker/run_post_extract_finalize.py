#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import subprocess
import shutil
import sys
import time
from pathlib import Path

from app.config import (
    ASR_PYTHON,
    BURN_SUBTITLES,
    COMPOSE_WITH_MINECRAFT,
    ORIGINAL_PETER_TEMPLATE,
    ORIGINAL_STEWIE_TEMPLATE,
    PIPELINE_ROOT,
    ROOT_DIR,
    select_minecraft_background,
)


PETER_ASSET = PIPELINE_ROOT / "character_assets" / "peter_nano_banana_v1_transparent.png"
STEWIE_ASSET = PIPELINE_ROOT / "character_assets" / "stewie_cutout_clean_transparent.png"
ASR_SCRIPT = ROOT_DIR / "run_extract_subtitles_asr.py"
DEFAULT_INS_DIR = ROOT_DIR / ".runtime" / "ins"


def python_runner() -> str:
    return str(ASR_PYTHON) if ASR_PYTHON.exists() else sys.executable


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", required=True)
    parser.add_argument("--output-dir", default=str(ROOT_DIR / ".runtime" / "exports"))
    parser.add_argument("--ins-dir", default=str(DEFAULT_INS_DIR))
    parser.add_argument("--skip-ins-copy", action="store_true")
    parser.add_argument("--template", default="signal-yellow")
    parser.add_argument("--position", default="center", choices=["bottom", "center", "safe", "none"])
    parser.add_argument("--case-video")
    parser.add_argument("--plan")
    return parser.parse_args()


def read_json(path: Path) -> dict[str, object]:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def run_step(name: str, cmd: list[str]) -> dict[str, object]:
    started = time.perf_counter()
    result = subprocess.run(cmd, capture_output=True, text=True)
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


def count_gemini_raw_files(run_dir: Path) -> int:
    return sum(1 for _ in run_dir.rglob("*_raw.txt"))


def resolve_compose_plan(plan_path: Path, case_video: Path) -> Path:
    payload = read_json(plan_path)
    if isinstance(payload.get("frames"), list):
        return plan_path
    case_plan = case_video.with_suffix(".plan.json")
    if case_plan.exists():
        case_payload = read_json(case_plan)
        if isinstance(case_payload.get("frames"), list):
            return case_plan
    return plan_path


def copy_final_to_ins(*, final_video: Path, ins_dir: Path, job_id: str) -> dict[str, object]:
    ins_dir = ins_dir.resolve()
    ins_dir.mkdir(parents=True, exist_ok=True)
    safe_job_id = job_id.strip().replace(" ", "_") or "job"
    destination = ins_dir / f"{safe_job_id}__{final_video.name}"
    shutil.copy2(final_video, destination)
    return {"saved": True, "path": str(destination)}


def main() -> int:
    args = parse_args()
    report_path = Path(args.report).resolve()
    report = read_json(report_path)
    final_qa_summary = report.get("final_qa_summary") or report.get("final_qa_v4_summary") or {}
    gate_result = report.get("gate_result") or {
        "release_ready": bool(final_qa_summary.get("pass")),
        "reason": str(final_qa_summary.get("summary") or "").strip(),
    }
    if not bool(gate_result.get("release_ready")):
        reason = str(gate_result.get("reason") or final_qa_summary.get("summary") or "").strip()
        raise RuntimeError(reason or "Extraction report failed final QA gate.")

    original = Path(str(report["original"])).resolve()
    run_dir = Path(str(report["run_dir"])).resolve()
    artifacts = report["artifacts"]
    case_video_key = "video_v4" if artifacts.get("video_v4") else "video_v3"
    plan_key = "plan_v4" if artifacts.get("plan_v4") else "plan_v3"
    default_case_video = Path(str(artifacts.get("selected_video") or artifacts[case_video_key])).resolve()
    default_plan_path = Path(str(artifacts.get("selected_plan") or artifacts[plan_key])).resolve()
    case_video = Path(args.case_video).resolve() if args.case_video else default_case_video
    plan_path = Path(args.plan).resolve() if args.plan else default_plan_path
    negative_profile = Path(str(artifacts["negative_profile"])).resolve()

    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    stem = original.stem
    job_id = run_dir.name
    background_video = select_minecraft_background(job_id)
    composite_path = run_dir / f"{stem}__composite_caseonly.mp4"
    background_path = run_dir / f"{stem}__minecraft_bg_segment.mp4"
    compose_debug = run_dir / f"{stem}__compose_debug.json"
    subtitle_track = run_dir / "subtitle_track_word.json"
    subtitle_frames_dir = run_dir / "subtitle_frames_word"
    final_video = output_dir / f"{stem}__final_{args.position}_subtitled_word_bench.mp4"
    compose_plan_path = resolve_compose_plan(plan_path, case_video)

    steps: list[dict[str, object]] = []
    python_bin = python_runner()

    compose_cmd = [
        python_bin,
        str(COMPOSE_WITH_MINECRAFT),
        "--original",
        str(original),
        "--case-only",
        str(case_video),
        "--plan",
        str(compose_plan_path),
        "--minecraft",
        str(background_video),
        "--output",
        str(composite_path),
        "--background-output",
        str(background_path),
        "--debug-json",
        str(compose_debug),
        "--stewie-asset",
        str(STEWIE_ASSET),
        "--peter-asset",
        str(PETER_ASSET),
        "--stewie-template",
        str(ORIGINAL_STEWIE_TEMPLATE),
        "--peter-template",
        str(ORIGINAL_PETER_TEMPLATE),
    ]
    if negative_profile.exists():
        compose_cmd.extend(["--negative-profile", str(negative_profile)])
    steps.append(run_step("compose_caseonly", compose_cmd))

    steps.append(
        run_step(
            "extract_subtitles_asr_word",
            [
                python_bin,
                str(ASR_SCRIPT),
                "--original",
                str(original),
                "--output",
                str(subtitle_track),
                "--frames-dir",
                str(subtitle_frames_dir),
                "--segment-mode",
                "word",
                "--min-word-duration",
                "0.18",
                "--asr-model",
                "small.en",
            ],
        )
    )

    steps.append(
        run_step(
            "burn_subtitles_word",
            [
                python_bin,
                str(BURN_SUBTITLES),
                "--input",
                str(composite_path),
                "--track",
                str(subtitle_track),
                "--output",
                str(final_video),
                "--template",
                args.template,
                "--position",
                args.position,
            ],
        )
    )

    ins_copy: dict[str, object] = {"saved": False, "skipped": True}
    if not args.skip_ins_copy:
        ins_dir = Path(args.ins_dir)
        try:
            ins_copy = copy_final_to_ins(final_video=final_video, ins_dir=ins_dir, job_id=job_id)
            ins_copy["skipped"] = False
        except Exception as exc:
            ins_copy = {
                "saved": False,
                "skipped": False,
                "error": str(exc),
                "ins_dir": str(ins_dir),
            }

    summary = {
        "report": str(report_path),
        "original": str(original),
        "run_dir": str(run_dir),
        "case_video": str(case_video),
        "plan": str(plan_path),
        "compose_plan": str(compose_plan_path),
        "negative_profile": str(negative_profile),
        "background_video": str(background_video),
        "composite": str(composite_path),
        "subtitle_track": str(subtitle_track),
        "final_video": str(final_video),
        "ins_copy": ins_copy,
        "steps": steps,
        "durations": {step["name"]: step["seconds"] for step in steps},
        "total_seconds": round(sum(float(step["seconds"]) for step in steps), 3),
        "gemini_raw_count": count_gemini_raw_files(run_dir),
        "extraction_total_seconds": report.get("total_seconds"),
        "full_pipeline_total_seconds": round(float(report.get("total_seconds", 0.0)) + sum(float(step["seconds"]) for step in steps), 3),
        "extraction_final_qa_summary": final_qa_summary,
        "extraction_final_qa_v4_summary": report.get("final_qa_v4_summary", final_qa_summary),
        "extraction_gate_result": gate_result,
    }
    summary_path = run_dir / f"{stem}_post_finalize_summary.json"
    write_json(summary_path, summary)
    print(json.dumps({"summary": str(summary_path), "final_video": str(final_video)}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
