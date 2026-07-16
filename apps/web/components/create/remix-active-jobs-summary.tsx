"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Activity, ArrowUpRight, ChevronDown, RefreshCw } from "lucide-react";
import { activeWorkloadCompletionPercent } from "@/components/create/remix-active-jobs-summary-model";
import type { RemixJobGroup } from "@/components/create/remix-panel-model";
import { useT } from "@/lib/i18n";

type RemixActiveJobsSummaryProps = {
  groups: RemixJobGroup[];
  onRefresh: () => Promise<unknown>;
};

const RECENT_FAILURE_WINDOW_MS = 24 * 60 * 60 * 1000;

function completionPercent(group: RemixJobGroup): number {
  if (group.jobs.length === 0) return 0;
  const total = group.jobs.reduce(
    (sum, job) => sum + Math.max(0, Math.min(100, job.progress)),
    0,
  );
  return Math.round(total / group.jobs.length);
}

function groupStatusDotClass(group: RemixJobGroup): string {
  if (group.processingCount > 0) return "bg-[#6375F5]";
  if (group.queuedCount > 0) return "bg-[#D7A63C]";
  if (group.failedCount > 0) return "bg-[#F06F73]";
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0)
    return "bg-[#35B982]";
  return "bg-[#707A87]";
}

function groupProgressClass(group: RemixJobGroup): string {
  if (group.failedCount > 0) return "bg-[#F06F73]";
  if (group.processingCount > 0) return "bg-[#6375F5] [.light_&]:bg-[#4B5FDD]";
  if (group.queuedCount > 0) return "bg-[#D7A63C]";
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0)
    return "bg-[#35B982]";
  return "bg-[#707A87]";
}

