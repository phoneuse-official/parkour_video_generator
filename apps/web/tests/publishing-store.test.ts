import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const root = mkdtempSync(path.join(tmpdir(), "parkourforge-publishing-"));
process.env.RENDER_ARTIFACT_DB_PATH = path.join(root, "artifacts.sqlite");
process.env.PUBLISHING_DB_PATH = path.join(root, "publishing.sqlite");

let artifacts: typeof import("@/lib/renderArtifactStore");
let publishing: typeof import("@/lib/publishingStore");

before(async () => {
  artifacts = await import("@/lib/renderArtifactStore");
  publishing = await import("@/lib/publishingStore");
});

function artifact(id: string, readyToPost = true) {
  return artifacts.upsertRenderArtifact({
    id,
    variantId: id.replace(/:/g, "-"),
    companyId: "dapital",
    pipeline: "production",
    role: "render",
    sourceId: `source-${id}`,
    groupId: "daily-test",
    title: `Market signal ${id}`,
    filePath: path.join(root, `${id.replace(/:/g, "-")}.mp4`),
    qaStatus: readyToPost ? "pass" : "repair",
    gateScore: readyToPost ? 92 : 78,
    gateDecision: readyToPost ? "pass" : "repair",
    readyToPost,
    repairRound: 0,
  });
}

describe("publishing ledger", () => {
  it("assigns only strict QA-pass artifacts to matching active accounts", () => {
    artifact("production:ready");
    artifact("production:repair", false);
    publishing.upsertPublishingAccounts([
      { companyId: "dapital", platform: "tiktok", handle: "@dapital-one", deviceLabel: "Phone 1", dailyLimit: 2 },
    ]);
    const result = publishing.enqueueReadyArtifacts({
      artifactIds: ["production:ready", "production:repair"],
      platforms: ["tiktok"],
    });
    assert.equal(result.enqueued.length, 1);
    assert.equal(result.enqueued[0]?.artifactId, "production:ready");
    assert.equal(result.enqueued[0]?.account?.handle, "@dapital-one");
    assert.match(result.skipped.find((row) => row.artifactId === "production:repair")?.reason ?? "", /not strict QA pass/);
  });

  it("does not duplicate an artifact/platform assignment", () => {
    const result = publishing.enqueueReadyArtifacts({ artifactIds: ["production:ready"], platforms: ["tiktok"] });
    assert.equal(result.enqueued.length, 0);
    assert.match(result.skipped[0]?.reason ?? "", /Already assigned/);
  });

  it("imports metrics against the publication task with a stable artifact join", () => {
    const task = publishing.listPublicationTasks()[0]!;
    publishing.updatePublicationTask({ taskId: task.id, status: "posted", postedUrl: "https://tiktok.test/video" });
    const result = publishing.importPerformanceSnapshots([{
      taskId: task.id,
      snapshotAt: "2026-07-09T00:00:00.000Z",
      views: 1200,
      avgWatchPct: 62,
      likes: 80,
      comments: 4,
      shares: 9,
    }]);
    assert.equal(result.errors.length, 0);
    assert.equal(result.imported[0]?.artifactId, "production:ready");
    assert.equal(result.imported[0]?.views, 1200);
    assert.equal(publishing.publishingStats().snapshots, 1);
  });
});

after(() => {
  publishing.closePublishingStoreForTests();
  artifacts.closeRenderArtifactStoreForTests();
});
