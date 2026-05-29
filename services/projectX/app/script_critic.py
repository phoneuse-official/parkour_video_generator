from __future__ import annotations

import re
from typing import Any


TOOL_QUERY_KEYS = (
    "gpt_search",
    "pexels_photo",
    "pexels_video",
    "brave_image_search",
    "serpapi_bing_images",
    "page_capture",
    "gif_search",
    "ai_image",
)


def _clean_text(value: Any) -> str:
    return " ".join(str(value or "").replace("\u2019", "'").replace("\u2014", "-").split()).strip()


def _short_stock_query(text: str, *, limit: int = 6) -> str:
    words = [
        word
        for word in re.findall(r"[A-Za-z0-9][A-Za-z0-9+#.-]*", text.lower())
        if word not in {"the", "and", "that", "this", "with", "from", "into", "your", "you", "for", "but", "are", "was"}
    ]
    return " ".join(words[:limit]).strip() or text[:80]


def classify_viral_lane(text: str) -> str:
    blob = _clean_text(text).lower()
    if any(token in blob for token in ("windows", "internet", "router", "bandwidth", "ping", "latency", "gaming", "setting", "checkbox")):
        return "hidden_fix_loss_aversion"
    if any(token in blob for token in ("privacy", "tracking", "data broker", "search history", "delete your data", "exposed")):
        return "privacy_threat_cleanup_lead_magnet"
    if any(token in blob for token in ("free ai", "free tool", "comment", "dm you", "link", "subscription", "local model", "claude")):
        return "free_ai_tool_lead_magnet"
    if any(token in blob for token in ("aws", "cloud", "bill", "cost", "devops", "kubernetes", "server", "deploy")):
        return "cloud_cost_devops_pain"
    if any(token in blob for token in ("rag", "agent", "llm", "vector", "prompt", "workflow", "automation")):
        return "ai_engineer_pain"
    if any(token in blob for token in ("how does", "actually works", "why does", "mystery", "secret", "hidden")):
        return "big_technical_mystery"
    if any(token in blob for token in ("fix", "setting", "faster", "slow", "hidden", "stop doing")):
        return "hidden_fix_loss_aversion"
    return "general_retention_explainer"


def infer_scene_purpose(scene: dict[str, Any], index: int, total: int) -> str:
    blob = _clean_text(" ".join([scene.get("purpose", ""), scene.get("line", ""), scene.get("visual", "")])).lower()
    if index == 0:
        return "curiosity_hook"
    if index >= max(0, total - 2) and any(token in blob for token in ("comment", "link", "try", "download", "dm", "cta")):
        return "cta"
    if any(token in blob for token in ("proof", "stars", "%", "percent", "number", "rank", "study", "github", "official", "screenshot", "settings", "task manager", "before/after", "graph")):
        return "proof"
    if any(token in blob for token in ("how", "because", "works", "mechanism", "under the hood")):
        return "mechanism"
    if any(token in blob for token in ("tool", "website", "dashboard", "app", "product", "platform")):
        return "product_demo"
    if "?" in _clean_text(scene.get("line", "")):
        return "audience_question"
    return "context_build"


def infer_delivery(scene: dict[str, Any], index: int, total: int) -> dict[str, Any]:
    line = _clean_text(scene.get("line", ""))
    purpose = infer_scene_purpose(scene, index, total)
    lane = classify_viral_lane(" ".join([scene.get("purpose", ""), line, scene.get("visual", "")]))
    if purpose == "curiosity_hook":
        tone = "fast suspicious hook"
        pace = "tight"
    elif purpose == "proof":
        tone = "confident proof reveal"
        pace = "measured"
    elif purpose == "cta":
        tone = "casual direct CTA"
        pace = "clear"
    elif line.endswith("?"):
        tone = "skeptical viewer question"
        pace = "quick"
    else:
        tone = "conversational payoff"
        pace = "natural"
    return {
        "tone": tone,
        "pace": pace,
        "lane": lane,
        "pauseAfter": purpose in {"curiosity_hook", "proof", "cta"},
    }


def build_director_queries(scene: dict[str, Any], *, topic: str, lane: str, purpose: str) -> dict[str, str]:
    line = _clean_text(scene.get("line", ""))
    visual = _clean_text(scene.get("visual", ""))
    base = visual or line or topic
    short = _short_stock_query(base)
    reaction = _short_stock_query(line or base, limit=4)
    if purpose == "audience_question":
        reaction = f"{reaction} confused reaction".strip()
    elif purpose == "proof":
        reaction = "shocked proof reaction"
    elif purpose == "cta":
        reaction = "wait seriously reaction"
    if lane == "privacy_threat_cleanup_lead_magnet":
        short = "privacy settings data cleanup"
    elif lane == "cloud_cost_devops_pain":
        short = "cloud bill dashboard warning"
    elif lane == "free_ai_tool_lead_magnet":
        short = "ai tool website demo"
    elif lane == "big_technical_mystery":
        short = "technical mystery diagram"
    elif lane == "hidden_fix_loss_aversion":
        short = "hidden settings warning"
    return {
        "gpt_search": base,
        "pexels_photo": short,
        "pexels_video": short,
        "brave_image_search": base,
        "serpapi_bing_images": base,
        "page_capture": base,
        "gif_search": reaction,
        "ai_image": f"{base}. Vertical short-form scene, clear subject, high-retention visual beat.",
    }


