import { NextRequest, NextResponse } from "next/server";
import {
  defaultDapitalBatchParams,
  listDapitalBatchRuns,
  normalizeDapitalBatchParams,
  readDapitalBatchRun,
  startDapitalBatchRun,
} from "@/lib/dapitalClientBatch";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const runId = request.nextUrl.searchParams.get("runId");
  try {
    if (runId) {
      return NextResponse.json({ ok: true, run: await readDapitalBatchRun(runId) });
    }
    return NextResponse.json({
      ok: true,
      defaults: defaultDapitalBatchParams(),
      runs: (await listDapitalBatchRuns()).slice(0, 10),
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to read Dapital batch status." },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const params = normalizeDapitalBatchParams(body);
    const run = await startDapitalBatchRun(params);
    return NextResponse.json({ ok: true, run });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to start Dapital batch." },
      { status: 400 },
    );
  }
}
