/**
 * HTTP client for the python video-worker's remote-worker surface, exclusive
 * lane (A1). The daemon claims with lane="exclusive" and reports phases,
 * durable job-row patches (script/contract/provenance/spend-intent), and
 * terminal outcomes over the same token-authenticated endpoints the remote
 * remix workers already use.
 *
 * Stop/pause is signaled through the progress channel (A4): a progress post
 * rejected because the job is no longer PROCESSING throws
 * ExclusiveJobAbortedError and the caller aborts its current phase.
 */

import {
  ExclusiveJobAbortedError,
  type ExclusiveJobScript,
  type ExclusiveJobStatus,
  type ExclusivePhaseReporter,
  type ExclusivePhaseUpdate,
  type ExclusiveQueueJob,
} from "@/lib/exclusiveJobTypes";
import type { ExclusiveScriptGenerationProvenance } from "@/lib/exclusiveScriptProvenance";
import type { ExclusiveVisualContract } from "@/lib/exclusiveVisualContract";

/**
 * Progress post body. The durable job-row patch fields ride TOP-LEVEL,
 * matching the python WorkerProgressRequest schema field-for-field
 * (services/video-worker/app/schemas.py): script/contract/provenance JSON
 * columns, the monotonic generate_post_intent flag, and the bare UTC
 * batch_day_key. Pydantic silently drops unknown fields, so any shape drift
 * here would be a false ack of durability — keep this in lockstep with the
 * python schema. The queue persists these atomically with the phase update
 * and rejects the whole post when the job is not PROCESSING.
 */
export type ExclusiveProgressPost = {
  phase?: string;
  progress?: number;
  message?: string;
  script?: ExclusiveJobScript;
  contract?: ExclusiveVisualContract;
  provenance?: ExclusiveScriptGenerationProvenance;
  /** A2.1 spend marker; monotonic on the python side, so only ever sent as
   * true (immediately before the single generate POST). */
  generatePostIntent?: true;
  /** Bare UTC day (`YYYY-MM-DD`); the queue 400s any other shape. */
  batchDayKey?: string;
};

export type ExclusiveClaimResult =
  | { claimed: false }
  | { claimed: true; job: ExclusiveQueueJob };

export type ExclusiveWorkerHttp = {
  claim: () => Promise<ExclusiveClaimResult>;
  /** Throws ExclusiveJobAbortedError when the queue rejected the post. */
  progress: (jobId: string, post: ExclusiveProgressPost) => Promise<void>;
  /** Fleet heartbeat + one per-job `updated_at` bump per in-flight job (A3):
   * the fleet endpoint records worker state only and never touches job rows,
   * so liveness rides the per-job /heartbeat endpoint. */
  heartbeat: (currentJobIds: readonly string[]) => Promise<void>;
  /** Exclusive completion requires a server-local finalPath — the python side
   * 400s without one. Throws ExclusiveJobAbortedError when the queue no
   * longer wants the attempt (job paused/stopped/deleted). */
  complete: (jobId: string, phase: string, finalPath: string) => Promise<void>;
  fail: (jobId: string, phase: string, error: string) => Promise<void>;
};

type FetchLike = (url: string, init: {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

/** Every request is deadline-bounded: the job-row persist runs inside the
 * fleet-wide script-generation critical section, and an unbounded hang there
 * would hold the lock while every other job burns its lock-wait budget. */
export const EXCLUSIVE_WORKER_REQUEST_TIMEOUT_MS = 30_000;

/** The extras namespace starts before parkourforge-web and the python worker;
 * the claim loop must idle through connection refusals at boot (A10). */
export function isConnectionRefusedError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current; depth += 1) {
    if (typeof current === "object") {
      const record = current as { code?: unknown; cause?: unknown; errors?: unknown };
      if (
        record.code === "ECONNREFUSED" ||
        record.code === "ECONNRESET" ||
        record.code === "EAI_AGAIN" ||
        record.code === "UND_ERR_CONNECT_TIMEOUT"
      ) {
        return true;
      }
      if (Array.isArray(record.errors) && record.errors.some(isConnectionRefusedError)) {
        return true;
      }
      current = record.cause;
      continue;
    }
    break;
  }
  return false;
}

function fieldValue(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (key in record && record[key] !== null && record[key] !== undefined) {
      return record[key];
    }
  }
  return undefined;
}

function stringField(record: Record<string, unknown>, ...keys: string[]): string {
  const value = fieldValue(record, ...keys);
  return typeof value === "string" ? value : "";
}

function numberField(record: Record<string, unknown>, ...keys: string[]): number | null {
  const value = fieldValue(record, ...keys);
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function jsonObjectField<T>(record: Record<string, unknown>, ...keys: string[]): T | null {
  const value = fieldValue(record, ...keys);
  if (value === undefined || value === "") return null;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as T;
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as T;
      }
    } catch {
      return null;
    }
  }
  return null;
}

const EXCLUSIVE_JOB_STATUSES: readonly ExclusiveJobStatus[] = [
  "QUEUED",
  "PROCESSING",
  "PAUSED",
  "COMPLETED",
  "FAILED",
];

