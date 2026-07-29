import "server-only";

import { mkdir } from "node:fs/promises";
import path from "node:path";

import { exclusiveVariantId } from "@/lib/exclusiveBatchWorkbook";
import { acquireExclusiveGenerationLock } from "@/lib/exclusiveGenerationLock";
import type { ExclusiveJobScript, ExclusiveQueueJob } from "@/lib/exclusiveJobTypes";
import type { ExclusiveScriptGenerationProvenance } from "@/lib/exclusiveScriptProvenance";
import {
  readExclusiveSupplyRegularFile,
  writeExclusiveSupplyTextAtomic,
} from "@/lib/exclusiveSupplyTransaction";
import type { ExclusiveVisualContract } from "@/lib/exclusiveVisualContract";
import { generateCompanyScripts } from "@/lib/scriptGeneration";

/**
 * Per-job script authoring phase (A2.2/A6).
 *
 * The generation lock spans read -> generate -> validate -> append: paid
 * script generation is serialized across exclusive workers (in-process and
 * cross-process via the mkdir lock), which also serializes the script-number
 * allocator and the dedup horizon. Everything durable this phase produces is
 * idempotent per job: the number allocation is keyed by jobId, the accept
 * receipt is keyed by jobId + variantId, and re-running the phase after any
 * crash replays from the receipt instead of issuing a second paid request.
 */

const GENERATION_LOCK_SCOPE = "exclusive-script-generation";
const LOCK_WAIT_POLL_MS = 2_000;
const DEFAULT_LOCK_WAIT_MS = 20 * 60_000;

export type ExclusiveScriptPhaseOutput = {
  script: ExclusiveJobScript;
  contract: ExclusiveVisualContract;
  provenance: ExclusiveScriptGenerationProvenance;
};

export type ExclusiveScriptNumberState = {
  version: 1;
  counters: Record<string, number>;
  allocations: Record<string, { companyId: string; number: number }>;
};

const MAX_TRACKED_ALLOCATIONS = 500;

function emptyScriptNumberState(): ExclusiveScriptNumberState {
  return { version: 1, counters: {}, allocations: {} };
}

function parseScriptNumberState(raw: string): ExclusiveScriptNumberState {
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("script-number state root must be an object");
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1 ||
    !record.counters || typeof record.counters !== "object" || Array.isArray(record.counters) ||
    !record.allocations || typeof record.allocations !== "object" || Array.isArray(record.allocations)
  ) {
    throw new Error("script-number state is malformed");
  }
  return record as ExclusiveScriptNumberState;
}

/**
 * Pure allocator step (exported for tests). Returns the job's existing
 * allocation when present — a crashed attempt keeps its number so the golden
 * assignment for that number stays stable across retries.
 */
export function allocateExclusiveScriptNumber(
  state: ExclusiveScriptNumberState,
  params: { companyId: string; jobId: string; floor: number },
): { state: ExclusiveScriptNumberState; number: number } {
  const existing = state.allocations[params.jobId];
  if (existing && existing.companyId === params.companyId) {
    return { state, number: existing.number };
  }
  const floor = Math.max(1, Math.floor(params.floor));
  const current = state.counters[params.companyId] ?? 0;
  const number = Math.max(current + 1, floor);
  const allocationEntries = Object.entries(state.allocations);
  const prunedAllocations = allocationEntries.length >= MAX_TRACKED_ALLOCATIONS
    ? Object.fromEntries(allocationEntries.slice(allocationEntries.length - MAX_TRACKED_ALLOCATIONS + 1))
    : state.allocations;
  return {
    state: {
      version: 1,
      counters: { ...state.counters, [params.companyId]: number },
      allocations: {
        ...prunedAllocations,
        [params.jobId]: { companyId: params.companyId, number },
      },
    },
    number,
  };
}

type AcceptReceipt = {
  version: 1;
  jobId: string;
  companyId: string;
  scriptNumber: number;
  variantId: string;
  angle: string;
  script: string;
  qualityContract: ExclusiveVisualContract;
  scriptProvenance: ExclusiveScriptGenerationProvenance;
  acceptedAt: string;
};

