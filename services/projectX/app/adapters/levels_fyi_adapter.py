from __future__ import annotations

import re
from typing import Any
from urllib.parse import quote

from .base_adapter import SceneAdapter


_NON_COMPANY_COMPARE_TERMS = {
    "salary",
    "salaries",
    "comp",
    "compensation",
    "range",
    "ranges",
    "median",
    "pay",
    "data",
    "chart",
    "graph",
    "ranking",
    "rankings",
    "software engineer",
    "senior",
    "total compensation",
}


def _contains_phrase(blob: str, phrase: str) -> bool:
    normalized = str(phrase or "").strip().lower()
    if not normalized:
        return False
    if " " in normalized or any(ch in normalized for ch in ".:/$"):
        return normalized in blob
    return bool(re.search(rf"\b{re.escape(normalized)}\b", blob))


def _contains_any(blob: str, phrases: tuple[str, ...]) -> bool:
    return any(_contains_phrase(blob, phrase) for phrase in phrases)


def _scene_blob(scene: dict[str, Any], topic: str = "") -> str:
    return " ".join(
        [
            str(topic or ""),
            str(scene.get("line") or ""),
            str(scene.get("visual") or ""),
            str(scene.get("purpose") or ""),
        ]
    ).lower()


def _levels_compare_url(required_terms: list[str], *, track: str = "Software Engineer") -> str:
    companies = [
        item.strip()
        for item in required_terms
        if item
        and item.strip()
        and item.lower() != "levels.fyi"
        and item.strip().lower() not in _NON_COMPANY_COMPARE_TERMS
    ]
    if len(companies) < 2:
        return ""
    company_list = ",".join(companies[:4])
    return f"https://www.levels.fyi/?compare={quote(company_list, safe=',')}&track={quote(track)}"


def _levels_company_salary_url(company: str, *, role_slug: str = "software-engineer") -> str:
    slug = str(company or "").strip().lower()
    if not slug:
        return ""
    slug = slug.replace(" ", "-")
    return f"https://www.levels.fyi/companies/{quote(slug)}/salaries/{quote(role_slug)}"


def _levels_leaderboard_url(*, topic: str = "", role_slug: str = "software-engineer", level_slug: str = "senior-software-engineer") -> str:
    base = f"https://www.levels.fyi/leaderboard/{quote(role_slug)}/{quote(level_slug)}/"
    topic_blob = str(topic or "").lower()
    if "bay area" in topic_blob or "san francisco" in topic_blob:
        return base + "location/san-francisco-bay-area/"
    return base


