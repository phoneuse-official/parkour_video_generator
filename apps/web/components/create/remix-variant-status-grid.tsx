"use client";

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
  if (job.status === "PAUSED") return t("Paused");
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
): "done" | "running" | "paused" | "failed" | "queued" {
  if (status === "COMPLETED") return "done";
  if (status === "PROCESSING") return "running";
  if (status === "FAILED") return "failed";
  if (status === "PAUSED") return "paused";
  return "queued";
}

function variantStatusTextClass(status: JobStatus): string {
  if (status === "COMPLETED") {
    return "text-[#8BDDB8] [.light_&]:text-[#167A53]";
  }
  if (status === "PROCESSING") {
    return "text-[#C8D0FF] [.light_&]:text-[#4E63C6]";
  }
  if (status === "FAILED") {
    return "text-[#F5A0A6] [.light_&]:text-[#B53A45]";
  }
  if (status === "PAUSED") {
    return "text-[#A6AFBC] [.light_&]:text-[#687383]";
  }
  return "text-[#A6AFBC] [.light_&]:text-[#687383]";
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
  const pausedCount = variantJobs.filter(
    (job) => job.status === "PAUSED",
  ).length;
  const live = processingCount > 0 || queuedCount > 0;
  const summary = [
    t("{completed}/{total} complete", {
      completed: completedCount,
      total: variantJobs.length,
    }),
    processingCount > 0 ? t("{n} running", { n: processingCount }) : "",
    queuedCount > 0 ? t("{n} queued", { n: queuedCount }) : "",
    failedCount > 0 ? t("{n} failed", { n: failedCount }) : "",
    pausedCount > 0 ? t("{n} paused", { n: pausedCount }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const legendItems = [
    { label: "Done", className: "bg-[#35B982]" },
    { label: "Running", className: "bg-[#667CF3]" },
    { label: "Failed", className: "bg-[#E66A73]" },
    { label: "Paused", className: "bg-[#929AA7]" },
    { label: "Queued", className: "bg-[#929AA7]" },
  ];
  const accessibleLabel = t("{title} variant status map", {
    title: group.title,
  });

  return (
    <section
      data-remix-variant-map={live ? "live" : "history"}
      data-spatial-progress-map
      aria-label={accessibleLabel}
      className={cn(
        "min-w-0 rounded-[14px] border px-3 py-3 sm:px-3.5",
        className,
      )}
    >
      <span
        role={live ? "status" : undefined}
        aria-live={live ? "polite" : undefined}
        aria-atomic={live ? "true" : undefined}
        className="sr-only"
      >
        {summary}
      </span>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium leading-4 text-[#9AA4B2] [.light_&]:text-[#687383]">
        {legendItems.map((item) => (
          <span key={item.label} className="inline-flex items-center gap-1.5">
            <span
              className={cn("h-1.5 w-1.5 rounded-full", item.className)}
              aria-hidden="true"
            />
            {t(item.label)}
          </span>
        ))}
      </div>

      <div
        role="list"
        className="mt-2.5 flex max-w-full flex-wrap gap-1.5"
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
                "relative inline-flex h-7 min-w-7 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border px-1 text-[11px] font-semibold leading-4 tabular-nums sm:h-8 sm:min-w-8 sm:text-xs",
                variantStatusTextClass(job.status),
              )}
            >
              <span className="relative z-10">{variantNumber}</span>
              {job.status === "PROCESSING" ? (
                <span
                  data-spatial-status-progress
                  className="absolute inset-x-1 bottom-0.5 h-0.5 origin-left rounded-full"
                  style={{
                    width: `calc((100% - 0.5rem) * ${cellProgress / 100})`,
                  }}
                  aria-hidden="true"
                />
              ) : null}
            </span>
          );
        })}
      </div>
    </section>
  );
}
