import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const root = mkdtempSync(path.join(os.tmpdir(), "parkourforge-artifacts-"));
const CONTRACT_DIGEST = "a".repeat(64);
const originalEnvironment = {
  GENERATED_DIR: process.env.GENERATED_DIR,
  DAPITAL_RENDER_DIR: process.env.DAPITAL_RENDER_DIR,
  CLUELY_RENDER_DIR: process.env.CLUELY_RENDER_DIR,
  RENDER_ARTIFACT_DB_PATH: process.env.RENDER_ARTIFACT_DB_PATH,
};
process.env.GENERATED_DIR = root;
process.env.DAPITAL_RENDER_DIR = root;
process.env.CLUELY_RENDER_DIR = root;
process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "artifacts.sqlite");
let store: typeof import("../lib/renderArtifactStore");

before(async () => {
  store = await import("../lib/renderArtifactStore");
});

after(() => {
  store.closeRenderArtifactStoreForTests();
  rmSync(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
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

function forcePersistedReady(id: string): void {
  const sqliteModule = (process as unknown as {
    getBuiltinModule?: (name: string) => {
      DatabaseSync?: new (filename: string) => {
        prepare: (sql: string) => { run: (...params: unknown[]) => unknown };
        close: () => void;
      };
    };
  }).getBuiltinModule?.("node:sqlite");
  assert.ok(sqliteModule?.DatabaseSync);
  const database = new sqliteModule.DatabaseSync(process.env.RENDER_ARTIFACT_DB_PATH!);
  database.prepare("UPDATE render_artifacts SET ready_to_post=1 WHERE id=?").run(id);
  database.close();
}

describe("render artifact publish invariants", () => {
  it("migrates to the current schema and reports a healthy registry", () => {
    const health = store.getRenderArtifactStoreHealth();
    assert.equal(health.ok, true);
    assert.equal(health.schemaVersion, store.RENDER_ARTIFACT_SCHEMA_VERSION);
    assert.deepEqual(health.integrity, ["ok"]);
  });

  it("finds Remix artifacts by parent job metadata", () => {
    store.upsertRenderArtifact({
      id: "remix:searchable-parent",
      variantId: "searchable-parent-v1",
      pipeline: "remix",
      role: "variant",
      groupId: "remix:publishing-pack:test",
      title: "Unrelated visible title",
      filePath: path.join(root, "searchable-parent.mp4"),
      qaStatus: "unscored",
      readyToPost: false,
      repairRound: 0,
      metadata: { workerParentJobId: "job_parent_lookup_123" },
    });
    assert.deepEqual(
      store.listRenderArtifacts({ query: "job_parent_lookup_123" }).map((artifact) => artifact.id),
      ["remix:searchable-parent"],
    );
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

  it("does not let a stale ready receipt consume inventory after its MP4 disappears", () => {
    const filePath = path.join(root, "dapital-materialized-ready.mp4");
    writeFileSync(filePath, "materialized-video");
    store.upsertRenderArtifact({
      id: "exclusive:materialized-ready",
      variantId: "materialized-ready",
      companyId: "dapital",
      pipeline: "exclusive",
      role: "render",
      groupId: "exclusive:dapital",
      title: "Materialized ready",
      filePath,
      qaStatus: "pass",
      gateScore: 92,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 0,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });

    assert.deepEqual(
      store.listReadyRenderArtifactVariantIds("dapital"),
      ["materialized-ready"],
    );
    assert.equal(store.listReadyRenderArtifactsForCompany("dapital").length, 1);

    rmSync(filePath);
    assert.deepEqual(store.listReadyRenderArtifactVariantIds("dapital"), []);
    assert.deepEqual(store.listReadyRenderArtifactsForCompany("dapital"), []);
  });

  it("consumes only a fully validated ready repair lineage for inventory", () => {
    const baseId = "exclusive:dapital:repair-lineage-base";
    const baseVariant = "xlsx-410-repair-lineage";
    const repairId = `${baseId}-repair1`;
    const repairVariant = `${baseVariant}-repair1`;
    const repairPath = path.join(root, `dapital-${repairVariant}.mp4`);
    writeFileSync(repairPath, "authoritative-ready-repair");
    store.upsertRenderArtifact({
      id: baseId,
      variantId: baseVariant,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "render",
      groupId: "exclusive:dapital",
      title: "Repair lineage source",
      filePath: path.join(root, `${baseVariant}.quarantined.mp4`),
      qaStatus: "repair",
      gateScore: 70,
      readyToPost: false,
      repairRound: 0,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });
    store.upsertRenderArtifact({
      id: repairId,
      variantId: repairVariant,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "repair",
      parentArtifactId: baseId,
      groupId: "exclusive:dapital",
      title: "Ready repair",
      filePath: repairPath,
      qaStatus: "pass",
      gateScore: 93,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 1,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });
    store.markArtifactSuperseded(baseId, repairId);

    const missingBaseId = "exclusive:dapital:missing-repair-base";
    const missingBaseVariant = "xlsx-411-missing-repair";
    const missingRepairId = `${missingBaseId}-repair1`;
    const missingRepairVariant = `${missingBaseVariant}-repair1`;
    store.upsertRenderArtifact({
      id: missingBaseId,
      variantId: missingBaseVariant,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "render",
      groupId: "exclusive:dapital",
      title: "Missing repair source",
      filePath: path.join(root, `${missingBaseVariant}.mp4`),
      qaStatus: "repair",
      gateScore: 70,
      readyToPost: false,
      repairRound: 0,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });
    store.upsertRenderArtifact({
      id: missingRepairId,
      variantId: missingRepairVariant,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "repair",
      parentArtifactId: missingBaseId,
      groupId: "exclusive:dapital",
      title: "Missing ready repair bytes",
      filePath: path.join(root, `dapital-${missingRepairVariant}.mp4`),
      qaStatus: "pass",
      gateScore: 93,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 1,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });
    store.markArtifactSuperseded(missingBaseId, missingRepairId);

    const contractlessBaseId = "exclusive:dapital:contractless-repair-base";
    const contractlessBaseVariant = "xlsx-412-contractless-repair";
    const contractlessRepairId = `${contractlessBaseId}-repair1`;
    const contractlessRepairVariant = `${contractlessBaseVariant}-repair1`;
    const contractlessRepairPath = path.join(root, `dapital-${contractlessRepairVariant}.mp4`);
    writeFileSync(contractlessRepairPath, "contractless-ready-bit");
    store.upsertRenderArtifact({
      id: contractlessBaseId,
      variantId: contractlessBaseVariant,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "render",
      groupId: "exclusive:dapital",
      title: "Contractless source",
      filePath: path.join(root, `${contractlessBaseVariant}.mp4`),
      qaStatus: "repair",
      gateScore: 70,
      readyToPost: false,
      repairRound: 0,
    });
    store.upsertRenderArtifact({
      id: contractlessRepairId,
      variantId: contractlessRepairVariant,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "repair",
      parentArtifactId: contractlessBaseId,
      groupId: "exclusive:dapital",
      title: "Contractless legacy repair",
      filePath: contractlessRepairPath,
      qaStatus: "pass",
      gateScore: 93,
      gateDecision: "pass",
      readyToPost: false,
      repairRound: 1,
    });
    store.markArtifactSuperseded(contractlessBaseId, contractlessRepairId);
    forcePersistedReady(contractlessRepairId);

    const foreignBaseId = "exclusive:cluely:foreign-parent";
    const foreignBaseVariant = "xlsx-413-foreign-parent";
    const foreignRepairId = "exclusive:dapital:foreign-parent-repair1";
    const foreignRepairVariant = `${foreignBaseVariant}-repair1`;
    const foreignRepairPath = path.join(root, `dapital-${foreignRepairVariant}.mp4`);
    writeFileSync(foreignRepairPath, "cross-company-ready-repair");
    store.upsertRenderArtifact({
      id: foreignBaseId,
      variantId: foreignBaseVariant,
      companyId: "cluely",
      pipeline: "exclusive",
      role: "render",
      groupId: "exclusive:cluely",
      title: "Foreign parent",
      filePath: path.join(root, `${foreignBaseVariant}.mp4`),
      qaStatus: "repair",
      gateScore: 70,
      readyToPost: false,
      repairRound: 0,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });
    store.upsertRenderArtifact({
      id: foreignRepairId,
      variantId: foreignRepairVariant,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "repair",
      parentArtifactId: foreignBaseId,
      groupId: "exclusive:dapital",
      title: "Cross-company repair",
      filePath: foreignRepairPath,
      qaStatus: "pass",
      gateScore: 93,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 1,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });
    store.markArtifactSuperseded(foreignBaseId, foreignRepairId);

    const cycleAId = "exclusive:dapital:cycle-repair2";
    const cycleBId = "exclusive:dapital:cycle-repair1";
    const cycleBaseVariant = "xlsx-414-cycle";
    const cycleAPath = path.join(root, `dapital-${cycleBaseVariant}-repair1-repair2.mp4`);
    writeFileSync(cycleAPath, "cyclic-ready-repair");
    store.upsertRenderArtifact({
      id: cycleBId,
      variantId: `${cycleBaseVariant}-repair1`,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "repair",
      parentArtifactId: cycleAId,
      groupId: "exclusive:dapital",
      title: "Cycle repair one",
      filePath: path.join(root, `${cycleBaseVariant}-repair1.mp4`),
      qaStatus: "repair",
      gateScore: 70,
      readyToPost: false,
      repairRound: 1,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });
    store.upsertRenderArtifact({
      id: cycleAId,
      variantId: `${cycleBaseVariant}-repair1-repair2`,
      companyId: "dapital",
      pipeline: "exclusive",
      role: "repair",
      parentArtifactId: cycleBId,
      groupId: "exclusive:dapital",
      title: "Cycle repair two",
      filePath: cycleAPath,
      qaStatus: "pass",
      gateScore: 93,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 2,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });
    store.markArtifactSuperseded(cycleBId, cycleAId);

    const ready = new Set(store.listReadyRenderArtifactVariantIds("dapital"));
    assert.equal(ready.has(repairVariant), true);
    assert.equal(ready.has(baseVariant), true);
    assert.equal(ready.has(missingRepairVariant), false);
    assert.equal(ready.has(missingBaseVariant), false);
    assert.equal(ready.has(contractlessRepairVariant), false);
    assert.equal(ready.has(contractlessBaseVariant), false);
    assert.equal(ready.has(foreignRepairVariant), false);
    assert.equal(ready.has(foreignBaseVariant), false);
    assert.equal(ready.has(`${cycleBaseVariant}-repair1-repair2`), false);
    assert.equal(ready.has(`${cycleBaseVariant}-repair1`), false);
    assert.equal(ready.has(cycleBaseVariant), false);
  });

  it("revokes canonical and alias authority before same-path replacement bytes appear", async () => {
    const filePath = path.join(root, "dapital-same-path-replacement.mp4");
    writeFileSync(filePath, "previous-publish-ready-video");
    store.upsertRenderArtifact({
      id: "exclusive:path-canonical",
      variantId: "same-path-replacement",
      companyId: "dapital",
      pipeline: "exclusive",
      role: "render",
      groupId: "exclusive:dapital",
      title: "Previous ready render",
      filePath,
      qaStatus: "pass",
      gateScore: 93,
      gateDecision: "pass",
      gateIssues: [{
        startSec: 0,
        endSec: 1,
        type: "other",
        severity: "low",
        evidence: "previous gate detail",
        suggestedAction: "none",
      }],
      gateReportPath: `${filePath}.twelvelabs-qa.json`,
      readyToPost: true,
      repairRound: 0,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });
    const aliased = store.upsertRenderArtifact({
      id: "exclusive:dapital:current-semantic-id",
      variantId: "same-path-replacement",
      companyId: "dapital",
      pipeline: "exclusive",
      role: "render",
      groupId: "exclusive:dapital",
      title: "Current semantic render",
      filePath,
      qaStatus: "pass",
      gateScore: 93,
      gateDecision: "pass",
      gateIssues: [{
        startSec: 0,
        endSec: 1,
        type: "other",
        severity: "low",
        evidence: "current gate detail",
        suggestedAction: "none",
      }],
      gateReportPath: `${filePath}.twelvelabs-qa.json`,
      readyToPost: true,
      repairRound: 0,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });
    assert.equal(aliased.id, "exclusive:path-canonical");
    assert.equal(store.getRenderArtifact("exclusive:dapital:current-semantic-id")?.readyToPost, true);

    const invalidated = store.invalidateRenderArtifactAuthorityByFilePath(
      path.relative(process.cwd(), filePath),
    );
    assert.deepEqual(invalidated.map((artifact) => artifact.id), ["exclusive:path-canonical"]);
    const canonical = store.getRenderArtifact("exclusive:path-canonical");
    const alias = store.getRenderArtifact("exclusive:dapital:current-semantic-id");
    assert.equal(canonical?.readyToPost, false);
    assert.equal(alias?.readyToPost, false);
    assert.equal(alias?.qaStatus, "unscored");
    assert.equal(alias?.gateScore, undefined);
    assert.equal(alias?.gateDecision, undefined);
    assert.equal(alias?.gateReportPath, undefined);
    assert.deepEqual(alias?.gateIssues, []);

    // The replacement now exists at the exact old path but has not passed any
    // new gate. It must stay absent from every ready-only projection.
    writeFileSync(filePath, "new-replacement-not-yet-scored");
    assert.equal(
      store.listReadyRenderArtifactsForCompany("dapital")
        .some((artifact) => artifact.id === "exclusive:path-canonical"),
      false,
    );
    assert.equal(
      store.listReadyRenderArtifactVariantIds("dapital").includes("same-path-replacement"),
      false,
    );

    const firstUpdatedAt = alias?.updatedAt;
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.invalidateRenderArtifactAuthorityByFilePath(filePath);
    assert.equal(
      store.getRenderArtifact("exclusive:path-canonical")?.updatedAt,
      firstUpdatedAt,
      "repeating the invalidation must be an idempotent no-op",
    );
  });

  it("keeps a same-path repair alias non-ready until its replacement is gated", () => {
    const repairPath = path.join(root, "dapital-xlsx-061-example-repair1.mp4");
    writeFileSync(repairPath, "previous-ready-repair");
    store.upsertRenderArtifact({
      id: "exclusive:repair-path-canonical",
      variantId: "xlsx-061-example-repair1",
      companyId: "dapital",
      pipeline: "exclusive",
      role: "repair",
      groupId: "exclusive:dapital",
      title: "Previous ready repair",
      filePath: repairPath,
      qaStatus: "pass",
      gateScore: 91,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 1,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });
    store.upsertRenderArtifact({
      id: "exclusive:dapital:xlsx-061-example-repair1",
      variantId: "xlsx-061-example-repair1",
      companyId: "dapital",
      pipeline: "exclusive",
      role: "repair",
      groupId: "exclusive:dapital",
      title: "Current repair semantic ID",
      filePath: repairPath,
      qaStatus: "pass",
      gateScore: 91,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 1,
      metadata: { contractDigest: CONTRACT_DIGEST },
    });

    store.invalidateRenderArtifactAuthorityByFilePath(repairPath);
    writeFileSync(repairPath, "replacement-repair-awaiting-gate");

    const alias = store.getRenderArtifact("exclusive:dapital:xlsx-061-example-repair1");
    assert.equal(alias?.id, "exclusive:repair-path-canonical");
    assert.equal(alias?.qaStatus, "unscored");
    assert.equal(alias?.readyToPost, false);
    assert.equal(
      store.listReadyRenderArtifactsForCompany("dapital")
        .some((artifact) => artifact.filePath === repairPath),
      false,
    );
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

  it("archives missing bytes without deleting QA history and restores visibility safely", () => {
    const filePath = path.join(root, "availability-proof.mp4");
    writeFileSync(filePath, "video bytes");
    store.upsertRenderArtifact({
      id: "production:availability-proof",
      variantId: "availability-proof",
      pipeline: "production",
      role: "render",
      groupId: "availability",
      title: "Availability proof",
      filePath,
      qaStatus: "pass",
      gateScore: 92,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 0,
    });

    const updatedAt = store.getRenderArtifact("production:availability-proof")!.updatedAt;
    rmSync(filePath);
    const firstMiss = store.reconcileRenderArtifactAvailability([
      store.getRenderArtifact("production:availability-proof")!,
    ]);
    assert.equal(firstMiss.missing, 0);
    assert.equal(firstMiss.pendingMissing, 1);
    assert.equal(store.getRenderArtifact("production:availability-proof")?.availability, "available");
    const missing = store.reconcileRenderArtifactAvailability([
      store.getRenderArtifact("production:availability-proof")!,
    ]);
    assert.equal(missing.missing, 1);
    assert.equal(store.getRenderArtifact("production:availability-proof")?.availability, "missing");
    assert.equal(store.getRenderArtifact("production:availability-proof")?.qaStatus, "pass");
    assert.equal(store.getRenderArtifact("production:availability-proof")?.readyToPost, false);
    assert.equal(store.getRenderArtifact("production:availability-proof")?.updatedAt, updatedAt);
    assert.deepEqual(store.listRenderArtifacts({ lifecycle: "active", groupId: "availability" }), []);
    assert.equal(store.listRenderArtifacts({ lifecycle: "archive", groupId: "availability" }).length, 1);

    writeFileSync(filePath, "restored bytes");
    const restored = store.reconcileRenderArtifactAvailability([
      store.getRenderArtifact("production:availability-proof")!,
    ]);
    assert.equal(restored.restored, 1);
    assert.equal(store.getRenderArtifact("production:availability-proof")?.availability, "available");
    assert.equal(store.getRenderArtifact("production:availability-proof")?.readyToPost, true);
    assert.equal(store.getRenderArtifact("production:availability-proof")?.updatedAt, updatedAt);
    assert.equal(store.listRenderArtifacts({ lifecycle: "active", groupId: "availability" }).length, 1);
  });

  it("follows final-path symlinks instead of archiving mounted render bytes", () => {
    const targetPath = path.join(root, "mounted-target.mp4");
    const linkPath = path.join(root, "mounted-link.mp4");
    writeFileSync(targetPath, "mounted video bytes");
    symlinkSync(targetPath, linkPath);
    store.upsertRenderArtifact({
      id: "production:mounted-link",
      variantId: "mounted-link",
      pipeline: "production",
      role: "render",
      groupId: "mounted",
      title: "Mounted link",
      filePath: linkPath,
      qaStatus: "unscored",
      readyToPost: false,
      repairRound: 0,
    });

    assert.equal(store.probeRenderArtifactFile(store.getRenderArtifact("production:mounted-link")!).state, "available");
    const result = store.reconcileRenderArtifactAvailability([
      store.getRenderArtifact("production:mounted-link")!,
    ]);
    assert.equal(result.missing, 0);
    assert.equal(result.pendingMissing, 0);
    assert.equal(store.getRenderArtifact("production:mounted-link")?.availability, "available");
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
