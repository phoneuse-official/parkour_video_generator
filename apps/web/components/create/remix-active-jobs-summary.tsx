"use client";

import Link from "next/link";
import { useState } from "react";
import { Activity, ArrowUpRight, ChevronDown, RefreshCw } from "lucide-react";
import type { RemixJobGroup } from "@/components/create/remix-panel-model";
import { useT } from "@/lib/i18n";

type RemixActiveJobsSummaryProps = {
  groups: RemixJobGroup[];
  onRefresh: () => Promise<unknown>;
};

function completionPercent(group: RemixJobGroup): number {
  if (group.jobs.length === 0) return 0;
  return Math.round((group.completedJobs.length / group.jobs.length) * 100);
}

export function RemixActiveJobsSummary({
  groups,
  onRefresh,
}: RemixActiveJobsSummaryProps) {
  const t = useT();
  const [refreshState, setRefreshState] = useState<
    "idle" | "refreshing" | "error"
  >("idle");
  const activeGroups = groups
    .filter((group) => group.activeCount > 0)
    .sort((left, right) =>
      right.latestUpdatedAt.localeCompare(left.latestUpdatedAt),
    );
  const latestFailedGroup = groups
    .filter((group) => group.activeCount === 0 && group.failedCount > 0)
    .sort((left, right) =>
      right.latestUpdatedAt.localeCompare(left.latestUpdatedAt),
    )[0];
  const visibleGroups = [
    ...activeGroups.slice(0, latestFailedGroup ? 2 : 3),
    ...(latestFailedGroup ? [latestFailedGroup] : []),
  ];
  const activeJobCount = activeGroups.reduce(
    (total, group) => total + group.activeCount,
    0,
  );
  const failedJobCount =
    activeGroups.reduce((total, group) => total + group.failedCount, 0) +
    (latestFailedGroup?.failedCount ?? 0);

  const workloadSummary = (
    <>
      {activeJobCount > 0
        ? t("{n} active", { n: activeJobCount })
        : t("No active workload")}
      {failedJobCount > 0 ? (
        <span className="text-red-300 [.light_&]:text-red-700">
          {" · "}
          {t("{n} failed", { n: failedJobCount })}
        </span>
      ) : null}
    </>
  );

  const refresh = async () => {
    setRefreshState("refreshing");
    try {
      await onRefresh();
      setRefreshState("idle");
    } catch {
      setRefreshState("error");
    }
  };

  return (
    <details className="group relative min-w-0">
      <summary
        className="flex min-h-[58px] cursor-pointer list-none items-center gap-3 rounded-xl border border-white/[0.08] bg-[#111419] px-3.5 py-2.5 transition hover:border-white/[0.15] [.light_&]:border-zinc-200/80 [.light_&]:bg-white [.light_&]:shadow-[0_1px_2px_rgba(15,23,42,0.04)] [.light_&]:hover:border-zinc-300 [&::-webkit-details-marker]:hidden"
      >
        <span className="relative grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white/[0.06] text-zinc-300 [.light_&]:bg-zinc-100 [.light_&]:text-zinc-600">
          <Activity className="h-4 w-4" aria-hidden="true" />
          {activeJobCount > 0 || failedJobCount > 0 ? (
            <span
              className={`absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#111419] [.light_&]:border-white ${activeJobCount > 0 ? "bg-blue-500" : "bg-red-500"}`}
            />
          ) : null}
        </span>
        <span className="min-w-0 flex-1 text-left">
          <span className="block truncate text-xs font-semibold text-zinc-100 [.light_&]:text-zinc-900">
            {t("Remix worker jobs")}
          </span>
          <span
            aria-live="polite"
            className="mt-0.5 block truncate text-[11px] text-zinc-400 [.light_&]:text-zinc-500"
          >
            {workloadSummary}
          </span>
        </span>
        <ChevronDown
          className="h-4 w-4 shrink-0 text-zinc-500 transition group-open:rotate-180 [.light_&]:text-zinc-400"
          aria-hidden="true"
        />
      </summary>

      <div className="z-30 mt-2 w-full overflow-hidden rounded-xl border border-white/[0.1] bg-[#111419] shadow-[0_22px_60px_rgba(0,0,0,0.45)] [.light_&]:border-zinc-200/80 [.light_&]:bg-white [.light_&]:shadow-[0_18px_50px_rgba(15,23,42,0.12)] lg:absolute lg:right-0 lg:w-[22rem]">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3 [.light_&]:border-zinc-200/70">
          <div>
            <div className="text-sm font-semibold text-zinc-100 [.light_&]:text-zinc-950">
              {t("Active workload")}
            </div>
            <div className="mt-0.5 text-[11px] text-zinc-400 [.light_&]:text-zinc-500">
              {workloadSummary}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshState === "refreshing"}
            aria-label={
              refreshState === "refreshing" ? t("Refreshing...") : t("Refresh")
            }
            title={
              refreshState === "refreshing" ? t("Refreshing...") : t("Refresh")
            }
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.1] text-zinc-400 transition hover:bg-white/[0.05] hover:text-zinc-100 disabled:opacity-50 [.light_&]:border-zinc-200 [.light_&]:text-zinc-500 [.light_&]:hover:bg-zinc-50 [.light_&]:hover:text-zinc-900"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshState === "refreshing" ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>

        {visibleGroups.length > 0 ? (
          <div className="grid gap-0 divide-y divide-white/[0.07] [.light_&]:divide-zinc-200/70">
            {visibleGroups.map((group) => {
              const progress = completionPercent(group);
              return (
                <div key={group.id} className="px-4 py-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <span
                      className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${group.activeCount > 0 ? "bg-blue-500" : "bg-red-500"}`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-semibold text-zinc-100 [.light_&]:text-zinc-900">
                        {group.title}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-zinc-400 [.light_&]:text-zinc-500">
                        <span>
                          {t("{completed}/{total} complete", {
                            completed: group.completedJobs.length,
                            total: group.jobs.length,
                          })}
                        </span>
                        {group.activeCount > 0 ? (
                          <span>
                            {t("{processing} processing, {queued} queued", {
                              processing: group.processingCount,
                              queued: group.queuedCount,
                            })}
                          </span>
                        ) : null}
                        {group.failedCount > 0 ? (
                          <span className="inline-flex items-center gap-1 text-red-300 [.light_&]:text-red-700">
                            <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                            {t("{n} failed", { n: group.failedCount })}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <span className="h-1 flex-1 overflow-hidden rounded-full bg-white/[0.08] [.light_&]:bg-zinc-200">
                          <span
                            className="block h-full rounded-full bg-blue-500 transition-[width]"
                            style={{ width: `${progress}%` }}
                          />
                        </span>
                        <span className="w-8 text-right text-[10px] font-medium tabular-nums text-zinc-400 [.light_&]:text-zinc-500">
                          {progress}%
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="px-4 py-8 text-center text-xs text-zinc-400 [.light_&]:text-zinc-500">
            {t("No active workload")}
          </div>
        )}

        {refreshState === "error" ? (
          <div role="alert" className="px-4 pb-3 text-xs text-red-300 [.light_&]:text-red-700">
            {t("Refresh failed.")}
          </div>
        ) : null}

        <Link
          href="/remix"
          className="flex items-center justify-between border-t border-white/[0.08] px-4 py-3 text-xs font-semibold text-zinc-300 transition hover:bg-white/[0.04] hover:text-white [.light_&]:border-zinc-200/70 [.light_&]:text-zinc-700 [.light_&]:hover:bg-zinc-50 [.light_&]:hover:text-zinc-950"
        >
          {t("Open Remix")}
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>
    </details>
  );
}
