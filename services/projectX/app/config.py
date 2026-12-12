from __future__ import annotations

import os
from pathlib import Path


ROOT_DIR = Path(os.getenv("PROJECTX_ROOT_DIR", "").strip() or Path(__file__).resolve().parents[1])
APP_DIR = ROOT_DIR / "app"
SCRIPTS_DIR = ROOT_DIR / "scripts"
STATIC_DIR = ROOT_DIR / "static"
RUNTIME_DIR = ROOT_DIR / "runtime"
LOGS_DIR = RUNTIME_DIR / "logs"
UPLOADS_DIR = RUNTIME_DIR / "uploads"
RENDERS_DIR = RUNTIME_DIR / "renders"
RENDER_JOBS_DIR = RUNTIME_DIR / "render_jobs"
TASKS_DIR = RUNTIME_DIR / "tasks"
PLANS_DIR = RUNTIME_DIR / "plans"
PAGE_CAPTURES_DIR = RUNTIME_DIR / "page_captures"
PAGE_CLIPS_DIR = RUNTIME_DIR / "page_clips"
SEARCH_RESULTS_DIR = RUNTIME_DIR / "search_results"
VISUAL_DIRECTOR_DIR = RUNTIME_DIR / "visual_director"
GENERATED_VISUALS_DIR = RUNTIME_DIR / "generated_visuals"
REFERENCE_VIDEOS_DIR = RUNTIME_DIR / "reference_videos"
REFERENCE_TRANSCRIPTS_DIR = RUNTIME_DIR / "reference_transcripts"
REFERENCE_CLIPS_DIR = RUNTIME_DIR / "reference_clips"
REFERENCE_PRECISE_DIR = RUNTIME_DIR / "reference_precise"
SFX_DIR = RUNTIME_DIR / "sfx"
BACKGROUND_PREVIEWS_DIR = RUNTIME_DIR / "background_previews"
FISH_PREVIEWS_DIR = RUNTIME_DIR / "fish_previews"
VENDOR_DIR = ROOT_DIR.parents[1] / "vendor"
PIPELINE_ROOT = Path(os.getenv("MINECRAFT_PIPELINE_ROOT", VENDOR_DIR / "Minecraft"))
REPLICATE_ROOT = Path(os.getenv("REPLICATE_ROOT", VENDOR_DIR / "replicate"))
PROVEN_PIPELINE_ROOT = Path(os.getenv("PROVEN_PIPELINE_ROOT", VENDOR_DIR / "proven-video"))
PROVEN_RUNNER = PROVEN_PIPELINE_ROOT / "run_proven_pipeline.py"
CODEX_VIDEO_ROOT = Path(os.getenv("CODEX_VIDEO_ROOT_DIR", ROOT_DIR.parent / "video-worker"))
CODEX_ASR_PYTHON = Path(os.getenv("CODEX_ASR_PYTHON", CODEX_VIDEO_ROOT / ".venv-asr" / "bin" / "python"))
CODEX_ASR_SCRIPT = Path(os.getenv("CODEX_ASR_SCRIPT", CODEX_VIDEO_ROOT / "run_extract_subtitles_asr.py"))
LOCAL_BURN_SUBTITLES = APP_DIR / "subtitle_burner.py"
PROVEN_PLANNER_TEMPERATURE = 0.3
PROVEN_REVIEWER_TEMPERATURE = 0.0
PROVEN_DIRECTOR_MODE = "dual"
PROVEN_DIRECTOR_SAMPLE_EVERY_SEC = 1.0
PROVEN_DIRECTOR_CLIP_RADIUS_SEC = 0.9
PROVEN_DIRECTOR_MAX_WORKERS = 4
PROVEN_MAX_RISK_POINTS = 9
PROVEN_TIMELINE_CHUNK_SEC = 8.0

