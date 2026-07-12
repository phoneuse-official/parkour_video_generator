import { NextRequest, NextResponse } from "next/server";
import {
  defaultDapitalBatchParams,
  ExclusiveBatchInventoryError,
  getClientBatchInventory,
  listDapitalBatchRuns,
  normalizeDapitalBatchParams,
  readDapitalBatchRun,
  startClientBatchRun,
  startDapitalBatchRun,
} from "@/lib/dapitalClientBatch";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Batch runs spawn the render CLI on the serving box — proxy to the VPS. */
async function proxyIfRemote(request: NextRequest): Promise<Response | null> {
  const proxied = await proxyToProductionWorker(request, "/api/clients/dapital/batch");
  if (proxied) {
    return proxied;
  }
  return requireWorkerProxyAuthForLocalFallback(request);
}

export async function GET(request: NextRequest) {
  const remote = await proxyIfRemote(request);
  if (remote) {
    return remote;
  }
  const runId = request.nextUrl.searchParams.get("runId");
  try {
    if (runId) {
      return NextResponse.json({ ok: true, run: await readDapitalBatchRun(runId) });
    }
    return NextResponse.json({
      ok: true,
      defaults: defaultDapitalBatchParams(),
      inventory: await getClientBatchInventory("dapital"),
      runs: (await listDapitalBatchRuns()).slice(0, 10),
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to read Dapital batch status." },
      { status: 500 },
    );
  }
}

async function post(request: NextRequest) {
  const remote = await proxyIfRemote(request);
  if (remote) {
    return remote;
  }
  try {
    const body = await request.json().catch(() => ({}));
    const params = normalizeDapitalBatchParams(body);
    const requestKey = request.headers.get("idempotency-key")?.trim();
    const run = requestKey && /^[a-zA-Z0-9._:-]{8,120}$/.test(requestKey)
      ? await startClientBatchRun({ ...params, clientId: "dapital" }, { requestKey })
      : await startDapitalBatchRun(params);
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
      { ok: false, error: error instanceof Error ? error.message : "Failed to start Dapital batch." },
      { status: 400 },
    );
  }
}

export const POST = auditedOperatorRoute(post);
