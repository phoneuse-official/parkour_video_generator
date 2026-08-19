"""Materialize a precise extraction plan as standalone image/video B-roll.

The first implementation called this file an asset ledger but only wrote
preview PNGs; the final compositor still sampled rectangles from the source
video on every frame. That produced the same visual language as the old
green-screen pipeline: fragments of the source appeared to float over the
Minecraft plate.  Version 2 creates real, hashed media assets and a bound
timeline manifest.  The compositor consumes those files directly and never
needs a green/keyed intermediate for the authored B-roll body. Version 4
materializes disconnected source regions as independent timeline assets so
their empty bounding-box gap can never become a large neutral card. Version 5
binds the package to the source bytes admitted by the extraction plan.
"""

from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
from typing import Any

import cv2
import numpy as np


BROLL_ASSET_LEDGER_VERSION = 5
BROLL_ASSET_LEDGER_NAME = "broll_asset_ledger.json"
NEUTRAL_CARD_BGR = (20, 24, 31)


def _finite(value: object, default: float = 0.0) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return parsed if math.isfinite(parsed) else default


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _stable_file_identity(path: Path, *, label: str) -> dict[str, Any]:
    """Hash one immutable view of a file or fail closed on concurrent writes.

    A path comparison is not a media binding: the file at that path can be
    replaced after source admission or while the standalone assets are being
    materialized. Stat both sides of the streaming hash and include inode and
    change time so an atomic same-path replacement is detected even when byte
    length and mtime happen to match.
    """

    try:
        before = path.stat()
        digest = _sha256(path)
        after = path.stat()
    except OSError as exc:
        raise RuntimeError(f"{label} is missing or unreadable: {path}") from exc
    before_identity = (
        before.st_dev,
        before.st_ino,
        before.st_size,
        before.st_mtime_ns,
        before.st_ctime_ns,
    )
    after_identity = (
        after.st_dev,
        after.st_ino,
        after.st_size,
        after.st_mtime_ns,
        after.st_ctime_ns,
    )
    if before_identity != after_identity or after.st_size <= 0:
        raise RuntimeError(f"{label} changed while its content identity was being read.")
    return {
        "sha256": digest,
        "bytes": int(after.st_size),
        "stat": after_identity,
    }


def stable_broll_source_identity(source: Path) -> dict[str, Any]:
    """Return the exact source identity used by admission and ledger build."""

    identity = _stable_file_identity(source, label="B-roll source")
    return {
        "sourceSha256": identity["sha256"],
        "sourceBytes": identity["bytes"],
    }


def _plan_source_identity(plan: dict[str, Any]) -> dict[str, Any]:
    evidence = plan.get("source_admissibility") if isinstance(plan, dict) else None
    if not isinstance(evidence, dict):
        raise RuntimeError("B-roll plan is missing source-admission identity evidence.")
    source_sha = str(evidence.get("sourceSha256") or "").strip().lower()
    try:
        source_bytes = int(evidence.get("sourceBytes") or -1)
    except (TypeError, ValueError) as exc:
        raise RuntimeError("B-roll plan has malformed source-admission identity evidence.") from exc
    if (
        len(source_sha) != 64
        or any(character not in "0123456789abcdef" for character in source_sha)
        or source_bytes <= 0
    ):
        raise RuntimeError("B-roll plan has malformed source-admission identity evidence.")
    return {"sourceSha256": source_sha, "sourceBytes": source_bytes}


def _same_source_identity(left: dict[str, Any], right: dict[str, Any]) -> bool:
    try:
        return bool(
            str(left.get("sourceSha256") or "").strip().lower()
            == str(right.get("sourceSha256") or "").strip().lower()
            and int(left.get("sourceBytes") or -1)
            == int(right.get("sourceBytes") or -2)
        )
    except (TypeError, ValueError):
        return False


def _keeps(row: dict[str, Any]) -> bool:
    return "keep" in str(row.get("action") or "").strip().casefold()


