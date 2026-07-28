"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, OctagonX, Pause, Play } from "lucide-react";

import { BatchStatusRack, type BatchRackItem } from "@/components/jobs/batch-status-rack";
import { useT } from "@/lib/i18n";

type RunItem = { number: number; angle?: string };
type RunOutput = { number: number; status?: string; error?: string };
type BatchRun = {
  runId: string;
  status: string;
  stage?: string;
  createdAt?: string;
  schedulerTaskId?: string;
  params?: { limit?: number };
  items?: RunItem[];
  outputs?: RunOutput[];
  logTail?: string;
};
type BrandState = { clientId: string; runs: BatchRun[] };

const BRANDS = ["dapital", "cluely"] as const;

/** Live per-item states from the run manifest. The incremental result
 * manifest marks finished numbers done/failed while the batch runs; the first
 * unresolved number of a running batch is the one on the renderer. Items a
 * cancelled or failed run never reached are shown paused, not failed — only
 * a per-item error is a real failure. */
function rackItems(run: BatchRun): BatchRackItem[] {
  const byNumber = new Map<number, RunOutput>();
  for (const output of run.outputs ?? []) {
    if (typeof output.number === "number") byNumber.set(output.number, output);
  }
  let runningAssigned = false;
  return (run.items ?? []).map((item) => {
    const out = byNumber.get(item.number);
    let status: BatchRackItem["status"];
    if (out?.status === "done" || out?.status === "cached") status = "done";
    else if (out?.status === "failed" || out?.error) status = "failed";
    else if (run.status === "running" && !runningAssigned) {
      status = "running";
      runningAssigned = true;
    } else if (run.status === "running" || run.status === "queued") status = "queued";
    else status = "paused";
    return { n: item.number, status, label: item.angle };
  });
}

function itemDetail(run: BatchRun, n: number): { angle?: string; error?: string; status: string } {
  const item = (run.items ?? []).find((entry) => entry.number === n);
  const out = (run.outputs ?? []).find((entry) => entry.number === n);
  const status = out?.status === "done" || out?.status === "cached"
    ? "done"
    : out?.status === "failed" || out?.error
      ? "failed"
      : run.status;
  return { angle: item?.angle, error: out?.error, status };
}

