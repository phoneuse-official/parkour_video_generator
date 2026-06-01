import { CheckCircle2, CircleDashed } from "lucide-react";
import type { ProductionJobClient } from "@/components/production/production-controls";

export type VideoWorkerStatus = "checking" | "online" | "offline";
export type ProductionWorkerStatus = {
  count: number;
  runtime: "sqlite" | "json-fallback" | "unknown";
};

type WorkerRow = {
  name: string;
  status: string;
  detail: string;
};

export function buildWorkerRows(
  job: ProductionJobClient | null,
  videoWorkerStatus: VideoWorkerStatus = "checking",
  productionWorkerStatus: ProductionWorkerStatus = { count: 0, runtime: "unknown" },
): WorkerRow[] {
  const productionStatus =
    job?.status === "running"
      ? "running"
      : job?.status
        ? job.status
        : "idle";
  const videoWorker =
    videoWorkerStatus === "online"
      ? {
          name: "Video worker",
          status: "online",
          detail: "Python video worker is reachable at http://127.0.0.1:8789.",
        }
      : videoWorkerStatus === "offline"
        ? {
            name: "Video worker",
            status: "offline",
            detail: "Run `pnpm run dev` to start web + worker, or `pnpm run worker:dev` if the web app is already running.",
          }
        : {
            name: "Video worker",
            status: "checking",
            detail: "Checking Python video worker at http://127.0.0.1:8789.",
          };

  return [
    {
      name: "Web app",
      status: "online",
      detail: "Next.js console is running.",
    },
    {
      name: "Production queue",
      status: productionStatus,
      detail:
        job?.status === "running"
          ? "Daily100 has queued work. Start `pnpm production:worker` if no worker is processing it."
          : "Use Start Daily100 to create source, script, prepare, render, and upload tasks.",
    },
    {
      name: "Production workers",
      status:
        productionWorkerStatus.runtime === "json-fallback"
          ? "fallback"
          : productionWorkerStatus.count > 0
            ? `${productionWorkerStatus.count} active`
            : "0 active",
      detail:
        productionWorkerStatus.runtime === "json-fallback"
          ? "Daily100 is running inside the web process because this server is below Node 22.5. Restart `pnpm run dev` after the new runner update."
          : productionWorkerStatus.count > 0
            ? `${productionWorkerStatus.count} worker process${productionWorkerStatus.count === 1 ? "" : "es"} processing Daily100 queue stages.`
            : job?.status === "running"
              ? "Queue is running but no production workers have heartbeated yet. Start `pnpm production:worker` or restart `pnpm run dev`."
              : "Production workers start automatically with `pnpm run dev` when Node 22.5+ is available.",
    },
    videoWorker,
  ];
}

export function WorkerStatus({
  job,
  videoWorkerStatus = "checking",
  productionWorkerStatus,
}: {
  job?: ProductionJobClient | null;
  videoWorkerStatus?: VideoWorkerStatus;
  productionWorkerStatus?: ProductionWorkerStatus;
}) {
  const workers = buildWorkerRows(job ?? null, videoWorkerStatus, productionWorkerStatus);
  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <h2 className="text-base font-semibold">Workers</h2>
      <div className="mt-4 grid gap-3">
        {workers.map((worker) => {
          const online =
            worker.status === "online" ||
            worker.status === "running" ||
            worker.status.endsWith("active");
          return (
            <div
              key={worker.name}
              className="flex items-start gap-3 rounded-lg bg-background p-3"
            >
              {online ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 text-green-400" />
              ) : (
                <CircleDashed className="mt-0.5 h-4 w-4 text-muted-foreground" />
              )}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold">{worker.name}</h3>
                  <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                    {worker.status}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">{worker.detail}</p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
