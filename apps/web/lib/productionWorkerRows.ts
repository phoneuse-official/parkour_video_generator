export type VideoWorkerStatus = "checking" | "online" | "offline";

export type ProductionWorkerStatus = {
  count: number;
  runtime: "sqlite" | "json-fallback" | "unknown";
  starting?: boolean;
  error?: string;
};

export type WorkerRow = {
  name: string;
  status: string;
  detail: string;
};

type ProductionJobStatus = { id?: string; status?: string } | null;

export function buildWorkerRows(
  job: ProductionJobStatus,
  videoWorkerStatus: VideoWorkerStatus = "checking",
  productionWorkerStatus: ProductionWorkerStatus = { count: 0, runtime: "unknown" },
): WorkerRow[] {
  const productionStatus = job?.status === "running" ? "running" : job?.status ?? "idle";
  const videoWorker = videoWorkerStatus === "online"
    ? {
        name: "Video worker",
        status: "online",
        detail: "Python Remix video worker is reachable at http://127.0.0.1:8789. Its job queue is separate from Daily100.",
      }
    : videoWorkerStatus === "offline"
      ? {
          name: "Video worker",
          status: "offline",
          detail: "Start the Python video worker when source-video remix jobs are needed.",
        }
      : {
          name: "Video worker",
          status: "checking",
          detail: "Checking Python Remix video worker at http://127.0.0.1:8789.",
        };

  return [
    { name: "Web app", status: "online", detail: "Next.js console is running." },
    {
      name: "Daily100 queue",
      status: productionStatus,
      detail: job?.status === "running"
        ? "Daily100 has queued work."
        : "Use Start Daily100 to create source, script, prepare, render, and upload tasks.",
    },
    {
      name: "Production workers",
      status: productionWorkerStatus.error
        ? "status error"
        : productionWorkerStatus.runtime === "json-fallback"
          ? job?.status === "running" ? "legacy runner" : "worker unavailable"
          : productionWorkerStatus.count > 0
            ? `${productionWorkerStatus.count} active`
            : productionWorkerStatus.starting ? "starting" : "0 active",
      detail: productionWorkerStatus.error
        ? `Production worker status check failed: ${productionWorkerStatus.error}`
        : productionWorkerStatus.runtime === "json-fallback"
          ? job?.status === "running"
            ? "Daily100 is using the legacy web-process runner because this server is below the sqlite worker runtime requirement."
            : "Production workers require Node 22.5+ with node:sqlite. Set PARKOURFORGE_NODE or use a compatible Node runtime before starting the worker pipeline."
          : productionWorkerStatus.count > 0
            ? `${productionWorkerStatus.count} worker process${productionWorkerStatus.count === 1 ? "" : "es"} processing Daily100 queue stages.`
            : productionWorkerStatus.starting
              ? "Production worker start was requested. Waiting for the first heartbeat."
              : job?.status === "running"
                ? "Queue is running but no production workers have heartbeated yet."
                : "Production workers start with the local production runner.",
    },
    videoWorker,
  ];
}
