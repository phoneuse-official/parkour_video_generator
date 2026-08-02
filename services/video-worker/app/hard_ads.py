from __future__ import annotations

import json
import hashlib
import re
import shutil
import subprocess
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import HARD_ADS_DIR, HARD_ADS_INDEX
from .variant_visual_profile import profile_hard_ad_mode


VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".webm"}
HARD_AD_HEALTH_AVAILABLE = "available"
HARD_AD_HEALTH_MISSING = "missing"
HARD_AD_HEALTH_UNAVAILABLE = "unavailable"
HARD_ADS_LOCK = threading.RLock()
HARD_AD_MAX_DURATION_SEC = 60.0
HARD_AD_MAX_DIMENSION = 4096
HARD_AD_MAX_PIXELS = 4096 * 2160
INTERVIEWCODER_HARD_AD_REMIX_VERSION = 1
INTERVIEWCODER_PRODUCT_ASSET_DIR = (
    Path(__file__).resolve().parents[3]
    / "apps"
    / "web"
    / "public"
    / "assets"
    / "brand-reference"
    / "interviewcoder"
)
INTERVIEWCODER_PRODUCT_ASSET_NAMES = (
    "live-coding-screen-share-01.png",
    "live-coding-screen-share-02.png",
    "homepage.png",
)
INTERVIEWCODER_PETER_ASSET = (
    Path(__file__).resolve().parents[3]
    / "vendor"
    / "Minecraft"
    / "character_assets"
    / "peter_interviewcoder_yellow_transparent.png"
)
INTERVIEWCODER_BRAND_STRIP_ASSET_NAME = "homepage-brand-strip.png"
HARD_AD_MASTER_REMIX_MANIFEST = "hard_ad_master_remix.json"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _safe_slug(value: str, fallback: str = "hard-ad") -> str:
    slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", str(value or "").strip()).strip("-._")
    return slug[:80] or fallback


def _ratio_to_float(value: Any) -> float:
    text = str(value or "").strip()
    if not text:
        return 0.0
    if "/" in text:
        left, right = text.split("/", 1)
        try:
            denominator = float(right)
            return 0.0 if denominator == 0.0 else float(left) / denominator
        except Exception:
            return 0.0
    try:
        return float(text)
    except Exception:
        return 0.0


def ensure_hard_ads() -> None:
    HARD_ADS_DIR.mkdir(parents=True, exist_ok=True)
    stale_before = time.time() - 6 * 3600
    for staged in HARD_ADS_DIR.glob(".direct-upload-*.part"):
        try:
            if staged.is_file() and staged.stat().st_mtime < stale_before:
                staged.unlink(missing_ok=True)
        except OSError:
            continue
    if not HARD_ADS_INDEX.exists():
        HARD_ADS_INDEX.write_text(json.dumps({"ads": []}, ensure_ascii=False, indent=2), encoding="utf-8")


def _read_index() -> list[dict[str, Any]]:
    with HARD_ADS_LOCK:
        ensure_hard_ads()
        try:
            payload = json.loads(HARD_ADS_INDEX.read_text(encoding="utf-8"))
        except Exception:
            payload = {"ads": []}
    ads = payload.get("ads") if isinstance(payload, dict) else []
    if not isinstance(ads, list):
        return []
    return [dict(item) for item in ads if isinstance(item, dict)]


def _write_index(ads: list[dict[str, Any]]) -> None:
    with HARD_ADS_LOCK:
        ensure_hard_ads()
        staged = HARD_ADS_INDEX.with_name(f".{HARD_ADS_INDEX.name}.{uuid.uuid4().hex}.tmp")
        staged.write_text(json.dumps({"ads": ads}, ensure_ascii=False, indent=2), encoding="utf-8")
        staged.replace(HARD_ADS_INDEX)


