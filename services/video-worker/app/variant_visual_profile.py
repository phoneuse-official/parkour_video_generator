from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any


# Opening-frame diversification flag (auto-attribution design §1, component 1).
# Strict opt-in: only explicit truthy values enable it, so an empty var in a
# deploy env file cannot flip production behavior. Default OFF = byte-identical
# profiles/args.
DIVERSIFY_OPENING_ENV = "PARKOURFORGE_DIVERSIFY_OPENING"
FORGE_WEIGHTS_ENV = "PARKOURFORGE_USE_FORGE_WEIGHTS"
FORGE_WEIGHTS_PATH_ENV = "FORGE_WEIGHTS_CACHE_PATH"
DEFAULT_FORGE_WEIGHTS_PATH = "/data/parkourforge/runtime/generation-weights.json"
_MAX_WEIGHTS_BYTES = 1024 * 1024
_WEIGHTS_CACHE: dict[str, Any] = {
    "path": "",
    "mtime_ns": -1,
    "size": -1,
    "payload": {},
    "version": None,
}


def diversify_opening_enabled() -> bool:
    return str(os.environ.get(DIVERSIFY_OPENING_ENV, "")).strip().lower() in {"1", "true", "yes", "on"}


def forge_weights_enabled() -> bool:
    return str(os.environ.get(FORGE_WEIGHTS_ENV, "")).strip().lower() in {"1", "true", "yes", "on"}


def _reset_generation_weights_cache_for_tests() -> None:
    _WEIGHTS_CACHE.update(
        {"path": "", "mtime_ns": -1, "size": -1, "payload": {}, "version": None}
    )


def _generation_weights() -> tuple[dict[str, Any], str | None]:
    if not forge_weights_enabled():
        return {}, None
    path = Path(
        str(os.environ.get(FORGE_WEIGHTS_PATH_ENV) or DEFAULT_FORGE_WEIGHTS_PATH)
    )
    try:
        stat = path.stat()
        if not path.is_file() or stat.st_size <= 0 or stat.st_size > _MAX_WEIGHTS_BYTES:
            return {}, None
        resolved = str(path.resolve())
        if (
            _WEIGHTS_CACHE["path"] == resolved
            and _WEIGHTS_CACHE["mtime_ns"] == stat.st_mtime_ns
            and _WEIGHTS_CACHE["size"] == stat.st_size
        ):
            return dict(_WEIGHTS_CACHE["payload"]), _WEIGHTS_CACHE["version"]
        raw = path.read_bytes()
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            return {}, None
        version = hashlib.sha256(raw).hexdigest()[:16]
        _WEIGHTS_CACHE.update(
            {
                "path": resolved,
                "mtime_ns": stat.st_mtime_ns,
                "size": stat.st_size,
                "payload": parsed,
                "version": version,
            }
        )
        return dict(parsed), version
    except (OSError, TypeError, ValueError):
        return {}, None


