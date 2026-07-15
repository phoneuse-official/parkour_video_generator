"use client";

import type { Dispatch, SetStateAction } from "react";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  HardDrive,
  Pencil,
  Play,
  RefreshCw,
  StopCircle,
  Trash2,
  X,
} from "lucide-react";
import {
  CompactRemixJobRow,
  isVariantJob,
} from "@/components/create/remix-job-row";
import { RemixVariantStatusGrid } from "@/components/create/remix-variant-status-grid";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { videoWorkerApi } from "@/lib/videoWorkerApi";
import type { Job } from "@/types";

export type RemixJobGroupView = {
  id: string;
  title: string;
  primaryJob: Job;
  jobs: Job[];
  completedJobs: Job[];
  activeCount: number;
  processingCount: number;
  queuedCount: number;
  failedCount: number;
  variantCount: number;
  createdAt: string;
  latestUpdatedAt: string;
};

export type RemixJobDayGroupView = {
  id: string;
  label: string;
  detail: string;
  groups: RemixJobGroupView[];
  jobCount: number;
  completedCount: number;
  processingCount: number;
  queuedCount: number;
  failedCount: number;
};

type RemixJobHistorySectionProps = {
  jobDayGroups: RemixJobDayGroupView[];
  busy: string | null;
  busyActionReason: string | null;
  allSelectableSelected: boolean;
  selectAllDisabledReason: string | null;
  pauseSelectedDisabledReason: string | null;
  startSelectedDisabledReason: string | null;
  deleteSelectedDisabledReason: string | null;
  selectedActiveJobIds: string[];
  selectedStartableJobIds: string[];
  selectedDeleteCount: number;
  selectedJobIds: Set<string>;
  expandedGroupIds: Set<string>;
  collapsedGroupIds: Set<string>;
  expandedVariantRowsGroupIds: Set<string>;
  expandedErrorJobIds: Set<string>;
  renamingGroupId: string | null;
  renameDraft: string;
  setRenameDraft: Dispatch<SetStateAction<string>>;
  toggleAllSelectedJobs: () => void;
  runBatchJobAction: (action: "pause" | "start") => Promise<void>;
  deleteSelectedJobs: () => Promise<void>;
  refreshJobs: () => Promise<unknown>;
  toggleSelectedGroup: (jobs: Job[]) => void;
  toggleGroup: (groupId: string, isExpanded: boolean) => void;
  openRenameGroup: (group: RemixJobGroupView) => void;
  cancelRenameGroup: () => void;
  renameGroup: (group: RemixJobGroupView) => Promise<void>;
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
  toggleVariantRows: (groupId: string) => void;
  toggleSelectedJob: (jobId: string) => void;
  previewRemixJob: (jobId: string) => Promise<void>;
  downloadRemixJob: (job: Job) => Promise<void>;
  runJobAction: (
    label: string,
    action: () => Promise<unknown>,
  ) => Promise<void>;
  stopJobWithConfirmation: (job: Job) => void;
  openBatchVariantDialog: (job: Job) => void;
  deleteJobWithConfirmation: (job: Job) => void;
  toggleErrorDetails: (jobId: string) => void;
};

function groupCompletionPercent(group: RemixJobGroupView): number {
  if (group.jobs.length === 0) return 0;
  return Math.round((group.completedJobs.length / group.jobs.length) * 100);
}

function groupStatusLabel(group: RemixJobGroupView): string {
  if (group.processingCount > 0) return "Running";
  if (group.queuedCount > 0) return "Queued";
  if (group.failedCount > 0) return "Failed";
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0)
    return "Complete";
  return "Idle";
}

function groupStatusDotClass(group: RemixJobGroupView): string {
  if (group.processingCount > 0) return "bg-blue-500";
  if (group.queuedCount > 0) return "bg-amber-500";
  if (group.failedCount > 0) return "bg-red-500";
  if (
    group.completedJobs.length === group.jobs.length &&
    group.jobs.length > 0
  ) {
    return "bg-emerald-500";
  }
  return "bg-zinc-400";
}

