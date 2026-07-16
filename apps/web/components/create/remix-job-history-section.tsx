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
  ChevronRight,
  Play,
  RefreshCw,
  StopCircle,
  Trash2,
} from "lucide-react";
import { RemixTaskInspector } from "@/components/create/remix-task-inspector";
import type { RemixJobGroup } from "@/components/create/remix-panel-model";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Job } from "@/types";

type TaskFilter = "active" | "attention" | "completed";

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

function groupProgress(group: RemixJobGroup): number {
  if (group.jobs.length === 0) return 0;
  return Math.round(
    group.jobs.reduce(
      (total, job) => total + Math.max(0, Math.min(100, job.progress)),
      0,
    ) / group.jobs.length,
  );
}

function groupStatus(
  group: RemixJobGroup,
): "Running" | "Queued" | "Failed" | "Complete" {
  if (group.processingCount > 0) return "Running";
  if (group.queuedCount > 0) return "Queued";
  if (group.failedCount > 0) return "Failed";
  return "Complete";
}

function statusDot(group: RemixJobGroup): string {
  if (group.processingCount > 0) return "bg-[#6F9CFF]";
  if (group.queuedCount > 0) return "bg-[#D7A63C]";
  if (group.failedCount > 0) return "bg-[#F06F73]";
  return "bg-[#35B982]";
}

function progressTone(group: RemixJobGroup): string {
  if (group.failedCount > 0) return "bg-[#F06F73]";
  if (group.processingCount > 0) return "bg-[#6375F5] [.light_&]:bg-[#4B5FDD]";
  if (group.queuedCount > 0) return "bg-[#D7A63C]";
  return "bg-[#35B982]";
}

