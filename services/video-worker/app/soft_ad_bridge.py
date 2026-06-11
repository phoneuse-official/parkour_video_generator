from __future__ import annotations

import json
import re
import subprocess
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any

from .ad_copy import build_soft_ad_seed
from .config import JOBS_DIR, PAGE_CAPTURES_DIR, PAGE_CLIPS_DIR, PROJECTX_ROOT, ROOT_DIR, SCRIPTS_DIR
from .page_capture import PageCaptureError, capture_page_screenshot, render_page_clip
from .soft_ad_learning import load_approved_soft_ad_patterns


PROJECTX_REFERENCE_BRIDGE = SCRIPTS_DIR / "projectx_reference_bridge.py"
PROJECTX_RENDER_BRIDGE = SCRIPTS_DIR / "projectx_render_bridge.py"
PROJECTX_UPLOADS_DIR = PROJECTX_ROOT / "runtime" / "uploads"


def _soft_ad_ad_brief_for_row(row, *, topic: str = "") -> dict[str, Any]:
    brief = {
        "productName": str(row["product_name"] or ""),
        "productSummary": str(row["product_summary"] or ""),
        "productUrl": str(row["product_url"] or ""),
        "targetAudience": str(row["target_audience"] or ""),
        "ctaText": str(row["cta_text"] or ""),
        "sourceTopic": topic or str(row["title"] or ""),
    }
    brief["referencePatterns"] = load_approved_soft_ad_patterns(brief)
    return brief


def _soft_ad_background_index_for_row(row) -> int:
    try:
        variant_index = int(row["variant_index"] if "variant_index" in row.keys() and row["variant_index"] is not None else 0)
    except Exception:
        variant_index = 0
    if variant_index <= 0:
        return 0
    # ProjectX currently ships three Minecraft background tracks. Keep the
    # parent on 0, then rotate variants through 1, 2, 0 so batch outputs do not
    # all reuse the same background.
    return variant_index % 3


def _normalize_soft_ad_tts_line(text: str) -> str:
    value = str(text or "").strip()
    if not value:
        return value
    value = value.replace("…", ", ").replace("...", ", ")
    value = re.sub(r"\s+", " ", value)
    value = re.sub(r"\s+([,.;:?!])", r"\1", value)
    value = re.sub(r",\s*,+", ", ", value)
    value = re.sub(r"\s*-\s*", " ", value)
    value = re.sub(r"\bcomment\s+VC\s*,\s*i\b", "comment VC, I", value, flags=re.IGNORECASE)
    return value.strip()


def _default_audio_mode_for_scene(scene: dict[str, Any]) -> str:
    if list(scene.get("sourceSegments") or []):
        return "original"
    return "cloned_tts"


def _scene_is_manual(scene: dict[str, Any]) -> bool:
    if not isinstance(scene, dict):
        return False
    if bool(scene.get("manualEdit")) or bool(scene.get("editorLocked")):
        return True
    if str(scene.get("draftSource") or "").strip().lower() in {"editor", "manual"}:
        return True
    return str(scene.get("purpose") or "").strip().lower() == "manual insert"


def _trim_line_to_words(text: str, max_words: int) -> str:
    words = [word for word in str(text or "").split() if word]
    if len(words) <= max_words:
        return " ".join(words)
    trimmed = " ".join(words[:max_words]).rstrip(",;:- ")
    if trimmed and trimmed[-1] not in ".!?":
        trimmed += "."
    return trimmed


def _meaningful_sentences(text: str) -> list[str]:
    sentences = [part.strip() for part in re.split(r"(?<=[.!?])\s+", str(text or "").strip()) if part.strip()]
    filtered = [sentence for sentence in sentences if len(sentence.split()) > 2]
    return filtered or sentences


def _compact_soft_ad_cta(line: str) -> str:
    text = _normalize_soft_ad_tts_line(line)
    lower = text.lower()
    if "comment vc" in lower:
        return "Comment VC and I will DM you the link."
    return _trim_line_to_words(text, 20)


def _soft_ad_role_profile(speaker: str) -> dict[str, float]:
    normalized = str(speaker or "").strip().lower()
    if normalized == "stewie":
        return {
            "tts_speed": 1.04,
            "words_per_sec": 3.0,
            "bridge_cap": 3.8,
            "default_cap": 5.0,
            "cta_cap": 4.4,
        }
    return {
        "tts_speed": 0.98,
        "words_per_sec": 2.7,
        "bridge_cap": 4.1,
        "default_cap": 5.4,
        "cta_cap": 4.7,
    }


def _alternate_speaker(speaker: str) -> str:
    normalized = str(speaker or "").strip().lower()
    return "Peter" if normalized == "stewie" else "Stewie"


def _tighten_bridge_line(line: str) -> str:
    text = _normalize_soft_ad_tts_line(line)
    sentences = _meaningful_sentences(text)
    if sentences:
        text = sentences[0]
    return _trim_line_to_words(text, 16)


def _tighten_detail_line(line: str) -> str:
    text = _normalize_soft_ad_tts_line(line)
    sentences = _meaningful_sentences(text)
    if sentences:
        text = " ".join(sentences[:2])
    return _trim_line_to_words(text, 22)


def _assign_soft_ad_speakers(
    reference_scenes: list[tuple[int, dict[str, Any]]],
    ad_scenes: list[tuple[int, dict[str, Any]]],
) -> list[str]:
    if not ad_scenes:
        return []
    explicit_speakers: list[str] = []
    for _, scene in ad_scenes:
        speaker = str(scene.get("speaker") or "").strip()
        explicit_speakers.append(speaker)
    if all(explicit_speakers):
        return explicit_speakers
    last_reference_speaker = ""
    if reference_scenes:
        last_reference_speaker = str(reference_scenes[-1][1].get("speaker") or "").strip()
    first_speaker = explicit_speakers[0] or last_reference_speaker or "Peter"
    assigned: list[str] = []
    previous = first_speaker
    for index, speaker in enumerate(explicit_speakers):
        if speaker:
            current = speaker
        elif index == 0:
            current = first_speaker
        else:
            current = _alternate_speaker(previous)
        assigned.append(current)
        previous = current
    return assigned


