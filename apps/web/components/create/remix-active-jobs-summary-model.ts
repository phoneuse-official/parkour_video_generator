type ProgressJob = {
  progress: number;
};

type ProgressGroup = {
  jobs: ProgressJob[];
};

export function activeWorkloadCompletionPercent(
  groups: ProgressGroup[],
): number {
  const jobs = groups.flatMap((group) => group.jobs);
  if (jobs.length === 0) return 0;
  const total = jobs.reduce(
    (sum, job) => sum + Math.max(0, Math.min(100, job.progress)),
    0,
  );
  return Math.round(total / jobs.length);
}
