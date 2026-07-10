import { NextResponse } from "next/server";

import { companyIdErrorMessage, getCompanyConfig } from "@/config/brand";
import { isTwelveLabsConfigured, resolveTwelveLabsGateConfig } from "@/lib/_node/twelveLabsConfig";
import {
  readTwelveLabsGateSidecar,
  runTwelveLabsFinalGate,
} from "@/lib/twelveLabsFinalGate";
import { isSafeVariantId } from "@/lib/variant";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 600;

function parseScope(value: unknown): "production" | "smoke" {
  return value === "smoke" ? "smoke" : "production";
}

export async function GET(request: Request): Promise<Response> {
  const proxied = await proxyToProductionWorker(request, new URL(request.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }
  const url = new URL(request.url);
  const company = getCompanyConfig(url.searchParams.get("companyId"));
  if (!company) {
    return NextResponse.json({ error: companyIdErrorMessage() }, { status: 400 });
  }
  const variantId = url.searchParams.get("variantId");
  if (!isSafeVariantId(variantId)) {
    return NextResponse.json({ error: "`variantId` is required." }, { status: 400 });
  }
  const report = await readTwelveLabsGateSidecar(
    company.id,
    variantId,
    parseScope(url.searchParams.get("scope")),
  );
  return NextResponse.json({
    configured: isTwelveLabsConfigured(),
    gateConfig: { mode: resolveTwelveLabsGateConfig().mode, minScore: resolveTwelveLabsGateConfig().minScore },
    report: report ?? { status: "not_run", reason: "no_report", issues: [] },
  });
}

async function post(request: Request): Promise<Response> {
  const proxied = await proxyToProductionWorker(request, new URL(request.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }
  const body = (await request.json().catch(() => ({}))) as {
    companyId?: unknown;
    variantId?: unknown;
    scope?: unknown;
    force?: unknown;
  };
  const company = getCompanyConfig(body.companyId);
  if (!company) {
    return NextResponse.json({ error: companyIdErrorMessage() }, { status: 400 });
  }
  if (!isSafeVariantId(body.variantId)) {
    return NextResponse.json({ error: "`variantId` is required." }, { status: 400 });
  }
  const report = await runTwelveLabsFinalGate({
    companyId: company.id,
    variantId: body.variantId,
    scope: parseScope(body.scope),
    force: body.force === true,
  });
  return NextResponse.json({ configured: isTwelveLabsConfigured(), report });
}

export const POST = auditedOperatorRoute(post);
