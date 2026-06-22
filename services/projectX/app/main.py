from __future__ import annotations

import json
import logging
import math
import os
import hmac
import ipaddress
import re
import sqlite3
import subprocess
import shutil
import threading
import time
import uuid
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .asset_ingest import RemoteAssetError, import_url_asset as ingest_url_asset
from .comfly_client import ComflyError, chat_completion, extract_text
from .asset_search import AssetSearchError, search_asset_ideas
from .config import (
    BACKGROUND_VIDEOS,
    BACKGROUND_PREVIEWS_DIR,
    CHARACTERS,
    DURATION_OPTIONS,
    FISH_PREVIEWS_DIR,
    GENERATED_VISUALS_DIR,
    INPUT_MODES,
    LOGS_DIR,
    PAGE_CAPTURES_DIR,
    PAGE_CLIPS_DIR,
    PROJECT_MODES,
    PLANS_DIR,
    SCENE_ENGINE_MODES,
    RENDER_JOBS_DIR,
    RUNTIME_DIR,
    TASKS_DIR,
    REFERENCE_CLIPS_DIR,
    SEARCH_MODES,
    SEARCH_PROVIDERS,
    SFX_PROVIDER_HINTS,
    ROOT_DIR,
    STATIC_DIR,
    STYLE_OPTIONS,
    SUB2API_GEMINI_TEXT_MODEL,
    SUBTITLE_POSITIONS,
    SUBTITLE_TEMPLATES,
    UPLOADS_DIR,
    VOICE_PROFILES,
    COMFLY_TEXT_MODELS,
    CODEX_VIDEO_ROOT,
    VECTORENGINE_TEXT_MODEL,
    VECTORENGINE_TEXT_MODELS,
)
from .fish_audio import FishAudioError, synthesize_preview
from .page_capture import PageCaptureError, capture_page_clip, capture_page_screenshot, render_page_clip
from .media_plan import build_media_plan
from .generated_visuals import GeneratedVisualError, generate_ai_scene_image, generate_veo_scene_clip
from .render_pipeline import (
    _estimate_scene_duration,
    build_audio_plan,
    render_mvp_video,
    variant_subtitle_position,
    variant_subtitle_template,
)
from .reference_video import ReferenceVideoError, run_reference_pipeline
from .tenor_client import TenorError, download_tenor_asset
from .url_safety import PublicUrlError, validate_public_http_url
from .vectorengine_client import VectorEngineError
from .vectorengine_client import chat_completion as vector_chat_completion
from .script_critic import annotate_plan_with_viral_metadata, parse_director_script
from .viral_intelligence import build_viral_strategy_prompt
from .visual_director import VisualDirectorError, run_visual_director
from .neural_virality import score_video_neural_virality

SCRIPT_EXAMPLES_DIR = RUNTIME_DIR / "script_examples"
AUTO_SOURCE_JOBS_DIR = RUNTIME_DIR / "auto_source_jobs"
SCRIPT_PLAN_HISTORY_DIR = RUNTIME_DIR / "script_plan_history"
SCRIPT_MODEL = "claude-sonnet-4-6"
SCRIPT_FALLBACK_MODEL = "gemini-3.1-pro-preview"
SCRIPT_COMPARE_MODEL = SUB2API_GEMINI_TEXT_MODEL
UPLOAD_ASSET_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".mov", ".webm"}
LOCAL_CORS_ORIGIN_REGEX = r"^https?://(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$"
STUDIO_ACCESS_TOKEN_ENV_VARS = ("PROJECTX_API_TOKEN", "STUDIO_WORKER_TOKEN")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("projectX")
LOG_FILE_PATH = LOGS_DIR / "app.log"


def _configure_file_logging() -> None:
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    root_logger = logging.getLogger()
    target = str(LOG_FILE_PATH)
    for handler in root_logger.handlers:
        if isinstance(handler, RotatingFileHandler) and getattr(handler, "baseFilename", "") == target:
            return
    file_handler = RotatingFileHandler(target, maxBytes=2_000_000, backupCount=5, encoding="utf-8")
    file_handler.setLevel(logging.INFO)
    file_handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s [%(name)s] %(message)s", datefmt="%Y-%m-%d %H:%M:%S"))
    root_logger.addHandler(file_handler)


def _truncate_for_log(value: str, limit: int = 180) -> str:
    text = " ".join(str(value or "").split()).strip()
    if len(text) <= limit:
        return text
    return text[: limit - 1] + "…"


def _safe_upload_asset_suffix(filename: str | None) -> str:
    suffix = Path(filename or "").suffix.lower()
    if suffix not in UPLOAD_ASSET_SUFFIXES:
        raise HTTPException(status_code=400, detail="Upload an image, GIF, or video asset.")
    return suffix


def _summarize_for_log(value: Any, *, depth: int = 0) -> Any:
    if depth >= 2:
        if isinstance(value, list):
            return f"<list len={len(value)}>"
        if isinstance(value, dict):
            return f"<dict keys={len(value)}>"
    if isinstance(value, dict):
        summary: dict[str, Any] = {}
        items = list(value.items())
        for index, (key, item) in enumerate(items[:10]):
            if isinstance(item, list):
                summary[str(key)] = {
                    "len": len(item),
                    "sample": [_summarize_for_log(sample, depth=depth + 1) for sample in item[:2]],
                }
            else:
                summary[str(key)] = _summarize_for_log(item, depth=depth + 1)
        if len(items) > 10:
            summary["__extraKeys"] = len(items) - 10
        return summary
    if isinstance(value, list):
        return {
            "len": len(value),
            "sample": [_summarize_for_log(item, depth=depth + 1) for item in value[:3]],
        }
    if isinstance(value, str):
        return _truncate_for_log(value)
    return value


def _summarize_request_body(body: bytes, content_type: str) -> str:
    if not body:
        return "<empty>"
    if "application/json" not in content_type:
        return f"<{content_type or 'body'} {len(body)} bytes>"
    try:
        payload = json.loads(body.decode("utf-8"))
    except Exception:
        return f"<invalid-json {len(body)} bytes>"
    return json.dumps(_summarize_for_log(payload), ensure_ascii=False)


_configure_file_logging()


