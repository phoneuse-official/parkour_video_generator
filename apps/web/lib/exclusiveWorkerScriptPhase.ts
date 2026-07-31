import "server-only";

import { mkdir } from "node:fs/promises";
import path from "node:path";

import {
  exclusiveVariantId,
  type ExclusiveScriptRow,
} from "@/lib/exclusiveBatchWorkbook";
import { acquireExclusiveGenerationLock } from "@/lib/exclusiveGenerationLock";
import type { ExclusiveJobScript, ExclusiveQueueJob } from "@/lib/exclusiveJobTypes";
import {
  resolveIntegrationStyleWeights,
  selectIntegrationStyle,
} from "@/lib/integrationStyle";
import { currentExclusiveScriptProvenanceIssues } from "@/lib/exclusiveProductionInventory";
import type { ExclusiveScriptGenerationProvenance } from "@/lib/exclusiveScriptProvenance";
import {
  readExclusiveSupplyRegularFile,
  writeExclusiveSupplyTextAtomic,
} from "@/lib/exclusiveSupplyTransaction";
import type { ExclusiveVisualContract } from "@/lib/exclusiveVisualContract";
import {
  ensureExclusiveScriptLedgerEntries,
  generateCompanyScripts,
  type GeneratedScript,
} from "@/lib/scriptGeneration";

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

/** Topic-card component C (topic-card design §5): daemon-resolved knobs for
 * the accept-time integration-style stamp. Absent or enabled=false (the
 * PARKOURFORGE_TOPIC_CARDS flag off) means no stamp is ever applied and the
 * phase output is byte-identical to today. */
export type ExclusiveIntegrationStyleConfig = {
  enabled: boolean;
  /** Raw PARKOURFORGE_INTEGRATION_STYLE_WEIGHTS_<COMPANY> capture (A10: env
   * is read once at daemon boot, never inside phase code). */
  weightsEnv?: Record<string, string>;
};

/**
 * Deterministic accept-time stamp (design §5): a weighted style draw seeded
 * by sha1(companyId:scriptNumber:batchDayKey) is written onto BOTH the
 * quality contract and the provenance receipt before the durable accept
 * receipt / job-row persist, so the receipt, the job row, the render
 * revalidation path, and the forge feature export all read the same value. The
 * contract digest is only computed downstream from the stamped object, so
 * digest binding stays self-consistent. Exported for tests.
 */
export function stampIntegrationStyle(
  output: ExclusiveScriptPhaseOutput,
  job: Pick<ExclusiveQueueJob, "companyId" | "batchDayKey">,
  config: ExclusiveIntegrationStyleConfig | undefined,
): ExclusiveScriptPhaseOutput {
  if (!config?.enabled) return output;
  // The authoring path (generateCompanyScripts topic-card swap, component B)
  // already stamps a card-weight-aware style at accept time; keep it so the
  // brief's PRODUCT ROLE voice and the persisted style never disagree. This
  // fallback draw covers only outputs that predate the authoring stamp.
  const authoredStyle = output.contract.integrationStyle ??
    output.provenance.integrationStyle;
  if (authoredStyle) {
    if (
      output.contract.integrationStyle === authoredStyle &&
      output.provenance.integrationStyle === authoredStyle
    ) return output;
    return {
      script: output.script,
      contract: { ...output.contract, integrationStyle: authoredStyle },
      provenance: { ...output.provenance, integrationStyle: authoredStyle },
    };
  }
  const integrationStyle = selectIntegrationStyle({
    companyId: job.companyId,
    scriptNumber: output.script.number,
    utcDayKey: job.batchDayKey,
    weights: resolveIntegrationStyleWeights({
      companyId: job.companyId,
      env: config.weightsEnv,
    }),
  });
  return {
    script: output.script,
    contract: { ...output.contract, integrationStyle },
    provenance: { ...output.provenance, integrationStyle },
  };
}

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

