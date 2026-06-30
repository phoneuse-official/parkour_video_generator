from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from typing import Any, Callable

from .config import UPLOADS_DIR
from .vectorengine_client import VectorEngineError, _encode_image_data_uri
from .vectorengine_client import chat_completion as ve_chat_completion
from .visual_director_constants import DIRECTOR_REASONING_MODEL
from .visual_director_reasoning import VisualDirectorError, _director_reasoning_json


log = logging.getLogger("projectX.visual_director")


@dataclass(frozen=True)
class ReviewDependencies:
    scene_blob_for_intent: Callable[[dict[str, Any]], str]
    source_host: Callable[[str], str]
    host_matches: Callable[[str, str], bool]
    scene_needs_real_product_ui: Callable[[str], bool]
    is_product_bridge_scene_blob: Callable[[str], bool]
    is_mechanism_explainer_scene_blob: Callable[[str], bool]
    is_high_value_scene: Callable[[dict[str, Any], dict[str, Any], int], bool]
    decision_visual_family: Callable[[dict[str, Any]], str]
    is_explicit_cta_scene_blob: Callable[[str], bool]
    is_http_url: Callable[[str], bool]
    is_ai_mode: Callable[[str], bool]
    sanitize_fast_mode_query: Callable[[str, str, dict[str, Any], str], str]
    normalize_skip_contract: Callable[[dict[str, Any]], dict[str, Any]]
    build_execution_plan: Callable[..., dict[str, Any]]


def scene_execution_debug(
    *,
    scene: dict[str, Any],
    directive: dict[str, Any],
    decision: dict[str, Any],
    deps: ReviewDependencies,
) -> dict[str, Any]:
    scene_blob = deps.scene_blob_for_intent(
        {
            "line": scene.get("line"),
            "visual": scene.get("visual"),
            "purpose": scene.get("purpose"),
            "sceneMeaning": directive.get("sceneMeaning"),
            "visualIntent": directive.get("visualIntent"),
            "query": directive.get("query"),
            "acceptance": directive.get("acceptance"),
        }
    )
    strategy = str(directive.get("strategy") or "").lower()
    scene_type = str(directive.get("sceneType") or "").lower()
    source_url = str(decision.get("sourceUrl") or "")
    source_host = deps.source_host(source_url)
    official_host = deps.source_host(str(directive.get("officialProductRoot") or ""))
    selected_label = str(decision.get("selectedLabel") or "")
    judge = str(decision.get("judge") or "")
    rewrite_reason = str(directive.get("executionRewriteReason") or "").lower()
    tool_fit = str(directive.get("executionToolFit") or "").lower()

    score = 8.0
    notes: list[str] = []

    if str(decision.get("status") or "") != "approved":
        score = 2.0
        notes.append("Scene did not finish with an approved asset.")
    if "Only one candidate was available." in judge:
        score -= 1.0
        notes.append("Execution was forced by a weak candidate pool.")
    if "Fixed by review director." in judge:
        score -= 0.5
        notes.append("Original execution missed; reviewer had to repair it.")
    if "Generated an AI scene image" in judge or source_url.startswith("generated:"):
        notes.append("Execution used AI generation rather than external search.")
    if strategy in {"webpage_capture", "webpage_clip"} and official_host and source_host == official_host:
        if scene_type == "cta":
            notes.append("Official product host matches a real CTA scene.")
        elif scene_type == "product_demo" and deps.scene_needs_real_product_ui(scene_blob):
            notes.append("Official product host matches a real product-demo scene.")
        else:
            score -= 4.0
            notes.append("Official product host was used even though the scene intent did not require the real product UI.")
    if scene_type == "concept" and strategy in {"webpage_capture", "webpage_clip"}:
        score -= 3.0
        notes.append("Concept scene drifted into a webpage asset instead of a semantic visual.")
    if (
        strategy in {"webpage_capture", "webpage_clip"}
        and ("ai generation" in rewrite_reason or "generated_ai_image" in tool_fit)
    ):
        score -= 2.5
        notes.append("Execution rewrite recommended generation, but the final asset still drifted into a webpage tool.")
    if scene_type == "proof" and strategy == "webpage_capture" and any(host in source_host for host in ("envato.com", "elements.envato.com")):
        score -= 3.5
        notes.append("Proof scene landed on a marketplace/webpage screenshot instead of a stronger evidence visual.")
    if scene_type == "proof" and strategy in {"pexels_photo", "pexels_video"}:
        score -= 1.5
        notes.append("Proof scene fell back to stock media; evidence strength is lower.")
    if scene_type == "reaction" and strategy == "skip":
        notes.append("Director intentionally left this as a clean reaction beat.")
    if scene_type == "concept" and deps.is_product_bridge_scene_blob(scene_blob) and strategy in {"brave_image_search", "serpapi_bing_images", "gpt_search"} and any(
        token in source_url.lower() for token in ("landing", "pricing", "homepage", "hero")
    ):
        score -= 2.5
        notes.append("Bridge scene search result drifted toward a marketing/product page instead of builder workflow.")
    if scene_type == "concept" and deps.is_mechanism_explainer_scene_blob(scene_blob) and strategy not in {"generated_ai_image", "gif_search", "pexels_video", "pexels_photo", "skip"}:
        score -= 2.0
        notes.append("Mechanism-explainer scene used a weak asset form for the intended explanation.")
    if scene_type == "product_demo" and strategy == "webpage_clip" and official_host and source_host == official_host:
        notes.append("Product demo is showing the official site as intended.")
    if scene_type == "cta" and strategy == "webpage_clip" and official_host and source_host == official_host:
        notes.append("CTA is using the official product site as intended.")
    if str(directive.get("sceneEngineMode") or "").lower() == "ai" and scene_type in {"product_demo", "cta"}:
        if not official_host:
            score -= 4.0
            notes.append("AI-mode product scene has no resolved official host.")
        elif not deps.host_matches(official_host, source_host):
            score -= 5.0
            notes.append(f"AI-mode product scene used non-official host {source_host or 'unknown'} instead of {official_host}.")
        elif scene_type == "product_demo":
            notes.append("AI-mode product scene stayed on the official host.")

    score = max(1.0, min(10.0, round(score, 1)))
    headline = (
        "Execution closely matches the director intent."
        if score >= 8.5
        else "Execution is usable but not perfectly aligned with the director intent."
        if score >= 6.5
        else "Execution drifted away from the director intent."
    )
    return {
        "score": score,
        "headline": headline,
        "notes": notes,
        "targetVisual": str(directive.get("visualIntent") or scene.get("visual") or ""),
        "sceneMeaning": str(directive.get("sceneMeaning") or ""),
        "query": str(directive.get("query") or ""),
        "strategy": strategy,
        "sceneType": scene_type,
        "selectedLabel": selected_label,
        "sourceHost": source_host,
        "executionRewriteReason": str(directive.get("executionRewriteReason") or ""),
        "executionToolFit": str(directive.get("executionToolFit") or ""),
    }


