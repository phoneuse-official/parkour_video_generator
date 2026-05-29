from __future__ import annotations

from typing import Any


# Static product-to-URL catalogs were intentionally removed. Product URLs are
# resolved at scene time from explicit URLs or official-website search.
PRODUCT_CATALOG: list[dict[str, Any]] = []


def resolve_product_mention(*_parts: Any) -> dict[str, Any] | None:
    return None


def resolve_product_root(*_parts: Any) -> str:
    return ""


def product_search_query(product: dict[str, Any] | None, page_state: str, required_terms: list[str] | None = None) -> str:
    name = ""
    if product:
        name = str(product.get("searchName") or product.get("name") or "").strip()
    if not name:
        name = " ".join(str(item).strip() for item in list(required_terms or []) if str(item).strip())
    if not name:
        return ""
    page_state = str(page_state or "").lower()
    required_blob = " ".join(str(item).strip() for item in list(required_terms or []) if str(item).strip()).lower()
    if page_state == "answer_result_page" or any(token in required_blob for token in ("citation", "citations", "sources")):
        return f"{name} answer citations screenshot"
    if page_state == "editor_workspace":
        return f"{name} editor workspace interface screenshot"
    if page_state == "generation_progress":
        return f"{name} generation interface screenshot"
    if page_state == "dashboard_view":
        return f"{name} dashboard interface screenshot"
    if page_state in {"product_ui", "homepage_brand"}:
        return f"{name} product interface screenshot"
    return f"{name} official website"
