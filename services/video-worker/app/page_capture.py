from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path

from .config import PAGE_CAPTURES_DIR, PAGE_CLIPS_DIR, SCRIPTS_DIR
from .url_safety import PublicUrlError, validate_public_http_url


class PageCaptureError(RuntimeError):
    pass


def _looks_like_error_page(title: str, body: str) -> bool:
    text = f"{title}\n{body}".lower()
    bad_markers = [
        "this page couldn't load",
        "couldn't load",
        "sorry, we couldn't find",
        "access denied",
        "captcha",
        "verify you are human",
        "enable javascript",
        "page not found",
        "404",
        "403",
        "something went wrong",
        "temporarily unavailable",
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


def capture_page_screenshot(*, url: str, device: str = "Desktop Chrome", wait_ms: int = 1500) -> Path:
    try:
        safe_url = validate_public_http_url(url)
    except PublicUrlError as exc:
        raise PageCaptureError(str(exc)) from exc
    PAGE_CAPTURES_DIR.mkdir(parents=True, exist_ok=True)
    target = PAGE_CAPTURES_DIR / f"capture_{uuid.uuid4().hex[:8]}.png"
    helper_command = [
        "node",
        str(SCRIPTS_DIR / "page_capture_helper.js"),
        safe_url,
        device,
        str(wait_ms),
        str(target),
    ]
    completed = subprocess.run(helper_command, capture_output=True, text=True)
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
            f"--device={device}",
            safe_url,
            str(target),
        ]
        fallback = subprocess.run(fallback_command, capture_output=True, text=True)
        if fallback.returncode != 0 or not target.exists():
            detail = completed.stderr or completed.stdout or fallback.stderr or fallback.stdout or "page capture failed"
            raise PageCaptureError(detail.strip())
    if _looks_like_error_page(str(payload.get("title") or ""), str(payload.get("bodyTextSnippet") or "")):
        target.unlink(missing_ok=True)
        raise PageCaptureError(f"Captured page looks invalid or blocked for {safe_url}")
    if payload and _looks_visually_sparse(dict(payload.get("metrics") or {})):
        target.unlink(missing_ok=True)
        raise PageCaptureError(f"Captured page is too sparse to use as a visual asset for {safe_url}")
    return target


def capture_page_scroll_frames(*, url: str, device: str = "Desktop Chrome", wait_ms: int = 1500) -> Path:
    try:
        safe_url = validate_public_http_url(url)
    except PublicUrlError as exc:
        raise PageCaptureError(str(exc)) from exc
    PAGE_CLIPS_DIR.mkdir(parents=True, exist_ok=True)
    frames_dir = Path(tempfile.mkdtemp(prefix="page_frames_", dir=str(PAGE_CLIPS_DIR)))
    helper_command = [
        "node",
        str(SCRIPTS_DIR / "page_capture_helper.js"),
        safe_url,
        device,
        str(wait_ms),
        str(frames_dir),
        "clip-frames",
    ]
    completed = subprocess.run(helper_command, capture_output=True, text=True)
    payload: dict[str, object] = {}
    if completed.returncode == 0 and any(frames_dir.glob("frame_*.png")):
        try:
            payload = json.loads((completed.stdout or "").strip() or "{}")
        except json.JSONDecodeError:
            payload = {}
    else:
        shutil.rmtree(frames_dir, ignore_errors=True)
        detail = completed.stderr or completed.stdout or "page frame capture failed"
        raise PageCaptureError(detail.strip())
    if _looks_like_error_page(str(payload.get("title") or ""), str(payload.get("bodyTextSnippet") or "")):
        shutil.rmtree(frames_dir, ignore_errors=True)
        raise PageCaptureError(f"Captured page looks invalid or blocked for {safe_url}")
    if payload and _looks_visually_sparse(dict(payload.get("metrics") or {})):
        shutil.rmtree(frames_dir, ignore_errors=True)
        raise PageCaptureError(f"Captured page is too sparse to use as a visual asset for {safe_url}")
    return frames_dir


def render_page_clip(*, screenshot_path: Path | None = None, source_url: str | None = None, duration: float = 4.0, fps: int = 12) -> Path:
    PAGE_CLIPS_DIR.mkdir(parents=True, exist_ok=True)
    if source_url:
        try:
            safe_source_url = validate_public_http_url(source_url)
        except PublicUrlError as exc:
            raise PageCaptureError(str(exc)) from exc
        frames_dir = capture_page_scroll_frames(url=safe_source_url, device="Desktop Chrome", wait_ms=1200)
        target = PAGE_CLIPS_DIR / f"{frames_dir.name}_clip.mp4"
        command = [
            "ffmpeg",
            "-y",
            "-framerate",
            str(fps),
            "-i",
            str(frames_dir / "frame_%04d.png"),
            "-vf",
            "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,format=yuv420p",
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            str(target),
        ]
        completed = subprocess.run(command, capture_output=True, text=True)
        shutil.rmtree(frames_dir, ignore_errors=True)
        if completed.returncode != 0 or not target.exists():
            detail = completed.stderr or completed.stdout or "page clip render failed"
            raise PageCaptureError(detail.strip())
        return target

    if screenshot_path is None:
        raise PageCaptureError("Missing screenshot or source URL for page clip render.")

    target = PAGE_CLIPS_DIR / f"{screenshot_path.stem}_clip.mp4"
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
        (
            "[0:v]"
            "scale=1280:720:force_original_aspect_ratio=increase,"
            "crop=1280:720,"
            "gblur=sigma=12,"
            "eq=brightness=-0.02:saturation=0.95[bg];"
            "[0:v]"
            "scale=1060:640:force_original_aspect_ratio=decrease,"
            "pad=iw+24:ih+24:12:12:color=white@0.985,"
            "format=rgba[fg];"
            "[bg][fg]"
            "overlay=(W-w)/2:(H-h)/2:format=auto,"
            "format=yuv420p[v]"
        ),
        "-map",
        "[v]",
        "-r",
        str(max(12, fps)),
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
