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
  if (job.status === "PROCESSING") {
    return t("Running {p}%", { p: Math.max(0, Math.min(100, job.progress)) });
  }
  return t("Queued");
}

type RemixVariantStatusGridProps = {
  group: RemixJobGroup;
  className?: string;
};

function variantStatusCellClass(status: JobStatus): string {
  if (status === "COMPLETED") {
    return "border-green-400/30 bg-green-500/15 text-green-200";
  }
  if (status === "PROCESSING") {
    return "border-blue-400/30 bg-blue-500/15 text-blue-200";
  }
  if (status === "FAILED") {
    return "border-red-400/35 bg-red-500/15 text-red-200";
  }
  return "border-border/70 bg-muted/45 text-muted-foreground";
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

  const legendItems = [
    { label: "Done", className: "bg-green-300/70" },
    { label: "Running", className: "bg-blue-300/70" },
    { label: "Failed", className: "bg-red-300/70" },
    { label: "Queued", className: "bg-muted-foreground/60" },
  ];

  return (
    <div
      aria-label={t("{title} variant status map", { title: group.title })}
      className={cn(
        "min-w-0 rounded-md border border-border/70 bg-background/35 px-3 py-2",
        className,
      )}
    >
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-semibold text-muted-foreground">
        {legendItems.map((item) => (
          <span key={item.label} className="inline-flex items-center gap-1.5">
            <span className={cn("h-1.5 w-1.5 rounded-full", item.className)} />
            {t(item.label)}
          </span>
        ))}
      </div>
      <div className="flex max-w-full flex-wrap gap-1.5">
        {variantJobs.map((job, index) => {
          const variantNumber = job.variantIndex ?? index + 1;
          return (
            <span
              key={job.id}
              title={t("Variant {n}: {status}", {
                n: variantNumber,
                status: jobStatusLabel(job, t),
              })}
              aria-label={t("Variant {n}: {status}", {
                n: variantNumber,
                status: jobStatusLabel(job, t),
              })}
              className={cn(
                "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] border text-[10px] font-semibold tabular-nums",
                variantStatusCellClass(job.status),
              )}
            >
              {variantNumber}
            </span>
          );
        })}
      </div>
    </div>
  );
}
