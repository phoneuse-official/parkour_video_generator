"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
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
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Job } from "@/types";

type RemixTaskInspectorProps = {
  group: RemixJobGroup | null;
  busy: string | null;
  busyActionReason: string | null;
  selectedJobIds: Set<string>;
  expandedErrorJobIds: Set<string>;
  renamingGroupId: string | null;
  renameDraft: string;
  setRenameDraft: Dispatch<SetStateAction<string>>;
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

function groupProgressPercent(group: RemixJobGroup): number {
  if (group.jobs.length === 0) return 0;
  const progressTotal = group.jobs.reduce(
    (total, job) => total + Math.max(0, Math.min(100, job.progress)),
    0,
  );
  return Math.round(progressTotal / group.jobs.length);
}

function groupStatusLabel(group: RemixJobGroup): string {
  if (group.processingCount > 0) return "Running";
  if (group.queuedCount > 0) return "Queued";
  if (group.failedCount > 0) return "Failed";
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0)
    return "Complete";
  return "Idle";
}

function groupStatusDotClass(group: RemixJobGroup): string {
  if (group.processingCount > 0) return "bg-[#6375F5]";
  if (group.queuedCount > 0) return "bg-amber-500";
  if (group.failedCount > 0) return "bg-red-500";
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0)
    return "bg-emerald-500";
  return "bg-zinc-500";
}

function groupProgressClass(group: RemixJobGroup): string {
  if (group.failedCount > 0) return "bg-red-500";
  if (group.processingCount > 0) return "bg-[#6375F5] [.light_&]:bg-[#4B5FDD]";
  if (group.queuedCount > 0) return "bg-amber-500";
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0)
    return "bg-emerald-500";
  return "bg-zinc-500";
}

