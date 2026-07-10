import { createRequire } from "node:module";

import {
  productionWorkerBaseUrlForRequest,
  productionWorkerStartAccessError,
  startProductionWorkerProcess,
} from "@/lib/productionWorkerLauncher";
import { readActiveProductionWorkers } from "@/lib/productionWorkerHeartbeat";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type QueueRuntime = "sqlite" | "json-fallback";

function detectQueueRuntime(): QueueRuntime {
  try {
    const sqliteModule =
      (process as unknown as { getBuiltinModule?: (id: string) => unknown })
        .getBuiltinModule?.("node:sqlite") ??
      createRequire(import.meta.url)("node:sqlite");
    const hasDatabaseSync =
      Boolean((sqliteModule as { DatabaseSync?: unknown } | undefined)?.DatabaseSync);
    return hasDatabaseSync ? "sqlite" : "json-fallback";
  } catch {
    return "json-fallback";
  }
}

export async function GET(req: Request) {
  const proxied = await proxyToProductionWorker(req, "/api/production/workers");
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }

  const workers = readActiveProductionWorkers();
  return Response.json({
    count: workers.length,
    runtime: detectQueueRuntime(),
    workers,
  });
}

async function post(req: Request) {
  const proxied = await proxyToProductionWorker(req, "/api/production/workers");
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }

  const accessError = productionWorkerStartAccessError(req);
  if (accessError) {
    return Response.json({ error: accessError }, { status: 403 });
  }

  const runtime = detectQueueRuntime();
  if (runtime !== "sqlite") {
    return Response.json(
      {
        error: "Production workers require Node 22.5+ with node:sqlite. Use `pnpm dev` with PARKOURFORGE_NODE set to a compatible Node binary.",
        runtime,
      },
      { status: 409 },
    );
  }

  const workers = readActiveProductionWorkers();
  if (workers.length > 0) {
    return Response.json({
      started: false,
      alreadyRunning: true,
      count: workers.length,
      runtime,
      workers,
    });
  }

  try {
    const started = startProductionWorkerProcess({
      baseUrl: productionWorkerBaseUrlForRequest(req),
    });
    return Response.json({
      started: true,
      pid: started.pid,
      command: started.command,
      count: 0,
      runtime,
      message: "Production worker started. Waiting for heartbeat...",
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error), runtime },
      { status: 500 },
    );
  }
}

export const POST = auditedOperatorRoute(post);
