import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type { CompanyId } from "@/config/brand";
import type { AutoProduceMode } from "@/lib/autoProduceClient";

export type ProductionStage = "source" | "script" | "prepare" | "render" | "repair" | "upload";
export type ProductionTaskStatus =
  | "queued"
  | "running"
  | "done"
  | "failed"
  | "skipped"
  | "retrying"
  | "cancelled";
export type ProductionJobStatus = "running" | "completed" | "failed" | "stopped";

export type ProductionQueueDepths = Record<ProductionStage, number>;

export type ProductionFailureSummary = {
  stage: string;
  count: number;
  sample: string;
};

export type ProductionJobEvent = {
  timestamp: string;
  stage:
    | ProductionStage
    | "batch"
    | "job"
    | "skip"
    | "error"
    | "rendered"
    | "uploaded"
    | "upload_failed"
    | "retrying";
  message: string;
  batch?: number;
  candidateId?: string;
  title?: string | null;
  progress?: number;
};

export type ProductionJob = {
  id: string;
  kind: "daily100";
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
  queueDepths: ProductionQueueDepths;
  failureSummary: ProductionFailureSummary[];
  lastMessage?: string;
  stopRequested?: boolean;
  renderPaused?: boolean;
  batches: Array<{
    batch: number;
    startedAt: string;
    finishedAt?: string;
    targetRenders: number;
    renderedCount: number;
    readyToPostCount: number;
    viralCandidateCount: number;
    skippedCount: number;
    errorCount: number;
    remainingRenders?: number;
  }>;
  recentEvents: ProductionJobEvent[];
  errors: Array<{
    timestamp: string;
    batch?: number;
    message: string;
  }>;
};

export type ProductionTask<TPayload = unknown> = {
  id: string;
  jobId: string;
  stage: ProductionStage;
  status: ProductionTaskStatus;
  payload: TPayload;
  result?: unknown;
  attempts: number;
  maxAttempts: number;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  uniqueKey?: string;
};

type SqliteStatement = {
  all: (...params: unknown[]) => Record<string, unknown>[];
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  run: (...params: unknown[]) => unknown;
};

type SqliteDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
};

function loadDatabaseSync(): new (filename: string) => SqliteDatabase {
  const sqliteModule = (process as unknown as {
    getBuiltinModule?: (id: string) => unknown;
  }).getBuiltinModule?.("node:sqlite");
  const DatabaseSync =
    (sqliteModule as { DatabaseSync?: new (filename: string) => SqliteDatabase } | undefined)
      ?.DatabaseSync ??
    (
      createRequire(import.meta.url)("node:sqlite") as {
        DatabaseSync?: new (filename: string) => SqliteDatabase;
      }
    ).DatabaseSync;
  if (!DatabaseSync) {
    throw new Error(
      "node:sqlite is unavailable. Daily100 workers require Node.js 22.5+ with the built-in sqlite module.",
    );
  }
  return DatabaseSync;
}

const DatabaseSync = loadDatabaseSync();

const DEFAULT_GENERATED_DIR = path.join(
  process.env.HOME ?? process.cwd(),
  "Movies",
  "InterviewPeterTool",
);
const GENERATED_DIR = process.env.GENERATED_DIR?.trim() || DEFAULT_GENERATED_DIR;
const GENERATED_HISTORY_DIR = path.join(GENERATED_DIR, "history");
export const PRODUCTION_SQLITE_PATH = path.join(GENERATED_HISTORY_DIR, "production.sqlite");

const TASK_ACTIVE_STATUSES: ProductionTaskStatus[] = ["queued", "running", "retrying"];
const MAX_RECENT_EVENTS = 160;

let dbSingleton: SqliteDatabase | null = null;

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function boolToInt(value: boolean): number {
  return value ? 1 : 0;
}

function intToBool(value: unknown): boolean {
  return value === 1 || value === true;
}

