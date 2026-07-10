import { NextRequest, NextResponse } from "next/server";

import { reconcileRenderArtifacts } from "@/lib/renderArtifactReconciler";
import {
  decodeRenderArtifactCursor,
  encodeRenderArtifactCursor,
  getRenderArtifactStoreHealth,
  listRenderArtifacts,
  type ArtifactPipeline,
  type ArtifactQaStatus,
} from "@/lib/renderArtifactStore";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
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

function boundedLimit(value: string | null): number {
  const parsed = Number(value ?? 100);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(500, Math.trunc(parsed))) : 100;
}

export async function GET(request: NextRequest) {
  const proxied = await proxyToProductionWorker(request, request.nextUrl.pathname);
  if (proxied) return proxied;
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) return denied;
  if (request.nextUrl.searchParams.get("health") === "true") {
    const health = getRenderArtifactStoreHealth();
    return NextResponse.json({ ok: health.ok, health }, { status: health.ok ? 200 : 503 });
  }
  const ready = request.nextUrl.searchParams.get("readyToPost");
  const cursor = decodeRenderArtifactCursor(request.nextUrl.searchParams.get("before"));
  const limit = boundedLimit(request.nextUrl.searchParams.get("limit"));
  const rows = listRenderArtifacts({
    pipeline: pipeline(request.nextUrl.searchParams.get("pipeline")),
    groupId: request.nextUrl.searchParams.get("groupId") || undefined,
    qaStatus: qaStatus(request.nextUrl.searchParams.get("qaStatus")),
    readyToPost: ready === "true" ? true : ready === "false" ? false : undefined,
    before: cursor?.updatedAt,
    beforeId: cursor?.id || request.nextUrl.searchParams.get("beforeId") || undefined,
    limit: limit + 1,
  });
  const hasMore = rows.length > limit;
  const artifacts = hasMore ? rows.slice(0, limit) : rows;
  return NextResponse.json({
    ok: true,
    artifacts,
    nextCursor: hasMore && artifacts.length > 0
      ? encodeRenderArtifactCursor(artifacts.at(-1)!)
      : null,
  });
}

async function post(request: NextRequest) {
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

export const POST = auditedOperatorRoute(post);
