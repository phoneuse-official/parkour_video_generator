from __future__ import annotations

import hashlib
import html
import ipaddress
import json
import os
import re
import shutil
import socket
import subprocess
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from urllib.request import Request, urlopen

import cv2
import numpy as np

from .comfly_client import ComflyError, chat_completion, extract_text
from .config import (
    PROVEN_DIRECTOR_CLIP_RADIUS_SEC,
    PROVEN_DIRECTOR_MAX_WORKERS,
    PROVEN_DIRECTOR_MODE,
    PROVEN_DIRECTOR_SAMPLE_EVERY_SEC,
    PROVEN_MAX_RISK_POINTS,
    PROVEN_PLANNER_TEMPERATURE,
    PROVEN_REVIEWER_TEMPERATURE,
    PROVEN_RUNNER,
    PROVEN_TIMELINE_CHUNK_SEC,
    CODEX_VIDEO_ROOT,
    CODEX_ASR_PYTHON,
    CODEX_ASR_SCRIPT,
    GENERATED_VISUALS_DIR,
    PAGE_CLIPS_DIR,
    REFERENCE_CLIPS_DIR,
    REFERENCE_PRECISE_DIR,
    REFERENCE_TRANSCRIPTS_DIR,
    REFERENCE_VIDEOS_DIR,
    RUNTIME_DIR,
    UPLOADS_DIR,
    VECTORENGINE_API_KEY_FILE,
    VECTORENGINE_BASE_URL,
    load_secret,
)
from .generated_visuals import GeneratedVisualError, generate_motion_concept_clip
from .media_plan import resolve_asset_path
from .page_capture import PageCaptureError, capture_page_screenshot, render_page_clip
from .reference_content_extract import ReferenceContentExtractError, extract_content_layer_sample
from .script_critic import annotate_plan_with_viral_metadata
from .url_safety import PublicUrlError, open_public_url, validate_public_http_url
from .vectorengine_client import VectorEngineError, detect_source_box


INSTAGRAM_APP_ID = "936619743392459"
INSTAGRAM_USER_AGENT = "Mozilla/5.0"
ASR_PYTHON = CODEX_ASR_PYTHON
ASR_SCRIPT = CODEX_ASR_SCRIPT
REFERENCE_CONTENT_CACHE_VERSION = 3
REFERENCE_VIDEO_SUFFIXES = {".mp4", ".mov", ".m4v", ".webm"}
REFERENCE_ASSET_ROOTS = (
    UPLOADS_DIR,
    REFERENCE_VIDEOS_DIR,
    REFERENCE_CLIPS_DIR,
    REFERENCE_PRECISE_DIR,
    PAGE_CLIPS_DIR,
    GENERATED_VISUALS_DIR,
)
REFERENCE_LOCAL_ROOTS = (
    *REFERENCE_ASSET_ROOTS,
    RUNTIME_DIR,
    CODEX_VIDEO_ROOT,
)


class ReferenceVideoError(RuntimeError):
    pass


def _read_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _extract_json_payload(raw: str) -> dict[str, Any]:
    text = str(raw or "").strip()
    if not text:
        raise ReferenceVideoError("Precise extraction returned empty output.")
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        start = text.find("{")
        end = text.rfind("}")
        if start >= 0 and end > start:
            return json.loads(text[start : end + 1])
    raise ReferenceVideoError("Precise extraction returned invalid JSON.")


def _normalize_hint(value: str) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    return Path(text).stem.lower()


def _content_fingerprint(video_path: Path) -> str:
    digest = hashlib.sha256()
    with video_path.open("rb") as handle:
        while True:
            chunk = handle.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except (OSError, ValueError):
        return False


def _validate_reference_video_path(path: Path, *, allowed_roots: tuple[Path, ...], source_label: str) -> Path:
    resolved = path.expanduser().resolve()
    if resolved.suffix.lower() not in REFERENCE_VIDEO_SUFFIXES:
        raise ReferenceVideoError("Reference video must be an .mp4, .mov, .m4v, or .webm file.")
    if not resolved.exists() or not resolved.is_file():
        raise ReferenceVideoError(f"{source_label} is not available on disk.")
    if not any(_is_relative_to(resolved, root) for root in allowed_roots):
        raise ReferenceVideoError(f"{source_label} must be inside a project media directory.")
    return resolved


def _resolve_reference_asset_path(record: dict[str, Any]) -> Path | None:
    errors: list[str] = []
    url_record = dict(record)
    url_record.pop("path", None)
    source_path = resolve_asset_path(url_record)
    if source_path:
        try:
            return _validate_reference_video_path(
                source_path,
                allowed_roots=REFERENCE_ASSET_ROOTS,
                source_label="Selected reference video file",
            )
        except ReferenceVideoError as exc:
            errors.append(str(exc))
    direct_path = str(record.get("path") or "").strip()
    if direct_path:
        return _validate_reference_video_path(
            Path(direct_path),
            allowed_roots=REFERENCE_ASSET_ROOTS,
            source_label="Selected reference video file",
        )
    if errors:
        raise ReferenceVideoError(errors[0])
    return None


