import { lstat, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { NextResponse } from "next/server";

import { COMPANY_CONFIGS, type CompanyId, isCompanyId } from "@/config/brand";
import {
  GENERATED_AUDIO_DIR,
  GENERATED_BACKGROUNDS_DIR,
  GENERATED_BROLL_DIR,
  GENERATED_DIR,
  GENERATED_HISTORY_DIR,
  GENERATED_PROPS_DIR,
  GENERATED_RENDERS_DIR,
  displayGeneratedDir,
} from "@/lib/generatedPaths";
import { collectProviderHealth } from "@/lib/providers/health";
import { readActiveProductionWorkers } from "@/lib/productionWorkerHeartbeat";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { readProjects } from "@/lib/projects/store";
import { listClientBatchRuns, type DapitalBatchRun } from "@/lib/dapitalClientBatch";
import {
  collectVpsResourceSnapshot,
  readVpsSchedulerState,
  type VpsResourceSnapshot,
  type VpsSchedulerState,
} from "@/lib/vpsRenderScheduler";
import {
  WORKER_PROXY_HEADER,
  WORKER_PROXY_HEADER_VALUE,
  WORKER_PROXY_TOKEN_HEADER,
  requireWorkerProxyAuthForLocalFallback,
} from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type WorkerJob = {
  id: string;
  title: string;
  status: "QUEUED" | "PROCESSING" | "PAUSED" | "COMPLETED" | "FAILED";
  phase?: string;
  progress?: number;
  parentJobId?: string;
  variantIndex?: number;
  pipeline?: string;
  companyId?: string;
  batchDayKey?: string;
  productName?: string;
  projectMode?: string;
  sourceLabel?: string;
  sourceRef?: string;
  originalPath?: string;
  workDir?: string;
  finalPath?: string;
  errorMessage?: string;
  createdAt?: string;
  updatedAt?: string;
};

type ProductionJobLike = {
  id: string;
  status: string;
  companyId: string;
  productionMode?: string;
  renderQuality?: string;
  producedCount?: number;
  readyToPostCount?: number;
  targetVideos?: number;
  queueDepths?: Record<string, number>;
  preparedQueueCount?: number;
  renderQueueCount?: number;
  bottleneckStage?: string;
  lastMessage?: string;
  updatedAt?: string;
};

type ScanSummary = {
  bytes: number;
  files: number;
  truncated: boolean;
};

type ProductionWorkerStatus = {
  count: number;
  workers: Array<{ workerId: string; updatedAt: string; concurrency?: Record<string, number> }>;
};

type SystemMetrics = {
  vcpu: number;
  loadAverage1m: number;
  cpuLoadPercent: number;
  ramUsedBytes: number;
  ramTotalBytes: number;
  ramUsedPercent: number;
};

type WorkloadLane = {
  id: "remix" | "exclusive" | "production";
  label: string;
  href: string;
  status: "running" | "queued" | "idle" | "review";
  progress: number;
  total: number;
  completed: number;
  waiting: number;
  running: number;
  failed: number;
  detail: string;
  updatedAt?: string;
};

type OverviewCache = {
  expiresAt: number;
  payload: unknown;
};

const VIDEO_WORKER_BASE = (
  process.env.VIDEO_WORKER_BASE ||
  process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE ||
  "http://localhost:8789"
).replace(/\/+$/, "");
const PRODUCTION_WORKER_BASE_URL = (process.env.PRODUCTION_WORKER_BASE_URL || "").replace(/\/+$/, "");

const WORKER_BOOTSTRAP_TIMEOUT_MS = 2_500;
const STORAGE_FILE_BUDGET = 16_000;
const PER_DIRECTORY_FILE_BUDGET = 2_500;
const CACHE_TTL_MS = 8_000;

let overviewCache: OverviewCache | null = null;
let previousCpuSample: { idle: number; total: number } | null = null;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function percent(value: number, total: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((value / total) * 100)));
}

function readSystemMetrics(resource: Awaited<ReturnType<typeof collectVpsResourceSnapshot>>): SystemMetrics {
  const vcpu = Math.max(1, os.cpus().length);
  const loadAverage1m = Math.max(0, os.loadavg()[0] ?? 0);
  const cpuSample = os.cpus().reduce(
    (sum, cpu) => {
      const total = Object.values(cpu.times).reduce((inner, value) => inner + value, 0);
      return { idle: sum.idle + cpu.times.idle, total: sum.total + total };
    },
    { idle: 0, total: 0 },
  );
  const previous = previousCpuSample;
  previousCpuSample = cpuSample;
  const totalDelta = previous ? cpuSample.total - previous.total : 0;
  const idleDelta = previous ? cpuSample.idle - previous.idle : 0;
  const measuredCpu = totalDelta > 0 ? Math.round((1 - idleDelta / totalDelta) * 100) : percent(loadAverage1m, vcpu);
  const ramTotalBytes = Math.round(resource.memTotalGb * 1024 ** 3) || os.totalmem();
  const ramAvailableBytes = Math.round(resource.memAvailableGb * 1024 ** 3) || os.freemem();
  const ramUsedBytes = Math.max(0, ramTotalBytes - ramAvailableBytes);
  return {
    vcpu,
    loadAverage1m,
    cpuLoadPercent: Math.max(0, Math.min(100, measuredCpu)),
    ramUsedBytes,
    ramTotalBytes,
    ramUsedPercent: percent(ramUsedBytes, ramTotalBytes),
  };
}

