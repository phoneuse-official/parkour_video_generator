from __future__ import annotations

import json
import os
import re
import tempfile
import time
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlparse

from .config import VECTORENGINE_VISION_MODEL
from .scene_intelligence import _is_range_proof_scene, _scene_prefers_compare_capture
from .vectorengine_client import VectorEngineError, _encode_image_data_uri
from .vectorengine_client import chat_completion as ve_chat_completion
from .visual_director_constants import IMAGE_DETAIL_PAGE_HOSTS
from .visual_director_quality import (
    _candidate_host_url,
    _candidate_text_blob,
    _has_evidence_signal,
    _has_product_ui_signal,
    _heuristic_candidate_score,
    _looks_academic_or_template_junk,
    _looks_generic_product_context,
    _needs_evidence_signal,
    _required_term_hits,
)
from .visual_director_reasoning import VisualDirectorError, _execution_json


@dataclass(frozen=True)
class CandidateSelectionDependencies:
    is_direct_image_url: Callable[[str], bool]
    web_asset_allowed_for_scene: Callable[..., bool]
    source_host: Callable[[str], str]
    host_matches: Callable[[str, str], bool]
    looks_like_image_detail_page: Callable[[str], bool]
    scene_intent_dict: Callable[[dict[str, Any]], dict[str, Any]]
    is_explicit_cta_scene_blob: Callable[[str], bool]
    scene_needs_real_product_ui: Callable[[str], bool]
    is_ai_mode: Callable[[str], bool]
    scene_product_match: Callable[[str, dict[str, Any], dict[str, Any]], dict[str, Any] | None]
    strategy_allowed_by_execution_plan: Callable[[dict[str, Any], str], bool]


def fetch_preview_image(url: str, *, timeout: int = 10) -> Path | None:
    """Download a candidate image to a temp path for vision scoring. Returns None on failure."""
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 ProjectX/1.0"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            content_type = str(resp.headers.get("Content-Type") or "").lower()
            if not content_type.startswith("image/"):
                return None
            data = resp.read(2 * 1024 * 1024)
        suffix = ".jpg" if "jpeg" in content_type or "jpg" in content_type else ".png"
        fd, tmp_path = tempfile.mkstemp(suffix=suffix)
        os.close(fd)
        Path(tmp_path).write_bytes(data)
        return Path(tmp_path)
    except Exception:
        return None


def vision_score_candidate(
    image_path: Path,
    scene_line: str,
    scene_visual: str,
    scene_purpose: str,
    *,
    scene_type: str = "",
    required_entities: list[str] | None = None,
) -> tuple[int, str]:
    """Ask Gemini to score how well an image matches the scene. Returns (score 0-10, reason)."""
    try:
        data_uri = _encode_image_data_uri(image_path)
    except VectorEngineError:
        return 0, "Image encoding failed."

    entity_check = ""
    if required_entities:
        joined = ", ".join(required_entities)
        if scene_type == "proof":
            entity_check = f"\nCRITICAL CHECK: Does this image contain data, charts, or evidence about {joined}? If not, score <= 4."
        elif scene_type == "brand_compare":
            entity_check = f"\nCRITICAL CHECK: Does this image show content from BOTH {joined}? If only one or neither is visible, score <= 3."
        elif scene_type == "product_demo":
            entity_check = "\nCRITICAL CHECK: Does this image show a product interface or dashboard? If it's just a logo or stock photo, score <= 4."
        elif scene_type == "brand_focus":
            entity_check = f"\nCRITICAL CHECK: Does this image clearly represent {joined}? If the brand is not recognizable, score <= 4."

    prompt = f"""You are a visual editor for a short-form video. Rate how well this image matches the scene.

Scene line: "{scene_line}"
Visual brief: "{scene_visual}"
Scene purpose: "{scene_purpose}"
{entity_check}
Score the image from 0 to 10:
- 9-10: Perfect match - directly illustrates the specific content (right company, right concept, right emotion)
- 7-8: Good match - clearly related, adds visual value
- 5-6: Weak match - loosely related, generic
- 3-4: Poor match - off-topic or misleading
- 0-2: Wrong - irrelevant, character art, SVG logo, or error page

Return strict JSON only:
{{"score": 7, "reason": "short reason"}}"""

    try:
        payload = ve_chat_completion(
            model=VECTORENGINE_VISION_MODEL,
            temperature=0,
            timeout=20,
            messages=[{
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": data_uri}},
                ],
            }],
        )
        choices = payload.get("choices") or []
        raw = str((choices[0].get("message") or {}).get("content") or "").strip()
        start = raw.find("{")
        end = raw.rfind("}")
        if start >= 0 and end > start:
            parsed = json.loads(raw[start:end + 1])
            score = max(0, min(10, int(parsed.get("score", 0))))
            reason = str(parsed.get("reason") or "")
            return score, reason
    except (VectorEngineError, json.JSONDecodeError, ValueError, TypeError, KeyError):
        pass
    return 0, "Vision scoring failed."


