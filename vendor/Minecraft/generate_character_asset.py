#!/usr/bin/env python3

import argparse
import base64
import json
import os
import subprocess
import sys
from pathlib import Path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--reference", required=True, help="Reference image path")
    parser.add_argument("--reference-secondary", help="Optional second reference image path")
    parser.add_argument("--output", required=True, help="Output image path")
    parser.add_argument("--prompt", required=True, help="Prompt for image generation")
    parser.add_argument("--model", default="nano-banana-2", help="Image generation model")
    parser.add_argument("--aspect-ratio", default="2:3", help="Aspect ratio to request")
    parser.add_argument(
        "--api-key-stdin",
        action="store_true",
        help="Read API key from stdin if env/flag is not set",
    )
    parser.add_argument(
        "--api-base",
        default=(
            os.environ.get("HEYTOKEN_API_BASE")
            or os.environ.get("COMFLY_API_BASE")
            or "https://ai.comfly.chat"
        ),
        help="API base URL",
    )
    parser.add_argument(
        "--api-key",
        default=os.environ.get("HEYTOKEN_API_KEY") or os.environ.get("COMFLY_API_KEY"),
        help="API key",
    )
    return parser.parse_args()


def parse_json_stream(response_text: str):
    decoder = json.JSONDecoder()
    index = 0
    parsed = []
    while index < len(response_text):
        while index < len(response_text) and response_text[index].isspace():
            index += 1
        if index >= len(response_text):
            break
        obj, offset = decoder.raw_decode(response_text, index)
        parsed.append(obj)
        index = offset
    return parsed


def normalize_response(payload: dict) -> dict:
    if isinstance(payload.get("data"), list) and payload["data"]:
        return payload["data"][0]
    if isinstance(payload.get("images"), list) and payload["images"]:
        return payload["images"][0]
    if isinstance(payload.get("output"), list) and payload["output"]:
        first = payload["output"][0]
        if isinstance(first, dict):
            return first
    raise ValueError(f"Unexpected API response shape: {json.dumps(payload)[:800]}")


def decode_image_payload(item: dict) -> bytes:
    if item.get("b64_json"):
        payload = item["b64_json"]
        if "," in payload and payload.split(",", 1)[0].startswith("data:image/"):
            payload = payload.split(",", 1)[1]
        return base64.b64decode(payload)
    if item.get("url"):
        result = subprocess.run(
            ["curl", "-sS", "-L", item["url"]],
            check=True,
            capture_output=True,
        )
        return result.stdout
    raise ValueError("Image payload missing both b64_json and url")


def encode_image(path: Path) -> str:
    suffix = path.suffix.lower()
    mime = "image/png" if suffix == ".png" else "image/jpeg"
    return f"data:{mime};base64,{base64.b64encode(path.read_bytes()).decode('ascii')}"


def normalize_api_base(api_base: str) -> str:
    base = api_base.rstrip("/")
    if base.endswith("/v1"):
        return base[:-3]
    return base


def main() -> int:
    args = parse_args()

    api_key = args.api_key
    if args.api_key_stdin and not api_key:
        api_key = sys.stdin.readline().strip()

    if not api_key:
        print("Missing HEYTOKEN_API_KEY / COMFLY_API_KEY / --api-key", file=sys.stderr)
        return 1

    reference_paths = [Path(args.reference)]
    if args.reference_secondary:
        reference_paths.append(Path(args.reference_secondary))

    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    payload = {
        "model": args.model,
        "prompt": args.prompt,
        "aspect_ratio": args.aspect_ratio,
        "response_format": "b64_json",
        "image": [encode_image(path) for path in reference_paths],
    }

    api_base = normalize_api_base(args.api_base)

    result = subprocess.run(
        [
            "curl",
            "-sS",
            "--retry",
            "1",
            "--retry-delay",
            "2",
            "-m",
            "180",
            "-X",
            "POST",
            f"{api_base}/v1/images/generations",
            "-H",
            f"Authorization: Bearer {api_key}",
            "-H",
            "Content-Type: application/json",
            "--data-binary",
            "@-",
        ],
        capture_output=True,
        text=True,
        input=json.dumps(payload),
    )

    if result.returncode != 0:
        print(result.stderr or "curl request failed", file=sys.stderr)
        return result.returncode

    response_text = result.stdout.strip()
    if not response_text:
        print("Empty API response", file=sys.stderr)
        return 1

    try:
        parsed_responses = parse_json_stream(response_text)
    except json.JSONDecodeError as exc:
        print(f"Failed to parse API response: {exc}", file=sys.stderr)
        print(response_text[:1000], file=sys.stderr)
        return 1

    response = None
    for candidate in reversed(parsed_responses):
        if isinstance(candidate, dict) and any(
            key in candidate for key in ("data", "images", "output")
        ):
            response = candidate
            break

    if response is None:
        response = parsed_responses[-1] if parsed_responses else {}

    if isinstance(response, dict) and response.get("error"):
        print(json.dumps(response["error"], ensure_ascii=False), file=sys.stderr)
        return 1

    image_item = normalize_response(response)
    output_path.write_bytes(decode_image_payload(image_item))
    print(output_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