function groupPriority(group: RemixJobGroup): number {
  if (group.failedCount > 0 && group.activeCount > 0) return 0;
  if (group.processingCount > 0) return 1;
  if (group.queuedCount > 0) return 2;
  if (group.failedCount > 0) return 3;
  return 4;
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
    jobGroups.filter((group) => group.failedCount > 0),
  );
  const completedGroups = sortGroups(
    jobGroups.filter(
      (group) => group.activeCount === 0 && group.failedCount === 0,
    ),
  );
  const [requestedFilter, setRequestedFilter] = useState<TaskFilter | null>(
    null,
  );
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const inspectorAnchorRef = useRef<HTMLDivElement>(null);
  const previousActiveGroupIdsRef = useRef<Set<string> | null>(null);
  const filter =
    requestedFilter ?? (activeGroups.length > 0 ? "active" : "completed");
  const visibleGroups =
    filter === "active"
      ? activeGroups
      : filter === "attention"
        ? attentionGroups
        : completedGroups;
  const activeGroupKey = activeGroups.map((group) => group.id).join("\u0000");
  const terminalFailedGroupKey = attentionGroups
    .filter((group) => group.activeCount === 0)
    .map((group) => group.id)
    .join("\u0000");
  const completedGroupKey = completedGroups
    .map((group) => group.id)
    .join("\u0000");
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
      const failedIds = terminalFailedGroupKey
        ? terminalFailedGroupKey.split("\u0000")
        : [];
      const completedIds = completedGroupKey
        ? completedGroupKey.split("\u0000")
        : [];
      const failedTransition =
        selectedGroupId &&
        previousActiveIds.has(selectedGroupId) &&
        failedIds.includes(selectedGroupId)
          ? selectedGroupId
          : null;
      const completedTransition =
        selectedGroupId &&
        previousActiveIds.has(selectedGroupId) &&
        completedIds.includes(selectedGroupId)
          ? selectedGroupId
          : null;
      if (resumedSelectedGroup) {
        clearSelectedJobs();
        setRequestedFilter("active");
        setSelectedGroupId(resumedSelectedGroup);
      } else if (failedTransition) {
        clearSelectedJobs();
        setRequestedFilter("attention");
        setSelectedGroupId(failedTransition);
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
    selectedGroupId,
    terminalFailedGroupKey,
  ]);
  const selectedGroup =
    visibleGroups.find((group) => group.id === selectedGroupId) ??
    visibleGroups[0] ??
    null;
  const hasSelection = selectedJobIds.size > 0;
  const visibleJobs = visibleGroups.flatMap((group) => group.jobs);
  const totals = jobGroups.reduce(
    (summary, group) => ({
      completed: summary.completed + group.completedJobs.length,
      active: summary.active + group.activeCount,
      failed: summary.failed + group.failedCount,
    }),
    { completed: 0, active: 0, failed: 0 },
  );
  const filters: Array<{
    id: TaskFilter;
    label: "Running" | "Needs attention" | "Completed";
    count: number;
  }> = [
    { id: "active", label: "Running", count: activeGroups.length },
    {
      id: "attention",
      label: "Needs attention",
      count: attentionGroups.length,
    },
    { id: "completed", label: "Completed", count: completedGroups.length },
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

  const chooseGroup = (groupId: string) => {
    setSelectedGroupId(groupId);
    if (window.matchMedia("(min-width: 1280px)").matches) return;
    window.requestAnimationFrame(() => {
      const inspector = inspectorAnchorRef.current;
      if (!inspector) return;
      inspector.focus({ preventScroll: true });
      inspector.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
        block: "start",
      });
    });
  };

  return (
    <section className="min-w-0">
      <div className="mb-5 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 className="text-xl font-semibold tracking-[-0.02em] text-[#F3F5F7] [.light_&]:text-[#18212B]">
            {t("Review and export")}
          </h2>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-xs leading-[18px] text-[#A4ADB8] [.light_&]:text-[#667085]">
            <span className="inline-flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-[#6375F5]" />
              {t("{n} active", { n: totals.active })}
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-[#35B982]" />
              {t("{n} completed", { n: totals.completed })}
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
              <span className="inline-flex h-11 items-center px-1 text-xs font-semibold tabular-nums text-[#A4ADB8] [.light_&]:text-[#667085] lg:h-9">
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
                  className="inline-flex h-11 items-center gap-2 rounded-[10px] border border-white/[0.09] px-3 text-xs font-semibold text-[#D7A63C] transition hover:bg-white/[0.04] disabled:opacity-45 [.light_&]:border-[#DDE3EA] [.light_&]:hover:bg-white/55 lg:h-9"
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
                  className="inline-flex h-11 items-center gap-2 rounded-[10px] border border-white/[0.09] px-3 text-xs font-semibold text-[#8EA5FF] transition hover:bg-white/[0.04] disabled:opacity-45 [.light_&]:border-[#DDE3EA] [.light_&]:text-[#4B5FDD] [.light_&]:hover:bg-white/55 lg:h-9"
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
                  className="inline-flex h-11 items-center gap-2 rounded-[10px] border border-white/[0.09] px-3 text-xs font-semibold text-[#F06F73] transition hover:bg-white/[0.04] disabled:opacity-45 [.light_&]:border-[#DDE3EA] [.light_&]:hover:bg-white/55 lg:h-9"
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
              className="inline-flex h-11 items-center gap-2 rounded-[10px] border border-white/[0.09] px-3 text-xs font-semibold text-[#C9D0D9] transition hover:bg-white/[0.04] disabled:opacity-45 [.light_&]:border-[#DDE3EA] [.light_&]:text-[#344054] [.light_&]:hover:bg-[#F6F7F9] lg:h-9"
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
              "inline-flex h-11 items-center justify-center gap-2 rounded-[10px] border border-white/[0.09] text-xs font-semibold text-[#C9D0D9] transition hover:bg-white/[0.04] disabled:opacity-45 [.light_&]:border-[#DDE3EA] [.light_&]:text-[#344054] [.light_&]:hover:bg-white/55 lg:h-9",
              hasSelection ? "w-11 lg:w-9" : "px-3",
            )}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {!hasSelection ? t("Refresh") : null}
          </button>
        </div>
      </div>

      <div
        data-spatial-workbench="tasks"
        data-spatial-surface="content"
        className="grid min-w-0 gap-0 overflow-clip rounded-[26px] border border-white/[0.08] [.light_&]:border-white/90 xl:grid-cols-[minmax(20rem,0.82fr)_minmax(25rem,1.18fr)] xl:items-start"
      >
        <div data-spatial-surface="content" className="min-w-0 overflow-hidden rounded-[20px] border border-white/[0.08] bg-[#11161D] [.light_&]:border-white/90 [.light_&]:bg-white">
          <div
            data-spatial-segment
            role="tablist"
            aria-label={t("Review and export")}
            className="relative m-2 grid grid-cols-3 rounded-[15px] border border-white/[0.1] p-1"
          >
            <span
              data-spatial-segment-indicator
              aria-hidden="true"
              className="pointer-events-none absolute bottom-1 left-1 top-1 rounded-[11px] transition-transform duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
              style={{
                width: "calc((100% - 0.5rem) / 3)",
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
                      ? "text-[#F3F5F7] [.light_&]:text-[#18212B]"
                      : "text-[#8993A1] hover:text-[#C9D0D9] [.light_&]:text-[#667085] [.light_&]:hover:text-[#344054]",
                  )}
                >
                  <span className="block min-w-0 text-center leading-4">
                    {t(item.label)}
                  </span>
                  <span className="hidden shrink-0 font-mono text-xs opacity-75 sm:inline">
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
            className="max-h-[45dvh] overflow-y-auto sm:max-h-[30rem] xl:max-h-[calc(100vh-17rem)]"
          >
            {visibleGroups.length > 0 ? (
              visibleGroups.map((group) => {
                const selected = selectedGroup?.id === group.id;
                const groupJobIds = group.jobs.map((job) => job.id);
                const selectedCount = groupJobIds.filter((jobId) =>
                  selectedJobIds.has(jobId),
                ).length;
                const allSelected =
                  groupJobIds.length > 0 &&
                  selectedCount === groupJobIds.length;
                const partiallySelected =
                  selectedCount > 0 && selectedCount < groupJobIds.length;
                const progress = groupProgress(group);
                const status = groupStatus(group);
                return (
                  <div
                    key={group.id}
                    className={cn(
                      "relative grid grid-cols-[auto_minmax(0,1fr)] border-t border-white/[0.06] transition-colors before:absolute before:bottom-3 before:left-0 before:top-3 before:w-0.5 before:origin-center before:scale-y-75 before:rounded-full before:bg-[#7482F7] before:opacity-0 before:transition motion-reduce:before:transition-none [.light_&]:border-[#E8ECF0] first:border-t-0",
                      selected && "bg-[#171D26] before:scale-y-100 before:opacity-100 [.light_&]:bg-[#F5F7FC]",
                    )}
                  >
                    <label className="flex w-12 items-start justify-center pt-5">
                      <input
                        ref={(node) => {
                          if (node) node.indeterminate = partiallySelected;
                        }}
                        type="checkbox"
                        checked={allSelected}
                        aria-checked={partiallySelected ? "mixed" : allSelected}
                        disabled={busy !== null || groupJobIds.length === 0}
                        onChange={() => toggleSelectedGroup(group.jobs)}
                        aria-label={t("Select {title}", { title: group.title })}
                        className="h-4 w-4 rounded border-white/20 accent-[#6375F5]"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => chooseGroup(group.id)}
                      aria-pressed={selected}
                      className="group min-w-0 px-1 py-4 pr-4 text-left transition hover:bg-white/[0.025] [.light_&]:hover:bg-[#F8F9FB]"
                    >
                      <div className="flex min-w-0 items-start gap-3">
                        <span
                          className={cn(
                            "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                            statusDot(group),
                          )}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex min-w-0 items-center justify-between gap-3">
                            <span className="truncate text-sm font-medium leading-5 text-[#E9EDF2] [.light_&]:text-[#18212B]">
                              {group.title}
                            </span>
                            <ChevronRight
                              className={cn(
                                "h-4 w-4 shrink-0 text-[#707A87] transition group-hover:translate-x-0.5 motion-reduce:transform-none motion-reduce:transition-none",
                                selected &&
                                  "text-[#8EA5FF] [.light_&]:text-[#4B5FDD]",
                              )}
                            />
                          </span>
                          <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-[18px] text-[#7F8996] [.light_&]:text-[#667085]">
                            <span>{t(status)}</span>
                            <span className="font-mono tabular-nums">
                              {t("{completed}/{total} complete", {
                                completed: group.completedJobs.length,
                                total: group.jobs.length,
                              })}
                            </span>
                            {group.failedCount > 0 ? (
                              <span className="text-[#F06F73]">
                                {t("{n} failed", { n: group.failedCount })}
                              </span>
                            ) : null}
                          </span>
                          <span className="mt-3 flex items-center gap-3">
                            <span
                              aria-hidden="true"
                              className="h-1 flex-1 overflow-hidden rounded-full bg-white/[0.07] [.light_&]:bg-[#E8ECF0]"
                            >
                              <span
                                className={cn(
                                  "block h-full rounded-full transition-[width] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                                  progressTone(group),
                                )}
                                style={{ width: `${progress}%` }}
                              />
                            </span>
                            <span className="w-8 text-right font-mono text-xs tabular-nums text-[#8993A1] [.light_&]:text-[#667085]">
                              {progress}%
                            </span>
                          </span>
                        </span>
                      </div>
                    </button>
                  </div>
                );
              })
            ) : (
              <div className="px-6 py-16 text-center text-sm leading-6 text-[#8993A1] [.light_&]:text-[#667085]">
                {filter === "active"
                  ? t("No active workload")
                  : filter === "attention"
                    ? t("No blocked active work")
                    : t(
                        "Generate a remix to see progress, preview, and download controls here.",
                      )}
              </div>
            )}
          </div>
        </div>

        <div
          ref={inspectorAnchorRef}
          tabIndex={-1}
          className="min-w-0 scroll-mt-4 border-t border-white/[0.07] outline-none [.light_&]:border-[#DCE2EA] xl:border-l xl:border-t-0"
        >
          <RemixTaskInspector
            group={selectedGroup}
            busy={busy}
            busyActionReason={busyActionReason}
            selectedJobIds={selectedJobIds}
            expandedErrorJobIds={expandedErrorJobIds}
            renamingGroupId={renamingGroupId}
            renameDraft={renameDraft}
            setRenameDraft={setRenameDraft}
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
        </div>
      </div>
    </section>
  );
}