function groupDisplayPriority(group: RemixJobGroupView): number {
  if (group.processingCount > 0 || group.queuedCount > 0) return 0;
  if (group.failedCount > 0) return 1;
  if (group.completedJobs.length === group.jobs.length) return 2;
  return 3;
}

export function RemixJobHistorySection({
  jobDayGroups,
  busy,
  busyActionReason,
  allSelectableSelected,
  selectAllDisabledReason,
  pauseSelectedDisabledReason,
  startSelectedDisabledReason,
  deleteSelectedDisabledReason,
  selectedActiveJobIds,
  selectedStartableJobIds,
  selectedDeleteCount,
  selectedJobIds,
  expandedGroupIds,
  collapsedGroupIds,
  expandedVariantRowsGroupIds,
  expandedErrorJobIds,
  renamingGroupId,
  renameDraft,
  setRenameDraft,
  toggleAllSelectedJobs,
  runBatchJobAction,
  deleteSelectedJobs,
  refreshJobs,
  toggleSelectedGroup,
  toggleGroup,
  openRenameGroup,
  cancelRenameGroup,
  renameGroup,
  cleanupFolderCache,
  downloadJobBundle,
  toggleVariantRows,
  toggleSelectedJob,
  previewRemixJob,
  downloadRemixJob,
  runJobAction,
  stopJobWithConfirmation,
  openBatchVariantDialog,
  deleteJobWithConfirmation,
  toggleErrorDetails,
}: RemixJobHistorySectionProps) {
  const t = useT();
  const hasJobs = jobDayGroups.some((group) => group.jobCount > 0);
  const hasSelection = selectedJobIds.size > 0;
  const totals = jobDayGroups.reduce(
    (summary, group) => ({
      completed: summary.completed + group.completedCount,
      running: summary.running + group.processingCount + group.queuedCount,
      failed: summary.failed + group.failedCount,
    }),
    { completed: 0, running: 0, failed: 0 },
  );

  return (
    <section className="min-w-0 rounded-xl border border-white/[0.08] bg-[#111419] p-5 [.light_&]:border-zinc-200/80 [.light_&]:bg-white [.light_&]:shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-zinc-100 [.light_&]:text-zinc-950">
            {t("Review and export")}
          </h2>
          {hasJobs ? (
            <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-2 text-xs font-medium text-zinc-400 [.light_&]:text-zinc-500">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                {t("{n} active", { n: totals.running })}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {t("{n} completed", { n: totals.completed })}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                {t("{n} failed", { n: totals.failed })}
              </span>
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2 lg:justify-end">
          {hasJobs ? (
            <button
              type="button"
              onClick={toggleAllSelectedJobs}
              disabled={Boolean(selectAllDisabledReason)}
              title={selectAllDisabledReason ?? undefined}
              className="inline-flex items-center gap-2 rounded-lg border border-white/[0.1] px-3 py-2 text-sm font-semibold text-zinc-300 transition hover:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-50 [.light_&]:border-zinc-200 [.light_&]:text-zinc-700 [.light_&]:hover:bg-zinc-50"
            >
              <Check className="h-4 w-4" />
              {allSelectableSelected ? t("Clear selection") : t("Select all")}
            </button>
          ) : null}
          {hasSelection ? (
            <>
              <button
                type="button"
                onClick={() => void runBatchJobAction("pause")}
                disabled={Boolean(pauseSelectedDisabledReason)}
                title={pauseSelectedDisabledReason ?? undefined}
                className="inline-flex items-center gap-2 rounded-lg border border-amber-500/35 px-3 py-2 text-sm font-semibold text-amber-300 hover:bg-amber-500/10 disabled:cursor-not-allowed disabled:opacity-50 [.light_&]:border-amber-200 [.light_&]:text-amber-700 [.light_&]:hover:bg-amber-50"
              >
                <StopCircle className="h-4 w-4" />
                {busy === "pause-batch"
                  ? t("Pausing...")
                  : `${t("Pause selected")}${selectedActiveJobIds.length > 0 ? ` (${selectedActiveJobIds.length})` : ""}`}
              </button>
              <button
                type="button"
                onClick={() => void runBatchJobAction("start")}
                disabled={Boolean(startSelectedDisabledReason)}
                title={startSelectedDisabledReason ?? undefined}
                className="inline-flex items-center gap-2 rounded-lg border border-blue-500/35 px-3 py-2 text-sm font-semibold text-blue-300 hover:bg-blue-500/10 disabled:cursor-not-allowed disabled:opacity-50 [.light_&]:border-blue-200 [.light_&]:text-blue-700 [.light_&]:hover:bg-blue-50"
              >
                <Play className="h-4 w-4" />
                {busy === "start-batch"
                  ? t("Starting...")
                  : `${t("Start selected")}${selectedStartableJobIds.length > 0 ? ` (${selectedStartableJobIds.length})` : ""}`}
              </button>
              <button
                type="button"
                onClick={deleteSelectedJobs}
                disabled={Boolean(deleteSelectedDisabledReason)}
                title={deleteSelectedDisabledReason ?? undefined}
                className="inline-flex items-center gap-2 rounded-lg border border-red-500/35 px-3 py-2 text-sm font-semibold text-red-300 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50 [.light_&]:border-red-200 [.light_&]:text-red-700 [.light_&]:hover:bg-red-50"
              >
                <Trash2 className="h-4 w-4" />
                {t("Delete selected")}
                {selectedDeleteCount > 0 ? ` (${selectedDeleteCount})` : ""}
              </button>
            </>
          ) : null}
          <button
            type="button"
            onClick={() => void refreshJobs()}
            disabled={busy !== null}
            title={busyActionReason ?? undefined}
            className="inline-flex items-center gap-2 rounded-lg border border-white/[0.1] px-3 py-2 text-sm font-semibold text-zinc-300 transition hover:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-50 [.light_&]:border-zinc-200 [.light_&]:text-zinc-700 [.light_&]:hover:bg-zinc-50"
          >
            <RefreshCw className="h-4 w-4" />
            {t("Refresh")}
          </button>
        </div>
      </div>
      <div className="grid gap-5">
        {jobDayGroups.map((dayGroup) => (
          <section key={dayGroup.id} className="min-w-0">
            <div className="flex flex-col gap-2 border-b border-white/[0.07] pb-3 [.light_&]:border-zinc-200/70 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="text-sm font-semibold text-zinc-100 [.light_&]:text-zinc-900">
                  {t(dayGroup.label)}
                </div>
                <div className="mt-1 text-xs text-zinc-400 [.light_&]:text-zinc-500">
                  {t(dayGroup.detail)}
                </div>
              </div>
              <div className="flex flex-wrap gap-2 text-xs text-zinc-400 [.light_&]:text-zinc-500">
                <span>
                  {dayGroup.groups.length === 1
                    ? t("1 folder")
                    : t("{n} folders", { n: dayGroup.groups.length })}
                </span>
                <span>
                  {dayGroup.jobCount === 1
                    ? t("1 item")
                    : t("{n} items", { n: dayGroup.jobCount })}
                </span>
              </div>
            </div>
            <div className="mt-3 grid gap-3">
              {[...dayGroup.groups]
                .sort(
                  (left, right) =>
                    groupDisplayPriority(left) - groupDisplayPriority(right) ||
                    right.latestUpdatedAt.localeCompare(left.latestUpdatedAt),
                )
                .map((group) => {
                  const groupIsExpanded =
                    expandedGroupIds.has(group.id) &&
                    !collapsedGroupIds.has(group.id);
                  const downloadableJobIds = group.completedJobs.map(
                    (job) => job.id,
                  );
                  const cleanableJobIds = group.completedJobs.map(
                    (job) => job.id,
                  );
                  const groupSelectableJobIds = group.jobs.map((job) => job.id);
                  const groupSelectedCount = groupSelectableJobIds.filter(
                    (jobId) => selectedJobIds.has(jobId),
                  ).length;
                  const groupAllSelected =
                    groupSelectableJobIds.length > 0 &&
                    groupSelectedCount === groupSelectableJobIds.length;
                  const groupPartiallySelected =
                    groupSelectedCount > 0 &&
                    groupSelectedCount < groupSelectableJobIds.length;
                  const groupProgress = groupCompletionPercent(group);
                  const primaryJobs = group.jobs.filter(
                    (job) => !isVariantJob(job),
                  );
                  const variantJobs = group.jobs.filter(isVariantJob);
                  const attentionVariantJobs = variantJobs.filter(
                    (job) =>
                      job.status !== "COMPLETED" && job.status !== "QUEUED",
                  );
                  const secondaryVariantJobs = variantJobs.filter(
                    (job) =>
                      job.status === "COMPLETED" || job.status === "QUEUED",
                  );
                  const variantRowsExpanded =
                    expandedVariantRowsGroupIds.has(group.id);
                  const visibleJobs = [
                    ...primaryJobs,
                    ...attentionVariantJobs,
                    ...(variantRowsExpanded ? secondaryVariantJobs : []),
                  ];

                  return (
                    <article
                      key={group.id}
                      className="min-w-0 overflow-visible rounded-xl border border-white/[0.08] bg-white/[0.018] [.light_&]:border-zinc-200/80 [.light_&]:bg-white"
                    >
                      <div className="grid gap-3 p-3.5 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-center">
                        <div className="flex min-w-0 gap-3">
                          <label
                            className={cn(
                              "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition",
                              groupAllSelected || groupPartiallySelected
                                ? "border-blue-500/35 bg-blue-500/10 text-blue-300 [.light_&]:border-blue-300 [.light_&]:bg-blue-50 [.light_&]:text-blue-700"
                                : "border-white/[0.1] text-zinc-400 hover:bg-white/[0.05] [.light_&]:border-zinc-200 [.light_&]:text-zinc-500 [.light_&]:hover:bg-zinc-50",
                              groupSelectableJobIds.length === 0 &&
                                "cursor-not-allowed opacity-50",
                            )}
                          >
                            <input
                              ref={(node) => {
                                if (node) {
                                  node.indeterminate = groupPartiallySelected;
                                }
                              }}
                              type="checkbox"
                              checked={groupAllSelected}
                              aria-checked={
                                groupPartiallySelected ? "mixed" : groupAllSelected
                              }
                              disabled={
                                busy !== null ||
                                groupSelectableJobIds.length === 0
                              }
                              onChange={() => toggleSelectedGroup(group.jobs)}
                              aria-label={t("Select {title}", {
                                title: group.title,
                              })}
                              className="h-4 w-4"
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              toggleGroup(group.id, groupIsExpanded)
                            }
                            aria-expanded={groupIsExpanded}
                            aria-label={
                              groupIsExpanded
                                ? t("Collapse {title}", { title: group.title })
                                : t("Expand {title}", { title: group.title })
                            }
                            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] bg-white/[0.025] text-zinc-400 transition hover:bg-white/[0.06] [.light_&]:border-zinc-200 [.light_&]:bg-zinc-50 [.light_&]:text-zinc-500 [.light_&]:hover:bg-zinc-100"
                          >
                            {groupIsExpanded ? (
                              <ChevronDown className="h-4 w-4 text-muted-foreground" />
                            ) : (
                              <ChevronRight className="h-4 w-4 text-muted-foreground" />
                            )}
                          </button>
                          <div className="grid min-w-0 flex-1 gap-2">
                            <div className="flex min-w-0 items-start gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                  <Folder className="h-4 w-4 shrink-0 text-zinc-500 [.light_&]:text-zinc-400" />
                                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400 [.light_&]:text-zinc-500">
                                    <span
                                      className={cn(
                                        "h-1.5 w-1.5 rounded-full",
                                        groupStatusDotClass(group),
                                      )}
                                    />
                                    {t(groupStatusLabel(group))}
                                  </span>
                                  {group.failedCount > 0 &&
                                  (group.processingCount > 0 ||
                                    group.queuedCount > 0) ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-300 [.light_&]:text-red-700">
                                      <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                                      {t("{n} failed", {
                                        n: group.failedCount,
                                      })}
                                    </span>
                                  ) : null}
                                </div>
                                {renamingGroupId === group.id ? (
                                  <form
                                    className="mt-1 flex min-w-0 max-w-2xl gap-2"
                                    onSubmit={(event) => {
                                      event.preventDefault();
                                      void renameGroup(group);
                                    }}
                                  >
                                    <input
                                      value={renameDraft}
                                      onChange={(event) =>
                                        setRenameDraft(event.target.value)
                                      }
                                      onKeyDown={(event) => {
                                        if (event.key === "Escape") {
                                          event.preventDefault();
                                          cancelRenameGroup();
                                        }
                                      }}
                                      disabled={busy !== null}
                                      maxLength={140}
                                      autoFocus
                                      className="h-9 min-w-0 flex-1 rounded-lg border border-white/[0.1] bg-white/[0.03] px-3 text-sm font-semibold outline-none focus:border-blue-500 [.light_&]:border-zinc-200 [.light_&]:bg-white"
                                      aria-label={t("Parent folder name")}
                                    />
                                    <button
                                      type="submit"
                                      disabled={busy !== null}
                                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-50 [.light_&]:border-emerald-200 [.light_&]:text-emerald-700 [.light_&]:hover:bg-emerald-50"
                                      aria-label={t("Save parent name")}
                                    >
                                      <Check className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={cancelRenameGroup}
                                      disabled={busy !== null}
                                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] text-zinc-400 hover:bg-white/[0.05] disabled:opacity-50 [.light_&]:border-zinc-200 [.light_&]:text-zinc-500 [.light_&]:hover:bg-zinc-50"
                                      aria-label={t("Cancel parent rename")}
                                    >
                                      <X className="h-3.5 w-3.5" />
                                    </button>
                                  </form>
                                ) : (
                                  <span className="mt-1 block truncate text-sm font-semibold text-zinc-100 [.light_&]:text-zinc-950">
                                    {group.title}
                                  </span>
                                )}
                              </div>
                              {renamingGroupId !== group.id && (
                                <button
                                  type="button"
                                  onClick={() => openRenameGroup(group)}
                                  disabled={busy !== null}
                                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100 disabled:opacity-50 [.light_&]:border-zinc-200 [.light_&]:text-zinc-500 [.light_&]:hover:bg-zinc-50 [.light_&]:hover:text-zinc-900"
                                  aria-label={t("Rename {title}", {
                                    title: group.title,
                                  })}
                                  title={t("Rename parent")}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                            <div className="grid gap-2">
                              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-400 [.light_&]:text-zinc-500">
                                <span>
                                  {t("{completed}/{total} complete", {
                                    completed: group.completedJobs.length,
                                    total: group.jobs.length,
                                  })}
                                </span>
                                <span>
                                  {group.variantCount === 1
                                    ? t("1 variant")
                                    : t("{n} variants", {
                                        n: group.variantCount,
                                      })}
                                </span>
                                {groupSelectedCount > 0 && (
                                  <span>
                                    {t("{selected}/{total} selected", {
                                      selected: groupSelectedCount,
                                      total: groupSelectableJobIds.length,
                                    })}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="h-1 min-w-[8rem] flex-1 overflow-hidden rounded-full bg-white/[0.08] [.light_&]:bg-zinc-200">
                                  <span
                                    className="block h-full rounded-full bg-blue-500 transition-[width] duration-200"
                                    style={{ width: `${groupProgress}%` }}
                                  />
                                </span>
                                <span className="w-9 text-right text-[11px] font-medium tabular-nums text-zinc-400 [.light_&]:text-zinc-500">
                                  {groupProgress}%
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2 lg:justify-end">
                          {cleanableJobIds.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                void cleanupFolderCache(
                                  cleanableJobIds,
                                  group.title,
                                  group.id,
                                )
                              }
                              disabled={busy !== null}
                              className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/[0.1] px-3 py-2 text-xs font-semibold text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100 disabled:opacity-50 [.light_&]:border-zinc-200 [.light_&]:text-zinc-600 [.light_&]:hover:bg-zinc-50 [.light_&]:hover:text-zinc-950"
                            >
                              <HardDrive className="h-3.5 w-3.5" />
                              {busy === `cleanup-folder:${group.id}`
                                ? t("Cleaning...")
                                : t("Clean cache")}
                            </button>
                          )}
                          {downloadableJobIds.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                void downloadJobBundle(
                                  downloadableJobIds,
                                  group.title,
                                  group.id,
                                )
                              }
                              disabled={busy !== null}
                              className="inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-100 px-3 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-50 [.light_&]:bg-zinc-950 [.light_&]:text-white [.light_&]:hover:bg-zinc-800"
                            >
                              <Archive className="h-3.5 w-3.5" />
                              {busy === `download-folder:${group.id}`
                                ? t("Preparing...")
                                : t("Download folder")}
                            </button>
                          )}
                        </div>
                      </div>

                      {groupIsExpanded && (
                        <div className="border-t border-white/[0.07] [.light_&]:border-zinc-200/70">
                          {group.variantCount > 0 ? (
                            <div className="px-3 py-3">
                              <RemixVariantStatusGrid
                                group={group}
                                className="max-w-2xl"
                              />
                            </div>
                          ) : null}
                          <div className="border-t border-white/[0.06] [.light_&]:border-zinc-200/60">
                            {visibleJobs.map((job) => (
                              <CompactRemixJobRow
                                key={job.id}
                                job={job}
                                selected={selectedJobIds.has(job.id)}
                                disabled={busy !== null}
                                disabledReason={busyActionReason}
                                errorExpanded={expandedErrorJobIds.has(job.id)}
                                onSelect={() => toggleSelectedJob(job.id)}
                                onPreview={() => void previewRemixJob(job.id)}
                                onDownload={() => void downloadRemixJob(job)}
                                onRetry={() =>
                                  void runJobAction("retry", () =>
                                    videoWorkerApi.retryJob(job.id),
                                  )
                                }
                                onStop={() => stopJobWithConfirmation(job)}
                                onCreateVariants={() =>
                                  openBatchVariantDialog(job)
                                }
                                onDelete={() =>
                                  deleteJobWithConfirmation(job)
                                }
                                onToggleError={() =>
                                  toggleErrorDetails(job.id)
                                }
                              />
                            ))}
                          </div>

                          {secondaryVariantJobs.length > 0 && (
                            <div className="border-t border-white/[0.06] px-3 py-2 [.light_&]:border-zinc-200/60">
                              <button
                                type="button"
                                onClick={() => toggleVariantRows(group.id)}
                                aria-expanded={variantRowsExpanded}
                                className="inline-flex items-center gap-2 rounded-md border border-white/[0.1] px-2.5 py-1.5 text-xs font-semibold text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100 [.light_&]:border-zinc-200 [.light_&]:text-zinc-600 [.light_&]:hover:bg-zinc-50 [.light_&]:hover:text-zinc-950"
                              >
                                {variantRowsExpanded ? (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronRight className="h-3.5 w-3.5" />
                                )}
                                {variantRowsExpanded
                                  ? t("Hide details")
                                  : t("Show details")}
                                <span aria-hidden="true">·</span>
                                {t("{n} variants", {
                                  n: secondaryVariantJobs.length,
                                })}
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
            </div>
          </section>
        ))}
        {jobDayGroups.length === 0 && (
          <div className="rounded-xl border border-dashed border-white/[0.1] p-10 text-center text-sm text-zinc-400 [.light_&]:border-zinc-200 [.light_&]:text-zinc-500">
            {t(
              "Generate a remix to see progress, preview, and download controls here.",
            )}
          </div>
        )}
      </div>
    </section>
  );
}
