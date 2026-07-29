/**
 * Shared contract between the resident exclusive worker daemon
 * (scripts/exclusive-worker.ts + lib/exclusiveWorker*.ts) and the per-video
 * render module (lib/renderOneExclusiveVideo.ts, owned by the render
 * extraction workstream).
 *
 * This file is deliberately runtime-light: type-only imports plus a few pure
 * helpers and the abort error class both sides need at runtime. It must never
 * import "server-only" or any GENERATED_DIR-resolving module so UI code can
 * consume the types.
 */

import type { ExclusiveScriptGenerationProvenance } from "@/lib/exclusiveScriptProvenance";
import type { ExclusiveVisualContract } from "@/lib/exclusiveVisualContract";

export type ExclusiveJobStatus =
  | "QUEUED"
  | "PROCESSING"
  | "PAUSED"
  | "COMPLETED"
  | "FAILED";

/** Job lifecycle phase strings (architecture map Q3). The queue UI groups and
 * labels on these exact values; the render module must not invent new ones. */
export const EXCLUSIVE_JOB_PHASES = [
  "Waiting for slot",
  "Worker claimed",
  "Script authoring",
  "Contract preflight",
  "Generating media",
  "Rendering",
  "Audio mix",
  "QA gate",
  "Repair",
  "Ready to post",
  "Delivered unscored",
] as const;

export type ExclusiveJobPhase = (typeof EXCLUSIVE_JOB_PHASES)[number];

export function isExclusiveJobPhase(value: string): value is ExclusiveJobPhase {
  return (EXCLUSIVE_JOB_PHASES as readonly string[]).includes(value);
}

/** The script-phase output persisted onto the job row (Q2: the job row is the
 * source of truth; no workbook). */
export type ExclusiveJobScript = {
  number: number;
  angle: string;
  script: string;
  variantId: string;
};

/** Parsed exclusive job row as served by the python worker claim/bootstrap
 * surface. Field names here are the daemon-side camelCase projection of the
 * additive snake_case job columns (pipeline, company_id, script_json,
 * contract_json, provenance_json, generate_post_intent, batch_day_key,
 * work_dir). variantId/scriptNumber have no columns of their own — they are
 * derived from the persisted script JSON. */
export type ExclusiveQueueJob = {
  id: string;
  pipeline: "exclusive";
  status: ExclusiveJobStatus;
  phase: string;
  progress: number;
  companyId: string;
  variantId: string | null;
  scriptNumber: number | null;
  script: ExclusiveJobScript | null;
  contract: ExclusiveVisualContract | null;
  provenance: ExclusiveScriptGenerationProvenance | null;
  /** A2.1 durable spend-intent marker: the job row's per-attempt monotonic
   * `generate_post_intent` column. The worker posts `generatePostIntent: true`
   * via /progress immediately BEFORE the single, never-retried generate POST
   * and same-attempt recovery never clears it. A claim arriving with the flag
   * already set proves that attempt may have spent; explicit human retry
   * opens a fresh attempt under A3's cooldown and resets the marker. */
  generatePostIntent: boolean;
  /** Bare UTC day, `YYYY-MM-DD` (Q5/A9). The python queue validates and
   * stores exactly this shape (create + /progress 400 anything else); the
   * company-scoped artifact batchId is built from it via
   * exclusiveQueueBatchKey. */
  batchDayKey: string;
  workDir: string;
  errorMessage: string;
  createdAt: string;
  updatedAt: string;
};

export type ExclusivePhaseUpdate = {
  phase: ExclusiveJobPhase;
  /** 0-100; the queue clamps persisted progress to 0-99 until completion. */
  progress?: number;
  message?: string;
};

/**
 * Progress channel handed to the render module. Resolves once the update is
 * accepted (or intentionally throttled). Throws ExclusiveJobAbortedError when
 * the queue rejected the post because the job is no longer PROCESSING — the
 * stop/pause signal (A4). The module must let that abort propagate and stop
 * its current phase; it must NOT report the abort as a job failure.
 */
export type ExclusivePhaseReporter = (update: ExclusivePhaseUpdate) => Promise<void>;

/** Raised when a progress post is rejected by the queue (job stopped, paused,
 * or deleted). Callers unwind without calling /fail — the queue already owns
 * the job's terminal state. */