class LevelsFyiAdapter(SceneAdapter):
    """Adapter for Levels.fyi salary comparison content."""

    @property
    def identifier(self) -> str:
        return "levels_fyi"

    def can_handle(self, topic: str, scene: dict[str, Any], directive: dict[str, Any]) -> bool:
        blob = _scene_blob(scene, topic)
        required_terms = [str(item).strip().lower() for item in list(directive.get("requiredTerms") or []) if str(item).strip()]
        return "levels.fyi" in blob or "levels.fyi" in required_terms

    def adapt_directive(self, directive: dict[str, Any], scene: dict[str, Any], topic: str) -> dict[str, Any]:
        next_directive = dict(directive)
        scene_type = str(next_directive.get("sceneType") or "").lower()

        # If strategy is already a generation strategy, keep it but normalize
        if str(next_directive.get("strategy") or "") in {"generated_data_visual", "generated_ai_image"}:
            next_directive["importMode"] = "image"
            next_directive["placement"] = "top-card"
            next_directive["motionTreatment"] = "static" if str(next_directive.get("strategy") or "") == "generated_data_visual" else "gentle-push"
            next_directive["reason"] = "Scene uses image generation instead of a brittle webpage screenshot."
            return next_directive

        required_terms = [str(item).strip() for item in list(next_directive.get("requiredTerms") or []) if str(item).strip()]
        query = str(next_directive.get("query") or "")
        company_salary_urls = [
            {"label": term, "url": _levels_company_salary_url(term)}
            for term in required_terms
            if _levels_company_salary_url(term)
        ]
        scene_blob = " ".join(
            [
                str(scene.get("line") or ""),
                str(scene.get("visual") or ""),
                str(scene.get("purpose") or ""),
                str(topic or ""),
            ]
        ).lower()
        line_blob = str(scene.get("line") or "").lower()
        explicit_compare = _contains_any(
            line_blob,
            (
                " vs ",
                " versus ",
                "same as",
                "compared",
                "side by side",
                "difference between",
                "gap between",
                "spread between",
                "ranges from",
                "down to",
            ),
        )

        # Multi-company compare
        if scene_type in {"proof", "brand_compare"} and (
            query.startswith("https://www.levels.fyi/companies?") or (len(required_terms) >= 2 and explicit_compare)
        ):
            compare_url = _levels_compare_url(required_terms)
            if compare_url:
                next_directive["strategy"] = "webpage_capture"
                next_directive["importMode"] = "image"
                next_directive["placement"] = "top-card"
                next_directive["motionTreatment"] = "static"
                next_directive["query"] = compare_url
                next_directive["reason"] = f"{scene_type} upgraded to direct compare page."
            if len(company_salary_urls) >= 2 and explicit_compare:
                next_directive["evidenceCompositeUrls"] = company_salary_urls[:3]

        # Single/multi company + salary signal
        elif scene_type in {"proof", "brand_compare"} and len(required_terms) >= 1 and _contains_any(
            scene_blob, ("salary", "comp", "compensation", "median", "$")
        ):
            company_url = _levels_company_salary_url(required_terms[0])
            if company_url:
                next_directive["strategy"] = "webpage_capture"
                next_directive["importMode"] = "image"
                next_directive["placement"] = "top-card"
                next_directive["motionTreatment"] = "static"
                next_directive["query"] = company_url
                next_directive["reason"] = "Proof focused on the company named in the spoken line."

        # Single company proof
        elif scene_type == "proof" and len(required_terms) == 1 and _contains_any(
            scene_blob, ("salary", "comp", "compensation", "median", "$")
        ):
            company_url = _levels_company_salary_url(required_terms[0])
            if company_url:
                next_directive["strategy"] = "webpage_capture"
                next_directive["importMode"] = "image"
                next_directive["placement"] = "top-card"
                next_directive["motionTreatment"] = "static"
                next_directive["query"] = company_url
                next_directive["reason"] = "Proof upgraded to direct company salary page."

        # Multi-company leaderboard
        if scene_type == "proof" and len(required_terms) >= 3 and explicit_compare:
            leaderboard_url = _levels_leaderboard_url(topic=topic)
            next_directive["strategy"] = "webpage_capture"
            next_directive["importMode"] = "image"
            next_directive["placement"] = "top-card"
            next_directive["motionTreatment"] = "static"
            next_directive["query"] = leaderboard_url
            next_directive["reason"] = "Proof upgraded to leaderboard page for multi-company top-of-market comparison."
            if len(company_salary_urls) >= 2 and explicit_compare:
                next_directive["evidenceCompositeUrls"] = company_salary_urls[:3]

        # Data explorer CTA
        if scene_type == "cta" and ("data explorer" in scene_blob or "plain english" in scene_blob):
            next_directive["strategy"] = "webpage_clip"
            next_directive["importMode"] = "clip"
            next_directive["placement"] = "top-card"
            next_directive["motionTreatment"] = "screen-flow"
            next_directive["query"] = "https://www.levels.fyi/explorer"
            next_directive["reason"] = "CTA upgraded to the real Levels.fyi Data Explorer page."

        return next_directive

    def build_extra_retrieval_queries(
        self,
        scene: dict[str, Any],
        directive: dict[str, Any],
        *,
        topic: str = "",
        required_terms: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        required_terms = [str(item).strip() for item in list(required_terms or []) if str(item).strip()]
        if not required_terms:
            return []
        joined = " ".join(required_terms)
        extras: list[dict[str, Any]] = []
        scene_type = str(directive.get("sceneType") or "")

        if scene_type in {"proof", "brand_compare"}:
            extras.append({
                "strategy": "gpt_search",
                "query": f"{joined} software engineer compensation levels.fyi",
                "importMode": "image",
                "searchMode": "web-first",
            })
            extras.append({
                "strategy": "brave_image_search",
                "query": f"{joined} salary compensation chart screenshot",
                "importMode": "image",
                "searchMode": "image-first",
            })
        return extras
