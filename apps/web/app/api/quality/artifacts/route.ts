import { NextRequest, NextResponse } from "next/server";

import { reconcileRenderArtifacts } from "@/lib/renderArtifactReconciler";
import {
  listRenderArtifacts,
  type ArtifactPipeline,
  type ArtifactQaStatus,
} from "@/lib/renderArtifactStore";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function pipeline(value: string | null): ArtifactPipeline | undefined {
  return value === "remix" || value === "exclusive" || value === "production" ? value : undefined;
}

function qaStatus(value: string | null): ArtifactQaStatus | undefined {
  return value === "generated" || value === "gate_running" || value === "unscored" ||
    value === "pass" || value === "repair" || value === "fail" ||
    value === "manual_review" || value === "superseded" ? value : undefined;
}

export async function GET(request: NextRequest) {
  const proxied = await proxyToProductionWorker(request, request.nextUrl.pathname);
  if (proxied) return proxied;
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) return denied;
  const ready = request.nextUrl.searchParams.get("readyToPost");
  const artifacts = listRenderArtifacts({
    pipeline: pipeline(request.nextUrl.searchParams.get("pipeline")),
    groupId: request.nextUrl.searchParams.get("groupId") || undefined,
    qaStatus: qaStatus(request.nextUrl.searchParams.get("qaStatus")),
    readyToPost: ready === "true" ? true : ready === "false" ? false : undefined,
    before: request.nextUrl.searchParams.get("before") || undefined,
    limit: Number(request.nextUrl.searchParams.get("limit") || 100),
  });
  return NextResponse.json({
    ok: true,
    artifacts,
    nextCursor: artifacts.length > 0 ? artifacts.at(-1)?.updatedAt : null,
  });
}

export async function POST(request: NextRequest) {
  const proxied = await proxyToProductionWorker(request, request.nextUrl.pathname);
  if (proxied) return proxied;
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null) as { action?: unknown } | null;
  if (body?.action !== "reconcile") {
    return NextResponse.json({ ok: false, error: "Unsupported action." }, { status: 400 });
  }
  const summary = await reconcileRenderArtifacts();
  return NextResponse.json({ ok: true, summary: { ...summary, artifacts: undefined } });
}