function receiptPath(receiptsDir: string, jobId: string): string {
  const safeJobId = jobId.replace(/[^a-zA-Z0-9._-]+/g, "_");
  return path.join(receiptsDir, `${safeJobId}.json`);
}

function parseAcceptReceipt(raw: string, jobId: string): AcceptReceipt {
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("accept receipt root must be an object");
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.version !== 1 ||
    record.jobId !== jobId ||
    typeof record.companyId !== "string" ||
    typeof record.scriptNumber !== "number" ||
    typeof record.variantId !== "string" || !record.variantId ||
    typeof record.angle !== "string" ||
    typeof record.script !== "string" || !record.script ||
    !record.qualityContract || typeof record.qualityContract !== "object" ||
    !record.scriptProvenance || typeof record.scriptProvenance !== "object" ||
    typeof record.acceptedAt !== "string"
  ) {
    throw new Error(`accept receipt for job ${jobId} is malformed`);
  }
  return record as AcceptReceipt;
}

function outputFromReceipt(receipt: AcceptReceipt): ExclusiveScriptPhaseOutput {
  return {
    script: {
      number: receipt.scriptNumber,
      angle: receipt.angle,
      script: receipt.script,
      variantId: receipt.variantId,
    },
    contract: receipt.qualityContract,
    provenance: receipt.scriptProvenance,
  };
}

export type ExclusiveScriptPhaseDeps = {
  generateScripts?: typeof generateCompanyScripts;
  /** Bounded wait for the shared generation lock. */
  lockWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
};

