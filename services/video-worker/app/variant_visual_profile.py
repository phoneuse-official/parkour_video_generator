from __future__ import annotations

import json
from pathlib import Path
from typing import Any


BUILTIN_STEWIE_POSE_IDS = [
    "stewie_clean",
    "stewie_nano",
    "stewie_tux_shocked",
    "stewie_tux_excited",
    "stewie_sweater_shocked",
    "stewie_tux_smirk",
]

CHARACTER_SCALE_CYCLE = [0.88, 0.84, 0.90, 0.82]
STEWIE_SCALE_CYCLE = [0.90, 0.88, 0.84, 0.82]
PETER_SCALE_CYCLE = [1.00, 0.97, 0.98, 0.95]

NON_KARAOKE_VARIANT_TEMPLATES = [
    "signal-yellow",
    "studio-white",
    "arc-blue",
    "signal-yellow-boxed",
    "studio-white-boxed",
    "arc-blue-boxed",
]

KARAOKE_TEMPLATE_GROUPS = {
    "karaoke-yellow": ["karaoke-yellow", "karaoke-white", "karaoke-green"],
    "karaoke-white": ["karaoke-white", "karaoke-yellow", "karaoke-green"],
    "karaoke-green": ["karaoke-green", "karaoke-yellow", "karaoke-white"],
    "karaoke-solo-yellow": ["karaoke-solo-yellow", "karaoke-solo-yellow-medium", "karaoke-solo-yellow-small"],
    "karaoke-solo-yellow-medium": ["karaoke-solo-yellow-medium", "karaoke-solo-yellow-small", "karaoke-solo-yellow"],
    "karaoke-solo-yellow-small": ["karaoke-solo-yellow-small", "karaoke-solo-yellow-medium", "karaoke-solo-yellow"],
    "karaoke-solo-green": ["karaoke-solo-green", "karaoke-solo-green-medium", "karaoke-solo-green-small"],
    "karaoke-solo-green-medium": ["karaoke-solo-green-medium", "karaoke-solo-green-small", "karaoke-solo-green"],
    "karaoke-solo-green-small": ["karaoke-solo-green-small", "karaoke-solo-green-medium", "karaoke-solo-green"],
    "karaoke-solo-white": ["karaoke-solo-white", "karaoke-solo-yellow-medium", "karaoke-solo-green-medium"],
}

HARD_AD_VARIANT_MODES = ["original", "inset_blur", "color_pop", "inset_dark"]


def _variant_index(value: int | None) -> int:
    try:
        return max(0, int(value or 0))
    except Exception:
        return 0


def select_variant_subtitle_template(base_template_id: str, variant_index: int | None, _seed: str = "") -> str:
    base = str(base_template_id or "signal-yellow").strip() or "signal-yellow"
    index = _variant_index(variant_index)
    if index <= 0:
        return base
    if base in KARAOKE_TEMPLATE_GROUPS:
        choices = KARAOKE_TEMPLATE_GROUPS[base]
    else:
        choices = [base if base in NON_KARAOKE_VARIANT_TEMPLATES else "signal-yellow"]
        choices.extend(item for item in NON_KARAOKE_VARIANT_TEMPLATES if item not in choices)
    return choices[(index - 1) % len(choices)]


def build_variant_visual_profile(
    *,
    job_id: str,
    parent_job_id: str | None = None,
    variant_index: int | None = None,
    subtitle_template_id: str = "signal-yellow",
) -> dict[str, Any]:
    index = _variant_index(variant_index)
    seed = f"{parent_job_id or job_id}:{index}"
    is_variant = index > 0
    cycle = (index - 1) % len(CHARACTER_SCALE_CYCLE) if is_variant else 0
    return {
        "version": 1,
        "job_id": str(job_id),
        "parent_job_id": str(parent_job_id or ""),
        "variant_index": index if is_variant else None,
        "is_variant": is_variant,
        "seed": seed,
        "cycle": cycle,
        "character_layout": "swapped" if is_variant and cycle % 2 else "normal",
        "character_scale": CHARACTER_SCALE_CYCLE[cycle] if is_variant else 0.88,
        "stewie_scale": STEWIE_SCALE_CYCLE[cycle] if is_variant else 1.0,
        "peter_scale": PETER_SCALE_CYCLE[cycle] if is_variant else 1.0,
        "base_subtitle_template_id": str(subtitle_template_id or "signal-yellow"),
        "subtitle_template_id": select_variant_subtitle_template(subtitle_template_id, index if is_variant else None, seed),
        "hard_ad_mode": HARD_AD_VARIANT_MODES[(index - 1) % len(HARD_AD_VARIANT_MODES)] if is_variant else "original",
    }


def profile_compose_args(profile: dict[str, Any] | None) -> list[str]:
    profile = dict(profile or {})
    return [
        "--character-layout",
        str(profile.get("character_layout") or "normal"),
        "--character-scale",
        f"{float(profile.get('character_scale') or 1.0):.3f}",
        "--stewie-scale",
        f"{float(profile.get('stewie_scale') or 1.0):.3f}",
        "--peter-scale",
        f"{float(profile.get('peter_scale') or 1.0):.3f}",
    ]


def profile_subtitle_template(base_template_id: str, profile: dict[str, Any] | None) -> str:
    if not profile or not profile.get("is_variant"):
        return str(base_template_id or "signal-yellow")
    return str(profile.get("subtitle_template_id") or base_template_id or "signal-yellow")


def profile_hard_ad_mode(profile: dict[str, Any] | None) -> str:
    if not profile or not profile.get("is_variant"):
        return "original"
    mode = str(profile.get("hard_ad_mode") or "original")
    return mode if mode in HARD_AD_VARIANT_MODES else "original"


def write_variant_visual_profile(work_dir: Path, job_id: str, profile: dict[str, Any] | None) -> Path | None:
    if not profile or not profile.get("is_variant"):
        return None
    path = work_dir / f"{job_id}_variant_profile.json"
    path.write_text(json.dumps(profile, ensure_ascii=False, indent=2), encoding="utf-8")
    return path


def select_variant_character_ids(
    selected_character_ids: list[str],
    variant_index: int,
    available_characters: dict[str, dict[str, Any]],
) -> list[str]:
    selected = [str(item).strip() for item in list(selected_character_ids or []) if str(item).strip()]
    selected_left = next((item for item in selected if item in available_characters and available_characters[item].get("slot") == "left"), "")
    selected_right = next((item for item in selected if item in available_characters and available_characters[item].get("slot") == "right"), "")

    left_options = [item for item in BUILTIN_STEWIE_POSE_IDS if item in available_characters and available_characters[item].get("slot") == "left"]
    right_options = [item_id for item_id, item in available_characters.items() if item.get("slot") == "right"]

    if not selected_left and left_options:
        selected_left = left_options[0]
    if not selected_right and right_options:
        selected_right = right_options[0]

    selected_left_record = available_characters.get(selected_left, {})
    can_rotate_stewie = (
        selected_left in left_options
        and not bool(selected_left_record.get("uploaded"))
        and len(left_options) > 1
    )
    if can_rotate_stewie:
        try:
            start_index = left_options.index(selected_left)
        except ValueError:
            start_index = 0
        selected_left = left_options[(start_index + max(0, int(variant_index) - 1)) % len(left_options)]

    return [item for item in (selected_left, selected_right) if item]