function jsonParse<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value.trim() === "") {
    return fallback;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function openDb(): SqliteDatabase {
  if (dbSingleton) {
    return dbSingleton;
  }
  mkdirSync(GENERATED_HISTORY_DIR, { recursive: true });
  const db = new DatabaseSync(PRODUCTION_SQLITE_PATH);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS production_jobs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      company_id TEXT NOT NULL,
      production_mode TEXT NOT NULL,
      render_quality TEXT NOT NULL,
      target_videos INTEGER NOT NULL,
      batch_size INTEGER NOT NULL,
      max_batches INTEGER NOT NULL,
      scan_first INTEGER NOT NULL,
      stop_requested INTEGER NOT NULL DEFAULT 0,
      render_paused INTEGER NOT NULL DEFAULT 0,
      produced_count INTEGER NOT NULL DEFAULT 0,
      ready_to_post_count INTEGER NOT NULL DEFAULT 0,
      viral_candidate_count INTEGER NOT NULL DEFAULT 0,
      failed_batch_count INTEGER NOT NULL DEFAULT 0,
      current_batch INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      last_message TEXT,
      bottleneck_stage TEXT,
      average_render_minutes REAL,
      eta_minutes REAL
    );

    CREATE TABLE IF NOT EXISTS production_tasks (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES production_jobs(id) ON DELETE CASCADE,
      stage TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      result_json TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      lease_owner TEXT,
      lease_expires_at TEXT,
      error TEXT,
      sort_key INTEGER NOT NULL DEFAULT 0,
      run_after TEXT NOT NULL,
      unique_key TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_production_tasks_unique
      ON production_tasks(job_id, unique_key)
      WHERE unique_key IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_production_tasks_claim
      ON production_tasks(stage, status, run_after, sort_key, created_at);

    CREATE INDEX IF NOT EXISTS idx_production_tasks_job_stage
      ON production_tasks(job_id, stage, status);

    CREATE TABLE IF NOT EXISTS production_events (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES production_jobs(id) ON DELETE CASCADE,
      timestamp TEXT NOT NULL,
      stage TEXT NOT NULL,
      message TEXT NOT NULL,
      batch INTEGER,
      candidate_id TEXT,
      title TEXT,
      progress REAL
    );

    CREATE INDEX IF NOT EXISTS idx_production_events_job_time
      ON production_events(job_id, timestamp);
  `);
  try {
    db.exec("ALTER TABLE production_jobs ADD COLUMN render_paused INTEGER NOT NULL DEFAULT 0;");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.toLowerCase().includes("duplicate column")) {
      throw error;
    }
  }
  dbSingleton = db;
  return db;
}

function rowToTask<TPayload>(row: Record<string, unknown>): ProductionTask<TPayload> {
  return {
    id: String(row.id),
    jobId: String(row.job_id),
    stage: String(row.stage) as ProductionStage,
    status: String(row.status) as ProductionTaskStatus,
    payload: jsonParse<TPayload>(row.payload_json, {} as TPayload),
    result: jsonParse<unknown | undefined>(row.result_json, undefined),
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    leaseOwner: typeof row.lease_owner === "string" ? row.lease_owner : undefined,
    leaseExpiresAt: typeof row.lease_expires_at === "string" ? row.lease_expires_at : undefined,
    error: typeof row.error === "string" ? row.error : undefined,
    uniqueKey: typeof row.unique_key === "string" ? row.unique_key : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    startedAt: typeof row.started_at === "string" ? row.started_at : undefined,
    finishedAt: typeof row.finished_at === "string" ? row.finished_at : undefined,
  };
}

function appendEventSync(db: SqliteDatabase, event: Omit<ProductionJobEvent, "timestamp"> & { jobId: string }) {
  const timestamp = nowIso();
  db.prepare(`
    INSERT INTO production_events (id, job_id, timestamp, stage, message, batch, candidate_id, title, progress)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    makeId("event"),
    event.jobId,
    timestamp,
    event.stage,
    event.message,
    event.batch ?? null,
    event.candidateId ?? null,
    event.title ?? null,
    event.progress ?? null,
  );
  db.prepare(`
    UPDATE production_jobs
    SET updated_at = ?, last_message = ?, bottleneck_stage = ?
    WHERE id = ?
  `).run(timestamp, event.message, event.stage, event.jobId);
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.floor(value ?? fallback)));
}