def expected_product_host(directive: dict[str, Any], scene: dict[str, Any]) -> str:
    blob = " ".join(
        [
            str(directive.get("query") or ""),
            str(directive.get("acceptance") or ""),
            str(directive.get("reason") or ""),
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
        ]
    ).lower()
    matches = re.findall(r"\b(?:https?://)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:/[^\s]*)?\b", blob)
    for match in matches:
        host = str(match or "").strip().lower().strip(".")
        if host:
            return host
    return ""


def official_capture_fallback_candidate_gate(
    candidate: dict[str, Any],
    candidate_blob: str,
    *,
    deps: CandidateSelectionDependencies,
) -> tuple[bool, str]:
    source_type = str(candidate.get("source_type") or "").lower().strip()
    asset_type = str(candidate.get("asset_type") or "").lower().strip()
    provider = str(candidate.get("provider") or "").lower().strip()
    candidate_url = str(candidate.get("url") or "").strip()
    thumbnail_url = str(candidate.get("thumbnail_url") or "").strip()
    if source_type in {"webpage", "documentation", "brand", "concept"}:
        return False, "Rejected official-capture fallback that returned a webpage/documentation result instead of an image screenshot."
    if source_type not in {"image", "screenshot", ""} and asset_type not in {"image", "photo", "screenshot"}:
        return False, "Rejected official-capture fallback whose source is not an image/screenshot."
    if not (
        deps.is_direct_image_url(candidate_url)
        or deps.is_direct_image_url(thumbnail_url)
        or provider in {"brave", "serpapi"}
    ):
        return False, "Rejected official-capture fallback without a direct image-search source."
    if not _has_product_ui_signal(candidate_blob):
        return False, "Rejected official-capture fallback that does not look like product UI."
    return True, ""