function runTimeLabel(runId: string): string {
  const match = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/.exec(runId);
  if (!match) return runId;
  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}`;
}

const statusChip: Record<string, string> = {
  running: "border-[#667CF3]/40 text-[#C8D0FF] [.light_&]:text-[#4E63C6]",
  queued: "border-border/70 text-muted-foreground",
  paused: "border-border/70 text-muted-foreground",
  completed: "border-[#35B982]/40 text-[#8BDDB8] [.light_&]:text-[#167A53]",
  failed: "border-[#E66A73]/40 text-[#F5A0A6] [.light_&]:text-[#B53A45]",
  cancelled: "border-border/70 text-muted-foreground",
};

export function ExclusiveBatchesPanel() {
  const t = useT();
  const [brands, setBrands] = useState<BrandState[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Record<string, number | undefined>>({});
  const [acting, setActing] = useState<string | null>(null);

  const load = useCallback(async () => {
    const next: BrandState[] = [];
    for (const clientId of BRANDS) {
      try {
        const response = await fetch(`/api/clients/${clientId}/batch`, { cache: "no-store" });
        const payload = await response.json().catch(() => null) as { runs?: BatchRun[] } | null;
        if (response.ok && Array.isArray(payload?.runs)) {
          next.push({ clientId, runs: payload.runs.slice(0, 5) });
        }
      } catch {
        // brand temporarily unreachable — keep whatever we had
      }
    }
    setBrands((previous) => (next.length > 0 ? next : previous));
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const schedulerAction = useCallback(async (run: BatchRun, action: "pause" | "resume" | "cancel") => {
    if (!run.schedulerTaskId) return;
    if (action === "cancel" && !window.confirm(t("Cancel this batch? Unrendered scripts return to the pool."))) return;
    setActing(run.runId);
    try {
      await fetch("/api/scheduler", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId: run.schedulerTaskId, action }),
      });
      await load();
    } finally {
      setActing(null);
    }
  }, [load, t]);

  if (loading && brands.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-[14px] border border-border/60 px-3 py-3 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {t("Loading client batches…")}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {brands.map((brand) => (
        <div key={brand.clientId} className="space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {brand.clientId === "dapital" ? "Dapital" : "Cluely"}
          </h3>
          {brand.runs.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("No recent batches.")}</p>
          ) : (
            brand.runs.map((run) => {
              const items = rackItems(run);
              const done = items.filter((item) => item.status === "done").length;
              const failed = items.filter((item) => item.status === "failed").length;
              const selectedNumber = selected[run.runId];
              const detail = selectedNumber !== undefined ? itemDetail(run, selectedNumber) : null;
              const controllable = run.schedulerTaskId &&
                (run.status === "running" || run.status === "queued" || run.status === "paused");
              const logLines = (run.logTail ?? "").trim().split("\n").filter(Boolean).slice(-3);
              return (
                <div key={run.runId} className="rounded-[14px] border border-white/[0.08] p-3 [.light_&]:border-black/[0.08]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium tabular-nums">{runTimeLabel(run.runId)}</span>
                    <span className="flex items-center gap-2">
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {t("{completed}/{total} complete", { completed: done, total: items.length || run.params?.limit || 0 })}
                        {failed > 0 ? ` · ${t("{n} failed", { n: failed })}` : ""}
                      </span>
                      {controllable ? (
                        <span className="flex items-center gap-1">
                          {run.status === "paused" ? (
                            <button type="button" disabled={acting === run.runId} onClick={() => void schedulerAction(run, "resume")} data-spatial-control data-spatial-button="glass" className="inline-flex h-7 items-center gap-1 px-2 text-[11px] disabled:opacity-50" title={t("Resume")}>
                              <Play className="h-3 w-3" />{t("Resume")}
                            </button>
                          ) : (
                            <button type="button" disabled={acting === run.runId || run.status !== "queued"} onClick={() => void schedulerAction(run, "pause")} data-spatial-control data-spatial-button="glass" className="inline-flex h-7 items-center gap-1 px-2 text-[11px] disabled:opacity-50" title={run.status === "running" ? t("A running batch cannot pause mid-render.") : t("Pause")}>
                              <Pause className="h-3 w-3" />{t("Pause")}
                            </button>
                          )}
                          <button type="button" disabled={acting === run.runId} onClick={() => void schedulerAction(run, "cancel")} data-spatial-control data-spatial-button="glass" className="inline-flex h-7 items-center gap-1 px-2 text-[11px] text-[#F5A0A6] disabled:opacity-50 [.light_&]:text-[#B53A45]" title={t("Cancel")}>
                            <OctagonX className="h-3 w-3" />{t("Cancel")}
                          </button>
                        </span>
                      ) : null}
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] capitalize ${statusChip[run.status] ?? "border-border/70 text-muted-foreground"}`}>
                        {t(run.status)}
                      </span>
                    </span>
                  </div>
                  {items.length > 0 ? (
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.07] [.light_&]:bg-black/[0.07]">
                      <div className="h-full rounded-full bg-[#35B982] transition-[width]" style={{ width: `${Math.round((done / items.length) * 100)}%` }} />
                    </div>
                  ) : null}
                  <BatchStatusRack
                    className="mt-2 border-white/[0.06] [.light_&]:border-black/[0.06]"
                    ariaLabel={t("{title} variant status map", { title: run.runId })}
                    items={items}
                    selected={selectedNumber}
                    onSelect={(n) => setSelected((current) => ({
                      ...current,
                      [run.runId]: current[run.runId] === n ? undefined : n,
                    }))}
                  />
                  {detail ? (
                    <div className="mt-2 rounded-[10px] border border-white/[0.08] px-3 py-2 text-xs [.light_&]:border-black/[0.08]">
                      <p className="font-medium tabular-nums">
                        #{selectedNumber} · <span className="capitalize">{t(detail.status)}</span>
                        {detail.angle ? <span className="ml-2 font-normal text-muted-foreground">{detail.angle}</span> : null}
                      </p>
                      {detail.error ? (
                        <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-4 text-[#F5A0A6] [.light_&]:text-[#B53A45]">{detail.error}</p>
                      ) : (
                        <p className="mt-1 text-[11px] text-muted-foreground">{t("No error recorded for this item.")}</p>
                      )}
                    </div>
                  ) : null}
                  {(run.status === "failed" || run.status === "cancelled") && logLines.length > 0 ? (
                    <details className="mt-2 text-[11px] text-muted-foreground">
                      <summary className="cursor-pointer select-none">{t("Last log lines")}</summary>
                      <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words rounded-[8px] border border-white/[0.06] p-2 leading-4 [.light_&]:border-black/[0.06]">{logLines.join("\n")}</pre>
                    </details>
                  ) : null}
                </div>
              );
            })
          )}
          <p className="text-[11px] leading-4 text-muted-foreground">
            {t("Unrendered scripts from cancelled or failed batches are re-queued automatically until the daily target is delivered.")}
          </p>
        </div>
      ))}
    </div>
  );
}