export function createDaily100Job(options: {
  companyId: CompanyId;
  productionMode: AutoProduceMode;
  renderQuality?: "draft" | "final";
  targetVideos?: number;
  batchSize?: number;
  maxBatches?: number;
  scanFirst?: boolean;
  renderPaused?: boolean;
}): ProductionJob {
  const db = openDb();
  const existing = db.prepare(`
    SELECT id FROM production_jobs
    WHERE kind = 'daily100' AND status = 'running'
    ORDER BY started_at DESC
    LIMIT 1
  `).get();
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

  if (existing?.id) {
    recoverStalledRunningJobs();
    const existingId = String(existing.id);
    const timestamp = nowIso();
    db.prepare(`
      UPDATE production_jobs
      SET production_mode = ?,
          render_quality = ?,
          render_paused = ?,
          updated_at = ?,
          last_message = ?
      WHERE id = ?
    `).run(
      productionMode,
      renderQuality,
      boolToInt(options.renderPaused === true),
      timestamp,
      `Daily100 settings updated to compact 55-70s ${modeLabel} mode.`,
      existingId,
    );
    appendEventSync(db, {
      jobId: existingId,
      stage: "job",
      message: `Daily100 settings updated to compact 55-70s ${modeLabel} mode.`,
    });
    return getProductionJob(existingId)!;
  }

  const timestamp = nowIso();
  const targetVideos = clampInt(options.targetVideos, 210, 1, 210);
  const batchSize = clampInt(options.batchSize, 5, 1, 5);
  const maxBatches = clampInt(
    options.maxBatches,
    Math.ceil(targetVideos / Math.max(1, batchSize)) + 8,
    1,
    80,
  );
  const jobId = makeId("daily");
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.prepare(`
      INSERT INTO production_jobs (
        id, kind, status, company_id, production_mode, render_quality,
        target_videos, batch_size, max_batches, scan_first, stop_requested, render_paused,
        started_at, updated_at, last_message, bottleneck_stage
      )
      VALUES (?, 'daily100', 'running', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'source')
    `).run(
      jobId,
      options.companyId,
      productionMode,
      renderQuality,
      targetVideos,
      batchSize,
      maxBatches,
      boolToInt(options.scanFirst !== false),
      boolToInt(options.renderPaused === true),
      timestamp,
      timestamp,
      `Daily100 compact ${modeLabel} job queued for 55-70s videos. Start \`pnpm production:worker\` if workers are not already running.`,
    );
    enqueueTaskSync(db, {
      jobId,
      stage: "source",
      payload: { round: 1, resetQueue: options.scanFirst !== false },
      uniqueKey: `${jobId}:source:1`,
      maxAttempts: 5,
    });
    appendEventSync(db, {
      jobId,
      stage: "job",
      message: `Daily100 queued. Target ${targetVideos} compact 55-70s ${modeLabel} videos.`,
    });
    db.exec("COMMIT;");
  } catch (error) {
    db.exec("ROLLBACK;");
    throw error;
  }
  return getProductionJob(jobId)!;
}

function enqueueTaskSync(db: SqliteDatabase, options: {
  jobId: string;
  stage: ProductionStage;
  payload: unknown;
  uniqueKey?: string;
  maxAttempts?: number;
  sortKey?: number;
  runAfter?: string;
}): boolean {
  const timestamp = nowIso();
  const before = db.prepare("SELECT changes() AS changes").get();
  void before;
  db.prepare(`
    INSERT OR IGNORE INTO production_tasks (
      id, job_id, stage, status, payload_json, attempts, max_attempts,
      sort_key, run_after, unique_key, created_at, updated_at
    )
    VALUES (?, ?, ?, 'queued', ?, 0, ?, ?, ?, ?, ?, ?)
  `).run(
    makeId(options.stage),
    options.jobId,
    options.stage,
    JSON.stringify(options.payload),
    options.maxAttempts ?? 3,
    options.sortKey ?? Date.now(),
    options.runAfter ?? timestamp,
    options.uniqueKey ?? null,
    timestamp,
    timestamp,
  );
  const after = db.prepare("SELECT changes() AS changes").get();
  return Number(after?.changes ?? 0) > 0;
}

