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

function variantStatusCellClass(status: JobStatus): string {
  if (status === "COMPLETED") {
    return "border-emerald-500/25 bg-emerald-500/10 text-emerald-200 [.light_&]:border-emerald-200 [.light_&]:bg-emerald-50 [.light_&]:text-emerald-800";
  }
  if (status === "PROCESSING") {
    return "border-[#6375F5]/30 bg-[#6375F5]/10 text-[#B7C0FF] [.light_&]:border-[#4B5FDD]/25 [.light_&]:bg-[#EEF0FF] [.light_&]:text-[#3144B8]";
  }
  if (status === "FAILED") {
    return "border-red-500/25 bg-red-500/10 text-red-200 [.light_&]:border-red-200 [.light_&]:bg-red-50 [.light_&]:text-red-800";
  }
  return "border-white/[0.07] bg-white/[0.04] text-zinc-400 [.light_&]:border-zinc-200 [.light_&]:bg-zinc-100 [.light_&]:text-zinc-500";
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

  const legendItems = [
    { label: "Done", className: "bg-emerald-500" },
    { label: "Running", className: "bg-[#6375F5]" },
    { label: "Failed", className: "bg-red-500" },
    { label: "Queued", className: "bg-zinc-400" },
  ];

  return (
    <details
      aria-label={t("{title} variant status map", { title: group.title })}
      className={cn(
        "group min-w-0 overflow-hidden rounded-lg border border-white/[0.08] bg-white/[0.025] [.light_&]:border-zinc-200/80 [.light_&]:bg-zinc-50/70",
        className,
      )}
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 px-3 py-2.5 text-xs [&::-webkit-details-marker]:hidden">
        <span className="font-semibold text-zinc-200 [.light_&]:text-zinc-800">
          {variantJobs.length === 1
            ? t("1 variant")
            : t("{n} variants", { n: variantJobs.length })}
          <span className="px-1.5 text-zinc-500" aria-hidden="true">
            ·
          </span>
          {t("{completed}/{total} complete", {
            completed: completedCount,
            total: variantJobs.length,
          })}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-zinc-400 [.light_&]:text-zinc-500">
          {[
            processingCount > 0 ? t("{n} running", { n: processingCount }) : "",
            queuedCount > 0 ? t("{n} queued", { n: queuedCount }) : "",
            failedCount > 0 ? t("{n} failed", { n: failedCount }) : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <ChevronDown
          className="h-3.5 w-3.5 shrink-0 text-[#8993A1] transition group-open:rotate-180 motion-reduce:transition-none [.light_&]:text-[#687383]"
          aria-hidden="true"
        />
      </summary>
      <div className="border-t border-white/[0.07] px-3 py-3 [.light_&]:border-zinc-200/70">
        <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold text-zinc-400 [.light_&]:text-zinc-500">
          {legendItems.map((item) => (
            <span key={item.label} className="inline-flex items-center gap-1.5">
              <span
                className={cn("h-1.5 w-1.5 rounded-full", item.className)}
              />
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
                  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] border text-xs font-semibold tabular-nums",
                  variantStatusCellClass(job.status),
                )}
              >
                {variantNumber}
              </span>
            );
          })}
        </div>
      </div>
    </details>
  );
}
