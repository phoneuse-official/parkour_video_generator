import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const root = mkdtempSync(path.join(os.tmpdir(), "parkourforge-artifact-maintenance-"));
const databasePath = path.join(root, "artifacts.sqlite");
process.env.RENDER_ARTIFACT_DB_PATH = databasePath;

let store: typeof import("../lib/renderArtifactStore");
let maintenance: typeof import("../lib/renderArtifactMaintenance");

before(async () => {
  store = await import("../lib/renderArtifactStore");
  maintenance = await import("../lib/renderArtifactMaintenance");
});

beforeEach(() => {
  store.closeRenderArtifactStoreForTests();
  rmSync(databasePath, { force: true });
  rmSync(`${databasePath}-wal`, { force: true });
  rmSync(`${databasePath}-shm`, { force: true });
});

after(() => {
  store.closeRenderArtifactStoreForTests();
  rmSync(root, { recursive: true, force: true });
});

function addArtifact(params: {
  id: string;
  variantId: string;
  contents?: string;
  repairRound?: number;
  parentArtifactId?: string;
  filePath?: string;
  mtime?: number;
}) {
  const filePath = params.filePath ?? path.join(root, `${params.id.replaceAll(":", "-")}.mp4`);
  if (params.contents !== undefined) {
    writeFileSync(filePath, params.contents);
    const mtime = params.mtime ?? Date.now() / 1000;
    utimesSync(filePath, mtime, mtime);
  }
  return store.upsertRenderArtifact({
    id: params.id,
    variantId: params.variantId,
    companyId: "dapital",
    pipeline: "exclusive",
    role: params.variantId.includes("-repair") ? "repair" : "render",
    parentArtifactId: params.parentArtifactId,
    groupId: "exclusive:dapital",
    title: params.variantId,
    filePath,
    sizeBytes: params.contents === undefined ? 8 : Buffer.byteLength(params.contents),
    qaStatus: "unscored",
    readyToPost: false,
    repairRound: params.repairRound ?? 0,
  });
}