export function enqueueTask(options: Parameters<typeof enqueueTaskSync>[1]): boolean {
  return enqueueTaskSync(openDb(), options);
}

export function appendProductionEvent(
  jobId: string,
  event: Omit<ProductionJobEvent, "timestamp">,
): void {
  appendEventSync(openDb(), { ...event, jobId });
}

export function getLatestProductionJob(): ProductionJob | null {
  const db = openDb();
  const row = db.prepare(`
    SELECT id FROM production_jobs
    ORDER BY started_at DESC
    LIMIT 1
  `).get();
  return row?.id ? getProductionJob(String(row.id)) : null;
}

export function getProductionJob(jobId: string): ProductionJob | null {
  const db = openDb();
  const row = db.prepare("SELECT * FROM production_jobs WHERE id = ?").get(jobId);
  if (!row) {
    return null;
  }
  return summarizeJobRow(db, row);
}

function summarizeJobRow(db: SqliteDatabase, row: Record<string, unknown>): ProductionJob {
  const jobId = String(row.id);
  const status = String(row.status) as ProductionJobStatus;
  const queueDepths = status === "running"
    ? getQueueDepthsForJob(db, jobId)
    : {
        source: 0,
        script: 0,
        prepare: 0,
        render: 0,
        repair: 0,
        upload: 0,
      };
  const events = db.prepare(`
    SELECT timestamp, stage, message, batch, candidate_id, title, progress
    FROM production_events
    WHERE job_id = ?
    ORDER BY timestamp DESC
    LIMIT ?
  `).all(jobId, MAX_RECENT_EVENTS).reverse().map((event): ProductionJobEvent => ({
    timestamp: String(event.timestamp),
    stage: String(event.stage) as ProductionJobEvent["stage"],
    message: String(event.message),
    batch: typeof event.batch === "number" ? event.batch : undefined,
    candidateId: typeof event.candidate_id === "string" ? event.candidate_id : undefined,
    title: typeof event.title === "string" ? event.title : undefined,
    progress: typeof event.progress === "number" ? event.progress : undefined,
  }));
  const failureSummary = getFailureSummaryForJob(db, jobId);
  const errors = db.prepare(`
    SELECT updated_at, stage, error
    FROM production_tasks
    WHERE job_id = ? AND status = 'failed'
    ORDER BY updated_at DESC
    LIMIT 20
  `).all(jobId).map((error) => ({
    timestamp: String(error.updated_at),
    message: `${String(error.stage)}: ${String(error.error ?? "failed")}`,
  }));
  const producedCount = Number(row.produced_count ?? 0);
  const targetVideos = Number(row.target_videos ?? 100);
  const elapsedMinutes = Math.max(
    0,
    (Date.now() - new Date(String(row.started_at)).getTime()) / 60000,
  );
  const averageRenderMinutes =
    producedCount > 0
      ? Math.round((elapsedMinutes / producedCount) * 10) / 10
      : null;
  const etaMinutes =
    averageRenderMinutes !== null
      ? Math.round(Math.max(0, targetVideos - producedCount) * averageRenderMinutes)
      : null;
  return {
    id: jobId,
    kind: "daily100",
    status,
    companyId: String(row.company_id) as CompanyId,
    productionMode: String(row.production_mode) as AutoProduceMode,
    renderQuality: String(row.render_quality) === "final" ? "final" : "draft",
    targetVideos,
    batchSize: Number(row.batch_size ?? 5),
    maxBatches: Number(row.max_batches ?? 0),
    scanFirst: intToBool(row.scan_first),
    startedAt: String(row.started_at),
    updatedAt: String(row.updated_at),
    finishedAt: typeof row.finished_at === "string" ? row.finished_at : undefined,
    producedCount,
    readyToPostCount: Number(row.ready_to_post_count ?? 0),
    viralCandidateCount: Number(row.viral_candidate_count ?? 0),
    failedBatchCount: Number(row.failed_batch_count ?? 0),
    currentBatch: Number(row.current_batch ?? 0),
    etaMinutes,
    averageRenderMinutes,
    bottleneckStage: typeof row.bottleneck_stage === "string" ? row.bottleneck_stage : "unknown",
    preparedQueueCount: queueDepths.render + queueDepths.repair + queueDepths.upload,
    renderQueueCount: queueDepths.render,
    queueDepths,
    failureSummary,
    lastMessage: typeof row.last_message === "string" ? row.last_message : undefined,
    stopRequested: intToBool(row.stop_requested),
    renderPaused: intToBool(row.render_paused),
    batches: [],
    recentEvents: events,
    errors,
  };
}

