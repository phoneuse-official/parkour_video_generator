from __future__ import annotations

import json
import math
import subprocess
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


def _audio_rms_vector(video_path: Path | None, *, max_seconds: int = 120) -> list[float]:
    """Cheap per-second RMS descriptor from 16k mono PCM decoded via ffmpeg."""
    if video_path is None or not video_path.exists():
        return []
    rate = 16_000
    try:
        result = subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-i",
                str(video_path),
                "-map",
                "0:a:0",
                "-ac",
                "1",
                "-ar",
                str(rate),
                "-t",
                str(int(max_seconds)),
                "-f",
                "s16le",
                "pipe:1",
            ],
            capture_output=True,
            timeout=180,
            check=False,
        )
    except Exception:
        return []
    raw = result.stdout or b""
    if len(raw) < rate:
        return []
    import array

    samples = array.array("h")
    samples.frombytes(raw[: len(raw) - (len(raw) % 2)])
    vector: list[float] = []
    for start in range(0, len(samples), rate):
        chunk = samples[start : start + rate]
        if len(chunk) < rate // 2:
            break
        mean_square = sum(float(value) * float(value) for value in chunk) / len(chunk)
        vector.append(round(math.sqrt(mean_square) / 32768.0, 5))
    return vector


def _rms_vector_similarity(left: list[float], right: list[float]) -> float | None:
    """Cosine similarity of aligned per-second RMS envelopes (1.0 = identical)."""
    count = min(len(left), len(right))
    if count <= 0:
        return None
    dot = sum(left[index] * right[index] for index in range(count))
    left_norm = math.sqrt(sum(value * value for value in left[:count]))
    right_norm = math.sqrt(sum(value * value for value in right[:count]))
    if left_norm <= 0.0 or right_norm <= 0.0:
        return None
    return round(dot / (left_norm * right_norm), 4)


def _variant_hashes_dir(parent_work_dir: Path) -> Path:
    return parent_work_dir / "variant_hashes"


def _persist_variant_descriptor(
    *,
    parent_work_dir: Path | None,
    job_id: str,
    final_video: Path,
    frame_hashes: list[str],
    audio_rms: list[float],
) -> None:
    if parent_work_dir is None:
        return
    try:
        hashes_dir = _variant_hashes_dir(parent_work_dir)
        hashes_dir.mkdir(parents=True, exist_ok=True)
        (hashes_dir / f"{job_id}.json").write_text(
            json.dumps(
                {
                    "jobId": job_id,
                    "finalVideo": str(final_video),
                    "frameHashes": frame_hashes,
                    "audioRms": audio_rms,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
    except Exception:
        pass


def _load_sibling_descriptors(parent_work_dir: Path | None, *, exclude_job_id: str) -> list[dict[str, Any]]:
    if parent_work_dir is None:
        return []
    hashes_dir = _variant_hashes_dir(parent_work_dir)
    if not hashes_dir.exists():
        return []
    descriptors: list[dict[str, Any]] = []
    for path in sorted(hashes_dir.glob("*.json")):
        if path.stem == exclude_job_id:
            continue
        payload = _read_json(path)
        if payload and str(payload.get("jobId") or path.stem) != exclude_job_id:
            descriptors.append(payload)
    return descriptors


def _sibling_comparison(
    frame_hashes: list[str],
    audio_rms: list[float],
    siblings: list[dict[str, Any]],
) -> dict[str, Any] | None:
    if not siblings:
        return None
    max_similarity = 0.0
    closest_sibling = ""
    max_audio_similarity: float | None = None
    closest_audio_sibling = ""
    for sibling in siblings:
        sibling_id = str(sibling.get("jobId") or "")
        sibling_hashes = [str(item) for item in list(sibling.get("frameHashes") or [])]
        aligned = _aligned_hash_similarity(frame_hashes, sibling_hashes)
        if aligned is not None:
            similarity = float(aligned.get("avgFrameHashSimilarity") or 0.0)
            if similarity > max_similarity:
                max_similarity = similarity
                closest_sibling = sibling_id
        sibling_rms = [float(item) for item in list(sibling.get("audioRms") or [])]
        audio_similarity = _rms_vector_similarity(audio_rms, sibling_rms)
        if audio_similarity is not None and (max_audio_similarity is None or audio_similarity > max_audio_similarity):
            max_audio_similarity = audio_similarity
            closest_audio_sibling = sibling_id
    return {
        "siblingCount": len(siblings),
        "maxSiblingSimilarity": round(max_similarity, 4),
        "closestSibling": closest_sibling,
        "maxAudioSimilarity": max_audio_similarity,
        "closestAudioSibling": closest_audio_sibling,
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
    parent_work_dir: Path | None = None,
    compose_debug_path: Path | None = None,
    background_recipe_path: Path | None = None,
    subtitle_track_path: Path | None = None,
) -> Path:
    final_hashes = _average_hashes(final_video)
    parent_hashes = _average_hashes(parent_final_video) if parent_final_video is not None else []
    final_audio_rms = _audio_rms_vector(final_video)
    parent_audio_rms = _audio_rms_vector(parent_final_video)
    _persist_variant_descriptor(
        parent_work_dir=parent_work_dir,
        job_id=job_id,
        final_video=final_video,
        frame_hashes=final_hashes,
        audio_rms=final_audio_rms,
    )
    siblings = _load_sibling_descriptors(parent_work_dir, exclude_job_id=job_id)
    sibling_comparison = _sibling_comparison(final_hashes, final_audio_rms, siblings)
    compose_debug = _read_json(compose_debug_path)
    background_recipe = _read_json(background_recipe_path)
    report: dict[str, Any] = {
        "version": 2,
        "jobId": job_id,
        "finalVideo": str(final_video),
        "variantProfile": variant_profile or {},
        "frameHashes": {
            "sampleCount": len(final_hashes),
            "hashes": final_hashes,
        },
        "audioRms": {
            "sampleCount": len(final_audio_rms),
            "values": final_audio_rms,
        },
        "parentComparison": _aligned_hash_similarity(final_hashes, parent_hashes),
        "siblingComparison": sibling_comparison,
        "audioSimilarity": {
            "parent": _rms_vector_similarity(final_audio_rms, parent_audio_rms),
            "maxSibling": (sibling_comparison or {}).get("maxAudioSimilarity"),
            "closestSibling": (sibling_comparison or {}).get("closestAudioSibling"),
        },
        "backgroundRecipe": background_recipe,
        "subtitleScript": _subtitle_script_metadata(subtitle_track_path),
    }
    max_sibling_similarity = float((sibling_comparison or {}).get("maxSiblingSimilarity") or 0.0)
    if max_sibling_similarity > 0.93:
        closest_sibling = str((sibling_comparison or {}).get("closestSibling") or "unknown")
        print(
            f"[variant-uniqueness] WARNING: job {job_id} looks nearly identical to sibling {closest_sibling} "
            f"(maxSiblingSimilarity={max_sibling_similarity:.4f} > 0.93) - review variant differentiation",
            flush=True,
        )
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
