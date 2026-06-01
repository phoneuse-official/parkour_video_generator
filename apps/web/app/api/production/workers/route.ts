import { createRequire } from "node:module";

import { readActiveProductionWorkers } from "@/lib/productionWorkerHeartbeat";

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

export async function GET() {
  const workers = readActiveProductionWorkers();
  return Response.json({
    count: workers.length,
    runtime: detectQueueRuntime(),
    workers,
  });
}