function assertReceiptBinding(
  receipt: AcceptReceipt,
  job: ExclusiveQueueJob,
): void {
  const expectedVariantId = exclusiveVariantId(
    receipt.scriptNumber,
    receipt.angle,
  );
  if (
    receipt.companyId !== job.companyId ||
    receipt.variantId !== expectedVariantId
  ) {
    throw new Error(
      `Accept receipt for job ${job.id} is not bound to its company and derived variantId.`,
    );
  }
}

export type ExclusiveScriptPhaseDeps = {
  generateScripts?: typeof generateCompanyScripts;
  ensureLedger?: typeof ensureExclusiveScriptLedgerEntries;
  provenanceIssues?: typeof currentExclusiveScriptProvenanceIssues;
  /** Bounded wait for the shared generation lock. */
  lockWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
};

function outputAsInventoryRow(output: ExclusiveScriptPhaseOutput): ExclusiveScriptRow {
  return {
    ...output.script,
    qualityContract: output.contract,
    scriptProvenance: output.provenance,
  };
}

function assertCurrentProvenance(
  companyId: string,
  output: ExclusiveScriptPhaseOutput,
  provenanceIssues: typeof currentExclusiveScriptProvenanceIssues,
): ExclusiveScriptPhaseOutput {
  const issues = provenanceIssues(companyId, outputAsInventoryRow(output));
  if (issues.length > 0) {
    throw new Error(
      `Accepted Exclusive script provenance is no longer valid for the current model route: ${issues.join(" | ")}`,
    );
  }
  return output;
}

