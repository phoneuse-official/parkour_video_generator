import "server-only";

import { readFile } from "node:fs/promises";

import type { CompanyId } from "@/config/brand";
import {
  ensureGeneratedDirs,
  PRODUCTION_JOBS_PATH,
  writeGeneratedJsonAtomically,
} from "@/lib/generatedPaths";
import {
  runAutoProduce,
  type AutoProduceMode,
  type AutoProduceProgress,
  type AutoProduceResult,
} from "@/lib/autoProduceClient";

export type ProductionJobStatus = "running" | "completed" | "failed" | "stopped";
export type ProductionJobKind = "daily100";

export type ProductionJobEvent = {
  timestamp: string;
  stage: AutoProduceProgress["stage"] | "batch" | "job";
  message: string;
  batch?: number;
  candidateId?: string;
  title?: string | null;
  progress?: number;
};

export type ProductionJobBatch = {
  batch: number;
  startedAt: string;
  finishedAt?: string;
  targetRenders: number;
  renderedCount: number;
  readyToPostCount: number;
  viralCandidateCount: number;
  skippedCount: number;
  errorCount: number;
  timeoutStage?: AutoProduceResult["timeoutStage"];
  remainingRenders?: number;
};

export type ProductionFailureSummary = {
  stage: string;
  count: number;
  sample: string;
};

export type ProductionJob = {
  id: string;
  kind: ProductionJobKind;
  status: ProductionJobStatus;
  companyId: CompanyId;
  productionMode: AutoProduceMode;
  renderQuality?: "draft" | "final";
  targetVideos: number;
  batchSize: number;
  maxBatches: number;
  scanFirst: boolean;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  producedCount: number;
  readyToPostCount: number;
  viralCandidateCount: number;
  failedBatchCount: number;
  currentBatch: number;
  etaMinutes?: number | null;
  averageRenderMinutes?: number | null;
  bottleneckStage?: string;
  preparedQueueCount: number;
  renderQueueCount: number;
  failureSummary: ProductionFailureSummary[];
  lastMessage?: string;
  stopRequested?: boolean;
  batches: ProductionJobBatch[];
  recentEvents: ProductionJobEvent[];
  errors: Array<{
    timestamp: string;
    batch?: number;
    message: string;
  }>;
};

type ProductionJobsFile = {
  version: 1;
  jobs: ProductionJob[];
};

type Daily100Options = {
  baseUrl: string;
  companyId: CompanyId;
  productionMode: AutoProduceMode;
  renderQuality?: "draft" | "final";
  targetVideos?: number;
  batchSize?: number;
  maxBatches?: number;
  scanFirst?: boolean;
};

const MAX_RECENT_EVENTS = 160;
const MAX_STORED_JOBS = 30;
const ZERO_RENDER_BATCH_LIMIT = 3;

const activeJobIds =
  (globalThis as typeof globalThis & { __interviewPeterActiveProductionJobs?: Set<string> })
    .__interviewPeterActiveProductionJobs ??
  new Set<string>();
(globalThis as typeof globalThis & { __interviewPeterActiveProductionJobs?: Set<string> })
  .__interviewPeterActiveProductionJobs = activeJobIds;

function nowIso(): string {
  return new Date().toISOString();
}

