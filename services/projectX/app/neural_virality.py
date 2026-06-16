from __future__ import annotations

import json
import math
import os
import re
import subprocess
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from .config import RUNTIME_DIR


REPORTS_DIR = RUNTIME_DIR / "neural_virality"
DEFAULT_BACKEND = "proxy"
DEFAULT_BUCKET_SEC = 0.5
DEFAULT_FRAME_SAMPLE_SEC = 0.5
DEFAULT_THRESHOLD = 78.0


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _truthy(value: str | None, default: bool = True) -> bool:
    if value is None:
        return default
    return value.strip().lower() not in {"0", "false", "no", "off", "disabled"}


def neural_scoring_enabled() -> bool:
    return _truthy(os.getenv("NEURAL_VIRALITY_ENABLED"), True)


def _env_float(name: str, default: float, minimum: float, maximum: float) -> float:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return max(minimum, min(maximum, value))


def _clamp(value: float, low: float = 0.0, high: float = 100.0) -> float:
    return max(low, min(high, float(value)))


def _round(value: float, digits: int = 1) -> float:
    return round(_clamp(value), digits)


def _safe_text(value: object) -> str:
    return " ".join(str(value or "").replace("\u2019", "'").replace("\u2014", "-").split()).strip()


def _sigmoid_score(value: float, center: float, width: float) -> float:
    if width <= 0:
        return 100.0 if value >= center else 0.0
    return 100.0 / (1.0 + math.exp(-(value - center) / width))


def _linear_score(value: float, low: float, high: float) -> float:
    if high <= low:
        return 0.0
    return _clamp(((value - low) / (high - low)) * 100.0)


def _ffprobe_duration(video_path: Path) -> float:
    try:
        completed = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(video_path),
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        return max(0.0, float((completed.stdout or "0").strip()))
    except Exception:
        return 0.0


def _extract_audio_envelope(video_path: Path, *, bucket_sec: float = DEFAULT_BUCKET_SEC) -> dict[str, Any]:
    sample_rate = 16000
    try:
        completed = subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-i",
                str(video_path),
                "-vn",
                "-ac",
                "1",
                "-ar",
                str(sample_rate),
                "-f",
                "s16le",
                "-",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
        )
    except Exception as exc:
        return {
            "rms": [],
            "onset": [],
            "durationSec": 0.0,
            "error": str(exc),
        }

    if not completed.stdout:
        return {"rms": [], "onset": [], "durationSec": 0.0, "error": "no audio samples"}

    audio = np.frombuffer(completed.stdout, dtype=np.int16).astype(np.float32) / 32768.0
    samples_per_bucket = max(1, int(sample_rate * bucket_sec))
    bucket_count = int(math.ceil(len(audio) / samples_per_bucket))
    if bucket_count <= 0:
        return {"rms": [], "onset": [], "durationSec": 0.0, "error": "empty audio"}

    padded = np.pad(audio, (0, bucket_count * samples_per_bucket - len(audio)))
    buckets = padded.reshape(bucket_count, samples_per_bucket)
    rms = np.sqrt(np.mean(np.square(buckets), axis=1))
    onset = np.abs(np.diff(rms, prepend=rms[:1]))
    return {
        "rms": rms.astype(float).tolist(),
        "onset": onset.astype(float).tolist(),
        "durationSec": len(audio) / sample_rate,
    }


