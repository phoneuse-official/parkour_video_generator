import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { exclusiveVariantId } from "../lib/exclusiveBatchWorkbook";
import type { ExclusiveQueueJob } from "../lib/exclusiveJobTypes";
import type { ExclusiveScriptGenerationProvenance } from "../lib/exclusiveScriptProvenance";
import type { ExclusiveVisualContract } from "../lib/exclusiveVisualContract";
import {
  allocateExclusiveScriptNumber,
  runExclusiveScriptPhase,
  type ExclusiveScriptNumberState,
} from "../lib/exclusiveWorkerScriptPhase";

const CONTRACT = { version: "golden-v1", approved: true } as unknown as ExclusiveVisualContract;
const PROVENANCE = {
  version: "exclusive-script-provenance-v1",
} as unknown as ExclusiveScriptGenerationProvenance;

function makeJob(overrides: Partial<ExclusiveQueueJob> = {}): ExclusiveQueueJob {
  return {
    id: "job-1",
    pipeline: "exclusive",
    status: "PROCESSING",
    phase: "Script authoring",
    progress: 5,
    companyId: "dapital",
    variantId: null,
    scriptNumber: null,
    script: null,
    contract: null,
    provenance: null,
    generatePostIntent: false,
    batchDayKey: "2026-07-28",
    workDir: "",
    errorMessage: "",
    createdAt: "2026-07-28T00:00:00.000Z",
    updatedAt: "2026-07-28T00:00:00.000Z",
    ...overrides,
  };
}

