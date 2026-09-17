"use client";

import {
  useEffect,
  useId,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  Folder,
  HardDrive,
  Pencil,
  X,
} from "lucide-react";
import {
  CompactRemixJobRow,
  isVariantJob,
} from "@/components/create/remix-job-row";
import type { RemixJobGroup } from "@/components/create/remix-panel-model";
import { RemixVariantStatusGrid } from "@/components/create/remix-variant-status-grid";
import { useLanguage, useT } from "@/lib/i18n";
import { remixFailureDisposition } from "@/lib/remixFailureDisposition";
import { cn } from "@/lib/utils";
import type { Job } from "@/types";

type RemixTaskInspectorProps = {
  group: RemixJobGroup;
  groupOrdinal: number;
  groupAllSelected: boolean;
  groupPartiallySelected: boolean;
  busy: string | null;
  busyActionReason: string | null;
  selectedJobIds: Set<string>;
  expandedErrorJobIds: Set<string>;
  renamingGroupId: string | null;
  renameDraft: string;
  setRenameDraft: Dispatch<SetStateAction<string>>;
  onActivate: () => void;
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

function jobsProgressPercent(jobs: Job[]): number {
  if (jobs.length === 0) return 0;
  const progressTotal = jobs.reduce(
    (total, job) => total + Math.max(0, Math.min(100, job.progress)),
    0,
  );
  return Math.round(progressTotal / jobs.length);
}

function groupStatusLabel(group: RemixJobGroup): string {
  if (group.processingCount > 0) return "Running";
  if (group.queuedCount > 0) return "Queued";
  if (group.failedCount > 0) return "Failed";
  if (group.pausedCount > 0) return "Paused";
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0)
    return "Complete";
  return "Idle";
}

function groupStatusDotClass(group: RemixJobGroup): string {
  if (group.processingCount > 0) return "bg-[#667CF3]";
  if (group.queuedCount > 0) return "bg-[#C9962D]";
  if (group.failedCount > 0) return "bg-[#E66A73]";
  if (group.pausedCount > 0) return "bg-[#929AA7]";
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0)
    return "bg-[#35B982]";
  return "bg-[#929AA7]";
}

function groupProgressClass(group: RemixJobGroup): string {
  if (group.failedCount > 0) return "bg-[#E66A73] [.light_&]:bg-[#B53A45]";
  if (group.pausedCount > 0) return "bg-[#929AA7] [.light_&]:bg-[#687383]";
  if (group.processingCount > 0)
    return "bg-[#667CF3] [.light_&]:bg-[#4E63C6]";
  if (group.queuedCount > 0) return "bg-[#C9962D] [.light_&]:bg-[#956C12]";
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0)
    return "bg-[#35B982] [.light_&]:bg-[#167A53]";
  return "bg-[#929AA7] [.light_&]:bg-[#687383]";
}