def passes_candidate_quality_gate(
    *,
    candidate: dict[str, Any],
    directive: dict[str, Any],
    scene: dict[str, Any],
    pick_reason: str,
    deps: CandidateSelectionDependencies,
) -> tuple[bool, str]:
    required_terms = [str(item).strip() for item in list(directive.get("requiredTerms") or []) if str(item).strip()]
    strategy = str(directive.get("strategy") or "")
    scene_type = str(directive.get("sceneType") or "").lower()
    directive_query = str(directive.get("query") or "")
    candidate_blob = _candidate_text_blob(candidate)
    is_page_evidence = strategy in {"webpage_capture", "webpage_clip"} or any(
        token in candidate_blob for token in ("chart", "ranking", "report", "data", "statistics", "table")
    )
    matched_required, total_required = _required_term_hits(candidate, required_terms)
    minimum_required_hits = min(total_required, 2)
    compare_capture = _scene_prefers_compare_capture(scene, required_terms)
    range_proof_scene = _is_range_proof_scene(scene)
    if is_page_evidence and total_required >= 2:
        minimum_required_hits = 1
    if compare_capture and total_required >= 2:
        minimum_required_hits = 2
    if total_required >= 2 and matched_required < minimum_required_hits:
        return False, f"Rejected weak entity match ({matched_required}/{total_required})."
    if total_required == 1 and matched_required < 1:
        return False, "Rejected candidate missing required entity."

    scene_intent = deps.scene_intent_dict(scene)
    evidence_need = str(scene_intent.get("evidence_need") or "medium").lower()

    if (
        scene_type not in {"reaction", "concept", "transition"}
        and evidence_need != "low"
        and _needs_evidence_signal(directive, scene)
        and not _has_evidence_signal(candidate)
        and not is_page_evidence
    ):
        return False, "Rejected candidate missing evidence signal."

    if range_proof_scene and evidence_need == "high":
        chart_like = any(
            token in candidate_blob
            for token in ("chart", "graph", "bar", "table", "ranking", "data visualization")
        )
        if not chart_like and not (is_page_evidence and _has_evidence_signal(candidate)):
            return False, "Rejected range-proof candidate missing structured evidence."
        if total_required >= 2 and is_page_evidence and matched_required < 2:
            return False, "Rejected range-proof page that does not cover both required entities."

    intent_subtype = str(directive.get("intentSubtype") or "").lower()
    expected_host = expected_product_host(directive, scene)
    actual_url_for_host = _candidate_host_url(candidate)
    actual_host_for_gate = deps.source_host(actual_url_for_host)
    official_product_host_for_gate = deps.source_host(str(directive.get("officialProductRoot") or ""))
    if strategy in {"webpage_capture", "webpage_clip"} and not deps.web_asset_allowed_for_scene(scene, directive, topic=""):
        return False, "Rejected webpage capture for a scene contract that does not allow web assets."
    if actual_host_for_gate in IMAGE_DETAIL_PAGE_HOSTS and scene_type not in {"cta", "product_demo", "proof", "brand_compare", "brand_focus"}:
        return False, "Rejected image-detail page for a semantic scene; use the image itself or a generated visual instead."
    if (
        scene_type in {"concept", "reaction", "transition"}
        and strategy in {"brave_image_search", "serpapi_bing_images", "gpt_search"}
        and deps.looks_like_image_detail_page(candidate_blob)
    ):
        return False, "Rejected stock-photo detail page returned by image search; import the image itself or generate the visual."
    if strategy == "webpage_clip" and actual_host_for_gate in IMAGE_DETAIL_PAGE_HOSTS:
        return False, "Rejected image-site detail page as webpage clip; import the media or generate a visual instead."
    if strategy == "webpage_capture" and scene_type in {"concept", "reaction", "transition"} and not directive_query.startswith(("http://", "https://")):
        return False, "Rejected webpage capture for a semantic scene; use direct media or a generated visual instead."
    if intent_subtype in {"mechanism_explainer", "builder_workflow", "scale_visual_proof"} and strategy in {"webpage_capture", "webpage_clip"} and not directive_query.startswith(("http://", "https://")):
        return False, "Rejected webpage asset for an intent that should be visualized semantically, not as a page."
    if (
        strategy in {"webpage_capture", "webpage_clip"}
        and scene_type in {"reaction", "concept", "transition"}
        and not directive_query.startswith(("http://", "https://"))
        and actual_host_for_gate
        and actual_host_for_gate != official_product_host_for_gate
    ):
        return False, "Rejected generic webpage capture for a non-product/non-evidence scene."
    official_capture_fallback_for_gate = bool(directive.get("officialCaptureFallback"))
    if expected_host and scene_type in {"cta", "product_demo", "brand_focus", "brand_compare"} and not official_capture_fallback_for_gate:
        if expected_host not in candidate_blob:
            return False, f"Rejected candidate missing expected product host ({expected_host})."
    if directive_query.startswith("http"):
        expected = urlparse(directive_query)
        actual_url = _candidate_host_url(candidate)
        actual = urlparse(actual_url) if actual_url else None
        expected_netloc = str(expected.netloc or "").lower()
        actual_netloc = str(actual.netloc or "").lower() if actual else ""
        expected_path = expected.path.rstrip("/")
        actual_path = (actual.path.rstrip("/") if actual else "")
        if expected_netloc and actual_netloc and expected_netloc != actual_netloc and scene_type in {"cta", "product_demo", "brand_focus"}:
            return False, "Rejected product scene that drifted away from the official host."
        if scene_type == "cta":
            if "/data" in expected_path and "/data" not in actual_path:
                return False, "Rejected CTA capture that drifted away from the product data page."
            if "/explorer" in expected_path and "/explorer" not in actual_path:
                return False, "Rejected CTA capture that drifted away from the Explorer page."
        if "/leaderboard/" in expected_path and "/leaderboard/" not in actual_path:
            return False, "Rejected proof that drifted away from the expected page path."
        expected_compare = parse_qs(expected.query).get("compare", [])
        if expected_compare and "compare=" not in actual_url:
            return False, "Rejected proof that drifted away from the expected comparison page."
    if "compare=" in candidate_blob and scene_type in {"proof", "brand_compare"} and total_required >= 2:
        required_lower = [term.lower() for term in required_terms]
        compare_hits = sum(1 for term in required_lower if term and term in candidate_blob)
        minimum_compare_hits = 2 if compare_capture or scene_type == "brand_compare" else min(total_required, 2)
        if compare_hits < minimum_compare_hits:
            return False, f"Rejected compare page missing required company set ({compare_hits}/{total_required})."

    reason_lower = str(pick_reason or "").lower()
    vision_match = re.search(r"\[vision:(\d+)/10\]", reason_lower)
    if vision_match and int(vision_match.group(1)) < 6:
        return False, f"Rejected low vision score ({vision_match.group(1)}/10)."

    heuristic_match = re.search(r"\[heuristic:(-?\d+)\]", reason_lower)
    if heuristic_match and int(heuristic_match.group(1)) < 7 and total_required:
        return False, f"Rejected low heuristic score ({heuristic_match.group(1)})."

    if scene_type in {"product_demo", "cta"}:
        actual_url = _candidate_host_url(candidate)
        actual_host = deps.source_host(actual_url)
        expected_query_host = deps.source_host(directive_query)
        official_product_host = deps.source_host(str(directive.get("officialProductRoot") or ""))
        scene_engine_mode = str(directive.get("sceneEngineMode") or "pro").lower()
        has_ui_signal = _has_product_ui_signal(candidate_blob)
        scene_blob = " ".join(
            [
                str(scene.get("line") or ""),
                str(scene.get("visual") or ""),
                str(scene.get("purpose") or ""),
                str(directive.get("sceneMeaning") or ""),
                str(directive.get("visualIntent") or ""),
            ]
        ).lower()
        explicit_cta = deps.is_explicit_cta_scene_blob(scene_blob)
        needs_real_ui = deps.scene_needs_real_product_ui(scene_blob)
        if deps.is_ai_mode(scene_engine_mode):
            official_capture_fallback = bool(directive.get("officialCaptureFallback"))
            if not official_product_host:
                return False, "Rejected AI-mode product scene before official host was resolved."
            if official_capture_fallback:
                if scene_type == "cta":
                    return False, "Rejected AI-mode CTA fallback; CTA must remain a real webpage clip."
                fallback_ok, fallback_reason = official_capture_fallback_candidate_gate(candidate, candidate_blob, deps=deps)
                if not fallback_ok:
                    return False, fallback_reason
            elif not deps.host_matches(official_product_host, actual_host):
                return False, f"Rejected AI-mode product scene from non-official host ({actual_host or 'unknown'}; expected {official_product_host})."
            if scene_type == "cta" and strategy != "webpage_clip":
                return False, "Rejected AI-mode CTA candidate that is not a real webpage clip."
        if scene_type == "product_demo":
            product_match = deps.scene_product_match("", scene, directive)
            product_aliases = [
                str(value or "").strip().lower()
                for value in (
                    [product_match.get("name"), product_match.get("searchName"), *(product_match.get("aliases") or [])]
                    if product_match
                    else []
                )
                if len(str(value or "").strip()) >= 4
            ]
            strict_product_blob = " ".join(
                [
                    str(candidate.get("title") or ""),
                    str(candidate.get("url") or ""),
                    str(candidate.get("page_url") or ""),
                    str(candidate.get("sourceUrl") or ""),
                    str(candidate.get("rationale") or ""),
                ]
            ).lower()
            if product_aliases and not any(
                (alias in strict_product_blob if any(ch in alias for ch in ".:/") else re.search(rf"\b{re.escape(alias)}\b", strict_product_blob))
                for alias in product_aliases
            ):
                return False, "Rejected product screenshot whose image/title does not name the required product."
        if actual_host and official_product_host and actual_host == official_product_host:
            if scene_type == "cta" and not explicit_cta:
                return False, "Rejected official product page for a scene that is not a true CTA."
            if scene_type == "product_demo" and not needs_real_ui:
                return False, "Rejected official product page for a scene that does not actually need the real product UI."
        if _looks_generic_product_context(candidate_blob) and not has_ui_signal:
            return False, "Rejected generic office/lifestyle asset for a product scene."
        if _looks_academic_or_template_junk(candidate_blob):
            return False, "Rejected academic/template image for a product scene."
        if (
            scene_type == "product_demo"
            and any(token in actual_url.lower() for token in ("/docs", "/doc", "/guide", "/reference", "/api"))
            and not any(token in scene_blob for token in ("docs", "documentation", "guide", "api reference", "developer docs"))
        ):
            return False, "Rejected documentation page for a product demo scene."
        if (
            scene_engine_mode == "fast"
            and scene_type == "product_demo"
            and strategy in {"webpage_capture", "webpage_clip"}
            and official_product_host
            and actual_host
            and actual_host != official_product_host
        ):
            return False, "Rejected non-official webpage capture for fast-mode product demo."
        if expected_query_host and actual_host and actual_host != expected_query_host and not has_ui_signal:
            return False, "Rejected off-host product scene without UI evidence."
        if strategy not in {"webpage_capture", "webpage_clip"} and expected_query_host and expected_query_host not in candidate_blob and not has_ui_signal:
            return False, "Rejected product scene that is neither official-host nor clear UI."

    if scene_type in {"proof", "brand_compare", "brand_focus"} and _looks_academic_or_template_junk(candidate_blob):
        return False, "Rejected irrelevant academic/template asset."
    if intent_subtype == "builder_workflow" and any(token in candidate_blob for token in ("landing page", "pricing", "hero section", "homepage")):
        return False, "Rejected marketing page for builder-workflow scene."
    if intent_subtype == "scale_visual_proof" and any(token in candidate_blob for token in ("landing page", "pricing", "homepage")):
        return False, "Rejected marketing page for scale-proof scene."

    return True, ""


