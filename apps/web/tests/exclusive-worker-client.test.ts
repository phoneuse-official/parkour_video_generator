import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isExclusiveJobAbortedError } from "../lib/exclusiveJobTypes";
import {
  createExclusiveWorkerHttp,
  createThrottledPhaseReporter,
  isConnectionRefusedError,
  parseExclusiveQueueJob,
} from "../lib/exclusiveWorkerClient";

type FetchCall = { url: string; body: Record<string, unknown> };

function fakeFetch(responses: Array<{ status: number; body: unknown }>, calls: FetchCall[]) {
  let index = 0;
  return async (url: string, init: { body?: string }) => {
    calls.push({ url, body: init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {} });
    const response = responses[Math.min(index, responses.length - 1)];
    index += 1;
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      text: async () => JSON.stringify(response.body),
    };
  };
}

const SCRIPT_JSON = {
  number: 12,
  angle: "G03 — test angle",
  script: "Stewie: line one.",
  variantId: "xlsx-012-test-angle",
};

// Shape as served by the python _row_payload: camelCase, parsed JSON values,
// generatePostIntent as a boolean, bare-UTC-day batchDayKey. No variantId or
// scriptNumber fields exist — they derive from the script JSON.
const JOB_ROW = {
  id: "job-1",
  pipeline: "exclusive",
  status: "PROCESSING",
  phase: "Waiting for slot",
  progress: 0,
  companyId: "dapital",
  script: null,
  contract: null,
  provenance: null,
  generatePostIntent: true,
  batchDayKey: "2026-07-27",
  workDir: "",
  errorMessage: "",
  createdAt: "2026-07-27T00:00:00.000Z",
  updatedAt: "2026-07-27T00:00:00.000Z",
};

describe("exclusive worker claim parsing", () => {
  it("projects the python payload including the prior spend-intent flag", () => {
    const job = parseExclusiveQueueJob(JOB_ROW);
    assert.equal(job.id, "job-1");
    assert.equal(job.companyId, "dapital");
    assert.equal(job.batchDayKey, "2026-07-27");
    assert.equal(job.generatePostIntent, true);
    assert.equal(job.script, null);
  });

  it("tolerates snake_case columns and 0/1 intent flags", () => {
    const job = parseExclusiveQueueJob({
      id: "job-2",
      pipeline: "exclusive",
      status: "PROCESSING",
      company_id: "cluely",
      generate_post_intent: 0,
      batch_day_key: "2026-07-27",
    });
    assert.equal(job.companyId, "cluely");
    assert.equal(job.generatePostIntent, false);
  });

  it("derives variantId and scriptNumber from the persisted script JSON", () => {
    const job = parseExclusiveQueueJob({ ...JOB_ROW, script: SCRIPT_JSON });
    assert.equal(job.variantId, "xlsx-012-test-angle");
    assert.equal(job.scriptNumber, 12);
    assert.equal(job.script?.angle, "G03 — test angle");
  });

  it("rejects non-exclusive rows loudly (lane predicate guard, A4)", () => {
    assert.throws(
      () => parseExclusiveQueueJob({ ...JOB_ROW, pipeline: "" }),
      /not on the exclusive pipeline/,
    );
  });

  it("claims on the exclusive lane with the worker token", async () => {
    const calls: FetchCall[] = [];
    const http = createExclusiveWorkerHttp({
      baseUrl: "http://127.0.0.1:8789/",
      workerToken: "token-1",
      workerId: "worker-a",
      fetchImpl: fakeFetch([{ status: 200, body: { ok: true, claimed: true, job: JOB_ROW } }], calls),
    });
    const result = await http.claim();
    assert.equal(result.claimed, true);
    assert.equal(calls[0]?.url, "http://127.0.0.1:8789/api/worker/claim");
    assert.equal(calls[0]?.body.lane, "exclusive");
    assert.equal(calls[0]?.body.workerId, "worker-a");
  });
});

