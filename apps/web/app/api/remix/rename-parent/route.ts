import { spawn } from "node:child_process";
import path from "node:path";

import { NextRequest, NextResponse } from "next/server";

import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RenameRequest = {
  jobId?: unknown;
  title?: unknown;
  jobIds?: unknown;
};

const PYTHON_SCRIPT = String.raw`
import datetime
import json
import re
import sqlite3
import sys

db_path = sys.argv[1]
payload = json.loads(sys.stdin.read() or "{}")

def normalize_title(value):
    title = re.sub(r"\s+", " ", str(value or "")).strip()
    if not title:
        raise ValueError("Parent name cannot be empty.")
    return title[:140].rstrip()

def unique_ids(values, required):
    result = []
    seen = set()
    for raw in [required] + list(values or []):
        job_id = str(raw or "").strip()
        if not job_id or job_id in seen:
            continue
        seen.add(job_id)
        result.append(job_id)
    return result

def parse_json(value, fallback):
    try:
        return json.loads(value) if value else fallback
    except Exception:
        return fallback

def row_to_job(row):
    return {
        "id": row["id"],
        "sourceVideoId": row["source_video_id"],
        "title": row["title"],
        "status": row["status"],
        "phase": row["phase"],
        "progress": row["progress"],
        "renderEngine": "worker-ffmpeg",
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "durationLabel": row["duration_label"],
        "sourceType": row["source_type"],
        "sourceLabel": row["source_label"],
        "posterSeed": row["poster_seed"],
        "sourceRef": row["source_ref"],
        "previewUrl": f"/api/jobs/{row['id']}/download" if row["status"] == "COMPLETED" and row["final_path"] else row["preview_url"],
        "creditsCost": row["credits_cost"],
        "selectedCharacterIds": parse_json(row["selected_character_ids"], []),
        "subtitleTemplateId": row["subtitle_template_id"],
        "subtitlePosition": row["subtitle_position"],
        "resolution": row["resolution"],
        "outputLabel": row["output_label"],
        "originalPath": row["original_path"],
        "workDir": row["work_dir"],
        "finalPath": row["final_path"],
        "errorMessage": row["error_message"],
        "projectMode": row["project_mode"],
        "videoStyleId": row["video_style_id"],
        "scriptInputMode": row["script_input_mode"],
        "productName": row["product_name"] or "",
        "productSummary": row["product_summary"] or "",
        "productUrl": row["product_url"] or "",
        "targetAudience": row["target_audience"] or "",
        "ctaText": row["cta_text"] or "",
        "editorState": parse_json(row["editor_state_json"], None),
        "hardAdId": row["hard_ad_id"],
        "parentJobId": row["parent_job_id"],
        "variantIndex": row["variant_index"],
        "fixState": parse_json(row["fix_state_json"], None),
    }

def variant_index_for(row, fallback):
    try:
        value = int(row["variant_index"] or 0)
    except Exception:
        value = 0
    if value > 0:
        return value
    if str(row["parent_job_id"] or "").strip():
        return max(1, fallback)
    return None

def renamed_title_for(row, parent_title, fallback):
    index = variant_index_for(row, fallback)
    if index:
        return f"{parent_title} · variant {index}"
    return parent_title

job_id = str(payload.get("jobId") or "").strip()
if not job_id:
    raise ValueError("Job id is required.")
title = normalize_title(payload.get("title"))
job_ids = unique_ids(payload.get("jobIds") or [], job_id)
if len(job_ids) > 100:
    raise ValueError("Rename up to 100 jobs at once.")

conn = sqlite3.connect(db_path, timeout=30.0)
conn.row_factory = sqlite3.Row
try:
    conn.execute("PRAGMA busy_timeout=30000")
    rows = []
    missing = []
    for item in job_ids:
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (item,)).fetchone()
        if row is None:
            missing.append(item)
        else:
            rows.append(row)
    if not rows:
        print(json.dumps({"error": "No matching jobs found.", "status": 404}))
        sys.exit(0)

    now = datetime.datetime.utcnow().isoformat(timespec="seconds") + "Z"
    changed = []
    for index, row in enumerate(rows, start=1):
        new_title = renamed_title_for(row, title, index)
        output_label = row["output_label"] or ""
        old_title = row["title"] or ""
        if old_title and old_title in output_label:
            output_label = output_label.replace(old_title, new_title, 1)
        conn.execute(
            "UPDATE jobs SET title = ?, output_label = ?, updated_at = ? WHERE id = ?",
            (new_title, output_label, now, row["id"]),
        )
        changed.append(row["id"])
    conn.commit()

    jobs = [row_to_job(row) for row in conn.execute("SELECT * FROM jobs ORDER BY rowid DESC").fetchall()]
    print(json.dumps({"ok": True, "title": title, "changed": changed, "missing": missing, "jobs": jobs}))
finally:
    conn.close()
`;

function repoRoot(): string {
  const cwd = process.cwd();
  return cwd.endsWith(path.join("apps", "web")) ? path.resolve(cwd, "..", "..") : cwd;
}

function workerDbPath(): string {
  return process.env.VIDEO_WORKER_DB_PATH || path.join(repoRoot(), "services", "video-worker", ".runtime", "codex_video.sqlite");
}

function runPythonRename(dbPath: string, payload: RenameRequest): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve) => {
    const child = spawn("python3", ["-c", PYTHON_SCRIPT, dbPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      resolve({ status: 500, body: { error: error.message } });
    });
    child.on("close", (code) => {
      if (code !== 0) {
        resolve({ status: 500, body: { error: stderr.trim() || `Rename helper exited with ${code}` } });
        return;
      }
      try {
        const body = JSON.parse(stdout || "{}") as { status?: number };
        resolve({ status: Number(body.status || 200), body });
      } catch {
        resolve({ status: 500, body: { error: "Rename helper returned invalid JSON." } });
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

async function post(request: NextRequest) {
  const proxied = await proxyToProductionWorker(request, new URL(request.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }
  const payload = (await request.json().catch(() => ({}))) as RenameRequest;
  const result = await runPythonRename(workerDbPath(), payload);
  return NextResponse.json(result.body, { status: result.status });
}

export const POST = auditedOperatorRoute(post);
