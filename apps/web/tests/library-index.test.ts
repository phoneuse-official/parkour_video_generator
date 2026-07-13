import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const root = mkdtempSync(path.join(os.tmpdir(), "parkourforge-library-index-"));
process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "library.sqlite");
let store: typeof import("../lib/renderArtifactStore");

before(async () => {
  store = await import("../lib/renderArtifactStore");
  for (let index = 0; index < 1_000; index += 1) {
    store.upsertRenderArtifact({
      id: `production:${index}`,
      variantId: `growth-topic-${index}`,
      companyId: index % 2 === 0 ? "dapital" : "interviewcoder",
      pipeline: index % 3 === 0 ? "exclusive" : "production",
      role: "render",
      batchId: `batch-${Math.floor(index / 60)}`,
      groupId: `group-${Math.floor(index / 20)}`,
      title: index === 777 ? "Unique searchable topic" : `Video ${index}`,
      filePath: path.join(root, `${index}.mp4`),
      qaStatus: index % 4 === 0 ? "repair" : "pass",
      gateScore: index % 4 === 0 ? 78 : 92,
      readyToPost: index % 4 !== 0,
      repairRound: 0,
      metadata: index % 3 === 0 && index % 2 === 0 && index % 4 !== 0
        ? { contractDigest: "a".repeat(64) }
        : undefined,
    });
  }
});

after(() => {
  store.closeRenderArtifactStoreForTests();
  rmSync(root, { recursive: true, force: true });
});

describe("Library V2 artifact index", () => {
  it("returns bounded, unique pages instead of recursive file duplicates", () => {
    const page = store.listRenderArtifacts({ pipeline: "production", limit: 100 });
    assert.equal(page.length, 100);
    assert.equal(new Set(page.map((item) => item.id)).size, 100);
    assert.equal(new Set(page.map((item) => item.filePath)).size, 100);
  });

  it("searches indexed metadata across older rows", () => {
    const rows = store.listRenderArtifacts({ query: "unique searchable", limit: 20 });
    assert.deepEqual(rows.map((item) => item.id), ["production:777"]);
  });

  it("paginates every row when timestamps are identical", () => {
    const sqliteModule = (process as unknown as {
      getBuiltinModule?: (id: string) => { DatabaseSync?: new (filename: string) => {
        exec: (sql: string) => void;
        close: () => void;
      } };
    }).getBuiltinModule?.("node:sqlite");
    const DatabaseSync = sqliteModule?.DatabaseSync;
    assert.ok(DatabaseSync);
    const database = new DatabaseSync(process.env.RENDER_ARTIFACT_DB_PATH!);
    database.exec("UPDATE render_artifacts SET updated_at = '2026-07-09T00:00:00.000Z'");
    database.close();

    const first = store.listRenderArtifacts({ pipeline: "production", limit: 100 });
    const last = first.at(-1);
    assert.ok(last);
    const second = store.listRenderArtifacts({
      pipeline: "production",
      before: last.updatedAt,
      beforeId: last.id,
      limit: 100,
    });
    assert.equal(first.length, 100);
    assert.equal(second.length, 100);
    assert.equal(new Set([...first, ...second].map((item) => item.id)).size, 200);
  });

  it("reports exact pipeline and QA totals", () => {
    const stats = store.getRenderArtifactStats();
    assert.equal(stats.total, 1_000);
    assert.equal(stats.byPipeline.exclusive + stats.byPipeline.production, 1_000);
    assert.equal(stats.byQaStatus.repair, 250);
    assert.equal(stats.readyToPost, 750);
  });
});
