"use client";

import Link from "next/link";
import { AlertTriangle, Boxes, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { useT } from "@/lib/i18n";

type WorkloadLane = {
  id: "remix" | "exclusive" | "production";
  label: string;
  status: "running" | "queued" | "idle" | "review";
  total: number;
  completed: number;
  waiting: number;
  running: number;
  failed: number;
  detail: string;
};

const laneHrefs: Record<WorkloadLane["id"], string> = {
  remix: "/jobs#remix-jobs",
  exclusive: "/create?mode=exclusive",
  production: "/create?mode=production",
};

const fallbackLanes: WorkloadLane[] = [
  { id: "remix", label: "Remix", status: "idle", total: 0, completed: 0, waiting: 0, running: 0, failed: 0, detail: "Open Remix jobs" },
  { id: "exclusive", label: "Exclusive", status: "idle", total: 0, completed: 0, waiting: 0, running: 0, failed: 0, detail: "Open client batches" },
  { id: "production", label: "Production", status: "idle", total: 0, completed: 0, waiting: 0, running: 0, failed: 0, detail: "Open automation queue" },
];

export function GlobalJobsOverview() {
  const t = useT();
  const [lanes, setLanes] = useState<WorkloadLane[]>(fallbackLanes);
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const response = await fetch("/api/command-center/overview", { cache: "no-store" });
      const payload = await response.json().catch(() => null) as { workload?: { lanes?: WorkloadLane[] } } | null;
      if (!response.ok || !Array.isArray(payload?.workload?.lanes)) throw new Error("jobs unavailable");
      setLanes(payload.workload.lanes);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <section aria-labelledby="global-jobs-heading">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 id="global-jobs-heading" className="text-sm font-semibold">{t("All work")}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{t("Remix, client batches, and automation in one place.")}</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={refreshing} data-spatial-control data-spatial-button="glass" className="inline-flex h-9 items-center gap-2 px-3 text-xs font-medium disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
          {t("Refresh")}
        </button>
      </div>
      {error && (
        <div className="mb-3 flex items-center gap-2 rounded-[12px] border border-amber-500/25 bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-200 [.light_&]:text-[#956C12]">
          <AlertTriangle className="h-3.5 w-3.5" />
          {t("Live totals are unavailable; job shortcuts still work.")}
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-3">
        {lanes.map((lane) => (
          <Link key={lane.id} href={laneHrefs[lane.id]} data-spatial-surface="content" data-spatial-lift className="rounded-[18px] border border-white/[0.1] p-4 [.light_&]:border-black/[0.1]">
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2 text-sm font-semibold"><Boxes className="h-4 w-4 text-[#9FACFF] [.light_&]:text-[#4E63C6]" />{t(lane.label)}</span>
              <span className="rounded-full border border-border/70 px-2 py-1 text-[11px] capitalize text-muted-foreground">{t(lane.status)}</span>
            </div>
            <p className="mt-4 text-2xl font-semibold tabular-nums">{lane.running + lane.waiting}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t("{running} running · {waiting} queued · {failed} failed", { running: lane.running, waiting: lane.waiting, failed: lane.failed })}</p>
            <p className="mt-3 line-clamp-2 text-xs leading-5 text-muted-foreground">{t(lane.detail)}</p>
          </Link>
        ))}
      </div>
    </section>
  );
}
