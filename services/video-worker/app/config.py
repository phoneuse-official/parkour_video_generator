from __future__ import annotations

import hashlib
import os
from pathlib import Path


def _env_float(name: str, default: float, minimum: float, maximum: float) -> float:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


ROOT_DIR = Path(os.getenv("VIDEO_WORKER_ROOT_DIR", Path(__file__).resolve().parents[1]))
REPO_ROOT = ROOT_DIR.parents[1]
APP_DIR = ROOT_DIR / "app"
STATIC_DIR = ROOT_DIR / "static"
SCRIPTS_DIR = ROOT_DIR / "scripts"
PROJECTX_ROOT = Path(os.getenv("PROJECTX_ROOT_DIR", str(REPO_ROOT / "services" / "projectX")))
VENDOR_DIR = REPO_ROOT / "vendor"
RUNTIME_DIR = Path(os.getenv("VIDEO_WORKER_RUNTIME_DIR", str(ROOT_DIR / ".runtime")))
UPLOADS_DIR = RUNTIME_DIR / "uploads"
PREVIEWS_DIR = RUNTIME_DIR / "previews"
JOBS_DIR = RUNTIME_DIR / "jobs"
PAGE_CAPTURES_DIR = RUNTIME_DIR / "page_captures"
PAGE_CLIPS_DIR = RUNTIME_DIR / "page_clips"
MEDIA_LIBRARY_DIR = RUNTIME_DIR / "media_library"
MEDIA_LIBRARY_INDEX = MEDIA_LIBRARY_DIR / "library.json"
HARD_ADS_DIR = RUNTIME_DIR / "hard_ads"
HARD_ADS_INDEX = HARD_ADS_DIR / "hard_ads.json"
BUNDLED_HARD_ADS_DIR = ROOT_DIR / "assets" / "hard_ads"
CHARACTER_UPLOADS_DIR = RUNTIME_DIR / "character_uploads"
CHARACTER_UPLOADS_INDEX = CHARACTER_UPLOADS_DIR / "characters.json"
DB_PATH = RUNTIME_DIR / "codex_video.sqlite"
CASE_LEARNING_MEMORY = RUNTIME_DIR / "case_learning_memory.json"
ASR_PYTHON = ROOT_DIR / ".venv-asr" / "bin" / "python"
PROVEN_ROUTE_ROOT = Path(os.getenv("PROVEN_PIPELINE_ROOT", VENDOR_DIR / "proven-video"))
RUN_PROVEN_PIPELINE = PROVEN_ROUTE_ROOT / "run_proven_pipeline.py"
PROVEN_PLANNER_TEMPERATURE = 0.3
PROVEN_REVIEWER_TEMPERATURE = 0.0
PROVEN_DIRECTOR_MODE = "dual"
PROVEN_LLM_MODEL = os.getenv("PROVEN_LLM_MODEL", "gemini-3-flash-preview").strip() or "gemini-3-flash-preview"
PROVEN_LLM_FALLBACK_MODELS = (
    os.getenv(
        "PROVEN_LLM_FALLBACK_MODELS",
        "gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview",
    ).strip()
    or "gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview"
)
PROVEN_LLM_MAX_REQUESTS = _env_int("PROVEN_LLM_MAX_REQUESTS", 128, 16, 512)
PROVEN_MAX_PLANNER_SAMPLES = _env_int("PROVEN_MAX_PLANNER_SAMPLES", 64, 8, 128)
PROVEN_DIRECTOR_SAMPLE_EVERY_SEC = _env_float("PROVEN_DIRECTOR_SAMPLE_EVERY_SEC", 2.0, 0.5, 4.0)
PROVEN_DIRECTOR_CLIP_RADIUS_SEC = 0.9
PROVEN_DIRECTOR_MAX_WORKERS = _env_int("PROVEN_DIRECTOR_MAX_WORKERS", 4, 1, 8)
PROVEN_MAX_RISK_POINTS = _env_int("PROVEN_MAX_RISK_POINTS", 5, 0, 12)
PROVEN_TIMELINE_CHUNK_SEC = _env_float("PROVEN_TIMELINE_CHUNK_SEC", 64.0, 4.0, 120.0)