def _sample_video_features(
    video_path: Path,
    *,
    duration_sec: float,
    every_sec: float = DEFAULT_FRAME_SAMPLE_SEC,
    max_samples: int = 180,
) -> dict[str, Any]:
    capture = cv2.VideoCapture(str(video_path))
    if not capture.isOpened():
        return {"frames": [], "error": "could not open video"}

    fps = capture.get(cv2.CAP_PROP_FPS) or 30.0
    frame_count = capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0
    if duration_sec <= 0 and fps > 0 and frame_count > 0:
        duration_sec = frame_count / fps
    if duration_sec <= 0:
        duration_sec = 60.0

    timestamps = np.arange(0.0, duration_sec, every_sec).tolist()
    if len(timestamps) > max_samples:
        timestamps = np.linspace(0.0, max(0.0, duration_sec - every_sec), max_samples).tolist()

    frames: list[dict[str, float]] = []
    previous_gray: np.ndarray | None = None
    previous_hsv: np.ndarray | None = None
    for timestamp in timestamps:
        capture.set(cv2.CAP_PROP_POS_MSEC, max(0.0, timestamp) * 1000.0)
        ok, frame = capture.read()
        if not ok or frame is None:
            continue
        frame = cv2.resize(frame, (160, 284), interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
        brightness = float(np.mean(gray)) / 255.0
        contrast = float(np.std(gray)) / 64.0
        saturation = float(np.mean(hsv[:, :, 1])) / 255.0
        laplacian = cv2.Laplacian(gray, cv2.CV_32F)
        edge = float(np.mean(np.abs(laplacian))) / 32.0
        if previous_gray is None:
            motion = 0.0
            color_shift = 0.0
        else:
            motion = float(np.mean(cv2.absdiff(gray, previous_gray))) / 255.0
            color_shift = float(np.mean(cv2.absdiff(hsv, previous_hsv))) / 255.0 if previous_hsv is not None else 0.0
        previous_gray = gray
        previous_hsv = hsv
        frames.append(
            {
                "timeSec": round(float(timestamp), 3),
                "brightness": brightness,
                "contrast": contrast,
                "saturation": saturation,
                "edge": edge,
                "motion": motion,
                "colorShift": color_shift,
            }
        )
    capture.release()
    return {"frames": frames, "fps": fps, "durationSec": duration_sec}


HOOK_TOKENS = (
    "wait",
    "stop",
    "nobody",
    "secret",
    "hidden",
    "mistake",
    "wrong",
    "free",
    "leaked",
    "exposed",
    "caught",
    "insane",
    "actually",
    "why",
    "how",
    "what",
    "never",
    "before",
)
REACTION_TOKENS = (
    "shocked",
    "panic",
    "fired",
    "ghosted",
    "rejected",
    "salary",
    "layoff",
    "scam",
    "illegal",
    "banned",
    "caught",
    "exposed",
    "free",
    "mistake",
    "secret",
    "hidden",
    "proof",
    "receipt",
    "comment",
    "save",
)
SECOND_PERSON = ("you", "your", "you're", "youre", "yourself")


def _script_features(script: str, plan: dict[str, Any] | None = None) -> dict[str, Any]:
    lines: list[str] = []
    if plan:
        for scene in list(plan.get("scenes") or []):
            if isinstance(scene, dict):
                line = _safe_text(scene.get("line") or scene.get("text"))
                if line:
                    lines.append(line)
    if not lines:
        lines = [_safe_text(line) for line in script.splitlines() if _safe_text(line)]

    joined = _safe_text(script or " ".join(lines))
    lower = joined.lower()
    first_words = " ".join(re.findall(r"[a-z0-9']+", lower)[:32])
    token_count = max(1, len(re.findall(r"[a-z0-9']+", lower)))
    number_count = len(re.findall(r"\b\d+(?:\.\d+)?(?:%|k|m|b)?\b", lower))
    question_count = joined.count("?")
    exclamation_count = joined.count("!")
    hook_hits = sum(1 for token in HOOK_TOKENS if token in first_words)
    reaction_hits = sum(1 for token in REACTION_TOKENS if token in lower)
    second_person_hits = sum(lower.count(token) for token in SECOND_PERSON)
    line_lengths = [len(re.findall(r"[a-z0-9']+", line.lower())) for line in lines] or [token_count]
    short_line_ratio = sum(1 for length in line_lengths if 3 <= length <= 14) / max(1, len(line_lengths))
    long_line_ratio = sum(1 for length in line_lengths if length > 22) / max(1, len(line_lengths))
    hook_score = (
        _linear_score(hook_hits, 0, 4) * 0.34
        + _linear_score(question_count + exclamation_count, 0, 4) * 0.18
        + _linear_score(number_count, 0, 4) * 0.16
        + _linear_score(second_person_hits, 0, 8) * 0.16
        + _linear_score(short_line_ratio - long_line_ratio, 0.2, 0.9) * 0.16
    )
    reaction_score = (
        _linear_score(reaction_hits, 0, 8) * 0.36
        + _linear_score(number_count, 0, 5) * 0.16
        + _linear_score(question_count + exclamation_count, 0, 6) * 0.18
        + _linear_score(second_person_hits, 0, 10) * 0.16
        + _linear_score(short_line_ratio, 0.25, 0.9) * 0.14
    )
    return {
        "lineCount": len(lines),
        "wordCount": token_count,
        "hookTokenHits": hook_hits,
        "reactionTokenHits": reaction_hits,
        "numberCount": number_count,
        "questionCount": question_count,
        "exclamationCount": exclamation_count,
        "secondPersonHits": second_person_hits,
        "shortLineRatio": round(short_line_ratio, 3),
        "longLineRatio": round(long_line_ratio, 3),
        "hookScore": _round(hook_score),
        "reactionScore": _round(reaction_score),
    }


def _resample(values: list[float], target_len: int) -> np.ndarray:
    if target_len <= 0:
        return np.zeros(0, dtype=np.float32)
    if not values:
        return np.zeros(target_len, dtype=np.float32)
    arr = np.asarray(values, dtype=np.float32)
    if arr.size == target_len:
        return arr
    x_old = np.linspace(0.0, 1.0, arr.size)
    x_new = np.linspace(0.0, 1.0, target_len)
    return np.interp(x_new, x_old, arr).astype(np.float32)


def _normalize_series(values: np.ndarray, low: float | None = None, high: float | None = None) -> np.ndarray:
    if values.size == 0:
        return values
    if low is None:
        low = float(np.percentile(values, 10))
    if high is None:
        high = float(np.percentile(values, 92))
    if high <= low + 1e-9:
        return np.zeros_like(values)
    return np.clip((values - low) / (high - low), 0.0, 1.0)


def _longest_low_run(values: np.ndarray, threshold: float) -> int:
    longest = 0
    current = 0
    for value in values:
        if float(value) < threshold:
            current += 1
            longest = max(longest, current)
        else:
            current = 0
    return longest


def _timeline_from_series(
    activation: np.ndarray,
    novelty: np.ndarray,
    bucket_sec: float,
    *,
    max_items: int = 180,
) -> list[dict[str, Any]]:
    if activation.size == 0:
        return []
    step = max(1, math.ceil(activation.size / max_items))
    rows: list[dict[str, Any]] = []
    for index in range(0, activation.size, step):
        window = activation[index : index + step]
        novelty_window = novelty[index : index + step] if novelty.size else np.zeros_like(window)
        start = index * bucket_sec
        end = min((index + step) * bucket_sec, activation.size * bucket_sec)
        peak = float(np.max(window)) if window.size else 0.0
        notes: list[str] = []
        if start < 3.0 and peak >= 70:
            notes.append("strong_opening")
        if peak >= 82:
            notes.append("activation_peak")
        if float(np.mean(novelty_window)) >= 70:
            notes.append("novelty_shift")
        if peak < 32:
            notes.append("retention_dip")
        rows.append(
            {
                "startSec": round(start, 2),
                "endSec": round(end, 2),
                "activation": _round(float(np.mean(window)) if window.size else 0.0),
                "peakActivation": _round(peak),
                "novelty": _round(float(np.mean(novelty_window)) if novelty_window.size else 0.0),
                "notes": notes,
            }
        )
    return rows


def _score_to_band(score: float) -> str:
    if score >= 84:
        return "viral_ready"
    if score >= 74:
        return "strong"
    if score >= 62:
        return "watchable"
    return "weak"


def _recommendations(components: dict[str, float], *, threshold: float) -> list[str]:
    recommendations: list[str] = []
    if components["firstThreeSeconds"] < 72:
        recommendations.append("Rewrite or re-cut the first 3 seconds around one concrete threat, free opportunity, or surprising proof.")
    if components["arousalPeaks"] < 68:
        recommendations.append("Add at least two stronger peak moments with sharper audio emphasis, visual change, or a proof reveal.")
    if components["noveltyCurve"] < 62:
        recommendations.append("Increase scene-to-scene novelty by changing visual evidence, camera motion, or on-screen information every 2-4 seconds.")
    if components["multimodalSynchrony"] < 58:
        recommendations.append("Align visual punches with stressed words instead of letting B-roll changes land between spoken beats.")
    if components["retentionStability"] < 68:
        recommendations.append("Remove low-activation stretches by shortening explanations and replacing filler lines with contrast or proof.")
    if components["reactionCharge"] < 70:
        recommendations.append("Raise emotional charge with a more personal viewer consequence, receipt, contradiction, or save-worthy payoff.")
    if components["overall"] < threshold and not recommendations:
        recommendations.append("The neural response score is below the publish threshold; strengthen the hook and add a mid-video reactivation beat.")
    return recommendations[:6]


def _score_with_proxy(video_path: Path, *, script: str = "", plan: dict[str, Any] | None = None) -> dict[str, Any]:
    bucket_sec = _env_float("NEURAL_VIRALITY_BUCKET_SEC", DEFAULT_BUCKET_SEC, 0.2, 2.0)
    frame_sample_sec = _env_float("NEURAL_VIRALITY_FRAME_SAMPLE_SEC", DEFAULT_FRAME_SAMPLE_SEC, 0.2, 2.0)
    threshold = _env_float("NEURAL_VIRALITY_THRESHOLD", DEFAULT_THRESHOLD, 50.0, 95.0)
    duration_sec = _ffprobe_duration(video_path)
    audio = _extract_audio_envelope(video_path, bucket_sec=bucket_sec)
    if duration_sec <= 0:
        duration_sec = float(audio.get("durationSec") or 0.0)
    visual = _sample_video_features(video_path, duration_sec=duration_sec, every_sec=frame_sample_sec)
    script_stats = _script_features(script, plan)

    frame_rows = [row for row in list(visual.get("frames") or []) if isinstance(row, dict)]
    timeline_len = max(
        1,
        int(math.ceil(max(duration_sec, float(audio.get("durationSec") or 0.0), 1.0) / bucket_sec)),
    )

    rms = _resample([float(value) for value in list(audio.get("rms") or [])], timeline_len)
    onset = _resample([float(value) for value in list(audio.get("onset") or [])], timeline_len)
    audio_level = _normalize_series(rms, 0.006, 0.14)
    audio_onset = _normalize_series(onset, 0.001, 0.035)

    visual_motion = _resample([float(row.get("motion") or 0.0) for row in frame_rows], timeline_len)
    visual_color = _resample([float(row.get("colorShift") or 0.0) for row in frame_rows], timeline_len)
    visual_contrast = _resample([float(row.get("contrast") or 0.0) for row in frame_rows], timeline_len)
    visual_edge = _resample([float(row.get("edge") or 0.0) for row in frame_rows], timeline_len)
    motion_score = _normalize_series(visual_motion, 0.01, 0.16)
    color_score = _normalize_series(visual_color, 0.01, 0.12)
    contrast_score = _normalize_series(visual_contrast, 0.32, 1.4)
    edge_score = _normalize_series(visual_edge, 0.16, 1.15)
    visual_activity = np.clip(motion_score * 0.42 + color_score * 0.20 + contrast_score * 0.22 + edge_score * 0.16, 0.0, 1.0)

    hook_bonus = float(script_stats["hookScore"]) / 100.0
    reaction_bonus = float(script_stats["reactionScore"]) / 100.0
    script_curve = np.full(timeline_len, reaction_bonus * 0.45, dtype=np.float32)
    opening_buckets = max(1, int(math.ceil(3.0 / bucket_sec)))
    script_curve[:opening_buckets] += hook_bonus * 0.55
    if timeline_len > opening_buckets:
        midpoint = min(timeline_len - 1, int(timeline_len * 0.45))
        script_curve[midpoint : min(timeline_len, midpoint + opening_buckets)] += reaction_bonus * 0.18
    script_curve = np.clip(script_curve, 0.0, 1.0)

    activation_unit = np.clip(audio_level * 0.34 + audio_onset * 0.16 + visual_activity * 0.34 + script_curve * 0.16, 0.0, 1.0)
    novelty_unit = np.clip(audio_onset * 0.36 + motion_score * 0.30 + color_score * 0.18 + np.abs(np.diff(activation_unit, prepend=activation_unit[:1])) * 0.16, 0.0, 1.0)
    activation = activation_unit * 100.0
    novelty = novelty_unit * 100.0

    first_buckets = max(1, min(timeline_len, int(math.ceil(3.0 / bucket_sec))))
    first_three = float(np.mean(activation[:first_buckets]) * 0.62 + np.max(activation[:first_buckets]) * 0.25 + float(script_stats["hookScore"]) * 0.13)
    peak_threshold = np.percentile(activation, 82) if activation.size else 0.0
    peaks = int(np.sum((activation >= max(66.0, peak_threshold)).astype(np.int32)))
    peaks_per_min = peaks / max(0.25, (timeline_len * bucket_sec) / 60.0)
    arousal_peaks = _clamp(float(np.percentile(activation, 93)) * 0.55 + _linear_score(peaks_per_min, 3.0, 11.0) * 0.35 + float(np.max(audio_onset * 100.0)) * 0.10)
    novelty_curve = _clamp(float(np.percentile(novelty, 85)) * 0.52 + _linear_score(float(np.mean(novelty)), 18, 55) * 0.30 + _linear_score(float(np.std(activation)), 8, 24) * 0.18)
    if activation.size >= 4 and np.std(audio_onset) > 1e-6 and np.std(visual_activity) > 1e-6:
        corr = float(np.corrcoef(audio_onset, visual_activity)[0, 1])
    else:
        corr = 0.0
    co_peaks = float(np.mean(((audio_onset >= np.percentile(audio_onset, 75)) & (visual_activity >= np.percentile(visual_activity, 75))).astype(np.float32))) if activation.size else 0.0
    multimodal = _clamp(_linear_score(corr, -0.05, 0.45) * 0.55 + _linear_score(co_peaks, 0.03, 0.20) * 0.45)
    longest_low = _longest_low_run(activation, 35.0)
    low_run_sec = longest_low * bucket_sec
    low_ratio = float(np.mean((activation < 35.0).astype(np.float32))) if activation.size else 1.0
    retention = _clamp(100.0 - _linear_score(low_run_sec, 2.5, 10.0) * 0.55 - _linear_score(low_ratio, 0.12, 0.55) * 0.45)
    neural_engagement = _clamp(float(np.mean(activation)) * 0.34 + float(np.percentile(activation, 75)) * 0.36 + float(np.percentile(activation, 95)) * 0.30)
    reaction_charge = _clamp(float(script_stats["reactionScore"]) * 0.43 + arousal_peaks * 0.28 + first_three * 0.18 + novelty_curve * 0.11)

    components = {
        "neuralEngagement": _round(neural_engagement),
        "firstThreeSeconds": _round(first_three),
        "arousalPeaks": _round(arousal_peaks),
        "noveltyCurve": _round(novelty_curve),
        "multimodalSynchrony": _round(multimodal),
        "retentionStability": _round(retention),
        "reactionCharge": _round(reaction_charge),
    }
    overall = (
        components["neuralEngagement"] * 0.22
        + components["firstThreeSeconds"] * 0.18
        + components["arousalPeaks"] * 0.16
        + components["noveltyCurve"] * 0.12
        + components["multimodalSynchrony"] * 0.10
        + components["retentionStability"] * 0.10
        + components["reactionCharge"] * 0.12
    )
    components["overall"] = _round(overall)
    viral_candidate = (
        components["overall"] >= threshold
        and components["firstThreeSeconds"] >= 70
        and components["arousalPeaks"] >= 68
        and components["retentionStability"] >= 58
    )

    return {
        "ok": True,
        "status": "completed",
        "backend": "proxy",
        "modelId": "local_proxy_neural_response_v1",
        "score": components["overall"],
        "threshold": threshold,
        "viralBand": _score_to_band(components["overall"]),
        "viralCandidate": viral_candidate,
        "confidence": 0.42,
        "components": components,
        "timeline": _timeline_from_series(activation, novelty, bucket_sec),
        "signals": {
            "durationSec": round(max(duration_sec, float(audio.get("durationSec") or 0.0)), 3),
            "bucketSec": bucket_sec,
            "frameSampleSec": frame_sample_sec,
            "frameSampleCount": len(frame_rows),
            "audioBucketCount": len(list(audio.get("rms") or [])),
            "audioError": audio.get("error"),
            "visualError": visual.get("error"),
            "activationPeakCount": peaks,
            "activationPeakPerMinute": round(peaks_per_min, 2),
            "longestRetentionDipSec": round(low_run_sec, 2),
            "lowActivationRatio": round(low_ratio, 3),
            "audioVisualOnsetCorrelation": round(corr, 3),
            "script": script_stats,
        },
        "recommendations": _recommendations(components, threshold=threshold),
        "limitations": [
            "Proxy backend estimates response from audio, visual, and script dynamics; it is not a measured fMRI response.",
            "Virality also depends on audience fit, distribution, timing, creator trust, and platform context.",
        ],
    }


def _array_from_prediction(preds: Any) -> np.ndarray:
    if hasattr(preds, "detach"):
        preds = preds.detach()
    if hasattr(preds, "cpu"):
        preds = preds.cpu()
    if hasattr(preds, "numpy"):
        preds = preds.numpy()
    arr = np.asarray(preds, dtype=np.float32)
    if arr.ndim == 1:
        arr = arr.reshape(-1, 1)
    if arr.ndim > 2:
        arr = arr.reshape(arr.shape[0], -1)
    return arr


def _try_score_with_tribe(video_path: Path, proxy_report: dict[str, Any]) -> dict[str, Any]:
    from tribev2 import TribeModel  # type: ignore

    model_id = os.getenv("TRIBE_V2_MODEL_ID", "facebook/tribev2")
    cache_folder = os.getenv("TRIBE_V2_CACHE_FOLDER", str(RUNTIME_DIR / "tribev2_cache"))
    model = TribeModel.from_pretrained(model_id, cache_folder=cache_folder)
    events = model.get_events_dataframe(video_path=str(video_path))
    preds, segments = model.predict(events=events)
    arr = _array_from_prediction(preds)
    if arr.size == 0:
        raise RuntimeError("TRIBE v2 returned an empty prediction array")

    response = np.mean(np.abs(arr), axis=1)
    response_norm = _normalize_series(response)
    activation = response_norm * 100.0
    novelty = _normalize_series(np.abs(np.diff(response_norm, prepend=response_norm[:1]))) * 100.0
    duration_sec = float(proxy_report.get("signals", {}).get("durationSec") or _ffprobe_duration(video_path) or max(1, len(response)))
    bucket_sec = duration_sec / max(1, len(response))
    first_buckets = max(1, min(len(activation), int(math.ceil(3.0 / max(bucket_sec, 0.001)))))

    tribe_engagement = _clamp(float(np.mean(activation)) * 0.30 + float(np.percentile(activation, 75)) * 0.36 + float(np.percentile(activation, 95)) * 0.34)
    tribe_first = _clamp(float(np.mean(activation[:first_buckets])) * 0.65 + float(np.max(activation[:first_buckets])) * 0.35)
    tribe_peaks = _clamp(float(np.percentile(activation, 95)) * 0.70 + _linear_score(float(np.std(activation)), 8, 26) * 0.30)
    tribe_novelty = _clamp(float(np.percentile(novelty, 88)) * 0.58 + _linear_score(float(np.mean(novelty)), 10, 42) * 0.42)

    components = dict(proxy_report["components"])
    components["neuralEngagement"] = _round(components["neuralEngagement"] * 0.30 + tribe_engagement * 0.70)
    components["firstThreeSeconds"] = _round(components["firstThreeSeconds"] * 0.40 + tribe_first * 0.60)
    components["arousalPeaks"] = _round(components["arousalPeaks"] * 0.35 + tribe_peaks * 0.65)
    components["noveltyCurve"] = _round(components["noveltyCurve"] * 0.45 + tribe_novelty * 0.55)
    components["overall"] = _round(
        components["neuralEngagement"] * 0.24
        + components["firstThreeSeconds"] * 0.18
        + components["arousalPeaks"] * 0.16
        + components["noveltyCurve"] * 0.12
        + components["multimodalSynchrony"] * 0.08
        + components["retentionStability"] * 0.10
        + components["reactionCharge"] * 0.12
    )
    threshold = float(proxy_report.get("threshold") or DEFAULT_THRESHOLD)
    proxy_report.update(
        {
            "backend": "tribe_v2",
            "modelId": model_id,
            "score": components["overall"],
            "viralBand": _score_to_band(components["overall"]),
            "viralCandidate": bool(
                components["overall"] >= threshold
                and components["firstThreeSeconds"] >= 70
                and components["arousalPeaks"] >= 68
                and components["retentionStability"] >= 58
            ),
            "confidence": 0.68,
            "components": components,
            "timeline": _timeline_from_series(activation, novelty, bucket_sec),
            "recommendations": _recommendations(components, threshold=threshold),
            "limitations": [
                "TRIBE v2 predicts average fMRI-like response, not guaranteed platform virality.",
                "TRIBE v2 is CC-BY-NC-4.0; commercial deployment requires appropriate permission or a separate license.",
                "The model has a hemodynamic lag and does not measure individual viewer reactions.",
            ],
        }
    )
    proxy_report["signals"] = {
        **dict(proxy_report.get("signals") or {}),
        "tribePredictionShape": list(arr.shape),
        "tribeSegmentsCount": len(segments) if hasattr(segments, "__len__") else None,
        "tribeMeanAbsPrediction": round(float(np.mean(np.abs(arr))), 6),
        "tribeTemporalStd": round(float(np.std(response)), 6),
    }
    return proxy_report


def _write_report(report: dict[str, Any], output_dir: Path | None = None) -> dict[str, Any]:
    target_dir = output_dir or REPORTS_DIR
    target_dir.mkdir(parents=True, exist_ok=True)
    safe_id = re.sub(r"[^a-zA-Z0-9._-]+", "-", str(report.get("id") or f"neural_{int(time.time())}")).strip("-._")
    report_path = target_dir / f"{safe_id or 'neural_score'}.json"
    report["reportPath"] = str(report_path)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def score_video_neural_virality(
    video_path: Path | str,
    *,
    script: str = "",
    plan: dict[str, Any] | None = None,
    metadata: dict[str, Any] | None = None,
    output_dir: Path | str | None = None,
    write_report: bool = True,
) -> dict[str, Any]:
    path = Path(str(video_path)).expanduser()
    run_id = str((metadata or {}).get("renderId") or (metadata or {}).get("variantId") or path.stem or f"neural_{int(time.time())}")
    base = {
        "id": run_id,
        "generatedAt": _now_iso(),
        "source": {
            "videoPath": str(path),
            "scriptChars": len(script or ""),
            "hasPlan": bool(plan),
        },
        "metadata": metadata or {},
    }

    if not neural_scoring_enabled():
        report = {
            **base,
            "ok": True,
            "status": "disabled",
            "backend": "disabled",
            "modelId": "",
            "score": None,
            "threshold": _env_float("NEURAL_VIRALITY_THRESHOLD", DEFAULT_THRESHOLD, 50.0, 95.0),
            "viralBand": "unknown",
            "viralCandidate": None,
            "confidence": 0.0,
            "components": {},
            "timeline": [],
            "signals": {},
            "recommendations": [],
            "limitations": ["Neural virality scoring is disabled by NEURAL_VIRALITY_ENABLED."],
        }
        return _write_report(report, Path(str(output_dir)) if output_dir else None) if write_report else report

    if not path.exists():
        raise FileNotFoundError(f"Video file not found: {path}")

    proxy_report = {**base, **_score_with_proxy(path, script=script, plan=plan)}
    backend = os.getenv("TRIBE_V2_BACKEND", DEFAULT_BACKEND).strip().lower()
    if backend in {"tribe", "tribe_v2", "auto"}:
        try:
            proxy_report = _try_score_with_tribe(path, proxy_report)
        except Exception as exc:
            if backend in {"tribe", "tribe_v2"}:
                raise
            proxy_report["backend"] = "proxy"
            proxy_report["tribeUnavailableReason"] = str(exc)
            proxy_report["limitations"] = [
                *list(proxy_report.get("limitations") or []),
                f"TRIBE v2 backend was unavailable, so proxy scoring was used: {exc}",
            ]

    if write_report:
        return _write_report(proxy_report, Path(str(output_dir)) if output_dir else None)
    return proxy_report
