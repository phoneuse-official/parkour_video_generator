import { NextRequest, NextResponse } from "next/server";

import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { signedDownloadUrl } from "@/lib/signedDownload";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_LINKS = 100;
const SAFE_JOB_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function publicOrigin(): string | null {
  const raw = process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE || process.env.PUBLIC_GENERATED_ORIGIN || "";
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

async function post(request: NextRequest) {
  const proxied = await proxyToProductionWorker(request, request.nextUrl.pathname);
  if (proxied) return proxied;
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) return denied;

  const body = await request.json().catch(() => null) as { jobIds?: unknown } | null;
  if (!Array.isArray(body?.jobIds)) {
    return NextResponse.json({ ok: false, error: "jobIds must be an array." }, { status: 400 });
  }
  const jobIds = Array.from(new Set(body.jobIds.filter((value): value is string => typeof value === "string")));
  if (
    jobIds.length === 0 ||
    jobIds.length > MAX_LINKS ||
    jobIds.some((jobId) => !SAFE_JOB_ID.test(jobId) || ["constructor", "prototype", "__proto__"].includes(jobId))
  ) {
    return NextResponse.json(
      { ok: false, error: `Provide 1-${MAX_LINKS} valid Remix job IDs.` },
      { status: 400 },
    );
  }

  const origin = publicOrigin();
  const entries = await Promise.all(jobIds.map(async (jobId) => {
    const pathname = `/api/library/file/remix/${encodeURIComponent(jobId)}`;
    return [jobId, await signedDownloadUrl(pathname, origin)] as const;
  }));
  return NextResponse.json(
    { ok: true, links: Object.fromEntries(entries) },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export const POST = auditedOperatorRoute(post);