function formatTaskTime(value: string, locale: string, full = false): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(locale, {
    ...(full ? { year: "numeric" as const } : {}),
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function RemixTaskInspector({
  group,
  groupOrdinal,
  groupAllSelected,
  groupPartiallySelected,
  busy,
  busyActionReason,
  selectedJobIds,
  expandedErrorJobIds,
  renamingGroupId,
  renameDraft,
  setRenameDraft,
  onActivate,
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
}: RemixTaskInspectorProps) {
  const t = useT();
  const { lang } = useLanguage();
  const titleId = useId();
  const detailsId = useId();
  const secondaryPanelId = useId();
  const autoOpenDetails =
    group.variantCount === 0 ||
    (group.failedCount > 0 && group.jobs.length <= 8);
  const [jobDetailsExpanded, setJobDetailsExpanded] =
    useState(autoOpenDetails);
  const [secondaryExpanded, setSecondaryExpanded] = useState(false);

  useEffect(() => {
    if (autoOpenDetails) setJobDetailsExpanded(true);
  }, [autoOpenDetails]);

  const downloadableJobIds = group.completedJobs.map((job) => job.id);
  const cleanableJobIds = group.completedJobs.map((job) => job.id);
  const selectedCount = group.jobs.filter((job) =>
    selectedJobIds.has(job.id),
  ).length;
  const primaryJobs = group.jobs.filter((job) => !isVariantJob(job));
  const leadJobs = primaryJobs.length > 0 ? primaryJobs : [group.primaryJob];
  const leadJobIds = new Set(leadJobs.map((job) => job.id));
  const variantJobs = group.jobs.filter((job) => !leadJobIds.has(job.id));
  const declaredVariantTarget = Math.max(
    0,
    group.primaryJob.batchVariantTarget ?? 0,
  );
  const remainingStagedVariants = Math.max(
    0,
    declaredVariantTarget - variantJobs.length,
  );
  const stagedBatchStopped =
    group.primaryJob.status === "FAILED" ||
    group.primaryJob.fanoutState === "blocked";
  const stagedFailureJob =
    group.jobs.find((job) => job.status === "FAILED") ?? group.primaryJob;
  const stagedFailureDisposition = remixFailureDisposition(stagedFailureJob);
  const progressJobs = variantJobs.length > 0 ? variantJobs : group.jobs;
  const progress = jobsProgressPercent(progressJobs);
  const completedCount = progressJobs.filter(
    (job) => job.status === "COMPLETED",
  ).length;
  const processingCount = progressJobs.filter(
    (job) => job.status === "PROCESSING",
  ).length;
  const queuedCount = progressJobs.filter(
    (job) => job.status === "QUEUED",
  ).length;
  const pausedCount = progressJobs.filter(
    (job) => job.status === "PAUSED",
  ).length;
  const activeVariantSummary = [
    processingCount > 0 ? t("{n} running", { n: processingCount }) : "",
    queuedCount > 0 ? t("{n} queued", { n: queuedCount }) : "",
    pausedCount > 0 ? t("{n} paused", { n: pausedCount }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const attentionVariantJobs = variantJobs.filter(
    (job) => job.status === "PROCESSING" || job.status === "PAUSED" || job.status === "FAILED",
  );
  const secondaryVariantJobs = variantJobs.filter(
    (job) => job.status === "COMPLETED" || job.status === "QUEUED",
  );
  const visibleJobs = [...leadJobs, ...attentionVariantJobs];
  const groupIsRenaming = renamingGroupId === group.id;
  const dateLocale = lang === "zh" ? "zh-CN" : "en-US";
  const createdAt = group.primaryJob.createdAt || group.createdAt;
  const updatedAt = group.primaryJob.updatedAt || group.latestUpdatedAt;
  const createdTime = formatTaskTime(createdAt, dateLocale);
  const createdTimeFull = formatTaskTime(createdAt, dateLocale, true);
  const updatedTimeFull = formatTaskTime(updatedAt, dateLocale, true);
  const createdLabel = lang === "zh" ? "创建于" : "Created";
  const updatedLabel = lang === "zh" ? "更新于" : "Updated";
  const timeDetails =
    updatedAt && updatedAt !== createdAt
      ? `${createdLabel}: ${createdTimeFull}\n${updatedLabel}: ${updatedTimeFull}`
      : `${createdLabel}: ${createdTimeFull}`;

  const renderJobRow = (job: Job) => (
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
      onRetry={() => void runJobAction("retry", () => retryJob(job.id))}
      onStop={() => stopJobWithConfirmation(job)}
      onCreateVariants={() => openBatchVariantDialog(job)}
      onDelete={() => deleteJobWithConfirmation(job)}
      onToggleError={() => toggleErrorDetails(job.id)}
    />
  );

  return (
    <article
      data-remix-task-card={group.id}
      data-spatial-surface="content"
      aria-labelledby={titleId}
      onFocusCapture={onActivate}
      className="min-w-0 overflow-visible rounded-[20px] border border-white/[0.09] bg-[#11161D] [.light_&]:border-black/[0.1] [.light_&]:bg-white/55"
    >
      <header className="p-4 sm:p-5">
        <div className="grid min-w-0 gap-3 sm:grid-cols-[auto_auto_minmax(0,1fr)] lg:grid-cols-[auto_auto_minmax(0,1fr)_auto] lg:items-start">
          <label
            className={cn(
              "inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-[10px] border text-[#9AA4B2] transition-colors motion-reduce:transition-none [.light_&]:text-[#687383]",
              groupAllSelected || groupPartiallySelected
                ? "border-[#667CF3]/45 bg-[#667CF3]/10 [.light_&]:border-[#4E63C6]/35 [.light_&]:bg-[#4E63C6]/[0.07]"
                : "border-white/[0.1] bg-white/[0.025] hover:bg-white/[0.05] [.light_&]:border-black/[0.1] [.light_&]:bg-white/30 [.light_&]:hover:bg-white/60",
            )}
          >
            <input
              ref={(node) => {
                if (node) node.indeterminate = groupPartiallySelected;
              }}
              type="checkbox"
              checked={groupAllSelected}
              aria-checked={
                groupPartiallySelected ? "mixed" : groupAllSelected
              }
              disabled={busy !== null || group.jobs.length === 0}
              onChange={() => toggleSelectedGroup(group.jobs)}
              aria-label={t("Select {title}", { title: group.title })}
              className="h-4 w-4 accent-[#667CF3]"
            />
          </label>
          <button
            data-spatial-control
            data-spatial-button="glass"
            type="button"
            onClick={() => setJobDetailsExpanded((current) => !current)}
            aria-expanded={jobDetailsExpanded}
            aria-controls={detailsId}
            aria-label={
              jobDetailsExpanded
                ? t("Collapse {title}", { title: group.title })
                : t("Expand {title}", { title: group.title })
            }
            className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border text-[#9AA4B2] transition-colors hover:text-white motion-reduce:transition-none [.light_&]:text-[#687383] [.light_&]:hover:text-[#202630]"
          >
            {jobDetailsExpanded ? (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            )}
          </button>

          <div className="min-w-0 sm:col-span-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-medium leading-4 text-[#9AA4B2] [.light_&]:text-[#687383]">
              <span className="inline-flex items-center gap-1.5">
                <Folder
                  className="h-3.5 w-3.5 text-[#7F8DF2] [.light_&]:text-[#4E63C6]"
                  aria-hidden="true"
                />
                {t("Parent {n}", { n: groupOrdinal })}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    groupStatusDotClass(group),
                  )}
                  aria-hidden="true"
                />
                {t(groupStatusLabel(group))}
              </span>
              {group.failedCount > 0 ? (
                <span className="text-[#F08A91] [.light_&]:text-[#B53A45]">
                  {t("{n} failed", { n: group.failedCount })}
                </span>
              ) : null}
              <time
                data-remix-created-at
                dateTime={createdAt}
                title={timeDetails}
                aria-label={`${createdLabel}: ${createdTimeFull}`}
                suppressHydrationWarning
                className="inline-flex max-w-full items-center gap-1.5 whitespace-nowrap tabular-nums"
              >
                <Clock3 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span suppressHydrationWarning>{createdTime}</span>
              </time>
            </div>

            {groupIsRenaming ? (
              <form
                className="mt-1.5 flex min-w-0 max-w-3xl gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void renameGroup(group);
                }}
              >
                <h2 id={titleId} className="sr-only">
                  {group.title}
                </h2>
                <input
                  value={renameDraft}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      cancelRenameGroup();
                    }
                  }}
                  disabled={busy !== null}
                  maxLength={140}
                  autoFocus
                  aria-label={t("Parent folder name")}
                  className="h-10 min-w-0 flex-1 rounded-[10px] border border-white/[0.1] bg-black/10 px-3 text-sm font-semibold text-[#F3F5F7] outline-none motion-reduce:transition-none [.light_&]:border-black/[0.1] [.light_&]:bg-white/45 [.light_&]:text-[#202630]"
                />
                <button
                  data-spatial-primary
                  type="submit"
                  disabled={busy !== null}
                  aria-label={t("Save parent name")}
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] text-white disabled:opacity-50"
                >
                  <Check className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  data-spatial-control
                  data-spatial-button="glass"
                  type="button"
                  onClick={cancelRenameGroup}
                  disabled={busy !== null}
                  aria-label={t("Cancel parent rename")}
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border text-[#9AA4B2] disabled:opacity-50 [.light_&]:text-[#687383]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
            ) : (
              <div className="mt-1 flex min-w-0 items-start gap-2">
                <h2
                  id={titleId}
                  title={group.title}
                  className="line-clamp-2 min-w-0 flex-1 break-words text-[15px] font-semibold leading-5 tracking-[-0.01em] text-[#F1F4F7] [overflow-wrap:anywhere] [.light_&]:text-[#202630]"
                >
                  {group.title}
                </h2>
                <button
                  data-spatial-control
                  data-spatial-button="glass"
                  type="button"
                  onClick={() => openRenameGroup(group)}
                  disabled={busy !== null}
                  aria-label={t("Rename {title}", { title: group.title })}
                  title={t("Rename parent")}
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] border text-[#9AA4B2] disabled:opacity-50 [.light_&]:text-[#687383]"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-normal leading-[18px] text-[#9AA4B2] [.light_&]:text-[#526071]">
              <span className="tabular-nums">
                {t("{completed}/{total} complete", {
                  completed: completedCount,
                  total: progressJobs.length,
                })}
              </span>
              <span className="tabular-nums">
                {group.variantCount === 1
                  ? t("1 variant")
                  : t("{n} variants", { n: group.variantCount })}
              </span>
              {processingCount > 0 || queuedCount > 0 ? (
                <span>{activeVariantSummary}</span>
              ) : null}
              {selectedCount > 0 ? (
                <span className="font-medium text-[#AAB5FF] [.light_&]:text-[#4E63C6]">
                  {t("{selected}/{total} selected", {
                    selected: selectedCount,
                    total: group.jobs.length,
                  })}
                </span>
              ) : null}
            </div>

            <div className="mt-2.5 flex items-center gap-3">
              <div
                role="progressbar"
                aria-label={t("Total progress")}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress}
                className="h-1.5 min-w-[8rem] flex-1 overflow-hidden rounded-full bg-white/[0.07] [.light_&]:bg-black/[0.07]"
              >
                <span
                  className={cn(
                    "block h-full rounded-full transition-[width] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                    groupProgressClass(group),
                  )}
                  style={{ width: `${progress}%` }}
                />
              </div>
              <span className="w-9 text-right text-xs font-medium tabular-nums text-[#A4ADB8] [.light_&]:text-[#526071]">
                {progress}%
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 sm:col-start-3 lg:col-start-4 lg:row-start-1 lg:justify-end">
            {cleanableJobIds.length > 0 ? (
              <button
                data-spatial-control
                data-spatial-button="glass"
                type="button"
                onClick={() =>
                  void cleanupFolderCache(
                    cleanableJobIds,
                    group.title,
                    group.id,
                  )
                }
                disabled={busy !== null}
                title={busyActionReason ?? undefined}
                className="inline-flex min-h-10 items-center justify-center gap-2 rounded-[10px] border px-3 py-2 text-xs font-medium text-[#C9D0D9] disabled:opacity-50 [.light_&]:text-[#526071]"
              >
                <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                {busy === `cleanup-folder:${group.id}`
                  ? t("Cleaning...")
                  : t("Clean cache")}
              </button>
            ) : null}
            {downloadableJobIds.length > 0 ? (
              <button
                data-spatial-primary
                type="button"
                onClick={() =>
                  void downloadJobBundle(
                    downloadableJobIds,
                    group.title,
                    group.id,
                  )
                }
                disabled={busy !== null}
                title={busyActionReason ?? undefined}
                className="inline-flex min-h-10 items-center justify-center gap-2 rounded-[10px] px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                {busy === `download-folder:${group.id}`
                  ? t("Preparing...")
                  : t("Download folder")}
              </button>
            ) : null}
          </div>
        </div>

        {group.variantCount > 0 ? (
          <div className="mt-4 min-w-0 sm:ml-[6.5rem] sm:max-w-[68rem]">
            {remainingStagedVariants > 0 ? (
              <div
                role={stagedBatchStopped ? "alert" : "status"}
                className={cn(
                  "mb-3 rounded-[10px] border px-3 py-2.5 text-xs font-medium",
                  stagedBatchStopped
                    ? "border-[#E66A73]/35 bg-[#E66A73]/10 text-[#F5A0A6] [.light_&]:border-[#B53A45]/25 [.light_&]:bg-[#B53A45]/[0.07] [.light_&]:text-[#9D303A]"
                    : "border-[#667CF3]/30 bg-[#667CF3]/10 text-[#B7C0FF] [.light_&]:border-[#4E63C6]/25 [.light_&]:bg-[#4E63C6]/[0.07] [.light_&]:text-[#3144B8]",
                )}
              >
                {stagedBatchStopped
                  ? stagedFailureDisposition === "replace-source"
                    ? t(
                        "This source cannot be used safely. Choose another source. {n} videos were not started.",
                        { n: remainingStagedVariants },
                      )
                    : stagedFailureDisposition === "manual-broll"
                      ? t(
                          "The first video needs a B-roll correction. {n} videos were not started.",
                          { n: remainingStagedVariants },
                        )
                      : t(
                          "The first video stopped because of a temporary AI service problem. {n} videos were not started. Please retry.",
                          { n: remainingStagedVariants },
                        )
                  : t(
                      "Safety test in progress. {n} remaining videos are waiting and will start only after it passes.",
                      { n: remainingStagedVariants },
                    )}
              </div>
            ) : null}
            <RemixVariantStatusGrid group={group} />
          </div>
        ) : null}
      </header>

      <div
        id={detailsId}
        data-remix-job-details
        hidden={!jobDetailsExpanded}
        className="border-t border-white/[0.07] [.light_&]:border-black/[0.09]"
      >
        <div className="divide-y divide-white/[0.07] [.light_&]:divide-black/[0.08]">
          {visibleJobs.map(renderJobRow)}
        </div>

        {secondaryVariantJobs.length > 0 ? (
          <div className="border-t border-white/[0.07] [.light_&]:border-black/[0.08]">
            <button
              type="button"
              onClick={() => setSecondaryExpanded((current) => !current)}
              aria-expanded={secondaryExpanded}
              aria-controls={secondaryPanelId}
              className="flex min-h-11 w-full items-center gap-2 px-4 py-2.5 text-left text-xs font-medium text-[#9AA4B2] transition-colors hover:bg-white/[0.03] hover:text-white motion-reduce:transition-none [.light_&]:text-[#687383] [.light_&]:hover:bg-white/45 [.light_&]:hover:text-[#202630]"
            >
              {secondaryExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                {secondaryExpanded ? t("Hide details") : t("Show details")}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {secondaryVariantJobs.length === 1
                  ? t("1 variant")
                  : t("{n} variants", { n: secondaryVariantJobs.length })}
              </span>
            </button>
            <div
              id={secondaryPanelId}
              hidden={!secondaryExpanded}
              className="border-t border-white/[0.07] [.light_&]:border-black/[0.08]"
            >
              {secondaryVariantJobs.map(renderJobRow)}
            </div>
          </div>
        ) : null}
      </div>
    </article>
  );
}