function boolField(record: Record<string, unknown>, ...keys: string[]): boolean {
  const value = fieldValue(record, ...keys);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  return false;
}

function parseJobScript(value: unknown): ExclusiveJobScript | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.number === "number" && Number.isInteger(record.number) && record.number > 0 &&
    typeof record.angle === "string" &&
    typeof record.script === "string" && record.script.trim() &&
    typeof record.variantId === "string" && record.variantId.trim()
  ) {
    return {
      number: record.number,
      angle: record.angle,
      script: record.script,
      variantId: record.variantId,
    };
  }
  return null;
}

/** Tolerant snake_case/camelCase projection of the claim payload's job row.
 * Throws on rows that are not exclusive-lane jobs — an unguarded lane
 * predicate handing us a remix job must fail loudly, not render (A4). */
export function parseExclusiveQueueJob(payload: unknown): ExclusiveQueueJob {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Exclusive claim returned a non-object job payload.");
  }
  const record = payload as Record<string, unknown>;
  const id = stringField(record, "id");
  if (!id) throw new Error("Exclusive claim job payload is missing an id.");
  const pipeline = stringField(record, "pipeline");
  if (pipeline !== "exclusive") {
    throw new Error(
      `Claimed job ${id} is not on the exclusive pipeline (got "${pipeline || "unset"}").`,
    );
  }
  const companyId = stringField(record, "company_id", "companyId");
  if (!companyId) {
    throw new Error(`Exclusive job ${id} has no company_id.`);
  }
  const statusRaw = stringField(record, "status");
  const status = (EXCLUSIVE_JOB_STATUSES as readonly string[]).includes(statusRaw)
    ? (statusRaw as ExclusiveJobStatus)
    : "PROCESSING";
  const script = parseJobScript(jsonObjectField(record, "script_json", "scriptJson", "script"));
  return {
    id,
    pipeline: "exclusive",
    status,
    phase: stringField(record, "phase"),
    progress: numberField(record, "progress") ?? 0,
    companyId,
    // There are no variant_id/script_number columns — the persisted script
    // JSON is their source of truth (row fields tolerated for compatibility).
    variantId: stringField(record, "variant_id", "variantId") || script?.variantId || null,
    scriptNumber: numberField(record, "script_number", "scriptNumber") ?? script?.number ?? null,
    script,
    contract: jsonObjectField<ExclusiveVisualContract>(
      record,
      "contract_json",
      "contractJson",
      "contract",
    ),
    provenance: jsonObjectField<ExclusiveScriptGenerationProvenance>(
      record,
      "provenance_json",
      "provenanceJson",
      "provenance",
    ),
    generatePostIntent: boolField(record, "generate_post_intent", "generatePostIntent"),
    batchDayKey: stringField(record, "batch_day_key", "batchDayKey"),
    workDir: stringField(record, "work_dir", "workDir"),
    errorMessage: stringField(record, "error_message", "errorMessage"),
    createdAt: stringField(record, "created_at", "createdAt"),
    updatedAt: stringField(record, "updated_at", "updatedAt"),
  };
}

/** Statuses that mean "the queue no longer wants this attempt": the job was
 * paused/stopped (409 conflict), deleted (404), or gone (410). */
function isProgressRejectionStatus(status: number): boolean {
  return status === 404 || status === 409 || status === 410;
}

