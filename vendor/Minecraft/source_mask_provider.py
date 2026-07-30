from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np


class RequiredSourceMaskMissing(RuntimeError):
    pass


@dataclass(frozen=True)
class SourceMaskTrack:
    track_id: str
    directory: Path
    file_pattern: str
    start_frame: int = 0
    frame_offset: int = 0
    required: bool = False
    feather_sigma_px: float = 0.0

    def frame_path(self, frame_index: int) -> Path:
        local_frame = int(frame_index) - self.start_frame + self.frame_offset
        try:
            filename = self.file_pattern.format(frame=local_frame)
        except (KeyError, ValueError) as exc:
            raise ValueError(
                f"Invalid source-mask file pattern for {self.track_id}: {self.file_pattern}"
            ) from exc
        return self.directory / filename


class SourceMaskProvider:
    def __init__(self, manifest_path: Path | str):
        self.manifest_path = Path(manifest_path).resolve()
        payload = json.loads(self.manifest_path.read_text(encoding="utf-8"))
        version = int(payload.get("version") or 0)
        if version != 1:
            raise ValueError(f"Unsupported source-mask manifest version: {version}")
        tracks_payload = payload.get("tracks")
        if not isinstance(tracks_payload, list):
            raise ValueError("Source-mask manifest tracks must be a list.")
        self.tracks: dict[str, SourceMaskTrack] = {}
        for item in tracks_payload:
            if not isinstance(item, dict):
                continue
            track_id = str(item.get("id") or "").strip()
            directory_value = str(item.get("directory") or "").strip()
            file_pattern = str(item.get("filePattern") or "{frame:06d}.png").strip()
            if not track_id or not directory_value:
                continue
            directory = Path(directory_value)
            if not directory.is_absolute():
                directory = self.manifest_path.parent / directory
            self.tracks[track_id] = SourceMaskTrack(
                track_id=track_id,
                directory=directory.resolve(),
                file_pattern=file_pattern,
                start_frame=int(item.get("startFrame") or 0),
                frame_offset=int(item.get("frameOffset") or 0),
                required=bool(item.get("required")),
                feather_sigma_px=max(0.0, min(8.0, float(item.get("featherSigmaPx") or 0.0))),
            )
        if not self.tracks:
            raise ValueError("Source-mask manifest contains no usable tracks.")
        self._cache_key: tuple[str, int, int, int] | None = None
        self._cache_alpha: np.ndarray | None = None

    def alpha_for(
        self,
        mask_ref: str,
        frame_index: int,
        frame_shape: tuple[int, int],
        *,
        required: bool = False,
    ) -> np.ndarray | None:
        track = self.tracks.get(str(mask_ref or "").strip())
        if track is None:
            if required:
                raise RequiredSourceMaskMissing(
                    f"Required source-mask track is missing from manifest: {mask_ref}"
                )
            return None
        height, width = frame_shape
        cache_key = (track.track_id, int(frame_index), int(width), int(height))
        if self._cache_key == cache_key and self._cache_alpha is not None:
            return self._cache_alpha
        mask_path = track.frame_path(frame_index)
        if not mask_path.exists():
            if required or track.required:
                raise RequiredSourceMaskMissing(
                    f"Required source-mask frame is missing: {mask_path}"
                )
            return None
        alpha = cv2.imread(str(mask_path), cv2.IMREAD_GRAYSCALE)
        if alpha is None:
            if required or track.required:
                raise RequiredSourceMaskMissing(
                    f"Required source-mask frame is missing: {mask_path}"
                )
            return None
        if alpha.shape[:2] != (height, width):
            alpha = cv2.resize(alpha, (width, height), interpolation=cv2.INTER_LINEAR)
        if track.feather_sigma_px > 0.0:
            alpha = cv2.GaussianBlur(alpha, (0, 0), track.feather_sigma_px)
        if not np.any(alpha > 0):
            if required or track.required:
                raise RequiredSourceMaskMissing(
                    f"Required source-mask frame is empty: {mask_path}"
                )
            return None
        self._cache_key = cache_key
        self._cache_alpha = alpha
        return alpha


__all__ = [
    "RequiredSourceMaskMissing",
    "SourceMaskProvider",
    "SourceMaskTrack",
]