def annotate_plan_with_viral_metadata(
    plan: dict[str, Any],
    *,
    project_mode: str = "growth",
    ad_brief: dict[str, Any] | None = None,
) -> dict[str, Any]:
    updated = dict(plan or {})
    topic = _clean_text(updated.get("topic") or (ad_brief or {}).get("productName") or "")
    scenes: list[dict[str, Any]] = []
    raw_scenes = [scene for scene in list(updated.get("scenes") or []) if isinstance(scene, dict)]
    total = len(raw_scenes)
    for index, raw_scene in enumerate(raw_scenes):
        scene = dict(raw_scene)
        lane = _clean_text(scene.get("viralLane")) or classify_viral_lane(
            " ".join([topic, scene.get("purpose", ""), scene.get("line", ""), scene.get("visual", "")])
        )
        purpose = _clean_text(scene.get("scenePurpose")) or infer_scene_purpose(scene, index, total)
        delivery = scene.get("delivery") if isinstance(scene.get("delivery"), dict) else infer_delivery(scene, index, total)
        queries = scene.get("directorQueries") if isinstance(scene.get("directorQueries"), dict) else {}
        generated_queries = build_director_queries(scene, topic=topic, lane=lane, purpose=purpose)
        scene["viralLane"] = lane
        scene["scenePurpose"] = purpose
        scene["delivery"] = delivery
        scene["evidenceStrength"] = "high" if purpose in {"proof", "product_demo", "cta"} else "medium"
        scene["directorQueries"] = {**generated_queries, **{k: _clean_text(v) for k, v in queries.items() if _clean_text(v)}}
        scenes.append(scene)
    updated["scenes"] = scenes
    critic = score_script_plan(updated, project_mode=project_mode, ad_brief=ad_brief)
    updated["scriptCritic"] = critic
    notes = list(updated.get("notes") or [])
    notes.append(f"Script critic: {critic['score']}/100 · {critic['summary']}")
    updated["notes"] = [_clean_text(item) for item in notes if _clean_text(item)][:12]
    return updated


def _issue(
    *,
    issue_type: str,
    scene_index: int | None,
    message: str,
    repair_instruction: str,
    severity: str = "medium",
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "type": issue_type,
        "message": message,
        "repairInstruction": repair_instruction,
        "severity": severity,
    }
    if scene_index is not None:
        payload["sceneIndex"] = scene_index
    return payload