function getQueueDepthsForJob(db: SqliteDatabase, jobId: string): ProductionQueueDepths {
  const depths: ProductionQueueDepths = {
    source: 0,
    script: 0,
    prepare: 0,
    render: 0,
    repair: 0,
    upload: 0,
  };
  const placeholders = TASK_ACTIVE_STATUSES.map(() => "?").join(",");
  const rows = db.prepare(`
    SELECT stage, COUNT(*) AS count
    FROM production_tasks
    WHERE job_id = ? AND status IN (${placeholders})
    GROUP BY stage
  `).all(jobId, ...TASK_ACTIVE_STATUSES);
  for (const row of rows) {
    const stage = String(row.stage) as ProductionStage;
    if (stage in depths) {
      depths[stage] = Number(row.count ?? 0);
    }
  }
  return depths;
}

function getFailureSummaryForJob(db: SqliteDatabase, jobId: string): ProductionFailureSummary[] {
  const rows = db.prepare(`
    SELECT stage, status, COUNT(*) AS count, MIN(error) AS sample
    FROM production_tasks
    WHERE job_id = ? AND status IN ('failed', 'skipped')
    GROUP BY stage, status
    ORDER BY count DESC
    LIMIT 5
  `).all(jobId);
  return rows.map((row) => ({
    stage: `${String(row.stage)}.${String(row.status)}`,
    count: Number(row.count ?? 0),
    sample: String(row.sample ?? "No details"),
  }));
}

export function requestStopProductionJob(jobId?: string): ProductionJob | null {
  const target = jobId ? getProductionJob(jobId) : getLatestProductionJob();
  if (!target) {
    return null;
  }
  const timestamp = nowIso();
  const db = openDb();
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.prepare(`
      UPDATE production_jobs
      SET status = 'stopped', stop_requested = 1, updated_at = ?, finished_at = COALESCE(finished_at, ?)
      WHERE id = ?
    `).run(timestamp, timestamp, target.id);
    db.prepare(`
      UPDATE production_tasks
      SET status = 'cancelled',
          lease_owner = NULL,
          lease_expires_at = NULL,
          updated_at = ?,
          finished_at = ?,
          error = 'Job stopped by user'
      WHERE job_id = ?
        AND (
          status IN ('queued', 'retrying')
          OR (status = 'running' AND stage != 'render')
        )
    `).run(timestamp, timestamp, target.id);
    appendEventSync(db, {
      jobId: target.id,
      stage: "job",
      message: "Stop requested. Queued and non-render running work was cancelled; running render may finish naturally.",
    });
    db.exec("COMMIT;");
  } catch (error) {
    db.exec("ROLLBACK;");
    throw error;
  }
  return getProductionJob(target.id);
}

export function setProductionRenderPaused(jobId: string | undefined, paused: boolean): ProductionJob | null {
  const target = jobId ? getProductionJob(jobId) : getLatestProductionJob();
  if (!target || target.status !== "running") {
    return target;
  }
  const timestamp = nowIso();
  const db = openDb();
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.prepare(`
      UPDATE production_jobs
      SET render_paused = ?,
          updated_at = ?,
          last_message = ?,
          bottleneck_stage = ?
      WHERE id = ?
    `).run(
      boolToInt(paused),
      timestamp,
      paused
        ? "Daily100 render worker paused. Source, script, prepare, and upload workers can keep running."
        : "Daily100 render worker resumed.",
      paused ? "render-paused" : "render",
      target.id,
    );
    appendEventSync(db, {
      jobId: target.id,
      stage: "job",
      message: paused
        ? "Render worker paused for manual render priority."
        : "Render worker resumed.",
    });
    db.prepare(`
      UPDATE production_jobs
      SET bottleneck_stage = ?
      WHERE id = ?
    `).run(paused ? "render-paused" : "render", target.id);
    db.exec("COMMIT;");
  } catch (error) {
    db.exec("ROLLBACK;");
    throw error;
  }
  return getProductionJob(target.id);
}

