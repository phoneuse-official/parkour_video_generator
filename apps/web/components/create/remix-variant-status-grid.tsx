"use client";

import { ChevronDown } from "lucide-react";
import { useT, type Translator } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Job, JobStatus } from "@/types";

type RemixJobGroup = {
  title: string;
  jobs: Job[];
};

function isVariantJob(job: Job): boolean {
  return Boolean(job.parentJobId || job.variantIndex);
}

function compareRemixJobs(left: Job, right: Job): number {
  const leftIndex = left.variantIndex ?? (left.parentJobId ? 10_000 : 0);
  const rightIndex = right.variantIndex ?? (right.parentJobId ? 10_000 : 0);
  return leftIndex - rightIndex || left.id.localeCompare(right.id);
}

function jobStatusLabel(job: Job, t: Translator): string {
  if (job.status === "COMPLETED") return t("Done");
  if (job.status === "FAILED") return t("Failed");
  if (job.status === "PROCESSING") {
    return t("Running {p}%", { p: Math.max(0, Math.min(100, job.progress)) });
  }
  return t("Queued");
}

type RemixVariantStatusGridProps = {
  group: RemixJobGroup;
  className?: string;
};

function variantStatusKey(
  status: JobStatus,
): "done" | "running" | "failed" | "queued" {
  if (status === "COMPLETED") return "done";
  if (status === "PROCESSING") return "running";
  if (status === "FAILED") return "failed";
  return "queued";
}

function variantStatusTextClass(status: JobStatus): string {
  if (status === "COMPLETED") {
    return "text-[#8DE5BE] [.light_&]:text-[#167A53]";
  }
  if (status === "PROCESSING") {
    return "text-[#C6CEFF] [.light_&]:text-[#3045B8]";
  }
  if (status === "FAILED") {
    return "text-[#FFA3A7] [.light_&]:text-[#B42E3A]";
  }
  return "text-[#AAB2BF] [.light_&]:text-[#5F6977]";
}

