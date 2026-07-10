import { NextRequest, NextResponse } from "next/server";

import { appendOperatorAudit, readOperatorAudit } from "@/lib/operatorAudit";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) return denied;
  const limit = Number(request.nextUrl.searchParams.get("limit") || 100);
  return NextResponse.json({ ok: true, events: await readOperatorAudit(limit) });
}

export async function POST(request: NextRequest) {
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ ok: false, error: "Invalid audit event." }, { status: 400 });
  }
  return NextResponse.json({ ok: true, event: await appendOperatorAudit(body) });
}