def _regions(row: dict[str, Any]) -> list[dict[str, Any]]:
    values = [item for item in list(row.get("regions_norm") or []) if isinstance(item, dict)]
    if values:
        return values
    bbox = row.get("bbox_norm")
    return [bbox] if isinstance(bbox, dict) else []


def _bbox(
    regions: list[dict[str, Any]],
    frame_width: int | None = None,
    frame_height: int | None = None,
) -> dict[str, float] | None:
    boxes: list[tuple[float, float, float, float]] = []
    for region in regions:
        if all(key in region for key in ("x", "y", "w", "h")):
            x = max(0.0, min(1.0, _finite(region.get("x"))))
            y = max(0.0, min(1.0, _finite(region.get("y"))))
            right = max(x, min(1.0, x + _finite(region.get("w"))))
            bottom = max(y, min(1.0, y + _finite(region.get("h"))))
        elif all(key in region for key in ("cx", "cy", "r")):
            cx, cy, radius = _finite(region.get("cx")), _finite(region.get("cy")), _finite(region.get("r"))
            if frame_width and frame_height:
                radius_px = radius * min(frame_width, frame_height)
                radius_x = radius_px / frame_width
                radius_y = radius_px / frame_height
            else:
                radius_x = radius_y = radius
            x, y = max(0.0, cx - radius_x), max(0.0, cy - radius_y)
            right, bottom = min(1.0, cx + radius_x), min(1.0, cy + radius_y)
        else:
            continue
        if right - x > 1e-4 and bottom - y > 1e-4:
            boxes.append((x, y, right, bottom))
    if not boxes:
        return None
    left = min(item[0] for item in boxes)
    top = min(item[1] for item in boxes)
    right = max(item[2] for item in boxes)
    bottom = max(item[3] for item in boxes)
    return {
        "x": round(left, 6),
        "y": round(top, 6),
        "w": round(right - left, 6),
        "h": round(bottom - top, 6),
    }


def _iou(left: dict[str, float] | None, right: dict[str, float] | None) -> float:
    if left is None or right is None:
        return 0.0
    lx1, ly1 = left["x"] + left["w"], left["y"] + left["h"]
    rx1, ry1 = right["x"] + right["w"], right["y"] + right["h"]
    ix0, iy0 = max(left["x"], right["x"]), max(left["y"], right["y"])
    ix1, iy1 = min(lx1, rx1), min(ly1, ry1)
    intersection = max(0.0, ix1 - ix0) * max(0.0, iy1 - iy0)
    union = left["w"] * left["h"] + right["w"] * right["h"] - intersection
    return intersection / union if union > 1e-9 else 0.0


def _timeline_units(
    plan: dict[str, Any],
    protected_start_sec: float | None,
    frame_width: int,
    frame_height: int,
) -> list[dict[str, Any]]:
    protected = _finite(protected_start_sec, -1.0)
    limit = protected if protected > 0.0 else float("inf")
    units: list[dict[str, Any]] = []
    frames = [item for item in list(plan.get("frames") or []) if isinstance(item, dict)]
    if frames:
        ordered = sorted(frames, key=lambda item: _finite(item.get("time_sec")))
        duration = _finite(plan.get("duration_sec"), limit if math.isfinite(limit) else 0.0)
        for index, row in enumerate(ordered):
            start = _finite(row.get("time_sec"))
            end = (
                _finite(ordered[index + 1].get("time_sec"), start)
                if index + 1 < len(ordered)
                else (duration if duration > start else start + 1.0)
            )
            end = min(end, limit)
            regions = _regions(row)
            if _keeps(row) and regions and end - start > 1e-4 and start < limit:
                for region in regions:
                    units.append(
                        {
                            "start": start,
                            "end": end,
                            "regions": [region],
                            "bbox": _bbox([region], frame_width, frame_height),
                        }
                    )
        return sorted(units, key=lambda item: (item["start"], item["end"]))
    for row in [item for item in list(plan.get("segments") or []) if isinstance(item, dict)]:
        start = _finite(row.get("start"))
        end = min(_finite(row.get("end"), start), limit)
        regions = _regions(row)
        if _keeps(row) and regions and end - start > 1e-4 and start < limit:
            for region in regions:
                units.append(
                    {
                        "start": start,
                        "end": end,
                        "regions": [region],
                        "bbox": _bbox([region], frame_width, frame_height),
                    }
                )
    return sorted(units, key=lambda item: (item["start"], item["end"]))


