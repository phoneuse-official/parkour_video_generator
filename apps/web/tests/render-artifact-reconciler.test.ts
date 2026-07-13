import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";

const CONTRACT_DIGEST = "a".repeat(64);

it("deduplicates a shared client render root and classifies exclusive versus production files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "render-reconcile-"));
  const renders = path.join(root, "renders");
  await mkdir(path.join(renders, "_smoke"), { recursive: true });
  await Promise.all([
    writeFile(path.join(renders, "dapital-xlsx-001-proof.mp4"), "video"),
    writeFile(path.join(renders, "dapital-xlsx-001-proof-repair1.mp4"), "repair-one"),
    writeFile(path.join(renders, "dapital-xlsx-001-proof-repair1-repair2.mp4"), "repair-two"),
    writeFile(path.join(renders, "cluely-auto-meeting-tip.mp4"), "video"),
    writeFile(path.join(renders, "interviewcoder-auto-system-design.mp4"), "video"),
    writeFile(path.join(renders, "_smoke", "dapital-xlsx-002-smoke.mp4"), "video"),
  ]);
  process.env.GENERATED_DIR = root;
  process.env.DAPITAL_RENDER_DIR = renders;
  process.env.CLUELY_RENDER_DIR = renders;
  process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "history", "artifacts.sqlite");

  try {
    const store = await import("../lib/renderArtifactStore");
    const preservedPath = path.join(renders, "dapital-xlsx-001-proof.mp4");
    store.upsertRenderArtifact({
      id: "exclusive:dapital:runtime-semantic-id",
      variantId: "xlsx-001-proof",
      companyId: "dapital",
      pipeline: "exclusive",
      role: "render",
      parentArtifactId: "exclusive:dapital:runtime-parent",
      groupId: "exclusive:dapital",
      title: "Runtime-owned title",
      filePath: preservedPath,
      qaStatus: "pass",
      gateScore: 93,
      gateDecision: "pass",
      readyToPost: true,
      repairRound: 0,
      metadata: { runtimeOwned: true, contractDigest: CONTRACT_DIGEST },
    });
    store.markArtifactSuperseded(
      "exclusive:dapital:runtime-semantic-id",
      "exclusive:dapital:runtime-repair1",
    );

    const { reconcileRenderArtifacts } = await import("../lib/renderArtifactReconciler");
    const first = await reconcileRenderArtifacts();

    assert.equal(first.scanned, 5);
    assert.equal(first.indexed, 4);
    assert.equal(first.unchanged, 1);
    assert.equal(first.artifacts.filter((item) => item.pipeline === "exclusive").length, 3);
    assert.equal(first.artifacts.filter((item) => item.pipeline === "production").length, 2);
    assert.deepEqual(
      first.artifacts.map((item) => `${item.pipeline}:${item.companyId}`).sort(),
      [
        "exclusive:dapital",
        "exclusive:dapital",
        "exclusive:dapital",
        "production:cluely",
        "production:interviewcoder",
      ],
    );

    const repairOne = store.getRenderArtifactByFilePath(
      path.join(renders, "dapital-xlsx-001-proof-repair1.mp4"),
    );
    const repairTwo = store.getRenderArtifactByFilePath(
      path.join(renders, "dapital-xlsx-001-proof-repair1-repair2.mp4"),
    );
    assert.equal(repairOne?.repairRound, 1);
    assert.equal(repairOne?.parentArtifactId, "exclusive:dapital:runtime-semantic-id");
    assert.equal(repairTwo?.repairRound, 2);
    assert.equal(repairTwo?.parentArtifactId, repairOne?.id);

    const preserved = store.getRenderArtifact("exclusive:dapital:runtime-semantic-id");
    assert.equal(preserved?.qaStatus, "superseded");
    assert.equal(preserved?.parentArtifactId, "exclusive:dapital:runtime-parent");
    assert.equal(preserved?.supersededBy, "exclusive:dapital:runtime-repair1");
    assert.deepEqual(preserved?.metadata, {
      runtimeOwned: true,
      contractDigest: CONTRACT_DIGEST,
    });

    // Reconciliation may have created the path-hash row first. A later runtime
    // semantic ID must update that same row rather than violate file-path uniqueness.
    const reverseCompatibilityPath = path.join(renders, "cluely-auto-meeting-tip.mp4");
    const historical = store.getRenderArtifactByFilePath(reverseCompatibilityPath);
    assert.ok(historical);
    const runtime = store.upsertRenderArtifact({
      id: "production:job-1:cluely-semantic-id",
      variantId: "auto-meeting-tip",
      companyId: "cluely",
      pipeline: "production",
      role: "repair",
      parentArtifactId: "production:job-1:parent",
      groupId: "production:cluely",
      title: "Runtime repair",
      filePath: reverseCompatibilityPath,
      qaStatus: "repair",
      gateScore: 74,
      gateDecision: "repair",
      readyToPost: false,
      repairRound: 1,
      metadata: { runtimeOwned: true },
    });
    assert.equal(runtime.id, historical.id);
    assert.equal(store.getRenderArtifact("production:job-1:cluely-semantic-id")?.id, historical.id);

    const timestamps = new Map(
      store.listRenderArtifacts({ limit: 100 }).map((artifact) => [artifact.id, artifact.updatedAt]),
    );
    const second = await reconcileRenderArtifacts();
    assert.equal(second.scanned, 5);
    assert.equal(second.indexed, 0);
    assert.equal(second.unchanged, 5);
    assert.equal(second.errors.length, 0);
    assert.equal(store.getRenderArtifact("exclusive:dapital:runtime-semantic-id")?.qaStatus, "superseded");
    assert.equal(store.getRenderArtifact("production:job-1:cluely-semantic-id")?.qaStatus, "repair");
    assert.deepEqual(
      new Map(store.listRenderArtifacts({ limit: 100 }).map((artifact) => [artifact.id, artifact.updatedAt])),
      timestamps,
    );
    assert.equal(store.getRenderArtifactStoreHealth().ok, true);
    store.closeRenderArtifactStoreForTests();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
