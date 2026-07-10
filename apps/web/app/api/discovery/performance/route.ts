import { NextResponse } from "next/server";

import { readPerformance, upsertPerformance } from "@/lib/discovery/store";
import type { VideoPerformance } from "@/lib/discovery/types";
import { isCompanyId } from "@/config/brand";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isPerformance(value: unknown): value is VideoPerformance {
  const entry = value as Partial<VideoPerformance>;
  return (
    typeof entry.sourcePostId === "string" &&
    typeof entry.bridgePlanId === "string" &&
    typeof entry.variantId === "string" &&
    isCompanyId(entry.companyId) &&
    (entry.publishedTo === "tiktok" ||
      entry.publishedTo === "instagram" ||
      entry.publishedTo === "youtube") &&
    typeof entry.publishedUrl === "string" &&
    typeof entry.publishedAt === "string" &&
    typeof entry.metrics?.views === "number" &&
    typeof entry.metrics.likes === "number" &&
    typeof entry.metrics.comments === "number" &&
    typeof entry.metrics.shares === "number"
  );
}

export async function GET(request: Request) {
  const proxied = await proxyToProductionWorker(request, new URL(request.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }
  return NextResponse.json({ entries: await readPerformance() });
}

async function post(req: Request) {
  const proxied = await proxyToProductionWorker(req, new URL(req.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  if (!isPerformance(body)) {
    return NextResponse.json(
      { error: "Body must be a complete VideoPerformance entry." },
      { status: 400 },
    );
  }

  await upsertPerformance({
    ...body,
    measuredAt: body.measuredAt || new Date().toISOString(),
  });
  return NextResponse.json({ ok: true });
}

export const POST = auditedOperatorRoute(post);
