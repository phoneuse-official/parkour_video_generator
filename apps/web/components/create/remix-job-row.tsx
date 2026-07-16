"use client";

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Download,
  MoreHorizontal,
  RotateCcw,
  StopCircle,
  Trash2,
} from "lucide-react";
import { useT, type Translator } from "@/lib/i18n";
import { summarizeRemixJobError } from "@/lib/remixJobErrors";
import { cn } from "@/lib/utils";
import { videoWorkerApi } from "@/lib/videoWorkerApi";
import type { Job, JobStatus } from "@/types";

export function isVariantJob(job: Job): boolean {
  return Boolean(job.parentJobId || job.variantIndex);
}

function statusToneClass(status: JobStatus): string {
  if (status === "COMPLETED")
    return "text-emerald-300 [.light_&]:text-emerald-700";
  if (status === "FAILED") return "text-red-300 [.light_&]:text-red-700";
  if (status === "PROCESSING")
    return "text-[#AAB5FF] [.light_&]:text-[#4B5FDD]";
  return "text-amber-300 [.light_&]:text-amber-700";
}

function statusDotClass(status: JobStatus): string {
  if (status === "COMPLETED") return "bg-emerald-500";
  if (status === "FAILED") return "bg-red-500";
  if (status === "PROCESSING") return "bg-[#6375F5]";
  return "bg-amber-500";
}

function jobKindLabel(job: Job, t: Translator): string {
  return isVariantJob(job)
    ? t("Variant {n}", { n: job.variantIndex ?? "" }).trim()
    : t("Main remix");
}