def probe_video(path: Path) -> dict[str, Any]:
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration,size",
                "-show_streams",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            text=True,
            check=True,
            timeout=15,
        )
        payload = json.loads(result.stdout or "{}")
    except Exception:
        try:
            size = path.stat().st_size if path.exists() else 0
        except OSError:
            size = 0
        return {
            "durationSec": 0.0,
            "width": 0,
            "height": 0,
            "size": size,
            "hasAudio": False,
        }
    streams = list(payload.get("streams") or [])
    video = next((item for item in streams if item.get("codec_type") == "video"), {})
    audio = next((item for item in streams if item.get("codec_type") == "audio"), {})
    has_audio = bool(audio)
    fmt = dict(payload.get("format") or {})
    try:
        duration = float(fmt.get("duration") or video.get("duration") or 0)
    except Exception:
        duration = 0.0
    try:
        size = int(fmt.get("size") or path.stat().st_size)
    except Exception:
        try:
            size = path.stat().st_size if path.exists() else 0
        except OSError:
            size = 0
    return {
        "durationSec": round(duration, 3),
        "width": int(video.get("width") or 0),
        "height": int(video.get("height") or 0),
        "videoCodec": str(video.get("codec_name") or ""),
        "pixelFormat": str(video.get("pix_fmt") or ""),
        "fps": round(_ratio_to_float(video.get("avg_frame_rate") or video.get("r_frame_rate")), 3),
        "audioCodec": str(audio.get("codec_name") or ""),
        "audioSampleRate": int(audio.get("sample_rate") or 0) if str(audio.get("sample_rate") or "").isdigit() else 0,
        "audioChannelLayout": str(audio.get("channel_layout") or ""),
        "size": size,
        "hasAudio": has_audio,
    }


def hard_ad_media_health(ad: dict[str, Any]) -> dict[str, Any]:
    """Inspect the current media file instead of trusting index metadata.

    The JSON index records operator intent, but files can be removed, truncated,
    or corrupted independently. Every API projection therefore checks that the
    selected path is a readable, non-empty regular file with a probeable video
    stream before it can remain enabled.
    """

    filename = Path(str(ad.get("filename") or "")).name
    if not filename or filename in {".", ".."}:
        return {"health": HARD_AD_HEALTH_MISSING, "healthReason": "filename_missing"}

    path = hard_ad_path(ad)
    try:
        if not path.exists():
            return {"health": HARD_AD_HEALTH_MISSING, "healthReason": "file_missing"}
        if not path.is_file():
            return {"health": HARD_AD_HEALTH_UNAVAILABLE, "healthReason": "not_a_file"}
        size = path.stat().st_size
        if size <= 0:
            return {"health": HARD_AD_HEALTH_UNAVAILABLE, "healthReason": "file_empty"}
        with path.open("rb") as handle:
            if not handle.read(1):
                return {"health": HARD_AD_HEALTH_UNAVAILABLE, "healthReason": "file_empty"}
    except OSError:
        return {"health": HARD_AD_HEALTH_UNAVAILABLE, "healthReason": "file_unreadable"}

    metadata = probe_video(path)
    if (
        float(metadata.get("durationSec") or 0.0) <= 0.0
        or int(metadata.get("width") or 0) <= 0
        or int(metadata.get("height") or 0) <= 0
    ):
        return {"health": HARD_AD_HEALTH_UNAVAILABLE, "healthReason": "invalid_video"}
    return {
        "health": HARD_AD_HEALTH_AVAILABLE,
        "healthReason": None,
        "metadata": metadata,
    }


def public_hard_ad(ad: dict[str, Any]) -> dict[str, Any]:
    item = dict(ad)
    ad_id = str(item.get("id") or "")
    if ad_id:
        item["videoUrl"] = f"/api/hard-ads/{ad_id}/video"
    configured_enabled = bool(item.get("configuredEnabled", item.get("enabled", True)))
    media_health = hard_ad_media_health(item)
    health = str(media_health.get("health") or HARD_AD_HEALTH_UNAVAILABLE)
    item["configuredEnabled"] = configured_enabled
    item["enabled"] = configured_enabled and health == HARD_AD_HEALTH_AVAILABLE
    item["health"] = health
    health_reason = media_health.get("healthReason")
    if health_reason:
        item["healthReason"] = str(health_reason)
    else:
        item.pop("healthReason", None)
    metadata = media_health.get("metadata")
    if isinstance(metadata, dict):
        item.update(metadata)
    return item


def list_hard_ads(*, enabled_only: bool = False) -> list[dict[str, Any]]:
    ads = [public_hard_ad(item) for item in _read_index()]
    if enabled_only:
        ads = [item for item in ads if bool(item.get("enabled", True))]
    return ads


def get_hard_ad(ad_id: str) -> dict[str, Any] | None:
    clean_id = str(ad_id or "").strip()
    if not clean_id:
        return None
    for ad in _read_index():
        if str(ad.get("id") or "") == clean_id:
            return public_hard_ad(ad)
    return None


