from __future__ import annotations

import json
import os
import signal
import subprocess
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

import cv2
import numpy as np

from .config import PAGE_CAPTURES_DIR, PAGE_CLIPS_DIR, SCREENSHOTAPI_TOKEN_FILE, SCRIPTS_DIR, load_secret
from .url_safety import PublicUrlError, open_public_url, validate_public_http_url


class PageCaptureError(RuntimeError):
    pass


class PageCaptureDiagnosticError(PageCaptureError):
    def __init__(self, message: str, *, code: str = "capture_failed", attempts: list[str] | None = None):
        super().__init__(message)
        self.code = code
        self.attempts = attempts or []


PAGE_CAPTURE_HELPER = SCRIPTS_DIR / "page_capture_helper.js"


def _run_capture_command(command: list[str], *, timeout: int) -> subprocess.CompletedProcess[str]:
    proc = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    try:
        stdout, stderr = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except OSError:
            pass
        stdout, stderr = proc.communicate()
        exc.output = stdout
        exc.stderr = stderr
        raise
    return subprocess.CompletedProcess(command, proc.returncode, stdout, stderr)


def _looks_like_error_page(title: str, body: str) -> bool:
    text = f"{title}\n{body}".lower()
    bad_markers = [
        "this page couldn't load",
        "couldn't load",
        "sorry, we couldn't find",
        "access denied",
        "humans only",
        "performing security verification",
        "security verification",
        "website verifies you are human",
        "verifies you are human",
        "verify you are human",
        "not a bot",
        "checking if the site connection is secure",
        "just a moment",
        "ray id",
        "performance and security by",
        "verifying...",
        "verification successful",
        "cloudflare",
        "security check",
        "advanced security systems",
        "requested url:",
        "you've been blocked by network security",
        "blocked by network security",
        "log in to your reddit account",
        "file a ticket below",
        "captcha",
        "verify you are human",
        "enable javascript",
        "page not found",
        "not_found",
        "deployment_not_found",
        "deployment cannot be found",
        "deployment was not found",
        "this deployment cannot be found",
        "404",
        "403",
        "something went wrong",
        "temporarily unavailable",
        "domain is for sale",
        "this domain is for sale",
        "buy this domain",
        "domain for sale",
        "start payment plan",
        "parked free",
        "website coming soon",
        "under construction",
        "this webpage is parked",
        "purchase this domain",
        "inquire about this domain",
        "afternic",
        "dan.com",
        "sedo",
        "hugedomains",
        "parkingcrew",
        "bodis",
    ]
    return any(marker in text for marker in bad_markers)


def _looks_visually_sparse(metrics: dict[str, object]) -> bool:
    try:
        text_lines = int(metrics.get("textLines") or 0)
        image_count = int(metrics.get("imageCount") or 0)
        link_count = int(metrics.get("linkCount") or 0)
        button_count = int(metrics.get("buttonCount") or 0)
    except (TypeError, ValueError, AttributeError):
        return False
    return text_lines <= 4 and image_count == 0 and link_count <= 2 and button_count == 0


def _visual_error_signal(screenshot_path: Path) -> str:
    img = cv2.imread(str(screenshot_path))
    if img is None:
        return "invalid_image"
    h, w = img.shape[:2]
    if h < 240 or w < 240:
        return "tiny_image"
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    if float(np.std(gray)) < 2.0:
        return "blank_image"

    white_ratio = float(np.mean(gray > 246))
    if white_ratio < 0.82:
        return ""

    top_h = max(1, int(h * 0.78))
    top_gray = gray[:top_h, :]
    content_mask = top_gray < 242
    if not bool(content_mask.any()):
        return "blank_or_white_image"

    ys, xs = np.where(content_mask)
    bbox_h_ratio = float((ys.max() - ys.min() + 1) / top_h)
    bbox_w_ratio = float((xs.max() - xs.min() + 1) / w)
    ink_ratio = float(np.mean(gray < 220))
    if bbox_h_ratio < 0.42 and bbox_w_ratio < 0.78:
        return "sparse_white_error_like"
    if white_ratio > 0.90 and ink_ratio < 0.025 and bbox_h_ratio < 0.55:
        return "sparse_white_error_like"
    return ""


