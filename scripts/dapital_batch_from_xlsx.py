#!/usr/bin/env python3
"""Generate and render Dapital videos from the supplied script workbook."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from openpyxl import load_workbook


def slugify(value: str, fallback: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return slug[:44].strip("-") or fallback


def read_scripts(xlsx_path: Path, start: int, limit: int) -> list[dict[str, str]]:
    workbook = load_workbook(xlsx_path, read_only=True, data_only=True)
    sheet = workbook["Dapital_60_Scripts_EN"] if "Dapital_60_Scripts_EN" in workbook.sheetnames else workbook.worksheets[0]
    # Column 7 is only a spoken CTA in the old 60-script workbook. Newer books
    # (Dapital_200_Scripts_EN) carry "Variant Hints" there — appending those as
    # a spoken closer would read remix instructions aloud in the video. Trust
    # the header, not the column position.
    header = next(sheet.iter_rows(min_row=1, max_row=1, values_only=True), ())
    col6_is_cta = len(header) > 6 and "cta" in str(header[6] or "").lower()
    rows: list[dict[str, str]] = []
    for row in sheet.iter_rows(min_row=2, values_only=True):
        number = row[0]
        angle = str(row[1] or "").strip()
        script = str(row[5] or "").strip()
        if not script:
            continue
        cta = str(row[6] or "").strip() if col6_is_cta and len(row) > 6 else ""
        if cta and cta.lower() not in script.lower():
            # Spoken CTA carried in its own column; the closer speaks it.
            closer = "Peter" if re.search(r"(?im)^peter\s*:", script) else "Stewie"
            script = f"{script}\n{closer}: {cta}"
        try:
            script_number = int(number)
        except Exception:
            script_number = len(rows) + 1
        if script_number < start:
            continue
        rows.append({
            "number": str(script_number),
            "angle": angle,
            "script": script,
        })
        if len(rows) >= limit:
            break
    return rows


def read_sse_json(base_url: str, path: str, payload: dict, idle_timeout_sec: int = 1800) -> dict:
    url = base_url.rstrip("/") + path
    data = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    worker_proxy_token = os.getenv("WORKER_PROXY_TOKEN", "").strip()
    if worker_proxy_token:
        headers["X-ParkourForge-Worker-Proxy"] = "1"
        headers["X-ParkourForge-Worker-Proxy-Token"] = worker_proxy_token
    request = urllib.request.Request(
        url,
        data=data,
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=idle_timeout_sec) as response:
            buffer = ""
            last_event_at = time.monotonic()
            while True:
                if time.monotonic() - last_event_at > idle_timeout_sec:
                    raise TimeoutError(f"SSE endpoint {path} produced no events for {idle_timeout_sec}s")
                chunk = response.read(4096)
                if not chunk:
                    break
                last_event_at = time.monotonic()
                buffer += chunk.decode("utf-8", errors="replace")
                while "\n\n" in buffer:
                    event_blob, buffer = buffer.split("\n\n", 1)
                    event = "message"
                    data_line = ""
                    for line in event_blob.splitlines():
                        if line.startswith("event:"):
                            event = line.split(":", 1)[1].strip()
                        elif line.startswith("data:"):
                            data_line = line.split(":", 1)[1].strip()
                    parsed = json.loads(data_line) if data_line else {}
                    if event == "progress":
                        stage = parsed.get("stage") or parsed.get("message")
                        if stage:
                            print(f"    {stage}", flush=True)
                    elif event == "done":
                        return parsed
                    elif event == "error":
                        raise RuntimeError(parsed.get("message") or "SSE endpoint returned error")
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {error.code}: {body}") from error
    raise RuntimeError("SSE stream ended before done")


def copy_cover_image(cover_image: Path | None, render_dir: Path, variant_id: str, company_id: str = "dapital") -> str | None:
    if cover_image is None:
        return None
    if not cover_image.exists():
        raise FileNotFoundError(f"Cover image not found: {cover_image}")
    render_dir.mkdir(parents=True, exist_ok=True)
    extension = cover_image.suffix.lower() or ".png"
    output = render_dir / f"{company_id}-{variant_id}-cover{extension}"
    shutil.copy2(cover_image, output)
    return str(output)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--xlsx", required=True, type=Path)
    parser.add_argument("--company-id", default="dapital")
    parser.add_argument("--base-url", default="http://127.0.0.1:3000")
    parser.add_argument("--start", type=int, default=1)
    parser.add_argument("--limit", type=int, default=10)
    parser.add_argument("--render-concurrency", type=int, default=2)
    parser.add_argument("--scope", choices=["production", "smoke"], default="production")
    parser.add_argument("--reuse-existing-render", action="store_true")
    parser.add_argument("--cover-image", type=Path)
    parser.add_argument("--script-mode", default="soft_ad_short")
    parser.add_argument(
        "--render-dir",
        type=Path,
        required=True,
        help="Directory where production renders are written; used for sidecar cover images.",
    )
    args = parser.parse_args()

    scripts = read_scripts(args.xlsx, args.start, args.limit)
    if not scripts:
        print("No scripts found.", file=sys.stderr)
        return 1

    results = []
    for item in scripts:
        number = int(item["number"])
        variant_id = f"xlsx-{number:03d}-{slugify(item['angle'], f'script-{number}')}"
        try:
            print(f"[{number}] generate {variant_id}: {item['angle']}", flush=True)
            generate_done = read_sse_json(args.base_url, "/api/generate", {
                "companyId": args.company_id,
                "variantId": variant_id,
                "script": item["script"],
                "enableBroll": True,
                "creativeMode": "diverse",
                "enableCreativeDiversity": True,
                "recordCreativeUsage": True,
                "scriptMode": args.script_mode,
            })
            print(f"[{number}] render {variant_id}", flush=True)
            render_done = read_sse_json(args.base_url, "/api/render", {
                "companyId": args.company_id,
                "variantId": variant_id,
                "quality": "final",
                "scope": args.scope,
                "analysisMode": "fast",
                "renderConcurrency": args.render_concurrency,
                "reuseExistingRender": args.reuse_existing_render,
                "title": item["angle"],
                "script": item["script"],
            })
            cover_path = copy_cover_image(
                args.cover_image,
                args.render_dir / "_smoke" if args.scope == "smoke" else args.render_dir,
                variant_id,
                args.company_id,
            )
            results.append({
                "number": number,
                "angle": item["angle"],
                "variantId": variant_id,
                "generate": generate_done,
                "render": render_done,
                "coverPath": cover_path,
            })
            print(f"[{number}] done {variant_id}", flush=True)
        except Exception as error:
            print(f"[{number}] failed {variant_id}: {error}", flush=True)
            results.append({
                "number": number,
                "angle": item["angle"],
                "variantId": variant_id,
                "error": str(error),
            })
        time.sleep(1)

    print(json.dumps(results, indent=2))
    failed = [item for item in results if "error" in item]
    print(
        f"SUMMARY: {len(results) - len(failed)} succeeded, {len(failed)} failed out of {len(results)}",
        flush=True,
    )
    # The web UI maps exit code 0 -> "completed" and nonzero -> "failed", so a
    # batch where nothing succeeded must not exit 0. Partial failures stay 0:
    # they produced output, and the SUMMARY line above surfaces them in the log.
    if failed and len(failed) == len(results):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