def hard_ad_path(ad: dict[str, Any]) -> Path:
    filename = Path(str(ad.get("filename") or "")).name
    return HARD_ADS_DIR / filename


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _is_interviewcoder_ad(ad: dict[str, Any]) -> bool:
    identity = " ".join(
        str(ad.get(key) or "")
        for key in ("brand", "label", "variant", "originalName", "filename")
    ).casefold()
    return "interviewcoder" in re.sub(r"[^a-z0-9]+", "", identity)


def is_interviewcoder_hard_ad(ad: dict[str, Any]) -> bool:
    return _is_interviewcoder_ad(ad)


def hard_ad_master_remix_manifest_path(work_dir: Path) -> Path:
    return work_dir / HARD_AD_MASTER_REMIX_MANIFEST


def _interviewcoder_remix_assets() -> tuple[list[Path], Path, Path]:
    product_assets = [
        INTERVIEWCODER_PRODUCT_ASSET_DIR / name
        for name in INTERVIEWCODER_PRODUCT_ASSET_NAMES
    ]
    peter = INTERVIEWCODER_PETER_ASSET
    brand_strip = (
        INTERVIEWCODER_PRODUCT_ASSET_DIR / INTERVIEWCODER_BRAND_STRIP_ASSET_NAME
    )
    missing = [path for path in [*product_assets, peter, brand_strip] if not path.is_file()]
    if missing:
        raise RuntimeError(
            "InterviewCoder official hard-ad assets are missing: "
            + ", ".join(path.name for path in missing)
        )
    return product_assets, peter, brand_strip


def validate_interviewcoder_hard_ad_remix_manifest(
    manifest_path: Path,
    *,
    ad_id: str,
    job_id: str = "",
    appended_source_path: Path | None = None,
) -> dict[str, Any]:
    """Validate the durable proof that an InterviewCoder ad was re-authored.

    Pixel deltas are not proof of useful product visuals. The proof binds the
    remixed tail to three checked-in official UI images, the official Peter
    asset, the selected ad, and (once appended) the exact master source path.
    """

    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return {"ok": False, "reason": "InterviewCoder hard-ad remix proof is missing or unreadable."}
    if not isinstance(payload, dict):
        return {"ok": False, "reason": "InterviewCoder hard-ad remix proof is malformed."}
    try:
        version = int(payload.get("version") or 0)
    except (TypeError, ValueError):
        version = 0
    if version != INTERVIEWCODER_HARD_AD_REMIX_VERSION:
        return {"ok": False, "reason": "InterviewCoder hard-ad remix proof version is stale."}
    if str(payload.get("adId") or "") != str(ad_id or ""):
        return {"ok": False, "reason": "InterviewCoder hard-ad remix proof targets another ad."}
    if job_id and str(payload.get("jobId") or "") != str(job_id):
        return {"ok": False, "reason": "InterviewCoder hard-ad remix proof targets another job."}

    product_assets, peter, brand_strip = _interviewcoder_remix_assets()
    expected_assets = [*product_assets, peter, brand_strip]
    asset_rows = list(payload.get("assets") or [])
    recorded = {
        str(item.get("name") or ""): str(item.get("sha256") or "")
        for item in asset_rows
        if isinstance(item, dict)
    }
    for path in expected_assets:
        if recorded.get(path.name) != _sha256(path):
            return {"ok": False, "reason": f"Official hard-ad asset proof is stale: {path.name}."}

    output_path = Path(str(payload.get("remixedAdPath") or ""))
    try:
        if (
            not output_path.is_file()
            or output_path.stat().st_size <= 1024
            or str(payload.get("remixedAdSha256") or "") != _sha256(output_path)
        ):
            return {"ok": False, "reason": "InterviewCoder remixed hard-ad file does not match its proof."}
    except OSError:
        return {"ok": False, "reason": "InterviewCoder remixed hard-ad file is unavailable."}

    windows = [item for item in list(payload.get("productVisualWindows") or []) if isinstance(item, dict)]
    if len(windows) < len(product_assets):
        return {"ok": False, "reason": "InterviewCoder hard ad lacks the required official product visual windows."}
    if appended_source_path is not None:
        recorded_source = Path(str(payload.get("appendedSourcePath") or ""))
        try:
            if recorded_source.resolve() != appended_source_path.resolve():
                return {"ok": False, "reason": "Hard-ad remix proof is not bound to this master source."}
        except OSError:
            return {"ok": False, "reason": "Hard-ad remix master-source binding is invalid."}
    return {"ok": True, "reason": "", "manifest": payload}