def _looks_modal_blocked(payload: dict[str, object]) -> bool:
    modal_info = dict(payload.get("modalIntel") or {})
    try:
        remaining = int(modal_info.get("remaining") or 0)
        hidden = int(modal_info.get("hidden") or 0)
        clicked = int(modal_info.get("clicked") or 0)
    except (TypeError, ValueError, AttributeError):
        return False
    blocking_text = str(modal_info.get("blockingTextSnippet") or "").lower()
    if remaining > 0:
        return True
    if (hidden > 0 or clicked > 0) and any(
        token in blocking_text for token in ("download the app", "app store", "google play", "sign up", "subscribe", "log in", "login")
    ):
        return False
    return False


def _looks_wrong_focus_or_locked(url: str, body: str) -> bool:
    text = str(body or "").lower()
    page_url = str(url or "").lower()
    if not text:
        return False
    # Generic gating: page requires login/payment to show real content
    if any(marker in text for marker in ("unlock by adding your", "sign up to view", "create an account to see")):
        return True
    if any(
        marker in text
        for marker in (
            "domain is for sale",
            "buy this domain",
            "domain for sale",
            "start payment plan",
            "website coming soon",
            "under construction",
        )
    ):
        return True
    return False


def _url_candidates(url: str) -> list[str]:
    cleaned = validate_public_http_url(url)
    if not cleaned:
        return []
    candidates: list[str] = [cleaned]
    try:
        parsed = urllib.parse.urlsplit(cleaned)
    except Exception:
        return candidates
    if parsed.scheme in {"http", "https"} and parsed.netloc:
        host = parsed.netloc
        if host.startswith("www."):
            alt_host = host[4:]
        else:
            alt_host = f"www.{host}"
        alt = urllib.parse.urlunsplit((parsed.scheme, alt_host, parsed.path or "/", parsed.query, parsed.fragment))
        try:
            candidates.append(validate_public_http_url(alt))
        except PublicUrlError:
            pass
        try:
            request = urllib.request.Request(cleaned, headers={"User-Agent": "Mozilla/5.0"})
            with open_public_url(request, timeout=12) as response:
                final_url = validate_public_http_url(str(response.geturl() or "").strip())
                if final_url:
                    candidates.append(final_url)
        except Exception:
            pass
    deduped: list[str] = []
    seen: set[str] = set()
    for item in candidates:
        normalized = item.strip()
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        deduped.append(normalized)
    return deduped


def _detail_excerpt(*parts: str, fallback: str = "page capture failed") -> str:
    for part in parts:
        text = str(part or "").strip()
        if text:
            return text[:600]
    return fallback


def _raise_diagnostic(kind: str, url: str, detail: str, *, attempts: list[str] | None = None) -> None:
    raise PageCaptureDiagnosticError(
        f"{kind} for {url}: {detail}".strip(),
        code=kind,
        attempts=attempts,
    )


def _screenshotapi_token() -> str:
    return str(os.environ.get("SCREENSHOTAPI_TOKEN") or load_secret(SCREENSHOTAPI_TOKEN_FILE) or "").strip()


def _screenshotapi_dimensions(device: str) -> tuple[int, int]:
    normalized = str(device or "").lower()
    if "iphone" in normalized or "mobile" in normalized:
        return 390, 844
    return 1365, 900