def _group_items(units: list[dict[str, Any]]) -> list[dict[str, Any]]:
    groups: list[dict[str, Any]] = []
    current_interval: tuple[float, float] | None = None
    used_groups: set[int] = set()
    for unit in units:
        interval = (float(unit["start"]), float(unit["end"]))
        if interval != current_interval:
            current_interval = interval
            used_groups.clear()
        candidates: list[tuple[float, int]] = []
        for index, group in enumerate(groups):
            if index in used_groups:
                continue
            gap = float(unit["start"]) - float(group["end"])
            overlap = _iou(group.get("lastBbox"), unit.get("bbox"))
            # A temporal omission is part of the selected plan, even when it
            # is only a few frames wide.  Bridging a 0.1s full-green gap made
            # the materialized asset play frames the plan had deliberately
            # removed and inflated ledger coverage relative to the publish
            # contract.  Only absorb floating-point jitter at a truly shared
            # boundary; never bridge an authored timeline gap.
            if -1e-3 <= gap <= 1e-3 and overlap >= 0.35:
                candidates.append((overlap, index))
        if not candidates:
            groups.append(
                {
                    "start": unit["start"],
                    "end": unit["end"],
                    "regionCount": 1,
                    "firstBbox": unit.get("bbox"),
                    "lastBbox": unit.get("bbox"),
                    "keyframes": [unit],
                }
            )
            used_groups.add(len(groups) - 1)
            continue
        _overlap, selected_index = max(candidates)
        selected = groups[selected_index]
        selected["end"] = max(selected["end"], unit["end"])
        selected["lastBbox"] = unit.get("bbox")
        selected["keyframes"].append(unit)
        used_groups.add(selected_index)
    return groups


def _timeline_coverage(items: list[dict[str, Any]]) -> float:
    intervals = sorted(
        (float(item["targetStartSec"]), float(item["targetEndSec"]))
        for item in items
        if float(item["targetEndSec"]) > float(item["targetStartSec"])
    )
    if not intervals:
        return 0.0
    covered = 0.0
    start, end = intervals[0]
    for next_start, next_end in intervals[1:]:
        if next_start <= end:
            end = max(end, next_end)
            continue
        covered += end - start
        start, end = next_start, next_end
    return covered + end - start


def _bbox_at(item: dict[str, Any], timestamp: float) -> dict[str, float] | None:
    keyframes = list(item.get("keyframes") or [])
    if not keyframes:
        return None
    chosen = min(
        keyframes,
        key=lambda row: abs((float(row["start"]) + float(row["end"])) / 2.0 - timestamp),
    )
    return chosen.get("bbox") if isinstance(chosen.get("bbox"), dict) else None


def _regions_at(item: dict[str, Any], timestamp: float) -> list[dict[str, Any]]:
    keyframes = list(item.get("keyframes") or [])
    if not keyframes:
        return []
    chosen = min(
        keyframes,
        key=lambda row: abs((float(row["start"]) + float(row["end"])) / 2.0 - timestamp),
    )
    return [region for region in list(chosen.get("regions") or []) if isinstance(region, dict)]


