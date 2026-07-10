import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const root = mkdtempSync(path.join(os.tmpdir(), "parkourforge-artifacts-"));
process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "artifacts.sqlite");
let store: typeof import("../lib/renderArtifactStore");

before(async () => {
  store = await import("../lib/renderArtifactStore");
});

after(() => {
  store.closeRenderArtifactStoreForTests();
  rmSync(root, { recursive: true, force: true });
});

function report(overrides: Record<string, unknown> = {}) {
  return {
    status: "completed" as const,
    decision: "pass" as const,
    publishScore: 92,
    summary: "ready",
    issues: [],
    checks: {
      hookClearIn2s: true,
      scriptMatchesVisuals: true,
      captionsReadable: true,
      ctaVisible: true,
      brandSafe: true,
      musicNotOverpowering: true,
      backgroundNotDistracting: true,
      looksPublishReady: true,
    },
    ...overrides,
  };
}

describe("render artifact publish invariants", () => {
  it("migrates to the current schema and reports a healthy registry", () => {
    const health = store.getRenderArtifactStoreHealth();
    assert.equal(health.ok, true);
    assert.equal(health.schemaVersion, store.RENDER_ARTIFACT_SCHEMA_VERSION);
    assert.deepEqual(health.integrity, ["ok"]);
  });

  it("only passes a completed, high-scoring, publish-ready report", () => {
    assert.equal(store.evaluatePublishGate(report()).readyToPost, true);
    assert.equal(store.evaluatePublishGate(report({ decision: "repair" })).readyToPost, false);
    assert.equal(store.evaluatePublishGate(report({ publishScore: 84 })).readyToPost, false);
    assert.equal(store.evaluatePublishGate(report({ checks: { ...report().checks, looksPublishReady: false } })).readyToPost, false);
    assert.equal(store.evaluatePublishGate({ status: "not_run", reason: "budget", issues: [] }).status, "unscored");
  });

  it("rejects any attempt to persist repair as readyToPost", () => {
    assert.throws(() => store.upsertRenderArtifact({
      id: "bad",
      variantId: "bad",
      pipeline: "production",
      role: "render",
      groupId: "daily-1",
      title: "bad",
      filePath: "/tmp/bad.mp4",
      qaStatus: "repair",
      gateScore: 90,
      readyToPost: true,
      repairRound: 0,
    }), /Invariant violation/);
  });

  it("records gate state and keeps superseded originals non-publishable", () => {
    store.upsertRenderArtifact({
      id: "production:one",
      variantId: "one",
      pipeline: "production",
      role: "render",
      groupId: "daily-1",
      title: "One",
      filePath: "/tmp/one.mp4",
      qaStatus: "gate_running",
      readyToPost: false,
      repairRound: 0,
    });
    const passed = store.recordArtifactGate({ artifactId: "production:one", report: report() });
    assert.equal(passed.qaStatus, "pass");
    assert.equal(passed.readyToPost, true);
    assert.equal(store.markArtifactSuperseded("production:one", "production:one-repair1")?.readyToPost, false);
  });

  it("does not refresh updatedAt for a byte-for-byte no-op upsert", () => {
    const input = {
      id: "production:noop",
      variantId: "noop",
      pipeline: "production" as const,
      role: "render" as const,
      groupId: "daily-noop",
      title: "No-op",
      filePath: path.join(root, "noop.mp4"),
      qaStatus: "unscored" as const,
      readyToPost: false,
      repairRound: 0,
    };
    store.upsertRenderArtifact(input);
    const sqliteModule = (process as unknown as {
      getBuiltinModule?: (id: string) => { DatabaseSync?: new (filename: string) => {
        exec: (sql: string) => void;
        close: () => void;
      } };
    }).getBuiltinModule?.("node:sqlite");
    assert.ok(sqliteModule?.DatabaseSync);
    const database = new sqliteModule.DatabaseSync(process.env.RENDER_ARTIFACT_DB_PATH!);
    database.exec("UPDATE render_artifacts SET updated_at='2026-01-01T00:00:00.000Z' WHERE id='production:noop'");
    database.close();

    store.upsertRenderArtifact(input);
    assert.equal(store.getRenderArtifact(input.id)?.updatedAt, "2026-01-01T00:00:00.000Z");
  });

  it("aliases runtime semantic IDs to an existing path without duplicating the artifact", () => {
    const filePath = path.join(root, "compatible-id.mp4");
    store.upsertRenderArtifact({
      id: "production:path-hash",
      variantId: "compatible-id",
      companyId: "cluely",
      pipeline: "production",
      role: "render",
      groupId: "daily-compatible",
      title: "Historical title",
      filePath,
      qaStatus: "unscored",
      readyToPost: false,
      repairRound: 0,
      metadata: { reconciliation: true },
    });
    const runtime = store.upsertRenderArtifact({
      id: "production:job:semantic-id",
      variantId: "compatible-id",
      companyId: "cluely",
      pipeline: "production",
      role: "repair",
      parentArtifactId: "production:job:parent",
      groupId: "daily-compatible",
      title: "Runtime title",
      filePath,
      qaStatus: "repair",
      gateScore: 72,
      readyToPost: false,
      repairRound: 1,
      metadata: { runtime: true },
    });

    assert.equal(runtime.id, "production:path-hash");
    assert.equal(store.getRenderArtifact("production:job:semantic-id")?.id, "production:path-hash");
    assert.equal(store.getRenderArtifact("production:job:semantic-id")?.parentArtifactId, "production:job:parent");
    assert.equal(store.listRenderArtifacts({ groupId: "daily-compatible" }).length, 1);
    assert.deepEqual(
      store.listRenderArtifactsByVariant("CLUELY", "COMPATIBLE-ID").map((item) => item.id),
      ["production:path-hash"],
    );
    assert.deepEqual(store.listRenderArtifactsByVariant("cluely", "compatible%"), []);
  });

  it("enforces migrated constraints and round-trips composite cursors", () => {
    const artifact = store.getRenderArtifact("production:noop");
    assert.ok(artifact);
    const cursor = store.encodeRenderArtifactCursor(artifact);
    assert.deepEqual(store.decodeRenderArtifactCursor(cursor), {
      updatedAt: artifact.updatedAt,
      id: artifact.id,
    });
    assert.deepEqual(store.decodeRenderArtifactCursor(artifact.updatedAt), { updatedAt: artifact.updatedAt });

    const sqliteModule = (process as unknown as {
      getBuiltinModule?: (id: string) => { DatabaseSync?: new (filename: string) => {
        exec: (sql: string) => void;
        close: () => void;
      } };
    }).getBuiltinModule?.("node:sqlite");
    assert.ok(sqliteModule?.DatabaseSync);
    const database = new sqliteModule.DatabaseSync(process.env.RENDER_ARTIFACT_DB_PATH!);
    assert.throws(
      () => database.exec("UPDATE render_artifacts SET pipeline='invalid' WHERE id='production:noop'"),
      /invalid pipeline/,
    );
    database.close();
    assert.equal(store.getRenderArtifactStoreHealth().ok, true);
  });
});
