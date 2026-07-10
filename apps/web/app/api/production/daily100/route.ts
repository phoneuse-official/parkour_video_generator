import {
  isActiveProductionCompanyId,
  productionCompanyIdErrorMessage,
  type CompanyId,
} from "@/config/brand";
import type { AutoProduceMode } from "@/lib/autoProduceClient";
import type { ProductionJob as LegacyProductionJob } from "@/lib/productionJobs";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";
import {
  enqueueVpsSchedulerTask,
  readVpsSchedulerState,
  shellQuote,
  tickVpsRenderScheduler,
  updateVpsSchedulerTask,
} from "@/lib/vpsRenderScheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type ProductionQueueModule = typeof import("@/lib/productionQueue");
type ProductionJobsModule = typeof import("@/lib/productionJobs");
type ProductionJobPayload = Record<string, unknown> & {
  status: "running" | "completed" | "failed" | "stopped";
  queueDepths: {
    source: number;
    script: number;
    prepare: number;
    render: number;
    repair: number;
    upload: number;
  };
  lastMessage?: string;
};

function parseCompany(value: unknown): CompanyId {
  return isActiveProductionCompanyId(value) ? value : "interviewcoder";
}

function hasExplicitCompany(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

function parseProductionMode(value: unknown): AutoProduceMode {
  if (value === "quality" || value === "growth") {
    return value;
  }
  return "fast";
}

function parseRenderQuality(value: unknown): "draft" | "final" {
  return value === "final" ? "final" : "draft";
}

function parsePositiveInt(value: unknown, fallback: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(1, Math.min(max, Math.floor(parsed)));
}

function isMissingSqlite(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("node:sqlite") ||
    message.includes("built-in sqlite") ||
    message.includes("No such built-in module")
  );
}

async function loadQueueModule(): Promise<ProductionQueueModule | null> {
  try {
    return await import("@/lib/productionQueue");
  } catch (error) {
    if (isMissingSqlite(error)) {
      return null;
    }
    throw error;
  }
}

async function loadFallbackJobsModule(): Promise<ProductionJobsModule> {
  return import("@/lib/productionJobs");
}

function productionSchedulerTaskId(jobId: string): string {
  return `growth-${jobId}`;
}

async function scheduleProductionRender(jobId: string): Promise<void> {
  const taskId = productionSchedulerTaskId(jobId);
  await enqueueVpsSchedulerTask({
    id: taskId,
    label: `Production render ${jobId}`,
    kind: "growth",
    resourceClass: "render-heavy",
    resourceUnits: 3,
    priority: 55,
    command: [
      "pnpm exec node --conditions=react-server --import tsx scripts/scheduled-production-run.ts",
      `--job-id=${shellQuote(jobId)}`,
    ].join(" "),
    cwd: process.cwd(),
    uniqueKey: `growth:${jobId}`,
    maxAttempts: 2,
  });
  await tickVpsRenderScheduler();
}

async function updateProductionSchedulerTask(
  jobId: string,
  action: "pause" | "resume" | "cancel",
): Promise<void> {
  const taskId = productionSchedulerTaskId(jobId);
  const state = await readVpsSchedulerState();
  if (!state.tasks.some((task) => task.id === taskId)) return;
  await updateVpsSchedulerTask({ taskId, action });
  if (action === "resume") await tickVpsRenderScheduler();
}

function adaptLegacyJob(job: LegacyProductionJob | null): ProductionJobPayload | null {
  if (!job) {
    return null;
  }
  const isStopRequested = job.stopRequested === true && job.status === "running";
  const status = isStopRequested ? "stopped" : job.status;
  const isActive = status === "running";
  return {
    ...job,
    status,
    queueDepths: {
      source: isActive ? 1 : 0,
      script: 0,
      prepare: job.preparedQueueCount,
      render: job.renderQueueCount,
      repair: 0,
      upload: 0,
    },
    renderPaused: false,
  };
}

function fallbackStatusMessage(action: string, job: ProductionJobPayload | null): ProductionJobPayload | null {
  if (!job) {
    return null;
  }
  return {
    ...job,
    lastMessage: `${action} requires the sqlite queue runtime. The JSON fallback can start and stop Daily100 jobs.`,
  };
}

