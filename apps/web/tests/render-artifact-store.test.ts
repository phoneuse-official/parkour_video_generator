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
});
