import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import Module from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { internalWorkerProxyHeaders } from "@/lib/workerProxyAccess";

const originalWorkerProxyToken = process.env.WORKER_PROXY_TOKEN;

beforeEach(() => { process.env.WORKER_PROXY_TOKEN = "test-internal-token"; });
afterEach(() => {
  if (originalWorkerProxyToken === undefined) delete process.env.WORKER_PROXY_TOKEN;
  else process.env.WORKER_PROXY_TOKEN = originalWorkerProxyToken;
});

describe("Daily100 production queue", () => {
  it("does not start production work when the POST body is invalid JSON", async () => {
    process.env.GENERATED_DIR = await mkdtemp(path.join(tmpdir(), "parkourforge-production-"));
    const route = await import(`../app/api/production/daily100/route.ts?invalid=${Date.now()}`);

    const response = await route.POST(
      new Request("http://localhost/api/production/daily100", {
        method: "POST",
        headers: internalWorkerProxyHeaders(),
        body: "{",
      }),
    );
    const body = (await response.json()) as { error?: string };

    assert.equal(response.status, 400);
    assert.equal(body.error, "Body must be JSON.");
  });

  it("rejects paused companies before starting production work", async () => {
    process.env.GENERATED_DIR = await mkdtemp(path.join(tmpdir(), "parkourforge-production-"));
    const route = await import(`../app/api/production/daily100/route.ts?paused=${Date.now()}`);

    const response = await route.POST(
      new Request("http://localhost/api/production/daily100", {
        method: "POST",
        headers: internalWorkerProxyHeaders(),
        body: JSON.stringify({ companyId: "levelsfyi" }),
      }),
    );
    const body = (await response.json()) as { error?: string };

    assert.equal(response.status, 400);
    assert.match(body.error ?? "", /active production companies/i);
    assert.match(body.error ?? "", /levelsfyi/i);
  });

  it("keeps the Production API available when sqlite is missing from the local Node runtime", async () => {
    process.env.GENERATED_DIR = await mkdtemp(path.join(tmpdir(), "parkourforge-production-"));
    const originalGetBuiltinModule = process.getBuiltinModule;
    const moduleLoader = Module as unknown as {
      _load: (request: string, parent?: unknown, isMain?: boolean) => unknown;
    };
    const originalLoad = moduleLoader._load;

    Object.defineProperty(process, "getBuiltinModule", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    moduleLoader._load = function patchedLoad(request, parent, isMain) {
      if (request === "node:sqlite") {
        throw new Error("No such built-in module: node:sqlite");
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    try {
      const route = await import(`../app/api/production/daily100/route.ts?nosqlite=${Date.now()}`);
      const response = await route.GET(new Request("http://localhost/api/production/daily100", {
        headers: internalWorkerProxyHeaders(),
      }));
      const body = (await response.json()) as { job?: unknown };

      assert.equal(response.status, 200);
      assert.equal(body.job, null);
    } finally {
      moduleLoader._load = originalLoad;
      Object.defineProperty(process, "getBuiltinModule", {
        value: originalGetBuiltinModule,
        configurable: true,
        writable: true,
      });
    }
  });

  it("shows stop-requested fallback jobs as stopped so a new production run can start", async () => {
    const generatedDir = await mkdtemp(path.join(tmpdir(), "parkourforge-production-"));
    process.env.GENERATED_DIR = generatedDir;
    const { PRODUCTION_JOBS_PATH } = await import("../lib/generatedPaths");
    await mkdir(path.dirname(PRODUCTION_JOBS_PATH), { recursive: true });
    await writeFile(
      PRODUCTION_JOBS_PATH,
      JSON.stringify({
        version: 1,
        jobs: [
          {
            id: "daily-stopped",
            kind: "daily100",
            status: "running",
            companyId: "interviewcoder",
            productionMode: "fast",
            renderQuality: "draft",
            targetVideos: 10,
            batchSize: 5,
            maxBatches: 4,
            scanFirst: true,
            startedAt: "2026-05-29T00:00:00.000Z",
            updatedAt: "2026-05-29T00:01:00.000Z",
            producedCount: 0,
            readyToPostCount: 0,
            viralCandidateCount: 0,
            failedBatchCount: 0,
            currentBatch: 1,
            etaMinutes: null,
            averageRenderMinutes: null,
            bottleneckStage: "scan",
            preparedQueueCount: 0,
            renderQueueCount: 0,
            failureSummary: [],
            lastMessage: "Stop requested.",
            stopRequested: true,
            batches: [],
            recentEvents: [],
            errors: [],
          },
        ],
      }),
    );

    const originalGetBuiltinModule = process.getBuiltinModule;
    const moduleLoader = Module as unknown as {
      _load: (request: string, parent?: unknown, isMain?: boolean) => unknown;
    };
    const originalLoad = moduleLoader._load;
    Object.defineProperty(process, "getBuiltinModule", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    moduleLoader._load = function patchedLoad(request, parent, isMain) {
      if (request === "node:sqlite") {
        throw new Error("No such built-in module: node:sqlite");
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    try {
      const route = await import(`../app/api/production/daily100/route.ts?stopped=${Date.now()}`);
      const response = await route.GET(new Request("http://localhost/api/production/daily100", {
        headers: internalWorkerProxyHeaders(),
      }));
      const body = (await response.json()) as {
        job?: { status?: string; queueDepths?: { source?: number } };
      };

      assert.equal(response.status, 200);
      assert.equal(body.job?.status, "stopped");
      assert.equal(body.job?.queueDepths?.source, 0);
    } finally {
      moduleLoader._load = originalLoad;
      Object.defineProperty(process, "getBuiltinModule", {
        value: originalGetBuiltinModule,
        configurable: true,
        writable: true,
      });
    }
  });

  it("loads sqlite when process.getBuiltinModule is unavailable in bundled route runtimes", async () => {
    process.env.GENERATED_DIR = await mkdtemp(path.join(tmpdir(), "parkourforge-production-"));
    const originalGetBuiltinModule = process.getBuiltinModule;
    Object.defineProperty(process, "getBuiltinModule", {
      value: undefined,
      configurable: true,
      writable: true,
    });

    try {
      const queue = await import(`../lib/productionQueue.ts?bundled=${Date.now()}`);
      const job = queue.createDaily100Job({
        companyId: "interviewcoder",
        productionMode: "fast",
        targetVideos: 1,
        batchSize: 1,
        scanFirst: false,
      });

      assert.equal(job.status, "running");
      assert.equal(job.queueDepths.source, 1);
    } finally {
      Object.defineProperty(process, "getBuiltinModule", {
        value: originalGetBuiltinModule,
        configurable: true,
        writable: true,
      });
    }
  });

  it("creates a queued Daily100 job with source work", async () => {
    process.env.GENERATED_DIR = await mkdtemp(path.join(tmpdir(), "parkourforge-production-"));

    const queue = await import(`../lib/productionQueue.ts?test=${Date.now()}`);
    const job = queue.createDaily100Job({
      companyId: "interviewcoder",
      productionMode: "fast",
      renderQuality: "draft",
      targetVideos: 7,
      batchSize: 3,
      scanFirst: true,
    });

    assert.equal(job.kind, "daily100");
    assert.equal(job.status, "running");
    assert.equal(job.productionMode, "fast");
    assert.equal(job.renderQuality, "draft");
    assert.equal(job.targetVideos, 7);
    assert.equal(job.batchSize, 3);
    assert.equal(job.queueDepths.source, 1);
    assert.equal(queue.getLatestProductionJob()?.id, job.id);

    const stopped = queue.requestStopProductionJob(job.id);
    assert.equal(stopped?.status, "stopped");
  });

  it("persists non-ad growth mode for Daily100 jobs", async () => {
    process.env.GENERATED_DIR = await mkdtemp(path.join(tmpdir(), "parkourforge-production-"));

    const queue = await import(`../lib/productionQueue.ts?growth=${Date.now()}`);
    const job = queue.createDaily100Job({
      companyId: "cluely",
      productionMode: "growth",
      renderQuality: "draft",
      targetVideos: 1,
      batchSize: 1,
      scanFirst: true,
    });

    assert.equal(job.companyId, "cluely");
    assert.equal(job.productionMode, "growth");
    assert.match(job.lastMessage ?? "", /non-ad growth/i);
  });

  it("does not show delayed queued work for stopped sqlite jobs", async () => {
    process.env.GENERATED_DIR = await mkdtemp(path.join(tmpdir(), "parkourforge-production-"));

    const queue = await import(`../lib/productionQueue.ts?stopped-queue=${Date.now()}`);
    const job = queue.createDaily100Job({
      companyId: "interviewcoder",
      productionMode: "fast",
      targetVideos: 3,
      batchSize: 1,
      scanFirst: true,
    });
    queue.requestStopProductionJob(job.id);
    queue.enqueueTask({
      jobId: job.id,
      stage: "script",
      payload: {},
      uniqueKey: `${job.id}:post-stop-script`,
    });

    const stopped = queue.getProductionJob(job.id);
    assert.equal(stopped?.status, "stopped");
    assert.deepEqual(stopped?.queueDepths, {
      source: 0,
      script: 0,
      prepare: 0,
      render: 0,
      repair: 0,
      upload: 0,
    });
  });

  it("cancels running non-render tasks when a sqlite job is stopped", async () => {
    process.env.GENERATED_DIR = await mkdtemp(path.join(tmpdir(), "parkourforge-production-"));

    const queue = await import(`../lib/productionQueue.ts?stop-running=${Date.now()}`);
    const job = queue.createDaily100Job({
      companyId: "interviewcoder",
      productionMode: "fast",
      targetVideos: 3,
      batchSize: 1,
      scanFirst: true,
    });
    const source = queue.claimTask("source", "test-source");
    assert.equal(source?.stage, "source");
    for (const stage of ["script", "prepare", "render", "upload"] as const) {
      queue.enqueueTask({
        jobId: job.id,
        stage,
        payload: {},
        uniqueKey: `${job.id}:${stage}`,
      });
      assert.equal(queue.claimTask(stage, `test-${stage}`)?.stage, stage);
    }

    queue.requestStopProductionJob(job.id);

    const sqlite = process.getBuiltinModule?.("node:sqlite") as
      | { DatabaseSync: new (path: string) => { prepare: (sql: string) => { all: (...params: unknown[]) => unknown[] } } }
      | undefined;
    assert.ok(sqlite);
    const db = new sqlite.DatabaseSync(queue.PRODUCTION_SQLITE_PATH);
    const rows = db.prepare(`
      SELECT stage, status
      FROM production_tasks
      WHERE job_id = ?
      ORDER BY stage
    `).all(job.id) as Array<{ stage: string; status: string }>;
    const statuses = new Map(rows.map((row) => [row.stage, row.status]));

    assert.equal(statuses.get("source"), "cancelled");
    assert.equal(statuses.get("script"), "cancelled");
    assert.equal(statuses.get("prepare"), "cancelled");
    assert.equal(statuses.get("render"), "running");
    assert.equal(statuses.get("upload"), "cancelled");
  });
});
