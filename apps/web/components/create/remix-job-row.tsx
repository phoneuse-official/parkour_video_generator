"use client";

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import Link from "next/link";
import { useId } from "react";
import {
  Download,
  MoreHorizontal,
  RotateCcw,
  Sparkles,
  StopCircle,
  Trash2,
  Wrench,
} from "lucide-react";
import { useT, type Translator } from "@/lib/i18n";
import {
  remixCoverageFailure,
  remixFailureDisposition,
} from "@/lib/remixFailureDisposition";
import { summarizeRemixJobError } from "@/lib/remixJobErrors";
import { cn } from "@/lib/utils";
import { videoWorkerApi } from "@/lib/videoWorkerApi";
import type { Job, JobStatus } from "@/types";

export function isVariantJob(job: Job): boolean {
  return Boolean(job.parentJobId || job.variantIndex);
}

function statusToneClass(status: JobStatus): string {
  if (status === "COMPLETED")
    return "text-[#61D5A1] [.light_&]:text-[#1F8F61]";
  if (status === "FAILED") return "text-[#FF9297] [.light_&]:text-[#C83E48]";
  if (status === "PAUSED") return "text-[#C9D0D9] [.light_&]:text-[#526071]";
  if (status === "PROCESSING")
    return "text-[#AAB5FF] [.light_&]:text-[#4B5FDD]";
  return "text-[#E3BD67] [.light_&]:text-[#956C12]";
}

function statusDotClass(status: JobStatus): string {
  if (status === "COMPLETED") return "bg-[#35B982]";
  if (status === "FAILED") return "bg-[#F06F73]";
  if (status === "PAUSED") return "bg-[#929AA7]";
  if (status === "PROCESSING") return "bg-[#6375F5]";
  return "bg-[#D7A63C]";
}

function jobKindLabel(job: Job, t: Translator): string {
  return isVariantJob(job)
    ? t("Variant {n}", { n: job.variantIndex ?? "" }).trim()
    : t("Main remix");
}

function jobStatusLabel(job: Job, t: Translator): string {
  if (job.status === "COMPLETED") return t("Done");
  if (job.status === "FAILED") return t("Failed");
  if (job.status === "PAUSED") return t("Paused");
  if (job.status === "PROCESSING") {
    return t("Running {p}%", { p: Math.max(0, Math.min(100, job.progress)) });
  }
  return t("Queued");
}

function jobSecondaryLabel(job: Job): string {
  if (job.status === "PROCESSING" && job.phase) return job.phase;
  return isVariantJob(job) ? "" : job.title;
}

function remixErrorMessageForUi(message: string, t: Translator): string {
  const trimmed = message.trim();
  if (/^parent work dir missing$/i.test(trimmed)) {
    return t("Parent work directory is missing.");
  }
  const processMatch = trimmed.match(/^process failed:\\s*(.+)$/i);
  if (processMatch) {
    return t("Worker process failed: {detail}", {
      detail: processMatch[1] ?? "",
    });
  }
  return t(trimmed);
}

function remixErrorSummaryForUi(job: Job, t: Translator) {
  const trimmed = job.errorMessage?.trim() ?? "";
  const disposition = remixFailureDisposition(job);
  const coverage = remixCoverageFailure(trimmed);
  if (coverage) {
    return {
      title: "More B-roll needed",
      message: t(
        "The automatic plan retained {retained}s of {required}s required. Mark at least {deficit}s of additional clean B-roll; retrying without annotations will repeat the same failure.",
        {
          retained: coverage.retainedSec.toFixed(3),
          required: coverage.requiredSec.toFixed(3),
          deficit: coverage.deficitSec.toFixed(3),
        },
      ),
      tone: "warning" as const,
      canShowDetails: true,
    };
  }
  if (disposition === "manual-broll") {
    return {
      title: "B-roll regions need correction",
      message: trimmed,
      tone: "warning" as const,
      canShowDetails: true,
    };
  }
  if (disposition === "replace-source") {
    return {
      title: "This source cannot produce a clean Remix",
      message:
        "Choose a different source. Re-running this exact source will repeat the same deterministic rejection.",
      tone: "warning" as const,
      canShowDetails: true,
    };
  }
  if (disposition === "resolved-system") {
    return {
      title: "Resolved system incident",
      message:
        "The current release already contains the compatibility fix. This failed attempt is retained only as history.",
      tone: "warning" as const,
      canShowDetails: true,
    };
  }
  const hasInternalDetails =
    /\/(?:data|home|Users|var|srv|tmp|opt|mnt|root|private)\//i.test(
      trimmed,
    ) ||
    /[A-Z]:\\(?:Users|ProgramData|Windows|Temp)\\/i.test(trimmed) ||
    /(?:stack trace|\n\s*at\s+|traceback \(most recent call last\))/i.test(
      trimmed,
    );
  if (
    !trimmed ||
    hasInternalDetails ||
    /manifest.*malformed|malformed.*manifest/i.test(trimmed)
  ) {
    return {
      title: "Batch failed",
      message:
        "This stage failed. Open the task details or server log before retrying.",
      tone: "danger" as const,
      canShowDetails: Boolean(trimmed),
    };
  }
  return summarizeRemixJobError(trimmed);
}

