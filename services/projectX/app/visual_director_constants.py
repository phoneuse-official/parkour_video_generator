from __future__ import annotations

from .product_resolver import PRODUCT_CATALOG


DIRECTOR_REASONING_MODEL = "gemini-3.1-pro-preview"

IMAGE_DETAIL_PAGE_HOSTS = {
    "unsplash.com",
    "pexels.com",
    "pixabay.com",
    "freepik.com",
    "shutterstock.com",
    "istockphoto.com",
    "gettyimages.com",
    "alamy.com",
    "storyblocks.com",
    "motionarray.com",
    "iconscout.com",
    "photos-public-domain.com",
    "lightstock.com",
    "pakutaso.com",
}

KNOWN_BRANDS = {
    "adobe": "Adobe",
    "amazon": "Amazon",
    "anthropic": "Anthropic",
    "apple": "Apple",
    "chatgpt": "ChatGPT",
    "claude": "Claude",
    "cursor": "Cursor",
    "figma": "Figma",
    "gemini": "Gemini",
    "github": "GitHub",
    "google": "Google",
    "google docs": "Google Docs",
    "heygen": "HeyGen",
    "notebooklm": "NotebookLM",
    "intuit": "Intuit",
    "interviewcoder": "InterviewCoder",
    "levels.fyi": "Levels.fyi",
    "linkedin": "LinkedIn",
    "lovable": "Lovable",
    "meta": "Meta",
    "microsoft": "Microsoft",
    "midjourney": "Midjourney",
    "openai": "OpenAI",
    "oracle": "Oracle",
    "perplexity": "Perplexity",
    "runway": "Runway",
    "salesforce": "Salesforce",
    "sap": "SAP",
    "servicenow": "ServiceNow",
    "shopify": "Shopify",
    "suno": "Suno",
    "synthesia": "Synthesia",
    "twitter": "Twitter",
    "youtube": "YouTube",
}

for product in PRODUCT_CATALOG:
    for alias in list(product.get("aliases") or []):
        KNOWN_BRANDS.setdefault(str(alias).lower(), str(product.get("name") or alias))


VISUAL_INTENT_HINTS = {
    "pdf": ["pdf", "document", "paper", "file preview"],
    "document": ["document", "report", "paper", "screenshot"],
    "slides": ["slides", "presentation", "deck"],
    "website": ["website", "homepage", "landing page", "product page"],
    "dashboard": ["dashboard", "ui", "interface", "app screen"],
    "chart": ["chart", "graph", "analytics"],
    "code": ["code editor", "terminal", "developer screen"],
    "video": ["video player", "timeline", "clip preview"],
    "podcast": ["podcast player", "audio waveform", "conversation card"],
}

NON_ENTITY_TERMS = {
    "link",
    "comment",
    "comment link",
    "plain english",
    "official company pages",
    "official page",
    "official pages",
    "data explorer",
}