export async function GET(req: Request) {
  const proxied = await proxyToProductionWorker(req, "/api/production/daily100");
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }

  const url = new URL(req.url);
  const jobId = url.searchParams.get("jobId");
  const queue = await loadQueueModule();
  if (queue) {
    const job = jobId ? queue.getProductionJob(jobId) : queue.getLatestProductionJob();
    return Response.json({ job });
  }
  const fallback = await loadFallbackJobsModule();
  const legacyJob = jobId
    ? await fallback.getProductionJob(jobId)
    : await fallback.getLatestProductionJob();
  const job = adaptLegacyJob(legacyJob);
  return Response.json({ job });
}

async function post(req: Request) {
  const proxied = await proxyToProductionWorker(req, "/api/production/daily100");
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }

  let body: {
    action?: unknown;
    jobId?: unknown;
    companyId?: unknown;
    productionMode?: unknown;
    targetVideos?: unknown;
    batchSize?: unknown;
    maxBatches?: unknown;
    scanFirst?: unknown;
    renderQuality?: unknown;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }
  if (hasExplicitCompany(body.companyId) && !isActiveProductionCompanyId(body.companyId)) {
    return Response.json({ error: productionCompanyIdErrorMessage() }, { status: 400 });
  }

  const queue = await loadQueueModule();
  if (!queue) {
    const fallback = await loadFallbackJobsModule();
    if (body.action === "stop") {
      const legacyJob = await fallback.requestStopProductionJob(
        typeof body.jobId === "string" ? body.jobId : undefined,
      );
      const job = adaptLegacyJob(legacyJob);
      if (!job) {
        return Response.json({ error: "No production job found." }, { status: 404 });
      }
      return Response.json({ job });
    }

    if (body.action === "pause-render" || body.action === "resume-render") {
      const legacyJob =
        typeof body.jobId === "string"
          ? await fallback.getProductionJob(body.jobId)
          : await fallback.getLatestProductionJob();
      const job = fallbackStatusMessage(
        body.action === "pause-render" ? "Pause render" : "Resume render",
        adaptLegacyJob(legacyJob),
      );
      if (!job) {
        return Response.json({ error: "No production job found." }, { status: 404 });
      }
      return Response.json({ job });
    }

    const legacyJob = await fallback.startDaily100Job({
      baseUrl: new URL(req.url).origin,
      companyId: parseCompany(body.companyId),
      productionMode: parseProductionMode(body.productionMode),
      renderQuality: parseRenderQuality(body.renderQuality),
      targetVideos: parsePositiveInt(body.targetVideos, 210, 210),
      batchSize: parsePositiveInt(body.batchSize, 5, 5),
      maxBatches: parsePositiveInt(body.maxBatches, 28, 80),
      scanFirst: body.scanFirst !== false,
    });
    return Response.json({ job: adaptLegacyJob(legacyJob) });
  }

  if (body.action === "stop") {
    const job = queue.requestStopProductionJob(
      typeof body.jobId === "string" ? body.jobId : undefined,
    );
    if (!job) {
      return Response.json({ error: "No production job found." }, { status: 404 });
    }
    await updateProductionSchedulerTask(job.id, "cancel");
    return Response.json({ job });
  }

  if (body.action === "pause-render" || body.action === "resume-render") {
    const job = queue.setProductionRenderPaused(
      typeof body.jobId === "string" ? body.jobId : undefined,
      true,
    );
    if (!job) {
      return Response.json({ error: "No production job found." }, { status: 404 });
    }
    await updateProductionSchedulerTask(
      job.id,
      body.action === "pause-render" ? "pause" : "resume",
    );
    return Response.json({ job });
  }

  const job = queue.createDaily100Job({
    companyId: parseCompany(body.companyId),
    productionMode: parseProductionMode(body.productionMode),
    renderQuality: parseRenderQuality(body.renderQuality),
    targetVideos: parsePositiveInt(body.targetVideos, 210, 210),
    batchSize: parsePositiveInt(body.batchSize, 5, 5),
    maxBatches: parsePositiveInt(body.maxBatches, 28, 80),
    scanFirst: body.scanFirst !== false,
    renderPaused: true,
  });
  await scheduleProductionRender(job.id);
  return Response.json({ job });
}

export const POST = auditedOperatorRoute(post);
