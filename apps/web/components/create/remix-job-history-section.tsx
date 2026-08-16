"use client";

import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  Check,
  Play,
  RefreshCw,
  StopCircle,
  Trash2,
} from "lucide-react";
import { RemixTaskInspector } from "@/components/create/remix-task-inspector";
import type { RemixJobGroup } from "@/components/create/remix-panel-model";
import { useT } from "@/lib/i18n";
import { groupIsResolvedFailureHistory } from "@/lib/remixFailureDisposition";
import { cn } from "@/lib/utils";
import type { Job } from "@/types";

type TaskFilter = "active" | "attention" | "held" | "completed" | "history";

type RemixJobHistorySectionProps = {
  jobGroups: RemixJobGroup[];
  busy: string | null;
  busyActionReason: string | null;
  pauseSelectedDisabledReason: string | null;
  startSelectedDisabledReason: string | null;
  deleteSelectedDisabledReason: string | null;
  selectedActiveJobIds: string[];
  selectedStartableJobIds: string[];
  selectedDeleteCount: number;
  selectedJobIds: Set<string>;
  expandedErrorJobIds: Set<string>;
  renamingGroupId: string | null;
  renameDraft: string;
  setRenameDraft: Dispatch<SetStateAction<string>>;
  toggleAllSelectedJobs: (jobs: Job[]) => void;
  clearSelectedJobs: () => void;
  runBatchJobAction: (action: "pause" | "start") => Promise<void>;
  deleteSelectedJobs: () => Promise<void>;
  refreshJobs: () => Promise<unknown>;
  toggleSelectedGroup: (jobs: Job[]) => void;
  openRenameGroup: (group: RemixJobGroup) => void;
  cancelRenameGroup: () => void;
  renameGroup: (group: RemixJobGroup) => Promise<void>;
  cleanupFolderCache: (
    jobIds: string[],
    label: string,
    groupId: string,
  ) => Promise<void>;
  downloadJobBundle: (
    jobIds: string[],
    label: string,
    groupId: string,
  ) => Promise<void>;
  toggleSelectedJob: (jobId: string) => void;
  previewRemixJob: (jobId: string) => Promise<void>;
  downloadRemixJob: (job: Job) => Promise<void>;
  runJobAction: (
    label: string,
    action: () => Promise<unknown>,
  ) => Promise<void>;
  retryJob: (jobId: string) => Promise<unknown>;
  stopJobWithConfirmation: (job: Job) => void;
  openBatchVariantDialog: (job: Job) => void;
  deleteJobWithConfirmation: (job: Job) => void;
  toggleErrorDetails: (jobId: string) => void;
};

function groupPriority(group: RemixJobGroup): number {
  if (group.failedCount > 0 && group.activeCount > 0) return 0;
  if (group.processingCount > 0) return 1;
  if (group.queuedCount > 0) return 2;
  if (group.failedCount > 0) return 3;
  if (group.pausedCount > 0) return 4;
  return 5;
}

function sortGroups(groups: RemixJobGroup[]): RemixJobGroup[] {
  return [...groups].sort(
    (left, right) =>
      groupPriority(left) - groupPriority(right) ||
      right.latestUpdatedAt.localeCompare(left.latestUpdatedAt),
  );
}

