import { NextResponse } from "next/server";

import {
  ACTIVE_PRODUCTION_COMPANY_CONFIGS,
  isActiveProductionCompanyId,
  isCompanyId,
  productionCompanyIdErrorMessage,
  type CompanyId,
} from "@/config/brand";
import { runDiscoveryScan } from "@/lib/discovery/scan";
import { DiscoveryLockError, readLastSummary } from "@/lib/discovery/store";
import type { DiscoveryPlatform } from "@/lib/discovery/types";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function parseProviders(value: unknown): DiscoveryPlatform[] | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return undefined;
  }
  const providers = value
    .split(",")
    .map((item) => item.trim())
    .filter((item): item is DiscoveryPlatform =>
      item === "web" || item === "instagram" || item === "reddit" || item === "x" || item === "linkedin",
    );
  return providers.length > 0 ? providers : undefined;
}

function companyIdErrorMessage(): string {
  return `companyId must be one of: ${ACTIVE_PRODUCTION_COMPANY_CONFIGS.map((company) => company.id).join(", ")}.`;
}

function parseCompanyId(value: unknown): CompanyId | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  return isCompanyId(value) ? value : undefined;
}

async function readOptionalJson(req: Request): Promise<{
  body: { providers?: unknown; companyId?: unknown; dryRun?: unknown; resetQueue?: unknown };
  invalid: boolean;
}> {
  const text = await req.text();
  if (text.trim() === "") {
    return { body: {}, invalid: false };
  }
  try {
    return {
      body: JSON.parse(text) as {
        providers?: unknown;
        companyId?: unknown;
        dryRun?: unknown;
        resetQueue?: unknown;
      },
      invalid: false,
    };
  } catch {
    return { body: {}, invalid: true };
  }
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
  const { body, invalid } = await readOptionalJson(req);
  if (invalid) {
    return NextResponse.json({ error: "Body must be valid JSON." }, { status: 400 });
  }
  const companyId = parseCompanyId(body.companyId);
  if (body.companyId !== undefined && body.companyId !== null && body.companyId !== "" && !companyId) {
    return NextResponse.json({ error: companyIdErrorMessage() }, { status: 400 });
  }
  if (companyId && !isActiveProductionCompanyId(companyId)) {
    return NextResponse.json({ error: productionCompanyIdErrorMessage() }, { status: 400 });
  }

  try {
    const summary = await runDiscoveryScan({
      providers: parseProviders(body.providers),
      companyId,
      dryRun: body.dryRun === true,
      resetQueue: body.resetQueue === true,
    });
    return NextResponse.json(summary);
  } catch (error) {
    if (error instanceof DiscoveryLockError) {
      const lastSummary = await readLastSummary();
      return NextResponse.json({
        ...(lastSummary ?? {}),
        locked: true,
        error: "Discovery scan already in progress.",
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const POST = auditedOperatorRoute(post);
