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

  it("keeps additive alias metadata readable and writable by a rollback v2 release", () => {
    store.upsertRenderArtifact({
      id: "production:rollback-v2-target",
      variantId: "rollback-v2-target",
      pipeline: "production",
      role: "render",
      groupId: "rollback-v2",
      title: "Rollback v2 target",
      filePath: path.join(root, "rollback-v2.mp4"),
      qaStatus: "unscored",
      readyToPost: false,
      repairRound: 0,
    });
    const sqliteModule = (process as unknown as {
      getBuiltinModule?: (id: string) => { DatabaseSync?: new (filename: string) => {
        exec: (sql: string) => void;
        prepare: (sql: string) => {
          get: (...params: unknown[]) => Record<string, unknown> | undefined;
          all: (...params: unknown[]) => Record<string, unknown>[];
        };
        close: () => void;
      } };
    }).getBuiltinModule?.("node:sqlite");
    assert.ok(sqliteModule?.DatabaseSync);
    const database = new sqliteModule.DatabaseSync(process.env.RENDER_ARTIFACT_DB_PATH!);
    assert.equal(database.prepare("PRAGMA user_version").get()?.user_version, 2);
    const columns = new Set(database.prepare(
      "PRAGMA table_info(render_artifact_id_aliases)",
    ).all().map((row) => String(row.name)));
    assert.ok(columns.has("source_fingerprint"));
    assert.ok(columns.has("group_id"));
    assert.ok(columns.has("group_title"));
    assert.equal(
      database.prepare(
        "SELECT COUNT(*) AS count FROM sqlite_schema WHERE name='render_artifact_download_receipts'",
      ).get()?.count,
      1,
    );
    // Exact legacy v2 insert/read column lists must keep working after the
    // new release has installed the nullable extension columns.
    database.exec(`
      INSERT INTO render_artifact_id_aliases (alias_id, artifact_id, created_at)
      VALUES ('legacy-v2-alias', 'production:rollback-v2-target', '2026-01-01T00:00:00.000Z')
    `);
    assert.equal(
      database.prepare(`
        SELECT artifact_id FROM render_artifact_id_aliases WHERE alias_id='legacy-v2-alias'
      `).get()?.artifact_id,
      "production:rollback-v2-target",
    );
    database.close();
    assert.equal(store.getRenderArtifact("legacy-v2-alias")?.id, "production:rollback-v2-target");
    assert.equal(store.getRenderArtifactStoreHealth().schemaVersion, 2);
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

  it("records canonical download receipts without reordering artifacts", () => {
    const canonicalId = "production:download-canonical";
    const aliasId = "production:download-alias";
    const filePath = path.join(root, "download-receipt.mp4");
    store.upsertRenderArtifact({
      id: canonicalId,
      variantId: "download-canonical",
      pipeline: "production",
      role: "render",
      groupId: "download-group",
      title: "Download receipt",
      filePath,
      qaStatus: "unscored",
      readyToPost: false,
      repairRound: 0,
    });
    store.upsertRenderArtifact({
      id: aliasId,
      variantId: "download-alias",
      pipeline: "production",
      role: "render",
      groupId: "download-group",
      title: "Download alias",
      filePath,
      qaStatus: "unscored",
      readyToPost: false,
      repairRound: 0,
    });
    const originalUpdatedAt = store.getRenderArtifact(canonicalId)?.updatedAt;

    store.recordRenderArtifactDownload({
      transferId: "single-transfer",
      artifactIds: [aliasId],
      kind: "single",
      downloadedAt: "2026-07-11T01:00:00.000Z",
    });
    // A retried receipt for the same transfer is idempotent.
    store.recordRenderArtifactDownload({
      transferId: "single-transfer",
      artifactIds: [canonicalId],
      kind: "single",
      downloadedAt: "2026-07-11T01:30:00.000Z",
    });
    store.recordRenderArtifactDownload({
      transferId: "bundle-transfer",
      artifactIds: [canonicalId],
      kind: "bundle",
      downloadedAt: "2026-07-11T02:00:00.000Z",
    });

    const summary = store.getRenderArtifactDownloadSummaries([aliasId]).get(canonicalId);
    assert.equal(summary?.downloadCount, 2);
    assert.equal(summary?.downloadedAt, "2026-07-11T02:00:00.000Z");
    assert.equal(store.getRenderArtifact(canonicalId)?.updatedAt, originalUpdatedAt);
    assert.throws(() => store.recordRenderArtifactDownload({
      transferId: "atomic-failure",
      artifactIds: [canonicalId, "missing-artifact"],
      kind: "bundle",
    }), /not found/);
    assert.equal(store.getRenderArtifactDownloadSummaries([canonicalId]).get(canonicalId)?.downloadCount, 2);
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
