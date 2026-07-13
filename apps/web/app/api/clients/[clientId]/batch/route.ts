import { NextRequest, NextResponse } from "next/server";
import {
  defaultClientBatchParams,
  ExclusiveBatchInventoryError,
  getClientBatchInventory,
  isExclusiveBatchClientId,
  listClientBatchRuns,
  normalizeClientBatchParams,
  readClientBatchRun,
  startClientBatchRun,
} from "@/lib/dapitalClientBatch";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";
import { requireExclusiveBatchRequestKey } from "@/lib/exclusiveBatchRequestKey";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ clientId: string }>;
};

async function resolveClientId(context: RouteContext) {
  const { clientId } = await context.params;
  if (!isExclusiveBatchClientId(clientId)) {
    throw new Error(`Unsupported exclusive client: ${clientId}`);
  }
  return clientId;
}

/** Batch runs spawn the render CLI on the box that serves this route — on
 * Vercel that box is a lambda with no repo/ffmpeg, so proxy to the VPS. */
async function proxyIfRemote(request: NextRequest, context: RouteContext): Promise<Response | null> {
  const { clientId } = await context.params;
  const proxied = await proxyToProductionWorker(request, `/api/clients/${clientId}/batch`);
  if (proxied) {
    return proxied;
  }
  return requireWorkerProxyAuthForLocalFallback(request);
}

export async function GET(request: NextRequest, context: RouteContext) {
  const remote = await proxyIfRemote(request, context);
  if (remote) {
    return remote;
  }
  try {
    const clientId = await resolveClientId(context);
    const runId = request.nextUrl.searchParams.get("runId");
    if (runId) {
      return NextResponse.json({ ok: true, run: await readClientBatchRun(clientId, runId) });
    }
    return NextResponse.json({
      ok: true,
      defaults: defaultClientBatchParams(clientId),
      inventory: await getClientBatchInventory(clientId),
      runs: (await listClientBatchRuns(clientId)).slice(0, 10),
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to read exclusive client batch status." },
      { status: 500 },
    );
  }
}

async function post(request: NextRequest, context: RouteContext) {
  const remote = await proxyIfRemote(request, context);
  if (remote) {
    return remote;
  }
  try {
    const clientId = await resolveClientId(context);
    const body = await request.json().catch(() => ({}));
    const params = normalizeClientBatchParams(clientId, body);
    const requestKey = requireExclusiveBatchRequestKey(request.headers.get("idempotency-key"));
    const run = await startClientBatchRun(params, {
      requestKey,
    });
    return NextResponse.json({ ok: true, run });
  } catch (error) {
    if (error instanceof ExclusiveBatchInventoryError) {
      return NextResponse.json({
        ok: false,
        code: error.code,
        error: error.message,
        requested: error.requested,
        inventory: error.inventory,
      }, { status: 409 });
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to start exclusive client batch." },
      { status: 400 },
    );
  }
}

export const POST = auditedOperatorRoute(post);
