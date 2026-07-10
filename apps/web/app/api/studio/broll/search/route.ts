import { NextResponse } from "next/server";

import { resolveCompanyConfig } from "@/lib/playbookCompanyConfig";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { searchStudioBrollCandidates } from "@/lib/studioBroll";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const modes = new Set(["proof", "meme", "hook_graphic", "ai_image", "ai_video"]);

async function post(req: Request) {
  const proxied = await proxyToProductionWorker(req, new URL(req.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }
  let body: { mode?: unknown; query?: unknown; sourceUrl?: unknown; companyId?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  if (typeof body.mode !== "string" || !modes.has(body.mode)) {
    return NextResponse.json({ error: "`mode` must be proof, meme, hook_graphic, ai_image, or ai_video." }, { status: 400 });
  }
  if (typeof body.query !== "string" || body.query.trim() === "") {
    return NextResponse.json({ error: "`query` must be a non-empty string." }, { status: 400 });
  }

  const candidates = await searchStudioBrollCandidates({
    mode: body.mode as "proof" | "meme" | "hook_graphic" | "ai_image" | "ai_video",
    query: body.query,
    companyId: resolveCompanyConfig(body.companyId)?.id,
    sourceUrl: typeof body.sourceUrl === "string" ? body.sourceUrl : undefined,
  });

  return NextResponse.json({ candidates });
}

export const POST = auditedOperatorRoute(post);
