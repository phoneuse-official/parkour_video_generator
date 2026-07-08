"use client";

import { CheckCircle2, CircleDashed } from "lucide-react";
import type { ProductionJobClient } from "@/components/production/production-controls";
import { useT } from "@/lib/i18n";

export type VideoWorkerStatus = "checking" | "online" | "offline";
export type ProductionWorkerStatus = {
  count: number;
  runtime: "sqlite" | "json-fallback" | "unknown";
  starting?: boolean;
  error?: string;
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
    {
      name: "Web app",
      status: "online",
      detail: "Next.js console is running.",
    },
    {
      name: "Daily100 queue",
      status: productionStatus,
      detail:
        job?.status === "running"
          ? "Daily100 has queued work."
          : "Use Start Daily100 to create source, script, prepare, render, and upload tasks.",
    },
    {
      name: "Production workers",
      status:
        productionWorkerStatus.error
          ? "status error"
          : productionWorkerStatus.runtime === "json-fallback"
            ? job?.status === "running"
              ? "legacy runner"
              : "worker unavailable"
            : productionWorkerStatus.count > 0
              ? `${productionWorkerStatus.count} active`
              : productionWorkerStatus.starting
                ? "starting"
                : "0 active",
      detail:
        productionWorkerStatus.error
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

export function WorkerStatus({
  job,
  videoWorkerStatus = "checking",
  productionWorkerStatus,
}: {
  job?: ProductionJobClient | null;
  videoWorkerStatus?: VideoWorkerStatus;
  productionWorkerStatus?: ProductionWorkerStatus;
}) {
  const t = useT();
  const normalizedProductionWorkerStatus = productionWorkerStatus ?? { count: 0, runtime: "unknown" as const };
  const workers = buildWorkerRows(job ?? null, videoWorkerStatus, normalizedProductionWorkerStatus);
  const statusLabel = (status: string) => {
    const activeMatch = status.match(/^(\d+) active$/);
    if (activeMatch) return t("{n} active", { n: activeMatch[1] ?? "0" });
    return t(status);
  };
  const detailLabel = (worker: WorkerRow) => {
    if (worker.name === "Production workers" && normalizedProductionWorkerStatus.count > 0 && normalizedProductionWorkerStatus.runtime !== "json-fallback") {
      return t("{n} worker process processing Daily100 queue stages.", {
        n: normalizedProductionWorkerStatus.count,
      });
    }
    return t(worker.detail);
  };
  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <h2 className="text-base font-semibold">{t("Daily100 and service workers")}</h2>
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
                  <h3 className="text-sm font-semibold">{t(worker.name)}</h3>
                  <span className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                    {statusLabel(worker.status)}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">{detailLabel(worker)}</p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