export function RemixTaskInspector({
  group,
  busy,
  busyActionReason,
  selectedJobIds,
  expandedErrorJobIds,
  renamingGroupId,
  renameDraft,
  setRenameDraft,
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
  const secondaryPanelId = useId();
  const inspectorBodyRef = useRef<HTMLDivElement>(null);
  const [expandedSecondaryGroupIds, setExpandedSecondaryGroupIds] = useState<
    Set<string>
  >(new Set());

  useEffect(() => {
    inspectorBodyRef.current?.scrollTo({ top: 0 });
  }, [group?.id]);

  if (!group) {
    return (
      <aside
        data-spatial-surface="content"
        aria-labelledby="remix-task-inspector-title"
        className="min-w-0 overflow-hidden rounded-[20px] border border-white/[0.08] bg-[#11161D] [.light_&]:border-white/90 [.light_&]:bg-white xl:sticky xl:top-6"
      >
        <div className="grid min-h-72 place-items-center px-8 py-12 text-center">
          <div className="max-w-xs">
            <span className="mx-auto grid h-11 w-11 place-items-center rounded-xl border border-[#6375F5]/25 bg-[#6375F5]/10 text-[#B7C0FF] [.light_&]:text-[#4B5FDD]">
              <Archive className="h-5 w-5" aria-hidden="true" />
            </span>
            <h2
              id="remix-task-inspector-title"
              className="mt-4 text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#18212B]"
            >
              {t("No active workload")}
            </h2>
            <p className="mt-2 text-xs leading-5 text-[#8993A1] [.light_&]:text-[#687383]">
              {t(
                "Generate a remix to see progress, preview, and download controls here.",
              )}
            </p>
          </div>
        </div>
      </aside>
    );
  }

  const progress = groupProgressPercent(group);
  const downloadableJobIds = group.completedJobs.map((job) => job.id);
  const cleanableJobIds = group.completedJobs.map((job) => job.id);
  const selectedCount = group.jobs.filter((job) =>
    selectedJobIds.has(job.id),
  ).length;
  const primaryJobs = group.jobs.filter((job) => !isVariantJob(job));
  const leadJobs = primaryJobs.length > 0 ? primaryJobs : [group.primaryJob];
  const leadJobIds = new Set(leadJobs.map((job) => job.id));
  const variantJobs = group.jobs.filter((job) => !leadJobIds.has(job.id));
  const hasLiveVariantProgress = variantJobs.some(
    (job) => job.status === "PROCESSING" || job.status === "QUEUED",
  );
  const attentionVariantJobs = variantJobs.filter(
    (job) => job.status === "PROCESSING" || job.status === "FAILED",
  );
  const secondaryVariantJobs = variantJobs.filter(
    (job) => job.status === "COMPLETED" || job.status === "QUEUED",
  );
  const secondaryExpanded = expandedSecondaryGroupIds.has(group.id);
  const visibleJobs = [...leadJobs, ...attentionVariantJobs];
  const groupIsRenaming = renamingGroupId === group.id;

  const toggleSecondaryJobs = () => {
    setExpandedSecondaryGroupIds((current) => {
      const next = new Set(current);
      if (next.has(group.id)) next.delete(group.id);
      else next.add(group.id);
      return next;
    });
  };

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
    <aside
      data-spatial-surface="content"
      aria-labelledby="remix-task-inspector-title"
      className={cn(
        "min-w-0 overflow-hidden rounded-[20px] border border-white/[0.08] bg-[#11161D] [.light_&]:border-white/90 [.light_&]:bg-white xl:sticky xl:top-6 xl:grid xl:max-h-[calc(100dvh-3rem)]",
        hasLiveVariantProgress
          ? "xl:grid-rows-[auto_auto_minmax(0,1fr)]"
          : "xl:grid-rows-[auto_minmax(0,1fr)]",
      )}
    >
      <header className="border-b border-white/[0.07] px-5 py-4 [.light_&]:border-[#E4E8EE]">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[#8993A1] [.light_&]:text-[#687383]">
              <span>{t("Review and export")}</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1.5 normal-case tracking-normal">
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    groupStatusDotClass(group),
                  )}
                  aria-hidden="true"
                />
                {t(groupStatusLabel(group))}
              </span>
              {group.failedCount > 0 &&
              (group.processingCount > 0 || group.queuedCount > 0) ? (
                <span className="inline-flex items-center gap-1.5 text-red-300 [.light_&]:text-red-700">
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-red-500"
                    aria-hidden="true"
                  />
                  {t("{n} failed", { n: group.failedCount })}
                </span>
              ) : null}
            </div>

            {groupIsRenaming ? (
              <>
                <h2 id="remix-task-inspector-title" className="sr-only">
                  {group.title}
                </h2>
                <form
                  className="mt-2 flex min-w-0 gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void renameGroup(group);
                  }}
                >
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
                    className="h-11 min-w-0 flex-1 rounded-lg border border-white/[0.09] bg-[#0D1117] px-3 text-base font-semibold text-[#F3F5F7] outline-none transition focus:border-[#6375F5] focus:ring-2 focus:ring-[#6375F5]/20 motion-reduce:transition-none [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:text-[#18212B] sm:h-10 sm:text-sm"
                  />
                  <button
                    data-spatial-primary
                    type="submit"
                    disabled={busy !== null}
                    aria-label={t("Save parent name")}
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[#6375F5] text-white transition hover:bg-[#7383F7] disabled:opacity-50 motion-reduce:transition-none [.light_&]:bg-[#4B5FDD] sm:h-10 sm:w-10"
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
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-white/[0.09] text-[#8993A1] transition hover:bg-white/[0.05] hover:text-white disabled:opacity-50 motion-reduce:transition-none [.light_&]:border-[#DDE3EA] [.light_&]:text-[#687383] [.light_&]:hover:bg-[#F4F6F8] [.light_&]:hover:text-[#18212B] sm:h-10 sm:w-10"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </form>
              </>
            ) : (
              <div className="mt-1.5 flex min-w-0 items-start gap-2">
                <h2
                  id="remix-task-inspector-title"
                  aria-live="polite"
                  title={group.title}
                  className="line-clamp-2 min-w-0 flex-1 break-words text-lg font-semibold leading-6 tracking-[-0.02em] text-[#F3F5F7] [overflow-wrap:anywhere] [.light_&]:text-[#18212B]"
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
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-white/[0.09] text-[#8993A1] transition hover:bg-white/[0.05] hover:text-white disabled:opacity-50 motion-reduce:transition-none [.light_&]:border-[#DDE3EA] [.light_&]:text-[#687383] [.light_&]:hover:bg-[#F4F6F8] [.light_&]:hover:text-[#18212B] sm:h-10 sm:w-10"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="mt-4 grid gap-2.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#8993A1] [.light_&]:text-[#687383]">
            <span>
              {t("{completed}/{total} complete", {
                completed: group.completedJobs.length,
                total: group.jobs.length,
              })}
            </span>
            <span>
              {group.variantCount === 1
                ? t("1 variant")
                : t("{n} variants", { n: group.variantCount })}
            </span>
            {selectedCount > 0 ? (
              <span className="text-[#B7C0FF] [.light_&]:text-[#4B5FDD]">
                {t("{selected}/{total} selected", {
                  selected: selectedCount,
                  total: group.jobs.length,
                })}
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-3">
            <div
              role="progressbar"
              aria-label={t("Total progress")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
              className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-white/[0.08] [.light_&]:bg-[#E4E8EE]"
            >
              <span
                className={cn(
                  "block h-full rounded-full transition-[width] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                  groupProgressClass(group),
                )}
                style={{ width: `${progress}%` }}
              />
            </div>
            <span className="w-10 text-right text-xs font-semibold tabular-nums text-zinc-300 [.light_&]:text-[#667085]">
              {progress}%
            </span>
          </div>
        </div>

        {(cleanableJobIds.length > 0 || downloadableJobIds.length > 0) && (
          <div className="mt-4 flex flex-wrap gap-2">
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
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-white/[0.09] px-3 py-2 text-xs font-semibold text-[#C9D0D9] transition hover:bg-white/[0.05] disabled:opacity-50 motion-reduce:transition-none [.light_&]:border-[#DDE3EA] [.light_&]:text-[#344054] [.light_&]:hover:bg-[#F4F6F8] sm:min-h-10"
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
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[#6375F5] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#7383F7] disabled:opacity-50 motion-reduce:transition-none [.light_&]:bg-[#4B5FDD] sm:min-h-10"
              >
                <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                {busy === `download-folder:${group.id}`
                  ? t("Preparing...")
                  : t("Download folder")}
              </button>
            ) : null}
          </div>
        )}
      </header>

      {hasLiveVariantProgress ? (
        <div
          data-remix-live-progress-dock
          className="border-b border-white/[0.07] px-4 py-4 [.light_&]:border-[#DCE2EA]"
        >
          <RemixVariantStatusGrid group={group} />
        </div>
      ) : null}

      <div
        ref={inspectorBodyRef}
        className="min-h-0 space-y-4 overflow-y-auto px-4 py-4"
      >
        {group.variantCount > 0 && !hasLiveVariantProgress ? (
          <RemixVariantStatusGrid group={group} />
        ) : null}

        <section className="overflow-hidden border-y border-white/[0.07] [.light_&]:border-[#E4E8EE]">
          <div className="divide-y divide-white/[0.07] [.light_&]:divide-[#ece9e6]">
            {visibleJobs.map(renderJobRow)}
          </div>

          {secondaryVariantJobs.length > 0 ? (
            <div className="border-t border-white/[0.07] [.light_&]:border-[#E4E8EE]">
              <button
                type="button"
                onClick={toggleSecondaryJobs}
                aria-expanded={secondaryExpanded}
                aria-controls={secondaryPanelId}
                className="flex min-h-11 w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-semibold text-[#8993A1] transition hover:bg-white/[0.04] hover:text-white motion-reduce:transition-none [.light_&]:text-[#687383] [.light_&]:hover:bg-[#F4F6F8] [.light_&]:hover:text-[#18212B]"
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
                    : t("{n} variants", {
                        n: secondaryVariantJobs.length,
                      })}
                </span>
              </button>
              <div
                id={secondaryPanelId}
                hidden={!secondaryExpanded}
                className="border-t border-white/[0.07] [.light_&]:border-[#ece9e6]"
              >
                {secondaryVariantJobs.map(renderJobRow)}
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </aside>
  );
}
