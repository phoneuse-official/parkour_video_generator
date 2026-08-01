import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ExclusiveJobAbortedError,
  type ExclusiveQueueJob,
  type RenderOneExclusiveVideoInput,
  type RenderOneExclusiveVideoResult,
} from "../lib/exclusiveJobTypes";
import type { ExclusiveScriptGenerationProvenance } from "../lib/exclusiveScriptProvenance";
import type { ExclusiveVisualContract } from "../lib/exclusiveVisualContract";
import type { ExclusiveWorkerHttp, ExclusiveProgressPost } from "../lib/exclusiveWorkerClient";
import {
  createExclusiveRenderLeasePool,
  createExclusiveWorkerDaemon,
  processExclusiveJob,
  type ExclusiveJobContext,
} from "../lib/exclusiveWorkerDaemon";

const CONTRACT = { version: "golden-v1", approved: true } as unknown as ExclusiveVisualContract;
const PROVENANCE = {
  version: "exclusive-script-provenance-v1",
} as unknown as ExclusiveScriptGenerationProvenance;
const SCRIPT = {
  number: 7,
  angle: "G01 — test angle",
  script: "Stewie: line one.",
  variantId: "xlsx-007-test-angle",
};
const OUTPUT_PATH = "/data/generated/dapital/dapital-xlsx-007-test-angle.mp4";