export function claimTask<TPayload>(
  stage: ProductionStage,
  workerId: string,
  leaseMs = 10 * 60 * 1000,
): ProductionTask<TPayload> | null {
  const db = openDb();
  const timestamp = nowIso();
  const leaseExpiresAt = new Date(Date.now() + leaseMs).toISOString();
  db.exec("BEGIN IMMEDIATE;");
  try {
    const row = db.prepare(`
      SELECT task.*
      FROM production_tasks task
      JOIN production_jobs job ON job.id = task.job_id
      WHERE task.stage = ?
        AND job.status = 'running'
        AND ((? != 'render' AND ? != 'repair') OR COALESCE(job.render_paused, 0) = 0)
        AND (
          (task.status IN ('queued', 'retrying') AND task.run_after <= ?)
          OR (task.status = 'running' AND task.lease_expires_at IS NOT NULL AND task.lease_expires_at < ?)
        )
      ORDER BY task.sort_key ASC, task.created_at ASC
      LIMIT 1
    `).get(stage, stage, stage, timestamp, timestamp);
    if (!row) {
      db.exec("COMMIT;");
      return null;
    }
    db.prepare(`
      UPDATE production_tasks
      SET status = 'running',
          attempts = attempts + 1,
          lease_owner = ?,
          lease_expires_at = ?,
          started_at = COALESCE(started_at, ?),
          updated_at = ?,
          error = NULL
      WHERE id = ?
    `).run(workerId, leaseExpiresAt, timestamp, timestamp, row.id);
    db.exec("COMMIT;");
    return rowToTask<TPayload>({
      ...row,
      status: "running",
      attempts: Number(row.attempts ?? 0) + 1,
      lease_owner: workerId,
      lease_expires_at: leaseExpiresAt,
      started_at: row.started_at ?? timestamp,
      updated_at: timestamp,
    });
  } catch (error) {
    db.exec("ROLLBACK;");
    throw error;
  }
}

export function completeTask(taskId: string, result?: unknown): void {
  const timestamp = nowIso();
  openDb().prepare(`
    UPDATE production_tasks
    SET status = 'done',
        result_json = ?,
        lease_owner = NULL,
        lease_expires_at = NULL,
        updated_at = ?,
        finished_at = ?
    WHERE id = ?
  `).run(result === undefined ? null : JSON.stringify(result), timestamp, timestamp, taskId);
}

export function skipTask(taskId: string, reason: string): void {
  const timestamp = nowIso();
  openDb().prepare(`
    UPDATE production_tasks
    SET status = 'skipped',
        error = ?,
        lease_owner = NULL,
        lease_expires_at = NULL,
        updated_at = ?,
        finished_at = ?
    WHERE id = ?
  `).run(reason, timestamp, timestamp, taskId);
}

export function failTask(task: ProductionTask, error: string, options?: {
  retry?: boolean;
  retryDelayMs?: number;
}): void {
  const timestamp = nowIso();
  const shouldRetry = options?.retry !== false && task.attempts < task.maxAttempts;
  if (shouldRetry) {
    const runAfter = new Date(Date.now() + (options?.retryDelayMs ?? 30_000)).toISOString();
    openDb().prepare(`
      UPDATE production_tasks
      SET status = 'retrying',
          error = ?,
          lease_owner = NULL,
          lease_expires_at = NULL,
          run_after = ?,
          updated_at = ?
      WHERE id = ?
    `).run(error, runAfter, timestamp, task.id);
    return;
  }
  openDb().prepare(`
    UPDATE production_tasks
    SET status = 'failed',
        error = ?,
        lease_owner = NULL,
        lease_expires_at = NULL,
        updated_at = ?,
        finished_at = ?
    WHERE id = ?
  `).run(error, timestamp, timestamp, task.id);
}

