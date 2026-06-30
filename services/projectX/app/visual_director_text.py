from __future__ import annotations

import re

from .visual_director_constants import KNOWN_BRANDS, NON_ENTITY_TERMS


def matched_brand_terms(*parts: str) -> list[str]:
    blob = " ".join(str(part or "") for part in parts).lower()
    matched: list[str] = []
    for key, label in KNOWN_BRANDS.items():
        normalized_key = str(key or "").lower().strip()
        if not normalized_key:
            continue
        if any(ch in normalized_key for ch in ".:/"):
            start = blob.find(normalized_key)
            hit = start >= 0
        else:
            match = re.search(rf"\b{re.escape(normalized_key)}\b", blob)
            start = match.start() if match else -1
            hit = bool(match)
        if hit and not re.search(
            r"\b(don['’]?t|dont|do\s+not|never|not|no)\s+"
            r"(?:say|use|using|choose|pick|show|recommend|mention|open|capture)?\s*$",
            blob[max(0, start - 36) : start],
        ):
            matched.append(label)
    return list(dict.fromkeys(matched))


def clean_entity_term(value: str) -> str:
    text = " ".join(str(value or "").split()).strip(" ,.:;!?-")
    if not text:
        return ""
    lowered = text.lower()
    if lowered in NON_ENTITY_TERMS:
        return ""
    if re.search(r"[<>/=]", text):
        return ""
    if len(text) > 48:
        return ""
    if len(text.split()) > 3 and "." not in text:
        return ""
    if not re.search(r"[a-z0-9]", lowered):
        return ""
    return text


def clean_product_candidate_term(value: str) -> str:
    text = clean_entity_term(value)
    if not text:
        return ""
    filler_suffixes = {
        "instead",
        "official",
        "website",
        "homepage",
        "home",
        "page",
        "product",
        "interface",
        "screenshot",
        "demo",
        "today",
        "now",
    }
    parts = text.split()
    while len(parts) > 1 and parts[-1].lower().strip(" ,.:;!?-") in filler_suffixes:
        parts.pop()
    return clean_entity_term(" ".join(parts))