function statusValue(value: unknown): WorkerJob["status"] {
  return value === "QUEUED" || value === "PROCESSING" || value === "PAUSED" || value === "COMPLETED" || value === "FAILED"
    ? value
    : "QUEUED";
}

type DegradedResult<T> = {
  source: string;
  value: T;
  error?: string;
};

async function degradedValue<T>(source: string, operation: () => Promise<T>, fallback: T): Promise<DegradedResult<T>> {
  try {
    return { source, value: await operation() };
  } catch (error) {
    return {
      source,
      value: fallback,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function normalizeWorkerJob(value: unknown): WorkerJob {
  const row = asRecord(value);
  return {
    id: stringValue(row.id),
    title: stringValue(row.title ?? row.id, "Untitled video"),
    status: statusValue(row.status),
    phase: stringValue(row.phase),
    progress: numberValue(row.progress),
    parentJobId: stringValue(row.parentJobId || row.parent_job_id) || undefined,
    variantIndex: numberValue(row.variantIndex ?? row.variant_index) || undefined,
    pipeline: stringValue(row.pipeline) || undefined,
    companyId: stringValue(row.companyId ?? row.company_id) || undefined,
    batchDayKey: stringValue(row.batchDayKey ?? row.batch_day_key) || undefined,
    productName: stringValue(row.productName ?? row.product_name) || undefined,
    projectMode: stringValue(row.projectMode ?? row.project_mode) || undefined,
    sourceLabel: stringValue(row.sourceLabel ?? row.source_label) || undefined,
    sourceRef: stringValue(row.sourceRef ?? row.source_ref) || undefined,
    originalPath: stringValue(row.originalPath ?? row.original_path) || undefined,
    workDir: stringValue(row.workDir ?? row.work_dir) || undefined,
    finalPath: stringValue(row.finalPath ?? row.final_path) || undefined,
    errorMessage: stringValue(row.errorMessage ?? row.error_message) || undefined,
    createdAt: stringValue(row.createdAt ?? row.created_at) || undefined,
    updatedAt: stringValue(row.updatedAt ?? row.updated_at) || undefined,
  };
}

function todayKey(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function localDateKey(value?: string): string {
  const timestamp = Date.parse(value || "");
  if (!Number.isFinite(timestamp)) {
    return "unknown";
  }
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function isActiveStatus(status: WorkerJob["status"]): boolean {
  return status === "QUEUED" || status === "PROCESSING";
}

function stripVariantTitle(value: string): string {
  return value.replace(/\s+[·-]\s*variant\s+\d+.*$/i, "").trim();
}

function workerGroupKey(job: WorkerJob, rootKeyById: Map<string, string>): string {
  if (job.parentJobId) {
    return rootKeyById.get(job.parentJobId) ?? `parent:${job.parentJobId}`;
  }
  const source = job.sourceRef || job.sourceLabel || stripVariantTitle(job.title) || job.id;
  return `${source.toLowerCase()}`;
}

function inferCompanyId(input: string): CompanyId | "unassigned" {
  const normalized = input.toLowerCase();
  for (const company of Object.values(COMPANY_CONFIGS)) {
    if (
      normalized.includes(company.id.toLowerCase()) ||
      company.mentionAliases.some((alias) => normalized.includes(alias.toLowerCase()))
    ) {
      return company.id;
    }
  }
  return "unassigned";
}

function companyLabel(companyId: string): string {
  return isCompanyId(companyId) ? COMPANY_CONFIGS[companyId].name : "Unassigned";
}

function workerFetchHeaders(): HeadersInit | undefined {
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (!token) {
    return undefined;
  }
  return {
    [WORKER_PROXY_HEADER]: WORKER_PROXY_HEADER_VALUE,
    [WORKER_PROXY_TOKEN_HEADER]: token,
  };
}

function workerApiUrl(pathname: string): { url: string; detail: string } {
  if (PRODUCTION_WORKER_BASE_URL) {
    return {
      url: `${PRODUCTION_WORKER_BASE_URL}/api/worker${pathname}`,
      detail: `Reachable through ${PRODUCTION_WORKER_BASE_URL}`,
    };
  }
  return {
    url: `${VIDEO_WORKER_BASE}/api${pathname}`,
    detail: `Reachable at ${VIDEO_WORKER_BASE}`,
  };
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs: number,
  headers?: HeadersInit,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  } finally {
    clearTimeout(timeout);
  }
}

async function loadWorkerState(): Promise<{
  online: boolean;
  detail: string;
  jobs: WorkerJob[];
}> {
  const healthUrl = workerApiUrl("/health");
  const bootstrapUrl = workerApiUrl("/bootstrap");
  const headers = workerFetchHeaders();
  try {
    const health = await fetchJsonWithTimeout<{ ok?: boolean }>(
      healthUrl.url,
      WORKER_BOOTSTRAP_TIMEOUT_MS,
      headers,
    );
    const bootstrap = await fetchJsonWithTimeout<{ jobs?: unknown[] }>(
      bootstrapUrl.url,
      WORKER_BOOTSTRAP_TIMEOUT_MS,
      headers,
    );
    return {
      online: health.ok !== false,
      detail: healthUrl.detail,
      jobs: Array.isArray(bootstrap.jobs) ? bootstrap.jobs.map(normalizeWorkerJob) : [],
    };
  } catch (error) {
    return {
      online: false,
      detail: error instanceof Error ? error.message : "Worker not reachable",
      jobs: [],
    };
  }
}

async function loadProductionJobs(): Promise<ProductionJobLike[]> {
  try {
    const queue = await import("@/lib/productionQueue");
    const latest = queue.getLatestProductionJob();
    return latest ? [latest] : [];
  } catch {
    try {
      const fallback = await import("@/lib/productionJobs");
      return await fallback.readProductionJobs();
    } catch {
      return [];
    }
  }
}

async function loadProductionWorkerStatus(): Promise<ProductionWorkerStatus> {
  if (PRODUCTION_WORKER_BASE_URL) {
    try {
      const data = await fetchJsonWithTimeout<ProductionWorkerStatus>(
        `${PRODUCTION_WORKER_BASE_URL}/api/production/workers`,
        WORKER_BOOTSTRAP_TIMEOUT_MS,
      );
      return {
        count: Number.isFinite(data.count) ? data.count : 0,
        workers: Array.isArray(data.workers) ? data.workers : [],
      };
    } catch {
      return { count: 0, workers: [] };
    }
  }

  const workers = readActiveProductionWorkers();
  return { count: workers.length, workers };
}

function pathAllowed(filePath: string): boolean {
  const resolved = path.resolve(filePath);
  const home = process.env.HOME ? path.resolve(process.env.HOME) : "";
  const roots = [
    path.resolve(process.cwd()),
    path.resolve(GENERATED_DIR),
    home ? path.join(home, "Movies") : "",
    home ? path.join(home, ".parkourforge") : "",
    path.resolve("/tmp"),
    path.resolve("/var/folders"),
  ].filter(Boolean);
  return roots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
}

async function scanPath(
  targetPath: string | undefined,
  options: { fileBudget: number },
): Promise<ScanSummary> {
  if (!targetPath || options.fileBudget <= 0 || !pathAllowed(targetPath)) {
    return { bytes: 0, files: 0, truncated: false };
  }
  const absolutePath = path.resolve(targetPath);
  let bytes = 0;
  let files = 0;
  let truncated = false;
  const stack = [absolutePath];

  while (stack.length > 0) {
    if (files >= options.fileBudget) {
      truncated = true;
      break;
    }
    const currentPath = stack.pop();
    if (!currentPath) {
      continue;
    }
    let info;
    try {
      info = await lstat(currentPath);
    } catch {
      continue;
    }
    if (info.isSymbolicLink()) {
      continue;
    }
    if (info.isFile()) {
      bytes += info.size;
      files += 1;
      continue;
    }
    if (!info.isDirectory()) {
      continue;
    }
    let entries;
    try {
      entries = await readdir(currentPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".next") {
        continue;
      }
      stack.push(path.join(currentPath, entry.name));
    }
  }

  return { bytes, files, truncated };
}

async function statFileSize(targetPath: string | undefined): Promise<ScanSummary> {
  if (!targetPath || !pathAllowed(targetPath)) {
    return { bytes: 0, files: 0, truncated: false };
  }
  try {
    const info = await stat(targetPath);
    return info.isFile()
      ? { bytes: info.size, files: 1, truncated: false }
      : { bytes: 0, files: 0, truncated: false };
  } catch {
    return { bytes: 0, files: 0, truncated: false };
  }
}

async function buildStorageBuckets() {
  const bucketInputs = [
    { id: "renders", label: "Final renders", path: GENERATED_RENDERS_DIR },
    { id: "backgrounds", label: "Background cache", path: GENERATED_BACKGROUNDS_DIR },
    { id: "audio", label: "Audio cache", path: GENERATED_AUDIO_DIR },
    { id: "broll", label: "B-roll cache", path: GENERATED_BROLL_DIR },
    { id: "props", label: "Render props", path: GENERATED_PROPS_DIR },
    { id: "history", label: "History + queues", path: GENERATED_HISTORY_DIR },
  ];
  const buckets = [];
  for (const bucket of bucketInputs) {
    const scan = await scanPath(bucket.path, { fileBudget: PER_DIRECTORY_FILE_BUDGET });
    buckets.push({ ...bucket, ...scan });
  }
  return buckets.sort((left, right) => right.bytes - left.bytes);
}

async function buildVideoFolderStorage(jobs: WorkerJob[]) {
  const rootJobs = jobs.filter((job) => !job.parentJobId);
  const rootKeyById = new Map(rootJobs.map((job) => [job.id, workerGroupKey(job, new Map())]));
  const groups = new Map<string, WorkerJob[]>();
  for (const job of jobs) {
    const key = workerGroupKey(job, rootKeyById);
    groups.set(key, [...(groups.get(key) ?? []), job]);
  }

  const pathScanCache = new Map<string, ScanSummary>();
  let remainingBudget = STORAGE_FILE_BUDGET;
  const rows = [];
  for (const [key, groupJobs] of groups) {
    const title = stripVariantTitle(groupJobs.find((job) => !job.parentJobId)?.title ?? groupJobs[0]?.title ?? key);
    let bytes = 0;
    let files = 0;
    let truncated = false;
    const relatedPaths = new Set<string>();
    for (const job of groupJobs) {
      if (job.finalPath) {
        relatedPaths.add(`file:${job.finalPath}`);
      }
      if (job.originalPath) {
        relatedPaths.add(`file:${job.originalPath}`);
      }
      if (job.workDir) {
        relatedPaths.add(`dir:${job.workDir}`);
      }
    }
    for (const token of relatedPaths) {
      if (remainingBudget <= 0) {
        truncated = true;
        break;
      }
      const scan = pathScanCache.get(token) ??
        (token.startsWith("file:")
          ? await statFileSize(token.slice(5))
          : await scanPath(token.slice(4), { fileBudget: Math.min(PER_DIRECTORY_FILE_BUDGET, remainingBudget) }));
      pathScanCache.set(token, scan);
      bytes += scan.bytes;
      files += scan.files;
      remainingBudget -= scan.files;
      truncated = truncated || scan.truncated;
    }
    rows.push({
      id: key,
      title,
      bytes,
      files,
      truncated,
      itemCount: groupJobs.length,
      activeCount: groupJobs.filter((job) => isActiveStatus(job.status)).length,
      completedCount: groupJobs.filter((job) => job.status === "COMPLETED").length,
      failedCount: groupJobs.filter((job) => job.status === "FAILED").length,
      updatedAt: groupJobs.reduce((latest, job) => (job.updatedAt && job.updatedAt > latest ? job.updatedAt : latest), ""),
    });
  }
  return rows
    .sort((left, right) => (right.bytes - left.bytes) || (right.activeCount - left.activeCount))
    .slice(0, 10);
}

function buildBrandActivity(jobs: WorkerJob[], productionJobs: ProductionJobLike[]) {
  const byBrand = new Map<string, {
    companyId: string;
    name: string;
    activeJobs: number;
    queuedJobs: number;
    processingJobs: number;
    completedJobs: number;
    failedJobs: number;
    productionRunning: boolean;
    readyToPost: number;
  }>();
  const ensure = (companyId: string) => {
    const existing = byBrand.get(companyId);
    if (existing) {
      return existing;
    }
    const next = {
      companyId,
      name: companyLabel(companyId),
      activeJobs: 0,
      queuedJobs: 0,
      processingJobs: 0,
      completedJobs: 0,
      failedJobs: 0,
      productionRunning: false,
      readyToPost: 0,
    };
    byBrand.set(companyId, next);
    return next;
  };

  for (const job of jobs) {
    const companyId = inferCompanyId([
      job.productName,
      job.title,
      job.sourceLabel,
      job.sourceRef,
      job.projectMode,
    ].filter(Boolean).join(" "));
    const row = ensure(companyId);
    if (job.status === "QUEUED") {
      row.queuedJobs += 1;
      row.activeJobs += 1;
    } else if (job.status === "PROCESSING") {
      row.processingJobs += 1;
      row.activeJobs += 1;
    } else if (job.status === "COMPLETED") {
      row.completedJobs += 1;
    } else if (job.status === "FAILED") {
      row.failedJobs += 1;
    }
  }

  for (const job of productionJobs) {
    const row = ensure(job.companyId);
    row.productionRunning = row.productionRunning || job.status === "running";
    row.readyToPost += Number(job.readyToPostCount ?? 0);
  }

  return Array.from(byBrand.values())
    .filter((row) => row.activeJobs > 0 || row.completedJobs > 0 || row.failedJobs > 0 || row.productionRunning || row.readyToPost > 0)
    .sort((left, right) => (right.activeJobs - left.activeJobs) || (right.readyToPost - left.readyToPost));
}

function buildRecommendations(params: {
  workerOnline: boolean;
  activeJobs: number;
  failedJobs: number;
  storageBuckets: Array<{ label: string; bytes: number; truncated: boolean }>;
  videoFolders: Array<{ title: string; bytes: number; truncated: boolean; activeCount: number }>;
  missingProviders: number;
}) {
  const recommendations = [];
  if (!params.workerOnline) {
    recommendations.push({
      tone: "danger",
      title: "Video worker is offline",
      body: "Start or restart the worker before retrying paused or failed remixes.",
      href: "/settings",
    });
  }
  if (params.activeJobs >= 40) {
    recommendations.push({
      tone: "warning",
      title: "Remix worker queue is very busy",
      body: "Many Remix worker jobs are active. Consider pausing lower-priority folders before starting more variants.",
      href: "/jobs#remix-jobs",
    });
  }
  if (params.failedJobs > 0) {
    recommendations.push({
      tone: "warning",
      title: "Failed Remix jobs need triage",
      body: "Some remix jobs failed. Review the first failure reason before bulk retrying.",
      href: "/jobs#remix-jobs",
    });
  }
  const largestBucket = params.storageBuckets[0];
  if (largestBucket && largestBucket.bytes > 8 * 1024 ** 3) {
    recommendations.push({
      tone: "warning",
      title: "Generated files are using significant disk space",
      body: "Review storage by area, download the final MP4s you need, then clean completed caches.",
      href: "/jobs#remix-jobs",
    });
  }
  const largestFolder = params.videoFolders[0];
  if (largestFolder && largestFolder.bytes > 4 * 1024 ** 3 && largestFolder.activeCount === 0) {
    recommendations.push({
      tone: "info",
      title: "A completed video folder is large",
      body: "The largest completed folder can be cleaned after confirming its downloads.",
      href: "/jobs#remix-jobs",
    });
  }
  if (params.missingProviders > 0) {
    recommendations.push({
      tone: "info",
      title: "Some provider keys are missing",
      body: "Provider coverage is partial. Add keys only for providers you currently use.",
      href: "/settings",
    });
  }
  if (recommendations.length === 0) {
    recommendations.push({
      tone: "success",
      title: "System looks stable",
      body: "No immediate cleanup or queue action is required.",
      href: "/command-center",
    });
  }
  return recommendations.slice(0, 5);
}

function latestIso(values: Array<string | undefined>): string | undefined {
  return values.filter(Boolean).sort().at(-1);
}

function readyOutputs(run: DapitalBatchRun): number {
  return run.outputs.filter((output) => output.videoPath).length;
}

type ExclusiveJobCounts = {
  queued: number;
  processing: number;
  paused: number;
  completed: number;
  failed: number;
  total: number;
};

function countExclusiveJobs(jobs: WorkerJob[]): ExclusiveJobCounts {
  return jobs.reduce<ExclusiveJobCounts>(
    (counts, job) => {
      counts.total += 1;
      if (job.status === "QUEUED") counts.queued += 1;
      else if (job.status === "PROCESSING") counts.processing += 1;
      else if (job.status === "PAUSED") counts.paused += 1;
      else if (job.status === "COMPLETED") counts.completed += 1;
      else if (job.status === "FAILED") counts.failed += 1;
      return counts;
    },
    { queued: 0, processing: 0, paused: 0, completed: 0, failed: 0, total: 0 },
  );
}

function exclusiveJobsDetail(jobsByCompany: Map<string, ExclusiveJobCounts>): string {
  return Array.from(jobsByCompany.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([companyId, counts]) =>
        `${companyId} ${counts.processing} running, ${counts.queued} queued, ${counts.paused} paused`,
    )
    .join(" · ");
}

/** Legacy batch runs merged with per-video exclusive queue jobs from the
 * worker feed. Additive: lane totals = legacy runs + exclusive jobs, and the
 * jobs half gains a real `failed` count (legacy runs hardcode 0). While the
 * feed carries no exclusive jobs (CODEX_EXCLUSIVE_WORKERS off) the lane is
 * byte-identical to the legacy-only lane. The listClientBatchRuns merge stays
 * until the batch layer is retired. */
async function buildExclusiveLane(workerJobs: WorkerJob[]): Promise<WorkloadLane> {
  const clientIds = ["dapital", "cluely"];
  const runGroups = await Promise.all(
    clientIds.map((clientId) => listClientBatchRuns(clientId).catch(() => [])),
  );
  const runs = runGroups.flat();
  const activeRuns = runs.filter((run) => ["queued", "running", "paused"].includes(run.status));
  const runningRuns = activeRuns.filter((run) => run.status === "running");
  const queuedRuns = activeRuns.filter((run) => run.status !== "running");
  const runsCompleted = activeRuns.reduce((total, run) => total + readyOutputs(run), 0);
  const runsTotal = activeRuns.reduce((sum, run) => sum + run.params.limit, 0);
  const runsWaiting = activeRuns.reduce(
    (sum, run) => sum + Math.max(0, run.params.limit - readyOutputs(run)),
    0,
  );

  const exclusiveJobs = workerJobs.filter((job) => job.pipeline === "exclusive");
  const jobCounts = countExclusiveJobs(exclusiveJobs);
  const jobsByCompany = new Map<string, ExclusiveJobCounts>();
  for (const job of exclusiveJobs) {
    const companyId = job.companyId || "unassigned";
    jobsByCompany.set(
      companyId,
      countExclusiveJobs(exclusiveJobs.filter((entry) => (entry.companyId || "unassigned") === companyId)),
    );
  }

  const completed = runsCompleted + jobCounts.completed;
  const total = runsTotal + jobCounts.total;
  // Paused queue rows are inert DB state: the stop CAS pauses only rows the
  // operator observed, the Node worker aborts on progress rejection, and the
  // deploy guard separately proves zero live render processes. Folding paused
  // into waiting (original A5.1 belt-and-suspenders) made the operator's
  // pause-the-queue deploy-window pattern impossible for exclusive work, so
  // paused stays visible in the lane detail but no longer blocks deploys.
  const waiting = runsWaiting + jobCounts.queued;
  const running = runningRuns.length + jobCounts.processing;
  const legacyDetail =
    activeRuns.length > 0
      ? `${runningRuns.length} running, ${queuedRuns.length} queued exclusive batches`
      : runs.length > 0
        ? "No active exclusive batch"
        : "No exclusive batch history";
  return {
    id: "exclusive",
    label: "Exclusive / Create",
    href: "/create?mode=exclusive",
    status:
      running > 0
        ? "running"
        : queuedRuns.length + jobCounts.queued + jobCounts.paused > 0
          ? "queued"
          : "idle",
    progress: percent(completed, total),
    total,
    completed,
    waiting,
    running,
    failed: jobCounts.failed,
    detail:
      exclusiveJobs.length > 0
        ? [exclusiveJobsDetail(jobsByCompany), activeRuns.length > 0 ? legacyDetail : ""]
            .filter(Boolean)
            .join(" · ")
        : legacyDetail,
    updatedAt: latestIso([
      ...runs.map((run) => run.completedAt ?? run.createdAt),
      ...exclusiveJobs.map((job) => job.updatedAt ?? job.createdAt),
    ]),
  };
}

function buildRemixLane(allJobs: WorkerJob[]): WorkloadLane {
  // Exclusive per-video jobs ride the same worker feed but are owned by
  // buildExclusiveLane — counting them here would double every exclusive job
  // across two lanes and inflate workload.overall. The lane therefore counts
  // remix jobs only; the payload's global queueSummary stays unfiltered so
  // the deploy-guard idle proof (§4.2) still sees every job.
  const jobs = allJobs.filter((job) => job.pipeline !== "exclusive");
  const queued = jobs.filter((job) => job.status === "QUEUED").length;
  const processing = jobs.filter((job) => job.status === "PROCESSING").length;
  const paused = jobs.filter((job) => job.status === "PAUSED").length;
  const activeJobs = jobs.filter((job) => isActiveStatus(job.status));
  const activeRoots = new Set(activeJobs.map((job) => job.parentJobId || job.id));
  const groupedJobs = jobs.filter((job) => activeRoots.has(job.parentJobId || job.id));
  const completed = groupedJobs.filter((job) => job.status === "COMPLETED").length;
  const failed = groupedJobs.filter((job) => job.status === "FAILED").length;
  const processingProgress = groupedJobs
    .filter((job) => job.status === "PROCESSING")
    .reduce((sum, job) => sum + Math.max(0, Math.min(100, Number(job.progress ?? 0))) / 100, 0);
  const total = groupedJobs.length;
  return {
    id: "remix",
    label: "Remix",
    href: "/jobs#remix-jobs",
    status: processing > 0 ? "running" : queued > 0 ? "queued" : "idle",
    progress: percent(completed + processingProgress, total),
    total,
    completed,
    waiting: queued,
    running: processing,
    failed,
    detail: `${processing} processing, ${queued} queued, ${paused} paused`,
    updatedAt: latestIso(jobs.map((job) => job.updatedAt ?? job.createdAt)),
  };
}

function buildProductionLane(
  productionJobs: ProductionJobLike[],
  productionWorkerStatus: ProductionWorkerStatus,
  schedulerTasks: Array<{ kind: string; status: string }>,
): WorkloadLane {
  const activeJobs = productionJobs.filter((job) => job.status === "running");
  const productionReservations = schedulerTasks.filter((task) =>
    task.kind === "growth" && ["queued", "running", "paused"].includes(task.status)
  );
  const runningReservations = productionReservations.filter((task) => task.status === "running").length;
  const queuedReservations = productionReservations.length - runningReservations;
  const completed = activeJobs.reduce((sum, job) => sum + Number(job.producedCount ?? job.readyToPostCount ?? 0), 0);
  const total = activeJobs.reduce((sum, job) => sum + Number(job.targetVideos ?? 0), 0);
  const queuedStages = activeJobs.reduce((sum, job) => {
    const queueDepths = job.queueDepths ?? {};
    return sum + Object.values(queueDepths).reduce((inner, value) => inner + Number(value ?? 0), 0);
  }, 0);
  const waiting = activeJobs.reduce(
    (sum, job) => sum + Math.max(0, Number(job.targetVideos ?? 0) - Number(job.producedCount ?? 0)),
    0,
  );
  return {
    id: "production",
    label: "Production / Daily100",
    href: "/create?mode=production",
    status: runningReservations > 0
      ? "running"
      : activeJobs.length > 0 || queuedReservations > 0
        ? "queued"
        : productionWorkerStatus.count > 0 ? "idle" : "review",
    progress: percent(completed, total),
    total,
    completed,
    waiting: Math.max(waiting, queuedStages),
    running: runningReservations,
    failed: 0,
    detail:
      runningReservations > 0
        ? `${runningReservations} Production render reservation${runningReservations === 1 ? "" : "s"} active`
        : activeJobs.length > 0
          ? `${activeJobs.length} Production run${activeJobs.length === 1 ? "" : "s"} queued for render resources`
        : `${productionWorkerStatus.count} production worker${productionWorkerStatus.count === 1 ? "" : "s"} active`,
    updatedAt: latestIso(productionJobs.map((job) => job.updatedAt)),
  };
}

function buildOverallWorkload(lanes: WorkloadLane[], productionWorkerStatus: ProductionWorkerStatus, workerOnline: boolean) {
  const completed = lanes.reduce((sum, lane) => sum + lane.completed, 0);
  const waiting = lanes.reduce((sum, lane) => sum + lane.waiting, 0);
  const running = lanes.reduce((sum, lane) => sum + lane.running, 0);
  const failed = lanes.reduce((sum, lane) => sum + lane.failed, 0);
  const total = lanes.reduce((sum, lane) => sum + lane.total, 0);
  return {
    progress: percent(completed, total),
    total,
    completed,
    waiting,
    running,
    failed,
    vpsStatus: workerOnline && productionWorkerStatus.count > 0 ? "online" : workerOnline ? "review" : "offline",
    workerCount: productionWorkerStatus.count,
  };
}

export async function GET(request: Request) {
  const proxied = await proxyToProductionWorker(request, new URL(request.url).pathname);
  if (proxied) {
    return proxied;
  }
  if (process.env.VERCEL && !PRODUCTION_WORKER_BASE_URL) {
    return NextResponse.json(
      { error: "PRODUCTION_WORKER_BASE_URL is required so VPS metrics and queues are not read from the Vercel runtime." },
      { status: 503 },
    );
  }
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }
  const force = new URL(request.url).searchParams.get("force") === "1";
  if (!force && overviewCache && overviewCache.expiresAt > Date.now()) {
    return NextResponse.json(overviewCache.payload);
  }

  const checkedAt = new Date().toISOString();
  const emptySchedulerState: VpsSchedulerState = { version: 1, updatedAt: checkedAt, tasks: [], events: [] };
  const emptyResourceSnapshot: VpsResourceSnapshot = {
    checkedAt,
    load1: 0,
    load5: 0,
    load15: 0,
    cpuCount: os.cpus().length,
    memAvailableGb: os.freemem() / 1024 ** 3,
    memTotalGb: os.totalmem() / 1024 ** 3,
    diskAvailableGb: 0,
    diskTotalGb: 0,
    diskUsedPercent: 0,
    activeRenderPids: [],
    activeRemotionPids: [],
    activeExclusiveBatchPids: [],
  };
  const emptyExclusiveLane: WorkloadLane = {
    id: "exclusive",
    label: "Exclusive client batches",
    href: "/create?mode=exclusive",
    status: "review",
    progress: 0,
    total: 0,
    completed: 0,
    waiting: 0,
    running: 0,
    failed: 0,
    detail: "Exclusive batch status unavailable.",
    updatedAt: checkedAt,
  };
  const results = await Promise.all([
    degradedValue("remixWorker", loadWorkerState, { online: false, detail: "Video worker status unavailable.", jobs: [] as WorkerJob[] }),
    degradedValue("productionJobs", loadProductionJobs, [] as ProductionJobLike[]),
    degradedValue("productionWorkers", loadProductionWorkerStatus, { count: 0, workers: [] } as ProductionWorkerStatus),
    degradedValue("projects", readProjects, [] as Awaited<ReturnType<typeof readProjects>>),
    degradedValue("storage", buildStorageBuckets, [] as Awaited<ReturnType<typeof buildStorageBuckets>>),
    degradedValue("scheduler", readVpsSchedulerState, emptySchedulerState),
    degradedValue("vpsResources", collectVpsResourceSnapshot, emptyResourceSnapshot),
    degradedValue("providers", () => collectProviderHealth(force), [] as Awaited<ReturnType<typeof collectProviderHealth>>),
  ] as const);
  const [
    workerResult,
    productionJobsResult,
    productionWorkerResult,
    projectsResult,
    storageResult,
    schedulerResult,
    resourceResult,
    providerResult,
  ] = results;
  const workerState = workerResult.value;
  const productionJobs = productionJobsResult.value;
  const productionWorkerStatus = productionWorkerResult.value;
  const projects = projectsResult.value;
  const storageBuckets = storageResult.value;
  const schedulerState = schedulerResult.value;
  const resourceSnapshot = resourceResult.value;
  const providerRows = providerResult.value;
  const degradedSources = results
    .filter((result) => result.error)
    .map((result) => ({ source: result.source, detail: result.error as string }));
  const jobs = workerState.jobs;
  // Sequenced after the worker feed resolves: the exclusive lane now also
  // counts per-video queue jobs, so it needs the bootstrap jobs list.
  const exclusiveResult = await degradedValue(
    "exclusiveLane",
    () => buildExclusiveLane(jobs),
    emptyExclusiveLane,
  );
  const exclusiveLane = exclusiveResult.value;
  if (exclusiveResult.error) {
    degradedSources.push({ source: exclusiveResult.source, detail: exclusiveResult.error });
  }
  const today = todayKey();
  const todayJobs = jobs.filter((job) => localDateKey(job.createdAt || job.updatedAt) === today);
  const videoFolderResult = await degradedValue(
    "videoFolders",
    () => buildVideoFolderStorage(jobs),
    [] as Awaited<ReturnType<typeof buildVideoFolderStorage>>,
  );
  const videoFolders = videoFolderResult.value;
  if (videoFolderResult.error) {
    degradedSources.push({ source: videoFolderResult.source, detail: videoFolderResult.error });
  }
  const brandActivity = buildBrandActivity(jobs, productionJobs);
  const providerProblemCount = providerRows.filter((provider) =>
    provider.required && ["missing", "degraded", "exhausted"].includes(provider.status)
  ).length;

  const queueSummary = {
    total: jobs.length,
    queued: jobs.filter((job) => job.status === "QUEUED").length,
    processing: jobs.filter((job) => job.status === "PROCESSING").length,
    completed: jobs.filter((job) => job.status === "COMPLETED").length,
    paused: jobs.filter((job) => job.status === "PAUSED").length,
    failed: jobs.filter((job) => job.status === "FAILED").length,
    active: jobs.filter((job) => isActiveStatus(job.status)).length,
  };
  const activeProductionJobs = productionJobs.filter((job) => job.status === "running");
  const workloadLanes = [
    buildRemixLane(jobs),
    exclusiveLane,
    buildProductionLane(productionJobs, productionWorkerStatus, schedulerState.tasks),
  ];
  const totalScannedBytes =
    storageBuckets.reduce((total, bucket) => total + bucket.bytes, 0) +
    videoFolders.reduce((total, folder) => total + folder.bytes, 0);
  const payload = {
    generatedAt: new Date().toISOString(),
    generatedRoot: displayGeneratedDir(),
    health: {
      degradedSources,
      webApp: { status: "online", detail: "Next.js app is serving requests." },
      videoWorker: {
        status: workerState.online ? "online" : "offline",
        detail: workerState.detail,
      },
      providerKeys: {
        configured: providerRows.filter((provider) => provider.configured).length,
        total: providerRows.length,
        providers: providerRows,
        healthy: providerRows.filter((provider) => provider.status === "healthy" || provider.status === "configured").length,
        requiredProblems: providerProblemCount,
      },
      productionWorkers: {
        count: productionWorkerStatus.count,
        workers: productionWorkerStatus.workers,
      },
      system: readSystemMetrics(resourceSnapshot),
    },
    today: {
      projects: projects.filter((project) => localDateKey(project.createdAt) === today).length,
      readyToReview: todayJobs.filter((job) => job.status === "COMPLETED").length,
      failedJobs: todayJobs.filter((job) => job.status === "FAILED").length,
      readyToPost: productionJobs.reduce((total, job) => total + Number(job.readyToPostCount ?? 0), 0),
    },
    queueSummary,
    workload: {
      overall: buildOverallWorkload(workloadLanes, productionWorkerStatus, workerState.online),
      lanes: workloadLanes,
    },
    scheduler: {
      updatedAt: schedulerState.updatedAt,
      queued: schedulerState.tasks.filter((task) => task.status === "queued").length,
      running: schedulerState.tasks.filter((task) => task.status === "running").length,
      paused: schedulerState.tasks.filter((task) => task.status === "paused").length,
      tasks: schedulerState.tasks
        .filter((task) => ["queued", "running", "paused", "failed"].includes(task.status))
        .sort((left, right) => right.priority - left.priority || left.createdAt.localeCompare(right.createdAt))
        .slice(0, 30)
        .map((task) => ({
          id: task.id,
          label: task.label,
          kind: task.kind,
          status: task.status,
          priority: task.priority,
          resourceUnits: task.resourceUnits,
          createdAt: task.createdAt,
          startedAt: task.startedAt,
          updatedAt: task.updatedAt,
          lastError: task.lastError,
        })),
      resources: {
        checkedAt: resourceSnapshot.checkedAt,
        availableRamGb: resourceSnapshot.memAvailableGb,
        totalRamGb: resourceSnapshot.memTotalGb,
        availableDiskGb: resourceSnapshot.diskAvailableGb,
        diskUsedPercent: resourceSnapshot.diskUsedPercent,
        activeRenderProcesses: resourceSnapshot.activeRenderPids.length,
      },
    },
    brandActivity,
    activeProductionJobs,
    storage: {
      totalScannedBytes,
      buckets: storageBuckets,
      videoFolders,
      truncated: storageBuckets.some((bucket) => bucket.truncated) || videoFolders.some((folder) => folder.truncated),
    },
    recommendations: buildRecommendations({
      workerOnline: workerState.online,
      activeJobs: queueSummary.active,
      failedJobs: queueSummary.failed,
      storageBuckets,
      videoFolders,
      missingProviders: providerProblemCount,
    }),
  };

  overviewCache = {
    expiresAt: Date.now() + CACHE_TTL_MS,
    payload,
  };

  return NextResponse.json(payload);
}
