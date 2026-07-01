import { NextRequest, NextResponse } from "next/server";
import {
  defaultClientBatchParams,
  isExclusiveBatchClientId,
  listClientBatchRuns,
  normalizeClientBatchParams,
  readClientBatchRun,
  startClientBatchRun,
} from "@/lib/dapitalClientBatch";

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

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const clientId = await resolveClientId(context);
    const runId = request.nextUrl.searchParams.get("runId");
    if (runId) {
      return NextResponse.json({ ok: true, run: await readClientBatchRun(clientId, runId) });
    }
    return NextResponse.json({
      ok: true,
      defaults: defaultClientBatchParams(clientId),
      runs: (await listClientBatchRuns(clientId)).slice(0, 10),
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to read exclusive client batch status." },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const clientId = await resolveClientId(context);
    const body = await request.json().catch(() => ({}));
    const params = normalizeClientBatchParams(clientId, body);
    const run = await startClientBatchRun(params);
    return NextResponse.json({ ok: true, run });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to start exclusive client batch." },
      { status: 400 },
    );
  }
}
