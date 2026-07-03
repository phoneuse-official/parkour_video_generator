#!/usr/bin/env python3
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse


INSTAGRAM_VIDEO_PATH_RE = re.compile(r"/(?:reels?|p|tv)/([^/?#]+)/?")
CURL_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"


def shortcode_from_url(url: str) -> str:
    parsed = urlparse(url)
    match = INSTAGRAM_VIDEO_PATH_RE.search(parsed.path)
    if not match:
        raise ValueError(f"Could not extract Instagram video shortcode from URL: {url}")
    return match.group(1)


def run(cmd: list[str]) -> str:
    result = subprocess.run(cmd, check=True, capture_output=True, text=True)
    return result.stdout


def curl_base_args() -> list[str]:
    args = ["curl", "-sS", "--fail", "--retry", "3", "--retry-delay", "2", "-A", CURL_USER_AGENT]
    session_id = os.environ.get("IG_SESSIONID", "").strip()
    if session_id:
        args += ["-H", f"Cookie: sessionid={session_id}"]
    return args


def looks_like_mp4(path: Path) -> bool:
    try:
        with path.open("rb") as handle:
            header = handle.read(12)
    except OSError:
        return False
    return len(header) >= 8 and header[4:8] == b"ftyp"


def ffprobe_duration(path: Path) -> float:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        capture_output=True,
        text=True,
    )
    try:
        return float(result.stdout.strip())
    except (TypeError, ValueError):
        return 0.0


def extract_video_url(embed_html: str) -> str:
    patterns = [
        r'video_url\\":\\"(.*?)\\"',
        r'"video_url":"(.*?)"',
        r'contentUrl\\":\\"(https:[^"]+?\.mp4[^"]*?)\\"',
    ]
    raw = None
    for pattern in patterns:
        match = re.search(pattern, embed_html)
        if match:
            raw = match.group(1)
            break
    if raw is None:
        raise RuntimeError("Unable to find video_url in Instagram embed HTML")
    return json.loads(f'"{raw}"').replace("\\/", "/")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True)
    parser.add_argument("--output-dir", required=True)
    args = parser.parse_args()

    shortcode = shortcode_from_url(args.url)
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    embed_path = output_dir / f"{shortcode}_embed.html"
    mp4_path = output_dir / f"{shortcode}_original.mp4"

    video_url = ""
    last_error: Exception | None = None
    for media_type in ("reel", "p", "tv"):
        try:
            subprocess.run(
                [
                    *curl_base_args(),
                    f"https://www.instagram.com/{media_type}/{shortcode}/embed/captioned/",
                    "-o",
                    str(embed_path),
                ],
                check=True,
            )
            embed_html = embed_path.read_text(encoding="utf-8", errors="ignore")
            video_url = extract_video_url(embed_html)
            break
        except Exception as exc:
            last_error = exc
    if not video_url:
        raise RuntimeError("Unable to resolve Instagram source video.") from last_error
    try:
        subprocess.run(
            [*curl_base_args(), "-L", video_url, "-o", str(mp4_path)],
            check=True,
        )
    except subprocess.CalledProcessError as exc:
        mp4_path.unlink(missing_ok=True)
        print(f"Instagram media download failed (curl exit {exc.returncode}) for {video_url}", file=sys.stderr)
        return 1

    if not mp4_path.exists() or mp4_path.stat().st_size == 0 or not (looks_like_mp4(mp4_path) or ffprobe_duration(mp4_path) > 0):
        head = b""
        if mp4_path.exists():
            with mp4_path.open("rb") as handle:
                head = handle.read(80)
        mp4_path.unlink(missing_ok=True)
        print(
            f"Downloaded Instagram media is not a valid MP4 for {video_url} (first bytes: {head!r})",
            file=sys.stderr,
        )
        return 1

    print(mp4_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