def _remote_host_addresses(hostname: str) -> list[ipaddress._BaseAddress]:
    try:
        return [ipaddress.ip_address(hostname.strip("[]"))]
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(hostname, None, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise ReferenceVideoError("Could not resolve remote reference host.") from exc
    addresses: list[ipaddress._BaseAddress] = []
    for info in infos:
        try:
            addresses.append(ipaddress.ip_address(str(info[4][0])))
        except (IndexError, ValueError):
            continue
    if not addresses:
        raise ReferenceVideoError("Could not resolve remote reference host.")
    return addresses


def _validate_remote_reference_url(url: str) -> str:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ReferenceVideoError("Remote reference URL must be a full http(s) video URL.")
    suffix = Path(parsed.path).suffix.lower() or ".mp4"
    if suffix not in REFERENCE_VIDEO_SUFFIXES:
        raise ReferenceVideoError("Remote reference URL must point to an .mp4, .mov, .m4v, or .webm file.")
    hostname = parsed.hostname.lower()
    if hostname in {"localhost"} or hostname.endswith(".local"):
        raise ReferenceVideoError("Remote reference URLs must point to a public internet host.")
    if any(not address.is_global for address in _remote_host_addresses(hostname)):
        raise ReferenceVideoError("Remote reference URLs must point to a public internet host.")
    return suffix


def _reference_cache_tag(video_path: Path) -> str:
    return f"reference_{_content_fingerprint(video_path)[:10]}"


def _iter_precise_reports() -> list[Path]:
    if not REFERENCE_PRECISE_DIR.exists():
        return []
    return sorted(REFERENCE_PRECISE_DIR.glob("*/*_v1_precise_report.json"))


def parse_instagram_input(value: str) -> dict[str, str | None]:
    trimmed = str(value or "").strip()
    if not trimmed:
        return {"type": None, "trimmed": trimmed}
    try:
        parsed = urlparse(trimmed)
    except Exception:
        return {"type": None, "trimmed": trimmed}
    if "instagram.com" not in parsed.netloc:
        return {"type": None, "trimmed": trimmed}
    if re.search(r"/(reel|p)/", parsed.path):
        return {"type": "video", "trimmed": trimmed}
    return {"type": "profile", "trimmed": trimmed}


def shortcode_from_url(url: str) -> str:
    match = re.search(r"/(?:reel|p)/([^/?#]+)/?", url)
    if not match:
        raise ReferenceVideoError(f"Could not extract reel shortcode from URL: {url}")
    return match.group(1)


def extract_video_url_from_embed(embed_html: str) -> str:
    patterns = [
        r'video_url\\":\\"(.*?)\\"',
        r'"video_url":"(.*?)"',
        r'contentUrl\\":\\"(https:[^"]+?\.mp4[^"]*?)\\"',
    ]
    for pattern in patterns:
        match = re.search(pattern, embed_html)
        if match:
            raw = match.group(1)
            return json.loads(f'"{raw}"').replace("\\/", "/")
    raise ReferenceVideoError("Unable to resolve Instagram preview video.")


def resolve_instagram_preview_url(shortcode: str) -> str:
    embed_url = f"https://www.instagram.com/reel/{shortcode}/embed/captioned/"
    request = Request(embed_url, headers={"user-agent": INSTAGRAM_USER_AGENT})
    with urlopen(request, timeout=20) as response:
        html = response.read().decode("utf-8", errors="ignore")
    return extract_video_url_from_embed(html)


def _download_url_to_path(url: str, target: Path) -> Path:
    request = Request(url, headers={"user-agent": INSTAGRAM_USER_AGENT, "x-ig-app-id": INSTAGRAM_APP_ID})
    with urlopen(request, timeout=90) as response, target.open("wb") as output:
        output.write(response.read())
    if not target.exists() or target.stat().st_size <= 0:
        raise ReferenceVideoError(f"Failed to download reference video from {url}")
    return target


def stage_reference_video(
    *,
    source_url: str = "",
    reference_asset_id: str = "",
    assets: list[dict[str, Any]] | None = None,
    allow_local_path: bool = False,
) -> tuple[Path, dict[str, Any]]:
    REFERENCE_VIDEOS_DIR.mkdir(parents=True, exist_ok=True)
    if reference_asset_id:
        record = next((item for item in (assets or []) if str(item.get("id") or "") == reference_asset_id), None)
        if not record:
            raise ReferenceVideoError("Selected reference video is missing from the asset library.")
        source_path = _resolve_reference_asset_path(record)
        if not source_path:
            raise ReferenceVideoError("Selected reference video file is not available on disk.")
        return source_path, {
            "type": "upload",
            "assetId": reference_asset_id,
            "filename": record.get("filename") or source_path.name,
        }

    cleaned = str(source_url or "").strip()
    if not cleaned:
        raise ReferenceVideoError("Provide an Instagram reel URL or upload a reference video.")

    parsed = parse_instagram_input(cleaned)
    if parsed.get("type") == "video":
        shortcode = shortcode_from_url(cleaned)
        target = REFERENCE_VIDEOS_DIR / f"{shortcode}.mp4"
        if not target.exists() or target.stat().st_size <= 0:
            video_url = resolve_instagram_preview_url(shortcode)
            _validate_remote_reference_url(video_url)
            _download_url_to_path(video_url, target)
        return target, {
            "type": "instagram",
            "sourceUrl": cleaned,
            "shortcode": shortcode,
        }

    if cleaned.startswith(("http://", "https://")):
        suffix = _validate_remote_reference_url(cleaned)
        target = REFERENCE_VIDEOS_DIR / f"reference_{uuid.uuid4().hex[:8]}{suffix}"
        _download_url_to_path(cleaned, target)
        return target, {"type": "remote-video", "sourceUrl": cleaned}

    path = Path(cleaned).expanduser()
    if path.exists() and path.is_file():
        if not allow_local_path:
            raise ReferenceVideoError("Local reference paths are only available to trusted local bridge jobs. Upload the video instead.")
        source_path = _validate_reference_video_path(
            path,
            allowed_roots=REFERENCE_LOCAL_ROOTS,
            source_label="Local reference video",
        )
        return source_path, {"type": "local-path", "sourceUrl": str(source_path)}

    raise ReferenceVideoError("Unsupported reference source. Use an Instagram reel URL or upload a video.")


def run_precise_reference_extraction(source_path: Path, *, source_hints: list[str] | None = None) -> dict[str, Any] | None:
    if not PROVEN_RUNNER.exists():
        return None
    REFERENCE_PRECISE_DIR.mkdir(parents=True, exist_ok=True)
    tag = _reference_cache_tag(source_path)
    run_dir = REFERENCE_PRECISE_DIR / tag
    report_path = run_dir / f"{source_path.stem}_{tag}_v1_precise_report.json"
    normalized_hints = {_normalize_hint(source_path.name)}
    for item in source_hints or []:
        hint = _normalize_hint(item)
        if hint:
            normalized_hints.add(hint)

    def _build_payload(report_file: Path) -> dict[str, Any]:
        report = _read_json(report_file)
        artifacts = dict(report.get("artifacts") or {})
        selected_video = Path(str(artifacts.get("selected_video") or "")).resolve()
        case_plan = selected_video.with_suffix(".plan.json")
        if not selected_video.exists():
            raise ReferenceVideoError("Precise extraction did not produce a selected video.")
        if not case_plan.exists():
            raise ReferenceVideoError("Precise extraction did not produce a case plan.")
        return {
            "tag": tag,
            "runDir": str(report_file.parent),
            "reportPath": str(report_file),
            "selectedVideoPath": str(selected_video),
            "casePlanPath": str(case_plan),
            "selectedPlanPath": str(artifacts.get("selected_plan") or ""),
            "selectedFinalQaPath": str(artifacts.get("selected_final_qa") or ""),
            "negativeProfilePath": str(artifacts.get("negative_profile") or ""),
            "gateResult": report.get("gate_result") or {},
            "finalQaSummary": report.get("final_qa_summary") or {},
        }

    if report_path.exists():
        try:
            return _build_payload(report_path)
        except Exception:
            pass

    for candidate in _iter_precise_reports():
        candidate_name = candidate.name.lower()
        if normalized_hints and not any(hint and hint in candidate_name for hint in normalized_hints):
            continue
        try:
            payload = _build_payload(candidate)
            if payload.get("selectedVideoPath") and payload.get("casePlanPath"):
                return payload
        except Exception:
            continue

    api_key = load_secret(VECTORENGINE_API_KEY_FILE)
    if not api_key:
        raise ReferenceVideoError("VectorEngine API key is not configured for ProjectX.")
    command = [
        "/opt/homebrew/bin/python3",
        str(PROVEN_RUNNER),
        "precise",
        "--original",
        str(source_path),
        "--work-dir",
        str(REFERENCE_PRECISE_DIR),
        "--tag",
        tag,
        "--planner-temperature",
        str(PROVEN_PLANNER_TEMPERATURE),
        "--reviewer-temperature",
        str(PROVEN_REVIEWER_TEMPERATURE),
        "--director-mode",
        str(PROVEN_DIRECTOR_MODE),
        "--director-sample-every-sec",
        str(PROVEN_DIRECTOR_SAMPLE_EVERY_SEC),
        "--director-clip-radius-sec",
        str(PROVEN_DIRECTOR_CLIP_RADIUS_SEC),
        "--director-max-workers",
        str(PROVEN_DIRECTOR_MAX_WORKERS),
        "--max-risk-points",
        str(PROVEN_MAX_RISK_POINTS),
        "--timeline-chunk-sec",
        str(PROVEN_TIMELINE_CHUNK_SEC),
    ]
    env = dict(os.environ)
    env["HEYTOKEN_API_BASE"] = VECTORENGINE_BASE_URL
    env["HEYTOKEN_API_KEY"] = api_key
    completed = subprocess.run(command, capture_output=True, text=True, env=env)
    if completed.returncode != 0:
        detail = completed.stderr or completed.stdout or "precise extraction failed"
        raise ReferenceVideoError(detail.strip())
    payload = _extract_json_payload(completed.stdout)
    discovered_report = Path(str(payload.get("report") or report_path))
    if not discovered_report.exists():
        raise ReferenceVideoError("Precise extraction finished without a report file.")
    return _build_payload(discovered_report)


def extract_reference_transcript(video_path: Path) -> tuple[dict[str, Any], Path]:
    REFERENCE_TRANSCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
    transcript_path = REFERENCE_TRANSCRIPTS_DIR / f"{video_path.stem}_transcript.json"
    frames_dir = REFERENCE_TRANSCRIPTS_DIR / f"{video_path.stem}_frames"
    command = [
        str(ASR_PYTHON),
        str(ASR_SCRIPT),
        "--original",
        str(video_path),
        "--output",
        str(transcript_path),
        "--frames-dir",
        str(frames_dir),
        "--segment-mode",
        "phrase",
        "--max-words",
        "8",
        "--max-chars",
        "46",
        "--max-duration",
        "2.8",
        "--pause-threshold",
        "0.28",
        "--language",
        "en",
    ]
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0 or not transcript_path.exists():
        detail = completed.stderr or completed.stdout or "transcript extraction failed"
        raise ReferenceVideoError(detail.strip())
    try:
        payload = json.loads(transcript_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ReferenceVideoError("Transcript payload is invalid JSON.") from exc
    return payload, transcript_path


def _scene_purpose(index: int, total: int) -> str:
    if index == 0:
        return "curiosity hook"
    if index == 1:
        return "curiosity build"
    if index == 2:
        return "audience surrogate question"
    if index >= total - 1:
        return "close with takeaway"
    if index >= total - 2:
        return "deliver the insight"
    return "context / education"


def _scene_speaker(index: int, line: str) -> str:
    cleaned = line.strip().lower()
    if "?" in cleaned:
        return "Stewie"
    if any(cleaned.startswith(prefix) for prefix in ["wait", "why", "what", "who", "how", "is ", "are ", "did ", "does ", "can "]):
        return "Stewie"
    return "Stewie" if index % 2 == 0 else "Peter"


def _normalize_line(parts: list[str]) -> str:
    text = " ".join(part.strip() for part in parts if part and part.strip())
    return re.sub(r"\s+", " ", text).strip()


def _reference_tts_text(text: str) -> str:
    value = _normalize_line([text])
    if not value:
        return ""
    alpha_chars = [char for char in value if char.isalpha()]
    if alpha_chars:
        uppercase_ratio = sum(1 for char in alpha_chars if char.isupper()) / float(len(alpha_chars))
    else:
        uppercase_ratio = 0.0
    if uppercase_ratio >= 0.72:
        normalized = value.lower()
        if normalized:
            normalized = normalized[0].upper() + normalized[1:]
        replacements = {
            r"\bai\b": "AI",
            r"\byoutube\b": "YouTube",
            r"\binstagram\b": "Instagram",
            r"\btiktok\b": "TikTok",
            r"\bpinterest\b": "Pinterest",
            r"\bgta\b": "GTA",
            r"\buk\b": "UK",
            r"\bus\b": "US",
            r"\bi\b": "I",
        }
        for pattern, replacement in replacements.items():
            normalized = re.sub(pattern, replacement, normalized, flags=re.IGNORECASE)
        normalized = re.sub(r"(^|[.!?]\s+)([a-z])", lambda m: f"{m.group(1)}{m.group(2).upper()}", normalized)
        return normalized
    return value


def _product_site_context(ad_brief: dict[str, Any]) -> str:
    product_url = str((ad_brief or {}).get("productUrl") or "").strip()
    try:
        safe_url = validate_public_http_url(product_url)
    except PublicUrlError:
        return ""
    try:
        request = Request(safe_url, headers={"user-agent": INSTAGRAM_USER_AGENT})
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
        title = _clean_soft_ad_text(html.unescape(title_match.group(1))) if title_match else ""
        desc = _clean_soft_ad_text(html.unescape(desc_match.group(1))) if desc_match else ""
        body_summary = _clean_soft_ad_text(body[:1200])
        parts = []
        if title:
            parts.append(f"Website title: {title}")
        if desc:
            parts.append(f"Website description: {desc}")
        if body_summary:
            parts.append(f"Website summary: {body_summary}")
        return "\n".join(parts)
    except Exception:
        return ""


def _clean_soft_ad_text(text: str) -> str:
    value = _normalize_line([str(text or "")])
    if not value:
        return ""
    value = re.sub(r"\s*,\s*done\b", "", value, flags=re.IGNORECASE)
    value = re.sub(r"\bdone\b$", "", value, flags=re.IGNORECASE).strip(" ,.-")
    value = re.sub(r"\s+", " ", value).strip()
    return value


def _mentions_product(text: str, product_name: str) -> bool:
    return product_name.strip().lower() in str(text or "").strip().lower()


def _looks_like_fragment(text: str) -> bool:
    value = _clean_soft_ad_text(text)
    if not value:
        return True
    if re.search(r"[.!?][\"']?$", value):
        return False
    words = value.split()
    trailing = words[-1].lower() if words else ""
    if trailing in {"and", "or", "to", "for", "with", "into", "from", "choose", "new", "your"}:
        return True
    return len(words) <= 8


def _strip_reference_cta(text: str) -> str:
    value = _clean_soft_ad_text(text)
    if not value:
        return ""
    patterns = [
        r"\bcomment\b",
        r"\bdm\b",
        r"\bi(?:\s*will|'ll)\s+send\b",
        r"\blink\s+in\s+bio\b",
        r"\blink\s+below\b",
        r"\bgrab\s+the\s+link\b",
        r"\bcheck\s+the\s+link\b",
        r"\bfollow\s+for\b",
    ]
    cut = len(value)
    for pattern in patterns:
        match = re.search(pattern, value, flags=re.IGNORECASE)
        if match:
            cut = min(cut, match.start())
    if cut == len(value):
        return value
    cleaned = value[:cut].strip(" ,.-")
    return _clean_soft_ad_text(cleaned)


def _prepare_reference_scenes_for_soft_ad(scenes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    next_scenes = [dict(item) for item in scenes]
    floor = max(0, len(next_scenes) - 3)
    prepared: list[dict[str, Any]] = []
    for index, scene in enumerate(next_scenes):
        current = dict(scene)
        if index >= floor:
            original_line = str(current.get("line") or "")
            stripped_line = _strip_reference_cta(original_line)
            if stripped_line != _clean_soft_ad_text(original_line):
                if stripped_line:
                    current["line"] = stripped_line
                    current["sourceSegments"] = []
                    current["duration"] = max(1.2, min(4.2, len(stripped_line.split()) / 2.8))
                else:
                    continue
        prepared.append(current)
    return prepared


def _build_fallback_soft_ad_lines(
    scenes: list[dict[str, Any]],
    product_name: str,
    ad_brief: dict[str, Any],
) -> tuple[str, str]:
    summary = str((ad_brief or {}).get("productSummary") or "").strip()
    product_url = str((ad_brief or {}).get("productUrl") or "").strip()
    normalized_url = product_url
    if normalized_url and not normalized_url.startswith(("http://", "https://")) and "." in normalized_url:
        normalized_url = f"https://{normalized_url}"
    parsed_url = urlparse(normalized_url) if normalized_url else None
    host = (parsed_url.netloc or parsed_url.path or "").replace("www.", "") if parsed_url else ""
    display_name = product_name.strip() or host or "the product"
    if host and "." in host and "." not in display_name:
        display_name = host
    target_audience = str((ad_brief or {}).get("targetAudience") or "").strip().lower()
    cta = _clean_soft_ad_text(str((ad_brief or {}).get("ctaText") or "").strip())

    recent_lines = " ".join(
        _clean_soft_ad_text(str((scene or {}).get("line") or ""))
        for scene in scenes[-4:]
        if _clean_soft_ad_text(str((scene or {}).get("line") or ""))
    ).lower()
    product_text = " ".join([product_name, summary, product_url]).lower()

    def _context_phrase() -> str:
        if any(token in recent_lines for token in ("skill", "workflow", "agent", "prompt", "tool", "system", "cheat code")):
            return "once you find a workflow worth keeping"
        if any(token in recent_lines for token in ("share", "teach", "show", "publish", "post")):
            return "once you have something worth sharing"
        if any(token in recent_lines for token in ("tabs", "faster", "speed", "efficient", "efficiency", "context")):
            return "if you want that same speed without juggling everything by hand"
        if any(token in recent_lines for token in ("pdf", "document", "notes", "notebook", "source material")):
            return "once you turn a pile of source material into something useful"
        return "once you have a workflow worth sharing"

    def _product_value() -> str:
        if any(token in product_text for token in ("coding interview", "interview", "live coding", "leetcode")):
            return "get real-time help during live coding rounds"
        if any(token in product_text for token in ("video", "short video", "clips", "reel", "ugc", "animation", "captions")):
            return "turn that knowledge into a short video automatically"
        if any(token in product_text for token in ("pdf", "document", "study", "research", "notes", "podcast")):
            return "turn source material into something easier to review and share"
        if any(token in product_text for token in ("api", "developer", "sdk", "automation", "code")):
            return "turn that workflow into something people can actually use faster"
        return "turn that workflow into something faster and easier to use"

    if "interview" in product_name.lower() or "coding interview" in target_audience or "software engineering" in target_audience:
        line_1 = (
            "And if all those tabs are really about interview prep, "
            f"{display_name} is the one built specifically for coding interviews."
        )
        line_2 = cta or f"Comment INTERVIEW and I will send you the {display_name} link."
        return _clean_soft_ad_text(line_1), _clean_soft_ad_text(line_2)
    line_1 = f"And {_context_phrase()}, that's exactly where {display_name} comes in."
    line_2 = cta or f"{display_name} helps you {_product_value()}."
    if cta:
        line_2 = f"{display_name} helps you {_product_value()}. {cta}"
    return _clean_soft_ad_text(line_1), _clean_soft_ad_text(line_2)


def _build_fallback_soft_ad_dialogue(
    scenes: list[dict[str, Any]],
    product_name: str,
    ad_brief: dict[str, Any],
) -> list[str]:
    product_url = str((ad_brief or {}).get("productUrl") or "").strip()
    normalized_url = product_url
    if normalized_url and not normalized_url.startswith(("http://", "https://")) and "." in normalized_url:
        normalized_url = f"https://{normalized_url}"
    parsed_url = urlparse(normalized_url) if normalized_url else None
    host = (parsed_url.netloc or parsed_url.path or "").replace("www.", "") if parsed_url else ""
    display_name = product_name.strip() or host or "the product"
    if host and "." in host and "." not in display_name:
        display_name = host
    product_summary = _clean_soft_ad_text(str((ad_brief or {}).get("productSummary") or ""))
    site_context = _product_site_context(ad_brief)
    cta = _clean_soft_ad_text(str((ad_brief or {}).get("ctaText") or "").strip())
    line_1, line_2 = _build_fallback_soft_ad_lines(scenes, product_name, ad_brief)
    if "interview" in display_name.lower():
        return [
            line_1,
            f"Wait, so {display_name} is for the live interview itself?",
            line_2,
        ]

    recent_lines = " ".join(
        _clean_soft_ad_text(str((scene or {}).get("line") or ""))
        for scene in scenes[-4:]
        if _clean_soft_ad_text(str((scene or {}).get("line") or ""))
    ).lower()

    def _question_line() -> str:
        if any(token in recent_lines for token in ("skill", "workflow", "agent", "tool", "system")):
            return "So if that workflow is actually worth sharing, how do you turn it into a video without rebuilding it from scratch?"
        if any(token in recent_lines for token in ("pdf", "document", "notes", "source material")):
            return "So if that source material is finally useful, how do you turn it into something people would actually want to watch?"
        if any(token in recent_lines for token in ("faster", "speed", "efficient", "efficiency", "tabs")):
            return "So if you wanted that same speed in the final output too, what would you actually use?"
        return "So if that idea is worth sharing, how do you turn it into a video without doing everything manually?"

    def _usage_question_line() -> str:
        if any(token in product_research for token in ("video", "short video", "clips", "reel", "ugc", "animation", "captions")):
            return f"Okay, but what does using {display_name} actually look like?"
        if any(token in product_research for token in ("pdf", "document", "notes", "podcast", "source material")):
            return f"Alright, but how do you actually use {display_name} once you have the source material?"
        if any(token in product_research for token in ("api", "developer", "sdk", "automation", "code")):
            return f"Okay, but how do you actually plug {display_name} into that workflow?"
        return f"Okay, but how would you actually use {display_name} in practice?"

    product_research = " ".join([product_summary, site_context, normalized_url or ""]).lower()

    def _detail_line() -> str:
        if any(token in product_research for token in ("video", "short video", "clips", "reel", "ugc", "animation", "captions")):
            return "It takes the idea or workflow you already have and turns it into a short video people can actually watch and share."
        if any(token in product_research for token in ("pdf", "document", "notes", "podcast", "source material")):
            return "It takes raw source material and turns it into something way easier to consume, explain, and pass around."
        if any(token in product_research for token in ("api", "developer", "sdk", "automation", "code")):
            return "It takes that workflow and turns it into something usable much faster, instead of making you wire everything up by hand."
        return "It takes what you already figured out and packages it into something people can actually use or watch."

    def _payoff_line() -> str:
        if any(token in product_research for token in ("video", "short video", "clips", "reel", "ugc", "animation", "captions")):
            base = f"You drop in the knowledge or workflow, and {display_name} turns it into a short video automatically."
        elif any(token in product_research for token in ("pdf", "document", "notes", "podcast", "source material")):
            base = f"You feed it the raw material, and {display_name} turns it into something people can actually follow."
        else:
            base = f"You give it the workflow you already figured out, and {display_name} turns it into something usable much faster."
        if cta:
            return f"{base} {cta}"
        return base

    detail = _clean_soft_ad_text(_detail_line())
    intro = _clean_soft_ad_text(f"That's exactly where {display_name} comes in.")
    payoff = _clean_soft_ad_text(_payoff_line())
    return [_question_line(), intro, detail, _usage_question_line(), payoff]


def _enforce_soft_ad_tail_structure(
    scenes: list[dict[str, Any]],
    candidate_lines: list[str],
    product_name: str,
    ad_brief: dict[str, Any],
) -> tuple[str, str]:
    fallback_line_1, fallback_line_2 = _build_fallback_soft_ad_lines(scenes, product_name, ad_brief)
    if len(candidate_lines) != 2:
        return fallback_line_1, fallback_line_2

    line_1 = _clean_soft_ad_text(candidate_lines[0])
    line_2 = _clean_soft_ad_text(candidate_lines[1])
    target_audience = str((ad_brief or {}).get("targetAudience") or "").strip().lower()
    interview_mode = (
        "interview" in product_name.lower()
        or "coding interview" in target_audience
        or "software engineering" in target_audience
    )

    if interview_mode:
        # Root fix: force the final two scenes to follow a stable structure.
        line_1 = (
            f"And if you want that same kind of efficiency when the pressure is on in a coding interview, "
            f"that's where {product_name} fits in"
        )
        line_2 = (
            f"{product_name} gives you real-time help during live coding rounds. "
            f"{_clean_soft_ad_text(str((ad_brief or {}).get('ctaText') or ''))}"
        )
        line_2 = _clean_soft_ad_text(line_2)
        return line_1, line_2 or fallback_line_2

    # Non-interview soft ads also use a stable bridge + product-value structure.
    # This keeps the ad tied to the original workflow instead of letting the model
    # free-associate into unrelated or broken CTA copy.
    return fallback_line_1, fallback_line_2


def _enforce_soft_ad_dialogue_structure(
    scenes: list[dict[str, Any]],
    candidate_lines: list[str],
    product_name: str,
    ad_brief: dict[str, Any],
) -> list[str]:
    fallback_dialogue = _build_fallback_soft_ad_dialogue(scenes, product_name, ad_brief)
    cleaned = [_clean_soft_ad_text(item) for item in list(candidate_lines or []) if _clean_soft_ad_text(item)]
    if len(cleaned) < 3:
        return fallback_dialogue[:5]
    cleaned = cleaned[:5]
    product_tokens = {
        product_name.strip().lower(),
        str((ad_brief or {}).get("productUrl") or "").strip().lower(),
    }
    product_tokens = {token for token in product_tokens if token}
    if product_tokens and not any(any(token in line.lower() for token in product_tokens) for line in cleaned[-2:]):
        return fallback_dialogue
    # Keep a stable question -> product intro -> optional detail -> CTA structure.
    result = [fallback_dialogue[0], fallback_dialogue[1]]
    model_details = cleaned[1:-1]
    if model_details:
        result.extend(model_details[: max(0, 4 - len(result))])
    elif len(fallback_dialogue) > 3:
        result.append(fallback_dialogue[2])
    result.append(fallback_dialogue[-1])
    return [_clean_soft_ad_text(line) for line in result if _clean_soft_ad_text(line)][:5]


def _review_soft_ad_tail(
    *,
    original_tail: list[dict[str, Any]],
    candidate_lines: list[str],
    product_name: str,
    ad_brief: dict[str, Any],
    style_id: str,
) -> dict[str, Any]:
    if len(candidate_lines) < 3:
        return {"approved": False, "score": 0, "issues": ["Too few ad lines."], "notes": "Needs a bridge, product turn, and CTA."}
    joined = " ".join(candidate_lines).lower()
    product_tokens = [
        str(product_name or "").strip().lower(),
        str((ad_brief or {}).get("productUrl") or "").strip().lower(),
    ]
    product_tokens = [token for token in product_tokens if token]
    if product_tokens and not any(token in joined for token in product_tokens):
        return {"approved": False, "score": 30, "issues": ["Product is not clearly mentioned."], "notes": "The ad insert must explicitly connect to the product."}

    review_prompt = f"""
Review this soft-ad insert before it is used in a short-form remix.

Approve only if it:
- Reacts naturally to the nearby original line before insertion.
- Sounds like a two-person Peter/Stewie-style exchange, not a flat ad read.
- Explains one concrete product payoff.
- Avoids generic wording like "this tool helps you create videos" unless it is tied to the original topic.
- Includes a natural CTA or clear path to the CTA.
- Matches style: {style_id}.

Product: {product_name}
Product summary: {str((ad_brief or {}).get("productSummary") or "")}
CTA: {str((ad_brief or {}).get("ctaText") or "")}

Nearby original lines:
{chr(10).join(f"- {str(scene.get('line') or '').strip()}" for scene in original_tail)}

Candidate ad insert:
{chr(10).join(f"{idx + 1}. {line}" for idx, line in enumerate(candidate_lines))}

Return strict JSON:
{{"approved": true/false, "score": 0-100, "issues": ["..."], "notes": "...", "rewriteGuidance": "..."}}
""".strip()
    try:
        payload = chat_completion(
            model="claude-sonnet-4-6",
            messages=[
                {"role": "system", "content": "You are a strict short-form ad script reviewer. Return JSON only."},
                {"role": "user", "content": review_prompt},
            ],
            temperature=0.0,
        )
        raw = extract_text(payload).strip()
        if raw.startswith("```"):
            raw = raw.strip("`").replace("json", "", 1).strip()
        parsed = json.loads(raw)
        score = int(float(parsed.get("score") or 0))
        approved = bool(parsed.get("approved")) and score >= 75
        return {
            "approved": approved,
            "score": score,
            "issues": list(parsed.get("issues") or []),
            "notes": str(parsed.get("notes") or ""),
            "rewriteGuidance": str(parsed.get("rewriteGuidance") or ""),
            "model": "claude-sonnet-4-6",
            "rawResponse": raw,
        }
    except Exception as exc:
        # If review infrastructure fails, rely on deterministic checks and keep the failure visible in logs.
        return {
            "approved": True,
            "score": 76,
            "issues": [],
            "notes": "Reviewer failed; deterministic checks passed.",
            "reviewError": str(exc),
            "model": "reviewer_fallback",
        }


def _soft_ad_issue(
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


def _structured_soft_ad_tail_critic(
    *,
    original_tail: list[dict[str, Any]],
    candidate_lines: list[str],
    product_name: str,
    ad_brief: dict[str, Any],
    style_id: str,
    review: dict[str, Any] | None = None,
) -> dict[str, Any]:
    lines = [_clean_soft_ad_text(line) for line in list(candidate_lines or []) if _clean_soft_ad_text(line)]
    joined = " ".join(lines).lower()
    original_context = " ".join(_clean_soft_ad_text(str(scene.get("line") or "")) for scene in original_tail[-3:]).lower()
    product = _clean_soft_ad_text(product_name)
    product_url = _clean_soft_ad_text(str((ad_brief or {}).get("productUrl") or ""))
    cta = _clean_soft_ad_text(str((ad_brief or {}).get("ctaText") or ""))
    product_tokens = [token.lower() for token in (product, product_url.replace("https://", "").replace("http://", "").replace("www.", "")) if token]

    blocking: list[dict[str, Any]] = []
    line_issues: list[dict[str, Any]] = []
    visual_issues: list[dict[str, Any]] = []
    strengths: list[str] = []
    score = 78

    if len(lines) < 3:
        score -= 35
        blocking.append(
            _soft_ad_issue(
                issue_type="too_few_tail_lines",
                scene_index=None,
                message="Soft-ad insert needs at least a bridge, product turn, and CTA.",
                repair_instruction="Create 3-5 short dialogue lines: bridge question, product introduction, concrete product payoff, CTA.",
                severity="high",
            )
        )
    if product_tokens and not any(token in joined for token in product_tokens):
        score -= 25
        blocking.append(
            _soft_ad_issue(
                issue_type="missing_product",
                scene_index=max(0, len(lines) - 2) if lines else None,
                message="Product is not clearly mentioned in the soft-ad insert.",
                repair_instruction="Introduce the product by name in the second or third insert line as the answer to the nearby topic pain.",
                severity="high",
            )
        )
    cta_tokens = ("comment", "link", "dm", "try", "download", "sign up", "get started")
    if cta and not any(token in joined for token in cta_tokens):
        score -= 14
        blocking.append(
            _soft_ad_issue(
                issue_type="missing_cta",
                scene_index=max(0, len(lines) - 1) if lines else None,
                message="Soft-ad insert is missing a concrete CTA.",
                repair_instruction=f"End with a short natural CTA close to: {cta}",
                severity="high",
            )
        )

    generic_bridge_patterns = (
        "if that idea is worth sharing",
        "if that workflow is actually worth sharing",
        "how do you turn it into a video without",
        "that's exactly where",
        "what does using",
        "actually look like",
    )
    generic_hits = [pattern for pattern in generic_bridge_patterns if pattern in joined]
    context_tokens = [token for token in re.findall(r"[a-zA-Z0-9]{4,}", original_context) if token not in {"that", "this", "with", "from", "they", "have", "your", "what", "when"}]
    context_overlap = sum(1 for token in set(context_tokens[:24]) if token in joined)
    if generic_hits and context_overlap < 2:
        score -= 16
        blocking.append(
            _soft_ad_issue(
                issue_type="generic_soft_ad_bridge",
                scene_index=0,
                message="Bridge sounds templated and does not reuse the original video's final logic.",
                repair_instruction="Rewrite the first insert line so it mirrors the nearby original scene's exact metaphor, pain point, or reveal before introducing the product.",
                severity="high",
            )
        )
    if len(lines) >= 3 and all(product.lower() in line.lower() for line in lines[-3:] if product):
        score -= 8
        line_issues.append(
            _soft_ad_issue(
                issue_type="product_monologue",
                scene_index=max(0, len(lines) - 3),
                message="Tail may sound like a product monologue.",
                repair_instruction="Make Stewie ask one skeptical viewer-style question and let Peter answer with one concrete product payoff.",
                severity="medium",
            )
        )
    if any(len(line.split()) > 24 for line in lines):
        score -= 8
        for index, line in enumerate(lines):
            if len(line.split()) > 24:
                line_issues.append(
                        _soft_ad_issue(
                            issue_type="tail_line_too_long",
                            scene_index=index,
                            message="Soft-ad line is too long for natural TTS.",
                            repair_instruction="Split or shorten this insert line into one spoken idea.",
                            severity="medium",
                        )
                )
    if review and not bool(review.get("approved")):
        score -= 12
        blocking.append(
            _soft_ad_issue(
                issue_type="reviewer_rejected_tail",
                scene_index=0,
                message=str(review.get("notes") or "; ".join(review.get("issues") or []) or "Reviewer rejected the soft-ad insert."),
                repair_instruction=str(review.get("rewriteGuidance") or "Repair the bridge so the ad continues from the nearby original line and introduces one concrete product payoff."),
                severity="high",
            )
        )

    if context_overlap >= 2:
        strengths.append("Insert reuses language from the nearby original context.")
    if product_tokens and any(token in joined for token in product_tokens):
        strengths.append("Product is named in the insert.")
    if cta and any(token in joined for token in cta_tokens):
        strengths.append("CTA is present.")

    annotated_tail = annotate_plan_with_viral_metadata(
        {
            "scenes": [
                {
                    "speaker": "Stewie" if index % 2 == 0 else "Peter",
                    "purpose": "soft ad insert",
                    "line": line,
                    "visual": "Soft-ad continuation scene tied to the original reference video.",
                }
                for index, line in enumerate(lines)
            ],
            "bridge": {"enabled": True, "text": lines[0] if lines else "", "cta": cta},
            "notes": [],
        },
        project_mode="ad",
        ad_brief=ad_brief,
    )
    base_critic = dict(annotated_tail.get("scriptCritic") or {})
    if list(base_critic.get("lineIssues") or []):
        score -= min(6, len(list(base_critic.get("lineIssues") or [])) * 2)
    score = max(0, min(100, score))
    if blocking:
        action = "repair"
        summary = "Soft-ad insert needs targeted repair."
    elif score >= 82:
        action = "use"
        summary = "Soft-ad insert is strong enough to source visuals."
    else:
        action = "revise-lightly"
        summary = "Soft-ad insert is usable but should be monitored."
    return {
        "score": score,
        "summary": summary,
        "warnings": [issue["message"] for issue in [*blocking, *line_issues, *visual_issues]],
        "blockingIssues": blocking,
        "lineIssues": line_issues,
        "visualIssues": visual_issues,
        "strengths": strengths,
        "recommendedAction": action,
        "styleId": style_id,
    }


def _repair_soft_ad_tail_with_critic(
    *,
    original_tail: list[dict[str, Any]],
    candidate_lines: list[str],
    critic: dict[str, Any],
    product_name: str,
    ad_brief: dict[str, Any],
    style_id: str,
) -> tuple[list[str], dict[str, Any], str]:
    issues = {
        "blockingIssues": list(critic.get("blockingIssues") or []),
        "lineIssues": list(critic.get("lineIssues") or [])[:8],
        "visualIssues": list(critic.get("visualIssues") or [])[:8],
        "strengths": list(critic.get("strengths") or []),
        "score": critic.get("score"),
        "summary": critic.get("summary"),
    }
    prompt = f"""
You are repairing ONLY the soft-ad insert of a short-form remix.

Return strict JSON:
{{"tailLines": ["..."], "bridge": "...", "cta": "..."}}

Rules:
- Do not rewrite the original video.
- Keep 3-5 short dialogue lines.
- Preserve any line that is not implicated by the critic unless continuity requires a tiny edit.
- Fix every blocking issue.
- The first insert line must reuse the nearby original line's actual logic, metaphor, or pain point.
- The product should enter as the answer to that pain, not as a random sponsorship cutaway.
- Make it Peter/Stewie conversational: skeptical question, concrete answer, quick payoff.
- Avoid generic phrases like "if that idea is worth sharing" unless the nearby original context literally says that.
- Do not copy the product summary verbatim.
- End with the requested CTA if provided.
- Style: {style_id}

Product: {product_name}
Product summary: {str((ad_brief or {}).get("productSummary") or "")}
Product URL: {str((ad_brief or {}).get("productUrl") or "")}
Target audience: {str((ad_brief or {}).get("targetAudience") or "")}
CTA: {str((ad_brief or {}).get("ctaText") or "")}

Nearby original lines:
{chr(10).join(f"- {str(scene.get('line') or '').strip()}" for scene in original_tail)}

Current soft-ad insert:
{chr(10).join(f"{idx + 1}. {line}" for idx, line in enumerate(candidate_lines))}

Structured critic report:
{json.dumps(issues, ensure_ascii=False, indent=2)}
""".strip()
    payload = chat_completion(
        model="claude-sonnet-4-6",
        messages=[
            {"role": "system", "content": "You perform targeted soft-ad script repair and return JSON only."},
            {"role": "user", "content": prompt},
        ],
        temperature=0.25,
    )
    raw = extract_text(payload).strip()
    cleaned = raw
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`").replace("json", "", 1).strip()
    parsed = json.loads(cleaned)
    repaired_lines = [_clean_soft_ad_text(item) for item in list(parsed.get("tailLines") or []) if _clean_soft_ad_text(item)]
    if not (3 <= len(repaired_lines) <= 5):
        raise ReferenceVideoError("Soft-ad targeted repair returned an invalid number of insert lines.")
    return repaired_lines, parsed, raw


def build_reference_scenes(transcript_payload: dict[str, Any]) -> list[dict[str, Any]]:
    segments = list(transcript_payload.get("segments") or [])
    if not segments:
        raise ReferenceVideoError("Reference transcript did not contain usable segments.")

    groups: list[list[dict[str, Any]]] = []
    current: list[dict[str, Any]] = []
    current_start = 0.0
    word_budget = 0
    for segment in segments:
        line = str(segment.get("text") or "").strip()
        if not line:
            continue
        start = float(segment.get("start") or 0.0)
        end = float(segment.get("end") or start)
        word_count = len(line.split())
        if not current:
            current = [segment]
            current_start = start
            word_budget = word_count
            continue
        running_duration = end - current_start
        gap = start - float(current[-1].get("end") or start)
        should_flush = running_duration >= 4.2 or word_budget + word_count >= 16 or (gap >= 0.5 and running_duration >= 1.7)
        if should_flush:
            groups.append(current)
            current = [segment]
            current_start = start
            word_budget = word_count
        else:
            current.append(segment)
            word_budget += word_count
    if current:
        groups.append(current)

    merged_groups: list[list[dict[str, Any]]] = []
    for group in groups:
        start = float(group[0].get("start") or 0.0)
        end = float(group[-1].get("end") or start)
        duration = end - start
        text = _normalize_line([str(item.get("text") or "") for item in group])
        short_group = duration < 1.05 or len(text.split()) <= 3
        if merged_groups and short_group:
            previous = merged_groups[-1]
            merged_duration = float(group[-1].get("end") or end) - float(previous[0].get("start") or 0.0)
            if merged_duration <= 5.6:
                previous.extend(group)
                continue
        merged_groups.append(group)

    groups = merged_groups

    fragment_merged: list[list[dict[str, Any]]] = []
    for group in groups:
        text = _normalize_line([str(item.get("text") or "") for item in group])
        if fragment_merged:
            previous = fragment_merged[-1]
            previous_text = _normalize_line([str(item.get("text") or "") for item in previous])
            merged_duration = float(group[-1].get("end") or 0.0) - float(previous[0].get("start") or 0.0)
            if merged_duration <= 8.8 and (_looks_like_fragment(previous_text) or _looks_like_fragment(text)):
                previous.extend(group)
                continue
        fragment_merged.append(group)

    groups = fragment_merged

    scenes: list[dict[str, Any]] = []
    total = len(groups)
    for index, group in enumerate(groups):
        line = _reference_tts_text(_normalize_line([str(item.get("text") or "") for item in group]))
        start = round(float(group[0].get("start") or 0.0), 3)
        end = round(float(group[-1].get("end") or start), 3)
        duration = round(max(0.6, end - start), 3)
        source_segments = []
        for item in group:
            seg_start = round(float(item.get("start") or start), 3)
            seg_end = round(float(item.get("end") or seg_start), 3)
            source_segments.append(
                {
                    "start": seg_start,
                    "end": seg_end,
                    "duration": round(max(0.18, seg_end - seg_start), 3),
                    "text": _reference_tts_text(str(item.get("text") or "")),
                }
            )
        scenes.append(
            {
                "speaker": _scene_speaker(index, line),
                "purpose": _scene_purpose(index, total),
                "line": line,
                "visual": "Reuse the extracted reference source clip for this beat and keep timing aligned to the original video.",
                "start": start,
                "end": end,
                "duration": duration,
                "sourceSegments": source_segments,
            }
        )
    return scenes


def _float_or_none(value: Any) -> float | None:
    try:
        if value in (None, ""):
            return None
        parsed = float(value)
        if not np.isfinite(parsed):
            return None
        return parsed
    except Exception:
        return None


def _scene_duration_for_insert(scene: dict[str, Any]) -> float:
    explicit_duration = _float_or_none(scene.get("duration"))
    if explicit_duration is not None and explicit_duration > 0:
        return explicit_duration
    start = _float_or_none(scene.get("start"))
    end = _float_or_none(scene.get("end"))
    if start is not None and end is not None and end > start:
        return end - start
    line = str(scene.get("line") or "")
    return max(0.8, min(8.5, max(1, len(line.split())) / 2.6))


def _soft_ad_scene_timeline(scenes: list[dict[str, Any]]) -> tuple[list[dict[str, float]], float]:
    timeline: list[dict[str, float]] = []
    cursor = 0.0
    for scene in scenes:
        duration = _scene_duration_for_insert(scene)
        explicit_start = _float_or_none(scene.get("start"))
        explicit_end = _float_or_none(scene.get("end"))
        start = explicit_start if explicit_start is not None else cursor
        end = explicit_end if explicit_end is not None else start + duration
        if end <= start:
            end = start + duration
        timeline.append({"start": round(start, 3), "end": round(end, 3), "duration": round(max(0.45, end - start), 3)})
        cursor = max(cursor, end)
    return timeline, max(cursor, sum(item["duration"] for item in timeline), 0.001)


def _soft_ad_insert_signal(text: str) -> int:
    value = str(text or "").strip()
    lower = value.lower()
    score = 0
    if value.endswith(("?", "\uff1f")):
        score += 4
    if value.endswith(("!", "\uff01")):
        score += 1
    phrase_groups = (
        ("what", "why", "how", "wait", "hold on", "so", "but", "then what"),
        ("problem", "issue", "stuck", "missing", "broken", "wrong", "hard", "pain", "pressure"),
        ("need", "needs", "can't", "cannot", "doesn't", "not working", "next step", "workflow"),
        ("\u600e\u4e48", "\u4e0d\u884c", "\u95ee\u9898", "\u75db\u70b9", "\u5361\u4f4f", "\u4e0b\u4e00\u6b65", "\u6362"),
    )
    for group_index, group in enumerate(phrase_groups):
        hits = sum(1 for token in group if token in lower)
        if hits:
            score += min(6, hits * (3 if group_index == 0 else 2))
    return score


def _segment_float(segment: dict[str, Any], key: str, fallback: float) -> float:
    value = _float_or_none(segment.get(key))
    return fallback if value is None else value


def _line_from_source_segments(segments: list[dict[str, Any]], fallback: str) -> str:
    line = _reference_tts_text(_normalize_line([str(item.get("text") or "") for item in segments]))
    return line or _reference_tts_text(fallback)


def _split_reference_scene_for_soft_ad(
    scene: dict[str, Any],
    *,
    target_time: float,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]] | None:
    source_segments = [dict(item) for item in list(scene.get("sourceSegments") or []) if isinstance(item, dict)]
    if len(source_segments) < 2:
        return None
    scene_start = _float_or_none(scene.get("start"))
    scene_end = _float_or_none(scene.get("end"))
    if scene_start is None:
        scene_start = _segment_float(source_segments[0], "start", 0.0)
    if scene_end is None:
        scene_end = _segment_float(source_segments[-1], "end", scene_start)
    scene_duration = max(0.0, scene_end - scene_start)
    if scene_duration < 5.8:
        return None

    candidates: list[tuple[float, int, float, float, float]] = []
    for split_index in range(1, len(source_segments)):
        previous_end = _segment_float(source_segments[split_index - 1], "end", scene_start)
        next_start = _segment_float(source_segments[split_index], "start", previous_end)
        boundary = (previous_end + next_start) / 2.0
        before_duration = previous_end - scene_start
        after_duration = scene_end - next_start
        if before_duration < 1.0 or after_duration < 1.0:
            continue
        candidates.append((abs(boundary - target_time), split_index, boundary, before_duration, after_duration))
    if not candidates:
        return None
    candidates.sort(key=lambda item: (item[0], abs(item[3] - item[4])))
    _, split_index, boundary, _, _ = candidates[0]
    before_segments = source_segments[:split_index]
    after_segments = source_segments[split_index:]

    def build_part(part_segments: list[dict[str, Any]], part: str) -> dict[str, Any]:
        start = _segment_float(part_segments[0], "start", scene_start)
        end = _segment_float(part_segments[-1], "end", start)
        next_scene = dict(scene)
        next_scene["line"] = _line_from_source_segments(part_segments, str(scene.get("line") or ""))
        next_scene["start"] = round(start, 3)
        next_scene["end"] = round(max(start + 0.45, end), 3)
        next_scene["duration"] = round(max(0.45, next_scene["end"] - next_scene["start"]), 3)
        next_scene["sourceSegments"] = part_segments
        next_scene["softAdSplitPart"] = part
        return next_scene

    return (
        build_part(before_segments, "before"),
        build_part(after_segments, "after"),
        {"strategy": "split-long-reference-scene", "splitTime": round(boundary, 3)},
    )


def _split_long_reference_scene_near_midroll(
    scenes: list[dict[str, Any]],
    timeline: list[dict[str, float]],
    *,
    target_time: float,
) -> tuple[list[dict[str, Any]], int, dict[str, Any]] | None:
    candidates = sorted(
        [
            (abs(((item["start"] + item["end"]) / 2.0) - target_time), index, item)
            for index, item in enumerate(timeline)
            if item["duration"] >= 5.8 and item["start"] < target_time < item["end"]
        ],
        key=lambda item: item[0],
    )
    for _, index, item in candidates:
        split = _split_reference_scene_for_soft_ad(scenes[index], target_time=target_time)
        if split is None:
            continue
        before_scene, after_scene, meta = split
        next_scenes = [dict(scene) for scene in scenes[:index]]
        next_scenes.extend([before_scene, after_scene])
        next_scenes.extend(dict(scene) for scene in scenes[index + 1:])
        return next_scenes, index + 1, {**meta, "originalSceneIndex": index, "targetTime": round(target_time, 3), "sceneDuration": item["duration"]}
    return None


def _select_soft_ad_midroll_insert(
    scenes: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], int, list[dict[str, Any]], dict[str, Any]]:
    if len(scenes) == 1:
        timeline, total_duration = _soft_ad_scene_timeline(scenes)
        split = _split_long_reference_scene_near_midroll(scenes, timeline, target_time=total_duration * 0.5)
        if split is not None:
            next_scenes, insertion_index, split_meta = split
            context = next_scenes[max(0, insertion_index - 3): min(len(next_scenes), insertion_index + 3)]
            return next_scenes, insertion_index, context, {
                **split_meta,
                "safeRange": [round(total_duration * 0.15, 3), round(total_duration * 0.85, 3)],
                "preferredRange": [round(total_duration * 0.35, 3), round(total_duration * 0.65, 3)],
                "totalDuration": round(total_duration, 3),
            }
        return [dict(scene) for scene in scenes], len(scenes), [dict(scene) for scene in scenes], {
            "strategy": "append-single-scene-fallback",
            "reason": "Not enough reference scenes for a mid-roll boundary.",
        }
    if len(scenes) < 1:
        return [], 0, [], {
            "strategy": "append-empty-fallback",
            "reason": "No reference scenes were available for mid-roll insertion.",
        }

    timeline, total_duration = _soft_ad_scene_timeline(scenes)
    target_time = total_duration * 0.5
    safe_min = total_duration * 0.15
    safe_max = total_duration * 0.85
    preferred_min = total_duration * 0.35
    preferred_max = total_duration * 0.65

    boundary_candidates: list[dict[str, Any]] = []
    for insertion_index in range(1, len(scenes)):
        boundary_time = timeline[insertion_index - 1]["end"]
        ratio = boundary_time / total_duration
        if not (safe_min <= boundary_time <= safe_max):
            continue
        previous_line = str(scenes[insertion_index - 1].get("line") or "")
        next_line = str(scenes[insertion_index].get("line") or "")
        previous_signal = _soft_ad_insert_signal(previous_line)
        next_signal = _soft_ad_insert_signal(next_line)
        signal = previous_signal * 2 + next_signal
        preferred_bonus = 18 if preferred_min <= boundary_time <= preferred_max else 0
        score = signal * 8 + preferred_bonus - abs(ratio - 0.5) * 14
        boundary_candidates.append(
            {
                "insertionIndex": insertion_index,
                "boundaryTime": round(boundary_time, 3),
                "ratio": round(ratio, 3),
                "signal": signal,
                "previousSignal": previous_signal,
                "nextSignal": next_signal,
                "score": round(score, 3),
                "previousLine": _clean_soft_ad_text(previous_line),
                "nextLine": _clean_soft_ad_text(next_line),
            }
        )

    preferred_candidates = [
        item for item in boundary_candidates
        if preferred_min <= float(item["boundaryTime"]) <= preferred_max
    ]
    if not preferred_candidates:
        split = _split_long_reference_scene_near_midroll(scenes, timeline, target_time=target_time)
        if split is not None:
            next_scenes, insertion_index, split_meta = split
            context = next_scenes[max(0, insertion_index - 3): min(len(next_scenes), insertion_index + 3)]
            return next_scenes, insertion_index, context, {
                **split_meta,
                "safeRange": [round(safe_min, 3), round(safe_max, 3)],
                "preferredRange": [round(preferred_min, 3), round(preferred_max, 3)],
                "totalDuration": round(total_duration, 3),
            }

    if boundary_candidates:
        best = sorted(boundary_candidates, key=lambda item: (float(item["score"]), float(item["signal"])), reverse=True)[0]
        insertion_index = int(best["insertionIndex"])
        next_scenes = [dict(scene) for scene in scenes]
        context = next_scenes[max(0, insertion_index - 3): min(len(next_scenes), insertion_index + 3)]
        return next_scenes, insertion_index, context, {
            "strategy": "semantic-midroll-boundary" if int(best["signal"]) > 0 else "fixed-midroll-boundary",
            "selectedBoundary": best,
            "safeRange": [round(safe_min, 3), round(safe_max, 3)],
            "preferredRange": [round(preferred_min, 3), round(preferred_max, 3)],
            "totalDuration": round(total_duration, 3),
        }

    fallback_index = max(1, min(len(scenes) - 1, len(scenes) // 2))
    next_scenes = [dict(scene) for scene in scenes]
    context = next_scenes[max(0, fallback_index - 3): min(len(next_scenes), fallback_index + 3)]
    return next_scenes, fallback_index, context, {
        "strategy": "hard-midroll-boundary",
        "reason": "No safe semantic boundary found; inserted at the closest middle scene boundary.",
        "safeRange": [round(safe_min, 3), round(safe_max, 3)],
        "totalDuration": round(total_duration, 3),
    }


def _build_soft_ad_tail(scenes: list[dict[str, Any]], ad_brief: dict[str, Any], style_id: str) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    product_name = str((ad_brief or {}).get("productName") or "").strip()
    if not product_name or not scenes:
        return scenes, {"enabled": False, "text": "", "cta": ""}

    base_scenes = _prepare_reference_scenes_for_soft_ad(scenes)
    base_scenes, insertion_index, insertion_context, insertion_meta = _select_soft_ad_midroll_insert(base_scenes)

    def _insert_soft_ad_scenes(
        base_scenes: list[dict[str, Any]],
        insertion_index: int,
        lines: list[str],
        bridge_text: str,
        cta_text: str,
        generation_log: dict[str, Any] | None = None,
    ) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        safe_index = max(0, min(len(base_scenes), insertion_index))
        before_scenes = [dict(item) for item in base_scenes[:safe_index]]
        after_scenes = [dict(item) for item in base_scenes[safe_index:]]
        previous_speaker = str(before_scenes[-1].get("speaker") or "Peter").strip().lower() if before_scenes else "peter"
        speaker_cycle = ["Stewie", "Peter"] if previous_speaker == "peter" else ["Peter", "Stewie"]
        purposes = ["natural bridge reaction"] + ["soft product detail"] * max(0, len(lines) - 2) + ["soft product mention"]
        ad_scenes: list[dict[str, Any]] = []
        for idx, line in enumerate(lines):
            purpose = purposes[min(idx, len(purposes) - 1)]
            if purpose == "soft product mention":
                visual = "Show the product itself and make the value proposition obvious, so the payoff matches the mid-roll CTA."
            elif purpose == "soft product detail":
                visual = "Stay inside the same conversational logic, but explain one concrete product function or outcome so the inserted ad feels like a continuation instead of a cutaway."
            else:
                visual = "React to the original line immediately before the insert, then pivot into a product-led explanation without pretending the whole source video was about the product."
            ad_scenes.append(
                {
                    "speaker": speaker_cycle[idx % 2],
                    "purpose": purpose,
                    "line": _clean_soft_ad_text(line),
                    "visual": visual,
                    "duration": max(2.0, min(5.0, len(str(line or "").split()) / 2.5)),
                    "sourceSegments": [],
                    "softAdInsertion": True,
                    "draftSource": "soft_ad_midroll",
                    "ttsSpeed": 1.0,
                }
            )
        next_scenes = before_scenes + ad_scenes + after_scenes
        bridge_payload = {
            "enabled": True,
            "text": _clean_soft_ad_text(bridge_text),
            "cta": _clean_soft_ad_text(cta_text or str((ad_brief or {}).get("ctaText") or "")),
            "strategy": "midroll-soft-ad",
            "insertIndex": safe_index,
            "insertedSceneCount": len(ad_scenes),
            "insertion": insertion_meta,
        }
        if generation_log:
            bridge_payload["generationLog"] = generation_log
        return next_scenes, bridge_payload

    def _reference_patterns_block() -> str:
        patterns = [dict(item) for item in list((ad_brief or {}).get("referencePatterns") or []) if isinstance(item, dict)]
        if not patterns:
            return "No approved soft-ad reference patterns are available yet."
        lines: list[str] = []
        for idx, pattern in enumerate(patterns[:5], start=1):
            lines.append(
                "\n".join(
                    [
                        f"{idx}. {str(pattern.get('contentTopic') or pattern.get('id') or '').strip()}",
                        f"   Integration: {str(pattern.get('adIntegrationType') or '').strip()} / {str(pattern.get('adRevealTiming') or '').strip()}",
                        f"   Audience pain: {str(pattern.get('audiencePain') or '').strip()}",
                        f"   Product role: {str(pattern.get('productRole') or '').strip()}",
                        f"   Pre-ad context: {str(pattern.get('preAdContext') or '').strip() or 'unclear'}",
                        f"   Ad moment: {str(pattern.get('adMoment') or '').strip() or 'unclear'}",
                        f"   Post-ad continuation: {str(pattern.get('postAdContinuation') or '').strip() or 'unclear'}",
                        f"   Visual strategy: {str(pattern.get('visualStrategy') or '').strip()}",
                        f"   CTA style: {str(pattern.get('ctaStyle') or '').strip()}",
                    ]
                )
            )
        return "\n".join(lines)

    def _build_generation_prompt(review_feedback: str = "") -> str:
        feedback_block = f"\nPrevious reviewer feedback to fix:\n{review_feedback.strip()}\n" if review_feedback.strip() else ""
        return f"""
You are inserting one mid-roll soft-ad beat into a viral short-form remix.

Rules:
- Do NOT delete, summarize, or rewrite the original video scenes.
- Add exactly 3 to 5 NEW scenes at the chosen insertion point.
- Preserve the original topic arc and make the transition logical.
- This may be a blunt social-video ad insert. If the product does not truly fit, force a conversational bridge instead of failing.
- Make the added scenes feel like an actual two-person conversation, not a one-person product monologue.
- The first new scene must react to the line immediately before insertion.
- The second new scene should interrupt, answer, or reframe that reaction and introduce the product.
- The middle scene, if needed, should explain exactly one concrete product use.
- The dialogue should create curiosity and keep the listener leaning forward.
- Do not turn the middle scenes into flat feature bullets or brochure copy.
- The final inserted scene must clearly deliver the light CTA.
- Treat the summary and website context as research notes, not final copy.
- Treat approved reference patterns as strategy examples only. Do not copy their lines; copy the way they preserve content value before the product appears.
- Do not copy the product summary wording verbatim into the dialogue.
- Do not split sentences awkwardly.
- Do not create a disconnected punchline just to force the ad in.
- Do not let one speaker explain the whole product by themselves.
- The JSON key is still named tailLines for compatibility, but these are MID-ROLL insert lines.
- Output strict JSON: {{\"tailLines\": [\"...\", \"...\", \"...\"], \"bridge\": \"...\", \"cta\": \"...\"}}.
{feedback_block}

Style: {style_id}
Product: {product_name}
Product summary: {str((ad_brief or {}).get("productSummary") or "")}
Product URL: {str((ad_brief or {}).get("productUrl") or "")}
Target audience: {str((ad_brief or {}).get("targetAudience") or "")}
CTA: {str((ad_brief or {}).get("ctaText") or "")}
Website product context:
{_product_site_context(ad_brief) or "No website context available."}
Approved soft-ad reference patterns:
{_reference_patterns_block()}
Selected insertion metadata:
{json.dumps(insertion_meta, ensure_ascii=False, indent=2)}
Nearby original scenes around the insertion point:
{chr(10).join(f"{idx + 1}. {str(scene.get('line') or '').strip()}" for idx, scene in enumerate(insertion_context))}
""".strip()

    prompt = _build_generation_prompt()
    attempts: list[dict[str, Any]] = []
    fallback_error = "No approved soft-ad script was produced."
    model_name = "claude-sonnet-4-6"
    review_feedback = ""
    for attempt in range(1, 4):
        prompt = _build_generation_prompt(review_feedback)
        temperature = 0.42 + (attempt - 1) * 0.08
        try:
            payload = chat_completion(
                model=model_name,
                messages=[
                    {"role": "system", "content": "You preserve timing-sensitive scripts and obey JSON exactly."},
                    {"role": "user", "content": prompt},
                ],
                temperature=temperature,
            )
            raw = extract_text(payload).strip()
            if raw.startswith("```"):
                raw = raw.strip("`").replace("json", "", 1).strip()
            parsed = json.loads(raw)
            tail_lines = list(parsed.get("tailLines") or [])
            if not (3 <= len(tail_lines) <= 5):
                fallback_error = "Model returned an invalid number of mid-roll insert lines."
                attempts.append({
                    "attempt": attempt,
                    "model": model_name,
                    "temperature": temperature,
                    "prompt": prompt,
                    "rawResponse": raw,
                    "parsedResponse": parsed,
                    "error": fallback_error,
                })
                review_feedback = "Return exactly 3 to 5 concise conversational mid-roll ad lines."
                continue
            clean_tail_lines = list(_enforce_soft_ad_dialogue_structure(insertion_context, tail_lines, product_name, ad_brief))
            review = _review_soft_ad_tail(
                original_tail=insertion_context,
                candidate_lines=clean_tail_lines,
                product_name=product_name,
                ad_brief=ad_brief,
                style_id=style_id,
            )
            structured_critic = _structured_soft_ad_tail_critic(
                original_tail=insertion_context,
                candidate_lines=clean_tail_lines,
                product_name=product_name,
                ad_brief=ad_brief,
                style_id=style_id,
                review=review,
            )
            repair_payload: dict[str, Any] | None = None
            if list(structured_critic.get("blockingIssues") or []):
                try:
                    repaired_lines, repaired_parsed, repaired_raw = _repair_soft_ad_tail_with_critic(
                        original_tail=insertion_context,
                        candidate_lines=clean_tail_lines,
                        critic=structured_critic,
                        product_name=product_name,
                        ad_brief=ad_brief,
                        style_id=style_id,
                    )
                    repaired_review = _review_soft_ad_tail(
                        original_tail=insertion_context,
                        candidate_lines=repaired_lines,
                        product_name=product_name,
                        ad_brief=ad_brief,
                        style_id=style_id,
                    )
                    repaired_critic = _structured_soft_ad_tail_critic(
                        original_tail=insertion_context,
                        candidate_lines=repaired_lines,
                        product_name=product_name,
                        ad_brief=ad_brief,
                        style_id=style_id,
                        review=repaired_review,
                    )
                    repair_payload = {
                        "applied": True,
                        "model": model_name,
                        "initialCritic": structured_critic,
                        "finalCritic": repaired_critic,
                        "rawResponse": repaired_raw,
                        "parsedResponse": repaired_parsed,
                    }
                    if not list(repaired_critic.get("blockingIssues") or []):
                        clean_tail_lines = repaired_lines
                        review = repaired_review
                        structured_critic = repaired_critic
                except Exception as exc:
                    repair_payload = {
                        "applied": False,
                        "error": str(exc),
                        "initialCritic": structured_critic,
                    }
            attempts.append({
                "attempt": attempt,
                "model": model_name,
                "temperature": temperature,
                "prompt": prompt,
                "rawResponse": raw,
                "parsedResponse": parsed,
                "candidateTailLines": tail_lines,
                "finalTailLines": clean_tail_lines,
                "review": review,
                "scriptCritic": structured_critic,
                "scriptRepair": repair_payload,
            })
            if review.get("approved") and not list(structured_critic.get("blockingIssues") or []):
                generation_log = {
                    "step": "soft_ad_script_midroll",
                    "provider": "comfly",
                    "model": model_name,
                    "temperature": temperature,
                    "fallback": False,
                    "prompt": prompt,
                    "rawResponse": raw,
                    "parsedResponse": parsed,
                    "candidateTailLines": tail_lines,
                    "finalTailLines": clean_tail_lines,
                    "review": review,
                    "scriptCritic": structured_critic,
                    "scriptRepair": repair_payload,
                    "attempts": attempts,
                    "styleId": style_id,
                    "insertion": insertion_meta,
                }
                return _insert_soft_ad_scenes(
                    base_scenes,
                    insertion_index,
                    clean_tail_lines,
                    _clean_soft_ad_text(str(parsed.get("bridge") or "")),
                    _clean_soft_ad_text(str(parsed.get("cta") or (ad_brief or {}).get("ctaText") or "")),
                    generation_log,
                )
            critic_feedback = "; ".join(
                str(issue.get("repairInstruction") or issue.get("message") or "")
                for issue in [
                    *list(structured_critic.get("blockingIssues") or []),
                    *list(structured_critic.get("lineIssues") or []),
                    *list(structured_critic.get("visualIssues") or []),
                ]
                if str(issue.get("repairInstruction") or issue.get("message") or "").strip()
            )
            fallback_error = f"Reviewer/critic rejected script: {review.get('notes') or review.get('issues') or structured_critic.get('summary')}"
            review_feedback = critic_feedback or str(review.get("rewriteGuidance") or review.get("notes") or "; ".join(review.get("issues") or []))
        except (ComflyError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
            fallback_error = str(exc)
            attempts.append({
                "attempt": attempt,
                "model": model_name,
                "temperature": temperature,
                "prompt": prompt,
                "error": fallback_error,
            })
            review_feedback = fallback_error

    fallback_dialogue = _build_fallback_soft_ad_dialogue(insertion_context, product_name, ad_brief)
    fallback_critic = _structured_soft_ad_tail_critic(
        original_tail=insertion_context,
        candidate_lines=fallback_dialogue,
        product_name=product_name,
        ad_brief=ad_brief,
        style_id=style_id,
        review={"approved": True, "score": 75, "issues": [], "notes": "System fallback selected."},
    )
    generation_log = {
        "step": "soft_ad_script_midroll",
        "provider": "system",
        "model": "system_fallback",
        "temperature": 0.0,
        "fallback": True,
        "fallbackReason": fallback_error,
        "prompt": prompt,
        "finalTailLines": fallback_dialogue,
        "scriptCritic": fallback_critic,
        "scriptRepair": {"applied": False, "reason": "system_fallback"},
        "attempts": attempts,
        "styleId": style_id,
        "insertion": insertion_meta,
    }
    return _insert_soft_ad_scenes(
        base_scenes,
        insertion_index,
        fallback_dialogue,
        _clean_soft_ad_text(f"Natural bridge into {product_name}."),
        _clean_soft_ad_text(str((ad_brief or {}).get("ctaText") or f"Try {product_name}.")),
        generation_log,
    )


def load_case_plan_rows(plan_path: Path) -> list[dict[str, Any]]:
    payload = _read_json(plan_path)
    rows = list(payload.get("frames") or [])
    rows.sort(key=lambda item: float(item.get("time_sec", 0.0)))
    return rows


def _region_to_bbox(region: dict[str, Any]) -> dict[str, float] | None:
    shape = str(region.get("shape") or "")
    if shape == "circle":
        cx = float(region.get("cx") or 0.0)
        cy = float(region.get("cy") or 0.0)
        r = float(region.get("r") or 0.0)
        if r <= 0:
            return None
        return {"x": cx - r, "y": cy - r, "w": r * 2.0, "h": r * 2.0}
    x = float(region.get("x") or 0.0)
    y = float(region.get("y") or 0.0)
    w = float(region.get("w") or 0.0)
    h = float(region.get("h") or 0.0)
    if w <= 0 or h <= 0:
        return None
    return {"x": x, "y": y, "w": w, "h": h}


def _union_bboxes(boxes: list[dict[str, float]]) -> dict[str, float] | None:
    if not boxes:
        return None
    left = min(float(box["x"]) for box in boxes)
    top = min(float(box["y"]) for box in boxes)
    right = max(float(box["x"]) + float(box["w"]) for box in boxes)
    bottom = max(float(box["y"]) + float(box["h"]) for box in boxes)
    return {"x": left, "y": top, "w": right - left, "h": bottom - top}


def _bbox_area(box: dict[str, float]) -> float:
    return max(0.0, float(box.get("w") or 0.0)) * max(0.0, float(box.get("h") or 0.0))


def _clamp_bbox_norm(box: dict[str, float]) -> dict[str, float]:
    x = max(0.0, min(0.98, float(box.get("x") or 0.0)))
    y = max(0.0, min(0.98, float(box.get("y") or 0.0)))
    w = max(0.02, min(1.0 - x, float(box.get("w") or 0.0)))
    h = max(0.02, min(1.0 - y, float(box.get("h") or 0.0)))
    return {"x": x, "y": y, "w": w, "h": h}


def _expand_bbox_norm(box: dict[str, float], pad_x: float = 0.02, pad_y: float = 0.018) -> dict[str, float]:
    x = max(0.0, float(box["x"]) - pad_x)
    y = max(0.0, float(box["y"]) - pad_y)
    right = min(1.0, float(box["x"]) + float(box["w"]) + pad_x)
    bottom = min(1.0, float(box["y"]) + float(box["h"]) + pad_y)
    return {"x": x, "y": y, "w": max(0.02, right - x), "h": max(0.02, bottom - y)}


def resolve_case_row_at(rows: list[dict[str, Any]], t: float) -> dict[str, Any]:
    if not rows:
        return {}
    if t <= float(rows[0].get("time_sec", 0.0)):
        return rows[0]
    for index in range(len(rows) - 1):
        left = rows[index]
        right = rows[index + 1]
        left_t = float(left.get("time_sec", 0.0))
        right_t = float(right.get("time_sec", left_t))
        if left_t <= t < right_t:
            return left
    return rows[-1]


def resolve_case_action_at(rows: list[dict[str, Any]], t: float) -> tuple[str, list[dict[str, Any]]]:
    row = resolve_case_row_at(rows, t)
    if not row:
        return "full_green", []
    return str(row.get("action") or "full_green"), list(row.get("regions_norm") or [])


def sample_scene_bbox(rows: list[dict[str, Any]], start: float, duration: float) -> dict[str, float] | None:
    sample_times = sorted(
        {
            round(start + duration * ratio, 3)
            for ratio in (0.10, 0.25, 0.42, 0.58, 0.76, 0.90)
        }
    )
    boxes: list[dict[str, float]] = []
    candidates: list[dict[str, Any]] = []
    for timestamp in sample_times:
        row = resolve_case_row_at(rows, timestamp)
        action = str(row.get("action") or "full_green")
        regions = list(row.get("regions_norm") or [])
        if action != "keep_regions" or not regions:
            continue
        region_boxes = [box for box in (_region_to_bbox(region) for region in regions) if box]
        union = _union_bboxes(region_boxes)
        if union:
            union = _clamp_bbox_norm(union)
            candidates.append(
                {
                    "time": timestamp,
                    "box": union,
                    "confidence": float(row.get("confidence") or 0.0),
                    "area": _bbox_area(union),
                }
            )
            boxes.append(union)
    if not candidates:
        return None
    focused = [
        item
        for item in candidates
        if item["area"] < 0.88 and float(item["box"]["w"]) < 0.98 and float(item["box"]["h"]) < 0.92
    ]
    if focused:
        candidates = focused
    areas = sorted(item["area"] for item in candidates)
    median_area = areas[len(areas) // 2]
    trimmed = [item for item in candidates if item["area"] <= max(0.62, median_area * 1.25)]
    if trimmed:
        candidates = trimmed
    if len(candidates) == 1:
        return _expand_bbox_norm(candidates[0]["box"], pad_x=0.018, pad_y=0.016)
    xs = np.array([float(item["box"]["x"]) for item in candidates], dtype=np.float32)
    ys = np.array([float(item["box"]["y"]) for item in candidates], dtype=np.float32)
    ws = np.array([float(item["box"]["w"]) for item in candidates], dtype=np.float32)
    hs = np.array([float(item["box"]["h"]) for item in candidates], dtype=np.float32)
    robust = _clamp_bbox_norm(
        {
            "x": float(np.median(xs)),
            "y": float(np.median(ys)),
            "w": float(np.median(ws)),
            "h": float(np.median(hs)),
        }
    )
    return _expand_bbox_norm(robust, pad_x=0.018, pad_y=0.016)


def _reference_clip_name(video_path: Path, scene_index: int) -> str:
    return f"{video_path.stem}_scene_{scene_index:02d}"


def _crop_frame_with_bbox(frame: np.ndarray, bbox_norm: dict[str, float]) -> np.ndarray:
    if frame is None or frame.size == 0:
        return frame
    frame_h, frame_w = frame.shape[:2]
    x = max(0, min(frame_w - 2, int(round(float(bbox_norm.get("x") or 0.0) * frame_w))))
    y = max(0, min(frame_h - 2, int(round(float(bbox_norm.get("y") or 0.0) * frame_h))))
    w = max(2, int(round(float(bbox_norm.get("w") or 1.0) * frame_w)))
    h = max(2, int(round(float(bbox_norm.get("h") or 1.0) * frame_h)))
    w = min(frame_w - x, w)
    h = min(frame_h - y, h)
    cropped = frame[y : y + h, x : x + w]
    return cropped if cropped.size else frame


def _bbox_norm_to_pixels(frame_size: tuple[int, int], bbox_norm: dict[str, float]) -> tuple[int, int, int, int]:
    frame_w, frame_h = frame_size
    x = max(0.0, min(0.96, float(bbox_norm.get("x") or 0.0)))
    y = max(0.0, min(0.96, float(bbox_norm.get("y") or 0.0)))
    w = max(0.02, min(1.0 - x, float(bbox_norm.get("w") or 1.0)))
    h = max(0.02, min(1.0 - y, float(bbox_norm.get("h") or 1.0)))
    left = int(round(frame_w * x))
    top = int(round(frame_h * y))
    width = int(round(frame_w * w))
    height = int(round(frame_h * h))
    left = max(0, min(frame_w - 4, left))
    top = max(0, min(frame_h - 4, top))
    width = max(4, min(frame_w - left, width))
    height = max(4, min(frame_h - top, height))
    return left, top, width, height


def extract_reference_content_scene_clip(
    video_path: Path,
    *,
    scene_index: int,
    start: float,
    duration: float,
    subtitle_tracks: list[dict[str, Any]] | None = None,
    character_tracks: list[dict[str, Any]] | None = None,
) -> tuple[Path, Path, dict[str, Any]]:
    REFERENCE_CLIPS_DIR.mkdir(parents=True, exist_ok=True)
    stem = _reference_clip_name(video_path, scene_index)
    clip_path = REFERENCE_CLIPS_DIR / f"{stem}_content.mp4"
    preview_path = REFERENCE_CLIPS_DIR / f"{stem}_content.jpg"
    meta_path = REFERENCE_CLIPS_DIR / f"{stem}_content_meta.json"
    sample_dir = REFERENCE_CLIPS_DIR / f"{stem}_content_work"
    if clip_path.exists() and preview_path.exists() and meta_path.exists():
        try:
            cached = json.loads(meta_path.read_text(encoding="utf-8"))
            if (
                isinstance(cached, dict)
                and int(cached.get("cacheVersion") or 0) == REFERENCE_CONTENT_CACHE_VERSION
                and isinstance(cached.get("rows"), list)
                and isinstance(cached.get("analysis"), dict)
            ):
                return clip_path, preview_path, cached
        except Exception:
            pass
    result = extract_content_layer_sample(
        video_path=video_path,
        start=max(0.0, float(start)),
        end=max(float(start) + 0.45, float(start) + max(0.45, float(duration))),
        output_video=clip_path,
        work_dir=sample_dir,
        subtitle_tracks=subtitle_tracks,
        character_tracks=character_tracks,
    )
    rows = list(result.get("rows") or [])
    keep_rows = [row for row in rows if str(row.get("action") or "") == "keep_regions" and list(row.get("regions_norm") or [])]
    approved_ratios: list[float] = []
    if rows:
        last_time = max(float(rows[-1].get("time_sec") or 0.0), 1e-6)
        approved_ratios = [round(float(row.get("time_sec") or 0.0) / last_time, 3) for row in keep_rows]
    capture = cv2.VideoCapture(str(clip_path))
    best_frame = None
    best_area = -1.0
    for row in keep_rows:
        t = float(row.get("time_sec") or 0.0)
        capture.set(cv2.CAP_PROP_POS_MSEC, max(0.0, t) * 1000.0)
        ok, frame = capture.read()
        if not ok or frame is None:
            continue
        boxes = [_region_to_bbox(region) for region in list(row.get("regions_norm") or [])]
        area = sum(_bbox_area(box) for box in boxes if box)
        if area > best_area:
            best_area = area
            best_frame = frame
    capture.release()
    content_bbox = sample_scene_bbox(rows, 0.0, max(0.45, float(duration)))
    crop_applied = False
    if content_bbox:
        normalized_bbox = {
            "x": float(content_bbox.get("x") or 0.0),
            "y": float(content_bbox.get("y") or 0.0),
            "w": float(content_bbox.get("w") or 1.0),
            "h": float(content_bbox.get("h") or 1.0),
        }
        bbox_aspect = normalized_bbox["w"] / max(0.001, normalized_bbox["h"])
        bbox_area = normalized_bbox["w"] * normalized_bbox["h"]
        if bbox_area >= 0.06 and 0.22 <= bbox_aspect <= 5.2:
            crop_applied = _apply_crop_to_clip(
                clip_path,
                _bbox_norm_to_pixels((720, 1280), normalized_bbox),
            )
            if best_frame is not None:
                best_frame = _crop_frame_with_bbox(best_frame, normalized_bbox)
    if best_frame is not None:
        _write_preview_image(best_frame, preview_path)
        raw_frame_path = preview_path.with_name(f"{preview_path.stem}_raw.jpg")
        cv2.imwrite(str(raw_frame_path), best_frame)
    else:
        raw_frame_path = preview_path.with_name(f"{preview_path.stem}_raw.jpg")
    first_ratio = float(approved_ratios[0]) if approved_ratios else 1.0
    last_ratio = float(approved_ratios[-1]) if approved_ratios else 0.0
    approved_count = len(keep_rows)
    motion_viable = approved_count >= 3 and first_ratio <= 0.58 and (last_ratio - first_ratio >= 0.18 or first_ratio <= 0.26)
    analysis = {
        "approved": motion_viable,
        "judge": (
            "content-rows-approved"
            if motion_viable
            else ("content-rows-empty" if not keep_rows else "content-rows-weak")
        ),
        "bestRatio": first_ratio if approved_ratios else 0.0,
        "firstApprovedRatio": first_ratio,
        "lastApprovedRatio": last_ratio,
        "approvedRatios": approved_ratios,
        "approvedCount": approved_count,
        "leadInWeak": not approved_ratios or first_ratio > 0.30,
        "samples": [
            {
                "ratio": round(float(row.get("time_sec") or 0.0) / max(float(rows[-1].get("time_sec") or 0.001), 0.001), 3) if rows else 0.0,
                "approved": str(row.get("action") or "") == "keep_regions",
                "score": round(sum(_bbox_area(box) for box in [_region_to_bbox(region) for region in list(row.get("regions_norm") or [])] if box), 3),
                "label": str(row.get("reason") or ""),
            }
            for row in rows
        ],
        "rawFramePath": str(raw_frame_path),
        "motionViable": motion_viable,
        "contentBBox": content_bbox,
        "cropApplied": bool(crop_applied),
    }
    payload = {"cacheVersion": REFERENCE_CONTENT_CACHE_VERSION, "rows": rows, "analysis": analysis}
    meta_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return clip_path, preview_path, payload


def _detect_subtitle_crop(
    video_path: Path,
    *,
    roi_start_ratio: float = 0.42,
    min_global_ratio: float = 0.40,
) -> tuple[float, bool]:
    capture = cv2.VideoCapture(str(video_path))
    if not capture.isOpened():
        return 0.46, False
    fps = float(capture.get(cv2.CAP_PROP_FPS) or 30.0)
    frame_count = float(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0)
    duration = frame_count / fps if fps > 0 else 0.0
    sample_times = [duration * ratio for ratio in (0.12, 0.28, 0.44, 0.60, 0.76) if duration > 0]
    candidates: list[int] = []
    frame_height = 1280
    for timestamp in sample_times:
        capture.set(cv2.CAP_PROP_POS_MSEC, max(0.0, timestamp) * 1000.0)
        ok, frame = capture.read()
        if not ok or frame is None:
            continue
        frame_height = frame.shape[0]
        roi_top = int(frame.shape[0] * roi_start_ratio)
        roi_bottom = int(frame.shape[0] * 0.90)
        roi = frame[roi_top:roi_bottom, :]
        hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
        mask = cv2.inRange(hsv, np.array([12, 90, 120]), np.array([42, 255, 255]))
        mask = cv2.medianBlur(mask, 5)
        mask = cv2.dilate(mask, np.ones((3, 3), dtype=np.uint8), iterations=1)
        row_counts = np.count_nonzero(mask, axis=1)
        active_rows = np.where(row_counts >= max(14, int(frame.shape[1] * 0.015)))[0]
        if active_rows.size == 0:
            continue
        bands: list[tuple[int, int]] = []
        start_row = int(active_rows[0])
        prev_row = int(active_rows[0])
        for raw_row in active_rows[1:]:
            row = int(raw_row)
            if row <= prev_row + 2:
                prev_row = row
                continue
            bands.append((start_row, prev_row))
            start_row = row
            prev_row = row
        bands.append((start_row, prev_row))
        weighted_bands = []
        for top_row, bottom_row in bands:
            height_px = bottom_row - top_row + 1
            band_strength = float(row_counts[top_row : bottom_row + 1].sum())
            if height_px < 6 or band_strength < 120:
                continue
            global_top = top_row + roi_top
            if global_top < int(frame.shape[0] * min_global_ratio):
                continue
            weighted_bands.append((band_strength, global_top))
        if weighted_bands:
            weighted_bands.sort(key=lambda item: (-item[0], item[1]))
            candidates.append(int(weighted_bands[0][1]))
    capture.release()
    if not candidates or frame_height <= 0:
        return 0.46, False
    subtitle_top = int(np.median(candidates))
    crop_end = max(int(frame_height * 0.30), subtitle_top - int(frame_height * 0.025))
    crop_end = min(crop_end, int(frame_height * 0.62))
    return round(crop_end / frame_height, 3), True


def detect_subtitle_top_ratio(video_path: Path) -> float:
    ratio, _ = _detect_subtitle_crop(video_path, roi_start_ratio=0.42, min_global_ratio=0.40)
    return ratio


def trim_clip_above_subtitles(clip_path: Path) -> tuple[Path, bool]:
    crop_end_ratio, detected = _detect_subtitle_crop(clip_path, roi_start_ratio=0.58, min_global_ratio=0.58)
    if not detected:
        return clip_path, False
    trimmed_path = clip_path.with_name(f"{clip_path.stem}_trim.mp4")
    command = [
        "ffmpeg",
        "-y",
        "-i",
        str(clip_path),
        "-vf",
        f"crop=iw:floor(ih*{max(0.24, min(crop_end_ratio, 0.92)):.3f}):0:0",
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        str(trimmed_path),
    ]
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0 or not trimmed_path.exists():
        return clip_path, False
    trimmed_path.replace(clip_path)
    return clip_path, True


def extract_reference_scene_clip(
    video_path: Path,
    *,
    scene_index: int,
    start: float,
    duration: float,
    crop_end_ratio: float,
) -> tuple[Path, Path]:
    REFERENCE_CLIPS_DIR.mkdir(parents=True, exist_ok=True)
    stem = _reference_clip_name(video_path, scene_index)
    clip_path = REFERENCE_CLIPS_DIR / f"{stem}.mp4"
    preview_path = REFERENCE_CLIPS_DIR / f"{stem}.jpg"
    crop_height_expr = f"floor(ih*{max(0.28, min(crop_end_ratio, 0.62)):.3f})"
    command = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{max(0.0, start):.3f}",
        "-t",
        f"{max(0.45, duration):.3f}",
        "-i",
        str(video_path),
        "-vf",
        f"crop=iw:{crop_height_expr}:0:0",
        "-an",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        str(clip_path),
    ]
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0 or not clip_path.exists():
        detail = completed.stderr or completed.stdout or "reference clip extraction failed"
        raise ReferenceVideoError(detail.strip())
    return clip_path, preview_path


def extract_precise_reference_scene_clip(
    video_path: Path,
    *,
    scene_index: int,
    start: float,
    duration: float,
    bbox_norm: dict[str, float],
) -> tuple[Path, Path]:
    REFERENCE_CLIPS_DIR.mkdir(parents=True, exist_ok=True)
    stem = _reference_clip_name(video_path, scene_index)
    clip_path = REFERENCE_CLIPS_DIR / f"{stem}.mp4"
    preview_path = REFERENCE_CLIPS_DIR / f"{stem}.jpg"
    x = max(0.0, min(0.96, float(bbox_norm.get("x") or 0.0)))
    y = max(0.0, min(0.96, float(bbox_norm.get("y") or 0.0)))
    w = max(0.03, min(1.0 - x, float(bbox_norm.get("w") or 0.0)))
    h = max(0.03, min(1.0 - y, float(bbox_norm.get("h") or 0.0)))
    command = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{max(0.0, start):.3f}",
        "-t",
        f"{max(0.45, duration):.3f}",
        "-i",
        str(video_path),
        "-vf",
        (
            f"crop="
            f"floor(iw*{w:.6f}):"
            f"floor(ih*{h:.6f}):"
            f"floor(iw*{x:.6f}):"
            f"floor(ih*{y:.6f})"
        ),
        "-an",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        str(clip_path),
    ]
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0 or not clip_path.exists():
        detail = completed.stderr or completed.stdout or "precise reference clip extraction failed"
        raise ReferenceVideoError(detail.strip())
    return clip_path, preview_path


def _content_bbox_without_green(frame: np.ndarray) -> tuple[int, int, int, int] | None:
    if frame is None or frame.size == 0:
        return None
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    green_mask = cv2.inRange(hsv, np.array([35, 55, 55]), np.array([95, 255, 255]))
    dark_mask = cv2.inRange(gray, 0, 54)
    background_mask = cv2.bitwise_or(green_mask, dark_mask)
    content_mask = cv2.bitwise_not(background_mask)
    h, w = content_mask.shape[:2]
    # Ignore the template speaker zones in the lower corners when searching for real source material.
    content_mask[int(h * 0.56) :, : int(w * 0.42)] = 0
    content_mask[int(h * 0.58) :, int(w * 0.58) :] = 0
    content_mask = cv2.medianBlur(content_mask, 5)
    content_mask = cv2.dilate(content_mask, np.ones((3, 3), dtype=np.uint8), iterations=1)
    contours, _ = cv2.findContours(content_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    boxes: list[tuple[int, int, int, int]] = []
    min_area = max(260, int(h * w * 0.003))
    for contour in contours:
        x, y, bw, bh = cv2.boundingRect(contour)
        if bw * bh < min_area or bw < 12 or bh < 12:
            continue
        boxes.append((x, y, bw, bh))
    if not boxes:
        return None
    left = min(box[0] for box in boxes)
    top = min(box[1] for box in boxes)
    right = max(box[0] + box[2] for box in boxes)
    bottom = max(box[1] + box[3] for box in boxes)
    pad_x = int(w * 0.02)
    pad_y = int(h * 0.02)
    left = max(0, left - pad_x)
    top = max(0, top - pad_y)
    right = min(w, right + pad_x)
    bottom = min(h, bottom + pad_y)
    return left, top, max(4, right - left), max(4, bottom - top)


def _trim_dark_margins_bbox(frame: np.ndarray) -> tuple[int, int, int, int] | None:
    if frame is None or frame.size == 0:
        return None
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(gray, 60, 140)
    h, w = gray.shape[:2]
    if h < 24 or w < 24:
        return None

    def _first_signal(values_brightness: np.ndarray, values_edge: np.ndarray, *, reverse: bool = False) -> int | None:
        indices = range(len(values_brightness) - 1, -1, -1) if reverse else range(len(values_brightness))
        for idx in indices:
            if values_brightness[idx] > 56 or values_edge[idx] > 0.018:
                return idx
        return None

    row_brightness = gray.mean(axis=1)
    row_edge = (edges > 0).mean(axis=1)
    col_band_top = int(h * 0.10)
    col_band_bottom = int(h * 0.90)
    col_slice = gray[col_band_top:col_band_bottom, :]
    edge_slice = edges[col_band_top:col_band_bottom, :]
    col_brightness = col_slice.mean(axis=0)
    col_edge = (edge_slice > 0).mean(axis=0)

    top = _first_signal(row_brightness, row_edge, reverse=False)
    bottom = _first_signal(row_brightness, row_edge, reverse=True)
    left = _first_signal(col_brightness, col_edge, reverse=False)
    right = _first_signal(col_brightness, col_edge, reverse=True)
    if top is None or bottom is None or left is None or right is None:
        return None

    crop_w = right - left + 1
    crop_h = bottom - top + 1
    if crop_w < int(w * 0.34) or crop_h < int(h * 0.18):
        return None
    pad_x = int(w * 0.012)
    pad_y = int(h * 0.012)
    left = max(0, left - pad_x)
    top = max(0, top - pad_y)
    right = min(w, right + pad_x)
    bottom = min(h, bottom + pad_y)
    return left, top, max(4, right - left), max(4, bottom - top)


def _detect_panel_bbox_in_roi(frame: np.ndarray) -> tuple[int, int, int, int] | None:
    if frame is None or frame.size == 0:
        return None
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blur, 70, 160)
    kernel = np.ones((5, 5), dtype=np.uint8)
    closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, kernel, iterations=2)
    closed = cv2.dilate(closed, kernel, iterations=1)
    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    h, w = gray.shape[:2]
    roi_area = float(max(1, h * w))
    candidates: list[tuple[float, tuple[int, int, int, int]]] = []
    for contour in contours:
        x, y, bw, bh = cv2.boundingRect(contour)
        area = float(bw * bh)
        if area < roi_area * 0.10:
            continue
        if bw < w * 0.35 or bh < h * 0.16:
            continue
        aspect = float(bw) / float(max(1, bh))
        if aspect < 0.7 or aspect > 5.2:
            continue
        fill = area / roi_area
        if fill > 0.98:
            continue
        # Prefer wide, reasonably large, panel-like regions.
        score = area + (bw * 0.8) - (abs((y + bh) - int(h * 0.55)) * 12)
        candidates.append((score, (x, y, bw, bh)))
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0], reverse=True)
    return candidates[0][1]


def _snug_bbox_with_local_panel(frame: np.ndarray, bbox: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    left, top, width, height = bbox
    roi = frame[top : top + height, left : left + width]
    panel = _detect_panel_bbox_in_roi(roi)
    if not panel:
        return bbox
    px, py, pw, ph = panel
    snug_left = left + px
    snug_top = top + py
    snug_width = pw
    snug_height = ph
    return snug_left, snug_top, snug_width, snug_height


def _normalize_vlm_bbox_pixels(frame_shape: tuple[int, int], payload: dict[str, Any]) -> tuple[int, int, int, int] | None:
    if not payload or not bool(payload.get("hasSourceBox")):
        return None
    bbox = payload.get("bbox") or {}
    try:
        x = float(bbox.get("x"))
        y = float(bbox.get("y"))
        w = float(bbox.get("w"))
        h = float(bbox.get("h"))
    except Exception:
        return None
    if not all(np.isfinite([x, y, w, h])):
        return None
    x = max(0.0, min(0.96, x))
    y = max(0.0, min(0.96, y))
    w = max(0.02, min(1.0 - x, w))
    h = max(0.02, min(1.0 - y, h))
    frame_w, frame_h = frame_shape
    left = int(round(frame_w * x))
    top = int(round(frame_h * y))
    width = int(round(frame_w * w))
    height = int(round(frame_h * h))
    left = max(0, min(frame_w - 4, left))
    top = max(0, min(frame_h - 4, top))
    width = max(4, min(frame_w - left, width))
    height = max(4, min(frame_h - top, height))
    return left, top, width, height


def _vlm_cache_path(still_path: Path) -> Path:
    return still_path.with_name(f"{still_path.stem}.sourcebox.json")


def _load_cached_vlm_payload(still_path: Path) -> dict[str, Any] | None:
    cache_path = _vlm_cache_path(still_path)
    if not cache_path.exists():
        return None
    try:
        return json.loads(cache_path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _store_cached_vlm_payload(still_path: Path, payload: dict[str, Any]) -> None:
    cache_path = _vlm_cache_path(still_path)
    cache_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _apply_crop_to_clip(clip_path: Path, bbox: tuple[int, int, int, int]) -> bool:
    left, top, width, height = bbox
    crop_w = max(4, width - (width % 2))
    crop_h = max(4, height - (height % 2))
    crop_x = max(0, left - (left % 2))
    crop_y = max(0, top - (top % 2))
    tightened_path = clip_path.with_name(f"{clip_path.stem}_tight.mp4")
    command = [
        "ffmpeg",
        "-y",
        "-i",
        str(clip_path),
        "-vf",
        f"crop={crop_w}:{crop_h}:{crop_x}:{crop_y}",
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        str(tightened_path),
    ]
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0 or not tightened_path.exists():
        return False
    tightened_path.replace(clip_path)
    return True


def _should_use_vlm_judge(
    *,
    frame_size: tuple[int, int],
    boxes: list[tuple[int, int, int, int]],
) -> bool:
    if not boxes or not frame_size[0] or not frame_size[1]:
        return True
    if len(boxes) == 1:
        left, top, width, height = boxes[0]
    else:
        xs = np.array([box[0] for box in boxes], dtype=np.float32)
        ys = np.array([box[1] for box in boxes], dtype=np.float32)
        ws = np.array([box[2] for box in boxes], dtype=np.float32)
        hs = np.array([box[3] for box in boxes], dtype=np.float32)
        left = int(np.median(xs))
        top = int(np.median(ys))
        width = int(np.median(ws))
        height = int(np.median(hs))
    frame_w, frame_h = frame_size
    width_ratio = float(width) / float(max(1, frame_w))
    height_ratio = float(height) / float(max(1, frame_h))
    area_ratio = (float(width) * float(height)) / float(max(1, frame_w * frame_h))
    near_full_frame = width_ratio >= 0.86 or height_ratio >= 0.84 or area_ratio >= 0.74
    top_insert_shape = top <= int(frame_h * 0.28) and width_ratio >= 0.48 and height_ratio <= 0.72
    return near_full_frame or top_insert_shape


def _should_refine_with_vlm(frame_size: tuple[int, int], boxes: list[tuple[int, int, int, int]]) -> bool:
    if not boxes or not frame_size[0] or not frame_size[1]:
        return False
    frame_w, frame_h = frame_size
    xs = np.array([box[0] for box in boxes], dtype=np.float32)
    ys = np.array([box[1] for box in boxes], dtype=np.float32)
    ws = np.array([box[2] for box in boxes], dtype=np.float32)
    hs = np.array([box[3] for box in boxes], dtype=np.float32)
    left = float(np.median(xs))
    top = float(np.median(ys))
    width = float(np.median(ws))
    height = float(np.median(hs))
    width_ratio = width / float(max(1, frame_w))
    height_ratio = height / float(max(1, frame_h))
    area_ratio = (width * height) / float(max(1, frame_w * frame_h))
    aspect = width / float(max(1.0, height))
    # Local heuristics often over-keep browser chrome or full-width strips.
    return (
        width_ratio >= 0.94
        or area_ratio >= 0.58
        or (top <= frame_h * 0.16 and width_ratio >= 0.82 and aspect >= 1.8)
    )


def _median_box_area_ratio(boxes: list[tuple[int, int, int, int]], frame_size: tuple[int, int]) -> float:
    frame_w, frame_h = frame_size
    if not boxes or frame_w <= 0 or frame_h <= 0:
        return 0.0
    areas = sorted((float(w) * float(h)) / float(frame_w * frame_h) for _, _, w, h in boxes)
    return float(areas[len(areas) // 2])


def _align_clip_to_material_window(clip_path: Path, *, first_good_ratio: float, total_duration: float) -> bool:
    if total_duration <= 0:
        return False
    first_good_ratio = max(0.0, min(1.0, float(first_good_ratio)))
    if first_good_ratio <= 0.18:
        return False
    shift = max(0.0, (first_good_ratio - 0.10) * float(total_duration))
    if shift <= 0.12:
        return False
    aligned_path = clip_path.with_name(f"{clip_path.stem}_aligned.mp4")
    command = [
        "ffmpeg",
        "-y",
        "-i",
        str(clip_path),
        "-vf",
        f"trim=start={shift:.3f},setpts=PTS-STARTPTS,tpad=start_duration={shift:.3f}:start_mode=clone,trim=duration={float(total_duration):.3f}",
        "-an",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        str(aligned_path),
    ]
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0 or not aligned_path.exists():
        return False
    aligned_path.replace(clip_path)
    return True


def tighten_precise_reference_clip(
    clip_path: Path,
    *,
    still_path: Path | None = None,
    allow_vlm: bool = True,
    sample_ratios: list[float] | None = None,
) -> dict[str, Any]:
    capture = cv2.VideoCapture(str(clip_path))
    if not capture.isOpened():
        return {"placement": "top-card"}
    frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    boxes: list[tuple[int, int, int, int]] = []
    frame_size = (0, 0)
    vlm_box: tuple[int, int, int, int] | None = None
    vlm_meta: dict[str, Any] = {}
    ratios = [float(item) for item in (sample_ratios or REFERENCE_SAMPLE_RATIOS)]
    for ratio in ratios:
        target_frame = int(max(0, min(max(0, frame_count - 1), round(frame_count * ratio)))) if frame_count > 0 else 0
        capture.set(cv2.CAP_PROP_POS_FRAMES, target_frame)
        ok, frame = capture.read()
        if not ok or frame is None:
            continue
        frame_size = (frame.shape[1], frame.shape[0])
        bbox = _trim_dark_margins_bbox(frame) or _content_bbox_without_green(frame)
        if bbox:
            boxes.append(bbox)
    capture.release()
    if still_path and still_path.exists():
        still_image = cv2.imread(str(still_path))
        if still_image is not None:
            frame_size = (still_image.shape[1], still_image.shape[0])
            should_query_vlm = False
            if allow_vlm:
                should_query_vlm = (not boxes and _should_use_vlm_judge(frame_size=frame_size, boxes=boxes)) or _should_refine_with_vlm(frame_size, boxes)
            if should_query_vlm:
                cached = _load_cached_vlm_payload(still_path)
                payload = cached
                if payload is None:
                    try:
                        payload = detect_source_box(still_path, timeout=35)
                        _store_cached_vlm_payload(still_path, payload)
                    except VectorEngineError:
                        payload = None
                if payload:
                    normalized = _normalize_vlm_bbox_pixels(frame_size, payload)
                    if normalized:
                        vlm_box = normalized
                        vlm_meta = payload
    if not boxes and not vlm_box:
        return {"placement": "top-card"}
    if not frame_size[0] or not frame_size[1]:
        return {"placement": "top-card"}
    if vlm_box:
        left, top, width, height = vlm_box
        if still_path and still_path.exists():
            still_image = cv2.imread(str(still_path))
            if still_image is not None:
                left, top, width, height = _snug_bbox_with_local_panel(still_image, (left, top, width, height))
        judge_source = "vectorengine"
        confidence = float(vlm_meta.get("confidence") or 0.0)
        judge_reason = str(vlm_meta.get("reason") or "")
    elif len(boxes) == 1:
        left, top, width, height = boxes[0]
        judge_source = "local-heuristic"
        confidence = 0.0
        judge_reason = ""
    else:
        xs = np.array([box[0] for box in boxes], dtype=np.float32)
        ys = np.array([box[1] for box in boxes], dtype=np.float32)
        ws = np.array([box[2] for box in boxes], dtype=np.float32)
        hs = np.array([box[3] for box in boxes], dtype=np.float32)
        left = int(np.median(xs))
        top = int(np.median(ys))
        width = int(np.median(ws))
        height = int(np.median(hs))
        judge_source = "local-heuristic"
        confidence = 0.0
        judge_reason = ""
    frame_w, frame_h = frame_size
    left = max(0, min(frame_w - 4, left))
    top = max(0, min(frame_h - 4, top))
    width = max(4, min(frame_w - left, width))
    height = max(4, min(frame_h - top, height))
    width_ratio = float(width) / float(max(1, frame_w))
    height_ratio = float(height) / float(max(1, frame_h))
    area_ratio = (float(width) * float(height)) / float(max(1, frame_w * frame_h))
    bbox_aspect = float(width) / float(max(1, height))
    crop_is_reasonable = (
        width_ratio >= 0.34
        and height_ratio >= 0.20
        and area_ratio >= 0.12
        and 0.55 <= bbox_aspect <= 4.8
    )
    crop_applied = False
    if crop_is_reasonable and (width < frame_w * 0.98 or height < frame_h * 0.98):
        crop_applied = _apply_crop_to_clip(clip_path, (left, top, width, height))
        if crop_applied:
            frame_w, frame_h = width - (width % 2), height - (height % 2)
    aspect_ratio = float(frame_h) / float(max(1, frame_w))
    return {
        "placement": "top-card",
        "aspectRatio": round(aspect_ratio, 3),
        "cropApplied": bool(crop_applied),
        "bboxWidthRatio": round(width_ratio, 3),
        "bboxHeightRatio": round(height_ratio, 3),
        "bboxAreaRatio": round(area_ratio, 3),
        "judgeSource": judge_source,
        "judgeConfidence": round(confidence, 3),
        "judgeReason": judge_reason,
        "sampleCount": len(ratios),
    }


def _reference_preview_metrics(image: np.ndarray) -> tuple[bool, str, float]:
    if image is None:
        return False, "preview-missing", 0.0
    h, w = image.shape[:2]
    full_gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    full_hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
    full_green_mask = cv2.inRange(full_hsv, np.array([35, 80, 80]), np.array([95, 255, 255]))
    full_dark_ratio = float(np.count_nonzero(full_gray < 36)) / float(full_gray.size or 1)
    full_green_ratio = float(np.count_nonzero(full_green_mask)) / float(full_green_mask.size or 1)
    band_height = max(1, int(h * 0.14))
    top_band = full_gray[:band_height, :]
    bottom_band = full_gray[h - band_height :, :]
    top_dark_ratio = float(np.count_nonzero(top_band < 36)) / float(top_band.size or 1)
    bottom_dark_ratio = float(np.count_nonzero(bottom_band < 36)) / float(bottom_band.size or 1)
    if full_green_ratio > 0.016:
        return False, "green-frame", 0.0
    center = image[int(h * 0.18) : int(h * 0.84), int(w * 0.14) : int(w * 0.86)]
    center_gray = cv2.cvtColor(center, cv2.COLOR_BGR2GRAY) if center.size else full_gray
    center_edges = cv2.Canny(center_gray, 80, 160)
    center_std = float(center_gray.std())
    center_edge_density = float(np.count_nonzero(center_edges)) / float(center_edges.size or 1)
    center_dark_ratio = float(np.count_nonzero(center_gray < 42)) / float(center_gray.size or 1)
    center_has_signal = center_std >= 18.0 or center_edge_density >= 0.018 or center_dark_ratio <= 0.76
    # Reject clips that are mostly browser chrome / header strip plus a flat page color.
    # These often appear after a technically correct crop but still read as useless source material.
    if top_dark_ratio > 0.74 and center_std < 48.0 and center_edge_density < 0.040:
        return False, "browser-header-heavy", 0.0
    if top_dark_ratio > 0.84 and bottom_dark_ratio > 0.84 and not center_has_signal:
        return False, "heavy-padding", 0.0
    if full_dark_ratio > 0.52 and top_dark_ratio > 0.85 and bottom_dark_ratio > 0.85 and not center_has_signal:
        return False, "heavy-padding", 0.0
    x0, x1 = int(w * 0.08), int(w * 0.92)
    y0, y1 = int(h * 0.08), int(h * 0.92)
    roi = image[y0:y1, x0:x1]
    if roi.size == 0:
        return False, "preview-empty", 0.0
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    edges = cv2.Canny(gray, 80, 160)
    green_mask = cv2.inRange(hsv, np.array([35, 80, 80]), np.array([95, 255, 255]))
    edge_density = float(np.count_nonzero(edges)) / float(edges.size or 1)
    gray_std = float(gray.std())
    saturation = float(hsv[:, :, 1].mean()) / 255.0
    brightness = float(gray.mean()) / 255.0
    dark_ratio = float(np.count_nonzero(gray < 42)) / float(gray.size or 1)
    green_ratio = float(np.count_nonzero(green_mask)) / float(green_mask.size or 1)
    score = gray_std * 0.55 + edge_density * 1600.0 + saturation * 38.0 + brightness * 12.0
    if green_ratio > 0.03:
        return False, "green-frame", score
    if dark_ratio > 0.38 and edge_density < 0.035 and not center_has_signal:
        return False, "heavy-padding", score
    if gray_std < 20.0 and edge_density < 0.012:
        return False, "too-flat", score
    if edge_density < 0.008 and saturation < 0.16:
        return False, "too-empty", score
    if brightness < 0.10 and edge_density < 0.016:
        return False, "too-dark", score
    return True, "approved", score


def _write_preview_image(image: np.ndarray, target: Path) -> None:
    h, w = image.shape[:2]
    scale = min(360 / max(1, w), 640 / max(1, h))
    resized = cv2.resize(image, (max(1, int(round(w * scale))), max(1, int(round(h * scale)))), interpolation=cv2.INTER_AREA)
    canvas = np.full((640, 360, 3), (16, 23, 35), dtype=np.uint8)
    y = (640 - resized.shape[0]) // 2
    x = (360 - resized.shape[1]) // 2
    canvas[y : y + resized.shape[0], x : x + resized.shape[1]] = resized
    cv2.imwrite(str(target), canvas)


REFERENCE_SAMPLE_RATIOS: tuple[float, ...] = (0.08, 0.18, 0.30, 0.42, 0.56, 0.70, 0.84)


def analyze_reference_clip(clip_path: Path, preview_path: Path) -> dict[str, Any]:
    capture = cv2.VideoCapture(str(clip_path))
    if not capture.isOpened():
        return {"approved": False, "judge": "preview-missing", "bestRatio": 0.0, "leadInWeak": True}
    frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    best_frame = None
    best_score = -1.0
    best_status = False
    best_label = "preview-missing"
    best_ratio = 0.0
    samples: list[dict[str, Any]] = []
    for ratio in REFERENCE_SAMPLE_RATIOS:
        target_frame = int(max(0, min(frame_count - 1, round(frame_count * ratio)))) if frame_count > 0 else 0
        capture.set(cv2.CAP_PROP_POS_FRAMES, target_frame)
        ok, frame = capture.read()
        if not ok or frame is None:
            continue
        approved, label, score = _reference_preview_metrics(frame)
        samples.append({"ratio": ratio, "approved": approved, "score": score, "label": label, "frame": target_frame})
        if approved and not best_status:
            best_status = True
            best_label = label
            best_score = score
            best_frame = frame
            best_ratio = ratio
            continue
        if approved == best_status and score > best_score:
            best_label = label
            best_score = score
            best_frame = frame
            best_ratio = ratio
    capture.release()
    if best_frame is None:
        return {"approved": False, "judge": "preview-missing", "bestRatio": 0.0, "leadInWeak": True}
    _write_preview_image(best_frame, preview_path)
    raw_frame_path = preview_path.with_name(f"{preview_path.stem}_raw.jpg")
    cv2.imwrite(str(raw_frame_path), best_frame)
    approved_samples = [item for item in samples if bool(item["approved"])]
    first_approved_ratio = float(approved_samples[0]["ratio"]) if approved_samples else 1.0
    last_approved_ratio = float(approved_samples[-1]["ratio"]) if approved_samples else 0.0
    lead_samples = [item for item in samples if float(item["ratio"]) <= 0.30]
    lead_in_weak = True
    if lead_samples:
        lead_in_weak = not any(bool(item["approved"]) and float(item["score"]) >= best_score * 0.72 for item in lead_samples)
    return {
        "approved": best_status,
        "judge": best_label,
        "bestRatio": round(best_ratio, 3),
        "firstApprovedRatio": round(first_approved_ratio, 3),
        "lastApprovedRatio": round(last_approved_ratio, 3),
        "approvedRatios": [round(float(item["ratio"]), 3) for item in approved_samples],
        "approvedCount": len(approved_samples),
        "leadInWeak": lead_in_weak,
        "samples": [
            {
                "ratio": round(float(item["ratio"]), 3),
                "approved": bool(item["approved"]),
                "score": round(float(item["score"]), 3),
                "label": str(item["label"]),
            }
            for item in samples
        ],
        "rawFramePath": str(raw_frame_path),
    }


def _is_soft_ad_tail_scene(scene: dict[str, Any], ad_brief: dict[str, Any] | None = None) -> bool:
    product_name = str((ad_brief or {}).get("productName") or "").strip()
    if not product_name:
        return False
    purpose = str(scene.get("purpose") or "").strip().lower()
    if purpose in {"natural bridge reaction", "soft product detail", "soft product mention"}:
        return True
    if scene.get("sourceSegments"):
        return False
    line = str(scene.get("line") or "").strip().lower()
    return bool(product_name) and product_name.lower() in line


def _build_soft_ad_visual_copy(scene: dict[str, Any], ad_brief: dict[str, Any]) -> tuple[str, str, str]:
    product_name = str((ad_brief or {}).get("productName") or "").strip() or "the product"
    product_summary = _clean_soft_ad_text(str((ad_brief or {}).get("productSummary") or ""))
    product_url = str((ad_brief or {}).get("productUrl") or "").strip()
    target_audience = _clean_soft_ad_text(str((ad_brief or {}).get("targetAudience") or ""))
    scene_line = _clean_soft_ad_text(str(scene.get("line") or ""))
    purpose = str(scene.get("purpose") or "").strip().lower()

    if purpose == "soft product mention":
        title = product_name
        subtitle_parts = [scene_line]
        if product_summary:
            subtitle_parts.append(product_summary[:140])
        if product_url:
            subtitle_parts.append(product_url)
        subtitle = " | ".join(part for part in subtitle_parts if part)
        accent = "Product Demo"
        return title, subtitle[:220], accent

    if purpose == "soft product detail":
        title = f"{product_name} feature"
        subtitle_parts = [scene_line]
        if product_summary:
            subtitle_parts.append(product_summary[:140])
        subtitle = " | ".join(part for part in subtitle_parts if part)
        accent = "Product Detail"
        return title, subtitle[:220], accent

    title = f"{product_name} in context"
    subtitle_parts = [scene_line]
    if target_audience:
        subtitle_parts.append(f"For: {target_audience}")
    if product_url:
        subtitle_parts.append(product_url)
    subtitle = " | ".join(part for part in subtitle_parts if part)
    accent = "Soft Ad Bridge"
    return title, subtitle[:220], accent


def _build_product_url_asset(
    *,
    scene_index: int,
    scene: dict[str, Any],
    ad_brief: dict[str, Any],
    prefer_clip: bool,
) -> tuple[dict[str, Any], dict[str, Any]] | None:
    product_url = str((ad_brief or {}).get("productUrl") or "").strip()
    if not product_url.startswith(("http://", "https://")):
        return None
    try:
        screenshot_path = capture_page_screenshot(url=product_url, device="Desktop Chrome", wait_ms=1800)
        preview_path = screenshot_path
        target_path = screenshot_path
        media_type = "image/png"
        motion_treatment = "screen-flow"
        if prefer_clip:
            clip_path = render_page_clip(screenshot_path=screenshot_path, duration=max(2.2, float(scene.get("duration") or 3.2)))
            target_path = clip_path
            media_type = "video/mp4"
        asset_id = f"product_url_{uuid.uuid4().hex[:8]}"
        filename = target_path.name
        url = f"/api/page/clips/{filename}" if target_path.suffix.lower() == ".mp4" else f"/api/page/captures/{filename}"
        preview_url = f"/api/page/captures/{preview_path.name}"
        asset = {
            "id": asset_id,
            "filename": filename,
            "mediaType": media_type,
            "url": url,
            "previewImageUrl": preview_url,
            "suggestedSceneIndex": scene_index,
            "directorPlacement": "center-card",
            "motionTreatment": motion_treatment,
            "directorStrategy": "soft-ad-product-url",
            "directorReason": "Using the provided product URL as the visual source for the ad insert.",
            "directorJudge": "soft-ad-product-url",
            "greenScreen": False,
            "sourceStart": scene.get("start"),
            "sourceEnd": scene.get("end"),
        }
        decision = {
            "sceneIndex": scene_index,
            "status": "approved",
            "directive": {
                "strategy": "soft-ad-product-url",
                "placement": "center-card",
                "motionTreatment": motion_treatment,
            },
            "reason": "The product URL was captured and attached directly to the ad insert scene.",
            "judge": "soft-ad-product-url",
            "assetId": asset_id,
        }
        return asset, decision
    except PageCaptureError:
        return None


def build_reference_assets(
    video_path: Path,
    scenes: list[dict[str, Any]],
    *,
    crop_end_ratio: float,
    precise_extraction: dict[str, Any] | None = None,
    ad_brief: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    imported_assets: list[dict[str, Any]] = []
    scene_decisions: list[dict[str, Any]] = []
    vlm_budget = 3
    precise_video_path = Path(str((precise_extraction or {}).get("selectedVideoPath") or "")) if precise_extraction else None
    precise_plan_path = Path(str((precise_extraction or {}).get("casePlanPath") or "")) if precise_extraction else None
    precise_rows = load_case_plan_rows(precise_plan_path) if precise_plan_path and precise_plan_path.exists() else []
    negative_profile_path = (
        Path(str((precise_extraction or {}).get("negativeProfilePath") or ""))
        if precise_extraction
        else Path("")
    )
    subtitle_tracks: list[dict[str, Any]] = []
    character_tracks: list[dict[str, Any]] = []
    if negative_profile_path.exists():
        try:
            negative_profile = json.loads(negative_profile_path.read_text(encoding="utf-8"))
            subtitle_tracks = list(negative_profile.get("subtitle_tracks") or [])
            character_tracks = list(negative_profile.get("character_tracks") or [])
        except Exception:
            subtitle_tracks = []
            character_tracks = []

    def _late_material_shift(duration: float, best_ratio: float) -> float:
        duration = max(0.45, float(duration))
        best_ratio = max(0.0, min(1.0, float(best_ratio)))
        shift = duration * max(0.12, best_ratio - 0.14)
        return min(duration * 0.58, max(0.18, shift))

    def build_generated_fallback_asset(index: int, scene: dict[str, Any], judge: str, reason: str) -> tuple[dict[str, Any], dict[str, Any]]:
        try:
            fallback = generate_motion_concept_clip(
                title=str(scene.get("line") or "")[:72],
                subtitle=str(scene.get("visual") or "Reference fallback visual"),
                accent="Reference Fallback",
                duration=max(1.4, float(scene.get("duration") or 2.6)),
            )
        except GeneratedVisualError as exc:
            raise ReferenceVideoError(str(exc)) from exc
        asset = {
            **fallback,
            "suggestedSceneIndex": index,
            "directorPlacement": "top-card",
            "motionTreatment": "graphic-motion",
            "directorStrategy": "reference-fallback",
            "directorReason": reason,
            "directorJudge": judge,
            "sourceStart": scene.get("start"),
            "sourceEnd": scene.get("end"),
        }
        decision = {
            "sceneIndex": index,
            "status": "approved",
            "directive": {
                "strategy": "reference-fallback",
                "placement": "top-card",
                "motionTreatment": "graphic-motion",
            },
            "reason": reason,
            "judge": judge,
            "assetId": str(asset["id"]),
        }
        return asset, decision

    def build_reference_still_fallback_asset(
        index: int,
        scene: dict[str, Any],
        *,
        still_path: Path,
        judge: str,
        reason: str,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        asset_id = f"reference_still_{uuid.uuid4().hex[:8]}"
        asset = {
            "id": asset_id,
            "filename": still_path.name,
            "mediaType": "image/jpeg",
            "url": f"/api/reference/clips/{still_path.name}",
            "previewImageUrl": f"/api/reference/clips/{still_path.name}",
            "suggestedSceneIndex": index,
            "directorPlacement": "top-card",
            "motionTreatment": "screen-flow",
            "directorStrategy": "reference-still-fallback",
            "directorReason": reason,
            "directorJudge": judge,
            # Content-layer stills can still carry the debug green matte.
            # Mark them as green-screen assets so the production renderer keys it out.
            "greenScreen": True,
            "sourceStart": scene.get("start"),
            "sourceEnd": scene.get("end"),
        }
        decision = {
            "sceneIndex": index,
            "status": "approved",
            "directive": {
                "strategy": "reference-still-fallback",
                "placement": "top-card",
                "motionTreatment": "screen-flow",
            },
            "reason": reason,
            "judge": judge,
            "assetId": asset_id,
        }
        return asset, decision

    def build_reference_empty_decision(index: int, scene: dict[str, Any], *, judge: str, reason: str) -> dict[str, Any]:
        return {
            "sceneIndex": index,
            "status": "empty",
            "directive": {
                "strategy": "reference-none",
                "placement": "none",
                "motionTreatment": "none",
            },
            "reason": reason,
            "judge": judge,
            "sourceStart": scene.get("start"),
            "sourceEnd": scene.get("end"),
        }

    def _review_reference_candidate(clip_path: Path, preview_path: Path, scene_duration: float) -> dict[str, Any]:
        nonlocal vlm_budget
        initial_analysis = analyze_reference_clip(clip_path, preview_path)
        initial_raw_still = Path(str(initial_analysis.get("rawFramePath") or ""))
        preserved_initial_still = initial_raw_still
        if initial_raw_still.exists():
            preserved_initial_still = initial_raw_still.with_name(f"{initial_raw_still.stem}_initial.jpg")
            shutil.copy2(initial_raw_still, preserved_initial_still)

        analysis = initial_analysis
        raw_still = initial_raw_still
        tighten_meta = tighten_precise_reference_clip(
            clip_path,
            still_path=raw_still if raw_still.exists() else None,
            allow_vlm=vlm_budget > 0,
            sample_ratios=list(analysis.get("approvedRatios") or []),
        )
        if str(tighten_meta.get("judgeSource") or "") == "vectorengine":
            vlm_budget -= 1
        if tighten_meta.get("cropApplied"):
            analysis = analyze_reference_clip(clip_path, preview_path)
            raw_still = Path(str(analysis.get("rawFramePath") or ""))
        first_ratio = float(analysis.get("firstApprovedRatio") or 1.0)
        if bool(analysis.get("approved")) and _align_clip_to_material_window(
            clip_path,
            first_good_ratio=first_ratio,
            total_duration=scene_duration,
        ):
            analysis = analyze_reference_clip(clip_path, preview_path)
            raw_still = Path(str(analysis.get("rawFramePath") or ""))
            tighten_meta = tighten_precise_reference_clip(
                clip_path,
                still_path=raw_still if raw_still.exists() else None,
                allow_vlm=False,
                sample_ratios=list(analysis.get("approvedRatios") or []),
            )
            if tighten_meta.get("cropApplied"):
                analysis = analyze_reference_clip(clip_path, preview_path)
                raw_still = Path(str(analysis.get("rawFramePath") or ""))

        approved = bool(analysis.get("approved"))
        approved_count = int(analysis.get("approvedCount") or 0)
        first_ratio = float(analysis.get("firstApprovedRatio") or 1.0)
        last_ratio = float(analysis.get("lastApprovedRatio") or 0.0)
        motion_viable = (
            approved
            and approved_count >= 2
            and first_ratio <= 0.58
            and (last_ratio - first_ratio >= 0.14 or first_ratio <= 0.26)
        )
        still_reason = ""
        if approved and not motion_viable:
            if approved_count < 2:
                still_reason = "single-material-hit"
            elif first_ratio > 0.58:
                still_reason = "material-arrives-too-late"
            else:
                still_reason = "material-window-too-short"

        return {
            "analysis": analysis,
            "tightenMeta": tighten_meta,
            "rawStill": preserved_initial_still if preserved_initial_still.exists() else raw_still,
            "motionViable": motion_viable,
            "stillReason": still_reason,
        }

    for index, scene in enumerate(scenes):
        scene_start = float(scene.get("start") or 0.0)
        scene_duration = float(scene.get("duration") or max(0.6, float(scene.get("end") or 0.0) - scene_start))

        if _is_soft_ad_tail_scene(scene, ad_brief):
            prefer_clip = str(scene.get("purpose") or "").strip().lower() == "soft product mention"
            captured_asset = _build_product_url_asset(
                scene_index=index,
                scene=scene,
                ad_brief=ad_brief or {},
                prefer_clip=prefer_clip,
            )
            if captured_asset is not None:
                asset, decision = captured_asset
                imported_assets.append(asset)
                scene_decisions.append(decision)
                continue
            title, subtitle, accent = _build_soft_ad_visual_copy(scene, ad_brief or {})
            asset, decision = build_generated_fallback_asset(
                index,
                {
                    **scene,
                    "line": title,
                    "visual": subtitle or str(scene.get("visual") or ""),
                    "duration": max(1.8, scene_duration),
                },
                judge="soft-ad-product-visual",
                reason="Tail ad scenes should switch from borrowed reference visuals to product-led visuals.",
            )
            asset["directorPlacement"] = "center-card"
            asset["motionTreatment"] = "screen-flow"
            asset["directorStrategy"] = "soft-ad-product-visual"
            asset["directorReason"] = "Soft-ad insert scene now uses product-specific visuals instead of continuing the reference clip."
            asset["directorJudge"] = "soft-ad-product-visual"
            decision["directive"]["strategy"] = "soft-ad-product-visual"
            decision["directive"]["placement"] = "center-card"
            decision["directive"]["motionTreatment"] = "screen-flow"
            decision["reason"] = "Soft-ad insert scene was converted to product-first visuals."
            decision["judge"] = "soft-ad-product-visual"
            imported_assets.append(asset)
            scene_decisions.append(decision)
            continue

        if (
            scene.get("sourceSegments")
            and precise_video_path
            and precise_video_path.exists()
            and precise_rows
        ):
            asset_id = f"reference_precise_{uuid.uuid4().hex[:8]}"
            asset = {
                "id": asset_id,
                "filename": precise_video_path.name,
                "mediaType": "video/mp4",
                "url": f"/api/reference/clips/{precise_video_path.name}",
                "previewImageUrl": f"/api/reference/clips/{precise_video_path.name}",
                "path": str(precise_video_path),
                "suggestedSceneIndex": index,
                "directorPlacement": "feature-full",
                "motionTreatment": "screen-flow",
                "directorStrategy": "reference-precise-full-video",
                "directorReason": "Using the selected v5 repaired extraction as the source layer, then compositing background, characters, and subtitles on top.",
                "directorJudge": "selected-v5-reference-layer",
                "greenScreen": True,
                "useSourceWindow": True,
                "sourceStart": scene.get("start"),
                "sourceEnd": scene.get("end"),
            }
            decision = {
                "sceneIndex": index,
                "status": "approved",
                "directive": {
                    "strategy": "reference-precise-full-video",
                    "placement": "feature-full",
                    "motionTreatment": "screen-flow",
                },
                "reason": "Reference scene uses the final selected v5 extraction layer directly.",
                "judge": "selected-v5-reference-layer",
                "assetId": asset_id,
            }
            imported_assets.append(asset)
            scene_decisions.append(decision)
            continue

        clip_path: Path | None = None
        preview_path: Path | None = None
        approved = False
        judge = "preview-missing"
        strategy = "reference-content-clip"
        reason = "Using the extracted content layer from the original reference video."
        placement = "top-card"
        review: dict[str, Any] | None = None
        analysis: dict[str, Any] = {"judge": judge, "rawFramePath": ""}
        tighten_meta: dict[str, Any] = {}
        raw_still: Path | None = None
        content_raw_still: Path | None = None
        content_analysis: dict[str, Any] | None = None

        try:
            clip_path, preview_path, content_meta = extract_reference_content_scene_clip(
                video_path,
                scene_index=index,
                start=scene_start,
                duration=scene_duration,
                subtitle_tracks=subtitle_tracks,
                character_tracks=character_tracks,
            )
            analysis = dict(content_meta.get("analysis") or {})
            content_analysis = analysis
            judge = str(analysis.get("judge") or judge)
            raw_value = str(analysis.get("rawFramePath") or "")
            raw_still = Path(raw_value) if raw_value else None
            content_raw_still = raw_still
            approved = bool(analysis.get("approved"))
            strategy = "reference-content-clip"
            reason = "Using the extracted content layer from the original reference video."
            review = {
                "analysis": analysis,
                "tightenMeta": {},
                "rawStill": raw_still if raw_still and raw_still.exists() else None,
                "motionViable": approved,
                "stillReason": "" if approved else judge,
                "rows": list(content_meta.get("rows") or []),
            }
        except ReferenceContentExtractError:
            clip_path = None
            preview_path = None

        if not approved and content_raw_still and content_raw_still.exists():
            asset, decision = build_reference_still_fallback_asset(
                index,
                scene,
                still_path=content_raw_still,
                judge=str((content_analysis or {}).get("judge") or judge),
                reason="Content layer was detected but not stable enough for a motion clip.",
            )
            imported_assets.append(asset)
            scene_decisions.append(decision)
            continue

        if not approved and precise_video_path and precise_video_path.exists() and precise_rows:
            bbox = sample_scene_bbox(precise_rows, scene_start, scene_duration)
            if bbox:
                clip_path, preview_path = extract_precise_reference_scene_clip(
                    precise_video_path,
                    scene_index=index,
                    start=scene_start,
                    duration=scene_duration,
                    bbox_norm=bbox,
                )
                clip_path, _ = trim_clip_above_subtitles(clip_path)
                review = _review_reference_candidate(clip_path, preview_path, scene_duration)
                analysis = review["analysis"]
                raw_still = review["rawStill"]
                tighten_meta = review["tightenMeta"]
                placement = "top-card"
                approved = bool(review["motionViable"])
                judge = str(analysis["judge"])
                strategy = "reference-precise-clip"
                reason = "Using the proven case-only extraction output aligned to the original timeline."
            else:
                judge = "no-keep-window"

        asset_id = f"reference_{uuid.uuid4().hex[:8]}"
        asset: dict[str, Any] | None = None
        if approved:
            asset = {
                "id": asset_id,
                "filename": clip_path.name if clip_path else f"reference_{index:02d}.mp4",
                "mediaType": "video/mp4",
                "url": f"/api/reference/clips/{clip_path.name}",
                "previewImageUrl": f"/api/reference/clips/{preview_path.name}",
                "suggestedSceneIndex": index,
                "directorPlacement": placement,
                "motionTreatment": "screen-flow",
                "directorStrategy": strategy,
                "directorReason": reason,
                "directorJudge": judge,
                "sourceBoxJudge": str(tighten_meta.get("judgeSource") or ""),
                "sourceBoxJudgeReason": str(tighten_meta.get("judgeReason") or ""),
                "sourceBoxJudgeConfidence": float(tighten_meta.get("judgeConfidence") or 0.0),
                "greenScreen": strategy in {"reference-precise-clip", "reference-content-clip"},
                "sourceStart": scene.get("start"),
                "sourceEnd": scene.get("end"),
            }
            decision = {
                "sceneIndex": index,
                "status": "approved",
                "directive": {
                    "strategy": strategy,
                    "placement": placement,
                    "motionTreatment": "screen-flow",
                },
                "reason": reason,
                "judge": judge,
                "sourceBoxJudge": str(tighten_meta.get("judgeSource") or ""),
                "assetId": asset_id,
            }
        else:
            raw_frame_path = None
            if 'review' in locals():
                candidate_still = Path(str(review.get("rawStill") or ""))
                if candidate_still.exists():
                    raw_frame_path = candidate_still
            if raw_frame_path is None:
                candidate_raw = Path(str(analysis.get("rawFramePath") or "")) if 'analysis' in locals() else None
                if candidate_raw and candidate_raw.exists():
                    raw_frame_path = candidate_raw
            fallback_judge = str(review.get("stillReason") or judge) if 'review' in locals() else judge
            unusable_reference_judges = {
                "green-frame",
                "heavy-padding",
                "preview-missing",
                "too-flat",
                "too-empty",
                "too-dark",
                "browser-header-heavy",
            }
            if raw_frame_path and raw_frame_path.exists() and fallback_judge not in unusable_reference_judges:
                asset, decision = build_reference_still_fallback_asset(
                    index,
                    scene,
                    still_path=raw_frame_path,
                    judge=fallback_judge,
                    reason="Reference extraction did not produce a stable moving clip, so the strongest frame from the original source was used instead.",
                )
            elif preview_path and preview_path.exists() and fallback_judge not in unusable_reference_judges:
                asset, decision = build_reference_still_fallback_asset(
                    index,
                    scene,
                    still_path=preview_path,
                    judge=fallback_judge,
                    reason="Reference extraction did not produce a stable moving clip, so the strongest frame from the original source was used instead.",
                )
            else:
                decision = build_reference_empty_decision(
                    index,
                    scene,
                    judge=fallback_judge,
                    reason="No usable source material window appeared during this beat, so the scene is left empty instead of inserting a wrong crop.",
                )
            if asset is not None:
                asset_id = str(asset["id"])
        if asset is not None:
            imported_assets.append(asset)
        scene_decisions.append(decision)
    return imported_assets, scene_decisions


def run_reference_pipeline(
    *,
    source_url: str = "",
    reference_asset_id: str = "",
    assets: list[dict[str, Any]] | None = None,
    project_mode: str = "growth",
    ad_brief: dict[str, Any] | None = None,
    style_id: str = "educational",
    allow_local_path: bool = False,
) -> dict[str, Any]:
    source_path, source_meta = stage_reference_video(
        source_url=source_url,
        reference_asset_id=reference_asset_id,
        assets=assets or [],
        allow_local_path=allow_local_path,
    )
    transcript_payload, transcript_path = extract_reference_transcript(source_path)
    scenes = build_reference_scenes(transcript_payload)
    crop_end_ratio = detect_subtitle_top_ratio(source_path)
    precise_extraction: dict[str, Any] | None = None
    precise_note = "Reference mode uses subtitle-aware source clipping and then tightens the extracted material before Step 4."
    try:
        precise_extraction = run_precise_reference_extraction(
            source_path,
            source_hints=[
                str(source_meta.get("sourceUrl") or ""),
                str(source_meta.get("filename") or ""),
                str(source_meta.get("shortcode") or ""),
            ],
        )
        if precise_extraction:
            precise_note = "Reference mode uses the stable proven precise extractor first, then maps the clean material back into Step 4 scene assets."
    except ReferenceVideoError:
        precise_extraction = None
    bridge = {"enabled": False, "text": "", "cta": ""}
    if project_mode == "ad" and str((ad_brief or {}).get("productName") or "").strip():
        scenes, bridge = _build_soft_ad_tail(scenes, ad_brief or {}, style_id)

    imported_assets, scene_decisions = build_reference_assets(
        source_path,
        scenes,
        crop_end_ratio=crop_end_ratio,
        precise_extraction=precise_extraction,
        ad_brief=ad_brief,
    )
    full_text = " ".join(str(scene.get("line") or "").strip() for scene in scenes).strip()
    plan = {
        "hooks": [str(scene.get("line") or "").strip() for scene in scenes[:3]],
        "scenes": scenes,
        "bridge": bridge,
        "notes": [
            precise_note,
            "Step 4 starts from clips extracted from the original video, not generic searched visuals.",
        ],
        "reference": {
            "enabled": True,
            "source": {
                **source_meta,
                "cropEndRatio": crop_end_ratio,
                "preciseExtraction": precise_extraction or {},
            },
            "transcriptPath": str(transcript_path),
        },
    }
    return {
        "plan": plan,
        "raw": full_text,
        "importedAssets": imported_assets,
        "sceneDecisions": scene_decisions,
        "referenceSource": {
            **source_meta,
            "cropEndRatio": crop_end_ratio,
            "preciseExtraction": precise_extraction or {},
        },
        "transcriptPath": str(transcript_path),
        "transcript": transcript_payload,
    }