COMFLY_BASE_URL = "https://ai.comfly.chat/v1"
COMFLY_API_KEY_FILE = RUNTIME_DIR / "comfly_api_key.txt"
COMFLY_VEO_MODEL = "veo-3.1"
BRAVE_SEARCH_API_KEY_FILE = RUNTIME_DIR / "brave_search_api_key.txt"
SERPAPI_API_KEY_FILE = RUNTIME_DIR / "serpapi_api_key.txt"
SCREENSHOTAPI_TOKEN_FILE = RUNTIME_DIR / "screenshotapi_token.txt"
SUB2API_GEMINI_BASE_URL = os.getenv("SUB2API_GEMINI_BASE_URL", "http://127.0.0.1:18080")
SUB2API_GEMINI_API_KEY_FILE = RUNTIME_DIR / "sub2api_gemini_api_key.txt"
SUB2API_GEMINI_TEXT_MODEL = "gemini-3.1-pro-preview"
VECTORENGINE_BASE_URL = "https://api.vectorengine.ai/v1"
VECTORENGINE_API_KEY_FILE = RUNTIME_DIR / "vectorengine_api_key.txt"
VECTORENGINE_TEXT_MODEL = os.getenv("VECTORENGINE_TEXT_MODEL", "gemini-3.1-pro-preview")
COMFLY_TEXT_MODELS = tuple(
    model.strip()
    for model in os.getenv("COMFLY_TEXT_MODELS", "gemini-3.1-pro-preview,gemini-3-flash-preview,gemini-3.1-flash-lite-preview").split(",")
    if model.strip()
)
VECTORENGINE_TEXT_MODELS = tuple(
    model.strip()
    for model in os.getenv("VECTORENGINE_TEXT_MODELS", "gemini-3.1-pro-preview,gemini-3-flash-preview,gemini-3.1-flash-lite-preview").split(",")
    if model.strip()
)
VECTORENGINE_IMAGE_MODELS = tuple(
    model.strip()
    for model in os.getenv("VECTORENGINE_IMAGE_MODELS", "gpt-image-2,gemini-3.1-flash-image-preview").split(",")
    if model.strip()
)
VECTORENGINE_VIDEO_MODEL = os.getenv("VECTORENGINE_VIDEO_MODEL", "veo-3.1")
VECTORENGINE_VISION_MODEL = "gemini-3.1-pro-preview"
FISH_AUDIO_API_KEY_FILE = RUNTIME_DIR / "fish_audio_api_key.txt"
FISH_AUDIO_BASE_URL = "https://api.fish.audio/v1"
FISH_AUDIO_MODEL = "s2-pro"

CHARACTERS = [
    {
        "id": "stewie",
        "name": "Stewie",
        "slot": "left",
        "voice_id": "e91c4f5974f149478a35affe820d02ac",
        "role": "chaotic_reactor",
        "description": "Question-heavy left-track reactor.",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "stewie_nano_banana_model_test_transparent_v2.png"),
        "template_path": str(PIPELINE_ROOT / "character_assets" / "stewie_cutout_clean_transparent.png"),
    },
    {
        "id": "peter",
        "name": "Peter",
        "slot": "right",
        "voice_id": "b1d36a18f8d84bd59dead30474cbe3d7",
        "role": "authority",
        "description": "Right-track payoff and bridge voice.",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_nano_banana_model_test_transparent_v2.png"),
        "template_path": str(PIPELINE_ROOT / "character_refs" / "peter_ref_v3.png"),
    },
    {
        "id": "peter_hoodie",
        "name": "Peter (Hoodie)",
        "slot": "right",
        "voice_id": "b1d36a18f8d84bd59dead30474cbe3d7",
        "role": "authority",
        "description": "Peter in hoodie — right-track payoff voice.",
        "asset_path": os.getenv("PETER_HOODIE_ASSET_PATH", str(VENDOR_DIR / "media" / "images" / "IMG_0999-removebg-preview.png")),
        "template_path": str(PIPELINE_ROOT / "character_refs" / "peter_ref_v3.png"),
    },
    {
        "id": "peter_interviewcoder",
        "name": "InterviewCoder Peter",
        "slot": "right",
        "voice_id": "b1d36a18f8d84bd59dead30474cbe3d7",
        "role": "authority",
        "description": "Peter in the yellow InterviewCoder shirt.",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_interviewcoder_yellow_transparent.png"),
        "template_path": str(PIPELINE_ROOT / "character_refs" / "peter_ref_v3.png"),
    },
    {
        "id": "peter_levels_fyi",
        "name": "levels.fyi Peter",
        "slot": "right",
        "voice_id": "b1d36a18f8d84bd59dead30474cbe3d7",
        "role": "authority",
        "description": "Peter in the black levels.fyi hoodie.",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_levels_fyi_hoodie_transparent.png"),
        "template_path": str(PIPELINE_ROOT / "character_refs" / "peter_ref_v3.png"),
    },
    {
        "id": "peter_kled",
        "name": "KLED Peter",
        "slot": "right",
        "voice_id": "b1d36a18f8d84bd59dead30474cbe3d7",
        "role": "authority",
        "description": "Peter in the white KLED shirt.",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_kled_white_transparent.png"),
        "template_path": str(PIPELINE_ROOT / "character_refs" / "peter_ref_v3.png"),
    },
    {
        "id": "peter_cluely",
        "name": "Cluely Peter",
        "slot": "right",
        "voice_id": "b1d36a18f8d84bd59dead30474cbe3d7",
        "role": "authority",
        "description": "Peter in the blue Cluely shirt.",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_cluely_blue.png"),
        "template_path": str(PIPELINE_ROOT / "character_refs" / "peter_ref_v3.png"),
    },
    {
        "id": "peter_dapital",
        "name": "Dapital Peter",
        "slot": "right",
        "voice_id": "b1d36a18f8d84bd59dead30474cbe3d7",
        "role": "authority",
        "description": "Peter in the black Dapital outfit.",
        "asset_path": str(PIPELINE_ROOT / "character_assets" / "peter_dapital_black.png"),
        "template_path": str(PIPELINE_ROOT / "character_refs" / "peter_ref_v3.png"),
    },
]

