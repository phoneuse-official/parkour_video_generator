from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any


BASE_URL = "http://127.0.0.1:8790"
ROOT = Path(__file__).resolve().parents[1]
OUT_ROOT = ROOT / "runtime" / "test_runs"
DURATION_ID = "60"


def _request(method: str, path: str, payload: dict[str, Any] | None = None, *, timeout: int = 120) -> dict[str, Any]:
    data = None
    headers = {}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(f"{BASE_URL}{path}", data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"{method} {path} failed HTTP {exc.code}: {body[:1200]}") from exc


def _poll_job(path: str, *, timeout_seconds: int, label: str) -> dict[str, Any]:
    started = time.time()
    last_message = ""
    while time.time() - started < timeout_seconds:
        payload = _request("GET", path, timeout=30)
        status = str(payload.get("status") or "")
        progress = dict(payload.get("progress") or {})
        scene_progress = dict(payload.get("sceneProgress") or {})
        message = str(progress.get("message") or scene_progress or status)
        if message != last_message:
            print(json.dumps({"label": label, "status": status, "message": message}, ensure_ascii=False), flush=True)
            last_message = message
        if status == "completed":
            return payload
        if status == "failed":
            raise RuntimeError(f"{label} failed: {payload.get('error')}")
        time.sleep(2.0)
    raise TimeoutError(f"{label} timed out after {timeout_seconds}s")


def _scene_summary(plan: dict[str, Any]) -> list[dict[str, str]]:
    return [
        {
            "i": str(index + 1),
            "speaker": str(scene.get("speaker") or ""),
            "purpose": str(scene.get("purpose") or ""),
            "line": str(scene.get("line") or ""),
            "visual": str(scene.get("visual") or ""),
        }
        for index, scene in enumerate(list(plan.get("scenes") or []))
    ]


def run_case(case: dict[str, Any], out_dir: Path) -> dict[str, Any]:
    name = str(case["name"])
    topic = str(case["topic"])
    project_mode = str(case.get("projectMode") or "growth")
    style_id = str(case.get("styleId") or "comedy")
    ad_brief = dict(case.get("adBrief") or {})

    print(json.dumps({"case": name, "stage": "script", "topic": topic, "projectMode": project_mode}, ensure_ascii=False), flush=True)
    script_payload = _request(
        "POST",
        "/api/script/plan",
        {
            "inputMode": "topic",
            "topic": topic,
            "scriptText": "",
            "projectMode": project_mode,
            "styleId": style_id,
            "durationId": DURATION_ID,
            "adBrief": ad_brief,
        },
        timeout=180,
    )
    plan = dict(script_payload.get("plan") or {})
    plan["topic"] = topic
    (out_dir / f"{name}_01_plan.json").write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")

    print(json.dumps({"case": name, "stage": "source", "scenes": len(plan.get("scenes") or [])}, ensure_ascii=False), flush=True)
    source_create = _request(
        "POST",
        "/api/assets/auto-source/jobs",
        {
            "topic": topic,
            "plan": plan,
            "provider": "gpt_search",
            "autoImportCount": 20,
            "searchMode": "image-first",
            "sceneEngineMode": "ai",
            "assets": [],
            "projectMode": project_mode,
            "adBrief": ad_brief,
        },
        timeout=60,
    )
    source_job_id = str(source_create.get("jobId") or "")
    source_job = _poll_job(f"/api/assets/auto-source/jobs/{source_job_id}", timeout_seconds=900, label=f"{name}:source")
    source_result = dict(source_job.get("result") or {})
    (out_dir / f"{name}_02_source_job.json").write_text(json.dumps(source_job, ensure_ascii=False, indent=2), encoding="utf-8")
    assets = list(source_result.get("importedAssets") or [])
    qa = dict(source_result.get("qaSummary") or {})

    media_payload = _request(
        "POST",
        "/api/media/plan",
        {
            "plan": plan,
            "assets": assets,
            "adBrief": ad_brief,
            "sceneMedia": [],
        },
        timeout=60,
    )
    media_plan = dict(media_payload.get("mediaPlan") or {})
    (out_dir / f"{name}_03_media_plan.json").write_text(json.dumps(media_plan, ensure_ascii=False, indent=2), encoding="utf-8")

    print(json.dumps({"case": name, "stage": "render", "assets": len(assets), "qaScore": qa.get("score"), "readiness": qa.get("readiness")}, ensure_ascii=False), flush=True)
    render_create = _request(
        "POST",
        "/api/render/jobs",
        {
            "plan": plan,
            "backgroundIndex": 0,
            "assets": assets,
            "adBrief": ad_brief,
            "sceneMedia": list(media_plan.get("sceneMedia") or []),
            "directorQa": qa,
            "forceRenderWeak": True,
            "subtitleTemplateId": "signal-yellow",
            "subtitlePosition": "center",
            "referenceAudioMode": "paced",
            "characterId": "peter",
            "soundEffectsEnabled": True,
        },
        timeout=60,
    )
    render_job_id = str(render_create.get("jobId") or "")
    render_job = _poll_job(f"/api/render/jobs/{render_job_id}", timeout_seconds=1200, label=f"{name}:render")
    (out_dir / f"{name}_04_render_job.json").write_text(json.dumps(render_job, ensure_ascii=False, indent=2), encoding="utf-8")

    result = dict(render_job.get("result") or {})
    summary = {
        "name": name,
        "topic": topic,
        "projectMode": project_mode,
        "sourceJobId": source_job_id,
        "renderJobId": render_job_id,
        "sceneCount": len(plan.get("scenes") or []),
        "assetsImported": len(assets),
        "qaSummary": qa,
        "renderResult": result,
        "scenes": _scene_summary(plan),
        "decisions": [
            {
                "sceneIndex": item.get("sceneIndex"),
                "status": item.get("status"),
                "strategy": (item.get("directive") or {}).get("strategy"),
                "query": (item.get("directive") or {}).get("query"),
                "sourceUrl": item.get("sourceUrl"),
                "judge": item.get("judge"),
            }
            for item in list(source_result.get("sceneDecisions") or [])
        ],
    }
    (out_dir / f"{name}_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary


def main() -> int:
    run_id = time.strftime("ai_mode_cases_%Y%m%d_%H%M%S")
    out_dir = OUT_ROOT / run_id
    out_dir.mkdir(parents=True, exist_ok=True)
    cases = [
        {
            "name": "growth_free_ai_tools",
            "topic": "5 free AI websites that replace paid AI subscriptions",
            "projectMode": "growth",
            "styleId": "comedy",
        },
        {
            "name": "softad_interviewcoder",
            "topic": "Why AI makes coding interviews feel impossible now",
            "projectMode": "ad",
            "styleId": "comedy",
            "adBrief": {
                "productName": "InterviewCoder",
                "productSummary": "An invisible AI coding interview assistant that reads the screen and helps generate solutions during live interviews.",
                "productUrl": "https://interviewcoder.co",
                "targetAudience": "software engineers preparing for technical interviews",
                "ctaText": "Comment InterviewCoder and I'll send you the link.",
                "assetIds": [],
            },
        },
    ]
    summaries = [run_case(case, out_dir) for case in cases]
    combined = {"runId": run_id, "outDir": str(out_dir), "summaries": summaries}
    (out_dir / "combined_summary.json").write_text(json.dumps(combined, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(combined, ensure_ascii=False, indent=2), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
