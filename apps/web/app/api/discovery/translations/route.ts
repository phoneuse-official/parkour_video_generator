import { NextRequest, NextResponse } from "next/server";

import {
  normalizeCandidateTranslationInput,
  translateCandidateSummaries,
  type CandidateTranslationInput,
} from "@/lib/discovery/candidateTranslation";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isInput(value: unknown): value is CandidateTranslationInput {
  if (!value || typeof value !== "object") return false;
  const input = value as Record<string, unknown>;
  return ["candidateId", "companyId", "hook", "sourcePain", "reason", "sourceText"]
    .every((key) => typeof input[key] === "string");
}

async function post(req: NextRequest) {
  const proxied = await proxyToProductionWorker(req, new URL(req.url).pathname);
  if (proxied) return proxied;
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null) as { entries?: unknown } | null;
  if (!Array.isArray(body?.entries) || body.entries.length === 0 || body.entries.length > 8) {
    return NextResponse.json({ error: "Expected 1-8 candidate entries." }, { status: 400 });
  }
  if (!body.entries.every(isInput)) {
    return NextResponse.json({ error: "Candidate translation input is invalid." }, { status: 400 });
  }

  try {
    const translations = await translateCandidateSummaries(
      body.entries.map(normalizeCandidateTranslationInput),
    );
    return NextResponse.json({ translations });
  } catch (error) {
    console.error("[discovery/translations] translation failed", error);
    return NextResponse.json({ error: "Candidate translation is temporarily unavailable." }, { status: 503 });
  }
}

export const POST = auditedOperatorRoute(post);
