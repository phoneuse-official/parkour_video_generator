#!/usr/bin/env python3
import argparse
import json
import re
import subprocess
from pathlib import Path
from urllib.parse import urlparse


INSTAGRAM_VIDEO_PATH_RE = re.compile(r"/(?:reel|p|tv)/([^/?#]+)/?")


def shortcode_from_url(url: str) -> str:
    parsed = urlparse(url)
    match = INSTAGRAM_VIDEO_PATH_RE.search(parsed.path)
    if not match:
        raise ValueError(f"Could not extract Instagram video shortcode from URL: {url}")
    return match.group(1)


def run(cmd: list[str]) -> str:
    result = subprocess.run(cmd, check=True, capture_output=True, text=True)
    return result.stdout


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
                    "curl",
                    "-sS",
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
    subprocess.run(
        ["curl", "-L", "-sS", video_url, "-o", str(mp4_path)],
        check=True,
    )

    print(mp4_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