PIPELINE_ROOT = Path(os.getenv("MINECRAFT_PIPELINE_ROOT", VENDOR_DIR / "Minecraft"))
ENV_FILE = REPO_ROOT / ".env.local"
MEMORY_FILE = PIPELINE_ROOT / "case_only_memory.json"
RUN_CASE_ONLY = PIPELINE_ROOT / "run_case_only_pipeline.py"
DOWNLOAD_INSTAGRAM_REEL = PIPELINE_ROOT / "download_instagram_reel.py"
COMPOSE_WITH_MINECRAFT = PIPELINE_ROOT / "compose_case_only_with_minecraft.py"
APPLY_CASE_ONLY = PIPELINE_ROOT / "apply_case_only_plan.py"
SCORE_CASE_ONLY = PIPELINE_ROOT / "score_case_only_with_gemini.py"
FINAL_REPAIR_PLAN = PIPELINE_ROOT / "final_repair_plan_with_gemini.py"
RUN_FULL_VIDEO_NEGATIVE_PROFILE = ROOT_DIR / "run_full_video_negative_profile.py"
RUN_FULL_VIDEO_TARGETED_AUDIT = ROOT_DIR / "run_full_video_targeted_audit.py"
RUN_FULL_VIDEO_FINAL_QA = ROOT_DIR / "run_full_video_final_qa.py"
RUN_REMIX_SOURCE_ADMISSIBILITY = ROOT_DIR / "run_remix_source_admissibility.py"
RUN_APPLY_FULL_VIDEO_QA_REPAIRS = ROOT_DIR / "run_apply_full_video_qa_repairs.py"
RUN_CALIBRATE_KEEP_TRANSITIONS = ROOT_DIR / "run_calibrate_keep_transitions.py"
RUN_APPLY_FULL_VIDEO_PLAN = ROOT_DIR / "run_apply_full_video_plan.py"
EXTRACT_SUBTITLES = ROOT_DIR / "run_extract_subtitles_asr.py"
SUBTITLE_TOOLS_DIR = Path(os.getenv("SUBTITLE_TOOLS_DIR", VENDOR_DIR / "subtitle-tools"))
EXTRACT_SUBTITLES_GEMINI = Path(os.getenv("EXTRACT_SUBTITLES_GEMINI", SUBTITLE_TOOLS_DIR / "extract_subtitles_with_gemini.py"))
BURN_SUBTITLES = Path(os.getenv("BURN_SUBTITLES", SUBTITLE_TOOLS_DIR / "burn_subtitles.py"))
MINECRAFT_BACKGROUNDS = [
    Path(os.getenv("MINECRAFT_BACKGROUND_1", VENDOR_DIR / "media" / "backgrounds" / "85.mp4")),
    Path(os.getenv("MINECRAFT_BACKGROUND_2", VENDOR_DIR / "media" / "backgrounds" / "100.mp4")),
    Path(os.getenv("MINECRAFT_BACKGROUND_3", VENDOR_DIR / "media" / "backgrounds" / "14.mp4")),
    Path(os.getenv("MINECRAFT_BACKGROUND_4", VENDOR_DIR / "media" / "backgrounds" / "104.mp4")),
]
MINECRAFT_BACKGROUND = MINECRAFT_BACKGROUNDS[0]


def available_minecraft_backgrounds() -> list[Path]:
    existing = [path for path in MINECRAFT_BACKGROUNDS if path.exists()]
    return existing or [MINECRAFT_BACKGROUND]


def select_minecraft_background(selection_key: str | None = None) -> Path:
    candidates = available_minecraft_backgrounds()
    if len(candidates) == 1:
        return candidates[0]
    key = (selection_key or "").strip()
    if not key:
        return candidates[0]
    digest = hashlib.sha256(key.encode("utf-8")).digest()
    index = int.from_bytes(digest[:8], "big") % len(candidates)
    return candidates[index]


ORIGINAL_STEWIE_TEMPLATE = PIPELINE_ROOT / "character_assets" / "stewie_cutout_clean_transparent.png"
ORIGINAL_PETER_TEMPLATE = PIPELINE_ROOT / "character_refs" / "peter_ref_v3.png"

CHARACTER_OPTIONS = [
    {
        "id": "stewie_clean",
        "name": "Stewie Clean",
        "slot": "left",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "stewie_cutout_clean_transparent.png"),
        "description": "Clean Stewie cutout for the left track.",
    },
    {
        "id": "stewie_nano",
        "name": "Stewie Nano",
        "slot": "left",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "stewie_nano_banana_model_test_transparent_v2.png"),
        "description": "Nano Banana Stewie variant for the left track.",
    },
    {
        "id": "stewie_tux_shocked",
        "name": "Stewie Tux Shocked",
        "slot": "left",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "stewie_tux_shocked_transparent.png"),
        "description": "Black tux Stewie with shocked raised-hands expression.",
    },
    {
        "id": "stewie_tux_excited",
        "name": "Stewie Tux Excited",
        "slot": "left",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "stewie_tux_excited_transparent.png"),
        "description": "Black tux Stewie with excited fists expression.",
    },
    {
        "id": "stewie_sweater_shocked",
        "name": "Stewie Sweater Shocked",
        "slot": "left",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "stewie_sweater_shocked_transparent.png"),
        "description": "Black sweater Stewie with surprised expression.",
    },
    {
        "id": "stewie_tux_smirk",
        "name": "Stewie Tux Smirk",
        "slot": "left",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "stewie_tux_smirk_transparent.png"),
        "description": "Black tux Stewie with confident smirk expression.",
    },
    {
        "id": "peter_clean",
        "name": "Default Peter",
        "slot": "right",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_default_transparent.png"),
        "description": "Default Peter cutout for the right track.",
    },
    {
        "id": "peter_interviewcoder",
        "name": "InterviewCoder Peter",
        "slot": "right",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_interviewcoder_yellow_transparent.png"),
        "description": "Yellow InterviewCoder shirt Peter for the right track.",
    },
    {
        "id": "peter_levels_fyi",
        "name": "levels.fyi Peter",
        "slot": "right",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_levels_fyi_hoodie_transparent.png"),
        "description": "Black levels.fyi hoodie Peter for the right track.",
    },
    {
        "id": "peter_kled",
        "name": "KLED Peter",
        "slot": "right",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_kled_white_transparent.png"),
        "description": "White KLED shirt Peter for the right track.",
    },
    {
        "id": "peter_cluely",
        "name": "Cluely Peter",
        "slot": "right",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_cluely_blue.png"),
        "description": "Blue Cluely shirt Peter for the right track.",
    },
    {
        "id": "peter_dapital",
        "name": "Dapital Peter",
        "slot": "right",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_dapital_black.png"),
        "description": "Black Dapital outfit Peter for the right track.",
    },
]