def _representative_bbox(item: dict[str, Any]) -> dict[str, float] | None:
    keyframes = [row for row in list(item.get("keyframes") or []) if isinstance(row.get("bbox"), dict)]
    if not keyframes:
        return None
    return keyframes[len(keyframes) // 2]["bbox"]


def _representative_regions(item: dict[str, Any]) -> list[dict[str, Any]]:
    keyframes = [row for row in list(item.get("keyframes") or []) if row.get("regions")]
    if not keyframes:
        return []
    return [
        region
        for region in list(keyframes[len(keyframes) // 2].get("regions") or [])
        if isinstance(region, dict)
    ]


def _crop_frame(
    frame: np.ndarray,
    bbox: dict[str, float] | None,
    regions: list[dict[str, Any]],
) -> np.ndarray | None:
    if bbox is None:
        return None
    height, width = frame.shape[:2]
    x0 = max(0, min(width - 1, int(round(bbox["x"] * width))))
    y0 = max(0, min(height - 1, int(round(bbox["y"] * height))))
    x1 = max(x0 + 1, min(width, int(round((bbox["x"] + bbox["w"]) * width))))
    y1 = max(y0 + 1, min(height, int(round((bbox["y"] + bbox["h"]) * height))))
    crop = frame[y0:y1, x0:x1].copy()
    if not crop.size:
        return None

    # A single rectangle already fills its tight crop. Circles and multi-part
    # source rows need a matte, otherwise the materialized rectangle silently
    # reintroduces gameplay in circle corners or between separate regions.
    needs_matte = len(regions) != 1 or str(regions[0].get("shape") or "rect").lower() != "rect"
    if not needs_matte:
        return crop
    mask = np.zeros(crop.shape[:2], dtype=np.uint8)
    for region in regions:
        shape = str(region.get("shape") or "rect").lower()
        if shape == "circle" and all(key in region for key in ("cx", "cy", "r")):
            center = (
                int(round(_finite(region.get("cx")) * width)) - x0,
                int(round(_finite(region.get("cy")) * height)) - y0,
            )
            radius = max(1, int(round(_finite(region.get("r")) * min(width, height))))
            cv2.circle(mask, center, radius, 255, -1, cv2.LINE_AA)
            continue
        if all(key in region for key in ("x", "y", "w", "h")):
            left = int(round(_finite(region.get("x")) * width)) - x0
            top = int(round(_finite(region.get("y")) * height)) - y0
            right = int(round((_finite(region.get("x")) + _finite(region.get("w"))) * width)) - x0
            bottom = int(round((_finite(region.get("y")) + _finite(region.get("h"))) * height)) - y0
            cv2.rectangle(mask, (left, top), (right, bottom), 255, -1, cv2.LINE_AA)
    alpha = mask.astype(np.float32)[:, :, None] / 255.0
    matte = np.full_like(crop, NEUTRAL_CARD_BGR)
    return np.clip(crop.astype(np.float32) * alpha + matte.astype(np.float32) * (1.0 - alpha), 0, 255).astype(
        np.uint8
    )


def _sample_crop(
    cap: cv2.VideoCapture,
    timestamp: float,
    bbox: dict[str, float] | None,
    regions: list[dict[str, Any]],
) -> np.ndarray | None:
    if bbox is None:
        return None
    cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, timestamp) * 1000.0)
    ok, frame = cap.read()
    if not ok or frame is None:
        return None
    return _crop_frame(frame, bbox, regions)


def _crop_to_size(crop: np.ndarray, width: int, height: int) -> np.ndarray:
    if crop.shape[:2] == (height, width):
        return crop
    return cv2.resize(crop, (width, height), interpolation=cv2.INTER_AREA)


def _classify_and_materialize(
    source: Path,
    items: list[dict[str, Any]],
    asset_dir: Path,
) -> None:
    cap = cv2.VideoCapture(str(source))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open B-roll source: {source}")
    asset_dir.mkdir(parents=True, exist_ok=True)
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
    if not math.isfinite(fps) or fps <= 0.0:
        fps = 30.0
    frame_width = max(2, int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0))
    frame_height = max(2, int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0))
    try:
        for index, item in enumerate(items, start=1):
            start, end = float(item["start"]), float(item["end"])
            epsilon = min(0.08, max(0.0, (end - start) * 0.05))
            timestamps = np.linspace(start + epsilon, max(start + epsilon, end - epsilon), 4)
            crops: list[np.ndarray] = []
            normalized: list[np.ndarray] = []
            for timestamp in timestamps:
                crop = _sample_crop(
                    cap,
                    float(timestamp),
                    _bbox_at(item, float(timestamp)),
                    _regions_at(item, float(timestamp)),
                )
                if crop is None:
                    continue
                crops.append(crop)
                gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
                normalized.append(cv2.resize(gray, (160, 160), interpolation=cv2.INTER_AREA))
            scores = [
                float(np.mean(cv2.absdiff(normalized[offset - 1], normalized[offset])))
                for offset in range(1, len(normalized))
            ]
            motion_score = float(np.median(scores)) if scores else 0.0
            media_type = "video" if motion_score >= 3.5 and end - start >= 0.45 else "image"
            preview = crops[len(crops) // 2] if crops else None
            representative = _representative_bbox(item)
            if representative is None or preview is None:
                raise RuntimeError(f"Could not materialize B-roll item {index}.")
            asset_width = max(2, int(round(representative["w"] * frame_width)))
            asset_height = max(2, int(round(representative["h"] * frame_height)))
            preview_path = asset_dir / f"broll_{index:03d}_preview.png"
            if preview is not None:
                cv2.imwrite(str(preview_path), _crop_to_size(preview, asset_width, asset_height))
            if media_type == "image":
                asset_path = asset_dir / f"broll_{index:03d}.png"
                cv2.imwrite(str(asset_path), _crop_to_size(preview, asset_width, asset_height))
            else:
                asset_path = asset_dir / f"broll_{index:03d}.mp4"
                writer = cv2.VideoWriter(
                    str(asset_path),
                    cv2.VideoWriter_fourcc(*"mp4v"),
                    fps,
                    (asset_width, asset_height),
                )
                if not writer.isOpened():
                    raise RuntimeError(f"Could not create B-roll video asset {asset_path}.")
                cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000.0)
                frame_count = max(1, int(math.ceil((end - start) * fps)))
                try:
                    for frame_offset in range(frame_count):
                        timestamp = start + frame_offset / fps
                        ok, frame = cap.read()
                        if not ok or frame is None:
                            break
                        bbox = _bbox_at(item, timestamp) or representative
                        crop = _crop_frame(frame, bbox, _regions_at(item, timestamp))
                        if crop is not None and crop.size:
                            writer.write(_crop_to_size(crop, asset_width, asset_height))
                finally:
                    writer.release()
            if not asset_path.is_file() or asset_path.stat().st_size <= 0:
                raise RuntimeError(f"B-roll asset was not written: {asset_path}")
            item.update(
                {
                    "id": f"broll_{index:03d}",
                    "mediaType": media_type,
                    "motionScore": round(motion_score, 3),
                    "previewPath": str(preview_path.resolve()) if preview_path.is_file() else None,
                    "assetPath": str(asset_path.resolve()),
                    "assetSha256": _sha256(asset_path),
                    "assetWidth": asset_width,
                    "assetHeight": asset_height,
                    "targetBbox": representative,
                    "sourceRegions": _representative_regions(item),
                    "mattePolicy": "neutral_card_outside_source_regions",
                    "assetFps": round(fps, 6) if media_type == "video" else None,
                }
            )
    finally:
        cap.release()