export function heartbeatTask(taskId: string, workerId: string, leaseMs = 10 * 60 * 1000): void {
  openDb().prepare(`
    UPDATE production_tasks
    SET lease_expires_at = ?, updated_at = ?
    WHERE id = ? AND lease_owner = ? AND status = 'running'
  `).run(new Date(Date.now() + leaseMs).toISOString(), nowIso(), taskId, workerId);
}

export function markVideoProduced(jobId: string, options: {
  readyToPost: boolean;
  viralCandidate: boolean;
  variantId: string;
}): ProductionJob | null {
  const db = openDb();
  const timestamp = nowIso();
  db.exec("BEGIN IMMEDIATE;");
  try {
    const row = db.prepare("SELECT * FROM production_jobs WHERE id = ?").get(jobId);
    if (!row) {
      db.exec("COMMIT;");
      return null;
    }
    const produced = Number(row.produced_count ?? 0) + 1;
    const target = Number(row.target_videos ?? 100);
    const completed = produced >= target;
    db.prepare(`
      UPDATE production_jobs
      SET produced_count = produced_count + 1,
          ready_to_post_count = ready_to_post_count + ?,
          viral_candidate_count = viral_candidate_count + ?,
          status = ?,
          finished_at = CASE WHEN ? THEN ? ELSE finished_at END,
          updated_at = ?,
          last_message = ?
      WHERE id = ?
    `).run(
      boolToInt(options.readyToPost),
      boolToInt(options.viralCandidate),
      completed ? "completed" : row.status,
      boolToInt(completed),
      timestamp,
      timestamp,
      `Rendered ${produced}/${target}: ${options.variantId}`,
      jobId,
    );
    appendEventSync(db, {
      jobId,
      stage: "rendered",
      message: `Rendered ${produced}/${target}: ${options.variantId}`,
    });
    if (completed) {
      db.prepare(`
        UPDATE production_tasks
        SET status = 'cancelled', updated_at = ?, finished_at = ?, error = 'Target reached'
        WHERE job_id = ? AND status IN ('queued', 'retrying')
      `).run(timestamp, timestamp, jobId);
    }
    db.exec("COMMIT;");
  } catch (error) {
    db.exec("ROLLBACK;");
    throw error;
  }
  return getProductionJob(jobId);
}

export function getTaskCounts(jobId: string): Record<ProductionStage, number> {
  return getQueueDepthsForJob(openDb(), jobId);
}

export function activeBacklogCount(jobId: string): number {
  const db = openDb();
  const placeholders = TASK_ACTIVE_STATUSES.map(() => "?").join(",");
  const row = db.prepare(`
    SELECT COUNT(*) AS count
    FROM production_tasks
    WHERE job_id = ? AND stage IN ('script', 'prepare', 'render', 'repair', 'upload') AND status IN (${placeholders})
  `).get(jobId, ...TASK_ACTIVE_STATUSES);
  return Number(row?.count ?? 0);
}

