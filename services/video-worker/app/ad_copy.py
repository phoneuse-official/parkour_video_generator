from __future__ import annotations

import html
import re
from typing import Any
from urllib.request import Request

from .url_safety import PublicUrlError, open_public_url, validate_public_http_url


USER_AGENT = "Mozilla/5.0"


def clean_soft_ad_text(text: str) -> str:
    value = str(text or "").strip()
    if not value:
        return ""
    value = re.sub(r"\s+", " ", value).strip()
    value = re.sub(r"\s*,\s*done\b", "", value, flags=re.IGNORECASE)
    value = re.sub(r"\bdone\b$", "", value, flags=re.IGNORECASE).strip(" ,.-")
    return value


def _keyword_from_cta(cta_text: str, product_name: str) -> str:
    text = clean_soft_ad_text(cta_text)
    match = re.search(r"\bcomment\s+([a-z0-9_-]{2,24})\b", text, flags=re.IGNORECASE)
    if match:
        return match.group(1).upper()
    fallback = re.sub(r"[^a-z0-9]+", "", str(product_name or "").upper())
    return fallback[:12] or "INFO"


def _soft_ad_edit_notes(product_name: str, keyword: str) -> list[str]:
    label = product_name or "the product"
    return [
        "Keep the first new line as a continuation of the original video. Do not mention the product immediately.",
        f"Introduce {label} only after you name the missing step, friction, or next obvious question.",
        "Explain one concrete reason the product matters here. Do not list features.",
        f"Keep the CTA light. A comment keyword close like 'Comment {keyword}' is usually enough.",
    ]


def product_site_context(product_url: str) -> str:
    url = str(product_url or "").strip()
    try:
        safe_url = validate_public_http_url(url)
    except PublicUrlError:
        return ""
    try:
        request = Request(safe_url, headers={"user-agent": USER_AGENT})
        with open_public_url(request, timeout=20) as response:
            content_type = str(response.headers.get("Content-Type") or "")
            raw = response.read(300_000).decode("utf-8", errors="ignore")
        if "html" not in content_type.lower() and "<html" not in raw.lower():
            return ""
        text = re.sub(r"(?is)<script.*?>.*?</script>", " ", raw)
        text = re.sub(r"(?is)<style.*?>.*?</style>", " ", text)
        title_match = re.search(r"(?is)<title[^>]*>(.*?)</title>", text)
        desc_match = re.search(
            r'(?is)<meta[^>]+name=["\']description["\'][^>]+content=["\'](.*?)["\']',
            text,
        ) or re.search(
            r'(?is)<meta[^>]+content=["\'](.*?)["\'][^>]+name=["\']description["\']',
            text,
        )
        body = re.sub(r"(?is)<[^>]+>", " ", text)
        body = html.unescape(body)
        body = re.sub(r"\s+", " ", body).strip()
        parts: list[str] = []
        if title_match:
          title = clean_soft_ad_text(html.unescape(title_match.group(1)))
          if title:
            parts.append(f"Website title: {title}")
        if desc_match:
          desc = clean_soft_ad_text(html.unescape(desc_match.group(1)))
          if desc:
            parts.append(f"Website description: {desc}")
        body_summary = clean_soft_ad_text(body[:800])
        if body_summary:
            parts.append(f"Website summary: {body_summary}")
        return "\n".join(parts)
    except Exception:
        return ""


