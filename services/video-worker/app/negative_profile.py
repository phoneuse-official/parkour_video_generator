from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def load_negative_profile(path: Path | None) -> dict[str, Any]:
    if path is None or not path.exists():
        return {"subtitle_tracks": [], "character_tracks": []}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {"subtitle_tracks": [], "character_tracks": []}
    if not isinstance(payload, dict):
        return {"subtitle_tracks": [], "character_tracks": []}
    payload.setdefault("subtitle_tracks", [])
    payload.setdefault("character_tracks", [])
    return payload


def build_negative_profile_prompt_block(path: Path | None) -> str:
    profile = load_negative_profile(path)
    subtitle_tracks = list(profile.get("subtitle_tracks") or [])
    character_tracks = list(profile.get("character_tracks") or [])
    if not subtitle_tracks and not character_tracks:
        return ""

    lines = [
        "Template-specific negative profile for this source video:",
    ]
    if subtitle_tracks:
        lines.append("- Template subtitle tracks that must be excluded unless they are clearly inside the real source material:")
        for track in subtitle_tracks[:8]:
            start = float(track.get("start", 0.0))
            end = float(track.get("end", start))
            band = track.get("band_norm") or {}
            lines.append(
                f"  subtitle {start:.2f}-{end:.2f}s band="
                f"({band.get('x', 0.0):.3f},{band.get('y', 0.0):.3f},{band.get('w', 0.0):.3f},{band.get('h', 0.0):.3f}) "
                f"style={track.get('style', '')}"
            )
    if character_tracks:
        lines.append("- Template character/floating-head tracks that must be excluded unless they are clearly inside the real source material:")
        for track in character_tracks[:8]:
            start = float(track.get("start", 0.0))
            end = float(track.get("end", start))
            label = str(track.get("label", "character"))
            regions = track.get("regions_norm") or []
            if regions:
                region = regions[0]
                if region.get("shape") == "circle":
                    geometry = f"circle({region.get('cx', 0.0):.3f},{region.get('cy', 0.0):.3f},r={region.get('r', 0.0):.3f})"
                else:
                    geometry = f"rect({region.get('x', 0.0):.3f},{region.get('y', 0.0):.3f},{region.get('w', 0.0):.3f},{region.get('h', 0.0):.3f})"
            else:
                geometry = "unknown"
            lines.append(f"  {label} {start:.2f}-{end:.2f}s {geometry}")
    lines.append("- Use this profile as a negative layer only. If similar text or visuals are genuinely inside the source material, keep them.")
    return "\n".join(lines)