VOICE_PROFILES = [
    {
        "id": "peter_classic",
        "speaker": "Peter",
        "name": "Classic Peter",
        "voice_id": "b1d36a18f8d84bd59dead30474cbe3d7",
        "description": "Default broad sitcom delivery with a warm payoff tone.",
    },
    {
        "id": "peter_gravel",
        "speaker": "Peter",
        "name": "Gravel Peter",
        "voice_id": "6a7ffdb16f624ba49b8aa17ff46bcfaf",
        "description": "Lower, heavier read for authority lines and blunt punchlines.",
    },
    {
        "id": "peter_fast",
        "speaker": "Peter",
        "name": "Fast Peter",
        "voice_id": "e34b4e061b874623a08f41e5c4fecfb9",
        "description": "Quicker, brighter delivery for ads, transitions, and setup lines.",
    },
    {
        "id": "peter_dry",
        "speaker": "Peter",
        "name": "Dry Peter",
        "voice_id": "5c4a35a82acc47f78cc8d205870f0797",
        "description": "Flatter deadpan read for skeptical explanations and understated jokes.",
    },
    {
        "id": "stewie_classic",
        "speaker": "Stewie",
        "name": "Classic Stewie",
        "voice_id": "e91c4f5974f149478a35affe820d02ac",
        "description": "Default sharp, question-heavy reactor voice.",
    },
    {
        "id": "stewie_snark",
        "speaker": "Stewie",
        "name": "Snark Stewie",
        "voice_id": "e39ad28e636c441ebe6a53b44cc0559e",
        "description": "More pointed and clipped for sarcasm, pushback, and fast reactions.",
    },
    {
        "id": "stewie_bright",
        "speaker": "Stewie",
        "name": "Bright Stewie",
        "voice_id": "e39ad28e636c441ebe6a53b44cc0559e",
        "description": "Higher-energy read for curious hooks and fast setup questions.",
    },
    {
        "id": "stewie_deadpan",
        "speaker": "Stewie",
        "name": "Deadpan Stewie",
        "voice_id": "e39ad28e636c441ebe6a53b44cc0559e",
        "description": "Drier skeptical delivery for understated reactions and corrections.",
    },
]

CHARACTER_LAYOUT = {
    "stewie": {"x": 12, "y": 806, "width": 252},
    "peter": {"x": 458, "y": 790, "width": 244},
}

PROJECT_MODES = [
    {"id": "growth", "name": "Growth Mode", "description": ""},
    {"id": "ad", "name": "Soft Ad", "description": ""},
]

SCENE_ENGINE_MODES = [
    {
        "id": "fast",
        "name": "Fast",
        "description": "LLM picks the best visual for each line.",
    },
    {
        "id": "ai",
        "name": "AI",
        "description": "Scene policy prefers realistic AI visuals, fake UI punchlines, and URL-first capture.",
    },
    {
        "id": "viral-ai",
        "name": "Viral AI",
        "description": "Experimental lane-aware AI sourcing using script critic metadata and tool-specific director queries.",
    },
    {
        "id": "max",
        "name": "Max",
        "description": "Uncapped creative director mode with tool capability planning, layered motion, and multi-candidate recipes.",
    },
]