def prepare_interviewcoder_hard_ad_remix(
    *,
    ad: dict[str, Any],
    work_dir: Path,
    job_id: str,
) -> Path:
    """Re-author the raw InterviewCoder ad around official product B-roll.

    The uploaded ad's audio/CTA remains authoritative, but its stacked raw
    panels are reduced to a heavily blurred dark motion bed. Three official UI
    screenshots, the official brand strip, and InterviewCoder Peter become the
    visible story. This is a real remix, not a tail append with a color filter.
    """

    source = hard_ad_path(ad)
    if not _is_interviewcoder_ad(ad):
        return source
    if not source.is_file():
        raise RuntimeError(f"InterviewCoder hard-ad source is missing: {source}")
    product_assets, peter, brand_strip = _interviewcoder_remix_assets()
    duration = float(probe_video(source).get("durationSec") or 0.0)
    if duration <= 0.0:
        raise RuntimeError("InterviewCoder hard-ad duration is invalid.")
    work_dir.mkdir(parents=True, exist_ok=True)
    output = work_dir / f"{job_id}_interviewcoder_hard_ad_master_remix.mp4"
    manifest_path = hard_ad_master_remix_manifest_path(work_dir)
    cached = validate_interviewcoder_hard_ad_remix_manifest(
        manifest_path,
        ad_id=str(ad.get("id") or ""),
        job_id=job_id,
    )
    if cached.get("ok") and output.is_file():
        return output

    third = duration / 3.0
    command = ["ffmpeg", "-y", "-i", str(source)]
    for asset in [*product_assets, peter, brand_strip]:
        command.extend(["-loop", "1", "-framerate", "30", "-i", str(asset)])
    filters = [
        "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,"
        "gblur=sigma=34,eq=brightness=-0.42:saturation=0.55,"
        "drawbox=x=0:y=0:w=iw:h=ih:color=0x03111F@0.55:t=fill,"
        "setsar=1,fps=30,format=yuv420p[bg]",
    ]
    for index in range(3):
        filters.append(
            f"[{index + 1}:v]scale=940:1100:force_original_aspect_ratio=decrease,"
            "pad=980:1140:(ow-iw)/2:(oh-ih)/2:color=0x071A2B,"
            f"setsar=1,fps=30,format=rgba[ui{index}]"
        )
    filters.extend(
        [
            "[4:v]scale=330:500:force_original_aspect_ratio=decrease,format=rgba[peter]",
            "[5:v]scale=580:140:force_original_aspect_ratio=decrease,format=rgba[brand]",
            f"[bg][ui0]overlay=50:285:enable='between(t,0,{third:.3f})'[stage0]",
            f"[stage0][ui1]overlay=50:285:enable='between(t,{third:.3f},{2 * third:.3f})'[stage1]",
            f"[stage1][ui2]overlay=50:285:enable='between(t,{2 * third:.3f},{duration + 0.05:.3f})'[stage2]",
            "[stage2][brand]overlay=(W-w)/2:88[stage3]",
            "[stage3][peter]overlay=W-w-36:H-h-24,format=yuv420p[v]",
        ]
    )
    command.extend(
        [
            "-filter_complex",
            ";".join(filters),
            "-map",
            "[v]",
        ]
    )
    if probe_video(source).get("hasAudio"):
        command.extend(["-map", "0:a:0", "-c:a", "aac", "-b:a", "160k"])
    command.extend(
        [
            "-t",
            f"{duration:.3f}",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "19",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(output),
        ]
    )
    result = subprocess.run(command, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if result.returncode != 0 or not output.is_file() or output.stat().st_size <= 1024:
        detail = (result.stderr or result.stdout or "").strip()
        raise RuntimeError(f"InterviewCoder hard-ad remix failed: {detail[-1200:]}")
    output_meta = probe_video(output)
    if (
        abs(float(output_meta.get("durationSec") or 0.0) - duration) > max(0.5, duration * 0.03)
        or not output_meta.get("hasAudio")
    ):
        raise RuntimeError("InterviewCoder hard-ad remix failed duration/audio validation.")

    manifest = {
        "version": INTERVIEWCODER_HARD_AD_REMIX_VERSION,
        "jobId": job_id,
        "adId": str(ad.get("id") or ""),
        "sourceAdPath": str(source.resolve()),
        "sourceAdSha256": _sha256(source),
        "remixedAdPath": str(output.resolve()),
        "remixedAdSha256": _sha256(output),
        "durationSec": round(duration, 3),
        "assets": [
            {"name": path.name, "path": str(path.resolve()), "sha256": _sha256(path)}
            for path in [*product_assets, peter, brand_strip]
        ],
        "productVisualWindows": [
            {
                "startSec": round(index * third, 3),
                "endSec": round(duration if index == 2 else (index + 1) * third, 3),
                "asset": product_assets[index].name,
            }
            for index in range(3)
        ],
        "peterAsset": peter.name,
        "visualStrategy": "official_ui_sequence_over_blurred_source_audio_bed",
    }
    staged = manifest_path.with_suffix(".tmp")
    staged.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    staged.replace(manifest_path)
    return output


def bind_hard_ad_remix_to_appended_source(
    *,
    work_dir: Path,
    appended_source: Path,
    main_duration_sec: float,
) -> None:
    manifest_path = hard_ad_master_remix_manifest_path(work_dir)
    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return
    if not isinstance(payload, dict):
        return
    if not payload.get("preparedSourcePath"):
        payload["preparedSourcePath"] = str(appended_source.resolve())
    payload.update(
        {
            "appendedSourcePath": str(appended_source.resolve()),
            "hardAdStartSec": round(float(main_duration_sec), 3),
        }
    )
    staged = manifest_path.with_suffix(".tmp")
    staged.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    staged.replace(manifest_path)


def hard_ad_source_path(job_id: str, work_dir: Path) -> Path:
    return work_dir / f"{job_id}_source_with_hard_ad.mp4"


def path_looks_like_hard_ad_source(path: Path | str | None) -> bool:
    if path is None:
        return False
    name = Path(str(path)).name.lower()
    return "_source_with_hard_ad" in name


def _row_value(row: Any, snake_key: str, camel_key: str = "") -> str:
    try:
        if snake_key in row.keys() and row[snake_key]:
            return str(row[snake_key]).strip()
    except Exception:
        pass
    if isinstance(row, dict):
        return str(row.get(snake_key) or (row.get(camel_key) if camel_key else "") or "").strip()
    return ""


def row_hard_ad_id(row: Any) -> str:
    try:
        if "hard_ad_id" in row.keys() and row["hard_ad_id"]:
            return str(row["hard_ad_id"]).strip()
    except Exception:
        pass
    if isinstance(row, dict):
        return str(row.get("hard_ad_id") or row.get("hardAdId") or "").strip()
    return ""


def row_project_mode(row: Any) -> str:
    try:
        if "project_mode" in row.keys() and row["project_mode"]:
            return str(row["project_mode"]).strip().lower()
    except Exception:
        pass
    if isinstance(row, dict):
        return str(row.get("project_mode") or row.get("projectMode") or "growth").strip().lower()
    return "growth"


def should_preappend_hard_ad_to_source(row: Any) -> bool:
    return row_project_mode(row) == "growth" and bool(row_hard_ad_id(row))


def row_has_preappended_hard_ad_source(
    row: Any,
    *,
    job_id: str | None = None,
    work_dir: Path | str | None = None,
) -> bool:
    """Trust only the exact worker-generated legacy path, never a filename substring."""
    original_value = _row_value(row, "original_path", "originalPath")
    resolved_job_id = str(job_id or _row_value(row, "id") or "").strip()
    work_value = str(work_dir or _row_value(row, "work_dir", "workDir") or "").strip()
    if not original_value or not resolved_job_id or not work_value:
        return False
    try:
        return Path(original_value).resolve() == hard_ad_source_path(
            resolved_job_id, Path(work_value)
        ).resolve()
    except OSError:
        return False


def create_hard_ad_from_upload(
    *,
    source_path: Path,
    original_name: str,
    label: str,
    brand: str,
    variant: str,
    enabled: bool = True,
    move_source: bool = False,
) -> dict[str, Any]:
    with HARD_ADS_LOCK:
        ensure_hard_ads()
        suffix = Path(original_name or source_path.name).suffix.lower() or ".mp4"
        if suffix not in VIDEO_EXTENSIONS:
            raise ValueError("Upload an MP4, MOV, M4V, or WEBM hard ad video.")
        ad_id = f"ad_{uuid.uuid4().hex[:8]}"
        safe_name = _safe_slug(label or Path(original_name).stem or ad_id, ad_id)
        filename = f"{ad_id}_{safe_name}{suffix}"
        target = HARD_ADS_DIR / filename
        if move_source:
            source_path.replace(target)
        else:
            shutil.copy2(source_path, target)
        meta = probe_video(target)
        if not meta.get("durationSec") or not meta.get("width") or not meta.get("height"):
            try:
                target.unlink(missing_ok=True)
            except Exception:
                pass
            raise ValueError("Upload a valid hard ad video.")
        duration_sec = float(meta.get("durationSec") or 0.0)
        width = int(meta.get("width") or 0)
        height = int(meta.get("height") or 0)
        if duration_sec > HARD_AD_MAX_DURATION_SEC:
            target.unlink(missing_ok=True)
            raise ValueError("Hard ad videos must be 60 seconds or shorter.")
        if (
            width > HARD_AD_MAX_DIMENSION
            or height > HARD_AD_MAX_DIMENSION
            or width * height > HARD_AD_MAX_PIXELS
        ):
            target.unlink(missing_ok=True)
            raise ValueError("Hard ad videos must not exceed 4K resolution.")
        now = _now_iso()
        item = {
            "id": ad_id,
            "label": str(label or Path(original_name).stem or "Hard Ad").strip(),
            "brand": str(brand or "").strip(),
            "variant": str(variant or "").strip(),
            "filename": filename,
            "originalName": original_name,
            "enabled": bool(enabled),
            "createdAt": now,
            "updatedAt": now,
            **meta,
        }
        ads = [existing for existing in _read_index() if str(existing.get("id") or "") != ad_id]
        ads.insert(0, item)
        _write_index(ads)
        return public_hard_ad(item)


def update_hard_ad(ad_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
    with HARD_ADS_LOCK:
        ads = _read_index()
        next_ads: list[dict[str, Any]] = []
        updated: dict[str, Any] | None = None
        for item in ads:
            if str(item.get("id") or "") != str(ad_id or ""):
                next_ads.append(item)
                continue
            next_item = dict(item)
            for key in ["label", "brand", "variant"]:
                if key in patch:
                    next_item[key] = str(patch.get(key) or "").strip()
            if "enabled" in patch:
                next_item["enabled"] = bool(patch.get("enabled"))
            next_item["updatedAt"] = _now_iso()
            updated = next_item
            next_ads.append(next_item)
        if updated is None:
            return None
        _write_index(next_ads)
        return public_hard_ad(updated)


def delete_hard_ad(ad_id: str) -> bool:
    with HARD_ADS_LOCK:
        ads = _read_index()
        kept: list[dict[str, Any]] = []
        removed: dict[str, Any] | None = None
        for item in ads:
            if str(item.get("id") or "") == str(ad_id or ""):
                removed = item
                continue
            kept.append(item)
        if removed is None:
            return False
        try:
            hard_ad_path(removed).unlink(missing_ok=True)
        except Exception:
            pass
        _write_index(kept)
        return True


def _append_audio_input(command: list[str], duration: float) -> int:
    command.extend([
        "-f",
        "lavfi",
        "-t",
        f"{max(0.1, duration):.3f}",
        "-i",
        "anullsrc=channel_layout=stereo:sample_rate=44100",
    ])
    return (len([item for item in command if item == "-i"]) - 1)


TRANSFORMED_HARD_AD_MODES = frozenset({"inset_blur", "color_pop", "inset_dark"})


def _hard_ad_video_filter(
    mode: str,
    *,
    input_label: str = "1:v",
    output_label: str = "v1",
) -> str:
    normalized = str(mode or "original")
    source = f"[{input_label}]"
    output = f"[{output_label}]"
    if normalized == "inset_blur":
        return (
            f"{source}split=2[adbgsrc][adfgsrc];"
            "[adbgsrc]scale=1080:1920:force_original_aspect_ratio=increase,"
            "crop=1080:1920,gblur=sigma=18,eq=brightness=-0.08,"
            "setsar=1,fps=30,format=yuv420p[adbg];"
            "[adfgsrc]scale=972:1728:force_original_aspect_ratio=decrease,"
            "setsar=1,fps=30,format=yuv420p[adfg];"
            f"[adbg][adfg]overlay=(W-w)/2:(H-h)/2,format=yuv420p{output}"
        )
    if normalized == "color_pop":
        return (
            f"{source}scale=1026:1824:force_original_aspect_ratio=decrease,"
            "pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x081A2B,"
            "eq=contrast=1.06:saturation=1.08:brightness=0.01,"
            f"setsar=1,fps=30,format=yuv420p{output}"
        )
    if normalized == "inset_dark":
        return (
            f"{source}scale=972:1728:force_original_aspect_ratio=decrease,"
            "pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x111111,"
            f"setsar=1,fps=30,format=yuv420p{output}"
        )
    return (
        f"{source}scale=1080:1920:force_original_aspect_ratio=decrease,"
        f"pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p{output}"
    )


def build_hard_ad_filter_complex(main_audio: str, ad_audio: str, mode: str) -> str:
    return (
        "[0:v]scale=1080:1920:force_original_aspect_ratio=decrease,"
        "pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v0];"
        f"{_hard_ad_video_filter(mode)};"
        f"[{main_audio}]aformat=sample_rates=44100:channel_layouts=stereo,aresample=44100[a0];"
        f"[{ad_audio}]aformat=sample_rates=44100:channel_layouts=stereo,aresample=44100[a1];"
        "[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]"
    )


def build_preappended_hard_ad_visual_filter(hard_ad_start_sec: float, mode: str) -> str:
    """Transform an already-appended ad tail without adding new overlays.

    Batch variants reuse the master's pre-appended source, so the normal hard-ad
    append filter never runs for them. Split the completed composite at the
    trusted boundary, transform only the first-party ad tail, and join the video
    back together. ``original`` is deliberately rejected: every variant must
    visibly remix the hard ad while preserving its baked-in Peter, Stewie and CTA.
    """

    try:
        boundary = float(hard_ad_start_sec)
    except (TypeError, ValueError) as exc:
        raise ValueError("Batch variant hard-ad boundary is invalid.") from exc
    if not (boundary > 0.0):
        raise ValueError("Batch variant hard-ad boundary must be positive.")
    normalized = str(mode or "original")
    if normalized not in TRANSFORMED_HARD_AD_MODES:
        raise ValueError("Batch variants require a transformed hard-ad mode.")
    marker = f"{boundary:.3f}"
    return (
        f"[0:v]trim=start=0:end={marker},setpts=PTS-STARTPTS,"
        "scale=1080:1920:force_original_aspect_ratio=decrease,"
        "pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v0];"
        f"[0:v]trim=start={marker},setpts=PTS-STARTPTS[hardad];"
        f"{_hard_ad_video_filter(normalized, input_label='hardad', output_label='v1')};"
        "[v0][v1]concat=n=2:v=1:a=0[v]"
    )


def _concat_file_line(path: Path) -> str:
    escaped = str(path.resolve()).replace("'", "'\\''")
    return f"file '{escaped}'"


def _hard_ad_stream_copy_compatible(main_meta: dict[str, Any], ad_meta: dict[str, Any]) -> bool:
    if not main_meta.get("hasAudio") or not ad_meta.get("hasAudio"):
        return False
    if int(main_meta.get("width") or 0) != int(ad_meta.get("width") or 0):
        return False
    if int(main_meta.get("height") or 0) != int(ad_meta.get("height") or 0):
        return False
    if str(main_meta.get("videoCodec") or "") != str(ad_meta.get("videoCodec") or ""):
        return False
    if str(main_meta.get("pixelFormat") or "") != str(ad_meta.get("pixelFormat") or ""):
        return False
    if str(main_meta.get("audioCodec") or "") != str(ad_meta.get("audioCodec") or ""):
        return False
    if int(main_meta.get("audioSampleRate") or 0) != int(ad_meta.get("audioSampleRate") or 0):
        return False
    # concat -c copy with mismatched channel layouts (mono ad after a stereo
    # main, or vice versa) yields broken/silent audio after the splice point
    # in many players — force the re-encode path instead.
    if str(main_meta.get("audioChannelLayout") or "") != str(ad_meta.get("audioChannelLayout") or ""):
        return False
    main_fps = float(main_meta.get("fps") or 0.0)
    ad_fps = float(ad_meta.get("fps") or 0.0)
    return main_fps > 0.0 and ad_fps > 0.0 and abs(main_fps - ad_fps) < 0.02


def _append_hard_ad_stream_copy(main_video: Path, ad_path: Path, output_path: Path) -> Path:
    concat_path = output_path.with_suffix(".concat.txt")
    concat_path.write_text(
        "\n".join([_concat_file_line(main_video), _concat_file_line(ad_path)]) + "\n",
        encoding="utf-8",
    )
    try:
        result = subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_path),
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                str(output_path),
            ],
            capture_output=True,
            text=True,
            stdin=subprocess.DEVNULL,
        )
    finally:
        try:
            concat_path.unlink(missing_ok=True)
        except Exception:
            pass
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        raise RuntimeError(f"Hard ad stream-copy append failed: {detail[-1200:]}")
    return output_path