function generatedScriptFromOutput(output: ExclusiveScriptPhaseOutput): GeneratedScript {
  return {
    number: output.script.number,
    angle: output.script.angle,
    script: output.script.script,
    qualityContract: output.contract,
    scriptProvenance: output.provenance,
  };
}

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
  /** Topic-card §5 accept-time stamp; absent/disabled = byte-identical. */
  integrationStyle?: ExclusiveIntegrationStyleConfig;
  deps?: ExclusiveScriptPhaseDeps;
}): Promise<ExclusiveScriptPhaseOutput> {
  const { job } = params;
  const generateScripts = params.deps?.generateScripts ?? generateCompanyScripts;
  const ensureLedger = params.deps?.ensureLedger ?? ensureExclusiveScriptLedgerEntries;
  const provenanceIssues =
    params.deps?.provenanceIssues ?? currentExclusiveScriptProvenanceIssues;
  const sleep = params.deps?.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = params.deps?.now ?? (() => new Date());
  const lockWaitMs = params.deps?.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS;

  await mkdir(params.scriptReceiptsDir, { recursive: true });
  const jobReceiptPath = receiptPath(params.scriptReceiptsDir, job.id);

  // Acquire the shared generation lock: the critical section spans
  // read -> generate -> validate -> accept -> append (A6, A2.2). Recovery
  // also takes this lock so a receipt/job-row-first crash can reconcile the
  // idempotent ledger entry without racing a new ledger snapshot.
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
    const reconcileLedger = async (output: ExclusiveScriptPhaseOutput): Promise<void> => {
      await ensureLedger({
        companyId: job.companyId,
        scripts: [generatedScriptFromOutput(output)],
        variantIdFor: () => output.script.variantId,
      });
    };

    // Idempotence tier 1: the job row already carries an accepted script from
    // a prior attempt. Revalidate its provenance against the current routes
    // and repair a missing ledger append before declaring the phase complete.
    if (job.script && job.contract && job.provenance && job.variantId) {
      const output = assertCurrentProvenance(
        job.companyId,
        { script: job.script, contract: job.contract, provenance: job.provenance },
        provenanceIssues,
      );
      await reconcileLedger(output);
      return output;
    }

    // Idempotence tier 2: a durable local accept receipt exists (crash
    // anywhere after durable accept). Revalidate it, replay the authoritative
    // job-row persist, then reconcile the ledger without another paid request.
    const receiptUnderLock = await readExclusiveSupplyRegularFile(jobReceiptPath)
      .catch((error: unknown) => {
        if (error && typeof error === "object" && "code" in error &&
          (error as { code?: unknown }).code === "ENOENT") {
          return null;
        }
        throw error;
      });
    if (receiptUnderLock !== null) {
      const receipt = parseAcceptReceipt(receiptUnderLock, job.id);
      assertReceiptBinding(receipt, job);
      const output = assertCurrentProvenance(
        job.companyId,
        outputFromReceipt(receipt),
        provenanceIssues,
      );
      await params.persistToJobRow(output);
      await reconcileLedger(output);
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

    let durablyAcceptedOutput: ExclusiveScriptPhaseOutput | null = null;
    const { accepted, rejected } = await generateScripts({
      companyId: job.companyId,
      count: 1,
      startNumber: allocation.number,
      authoringDayKey: job.batchDayKey,
      perJobAuthoring: true,
      ledgerVariantIdFor: (script) => exclusiveVariantId(script.number, script.angle),
      beforeLedgerAppend: async (acceptedScripts) => {
        const acceptedScript = acceptedScripts[0];
        if (!acceptedScript) {
          throw new Error(
            `Script authoring invoked its ledger transaction without an accepted script for job ${job.id}.`,
          );
        }
        // 7/13 authority chain: a dapital/cluely job without a
        // generator-authored contract and current, SHA-bound provenance must
        // never reach either the ledger or render phase.
        if (!acceptedScript.qualityContract ||
          acceptedScript.qualityContract.approved !== true) {
          throw new Error(
            `Accepted script for job ${job.id} is missing an approved quality contract; refusing to queue it for render.`,
          );
        }
        if (!acceptedScript.scriptProvenance) {
          throw new Error(
            `Accepted script for job ${job.id} is missing writer/reviewer provenance; refusing to queue it for render.`,
          );
        }
        // The style stamp lands BEFORE the durable receipt and job-row
        // persist so every consumer of this accept (receipt replays, the
        // render plan and forgeFeatureSync) reads one value.
        // Tier 1/2 replays above deliberately do NOT re-stamp: their accept
        // is already durable and must stay byte-stable across retries.
        const output = stampIntegrationStyle(
          assertCurrentProvenance(
            job.companyId,
            {
              script: {
                number: acceptedScript.number,
                angle: acceptedScript.angle,
                script: acceptedScript.script,
                variantId: exclusiveVariantId(
                  acceptedScript.number,
                  acceptedScript.angle,
                ),
              },
              contract: acceptedScript.qualityContract,
              provenance: acceptedScript.scriptProvenance,
            },
            provenanceIssues,
          ),
          job,
          params.integrationStyle,
        );
        const receipt: AcceptReceipt = {
          version: 1,
          jobId: job.id,
          companyId: job.companyId,
          scriptNumber: output.script.number,
          variantId: output.script.variantId,
          angle: output.script.angle,
          script: output.script.script,
          qualityContract: output.contract,
          scriptProvenance: output.provenance,
          acceptedAt: now().toISOString(),
        };
        // The durable receipt and authoritative job row land before the
        // idempotent ledger append. If either persist rejects, the generator
        // must not burn a ghost hook into the dedup horizon.
        await writeExclusiveSupplyTextAtomic(
          jobReceiptPath,
          JSON.stringify(receipt, null, 2),
          { target: "must-not-exist" },
        );
        await params.persistToJobRow(output);
        durablyAcceptedOutput = output;
      },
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
    if (!durablyAcceptedOutput) {
      throw new Error(
        `Script generator returned an accepted script for job ${job.id} without invoking the required pre-ledger durable-accept hook.`,
      );
    }
    return durablyAcceptedOutput;
  } finally {
    await lock.release();
  }
}
