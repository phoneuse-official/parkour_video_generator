#!/usr/bin/env python3

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import sys
import tempfile
import time
from pathlib import Path

import cv2

PROJECT_ROOT = Path(__file__).resolve().parent
APP_ROOT = PROJECT_ROOT.parents[1]
CODEX_ROOT = Path(os.getenv("CODEX_VIDEO_ROOT_DIR", APP_ROOT / "services" / "video-worker"))
MINECRAFT_ROOT = Path(os.getenv("MINECRAFT_PIPELINE_ROOT", APP_ROOT / "vendor" / "Minecraft"))
if str(CODEX_ROOT) not in sys.path:
    sys.path.insert(0, str(CODEX_ROOT))
if str(MINECRAFT_ROOT) not in sys.path:
    sys.path.insert(0, str(MINECRAFT_ROOT))

from app.config import ENV_FILE, MINECRAFT_BACKGROUND  # noqa: E402
from app.video_case_loop import (  # noqa: E402
    chat_completion,
    clip_window,
    extract_clip,
    extract_frame_image,
    extract_json,
    fill_missing_rows,
    frame_content,
    model_sequence,
    normalize_plan_row,
    read_env_file,
    sample_times,
    sorted_rows,
    video_content,
    video_duration,
)
from compose_case_only_with_minecraft import (  # noqa: E402
    composite_case_only,
    ffprobe_json,
    mux_audio,
    pick_background_start,
    prepare_background_clip,
)
from run_apply_full_video_plan import main as _unused  # noqa: F401,E402
from run_full_video_plan_once import (  # noqa: E402
    choose_effective_sample_every,
    deterministic_smooth_rows,
    frames_to_segments_payload,
)


PYTHON = sys.executable
APPLY_PLAN = CODEX_ROOT / "run_apply_full_video_plan.py"
PLANNER_TIMEOUT_SEC = 70
PLANNER_MAX_ATTEMPTS = 2


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--original", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--tag", default="")
    parser.add_argument("--background", default=str(MINECRAFT_BACKGROUND))
    parser.add_argument("--desktop-dir", default=str(PROJECT_ROOT / ".runtime" / "exports"))
    parser.add_argument("--planner-temperature", type=float, default=0.2)
    parser.add_argument("--sample-every-sec", type=float, default=1.0)
    parser.add_argument("--clip-radius-sec", type=float, default=0.9)
    parser.add_argument("--max-workers", type=int, default=4)
    return parser.parse_args()


def run_step(name: str, cmd: list[str]) -> dict[str, object]:
    started = time.perf_counter()
    import subprocess

    proc = subprocess.run(cmd, capture_output=True, text=True)
    elapsed = round(time.perf_counter() - started, 3)
    payload: dict[str, object] = {
        "name": name,
        "cmd": cmd,
        "seconds": elapsed,
        "returncode": proc.returncode,
        "stdout": proc.stdout.strip(),
        "stderr": proc.stderr.strip(),
    }
    if proc.returncode != 0:
        raise RuntimeError(json.dumps(payload, ensure_ascii=False, indent=2))
    return payload