def score_script_plan(plan: dict[str, Any], *, project_mode: str = "growth", ad_brief: dict[str, Any] | None = None) -> dict[str, Any]:
    scenes = [scene for scene in list((plan or {}).get("scenes") or []) if isinstance(scene, dict)]
    warnings: list[str] = []
    blocking_issues: list[dict[str, Any]] = []
    line_issues: list[dict[str, Any]] = []
    visual_issues: list[dict[str, Any]] = []
    strengths: list[str] = []
    score = 72
    if not scenes:
        return {
            "score": 0,
            "summary": "No scenes were produced.",
            "warnings": ["empty script"],
            "blockingIssues": [
                _issue(
                    issue_type="empty_script",
                    scene_index=None,
                    message="No usable scenes were produced.",
                    repair_instruction="Generate a complete short-form dialogue plan with hook, proof, payoff, and visual directions.",
                    severity="high",
                )
            ],
            "lineIssues": [],
            "visualIssues": [],
            "strengths": [],
            "recommendedAction": "regenerate",
        }
    first_line = _clean_text(scenes[0].get("line", ""))
    if len(first_line.split()) > 18:
        score -= 10
        warnings.append("Hook is too long for a first beat.")
        line_issues.append(
            _issue(
                issue_type="hook_too_long",
                scene_index=0,
                message="Hook is too long for the first beat.",
                repair_instruction="Rewrite only scene 1 into one sharp 2-4 second line with a concrete curiosity gap or loss.",
                severity="high",
            )
        )
    if not any(str(scene.get("scenePurpose") or "").lower() == "proof" for scene in scenes):
        score -= 8
        warnings.append("Missing a proof or evidence beat.")
        blocking_issues.append(
            _issue(
                issue_type="missing_proof",
                scene_index=min(2, max(0, len(scenes) - 1)),
                message="The script needs a proof or evidence beat before the main fix/reveal.",
                repair_instruction="Insert or convert one early-middle scene into a concrete proof beat with a verifiable UI, number, official page, graph, or before/after comparison.",
                severity="high",
            )
        )
    if len({scene.get("viralLane") for scene in scenes if scene.get("viralLane")}) <= 1 and len(scenes) >= 8:
        score -= 5
        warnings.append("Viral lane is repetitive; add a stronger turn or proof beat.")
        line_issues.append(
            _issue(
                issue_type="repetitive_lane",
                scene_index=None,
                message="Most scenes stay in the same lane without a strong turn.",
                repair_instruction="Keep the topic, but add one stronger contrast, proof, or mechanism scene so the script does not feel flat.",
                severity="medium",
            )
        )
    long_lines = [i + 1 for i, scene in enumerate(scenes) if len(_clean_text(scene.get("line", "")).split()) > 22]
    if long_lines:
        score -= min(12, len(long_lines) * 3)
        warnings.append(f"Long spoken lines at scenes {', '.join(map(str, long_lines[:5]))}.")
        for scene_number in long_lines[:6]:
            line_issues.append(
                _issue(
                    issue_type="line_too_long",
                    scene_index=scene_number - 1,
                    message=f"Scene {scene_number} is too long for one spoken beat.",
                    repair_instruction="Split or shorten this scene so each line contains one idea and can be spoken naturally in 2-4 seconds.",
                    severity="medium",
                )
            )
    risky_terms = (
        "tcpackfrequency",
        "tcpnodelay",
        "nagle",
        "large send offload",
        "lso",
        "regedit",
        "registry",
        "terminal",
        "sudo ",
        "powershell",
        "bios",
        "adapter properties",
        "adapter property",
    )
    risky_scenes = [
        i + 1
        for i, scene in enumerate(scenes)
        if any(
            token
            in _clean_text(" ".join([scene.get("line", ""), scene.get("visual", "")]))
            .lower()
            .replace("no registry", "")
            .replace("not registry", "")
            .replace("no hacks", "")
            .replace("no terminal", "")
            .replace("no powershell", "")
            for token in risky_terms
        )
    ]
    if risky_scenes:
        score -= 18
        warnings.append(f"Risky technical fix appears without guaranteed proof at scenes {', '.join(map(str, risky_scenes[:5]))}.")
        for scene_number in risky_scenes[:6]:
            blocking_issues.append(
                _issue(
                    issue_type="risky_technical_claim",
                    scene_index=scene_number - 1,
                    message=f"Scene {scene_number} uses a risky or obscure technical fix.",
                    repair_instruction="Replace risky registry/terminal/BIOS/adapter-driver advice with a safer user-facing setting or a verifiable official UI path. For Windows bandwidth/ping topics, prefer Delivery Optimization or Windows Update bandwidth settings unless the user explicitly requests advanced networking.",
                    severity="high",
                )
            )
    hidden_fix = any(str(scene.get("viralLane") or "") == "hidden_fix_loss_aversion" for scene in scenes)
    has_verifiable_visual = any(
        any(token in _clean_text(scene.get("visual", "")).lower() for token in ("settings", "official", "screenshot", "ui path", "dashboard", "control panel"))
        for scene in scenes
    )
    if hidden_fix and not has_verifiable_visual:
        score -= 8
        warnings.append("Hidden-fix lane needs a verifiable settings/UI visual.")
        visual_issues.append(
            _issue(
                issue_type="missing_verifiable_visual",
                scene_index=None,
                message="Hidden-fix content needs a verifiable settings/UI visual.",
                repair_instruction="Add an exact settings path, official UI screenshot, Task Manager view, before/after graph, or product screen to at least one visual direction.",
                severity="high",
            )
        )
    if project_mode == "ad":
        product = _clean_text((ad_brief or {}).get("productName"))
        cta_found = any(any(token in _clean_text(scene.get("line", "")).lower() for token in ("comment", "link", "try", "download", "dm")) for scene in scenes)
        if product and not any(product.lower() in _clean_text(scene.get("line", "")).lower() for scene in scenes):
            score -= 10
            warnings.append("Ad mode does not mention the product clearly enough.")
            blocking_issues.append(
                _issue(
                    issue_type="missing_product_bridge",
                    scene_index=max(0, len(scenes) - 2),
                    message="Ad mode does not mention the product clearly enough.",
                    repair_instruction="Repair only the last 2-4 scenes so the product enters as a natural answer to the original topic pain.",
                    severity="high",
                )
            )
        if not cta_found:
            score -= 8
            warnings.append("Ad mode is missing a concrete CTA.")
            blocking_issues.append(
                _issue(
                    issue_type="missing_cta",
                    scene_index=max(0, len(scenes) - 1),
                    message="Ad mode is missing a concrete CTA.",
                    repair_instruction="Add a short final CTA using the requested CTA text, without turning the whole tail into a hard ad.",
                    severity="high",
                )
            )
    if scenes:
        if len(first_line.split()) <= 14:
            strengths.append("Hook is short enough to speak quickly.")
        if any(str(scene.get("scenePurpose") or "").lower() == "proof" for scene in scenes):
            strengths.append("Plan includes at least one proof/evidence beat.")
        if any(str(scene.get("line") or "").strip().endswith("?") for scene in scenes):
            strengths.append("Dialogue includes viewer-style question beats.")
    score = max(0, min(100, score))
    if blocking_issues:
        action = "repair"
        summary = "Needs targeted repair before visual sourcing."
    elif score >= 82:
        summary = "Strong short-form structure."
        action = "use"
    elif score >= 65:
        summary = "Usable, but should be tightened before final render."
        action = "revise-lightly"
    else:
        summary = "Weak script; regenerate or rewrite the hook and proof beats."
        action = "regenerate"
    return {
        "score": score,
        "summary": summary,
        "warnings": warnings,
        "blockingIssues": blocking_issues,
        "lineIssues": line_issues,
        "visualIssues": visual_issues,
        "strengths": strengths,
        "recommendedAction": action,
    }