def _try_screenshotapi_capture(*, url: str, target: Path, device: str) -> tuple[bool, str]:
    try:
        safe_url = validate_public_http_url(url)
    except PublicUrlError as exc:
        return False, str(exc)
    token = _screenshotapi_token()
    if not token:
        return False, "screenshotapi_not_configured"
    width, height = _screenshotapi_dimensions(device)
    params = {
        "token": token,
        "url": safe_url,
        "fresh": "true",
        "output": "image",
        "file_type": "png",
        "width": str(width),
        "height": str(height),
        "delay": "1200",
        "wait_for_event": "domcontentloaded",
        "block_tracking": "true",
        "block_ads": "true",
        "fail_on_error": "true",
        "full_page": "false",
    }
    api_url = "https://shot.screenshotapi.net/v3/screenshot?" + urllib.parse.urlencode(params)
    request = urllib.request.Request(api_url, headers={"User-Agent": "projectX-page-capture/1.0"})
    try:
        with urllib.request.urlopen(request, timeout=55) as response:
            content_type = str(response.headers.get("Content-Type") or "").lower()
            data = response.read()
    except Exception as exc:
        target.unlink(missing_ok=True)
        return False, f"screenshotapi_failed: {str(exc)[:240]}"
    if not data:
        target.unlink(missing_ok=True)
        return False, "screenshotapi_empty_response"
    if "json" in content_type:
        target.unlink(missing_ok=True)
        return False, f"screenshotapi_json_response: {data[:240].decode('utf-8', errors='ignore')}"
    try:
        target.write_bytes(data)
    except OSError as exc:
        target.unlink(missing_ok=True)
        return False, f"screenshotapi_write_failed: {exc}"
    if target.stat().st_size < 6_000:
        target.unlink(missing_ok=True)
        return False, "screenshotapi_tiny_image"
    img = cv2.imread(str(target))
    if img is None:
        target.unlink(missing_ok=True)
        return False, "screenshotapi_invalid_image"
    if float(np.std(img)) < 2.0:
        target.unlink(missing_ok=True)
        return False, "screenshotapi_blank_image"
    signal = _visual_error_signal(target)
    if signal:
        target.unlink(missing_ok=True)
        return False, f"screenshotapi_{signal}"
    return True, "screenshotapi_capture"


def _try_screenshotapi_candidates(*, url: str, target: Path, device: str, attempted: list[str]) -> tuple[Path | None, str]:
    last_detail = "screenshotapi_failed"
    for candidate_url in _url_candidates(url):
        attempted.append(f"screenshotapi:{candidate_url}")
        ok, detail = _try_screenshotapi_capture(url=candidate_url, target=target, device=device)
        if ok:
            return target, detail
        last_detail = detail
    return None, last_detail


def capture_page_screenshot(
    *,
    url: str,
    device: str = "Desktop Chrome",
    wait_ms: int = 3000,
    screenshot_api_first: bool = False,
    screenshot_api_only: bool = False,
) -> Path:
    try:
        safe_url = validate_public_http_url(url)
    except PublicUrlError as exc:
        raise PageCaptureError(str(exc)) from exc
    PAGE_CAPTURES_DIR.mkdir(parents=True, exist_ok=True)
    target = PAGE_CAPTURES_DIR / f"capture_{uuid.uuid4().hex[:8]}.png"
    attempted: list[str] = []
    last_detail = "page capture failed"
    if screenshot_api_first or screenshot_api_only:
        api_path, api_detail = _try_screenshotapi_candidates(url=safe_url, target=target, device=device, attempted=attempted)
        if api_path:
            return api_path
        last_detail = api_detail
        if screenshot_api_only:
            _raise_diagnostic("page_capture_failed", url, last_detail, attempts=attempted)
    for candidate_url in _url_candidates(safe_url):
        attempted.append(candidate_url)
        helper_command = [
            "node",
            str(PAGE_CAPTURE_HELPER),
            candidate_url,
            device,
            str(wait_ms),
            str(target),
        ]
        try:
            completed = _run_capture_command(helper_command, timeout=45)
        except subprocess.TimeoutExpired as exc:
            target.unlink(missing_ok=True)
            last_detail = f"navigation_timeout: helper exceeded 45s"
            continue
        payload: dict[str, object] = {}
        if completed.returncode == 0 and target.exists():
            try:
                payload = json.loads((completed.stdout or "").strip() or "{}")
            except json.JSONDecodeError:
                payload = {}
        else:
            target.unlink(missing_ok=True)
            fallback_command = [
                "npx",
                "playwright",
                "screenshot",
                f'--device={device}',
                candidate_url,
                str(target),
            ]
            try:
                fallback = _run_capture_command(fallback_command, timeout=45)
            except subprocess.TimeoutExpired:
                last_detail = _detail_excerpt(completed.stderr, completed.stdout, fallback="navigation_timeout: fallback screenshot exceeded 45s")
                continue
            if fallback.returncode != 0 or not target.exists():
                last_detail = _detail_excerpt(completed.stderr, completed.stdout, fallback.stderr, fallback.stdout)
                continue
        if _looks_like_error_page(str(payload.get("title") or ""), str(payload.get("bodyTextSnippet") or "")):
            target.unlink(missing_ok=True)
            last_detail = "blocked_or_invalid_page"
            continue
        if _looks_modal_blocked(payload):
            target.unlink(missing_ok=True)
            last_detail = "modal_blocked"
            continue
        if _looks_wrong_focus_or_locked(candidate_url, str(payload.get("bodyTextSnippet") or "")):
            target.unlink(missing_ok=True)
            last_detail = "wrong_focus_or_gated"
            continue
        if _looks_visually_sparse(dict(payload.get("metrics") or {})):
            target.unlink(missing_ok=True)
            last_detail = "visually_sparse"
            continue
        visual_signal = _visual_error_signal(target)
        if visual_signal:
            target.unlink(missing_ok=True)
            last_detail = visual_signal
            continue
        return target
    api_path, api_detail = _try_screenshotapi_candidates(url=safe_url, target=target, device=device, attempted=attempted)
    if api_path:
        return api_path
    last_detail = api_detail
    _raise_diagnostic("page_capture_failed", url, last_detail, attempts=attempted)