def pick_candidate(scene: dict[str, Any], directive: dict[str, Any], candidates: list[dict[str, Any]]) -> dict[str, Any]:
    if not candidates:
        return {"pickIndex": -1, "reason": "No candidates found."}

    scene_line = str(scene.get("line") or "")
    scene_visual = str(scene.get("visual") or "")
    scene_purpose = str(scene.get("purpose") or "")
    pick_scene_type = str(directive.get("sceneType") or "")
    pick_required_entities = [str(t).strip() for t in list(directive.get("requiredTerms") or []) if str(t).strip()]
    top_candidates = candidates[:3]
    if len(top_candidates) == 1:
        return {"pickIndex": 0, "reason": "Only one candidate was available."}

    vision_scores: list[tuple[int, str]] = []
    any_image_scored = False
    vision_deadline = time.monotonic() + 18
    for item in top_candidates:
        if time.monotonic() > vision_deadline:
            vision_scores.append((-1, "timeout - vision scoring budget exceeded"))
            continue
        url = str(item.get("url") or "")
        asset_type = str(item.get("asset_type") or "")
        if asset_type in ("video",) or url.lower().endswith((".mp4", ".webm", ".gif")):
            vision_scores.append((-1, "skipped - video asset"))
            continue
        tmp = fetch_preview_image(url)
        if tmp is None:
            vision_scores.append((-1, "preview fetch failed"))
            continue
        try:
            score, reason = vision_score_candidate(
                tmp, scene_line, scene_visual, scene_purpose,
                scene_type=pick_scene_type,
                required_entities=pick_required_entities,
            )
            vision_scores.append((score, reason))
            any_image_scored = True
        finally:
            try:
                tmp.unlink(missing_ok=True)
            except Exception:
                pass

    if any_image_scored:
        best_index = -1
        min_vision_score = 5 if pick_scene_type in {"proof", "brand_compare"} else 3
        best_score = min_vision_score
        best_reason = ""
        for i, (score, reason) in enumerate(vision_scores):
            if score > best_score:
                best_score = score
                best_index = i
                best_reason = reason
        if best_index >= 0:
            return {"pickIndex": best_index, "reason": f"[vision:{best_score}/10] {best_reason}"}

    heuristic_best_index = 0
    heuristic_best_score = -10_000
    heuristic_best_reason = ""
    for index, item in enumerate(top_candidates):
        score, reason = _heuristic_candidate_score(scene, directive, item)
        if score > heuristic_best_score:
            heuristic_best_index = index
            heuristic_best_score = score
            heuristic_best_reason = reason
    if heuristic_best_score >= 3:
        return {
            "pickIndex": heuristic_best_index,
            "reason": f"[heuristic:{heuristic_best_score}] {heuristic_best_reason}",
        }

    scene_brief = {
        "line": scene_line,
        "visual": scene_visual,
        "purpose": scene_purpose,
    }
    prompt = json.dumps(
        {
            "scene": scene_brief,
            "directive": directive,
            "candidates": [
                {
                    "index": index,
                    "title": item.get("title"),
                    "asset_type": item.get("asset_type"),
                    "source_type": item.get("source_type"),
                    "url": item.get("url"),
                    "rationale": item.get("rationale"),
                    "query": item.get("query"),
                }
                for index, item in enumerate(top_candidates)
            ],
        },
        ensure_ascii=False,
        indent=2,
    )
    try:
        parsed = _execution_json(
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You are the execution selector. "
                        "Pick the single candidate that most closely matches the visual director intent. "
                        "Use targetVisual, mustHaveElements, mustNotHaveElements, visualForm, and acceptance as the source of truth. "
                        "Reject pages or generic images that are only loosely related. "
                        "Return strict JSON only."
                    ),
                },
                {
                    "role": "user",
                    "content": prompt + '\n\nReturn {"pickIndex": number, "reason": "short","matchScore": 0-10} with -1 meaning reject all.',
                },
            ],
            timeout=60,
            deadline_seconds=75,
            retries=0,
            log_label="execution_candidate_selector",
        )
        pick_index = int(parsed.get("pickIndex", -1))
        if 0 <= pick_index < len(top_candidates):
            match_score = float(parsed.get("matchScore", 0) or 0)
            return {
                "pickIndex": pick_index,
                "reason": f"[execution:{match_score:.1f}/10] {str(parsed.get('reason') or '')}".strip(),
            }
    except VisualDirectorError:
        pass
    return {"pickIndex": 0, "reason": "Defaulted to the top ranked candidate."}