export class ExclusiveJobAbortedError extends Error {
  readonly jobId: string;

  constructor(jobId: string, detail: string) {
    super(`Exclusive job ${jobId} was stopped by the queue: ${detail}`);
    this.name = "ExclusiveJobAbortedError";
    this.jobId = jobId;
  }
}

export function isExclusiveJobAbortedError(error: unknown): error is ExclusiveJobAbortedError {
  return error instanceof ExclusiveJobAbortedError ||
    (error instanceof Error && error.name === "ExclusiveJobAbortedError");
}

/**
 * Input contract for renderOneExclusiveVideo (render extraction workstream).
 *
 * A10: generatedDir and speedMode are explicit inputs read once at daemon
 * start — the module must not fall back to process.env for either inside
 * phase code. batchKey is the opaque artifact batchId stamp (day-scoped,
 * `<companyId>:queue:<UTC day>`), used verbatim in artifact upserts and TL
 * sampling.
 */
export type RenderOneExclusiveVideoInput = {
  job: ExclusiveQueueJob;
  script: ExclusiveJobScript;
  contract: ExclusiveVisualContract;
  provenance: ExclusiveScriptGenerationProvenance;
  /** Company id ("dapital" | "cluely" | future playbook exclusives). */
  company: string;
  /** Per-job scratch dir. Uses the `cli-render-batch-` temp prefix so VPS
   * storage reaping and the python busy patterns keep matching (A10). */
  workDir: string;
  /** Explicit GENERATED_DIR — never re-resolved from env in phase code. */
  generatedDir: string;
  /** PARKOURFORGE_SKIP_FINAL_GATE semantics (§4.4), plumbed explicitly. */
  speedMode: boolean;
  batchKey: string;
  onPhase: ExclusivePhaseReporter;
  /**
   * A2.1: awaited by the render module immediately before its single,
   * never-retried generate POST. The daemon persists the durable spend-intent
   * marker onto the job row here; a rejection fails the item before any paid
   * spend. Maps onto the render module's preGeneratePost hook.
   */
  onBeforeGeneratePost?: () => Promise<void>;
  /**
   * A2.3 resume decision, computed by the daemon: a spend-intent marker from a
   * interrupted attempt exists on the job row. When true the module may only
   * make progress from trusted cached artifacts (preflight + cache-trust
   * check; free QA phases such as the TL gate are re-runnable from persisted
   * outputs) and MUST fail closed before issuing any generate POST — the
   * prior attempt may already have spent on this variantId.
   */
  resumeWithPriorSpendIntent?: boolean;
};

/** Structurally mirrors cli-render-batch's BatchResult so the extraction can
 * return its existing per-item result unchanged. */
export type RenderOneExclusiveVideoResult = {
  number: number;
  variantId: string;
  status: "done" | "cached" | "failed";
  gate?: string;
  repairCandidate?: string;
  repairScore?: number;
  repairChain?: string;
  qaStatus?: "pass" | "repair" | "fail" | "unscored";
  gateScore?: number;
  publishReady?: boolean;
  contractDigest?: string;
  outputPath?: string;
  error?: string;
};

export type RenderOneExclusiveVideoFn = (
  input: RenderOneExclusiveVideoInput,
) => Promise<RenderOneExclusiveVideoResult>;

/** Bare UTC day key (`YYYY-MM-DD`) — the only batch_day_key shape the python
 * queue accepts (create endpoint and /progress both 400 anything else).
 * Always UTC — Library exclusive grouping is UTC and jobs-side day groups
 * must match (A9). */
export function exclusiveUtcDayKey(at: Date = new Date()): string {
  return at.toISOString().slice(0, 10);
}

export function isExclusiveUtcDayKey(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Q5: day-scoped artifact batch id (`<companyId>:queue:<UTC day>`) so
 * Library `exday:` day-cards keep working without batch runs and artifact
 * batchIds stay unique across companies. Deliberately a different shape from
 * the job row's bare batch_day_key: the queue stores the bare day, artifacts
 * always get the company-scoped composite. */
export function exclusiveQueueBatchKey(companyId: string, dayKey: string): string {
  return `${companyId}:queue:${dayKey}`;
}