def capture_page_clip(*, url: str, device: str = "Desktop Chrome", wait_ms: int = 3000) -> tuple[Path, Path]:
    try:
        safe_url = validate_public_http_url(url)
    except PublicUrlError as exc:
        raise PageCaptureError(str(exc)) from exc
    PAGE_CAPTURES_DIR.mkdir(parents=True, exist_ok=True)
    PAGE_CLIPS_DIR.mkdir(parents=True, exist_ok=True)
    capture_target = PAGE_CAPTURES_DIR / f"capture_{uuid.uuid4().hex[:8]}.png"
    clip_target = PAGE_CLIPS_DIR / f"{capture_target.stem}_clip.mp4"
    attempted: list[str] = []
    last_detail = "page clip capture failed"
    for candidate_url in _url_candidates(safe_url):
        attempted.append(candidate_url)
        helper_command = [
            "node",
            str(PAGE_CAPTURE_HELPER),
            candidate_url,
            device,
            str(wait_ms),
            str(capture_target),
            str(clip_target),
        ]
        try:
            completed = _run_capture_command(helper_command, timeout=60)
        except subprocess.TimeoutExpired:
            capture_target.unlink(missing_ok=True)
            clip_target.unlink(missing_ok=True)
            last_detail = "navigation_timeout: helper exceeded 60s"
            continue
        payload: dict[str, object] = {}
        if completed.returncode == 0 and capture_target.exists():
            try:
                payload = json.loads((completed.stdout or "").strip() or "{}")
            except json.JSONDecodeError:
                payload = {}
        else:
            capture_target.unlink(missing_ok=True)
            clip_target.unlink(missing_ok=True)
            last_detail = _detail_excerpt(completed.stderr, completed.stdout, fallback="page clip capture failed")
            continue
        if _looks_like_error_page(str(payload.get("title") or ""), str(payload.get("bodyTextSnippet") or "")):
            capture_target.unlink(missing_ok=True)
            clip_target.unlink(missing_ok=True)
            last_detail = "blocked_or_invalid_page"
            continue
        if _looks_modal_blocked(payload):
            capture_target.unlink(missing_ok=True)
            clip_target.unlink(missing_ok=True)
            last_detail = "modal_blocked"
            continue
        if _looks_wrong_focus_or_locked(candidate_url, str(payload.get("bodyTextSnippet") or "")):
            capture_target.unlink(missing_ok=True)
            clip_target.unlink(missing_ok=True)
            last_detail = "wrong_focus_or_gated"
            continue
        if _looks_visually_sparse(dict(payload.get("metrics") or {})):
            capture_target.unlink(missing_ok=True)
            clip_target.unlink(missing_ok=True)
            last_detail = "visually_sparse"
            continue
        visual_signal = _visual_error_signal(capture_target)
        if visual_signal:
            capture_target.unlink(missing_ok=True)
            clip_target.unlink(missing_ok=True)
            last_detail = visual_signal
            continue
        if clip_target.exists():
            cropped = _smart_crop_screenshot(capture_target)
            if cropped != capture_target:
                capture_target = cropped
            return capture_target, clip_target
        clip_target = render_page_clip(screenshot_path=capture_target)
        return capture_target, clip_target
    for candidate_url in _url_candidates(safe_url):
        attempted.append(f"screenshotapi:{candidate_url}")
        ok, detail = _try_screenshotapi_capture(url=candidate_url, target=capture_target, device=device)
        if ok:
            clip_target = render_page_clip(screenshot_path=capture_target)
            return capture_target, clip_target
        last_detail = detail
    _raise_diagnostic("page_clip_failed", url, last_detail, attempts=attempted)


