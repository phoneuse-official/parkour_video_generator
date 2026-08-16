import type { Job } from "@/types";

export type RemixFailureDisposition =
  | "manual-broll"
  | "replace-source"
  | "resolved-system"
  | "retryable";

const COVERAGE_FAILURE_RE =
  /Source suitability preflight could not be realized by the extraction plan:\s*only\s+(\d+(?:\.\d+)?)s\s+of admitted B-roll remains;\s*(\d+(?:\.\d+)?)s\s+is required\.?/i;

const BROLL_QA_FAILURE_RE =
  /B-roll extraction QA|background(?:_|[ -])leak(?:age|s)?|character(?:_|[ -])leak(?:s)?|subtitle(?:_|[ -])leak(?:s|age)?|missing(?:_|[ -])material|overtrimmed|undertrimmed|wrong(?:_|[ -])region/i;

const SOURCE_UNSUITABLE_RE =
  /Source suitability preflight rejected|persistent creator watermark|no keep frames|source.*(?:unavailable|cannot be cleanly extracted)/i;

const RESOLVED_SYSTEM_RE =
  /run_full_video_final_qa\.py:[\s\S]*unrecognized arguments:\s*--source-admissibility-report/i;

export function remixFailureDisposition(
  job: Pick<Job, "status" | "projectMode" | "parentJobId" | "errorMessage">,
): RemixFailureDisposition {
  if (job.status !== "FAILED") return "retryable";
  const error = job.errorMessage?.trim() ?? "";
  if (RESOLVED_SYSTEM_RE.test(error)) return "resolved-system";
  if (
    job.projectMode === "growth" &&
    !job.parentJobId &&
    (COVERAGE_FAILURE_RE.test(error) || BROLL_QA_FAILURE_RE.test(error))
  ) {
    return "manual-broll";
  }
  if (SOURCE_UNSUITABLE_RE.test(error)) return "replace-source";
  return "retryable";
}

export function remixCoverageFailure(
  errorMessage?: string,
): { retainedSec: number; requiredSec: number; deficitSec: number } | null {
  const match = (errorMessage ?? "").match(COVERAGE_FAILURE_RE);
  if (!match) return null;
  const retainedSec = Number(match[1]);
  const requiredSec = Number(match[2]);
  if (!Number.isFinite(retainedSec) || !Number.isFinite(requiredSec)) {
    return null;
  }
  return {
    retainedSec,
    requiredSec,
    deficitSec: Math.round(Math.max(0, requiredSec - retainedSec) * 1000) / 1000,
  };
}

export function groupIsResolvedFailureHistory(jobs: Job[]): boolean {
  const failedJobs = jobs.filter((job) => job.status === "FAILED");
  return (
    failedJobs.length > 0 &&
    failedJobs.every(
      (job) => remixFailureDisposition(job) === "resolved-system",
    )
  );
}