describe("exclusive worker progress channel", () => {
  it("sends persist fields top-level, matching WorkerProgressRequest (A2)", async () => {
    const calls: FetchCall[] = [];
    const http = createExclusiveWorkerHttp({
      baseUrl: "http://127.0.0.1:8789",
      workerToken: "token-1",
      workerId: "worker-a",
      fetchImpl: fakeFetch([{ status: 200, body: { ok: true } }], calls),
    });
    await http.progress("job-1", {
      phase: "Script authoring",
      progress: 10,
      script: SCRIPT_JSON,
      contract: { approved: true } as never,
      provenance: { version: "exclusive-script-provenance-v1" } as never,
      batchDayKey: "2026-07-27",
    });
    const body = calls[0]!.body;
    // Top-level per the pydantic schema — a nested wrapper would be silently
    // dropped and the 200 would falsely ack durability.
    assert.equal(body.exclusive, undefined);
    assert.deepEqual(body.script, SCRIPT_JSON);
    assert.deepEqual(body.contract, { approved: true });
    assert.equal(body.batchDayKey, "2026-07-27");
    assert.equal(body.generatePostIntent, undefined);
  });

  it("sends the spend marker as the top-level generatePostIntent boolean", async () => {
    const calls: FetchCall[] = [];
    const http = createExclusiveWorkerHttp({
      baseUrl: "http://127.0.0.1:8789",
      workerToken: "token-1",
      workerId: "worker-a",
      fetchImpl: fakeFetch([{ status: 200, body: { ok: true } }], calls),
    });
    await http.progress("job-1", {
      phase: "Generating media",
      progress: 20,
      generatePostIntent: true,
    });
    assert.equal(calls[0]!.body.generatePostIntent, true);
    assert.equal(calls[0]!.body.exclusive, undefined);
  });

  it("maps a 409 rejection to the abort signal (stop/pause, A4)", async () => {
    const calls: FetchCall[] = [];
    const http = createExclusiveWorkerHttp({
      baseUrl: "http://127.0.0.1:8789",
      workerToken: "token-1",
      workerId: "worker-a",
      fetchImpl: fakeFetch([{ status: 409, body: { detail: "Job is PAUSED." } }], calls),
    });
    await assert.rejects(
      http.progress("job-1", { phase: "Rendering", progress: 50 }),
      (error: unknown) => isExclusiveJobAbortedError(error),
    );
  });

  it("keeps transient server errors distinct from queue rejections", async () => {
    const http = createExclusiveWorkerHttp({
      baseUrl: "http://127.0.0.1:8789",
      workerToken: "token-1",
      workerId: "worker-a",
      fetchImpl: fakeFetch([{ status: 500, body: { detail: "boom" } }], []),
    });
    await assert.rejects(
      http.progress("job-1", { phase: "Rendering" }),
      (error: unknown) => !isExclusiveJobAbortedError(error),
    );
  });

  it("throttles same-phase posts to >=500ms but always posts phase changes", async () => {
    const posted: Array<{ phase: string; progress?: number }> = [];
    let nowMs = 0;
    const reporter = createThrottledPhaseReporter({
      jobId: "job-1",
      post: async (update) => {
        posted.push({ phase: update.phase, progress: update.progress });
      },
      throttleMs: 500,
      now: () => nowMs,
    });
    await reporter({ phase: "Rendering", progress: 10 });
    nowMs = 100;
    await reporter({ phase: "Rendering", progress: 12 }); // dropped
    nowMs = 700;
    await reporter({ phase: "Rendering", progress: 20 }); // spaced out
    nowMs = 750;
    await reporter({ phase: "Audio mix" }); // phase change posts immediately
    assert.deepEqual(posted, [
      { phase: "Rendering", progress: 10 },
      { phase: "Rendering", progress: 20 },
      { phase: "Audio mix", progress: undefined },
    ]);
  });
});

describe("exclusive worker heartbeat (A3)", () => {
  it("bumps every in-flight job via the per-job heartbeat endpoint", async () => {
    const calls: FetchCall[] = [];
    const http = createExclusiveWorkerHttp({
      baseUrl: "http://127.0.0.1:8789",
      workerToken: "token-1",
      workerId: "worker-a",
      fetchImpl: fakeFetch([{ status: 200, body: { ok: true } }], calls),
    });
    await http.heartbeat(["job-1", "job-2"]);
    assert.deepEqual(
      calls.map((call) => call.url),
      [
        "http://127.0.0.1:8789/api/worker/heartbeat",
        "http://127.0.0.1:8789/api/worker/jobs/job-1/heartbeat",
        "http://127.0.0.1:8789/api/worker/jobs/job-2/heartbeat",
      ],
    );
    // The fleet heartbeat schema has no jobIds field — liveness is per-job.
    assert.equal(calls[0]!.body.jobIds, undefined);
    assert.equal(calls[1]!.body.workerId, "worker-a");
  });

  it("still bumps later jobs when an earlier per-job bump fails", async () => {
    const calls: FetchCall[] = [];
    const http = createExclusiveWorkerHttp({
      baseUrl: "http://127.0.0.1:8789",
      workerToken: "token-1",
      workerId: "worker-a",
      fetchImpl: fakeFetch(
        [
          { status: 200, body: { ok: true } }, // fleet
          { status: 404, body: { detail: "Job not found." } }, // job-1
          { status: 200, body: { ok: true } }, // job-2
        ],
        calls,
      ),
    });
    await assert.rejects(http.heartbeat(["job-1", "job-2"]), /job-1/);
    assert.equal(calls.length, 3);
  });
});

describe("exclusive worker completion (A1)", () => {
  it("posts the server-local finalPath the python side requires", async () => {
    const calls: FetchCall[] = [];
    const http = createExclusiveWorkerHttp({
      baseUrl: "http://127.0.0.1:8789",
      workerToken: "token-1",
      workerId: "worker-a",
      fetchImpl: fakeFetch([{ status: 200, body: { ok: true } }], calls),
    });
    await http.complete("job-1", "Ready to post", "/data/generated/dapital/dapital-xlsx-012.mp4");
    assert.equal(calls[0]?.url, "http://127.0.0.1:8789/api/worker/jobs/job-1/complete");
    assert.equal(calls[0]?.body.finalPath, "/data/generated/dapital/dapital-xlsx-012.mp4");
    assert.equal(calls[0]?.body.phase, "Ready to post");
  });

  it("maps a 409 completion rejection to the abort signal (A4)", async () => {
    const http = createExclusiveWorkerHttp({
      baseUrl: "http://127.0.0.1:8789",
      workerToken: "token-1",
      workerId: "worker-a",
      fetchImpl: fakeFetch([{ status: 409, body: { detail: "Exclusive job is PAUSED." } }], []),
    });
    await assert.rejects(
      http.complete("job-1", "Ready to post", "/data/generated/x.mp4"),
      (error: unknown) => isExclusiveJobAbortedError(error),
    );
  });
});

describe("connection tolerance (A10)", () => {
  it("recognizes ECONNREFUSED wrapped in fetch failure causes", () => {
    const refusal = new Error("fetch failed");
    (refusal as Error & { cause?: unknown }).cause = Object.assign(new Error("connect"), {
      code: "ECONNREFUSED",
    });
    assert.equal(isConnectionRefusedError(refusal), true);
    assert.equal(isConnectionRefusedError(new Error("HTTP 500")), false);
  });
});