function recoverTransientFailuresForJob(db: SqliteDatabase, jobId: string): number {
  const timestamp = nowIso();
  const recoverableRows = db.prepare(`
    SELECT id
    FROM production_tasks
    WHERE job_id = ?
      AND status = 'failed'
      AND stage IN ('source', 'script', 'prepare', 'render')
      AND (
        LOWER(COALESCE(error, '')) LIKE '%fetch failed%'
        OR LOWER(COALESCE(error, '')) LIKE '%econnreset%'
        OR LOWER(COALESCE(error, '')) LIKE '%econnrefused%'
        OR LOWER(COALESCE(error, '')) LIKE '%socket%'
        OR LOWER(COALESCE(error, '')) LIKE '%network%'
        OR LOWER(COALESCE(error, '')) LIKE '%insufficient_quota%'
        OR LOWER(COALESCE(error, '')) LIKE '%openai responses api failed (429)%'
        OR LOWER(COALESCE(error, '')) LIKE '%terminated%'
        OR LOWER(COALESCE(error, '')) LIKE '%aborted%'
        OR LOWER(COALESCE(error, '')) LIKE '%sse stream ended%'
      )
  `).all(jobId);

  db.prepare(`
    UPDATE production_tasks
    SET status = 'queued',
        attempts = 0,
        max_attempts = CASE
          WHEN stage = 'source' THEN MAX(max_attempts, 50)
          WHEN stage = 'script' THEN MAX(max_attempts, 6)
          WHEN stage = 'render' THEN MAX(max_attempts, 12)
          ELSE MAX(max_attempts, 8)
        END,
        lease_owner = NULL,
        lease_expires_at = NULL,
        run_after = ?,
        updated_at = ?,
        finished_at = NULL,
        error = NULL
    WHERE job_id = ?
      AND status = 'failed'
      AND stage IN ('source', 'script', 'prepare', 'render')
      AND (
        LOWER(COALESCE(error, '')) LIKE '%fetch failed%'
        OR LOWER(COALESCE(error, '')) LIKE '%econnreset%'
        OR LOWER(COALESCE(error, '')) LIKE '%econnrefused%'
        OR LOWER(COALESCE(error, '')) LIKE '%socket%'
        OR LOWER(COALESCE(error, '')) LIKE '%network%'
        OR LOWER(COALESCE(error, '')) LIKE '%insufficient_quota%'
        OR LOWER(COALESCE(error, '')) LIKE '%openai responses api failed (429)%'
        OR LOWER(COALESCE(error, '')) LIKE '%terminated%'
        OR LOWER(COALESCE(error, '')) LIKE '%aborted%'
        OR LOWER(COALESCE(error, '')) LIKE '%sse stream ended%'
      )
  `).run(timestamp, timestamp, jobId);

  const activeSource = db.prepare(`
    SELECT COUNT(*) AS count
    FROM production_tasks
    WHERE job_id = ? AND stage = 'source' AND status IN ('queued', 'running', 'retrying')
  `).get(jobId);
  const job = db.prepare("SELECT produced_count, target_videos FROM production_jobs WHERE id = ?").get(jobId);
  const needsMoreVideos = Number(job?.produced_count ?? 0) < Number(job?.target_videos ?? 0);
  if (needsMoreVideos && Number(activeSource?.count ?? 0) === 0) {
    enqueueTaskSync(db, {
      jobId,
      stage: "source",
      payload: { round: Date.now(), resetQueue: false, recovered: true },
      uniqueKey: `${jobId}:source:recovery:${Date.now()}`,
      maxAttempts: 50,
    });
  }

  return recoverableRows.length;
}

export function recoverStalledRunningJobs(): number {
  const db = openDb();
  const jobs = db.prepare(`
    SELECT id
    FROM production_jobs
    WHERE status = 'running' AND stop_requested = 0
  `).all();
  let recovered = 0;
  db.exec("BEGIN IMMEDIATE;");
  try {
    for (const row of jobs) {
      const jobId = String(row.id);
      recovered += recoverTransientFailuresForJob(db, jobId);
      const active = db.prepare(`
        SELECT COUNT(*) AS count
        FROM production_tasks
        WHERE job_id = ? AND status IN ('queued', 'running', 'retrying')
      `).get(jobId);
      const job = db.prepare("SELECT produced_count, target_videos FROM production_jobs WHERE id = ?").get(jobId);
      if (
        Number(active?.count ?? 0) === 0 &&
        Number(job?.produced_count ?? 0) < Number(job?.target_videos ?? 0)
      ) {
        enqueueTaskSync(db, {
          jobId,
          stage: "source",
          payload: { round: Date.now(), resetQueue: false, recovered: true },
          uniqueKey: `${jobId}:source:stalled:${Date.now()}`,
          maxAttempts: 50,
        });
        recovered += 1;
      }
      if (recovered > 0) {
        appendEventSync(db, {
          jobId,
          stage: "retrying",
          message: `Recovered stalled Daily100 queue. Requeued ${recovered} transient tasks.`,
        });
      }
    }
    db.exec("COMMIT;");
  } catch (error) {
    db.exec("ROLLBACK;");
    throw error;
  }
  return recovered;
}