function makeJob(overrides: Partial<ExclusiveQueueJob> = {}): ExclusiveQueueJob {
  return {
    id: "job-1",
    pipeline: "exclusive",
    status: "PROCESSING",
    phase: "Waiting for slot",
    progress: 0,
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

type Recorded = {
  progress: Array<{ jobId: string; post: ExclusiveProgressPost }>;
  completed: Array<{ jobId: string; phase: string; finalPath: string }>;
  failed: Array<{ jobId: string; phase: string; error: string }>;
};

function makeHttp(recorded: Recorded, overrides: Partial<ExclusiveWorkerHttp> = {}): ExclusiveWorkerHttp {
  return {
    claim: async () => ({ claimed: false }),
    progress: async (jobId, post) => {
      recorded.progress.push({ jobId, post });
    },
    heartbeat: async () => undefined,
    complete: async (jobId, phase, finalPath) => {
      recorded.completed.push({ jobId, phase, finalPath });
    },
    fail: async (jobId, phase, error) => {
      recorded.failed.push({ jobId, phase, error });
    },
    ...overrides,
  };
}

function makeContext(
  recorded: Recorded,
  params: {
    http?: ExclusiveWorkerHttp;
    renderOne?: (input: RenderOneExclusiveVideoInput) => Promise<RenderOneExclusiveVideoResult>;
    speedMode?: boolean;
    renderInputs?: RenderOneExclusiveVideoInput[];
    scriptPhaseCalls?: number[];
  },
): ExclusiveJobContext {
  return {
    config: {
      concurrency: 3,
      claimIntervalMs: 1,
      heartbeatIntervalMs: 60_000,
      progressThrottleMs: 500,
      generatedDir: "/data/generated",
      speedMode: params.speedMode ?? false,
    },
    http: params.http ?? makeHttp(recorded),
    renderOne: params.renderOne ?? (async (input) => {
      params.renderInputs?.push(input);
      return {
        number: SCRIPT.number,
        variantId: SCRIPT.variantId,
        status: "done",
        publishReady: true,
        outputPath: OUTPUT_PATH,
      };
    }),
    runScriptPhase: async ({ persistToJobRow }) => {
      params.scriptPhaseCalls?.push(1);
      const output = { script: SCRIPT, contract: CONTRACT, provenance: PROVENANCE };
      await persistToJobRow(output);
      return output;
    },
    waitForRenderAdmission: async () => undefined,
    makeWorkDir: async () => "/tmp/cli-render-batch-test",
    cleanupWorkDir: async () => undefined,
    log: () => undefined,
  };
}

describe("processExclusiveJob orchestration", () => {
  it("persists the spend-intent marker at the pre-POST hook (A2.1)", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    const renderInputs: RenderOneExclusiveVideoInput[] = [];
    let markerPostedBeforePost = false;
    const ctx = makeContext(recorded, {
      renderInputs,
      renderOne: async (input) => {
        renderInputs.push(input);
        assert.equal(
          recorded.progress.some((entry) => entry.post.generatePostIntent),
          false,
          "no marker may exist before the pre-POST hook runs",
        );
        await input.onBeforeGeneratePost?.();
        markerPostedBeforePost = recorded.progress.some(
          (entry) => entry.post.generatePostIntent === true,
        );
        return {
          number: 7,
          variantId: SCRIPT.variantId,
          status: "done",
          publishReady: true,
          outputPath: OUTPUT_PATH,
        };
      },
    });
    await processExclusiveJob(makeJob(), ctx);
    assert.equal(markerPostedBeforePost, true);
    assert.equal(renderInputs[0]?.resumeWithPriorSpendIntent, false);
    assert.equal(renderInputs[0]?.generatedDir, "/data/generated");
    assert.equal(renderInputs[0]?.speedMode, false);
    // Bare day on the job row, company-scoped composite on artifacts (Q5).
    assert.equal(renderInputs[0]?.batchKey, "dapital:queue:2026-07-28");
    assert.deepEqual(recorded.completed, [
      { jobId: "job-1", phase: "Ready to post", finalPath: OUTPUT_PATH },
    ]);
    assert.equal(recorded.failed.length, 0);
  });

  it("persists script/contract/provenance top-level with the bare day key (A2.2)", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    const ctx = makeContext(recorded, {});
    await processExclusiveJob(makeJob(), ctx);
    const persist = recorded.progress.find((entry) => entry.post.script);
    assert.ok(persist, "the script phase must persist through the progress channel");
    assert.deepEqual(persist!.post.script, SCRIPT);
    assert.deepEqual(persist!.post.contract, CONTRACT);
    assert.deepEqual(persist!.post.provenance, PROVENANCE);
    assert.equal(persist!.post.batchDayKey, "2026-07-28");
  });

  it("stamps a fresh UTC day key when the claim carried none (Q5)", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    const renderInputs: RenderOneExclusiveVideoInput[] = [];
    const ctx = makeContext(recorded, { renderInputs });
    await processExclusiveJob(makeJob({ batchDayKey: "" }), ctx);
    const today = new Date().toISOString().slice(0, 10);
    const claimedPost = recorded.progress.find((entry) => entry.post.phase === "Worker claimed");
    assert.equal(claimedPost?.post.batchDayKey, today);
    assert.equal(renderInputs[0]?.batchKey, `dapital:queue:${today}`);
  });

  it("resumes a marker-bearing job fail-closed: resume flag set, new POST refused (A2.3)", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    const renderInputs: RenderOneExclusiveVideoInput[] = [];
    const ctx = makeContext(recorded, {
      renderInputs,
      renderOne: async (input) => {
        renderInputs.push(input);
        // Defense in depth: even a misbehaving render module cannot POST
        // again — the hook itself refuses when a prior marker exists.
        await assert.rejects(
          () => input.onBeforeGeneratePost!(),
          /prior attempt/,
        );
        return {
          number: 7,
          variantId: SCRIPT.variantId,
          status: "cached",
          publishReady: true,
          outputPath: OUTPUT_PATH,
        };
      },
    });
    await processExclusiveJob(makeJob({ generatePostIntent: true }), ctx);
    assert.equal(renderInputs[0]?.resumeWithPriorSpendIntent, true);
    const newMarkers = recorded.progress.filter(
      (entry) => entry.post.generatePostIntent === true,
    );
    assert.equal(newMarkers.length, 0);
  });

  it("reports a failed render via /fail for human retry (A3)", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    const ctx = makeContext(recorded, {
      renderOne: async () => ({
        number: 7,
        variantId: SCRIPT.variantId,
        status: "failed",
        error: "TL gate outage",
      }),
    });
    await processExclusiveJob(makeJob(), ctx);
    assert.equal(recorded.completed.length, 0);
    assert.equal(recorded.failed.length, 1);
    assert.match(recorded.failed[0]!.error, /TL gate outage/);
  });

  it("always releases the whole-box render lease when rendering throws", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    let acquired = 0;
    let released = 0;
    const ctx = makeContext(recorded, {
      renderOne: async (input) => {
        await input.onPhase?.({ phase: "Rendering", progress: 60 });
        throw new Error("render exploded");
      },
    });
    ctx.acquireRenderLease = async () => {
      acquired += 1;
      return () => {
        released += 1;
      };
    };

    await processExclusiveJob(makeJob(), ctx);
    assert.equal(acquired, 1);
    assert.equal(released, 1);
    assert.equal(recorded.failed.length, 1);
    assert.match(recorded.failed[0]!.error, /render exploded/);
  });

  it("fails instead of completing when a done result lost its output path (A1)", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    const ctx = makeContext(recorded, {
      renderOne: async () => ({
        number: 7,
        variantId: SCRIPT.variantId,
        status: "done",
        publishReady: true,
      }),
    });
    await processExclusiveJob(makeJob(), ctx);
    assert.equal(recorded.completed.length, 0);
    assert.equal(recorded.failed.length, 1);
    assert.match(recorded.failed[0]!.error, /without an output path/);
  });

  it("unwinds silently on a queue abort without posting /fail (A4)", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    const http = makeHttp(recorded, {
      progress: async (jobId) => {
        throw new ExclusiveJobAbortedError(jobId, "Job is PAUSED.");
      },
    });
    const ctx = makeContext(recorded, { http });
    await processExclusiveJob(makeJob(), ctx);
    assert.equal(recorded.failed.length, 0);
    assert.equal(recorded.completed.length, 0);
  });

  it("completes as Delivered unscored in speed mode (§4.4)", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    const ctx = makeContext(recorded, { speedMode: true });
    await processExclusiveJob(makeJob(), ctx);
    assert.deepEqual(recorded.completed, [
      { jobId: "job-1", phase: "Delivered unscored", finalPath: OUTPUT_PATH },
    ]);
  });

  it("skips regeneration when the job row already carries the script", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    const renderInputs: RenderOneExclusiveVideoInput[] = [];
    const ctx = makeContext(recorded, { renderInputs });
    // A job row that already carries script/contract/provenance short-circuits
    // inside runExclusiveScriptPhase; here we assert the daemon still renders
    // with the persisted identity rather than a fresh allocation.
    await processExclusiveJob(
      makeJob({
        script: SCRIPT,
        contract: CONTRACT,
        provenance: PROVENANCE,
        variantId: SCRIPT.variantId,
        scriptNumber: SCRIPT.number,
      }),
      ctx,
    );
    assert.equal(renderInputs[0]?.script.variantId, SCRIPT.variantId);
  });
});