export function RemixVariantStatusGrid({
  group,
  className,
}: RemixVariantStatusGridProps) {
  const t = useT();
  const variantJobs = group.jobs.filter(isVariantJob).sort(compareRemixJobs);

  if (variantJobs.length === 0) {
    return null;
  }

  const completedCount = variantJobs.filter(
    (job) => job.status === "COMPLETED",
  ).length;
  const processingCount = variantJobs.filter(
    (job) => job.status === "PROCESSING",
  ).length;
  const queuedCount = variantJobs.filter(
    (job) => job.status === "QUEUED",
  ).length;
  const failedCount = variantJobs.filter(
    (job) => job.status === "FAILED",
  ).length;
  const progress = Math.round(
    variantJobs.reduce(
      (total, job) => total + Math.max(0, Math.min(100, job.progress)),
      0,
    ) / variantJobs.length,
  );
  const live = processingCount > 0 || queuedCount > 0;

  const legendItems = [
    { label: "Done", className: "bg-[#35B982]" },
    { label: "Running", className: "bg-[#6387FF]" },
    { label: "Failed", className: "bg-[#F06F73]" },
    { label: "Queued", className: "bg-[#929AA7]" },
  ];

  const statusSummary = (
    <div
      role={live ? "status" : undefined}
      aria-live={live ? "polite" : undefined}
      aria-atomic={live ? "true" : undefined}
      className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1"
    >
      {live ? (
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#AAB5FF] [.light_&]:text-[#4057D0]">
          <span
            className="h-1.5 w-1.5 rounded-full bg-[#6F8CFF] shadow-[0_0_0_4px_rgba(99,117,245,0.11)] motion-safe:animate-pulse"
            aria-hidden="true"
          />
          {t("Running now")}
        </span>
      ) : null}
      <span className="font-semibold tabular-nums text-[#EDF1F6] [.light_&]:text-[#18212B]">
        {t("{completed}/{total} complete", {
          completed: completedCount,
          total: variantJobs.length,
        })}
      </span>
      <span className="min-w-0 text-[#9AA4B2] [.light_&]:text-[#667085]">
        {[
          processingCount > 0 ? t("{n} running", { n: processingCount }) : "",
          queuedCount > 0 ? t("{n} queued", { n: queuedCount }) : "",
          failedCount > 0 ? t("{n} failed", { n: failedCount }) : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </div>
  );

  const progressContent = (
    <>
      <div className="flex items-center gap-3">
        <div
          role="progressbar"
          aria-label={t("Total progress")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-black/20 shadow-[inset_0_1px_2px_rgba(0,0,0,0.28)] [.light_&]:bg-[#CCD4E2]/55 [.light_&]:shadow-[inset_0_1px_2px_rgba(67,79,105,0.12)]"
        >
          <span
            data-spatial-progress-fill
            className="block h-full rounded-full bg-[linear-gradient(90deg,#6078F4,#7E9AFF)] shadow-[0_0_12px_rgba(104,130,255,0.55)] transition-[width] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
            style={{ width: `${progress}%` }}
          />
        </div>
        <span className="w-10 text-right text-xs font-semibold tabular-nums text-[#C9D1DD] [.light_&]:text-[#526071]">
          {progress}%
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium text-[#9AA4B2] [.light_&]:text-[#667085]">
        {legendItems.map((item) => (
          <span key={item.label} className="inline-flex items-center gap-1.5">
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                item.className,
              )}
              aria-hidden="true"
            />
            {t(item.label)}
          </span>
        ))}
      </div>

      <div
        role="list"
        className="mt-3 flex max-w-full flex-wrap gap-1.5 sm:gap-2"
      >
        {variantJobs.map((job, index) => {
          const variantNumber = job.variantIndex ?? index + 1;
          const status = variantStatusKey(job.status);
          const cellProgress = Math.max(0, Math.min(100, job.progress));
          return (
            <span
              key={job.id}
              role="listitem"
              data-spatial-status-cell
              data-status={status}
              title={t("Variant {n}: {status}", {
                n: variantNumber,
                status: jobStatusLabel(job, t),
              })}
              aria-label={t("Variant {n}: {status}", {
                n: variantNumber,
                status: jobStatusLabel(job, t),
              })}
              className={cn(
                "relative inline-flex h-8 min-w-8 shrink-0 items-center justify-center overflow-hidden rounded-[7px] border px-1 text-xs font-semibold tabular-nums sm:h-9 sm:min-w-9",
                variantStatusTextClass(job.status),
              )}
            >
              <span className="relative z-10">{variantNumber}</span>
              <span
                data-spatial-status-progress
                className="absolute inset-x-1 bottom-0.5 h-0.5 origin-left rounded-full"
                style={{
                  width:
                    job.status === "PROCESSING"
                      ? `calc((100% - 0.5rem) * ${cellProgress / 100})`
                      : undefined,
                }}
                aria-hidden="true"
              />
            </span>
          );
        })}
      </div>
    </>
  );

  const accessibleLabel = t("{title} variant status map", {
    title: group.title,
  });

  if (live) {
    return (
      <section
        data-remix-variant-map="live"
        data-spatial-progress-map
        aria-label={accessibleLabel}
        className={cn(
          "min-w-0 overflow-hidden rounded-[18px] border",
          className,
        )}
      >
        <header className="flex min-h-12 items-center gap-3 border-b border-white/[0.08] px-3.5 py-3 text-xs [.light_&]:border-[#BFC9D8]/45">
          {statusSummary}
        </header>
        <div className="px-3.5 py-3.5">{progressContent}</div>
      </section>
    );
  }

  return (
    <details
      data-remix-variant-map="history"
      data-spatial-progress-map
      aria-label={accessibleLabel}
      className={cn(
        "group min-w-0 overflow-hidden rounded-[18px] border",
        className,
      )}
    >
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-3.5 py-3 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#8E9AFF] [.light_&]:focus-visible:ring-[#4B5FDD] [&::-webkit-details-marker]:hidden">
        {statusSummary}
        <ChevronDown
          className="h-3.5 w-3.5 shrink-0 text-[#8993A1] transition group-open:rotate-180 motion-reduce:transition-none [.light_&]:text-[#687383]"
          aria-hidden="true"
        />
      </summary>
      <div className="border-t border-white/[0.08] px-3.5 py-3.5 [.light_&]:border-[#BFC9D8]/45">
        {progressContent}
      </div>
    </details>
  );
}
