import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";

it("deduplicates a shared client render root and classifies exclusive versus production files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "render-reconcile-"));
  const renders = path.join(root, "renders");
  await mkdir(path.join(renders, "_smoke"), { recursive: true });
  await Promise.all([
    writeFile(path.join(renders, "dapital-xlsx-001-proof.mp4"), "video"),
    writeFile(path.join(renders, "cluely-auto-meeting-tip.mp4"), "video"),
    writeFile(path.join(renders, "interviewcoder-auto-system-design.mp4"), "video"),
    writeFile(path.join(renders, "_smoke", "dapital-xlsx-002-smoke.mp4"), "video"),
  ]);
  process.env.GENERATED_DIR = root;
  process.env.DAPITAL_RENDER_DIR = renders;
  process.env.CLUELY_RENDER_DIR = renders;
  process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "history", "artifacts.sqlite");

  try {
    const { reconcileRenderArtifacts } = await import("../lib/renderArtifactReconciler");
    const summary = await reconcileRenderArtifacts();

    assert.equal(summary.scanned, 3);
    assert.equal(summary.indexed, 3);
    assert.equal(summary.artifacts.filter((item) => item.pipeline === "exclusive").length, 1);
    assert.equal(summary.artifacts.filter((item) => item.pipeline === "production").length, 2);
    assert.deepEqual(
      summary.artifacts.map((item) => `${item.pipeline}:${item.companyId}`).sort(),
      ["exclusive:dapital", "production:cluely", "production:interviewcoder"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
