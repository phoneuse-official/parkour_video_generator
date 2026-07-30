"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { BatchStatusRack } from "@/components/jobs/batch-status-rack";
import {
  arrayValue,
  buildExclusiveRackItems,
  buildRemixJobDayGroups,
  buildRemixJobGroups,
  isExclusiveJob,
  normalizeJob,
  type RemixJobGroup,
} from "@/components/create/remix-panel-model";
import { useT } from "@/lib/i18n";
import { videoWorkerApi } from "@/lib/videoWorkerApi";
import type { Job } from "@/types";

const statusChip: Record<string, string> = {
  running: "border-[#667CF3]/40 text-[#C8D0FF] [.light_&]:text-[#4E63C6]",
  queued: "border-border/70 text-muted-foreground",
  paused: "border-border/70 text-muted-foreground",
  completed: "border-[#35B982]/40 text-[#8BDDB8] [.light_&]:text-[#167A53]",
  failed: "border-[#E66A73]/40 text-[#F5A0A6] [.light_&]:text-[#B53A45]",
};

function groupStatus(group: RemixJobGroup): string {
  if (group.goalStatus === "circuit_open") return "failed";
  if (group.processingCount > 0) return "running";
  if (group.queuedCount > 0) return "queued";
  if (group.pausedCount > 0) return "paused";
  if (group.failedCount > 0) return "failed";
  return "completed";
}

/** Per-video exclusive queue jobs (CODEX_EXCLUSIVE_WORKERS pipeline) grouped
 * per company per UTC day, rendered through the shared status rack with real
 * per-job progress. The worker feed carries no exclusive jobs until the flag
 * is on, so this renders nothing today — the legacy ExclusiveBatchesPanel
 * keeps sole ownership of the space until then. */
export function ExclusiveJobQueuePanel() {
  const t = useT();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selected, setSelected] = useState<Record<string, string | undefined>>({});

  const load = useCallback(async () => {
    try {
      const data = await videoWorkerApi.bootstrap();
      setJobs(arrayValue(data.jobs).map(normalizeJob).filter(isExclusiveJob));
    } catch {
      // worker temporarily unreachable — keep whatever we had
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const dayGroups = useMemo(
    () => buildRemixJobDayGroups(buildRemixJobGroups(jobs)),
    [jobs],
  );

  if (jobs.length === 0) {
    return null;
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("Exclusive queue")}
        </h3>
        <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
          {t("Per-video jobs claimed from the worker queue, grouped per client per UTC day.")}
        </p>
      </div>
      {dayGroups.map((day) => (
        <div key={day.id} className="space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <h4 className="text-xs font-semibold text-muted-foreground">
              {t(day.label)}
              {day.detail !== day.label ? (
                <span className="ml-2 font-normal tabular-nums opacity-75">{day.detail}</span>
              ) : null}
            </h4>
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {t("{running} running · {waiting} queued · {failed} failed", {
                running: day.processingCount,
                waiting: day.queuedCount,
                failed: day.failedCount,
              })}
            </span>
          </div>
          {day.groups.map((group) => {
            const items = buildExclusiveRackItems(group.jobs);
            const done = group.completedJobs.length;
            const total = group.goalTarget ?? group.jobs.length;
            const attempts = group.jobs.length;
            const status = groupStatus(group);
            const selectedJobId = selected[group.id];
            const selectedJob = selectedJobId
              ? group.jobs.find((job) => job.id === selectedJobId)
              : undefined;
            const selectedItem = selectedJob
              ? items.find((item) => item.jobId === selectedJob.id)
              : undefined;
            return (
              <div key={group.id} className="rounded-[14px] border border-white/[0.08] p-3 [.light_&]:border-black/[0.08]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium">{group.title}</span>
                  <span className="flex items-center gap-2">
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {t("{completed}/{total} complete", { completed: done, total })}
                      {group.failedCount > 0 ? ` · ${t("{n} failed", { n: group.failedCount })}` : ""}
                      {attempts > total ? ` · ${t("{n} attempts", { n: attempts })}` : ""}
                    </span>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] capitalize ${statusChip[status] ?? "border-border/70 text-muted-foreground"}`}>
                      {t(status)}
                    </span>
                  </span>
                </div>
                {group.goalStatus === "circuit_open" ? (
                  <p className="mt-2 text-[11px] leading-4 text-[#F5A0A6] [.light_&]:text-[#B53A45]">
                    {t("Replacement circuit open: {reason}", {
                      reason: group.goalCircuitReason || t("manual review required"),
                    })}
                  </p>
                ) : null}
                {total > 0 ? (
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.07] [.light_&]:bg-black/[0.07]">
                    <div className="h-full rounded-full bg-[#35B982] transition-[width]" style={{ width: `${Math.min(100, Math.round((done / total) * 100))}%` }} />
                  </div>
                ) : null}
                <BatchStatusRack
                  className="mt-2 border-white/[0.06] [.light_&]:border-black/[0.06]"
                  ariaLabel={t("{title} variant status map", { title: `${group.title} ${group.dayKey ?? ""}`.trim() })}
                  items={items}
                  selected={selectedItem?.n}
                  onSelect={(n) => {
                    const item = items.find((entry) => entry.n === n);
                    setSelected((current) => ({
                      ...current,
                      [group.id]: current[group.id] === item?.jobId ? undefined : item?.jobId,
                    }));
                  }}
                />
                {selectedJob && selectedItem ? (
                  <div className="mt-2 rounded-[10px] border border-white/[0.08] px-3 py-2 text-xs [.light_&]:border-black/[0.08]">
                    <p className="font-medium tabular-nums">
                      #{selectedItem.n} · <span className="capitalize">{t(selectedItem.status)}</span>
                      {selectedJob.phase ? (
                        <span className="ml-2 font-normal text-muted-foreground">
                          {t(selectedJob.phase)}
                          {selectedJob.status === "PROCESSING"
                            ? ` · ${Math.max(0, Math.min(100, selectedJob.progress))}%`
                            : ""}
                        </span>
                      ) : null}
                    </p>
                    {selectedJob.errorMessage ? (
                      <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-4 text-[#F5A0A6] [.light_&]:text-[#B53A45]">{selectedJob.errorMessage}</p>
                    ) : (
                      <p className="mt-1 text-[11px] text-muted-foreground">{t("No error recorded for this item.")}</p>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
