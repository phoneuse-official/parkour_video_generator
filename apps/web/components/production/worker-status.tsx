"use client";

import { CheckCircle2, CircleDashed } from "lucide-react";
import type { ProductionJobClient } from "@/components/production/production-controls";
import { useLanguage, useT } from "@/lib/i18n";
import {
  buildWorkerRows,
  type ProductionWorkerStatus,
  type VideoWorkerStatus,
  type WorkerRow,
} from "@/lib/productionWorkerRows";

export type { ProductionWorkerStatus, VideoWorkerStatus } from "@/lib/productionWorkerRows";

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
  const { lang } = useLanguage();
  const normalizedProductionWorkerStatus = productionWorkerStatus ?? { count: 0, runtime: "unknown" as const };
  const workers = buildWorkerRows(job ?? null, videoWorkerStatus, normalizedProductionWorkerStatus);
  const statusLabel = (status: string) => {
    const activeMatch = status.match(/^(\d+) active$/);
    if (activeMatch) return t("{n} active", { n: activeMatch[1] ?? "0" });
    return t(status);
  };
  const detailLabel = (worker: WorkerRow) => {
    if (lang === "zh" && worker.name === "Production workers" && normalizedProductionWorkerStatus.error) {
      return t("Production worker status check failed. Use Refresh after checking the server logs.");
    }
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