def append_hard_ad_to_video(
    *,
    main_video: Path,
    ad: dict[str, Any],
    output_path: Path,
    variant_profile: dict[str, Any] | None = None,
    ad_video_path: Path | None = None,
) -> Path:
    ad_path = ad_video_path or hard_ad_path(ad)
    if not main_video.exists():
        raise RuntimeError("Main video is missing.")
    if not ad_path.exists():
        raise RuntimeError(f"Hard ad video is missing: {ad_path}")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    staged_output = output_path.with_name(
        f".{output_path.stem}.{uuid.uuid4().hex}.part{output_path.suffix or '.mp4'}"
    )
    main_meta = probe_video(main_video)
    ad_meta = probe_video(ad_path)
    hard_ad_mode = profile_hard_ad_mode(variant_profile)
    try:
        stream_copy_done = False
        if hard_ad_mode == "original" and _hard_ad_stream_copy_compatible(main_meta, ad_meta):
            try:
                _append_hard_ad_stream_copy(main_video, ad_path, staged_output)
                stream_copy_done = True
            except Exception:
                staged_output.unlink(missing_ok=True)

        if not stream_copy_done:
            command = ["ffmpeg", "-y", "-i", str(main_video), "-i", str(ad_path)]

            main_audio = "0:a" if main_meta.get("hasAudio") else None
            ad_audio = "1:a" if ad_meta.get("hasAudio") else None
            if main_audio is None:
                main_audio = f"{_append_audio_input(command, float(main_meta.get('durationSec') or 0.0))}:a"
            if ad_audio is None:
                ad_audio = f"{_append_audio_input(command, float(ad_meta.get('durationSec') or 0.0))}:a"

            filter_complex = build_hard_ad_filter_complex(main_audio, ad_audio, hard_ad_mode)
            command.extend(
                [
                    "-filter_complex",
                    filter_complex,
                    "-map",
                    "[v]",
                    "-map",
                    "[a]",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "20",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "160k",
                    "-movflags",
                    "+faststart",
                    str(staged_output),
                ]
            )
            result = subprocess.run(command, capture_output=True, text=True, stdin=subprocess.DEVNULL)
            if result.returncode != 0:
                detail = (result.stderr or result.stdout or "").strip()
                raise RuntimeError(f"Hard ad append failed: {detail[-1200:]}")

        if not staged_output.exists() or staged_output.stat().st_size <= 1024:
            raise RuntimeError("Hard ad append did not produce a complete video.")
        output_meta = probe_video(staged_output)
        expected_duration = float(main_meta.get("durationSec") or 0.0) + float(
            ad_meta.get("durationSec") or 0.0
        )
        actual_duration = float(output_meta.get("durationSec") or 0.0)
        duration_tolerance = max(1.0, expected_duration * 0.03)
        if (
            expected_duration <= 0.0
            or actual_duration <= 0.0
            or abs(actual_duration - expected_duration) > duration_tolerance
            or int(output_meta.get("width") or 0) <= 0
            or int(output_meta.get("height") or 0) <= 0
            or not bool(output_meta.get("hasAudio"))
        ):
            raise RuntimeError(
                "Hard ad append validation failed: output duration/audio/video does not match the main plus ad inputs."
            )
        staged_output.replace(output_path)
        return output_path
    finally:
        staged_output.unlink(missing_ok=True)