def build_broll_asset_ledger(
    *,
    source: Path,
    plan_path: Path,
    work_dir: Path,
    protected_start_sec: float | None,
    expected_source_identity: dict[str, Any] | None = None,
) -> dict[str, Any]:
    source_before = stable_broll_source_identity(source)
    if expected_source_identity is not None and not _same_source_identity(
        source_before,
        expected_source_identity,
    ):
        raise RuntimeError(
            "B-roll source no longer matches the source admitted before extraction."
        )
    try:
        plan_bytes = plan_path.read_bytes()
        plan = json.loads(plan_bytes)
    except (OSError, TypeError, ValueError) as exc:
        raise RuntimeError("B-roll plan is missing or unreadable.") from exc
    if not isinstance(plan, dict):
        raise RuntimeError("B-roll plan is malformed.")
    plan_source = _plan_source_identity(plan)
    if not _same_source_identity(source_before, plan_source):
        raise RuntimeError(
            "B-roll source does not match the extraction plan's source-admission identity."
        )
    plan_sha256 = hashlib.sha256(plan_bytes).hexdigest()
    cap = cv2.VideoCapture(str(source))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open B-roll source: {source}")
    try:
        frame_width = max(2, int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0))
        frame_height = max(2, int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0))
    finally:
        cap.release()
    items = _group_items(_timeline_units(plan, protected_start_sec, frame_width, frame_height))
    _classify_and_materialize(source, items, work_dir / "broll_assets")
    source_after = stable_broll_source_identity(source)
    if not _same_source_identity(source_before, source_after):
        raise RuntimeError("B-roll source changed while standalone assets were materialized.")
    try:
        current_plan_bytes = plan_path.read_bytes()
    except OSError as exc:
        raise RuntimeError("B-roll plan disappeared while standalone assets were materialized.") from exc
    if hashlib.sha256(current_plan_bytes).hexdigest() != plan_sha256:
        raise RuntimeError("B-roll plan changed while standalone assets were materialized.")
    public_items: list[dict[str, Any]] = []
    for item in items:
        public_items.append(
            {
                "id": item["id"],
                "mediaType": item["mediaType"],
                "sourceStartSec": round(float(item["start"]), 3),
                "sourceEndSec": round(float(item["end"]), 3),
                "targetStartSec": round(float(item["start"]), 3),
                "targetEndSec": round(float(item["end"]), 3),
                "durationSec": round(float(item["end"]) - float(item["start"]), 3),
                "regionCount": int(item["regionCount"]),
                "firstBbox": item.get("firstBbox"),
                "lastBbox": item.get("lastBbox"),
                "motionScore": item["motionScore"],
                "previewPath": item["previewPath"],
                "assetPath": item["assetPath"],
                "assetSha256": item["assetSha256"],
                "assetWidth": item["assetWidth"],
                "assetHeight": item["assetHeight"],
                "assetFps": item["assetFps"],
                "targetBbox": item["targetBbox"],
                "sourceRegions": item["sourceRegions"],
                "mattePolicy": item["mattePolicy"],
                "renderStrategy": "standalone_timeline_asset",
            }
        )
    coverage = round(_timeline_coverage(public_items), 3)
    payload = {
        "version": BROLL_ASSET_LEDGER_VERSION,
        "sourcePath": str(source.resolve()),
        "sourceSha256": source_before["sourceSha256"],
        "sourceBytes": source_before["sourceBytes"],
        "planPath": str(plan_path.resolve()),
        "planSha256": plan_sha256,
        "protectedHardAdStartSec": (
            round(float(protected_start_sec), 3) if protected_start_sec is not None else None
        ),
        "renderStrategy": "standalone_image_video_assets_no_chroma_key",
        "itemCount": len(public_items),
        "imageCount": sum(item["mediaType"] == "image" for item in public_items),
        "videoCount": sum(item["mediaType"] == "video" for item in public_items),
        "coverageSec": coverage,
        "items": public_items,
    }
    output = work_dir / BROLL_ASSET_LEDGER_NAME
    staged = output.with_suffix(".tmp")
    try:
        staged.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        source_at_publish = stable_broll_source_identity(source)
        if not _same_source_identity(source_before, source_at_publish):
            raise RuntimeError("B-roll source changed before the asset ledger was published.")
        if hashlib.sha256(plan_path.read_bytes()).hexdigest() != plan_sha256:
            raise RuntimeError("B-roll plan changed before the asset ledger was published.")
        staged.replace(output)
    finally:
        staged.unlink(missing_ok=True)
    return payload