def _best_soft_ad_detail_scene(ad_scenes: list[tuple[int, dict[str, Any]]]) -> tuple[int, dict[str, Any]] | None:
    if not ad_scenes:
        return None
    keywords = ("videocoding", "video", "workflow", "prompt", "generate", "client", "loom")
    scored: list[tuple[int, int, int, tuple[int, dict[str, Any]]]] = []
    for item in ad_scenes:
        idx, scene = item
        line = str(scene.get("line") or "").lower()
        purpose = str(scene.get("purpose") or "").lower()
        score = 0
        if "mention" in purpose:
            score += 4
        if "detail" in purpose:
            score += 3
        score += sum(2 for keyword in keywords if keyword in line)
        score += min(6, len(line.split()) // 6)
        scored.append((score, -idx, len(line.split()), item))
    scored.sort(reverse=True)
    return scored[0][3] if scored else None


def _compress_soft_ad_tail(
    plan: dict[str, Any],
    scene_media: list[dict[str, Any]],
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    next_plan = dict(plan or {})
    all_scenes = [dict(scene) for scene in list(next_plan.get("scenes") or []) if isinstance(scene, dict)]
    if not all_scenes:
        next_plan["scenes"] = []
        return next_plan, []

    reference_scenes: list[tuple[int, dict[str, Any]]] = []
    ad_scenes: list[tuple[int, dict[str, Any]]] = []
    for index, scene in enumerate(all_scenes):
        if list(scene.get("sourceSegments") or []):
            reference_scenes.append((index, scene))
        else:
            ad_scenes.append((index, scene))

    if any(bool(scene.get("softAdInsertion")) for _, scene in ad_scenes):
        compressed_scenes: list[dict[str, Any]] = []
        scene_index_map: dict[int, int] = {}
        assigned_speakers = _assign_soft_ad_speakers(reference_scenes, ad_scenes)
        ad_position = 0
        for old_index, scene in enumerate(all_scenes):
            new_scene = dict(scene)
            if not list(new_scene.get("sourceSegments") or []):
                line = _normalize_soft_ad_tts_line(str(new_scene.get("line") or ""))
                manual_scene = _scene_is_manual(new_scene)
                new_scene["line"] = line
                new_scene["audioMode"] = str(new_scene.get("audioMode") or _default_audio_mode_for_scene(new_scene))
                if not str(new_scene.get("speaker") or "").strip() and ad_position < len(assigned_speakers):
                    new_scene["speaker"] = assigned_speakers[ad_position]
                speaker = str(new_scene.get("speaker") or "").strip().lower()
                profile = _soft_ad_role_profile(speaker)
                new_scene["ttsSpeed"] = float(new_scene.get("ttsSpeed") or profile["tts_speed"])
                words = max(1, len(line.split()))
                try:
                    existing_duration = float(new_scene.get("duration") or 0.0)
                except Exception:
                    existing_duration = 0.0
                target_duration = round(max(2.6, words / profile["words_per_sec"] + 0.72), 2)
                if existing_duration > 0 or manual_scene:
                    target_duration = round(max(2.6, existing_duration), 2)
                new_scene["duration"] = target_duration
                new_scene.pop("start", None)
                new_scene.pop("end", None)
                new_scene["sourceSegments"] = []
                ad_position += 1
            scene_index_map[old_index] = len(compressed_scenes)
            compressed_scenes.append(new_scene)

        remapped_scene_media: list[dict[str, Any]] = []
        for item in list(scene_media or []):
            try:
                old_index = int(item.get("sceneIndex"))
            except Exception:
                continue
            if old_index not in scene_index_map:
                continue
            next_item = dict(item)
            next_item["sceneIndex"] = scene_index_map[old_index]
            remapped_scene_media.append(next_item)

        next_plan["scenes"] = compressed_scenes
        return next_plan, remapped_scene_media

    compressed_scenes: list[dict[str, Any]] = []
    scene_index_map: dict[int, int] = {}

    last_reference_end = 0.0
    for old_index, scene in reference_scenes:
        new_scene = dict(scene)
        new_index = len(compressed_scenes)
        compressed_scenes.append(new_scene)
        scene_index_map[old_index] = new_index
        try:
            last_reference_end = max(last_reference_end, float(new_scene.get("end") or 0.0))
        except Exception:
            pass

    assigned_speakers = _assign_soft_ad_speakers(reference_scenes, ad_scenes)
    for position, (old_index, scene) in enumerate(ad_scenes):
        new_scene = dict(scene)
        line = _normalize_soft_ad_tts_line(str(new_scene.get("line") or ""))
        manual_scene = _scene_is_manual(new_scene)
        new_scene["line"] = line
        new_scene["audioMode"] = str(new_scene.get("audioMode") or _default_audio_mode_for_scene(new_scene))
        if position < len(assigned_speakers):
            new_scene["speaker"] = assigned_speakers[position]
        speaker = str(new_scene.get("speaker") or "").strip().lower()
        profile = _soft_ad_role_profile(speaker)
        new_scene["ttsSpeed"] = float(new_scene.get("ttsSpeed") or profile["tts_speed"])
        words = max(1, len(line.split()))
        existing_duration = 0.0
        try:
            existing_duration = float(new_scene.get("duration") or 0.0)
        except Exception:
            existing_duration = 0.0
        target_duration = round(max(2.6, words / profile["words_per_sec"] + 0.72), 2)
        if existing_duration > 0:
            target_duration = round(max(2.6, existing_duration), 2)
        if manual_scene:
            if existing_duration > 0:
                target_duration = round(max(2.6, existing_duration), 2)
        new_scene["duration"] = target_duration
        new_scene.pop("start", None)
        new_scene.pop("end", None)
        new_scene["sourceSegments"] = []
        compressed_scenes.append(new_scene)
        scene_index_map[old_index] = len(compressed_scenes) - 1

    remapped_scene_media: list[dict[str, Any]] = []
    for item in list(scene_media or []):
        try:
            old_index = int(item.get("sceneIndex"))
        except Exception:
            continue
        if old_index not in scene_index_map:
            continue
        next_item = dict(item)
        next_item["sceneIndex"] = scene_index_map[old_index]
        remapped_scene_media.append(next_item)

    next_plan["scenes"] = compressed_scenes
    return next_plan, remapped_scene_media


def _optimize_soft_ad_tts_plan(
    plan: dict[str, Any],
    scene_media: list[dict[str, Any]],
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    next_plan, next_scene_media = _compress_soft_ad_tail(dict(plan or {}), list(scene_media or []))
    scenes = []
    for scene in list(next_plan.get("scenes") or []):
        if not isinstance(scene, dict):
            scenes.append(scene)
            continue
        next_scene = dict(scene)
        next_scene["audioMode"] = str(next_scene.get("audioMode") or _default_audio_mode_for_scene(next_scene))
        if not list(next_scene.get("sourceSegments") or []):
            next_scene["line"] = _normalize_soft_ad_tts_line(str(next_scene.get("line") or ""))
            speaker = str(next_scene.get("speaker") or "").strip().lower()
            if _scene_is_manual(next_scene) and next_scene.get("ttsSpeed") is not None:
                next_scene["ttsSpeed"] = float(next_scene.get("ttsSpeed") or _soft_ad_role_profile(speaker)["tts_speed"])
            else:
                next_scene["ttsSpeed"] = _soft_ad_role_profile(speaker)["tts_speed"]
        scenes.append(next_scene)
    next_plan["scenes"] = scenes
    return next_plan, next_scene_media


def _default_scene_media_from_assets(assets: list[dict[str, Any]]) -> list[dict[str, Any]]:
    chosen: dict[int, dict[str, Any]] = {}
    for asset in assets or []:
        try:
            scene_index = int(asset.get("suggestedSceneIndex"))
        except Exception:
            continue
        if scene_index in chosen:
            continue
        asset_id = str(asset.get("id") or "").strip()
        if not asset_id:
            continue
        placement = str(asset.get("directorPlacement") or "center-card").strip() or "center-card"
        chosen[scene_index] = {
            "sceneIndex": scene_index,
            "assetId": asset_id,
            "placement": placement,
        }
    return [chosen[index] for index in sorted(chosen)]


def _ensure_soft_ad_asset_paths(assets: list[dict[str, Any]]) -> list[dict[str, Any]]:
    normalized_assets: list[dict[str, Any]] = []
    for asset in list(assets or []):
        if not isinstance(asset, dict):
            continue
        next_asset = dict(asset)
        direct_path = str(next_asset.get("path") or "").strip()
        if direct_path and Path(direct_path).exists():
            normalized_assets.append(next_asset)
            continue
        filename = str(next_asset.get("filename") or "").strip()
        url = str(next_asset.get("url") or "").strip()
        candidate_paths: list[Path] = []
        if direct_path:
            candidate_paths.append(Path(direct_path))
        if filename:
            candidate_paths.extend(
                [
                    PAGE_CAPTURES_DIR / filename,
                    PAGE_CLIPS_DIR / filename,
                    PROJECTX_ROOT / "runtime" / "page_captures" / filename,
                    PROJECTX_ROOT / "runtime" / "page_clips" / filename,
                    PROJECTX_ROOT / "runtime" / "generated_visuals" / filename,
                    PROJECTX_ROOT / "runtime" / "generated_assets" / filename,
                    PROJECTX_ROOT / "runtime" / "uploads" / filename,
                    PROJECTX_UPLOADS_DIR / filename,
                ]
            )
        if url.startswith("/api/page/captures/"):
            candidate_paths.append(PAGE_CAPTURES_DIR / Path(url).name)
            candidate_paths.append(PROJECTX_ROOT / "runtime" / "page_captures" / Path(url).name)
        if url.startswith("/api/page/clips/"):
            candidate_paths.append(PAGE_CLIPS_DIR / Path(url).name)
            candidate_paths.append(PROJECTX_ROOT / "runtime" / "page_clips" / Path(url).name)
        if "/api/uploads/" in url:
            candidate_paths.append(PROJECTX_UPLOADS_DIR / Path(url).name)
            candidate_paths.append(PROJECTX_ROOT / "runtime" / "uploads" / Path(url).name)
        if "/api/generated-assets/" in url:
            candidate_paths.append(PROJECTX_ROOT / "runtime" / "generated_visuals" / Path(url).name)
            candidate_paths.append(PROJECTX_ROOT / "runtime" / "generated_assets" / Path(url).name)
        if "/api/reference/clips/" in url:
            candidate_paths.append(PROJECTX_ROOT / "runtime" / "reference_clips" / Path(url).name)
        for candidate in candidate_paths:
            if candidate.exists():
                next_asset["path"] = str(candidate)
                media_type = str(next_asset.get("mediaType") or "").strip()
                if not media_type:
                    next_asset["mediaType"] = "video/mp4" if candidate.suffix.lower() == ".mp4" else "image/png"
                break
        normalized_assets.append(next_asset)
    return normalized_assets


def _row_value(row, key: str) -> str:
    try:
        return str(row[key] or "").strip()
    except Exception:
        return ""


def _variant_parent_row(row):
    parent_id = _row_value(row, "parent_job_id")
    if not parent_id:
        return None
    try:
        from .db import get_job_row

        return get_job_row(parent_id)
    except Exception:
        return None


def _job_dir_for_row(row) -> Path | None:
    job_id = _row_value(row, "id")
    work_dir = _row_value(row, "work_dir")
    if work_dir:
        return Path(work_dir)
    if job_id:
        return JOBS_DIR / job_id
    return None


def _reference_video_candidates_for_row(row, filename: str = "", *, include_final: bool = False) -> list[Path]:
    rows = [item for item in [row, _variant_parent_row(row)] if item is not None]
    candidates: list[Path] = []
    for item in rows:
        keys = ["original_path"]
        if include_final:
            keys.append("final_path")
        for key in keys:
            value = _row_value(item, key)
            if value:
                candidates.append(Path(value))
        job_dir = _job_dir_for_row(item)
        if not job_dir or not filename:
            continue
        candidates.extend(
            [
                job_dir / filename,
                job_dir / "source_download" / filename,
                job_dir / "proven_runtime" / filename,
                job_dir / "proven_runtime" / _row_value(item, "id") / filename,
            ]
        )
        if job_dir.exists():
            try:
                candidates.extend(job_dir.rglob(filename))
            except Exception:
                pass
    if filename:
        candidates.extend(
            [
                PROJECTX_ROOT / "runtime" / "reference_clips" / filename,
                ROOT_DIR / ".runtime" / "reference_clips" / filename,
            ]
        )
    return candidates


def _fallback_reference_video_for_row(row, filename: str = "", *, include_final: bool = False) -> Path | None:
    for candidate in _reference_video_candidates_for_row(row, filename, include_final=include_final):
        if candidate.exists() and candidate.suffix.lower() in {".mp4", ".mov", ".webm", ".m4v"}:
            return candidate
    return None


def _best_reference_video_for_asset(*, row, asset: dict[str, Any]) -> Path | None:
    filename = str(asset.get("filename") or "").strip()
    direct_path = str(asset.get("path") or "").strip()
    if direct_path:
        candidate = Path(direct_path)
        if candidate.exists() and candidate.suffix.lower() in {".mp4", ".mov", ".webm", ".m4v"}:
            return candidate
    for candidate in _reference_video_candidates_for_row(row, filename, include_final=False):
        if candidate.exists() and candidate.suffix.lower() in {".mp4", ".mov", ".webm", ".m4v"}:
            return candidate
    return _fallback_reference_video_for_row(row, filename, include_final=False)


def _recover_reference_precise_asset_paths(*, row, assets: list[dict[str, Any]]) -> list[dict[str, Any]]:
    recovered: list[dict[str, Any]] = []
    for asset in list(assets or []):
        next_asset = dict(asset)
        if str(next_asset.get("directorStrategy") or "") != "reference-precise-full-video":
            recovered.append(next_asset)
            continue
        fallback = _best_reference_video_for_asset(row=row, asset=next_asset)
        if fallback is None:
            recovered.append(next_asset)
            continue
        current_path = Path(str(next_asset.get("path") or "")) if str(next_asset.get("path") or "").strip() else None
        if current_path is not None and current_path.exists():
            recovered.append(next_asset)
            continue
        next_asset["path"] = str(fallback)
        next_asset["filename"] = str(next_asset.get("filename") or fallback.name)
        next_asset["mediaType"] = str(next_asset.get("mediaType") or "video/mp4")
        next_asset["url"] = str(next_asset.get("url") or f"/api/reference/clips/{fallback.name}")
        next_asset["recoveredReferencePath"] = True
        recovered.append(next_asset)
    return recovered


def _asset_has_render_source(asset: dict[str, Any]) -> bool:
    if not str(asset.get("id") or "").strip():
        return False
    if str(asset.get("path") or "").strip():
        return True
    if str(asset.get("filename") or "").strip():
        return True
    url = str(asset.get("url") or asset.get("previewImageUrl") or "").strip()
    if not url:
        return False
    return not url.endswith(("/api/reference/clips/", "/api/generated-assets/", "/api/page/captures/", "/api/page/clips/"))


def _filter_scene_media_to_resolved_assets(scene_media: list[dict[str, Any]], assets: list[dict[str, Any]]) -> list[dict[str, Any]]:
    valid_asset_ids = {str(asset.get("id") or "").strip() for asset in assets if _asset_has_render_source(asset)}
    filtered: list[dict[str, Any]] = []
    for item in list(scene_media or []):
        if not isinstance(item, dict):
            continue
        asset_id = str(item.get("assetId") or "").strip()
        if asset_id and asset_id in valid_asset_ids:
            filtered.append(dict(item))
    return filtered


def _raise_for_missing_manual_scene_media(scene_media: list[dict[str, Any]], assets: list[dict[str, Any]]) -> None:
    valid_asset_ids = {str(asset.get("id") or "").strip() for asset in assets if _asset_has_render_source(asset)}
    missing: list[str] = []
    for item in list(scene_media or []):
        if not isinstance(item, dict):
            continue
        asset_id = str(item.get("assetId") or "").strip()
        if not asset_id or asset_id in valid_asset_ids:
            continue
        scene_number = int(item.get("sceneIndex") or 0) + 1
        missing.append(f"Scene {scene_number} selected asset {asset_id} is missing from editor assets")
    if missing:
        raise RuntimeError("Soft Ad render blocked: " + " | ".join(missing[:5]))


def _prefer_precise_reference_video_assets(
    *,
    plan: dict[str, Any],
    assets: list[dict[str, Any]],
    scene_media: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    reference = dict(plan.get("reference") or {})
    source = dict(reference.get("source") or {})
    precise = dict(source.get("preciseExtraction") or {})
    selected_video = Path(str(precise.get("selectedVideoPath") or ""))
    if not selected_video.exists():
        return assets, scene_media

    next_assets = list(assets or [])
    by_index = {
        int(item.get("sceneIndex")): dict(item)
        for item in list(scene_media or [])
        if str(item.get("sceneIndex", "")).isdigit()
    }
    for index, scene in enumerate(list(plan.get("scenes") or [])):
        if not isinstance(scene, dict) or not list(scene.get("sourceSegments") or []):
            continue
        asset_id = f"reference_precise_v5_{index:02d}"
        next_assets.append(
            {
                "id": asset_id,
                "filename": selected_video.name,
                "path": str(selected_video),
                "mediaType": "video/mp4",
                "url": f"/api/reference/clips/{selected_video.name}",
                "previewImageUrl": f"/api/reference/clips/{selected_video.name}",
                "suggestedSceneIndex": index,
                "directorPlacement": "feature-full",
                "motionTreatment": "screen-flow",
                "directorStrategy": "reference-precise-full-video",
                "directorReason": "Using the selected v5 repaired extraction as the reference layer for this scene.",
                "directorJudge": "selected-v5-reference-layer",
                "greenScreen": True,
                "useSourceWindow": True,
                "sourceStart": scene.get("start"),
                "sourceEnd": scene.get("end"),
            }
        )
        by_index[index] = {
            "sceneIndex": index,
            "assetId": asset_id,
            "placement": "feature-full",
        }
    return next_assets, [by_index[index] for index in sorted(by_index)]


def _product_focused_scene_media(
    *,
    plan: dict[str, Any],
    scene_media: list[dict[str, Any]],
    assets: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    ad_scene_indexes = [
        index
        for index, scene in enumerate(list(plan.get("scenes") or []))
        if isinstance(scene, dict) and not list(scene.get("sourceSegments") or [])
    ]
    if not ad_scene_indexes:
        return list(scene_media or [])

    preferred_assets = [
        asset for asset in list(assets or [])
        if str(asset.get("type") or "").strip() in {"page-clip", "page-capture"}
        or str(asset.get("id") or "").startswith(("product_clip_", "product_capture_"))
    ]
    if not preferred_assets:
        return list(scene_media or [])

    by_index = {int(item.get("sceneIndex")): dict(item) for item in list(scene_media or []) if str(item.get("sceneIndex", "")).isdigit()}
    for offset, scene_index in enumerate(ad_scene_indexes):
        if scene_index in by_index and str(by_index[scene_index].get("assetId") or "").strip():
            continue
        asset = preferred_assets[min(offset, len(preferred_assets) - 1)]
        by_index[scene_index] = {
            "sceneIndex": scene_index,
            "assetId": str(asset.get("id") or ""),
            "placement": "center-card",
        }
    return [by_index[index] for index in sorted(by_index)]


def _append_log(editor_state: dict[str, Any], entry: dict[str, Any]) -> None:
    logs = list(editor_state.get("sourceLog") or [])
    logs.append(entry)
    editor_state["sourceLog"] = logs[-200:]


def _is_replaceable_soft_ad_fallback_asset(asset: dict[str, Any] | None) -> bool:
    if not isinstance(asset, dict):
        return False
    strategy = str(asset.get("directorStrategy") or "").strip().lower()
    asset_id = str(asset.get("id") or "").strip().lower()
    url = str(asset.get("url") or asset.get("previewImageUrl") or "").strip().lower()
    filename = str(asset.get("filename") or "").strip().lower()
    return (
        strategy in {"soft-ad-product-visual", "reference-fallback", "generated_motion_card", "generated_ai_image"}
        or asset_id.startswith("generated_")
        or "/api/generated-assets/" in url
        or filename.startswith("generated_")
    )


def _auto_source_soft_ad_tail(
    *,
    editor_state: dict[str, Any],
    row,
) -> dict[str, Any]:
    plan = dict(editor_state.get("plan") or {})
    scenes = [dict(scene) for scene in list(plan.get("scenes") or []) if isinstance(scene, dict)]
    ad_indexes = [index for index, scene in enumerate(scenes) if not list(scene.get("sourceSegments") or [])]
    if not ad_indexes:
        _append_log(editor_state, {
            "step": "soft_ad_tail_auto_source",
            "status": "skipped",
            "reason": "No ad tail scenes were present.",
        })
        return editor_state

    existing_media = {
        int(item.get("sceneIndex")): dict(item)
        for item in list(editor_state.get("sceneMedia") or [])
        if str(item.get("sceneIndex", "")).isdigit() and str(item.get("assetId") or "").strip()
    }
    asset_by_id = {
        str(asset.get("id") or "").strip(): dict(asset)
        for asset in list(editor_state.get("assets") or [])
        if isinstance(asset, dict) and str(asset.get("id") or "").strip()
    }
    unsourced_indexes = [
        index
        for index in ad_indexes
        if (
            index not in existing_media
            or (
                not bool(existing_media.get(index, {}).get("lockedByUser"))
                and not bool(existing_media.get(index, {}).get("manual"))
                and _is_replaceable_soft_ad_fallback_asset(asset_by_id.get(str(existing_media.get(index, {}).get("assetId") or "")))
            )
        )
    ]
    if not unsourced_indexes:
        _append_log(editor_state, {
            "step": "soft_ad_tail_auto_source",
            "status": "skipped",
            "reason": "All ad tail scenes already had selected assets.",
            "sceneIndexes": ad_indexes,
        })
        return editor_state

    tail_plan = {
        **plan,
        "scenes": [
            {
                **scenes[index],
                "originalSceneIndex": index,
                "sceneIndex": index,
            }
            for index in unsourced_indexes
        ],
    }
    topic = " ".join(
        str(scenes[index].get("line") or "").strip()
        for index in range(max(0, ad_indexes[0] - 3), min(len(scenes), ad_indexes[0] + 2))
        if str(scenes[index].get("line") or "").strip()
    )
    ad_brief = _soft_ad_ad_brief_for_row(row, topic=topic)
    request_payload = {
        "topic": topic,
        "plan": tail_plan,
        "provider": "gpt_search",
        "autoImportCount": min(20, max(4, len(unsourced_indexes) * 2)),
        "searchMode": "mixed",
        "sceneEngineMode": "max",
        "inputMode": "reference",
        "styleId": str(row["video_style_id"] or "educational"),
        "durationId": "60",
        "backgroundIndex": 0,
        "characterId": "peter",
        "referenceAudioMode": "paced",
        "soundEffectsEnabled": True,
        "assets": list(editor_state.get("assets") or []),
        "projectMode": "ad",
        "adBrief": ad_brief,
    }
    log_entry: dict[str, Any] = {
        "step": "soft_ad_tail_auto_source",
        "status": "started",
        "model": "visual-director-v1",
        "provider": "gpt_search",
        "sceneIndexes": unsourced_indexes,
        "request": request_payload,
    }
    try:
        body = json.dumps(request_payload, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            "http://127.0.0.1:8790/api/assets/auto-source",
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(request) as response:
            result = json.loads(response.read().decode("utf-8") or "{}")
        imported_assets = [dict(asset) for asset in list(result.get("importedAssets") or []) if isinstance(asset, dict)]
        decisions = [dict(item) for item in list(result.get("sceneDecisions") or []) if isinstance(item, dict)]
        assets = list(editor_state.get("assets") or [])
        seen_assets = {str(asset.get("id") or "") for asset in assets}
        for asset in imported_assets:
            asset_id = str(asset.get("id") or "").strip()
            if asset_id and asset_id not in seen_assets:
                assets.append(asset)
                seen_assets.add(asset_id)

        scene_media_by_index = {
            int(item.get("sceneIndex")): dict(item)
            for item in list(editor_state.get("sceneMedia") or [])
            if str(item.get("sceneIndex", "")).isdigit()
        }
        for decision in decisions:
            local_index = int(decision.get("sceneIndex") or 0)
            if local_index < 0 or local_index >= len(unsourced_indexes):
                continue
            original_index = unsourced_indexes[local_index]
            asset_id = str(decision.get("assetId") or decision.get("selectedAssetId") or decision.get("selectedAssetID") or "").strip()
            if not asset_id or str(decision.get("status") or "") != "approved":
                continue
            scene_media_by_index[original_index] = {
                "sceneIndex": original_index,
                "assetId": asset_id,
                "placement": decision.get("placement") or "top-card",
                "lockedByUser": False,
            }
            scenes[original_index] = {
                **scenes[original_index],
                "status": "sourced",
                "toolQueries": decision.get("toolQueries") or dict(decision.get("directive") or {}).get("toolQueries") or dict(decision.get("directive") or {}).get("tool_queries") or scenes[original_index].get("toolQueries") or {},
                "visualDirector": {
                    "status": decision.get("status"),
                    "strategy": dict(decision.get("directive") or {}).get("strategy"),
                    "query": dict(decision.get("directive") or {}).get("query"),
                    "reason": decision.get("reason") or decision.get("judge"),
                    "assetId": asset_id,
                },
            }

        plan["scenes"] = scenes
        editor_state["plan"] = plan
        editor_state["assets"] = assets
        editor_state["sceneMedia"] = [scene_media_by_index[index] for index in sorted(scene_media_by_index)]
        log_entry.update({
            "status": "completed",
            "response": result,
            "approvedCount": sum(1 for item in decisions if item.get("status") == "approved"),
            "importedAssetCount": len(imported_assets),
        })
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace") if exc.fp else str(exc)
        log_entry.update({"status": "failed", "error": detail})
    except Exception as exc:
        log_entry.update({"status": "failed", "error": str(exc)})

    _append_log(editor_state, log_entry)
    return editor_state


def _build_soft_ad_render_payload(*, row, editor_state: dict[str, Any]) -> dict[str, Any]:
    plan, scene_media = _optimize_soft_ad_tts_plan(
        dict(editor_state.get("plan") or {}),
        list(editor_state.get("sceneMedia") or []),
    )
    bridge = editor_state.get("bridge")
    if isinstance(bridge, dict):
        plan["bridge"] = bridge
    try:
        variant_index = int(row["variant_index"] if "variant_index" in row.keys() and row["variant_index"] else 0)
    except Exception:
        variant_index = 0
    if variant_index > 0:
        plan["variantIndex"] = variant_index
        if "parent_job_id" in row.keys() and row["parent_job_id"]:
            plan["variantOf"] = str(row["parent_job_id"])
    reference = dict(plan.get("reference") or {})
    source = dict(reference.get("source") or {})
    source["sourceUrl"] = str(row["original_path"] or source.get("sourceUrl") or "")
    reference["source"] = source
    plan["reference"] = reference
    plan["compactReferenceTimeline"] = True
    assets = _ensure_soft_ad_asset_paths(list(editor_state.get("assets") or []))
    assets = _recover_reference_precise_asset_paths(row=row, assets=assets)
    assets = [asset for asset in assets if _asset_has_render_source(asset)]
    _raise_for_missing_manual_scene_media(scene_media, assets)
    scene_media = _filter_scene_media_to_resolved_assets(scene_media, assets)
    assets, scene_media = _prefer_precise_reference_video_assets(plan=plan, assets=assets, scene_media=scene_media)
    scene_media = _product_focused_scene_media(plan=plan, scene_media=scene_media, assets=assets)
    scene_media = _filter_scene_media_to_resolved_assets(scene_media, assets)
    return {
        "plan": plan,
        "backgroundIndex": _soft_ad_background_index_for_row(row),
        "assets": assets,
        "adBrief": _soft_ad_ad_brief_for_row(row),
        "sceneMedia": scene_media,
        "ttsSettings": {
            **dict(editor_state.get("ttsSettings") or {"speedMultiplier": 1.0}),
            "softAdMode": True,
        },
        "referenceAudioMode": "original",
        "subtitleTemplateId": str(row["subtitle_template_id"] or "signal-yellow"),
        "subtitlePosition": str(row["subtitle_position"] or "center"),
    }


def _resolved_asset_path(asset: dict[str, Any]) -> Path | None:
    path = str(asset.get("path") or "").strip()
    candidates: list[Path] = []
    if path:
        candidate = Path(path)
        if candidate.exists():
            return candidate
        candidates.append(candidate)
    filename = str(asset.get("filename") or "").strip()
    url = str(asset.get("url") or asset.get("previewImageUrl") or "").strip()
    if filename:
        candidates.extend([
            PAGE_CAPTURES_DIR / filename,
            PAGE_CLIPS_DIR / filename,
            PROJECTX_UPLOADS_DIR / filename,
            PROJECTX_ROOT / "runtime" / "generated_visuals" / filename,
            PROJECTX_ROOT / "runtime" / "generated_assets" / filename,
            PROJECTX_ROOT / "runtime" / "reference_clips" / filename,
            ROOT_DIR / ".runtime" / "reference_clips" / filename,
        ])
    if "/api/page/captures/" in url:
        candidates.append(PAGE_CAPTURES_DIR / Path(url).name)
    if "/api/page/clips/" in url:
        candidates.append(PAGE_CLIPS_DIR / Path(url).name)
    if "/api/uploads/" in url:
        candidates.append(PROJECTX_UPLOADS_DIR / Path(url).name)
    if "/api/generated-assets/" in url:
        candidates.append(PROJECTX_ROOT / "runtime" / "generated_visuals" / Path(url).name)
    if "/api/reference/clips/" in url:
        candidates.append(PROJECTX_ROOT / "runtime" / "reference_clips" / Path(url).name)
    return next((candidate for candidate in candidates if candidate.exists()), None)


def validate_soft_ad_render_payload(payload: dict[str, Any]) -> dict[str, Any]:
    plan = dict(payload.get("plan") or {})
    scenes = [dict(scene) for scene in list(plan.get("scenes") or []) if isinstance(scene, dict)]
    assets = [dict(asset) for asset in list(payload.get("assets") or []) if isinstance(asset, dict)]
    scene_media = [dict(item) for item in list(payload.get("sceneMedia") or []) if isinstance(item, dict)]
    asset_by_id = {str(asset.get("id") or ""): asset for asset in assets if str(asset.get("id") or "").strip()}
    media_by_scene = {
        int(item.get("sceneIndex")): item
        for item in scene_media
        if str(item.get("sceneIndex", "")).isdigit()
    }
    errors: list[str] = []
    warnings: list[str] = []
    if not scenes:
        errors.append("No scenes in render plan.")
    if not assets:
        errors.append("No render assets available.")

    for index, scene in enumerate(scenes):
        media = media_by_scene.get(index)
        is_reference = bool(list(scene.get("sourceSegments") or []))
        if not media:
            if is_reference:
                errors.append(f"Scene {index + 1} is an original reference scene but has no source media.")
            else:
                errors.append(f"Scene {index + 1} is an ad scene but has no broll asset.")
            continue
        asset_id = str(media.get("assetId") or "").strip()
        asset = asset_by_id.get(asset_id)
        if not asset:
            errors.append(f"Scene {index + 1} points to missing asset {asset_id or '<empty>'}.")
            continue
        resolved = _resolved_asset_path(asset)
        if not resolved:
            errors.append(f"Scene {index + 1} asset {asset_id} does not resolve to a local file.")
        strategy = str(asset.get("directorStrategy") or "")
        if strategy == "reference-precise-full-video":
            if asset.get("sourceStart") in (None, "") or asset.get("sourceEnd") in (None, ""):
                errors.append(f"Scene {index + 1} reference asset is missing sourceStart/sourceEnd.")
            if str(media.get("placement") or asset.get("directorPlacement") or "") != "feature-full":
                warnings.append(f"Scene {index + 1} reference asset is not placed feature-full.")
        if not is_reference and strategy == "reference-precise-full-video":
            errors.append(f"Scene {index + 1} is an ad scene but is using original reference video as broll.")

    qa = {
        "ok": not errors,
        "errors": errors,
        "warnings": warnings,
        "sceneCount": len(scenes),
        "assetCount": len(assets),
        "sceneMediaCount": len(scene_media),
    }
    if errors:
        raise RuntimeError("Soft Ad pre-render QA failed: " + " | ".join(errors[:8]))
    return qa


def _run_json_command(command: list[str], *, cwd: Path | None = None) -> dict[str, Any]:
    completed = subprocess.run(
        command,
        capture_output=True,
        text=True,
        cwd=str(cwd) if cwd else None,
    )
    if completed.returncode != 0:
        detail = completed.stderr or completed.stdout or "bridge command failed"
        raise RuntimeError(detail.strip())
    return json.loads(completed.stdout or "{}")


def _merge_reference_meta(plan: dict[str, Any], *, original_path: str, extract_summary: dict[str, Any]) -> dict[str, Any]:
    next_plan = dict(plan or {})
    reference = dict(next_plan.get("reference") or {})
    source = dict(reference.get("source") or {})
    precise = dict(source.get("preciseExtraction") or {})
    precise.setdefault("selectedVideoPath", str(extract_summary.get("video") or ""))
    precise.setdefault("casePlanPath", str(extract_summary.get("plan") or ""))
    precise.setdefault("negativeProfilePath", str(extract_summary.get("negative_profile") or ""))
    precise.setdefault("reportPath", str(extract_summary.get("report") or ""))
    precise.setdefault("runDir", str(extract_summary.get("run_dir") or ""))
    source["sourceUrl"] = original_path
    source["preciseExtraction"] = precise
    reference["source"] = source
    next_plan["reference"] = reference
    return next_plan


def build_reference_soft_ad_editor_state(*, row, extract_summary: dict[str, Any]) -> dict[str, Any]:
    original_path = str(extract_summary.get("original") or row["original_path"] or "")
    if not original_path:
        raise RuntimeError("Missing original path for soft ad reference build.")
    ad_brief = _soft_ad_ad_brief_for_row(row)
    reference_patterns = list(ad_brief.get("referencePatterns") or [])
    try:
        payload = _run_json_command(
            [
                sys.executable,
                str(PROJECTX_REFERENCE_BRIDGE),
                "--source",
                original_path,
                "--product-name",
                str(row["product_name"] or ""),
                "--product-summary",
                str(row["product_summary"] or ""),
                "--product-url",
                str(row["product_url"] or ""),
                "--target-audience",
                str(row["target_audience"] or ""),
                "--cta-text",
                str(row["cta_text"] or ""),
                "--style-id",
                str(row["video_style_id"] or "educational"),
                "--precise-selected-video",
                str(extract_summary.get("video") or ""),
                "--precise-case-plan",
                str(extract_summary.get("plan") or ""),
                "--precise-negative-profile",
                str(extract_summary.get("negative_profile") or ""),
                "--precise-report",
                str(extract_summary.get("report") or ""),
                "--precise-run-dir",
                str(extract_summary.get("run_dir") or ""),
                "--reference-patterns-json",
                json.dumps(reference_patterns, ensure_ascii=False),
            ],
            cwd=ROOT_DIR,
        )
        plan = _merge_reference_meta(
            dict(payload.get("plan") or {}),
            original_path=original_path,
            extract_summary=extract_summary,
        )
        plan["scenes"] = [
            {
                **dict(scene),
                "audioMode": str(dict(scene).get("audioMode") or _default_audio_mode_for_scene(dict(scene))),
            }
            for scene in list(plan.get("scenes") or [])
            if isinstance(scene, dict)
        ]
        if reference_patterns:
            plan["softAdReferencePatterns"] = reference_patterns
        assets = list(payload.get("importedAssets") or [])
        product_url = str(row["product_url"] or "").strip()
        if product_url:
            try:
                capture_path = capture_page_screenshot(url=product_url, device="Desktop Chrome", wait_ms=1200)
                assets.append(
                    {
                        "id": f"product_capture_{capture_path.stem}",
                        "label": "Product website screenshot",
                        "url": f"/api/page/captures/{capture_path.name}",
                        "previewImageUrl": f"/api/page/captures/{capture_path.name}",
                        "path": str(capture_path),
                        "mediaType": "image/png",
                        "type": "page-capture",
                        "filename": capture_path.name,
                    }
                )
                try:
                    clip_path = render_page_clip(source_url=product_url)
                    assets.append(
                        {
                            "id": f"product_clip_{clip_path.stem}",
                            "label": "Product website clip",
                            "url": f"/api/page/clips/{clip_path.name}",
                            "previewImageUrl": f"/api/page/captures/{capture_path.name}",
                            "path": str(clip_path),
                            "mediaType": "video/mp4",
                            "type": "page-clip",
                            "filename": clip_path.name,
                        }
                    )
                except PageCaptureError:
                    pass
            except PageCaptureError:
                pass
        scene_media = _default_scene_media_from_assets(assets)
        editor_state = {
            "plan": plan,
            "bridge": dict(plan.get("bridge") or {}),
            "sceneMedia": scene_media,
            "assets": assets,
            "ttsSettings": {"speedMultiplier": 1.0},
            "referenceSource": payload.get("referenceSource") or {},
            "sourceLog": [
                {
                    "step": "soft_ad_script_generation",
                    "status": "completed",
                    "generationLog": dict(plan.get("bridge") or {}).get("generationLog"),
                }
            ],
        }
        return _auto_source_soft_ad_tail(editor_state=editor_state, row=row)
    except Exception:
        fallback = build_soft_ad_seed(
            product_name=str(row["product_name"] or ""),
            product_summary=str(row["product_summary"] or ""),
            product_url=str(row["product_url"] or ""),
            target_audience=str(row["target_audience"] or ""),
            cta_text=str(row["cta_text"] or ""),
            reference_title=str(row["title"] or ""),
            reference_patterns=reference_patterns,
        )
        fallback["plan"] = _merge_reference_meta(
            dict(fallback.get("plan") or {}),
            original_path=original_path,
            extract_summary=extract_summary,
        )
        fallback["plan"]["scenes"] = [
            {
                **dict(scene),
                "audioMode": str(dict(scene).get("audioMode") or _default_audio_mode_for_scene(dict(scene))),
            }
            for scene in list(fallback["plan"].get("scenes") or [])
            if isinstance(scene, dict)
        ]
        if reference_patterns:
            fallback["plan"]["softAdReferencePatterns"] = reference_patterns
        product_url = str(row["product_url"] or "").strip()
        if product_url:
            try:
                capture_path = capture_page_screenshot(url=product_url, device="Desktop Chrome", wait_ms=1200)
                fallback["assets"] = list(fallback.get("assets") or []) + [
                    {
                        "id": f"product_capture_{capture_path.stem}",
                        "label": "Product website screenshot",
                        "url": f"/api/page/captures/{capture_path.name}",
                        "previewImageUrl": f"/api/page/captures/{capture_path.name}",
                        "path": str(capture_path),
                        "mediaType": "image/png",
                        "type": "page-capture",
                        "filename": capture_path.name,
                    }
                ]
            except PageCaptureError:
                pass
        fallback["sceneMedia"] = _default_scene_media_from_assets(list(fallback.get("assets") or []))
        fallback["ttsSettings"] = {"speedMultiplier": 1.0}
        fallback["sourceLog"] = [
            {
                "step": "soft_ad_script_generation",
                "status": "fallback",
                "generationLog": dict(fallback.get("bridge") or {}).get("generationLog"),
            }
        ]
        return _auto_source_soft_ad_tail(editor_state=fallback, row=row)


def render_soft_ad_editor_state(*, row, editor_state: dict[str, Any], work_dir: Path) -> dict[str, Any]:
    payload = _build_soft_ad_render_payload(row=row, editor_state=editor_state)
    payload["preRenderQa"] = validate_soft_ad_render_payload(payload)
    request_path = work_dir / "soft_ad_render_request.json"
    request_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return _run_json_command(
        [
            sys.executable,
            str(PROJECTX_RENDER_BRIDGE),
            "--input-json",
            str(request_path),
        ],
        cwd=ROOT_DIR,
    )


def preflight_soft_ad_editor_state(*, row, editor_state: dict[str, Any]) -> dict[str, Any]:
    payload = _build_soft_ad_render_payload(row=row, editor_state=editor_state)
    qa = validate_soft_ad_render_payload(payload)
    return {
        **qa,
        "backgroundIndex": payload.get("backgroundIndex"),
        "sceneMedia": [
            {
                "sceneIndex": item.get("sceneIndex"),
                "assetId": item.get("assetId"),
                "placement": item.get("placement"),
                "lockedByUser": bool(item.get("lockedByUser")),
            }
            for item in list(payload.get("sceneMedia") or [])
            if isinstance(item, dict)
        ],
    }


def auto_source_soft_ad_editor_state(*, row, editor_state: dict[str, Any]) -> dict[str, Any]:
    return _auto_source_soft_ad_tail(editor_state=dict(editor_state or {}), row=row)


def render_soft_ad_scene_preview(
    *,
    row,
    editor_state: dict[str, Any],
    work_dir: Path,
    scene_index: int,
) -> dict[str, Any]:
    payload = _build_soft_ad_render_payload(row=row, editor_state=editor_state)
    scenes = [dict(scene) for scene in list((payload.get("plan") or {}).get("scenes") or []) if isinstance(scene, dict)]
    if scene_index < 0 or scene_index >= len(scenes):
        raise RuntimeError("Scene not found.")
    return _render_soft_ad_preview_subset(
        payload=payload,
        work_dir=work_dir,
        selected_indexes=[scene_index],
        preview_label=f"scene_{scene_index:02d}",
    )


def render_soft_ad_tail_preview(
    *,
    row,
    editor_state: dict[str, Any],
    work_dir: Path,
) -> dict[str, Any]:
    payload = _build_soft_ad_render_payload(row=row, editor_state=editor_state)
    scenes = [dict(scene) for scene in list((payload.get("plan") or {}).get("scenes") or []) if isinstance(scene, dict)]
    ad_indexes = [index for index, scene in enumerate(scenes) if not list(scene.get("sourceSegments") or [])]
    if not ad_indexes:
        raise RuntimeError("No ad scenes available for tail preview.")
    return _render_soft_ad_preview_subset(
        payload=payload,
        work_dir=work_dir,
        selected_indexes=ad_indexes,
        preview_label="ad_tail",
    )


def _render_soft_ad_preview_subset(
    *,
    payload: dict[str, Any],
    work_dir: Path,
    selected_indexes: list[int],
    preview_label: str,
) -> dict[str, Any]:
    scenes = [dict(scene) for scene in list((payload.get("plan") or {}).get("scenes") or []) if isinstance(scene, dict)]
    if not selected_indexes:
        raise RuntimeError("No scenes selected for preview.")
    ordered_indexes = [index for index in selected_indexes if 0 <= index < len(scenes)]
    if not ordered_indexes:
        raise RuntimeError("Preview scenes are out of range.")
    selected_scenes: list[dict[str, Any]] = []
    cursor = 0.0
    index_map: dict[int, int] = {}
    for new_index, old_index in enumerate(ordered_indexes):
        selected_scene = dict(scenes[old_index])
        duration = max(0.45, float(selected_scene.get("duration") or 1.0))
        selected_scene["start"] = round(cursor, 2)
        selected_scene["end"] = round(cursor + duration, 2)
        selected_scene["duration"] = round(duration, 2)
        selected_scenes.append(selected_scene)
        index_map[old_index] = new_index
        cursor += duration
    scene_media = [
        {**dict(item), "sceneIndex": index_map[int(item.get("sceneIndex", -1))]}
        for item in list(payload.get("sceneMedia") or [])
        if int(item.get("sceneIndex", -1)) in index_map
    ]
    preview_payload = {
        **payload,
        "plan": {
            **dict(payload.get("plan") or {}),
            "bridge": {"enabled": False, "text": "", "cta": ""},
            "scenes": selected_scenes,
        },
        "sceneMedia": scene_media,
    }
    preview_payload["subtitlePosition"] = "center"
    preview_dir = work_dir / "editor_video_previews"
    preview_dir.mkdir(parents=True, exist_ok=True)
    request_name = f"{preview_label}_{uuid.uuid4().hex[:8]}.json"
    request_path = preview_dir / request_name
    request_path.write_text(json.dumps(preview_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    result = _run_json_command(
        [
            sys.executable,
            str(PROJECTX_RENDER_BRIDGE),
            "--input-json",
            str(request_path),
        ],
        cwd=ROOT_DIR,
    )
    output_path = Path(str(result.get("outputPath") or ""))
    if not output_path.exists():
        raise RuntimeError("Scene preview render did not produce a video.")
    target_name = f"{preview_label}_{uuid.uuid4().hex[:6]}.mp4"
    target_path = preview_dir / target_name
    target_path.write_bytes(output_path.read_bytes())
    return {
        "sceneIndex": ordered_indexes[0],
        "previewPath": str(target_path),
        "renderId": result.get("renderId"),
        "duration": result.get("duration"),
        "sceneCount": len(selected_scenes),
    }
