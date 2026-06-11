from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def _read_json(path: Path | None) -> dict[str, Any] | None:
    if path is None or not path.exists():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        return payload if isinstance(payload, dict) else None
    except Exception:
        return None


def _average_hashes(video_path: Path, *, sample_every_sec: float = 1.0, max_samples: int = 48) -> list[str]:
    try:
        import cv2  # type: ignore
    except Exception:
        return []
    if not video_path.exists():
        return []
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return []
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    duration = frame_count / fps if fps > 0 and frame_count > 0 else 0.0
    if duration <= 0:
        cap.release()
        return []
    step = max(0.25, float(sample_every_sec or 1.0))
    sample_count = min(max_samples, max(1, int(duration / step)))
    hashes: list[str] = []
    for index in range(sample_count):
        sec = min(duration - 0.05, index * step)
        cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, sec) * 1000.0)
        ok, frame = cap.read()
        if not ok or frame is None:
            continue
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        small = cv2.resize(gray, (8, 8), interpolation=cv2.INTER_AREA)
        mean = float(small.mean())
        bits = 0
        for value in small.reshape(-1):
            bits = (bits << 1) | (1 if float(value) >= mean else 0)
        hashes.append(f"{bits:016x}")
    cap.release()
    return hashes


def _hamming_similarity(left: str, right: str) -> float:
    try:
        distance = (int(left, 16) ^ int(right, 16)).bit_count()
    except Exception:
        return 0.0
    return 1.0 - min(64, distance) / 64.0


def _aligned_hash_similarity(left: list[str], right: list[str]) -> dict[str, Any] | None:
    count = min(len(left), len(right))
    if count <= 0:
        return None
    scores = [_hamming_similarity(left[index], right[index]) for index in range(count)]
    return {
        "sampleCount": count,
        "avgFrameHashSimilarity": round(sum(scores) / count, 4),
        "maxFrameHashSimilarity": round(max(scores), 4),
    }


def _subtitle_script_metadata(track_path: Path | None) -> dict[str, Any] | None:
    payload = _read_json(track_path)
    if not payload:
        return None
    variant = payload.get("script_variant")
    if isinstance(variant, dict):
        return {
            "variantIndex": variant.get("variantIndex"),
            "mode": variant.get("mode"),
            "lineCount": len(list(variant.get("lines") or [])),
            "lines": list(variant.get("lines") or [])[:5],
        }
    segments = payload.get("segments")
    return {"variantIndex": None, "segmentCount": len(segments) if isinstance(segments, list) else 0}


def write_variant_uniqueness_report(
    *,
    job_id: str,
    work_dir: Path,
    final_video: Path,
    variant_profile: dict[str, Any] | None,
    parent_final_video: Path | None = None,
    compose_debug_path: Path | None = None,
    background_recipe_path: Path | None = None,
    subtitle_track_path: Path | None = None,
) -> Path:
    final_hashes = _average_hashes(final_video)
    parent_hashes = _average_hashes(parent_final_video) if parent_final_video is not None else []
    compose_debug = _read_json(compose_debug_path)
    background_recipe = _read_json(background_recipe_path)
    report: dict[str, Any] = {
        "version": 1,
        "jobId": job_id,
        "finalVideo": str(final_video),
        "variantProfile": variant_profile or {},
        "frameHashes": {
            "sampleCount": len(final_hashes),
            "hashes": final_hashes,
        },
        "parentComparison": _aligned_hash_similarity(final_hashes, parent_hashes),
        "backgroundRecipe": background_recipe,
        "subtitleScript": _subtitle_script_metadata(subtitle_track_path),
    }
    if compose_debug:
        report["compose"] = {
            "backgroundStartSec": compose_debug.get("background_start_sec"),
            "sourceTransform": compose_debug.get("source_transform"),
            "backgroundGrade": compose_debug.get("background_grade"),
            "characterOffset": compose_debug.get("character_offset"),
            "characterMotion": compose_debug.get("character_motion"),
            "trackCoverageRatio": compose_debug.get("track_coverage_ratio"),
            "acceptedPlanFrames": compose_debug.get("accepted_plan_frames"),
        }
    output_path = work_dir / f"{job_id}_variant_uniqueness_report.json"
    output_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return output_path