def validate_broll_asset_ledger(
    *,
    ledger_path: Path,
    source: Path,
    plan_path: Path,
    protected_start_sec: float,
) -> dict[str, Any]:
    try:
        payload = json.loads(ledger_path.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return {"ok": False, "reason": "B-roll asset ledger is missing or unreadable."}
    try:
        version = int(payload.get("version") or 0) if isinstance(payload, dict) else 0
    except (TypeError, ValueError):
        version = 0
    if not isinstance(payload, dict) or version != BROLL_ASSET_LEDGER_VERSION:
        return {"ok": False, "reason": "B-roll asset ledger is malformed or stale."}
    try:
        if Path(str(payload.get("sourcePath") or "")).resolve() != source.resolve():
            return {"ok": False, "reason": "B-roll asset ledger targets another source."}
        if Path(str(payload.get("planPath") or "")).resolve() != plan_path.resolve():
            return {"ok": False, "reason": "B-roll asset ledger targets another plan."}
        source_identity = stable_broll_source_identity(source)
        ledger_source_identity = {
            "sourceSha256": payload.get("sourceSha256"),
            "sourceBytes": payload.get("sourceBytes"),
        }
        if not _same_source_identity(ledger_source_identity, source_identity):
            return {"ok": False, "reason": "B-roll asset ledger source hash is stale."}
        plan_bytes = plan_path.read_bytes()
        if str(payload.get("planSha256") or "") != hashlib.sha256(plan_bytes).hexdigest():
            return {"ok": False, "reason": "B-roll asset ledger plan hash is stale."}
        plan = json.loads(plan_bytes)
        if not isinstance(plan, dict) or not _same_source_identity(
            _plan_source_identity(plan),
            source_identity,
        ):
            return {
                "ok": False,
                "reason": "B-roll asset ledger source-admission binding is stale.",
            }
    except (OSError, RuntimeError, TypeError, ValueError):
        return {"ok": False, "reason": "B-roll asset ledger binding is invalid."}
    if abs(_finite(payload.get("protectedHardAdStartSec"), -1.0) - protected_start_sec) > 0.05:
        return {"ok": False, "reason": "B-roll asset ledger hard-ad boundary is stale."}
    items = [item for item in list(payload.get("items") or []) if isinstance(item, dict)]
    if len(items) != int(payload.get("itemCount") or 0):
        return {"ok": False, "reason": "B-roll asset ledger item count is inconsistent."}
    if any(item.get("mediaType") not in {"image", "video"} for item in items):
        return {"ok": False, "reason": "B-roll asset ledger contains an unclassified item."}
    for item in items:
        asset_path = Path(str(item.get("assetPath") or ""))
        expected_hash = str(item.get("assetSha256") or "")
        try:
            if not asset_path.is_file() or len(expected_hash) != 64 or _sha256(asset_path) != expected_hash:
                return {"ok": False, "reason": "B-roll asset ledger contains a missing or stale media asset."}
        except OSError:
            return {"ok": False, "reason": "B-roll asset ledger media binding is invalid."}
        if not isinstance(item.get("targetBbox"), dict):
            return {"ok": False, "reason": "B-roll asset ledger has no target geometry."}
        if not isinstance(item.get("sourceRegions"), list) or not item.get("sourceRegions"):
            return {"ok": False, "reason": "B-roll asset ledger has no source-region mask."}
        if item.get("mattePolicy") != "neutral_card_outside_source_regions":
            return {"ok": False, "reason": "B-roll asset ledger has no contamination matte policy."}
    return {"ok": True, "reason": "", "ledger": payload}


def validate_standalone_broll_compose_debug(debug_path: Path) -> dict[str, Any]:
    """Prove the final renderer consumed the package, not a green/case fallback."""

    try:
        payload = json.loads(debug_path.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return {"ok": False, "reason": "B-roll compose proof is missing or unreadable."}
    if not isinstance(payload, dict) or payload.get("broll_render_strategy") != (
        "standalone_image_video_assets_no_chroma_key"
    ):
        return {
            "ok": False,
            "reason": "Final render did not use the standalone no-chroma B-roll package.",
        }
    try:
        accepted = int(payload.get("standalone_body_asset_frames") or 0)
    except (TypeError, ValueError):
        accepted = 0
    if accepted <= 0:
        return {"ok": False, "reason": "Standalone B-roll package rendered no body timeline frames."}
    if str(payload.get("hard_ad_manifest") or ""):
        if payload.get("hard_ad_render_strategy") not in {
            "minecraft_plus_extracted_product_broll",
            "minecraft_plus_reviewed_product_broll",
        }:
            return {
                "ok": False,
                "reason": "Hard ad was not re-authored from extracted product B-roll over Minecraft.",
            }
        try:
            hard_ad_frames = int(payload.get("standalone_hard_ad_frames") or 0)
            expected_hard_ad_frames = int(payload.get("hard_ad_expected_frames") or 0)
            character_frames = int(payload.get("hard_ad_character_frames") or 0)
        except (TypeError, ValueError):
            hard_ad_frames = 0
            expected_hard_ad_frames = 0
            character_frames = 0
        if expected_hard_ad_frames <= 0 or hard_ad_frames != expected_hard_ad_frames:
            return {
                "ok": False,
                "reason": "Reviewed hard-ad B-roll did not cover every declared product window.",
            }
        if character_frames <= 0:
            return {"ok": False, "reason": "Hard ad rendered without our Peter/Stewie speaker layer."}
    return {"ok": True, "reason": "", "debug": payload}


def validate_authoritative_speaker_compose_debug(
    debug_path: Path,
    speaker_track_path: Path,
) -> dict[str, Any]:
    """Prove compose used the final TTS-bound Peter/Stewie timeline.

    The compositor still has visual/template fallbacks for legacy callers.  A
    Remix render with a confirmed speaker track must never silently take one of
    those fallbacks: that is how the wrong character used to appear for most of
    a line even though the TTS itself was correct.
    """

    try:
        debug = json.loads(debug_path.read_text(encoding="utf-8"))
        expected = json.loads(speaker_track_path.read_text(encoding="utf-8"))
    except (OSError, TypeError, ValueError):
        return {"ok": False, "reason": "Authoritative speaker compose proof is missing or unreadable."}
    if not isinstance(debug, dict) or str(debug.get("track_source") or "") != "explicit_speaker_track":
        return {
            "ok": False,
            "reason": "Final render did not use the authoritative Peter/Stewie TTS timeline.",
        }
    try:
        rendered_track_path = Path(str(debug.get("speaker_track") or "")).resolve()
        expected_track_path = speaker_track_path.resolve()
    except OSError:
        return {"ok": False, "reason": "Final render speaker-track binding is invalid."}
    if rendered_track_path != expected_track_path:
        return {"ok": False, "reason": "Final render used a different speaker track."}

    expected_rows = expected.get("segments") if isinstance(expected, dict) else expected
    rendered_rows = debug.get("tracks")
    expected_signature: list[tuple[str, float, float]] = []
    rendered_signature: list[tuple[str, float, float]] = []
    for row, target in ((row, expected_signature) for row in list(expected_rows or [])):
        if not isinstance(row, dict):
            continue
        speaker = str(row.get("speaker") or row.get("name") or "").strip().lower()
        if speaker not in {"peter", "stewie"}:
            continue
        try:
            target.append((speaker, float(row.get("start")), float(row.get("end"))))
        except (TypeError, ValueError):
            continue
    for row, target in ((row, rendered_signature) for row in list(rendered_rows or [])):
        if not isinstance(row, dict):
            continue
        speaker = str(row.get("name") or row.get("speaker") or "").strip().lower()
        if speaker not in {"peter", "stewie"}:
            continue
        try:
            target.append((speaker, float(row.get("start")), float(row.get("end"))))
        except (TypeError, ValueError):
            continue
    if not expected_signature or len(rendered_signature) != len(expected_signature):
        return {"ok": False, "reason": "Final render speaker timeline is incomplete."}
    for expected_row, rendered_row in zip(expected_signature, rendered_signature):
        if expected_row[0] != rendered_row[0] or any(
            abs(expected_row[index] - rendered_row[index]) > 0.05 for index in (1, 2)
        ):
            return {"ok": False, "reason": "Final render speaker timing differs from the TTS timeline."}
    return {"ok": True, "reason": "", "debug": debug}


__all__ = [
    "BROLL_ASSET_LEDGER_NAME",
    "build_broll_asset_ledger",
    "stable_broll_source_identity",
    "validate_authoritative_speaker_compose_debug",
    "validate_broll_asset_ledger",
    "validate_standalone_broll_compose_debug",
]