export function RemixJobHistorySection({
  jobGroups,
  busy,
  busyActionReason,
  pauseSelectedDisabledReason,
  startSelectedDisabledReason,
  deleteSelectedDisabledReason,
  selectedActiveJobIds,
  selectedStartableJobIds,
  selectedDeleteCount,
  selectedJobIds,
  expandedErrorJobIds,
  renamingGroupId,
  renameDraft,
  setRenameDraft,
  toggleAllSelectedJobs,
  clearSelectedJobs,
  runBatchJobAction,
  deleteSelectedJobs,
  refreshJobs,
  toggleSelectedGroup,
  openRenameGroup,
  cancelRenameGroup,
  renameGroup,
  cleanupFolderCache,
  downloadJobBundle,
  toggleSelectedJob,
  previewRemixJob,
  downloadRemixJob,
  runJobAction,
  retryJob,
  stopJobWithConfirmation,
  openBatchVariantDialog,
  deleteJobWithConfirmation,
  toggleErrorDetails,
}: RemixJobHistorySectionProps) {
  const t = useT();
  const activeGroups = sortGroups(
    jobGroups.filter((group) => group.activeCount > 0),
  );
  const attentionGroups = sortGroups(
    jobGroups.filter(
      (group) =>
        group.activeCount === 0 &&
        group.failedCount > 0 &&
        !groupIsResolvedFailureHistory(group.jobs),
    ),
  );
  const historyGroups = sortGroups(
    jobGroups.filter(
      (group) =>
        group.activeCount === 0 &&
        group.failedCount > 0 &&
        groupIsResolvedFailureHistory(group.jobs),
    ),
  );
  const heldGroups = sortGroups(
    jobGroups.filter(
      (group) =>
        group.activeCount === 0 &&
        group.failedCount === 0 &&
        group.pausedCount > 0,
    ),
  );
  const completedGroups = sortGroups(
    jobGroups.filter(
      (group) => group.activeCount === 0 && group.failedCount === 0 && group.pausedCount === 0,
    ),
  );
  const [requestedFilter, setRequestedFilter] = useState<TaskFilter | null>(
    null,
  );
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const previousActiveGroupIdsRef = useRef<Set<string> | null>(null);
  const filter =
    requestedFilter ?? (activeGroups.length > 0 ? "active" : "completed");
  const visibleGroups =
    filter === "active"
      ? activeGroups
      : filter === "attention"
        ? attentionGroups
        : filter === "held"
          ? heldGroups
          : filter === "history"
            ? historyGroups
            : completedGroups;
  const activeGroupKey = activeGroups.map((group) => group.id).join("\u0000");
  const terminalAttentionGroupKey = attentionGroups
    .filter((group) => group.activeCount === 0)
    .map((group) => group.id)
    .join("\u0000");
  const completedGroupKey = completedGroups
    .map((group) => group.id)
    .join("\u0000");
  const heldGroupKey = heldGroups.map((group) => group.id).join("\u0000");
  const historyGroupKey = historyGroups.map((group) => group.id).join("\u0000");
  const visibleGroupKey = visibleGroups.map((group) => group.id).join("\u0000");
  useEffect(() => {
    const visibleGroupIds = visibleGroupKey
      ? visibleGroupKey.split("\u0000")
      : [];
    setSelectedGroupId((current) =>
      current && visibleGroupIds.includes(current)
        ? current
        : (visibleGroupIds[0] ?? null),
    );
  }, [visibleGroupKey]);
  useEffect(() => {
    const currentActiveIds = new Set(
      activeGroupKey ? activeGroupKey.split("\u0000") : [],
    );
    const previousActiveIds = previousActiveGroupIdsRef.current;
    if (previousActiveIds) {
      const resumedSelectedGroup =
        selectedGroupId &&
        currentActiveIds.has(selectedGroupId) &&
        !previousActiveIds.has(selectedGroupId)
          ? selectedGroupId
          : null;
      const attentionIds = terminalAttentionGroupKey
        ? terminalAttentionGroupKey.split("\u0000")
        : [];
      const completedIds = completedGroupKey
        ? completedGroupKey.split("\u0000")
        : [];
      const heldIds = heldGroupKey ? heldGroupKey.split("\u0000") : [];
      const historyIds = historyGroupKey ? historyGroupKey.split("\u0000") : [];
      const attentionTransition =
        selectedGroupId &&
        previousActiveIds.has(selectedGroupId) &&
        attentionIds.includes(selectedGroupId)
          ? selectedGroupId
          : null;
      const completedTransition =
        selectedGroupId &&
        previousActiveIds.has(selectedGroupId) &&
        completedIds.includes(selectedGroupId)
          ? selectedGroupId
          : null;
      const heldTransition =
        selectedGroupId &&
        previousActiveIds.has(selectedGroupId) &&
        heldIds.includes(selectedGroupId)
          ? selectedGroupId
          : null;
      const historyTransition =
        selectedGroupId &&
        previousActiveIds.has(selectedGroupId) &&
        historyIds.includes(selectedGroupId)
          ? selectedGroupId
          : null;
      if (resumedSelectedGroup) {
        clearSelectedJobs();
        setRequestedFilter("active");
        setSelectedGroupId(resumedSelectedGroup);
      } else if (attentionTransition) {
        clearSelectedJobs();
        setRequestedFilter("attention");
        setSelectedGroupId(attentionTransition);
      } else if (heldTransition) {
        clearSelectedJobs();
        setRequestedFilter("held");
        setSelectedGroupId(heldTransition);
      } else if (historyTransition) {
        clearSelectedJobs();
        setRequestedFilter("history");
        setSelectedGroupId(historyTransition);
      } else if (completedTransition && currentActiveIds.size === 0) {
        clearSelectedJobs();
        setRequestedFilter("completed");
        setSelectedGroupId(completedTransition);
      }
    }
    previousActiveGroupIdsRef.current = currentActiveIds;
  }, [
    activeGroupKey,
    clearSelectedJobs,
    completedGroupKey,
    heldGroupKey,
    historyGroupKey,
    selectedGroupId,
    terminalAttentionGroupKey,
  ]);
  const hasSelection = selectedJobIds.size > 0;
  const visibleJobs = visibleGroups.flatMap((group) => group.jobs);
  const totals = jobGroups.reduce(
    (summary, group) => ({
      completed: summary.completed + group.completedJobs.length,
      active: summary.active + group.activeCount,
      paused: summary.paused + group.pausedCount,
      failed: summary.failed + group.failedCount,
    }),
    { completed: 0, active: 0, paused: 0, failed: 0 },
  );
  const filters: Array<{
    id: TaskFilter;
    label: "Running" | "Needs attention" | "On hold" | "Completed" | "History";
    count: number;
  }> = [
    { id: "active", label: "Running", count: activeGroups.length },
    {
      id: "attention",
      label: "Needs attention",
      count: attentionGroups.length,
    },
    { id: "held", label: "On hold", count: heldGroups.length },
    { id: "completed", label: "Completed", count: completedGroups.length },
    { id: "history", label: "History", count: historyGroups.length },
  ];
  const activeFilterIndex = Math.max(
    0,
    filters.findIndex((item) => item.id === filter),
  );

  const chooseFilter = (nextFilter: TaskFilter) => {
    if (nextFilter === filter) return;
    clearSelectedJobs();
    setRequestedFilter(nextFilter);
  };

  return (
    <section className="min-w-0">
      <div className="mb-5 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 className="text-xl font-semibold leading-7 tracking-[-0.02em] text-[#F3F5F7] [.light_&]:text-[#202630]">
            {t("Review and export")}
          </h2>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-xs font-normal leading-[18px] text-[#A4ADB8] [.light_&]:text-[#526071]">
            <span className="inline-flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-[#6375F5]" />
              {t("{n} active", { n: totals.active })}
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-[#35B982]" />
              {t("{n} completed", { n: totals.completed })}
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-[#929AA7]" />
              {t("{n} on hold", { n: totals.paused })}
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-[#F06F73]" />
              {t("{n} failed", { n: totals.failed })}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {hasSelection ? (
            <>
              <span className="inline-flex h-11 items-center px-1 text-xs font-medium tabular-nums text-[#A4ADB8] [.light_&]:text-[#526071] lg:h-9">
                {t("{selected}/{total} selected", {
                  selected: selectedJobIds.size,
                  total: visibleJobs.length,
                })}
              </span>
              {selectedActiveJobIds.length > 0 ? (
                <button
                  data-spatial-control
                  data-spatial-button="glass"
                  type="button"
                  onClick={() => void runBatchJobAction("pause")}
                  disabled={Boolean(pauseSelectedDisabledReason)}
                  title={pauseSelectedDisabledReason ?? undefined}
                  className="inline-flex h-11 items-center gap-2 rounded-[10px] border border-white/[0.09] px-3 text-xs font-medium text-[#D7A63C] transition hover:bg-white/[0.04] disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#956C12] [.light_&]:hover:bg-white/55 lg:h-9"
                >
                  <StopCircle className="h-3.5 w-3.5" />
                  {busy === "pause-batch"
                    ? t("Pausing...")
                    : `${t("Pause selected")} (${selectedActiveJobIds.length})`}
                </button>
              ) : null}
              {selectedStartableJobIds.length > 0 ? (
                <button
                  data-spatial-control
                  data-spatial-button="glass"
                  type="button"
                  onClick={() => void runBatchJobAction("start")}
                  disabled={Boolean(startSelectedDisabledReason)}
                  title={startSelectedDisabledReason ?? undefined}
                  className="inline-flex h-11 items-center gap-2 rounded-[10px] border border-white/[0.09] px-3 text-xs font-medium text-[#8EA5FF] transition hover:bg-white/[0.04] disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#4E63C6] [.light_&]:hover:bg-white/55 lg:h-9"
                >
                  <Play className="h-3.5 w-3.5" />
                  {busy === "start-batch"
                    ? t("Starting...")
                    : `${t("Start selected")} (${selectedStartableJobIds.length})`}
                </button>
              ) : null}
              {selectedDeleteCount > 0 ? (
                <button
                  data-spatial-control
                  data-spatial-button="glass"
                  type="button"
                  onClick={deleteSelectedJobs}
                  disabled={Boolean(deleteSelectedDisabledReason)}
                  title={deleteSelectedDisabledReason ?? undefined}
                  className="inline-flex h-11 items-center gap-2 rounded-[10px] border border-white/[0.09] px-3 text-xs font-medium text-[#F06F73] transition hover:bg-white/[0.04] disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#B53A45] [.light_&]:hover:bg-white/55 lg:h-9"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t("Delete selected")} ({selectedDeleteCount})
                </button>
              ) : null}
            </>
          ) : null}
          {visibleJobs.length > 0 ? (
            <button
              data-spatial-control
              data-spatial-button="glass"
              type="button"
              onClick={() => {
                if (hasSelection) clearSelectedJobs();
                else toggleAllSelectedJobs(visibleJobs);
              }}
              disabled={busy !== null}
              title={busyActionReason ?? undefined}
              className="inline-flex h-11 items-center gap-2 rounded-[10px] border border-white/[0.09] px-3 text-xs font-medium text-[#C9D0D9] transition hover:bg-white/[0.04] disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#526071] [.light_&]:hover:bg-white/55 lg:h-9"
            >
              <Check className="h-3.5 w-3.5" />
              {hasSelection ? t("Clear selection") : t("Select all")}
            </button>
          ) : null}
          <button
            data-spatial-control
            data-spatial-button="glass"
            type="button"
            onClick={() => void refreshJobs()}
            disabled={busy !== null}
            title={busyActionReason ?? t("Refresh")}
            aria-label={hasSelection ? t("Refresh") : undefined}
            className={cn(
              "inline-flex h-11 items-center justify-center gap-2 rounded-[10px] border border-white/[0.09] text-xs font-medium text-[#C9D0D9] transition hover:bg-white/[0.04] disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#526071] [.light_&]:hover:bg-white/55 lg:h-9",
              hasSelection ? "w-11 lg:w-9" : "px-3",
            )}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {!hasSelection ? t("Refresh") : null}
          </button>
        </div>
      </div>

      <div data-spatial-workbench="tasks" className="min-w-0">
        <div
          data-spatial-segment
          role="tablist"
          aria-label={t("Review and export")}
          className="relative grid max-w-[52rem] grid-cols-5 rounded-[15px] border border-white/[0.1] p-1"
        >
          <span
            data-spatial-segment-indicator
            aria-hidden="true"
            className="pointer-events-none absolute bottom-1 left-1 top-1 rounded-[11px] transition-transform duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
            style={{
              width: "calc((100% - 0.5rem) / 5)",
              transform: `translateX(${activeFilterIndex * 100}%)`,
            }}
          />
          {filters.map((item, index) => {
            const active = filter === item.id;
            return (
              <button
                key={item.id}
                id={`remix-task-filter-${item.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="remix-task-filter-panel"
                tabIndex={active ? 0 : -1}
                aria-label={`${t(item.label)} ${item.count}`}
                onClick={() => chooseFilter(item.id)}
                onKeyDown={(event) => {
                  const lastIndex = filters.length - 1;
                  const nextIndex =
                    event.key === "ArrowRight"
                      ? (index + 1) % filters.length
                      : event.key === "ArrowLeft"
                        ? (index - 1 + filters.length) % filters.length
                        : event.key === "Home"
                          ? 0
                          : event.key === "End"
                            ? lastIndex
                            : null;
                  if (nextIndex === null) return;
                  event.preventDefault();
                  const nextFilter = filters[nextIndex];
                  if (!nextFilter) return;
                  chooseFilter(nextFilter.id);
                  window.requestAnimationFrame(() =>
                    document
                      .getElementById(`remix-task-filter-${nextFilter.id}`)
                      ?.focus(),
                  );
                }}
                className={cn(
                  "relative z-10 flex min-h-11 min-w-0 items-center justify-center gap-1 rounded-[11px] px-1 py-2 text-[11px] font-medium transition-colors sm:px-2 sm:text-xs",
                  active
                    ? "text-[#F3F5F7] [.light_&]:text-[#202630]"
                    : "text-[#8993A1] hover:text-[#C9D0D9] [.light_&]:text-[#687383] [.light_&]:hover:text-[#202630]",
                )}
              >
                <span className="block min-w-0 text-center leading-4">
                  {t(item.label)}
                </span>
                <span className="hidden shrink-0 text-xs tabular-nums opacity-75 sm:inline">
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>

        <div
          id="remix-task-filter-panel"
          role="tabpanel"
          aria-labelledby={`remix-task-filter-${filter}`}
          className="mt-3 grid min-w-0 gap-3"
        >
          {visibleGroups.length > 0 ? (
            visibleGroups.map((group, index) => {
              const groupJobIds = group.jobs.map((job) => job.id);
              const selectedCount = groupJobIds.filter((jobId) =>
                selectedJobIds.has(jobId),
              ).length;
              const allSelected =
                groupJobIds.length > 0 &&
                selectedCount === groupJobIds.length;
              const partiallySelected =
                selectedCount > 0 && selectedCount < groupJobIds.length;
              return (
                <RemixTaskInspector
                  key={group.id}
                  group={group}
                  groupOrdinal={index + 1}
                  groupAllSelected={allSelected}
                  groupPartiallySelected={partiallySelected}
                  busy={busy}
                  busyActionReason={busyActionReason}
                  selectedJobIds={selectedJobIds}
                  expandedErrorJobIds={expandedErrorJobIds}
                  renamingGroupId={renamingGroupId}
                  renameDraft={renameDraft}
                  setRenameDraft={setRenameDraft}
                  onActivate={() => setSelectedGroupId(group.id)}
                  toggleSelectedGroup={toggleSelectedGroup}
                  openRenameGroup={openRenameGroup}
                  cancelRenameGroup={cancelRenameGroup}
                  renameGroup={renameGroup}
                  cleanupFolderCache={cleanupFolderCache}
                  downloadJobBundle={downloadJobBundle}
                  toggleSelectedJob={toggleSelectedJob}
                  previewRemixJob={previewRemixJob}
                  downloadRemixJob={downloadRemixJob}
                  runJobAction={runJobAction}
                  retryJob={retryJob}
                  stopJobWithConfirmation={stopJobWithConfirmation}
                  openBatchVariantDialog={openBatchVariantDialog}
                  deleteJobWithConfirmation={deleteJobWithConfirmation}
                  toggleErrorDetails={toggleErrorDetails}
                />
              );
            })
          ) : (
            <div
              data-spatial-inset
              className="rounded-[18px] border border-dashed border-white/[0.1] px-6 py-14 text-center text-sm leading-6 text-[#8993A1] [.light_&]:border-black/[0.1] [.light_&]:text-[#687383]"
            >
              {filter === "active"
                ? t("No active workload")
                : filter === "attention"
                  ? t("No blocked active work")
                  : filter === "held"
                    ? t("No work is intentionally on hold")
                    : filter === "history"
                      ? t("No resolved failures in recent history")
                    : t(
                      "Generate a remix to see progress, preview, and download controls here.",
                    )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
