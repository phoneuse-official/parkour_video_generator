import { NextResponse } from "next/server";

import { buildLibraryPage, type LibraryPipeline } from "@/lib/libraryRenders";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const proxied = await proxyToProductionWorker(request, new URL(request.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }

  const url = new URL(request.url);
  const pipelineRaw = url.searchParams.get("pipeline");
  const pipeline: "all" | LibraryPipeline =
    pipelineRaw === "remix" || pipelineRaw === "exclusive" || pipelineRaw === "production"
      ? pipelineRaw
      : "all";
  const gateRaw = url.searchParams.get("gate");
  const gate =
    gateRaw === "generated" || gateRaw === "gate_running" || gateRaw === "unscored" ||
    gateRaw === "pass" || gateRaw === "repair" || gateRaw === "fail" ||
    gateRaw === "manual_review" || gateRaw === "superseded"
      ? gateRaw
      : undefined;
  const page = await buildLibraryPage({
    pipeline,
    query: url.searchParams.get("query") || undefined,
    gate,
    groupId: url.searchParams.get("groupId") || undefined,
    before: url.searchParams.get("cursor") || undefined,
    limit: Number(url.searchParams.get("limit") || 36),
    includeSuperseded: url.searchParams.get("includeSuperseded") === "true",
  });
  return NextResponse.json({ ok: true, ...page });
}