# New Remix contracts may only select these two Stewie appearances.  The
# remaining legacy rows stay in CHARACTER_OPTIONS so already-created jobs can
# still render/retry with the exact asset they were authored against.
REMIX_SELECTABLE_STEWIE_IDS = frozenset({"stewie_clean", "stewie_nano"})

SUBTITLE_TEMPLATES = [
    {
        "id": "signal-yellow",
        "name": "Signal Yellow",
        "description": "Yellow short-form subtitle with dark outline.",
    },
    {
        "id": "studio-white",
        "name": "Studio White",
        "description": "White subtitle with softer motion.",
    },
    {
        "id": "arc-blue",
        "name": "Arc Blue",
        "description": "Ice-blue subtitle variant.",
    },
    {
        "id": "signal-yellow-boxed",
        "name": "Signal Yellow Boxed",
        "description": "Yellow subtitle with a translucent dark text box.",
    },
    {
        "id": "studio-white-boxed",
        "name": "Studio White Boxed",
        "description": "White subtitle with a translucent dark text box.",
    },
    {
        "id": "arc-blue-boxed",
        "name": "Arc Blue Boxed",
        "description": "Ice-blue subtitle with a translucent navy text box.",
    },
    {
        "id": "karaoke-yellow",
        "name": "Karaoke Yellow ✨",
        "description": "Word-by-word highlight group, Impact font, yellow active word.",
    },
    {
        "id": "karaoke-white",
        "name": "Karaoke White ✨",
        "description": "Word-by-word highlight group, Impact font, white active word.",
    },
    {
        "id": "karaoke-green",
        "name": "Karaoke Green ✨",
        "description": "Word-by-word highlight group, Impact font, green active word.",
    },
    {
        "id": "karaoke-solo-yellow",
        "name": "Solo Yellow 🔥 Large",
        "description": "One word at a time, large Impact font, yellow.",
    },
    {
        "id": "karaoke-solo-yellow-medium",
        "name": "Solo Yellow 🔥 Medium",
        "description": "One word at a time, medium Impact font, yellow.",
    },
    {
        "id": "karaoke-solo-yellow-small",
        "name": "Solo Yellow 🔥 Small",
        "description": "One word at a time, small Impact font, yellow.",
    },
    {
        "id": "karaoke-solo-white",
        "name": "Solo White 🔥",
        "description": "One word at a time, large Impact font, white.",
    },
    {
        "id": "karaoke-solo-green",
        "name": "Solo Green 🔥 Large",
        "description": "One word at a time, large Impact font, green.",
    },
    {
        "id": "karaoke-solo-green-medium",
        "name": "Solo Green 🔥 Medium",
        "description": "One word at a time, medium Impact font, green.",
    },
    {
        "id": "karaoke-solo-green-small",
        "name": "Solo Green 🔥 Small",
        "description": "One word at a time, small Impact font, green.",
    },
]

SUBTITLE_POSITIONS = [
    {"id": "safe", "name": "Safe lower-middle"},
    {"id": "bottom", "name": "Bottom"},
    {"id": "center", "name": "Center"},
    {"id": "none", "name": "No subtitles"},
]

DEFAULT_USER = {
    "id": "demo_user_01",
    "name": "Maya Chen",
    "email": "maya@videocoding.ai",
    "tier": "CREATOR",
    # Retained only for compatibility with the existing SQLite schema. Remix
    # generation is an internal service and never reads or charges this value.
    "credits": 0,
    "provider": "google",
    "billing_status": "ACTIVE",
    "plan_name": "Internal workspace",
    "renewal_label": "External API billing only",
}