type CompactRemixJobRowProps = {
  job: Job;
  selected: boolean;
  disabled: boolean;
  disabledReason: string | null;
  errorExpanded: boolean;
  onSelect: () => void;
  onPreview: () => void;
  onDownload: () => void;
  onRetry: () => void;
  onStop: () => void;
  onCreateVariants: () => void;
  onDelete: () => void;
  onToggleError: () => void;
};

export function CompactRemixJobRow({
  job,
  selected,
  disabled,
  disabledReason,
  errorExpanded,
  onSelect,
  onPreview,
  onDownload,
  onRetry,
  onStop,
  onCreateVariants,
  onDelete,
  onToggleError,
}: CompactRemixJobRowProps) {
  const t = useT();
  const errorDetailsId = useId();
  const errorSummary =
    job.status === "FAILED" || (job.status !== "PAUSED" && job.errorMessage)
      ? remixErrorSummaryForUi(job, t)
      : null;
  const secondaryLabel = jobSecondaryLabel(job);
  const progress = Math.max(0, Math.min(100, job.progress));
  const variantJob = isVariantJob(job);
  const showPrimaryCreateVariants = job.status === "COMPLETED" && !variantJob;
  const failureDisposition = remixFailureDisposition(job);
  const coverageFailure = remixCoverageFailure(job.errorMessage);
  const brollFixable = failureDisposition === "manual-broll";
  const failedRetryable =
    job.status !== "FAILED" || failureDisposition === "retryable";

  return (
    <div
      className={cn(
        "group/job relative min-w-0 border-t border-border/60 px-3 py-2 first:border-t-0",
        variantJob &&
          "ml-5 pl-5 before:absolute before:bottom-2 before:left-2 before:top-2 before:w-px before:bg-border/80 sm:ml-8 sm:pl-7 sm:before:left-3",
        job.status === "FAILED" && "bg-red-500/[0.04] [.light_&]:bg-red-50/70",
      )}
    >
      <div className="flex min-w-0 flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 items-center gap-2">
          <label
            className={cn(
              "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] border lg:h-8 lg:w-8",
              selected
                ? "border-[#6375F5]/40 bg-[#6375F5]/10 [.light_&]:border-[#4B5FDD]/40 [.light_&]:bg-[#EEF0FF]"
                : "border-white/[0.1] hover:bg-white/[0.05] [.light_&]:border-zinc-200 [.light_&]:hover:bg-zinc-50",
            )}
          >
            <input
              type="checkbox"
              checked={selected}
              disabled={disabled}
              onChange={onSelect}
              aria-label={t("Select {title}", { title: job.title })}
              className="h-4 w-4 accent-[#6375F5] [.light_&]:accent-[#4B5FDD] sm:h-3.5 sm:w-3.5"
            />
          </label>
          <span className="inline-flex min-w-[4.75rem] shrink-0 items-center text-[11px] font-medium text-[#737E8D] [.light_&]:text-[#7A8492]">
            {jobKindLabel(job, t)}
          </span>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold",
              statusToneClass(job.status),
            )}
          >
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                statusDotClass(job.status),
              )}
            />
            {jobStatusLabel(job, t)}
          </span>
          {secondaryLabel && (
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              {secondaryLabel}
            </span>
          )}
          {job.status === "PROCESSING" && (
            <span className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-white/[0.08] [.light_&]:bg-zinc-200 sm:inline-flex">
              <span
                className="block h-full bg-[#6375F5] transition-[width] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none [.light_&]:bg-[#4B5FDD]"
                style={{ width: `${progress}%` }}
              />
            </span>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1 md:justify-end">
          {job.status === "COMPLETED" && (
            <>
              <button
                data-spatial-control
                data-spatial-button="glass"
                type="button"
                onClick={onPreview}
                disabled={disabled}
                title={disabledReason ?? undefined}
                className="h-11 rounded-[10px] border border-border px-2.5 text-xs font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 lg:h-9"
              >
                {t("Preview")}
              </button>
              <button
                data-spatial-control
                data-spatial-button="glass"
                type="button"
                onClick={onDownload}
                disabled={disabled}
                title={disabledReason ?? undefined}
                className="inline-flex h-11 items-center gap-1.5 rounded-[10px] border border-[#6375F5]/25 bg-[#6375F5]/10 px-2.5 text-xs font-semibold text-[#C8CEFF] hover:bg-[#6375F5]/16 [.light_&]:border-[#4B5FDD]/20 [.light_&]:bg-[#4B5FDD]/8 [.light_&]:text-[#4B5FDD] [.light_&]:hover:bg-[#4B5FDD]/12 lg:h-9"
              >
                <Download className="h-3.5 w-3.5" />
                {t("Download")}
              </button>
              {showPrimaryCreateVariants && (
                <button
                  data-spatial-control
                  data-spatial-button="glass"
                  type="button"
                  data-remix-variant-trigger={job.id}
                  onClick={onCreateVariants}
                  disabled={disabled}
                  title={disabledReason ?? undefined}
                  className="inline-flex h-11 items-center gap-1.5 rounded-[10px] px-2.5 text-xs font-semibold text-[#AAB5FF] hover:bg-[#6375F5]/8 disabled:cursor-not-allowed disabled:opacity-50 [.light_&]:text-[#4B5FDD] [.light_&]:hover:bg-[#4B5FDD]/8 lg:h-9"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("Top up this batch")}
                </button>
              )}
            </>
          )}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                data-spatial-control
                data-spatial-button="glass"
                type="button"
                data-remix-job-menu-trigger={job.id}
                className="inline-flex h-11 w-11 items-center justify-center rounded-[10px] border border-border text-muted-foreground hover:bg-muted hover:text-foreground lg:h-9 lg:w-9"
                aria-label={t("More actions for {title}", { title: job.title })}
                title={t("More actions")}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                data-spatial-surface="thick"
                data-spatial-popover
                align="end"
                sideOffset={8}
                collisionPadding={8}
                className="relative z-[70] grid min-w-44 gap-1 rounded-[16px] border border-white/[0.11] bg-[#171D26] p-1.5 text-[#F3F5F7] shadow-[0_18px_48px_rgba(0,0,0,0.42)] outline-none [.light_&]:border-white/90 [.light_&]:bg-white [.light_&]:text-[#18212B]"
              >
                {job.status === "PROCESSING" || job.status === "QUEUED" ? (
                  <DropdownMenu.Item
                    onSelect={onStop}
                    disabled={disabled}
                    title={disabledReason ?? undefined}
                    className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 text-xs font-semibold text-amber-300 outline-none hover:bg-amber-500/10 focus:bg-amber-500/10 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [.light_&]:text-amber-700 [.light_&]:hover:bg-amber-50 [.light_&]:focus:bg-amber-50 lg:h-10"
                  >
                    <StopCircle className="h-3.5 w-3.5" />
                    {t("Pause")}
                  </DropdownMenu.Item>
                ) : failedRetryable ? (
                  <DropdownMenu.Item
                    onSelect={onRetry}
                    disabled={disabled}
                    title={disabledReason ?? undefined}
                    className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 text-xs font-semibold outline-none hover:bg-white/[0.05] focus:bg-white/[0.05] data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [.light_&]:hover:bg-[#F4F6F8] [.light_&]:focus:bg-[#F4F6F8] lg:h-10"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {t(job.status === "PAUSED" ? "Resume" : "Retry")}
                  </DropdownMenu.Item>
                ) : null}
                {job.status === "COMPLETED" && variantJob && (
                  <DropdownMenu.Item
                    onSelect={onCreateVariants}
                    disabled={disabled}
                    title={disabledReason ?? undefined}
                    className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 text-xs font-semibold outline-none hover:bg-white/[0.05] focus:bg-white/[0.05] data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [.light_&]:hover:bg-[#F4F6F8] [.light_&]:focus:bg-[#F4F6F8] lg:h-10"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("Top up this batch")}
                  </DropdownMenu.Item>
                )}
                {(job.status === "COMPLETED" || brollFixable) &&
                  job.projectMode === "growth" &&
                  !job.parentJobId && (
                    <DropdownMenu.Item asChild>
                      <a
                        href={videoWorkerApi.fixUi(job.id)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 text-xs font-semibold outline-none hover:bg-white/[0.05] focus:bg-white/[0.05] [.light_&]:hover:bg-[#F4F6F8] [.light_&]:focus:bg-[#F4F6F8] lg:h-10"
                      >
                        <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                        {t(
                          coverageFailure
                            ? "Add missing B-roll"
                            : brollFixable
                              ? "Correct B-roll regions"
                              : "Fix segments",
                        )}
                      </a>
                    </DropdownMenu.Item>
                  )}
                <DropdownMenu.Item
                  onSelect={onDelete}
                  disabled={disabled}
                  title={disabledReason ?? undefined}
                  className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 text-xs font-semibold text-red-300 outline-none hover:bg-red-500/10 focus:bg-red-500/10 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [.light_&]:text-red-700 [.light_&]:hover:bg-red-50 [.light_&]:focus:bg-red-50 lg:h-10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t("Delete")}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </div>
      {errorSummary && (
        <div
          className={cn(
            "mt-2 rounded-md border px-3 py-2 text-sm",
            errorSummary.tone === "warning"
              ? "border-amber-500/30 bg-amber-500/10 text-amber-100 [.light_&]:border-amber-200 [.light_&]:bg-amber-50 [.light_&]:text-amber-950"
              : "border-red-500/30 bg-red-500/10 text-red-100 [.light_&]:border-red-200 [.light_&]:bg-red-50 [.light_&]:text-red-950",
          )}
        >
          <div className="font-semibold">{t(errorSummary.title)}</div>
          <p className="mt-1 leading-5 text-muted-foreground">
            {remixErrorMessageForUi(errorSummary.message, t)}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {failedRetryable ? (
              <button
                data-spatial-primary
                type="button"
                onClick={onRetry}
                disabled={disabled}
                title={disabledReason ?? undefined}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-[10px] bg-[#6375F5] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#7383F7] disabled:cursor-not-allowed disabled:opacity-50 [.light_&]:bg-[#4B5FDD] lg:min-h-9"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                {t("Retry")}
              </button>
            ) : null}
            {brollFixable && (
              <a
                data-spatial-control
                data-spatial-button="glass"
                href={videoWorkerApi.fixUi(job.id)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center gap-1.5 rounded-[10px] border border-[#61D5A1]/40 px-2.5 py-1.5 text-xs font-semibold text-[#61D5A1] hover:bg-[#61D5A1]/10 lg:min-h-9"
              >
                <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                {t(
                  coverageFailure
                    ? "Add missing B-roll"
                    : "Correct B-roll regions",
                )}
              </a>
            )}
            {failureDisposition === "replace-source" ? (
              <Link
                data-spatial-primary
                href="/create?mode=remix"
                className="inline-flex min-h-11 items-center rounded-[10px] bg-[#6375F5] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#7383F7] [.light_&]:bg-[#4B5FDD] lg:min-h-9"
              >
                {t("Choose another source")}
              </Link>
            ) : null}
            {errorSummary.canShowDetails && (
              <button
                data-spatial-control
                data-spatial-button="glass"
                type="button"
                onClick={onToggleError}
                aria-controls={errorDetailsId}
                aria-expanded={errorExpanded}
                className="min-h-11 rounded-[10px] border border-border px-2.5 py-1.5 text-xs font-semibold text-foreground hover:bg-muted lg:min-h-9"
              >
                {errorExpanded ? t("Hide details") : t("Show details")}
              </button>
            )}
          </div>
          {errorExpanded && (
            <pre
              id={errorDetailsId}
              className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-black/40 p-2 text-[11px] leading-5 text-red-100 [.light_&]:bg-zinc-950"
            >
              {job.errorMessage}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