function phaseRoot(): { lockRoot: string; statePath: string; receiptsDir: string } {
  const root = path.join(
    tmpdir(),
    `exclusive-script-phase-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  return {
    lockRoot: path.join(root, "locks"),
    statePath: path.join(root, "script-numbers.json"),
    receiptsDir: path.join(root, "receipts"),
  };
}

function fakeGenerate(calls: Array<{ startNumber?: number; perJobAuthoring?: boolean }>) {
  return (async (params: {
    companyId: string;
    count: number;
    startNumber?: number;
    perJobAuthoring?: boolean;
    beforeLedgerAppend?: (accepted: readonly [{
      number: number;
      angle: string;
      script: string;
      qualityContract: ExclusiveVisualContract;
      scriptProvenance: ExclusiveScriptGenerationProvenance;
    }]) => Promise<void>;
  }) => {
    calls.push({ startNumber: params.startNumber, perJobAuthoring: params.perJobAuthoring });
    const accepted = [{
        number: params.startNumber ?? 1,
        angle: "G01 — test angle",
        script: "Stewie: line one.",
        qualityContract: CONTRACT,
        scriptProvenance: PROVENANCE,
      }] as const;
    await params.beforeLedgerAppend?.(accepted);
    return {
      accepted: [...accepted],
      rejected: [],
    };
  }) as never;
}

const TEST_PHASE_DEPS = {
  ensureLedger: async () => undefined,
  provenanceIssues: () => [],
} as const;

describe("script number allocator", () => {
  const emptyState: ExclusiveScriptNumberState = { version: 1, counters: {}, allocations: {} };

  it("starts at the floor and increments per company", () => {
    const first = allocateExclusiveScriptNumber(emptyState, {
      companyId: "dapital",
      jobId: "job-a",
      floor: 500,
    });
    assert.equal(first.number, 500);
    const second = allocateExclusiveScriptNumber(first.state, {
      companyId: "dapital",
      jobId: "job-b",
      floor: 500,
    });
    assert.equal(second.number, 501);
    const otherCompany = allocateExclusiveScriptNumber(second.state, {
      companyId: "cluely",
      jobId: "job-c",
      floor: 1,
    });
    assert.equal(otherCompany.number, 1);
  });

  it("is idempotent per job so retries keep their golden number", () => {
    const first = allocateExclusiveScriptNumber(emptyState, {
      companyId: "dapital",
      jobId: "job-a",
      floor: 1,
    });
    const retry = allocateExclusiveScriptNumber(first.state, {
      companyId: "dapital",
      jobId: "job-a",
      floor: 1,
    });
    assert.equal(retry.number, first.number);
    assert.equal(retry.state, first.state);
  });
});

describe("exclusive script phase", () => {
  it("generates once, persists to the job row, and derives the variantId", async () => {
    const paths = phaseRoot();
    const calls: Array<{ startNumber?: number; perJobAuthoring?: boolean }> = [];
    const persisted: string[] = [];
    const output = await runExclusiveScriptPhase({
      job: makeJob(),
      generationLockRoot: paths.lockRoot,
      scriptNumberStatePath: paths.statePath,
      scriptReceiptsDir: paths.receiptsDir,
      scriptNumberFloor: 42,
      persistToJobRow: async (out) => {
        persisted.push(out.script.variantId);
      },
      deps: { ...TEST_PHASE_DEPS, generateScripts: fakeGenerate(calls) },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.startNumber, 42);
    assert.equal(calls[0]?.perJobAuthoring, true);
    assert.equal(output.script.variantId, exclusiveVariantId(42, "G01 — test angle"));
    assert.deepEqual(persisted, [output.script.variantId]);
    const receiptRaw = await readFile(path.join(paths.receiptsDir, "job-1.json"), "utf8");
    assert.match(receiptRaw, /"variantId": "xlsx-042-g01-test-angle"/);
  });

  it("replays from the accept receipt instead of paying twice (A2.2)", async () => {
    const paths = phaseRoot();
    const calls: Array<{ startNumber?: number }> = [];
    const run = () =>
      runExclusiveScriptPhase({
        job: makeJob(),
        generationLockRoot: paths.lockRoot,
        scriptNumberStatePath: paths.statePath,
        scriptReceiptsDir: paths.receiptsDir,
        scriptNumberFloor: 1,
        persistToJobRow: async () => undefined,
        deps: { ...TEST_PHASE_DEPS, generateScripts: fakeGenerate(calls) },
      });
    const first = await run();
    const second = await run();
    assert.equal(calls.length, 1);
    assert.equal(second.script.variantId, first.script.variantId);
  });

  it("short-circuits when the job row already carries the accepted script", async () => {
    const paths = phaseRoot();
    const calls: Array<{ startNumber?: number }> = [];
    const script = {
      number: 9,
      angle: "G02 — carried",
      script: "Stewie: carried.",
      variantId: exclusiveVariantId(9, "G02 — carried"),
    };
    const output = await runExclusiveScriptPhase({
      job: makeJob({
        script,
        contract: CONTRACT,
        provenance: PROVENANCE,
        variantId: script.variantId,
        scriptNumber: 9,
      }),
      generationLockRoot: paths.lockRoot,
      scriptNumberStatePath: paths.statePath,
      scriptReceiptsDir: paths.receiptsDir,
      scriptNumberFloor: 1,
      persistToJobRow: async () => {
        throw new Error("must not re-persist an already-persisted script");
      },
      deps: { ...TEST_PHASE_DEPS, generateScripts: fakeGenerate(calls) },
    });
    assert.equal(calls.length, 0);
    assert.equal(output.script.variantId, script.variantId);
  });

  it("revalidates carried job-row provenance against the current model routes", async () => {
    const paths = phaseRoot();
    const script = {
      number: 9,
      angle: "G02 — carried",
      script: "Stewie: carried.",
      variantId: exclusiveVariantId(9, "G02 — carried"),
    };
    await assert.rejects(
      runExclusiveScriptPhase({
        job: makeJob({
          script,
          contract: CONTRACT,
          provenance: PROVENANCE,
          variantId: script.variantId,
          scriptNumber: 9,
        }),
        generationLockRoot: paths.lockRoot,
        scriptNumberStatePath: paths.statePath,
        scriptReceiptsDir: paths.receiptsDir,
        scriptNumberFloor: 1,
        persistToJobRow: async () => undefined,
        deps: { ensureLedger: async () => undefined },
      }),
      /provenance is no longer valid/,
    );
  });

  it("revalidates receipt provenance before replaying it to the job row", async () => {
    const paths = phaseRoot();
    const calls: Array<{ startNumber?: number }> = [];
    await runExclusiveScriptPhase({
      job: makeJob(),
      generationLockRoot: paths.lockRoot,
      scriptNumberStatePath: paths.statePath,
      scriptReceiptsDir: paths.receiptsDir,
      scriptNumberFloor: 1,
      persistToJobRow: async () => undefined,
      deps: { ...TEST_PHASE_DEPS, generateScripts: fakeGenerate(calls) },
    });
    await assert.rejects(
      runExclusiveScriptPhase({
        job: makeJob(),
        generationLockRoot: paths.lockRoot,
        scriptNumberStatePath: paths.statePath,
        scriptReceiptsDir: paths.receiptsDir,
        scriptNumberFloor: 1,
        persistToJobRow: async () => undefined,
        deps: { ensureLedger: async () => undefined },
      }),
      /provenance is no longer valid/,
    );
    assert.equal(calls.length, 1);
  });

  it("recovers a durable accept when the following ledger append crashes", async () => {
    const paths = phaseRoot();
    let generationCalls = 0;
    let persistCalls = 0;
    let ledgerRepairs = 0;
    const crashAfterAccept = (async (params: {
      startNumber?: number;
      beforeLedgerAppend?: (accepted: readonly [{
        number: number;
        angle: string;
        script: string;
        qualityContract: ExclusiveVisualContract;
        scriptProvenance: ExclusiveScriptGenerationProvenance;
      }]) => Promise<void>;
    }) => {
      generationCalls += 1;
      const accepted = [{
        number: params.startNumber ?? 1,
        angle: "G01 — crash recovery",
        script: "Stewie: accepted before ledger.",
        qualityContract: CONTRACT,
        scriptProvenance: PROVENANCE,
      }] as const;
      await params.beforeLedgerAppend?.(accepted);
      throw new Error("simulated ledger append crash");
    }) as never;

    await assert.rejects(
      runExclusiveScriptPhase({
        job: makeJob(),
        generationLockRoot: paths.lockRoot,
        scriptNumberStatePath: paths.statePath,
        scriptReceiptsDir: paths.receiptsDir,
        scriptNumberFloor: 1,
        persistToJobRow: async () => {
          persistCalls += 1;
        },
        deps: {
          ...TEST_PHASE_DEPS,
          generateScripts: crashAfterAccept,
        },
      }),
      /simulated ledger append crash/,
    );

    const recovered = await runExclusiveScriptPhase({
      job: makeJob(),
      generationLockRoot: paths.lockRoot,
      scriptNumberStatePath: paths.statePath,
      scriptReceiptsDir: paths.receiptsDir,
      scriptNumberFloor: 1,
      persistToJobRow: async () => {
        persistCalls += 1;
      },
      deps: {
        provenanceIssues: () => [],
        ensureLedger: async () => {
          ledgerRepairs += 1;
        },
        generateScripts: (async () => {
          throw new Error("paid generation must not replay");
        }) as never,
      },
    });

    assert.equal(recovered.script.script, "Stewie: accepted before ledger.");
    assert.equal(generationCalls, 1);
    assert.equal(persistCalls, 2);
    assert.equal(ledgerRepairs, 1);
  });

  it("fails closed when the accepted script lacks contract or provenance (7/13 gate)", async () => {
    const paths = phaseRoot();
    const generateWithoutContract = (async (params: { startNumber?: number }) => ({
      accepted: [{
        number: params.startNumber ?? 1,
        angle: "G01 — test",
        script: "Stewie: line.",
      }],
      rejected: [],
    })) as never;
    await assert.rejects(
      runExclusiveScriptPhase({
        job: makeJob(),
        generationLockRoot: paths.lockRoot,
        scriptNumberStatePath: paths.statePath,
        scriptReceiptsDir: paths.receiptsDir,
        scriptNumberFloor: 1,
        persistToJobRow: async () => undefined,
        deps: { ...TEST_PHASE_DEPS, generateScripts: generateWithoutContract },
      }),
      /quality contract/,
    );
  });

  it("serializes concurrent script phases under the shared generation lock (A6)", async () => {
    const paths = phaseRoot();
    let inCriticalSection = 0;
    let sawOverlap = false;
    const slowGenerate = (async (params: {
      startNumber?: number;
      beforeLedgerAppend?: (accepted: readonly [{
        number: number;
        angle: string;
        script: string;
        qualityContract: ExclusiveVisualContract;
        scriptProvenance: ExclusiveScriptGenerationProvenance;
      }]) => Promise<void>;
    }) => {
      inCriticalSection += 1;
      if (inCriticalSection > 1) sawOverlap = true;
      await new Promise((resolve) => setTimeout(resolve, 50));
      inCriticalSection -= 1;
      const accepted = [{
          number: params.startNumber ?? 1,
          angle: "G01 — test angle",
          script: "Stewie: line one.",
          qualityContract: CONTRACT,
          scriptProvenance: PROVENANCE,
        }] as const;
      await params.beforeLedgerAppend?.(accepted);
      return {
        accepted: [...accepted],
        rejected: [],
      };
    }) as never;
    const run = (jobId: string) =>
      runExclusiveScriptPhase({
        job: makeJob({ id: jobId }),
        generationLockRoot: paths.lockRoot,
        scriptNumberStatePath: paths.statePath,
        scriptReceiptsDir: paths.receiptsDir,
        scriptNumberFloor: 1,
        persistToJobRow: async () => undefined,
        deps: {
          ...TEST_PHASE_DEPS,
          generateScripts: slowGenerate,
          sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
          lockWaitMs: 10_000,
        },
      });
    const [first, second] = await Promise.all([run("job-a"), run("job-b")]);
    assert.equal(sawOverlap, false);
    assert.notEqual(first.script.number, second.script.number);
  });
});