export function RemixActiveJobsSummary({
  groups,
  onRefresh,
}: RemixActiveJobsSummaryProps) {
  const t = useT();
  const [refreshState, setRefreshState] = useState<
    "idle" | "refreshing" | "error"
  >("idle");
  const [recentFailureCutoff, setRecentFailureCutoff] = useState<number | null>(
    null,
  );

  useEffect(() => {
    const syncFailureCutoff = () =>
      setRecentFailureCutoff(Date.now() - RECENT_FAILURE_WINDOW_MS);
    syncFailureCutoff();
    const cutoffTimer = window.setInterval(syncFailureCutoff, 60_000);
    return () => {
      window.clearInterval(cutoffTimer);
    };
  }, []);

  const activeGroups = groups
    .filter((group) => group.activeCount > 0)
    .sort((left, right) =>
      right.latestUpdatedAt.localeCompare(left.latestUpdatedAt),
    );
  const recentFailedGroups = groups.filter((group) => {
    const updatedAt = Date.parse(group.latestUpdatedAt);
    return (
      group.activeCount === 0 &&
      group.failedCount > 0 &&
      recentFailureCutoff !== null &&
      Number.isFinite(updatedAt) &&
      updatedAt >= recentFailureCutoff
    );
  });
  const latestFailedGroup = [...recentFailedGroups].sort((left, right) =>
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
    recentFailedGroups.reduce((total, group) => total + group.failedCount, 0);
  const activeProgress = activeWorkloadCompletionPercent(activeGroups);

  const workloadSummary = (
    <>
      {activeJobCount > 0
        ? t("{n} active", { n: activeJobCount })
        : t("No active workload")}
      {failedJobCount > 0 ? (
        <span className="text-[#F06F73] [.light_&]:text-[#C83E48]">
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

  const activityHeader = (collapsible: boolean) => (
    <span
      className={`flex min-h-[4.5rem] items-center gap-3 px-4 py-3.5 ${collapsible ? "" : "border-b border-white/[0.07] [.light_&]:border-[#DCE2EA]"}`}
    >
        <span
          role="progressbar"
          aria-label={t("Total progress")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={activeProgress}
          className="relative grid h-10 w-10 shrink-0 place-items-center text-[#9EAAFF] [.light_&]:text-[#4057D0]"
        >
          <span
            className="absolute inset-0 rounded-full"
            style={{
              background: `conic-gradient(${failedJobCount > 0 && activeJobCount === 0 ? "#F06F73" : "#667CF3"} ${Math.max(activeProgress, activeJobCount > 0 ? 8 : 0)}%, rgba(137, 147, 163, 0.14) 0)`,
            }}
            aria-hidden="true"
          />
          <span className="absolute inset-[3px] rounded-full bg-[#11151C]/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] [.light_&]:bg-white/85" />
          {activeJobCount > 0 ? (
            <span className="relative text-[9px] font-bold tabular-nums tracking-[-0.04em]">
              {activeProgress}%
            </span>
          ) : (
            <Activity className="relative h-4 w-4" aria-hidden="true" />
          )}
          {activeJobCount > 0 || failedJobCount > 0 ? (
            <span
              className={`absolute right-0 top-0 h-2.5 w-2.5 rounded-full border-2 border-[#11161D] [.light_&]:border-white ${activeJobCount > 0 ? "bg-[#6375F5] shadow-[0_0_0_3px_rgba(99,117,245,0.12)]" : "bg-[#F06F73]"}`}
            />
          ) : null}
        </span>
        <span className="min-w-0 flex-1 text-left">
          <span className="block text-sm font-semibold leading-5 text-[#F3F5F7] [.light_&]:text-[#18212B]">
            {t("Remix worker jobs")}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center justify-between gap-2 text-xs leading-[18px] text-[#A4ADB8] [.light_&]:text-[#667085]">
            <span className="truncate">{workloadSummary}</span>
            {!collapsible ? (
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[10px] font-semibold text-[#AAB5FF] [.light_&]:text-[#4057D0]">
                <span
                  className="h-1.5 w-1.5 rounded-full bg-[#6F8CFF] shadow-[0_0_0_4px_rgba(99,117,245,0.11)] motion-safe:animate-pulse"
                  aria-hidden="true"
                />
                {t("Running now")}
              </span>
            ) : null}
          </span>
        </span>
        {collapsible ? (
          <ChevronDown
            className="h-4 w-4 shrink-0 text-[#8993A1] transition group-open:rotate-180 motion-reduce:transition-none [.light_&]:text-[#687383]"
            aria-hidden="true"
          />
        ) : null}
      </span>
  );

  const activityBody = (
      <div className={activeJobCount > 0 ? "" : "border-t border-white/[0.07] [.light_&]:border-[#E8ECF0]"}>
        <div className="flex items-center justify-between px-5 pb-3 pt-4">
          <div className="min-w-0">
            <div className="text-sm font-semibold leading-5 text-[#F3F5F7] [.light_&]:text-[#18212B]">
              {t("Active workload")}
            </div>
            <div className="mt-0.5 text-xs leading-[18px] text-[#A4ADB8] [.light_&]:text-[#667085]">
              {workloadSummary}
            </div>
          </div>
          <button
            data-spatial-control
            data-spatial-button="glass"
            type="button"
            onClick={() => void refresh()}
            disabled={refreshState === "refreshing"}
            aria-label={
              refreshState === "refreshing" ? t("Refreshing...") : t("Refresh")
            }
            title={
              refreshState === "refreshing" ? t("Refreshing...") : t("Refresh")
            }
            className="inline-flex h-11 w-11 items-center justify-center rounded-[11px] border border-white/[0.09] text-[#A4ADB8] transition-colors hover:bg-white/[0.05] hover:text-[#F3F5F7] disabled:opacity-50 motion-reduce:transition-none [.light_&]:border-white/80 [.light_&]:text-[#667085] [.light_&]:hover:bg-white/45 [.light_&]:hover:text-[#18212B] lg:h-10 lg:w-10"
          >
            <RefreshCw
              className={`h-4 w-4 ${refreshState === "refreshing" ? "motion-safe:animate-spin" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>

        {visibleGroups.length > 0 ? (
          <div className="grid divide-y divide-white/[0.06] border-t border-white/[0.06] [.light_&]:divide-[#E8ECF0] [.light_&]:border-[#E8ECF0] xl:border-t-0">
            {visibleGroups.map((group) => {
              const progress = completionPercent(group);
              return (
                <div
                  key={group.id}
                  className="px-5 py-4 transition-colors hover:bg-white/[0.025] [.light_&]:hover:bg-white/35"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <span
                      className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${groupStatusDotClass(group)}`}
                    />
                    <div className="min-w-0 flex-1">
                      <div
                        title={group.title}
                        className="truncate text-sm font-medium leading-5 text-[#F3F5F7] [.light_&]:text-[#18212B]"
                      >
                        {group.title}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-[18px] text-[#A4ADB8] [.light_&]:text-[#667085]">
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
                          <span className="inline-flex items-center gap-1.5 text-[#F06F73] [.light_&]:text-[#C83E48]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#F06F73]" />
                            {t("{n} failed", { n: group.failedCount })}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-2.5 flex items-center gap-3">
                        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.08] [.light_&]:bg-[#E3E7EC]">
                          <span
                            className={`block h-full rounded-full transition-[width] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${groupProgressClass(group)}`}
                            style={{ width: `${progress}%` }}
                          />
                        </span>
                        <span className="w-9 text-right text-xs font-medium tabular-nums text-[#A4ADB8] [.light_&]:text-[#667085]">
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
          <div className="border-t border-white/[0.06] px-5 py-10 text-center text-sm text-[#A4ADB8] [.light_&]:border-[#E8ECF0] [.light_&]:text-[#667085]">
            {t("No active workload")}
          </div>
        )}

        {refreshState === "error" ? (
          <div
            role="alert"
            className="px-5 py-3 text-xs leading-[18px] text-[#F06F73] [.light_&]:text-[#C83E48]"
          >
            {t("Refresh failed.")}
          </div>
        ) : null}

        <Link
          data-spatial-control
          href="/remix"
          className="flex items-center justify-between border-t border-white/[0.07] px-5 py-4 text-sm font-semibold text-[#C9D0D9] transition-colors hover:bg-white/[0.04] hover:text-white motion-reduce:transition-none [.light_&]:border-[#E8ECF0] [.light_&]:text-[#4F5967] [.light_&]:hover:bg-white/40 [.light_&]:hover:text-[#18212B]"
        >
          {t("Open Remix")}
          <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>
  );

  if (activeJobCount > 0) {
    return (
      <section
        data-spatial-surface="glass"
        data-spatial-activity
        data-spatial-live-window
        aria-label={t("Remix worker jobs")}
        className="relative min-w-0 overflow-hidden rounded-[24px] border border-white/[0.1] bg-[#11161D]/70 [.light_&]:border-white/85 [.light_&]:bg-white/65"
      >
        {activityHeader(false)}
        {activityBody}
      </section>
    );
  }

  return (
    <details
      data-spatial-surface="glass"
      data-spatial-activity
      className="group relative min-w-0 overflow-hidden rounded-[24px] border border-white/[0.1] bg-[#11161D]/70 [.light_&]:border-white/85 [.light_&]:bg-white/65"
    >
      <summary className="cursor-pointer list-none transition-colors hover:bg-white/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#8E9AFF] motion-reduce:transition-none [.light_&]:hover:bg-white/45 [.light_&]:focus-visible:ring-[#4B5FDD] [&::-webkit-details-marker]:hidden">
        {activityHeader(true)}
      </summary>
      {activityBody}
    </details>
  );
}