_SCENE_MARKER = r"\b(?:scene|beat)\s*\d+\s*[:.\-\)\u2013\u2014]"
_SCENE_RE = re.compile(_SCENE_MARKER, re.IGNORECASE)
_SPEAKER_RE = re.compile(
    rf"\b(Peter|Stewie)\s*[:\-]\s*(.*?)(?=\b(?:Peter|Stewie)\s*[:\-]|{_SCENE_MARKER}|\[[A-Z][^\]]*\]|\Z)",
    re.IGNORECASE | re.DOTALL,
)


def _extract_block_visual(block: str) -> str:
    match = re.search(r"\[(?:visual|scene|b-roll|broll)[^\]]*\]\s*(.*?)(?=\s*\[|\s*(?:Peter|Stewie)\s*[:\-]|\Z)", block, re.IGNORECASE | re.DOTALL)
    if match:
        return _clean_text(match.group(1))
    lines = [_clean_text(line) for line in block.splitlines() if _clean_text(line)]
    visual_lines = [line for line in lines if not _SPEAKER_RE.search(line) and not line.startswith("[")]
    return _clean_text(" ".join(visual_lines[:2]))


def parse_director_script(
    script_text: str,
    *,
    wants_ad: bool = False,
    ad_brief: dict[str, Any] | None = None,
    style_id: str = "educational",
) -> dict[str, Any] | None:
    text = script_text.strip()
    text = re.sub(r"(?i)(?=SCENE\s*\d+\s*[:.\-\)\u2013\u2014])", "\n", text)
    if len(text) < 700:
        return None
    has_scene_markers = bool(_SCENE_RE.search(text)) or text.lower().count("[visual") >= 2
    has_dialogue = len(_SPEAKER_RE.findall(text)) >= 4
    if not (has_scene_markers and has_dialogue):
        return None

    markers = list(_SCENE_RE.finditer(text))
    blocks: list[str] = []
    if markers:
        for i, marker in enumerate(markers):
            start = marker.start()
            end = markers[i + 1].start() if i + 1 < len(markers) else len(text)
            blocks.append(text[start:end])
    else:
        blocks = re.split(r"\n\s*\[VISUAL[^\]]*\]", text, flags=re.IGNORECASE)

    scenes: list[dict[str, Any]] = []
    for block in blocks:
        visual = _extract_block_visual(block) or "Use the user-provided director visual for this beat."
        for speaker, line in _SPEAKER_RE.findall(block):
            clean_line = re.sub(r"^\([^)]{1,120}\)\s*", "", _clean_text(line)).strip("\"'")
            if not clean_line:
                continue
            scenes.append(
                {
                    "speaker": "Peter" if speaker.lower() == "peter" else "Stewie",
                    "purpose": "preserved director-script beat",
                    "line": clean_line,
                    "visual": visual,
                }
            )
    if len(scenes) < 4:
        return None

    hooks = [scene["line"] for scene in scenes[:3]]
    product = _clean_text((ad_brief or {}).get("productName"))
    cta = _clean_text((ad_brief or {}).get("ctaText"))
    bridge = {
        "enabled": bool(wants_ad),
        "text": f"Preserve the user's scripted transition into {product}." if wants_ad and product else "",
        "cta": cta,
    }
    return {
        "hooks": hooks,
        "scenes": scenes,
        "bridge": bridge,
        "notes": [
            "Preserved user-provided director script structure instead of rewriting it from scratch.",
            f"Style hint retained: {style_id}.",
        ],
    }