export function createExclusiveWorkerHttp(params: {
  baseUrl: string;
  workerToken: string;
  workerId: string;
  fetchImpl?: FetchLike;
  requestTimeoutMs?: number;
}): ExclusiveWorkerHttp {
  const base = params.baseUrl.replace(/\/+$/, "");
  const fetchImpl: FetchLike = params.fetchImpl ?? (fetch as unknown as FetchLike);
  const requestTimeoutMs = params.requestTimeoutMs ?? EXCLUSIVE_WORKER_REQUEST_TIMEOUT_MS;

  const post = async (path: string, body: Record<string, unknown>): Promise<{
    status: number;
    ok: boolean;
    body: unknown;
  }> => {
    const response = await fetchImpl(`${base}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Worker-Token": params.workerToken,
      },
      body: JSON.stringify(body),
      // Deadline-bound every control-plane call: a hung worker API must not
      // hold the script-generation lock (the job-row persist runs inside it).
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    const text = await response.text().catch(() => "");
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = text;
    }
    return { status: response.status, ok: response.ok, body: parsed };
  };

  const detailOf = (body: unknown, status: number): string => {
    if (body && typeof body === "object") {
      const record = body as Record<string, unknown>;
      for (const key of ["detail", "error", "message"]) {
        if (typeof record[key] === "string" && (record[key] as string).trim()) {
          return record[key] as string;
        }
      }
    }
    return `HTTP ${status}`;
  };

  return {
    claim: async () => {
      const { status, ok, body } = await post("/api/worker/claim", {
        workerId: params.workerId,
        lane: "exclusive",
      });
      if (!ok) {
        throw new Error(`Exclusive claim failed: ${detailOf(body, status)}`);
      }
      const record = (body ?? {}) as Record<string, unknown>;
      if (record.claimed !== true) return { claimed: false };
      return { claimed: true, job: parseExclusiveQueueJob(record.job) };
    },
    progress: async (jobId, postBody) => {
      const { status, ok, body } = await post(
        `/api/worker/jobs/${encodeURIComponent(jobId)}/progress`,
        {
          workerId: params.workerId,
          ...(postBody.phase ? { phase: postBody.phase } : {}),
          ...(postBody.progress === undefined ? {} : { progress: postBody.progress }),
          ...(postBody.message ? { message: postBody.message } : {}),
          // Persist fields ride top-level, matching WorkerProgressRequest —
          // a nested object would be silently dropped by pydantic and the 200
          // would falsely ack durability (A2).
          ...(postBody.script ? { script: postBody.script } : {}),
          ...(postBody.contract ? { contract: postBody.contract } : {}),
          ...(postBody.provenance ? { provenance: postBody.provenance } : {}),
          ...(postBody.generatePostIntent ? { generatePostIntent: true } : {}),
          ...(postBody.batchDayKey ? { batchDayKey: postBody.batchDayKey } : {}),
        },
      );
      if (ok) return;
      if (isProgressRejectionStatus(status)) {
        throw new ExclusiveJobAbortedError(jobId, detailOf(body, status));
      }
      throw new Error(
        `Exclusive progress post for job ${jobId} failed: ${detailOf(body, status)}`,
      );
    },
    heartbeat: async (currentJobIds) => {
      const fleet = await post("/api/worker/heartbeat", {
        workerId: params.workerId,
        hostname: "",
        version: "exclusive-worker-v1",
        currentJobId: currentJobIds[0] ?? "",
        capacity: Math.max(1, currentJobIds.length),
      });
      if (!fleet.ok) {
        throw new Error(`Exclusive heartbeat failed: ${detailOf(fleet.body, fleet.status)}`);
      }
      // A3: per-job liveness rides POST /api/worker/jobs/{id}/heartbeat —
      // the fleet endpoint above never touches job rows, and updated_at
      // staleness is what the worker-lost sweep and batch-action requeue
      // guards consult. Bump every in-flight job even when one bump fails.
      const failures: string[] = [];
      for (const jobId of currentJobIds) {
        try {
          const beat = await post(
            `/api/worker/jobs/${encodeURIComponent(jobId)}/heartbeat`,
            { workerId: params.workerId },
          );
          if (!beat.ok) {
            failures.push(`${jobId}: ${detailOf(beat.body, beat.status)}`);
          }
        } catch (error) {
          failures.push(`${jobId}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (failures.length > 0) {
        throw new Error(`Exclusive per-job heartbeat failed for ${failures.join("; ")}`);
      }
    },
    complete: async (jobId, phase, finalPath) => {
      const { status, ok, body } = await post(
        `/api/worker/jobs/${encodeURIComponent(jobId)}/complete`,
        { workerId: params.workerId, phase, finalPath },
      );
      if (ok) return;
      if (isProgressRejectionStatus(status)) {
        // The operator paused/stopped/deleted the job while the render was
        // finishing — the queue owns the terminal state; unwind silently.
        throw new ExclusiveJobAbortedError(jobId, detailOf(body, status));
      }
      throw new Error(
        `Exclusive complete for job ${jobId} failed: ${detailOf(body, status)}`,
      );
    },
    fail: async (jobId, phase, error) => {
      const { status, ok, body } = await post(
        `/api/worker/jobs/${encodeURIComponent(jobId)}/fail`,
        { workerId: params.workerId, phase, error: error.slice(0, 4000) },
      );
      if (!ok) {
        throw new Error(
          `Exclusive fail report for job ${jobId} failed: ${detailOf(body, status)}`,
        );
      }
    },
  };
}

/**
 * Per-job phase reporter with the A4 throttle: same-phase progress updates
 * are dropped when they arrive within throttleMs of the last accepted post;
 * phase transitions always post. A queue rejection always propagates as
 * ExclusiveJobAbortedError, including on throttled paths (the next
 * non-throttled post carries the signal).
 */
export function createThrottledPhaseReporter(params: {
  jobId: string;
  post: (update: ExclusivePhaseUpdate) => Promise<void>;
  throttleMs: number;
  now?: () => number;
}): ExclusivePhaseReporter {
  const now = params.now ?? Date.now;
  let lastPhase = "";
  let lastPostAtMs = 0;
  let chain: Promise<void> = Promise.resolve();
  return async (update) => {
    const send = async (): Promise<void> => {
      const isPhaseChange = update.phase !== lastPhase;
      if (!isPhaseChange && now() - lastPostAtMs < params.throttleMs) {
        return;
      }
      await params.post(update);
      lastPhase = update.phase;
      lastPostAtMs = now();
    };
    // Serialize posts per job so a slow request cannot reorder phases.
    const next = chain.then(send);
    chain = next.catch(() => undefined);
    return next;
  };
}