def write_json(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def build_foreground_prompt(target_time: float, clip_start: float, clip_end: float) -> list[dict[str, object]]:
    prompt = (
        "You are the foreground-preservation director for a vertical short-video background swap task. "
        "Video 1 is the original context clip. Image 2 is the exact target frame. "
        f"The target absolute time is {target_time:.2f}s. "
        f"The clip covers {clip_start:.2f}s to {clip_end:.2f}s. "
        "Goal: preserve EVERYTHING that is not the gameplay/scenery background layer. "
        "Keep screenshot cards, windows, webpage panels, thumbnails, CTA labels, arrows, logos, subtitles, captions, cartoon characters, human cutouts, icons, stickers, and decorative overlays. "
        "Only remove the gameplay/scenery/background layer behind them. "
        "Preserve subtitle chips and preserve cartoon characters in this task. "
        "If multiple foreground elements are separated, return multiple regions instead of one loose union box. "
        "A circle region is allowed only when the preserved foreground element itself is circular. "
        "All coordinates must be normalized 0..1 relative to the full original frame. Never return pixel coordinates. "
        "If there is truly no foreground overlay to preserve, use full_green. "
        "Return strict JSON only with this schema: "
        '{"time_sec":0.0,"action":"keep_regions|full_green","confidence":100,"regions_norm":[{"shape":"rect","x":0.0,"y":0.0,"w":0.0,"h":0.0},{"shape":"circle","cx":0.0,"cy":0.0,"r":0.0}],"reason":"short"}. '
        "When action is full_green, regions_norm must be an empty array."
    )
    return [{"type": "text", "text": prompt}]


def request_foreground_row(
    *,
    original_clip: Path,
    target_frame: Path,
    target_time: float,
    clip_start: float,
    clip_end: float,
    width: int,
    height: int,
    api_base: str,
    api_key: str,
    models: list[str],
    raw_path: Path,
    temperature: float,
) -> dict[str, object]:
    if raw_path.exists():
        cached = json.loads(raw_path.read_text(encoding="utf-8"))
        return normalize_plan_row(target_time, cached, width, height)
    content = build_foreground_prompt(target_time, clip_start, clip_end)
    content.append({"type": "text", "text": "Reference 1: original context clip."})
    content.append(video_content(original_clip))
    content.append({"type": "text", "text": "Reference 2: exact original target frame."})
    content.append(frame_content(target_frame))
    raw_text = chat_completion(
        content,
        api_base,
        api_key,
        models,
        timeout_sec=PLANNER_TIMEOUT_SEC,
        max_attempts=PLANNER_MAX_ATTEMPTS,
        temperature=temperature,
    )
    raw_path.write_text(raw_text, encoding="utf-8")
    return normalize_plan_row(target_time, extract_json(raw_text), width, height)


def fallback_full_frame_row(target_time: float) -> dict[str, object]:
    return {
        "time_sec": round(float(target_time), 3),
        "action": "keep_regions",
        "confidence": 0.0,
        "regions_norm": [{"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}],
        "bbox_norm": {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0},
        "notes": "foreground fallback: preserve full frame",
    }


def compose_case_only_over_background(
    *,
    original: Path,
    case_only: Path,
    background_video: Path,
    output: Path,
) -> dict[str, object]:
    case_meta = ffprobe_json(str(case_only))
    bg_meta = ffprobe_json(str(background_video))
    case_stream = case_meta["streams"][0]
    width = int(case_stream["width"])
    height = int(case_stream["height"])
    fps_text = case_stream["r_frame_rate"]
    fps_num, fps_den = fps_text.split("/")
    fps = float(fps_num) / float(fps_den)
    duration = float(case_meta["format"]["duration"])
    bg_duration = float(bg_meta["format"]["duration"])

    bg_start = pick_background_start(bg_duration, duration, seed=7)
    bg_clip = prepare_background_clip(str(background_video), duration, bg_start, width, height, fps)

    case_cap = cv2.VideoCapture(str(case_only))
    bg_cap = cv2.VideoCapture(bg_clip)
    if not case_cap.isOpened() or not bg_cap.isOpened():
        raise RuntimeError("Failed to open case-only/background video")

    fd, silent_path = tempfile.mkstemp(suffix="_bgswap.mp4")
    os.close(fd)
    writer = cv2.VideoWriter(silent_path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
    if not writer.isOpened():
        raise RuntimeError("Failed to create background-swap writer")

    frame_count = 0
    while True:
        ok_case, case_frame = case_cap.read()
        ok_bg, bg_frame = bg_cap.read()
        if not ok_case or case_frame is None or not ok_bg or bg_frame is None:
            break
        writer.write(composite_case_only(bg_frame, case_frame))
        frame_count += 1

    case_cap.release()
    bg_cap.release()
    writer.release()
    output.parent.mkdir(parents=True, exist_ok=True)
    mux_audio(str(original), silent_path, str(output))
    if os.path.exists(silent_path):
        os.unlink(silent_path)
    if os.path.exists(bg_clip):
        os.unlink(bg_clip)
    return {
        "background_start_sec": round(bg_start, 3),
        "frame_count": frame_count,
        "duration_sec": round(duration, 3),
    }


def main() -> int:
    args = parse_args()
    original = Path(args.original).resolve()
    background = Path(args.background).resolve()
    if not original.exists():
        raise SystemExit(f"Original video not found: {original}")
    if not background.exists():
        raise SystemExit(f"Background video not found: {background}")

    tag = args.tag.strip() or f"{original.stem}_bgswap"
    work_root = Path(args.work_dir).resolve()
    run_dir = work_root / tag
    run_dir.mkdir(parents=True, exist_ok=True)
    desktop_dir = Path(args.desktop_dir).resolve()
    desktop_dir.mkdir(parents=True, exist_ok=True)

    env_values = read_env_file(ENV_FILE)
    api_base = env_values.get("HEYTOKEN_API_BASE", "")
    api_key = env_values.get("HEYTOKEN_API_KEY", "")
    if not api_base or not api_key:
        raise RuntimeError("Gemini API credentials are missing from the environment file.")

    duration, width, height, _fps = video_duration(original)
    effective_sample_every = choose_effective_sample_every(duration, args.sample_every_sec)
    times = sample_times(duration, effective_sample_every)
    models = model_sequence(
        "gemini-3-flash-preview",
        "gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview",
    )

    stem = original.stem
    samples_dir = run_dir / "foreground_plan_samples"
    raw_dir = run_dir / "foreground_plan_raw"
    raw_dir.mkdir(parents=True, exist_ok=True)

    started = time.perf_counter()
    steps: list[dict[str, object]] = []
    rows_by_time: dict[float, dict[str, object]] = {}
    fallback_events: list[dict[str, object]] = []

    ordered_steps: dict[int, dict[str, object]] = {}

    def planner_worker(job: tuple[int, float]) -> tuple[int, float, dict[str, object], dict[str, object] | None, dict[str, object]]:
        index, target_time = job
        target_time = round(float(target_time), 3)
        clip_start, clip_end = clip_window(target_time, duration, args.clip_radius_sec)
        clip_dir = samples_dir / f"t_{target_time:05.2f}"
        clip_dir.mkdir(parents=True, exist_ok=True)
        original_clip = clip_dir / "original.mp4"
        target_frame = clip_dir / "target.jpg"
        extract_clip(original, original_clip, clip_start, clip_end)
        extract_frame_image(original, target_frame, target_time)
        raw_path = raw_dir / f"sample_{index:03d}_{target_time:05.2f}.txt"
        row_started = time.perf_counter()
        fallback_event: dict[str, object] | None = None
        try:
            row = request_foreground_row(
                original_clip=original_clip,
                target_frame=target_frame,
                target_time=target_time,
                clip_start=clip_start,
                clip_end=clip_end,
                width=width,
                height=height,
                api_base=api_base,
                api_key=api_key,
                models=models,
                raw_path=raw_path,
                temperature=args.planner_temperature,
            )
        except Exception as exc:
            row = fallback_full_frame_row(target_time)
            raw_path.write_text(
                json.dumps(
                    {
                        "fallback": True,
                        "stage": "foreground_planner",
                        "time_sec": target_time,
                        "error": str(exc),
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )
            fallback_event = {"time_sec": target_time, "reason": str(exc)}
        step = {
            "name": f"foreground_plan_{index:03d}",
            "seconds": round(time.perf_counter() - row_started, 3),
            "time_sec": target_time,
            "action": row.get("action"),
        }
        return index, target_time, row, fallback_event, step

    jobs = [(index, target_time) for index, target_time in enumerate(times, start=1)]
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.max_workers)) as executor:
        futures = [executor.submit(planner_worker, job) for job in jobs]
        for future in concurrent.futures.as_completed(futures):
            index, target_time, row, fallback_event, step = future.result()
            rows_by_time[target_time] = row
            ordered_steps[index] = step
            if fallback_event is not None:
                fallback_events.append(fallback_event)

    for index, _target_time in jobs:
        steps.append(ordered_steps[index])

    rows_by_time = fill_missing_rows(times, rows_by_time)
    smoothed_rows = deterministic_smooth_rows(sorted_rows(rows_by_time))
    frame_plan_payload = {
        "frames": smoothed_rows,
        "frame_size": [width, height],
        "duration_sec": round(duration, 3),
        "planner_mode": "foreground_background_swap",
        "sample_every_sec": effective_sample_every,
        "clip_radius_sec": args.clip_radius_sec,
    }
    frame_plan_path = run_dir / f"{stem}_foreground_swap_plan_frames.json"
    write_json(frame_plan_path, frame_plan_payload)

    segment_plan_payload = frames_to_segments_payload(frame_plan_payload, duration)
    segment_plan_path = run_dir / f"{stem}_foreground_swap_plan.json"
    write_json(segment_plan_path, segment_plan_payload)

    case_only_path = run_dir / f"{stem}_foreground_swap_case_only.mp4"
    steps.append(
        run_step(
            "render_case_only",
            [
                PYTHON,
                str(APPLY_PLAN),
                "--original",
                str(original),
                "--full-plan",
                str(segment_plan_path),
                "--output",
                str(case_only_path),
            ],
        )
    )
    case_only_plan_path = case_only_path.with_suffix(".plan.json")

    swapped_path = run_dir / f"{stem}_background_swapped.mp4"
    compose_started = time.perf_counter()
    compose_debug = compose_case_only_over_background(
        original=original,
        case_only=case_only_path,
        background_video=background,
        output=swapped_path,
    )
    steps.append(
        {
            "name": "compose_background_swap",
            "seconds": round(time.perf_counter() - compose_started, 3),
            **compose_debug,
        }
    )

    desktop_output = desktop_dir / f"{stem}_background_swapped.mp4"
    import shutil

    shutil.copy2(swapped_path, desktop_output)

    report = {
        "original": str(original),
        "background_video": str(background),
        "run_dir": str(run_dir),
        "output_video": str(swapped_path),
        "desktop_output_video": str(desktop_output),
        "artifacts": {
            "frame_plan": str(frame_plan_path),
            "segment_plan": str(segment_plan_path),
            "case_only_video": str(case_only_path),
            "case_only_plan": str(case_only_plan_path),
            "background_swapped_video": str(swapped_path),
        },
        "director_settings": {
            "planner_temperature": args.planner_temperature,
            "sample_every_sec": effective_sample_every,
            "clip_radius_sec": args.clip_radius_sec,
            "max_workers": args.max_workers,
            "plan_intent": "preserve_foreground",
        },
        "fallback_count": len(fallback_events),
        "fallback_events": fallback_events,
        "steps": steps,
        "total_seconds": round(time.perf_counter() - started, 3),
    }
    report_path = run_dir / f"{stem}_{tag}_background_swap_report.json"
    write_json(report_path, report)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