describe("exclusive whole-box render lease", () => {
  it("keeps media work concurrent but admits render phases FIFO one at a time", async () => {
    const pool = createExclusiveRenderLeasePool(1);
    const firstRelease = await pool.acquire(async () => {
      assert.fail("the first render must not wait");
    });
    let secondAdmitted = false;
    let waitingReason = "";
    const second = pool.acquire(async (reason) => {
      waitingReason = reason;
    }).then((release) => {
      secondAdmitted = true;
      return release;
    });

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(secondAdmitted, false);
    assert.equal(pool.activeCount(), 1);
    assert.equal(pool.waitingCount(), 1);
    assert.match(waitingReason, /1\/1/);

    firstRelease();
    const secondRelease = await second;
    assert.equal(secondAdmitted, true);
    assert.equal(pool.activeCount(), 1);
    assert.equal(pool.waitingCount(), 0);
    secondRelease();
    secondRelease();
    assert.equal(pool.activeCount(), 0, "release must be idempotent");
  });
});

describe("exclusive worker daemon claim loop", () => {
  it("tolerates connection refusals and keeps polling (A10)", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    let claims = 0;
    const refusal = Object.assign(new Error("fetch failed"), {
      cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
    });
    const http = makeHttp(recorded, {
      claim: async () => {
        claims += 1;
        throw refusal;
      },
    });
    const daemonRef: { stop?: () => void } = {};
    const daemon = createExclusiveWorkerDaemon(
      {
        concurrency: 1,
        claimIntervalMs: 1,
        heartbeatIntervalMs: 60_000,
        progressThrottleMs: 500,
        generatedDir: "/data/generated",
        speedMode: false,
      },
      {
        http,
        renderOne: async () => ({ number: 1, variantId: "v", status: "done" }),
        runScriptPhase: async () => {
          throw new Error("unused");
        },
        waitForRenderAdmission: async () => undefined,
        checkClaimAdmission: async () => ({ ok: true }),
        makeWorkDir: async () => "/tmp/cli-render-batch-test",
        cleanupWorkDir: async () => undefined,
        log: () => undefined,
        sleep: async () => {
          if (claims >= 3) daemonRef.stop?.();
        },
      },
    );
    daemonRef.stop = daemon.stop;
    await daemon.run();
    assert.ok(claims >= 3);
  });

  it("does not claim while the host gate fails closed (§4.6)", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    let claims = 0;
    let gateChecks = 0;
    const http = makeHttp(recorded, {
      claim: async () => {
        claims += 1;
        return { claimed: false };
      },
    });
    const daemonRef: { stop?: () => void } = {};
    const daemon = createExclusiveWorkerDaemon(
      {
        concurrency: 1,
        claimIntervalMs: 1,
        heartbeatIntervalMs: 60_000,
        progressThrottleMs: 500,
        generatedDir: "/data/generated",
        speedMode: false,
      },
      {
        http,
        renderOne: async () => ({ number: 1, variantId: "v", status: "done" }),
        runScriptPhase: async () => {
          throw new Error("unused");
        },
        waitForRenderAdmission: async () => undefined,
        checkClaimAdmission: async () => {
          gateChecks += 1;
          return { ok: false, reason: "disk used 90% > 82%" };
        },
        makeWorkDir: async () => "/tmp/cli-render-batch-test",
        cleanupWorkDir: async () => undefined,
        log: () => undefined,
        sleep: async () => {
          if (gateChecks >= 3) daemonRef.stop?.();
        },
      },
    );
    daemonRef.stop = daemon.stop;
    await daemon.run();
    assert.ok(gateChecks >= 3);
    assert.equal(claims, 0);
  });

  it("never starts a second concurrent attempt of an in-flight job (A3)", async () => {
    const recorded: Recorded = { progress: [], completed: [], failed: [] };
    let starts = 0;
    let claims = 0;
    let releaseRender: (() => void) | undefined;
    const rendering = new Promise<void>((resolve) => {
      releaseRender = resolve;
    });
    const http = makeHttp(recorded, {
      // The queue keeps handing back the same job (requeue race).
      claim: async () => {
        claims += 1;
        return { claimed: true, job: makeJob() };
      },
    });
    const daemonRef: { stop?: () => void } = {};
    const daemon = createExclusiveWorkerDaemon(
      {
        concurrency: 3,
        claimIntervalMs: 1,
        heartbeatIntervalMs: 60_000,
        progressThrottleMs: 500,
        generatedDir: "/data/generated",
        speedMode: false,
      },
      {
        http,
        renderOne: async () => {
          starts += 1;
          await rendering;
          return {
            number: 7,
            variantId: SCRIPT.variantId,
            status: "done",
            publishReady: true,
            outputPath: OUTPUT_PATH,
          };
        },
        runScriptPhase: async ({ persistToJobRow }) => {
          const output = { script: SCRIPT, contract: CONTRACT, provenance: PROVENANCE };
          await persistToJobRow(output);
          return output;
        },
        waitForRenderAdmission: async () => undefined,
        checkClaimAdmission: async () => ({ ok: true }),
        makeWorkDir: async () => "/tmp/cli-render-batch-test",
        cleanupWorkDir: async () => undefined,
        log: () => undefined,
        sleep: async () => {
          if (claims >= 4) {
            daemonRef.stop?.();
            releaseRender?.();
          }
        },
      },
    );
    daemonRef.stop = daemon.stop;
    await daemon.run();
    assert.ok(claims >= 4);
    assert.equal(starts, 1);
  });
});
