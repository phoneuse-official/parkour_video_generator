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
  expandedQueuedVariantGroupIds: Set<string>;
  expandedErrorJobIds: Set<string>;
  renamingGroupId: string | null;
  renameDraft: string;
  setRenameDraft: Dispatch<SetStateAction<string>>;
  toggleAllSelectedJobs: () => void;
  runBatchJobAction: (action: "pause" | "start") => Promise<void>;
  deleteSelectedJobs: () => Promise<void>;
  refreshBootstrap: () => Promise<void>;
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
  toggleQueuedVariants: (groupId: string) => void;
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
  if (group.failedCount > 0) return "Failed";
  if (group.processingCount > 0) return "Running";
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0)
    return "Complete";
  if (group.queuedCount > 0) return "Queued";
  return "Idle";
}

function groupStatusToneClass(group: RemixJobGroupView): string {
  if (group.failedCount > 0)
    return "border-red-500/30 bg-red-500/10 text-red-300";
  if (group.processingCount > 0)
    return "border-blue-500/30 bg-blue-500/10 text-blue-300";
  if (
    group.completedJobs.length === group.jobs.length &&
    group.jobs.length > 0
  ) {
    return "border-green-500/30 bg-green-500/10 text-green-300";
  }
  return "border-amber-500/30 bg-amber-500/10 text-amber-200";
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
  expandedQueuedVariantGroupIds,
  expandedErrorJobIds,
  renamingGroupId,
  renameDraft,
  setRenameDraft,
  toggleAllSelectedJobs,
  runBatchJobAction,
  deleteSelectedJobs,
  refreshBootstrap,
  toggleSelectedGroup,
  toggleGroup,
  openRenameGroup,
  cancelRenameGroup,
  renameGroup,
  cleanupFolderCache,
  downloadJobBundle,
  toggleQueuedVariants,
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
    <section className="min-w-0 rounded-lg border border-border bg-card p-5">
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-base font-semibold">{t("Review and export")}</h2>
          {hasJobs ? (
            <div className="mt-2 flex flex-wrap gap-2 text-xs font-semibold">
              <span className="rounded-full border border-blue-500/30 bg-blue-500/10 px-2.5 py-1 text-blue-300">
                {t("{n} running", { n: totals.running })}
              </span>
              <span className="rounded-full border border-green-500/30 bg-green-500/10 px-2.5 py-1 text-green-300">
                {t("{n} completed", { n: totals.completed })}
              </span>
              <span className="rounded-full border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-red-300">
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
              className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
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
                className="inline-flex items-center gap-2 rounded-lg border border-yellow-500 px-3 py-2 text-sm font-semibold text-yellow-400 hover:bg-yellow-500 hover:text-black disabled:cursor-not-allowed disabled:opacity-50"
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
                className="inline-flex items-center gap-2 rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-300 hover:bg-blue-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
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
                className="inline-flex items-center gap-2 rounded-lg border border-red-500 px-3 py-2 text-sm font-semibold text-red-400 hover:bg-red-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
                {t("Delete selected")}
                {selectedDeleteCount > 0 ? ` (${selectedDeleteCount})` : ""}
              </button>
            </>
          ) : null}
          <button
            type="button"
            onClick={() => refreshBootstrap()}
            disabled={busy !== null}
            title={busyActionReason ?? undefined}
            className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className="h-4 w-4" />
            {t("Refresh")}
          </button>
        </div>
      </div>
      <div className="grid gap-5">
        {jobDayGroups.map((dayGroup) => (
          <section
            key={dayGroup.id}
            className="min-w-0 rounded-lg border border-border/80 bg-background/40 p-3"
          >
            <div className="flex flex-col gap-2 px-1 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="text-base font-semibold">
                  {t(dayGroup.label)}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {t(dayGroup.detail)}
                </div>
              </div>
              <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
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
                <span>
                  {t("{n} completed", { n: dayGroup.completedCount })}
                </span>
                {dayGroup.processingCount > 0 && (
                  <span>
                    {t("{n} running", { n: dayGroup.processingCount })}
                  </span>
                )}
                {dayGroup.queuedCount > 0 && (
                  <span>{t("{n} queued", { n: dayGroup.queuedCount })}</span>
                )}
                {dayGroup.failedCount > 0 && (
                  <span>{t("{n} failed", { n: dayGroup.failedCount })}</span>
                )}
              </div>
            </div>
            <div className="mt-3 grid gap-3">
              {[...dayGroup.groups]
                .sort(
                  (left, right) =>
                    groupDisplayPriority(left) - groupDisplayPriority(right) ||
                    right.latestUpdatedAt.localeCompare(left.latestUpdatedAt),
                )
                .map((group, groupIndex) => {
                  const groupShouldAutoExpand =
                    group.processingCount > 0 || group.queuedCount > 0;
                  const groupIsExpanded =
                    expandedGroupIds.has(group.id) ||
                    (groupShouldAutoExpand && !collapsedGroupIds.has(group.id));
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
                  const groupComplete =
                    group.completedJobs.length === group.jobs.length &&
                    group.jobs.length > 0;
                  const primaryJobs = group.jobs.filter(
                    (job) => !isVariantJob(job),
                  );
                  const variantJobs = group.jobs.filter(isVariantJob);
                  const queuedVariantJobs = variantJobs.filter(
                    (job) => job.status === "QUEUED",
                  );
                  const visibleVariantJobs = variantJobs.filter(
                    (job) => job.status !== "QUEUED",
                  );
                  const queuedVariantsExpanded =
                    expandedQueuedVariantGroupIds.has(group.id);
                  const queuedVariantsVisible =
                    queuedVariantsExpanded || queuedVariantJobs.length <= 8;
                  const visibleJobs = [
                    ...primaryJobs,
                    ...visibleVariantJobs,
                    ...(queuedVariantsVisible ? queuedVariantJobs : []),
                  ];

                  return (
                    <article
                      key={group.id}
                      className={cn(
                        "min-w-0 overflow-visible rounded-lg border border-border bg-background shadow-sm",
                        group.failedCount > 0
                          ? "border-l-4 border-l-red-500/70"
                          : group.processingCount > 0
                            ? "border-l-4 border-l-blue-500/70"
                            : groupComplete
                              ? "border-l-4 border-l-green-500/70"
                              : "border-l-4 border-l-border",
                      )}
                    >
                      <div className="grid gap-3 bg-card/60 p-4 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-start">
                        <div className="flex min-w-0 gap-3">
                          <label
                            className={cn(
                              "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border",
                              groupAllSelected || groupPartiallySelected
                                ? "border-blue-500 bg-blue-500/10 text-blue-300"
                                : "border-border text-muted-foreground hover:bg-muted",
                              groupSelectableJobIds.length === 0 &&
                                "cursor-not-allowed opacity-50",
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={groupAllSelected}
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
                            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted"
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
                                  <Folder className="h-4 w-4 shrink-0 text-blue-400" />
                                  <span className="rounded-md border border-blue-500/30 bg-blue-500/10 px-2 py-0.5 text-[11px] font-semibold text-blue-300">
                                    {t("Parent {n}", { n: groupIndex + 1 })}
                                  </span>
                                  <span
                                    className={cn(
                                      "rounded-md border px-2 py-0.5 text-[11px] font-semibold",
                                      groupStatusToneClass(group),
                                    )}
                                  >
                                    {t(groupStatusLabel(group))}
                                  </span>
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
                                      className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-sm font-semibold outline-none focus:border-blue-500"
                                      aria-label={t("Parent folder name")}
                                    />
                                    <button
                                      type="submit"
                                      disabled={busy !== null}
                                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-green-500 text-green-400 hover:bg-green-500 hover:text-white disabled:opacity-50"
                                      aria-label={t("Save parent name")}
                                    >
                                      <Check className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={cancelRenameGroup}
                                      disabled={busy !== null}
                                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-muted disabled:opacity-50"
                                      aria-label={t("Cancel parent rename")}
                                    >
                                      <X className="h-3.5 w-3.5" />
                                    </button>
                                  </form>
                                ) : (
                                  <span className="mt-1 block truncate text-sm font-semibold">
                                    {group.title}
                                  </span>
                                )}
                              </div>
                              {renamingGroupId !== group.id && (
                                <button
                                  type="button"
                                  onClick={() => openRenameGroup(group)}
                                  disabled={busy !== null}
                                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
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
                              <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                                <span>
                                  {group.jobs.length === 1
                                    ? t("1 item")
                                    : t("{n} items", { n: group.jobs.length })}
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
                                <span className="h-1.5 min-w-[8rem] flex-1 overflow-hidden rounded-full bg-muted">
                                  <span
                                    className={cn(
                                      "block h-full transition-[width] duration-200",
                                      group.failedCount > 0
                                        ? "bg-red-500"
                                        : group.processingCount > 0
                                          ? "bg-blue-500"
                                          : groupComplete
                                            ? "bg-green-500"
                                            : "bg-amber-500",
                                    )}
                                    style={{ width: `${groupProgress}%` }}
                                  />
                                </span>
                                <span className="w-9 text-right text-[11px] font-semibold text-muted-foreground">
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
                              className="inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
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
                              className="inline-flex items-center justify-center gap-2 rounded-lg border border-green-500 px-3 py-2 text-xs font-semibold text-green-400 hover:bg-green-500 hover:text-white disabled:opacity-50"
                            >
                              <Archive className="h-3.5 w-3.5" />
                              {busy === `download-folder:${group.id}`
                                ? t("Preparing...")
                                : t("Download folder")}
                            </button>
                          )}
                        </div>
                        {group.variantCount > 0 && (
                          <div className="min-w-0 xl:col-span-2 xl:pl-[6.5rem]">
                            <RemixVariantStatusGrid
                              group={group}
                              className="max-w-2xl"
                            />
                          </div>
                        )}
                      </div>

                      {groupIsExpanded && (
                        <div className="border-t border-border">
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
                              onDelete={() => deleteJobWithConfirmation(job)}
                              onToggleError={() => toggleErrorDetails(job.id)}
                            />
                          ))}

                          {queuedVariantJobs.length > 8 && (
                            <div className="border-t border-border/60 px-3 py-2">
                              <button
                                type="button"
                                onClick={() => toggleQueuedVariants(group.id)}
                                className="inline-flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
                              >
                                {queuedVariantsExpanded ? (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronRight className="h-3.5 w-3.5" />
                                )}
                                {queuedVariantsExpanded
                                  ? t("Hide {n} queued variants", {
                                      n: queuedVariantJobs.length,
                                    })
                                  : t("Show {n} queued variants", {
                                      n: queuedVariantJobs.length,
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
          <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            {t(
              "Generate a remix to see progress, preview, and download controls here.",
            )}
          </div>
        )}
      </div>
    </section>
  );
}