export async function runExclusiveScriptPhase(params: {
  job: ExclusiveQueueJob;
  generationLockRoot: string;
  scriptNumberStatePath: string;
  scriptReceiptsDir: string;
  scriptNumberFloor: number;
  /**
   * Persists the accepted script/contract/provenance to the job row (via a
   * /progress post). Called inside the generation critical section so the
   * job-row persist orders atomically with the ledger append (A2.2); it must
   * throw on rejection so the phase fails instead of releasing a script the
   * queue never recorded.
   */
  persistToJobRow: (output: ExclusiveScriptPhaseOutput) => Promise<void>;
  deps?: ExclusiveScriptPhaseDeps;
}): Promise<ExclusiveScriptPhaseOutput> {
  const { job } = params;
  const generateScripts = params.deps?.generateScripts ?? generateCompanyScripts;
  const sleep = params.deps?.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = params.deps?.now ?? (() => new Date());
  const lockWaitMs = params.deps?.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS;

  // Idempotence tier 1: the job row already carries an accepted script from a
  // prior attempt — the phase is complete, never re-spend.
  if (job.script && job.contract && job.provenance && job.variantId) {
    return { script: job.script, contract: job.contract, provenance: job.provenance };
  }

  // Idempotence tier 2: a durable local accept receipt exists (crash between
  // accept and job-row persist). Replay the persist; do not regenerate.
  await mkdir(params.scriptReceiptsDir, { recursive: true });
  const jobReceiptPath = receiptPath(params.scriptReceiptsDir, job.id);
  const existingReceiptRaw = await readExclusiveSupplyRegularFile(jobReceiptPath)
    .catch((error: unknown) => {
      if (error && typeof error === "object" && "code" in error &&
        (error as { code?: unknown }).code === "ENOENT") {
        return null;
      }
      throw error;
    });
  if (existingReceiptRaw !== null) {
    const receipt = parseAcceptReceipt(existingReceiptRaw, job.id);
    const output = outputFromReceipt(receipt);
    await params.persistToJobRow(output);
    return output;
  }

  // Acquire the shared generation lock: the critical section spans
  // read -> generate -> validate -> append -> job-row persist (A6, A2.2).
  const waitDeadline = Date.now() + Math.max(LOCK_WAIT_POLL_MS, lockWaitMs);
  let lock = await acquireExclusiveGenerationLock({
    scopedVariantId: GENERATION_LOCK_SCOPE,
    rootDir: params.generationLockRoot,
  });
  while (!lock.acquired) {
    if (Date.now() >= waitDeadline) {
      throw new Error(
        `Timed out waiting for the exclusive script generation lock for job ${job.id}.`,
      );
    }
    await sleep(LOCK_WAIT_POLL_MS);
    lock = await acquireExclusiveGenerationLock({
      scopedVariantId: GENERATION_LOCK_SCOPE,
      rootDir: params.generationLockRoot,
    });
  }

  try {
    // Re-check the receipt under the lock: a concurrent attempt for the same
    // job (staleness requeue race) may have completed while we waited.
    const receiptUnderLock = await readExclusiveSupplyRegularFile(jobReceiptPath)
      .catch(() => null);
    if (receiptUnderLock !== null) {
      const receipt = parseAcceptReceipt(receiptUnderLock, job.id);
      const output = outputFromReceipt(receipt);
      await params.persistToJobRow(output);
      return output;
    }

    // Script-number allocation, inside the same critical section (Q2).
    const stateRaw = await readExclusiveSupplyRegularFile(params.scriptNumberStatePath)
      .catch((error: unknown) => {
        if (error && typeof error === "object" && "code" in error &&
          (error as { code?: unknown }).code === "ENOENT") {
          return null;
        }
        throw error;
      });
    const state = stateRaw === null
      ? emptyScriptNumberState()
      : parseScriptNumberState(stateRaw);
    const allocation = allocateExclusiveScriptNumber(state, {
      companyId: job.companyId,
      jobId: job.id,
      floor: params.scriptNumberFloor,
    });
    if (allocation.state !== state) {
      await mkdir(path.dirname(params.scriptNumberStatePath), { recursive: true });
      await writeExclusiveSupplyTextAtomic(
        params.scriptNumberStatePath,
        JSON.stringify(allocation.state, null, 2),
        { target: "regular-or-absent" },
      );
    }

    const { accepted, rejected } = await generateScripts({
      companyId: job.companyId,
      count: 1,
      startNumber: allocation.number,
      perJobAuthoring: true,
    });
    const first = accepted[0];
    if (!first) {
      const reasons = rejected
        .slice(-3)
        .map((item) => `${item.angle}: ${item.reasons.join(" | ")}`)
        .join(" || ");
      throw new Error(
        `Script authoring produced no accepted script for job ${job.id} (${job.companyId} #${allocation.number}). Last rejections: ${reasons || "none recorded"}`,
      );
    }
    // 7/13 authority chain: a dapital/cluely job without a generator-authored
    // contract and full provenance must never reach the render phase.
    if (!first.qualityContract || first.qualityContract.approved !== true) {
      throw new Error(
        `Accepted script for job ${job.id} is missing an approved quality contract; refusing to queue it for render.`,
      );
    }
    if (!first.scriptProvenance) {
      throw new Error(
        `Accepted script for job ${job.id} is missing writer/reviewer provenance; refusing to queue it for render.`,
      );
    }

    const receipt: AcceptReceipt = {
      version: 1,
      jobId: job.id,
      companyId: job.companyId,
      scriptNumber: first.number,
      variantId: exclusiveVariantId(first.number, first.angle),
      angle: first.angle,
      script: first.script,
      qualityContract: first.qualityContract,
      scriptProvenance: first.scriptProvenance,
      acceptedAt: now().toISOString(),
    };
    // Durable accept receipt lands immediately after the ledger append (which
    // generateCompanyScripts performs on accept at count=1) and before the
    // lock is released, so a crash after this point replays instead of
    // regenerating against its own ghost hook.
    await writeExclusiveSupplyTextAtomic(
      jobReceiptPath,
      JSON.stringify(receipt, null, 2),
      { target: "must-not-exist" },
    );

    const output = outputFromReceipt(receipt);
    await params.persistToJobRow(output);
    return output;
  } finally {
    await lock.release();
  }
}