def _write_script_plan_history(request: BaseModel, *, used_model: str, raw_text: str, plan: dict[str, Any]) -> str:
    SCRIPT_PLAN_HISTORY_DIR.mkdir(parents=True, exist_ok=True)
    plan_id = f"script_plan_{int(time.time())}_{uuid.uuid4().hex[:8]}"
    payload = {
        "id": plan_id,
        "createdAt": time.time(),
        "request": request.model_dump(),
        "model": used_model,
        "raw": raw_text,
        "plan": plan,
        "sceneCount": len(list(plan.get("scenes") or [])),
    }
    (SCRIPT_PLAN_HISTORY_DIR / f"{plan_id}.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return plan_id


def _extract_chat_text(payload: dict[str, Any]) -> str:
    return extract_text(payload).strip()


def _looks_like_comfly_unavailable(exc: BaseException) -> bool:
    message = str(exc or "").lower()
    return any(
        marker in message
        for marker in (
            "timed out",
            "timeout",
            "request failed",
            "connection reset",
            "connection aborted",
            "temporarily",
            "http 500",
            "http 502",
            "http 503",
            "http 504",
        )
    )


def _script_chat_completion(
    *,
    messages: list[dict[str, Any]],
    temperature: float,
    timeout: float = 120,
    preferred_model: str | None = None,
    fallback_models: list[str] | None = None,
) -> tuple[dict[str, Any], str]:
    model_chain: list[str] = []
    primary_model = str(preferred_model or SCRIPT_MODEL).strip() or SCRIPT_MODEL
    model_chain.append(primary_model)
    default_fallbacks = list(fallback_models or ([] if preferred_model else list(COMFLY_TEXT_MODELS) + [SCRIPT_FALLBACK_MODEL]))
    for model in default_fallbacks:
        cleaned = str(model or "").strip()
        if cleaned and cleaned not in model_chain:
            model_chain.append(cleaned)

    last_exc: BaseException | None = None
    comfly_unavailable = False
    for model in model_chain:
        try:
            payload = chat_completion(
                model=model,
                messages=messages,
                temperature=temperature,
                timeout=timeout,
            )
            return payload, model
        except ComflyError as exc:
            last_exc = exc
            log.warning("script model %s failed: %s", model, exc)
            if _looks_like_comfly_unavailable(exc):
                comfly_unavailable = True
                break
    vector_chain: list[str] = []
    for model in list(VECTORENGINE_TEXT_MODELS or ()) + [VECTORENGINE_TEXT_MODEL, primary_model, SCRIPT_FALLBACK_MODEL]:
        cleaned = str(model or "").strip()
        if cleaned and cleaned not in vector_chain:
            vector_chain.append(cleaned)
    if comfly_unavailable or last_exc:
        for vector_model in vector_chain:
            try:
                payload = vector_chat_completion(
                    model=vector_model,
                    messages=messages,
                    temperature=temperature,
                    timeout=int(timeout),
                )
                return payload, f"vectorengine:{vector_model}"
            except VectorEngineError as exc:
                last_exc = exc
                log.warning("script vectorengine model %s failed: %s", vector_model, exc)
    raise ComflyError(str(last_exc or "Script model request failed."))


def _load_script_examples(max_examples: int = 3) -> str:
    """Load few-shot script examples from runtime/script_examples/ for the prompt."""
    if not SCRIPT_EXAMPLES_DIR.exists():
        return ""
    paths = list(SCRIPT_EXAMPLES_DIR.glob("*.json"))
    if not paths:
        return ""
    selected = sorted(paths, key=lambda item: item.stat().st_mtime, reverse=True)[: min(max_examples, len(paths))]
    examples: list[str] = []
    for path in selected:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        scenes = data.get("scenes") or []
        if not scenes:
            continue
        # topic_summary may come from raw_transcript if missing
        topic = data.get("topic_summary") or ""
        if not topic:
            raw = data.get("raw_transcript", "")
            topic = raw[:80] + "…" if len(raw) > 80 else raw
        hook = data.get("hook") or (scenes[0].get("line") or scenes[0].get("text", "")) if scenes else ""
        lines = [f"Topic: {topic}", f"Hook: {hook}"]
        for s in scenes:
            # handle both 'line' and 'text' field names
            dialogue = s.get("line") or s.get("text") or ""
            purpose = s.get("purpose") or ""
            lines.append(f"  [{s.get('speaker','?')}] {dialogue}  ({purpose})")
        if data.get("cta"):
            lines.append(f"CTA: {data['cta']}")
        if data.get("style_notes"):
            lines.append(f"Style: {data['style_notes']}")
        examples.append("\n".join(lines))
    if not examples:
        return ""
    joined = "\n\n---\n\n".join(examples)
    return f"\n\n--- VIRAL SCRIPT EXAMPLES (these are real viral videos with millions of views — study the hook style, Q&A rhythm, pacing, and how each line earns its place) ---\n\n{joined}\n\n--- END EXAMPLES ---"


def _duration_seconds_for_id(duration_id: str) -> int:
    for item in DURATION_OPTIONS:
        if str(item.get("id") or "") == str(duration_id or ""):
            return int(item.get("seconds") or 0)
    return 30


def _duration_instruction(duration_id: str, duration_seconds: int) -> str:
    if str(duration_id or "") == "auto" or duration_seconds <= 0:
        return (
            "Duration target: AUTO. Choose the length that serves the idea; usually 35-60 seconds. "
            "Do not underfill the video. Use enough scenes to complete the promise, especially for list-style topics."
        )
    return f"Duration target: {duration_seconds} seconds. Aim to land within 90-105% of this runtime, not far below it."


def _requested_list_count(source_text: str) -> int:
    text = str(source_text or "").lower()
    words = {
        "one": 1,
        "two": 2,
        "three": 3,
        "four": 4,
        "five": 5,
        "six": 6,
        "seven": 7,
        "eight": 8,
        "nine": 9,
        "ten": 10,
    }
    pattern = r"\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:free\s+)?(?:ai\s+)?(?:websites?|tools?|apps?|sites?)\b"
    match = re.search(pattern, text)
    if not match:
        return 0
    raw = str(match.group(1) or "")
    if raw.isdigit():
        return max(1, min(10, int(raw)))
    return words.get(raw, 0)


def _style_writing_instruction(style_id: str, *, duration_seconds: int | None = None) -> str:
    normalized = str(style_id or "educational").strip().lower()
    if normalized == "comedy":
        comic_turn_count = "at least 3" if (duration_seconds or 0) >= 45 else "at least 2"
        return f"""
Style mode: COMEDY.
- The script must still explain the topic clearly, but the entertainment comes from the truth being framed absurdly.
- Stewie should overreact, misunderstand, panic, or say the viewer's embarrassing quiet thought out loud.
- Peter should answer with dry, specific reveals that make Stewie's reaction funnier.
- Use misdirection, escalation, contrast, and callbacks. Do not write generic informative Q&A.
- Include {comic_turn_count} real comic turns across the script: setup, reversal, punchline, or callback.
- Mark comedic beats in purpose with words like "comedy setup", "punchline", "reaction", or "callback" so the visual director can support them.
- Avoid random memes, corny internet slang, and fake facts. The joke must come from a real insight.
""".strip()
    if normalized == "story":
        return """
Style mode: STORY.
- Build a clear mini-arc: curiosity, complication, reveal, payoff.
- Every scene should move the tension forward. Avoid list-like explanation unless the topic requires it.
- Peter's reveals should feel like plot turns, not encyclopedia answers.
""".strip()
    return """
Style mode: EDUCATIONAL.
- Prioritize clarity, credible proof, and a strong reveal cadence.
- Keep the script useful without becoming flat or lecture-like.
""".strip()


def _build_script_plan_prompt(
    request: Any,
    *,
    source_text: str,
    ad_brief: Any,
    wants_ad: bool,
    duration_seconds: int,
    requested_count: int,
) -> str:
    list_count_block = (
        f"""- The user explicitly asked for {requested_count} tools/sites/apps. The script must include exactly {requested_count} distinct named recommendations.
- Each recommendation needs its own Peter reveal scene.
- For each recommendation scene, set sceneIntent.intent to PRODUCT_DEMO, put the exact product name in sceneIntent.entities, and include sceneIntent.url only if you know the official URL.
- The visual for each recommendation should ask for the official homepage/product page screenshot, not a generic metaphor."""
        if requested_count
        else "- If the topic asks for named products/sites/tools, every named recommendation scene must include sceneIntent.entities with the exact product name and should be PRODUCT_DEMO."
    )
    ad_mode_block = (
        f"""- Ad mode is ON. This is a soft ad — the video topic and the product must feel like they belong together naturally.
- The video content should make the viewer feel a pain point or curiosity that the product directly solves. By the time the CTA arrives, the viewer should feel like the product is the obvious next step — not an interruption.
- The final 1-2 scenes bridge naturally from the topic into the product. The CTA must feel earned, not bolted on.
- bridge.enabled must be true.
- Product name: {ad_brief.productName}
- Product summary: {ad_brief.productSummary}
- Product URL: {ad_brief.productUrl}
- Target audience: {ad_brief.targetAudience}
- CTA: {ad_brief.ctaText}"""
        if wants_ad
        else "- Ad mode is OFF. bridge.enabled must be false. Do NOT add any CTA scene, product mention, or promotional content of any kind."
    )
    script_examples_block = _load_script_examples(max_examples=6)
    viral_strategy_block = build_viral_strategy_prompt()
    style_instruction = _style_writing_instruction(request.styleId, duration_seconds=duration_seconds)
    return f"""
You are writing a short-form viral dialogue video script for TikTok/Reels.{script_examples_block}

{viral_strategy_block}

Return strict JSON with keys:
- hooks: exactly 3 distinct string hook options
- scenes: array of objects with keys speaker, purpose, line, visual, sceneIntent
- bridge: object with keys enabled, text, cta
- notes: string[]

Each scene's sceneIntent is an object with these keys:
- intent: one of PROOF, REACTION, PRODUCT_DEMO, CONCEPT, BRAND_FOCUS, BRAND_COMPARE, TRANSITION, CTA
- visual_need: a concrete, filmable visual description (e.g. "a bar chart showing Google vs Amazon salary bands" NOT "compensation data"). NEVER use abstract nouns — describe what the camera would literally see.
- evidence_need: "high" | "medium" | "low"
- entities: array of company/brand/product names mentioned in the scene (e.g. ["Google", "Meta"])

YOUR GOAL: Write a script that feels like the viral examples above — study how they open, how they build curiosity, how they land the payoff, and how long each one runs. Let the examples teach you the style; do not impose your own length or pacing rules.

Character dynamics — this is the engine of the whole video:
- Stewie IS the viewer. His lines voice exactly what the viewer is thinking but hasn't articulated yet. When Stewie speaks, the viewer nods and thinks "yes, that's my question."
- Peter delivers the reveal. Every Peter line should make Stewie (and the viewer) feel a small shock of "wait, I didn't know that" or "I never thought of it that way." Peter never just answers — he reframes.
- The tension between them drives the video. Stewie pulls, Peter surprises. If Peter's line doesn't change how Stewie (and the viewer) sees something, it's a weak line.
- Stewie asks the naive/setup questions. Peter should not ask obvious setup questions that the viewer would ask; Peter's job is reveal, reframe, explain, and land the payoff.
- Stewie opens with a hook that sounds like something you'd say to a friend — specific, a little provocative, makes stopping feel stupid.
- Use exact speaker names: "Stewie" or "Peter" only. Peter must deliver reveals, product explanation, and CTA. Stewie asks viewer questions.
- In ad mode, include an explicit final CTA scene in scenes, not only in bridge. The final CTA line must tell the viewer exactly what to do.
- Avoid vulgar/sexualized slang. Do not use "raw-dogging" or similar phrasing.
- Do not invent fake warning popups, fake enforcement messages, fake terms-of-service screens, or fake company policies unless the user explicitly asked for satire or fictional UI.

Style: {request.styleId}
{style_instruction}
{_duration_instruction(request.durationId, duration_seconds)}
Input mode: {request.inputMode}
Topic/script: {source_text}

- The first 2 scenes must pull viewers in with curiosity — make them feel they'd be stupid to scroll away.
- Scene 1 is the hook. Its line and visual must be designed for retention first: specific, surprising, and visually matched to the premise. Do not waste Scene 1 on setup.
- Cover the core idea fully but trust the viewer's intelligence — don't over-explain.
- Do not under-deliver the requested format. If the user asks for a list, count the items and fulfill the count.
- Product/site/tool reveal scenes must give the visual director a real product entity. If you know the official URL, include it in sceneIntent.url.
- CRITICAL: Every single line must be deliverable in one breath — short enough to speak naturally in 2–4 seconds. If a thought needs more than one breath, it is TWO scenes, not one. No walls of text. No multi-sentence lines. One punch per scene.
- CRITICAL: Do not invent risky technical fixes, registry edits, terminal commands, or obscure setting names just to make the hook stronger.
- For Windows ping/bandwidth topics, prefer normal Settings UI such as Delivery Optimization or Windows Update bandwidth settings. Do not suggest registry edits, Nagle/TCP tweaks, adapter-driver properties, BIOS, terminal, or PowerShell unless the user explicitly requests advanced networking.
- For hidden-setting, privacy, cloud-cost, or technical-fix topics, include one proof scene with a verifiable UI/path/official concept before giving the fix.
- If the fix is a real setting, the visual must name the actual user-facing UI path or product screen. If you are not sure, say the safer visible setting instead of a registry hack.
{list_count_block}
{ad_mode_block}
""".strip()


def _sanitize_plan_shape(plan: dict[str, Any], *, wants_ad: bool) -> dict[str, Any]:
    hooks = [str(item or "").strip() for item in list(plan.get("hooks") or []) if str(item or "").strip()][:3]
    sanitized_scenes: list[dict[str, Any]] = []
    for raw_scene in list(plan.get("scenes") or []):
        if not isinstance(raw_scene, dict):
            continue
        line = str(raw_scene.get("line") or "").strip()
        if not line:
            continue
        line = line.replace("raw-dogging", "going into").replace("Raw-dogging", "Going into")
        purpose_raw = str(raw_scene.get("purpose") or "").strip()
        purpose = re.sub(r"^\s*(?:peter|stewie)\s*[·:\-]\s*", "", purpose_raw, flags=re.IGNORECASE).strip()
        intent_raw = ""
        scene_intent = raw_scene.get("sceneIntent")
        if isinstance(scene_intent, dict):
            intent_raw = str(scene_intent.get("intent") or "").strip().upper()
        speaker_raw = str(raw_scene.get("speaker") or "").strip().lower()
        purpose_lower = purpose_raw.lower()
        if "peter" in purpose_lower:
            speaker = "Peter"
        elif "stewie" in purpose_lower:
            speaker = "Stewie"
        elif line.endswith("?") or any(token in purpose_lower for token in ("ask", "question", "curiosity", "demand", "clarify")):
            speaker = "Stewie"
        elif intent_raw in {"PRODUCT_DEMO", "CTA"}:
            speaker = "Peter"
        elif any(token in purpose_lower for token in ("reveal", "reframe", "explain", "validate", "introduce product", "solution", "payoff", "cta")):
            speaker = "Peter"
        else:
            speaker = "Peter" if "peter" in speaker_raw else ("Stewie" if "stewie" in speaker_raw else "Peter")
        scene = {
            "speaker": speaker,
            "purpose": purpose or "deliver the insight",
            "line": line,
            "visual": str(raw_scene.get("visual") or "").strip(),
        }
        if isinstance(scene_intent, dict):
            intent_url = str(
                scene_intent.get("url")
                or scene_intent.get("officialUrl")
                or scene_intent.get("productUrl")
                or scene_intent.get("sourceUrl")
                or ""
            ).strip()
            scene["sceneIntent"] = {
                "intent": str(scene_intent.get("intent") or "").strip(),
                "visual_need": str(scene_intent.get("visual_need") or "").strip(),
                "evidence_need": str(scene_intent.get("evidence_need") or "").strip() or "medium",
                "entities": [
                    str(item).strip()
                    for item in list(scene_intent.get("entities") or [])
                    if str(item).strip()
                ],
            }
            if intent_url:
                scene["sceneIntent"]["url"] = intent_url
        for key in ("delivery", "viralLane", "scenePurpose", "evidenceStrength", "directorQueries", "scriptCritic"):
            value = raw_scene.get(key)
            if value not in (None, "", [], {}):
                scene[key] = value
        sanitized_scenes.append(scene)
    bridge = plan.get("bridge")
    if not isinstance(bridge, dict):
        bridge = {"enabled": wants_ad, "text": "", "cta": ""}
    notes = [str(item or "").strip() for item in list(plan.get("notes") or []) if str(item or "").strip()]
    return {
        "hooks": hooks[:3],
        "scenes": sanitized_scenes,
        "bridge": bridge,
        "notes": notes[:10],
    }


def _scene_looks_like_cta(scene: dict[str, Any]) -> bool:
    blob = " ".join(
        [
            str(scene.get("purpose") or ""),
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str((scene.get("sceneIntent") or {}).get("intent") or "") if isinstance(scene.get("sceneIntent"), dict) else "",
        ]
    ).lower()
    return any(token in blob for token in ("cta", "comment ", "link", "try ", "download", "sign up", "get started"))


def _enforce_ad_plan_contract(plan: dict[str, Any], ad_brief: Any) -> dict[str, Any]:
    product_name = str(getattr(ad_brief, "productName", "") or "").strip()
    if not product_name:
        return plan
    cta_text = str(getattr(ad_brief, "ctaText", "") or "").strip() or f"Comment for the {product_name} link."
    bridge = plan.get("bridge") if isinstance(plan.get("bridge"), dict) else {}
    bridge["enabled"] = True
    bridge["text"] = str(bridge.get("text") or "").strip() or f"That is why {product_name} belongs in the workflow."
    bridge["cta"] = str(bridge.get("cta") or "").strip() or cta_text
    plan["bridge"] = bridge

    scenes = list(plan.get("scenes") or [])
    if not any(_scene_looks_like_cta(scene) for scene in scenes):
        scenes.append(
            {
                "speaker": "Peter",
                "purpose": "CTA",
                "line": cta_text,
                "visual": f"Screen recording of the {product_name} website homepage with the main call-to-action visible.",
                "sceneIntent": {
                    "intent": "CTA",
                    "visual_need": f"A real webpage clip of the {product_name} homepage CTA.",
                    "evidence_need": "medium",
                    "entities": [product_name],
                    "url": str(getattr(ad_brief, "productUrl", "") or "").strip(),
                },
            }
        )
    plan["scenes"] = scenes
    return plan


def _scene_limit_for_duration(duration_seconds: int, *, wants_ad: bool) -> int:
    base = max(6, math.floor(duration_seconds / 4.7))
    if wants_ad:
        base += 2
    return min(base, 16)


def _estimated_plan_duration(plan: dict[str, Any]) -> float:
    total = 0.0
    for scene in list(plan.get("scenes") or []):
        total += _estimate_scene_duration(str((scene or {}).get("line") or ""))
    return round(total, 2)


def _needs_plan_compression(plan: dict[str, Any], *, duration_seconds: int, wants_ad: bool) -> bool:
    if duration_seconds <= 0:
        return False
    scenes = list(plan.get("scenes") or [])
    if not scenes:
        return False
    estimated_duration = _estimated_plan_duration(plan)
    if len(scenes) > _scene_limit_for_duration(duration_seconds, wants_ad=wants_ad):
        return True
    return estimated_duration > duration_seconds * 1.08


def _compress_plan_to_duration(
    *,
    plan: dict[str, Any],
    duration_seconds: int,
    style_id: str,
    wants_ad: bool,
    ad_brief: AdBrief,
) -> dict[str, Any]:
    max_scenes = _scene_limit_for_duration(duration_seconds, wants_ad=wants_ad)
    estimated_duration = _estimated_plan_duration(plan)
    ad_mode_block = (
        f"""- Ad mode is ON. This is a soft ad — the video topic and the product must feel like they belong together naturally.
- The video content should make the viewer feel a pain point or curiosity that the product directly solves. By the time the CTA arrives, the viewer should feel like the product is the obvious next step — not an interruption.
- The final 1-2 scenes bridge naturally from the topic into the product. The CTA must feel earned, not bolted on.
- bridge.enabled must be true.
- Product name: {ad_brief.productName}
- Product summary: {ad_brief.productSummary}
- Product URL: {ad_brief.productUrl}
- Target audience: {ad_brief.targetAudience}
- CTA: {ad_brief.ctaText}"""
        if wants_ad
        else "- Ad mode is OFF. bridge.enabled must be false. Do NOT add any CTA scene, product mention, or promotional content of any kind."
    )
    style_instruction = _style_writing_instruction(style_id, duration_seconds=duration_seconds)

    prompt = f"""
You are compressing a short-form dialogue plan so it actually fits the target runtime.

Return strict JSON with keys:
- hooks: string[]
- scenes: array of objects with keys speaker, purpose, line, visual
- bridge: object with keys enabled, text, cta
- notes: string[]

Rules:
- Target runtime: {duration_seconds} seconds
- Estimated current runtime: {estimated_duration} seconds
- Maximum scenes allowed: {max_scenes}
- Style: {style_id}
{style_instruction}
- Stewie asks the viewer-aligned questions. Peter delivers reveals, explanations, product demos, and CTA.
- If a line is a question, prefer Stewie unless the original plan explicitly makes Peter the speaker for a specific reason.
- Keep the strongest hook, the core insight, the most important numbers, and the product bridge.
- Delete lower-value reaction beats before shortening core insight beats.
- If style is comedy, preserve the strongest punchlines/callbacks unless they break the core topic.
- Every line must be one breath and naturally speakable in 2–4 seconds.
- Prefer 6-10 words per line unless a number-heavy beat absolutely needs more.
- No line should contain more than one core idea.
- Keep the product bridge natural, not salesy.
- If ad mode is on, preserve the product relevance and CTA.
- Your output must fit at or below the runtime target when spoken naturally.
- Return only JSON.

Current plan:
{json.dumps(plan, ensure_ascii=False, indent=2)}
""".strip()
    payload, _used_model = _script_chat_completion(
        messages=[
            {"role": "system", "content": "You compress dialogue plans to fit a target runtime and obey JSON output exactly."},
            {"role": "user", "content": prompt},
        ],
        temperature=0.2,
    )
    raw_text = _extract_chat_text(payload).strip()
    if raw_text.startswith("```"):
        raw_text = raw_text.strip("`")
        raw_text = raw_text.replace("json", "", 1).strip()
    compressed = json.loads(raw_text)
    compressed = _sanitize_plan_shape(compressed, wants_ad=wants_ad)
    bridge = compressed.get("bridge")
    if not isinstance(bridge, dict):
        bridge = {"enabled": wants_ad, "text": "", "cta": ""}
        compressed["bridge"] = bridge
    if wants_ad:
        bridge["enabled"] = True
        bridge["text"] = str(bridge.get("text") or "").strip() or f"Shift from the topic pain into why {ad_brief.productName.strip()} is relevant."
        bridge["cta"] = str(bridge.get("cta") or "").strip() or ad_brief.ctaText.strip() or f"Try {ad_brief.productName.strip()}."
    compressed["notes"] = [*list(compressed.get("notes") or []), f"Compressed automatically to fit the {duration_seconds}s runtime target."][:10]
    return compressed


def _critic_has_blocking_issues(critic: dict[str, Any] | None) -> bool:
    if not isinstance(critic, dict):
        return False
    if list(critic.get("blockingIssues") or []):
        return True
    try:
        return int(critic.get("score") or 0) < 60
    except (TypeError, ValueError):
        return False


def _targeted_repair_plan_with_critic(
    *,
    plan: dict[str, Any],
    critic: dict[str, Any],
    request: "ScriptPlanRequest",
    source_text: str,
    ad_brief: "AdBrief",
    wants_ad: bool,
    duration_seconds: int,
) -> tuple[dict[str, Any], str, str]:
    issues = {
        "blockingIssues": list(critic.get("blockingIssues") or []),
        "lineIssues": list(critic.get("lineIssues") or [])[:8],
        "visualIssues": list(critic.get("visualIssues") or [])[:8],
        "strengths": list(critic.get("strengths") or []),
        "score": critic.get("score"),
        "summary": critic.get("summary"),
    }
    prompt = f"""
You are repairing a short-form dialogue plan using a structured critic report.

Return strict JSON with keys:
- hooks: string[]
- scenes: array of objects with keys speaker, purpose, line, visual, and optional sceneIntent
- bridge: object with keys enabled, text, cta
- notes: string[]

Rules:
- This is a TARGETED REPAIR, not a full rewrite.
- Preserve every scene that is not affected by the listed issues unless a tiny wording change is needed for continuity.
- Fix every blockingIssue.
- For lineIssues, shorten/split only the specific scene(s) listed.
- For visualIssues, improve the visual direction and keep the spoken line unless the spoken line is the problem.
- Do not invent risky technical fixes, registry edits, terminal commands, fake product claims, or fake metrics.
- Do not replace one risky fix with another obscure networking/driver tweak. For Windows ping/bandwidth topics, prefer normal Settings UI such as Delivery Optimization or Windows Update bandwidth settings unless the user explicitly asks for advanced networking.
- Hidden-setting/fix topics need a verifiable UI/path/proof scene before the fix.
- Keep Peter/Stewie dialogue natural and short: one idea per line, 2-4 seconds when spoken.
- Target runtime: {_duration_instruction(request.durationId, duration_seconds)}
- Style: {request.styleId}
- Input mode: {request.inputMode}
- Source topic/script: {source_text[:4000]}

Ad mode:
{json.dumps(ad_brief.model_dump(), ensure_ascii=False, indent=2) if wants_ad else "OFF"}

Structured critic report:
{json.dumps(issues, ensure_ascii=False, indent=2)}

Current plan:
{json.dumps(plan, ensure_ascii=False, indent=2)}
""".strip()
    payload, used_model = _script_chat_completion(
        messages=[
            {"role": "system", "content": "You perform targeted repairs on JSON video scripts and preserve unaffected scenes."},
            {"role": "user", "content": prompt},
        ],
        temperature=0.25,
    )
    raw_text = _extract_chat_text(payload).strip()
    cleaned = raw_text
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`")
        cleaned = cleaned.replace("json", "", 1).strip()
    repaired = json.loads(cleaned)
    repaired = _sanitize_plan_shape(repaired, wants_ad=wants_ad)
    bridge = repaired.get("bridge")
    if not isinstance(bridge, dict):
        repaired["bridge"] = {"enabled": wants_ad, "text": "", "cta": ""}
    if wants_ad:
        repaired = _enforce_ad_plan_contract(repaired, ad_brief)
    else:
        repaired["bridge"]["enabled"] = False
    repaired["notes"] = [
        *list(repaired.get("notes") or []),
        "Targeted repair applied from structured critic issues.",
    ][:12]
    return repaired, used_model, raw_text


class AdBrief(BaseModel):
    productName: str = ""
    productSummary: str = ""
    productUrl: str = ""
    targetAudience: str = ""
    ctaText: str = ""
    assetIds: list[str] = []


class ScriptPlanRequest(BaseModel):
    inputMode: str
    topic: str = ""
    scriptText: str = ""
    projectMode: str = "growth"
    styleId: str = "educational"
    durationId: str = "30"
    scriptIntent: str = "auto"
    adBrief: AdBrief | None = None


class ReferencePlanRequest(BaseModel):
    sourceUrl: str = ""
    referenceAssetId: str = ""
    assets: list[dict[str, Any]] = []
    projectMode: str = "growth"
    styleId: str = "educational"
    durationId: str = "30"
    adBrief: AdBrief | None = None


class TtsPreviewRequest(BaseModel):
    characterId: str = ""
    voice_id: str = ""
    text: str
    speed: float | None = None


class RenderRequest(BaseModel):
    plan: dict[str, Any]
    backgroundIndex: int = 0
    assets: list[dict[str, Any]] = []
    adBrief: dict[str, Any] | None = None
    projectMode: str = "growth"
    sceneMedia: list[dict[str, Any]] = []
    directorQa: dict[str, Any] | None = None
    forceRenderWeak: bool = False
    subtitleTemplateId: str = "signal-yellow"
    subtitlePosition: str = "center"
    referenceAudioMode: str = "paced"  # "free" | "paced" | "original"
    characterId: str = "peter"  # which peter variant to use
    scriptInputMode: str = "topic"
    ttsSettings: dict[str, Any] = {}
    soundEffectsEnabled: bool = True


class NeuralScoreRequest(BaseModel):
    videoPath: str
    script: str = ""
    plan: dict[str, Any] | None = None
    metadata: dict[str, Any] = {}


class BatchTaskVariantsRequest(BaseModel):
    count: int = 3
    subtitleTemplateId: str = ""
    subtitlePosition: str = ""


def _find_asset_in_codex_editor_states(asset_id: str) -> dict[str, Any] | None:
    if not asset_id:
        return None
    db_path = CODEX_VIDEO_ROOT / ".runtime" / "codex_video.sqlite"
    if not db_path.exists():
        return None
    try:
        with sqlite3.connect(str(db_path)) as conn:
            rows = conn.execute(
                "select editor_state_json from jobs where editor_state_json like ? order by updated_at desc limit 20",
                (f"%{asset_id}%",),
            ).fetchall()
    except Exception as exc:
        log.warning("render asset recovery skipped: %s", exc)
        return None
    for (raw_state,) in rows:
        try:
            state = json.loads(raw_state or "{}")
        except Exception:
            continue
        for asset in list(state.get("assets") or []):
            if isinstance(asset, dict) and str(asset.get("id") or "") == asset_id:
                return dict(asset)
    return None


def _find_asset_in_projectx_media_plans(asset_id: str) -> dict[str, Any] | None:
    if not asset_id:
        return None
    for path in sorted(PLANS_DIR.glob("*_media_plan.json"), key=lambda item: item.stat().st_mtime, reverse=True)[:100]:
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        for media in list(payload.get("sceneMedia") or []):
            if not isinstance(media, dict) or str(media.get("assetId") or "") != asset_id:
                continue
            local_path = str(media.get("path") or "").strip()
            if local_path and Path(local_path).exists():
                return {
                    "id": asset_id,
                    "filename": str(media.get("label") or Path(local_path).name),
                    "mediaType": str(media.get("mediaType") or ("video/mp4" if Path(local_path).suffix.lower() in {".mp4", ".mov", ".webm", ".m4v"} else "image/png")),
                    "path": local_path,
                    "url": str(media.get("thumbUrl") or ""),
                    "previewImageUrl": str(media.get("thumbUrl") or ""),
                    "directorPlacement": str(media.get("placement") or ""),
                    "motionTreatment": media.get("motionTreatment") or "gentle-push",
                    "directorStrategy": media.get("directorStrategy") or "",
                    "directorReason": media.get("directorReason") or "",
                    "directorJudge": media.get("directorJudge") or "",
                    "greenScreen": bool(media.get("greenScreen")),
                    "useSourceWindow": bool(media.get("useSourceWindow")),
                    "sourceStart": media.get("sourceStart"),
                    "sourceEnd": media.get("sourceEnd"),
                }
        for asset in list(payload.get("resolvedAssets") or []):
            if isinstance(asset, dict) and str(asset.get("id") or "") == asset_id:
                return dict(asset)
    return None


def _recover_missing_scene_media_assets(request: RenderRequest) -> None:
    existing = {str(asset.get("id") or "").strip() for asset in request.assets if isinstance(asset, dict)}
    recovered: list[dict[str, Any]] = []
    for item in request.sceneMedia:
        if not isinstance(item, dict):
            continue
        asset_id = str(item.get("assetId") or "").strip()
        if not asset_id or asset_id in existing:
            continue
        asset = _find_asset_in_codex_editor_states(asset_id) or _find_asset_in_projectx_media_plans(asset_id)
        if asset:
            recovered.append(asset)
            existing.add(asset_id)
    if recovered:
        request.assets = [*request.assets, *recovered]
        log.info("Recovered %d missing render assets from Remix editor state.", len(recovered))


def _asset_from_plan_scene(scene: dict[str, Any] | None, asset_id: str) -> dict[str, Any] | None:
    if not isinstance(scene, dict):
        return None
    raw_asset = scene.get("asset")
    if not isinstance(raw_asset, dict):
        return None
    url = str(raw_asset.get("url") or raw_asset.get("previewImageUrl") or raw_asset.get("thumb") or "").strip()
    if not url:
        return None
    label = str(raw_asset.get("label") or raw_asset.get("filename") or "Scene asset")
    media_type = str(raw_asset.get("mediaType") or raw_asset.get("type") or "")
    if not media_type or media_type == "file":
        suffix = Path(url.split("?", 1)[0]).suffix.lower()
        media_type = "video/mp4" if suffix in {".mp4", ".mov", ".webm", ".m4v"} else "image/png"
    return {
        "id": asset_id,
        "filename": label,
        "label": label,
        "mediaType": media_type,
        "type": media_type,
        "url": url,
        "previewImageUrl": str(raw_asset.get("previewImageUrl") or raw_asset.get("thumb") or url),
        "directorPlacement": str(raw_asset.get("directorPlacement") or ""),
        "motionTreatment": raw_asset.get("motionTreatment") or "gentle-push",
    }


def _repair_scene_media_for_render(request: RenderRequest) -> list[str]:
    _recover_missing_scene_media_assets(request)
    asset_ids = {str(asset.get("id") or "").strip() for asset in request.assets if isinstance(asset, dict)}
    warnings: list[str] = []
    sanitized_scene_media: list[dict[str, Any]] = []
    scenes = list((request.plan or {}).get("scenes") or [])
    for item in request.sceneMedia:
        if not isinstance(item, dict):
            continue
        asset_id = str(item.get("assetId") or "").strip()
        if not asset_id:
            sanitized_scene_media.append(item)
            continue
        if asset_id not in asset_ids:
            scene_number = int(item.get("sceneIndex") or 0) + 1
            scene = scenes[scene_number - 1] if 0 <= scene_number - 1 < len(scenes) else None
            recovered_from_scene = _asset_from_plan_scene(scene, asset_id)
            if recovered_from_scene:
                request.assets = [*request.assets, recovered_from_scene]
                asset_ids.add(asset_id)
                sanitized_scene_media.append(item)
                log.info("Recovered scene %d render asset %s from plan scene payload.", scene_number, asset_id)
                continue
            if asset_id.startswith("scene-"):
                # scene-* is a frontend placeholder id for an inline scene preview, not
                # a durable render asset. Dropping only this override lets media_plan
                # fall back to the next valid director/manual asset instead of 400ing.
                warning = f"Scene {scene_number} selected placeholder asset {asset_id}; dropped override and continued render."
                warnings.append(warning)
                log.warning(warning)
                continue
            warning = f"Scene {scene_number} selected asset {asset_id} is missing from render assets; dropped override and continued render."
            warnings.append(warning)
            log.warning(warning)
            continue
        sanitized_scene_media.append(item)
    request.sceneMedia = sanitized_scene_media
    return warnings


class PageCaptureRequest(BaseModel):
    url: str
    device: str = "desktop"


class AssetSearchRequest(BaseModel):
    query: str
    provider: str = "gpt_search"
    count: int = 6
    searchMode: str = "mixed"


class ImportUrlRequest(BaseModel):
    url: str
    mode: str = "image"
    device: str = "desktop"


class SearchImportRequest(BaseModel):
    query: str
    provider: str = "gpt_search"
    importMode: str = "image"
    count: int = 6
    autoImportCount: int = 2
    searchMode: str = "mixed"


class AiImageRequest(BaseModel):
    prompt: str
    sceneLine: str = ""
    scenePurpose: str = ""
    sceneType: str = "concept"


class AiVideoRequest(BaseModel):
    prompt: str
    sceneLine: str = ""
    scenePurpose: str = ""
    sceneType: str = "concept"
    duration: int = 4


class AutoAssetRequest(BaseModel):
    topic: str = ""
    plan: dict[str, Any] | None = None
    provider: str = "gpt_search"
    autoImportCount: int = 3
    searchMode: str = "mixed"
    sceneEngineMode: str = "fast"
    inputMode: str = "topic"
    styleId: str = "educational"
    durationId: str = "30"
    backgroundIndex: int = 0
    characterId: str = "peter"
    referenceAudioMode: str = "paced"
    soundEffectsEnabled: bool = True
    assets: list[dict[str, Any]] = []
    projectMode: str = "growth"
    adBrief: dict[str, Any] | None = None


def _auto_asset_production_context(request: AutoAssetRequest) -> dict[str, Any]:
    background_index = int(request.backgroundIndex or 0)
    background_path = Path(str(BACKGROUND_VIDEOS[background_index])) if 0 <= background_index < len(BACKGROUND_VIDEOS) else None
    character = next((item for item in CHARACTERS if item.get("id") == (request.characterId or "peter")), None)
    return {
        "inputMode": request.inputMode or "topic",
        "projectMode": request.projectMode or "growth",
        "sceneEngineMode": request.sceneEngineMode or "fast",
        "styleId": request.styleId or "educational",
        "durationId": request.durationId or "30",
        "durationSeconds": _duration_seconds_for_id(request.durationId),
        "backgroundIndex": background_index,
        "backgroundName": f"Minecraft {background_index + 1}" if background_path else "",
        "backgroundDescription": background_path.stem if background_path else "",
        "backgroundPath": str(background_path or ""),
        "characterId": request.characterId or "peter",
        "characterName": str((character or {}).get("name") or request.characterId or "peter"),
        "referenceAudioMode": request.referenceAudioMode or "paced",
        "soundEffectsEnabled": bool(request.soundEffectsEnabled),
        "adBrief": dict(request.adBrief or {}),
    }


class MediaPlanRequest(BaseModel):
    plan: dict[str, Any]
    assets: list[dict[str, Any]] = []
    adBrief: dict[str, Any] | None = None
    sceneMedia: list[dict[str, Any]] = []


def _scene_target_indexes(plan: dict[str, Any]) -> list[int]:
    scenes = list((plan or {}).get("scenes") or [])
    scene_count = len(scenes)
    if scene_count <= 0:
        return []
    candidates = [1 if scene_count > 2 else 0, scene_count // 2, max(0, scene_count - 2)]
    slots: list[int] = []
    for index in candidates:
        if 0 <= index < scene_count and index not in slots:
            slots.append(index)
    return slots


def _build_scene_asset_query(topic: str, scene: dict[str, Any]) -> str:
    line = str(scene.get("line") or "").strip()
    visual = str(scene.get("visual") or "").strip()
    purpose = str(scene.get("purpose") or "").strip()
    scene_text = " ".join(part for part in [line, visual, purpose] if part).strip()
    lower = scene_text.lower()
    hints: list[str] = []
    if "leetcode" in lower:
        hints.append("LeetCode dashboard screenshot")
    if "hackerank" in lower:
        hints.append("HackerRank dashboard screenshot")
    if "codility" in lower:
        hints.append("Codility dashboard screenshot")
    if any(token in lower for token in ["copilot", "assistant", "ai collaborator", "codex", "cursor", "editor"]):
        hints.append("GitHub Copilot editor screenshot")
        hints.append("OpenAI Codex screenshot")
    if any(token in lower for token in ["interview", "coding test", "judgment"]):
        hints.append("coding interview laptop screenshot")
    query = " ".join(part for part in [topic, scene_text, " ".join(hints)] if part).strip()
    return query


def _configured_studio_access_token() -> str:
    for env_name in STUDIO_ACCESS_TOKEN_ENV_VARS:
        token = os.getenv(env_name, "").strip()
        if token:
            return token
    return ""


def _is_loopback_client_host(host: str | None) -> bool:
    if not host:
        return False
    normalized = host.strip()
    if normalized.lower() == "localhost":
        return True
    if normalized.startswith("[") and normalized.endswith("]"):
        normalized = normalized[1:-1]
    try:
        address = ipaddress.ip_address(normalized)
    except ValueError:
        return False
    if address.is_loopback:
        return True
    ipv4_mapped = getattr(address, "ipv4_mapped", None)
    return bool(ipv4_mapped and ipv4_mapped.is_loopback)


def _has_valid_studio_access_token(header_token: str | None, authorization: str | None) -> bool:
    configured_token = _configured_studio_access_token()
    if not configured_token:
        return False
    candidates: list[str] = []
    if header_token:
        candidates.append(header_token.strip())
    if authorization and authorization.lower().startswith("bearer "):
        candidates.append(authorization[7:].strip())
    return any(candidate and hmac.compare_digest(candidate, configured_token) for candidate in candidates)


def _studio_access_denial_reason(client_host: str | None, header_token: str | None, authorization: str | None) -> str | None:
    if _is_loopback_client_host(client_host):
        return None
    if _has_valid_studio_access_token(header_token, authorization):
        return None
    if _configured_studio_access_token():
        return "Remote Studio worker access requires a valid token."
    return "Remote Studio worker access is disabled unless PROJECTX_API_TOKEN or STUDIO_WORKER_TOKEN is set."


app = FastAPI(title="ParkourForge Studio Worker")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[],
    allow_origin_regex=LOCAL_CORS_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

RENDER_WORKER_STARTED = False
RENDER_WORKER_LOCK = threading.Lock()
AUTO_SOURCE_WORKER_STARTED = False
AUTO_SOURCE_WORKER_LOCK = threading.Lock()


@app.middleware("http")
async def studio_access_middleware(request: Request, call_next):
    client_host = request.client.host if request.client else None
    denial_reason = _studio_access_denial_reason(
        client_host,
        request.headers.get("x-projectx-token"),
        request.headers.get("authorization"),
    )
    if denial_reason:
        return JSONResponse({"detail": denial_reason}, status_code=403)
    return await call_next(request)


@app.middleware("http")
async def request_logging_middleware(request: Request, call_next):
    request_id = uuid.uuid4().hex[:8]
    content_type = request.headers.get("content-type", "")
    body_summary = "<none>"
    if request.method in {"POST", "PUT", "PATCH"} and "application/json" in content_type:
        body = b""
        body = await request.body()
        body_summary = _summarize_request_body(body, content_type)

        async def receive() -> dict[str, Any]:
            return {"type": "http.request", "body": body, "more_body": False}

        request = Request(request.scope, receive)
    elif request.method in {"POST", "PUT", "PATCH"}:
        content_length = request.headers.get("content-length", "?")
        body_summary = f"<{content_type or 'body'} content_length={content_length}>"
    request.state.request_id = request_id
    started = time.perf_counter()
    client_host = request.client.host if request.client else "-"
    log.info("REQ %s START %s %s from=%s body=%s", request_id, request.method, request.url.path, client_host, body_summary)
    try:
        response = await call_next(request)
    except Exception:
        duration_ms = round((time.perf_counter() - started) * 1000)
        log.exception("REQ %s FAIL %s %s in=%sms", request_id, request.method, request.url.path, duration_ms)
        raise
    duration_ms = round((time.perf_counter() - started) * 1000)
    response.headers["X-Request-ID"] = request_id
    log.info("REQ %s DONE %s %s status=%s in=%sms", request_id, request.method, request.url.path, response.status_code, duration_ms)
    return response


def _job_path(job_id: str) -> Path:
    return RENDER_JOBS_DIR / f"{job_id}.json"


def _write_job(job_id: str, payload: dict[str, Any]) -> None:
    _job_path(job_id).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _read_job(job_id: str) -> dict[str, Any] | None:
    path = _job_path(job_id)
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def _recent_render_jobs(limit: int = 5) -> list[dict[str, Any]]:
    jobs: list[dict[str, Any]] = []
    for path in sorted(RENDER_JOBS_DIR.glob("render_job_*.json"), key=lambda item: item.stat().st_mtime, reverse=True)[: max(1, limit)]:
        try:
            jobs.append(json.loads(path.read_text(encoding="utf-8")))
        except json.JSONDecodeError:
            continue
    return jobs


def _auto_source_job_path(job_id: str) -> Path:
    return AUTO_SOURCE_JOBS_DIR / f"{job_id}.json"


def _write_auto_source_job(job_id: str, payload: dict[str, Any]) -> None:
    _auto_source_job_path(job_id).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _read_auto_source_job(job_id: str) -> dict[str, Any] | None:
    path = _auto_source_job_path(job_id)
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def _recent_auto_source_jobs(limit: int = 5) -> list[dict[str, Any]]:
    jobs: list[dict[str, Any]] = []
    for path in sorted(AUTO_SOURCE_JOBS_DIR.glob("auto_source_job_*.json"), key=lambda item: item.stat().st_mtime, reverse=True)[: max(1, limit)]:
        try:
            jobs.append(json.loads(path.read_text(encoding="utf-8")))
        except json.JSONDecodeError:
            continue
    return jobs


def _weak_render_guard(request: RenderRequest) -> str:
    qa = dict(request.directorQa or {})
    if not qa:
        return ""
    blocking = list(qa.get("blockingIssues") or [])
    if blocking:
        first = dict(blocking[0] or {})
        message = str(first.get("message") or first.get("code") or "Visual director found a blocking issue.")
        scenes = first.get("sceneIndexes")
        suffix = f" Scenes: {scenes}." if scenes else ""
        return f"Render blocked: {message}{suffix} Fix or replace those scene assets before rendering."
    if request.forceRenderWeak:
        return ""
    try:
        score = int(qa.get("score") or 0)
    except (TypeError, ValueError):
        score = 0
    readiness = str(qa.get("readiness") or "").lower()
    retry_count = len(list(qa.get("retrySuggestions") or []))
    if readiness == "weak" or (score and score < 60) or retry_count:
        issues = list(qa.get("issues") or [])
        reason = str(issues[0]) if issues else "Visual director marked this cut as weak."
        return (
            f"Render blocked: visual director quality is {readiness or 'unknown'} "
            f"with score {score or 'unknown'}. {reason} Retry weak scenes before rendering."
        )
    return ""


def _render_job_worker() -> None:
    while True:
        try:
            job_paths = sorted(RENDER_JOBS_DIR.glob("render_job_*.json"), key=lambda item: item.stat().st_mtime)
            next_job: dict[str, Any] | None = None
            for path in job_paths:
                payload = json.loads(path.read_text(encoding="utf-8"))
                if str(payload.get("status") or "") == "queued":
                    next_job = payload
                    break
            if next_job is None:
                time.sleep(1.0)
                continue
            job_id = str(next_job["id"])
            log.info("render/jobs worker picked %s", job_id)
            next_job["status"] = "running"
            next_job["updatedAt"] = time.time()
            _write_job(job_id, next_job)

            def _on_scene_progress(scene_pos: int, total: int, _job_id: str = job_id) -> None:
                try:
                    job = _read_job(_job_id) or {}
                    job["sceneProgress"] = {"current": scene_pos + 1, "total": total}
                    job["updatedAt"] = time.time()
                    _write_job(_job_id, job)
                except Exception:
                    pass

            try:
                request_payload = RenderRequest(**dict(next_job.get("request") or {}))
                guard_error = _weak_render_guard(request_payload)
                if guard_error:
                    raise RuntimeError(guard_error)
                media_warnings = _repair_scene_media_for_render(request_payload)
                if media_warnings:
                    next_job["warnings"] = [*list(next_job.get("warnings") or []), *media_warnings]
                    next_job["request"] = request_payload.model_dump()
                    next_job["updatedAt"] = time.time()
                    _write_job(job_id, next_job)
                result = render_mvp_video(
                    request_payload.plan,
                    background_index=request_payload.backgroundIndex,
                    assets=request_payload.assets,
                    ad_brief=request_payload.adBrief,
                    scene_media_overrides=request_payload.sceneMedia,
                    subtitle_template_id=request_payload.subtitleTemplateId,
                    subtitle_position=request_payload.subtitlePosition,
                    reference_audio_mode=request_payload.referenceAudioMode,
                    character_id=request_payload.characterId,
                    tts_settings=request_payload.ttsSettings,
                    sound_effects_enabled=request_payload.soundEffectsEnabled,
                    progress_callback=_on_scene_progress,
                )
                next_job["status"] = "completed"
                next_job["result"] = {
                    **result,
                    "downloadUrl": "/api/render/file?path=" + str(result["outputPath"]),
                }
                log.info("render/jobs worker completed %s output=%s", job_id, result.get("outputPath"))
                next_job["error"] = ""
                # ── Archive completed video to tasks folder ──
                try:
                    import shutil as _shutil
                    video_src = Path(str(result["outputPath"]))
                    if video_src.exists():
                        task_dir = TASKS_DIR / job_id
                        task_dir.mkdir(parents=True, exist_ok=True)
                        # Copy final video
                        video_dst = task_dir / "final_video.mp4"
                        _shutil.copy2(video_src, video_dst)
                        # Save plan summary
                        plan_summary = {
                            "jobId": job_id,
                            "topic": (request_payload.plan or {}).get("topic", ""),
                            "sceneCount": len((request_payload.plan or {}).get("scenes", [])),
                            "duration": result.get("duration", 0),
                            "projectMode": request_payload.projectMode,
                            "scriptInputMode": getattr(request_payload, "scriptInputMode", "topic"),
                            "subtitleTemplateId": result.get("subtitleTemplateId", request_payload.subtitleTemplateId),
                            "subtitlePosition": result.get("subtitlePosition", request_payload.subtitlePosition),
                            "neuralViralScore": (result.get("neuralVirality") or {}).get("score")
                            if isinstance(result.get("neuralVirality"), dict)
                            else None,
                            "neuralViralCandidate": (result.get("neuralVirality") or {}).get("viralCandidate")
                            if isinstance(result.get("neuralVirality"), dict)
                            else None,
                            "styleId": (request_payload.plan or {}).get("styleId", ""),
                            "durationId": (request_payload.plan or {}).get("durationId", ""),
                            "createdAt": next_job.get("createdAt", 0),
                            "completedAt": time.time(),
                        }
                        (task_dir / "summary.json").write_text(
                            json.dumps(plan_summary, ensure_ascii=False, indent=2), encoding="utf-8"
                        )
                        next_job["result"]["taskDir"] = str(task_dir)
                        next_job["result"]["taskVideoUrl"] = f"/api/tasks/{job_id}/final_video.mp4"
                except Exception:
                    pass
            except Exception as exc:
                next_job["status"] = "failed"
                next_job["error"] = str(exc).strip() or "Render failed."
                log.exception("render/jobs worker failed %s", job_id)
            next_job["updatedAt"] = time.time()
            _write_job(job_id, next_job)
        except Exception:
            log.exception("render/jobs worker loop error")
            time.sleep(1.0)


def _auto_source_job_worker() -> None:
    while True:
        try:
            job_paths = sorted(AUTO_SOURCE_JOBS_DIR.glob("auto_source_job_*.json"), key=lambda item: item.stat().st_mtime, reverse=True)
            next_job: dict[str, Any] | None = None
            for path in job_paths:
                payload = json.loads(path.read_text(encoding="utf-8"))
                if str(payload.get("status") or "") == "queued":
                    next_job = payload
                    break
            if next_job is None:
                time.sleep(1.0)
                continue
            job_id = str(next_job["id"])
            worker_id = f"{os.getpid()}-{threading.get_ident()}-{uuid.uuid4().hex[:8]}"
            current_job = _read_auto_source_job(job_id) or {}
            if str(current_job.get("status") or "") != "queued":
                continue
            request_payload = AutoAssetRequest(**dict(next_job.get("request") or {}))
            topic = request_payload.topic.strip()
            scenes = list((request_payload.plan or {}).get("scenes") or [])
            if not topic and scenes:
                topic = " ".join(str(scene.get("line") or "").strip() for scene in scenes[:3]).strip()
            ad_brief = dict(request_payload.adBrief or {})
            if request_payload.projectMode == "ad" and ad_brief:
                product_context = " ".join(
                    str(ad_brief.get(key) or "").strip()
                    for key in ("productName", "productSummary", "productUrl", "ctaText")
                    if str(ad_brief.get(key) or "").strip()
                )
                if product_context:
                    topic = f"{topic} {product_context}".strip()

            next_job["status"] = "running"
            next_job["workerId"] = worker_id
            next_job["query"] = topic
            next_job["updatedAt"] = time.time()
            next_job["progress"] = {
                "stage": "planning",
                "message": "Visual director is planning scene strategies.",
                "current": 0,
                "total": len(scenes),
            }
            next_job["events"] = [{
                "ts": time.time(),
                "stage": "planning",
                "message": "Visual director is planning scene strategies.",
                "current": 0,
                "total": len(scenes),
            }]
            _write_auto_source_job(job_id, next_job)
            claimed_job = _read_auto_source_job(job_id) or {}
            if claimed_job.get("workerId") != worker_id or str(claimed_job.get("status") or "") != "running":
                log.info("auto-source/jobs worker skipped %s because another worker claimed it", job_id)
                continue
            log.info("auto-source/jobs worker picked %s scenes=%d", job_id, len(scenes))

            def _on_progress(progress: dict[str, Any], _job_id: str = job_id) -> None:
                try:
                    job = _read_auto_source_job(_job_id) or {}
                    job["progress"] = {
                        "stage": str(progress.get("stage") or "running"),
                        "message": str(progress.get("message") or "Visual director is working."),
                        "current": int(progress.get("current") or 0),
                        "total": int(progress.get("total") or len(scenes)),
                        "sceneIndex": int(progress.get("sceneIndex") or 0) if progress.get("sceneIndex") is not None else None,
                    }
                    event = {
                        "ts": time.time(),
                        **job["progress"],
                    }
                    if isinstance(progress.get("detail"), dict):
                        event["detail"] = progress.get("detail")
                    events = list(job.get("events") or [])
                    previous = events[-1] if events else {}
                    if previous.get("message") != event.get("message") or previous.get("current") != event.get("current"):
                        events.append(event)
                    job["events"] = events[-200:]
                    job["updatedAt"] = time.time()
                    _write_auto_source_job(_job_id, job)
                except Exception:
                    pass

            try:
                director_plan = request_payload.plan or {}
                if str(request_payload.sceneEngineMode or "").lower() == "viral-ai":
                    director_plan = annotate_plan_with_viral_metadata(
                        director_plan,
                        project_mode=request_payload.projectMode,
                        ad_brief=dict(request_payload.adBrief or {}),
                    )
                result = run_visual_director(
                    topic=topic,
                    plan=director_plan,
                    project_mode=request_payload.projectMode,
                    scene_engine_mode=request_payload.sceneEngineMode or "fast",
                    search_provider=request_payload.provider,
                    search_mode=request_payload.searchMode,
                    uploaded_assets=request_payload.assets or [],
                    max_imports=max(1, min(int(request_payload.autoImportCount or 3), 20)),
                    production_context=_auto_asset_production_context(request_payload),
                    progress_callback=_on_progress,
                )
                result = _normalize_visual_director_result(result)
                next_job["status"] = "completed"
                next_job["result"] = result
                next_job["error"] = ""
                next_job["progress"] = {
                    "stage": "completed",
                    "message": "Scene sourcing finished.",
                    "current": len(scenes),
                    "total": len(scenes),
                }
                log.info("auto-source/jobs worker completed %s approved=%d", job_id, sum(1 for item in (result.get("sceneDecisions") or []) if item.get("status") == "approved"))
            except (VisualDirectorError, AssetSearchError, ComflyError) as exc:
                next_job["status"] = "failed"
                next_job["error"] = str(exc).strip() or "Auto-source failed."
                next_job["progress"] = {
                    "stage": "failed",
                    "message": next_job["error"],
                    "current": 0,
                    "total": len(scenes),
                }
                log.warning("auto-source/jobs worker failed %s: %s", job_id, exc)
            except Exception as exc:
                next_job["status"] = "failed"
                next_job["error"] = str(exc).strip() or "Auto-source crashed."
                next_job["progress"] = {
                    "stage": "failed",
                    "message": next_job["error"],
                    "current": 0,
                    "total": len(scenes),
                }
                log.exception("auto-source/jobs worker crashed %s", job_id)
            latest_job = _read_auto_source_job(job_id) or {}
            if latest_job.get("workerId") and latest_job.get("workerId") != worker_id:
                log.info("auto-source/jobs worker discarded stale result for %s; owner changed", job_id)
                continue
            latest_events = list(latest_job.get("events") or next_job.get("events") or [])
            final_progress = dict(next_job.get("progress") or {})
            if final_progress:
                final_event = {
                    "ts": time.time(),
                    **final_progress,
                }
                previous = latest_events[-1] if latest_events else {}
                if previous.get("stage") != final_event.get("stage") or previous.get("message") != final_event.get("message"):
                    latest_events.append(final_event)
            next_job["events"] = latest_events[-200:]
            next_job.pop("workerId", None)
            next_job["updatedAt"] = time.time()
            _write_auto_source_job(job_id, next_job)
        except Exception:
            log.exception("auto-source/jobs worker loop error")
            time.sleep(1.0)


def _normalize_visual_director_result(result: dict[str, Any]) -> dict[str, Any]:
    for decision in result.get("sceneDecisions") or []:
        if not isinstance(decision, dict):
            continue
        selected_asset_id = (
            decision.get("assetId")
            or decision.get("selectedAssetId")
            or decision.get("selectedAssetID")
            or decision.get("importedAssetId")
        )
        if selected_asset_id:
            decision["assetId"] = str(selected_asset_id)
    return result


def start_render_worker() -> None:
    global RENDER_WORKER_STARTED
    with RENDER_WORKER_LOCK:
        if RENDER_WORKER_STARTED:
            return
        worker = threading.Thread(target=_render_job_worker, name="projectx-render-worker", daemon=True)
        worker.start()
        RENDER_WORKER_STARTED = True


def start_auto_source_worker() -> None:
    global AUTO_SOURCE_WORKER_STARTED
    with AUTO_SOURCE_WORKER_LOCK:
        if AUTO_SOURCE_WORKER_STARTED:
            return
        worker = threading.Thread(target=_auto_source_job_worker, name="projectx-auto-source-worker", daemon=True)
        worker.start()
        AUTO_SOURCE_WORKER_STARTED = True


@app.on_event("startup")
def startup() -> None:
    now = time.time()
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    BACKGROUND_PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)
    RENDER_JOBS_DIR.mkdir(parents=True, exist_ok=True)
    AUTO_SOURCE_JOBS_DIR.mkdir(parents=True, exist_ok=True)
    TASKS_DIR.mkdir(parents=True, exist_ok=True)
    # On startup, reset any jobs stuck in "running" state (orphaned from a previous process)
    for path in RENDER_JOBS_DIR.glob("render_job_*.json"):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            if str(payload.get("status") or "") == "running":
                payload["status"] = "queued"
                payload["updatedAt"] = time.time()
                path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass
    start_render_worker()
    for path in AUTO_SOURCE_JOBS_DIR.glob("auto_source_job_*.json"):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            if str(payload.get("status") or "") == "running":
                payload["status"] = "queued"
                payload["progress"] = {
                    "stage": "queued",
                    "message": "Auto-source job was interrupted by restart and has been queued to continue.",
                    "current": int(((payload.get("progress") or {}).get("current") or 0)),
                    "total": int(((payload.get("progress") or {}).get("total") or 0)),
                }
                payload["updatedAt"] = now
                path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass
    start_auto_source_worker()


def _background_option(index: int, path: str) -> dict[str, Any]:
    source = Path(path)
    return {
        "id": str(index),
        "name": f"Minecraft {index + 1}",
        "description": source.stem,
        "previewUrl": f"/api/backgrounds/{index}/preview.jpg",
        "path": path,
    }


@app.get("/", response_class=HTMLResponse)
def index() -> str:
    return (
        "<!doctype html><html><head><meta charset='utf-8'>"
        "<title>ParkourForge Studio API</title></head>"
        "<body style='font-family: system-ui; padding: 32px;'>"
        "<h1>ParkourForge Studio API</h1>"
        "<p>This port serves the Studio API. Open the product at "
        "<a href='http://127.0.0.1:3000/studio'>http://127.0.0.1:3000/studio</a>.</p>"
        "</body></html>"
    )


@app.get("/api/health")
def health() -> dict[str, bool]:
    return {"ok": True}


@app.get("/api/bootstrap")
def bootstrap() -> dict[str, Any]:
    return {
        "characters": [
            {
                **item,
                "previewUrl": f"/api/characters/{item['id']}/preview",
            }
            for item in CHARACTERS
        ],
        "voiceProfiles": VOICE_PROFILES,
        "projectModes": PROJECT_MODES,
        "sceneEngineModes": SCENE_ENGINE_MODES,
        "inputModes": INPUT_MODES,
        "styles": STYLE_OPTIONS,
        "subtitleTemplates": SUBTITLE_TEMPLATES,
        "subtitlePositions": SUBTITLE_POSITIONS,
        "durations": DURATION_OPTIONS,
        "searchProviders": SEARCH_PROVIDERS,
        "searchModes": SEARCH_MODES,
        "backgroundVideos": [_background_option(index, path) for index, path in enumerate(BACKGROUND_VIDEOS)],
        "sfxProviderHints": SFX_PROVIDER_HINTS,
        "models": {
            "script": SCRIPT_MODEL,
            "scriptCompare": SCRIPT_COMPARE_MODEL,
            "search": "gpt-5-search-api-2025-10-14",
            "searchFallback": "doubao-lite-4k",
            "imageFallback": "gemini-3-pro-image-preview",
        },
    }


@app.get("/api/voice-profiles/{profile_id}/sample")
def voice_profile_sample(profile_id: str):
    safe_id = re.sub(r"[^a-zA-Z0-9_-]", "", profile_id)
    target = FISH_PREVIEWS_DIR / f"voice_sample_{safe_id}.mp3"
    if not target.exists():
        raise HTTPException(status_code=404, detail="Voice sample has not been generated yet.")
    return FileResponse(target, media_type="audio/mpeg")


@app.get("/api/backgrounds/{index}/preview.jpg")
def background_preview(index: int):
    if index < 0 or index >= len(BACKGROUND_VIDEOS):
        raise HTTPException(status_code=404, detail="Background not found.")
    target = BACKGROUND_PREVIEWS_DIR / f"bg_{index}.jpg"
    if not target.exists():
        source = BACKGROUND_VIDEOS[index]
        command = [
            "ffmpeg",
            "-y",
            "-ss",
            "5",
            "-i",
            source,
            "-frames:v",
            "1",
            "-vf",
            "scale=360:640:force_original_aspect_ratio=increase,crop=360:640",
            str(target),
        ]
        completed = subprocess.run(command, capture_output=True, text=True)
        if completed.returncode != 0 or not target.exists():
            detail = completed.stderr or completed.stdout or "background preview failed"
            raise HTTPException(status_code=500, detail=detail.strip())
    return FileResponse(target, media_type="image/jpeg")


@app.get("/api/characters/{character_id}/preview")
def character_preview(character_id: str):
    character = next((item for item in CHARACTERS if item["id"] == character_id), None)
    if not character:
        raise HTTPException(status_code=404, detail="Character not found.")
    target = Path(str(character["asset_path"]))
    if not target.exists():
        raise HTTPException(status_code=404, detail="Character preview missing.")
    return FileResponse(target, media_type="image/png")


@app.post("/api/assets/upload")
async def upload_asset(file: UploadFile = File(...)) -> dict[str, Any]:
    suffix = _safe_upload_asset_suffix(file.filename)
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    target_name = f"asset_{uuid.uuid4().hex[:8]}{suffix}"
    target_path = UPLOADS_DIR / target_name
    with target_path.open("wb") as output:
        shutil.copyfileobj(file.file, output)
    return {
        "id": f"asset_{uuid.uuid4().hex[:8]}",
        "filename": Path(file.filename or target_name).name,
        "mediaType": file.content_type or "application/octet-stream",
        "url": f"/api/uploads/{target_name}",
        "previewImageUrl": f"/api/uploads/{target_name}" if (file.content_type or "").startswith("image/") else "",
        "size": target_path.stat().st_size,
    }


@app.get("/api/uploads/{filename}")
def upload_file(filename: str):
    target = UPLOADS_DIR / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Upload not found.")
    return FileResponse(target)


@app.post("/api/page/capture")
def page_capture(request: PageCaptureRequest) -> dict[str, Any]:
    try:
        url = validate_public_http_url(request.url)
    except PublicUrlError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    device = "iPhone 13" if request.device == "mobile" else "Desktop Chrome"
    try:
        capture_path = capture_page_screenshot(url=url, device=device)
    except PageCaptureError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "ok": True,
        "id": f"capture_{uuid.uuid4().hex[:8]}",
        "filename": capture_path.name,
        "mediaType": "image/png",
        "url": f"/api/page/captures/{capture_path.name}",
        "sourceUrl": url,
        "device": request.device,
    }


@app.post("/api/page/clip")
def page_clip(request: PageCaptureRequest) -> dict[str, Any]:
    try:
        url = validate_public_http_url(request.url)
    except PublicUrlError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    device = "iPhone 13" if request.device == "mobile" else "Desktop Chrome"
    try:
        capture_path, clip_path = capture_page_clip(url=url, device=device)
    except PageCaptureError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "ok": True,
        "id": f"clip_{uuid.uuid4().hex[:8]}",
        "filename": clip_path.name,
        "mediaType": "video/mp4",
        "url": f"/api/page/clips/{clip_path.name}",
        "previewImageUrl": f"/api/page/captures/{capture_path.name}",
        "sourceUrl": url,
        "device": request.device,
    }


@app.get("/api/page/captures/{filename}")
def page_capture_file(filename: str):
    target = PAGE_CAPTURES_DIR / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Capture not found.")
    return FileResponse(target)


@app.get("/api/page/clips/{filename}")
def page_clip_file(filename: str):
    target = PAGE_CLIPS_DIR / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Clip not found.")
    return FileResponse(target)


@app.post("/api/assets/search")
def asset_search(request: AssetSearchRequest) -> dict[str, Any]:
    query = request.query.strip()
    if not query:
        raise HTTPException(status_code=400, detail="A search query is required.")
    try:
        result = search_asset_ideas(
            query=query,
            provider=request.provider,
            count=max(1, min(request.count, 10)),
            search_mode=request.searchMode,
        )
    except AssetSearchError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"ok": True, **result}


@app.post("/api/assets/import-url")
def import_url_asset(request: ImportUrlRequest) -> dict[str, Any]:
    try:
        url = validate_public_http_url(request.url)
    except PublicUrlError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if request.mode == "clip" and (
        "giphy.com/media/" in url
        or "tenor.com/" in url
        or "giphy.mp4" in url
        or url.lower().endswith(".gif")
    ):
        try:
            asset = download_tenor_asset(url)
            asset["label"] = asset.get("filename") or "GIF clip"
            return asset
        except TenorError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
    try:
        return ingest_url_asset(
            url=url,
            mode=request.mode,
            device=request.device,
        )
    except (ValueError, PageCaptureError, RemoteAssetError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/assets/search-import")
def search_and_import_assets(request: SearchImportRequest) -> dict[str, Any]:
    query = request.query.strip()
    if not query:
        raise HTTPException(status_code=400, detail="A search query is required.")
    try:
        search_result = search_asset_ideas(
            query=query,
            provider=request.provider,
            count=max(1, min(request.count, 10)),
            search_mode=request.searchMode,
        )
    except AssetSearchError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    imported_assets: list[dict[str, Any]] = []
    for result in (search_result["payload"].get("results") or [])[: max(0, min(request.autoImportCount, 4))]:
        url = str((result or {}).get("url") or "").strip()
        if not url.startswith(("http://", "https://")):
            continue
        try:
            if request.provider == "gif_search" or str((result or {}).get("source_type") or "") == "gif":
                imported = download_tenor_asset(
                    url,
                    tenor_id=str((result or {}).get("tenor_id") or ""),
                    giphy_id=str((result or {}).get("giphy_id") or ""),
                )
                imported["label"] = str((result or {}).get("title") or imported.get("filename") or "GIF clip")
                imported["directorPlacement"] = "top-card"
                imported_assets.append(imported)
            else:
                imported_assets.append(
                    import_url_asset(
                        ImportUrlRequest(
                            url=url,
                            mode=request.importMode,
                            device="desktop",
                        )
                    )
                )
        except TenorError:
            continue
        except HTTPException:
            continue
    return {"ok": True, **search_result, "importedAssets": imported_assets}


@app.post("/api/assets/ai-image")
def ai_image_asset(request: AiImageRequest) -> dict[str, Any]:
    prompt = request.prompt.strip()
    if not prompt:
        raise HTTPException(status_code=400, detail="Prompt is required.")
    try:
        asset = generate_ai_scene_image(
            title=(request.sceneLine or prompt)[:220],
            subtitle=prompt,
            accent=request.scenePurpose or "AI image asset",
            scene_type=request.sceneType or "concept",
            visual_form="editor generated image",
            model="gpt-image-2",
        )
    except GeneratedVisualError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    asset["label"] = prompt[:80] or "AI image"
    asset["directorPlacement"] = "top-card"
    return {"ok": True, "asset": asset}


@app.post("/api/assets/ai-video")
def ai_video_asset(request: AiVideoRequest) -> dict[str, Any]:
    prompt = request.prompt.strip()
    if not prompt:
        raise HTTPException(status_code=400, detail="Prompt is required.")
    try:
        asset = generate_veo_scene_clip(
            title=(request.sceneLine or prompt)[:220],
            subtitle=prompt,
            accent=request.scenePurpose or "AI video B-roll asset",
            scene_type=request.sceneType or "concept",
            visual_form="editor generated Gemini video B-roll",
            duration=max(4, min(8, int(request.duration or 4))),
        )
    except GeneratedVisualError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    asset["label"] = prompt[:80] or "AI video"
    asset["directorPlacement"] = "top-card"
    return {"ok": True, "asset": asset}


@app.post("/api/assets/auto-source")
async def auto_source_assets(request: AutoAssetRequest) -> dict[str, Any]:
    import asyncio
    topic = request.topic.strip()
    scenes = list((request.plan or {}).get("scenes") or [])
    if not topic and not scenes:
        raise HTTPException(status_code=400, detail="A topic or plan is required.")
    if not topic:
        topic = " ".join(str(scene.get("line") or "").strip() for scene in scenes[:3]).strip()
    ad_brief = dict(request.adBrief or {})
    if request.projectMode == "ad" and ad_brief:
        product_context = " ".join(
            str(ad_brief.get(key) or "").strip()
            for key in ("productName", "productSummary", "productUrl", "ctaText")
            if str(ad_brief.get(key) or "").strip()
        )
        if product_context:
            topic = f"{topic} {product_context}".strip()
    try:
        loop = asyncio.get_event_loop()
        director_plan = request.plan or {}
        if str(request.sceneEngineMode or "").lower() == "viral-ai":
            director_plan = annotate_plan_with_viral_metadata(
                director_plan,
                project_mode=request.projectMode,
                ad_brief=dict(request.adBrief or {}),
            )
        result = await loop.run_in_executor(None, lambda: run_visual_director(
            topic=topic,
            plan=director_plan,
            project_mode=request.projectMode,
            scene_engine_mode=request.sceneEngineMode or "fast",
            search_provider=request.provider,
            search_mode=request.searchMode,
            uploaded_assets=request.assets or [],
            max_imports=max(1, min(int(request.autoImportCount or 3), 20)),
            production_context=_auto_asset_production_context(request),
        ))
        result = _normalize_visual_director_result(result)
    except (VisualDirectorError, AssetSearchError, ComflyError) as exc:
        log.warning("auto-source failed: %s", exc)
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        log.exception("auto-source crashed")
        raise HTTPException(status_code=500, detail=str(exc) or "Auto-source crashed.") from exc
    return {
        "ok": True,
        "query": topic,
        "provider": request.provider,
        "model": "visual-director-v1",
        "payload": {"query": topic, "results": result.get("searchLeads") or []},
        **result,
    }


@app.post("/api/assets/auto-source/jobs")
def create_auto_source_job(request: AutoAssetRequest) -> dict[str, Any]:
    scenes = list((request.plan or {}).get("scenes") or [])
    if not request.topic.strip() and not scenes:
        raise HTTPException(status_code=400, detail="A topic or plan is required.")
    job_id = f"auto_source_job_{uuid.uuid4().hex[:8]}"
    _write_auto_source_job(job_id, {
        "id": job_id,
        "status": "queued",
        "createdAt": time.time(),
        "updatedAt": time.time(),
        "request": request.model_dump(),
        "result": None,
        "error": "",
        "progress": {
            "stage": "queued",
            "message": "Scene sourcing is queued.",
            "current": 0,
            "total": len(scenes),
        },
    })
    log.info("auto-source/jobs CREATE %s: scenes=%d assets=%d mode=%s", job_id, len(scenes), len(request.assets), request.sceneEngineMode)
    return {"ok": True, "jobId": job_id, "status": "queued"}


@app.get("/api/assets/auto-source/jobs/{job_id}")
def get_auto_source_job(job_id: str) -> dict[str, Any]:
    job = _read_auto_source_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Auto-source job not found.")
    return {"ok": True, **job}


@app.get("/api/assets/auto-source/jobs")
def list_auto_source_jobs(limit: int = 5) -> dict[str, Any]:
    jobs = _recent_auto_source_jobs(limit=max(1, min(limit, 20)))
    return {"ok": True, "jobs": jobs}


@app.get("/api/generated-assets/{filename}")
def generated_asset_file(filename: str):
    target = GENERATED_VISUALS_DIR / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Generated asset not found.")
    return FileResponse(target)


@app.get("/api/reference/clips/{filename}")
def reference_clip_file(filename: str):
    target = REFERENCE_CLIPS_DIR / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Reference clip not found.")
    return FileResponse(target)


@app.post("/api/media/plan")
def media_plan(request: MediaPlanRequest) -> dict[str, Any]:
    log.info(
        "media/plan: assets=%d sceneMedia=%d overrides=%s",
        len(request.assets),
        len(request.sceneMedia),
        json.dumps([{"sceneIndex": o.get("sceneIndex"), "assetId": o.get("assetId"), "placement": o.get("placement")} for o in request.sceneMedia]),
    )
    result = build_media_plan(
        plan=request.plan,
        assets=request.assets,
        ad_brief=request.adBrief,
        scene_media_overrides=request.sceneMedia,
    )
    log.info("media/plan result: sceneMedia=%s", json.dumps([{"sceneIndex": m.get("sceneIndex"), "assetId": m.get("assetId"), "placement": m.get("placement"), "mode": m.get("mode")} for m in result.get("sceneMedia", [])]))
    return {"ok": True, "mediaPlan": result}


@app.post("/api/tts/preview")
def tts_preview(request: TtsPreviewRequest) -> dict[str, Any]:
    requested_character = (request.characterId or request.voice_id or "").strip()
    character = next((item for item in CHARACTERS if item["id"] == requested_character), None)
    if character is None:
        character = next((item for item in CHARACTERS if item["voice_id"] == requested_character), None)
    if character is None:
        character = next((item for item in VOICE_PROFILES if item["id"] == requested_character), None)
    if character is None:
        character = next((item for item in VOICE_PROFILES if item["voice_id"] == requested_character), None)
    if character is None:
        raise HTTPException(status_code=400, detail="Invalid character or voice.")
    if not request.text.strip():
        raise HTTPException(status_code=400, detail="Preview text is required.")
    try:
        filename = f"preview_{character['id']}_{uuid.uuid4().hex[:8]}.mp3"
        preview_path = synthesize_preview(
            text=request.text.strip()[:600],
            voice_id=str(character["voice_id"]),
            output_name=filename,
            speed=request.speed,
        )
    except FishAudioError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"ok": True, "audioUrl": f"/api/fish/{preview_path.name}"}


@app.get("/api/fish/{filename}")
def fish_file(filename: str):
    target = FISH_PREVIEWS_DIR / Path(filename).name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Preview not found.")
    return FileResponse(target)


@app.post("/api/script/plan")
async def script_plan(request: ScriptPlanRequest) -> dict[str, Any]:
    import asyncio
    source_text = (request.topic if request.inputMode == "topic" else request.scriptText).strip()
    if not source_text:
        raise HTTPException(status_code=400, detail="Topic or script is required.")

    ad_brief = request.adBrief or AdBrief()
    wants_ad = request.projectMode == "ad" and bool(ad_brief.productName.strip())
    duration_seconds = _duration_seconds_for_id(request.durationId)
    requested_count = _requested_list_count(source_text)
    parsed_director_plan = None
    if request.inputMode == "script" and str(request.scriptIntent or "auto").lower() in {"auto", "preserve"}:
        parsed_director_plan = parse_director_script(
            source_text,
            wants_ad=wants_ad,
            ad_brief=ad_brief.model_dump(),
            style_id=request.styleId,
        )
    if parsed_director_plan:
        plan = _sanitize_plan_shape(parsed_director_plan, wants_ad=wants_ad)
        bridge = plan.get("bridge") if isinstance(plan.get("bridge"), dict) else {"enabled": wants_ad, "text": "", "cta": ""}
        plan["bridge"] = bridge
        if wants_ad:
            plan = _enforce_ad_plan_contract(plan, ad_brief)
        else:
            bridge["enabled"] = False
        plan = annotate_plan_with_viral_metadata(
            plan,
            project_mode=request.projectMode,
            ad_brief=ad_brief.model_dump(),
        )
        used_model = "script_parser+script_critic"
        plan_id = _write_script_plan_history(request, used_model=used_model, raw_text=source_text, plan=plan)
        return {
            "ok": True,
            "planId": plan_id,
            "model": used_model,
            "raw": source_text,
            "plan": plan,
            "scriptCritic": plan.get("scriptCritic"),
            "scriptIntent": "preserve",
        }

    prompt = _build_script_plan_prompt(
        request,
        source_text=source_text,
        ad_brief=ad_brief,
        wants_ad=wants_ad,
        duration_seconds=duration_seconds,
        requested_count=requested_count,
    )

    try:
        loop = asyncio.get_event_loop()
        payload, used_model = await loop.run_in_executor(
            None,
            lambda: _script_chat_completion(
                messages=[
                    {"role": "system", "content": "You write viral short-form dialogue plans and obey JSON output exactly."},
                    {"role": "user", "content": prompt},
                ],
                temperature=0.85,
            ),
        )
    except (ComflyError, VectorEngineError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    raw_text = _extract_chat_text(payload)
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`")
        cleaned = cleaned.replace("json", "", 1).strip()
    try:
        plan = json.loads(cleaned)
    except json.JSONDecodeError:
        plan = {
            "hooks": [],
            "scenes": [],
            "bridge": {"enabled": wants_ad, "text": "", "cta": ""},
            "notes": [cleaned],
        }
    plan = _sanitize_plan_shape(plan, wants_ad=wants_ad)

    bridge = plan.get("bridge")
    if not isinstance(bridge, dict):
        bridge = {"enabled": wants_ad, "text": "", "cta": ""}
        plan["bridge"] = bridge
    if wants_ad:
        bridge["enabled"] = True
        if not bridge.get("text"):
            bridge["text"] = f"Shift from the topic pain into why {ad_brief.productName.strip()} is relevant."
        if not bridge.get("cta"):
            bridge["cta"] = ad_brief.ctaText.strip() or f"Try {ad_brief.productName.strip()}."
        plan = _enforce_ad_plan_contract(plan, ad_brief)
    else:
        bridge["enabled"] = False

    compression_attempts = 0
    while _needs_plan_compression(plan, duration_seconds=duration_seconds, wants_ad=wants_ad) and compression_attempts < 1:
        compression_attempts += 1
        try:
            plan = _compress_plan_to_duration(
                plan=plan,
                duration_seconds=duration_seconds,
                style_id=request.styleId,
                wants_ad=wants_ad,
                ad_brief=ad_brief,
            )
        except (ComflyError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
            log.warning("script/plan compression skipped: %s", exc)
            break
    if wants_ad:
        plan = _enforce_ad_plan_contract(plan, ad_brief)

    plan = annotate_plan_with_viral_metadata(
        plan,
        project_mode=request.projectMode,
        ad_brief=ad_brief.model_dump(),
    )
    repair_info: dict[str, Any] | None = None
    initial_critic = dict(plan.get("scriptCritic") or {})
    if _critic_has_blocking_issues(initial_critic):
        try:
            repaired_plan, repair_model, repair_raw = await loop.run_in_executor(
                None,
                lambda: _targeted_repair_plan_with_critic(
                    plan=plan,
                    critic=initial_critic,
                    request=request,
                    source_text=source_text,
                    ad_brief=ad_brief,
                    wants_ad=wants_ad,
                    duration_seconds=duration_seconds,
                ),
            )
            if _needs_plan_compression(repaired_plan, duration_seconds=duration_seconds, wants_ad=wants_ad):
                try:
                    repaired_plan = _compress_plan_to_duration(
                        plan=repaired_plan,
                        duration_seconds=duration_seconds,
                        style_id=request.styleId,
                        wants_ad=wants_ad,
                        ad_brief=ad_brief,
                    )
                except (ComflyError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
                    log.warning("script/targeted repair compression skipped: %s", exc)
            if wants_ad:
                repaired_plan = _enforce_ad_plan_contract(repaired_plan, ad_brief)
            repaired_plan = annotate_plan_with_viral_metadata(
                repaired_plan,
                project_mode=request.projectMode,
                ad_brief=ad_brief.model_dump(),
            )
            repair_info = {
                "applied": True,
                "reason": "structured_critic_blocking_issues",
                "model": repair_model,
                "initialCritic": initial_critic,
                "finalCritic": repaired_plan.get("scriptCritic"),
                "raw": repair_raw,
            }
            repaired_plan["scriptRepair"] = {
                "applied": True,
                "reason": "structured_critic_blocking_issues",
                "model": repair_model,
                "initialScore": initial_critic.get("score"),
                "finalScore": (repaired_plan.get("scriptCritic") or {}).get("score"),
                "fixedIssueCount": len(list(initial_critic.get("blockingIssues") or [])),
            }
            plan = repaired_plan
            used_model = f"{used_model}+repair:{repair_model}"
        except (ComflyError, VectorEngineError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
            log.warning("script/targeted repair skipped: %s", exc)
            plan["scriptRepair"] = {
                "applied": False,
                "reason": "targeted_repair_failed",
                "error": str(exc),
                "initialScore": initial_critic.get("score"),
            }
    plan_id = _write_script_plan_history(request, used_model=used_model, raw_text=raw_text, plan=plan)
    return {
        "ok": True,
        "planId": plan_id,
        "model": used_model,
        "raw": raw_text,
        "plan": plan,
        "scriptCritic": plan.get("scriptCritic"),
        "scriptRepair": plan.get("scriptRepair") or repair_info,
    }


class ScriptHooksRequest(BaseModel):
    topic: str = ""
    scriptText: str = ""
    inputMode: str = "topic"
    styleId: str = "educational"
    durationId: str = "30"
    currentScenes: list[dict[str, Any]] = []


@app.post("/api/script/hooks")
def script_hooks(request: ScriptHooksRequest) -> dict[str, Any]:
    """Regenerate only the hooks for an existing script."""
    source_text = (request.topic if request.inputMode == "topic" else request.scriptText).strip()
    if not source_text and not request.currentScenes:
        raise HTTPException(status_code=400, detail="Topic or scenes required.")

    scenes_summary = ""
    if request.currentScenes:
        lines = [f"- Scene {i+1}: {s.get('line','')}" for i, s in enumerate(request.currentScenes[:6])]
        scenes_summary = "\nCurrent script scenes:\n" + "\n".join(lines)

    duration_seconds = _duration_seconds_for_id(request.durationId)
    style_instruction = _style_writing_instruction(request.styleId, duration_seconds=duration_seconds)
    prompt = (
        f"You are writing hook options for a viral short-form video.\n"
        f"Topic: {source_text}\n"
        f"Style: {request.styleId}\n"
        f"{style_instruction}{scenes_summary}\n\n"
        f"Generate exactly 3 alternative opening hooks (first lines). Each should be a punchy, "
        f"specific, counterintuitive question or surprising statement that Stewie would say "
        f"to open the video — like 'Peter, did you know X just did Y for free?' or "
        f"'Wait, is X actually Y now?'. If style is comedy, each hook must contain a real comic angle, "
        f"not just a factual curiosity gap. Make them varied. "
        f"Return ONLY a JSON array of 3 strings, no markdown."
    )
    try:
        payload, used_model = _script_chat_completion(
            messages=[{"role": "user", "content": prompt}],
            temperature=1.0,
        )
    except (ComflyError, VectorEngineError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    raw = _extract_chat_text(payload).strip()
    if raw.startswith("```"):
        raw = raw.strip("`").replace("json", "", 1).strip()
    try:
        hooks = json.loads(raw)
        if not isinstance(hooks, list):
            hooks = []
    except json.JSONDecodeError:
        hooks = []
    hooks = [str(item or "").strip() for item in hooks if str(item or "").strip()][:3]

    return {"ok": True, "hooks": hooks, "model": used_model}


@app.post("/api/reference/plan")
def reference_plan(request: ReferencePlanRequest) -> dict[str, Any]:
    try:
        result = run_reference_pipeline(
            source_url=request.sourceUrl,
            reference_asset_id=request.referenceAssetId,
            assets=request.assets,
            project_mode=request.projectMode,
            ad_brief=(request.adBrief or AdBrief()).model_dump(),
            style_id=request.styleId,
        )
    except (ReferenceVideoError, ComflyError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "ok": True,
        "model": "reference-remix-v1",
        **result,
    }


@app.post("/api/audio/plan")
def audio_plan(request: RenderRequest) -> dict[str, Any]:
    return {"ok": True, "audioPlan": build_audio_plan(request.plan)}


@app.post("/api/neural/score")
def neural_score(request: NeuralScoreRequest) -> dict[str, Any]:
    video_path = Path(request.videoPath).expanduser()
    if not video_path.is_absolute():
        video_path = (ROOT_DIR / video_path).resolve()
    suffix = video_path.suffix.lower()
    if suffix not in {".mp4", ".mov", ".m4v", ".webm"}:
        raise HTTPException(status_code=400, detail="videoPath must point to a local video file.")
    if not video_path.exists() or not video_path.is_file():
        raise HTTPException(status_code=404, detail="Video file not found.")
    try:
        report = score_video_neural_virality(
            video_path,
            script=request.script,
            plan=request.plan,
            metadata=request.metadata,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return {"ok": True, "neuralVirality": report}


@app.post("/api/render/mvp")
def render_mvp(request: RenderRequest) -> dict[str, Any]:
    guard_error = _weak_render_guard(request)
    if guard_error:
        raise HTTPException(status_code=409, detail=guard_error)
    media_warnings = _repair_scene_media_for_render(request)
    try:
        result = render_mvp_video(
            request.plan,
            background_index=request.backgroundIndex,
            assets=request.assets,
            ad_brief=request.adBrief,
            scene_media_overrides=request.sceneMedia,
            subtitle_template_id=request.subtitleTemplateId,
            subtitle_position=request.subtitlePosition,
            reference_audio_mode=request.referenceAudioMode,
            character_id=request.characterId,
            tts_settings=request.ttsSettings,
            sound_effects_enabled=request.soundEffectsEnabled,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    # Archive to tasks folder
    try:
        import shutil as _shutil
        render_id = str(result.get("renderId") or "")
        video_src = Path(str(result["outputPath"]))
        if render_id and video_src.exists():
            task_dir = TASKS_DIR / render_id
            task_dir.mkdir(parents=True, exist_ok=True)
            _shutil.copy2(video_src, task_dir / "final_video.mp4")
            plan_summary = {
                "jobId": render_id,
                "topic": (request.plan or {}).get("topic", ""),
                "sceneCount": len((request.plan or {}).get("scenes", [])),
                "duration": result.get("duration", 0),
                "projectMode": request.projectMode,
                "scriptInputMode": request.scriptInputMode,
                "subtitleTemplateId": result.get("subtitleTemplateId", request.subtitleTemplateId),
                "subtitlePosition": result.get("subtitlePosition", request.subtitlePosition),
                "neuralViralScore": (result.get("neuralVirality") or {}).get("score")
                if isinstance(result.get("neuralVirality"), dict)
                else None,
                "neuralViralCandidate": (result.get("neuralVirality") or {}).get("viralCandidate")
                if isinstance(result.get("neuralVirality"), dict)
                else None,
                "styleId": (request.plan or {}).get("styleId", ""),
                "durationId": (request.plan or {}).get("durationId", ""),
                "completedAt": time.time(),
            }
            (task_dir / "summary.json").write_text(
                json.dumps(plan_summary, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            result["taskDir"] = str(task_dir)
            result["taskVideoUrl"] = f"/api/tasks/{render_id}/final_video.mp4"
    except Exception:
        pass
    return {"ok": True, **result, "downloadUrl": "/api/render/file?path=" + result["outputPath"], "warnings": media_warnings}


@app.post("/api/render/jobs")
def create_render_job(request: RenderRequest) -> dict[str, Any]:
    guard_error = _weak_render_guard(request)
    if guard_error:
        raise HTTPException(status_code=409, detail=guard_error)
    media_warnings = _repair_scene_media_for_render(request)
    job_id = f"render_job_{uuid.uuid4().hex[:8]}"
    log.info(
        "render/jobs CREATE %s: scenes=%d assets=%d sceneMedia=%d referenceAudioMode=%s soundEffects=%s",
        job_id,
        len(request.plan.get("scenes", [])),
        len(request.assets),
        len(request.sceneMedia),
        request.referenceAudioMode,
        request.soundEffectsEnabled,
    )
    log.info("render/jobs %s sceneMedia detail: %s", job_id, json.dumps([{"sceneIndex": m.get("sceneIndex"), "assetId": m.get("assetId"), "placement": m.get("placement")} for m in request.sceneMedia]))
    _write_job(job_id, {
        "id": job_id,
        "status": "queued",
        "createdAt": time.time(),
        "updatedAt": time.time(),
        "request": request.model_dump(),
        "result": None,
        "error": "",
        "warnings": media_warnings,
    })
    return {"ok": True, "jobId": job_id, "status": "queued", "warnings": media_warnings}


@app.get("/api/render/jobs/{job_id}")
def get_render_job(job_id: str) -> dict[str, Any]:
    job = _read_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Render job not found.")
    return {"ok": True, **job}


@app.get("/api/render/jobs")
def list_render_jobs(limit: int = 5) -> dict[str, Any]:
    jobs = _recent_render_jobs(limit=max(1, min(limit, 20)))
    return {"ok": True, "jobs": jobs}


@app.get("/api/tasks")
def list_tasks() -> dict[str, Any]:
    TASKS_DIR.mkdir(parents=True, exist_ok=True)
    tasks = []
    for task_dir in sorted(TASKS_DIR.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        if not task_dir.is_dir():
            continue
        summary_path = task_dir / "summary.json"
        video_path = task_dir / "final_video.mp4"
        summary = {}
        if summary_path.exists():
            try:
                summary = json.loads(summary_path.read_text(encoding="utf-8"))
            except Exception:
                pass
        if not summary.get("topic"):
            job_path = RENDER_JOBS_DIR / f"{task_dir.name}.json"
            if job_path.exists():
                try:
                    job_payload = json.loads(job_path.read_text(encoding="utf-8"))
                    request_plan = ((job_payload.get("request") or {}).get("plan") or {})
                    summary["topic"] = request_plan.get("topic") or request_plan.get("hook") or ""
                    summary.setdefault("projectMode", (job_payload.get("request") or {}).get("projectMode", "growth"))
                    summary.setdefault("scriptInputMode", (job_payload.get("request") or {}).get("scriptInputMode", "topic"))
                    summary.setdefault("subtitleTemplateId", (job_payload.get("request") or {}).get("subtitleTemplateId", "signal-yellow"))
                    summary.setdefault("subtitlePosition", (job_payload.get("request") or {}).get("subtitlePosition", "bottom"))
                except Exception:
                    pass
        tasks.append({
            "id": task_dir.name,
            "title": summary.get("topic", "") or task_dir.name,
            "topic": summary.get("topic", ""),
            "duration": summary.get("duration", 0),
            "sceneCount": summary.get("sceneCount", 0),
            "projectMode": summary.get("projectMode", "growth"),
            "scriptInputMode": summary.get("scriptInputMode", "topic"),
            "subtitleTemplateId": summary.get("subtitleTemplateId", "signal-yellow"),
            "subtitlePosition": summary.get("subtitlePosition", "bottom"),
            "styleId": summary.get("styleId", ""),
            "durationId": summary.get("durationId", ""),
            "createdAt": summary.get("createdAt", task_dir.stat().st_mtime),
            "completedAt": summary.get("completedAt", task_dir.stat().st_mtime),
            "hasVideo": video_path.exists(),
            "videoUrl": f"/api/tasks/{task_dir.name}/final_video.mp4" if video_path.exists() else "",
        })
    return {"ok": True, "tasks": tasks}


@app.post("/api/tasks/{task_id}/batch-variants")
def create_task_batch_variants(task_id: str, request: BatchTaskVariantsRequest) -> dict[str, Any]:
    source_job = _read_job(task_id)
    if not source_job:
        raise HTTPException(status_code=404, detail="Studio render job not found.")
    if str(source_job.get("status") or "") != "completed":
        raise HTTPException(status_code=400, detail="Only completed Studio videos can be batch-varied.")
    source_request = dict(source_job.get("request") or {})
    if not source_request.get("plan"):
        raise HTTPException(status_code=400, detail="Studio render job is missing the original render request.")
    count = max(1, min(100, int(request.count or 3)))
    base_subtitle_template = request.subtitleTemplateId.strip() or str(source_request.get("subtitleTemplateId") or "signal-yellow")
    base_subtitle_position = request.subtitlePosition.strip() or str(source_request.get("subtitlePosition") or "bottom")
    created_ids: list[str] = []
    for index in range(count):
        variant_id = f"render_job_{uuid.uuid4().hex[:8]}"
        background_count = max(1, len(BACKGROUND_VIDEOS))
        parent_background_index = int(source_request.get("backgroundIndex") or 0)
        variant_index = index + 1
        subtitle_template = variant_subtitle_template(base_subtitle_template, variant_index)
        subtitle_position = variant_subtitle_position(base_subtitle_position, variant_index)
        variant_request = {
            **source_request,
            "subtitleTemplateId": subtitle_template,
            "subtitlePosition": subtitle_position,
            # Variants must not become duplicate uploads. Rotate the Minecraft
            # background at render time while preserving the approved script,
            # voices, subtitles, and manually selected scene assets.
            "backgroundIndex": (parent_background_index + index + 1) % background_count,
        }
        plan = dict(variant_request.get("plan") or {})
        plan["variantOf"] = task_id
        plan["variantIndex"] = variant_index
        variant_request["plan"] = plan
        _write_job(variant_id, {
            "id": variant_id,
            "status": "queued",
            "createdAt": time.time(),
            "updatedAt": time.time(),
            "request": variant_request,
            "result": None,
            "error": "",
            "parentTaskId": task_id,
            "variantIndex": variant_index,
        })
        created_ids.append(variant_id)
    return {"ok": True, "parentTaskId": task_id, "count": count, "variantTaskIds": created_ids}


@app.get("/api/tasks/{task_id}/final_video.mp4")
def task_video_file(task_id: str):
    safe_id = Path(task_id).name
    target = TASKS_DIR / safe_id / "final_video.mp4"
    if not target.exists():
        raise HTTPException(status_code=404, detail="Task video not found.")
    return FileResponse(target, media_type="video/mp4")


@app.get("/api/render/file")
def render_file(path: str):
    target = Path(path).resolve()
    root = RUNTIME_DIR.resolve()
    try:
        target.relative_to(root)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid render path.") from exc
    if not target.exists():
        raise HTTPException(status_code=404, detail="Render not found.")
    return FileResponse(target)


@app.exception_handler(HTTPException)
def http_exception_handler(request: Request, exc: HTTPException):
    request_id = getattr(request.state, "request_id", "-")
    log.warning(
        "HTTPException request_id=%s method=%s path=%s status=%s detail=%s",
        request_id,
        request.method,
        request.url.path,
        exc.status_code,
        exc.detail,
    )
    return JSONResponse(status_code=exc.status_code, content={"error": exc.detail, "requestId": request_id})


@app.exception_handler(Exception)
def unhandled_exception_handler(request: Request, exc: Exception):
    request_id = getattr(request.state, "request_id", "-")
    log.exception("Unhandled exception request_id=%s method=%s path=%s", request_id, request.method, request.url.path)
    detail = str(exc).strip() or "Internal server error."
    return JSONResponse(status_code=500, content={"error": detail, "requestId": request_id})
