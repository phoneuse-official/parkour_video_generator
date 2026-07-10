import { NextResponse } from "next/server";

import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import {
  preflightStudioMedia,
  type StudioMediaPreflightItem,
} from "@/lib/studioMediaPreflight";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseItems(value: unknown): StudioMediaPreflightItem[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as Record<string, unknown>;
    const lineNumber = Number(record.lineNumber);
    const url = typeof record.url === "string" ? record.url.trim() : "";
    const mediaType = record.mediaType === "gif" || record.mediaType === "video"
      ? record.mediaType
      : "image";
    if (!Number.isFinite(lineNumber) || lineNumber <= 0 || !url) {
      return [];
    }
    return [{
      lineNumber: Math.floor(lineNumber),
      url,
      mediaType,
      title: typeof record.title === "string" ? record.title : undefined,
    }];
  });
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
  let body: { selectedBrolls?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  const selectedBrolls = parseItems(body.selectedBrolls);
  const result = await preflightStudioMedia(selectedBrolls);
  return NextResponse.json(result, { status: result.ok ? 200 : 422 });
}

export const POST = auditedOperatorRoute(post);