function makeJobId(): string {
  return `daily-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.floor(value ?? fallback)));
}

function deriveBottleneckStage(result: AutoProduceResult): string {
  if (result.timeoutStage) {
    return result.timeoutStage;
  }
  const budget = result.timeBudget;
  if (budget) {
    const timings = [
      ["script", budget.scriptMinutes],
      ["generate", budget.generateMinutes],
      ["render", budget.renderMinutes],
    ] as const;
    return [...timings].sort((left, right) => right[1] - left[1])[0]?.[0] ?? "unknown";
  }
  const firstIssue = result.errors[0]?.stage ?? result.skipped[0]?.stage;
  return firstIssue ?? "unknown";
}

function summarizeFailures(result: AutoProduceResult): ProductionFailureSummary[] {
  const grouped = new Map<string, { count: number; sample: string }>();
  for (const skipped of result.skipped) {
    const stage = skipped.stage ?? "script";
    const existing = grouped.get(stage);
    grouped.set(stage, {
      count: (existing?.count ?? 0) + 1,
      sample: existing?.sample ?? skipped.reason,
    });
  }
  for (const error of result.errors) {
    const stage = error.stage || "error";
    const existing = grouped.get(stage);
    grouped.set(stage, {
      count: (existing?.count ?? 0) + 1,
      sample: existing?.sample ?? error.message,
    });
  }
  return Array.from(grouped.entries())
    .map(([stage, value]) => ({ stage, ...value }))
    .sort((left, right) => right.count - left.count)
    .slice(0, 5);
}

function updateThroughput(job: ProductionJob, producedCount: number): Pick<
  ProductionJob,
  "averageRenderMinutes" | "etaMinutes"
> {
  if (producedCount <= 0) {
    return {
      averageRenderMinutes: null,
      etaMinutes: null,
    };
  }
  const elapsedMinutes = Math.max(0, (Date.now() - new Date(job.startedAt).getTime()) / 60000);
  const averageRenderMinutes = Math.round((elapsedMinutes / producedCount) * 10) / 10;
  const remaining = Math.max(0, job.targetVideos - producedCount);
  return {
    averageRenderMinutes,
    etaMinutes: Math.round(remaining * averageRenderMinutes),
  };
}

async function readProductionJobsFile(): Promise<ProductionJobsFile> {
  try {
    const raw = await readFile(/*turbopackIgnore: true*/ PRODUCTION_JOBS_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<ProductionJobsFile>;
    return {
      version: 1,
      jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
    };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { version: 1, jobs: [] };
    }
    throw error;
  }
}

async function writeProductionJobsFile(file: ProductionJobsFile): Promise<void> {
  const jobs = [...file.jobs]
    .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
    .slice(0, MAX_STORED_JOBS);
  await ensureGeneratedDirs();
  await writeGeneratedJsonAtomically(PRODUCTION_JOBS_PATH, { version: 1, jobs });
}

export async function readProductionJobs(): Promise<ProductionJob[]> {
  return (await readProductionJobsFile()).jobs;
}

export async function getLatestProductionJob(): Promise<ProductionJob | null> {
  const jobs = await readProductionJobs();
  return jobs.sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0] ?? null;
}

export async function getProductionJob(jobId: string): Promise<ProductionJob | null> {
  const jobs = await readProductionJobs();
  return jobs.find((job) => job.id === jobId) ?? null;
}

async function updateProductionJob(
  jobId: string,
  updater: (job: ProductionJob) => ProductionJob,
): Promise<ProductionJob | null> {
  const file = await readProductionJobsFile();
  const index = file.jobs.findIndex((job) => job.id === jobId);
  if (index === -1) {
    return null;
  }
  const updated = updater(file.jobs[index]);
  file.jobs[index] = { ...updated, updatedAt: nowIso() };
  await writeProductionJobsFile(file);
  return file.jobs[index];
}

function appendEvent(job: ProductionJob, event: Omit<ProductionJobEvent, "timestamp">): ProductionJob {
  const timestamp = nowIso();
  return {
    ...job,
    lastMessage: event.message,
    recentEvents: [
      ...job.recentEvents,
      {
        timestamp,
        ...event,
      },
    ].slice(-MAX_RECENT_EVENTS),
  };
}

export async function requestStopProductionJob(jobId?: string): Promise<ProductionJob | null> {
  const targetJob = jobId ? await getProductionJob(jobId) : await getLatestProductionJob();
  if (!targetJob) {
    return null;
  }
  return updateProductionJob(targetJob.id, (job) =>
    appendEvent(
      {
        ...job,
        stopRequested: true,
      },
      { stage: "job", message: "Stop requested. Current batch will finish before the job exits." },
    ),
  );
}

export async function startDaily100Job(options: Daily100Options): Promise<ProductionJob> {
  const jobs = await readProductionJobs();
  const productionMode: AutoProduceMode =
    options.productionMode === "quality" || options.productionMode === "growth"
      ? options.productionMode
      : "fast";
  const renderQuality = options.renderQuality === "final" ? "final" : "draft";
  const modeLabel =
    productionMode === "quality"
      ? `${renderQuality} quality required-B-roll`
      : productionMode === "growth"
        ? `${renderQuality} non-ad growth B-roll`
      : `${renderQuality} fast no-B-roll`;
  const activeJob = jobs.find(
    (job) =>
      job.kind === "daily100" &&
      job.status === "running" &&
      activeJobIds.has(job.id) &&
      !job.stopRequested,
  );
  if (activeJob) {
    const normalized = await updateProductionJob(activeJob.id, (job) =>
      appendEvent(
        {
          ...job,
          productionMode,
          renderQuality,
        },
        { stage: "job", message: `Daily100 settings updated to compact 55-70s ${modeLabel} mode.` },
      ),
    );
    return normalized ?? activeJob;
  }

  const timestamp = nowIso();
  const targetVideos = clampInt(options.targetVideos, 100, 1, 150);
  const batchSize = clampInt(options.batchSize, 5, 1, 5);
  const maxBatches = clampInt(
    options.maxBatches,
    Math.ceil(targetVideos / Math.max(1, batchSize)) + 8,
    1,
    80,
  );
  const job: ProductionJob = {
    id: makeJobId(),
    kind: "daily100",
    status: "running",
    companyId: options.companyId,
    productionMode,
    renderQuality,
    targetVideos,
    batchSize,
    maxBatches,
    scanFirst: options.scanFirst !== false,
    startedAt: timestamp,
    updatedAt: timestamp,
    producedCount: 0,
    readyToPostCount: 0,
    viralCandidateCount: 0,
    failedBatchCount: 0,
    currentBatch: 0,
    etaMinutes: null,
    averageRenderMinutes: null,
    bottleneckStage: "idle",
    preparedQueueCount: 0,
    renderQueueCount: 0,
    failureSummary: [],
    lastMessage: `Daily100 started in compact 55-70s ${modeLabel} mode.`,
    batches: [],
    recentEvents: [
      {
        timestamp,
        stage: "job",
        message: `Daily100 started. Target ${targetVideos} compact 55-70s ${modeLabel} videos, ${batchSize} per batch.`,
      },
    ],
    errors: [],
  };

  await writeProductionJobsFile({ version: 1, jobs: [job, ...jobs] });
  activeJobIds.add(job.id);
  void runDaily100Job(job.id, options.baseUrl).finally(() => activeJobIds.delete(job.id));
  return job;
}

async function runDaily100Job(jobId: string, baseUrl: string): Promise<void> {
  let consecutiveZeroRenderBatches = 0;

  while (true) {
    const job = await getProductionJob(jobId);
    if (!job) {
      return;
    }
    if (job.stopRequested) {
      await updateProductionJob(jobId, (current) => ({
        ...appendEvent(current, { stage: "job", message: "Daily100 stopped by user." }),
        status: "stopped",
        finishedAt: nowIso(),
      }));
      return;
    }
    if (job.producedCount >= job.targetVideos) {
      await updateProductionJob(jobId, (current) => ({
        ...appendEvent(current, {
          stage: "job",
          message: `Daily100 completed with ${current.producedCount}/${current.targetVideos} videos.`,
        }),
        status: "completed",
        finishedAt: nowIso(),
      }));
      return;
    }
    if (job.currentBatch >= job.maxBatches) {
      await updateProductionJob(jobId, (current) => ({
        ...appendEvent(current, {
          stage: "job",
          message: `Daily100 stopped at the max batch limit with ${current.producedCount}/${current.targetVideos} videos.`,
        }),
        status: "failed",
        finishedAt: nowIso(),
        errors: [
          ...current.errors,
          {
            timestamp: nowIso(),
            message: "Reached maxBatches before hitting the daily target.",
          },
        ],
      }));
      return;
    }
    if (consecutiveZeroRenderBatches >= ZERO_RENDER_BATCH_LIMIT) {
      await updateProductionJob(jobId, (current) => ({
        ...appendEvent(current, {
          stage: "job",
          message: `Daily100 paused after ${ZERO_RENDER_BATCH_LIMIT} zero-output batches. Scan/source quality needs attention.`,
        }),
        status: "failed",
        finishedAt: nowIso(),
        errors: [
          ...current.errors,
          {
            timestamp: nowIso(),
            message: "Too many consecutive batches produced 0 videos.",
          },
        ],
      }));
      return;
    }

    const batchNumber = job.currentBatch + 1;
    const remaining = Math.max(0, job.targetVideos - job.producedCount);
    const targetRenders = Math.min(job.batchSize, remaining, 5);
    const batchStartedAt = nowIso();
    await updateProductionJob(jobId, (current) =>
      appendEvent(
        {
          ...current,
          currentBatch: batchNumber,
          batches: [
            ...current.batches,
            {
              batch: batchNumber,
              startedAt: batchStartedAt,
              targetRenders,
              renderedCount: 0,
              readyToPostCount: 0,
              viralCandidateCount: 0,
              skippedCount: 0,
              errorCount: 0,
            },
          ],
        },
        {
          stage: "batch",
          batch: batchNumber,
          message: `Starting batch ${batchNumber}. Target ${targetRenders} videos.`,
        },
      ),
    );

    let lastPersistMs = 0;
    try {
      const result = await runAutoProduce({
        baseUrl,
        companyId: job.companyId,
        limit: 40,
        variantsPerCandidate: job.productionMode === "quality" ? 2 : 1,
        maxRenders: targetRenders,
        scanFirst: batchNumber === 1 ? job.scanFirst : true,
        scanResetFirst: batchNumber === 1 ? job.scanFirst : false,
        renderQuality: job.renderQuality ?? (job.productionMode === "fast" ? "draft" : "final"),
        productionMode: job.productionMode,
        onProgress: async (event) => {
          const shouldPersist =
            Date.now() - lastPersistMs > 2500 ||
            event.stage === "rendered" ||
            event.stage === "error" ||
            event.stage === "done" ||
            event.stage === "skip";
          if (!shouldPersist) {
            return;
          }
          lastPersistMs = Date.now();
          await updateProductionJob(jobId, (current) =>
            appendEvent(
              {
                ...current,
                bottleneckStage:
                  event.stage === "uploading" || event.stage === "uploaded" || event.stage === "upload_failed"
                    ? "upload"
                    : event.stage,
                preparedQueueCount:
                  event.stage === "render" || event.stage === "generate"
                    ? Math.max(0, targetRenders - current.producedCount + job.producedCount)
                    : current.preparedQueueCount,
                renderQueueCount:
                  event.stage === "render" && typeof event.index === "number"
                    ? Math.max(0, targetRenders - event.index)
                    : current.renderQueueCount,
              },
              {
                stage: event.stage,
                batch: batchNumber,
                message: event.message,
                candidateId: event.candidateId,
                title: event.title,
                progress: event.progress,
              },
            ),
          );
        },
      });

      const renderedCount = result.rendered.length;
      const readyToPostCount = result.rendered.filter((item) => item.readyToPost === true).length;
      const viralCandidateCount = result.rendered.filter(
        (item) => item.viralCandidate === true,
      ).length;
      consecutiveZeroRenderBatches = renderedCount === 0 ? consecutiveZeroRenderBatches + 1 : 0;

      await updateProductionJob(jobId, (current) => {
        const producedTotal = current.producedCount + renderedCount;
        const throughput = updateThroughput(current, producedTotal);
        const batches = current.batches.map((batch) =>
          batch.batch === batchNumber
            ? {
                ...batch,
                finishedAt: nowIso(),
                renderedCount,
                readyToPostCount,
                viralCandidateCount,
                skippedCount: result.skipped.length,
                errorCount: result.errors.length,
                timeoutStage: result.timeoutStage,
                remainingRenders: result.remainingRenders,
              }
            : batch,
        );
        return appendEvent(
          {
            ...current,
            producedCount: producedTotal,
            readyToPostCount: current.readyToPostCount + readyToPostCount,
            viralCandidateCount: current.viralCandidateCount + viralCandidateCount,
            failedBatchCount:
              renderedCount === 0 ? current.failedBatchCount + 1 : current.failedBatchCount,
            preparedQueueCount: result.preparedButNotRenderedCount ?? 0,
            renderQueueCount: result.remainingRenders,
            bottleneckStage: deriveBottleneckStage(result),
            failureSummary: summarizeFailures(result),
            ...throughput,
            batches,
          },
          {
            stage: renderedCount > 0 ? "rendered" : "error",
            batch: batchNumber,
            message: `Batch ${batchNumber} finished with ${renderedCount}/${targetRenders} videos.`,
          },
        );
      });
    } catch (error) {
      consecutiveZeroRenderBatches += 1;
      const message = error instanceof Error ? error.message : String(error);
      await updateProductionJob(jobId, (current) => {
        const batches = current.batches.map((batch) =>
          batch.batch === batchNumber
            ? {
                ...batch,
                finishedAt: nowIso(),
                renderedCount: 0,
                skippedCount: 0,
                errorCount: 1,
              }
            : batch,
        );
        return appendEvent(
          {
            ...current,
            failedBatchCount: current.failedBatchCount + 1,
            bottleneckStage: "error",
            preparedQueueCount: 0,
            renderQueueCount: 0,
            failureSummary: [
              {
                stage: "error",
                count: 1,
                sample: message,
              },
            ],
            batches,
            errors: [
              ...current.errors,
              {
                timestamp: nowIso(),
                batch: batchNumber,
                message,
              },
            ],
          },
          {
            stage: "error",
            batch: batchNumber,
            message: `Batch ${batchNumber} failed: ${message}`,
          },
        );
      });
    }
  }
}
