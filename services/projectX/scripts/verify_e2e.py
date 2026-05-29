from __future__ import annotations

import json
import mimetypes
import uuid
from pathlib import Path
from urllib import request


BASE_URL = "http://127.0.0.1:8793"
ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "runtime" / "verification"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def post_json(path: str, payload: dict) -> dict:
    data = json.dumps(payload).encode("utf-8")
    req = request.Request(
        BASE_URL + path,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with request.urlopen(req, timeout=300) as resp:
        return json.loads(resp.read().decode("utf-8"))


def upload_file(path: Path) -> dict:
    boundary = f"----ProjectX{uuid.uuid4().hex}"
    content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    parts = [
        f"--{boundary}\r\n".encode("utf-8"),
        f'Content-Disposition: form-data; name="file"; filename="{path.name}"\r\n'.encode("utf-8"),
        f"Content-Type: {content_type}\r\n\r\n".encode("utf-8"),
        path.read_bytes(),
        b"\r\n",
        f"--{boundary}--\r\n".encode("utf-8"),
    ]
    data = b"".join(parts)
    req = request.Request(
        BASE_URL + "/api/assets/upload",
        data=data,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with request.urlopen(req, timeout=300) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> int:
    summary: dict[str, object] = {}

    plan_resp = post_json(
        "/api/script/plan",
        {
            "inputMode": "topic",
            "topic": "Why AI coding interviews feel harder now",
            "scriptText": "",
            "projectMode": "growth",
            "styleId": "educational",
            "durationId": "30",
            "adBrief": {
                "productName": "",
                "productSummary": "",
                "targetAudience": "",
                "ctaText": "",
                "assetIds": [],
            },
        },
    )
    plan = plan_resp["plan"]
    summary["plan_model"] = plan_resp.get("model")
    summary["scene_count"] = len(plan.get("scenes") or [])

    auto_assets_resp = post_json(
        "/api/assets/auto-source",
        {
            "topic": "AI coding interview platform",
            "plan": plan,
            "provider": "gpt_search",
            "autoImportCount": 3,
        },
    )
    imported_assets = list(auto_assets_resp.get("importedAssets") or [])
    search_resp = {
        "ok": auto_assets_resp.get("ok"),
        "query": auto_assets_resp.get("query"),
        "provider": auto_assets_resp.get("provider"),
        "model": auto_assets_resp.get("model"),
        "path": auto_assets_resp.get("path"),
        "payload": auto_assets_resp.get("payload"),
    }
    summary["search_result_count"] = len((search_resp.get("payload") or {}).get("results") or [])
    summary["imported_asset_count"] = len(imported_assets)

    if not imported_assets:
        capture_resp = post_json("/api/page/capture", {"url": "https://example.com", "device": "desktop"})
        clip_resp = post_json("/api/page/clip", {"url": "https://example.com", "device": "desktop"})
        uploaded_resp = upload_file(ROOT / "runtime" / "page_captures" / Path(capture_resp["filename"]).name)
        assets = [capture_resp, clip_resp, uploaded_resp]
    else:
        assets = imported_assets

    media_plan_resp = post_json(
        "/api/media/plan",
        {
            "plan": plan,
            "assets": assets,
            "adBrief": {"productName": "", "productSummary": "", "targetAudience": "", "ctaText": "", "assetIds": []},
            "sceneMedia": [],
        },
    )
    media_plan = media_plan_resp["mediaPlan"]
    summary["media_scene_count"] = len(media_plan.get("sceneMedia") or [])

    render_resp = post_json(
        "/api/render/mvp",
        {
            "plan": plan,
            "backgroundIndex": 0,
            "assets": assets,
            "adBrief": {"productName": "", "productSummary": "", "targetAudience": "", "ctaText": "", "assetIds": []},
            "sceneMedia": [],
            "subtitleTemplateId": "signal-yellow",
            "subtitlePosition": "center",
        },
    )
    summary["render_id"] = render_resp.get("renderId")
    summary["render_output"] = render_resp.get("outputPath")
    summary["subtitles_burned"] = render_resp.get("subtitlesBurned")

    result_path = OUT_DIR / f"verify_{summary['render_id']}.json"
    result_path.write_text(
        json.dumps(
            {
                "summary": summary,
                "plan": plan_resp,
                "auto_assets": auto_assets_resp,
                "search": search_resp,
                "media_plan": media_plan_resp,
                "render": render_resp,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    print(result_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
