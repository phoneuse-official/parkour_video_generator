"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { useT } from "@/lib/i18n";

type Daily100Job = {
  id?: string;
  companyId?: string;
  status?: string;
  targetCount?: number;
  completedCount?: number;
  renderedCount?: number;
  uploadedCount?: number;
  queueDepths?: Record<string, number>;
  lastMessage?: string;
} | null;

const STAGE_ORDER = ["source", "script", "prepare", "render", "repair", "upload"] as const;

export function ProductionLanePanel() {
  const t = useT();
  const [job, setJob] = useState<Daily100Job>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/production/daily100", { cache: "no-store" });
      const payload = await response.json().catch(() => null) as { job?: Daily100Job } | Daily100Job;
      if (!response.ok) throw new Error("production unavailable");
      const next = (payload && typeof payload === "object" && "job" in payload)
        ? (payload as { job?: Daily100Job }).job ?? null
        : payload as Daily100Job;
      setJob(next);
      setUnavailable(false);
    } catch {
      setUnavailable(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-[14px] border border-border/60 px-3 py-3 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {t("Loading production queue…")}
      </div>
    );
  }
  if (unavailable) {
    return <p className="text-xs text-muted-foreground">{t("Production queue is unavailable right now.")}</p>;
  }
  if (!job) {
    return <p className="text-xs text-muted-foreground">{t("No production job is running.")}</p>;
  }

  const target = job.targetCount ?? 0;
  const completed = job.completedCount ?? job.renderedCount ?? 0;
  const percent = target > 0 ? Math.min(100, Math.round((completed / target) * 100)) : 0;

  return (
    <div className="rounded-[14px] border border-white/[0.08] p-3 [.light_&]:border-black/[0.08]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium">{job.companyId ?? "production"} · {t(job.status ?? "idle")}</span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {t("{completed}/{total} complete", { completed, total: target })}
        </span>
      </div>
      {target > 0 ? (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.07] [.light_&]:bg-black/[0.07]">
          <div className="h-full rounded-full bg-[#35B982] transition-[width]" style={{ width: `${percent}%` }} />
        </div>
      ) : null}
      <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
        {STAGE_ORDER.map((stage) => (
          <div key={stage} className="rounded-[10px] border border-white/[0.06] px-2 py-1.5 text-center [.light_&]:border-black/[0.06]">
            <p className="text-sm font-semibold tabular-nums">{job.queueDepths?.[stage] ?? 0}</p>
            <p className="text-[11px] capitalize text-muted-foreground">{t(stage)}</p>
          </div>
        ))}
      </div>
      {job.lastMessage ? (
        <p className="mt-2 line-clamp-2 text-[11px] leading-4 text-muted-foreground">{job.lastMessage}</p>
      ) : null}
    </div>
  );
}