def _smart_crop_screenshot(screenshot_path: Path) -> Path:
    """Crop webpage screenshot to content area, removing excessive whitespace."""
    img = cv2.imread(str(screenshot_path))
    if img is None:
        return screenshot_path
    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    # Find non-white pixels (threshold at 245 to catch near-white)
    mask = gray < 245
    if not mask.any():
        return screenshot_path
    rows = np.any(mask, axis=1)
    cols = np.any(mask, axis=0)
    row_indices = np.where(rows)[0]
    col_indices = np.where(cols)[0]
    if len(row_indices) == 0 or len(col_indices) == 0:
        return screenshot_path
    y_min, y_max = int(row_indices[0]), int(row_indices[-1])
    x_min, x_max = int(col_indices[0]), int(col_indices[-1])
    # Add small padding (3% of dimension)
    pad_y = max(10, int(h * 0.03))
    pad_x = max(10, int(w * 0.03))
    y_min = max(0, y_min - pad_y)
    y_max = min(h, y_max + pad_y)
    x_min = max(0, x_min - pad_x)
    x_max = min(w, x_max + pad_x)
    content_h = y_max - y_min
    content_w = x_max - x_min
    # Only crop if we'd remove at least 15% of the image
    if content_h >= h * 0.85 and content_w >= w * 0.85:
        return screenshot_path
    cropped = img[y_min:y_max, x_min:x_max]
    cropped_path = screenshot_path.parent / f"{screenshot_path.stem}_cropped.png"
    cv2.imwrite(str(cropped_path), cropped)
    return cropped_path


def render_page_clip(*, screenshot_path: Path, duration: float = 4.0, fps: int = 30) -> Path:
    PAGE_CLIPS_DIR.mkdir(parents=True, exist_ok=True)
    screenshot_path = _smart_crop_screenshot(screenshot_path)
    target = PAGE_CLIPS_DIR / f"{screenshot_path.stem}_clip.mp4"
    dimensions: tuple[int, int] | None = None
    probe = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-of",
            "csv=p=0:s=x",
            str(screenshot_path),
        ],
        capture_output=True,
        text=True,
    )
    if probe.returncode == 0:
        try:
            width_text, height_text = (probe.stdout or "").strip().split("x", 1)
            dimensions = (int(width_text), int(height_text))
        except (ValueError, TypeError):
            dimensions = None
    # Webpage clips are used as top-card overlays. Rendering them directly at
    # the card aspect avoids the previous double-scaling bug where a 9:16 clip
    # with a centered webpage became a tiny unreadable rectangle in the card.
    if dimensions and dimensions[0] > dimensions[1] * 1.15:
        filter_graph = (
            "[0:v]"
            "scale=720:580:force_original_aspect_ratio=decrease,"
            "pad=720:580:(ow-iw)/2:(oh-ih)/2:color=white@0.985,"
            "format=yuv420p[v]"
        )
    else:
        filter_graph = (
            "[0:v]"
            "scale=720:580:force_original_aspect_ratio=decrease,"
            "pad=720:580:(ow-iw)/2:(oh-ih)/2:color=white@0.985,"
            "format=yuv420p[v]"
        )
    command = [
        "ffmpeg",
        "-y",
        "-loop",
        "1",
        "-i",
        str(screenshot_path),
        "-t",
        str(duration),
        "-filter_complex",
        filter_graph,
        "-map",
        "[v]",
        "-r",
        str(fps),
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        str(target),
    ]
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0 or not target.exists():
        detail = completed.stderr or completed.stdout or "page clip render failed"
        raise PageCaptureError(detail.strip())
    return target
