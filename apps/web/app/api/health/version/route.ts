import { NextRequest, NextResponse } from "next/server";

import { getDeployVersion, type DeployVersion } from "@/lib/deployVersion";
import { resolveOpenAIUsageBudgetConfig } from "@/lib/_node/openaiUsageBudgetConfig";
import { productionWorkerBaseUrl } from "@/lib/productionWorkerProxy";
import { WORKER_PROXY_TOKEN_HEADER } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function readWorkerVersion(base: string): Promise<DeployVersion | null> {
  const headers = new Headers();
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (token) headers.set(WORKER_PROXY_TOKEN_HEADER, token);
  try {
    const response = await fetch(`${base}/api/health/version?local=1`, {
      cache: "no-store",
      headers,
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) return null;
    const payload = await response.json() as { current?: DeployVersion };
    return payload.current ?? null;
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  const current = await getDeployVersion();
  const base = request.nextUrl.searchParams.get("local") === "1" ? null : productionWorkerBaseUrl();
  const worker = base ? await readWorkerVersion(base) : null;
  const aligned = worker
    ? current.sha !== "unknown" && worker.sha !== "unknown" && current.sha === worker.sha
    : null;
  return NextResponse.json({
    ok: true,
    current,
    worker,
    aligned,
    // Numeric limits are safe to expose and let smoke prove the running
    // process actually loaded finite production budgets. No keys are returned.
    openAIUsageBudget: resolveOpenAIUsageBudgetConfig(),
  }, {
    headers: { "Cache-Control": "no-store" },
  });
}