def candidate_order(scene: dict[str, Any], directive: dict[str, Any], candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ranked: list[dict[str, Any]] = []
    for index, candidate in enumerate(list(candidates or [])[:5]):
        score, reason = _heuristic_candidate_score(scene, directive, candidate)
        matched_required, total_required = _required_term_hits(candidate, list(directive.get("requiredTerms") or []))
        if total_required:
            score += matched_required * 3
        if _needs_evidence_signal(directive, scene) and _has_evidence_signal(candidate):
            score += 3
            reason = "; ".join(filter(None, [reason, "matched evidence signal"]))
        ranked.append(
            {
                "index": index,
                "score": score,
                "reason": reason or "ranked by heuristic",
            }
        )
    ranked.sort(key=lambda item: item["score"], reverse=True)
    return ranked


def should_try_ai_image(scene: dict[str, Any], directive: dict[str, Any]) -> bool:
    scene_type = str(directive.get("sceneType") or "").lower()
    fallback_mode = str(directive.get("fallbackMode") or "").lower()
    if scene_type in {"transition"}:
        return False
    if scene_type == "reaction" and str(directive.get("strategy") or "") == "skip":
        return False
    if fallback_mode == "skip":
        return False
    if scene_type in {"proof", "cta", "brand_compare", "brand_focus"}:
        return False
    if list(directive.get("requiredTerms") or []) and scene_type not in {"concept", "reaction"}:
        return False
    blob = " ".join(
        [
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
            str(directive.get("acceptance") or ""),
            str(directive.get("reason") or ""),
        ]
    ).lower()
    if any(
        token in blob
        for token in (
            "abstract",
            "metaphor",
            "impossible",
            "visualize a feeling",
            "editorial",
            "illustration",
            "surreal",
            "holographic",
            "cyberpunk",
            "split screen",
            "split-screen",
            "ui mockup",
            "website screenshot",
            "homepage screenshot",
            "search result",
            "answer result",
            "tired programmer",
            "exhausted programmer",
            "late night",
            "laptop screen",
        )
    ):
        return True
    return fallback_mode == "ai-image-first"


def should_upgrade_weak_candidate_to_ai(
    *,
    scene: dict[str, Any],
    directive: dict[str, Any],
    attempt_strategy: str,
    candidate_attempt: dict[str, Any],
    deps: CandidateSelectionDependencies,
) -> bool:
    strategy = str(attempt_strategy or "").lower()
    if strategy not in {"pexels_photo", "pexels_video", "brave_image_search", "serpapi_bing_images", "gpt_search"}:
        return False
    scene_type = str(directive.get("sceneType") or "").lower()
    if scene_type in {"proof", "cta", "reaction", "brand_compare", "brand_focus"}:
        return False
    if not deps.strategy_allowed_by_execution_plan(directive, "generated_ai_image"):
        return False
    score = float(candidate_attempt.get("score") or 0)
    threshold = float(candidate_attempt.get("threshold") or 0)
    target_blob = " ".join(
        str(value or "")
        for value in (
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            directive.get("targetVisual"),
            directive.get("visualIntent"),
            directive.get("query"),
        )
    ).lower()
    highly_specific = len(target_blob.split()) >= 14 or any(
        token in target_blob
        for token in (
            "split screen",
            "split-screen",
            "side by side",
            "before and after",
            "ui mockup",
            "website screenshot",
            "homepage screenshot",
            "search result",
            "answer result",
            "exact text",
            "tired programmer",
            "exhausted programmer",
            "late night",
            "jaw dropping",
            "glowing",
            "surreal",
            "metaphor",
        )
    )
    if not highly_specific and not should_try_ai_image(scene, directive):
        return False
    return score < max(threshold + 8.0, 64.0)


def asset_passes_basic_judge(
    asset: dict[str, Any],
    directive: dict[str, Any],
    *,
    deps: CandidateSelectionDependencies,
) -> tuple[bool, str]:
    media_type = str(asset.get("mediaType") or "").lower()
    filename = str(asset.get("filename") or "").lower()
    size = int(asset.get("size") or 0)
    source_url = str(asset.get("sourceUrl") or "").lower()
    title_blob = " ".join(
        [
            str(asset.get("filename") or ""),
            str(asset.get("label") or ""),
            source_url,
        ]
    ).lower()
    provider = str(asset.get("provider") or "").lower()
    expected_mode = str(directive.get("importMode") or "image")
    scene_type = str(directive.get("sceneType") or "").lower()
    visual_form = str(directive.get("visualForm") or "").lower()
    official_product_root = str(directive.get("officialProductRoot") or "").lower()
    scene_engine_mode = str(directive.get("sceneEngineMode") or "").lower()
    strategy = str(directive.get("strategy") or "").lower()
    if media_type == "image/svg+xml" or filename.endswith(".svg"):
        return False, "Rejected thin SVG asset."
    if provider != "tenor" and any(token in source_url for token in ("tenor.com", "gifdb.com", "imgflip.com", "giphy.com", "family-guy", "stewie", "peter-griffin", "familyguy")):
        return False, "Rejected reaction meme / character-source asset."
    if any(
        token in title_blob
        for token in (
            "domain is for sale",
            "buy this domain",
            "this domain is for sale",
            "domain for sale",
            "afternic",
            "dan.com",
            "sedo",
            "hugedomains",
            "parkingcrew",
            "bodis",
            "coming soon",
            "under construction",
        )
    ):
        return False, "Rejected parked domain / placeholder page."
    if expected_mode == "clip" and not (media_type.startswith("video/") or media_type == "image/gif"):
        return False, "Expected moving material but got a still asset."
    if expected_mode == "image" and not (media_type.startswith("image/") or media_type.startswith("video/")):
        return False, "Unsupported media type."
    if not media_type.startswith("video/") and media_type != "image/gif" and size and size < 6_000:
        return False, "Asset file is too small to be useful."
    if deps.is_ai_mode(scene_engine_mode) and scene_type in {"product_demo", "cta"}:
        official_host = deps.source_host(official_product_root)
        actual_host = deps.source_host(source_url)
        official_capture_fallback = bool(directive.get("officialCaptureFallback"))
        if not official_host:
            return False, "Rejected AI-mode product scene without a resolved official host."
        if official_capture_fallback and filename.startswith("capture_") and not deps.host_matches(official_host, actual_host):
            return False, "Rejected official-capture fallback that screenshotted a third-party webpage instead of importing a real image screenshot."
        if not official_capture_fallback and not deps.host_matches(official_host, actual_host):
            return False, f"Rejected AI-mode product scene from non-official host ({actual_host or 'unknown'}; expected {official_host})."
        if scene_type == "cta" and strategy != "webpage_clip":
            return False, "Rejected AI-mode CTA that is not a real webpage clip."
    if (
        scene_type in {"concept", "reaction", "transition"}
        and filename.startswith("capture_")
        and media_type.startswith("image/")
        and not deps.is_direct_image_url(source_url)
        and not (official_product_root and source_url.startswith(official_product_root))
    ):
        return False, "Rejected webpage screenshot for a semantic scene; use direct media or a generated visual instead."
    if (
        scene_type in {"concept", "reaction", "transition"}
        and not deps.is_direct_image_url(source_url)
        and deps.looks_like_image_detail_page(title_blob)
    ):
        return False, "Rejected stock-photo detail page for a semantic scene; import the image itself or generate the visual."
    if (
        scene_type == "concept"
        and visual_form in {"concept_visual", "developer_workflow", "reaction"}
        and filename.endswith("_clip.mp4")
        and source_url
        and source_url.startswith(("http://", "https://"))
        and not (official_product_root and source_url.startswith(official_product_root))
    ):
        return False, "Rejected webpage clip for a semantic scene; semantic scenes should not resolve to generic site captures."
    if scene_type in {"product_demo", "cta"} and _looks_generic_product_context(title_blob) and not _has_product_ui_signal(title_blob):
        return False, "Rejected generic office/lifestyle asset for a product scene."
    if scene_type in {"proof", "product_demo", "cta", "brand_compare", "brand_focus"} and _looks_academic_or_template_junk(title_blob):
        return False, "Rejected academic/template junk asset."
    return True, "Approved by basic media judge."