def review_director(
    *,
    scene_decisions: list[dict[str, Any]],
    scenes: list[dict[str, Any]],
    topic: str,
    project_mode: str,
    deps: ReviewDependencies,
) -> list[dict[str, Any]]:
    """Claude reviews the full cut, Gemini vision-checks approved images, returns fixes for weak scenes."""
    vision_failures: dict[int, str] = {}
    for item in scene_decisions:
        if str(item.get("status") or "") != "approved":
            continue
        idx = int(item.get("sceneIndex", -1))
        filename = str(item.get("selectedLabel") or "")
        if not filename or not filename.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
            continue
        asset_path = UPLOADS_DIR / filename
        if not asset_path.exists():
            continue
        scene = scenes[idx] if 0 <= idx < len(scenes) else {}
        line = str(scene.get("line") or "")
        visual = str(scene.get("visual") or "")
        try:
            data_uri = _encode_image_data_uri(asset_path)
        except VectorEngineError:
            continue
        vision_prompt = f"""Look at this image. It is supposed to be the visual for this line in a short video:

Line: "{line}"
Visual brief: "{visual}"

Answer these questions:
1. Does this image clearly relate to what the line is saying? (yes/no)
2. Is the image readable and clear, not blurry, blank, or showing an error page? (yes/no)
3. If it's a webpage screenshot, does it show the main content (not a cookie popup, login wall, or footer)? (yes/no/not-a-webpage)

Return JSON: {{"pass": true/false, "reason": "short reason"}}"""
        try:
            payload = ve_chat_completion(
                model="gemini-3.1-flash-preview",
                temperature=0,
                timeout=15,
                messages=[{
                    "role": "user",
                    "content": [
                        {"type": "text", "text": vision_prompt},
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
                if not parsed.get("pass", True):
                    vision_failures[idx] = str(parsed.get("reason") or "Vision check failed")
                    log.info("review_director vision_fail: index=%d reason=%s", idx, vision_failures[idx])
        except (VectorEngineError, json.JSONDecodeError, ValueError, TypeError, KeyError):
            pass

    scene_summaries: list[str] = []
    has_problems = False
    for item in scene_decisions:
        idx = int(item.get("sceneIndex", -1))
        status = item.get("status", "?")
        dr = item.get("directive") or {}
        strategy = dr.get("strategy", "?")
        source = str(item.get("sourceUrl") or "")[:60]
        meaning = dr.get("sceneMeaning", "")
        line = scenes[idx].get("line", "") if 0 <= idx < len(scenes) else ""
        judge = item.get("judge", "")
        debug = scene_execution_debug(
            scene=scenes[idx] if 0 <= idx < len(scenes) else {},
            directive=dr,
            decision=item,
            deps=deps,
        ) if 0 <= idx < len(scenes) else {}

        summary = f"Scene {idx}: status={status}, strategy={strategy}, line={str(line)[:60]}"
        if meaning:
            summary += f", meaning={meaning}"
        if source:
            summary += f", source={source}"
        if judge:
            summary += f", judge={str(judge)[:60]}"
        if debug:
            summary += f", executionScore={debug.get('score')}, target={str(debug.get('targetVisual') or '')[:60]}"
            notes = list(debug.get("notes") or [])
            if notes:
                summary += f", executionNotes={'; '.join(str(n) for n in notes[:2])}"
        if idx in vision_failures:
            summary += f", VISION_FAILED={vision_failures[idx]}"
            has_problems = True
        scene_summaries.append(summary)

        if status != "approved" or "deterministic_fallback" in source:
            has_problems = True
        if status == "approved" and not item.get("selectedAssetId") and not item.get("cleanBeat"):
            has_problems = True
        if status == "approved" and item.get("budgetDeferred") and not item.get("selectedAssetId"):
            summary += ", EMPTY_SCENE=approved but no visual asset, screen is blank"
            has_problems = True
        high_value = deps.is_high_value_scene(scenes[idx] if 0 <= idx < len(scenes) else {}, dr, idx) if 0 <= idx < len(scenes) else False
        if debug and float(debug.get("score") or 0) < (8.0 if high_value else 7.0):
            has_problems = True

    if not has_problems:
        return []

    prompt = f"""You are the review director. You are judging whether the final chosen media actually matches the visual director's intent.

Your job: look at every scene below. Fix scenes that are:
- pending, empty, or failed
- using a deterministic fallback
- marked VISION_FAILED (Gemini looked at the image and said it doesn't match)
- marked EMPTY_SCENE (approved but has no visual asset - the audience sees a blank screen)
- marked with a low executionScore because the final asset drifted from the target visual

Think about what the LINE means in context, not what keywords it contains.
The visual director intent is the source of truth. The real page should only appear when the scene actually needs a real page, product UI, or CTA.

Available strategies: gif_search, pexels_photo, pexels_video, webpage_capture, webpage_clip, brave_image_search, serpapi_bing_images, gpt_search, generated_ai_image

Topic: {topic}
Project mode: {project_mode}

Current cut:
{chr(10).join(scene_summaries)}

Return JSON with ONLY the scenes that need fixing:
{{
  "fixes": [
    {{
      "sceneIndex": 1,
      "fixType": "wrong_tool|wrong_query|wrong_asset|missing_required_element|contains_forbidden_element|weak_semantic_match",
      "reason": "why the current result is wrong",
      "recommendedAction": "switch_tool|rewrite_query|repick_asset",
      "strategy": "optional strategy when switch_tool is needed",
      "query": "optional query when rewrite_query or switch_tool is needed",
      "mustKeep": ["optional key elements that must stay"],
      "mustAvoid": ["optional elements that must not appear"]
    }}
  ]
}}

If all scenes are fine, return {{"fixes": []}}.
Do NOT fix scenes that are already approved with good assets and passed vision check.

Hard rules:
- CTA scenes must use webpage_clip of the real destination page. Do not propose generated_ai_image, gif_search, or webpage_capture for CTA.
- Product demo scenes must prefer real product UI (webpage_clip or webpage_capture). Do not propose generated_ai_image for product_demo.
- Proof scenes that need real evidence must not be fixed with generated_ai_image.
- Hook scenes and product-bridge scenes need stronger-than-average visuals. If executionScore is low, fix them aggressively instead of letting them pass.
- Brand-focus scenes should not stay as weak generic generated art when a more specific scene can be found."""

    try:
        parsed = _director_reasoning_json(
            messages=[
                {"role": "system", "content": "You are a review director. Compare the final result to the director intent, then fix weak scenes with better strategies. Return exact JSON only."},
                {"role": "user", "content": prompt},
            ],
            temperature=0,
            request_timeout=60,
            deadline_seconds=70,
            retries=0,
            model=DIRECTOR_REASONING_MODEL,
            log_label="review_director",
        )
        fixes = list(parsed.get("fixes") or [])
        normalized_fixes: list[dict[str, Any]] = []
        for fix in fixes:
            if not isinstance(fix, dict) or "sceneIndex" not in fix:
                continue
            item = dict(fix)
            item["fixType"] = str(item.get("fixType") or "").strip().lower()
            item["recommendedAction"] = str(item.get("recommendedAction") or "").strip().lower()
            item["strategy"] = str(item.get("strategy") or "").strip().lower()
            item["query"] = str(item.get("query") or "").strip()
            item["mustKeep"] = [str(v).strip() for v in list(item.get("mustKeep") or []) if str(v).strip()]
            item["mustAvoid"] = [str(v).strip() for v in list(item.get("mustAvoid") or []) if str(v).strip()]
            normalized_fixes.append(item)
        log.info("review_director: %d fix(es) suggested, %d vision failures", len(normalized_fixes), len(vision_failures))
        return normalized_fixes
    except (VisualDirectorError, json.JSONDecodeError, ValueError, TypeError) as exc:
        log.warning("review_director LLM failed: %s", exc)
        return []


def video_level_qa(
    *,
    scene_decisions: list[dict[str, Any]],
    imported_assets: list[dict[str, Any]],
    total_scenes: int,
    scenes: list[dict[str, Any]] | None = None,
    deps: ReviewDependencies,
) -> dict[str, Any]:
    approved = [item for item in scene_decisions if str(item.get("status") or "") == "approved"]
    pending = [item for item in scene_decisions if str(item.get("status") or "") == "pending"]
    unresolved = [item for item in scene_decisions if str(item.get("status") or "") == "unresolved"]
    empty = [item for item in scene_decisions if str(item.get("status") or "") == "empty"]

    issues: list[str] = []
    blocking_issues: list[dict[str, Any]] = []
    strengths: list[str] = []
    flagged_scenes: list[int] = []
    scene_list = list(scenes or [])

    def _scene_for(index: int) -> dict[str, Any]:
        return scene_list[index] if 0 <= index < len(scene_list) else {}

    def _scene_qa_blob(scene: dict[str, Any], directive: dict[str, Any]) -> str:
        scene_values = [
            scene.get("line"),
            scene.get("visual"),
            scene.get("purpose"),
            scene.get("scenePurpose"),
            scene.get("sceneType"),
            scene.get("delivery"),
            scene.get("viralLane"),
            scene.get("cta"),
            scene.get("bridge"),
        ]
        if isinstance(scene.get("tags"), list):
            scene_values.extend(scene.get("tags") or [])
        directive_values = [
            directive.get("line"),
            directive.get("visual"),
            directive.get("purpose"),
            directive.get("sceneMeaning"),
            directive.get("visualIntent"),
            directive.get("sceneType"),
            directive.get("targetVisual"),
            directive.get("acceptance"),
            directive.get("query"),
        ]
        return " ".join(str(value or "") for value in [*scene_values, *directive_values]).lower()

    def _is_ad_or_product_scene(scene: dict[str, Any], directive: dict[str, Any]) -> bool:
        scene_type = str(directive.get("sceneType") or scene.get("sceneType") or "").lower()
        if scene_type in {"cta", "product_demo"}:
            return True
        blob = _scene_qa_blob(scene, directive)
        return any(
            token in blob
            for token in (
                "soft product",
                "ad scene",
                "soft ad",
                "advertis",
                "videocoding",
                "comment vc",
                "dm you the link",
                "product-led",
            )
        )

    approved_ratio = (len(approved) / float(max(1, total_scenes))) if total_scenes else 0.0
    if approved_ratio >= 0.85:
        strengths.append("Most scenes were approved with media.")
    elif approved_ratio >= 0.65:
        strengths.append("A majority of scenes were approved, but some gaps remain.")
    else:
        issues.append("Too many scenes were left unresolved or unfilled.")

    if empty or unresolved:
        indexes = [int(item.get("sceneIndex") or 0) for item in [*empty, *unresolved]]
        flagged_scenes.extend(indexes)
        issues.append(f"Scenes without a strong final asset: {indexes}.")

    if pending:
        indexes = [int(item.get("sceneIndex") or 0) for item in pending]
        flagged_scenes.extend(indexes)
        issues.append(f"Scenes still pending manual or secondary review: {indexes}.")

    families = [deps.decision_visual_family(item) for item in approved]
    longest_family_run = 0
    current_run = 0
    previous_family = ""
    for family in families:
        current_run = current_run + 1 if family == previous_family else 1
        longest_family_run = max(longest_family_run, current_run)
        previous_family = family
    if longest_family_run >= 3:
        issues.append("The cut still has a repetitive visual rhythm in consecutive approved scenes.")
    elif longest_family_run <= 2 and approved:
        strengths.append("Approved scenes show at least some visual-form variation.")

    generated_count = sum(1 for item in approved if deps.decision_visual_family(item).startswith(("generated", "data-")))
    longest_generated_run = 0
    current_generated_run = 0
    for item in approved:
        family = deps.decision_visual_family(item)
        if family.startswith(("generated", "data-")):
            current_generated_run += 1
            longest_generated_run = max(longest_generated_run, current_generated_run)
        else:
            current_generated_run = 0
    justified_generated_indexes: list[int] = []
    weak_generated_indexes: list[int] = []
    weak_high_value_indexes: list[int] = []
    for item in approved:
        directive = dict(item.get("directive") or {})
        strategy = str(directive.get("strategy") or "").lower()
        scene_type = str(directive.get("sceneType") or "").lower()
        visual_form = str(directive.get("visualForm") or "").lower()
        source_url = str(item.get("sourceUrl") or "")
        scene_index = int(item.get("sceneIndex") or 0)
        high_value = deps.is_high_value_scene({}, directive, scene_index)
        if strategy != "generated_ai_image":
            continue
        if source_url.startswith("generated:deterministic_fallback"):
            weak_generated_indexes.append(scene_index)
            if high_value:
                weak_high_value_indexes.append(scene_index)
            continue
        if scene_type in {"concept", "reaction"} and visual_form in {"concept_visual", "reaction", "developer_workflow", "scale_visual"}:
            justified_generated_indexes.append(scene_index)
            continue
        if any(
            token in " ".join(
                str(value or "")
                for value in (
                    directive.get("visual"),
                    directive.get("acceptance"),
                    directive.get("sceneMeaning"),
                    directive.get("visualIntent"),
                    directive.get("query"),
                )
            ).lower()
            for token in (
                "whiteboard",
                "written",
                "crossed out",
                "highlighted",
                "job listing",
                "bullet points",
                "handwritten",
                "equation",
                "split-screen",
            )
        ):
            justified_generated_indexes.append(scene_index)
        else:
            weak_generated_indexes.append(scene_index)
            if high_value:
                weak_high_value_indexes.append(scene_index)
    fallback_count = sum(
        1 for item in approved
        if str((item.get("directive") or {}).get("strategy") or "").lower() == "generated_data_visual"
        and str(item.get("sourceUrl") or "").startswith("generated:")
    )
    if fallback_count >= 2:
        issues.append(f"Too many scenes ({fallback_count}) rely on deterministic generated fallback visuals.")
    if weak_generated_indexes:
        issues.append(f"Some generated scenes still look like weak fallback instead of justified custom visuals: {sorted(set(weak_generated_indexes))}.")
    if longest_generated_run >= 3:
        issues.append(f"Too many generated scenes appear back-to-back (max generated run: {longest_generated_run}).")
    if weak_high_value_indexes:
        flagged_scenes.extend(weak_high_value_indexes)
        issues.append(f"High-value scenes still rely on weak generated visuals: {sorted(set(weak_high_value_indexes))}.")
    elif justified_generated_indexes:
        strengths.append("Custom concept scenes correctly used AI generation instead of drifting into unrelated stock or webpage captures.")
    elif generated_count == 0 and approved:
        strengths.append("No generated fallback was needed in the approved scenes.")

    source_hosts: dict[str, int] = {}
    host_urls: dict[str, set[str]] = {}
    for item in approved:
        source_url = str(item.get("sourceUrl") or "")
        host = deps.source_host(source_url)
        if host:
            source_hosts[host] = int(source_hosts.get(host) or 0) + 1
            host_urls.setdefault(host, set()).add(source_url)
    dominant_host = ""
    dominant_count = 0
    if source_hosts:
        dominant_host, dominant_count = max(source_hosts.items(), key=lambda pair: pair[1])
        dominant_unique_urls = len(host_urls.get(dominant_host) or set())
        if dominant_count >= max(3, round(len(approved) * 0.6)) and dominant_unique_urls <= 2:
            issues.append(f"One source still dominates too much of the final cut: {dominant_host}.")
        elif dominant_count >= max(3, round(len(approved) * 0.6)):
            strengths.append("A trusted source provides multiple distinct proof pages without repeating the exact same asset.")
        else:
            strengths.append("Approved scenes draw from a reasonably diverse set of sources.")

    weak_evidence_indexes: list[int] = []
    weak_cta_indexes: list[int] = []
    non_official_product_indexes: list[int] = []
    capture_query_indexes: list[int] = []
    motion_card_indexes: list[int] = []
    weak_ad_tail_indexes: list[int] = []
    for item in approved:
        directive = dict(item.get("directive") or {})
        scene_type = str(directive.get("sceneType") or "").lower()
        strategy = str(directive.get("strategy") or "").lower()
        scene_engine_mode = str(directive.get("sceneEngineMode") or "").lower()
        scene_index = int(item.get("sceneIndex") or 0)
        scene = _scene_for(scene_index)
        source_host = deps.source_host(str(item.get("sourceUrl") or ""))
        official_host = deps.source_host(str(directive.get("officialProductRoot") or ""))
        query_value = str(directive.get("query") or "").strip()
        evidence_blob = " ".join(
            str(value or "")
            for value in (
                directive.get("line"),
                directive.get("visual"),
                directive.get("purpose"),
                directive.get("query"),
                directive.get("acceptance"),
                directive.get("sceneMeaning"),
                directive.get("visualIntent"),
            )
        ).lower()
        combined_blob = f"{evidence_blob} {_scene_qa_blob(scene, directive)}"
        real_ui_required = deps.scene_needs_real_product_ui(evidence_blob) or deps.is_explicit_cta_scene_blob(evidence_blob)
        requires_real_evidence = (
            ((scene_type in {"cta", "product_demo"}) and real_ui_required)
            or (
                scene_type in {"proof", "brand_compare", "brand_focus"}
                and (
                    bool(list(directive.get("requiredTerms") or []))
                    or bool(re.search(r"\$\s?\d|\b\d+(?:k|m|%)\b", " ".join(
                        str(value or "")
                        for value in (
                            directive.get("line"),
                            directive.get("visual"),
                            directive.get("purpose"),
                            directive.get("query"),
                            directive.get("acceptance"),
                        )
                    ).lower()))
                    or any(token in " ".join(
                        str(value or "")
                        for value in (
                            directive.get("visual"),
                            directive.get("acceptance"),
                            directive.get("sceneMeaning"),
                            directive.get("visualIntent"),
                        )
                    ).lower() for token in ("website", "dashboard", "interface", "homepage", "job board", "screenshot"))
                )
            )
        )
        is_motion_card = strategy == "generated_motion_card" or "generated:motion_card" in str(item.get("sourceUrl") or "").lower()
        if is_motion_card:
            motion_card_indexes.append(scene_index)
        if _is_ad_or_product_scene(scene, directive) and strategy in {"generated_motion_card", "generated_data_visual", "skip"}:
            weak_ad_tail_indexes.append(scene_index)
        elif _is_ad_or_product_scene(scene, directive) and is_motion_card:
            weak_ad_tail_indexes.append(scene_index)
        if requires_real_evidence and strategy in {"generated_ai_image", "generated_motion_card", "generated_data_visual", "veo_clip", "skip"}:
            weak_evidence_indexes.append(scene_index)
        if scene_type == "cta" and strategy != "webpage_clip":
            weak_cta_indexes.append(scene_index)
        if strategy in {"webpage_capture", "webpage_clip"} and not deps.is_http_url(query_value):
            capture_query_indexes.append(scene_index)
        if deps.is_ai_mode(scene_engine_mode) and scene_type in {"product_demo", "cta"}:
            official_capture_fallback = bool(directive.get("officialCaptureFallback"))
            if not official_host:
                non_official_product_indexes.append(scene_index)
            elif official_capture_fallback:
                if strategy in {"webpage_capture", "webpage_clip"} and not deps.host_matches(official_host, source_host):
                    non_official_product_indexes.append(scene_index)
            elif not deps.host_matches(official_host, source_host):
                non_official_product_indexes.append(scene_index)
        if _is_ad_or_product_scene(scene, directive) and any(
            token in combined_blob
            for token in ("website", "dashboard", "demo", "product", "tool", "app", "link", "cta")
        ) and strategy in {"generated_motion_card", "generated_data_visual", "skip"}:
            weak_evidence_indexes.append(scene_index)
    if weak_evidence_indexes:
        flagged_scenes.extend(weak_evidence_indexes)
        issues.append(f"High-value scenes are still using weak visual forms: {sorted(set(weak_evidence_indexes))}.")
    if weak_cta_indexes:
        flagged_scenes.extend(weak_cta_indexes)
        issues.append(f"CTA scenes must be real webpage clips, but these were not: {sorted(set(weak_cta_indexes))}.")
    if capture_query_indexes:
        flagged_scenes.extend(capture_query_indexes)
        issues.append(f"Webpage capture/clip scenes had non-URL queries: {sorted(set(capture_query_indexes))}.")
    if non_official_product_indexes:
        flagged_scenes.extend(non_official_product_indexes)
        issues.append(f"AI-mode product scenes used non-official or unresolved hosts: {sorted(set(non_official_product_indexes))}.")
    if motion_card_indexes:
        flagged_scenes.extend(motion_card_indexes)
        if len(motion_card_indexes) >= 2:
            issues.append(f"Too many scenes are still motion cards instead of real visual material: {sorted(set(motion_card_indexes))}.")
    if weak_ad_tail_indexes:
        weak_ad_tail_indexes = sorted(set(weak_ad_tail_indexes))
        flagged_scenes.extend(weak_ad_tail_indexes)
        issues.append(f"Ad/product scenes still use placeholder visual forms: {weak_ad_tail_indexes}.")
        blocking_issues.append({
            "code": "weak_ad_product_visuals",
            "message": "Ad/product scenes must use real broll, product UI, webpage clips, GIFs, or selected assets instead of motion cards/data placeholders.",
            "sceneIndexes": weak_ad_tail_indexes,
        })
    if weak_cta_indexes:
        blocking_issues.append({
            "code": "cta_not_real_webpage_clip",
            "message": "CTA scenes must resolve to a real webpage clip before the cut is considered publish-ready.",
            "sceneIndexes": sorted(set(weak_cta_indexes)),
        })
    if non_official_product_indexes:
        blocking_issues.append({
            "code": "product_scene_not_official",
            "message": "Product scenes should use official product pages or approved uploaded product assets.",
            "sceneIndexes": sorted(set(non_official_product_indexes)),
        })

    cta_real = any(
        str((item.get("directive") or {}).get("sceneType") or "").lower() == "cta"
        and str((item.get("directive") or {}).get("strategy") or "").lower() in {"webpage_clip"}
        for item in approved
    )
    if cta_real:
        strengths.append("CTA scenes are using real product-facing material instead of synthetic fallback.")

    score = 100
    score -= len(empty) * 12
    score -= len(unresolved) * 14
    score -= len(pending) * 6
    score -= max(0, longest_family_run - 2) * 8
    score -= len(weak_generated_indexes) * 6
    score -= max(0, longest_generated_run - 2) * 10
    score -= fallback_count * 8
    dominant_unique_urls = len(host_urls.get(dominant_host) or set()) if dominant_host else 0
    if dominant_count >= max(3, round(len(approved) * 0.6)) and dominant_unique_urls <= 2:
        score -= 10
    if weak_evidence_indexes:
        score -= min(18, len(weak_evidence_indexes) * 6)
    if weak_cta_indexes:
        score -= min(20, len(weak_cta_indexes) * 10)
    if motion_card_indexes:
        score -= min(20, max(0, len(set(motion_card_indexes)) - 1) * 6)
    if weak_ad_tail_indexes:
        score -= min(28, len(set(weak_ad_tail_indexes)) * 10)
    if weak_high_value_indexes:
        score -= min(20, len(set(weak_high_value_indexes)) * 8)
    if capture_query_indexes:
        score -= min(20, len(set(capture_query_indexes)) * 8)
    if non_official_product_indexes:
        score -= min(35, len(set(non_official_product_indexes)) * 12)
    if blocking_issues:
        score = min(score, 64 if len(blocking_issues) >= 2 else 72)
    score = max(0, min(100, score))

    readiness = "strong" if score >= 78 else ("mixed" if score >= 55 else "weak")
    summary = (
        "High-confidence cut with healthy visual coverage."
        if readiness == "strong"
        else "Mixed-quality cut: some scenes are strong, but key weaknesses remain."
        if readiness == "mixed"
        else "Weak cut: too many unresolved or repetitive scenes remain."
    )

    return {
        "score": score,
        "readiness": readiness,
        "summary": summary,
        "approvedCount": len(approved),
        "pendingCount": len(pending),
        "emptyCount": len(empty),
        "unresolvedCount": len(unresolved),
        "generatedCount": generated_count,
        "generatedRunMax": longest_generated_run,
        "fallbackCount": fallback_count,
        "dominantHost": dominant_host,
        "flaggedScenes": sorted(set(flagged_scenes)),
        "issues": issues,
        "blockingIssues": blocking_issues,
        "needsManualReview": bool(blocking_issues or score < 55),
        "strengths": strengths,
    }


def apply_review_fix(
    *,
    directive: dict[str, Any],
    fix: dict[str, Any],
    scene: dict[str, Any],
    topic: str,
    deps: ReviewDependencies,
) -> tuple[dict[str, Any], bool]:
    updated = dict(directive)
    fix_type = str(fix.get("fixType") or "").lower().strip()
    action = str(fix.get("recommendedAction") or "").lower().strip()
    new_strategy = str(fix.get("strategy") or "").lower().strip()
    new_query = str(fix.get("query") or "").strip()
    must_keep = [str(v).strip() for v in list(fix.get("mustKeep") or []) if str(v).strip()]
    must_avoid = [str(v).strip() for v in list(fix.get("mustAvoid") or []) if str(v).strip()]
    allowed = {
        "gif_search",
        "pexels_photo",
        "pexels_video",
        "webpage_capture",
        "webpage_clip",
        "brave_image_search",
        "serpapi_bing_images",
        "gpt_search",
        "generated_ai_image",
        "generated_data_visual",
        "skip",
    }
    changed = False

    if must_keep:
        current = [str(v).strip() for v in list(updated.get("mustHaveElements") or []) if str(v).strip()]
        updated["mustHaveElements"] = list(dict.fromkeys(current + must_keep))
        changed = True
    if must_avoid:
        current = [str(v).strip() for v in list(updated.get("mustNotHaveElements") or []) if str(v).strip()]
        updated["mustNotHaveElements"] = list(dict.fromkeys(current + must_avoid))
        changed = True

    if action == "switch_tool" and new_strategy in allowed:
        updated["strategy"] = new_strategy
        updated["query"] = deps.sanitize_fast_mode_query(new_strategy, new_query or str(updated.get("query") or ""), scene, topic)
        updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer switched the tool to better match the director intent.")
        updated["executionToolFit"] = f"{new_strategy} selected after reviewer rejection."
        changed = True
    elif action == "rewrite_query":
        strategy = str(updated.get("strategy") or "").lower().strip()
        if strategy and new_query:
            updated["query"] = deps.sanitize_fast_mode_query(strategy, new_query, scene, topic)
            updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer rewrote the query while keeping the tool fixed.")
            changed = True
    elif action == "repick_asset":
        updated["reviewRepickOnly"] = True
        updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer requested a better candidate from the same tool family.")
        changed = True
    else:
        if fix_type == "wrong_tool" and new_strategy in allowed:
            updated["strategy"] = new_strategy
            updated["query"] = deps.sanitize_fast_mode_query(new_strategy, new_query or str(updated.get("query") or ""), scene, topic)
            updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer corrected the tool choice.")
            updated["executionToolFit"] = f"{new_strategy} selected after reviewer correction."
            changed = True
        elif fix_type in {"wrong_query", "missing_required_element", "contains_forbidden_element", "weak_semantic_match"} and new_query:
            strategy = str(updated.get("strategy") or "").lower().strip()
            if strategy:
                updated["query"] = deps.sanitize_fast_mode_query(strategy, new_query, scene, topic)
                updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer tightened the query to improve semantic match.")
                changed = True
        elif fix_type == "wrong_asset":
            updated["reviewRepickOnly"] = True
            updated["executionRewriteReason"] = str(fix.get("reason") or "Reviewer requested a better asset from the same tool family.")
            changed = True

    updated = deps.normalize_skip_contract(updated)
    updated = deps.build_execution_plan(scene, updated, topic=topic)
    return updated, changed
