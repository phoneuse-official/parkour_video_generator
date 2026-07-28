"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { BatchStatusRack, type BatchRackItem } from "@/components/jobs/batch-status-rack";
import { useT } from "@/lib/i18n";

type RunItem = { number: number; angle?: string };
type RunOutput = { number: number; status?: string };
type BatchRun = {
  runId: string;
  status: string;
  stage?: string;
  createdAt?: string;
  params?: { limit?: number };
  items?: RunItem[];
  outputs?: RunOutput[];
};
type BrandState = { clientId: string; runs: BatchRun[] };

const BRANDS = ["dapital", "cluely"] as const;

/** Live per-item states from the run manifest: outputs carry done/failed as
 * the batch writes its incremental result manifest; while the run is live the
 * first unresolved number is the one on the renderer. */
function rackItems(run: BatchRun): BatchRackItem[] {
  const byNumber = new Map<number, string>();
  for (const output of run.outputs ?? []) {
    if (typeof output.number === "number" && output.status) byNumber.set(output.number, output.status);
  }
  const live = run.status === "running" || run.status === "queued";
  let runningAssigned = false;
  return (run.items ?? []).map((item) => {
    const out = byNumber.get(item.number);
    let status: BatchRackItem["status"];
    if (out === "done" || out === "cached") status = "done";
    else if (out === "failed") status = "failed";
    else if (live && !runningAssigned && run.status === "running") {
      status = "running";
      runningAssigned = true;
    } else status = live ? "queued" : "failed";
    return { n: item.number, status, label: item.angle };
  });
}

function runTimeLabel(runId: string): string {
  const match = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/.exec(runId);
  if (!match) return runId;
  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}`;
}

const statusChip: Record<string, string> = {
  running: "border-[#667CF3]/40 text-[#C8D0FF] [.light_&]:text-[#4E63C6]",
  queued: "border-border/70 text-muted-foreground",
  completed: "border-[#35B982]/40 text-[#8BDDB8] [.light_&]:text-[#167A53]",
  failed: "border-[#E66A73]/40 text-[#F5A0A6] [.light_&]:text-[#B53A45]",
  cancelled: "border-border/70 text-muted-foreground",
};

export function ExclusiveBatchesPanel() {
  const t = useT();
  const [brands, setBrands] = useState<BrandState[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const next: BrandState[] = [];
    for (const clientId of BRANDS) {
      try {
        const response = await fetch(`/api/clients/${clientId}/batch`, { cache: "no-store" });
        const payload = await response.json().catch(() => null) as { runs?: BatchRun[] } | null;
        if (response.ok && Array.isArray(payload?.runs)) {
          next.push({ clientId, runs: payload.runs.slice(0, 6) });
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
              return (
                <div key={run.runId} className="rounded-[14px] border border-white/[0.08] p-3 [.light_&]:border-black/[0.08]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium tabular-nums">{runTimeLabel(run.runId)}</span>
                    <span className="flex items-center gap-2">
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {t("{completed}/{total} complete", { completed: done, total: items.length || run.params?.limit || 0 })}
                        {failed > 0 ? ` · ${t("{n} failed", { n: failed })}` : ""}
                      </span>
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] capitalize ${statusChip[run.status] ?? "border-border/70 text-muted-foreground"}`}>
                        {t(run.status)}
                      </span>
                    </span>
                  </div>
                  {items.length > 0 ? (
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.07] [.light_&]:bg-black/[0.07]">
                      <div
                        className="h-full rounded-full bg-[#35B982] transition-[width]"
                        style={{ width: `${Math.round((done / items.length) * 100)}%` }}
                      />
                    </div>
                  ) : null}
                  <BatchStatusRack
                    className="mt-2 border-white/[0.06] [.light_&]:border-black/[0.06]"
                    ariaLabel={t("{title} variant status map", { title: run.runId })}
                    items={items}
                  />
                </div>
              );
            })
          )}
        </div>
      ))}
    </div>
  );
}