function jobStatusLabel(job: Job, t: Translator): string {
  if (job.status === "COMPLETED") return t("Done");
  if (job.status === "FAILED") return t("Failed");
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

function remixErrorSummaryForUi(errorMessage?: string) {
  const trimmed = errorMessage?.trim() ?? "";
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
  const errorSummary =
    job.status === "FAILED" || job.errorMessage
      ? remixErrorSummaryForUi(job.errorMessage)
      : null;
  const secondaryLabel = jobSecondaryLabel(job);
  const progress = Math.max(0, Math.min(100, job.progress));
  const variantJob = isVariantJob(job);
  const showPrimaryCreateVariants = job.status === "COMPLETED" && !variantJob;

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
              "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md border sm:h-7 sm:w-7",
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
          <span className="inline-flex min-w-[5.25rem] shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.035] px-2 py-1 text-xs font-semibold text-zinc-400 [.light_&]:border-zinc-200 [.light_&]:bg-zinc-50 [.light_&]:text-zinc-500">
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
                className="block h-full bg-[#6375F5] transition-[width] duration-200 [.light_&]:bg-[#4B5FDD]"
                style={{ width: `${progress}%` }}
              />
            </span>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1 md:justify-end">
          {job.status === "COMPLETED" && (
            <>
              <button
                type="button"
                onClick={onPreview}
                disabled={disabled}
                title={disabledReason ?? undefined}
                className="h-11 rounded-md border border-border px-2.5 text-xs font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 sm:h-8"
              >
                {t("Preview")}
              </button>
              <button
                type="button"
                onClick={onDownload}
                disabled={disabled}
                title={disabledReason ?? undefined}
                className="inline-flex h-11 items-center gap-1.5 rounded-md bg-zinc-100 px-2.5 text-xs font-semibold text-zinc-950 hover:bg-white [.light_&]:bg-zinc-950 [.light_&]:text-white [.light_&]:hover:bg-zinc-800 sm:h-8"
              >
                <Download className="h-3.5 w-3.5" />
                {t("Download")}
              </button>
              {showPrimaryCreateVariants && (
                <button
                  type="button"
                  data-remix-variant-trigger={job.id}
                  onClick={onCreateVariants}
                  disabled={disabled}
                  title={disabledReason ?? undefined}
                  className="h-11 rounded-md border border-[#6375F5]/40 px-2.5 text-xs font-semibold text-[#AAB5FF] hover:bg-[#6375F5]/10 disabled:cursor-not-allowed disabled:opacity-50 [.light_&]:border-[#4B5FDD]/30 [.light_&]:text-[#4B5FDD] [.light_&]:hover:bg-[#EEF0FF] sm:h-8"
                >
                  {t("Create variants")}
                </button>
              )}
            </>
          )}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                data-remix-job-menu-trigger={job.id}
                className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6375F5] sm:h-8 sm:w-8"
                aria-label={t("More actions for {title}", { title: job.title })}
                title={t("More actions")}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={6}
                collisionPadding={8}
                className="z-[70] grid min-w-44 gap-1 rounded-[10px] border border-white/[0.09] bg-[#171D26] p-1.5 text-[#F3F5F7] shadow-[0_18px_48px_rgba(0,0,0,0.42)] outline-none data-[state=open]:animate-in motion-reduce:animate-none [.light_&]:border-[#DDE3EA] [.light_&]:bg-white [.light_&]:text-[#18212B] [.light_&]:shadow-[0_16px_40px_rgba(28,39,52,0.16)]"
              >
                {job.status === "PROCESSING" ? (
                  <DropdownMenu.Item
                    onSelect={onStop}
                    disabled={disabled}
                    title={disabledReason ?? undefined}
                    className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-md px-2 text-xs font-semibold text-amber-300 outline-none hover:bg-amber-500/10 focus:bg-amber-500/10 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [.light_&]:text-amber-700 [.light_&]:hover:bg-amber-50 [.light_&]:focus:bg-amber-50 sm:h-10"
                  >
                    <StopCircle className="h-3.5 w-3.5" />
                    {t("Stop")}
                  </DropdownMenu.Item>
                ) : (
                  <DropdownMenu.Item
                    onSelect={onRetry}
                    disabled={disabled}
                    title={disabledReason ?? undefined}
                    className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-md px-2 text-xs font-semibold outline-none hover:bg-white/[0.05] focus:bg-white/[0.05] data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [.light_&]:hover:bg-[#F4F6F8] [.light_&]:focus:bg-[#F4F6F8] sm:h-10"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {t("Retry")}
                  </DropdownMenu.Item>
                )}
                {job.status === "COMPLETED" && variantJob && (
                  <DropdownMenu.Item
                    onSelect={onCreateVariants}
                    disabled={disabled}
                    title={disabledReason ?? undefined}
                    className="inline-flex h-11 cursor-pointer items-center rounded-md px-2 text-xs font-semibold outline-none hover:bg-white/[0.05] focus:bg-white/[0.05] data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [.light_&]:hover:bg-[#F4F6F8] [.light_&]:focus:bg-[#F4F6F8] sm:h-10"
                  >
                    {t("Create variants")}
                  </DropdownMenu.Item>
                )}
                {job.status === "COMPLETED" &&
                  job.projectMode === "growth" &&
                  !job.parentJobId && (
                    <DropdownMenu.Item asChild>
                      <a
                        href={videoWorkerApi.fixUi(job.id)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-11 cursor-pointer items-center rounded-md px-2 text-xs font-semibold outline-none hover:bg-white/[0.05] focus:bg-white/[0.05] [.light_&]:hover:bg-[#F4F6F8] [.light_&]:focus:bg-[#F4F6F8] sm:h-10"
                      >
                        {t("Fix segments")}
                      </a>
                    </DropdownMenu.Item>
                  )}
                <DropdownMenu.Item
                  onSelect={onDelete}
                  disabled={disabled}
                  title={disabledReason ?? undefined}
                  className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-md px-2 text-xs font-semibold text-red-300 outline-none hover:bg-red-500/10 focus:bg-red-500/10 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [.light_&]:text-red-700 [.light_&]:hover:bg-red-50 [.light_&]:focus:bg-red-50 sm:h-10"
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
            <button
              type="button"
              onClick={onRetry}
              disabled={disabled}
              title={disabledReason ?? undefined}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-md bg-[#6375F5] px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#7383F7] disabled:cursor-not-allowed disabled:opacity-50 [.light_&]:bg-[#4B5FDD] sm:min-h-9"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {t("Retry")}
            </button>
            {errorSummary.canShowDetails && (
              <button
                type="button"
                onClick={onToggleError}
                className="min-h-11 rounded-md border border-border px-2.5 py-1.5 text-xs font-semibold text-foreground hover:bg-muted sm:min-h-9"
              >
                {errorExpanded ? t("Hide details") : t("Show details")}
              </button>
            )}
          </div>
          {errorExpanded && (
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-black/40 p-2 text-[11px] leading-5 text-red-100 [.light_&]:bg-zinc-950">
              {job.errorMessage}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
