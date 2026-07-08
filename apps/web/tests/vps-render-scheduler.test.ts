import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  evaluateVpsSchedulerGate,
  type VpsResourceSnapshot,
  type VpsSchedulerPolicy,
} from "@/lib/vpsRenderScheduler";

const policy: VpsSchedulerPolicy = {
  minAvailableMemGb: 12,
  maxLoad1: 6,
  maxRunningHeavyTasks: 1,
  blockExclusiveWhileAnyExclusiveRuns: true,
};

function snapshot(overrides: Partial<VpsResourceSnapshot> = {}): VpsResourceSnapshot {
  return {
    checkedAt: "2026-07-08T00:00:00.000Z",
    load1: 2,
    load5: 2,
    load15: 2,
    cpuCount: 8,
    memAvailableGb: 16,
    memTotalGb: 32,
    activeRemotionPids: [],
    activeExclusiveBatchPids: [],
    ...overrides,
  };
}

describe("VPS render scheduler gate", () => {
  it("starts a render-heavy task only when resources and render slot are free", () => {
    assert.deepEqual(
      evaluateVpsSchedulerGate(snapshot(), policy, { kind: "generic", resourceClass: "render-heavy" }, 0),
      { ok: true },
    );
  });

  it("blocks render-heavy tasks during active Remotion renders", () => {
    const decision = evaluateVpsSchedulerGate(
      snapshot({ activeRemotionPids: [123, 456] }),
      policy,
      { kind: "generic", resourceClass: "render-heavy" },
      0,
    );

    assert.equal(decision.ok, false);
    assert.match(decision.reason, /Remotion/);
  });

  it("blocks exclusive batches while another exclusive CLI batch is active", () => {
    const decision = evaluateVpsSchedulerGate(
      snapshot({ activeExclusiveBatchPids: [999] }),
      policy,
      { kind: "exclusive-batch", resourceClass: "render-heavy" },
      0,
    );

    assert.equal(decision.ok, false);
    assert.match(decision.reason, /exclusive CLI batch/);
  });

  it("allows light tasks even when render-heavy resources are busy", () => {
    assert.deepEqual(
      evaluateVpsSchedulerGate(
        snapshot({ memAvailableGb: 4, load1: 10, activeRemotionPids: [123] }),
        policy,
        { kind: "generic", resourceClass: "light" },
        1,
      ),
      { ok: true },
    );
  });
});