INPUT_MODES = [
    {"id": "topic", "name": "Topic"},
    {"id": "script", "name": "Script"},
    {"id": "reference", "name": "Reference"},
]

STYLE_OPTIONS = [
    {"id": "educational", "name": "Educational"},
    {"id": "comedy", "name": "Comedy"},
    {"id": "story", "name": "Story"},
]

SUBTITLE_TEMPLATES = [
    {"id": "signal-yellow", "name": "Signal Yellow", "description": ""},
    {"id": "studio-white", "name": "Studio White", "description": ""},
    {"id": "arc-blue", "name": "Arc Blue", "description": ""},
    {"id": "signal-yellow-boxed", "name": "Signal Yellow Boxed", "description": ""},
    {"id": "studio-white-boxed", "name": "Studio White Boxed", "description": ""},
    {"id": "arc-blue-boxed", "name": "Arc Blue Boxed", "description": ""},
    {"id": "karaoke-solo-yellow-medium", "name": "Solo Yellow Medium", "description": ""},
    {"id": "karaoke-solo-yellow-small", "name": "Solo Yellow Small", "description": ""},
    {"id": "karaoke-solo-green-medium", "name": "Solo Green Medium", "description": ""},
    {"id": "karaoke-solo-green-small", "name": "Solo Green Small", "description": ""},
    {"id": "karaoke-solo-yellow", "name": "Solo Yellow", "description": ""},
    {"id": "karaoke-solo-white", "name": "Solo White", "description": ""},
    {"id": "karaoke-solo-green", "name": "Solo Green", "description": ""},
    {"id": "karaoke-yellow", "name": "Karaoke Yellow", "description": ""},
    {"id": "karaoke-white", "name": "Karaoke White", "description": ""},
    {"id": "karaoke-green", "name": "Karaoke Green", "description": ""},
]

SUBTITLE_POSITIONS = [
    {"id": "safe", "name": "Safe lower-middle"},
    {"id": "bottom", "name": "Bottom"},
    {"id": "center", "name": "Center"},
    {"id": "none", "name": "No subtitles"},
]

DURATION_OPTIONS = [
    {"id": "auto", "name": "Auto", "seconds": 0},
    {"id": "30", "name": "30s", "seconds": 30},
    {"id": "45", "name": "45s", "seconds": 45},
    {"id": "60", "name": "60s", "seconds": 60},
]

SEARCH_PROVIDERS = [
    {"id": "pexels_photo", "name": "Pexels Photos"},
    {"id": "pexels_video", "name": "Pexels Videos"},
    {"id": "brave_image_search", "name": "Brave Image Search"},
    {"id": "serpapi_bing_images", "name": "SerpApi Bing Images"},
    {"id": "gpt_search", "name": "GPT Search"},
    {"id": "doubao_search", "name": "Doubao Search"},
    {"id": "page_capture", "name": "Page Capture"},
]

SEARCH_MODES = [
    {"id": "mixed", "name": "Mixed"},
    {"id": "image-first", "name": "Image First"},
    {"id": "web-first", "name": "Web First"},
]

BACKGROUND_VIDEOS = [
    os.getenv("BACKGROUND_VIDEO_1", str(VENDOR_DIR / "media" / "backgrounds" / "100.mp4")),
    os.getenv("BACKGROUND_VIDEO_2", str(VENDOR_DIR / "media" / "backgrounds" / "14.mp4")),
    os.getenv("BACKGROUND_VIDEO_3", str(VENDOR_DIR / "media" / "backgrounds" / "104.mp4")),
]

SFX_PROVIDER_HINTS = {
    "replicate_root": str(REPLICATE_ROOT),
    "elevenlabs_provider_file": str(REPLICATE_ROOT / "replicate_cli" / "providers.py"),
}

DEFAULT_SFX_MAP = {
    "curiosity hook": "short tension rise",
    "deepen curiosity": "soft impact hit",
    "ask the real question": "tiny question pop",
    "prompt explanation": "tiny question pop",
    "explain the shift": "subtle reveal whoosh",
    "deliver the insight": "clean digital lift",
    "natural bridge reaction": "light pop",
    "natural product bridge": "light pop",
    "soft product mention": "soft tech ping",
    "close with CTA": "clean confirm click",
}


def load_secret(path: Path) -> str:
    if path.exists():
        return path.read_text(encoding="utf-8").strip()
    return ""