def generation_recipe_context(
    company_id: str,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Read one immutable Forge payload for an entire creation transaction."""

    payload, version = _generation_weights()
    normalized_company = str(company_id or "").strip().casefold()
    company = payload.get(normalized_company)
    dimensions = sorted(
        key
        for key, value in (company.items() if isinstance(company, dict) else [])
        if isinstance(value, dict) and value
    )
    valid = bool(version and dimensions)
    snapshot = {
        "enabled": valid,
        "weightsVersion": version,
        "companyId": normalized_company or None,
        "dimensions": dimensions,
    }
    return snapshot, dict(payload) if valid else {}


def generation_recipe_snapshot(company_id: str) -> dict[str, Any]:
    snapshot, _payload = generation_recipe_context(company_id)
    return snapshot


def _weighted_cycle_choice(
    choices: list[str],
    *,
    seed: str,
    dimension: str,
    company_id: str,
    generation_weights: dict[str, Any] | None = None,
) -> str | None:
    if not choices or not company_id:
        return None
    if generation_weights is None:
        payload, _ = _generation_weights()
    else:
        payload = generation_weights
    company = payload.get(str(company_id).strip().casefold())
    dimension_weights = company.get(dimension) if isinstance(company, dict) else None
    if not isinstance(dimension_weights, dict):
        return None
    weights: list[float] = []
    for choice in choices:
        try:
            weight = float(dimension_weights.get(choice, 1.0))
        except (TypeError, ValueError):
            weight = 1.0
        weights.append(min(2.0, max(0.5, weight)))
    total = sum(weights)
    if total <= 0:
        return None
    digest = hashlib.sha256(f"{seed}:forge:{dimension}".encode("utf-8")).digest()
    cursor = int.from_bytes(digest[:8], "big") / float(2**64) * total
    for choice, weight in zip(choices, weights):
        cursor -= weight
        if cursor < 0:
            return choice
    return choices[-1]


BUILTIN_STEWIE_POSE_IDS = [
    "stewie_clean",
    "stewie_nano",
]

CHARACTER_SCALE_CYCLE = [0.78, 0.75, 0.80, 0.73, 0.76]
STEWIE_SCALE_CYCLE = [0.86, 0.82, 0.88, 0.80, 0.84]
PETER_SCALE_CYCLE = [0.88, 0.84, 0.86, 0.82, 0.85]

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

# A batch variant must never reuse the official hard ad pixel-for-pixel. The
# master may use ``original``; variants rotate only through transformations
# that preserve baked-in CTA/characters while visibly changing presentation.
HARD_AD_VARIANT_MODES = ["inset_blur", "color_pop", "inset_dark"]

SUBTITLE_POSITION_CYCLE = ["safe", "bottom", "center", "safe", "bottom"]

VOICE_VARIATION_CYCLE = [
    {"id": "slightly-bright", "semitones": 0.35},
    {"id": "slightly-deep", "semitones": -0.35},
    {"id": "bright", "semitones": 0.7},
    {"id": "deep", "semitones": -0.7},
]

SOURCE_TRANSFORM_CYCLE = [
    {"scale": 1.000, "x": 0, "y": 0, "brightness": 0.000, "contrast": 1.000, "saturation": 1.000, "border": "none"},
    {"scale": 1.000, "x": 24, "y": -14, "brightness": 0.014, "contrast": 1.025, "saturation": 1.035, "border": "soft_shadow"},
    {"scale": 1.000, "x": -22, "y": 12, "brightness": -0.010, "contrast": 1.045, "saturation": 0.965, "border": "thin_outline"},
    {"scale": 1.000, "x": -18, "y": -18, "brightness": 0.020, "contrast": 0.985, "saturation": 1.055, "border": "soft_shadow"},
    {"scale": 1.000, "x": 20, "y": 16, "brightness": -0.016, "contrast": 1.035, "saturation": 1.020, "border": "thin_outline"},
    {"scale": 1.000, "x": -28, "y": 8, "brightness": 0.006, "contrast": 1.055, "saturation": 0.985, "border": "none"},
]

BACKGROUND_GRADE_CYCLE = [
    {"brightness": 0.000, "contrast": 1.000, "saturation": 1.000},
    {"brightness": -0.012, "contrast": 1.030, "saturation": 1.045},
    {"brightness": 0.010, "contrast": 0.985, "saturation": 0.970},
    {"brightness": -0.020, "contrast": 1.050, "saturation": 1.020},
    {"brightness": 0.014, "contrast": 1.015, "saturation": 0.955},
    {"brightness": -0.006, "contrast": 0.995, "saturation": 1.060},
]

# PARKOURFORGE_DIVERSIFY_OPENING only (design §1 remix lever 3): seeded
# background hue term, bounded ±3°, applied beside the existing eq grade via
# --background-hue. Zero is intentionally absent — when the flag is on every
# render gets a nonzero (still imperceptible-per-frame) hue shift so frame-0
# pixel hashes separate; when off the key is never written and the compose
# command line is unchanged.
BACKGROUND_HUE_CYCLE = [-3.0, -2.0, -1.0, 1.0, 2.0, 3.0]

CHARACTER_OFFSET_CYCLE = [
    {"peter_x": 0, "stewie_x": 0, "y": 0},
    {"peter_x": -18, "stewie_x": 16, "y": -8},
    {"peter_x": 20, "stewie_x": -14, "y": 10},
    {"peter_x": -10, "stewie_x": -22, "y": -14},
    {"peter_x": 14, "stewie_x": 20, "y": 6},
    {"peter_x": 24, "stewie_x": -18, "y": -4},
]

CHARACTER_MOTION_DEFAULT = {
    "peter_dx": 0,
    "peter_dy": 0,
    "stewie_dx": 0,
    "stewie_dy": 0,
    "period_sec": 0.0,
    "phase": 0.0,
}

CHARACTER_MOTION_CYCLE = [
    {"peter_dx": 9, "peter_dy": 6, "stewie_dx": -7, "stewie_dy": 8, "period_sec": 4.8, "phase": 0.08},
    {"peter_dx": -11, "peter_dy": 7, "stewie_dx": 8, "stewie_dy": -6, "period_sec": 5.6, "phase": 0.22},
    {"peter_dx": 7, "peter_dy": -9, "stewie_dx": 12, "stewie_dy": 6, "period_sec": 4.3, "phase": 0.41},
    {"peter_dx": -8, "peter_dy": -7, "stewie_dx": -10, "stewie_dy": 9, "period_sec": 6.2, "phase": 0.31},
    {"peter_dx": 13, "peter_dy": 5, "stewie_dx": -6, "stewie_dy": -10, "period_sec": 5.1, "phase": 0.57},
    {"peter_dx": -6, "peter_dy": 10, "stewie_dx": 10, "stewie_dy": 5, "period_sec": 4.6, "phase": 0.74},
]


def _variant_index(value: int | None) -> int:
    try:
        return max(0, int(value or 0))
    except Exception:
        return 0


def _seed_cycle_index(seed: str, dimension: str, cycle_length: int) -> int:
    """Deterministic per-dimension cycle index derived from the variant seed.

    Each dimension gets an independent hash so variants do not repeat the same
    full profile with the cycle period, and every cycle entry stays reachable.
    """
    if cycle_length <= 1:
        return 0
    digest = hashlib.sha256(f"{seed}:{dimension}".encode("utf-8")).hexdigest()
    return int(digest[:8], 16) % cycle_length


def select_variant_subtitle_template(
    base_template_id: str,
    variant_index: int | None,
    seed: str = "",
    company_id: str = "",
    generation_weights: dict[str, Any] | None = None,
) -> str:
    base = str(base_template_id or "signal-yellow").strip() or "signal-yellow"
    index = _variant_index(variant_index)
    if index <= 0:
        return base
    if base in KARAOKE_TEMPLATE_GROUPS:
        choices = KARAOKE_TEMPLATE_GROUPS[base]
    else:
        choices = [base if base in NON_KARAOKE_VARIANT_TEMPLATES else "signal-yellow"]
        choices.extend(item for item in NON_KARAOKE_VARIANT_TEMPLATES if item not in choices)
    stable_seed = seed or f"variant:{index}"
    weighted = _weighted_cycle_choice(
        choices,
        seed=stable_seed,
        dimension="subtitle_template",
        company_id=company_id,
        generation_weights=generation_weights,
    )
    return weighted or choices[_seed_cycle_index(stable_seed, "subtitle_template", len(choices))]


def select_variant_subtitle_position(
    base_position: str,
    variant_index: int | None,
    seed: str = "",
    company_id: str = "",
    generation_weights: dict[str, Any] | None = None,
) -> str:
    base = str(base_position or "bottom").strip().lower() or "bottom"
    if base == "none":
        return "none"
    if base not in {"bottom", "center", "safe"}:
        base = "bottom"
    index = _variant_index(variant_index)
    if index <= 0:
        return base
    choices = [base]
    choices.extend(item for item in SUBTITLE_POSITION_CYCLE if item not in choices)
    stable_seed = seed or f"variant:{index}"
    weighted = _weighted_cycle_choice(
        choices,
        seed=stable_seed,
        dimension="subtitle_position",
        company_id=company_id,
        generation_weights=generation_weights,
    )
    return weighted or choices[_seed_cycle_index(stable_seed, "subtitle_position", len(choices))]


def build_variant_visual_profile(
    *,
    job_id: str,
    parent_job_id: str | None = None,
    variant_index: int | None = None,
    subtitle_template_id: str = "signal-yellow",
    subtitle_position: str = "bottom",
    subtitle_variant_already_selected: bool = False,
    diversify_opening: bool | None = None,
    company_id: str = "",
    generation_recipe: dict[str, Any] | None = None,
) -> dict[str, Any]:
    index = _variant_index(variant_index)
    seed = f"{parent_job_id or job_id}:{index}"
    is_variant = index > 0
    # PARKOURFORGE_DIVERSIFY_OPENING (design §1 remix lever 2): masters get a
    # seeded profile for the MILD dimensions only — character offset cycle,
    # per-character scale cycles, background grade (+ the hue term below).
    # Layout swap, mirror, subtitle rotation, hard-ad mode, voice and source
    # transform stay variant-only. None = resolve from env (call sites keep
    # their signatures); tests pass an explicit bool.
    diversify = diversify_opening_enabled() if diversify_opening is None else bool(diversify_opening)
    seeded_mild = is_variant or diversify
    if is_variant and subtitle_variant_already_selected:
        selected_subtitle_template_id = str(subtitle_template_id or "signal-yellow")
        selected_subtitle_position = str(subtitle_position or "bottom")
    else:
        selected_subtitle_template_id = select_variant_subtitle_template(
            subtitle_template_id,
            index if is_variant else None,
            seed,
            company_id,
        )
        selected_subtitle_position = select_variant_subtitle_position(
            subtitle_position,
            index if is_variant else None,
            seed,
            company_id,
        )

    background_grade = dict(
        BACKGROUND_GRADE_CYCLE[_seed_cycle_index(seed, "background_grade", len(BACKGROUND_GRADE_CYCLE))]
        if seeded_mild
        else BACKGROUND_GRADE_CYCLE[0]
    )
    if diversify:
        background_grade["hue"] = BACKGROUND_HUE_CYCLE[
            _seed_cycle_index(seed, "background_hue", len(BACKGROUND_HUE_CYCLE))
        ]

    return {
        "version": 3,
        "job_id": str(job_id),
        "parent_job_id": str(parent_job_id or ""),
        "variant_index": index if is_variant else None,
        "is_variant": is_variant,
        "seed": seed,
        "character_layout": "swapped" if is_variant and _seed_cycle_index(seed, "layout", 2) else "normal",
        "character_scale": CHARACTER_SCALE_CYCLE[_seed_cycle_index(seed, "character_scale", len(CHARACTER_SCALE_CYCLE))] if is_variant else 0.78,
        "stewie_scale": STEWIE_SCALE_CYCLE[_seed_cycle_index(seed, "stewie_scale", len(STEWIE_SCALE_CYCLE))] if seeded_mild else 0.86,
        "peter_scale": PETER_SCALE_CYCLE[_seed_cycle_index(seed, "peter_scale", len(PETER_SCALE_CYCLE))] if seeded_mild else 0.88,
        "peter_mirror": bool(_seed_cycle_index(seed, "peter_mirror", 2)) if is_variant else False,
        "stewie_mirror": bool(_seed_cycle_index(seed, "stewie_mirror", 2)) if is_variant else False,
        "base_subtitle_template_id": str(subtitle_template_id or "signal-yellow"),
        "base_subtitle_position": str(subtitle_position or "bottom"),
        "subtitle_template_id": selected_subtitle_template_id,
        "subtitle_position": selected_subtitle_position,
        "hard_ad_mode": HARD_AD_VARIANT_MODES[(index - 1) % len(HARD_AD_VARIANT_MODES)] if is_variant else "original",
        "voice_variation": VOICE_VARIATION_CYCLE[(index - 1) % len(VOICE_VARIATION_CYCLE)] if is_variant else {"id": "natural", "semitones": 0.0},
        "source_transform": SOURCE_TRANSFORM_CYCLE[_seed_cycle_index(seed, "source_transform", len(SOURCE_TRANSFORM_CYCLE))] if is_variant else SOURCE_TRANSFORM_CYCLE[0],
        "background_grade": background_grade,
        "character_offset": CHARACTER_OFFSET_CYCLE[_seed_cycle_index(seed, "character_offset", len(CHARACTER_OFFSET_CYCLE))] if seeded_mild else CHARACTER_OFFSET_CYCLE[0],
        "character_motion": CHARACTER_MOTION_CYCLE[_seed_cycle_index(seed, "character_motion", len(CHARACTER_MOTION_CYCLE))] if is_variant else CHARACTER_MOTION_DEFAULT,
        **({"diversify_opening": True} if diversify else {}),
        **(
            {"generation_recipe": json.loads(json.dumps(recipe))}
            if (
                isinstance(
                    recipe := (
                        generation_recipe
                        if generation_recipe is not None
                        else generation_recipe_snapshot(company_id)
                    ),
                    dict,
                )
                and recipe.get("enabled") is True
            )
            else {}
        ),
    }


def profile_compose_args(profile: dict[str, Any] | None) -> list[str]:
    profile = dict(profile or {})
    source_transform = dict(profile.get("source_transform") or SOURCE_TRANSFORM_CYCLE[0])
    background_grade = dict(profile.get("background_grade") or BACKGROUND_GRADE_CYCLE[0])
    character_offset = dict(profile.get("character_offset") or CHARACTER_OFFSET_CYCLE[0])
    character_motion = dict(profile.get("character_motion") or CHARACTER_MOTION_DEFAULT)
    # PARKOURFORGE_DIVERSIFY_OPENING: the hue key only exists on flag-on
    # profiles, and the arg is only emitted for a nonzero hue — flag-off
    # compose command lines stay byte-identical.
    try:
        background_hue = float(background_grade.get("hue") or 0.0)
    except (TypeError, ValueError):
        background_hue = 0.0
    return [
        "--character-layout",
        str(profile.get("character_layout") or "normal"),
        "--character-scale",
        f"{float(profile.get('character_scale') or 1.0):.3f}",
        "--stewie-scale",
        f"{float(profile.get('stewie_scale') or 1.0):.3f}",
        "--peter-scale",
        f"{float(profile.get('peter_scale') or 1.0):.3f}",
        "--source-scale",
        "1.000",
        "--source-x-offset-px",
        str(int(source_transform.get("x") or 0)),
        "--source-y-offset-px",
        str(int(source_transform.get("y") or 0)),
        "--source-brightness",
        f"{float(source_transform.get('brightness') or 0.0):.4f}",
        "--source-contrast",
        f"{float(source_transform.get('contrast') or 1.0):.4f}",
        "--source-saturation",
        f"{float(source_transform.get('saturation') or 1.0):.4f}",
        "--source-border-style",
        str(source_transform.get("border") or "none"),
        "--background-brightness",
        f"{float(background_grade.get('brightness') or 0.0):.4f}",
        "--background-contrast",
        f"{float(background_grade.get('contrast') or 1.0):.4f}",
        "--background-saturation",
        f"{float(background_grade.get('saturation') or 1.0):.4f}",
        *(["--background-hue", f"{background_hue:.2f}"] if abs(background_hue) >= 0.01 else []),
        "--peter-x-offset-px",
        str(int(character_offset.get("peter_x") or 0)),
        "--stewie-x-offset-px",
        str(int(character_offset.get("stewie_x") or 0)),
        "--character-y-offset-px",
        str(int(character_offset.get("y") or 0)),
        "--peter-drift-x-px",
        str(int(character_motion.get("peter_dx") or 0)),
        "--peter-drift-y-px",
        str(int(character_motion.get("peter_dy") or 0)),
        "--stewie-drift-x-px",
        str(int(character_motion.get("stewie_dx") or 0)),
        "--stewie-drift-y-px",
        str(int(character_motion.get("stewie_dy") or 0)),
        "--character-drift-period-sec",
        f"{float(character_motion.get('period_sec') or 0.0):.3f}",
        "--character-drift-phase",
        f"{float(character_motion.get('phase') or 0.0):.3f}",
    ]


def profile_subtitle_template(base_template_id: str, profile: dict[str, Any] | None) -> str:
    if not profile or not profile.get("is_variant"):
        return str(base_template_id or "signal-yellow")
    return str(profile.get("subtitle_template_id") or base_template_id or "signal-yellow")


def profile_subtitle_position(base_position: str, profile: dict[str, Any] | None) -> str:
    if not profile or not profile.get("is_variant"):
        return str(base_position or "bottom")
    return str(profile.get("subtitle_position") or base_position or "bottom")


def profile_hard_ad_mode(profile: dict[str, Any] | None) -> str:
    if not profile or not profile.get("is_variant"):
        return "original"
    mode = str(profile.get("hard_ad_mode") or "original")
    return mode if mode in HARD_AD_VARIANT_MODES else "original"


def profile_voice_variation(profile: dict[str, Any] | None) -> dict[str, Any]:
    if not profile or not profile.get("is_variant"):
        return {"id": "natural", "semitones": 0.0}
    raw = profile.get("voice_variation")
    if not isinstance(raw, dict):
        return {"id": "natural", "semitones": 0.0}
    variation_id = str(raw.get("id") or "natural")
    try:
        semitones = float(raw.get("semitones") or 0.0)
    except Exception:
        semitones = 0.0
    if abs(semitones) > 1.2:
        semitones = 1.2 if semitones > 0 else -1.2
    return {"id": variation_id, "semitones": semitones}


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
