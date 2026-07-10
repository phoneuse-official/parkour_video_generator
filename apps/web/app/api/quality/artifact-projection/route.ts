import { NextResponse } from "next/server";

import { companyIdErrorMessage, getCompanyConfig } from "@/config/brand";
import { resolveArtifactQaProjection } from "@/lib/artifactQaProjection";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { isSafeVariantId } from "@/lib/variant";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const proxied = await proxyToProductionWorker(request, new URL(request.url).pathname);
  if (proxied) return proxied;
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) return denied;

  const url = new URL(request.url);
  const company = getCompanyConfig(url.searchParams.get("companyId"));
  if (!company) return NextResponse.json({ error: companyIdErrorMessage() }, { status: 400 });
  const variantId = url.searchParams.get("variantId");
  if (!isSafeVariantId(variantId)) {
    return NextResponse.json({ error: "`variantId` is required." }, { status: 400 });
  }
  return NextResponse.json({
    ok: true,
    projection: resolveArtifactQaProjection(company.id, variantId),
  });
}