describe("render artifact authority maintenance", () => {
  it("only parses a consecutive repair suffix at the end of a variant", () => {
    assert.deepEqual(maintenance.parseTrailingRepairSuffix("clip-repair1-repair2"), {
      baseVariantId: "clip",
      repairRound: 2,
    });
    assert.equal(maintenance.parseTrailingRepairSuffix("clip-repair1-hook"), null);
    assert.deepEqual(maintenance.parseTrailingRepairSuffix("clip-repair1-hook-repair2"), {
      baseVariantId: "clip-repair1-hook",
      repairRound: 2,
    });
  });

  it("loads root env before importing the environment-bound artifact store", () => {
    const source = readFileSync(
      path.resolve(import.meta.dirname, "../scripts/maintain-render-artifacts.ts"),
      "utf8",
    );
    const loadIndex = source.indexOf("await loadEnvFiles(webRoot)");
    const importIndex = source.indexOf('await import(\n    "@/lib/renderArtifactMaintenance"');
    assert.ok(loadIndex >= 0, "CLI must load the repo-root env");
    assert.ok(importIndex > loadIndex, "environment-bound modules must be imported after env loading");
    assert.match(source, /stop every artifact writer and create a verified SQLite backup/);
  });

  it("chains simple repair1 through repair4 to the highest lower round", () => {
    addArtifact({ id: "base", variantId: "video", contents: "base" });
    for (let round = 1; round <= 4; round += 1) {
      addArtifact({
        id: `repair-${round}`,
        variantId: `video-repair${round}`,
        contents: `repair-${round}`,
        repairRound: 0,
      });
    }

    const plan = maintenance.planRenderArtifactMaintenance();
    assert.equal(plan.safeToApply, true);
    assert.deepEqual(
      plan.repairLineage.map((action) => [action.artifactId, action.parentArtifactId, action.repairRound]),
      [
        ["repair-1", "base", 1],
        ["repair-2", "repair-1", 2],
        ["repair-3", "repair-2", 3],
        ["repair-4", "repair-3", 4],
      ],
    );
    const result = maintenance.applyRenderArtifactMaintenance(plan);
    assert.equal(result.appliedRepairLineage, 4);
    assert.equal(store.getRenderArtifact("repair-4")?.parentArtifactId, "repair-3");
    assert.equal(store.getRenderArtifact("repair-4")?.repairRound, 4);
  });

  it("corrects a nested repair1-repair2 tail to round 2", () => {
    addArtifact({ id: "base", variantId: "nested", contents: "nested-base" });
    addArtifact({ id: "repair-1", variantId: "nested-repair1", contents: "nested-one", repairRound: 1 });
    addArtifact({
      id: "repair-2",
      variantId: "nested-repair1-repair2",
      contents: "nested-two",
      repairRound: 1,
    });

    const plan = maintenance.planRenderArtifactMaintenance();
    assert.equal(plan.safeToApply, true);
    assert.deepEqual(plan.repairLineage.find((action) => action.artifactId === "repair-2"), {
      artifactId: "repair-2",
      variantId: "nested-repair1-repair2",
      previousParentArtifactId: undefined,
      parentArtifactId: "repair-1",
      previousRepairRound: 1,
      repairRound: 2,
    });
    const before = store.getRenderArtifact("repair-2")!;
    maintenance.applyRenderArtifactMaintenance(plan);
    const after = store.getRenderArtifact("repair-2")!;
    assert.equal(after.repairRound, 2);
    assert.equal(after.parentArtifactId, "repair-1");
    assert.equal(after.filePath, before.filePath);
    assert.equal(after.qaStatus, before.qaStatus);
    assert.equal(after.readyToPost, before.readyToPost);
  });

  it("supersedes an older byte-identical archive copy without deleting either file", () => {
    const oldPath = path.join(root, "old-copy.mp4");
    const newPath = path.join(root, "new-copy.mp4");
    addArtifact({ id: "old", variantId: "archive", contents: "identical", filePath: oldPath, mtime: 100 });
    addArtifact({ id: "new", variantId: "archive", contents: "identical", filePath: newPath, mtime: 200 });

    const plan = maintenance.planRenderArtifactMaintenance();
    assert.equal(plan.safeToApply, true);
    assert.deepEqual(plan.duplicateArtifacts.map((action) => [action.artifactId, action.supersededBy]), [["old", "new"]]);
    maintenance.applyRenderArtifactMaintenance(plan);
    assert.equal(store.getRenderArtifact("old")?.qaStatus, "superseded");
    assert.equal(store.getRenderArtifact("old")?.supersededBy, "new");
    assert.equal(store.getRenderArtifact("new")?.qaStatus, "unscored");
    assert.equal(existsSync(oldPath), true);
    assert.equal(existsSync(newPath), true);
  });

  it("fails closed on ambiguous parents and commits none of the otherwise valid changes", () => {
    addArtifact({ id: "base", variantId: "ambiguous", contents: "base" });
    addArtifact({ id: "round-1-a", variantId: "ambiguous-repair1", contents: "one-a", repairRound: 1 });
    addArtifact({ id: "round-1-b", variantId: "ambiguous-repair01", contents: "one-b", repairRound: 1 });
    addArtifact({ id: "round-2", variantId: "ambiguous-repair2", contents: "two", repairRound: 0 });

    const plan = maintenance.planRenderArtifactMaintenance();
    assert.equal(plan.safeToApply, false);
    assert.match(plan.errors.join("\n"), /ambiguous/);
    assert.throws(() => maintenance.applyRenderArtifactMaintenance(plan), /unsafe/);
    assert.equal(store.getRenderArtifact("round-1-a")?.parentArtifactId, undefined);
    assert.equal(store.getRenderArtifact("round-2")?.repairRound, 0);
  });

  it("fails closed when an active artifact file is missing", () => {
    addArtifact({ id: "base", variantId: "missing", contents: "base" });
    addArtifact({
      id: "repair",
      variantId: "missing-repair1",
      filePath: path.join(root, "does-not-exist.mp4"),
      repairRound: 0,
    });

    const plan = maintenance.planRenderArtifactMaintenance();
    assert.equal(plan.safeToApply, false);
    assert.match(plan.errors.join("\n"), /cannot be inspected/);
    assert.throws(() => maintenance.applyRenderArtifactMaintenance(plan), /unsafe/);
    assert.equal(store.getRenderArtifact("repair")?.parentArtifactId, undefined);
    assert.equal(store.getRenderArtifact("repair")?.repairRound, 0);
  });

  it("rejects a stale hash plan before committing any lineage write", () => {
    addArtifact({ id: "base", variantId: "stale", contents: "base" });
    addArtifact({ id: "repair", variantId: "stale-repair1", contents: "repair", repairRound: 0 });
    const oldPath = path.join(root, "stale-old.mp4");
    const newPath = path.join(root, "stale-new.mp4");
    addArtifact({ id: "copy-old", variantId: "stale-copy", contents: "same", filePath: oldPath, mtime: 100 });
    addArtifact({ id: "copy-new", variantId: "stale-copy", contents: "same", filePath: newPath, mtime: 200 });
    const plan = maintenance.planRenderArtifactMaintenance();
    assert.equal(plan.safeToApply, true);

    writeFileSync(newPath, "diff");
    utimesSync(newPath, 300, 300);
    assert.throws(
      () => maintenance.applyRenderArtifactMaintenance(plan),
      /plan changed before apply/,
    );
    assert.equal(store.getRenderArtifact("repair")?.parentArtifactId, undefined);
    assert.equal(store.getRenderArtifact("repair")?.repairRound, 0);
    assert.equal(store.getRenderArtifact("copy-old")?.qaStatus, "unscored");
  });

  it("is idempotent after a successful repair and duplicate pass", () => {
    addArtifact({ id: "base", variantId: "stable", contents: "base" });
    addArtifact({ id: "repair", variantId: "stable-repair1", contents: "repair", repairRound: 0 });
    addArtifact({ id: "copy-old", variantId: "copy", contents: "same", mtime: 100 });
    addArtifact({ id: "copy-new", variantId: "copy", contents: "same", mtime: 200 });

    maintenance.applyRenderArtifactMaintenance(maintenance.planRenderArtifactMaintenance());
    const second = maintenance.planRenderArtifactMaintenance();
    assert.equal(second.safeToApply, true);
    assert.deepEqual(second.repairLineage, []);
    assert.deepEqual(second.duplicateArtifacts, []);
    const result = maintenance.applyRenderArtifactMaintenance(second);
    assert.equal(result.appliedRepairLineage, 0);
    assert.equal(result.appliedDuplicateArtifacts, 0);
  });
});