def build_soft_ad_seed(
    *,
    product_name: str,
    product_summary: str,
    product_url: str,
    target_audience: str,
    cta_text: str,
    reference_title: str,
    reference_patterns: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    product_name = clean_soft_ad_text(product_name)
    product_summary = clean_soft_ad_text(product_summary)
    product_url = str(product_url or "").strip()
    target_audience = clean_soft_ad_text(target_audience).lower()
    cta_text = clean_soft_ad_text(cta_text)
    reference_title = clean_soft_ad_text(reference_title)
    site_context = product_site_context(product_url)
    keyword = _keyword_from_cta(cta_text, product_name)
    edit_notes = _soft_ad_edit_notes(product_name, keyword)
    audience_hint = f" for {target_audience}" if target_audience else ""
    product_anchor = product_name or "this product"
    reference_patterns = [dict(item) for item in (reference_patterns or []) if isinstance(item, dict)]
    pattern = reference_patterns[0] if reference_patterns else {}
    pattern_pain = clean_soft_ad_text(str(pattern.get("audiencePain") or ""))
    pattern_role = clean_soft_ad_text(str(pattern.get("productRole") or ""))
    pattern_visual = clean_soft_ad_text(str(pattern.get("visualStrategy") or ""))

    interview_mode = (
        "interview" in product_name.lower()
        or "coding interview" in target_audience
        or "software engineering" in target_audience
    )
    if interview_mode:
        line_1 = (
            "That gets you to the interesting part, but it still doesn't solve the pressure of doing it live."
        )
        line_2 = (
            f"That's the gap {product_anchor} is meant to cover{audience_hint}."
        )
        line_3 = (
            cta_text or f"Comment {keyword} and I will send you the link."
        )
    else:
        line_1 = (
            "The workflow itself is cool. Turning it into something people will actually watch is the harder part."
        )
        line_2 = (
            f"That's the step {product_anchor} is supposed to help with{audience_hint}."
        )
        line_3 = (
            cta_text or f"Comment {keyword} and I will send you the link."
        )
    if pattern_pain:
        line_1 = f"That's the useful part, but the real pain is {pattern_pain}."
    if pattern_role:
        line_2 = f"So {product_anchor} should feel like a {pattern_role}{audience_hint}, not a random ad break."

    visual_1 = (
        f"Hold on the real product website or dashboard for {product_name}. Keep the product view readable and avoid generic filler visuals."
    )
    visual_2 = (
        f"Stay on one tighter product-focused visual for {product_name}. Show the exact screen that supports the explanation."
    )
    visual_3 = (
        f"Keep the final product screen simple and let the CTA line breathe. Do not switch to unrelated visuals."
    )
    if product_summary:
        visual_1 += f" Product context: {product_summary}"
    if site_context:
        visual_2 += f" Website context: {site_context}"
    if pattern_visual:
        visual_1 += f" Reference pattern visual strategy: {pattern_visual}"

    bridge = {
        "enabled": True,
        "text": clean_soft_ad_text("Use this as an editable bridge draft. Rewrite the first new line so it continues the original thought before the product appears."),
        "cta": cta_text or f"Comment {keyword} and I will send you the link.",
        "strategy": "editor-first-soft-ad",
        "editNotes": edit_notes,
        "generationLog": {
            "step": "soft_ad_script_tail",
            "provider": "system",
            "model": "system_seed",
            "temperature": 0.0,
            "fallback": True,
            "fallbackReason": "Reference bridge generation failed or was unavailable.",
            "referencePatternCount": len(reference_patterns),
            "finalTailLines": [line_1, line_2, line_3],
        },
    }
    scenes = [
        {
            "speaker": "Peter",
            "purpose": "natural bridge reaction",
            "line": clean_soft_ad_text(line_1),
            "visual": clean_soft_ad_text(visual_1),
            "draftSource": "system_seed",
        },
        {
            "speaker": "Stewie",
            "purpose": "soft product detail",
            "line": clean_soft_ad_text(line_2),
            "visual": clean_soft_ad_text(visual_2),
            "draftSource": "system_seed",
        },
        {
            "speaker": "Peter" if interview_mode else "Stewie",
            "purpose": "soft product mention",
            "line": clean_soft_ad_text(line_3),
            "visual": clean_soft_ad_text(visual_3),
            "draftSource": "system_seed",
        },
    ]
    return {
        "plan": {"scenes": scenes},
        "bridge": bridge,
        "sceneMedia": [],
        "assets": [],
    }
