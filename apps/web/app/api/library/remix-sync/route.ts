import { NextResponse } from "next/server";

import { scheduleRemixArtifactCallback } from "@/lib/remixArtifactCallback";
import { remixAutoSyncEnabled, type RemixWorkerJob } from "@/lib/remixArtifactSync";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function post(request: Request) {
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null) as { job?: RemixWorkerJob } | null;
  if (!body?.job || typeof body.job !== "object") {
    return NextResponse.json({ ok: false, error: "A completed Remix job is required." }, { status: 400 });
  }
  const jobId = typeof body.job.id === "string" ? body.job.id.trim() : "";
  if (!jobId) {
    return NextResponse.json({ ok: false, error: "A completed Remix job id is required." }, { status: 400 });
  }
  if (!await remixAutoSyncEnabled()) {
    return NextResponse.json({
      ok: true,
      accepted: false,
      reason: "Remix artifact auto-sync is not enabled.",
    }, { status: 202 });
  }
  scheduleRemixArtifactCallback(body.job);
  return NextResponse.json({
    ok: true,
    accepted: true,
    jobId,
    processing: "background-sweep",
  }, { status: 202 });
}

export const POST = auditedOperatorRoute(post);
